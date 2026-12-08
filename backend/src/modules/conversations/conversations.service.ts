import type { AuthenticatedUser } from '../../types/common.js';
import { recordAuditLog } from '../../utils/audit.js';
import { NotFoundError } from '../../utils/errors.js';
import type { ConversationsRepository } from './conversations.repository.js';
import {
  toConversationDto,
  toMessageDto,
  type Citation,
  type ConversationDto,
  type MessageDto,
} from './conversations.types.js';
import type { ListConversationsQuery } from './conversations.validation.js';

export class ConversationsService {
  constructor(private readonly repo: ConversationsRepository) {}

  async createOrGetConversation(params: {
    user: AuthenticatedUser;
    conversationId?: string;
    courseId?: string | null;
    initialQuestion: string;
  }): Promise<ConversationDto> {
    if (params.conversationId) {
      const existing = await this.repo.findById(params.user.tenantId, params.user.userId, params.conversationId);
      if (!existing) {
        throw new NotFoundError('Conversation not found');
      }
      return toConversationDto(existing);
    }

    const title = params.initialQuestion.trim().slice(0, 80) || 'New Conversation';
    const created = await this.repo.createConversation({
      tenantId: params.user.tenantId,
      userId: params.user.userId,
      courseId: params.courseId ?? null,
      title,
    });
    return toConversationDto(created);
  }

  async listConversations(user: AuthenticatedUser, query: ListConversationsQuery) {
    const result = await this.repo.listConversations({
      tenantId: user.tenantId,
      userId: user.userId,
      courseId: query.courseId,
      limit: query.limit,
      offset: query.offset,
    });

    return {
      conversations: result.conversations.map(toConversationDto),
      pagination: {
        total: result.total,
        limit: query.limit,
        offset: query.offset,
      },
    };
  }

  async getConversationWithMessages(
    user: AuthenticatedUser,
    conversationId: string,
  ): Promise<{ conversation: ConversationDto; messages: MessageDto[] }> {
    const conv = await this.repo.findById(user.tenantId, user.userId, conversationId);
    if (!conv) {
      throw new NotFoundError('Conversation not found');
    }
    const messages = await this.repo.getMessages(user.tenantId, user.userId, conversationId, 200);
    return {
      conversation: toConversationDto(conv),
      messages: messages.map(toMessageDto),
    };
  }

  async getRecentHistory(user: AuthenticatedUser, conversationId: string, limit = 10): Promise<MessageDto[]> {
    const rows = await this.repo.getMessages(user.tenantId, user.userId, conversationId, limit);
    return rows.map(toMessageDto);
  }

  async renameConversation(user: AuthenticatedUser, conversationId: string, title: string): Promise<ConversationDto> {
    const updated = await this.repo.renameConversation(user.tenantId, user.userId, conversationId, title);
    if (!updated) {
      throw new NotFoundError('Conversation not found');
    }
    return toConversationDto(updated);
  }

  async deleteConversation(user: AuthenticatedUser, conversationId: string, ipAddress?: string): Promise<void> {
    const deleted = await this.repo.deleteConversation(user.tenantId, user.userId, conversationId);
    if (!deleted) {
      throw new NotFoundError('Conversation not found');
    }
    await recordAuditLog({
      tenantId: user.tenantId,
      userId: user.userId,
      action: 'conversation.delete',
      resourceType: 'conversation',
      resourceId: conversationId,
      ipAddress,
    }).catch(() => undefined);
  }

  async appendMessage(params: {
    user: AuthenticatedUser;
    conversationId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    citations?: Citation[];
    tokenUsage?: Record<string, unknown> | null;
  }): Promise<MessageDto> {
    const record = await this.repo.addMessage({
      tenantId: params.user.tenantId,
      userId: params.user.userId,
      conversationId: params.conversationId,
      role: params.role,
      content: params.content,
      citations: params.citations,
      tokenUsage: params.tokenUsage,
    });
    return toMessageDto(record);
  }
}
