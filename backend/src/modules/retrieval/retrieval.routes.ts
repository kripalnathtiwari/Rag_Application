import { Router } from 'express';
import { createAuthenticateMiddleware } from '../../middleware/authenticate.js';
import { validateRequest } from '../../middleware/validate.js';
import type { AuthService } from '../auth/auth.service.js';
import type { RetrievalController } from './retrieval.controller.js';
import { searchRequestSchema } from './retrieval.validation.js';

export function createSearchRouter(controller: RetrievalController, authService: AuthService): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(authService);

  router.use(authenticate);

  router.post('/semantic', validateRequest({ body: searchRequestSchema }), controller.semantic);
  router.post('/keyword', validateRequest({ body: searchRequestSchema }), controller.keyword);
  router.post('/hybrid', validateRequest({ body: searchRequestSchema }), controller.hybrid);

  return router;
}
