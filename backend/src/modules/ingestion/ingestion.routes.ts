import { Router } from 'express';
import { createAuthenticateMiddleware } from '../../middleware/authenticate.js';
import { validateRequest } from '../../middleware/validate.js';
import type { AuthService } from '../auth/auth.service.js';
import type { IngestionController } from './ingestion.controller.js';
import { jobIdParamsSchema } from './ingestion.validation.js';

export function createIngestionRouter(controller: IngestionController, authService: AuthService): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(authService);

  router.use(authenticate);

  router.get('/:jobId', validateRequest({ params: jobIdParamsSchema }), controller.getJob);
  router.get('/:jobId/progress', validateRequest({ params: jobIdParamsSchema }), controller.getProgress);

  return router;
}
