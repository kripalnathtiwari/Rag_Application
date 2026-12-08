import { Router } from 'express';
import { createAuthenticateMiddleware } from '../../middleware/authenticate.js';
import { validateRequest } from '../../middleware/validate.js';
import type { AuthService } from '../auth/auth.service.js';
import type { ConversationsController } from '../conversations/conversations.controller.js';
import {
  conversationIdParamsSchema,
  listConversationsQuerySchema,
  renameConversationSchema,
} from '../conversations/conversations.validation.js';
import type { RagController } from './rag.controller.js';
import { ragChatSchema } from './rag.validation.js';

export function createRagRouter(
  ragController: RagController,
  conversationsController: ConversationsController,
  authService: AuthService,
): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(authService);

  router.use(authenticate);

  router.post('/chat', validateRequest({ body: ragChatSchema }), ragController.chat);

  router.get(
    '/conversations',
    validateRequest({ query: listConversationsQuerySchema }),
    conversationsController.list,
  );
  router.get(
    '/conversations/:id',
    validateRequest({ params: conversationIdParamsSchema }),
    conversationsController.getById,
  );
  router.patch(
    '/conversations/:id',
    validateRequest({ params: conversationIdParamsSchema, body: renameConversationSchema }),
    conversationsController.rename,
  );
  router.delete(
    '/conversations/:id',
    validateRequest({ params: conversationIdParamsSchema }),
    conversationsController.remove,
  );

  return router;
}
