import type { NextFunction, Request, Response } from 'express';
import type { ConversationsService } from './conversations.service.js';
import type { ListConversationsQuery, RenameConversationInput } from './conversations.validation.js';

export class ConversationsController {
  constructor(private readonly service: ConversationsService) {}

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.service.listConversations(
        req.user!,
        req.query as unknown as ListConversationsQuery,
      );
      res.status(200).json({
        success: true,
        data: result.conversations,
        meta: result.pagination,
      });
    } catch (err) {
      next(err);
    }
  };

  getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.service.getConversationWithMessages(req.user!, String(req.params.id));
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  };

  rename = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { title } = req.body as RenameConversationInput;
      const updated = await this.service.renameConversation(req.user!, String(req.params.id), title);
      res.status(200).json({
        success: true,
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.service.deleteConversation(req.user!, String(req.params.id), req.ip);
      res.status(200).json({
        success: true,
        data: { message: 'Conversation deleted successfully' },
      });
    } catch (err) {
      next(err);
    }
  };
}
