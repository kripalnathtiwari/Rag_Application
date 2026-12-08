import { Router } from 'express';
import multer from 'multer';
import { getEnv } from '../../config/env.js';
import { createAuthenticateMiddleware } from '../../middleware/authenticate.js';
import { requireRole } from '../../middleware/authorize.js';
import { validateRequest } from '../../middleware/validate.js';
import type { AuthService } from '../auth/auth.service.js';
import type { DocumentsController } from './documents.controller.js';
import {
  documentIdParamsSchema,
  listDocumentsQuerySchema,
  uploadDocumentBodySchema,
} from './documents.validation.js';

export function createDocumentsRouter(controller: DocumentsController, authService: AuthService): Router {
  const router = Router();
  const env = getEnv();
  const authenticate = createAuthenticateMiddleware(authService);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: env.MAX_UPLOAD_MB * 1024 * 1024,
      files: 1,
    },
  });

  router.use(authenticate);

  router.post(
    '/',
    requireRole('admin', 'member'),
    upload.single('file'),
    validateRequest({ body: uploadDocumentBodySchema }),
    controller.upload,
  );

  router.get('/', validateRequest({ query: listDocumentsQuerySchema }), controller.list);

  router.get('/:id', validateRequest({ params: documentIdParamsSchema }), controller.getById);

  router.delete(
    '/:id',
    requireRole('admin', 'member'),
    validateRequest({ params: documentIdParamsSchema }),
    controller.remove,
  );

  router.post(
    '/:id/reprocess',
    requireRole('admin', 'member'),
    validateRequest({ params: documentIdParamsSchema }),
    controller.reprocess,
  );

  return router;
}
