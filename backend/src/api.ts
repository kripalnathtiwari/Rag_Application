import { getEnv } from './config/env.js';
import { getLogger } from './config/logger.js';
import { createApp } from './app.js';
import { checkDatabaseHealth, closePool } from './database/pool.js';
import { BullMqIngestionQueue } from './queues/ingestion.queue.js';

async function startApi(): Promise<void> {
  const env = getEnv();
  const logger = getLogger();
  const ingestionQueue = new BullMqIngestionQueue();

  const app = createApp({
    ingestionQueue,
    checkReadiness: async () => {
      const details: Record<string, string> = {};
      let ok = true;
      try {
        await checkDatabaseHealth();
        details.database = 'ok';
      } catch {
        details.database = 'error';
        ok = false;
      }
      try {
        await ingestionQueue.checkHealth();
        details.redis = 'ok';
      } catch {
        details.redis = 'error';
        ok = false;
      }
      return { ok, details };
    },
  });
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, nodeEnv: env.NODE_ENV }, 'Hybrid RAG API server listening');
  });

  server.requestTimeout = env.REQUEST_TIMEOUT_MS;

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Shutting down API server gracefully');
    server.close(async (err) => {
      await ingestionQueue.close().catch((qErr) => logger.error({ err: qErr }, 'Error closing Redis queue'));
      await closePool().catch((poolErr) => logger.error({ err: poolErr }, 'Error closing database pool'));
      if (err) {
        logger.error({ err }, 'Error closing HTTP server');
        process.exit(1);
      }
      logger.info('API server stopped');
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startApi().catch((err) => {
  const logger = getLogger();
  logger.fatal({ err }, 'Failed to start API server');
  process.exit(1);
});
