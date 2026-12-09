import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import { getEnv } from './config/env.js';
import { metricsRegistry } from './config/metrics.js';
import { openApiSpec } from './config/openapi.js';
import { createRequestLogger, requestMetricsMiddleware } from './middleware/requestLogger.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { ForbiddenError } from './utils/errors.js';
import { PostgresAuthRepository } from './modules/auth/auth.repository.js';
import { AuthService } from './modules/auth/auth.service.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createStorageProviderFromEnv } from './modules/storage/storage.service.js';
import type { StorageProvider } from './modules/storage/storage.types.js';
import { BullMqIngestionQueue, type IngestionQueueClient } from './queues/ingestion.queue.js';
import { PostgresDocumentsRepository } from './modules/documents/documents.repository.js';
import { DocumentsService } from './modules/documents/documents.service.js';
import { DocumentsController } from './modules/documents/documents.controller.js';
import { createDocumentsRouter } from './modules/documents/documents.routes.js';
import { IngestionController } from './modules/ingestion/ingestion.controller.js';
import { createIngestionRouter } from './modules/ingestion/ingestion.routes.js';
import { OpenAIEmbeddingService } from './modules/embeddings/embeddings.service.js';
import { createRerankerFromEnv } from './modules/reranking/reranking.service.js';
import { PostgresRetrievalRepository } from './modules/retrieval/retrieval.repository.js';
import { HybridRetrievalService } from './modules/retrieval/retrieval.service.js';
import { RetrievalController } from './modules/retrieval/retrieval.controller.js';
import { createSearchRouter } from './modules/retrieval/retrieval.routes.js';
import { PostgresConversationsRepository } from './modules/conversations/conversations.repository.js';
import { ConversationsService } from './modules/conversations/conversations.service.js';
import { ConversationsController } from './modules/conversations/conversations.controller.js';
import { RagService } from './modules/rag/rag.service.js';
import { RagController } from './modules/rag/rag.controller.js';
import { createRagRouter } from './modules/rag/rag.routes.js';

export interface AppDependencies {
  checkReadiness?: () => Promise<{ ok: boolean; details: Record<string, string> }>;
  authService?: AuthService;
  storageProvider?: StorageProvider;
  ingestionQueue?: IngestionQueueClient;
  documentsService?: DocumentsService;
  retrievalService?: HybridRetrievalService;
  conversationsService?: ConversationsService;
  ragService?: RagService;
}

export function createApp(deps: AppDependencies = {}): Express {
  const env = getEnv();
  const app = express();

  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          ...helmet.contentSecurityPolicy.getDefaultDirectives(),
          ...(env.NODE_ENV === 'production' ? {} : { 'upgrade-insecure-requests': null }),
        },
      },
    }),
  );

  const allowedOrigins = env.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);
  app.use(
    cors((req, callback) => {
      const origin = req.headers.origin;
      const host = req.headers.host;
      const isSameOrigin =
        Boolean(origin && host) &&
        (origin === `http://${host}` || origin === `https://${host}`);

      if (!origin || isSameOrigin || allowedOrigins.includes(origin)) {
        callback(null, { origin: true, credentials: true });
        return;
      }
      callback(new ForbiddenError('Origin not allowed by CORS'));
    }),
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '2mb' }));

  app.use(createRequestLogger());
  app.use(requestMetricsMiddleware);

  app.use(
    '/api',
    rateLimit({
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      max: env.RATE_LIMIT_MAX,
      standardHeaders: true,
      legacyHeaders: false,
      message: {
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests, please try again later',
        },
      },
    }),
  );

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      data: {
        status: 'ok',
        service: 'hybrid-rag-api',
        timestamp: new Date().toISOString(),
      },
    });
  });

  app.get('/ready', async (_req: Request, res: Response) => {
    if (!deps.checkReadiness) {
      res.status(200).json({
        success: true,
        data: {
          status: 'ready',
          checks: {},
        },
      });
      return;
    }

    const readiness = await deps.checkReadiness();
    res.status(readiness.ok ? 200 : 503).json({
      success: readiness.ok,
      data: {
        status: readiness.ok ? 'ready' : 'not_ready',
        checks: readiness.details,
      },
    });
  });

  app.get('/metrics', async (_req: Request, res: Response) => {
    res.set('Content-Type', metricsRegistry.contentType);
    res.send(await metricsRegistry.metrics());
  });

  const authRepo = new PostgresAuthRepository();
  const authService = deps.authService ?? new AuthService(authRepo);
  const authController = new AuthController(authService);
  app.use('/api/v1/auth', createAuthRouter(authController, authService));

  const storageProvider = deps.storageProvider ?? createStorageProviderFromEnv();
  const ingestionQueue = deps.ingestionQueue ?? new BullMqIngestionQueue();
  const documentsService =
    deps.documentsService ??
    new DocumentsService(new PostgresDocumentsRepository(), storageProvider, ingestionQueue, authRepo);
  const documentsController = new DocumentsController(documentsService);
  app.use('/api/v1/documents', createDocumentsRouter(documentsController, authService));

  const ingestionController = new IngestionController(ingestionQueue);
  app.use('/api/v1/ingestion', createIngestionRouter(ingestionController, authService));

  const embeddingService = new OpenAIEmbeddingService();
  const reranker = createRerankerFromEnv();
  const retrievalService =
    deps.retrievalService ??
    new HybridRetrievalService(new PostgresRetrievalRepository(), embeddingService, reranker, authRepo);
  const retrievalController = new RetrievalController(retrievalService);
  app.use('/api/v1/search', createSearchRouter(retrievalController, authService));

  const conversationsService =
    deps.conversationsService ?? new ConversationsService(new PostgresConversationsRepository());
  const conversationsController = new ConversationsController(conversationsService);
  const ragService = deps.ragService ?? new RagService(retrievalService, conversationsService);
  const ragController = new RagController(ragService);
  app.use('/api/v1/rag', createRagRouter(ragController, conversationsController, authService));

  app.get('/api/docs.json', (_req: Request, res: Response) => {
    res.status(200).json(openApiSpec);
  });
  app.use(
    '/api/docs',
    (_req: Request, res: Response, next: NextFunction) => {
      res.removeHeader('Content-Security-Policy');
      next();
    },
    swaggerUi.serve,
    swaggerUi.setup(openApiSpec),
  );

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const frontendDistDir = path.resolve(__dirname, '../../frontend/dist');
  if (existsSync(frontendDistDir)) {
    app.use(express.static(frontendDistDir));
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      if (
        req.path.startsWith('/api') ||
        req.path === '/health' ||
        req.path === '/ready' ||
        req.path === '/metrics'
      ) {
        next();
        return;
      }
      res.sendFile(path.join(frontendDistDir, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
