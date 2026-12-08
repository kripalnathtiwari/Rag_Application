import { Router } from 'express';
import { validateRequest } from '../../middleware/validate.js';
import { createAuthenticateMiddleware } from '../../middleware/authenticate.js';
import { requireRole } from '../../middleware/authorize.js';
import type { AuthController } from './auth.controller.js';
import type { AuthService } from './auth.service.js';
import {
  createTenantUserSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  registerSchema,
} from './auth.validation.js';

export function createAuthRouter(controller: AuthController, authService: AuthService): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(authService);

  router.post('/register', validateRequest({ body: registerSchema }), controller.register);
  router.post('/login', validateRequest({ body: loginSchema }), controller.login);
  router.post('/refresh', validateRequest({ body: refreshSchema }), controller.refresh);
  router.post('/logout', validateRequest({ body: logoutSchema }), controller.logout);
  router.post(
    '/users',
    authenticate,
    requireRole('admin'),
    validateRequest({ body: createTenantUserSchema }),
    controller.createUser,
  );

  return router;
}
