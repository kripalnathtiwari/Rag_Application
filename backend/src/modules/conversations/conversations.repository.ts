import { timedQuery, withTenantContext } from '../../database/pool.js';
import type { Citation, ConversationRecord, MessageRecord } from './conversations.types.js';

export interface ConversationsRepository {
  createConversation(input: {
    tenantId: string;
    userId: string;
    courseId: string | null;
    title: string;
  }): Promise<ConversationRecord>;
  findById(tenantId: string, userId: string, conversationId: string): Promise<ConversationRecord | null>;
  listConversations(params: {
    tenantId: string;
    userId: string;
    courseId?: string;
    limit: number;
    offset: number;
  }): Promise<{ conversations: ConversationRecord[]; total: number }>;
  renameConversation(
    tenantId: string,
    userId: string,
    conversationId: string,
    title: string,
  ): Promise<ConversationRecord | null>;
  deleteConversation(tenantId: string, userId: string, conversationId: string): Promise<boolean>;
  addMessage(input: {
    tenantId: string;
    userId: string;
    conversationId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    citations?: Citation[];
    tokenUsage?: Record<string, unknown> | null;
  }): Promise<MessageRecord>;
  getMessages(tenantId: string, userId: string, conversationId: string, limit?: number): Promise<MessageRecord[]>;
}

export class PostgresConversationsRepository implements ConversationsRepository {
  async createConversation(input: {
    tenantId: string;
    userId: string;
    courseId: string | null;
    title: string;
  }): Promise<ConversationRecord> {
    return withTenantContext({ tenantId: input.tenantId, userId: input.userId }, async (client) => {
      const res = await timedQuery<ConversationRecord>(
        client,
        'conversations_create',
        `INSERT INTO conversations (tenant_id, user_id, course_id, title)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [input.tenantId, input.userId, input.courseId, input.title],
      );
      return res.rows[0]!;
    });
  }

  async findById(tenantId: string, userId: string, conversationId: string): Promise<ConversationRecord | null> {
    return withTenantContext({ tenantId, userId }, async (client) => {
      const res = await timedQuery<ConversationRecord>(
        client,
        'conversations_find_by_id',
        `SELECT * FROM conversations
         WHERE tenant_id = $1 AND user_id = $2 AND id = $3`,
        [tenantId, userId, conversationId],
      );
      return res.rows[0] ?? null;
    });
  }

  async listConversations(params: {
    tenantId: string;
    userId: string;
    courseId?: string;
    limit: number;
    offset: number;
  }): Promise<{ conversations: ConversationRecord[]; total: number }> {
    return withTenantContext({ tenantId: params.tenantId, userId: params.userId }, async (client) => {
      const conditions = ['tenant_id = $1', 'user_id = $2'];
      const values: unknown[] = [params.tenantId, params.userId];
      let idx = 3;

      if (params.courseId) {
        conditions.push(`course_id = $${idx++}`);
        values.push(params.courseId);
      }

      const whereSql = conditions.join(' AND ');

      const countRes = await timedQuery<{ total: string }>(
        client,
        'conversations_count',
        `SELECT COUNT(*)::text AS total FROM conversations WHERE ${whereSql}`,
        values,
      );

      const listRes = await timedQuery<ConversationRecord>(
        client,
        'conversations_list',
        `SELECT * FROM conversations
         WHERE ${whereSql}
         ORDER BY updated_at DESC
         LIMIT $${idx++} OFFSET $${idx++}`,
        [...values, params.limit, params.offset],
      );

      return {
        conversations: listRes.rows,
        total: Number(countRes.rows[0]?.total ?? 0),
      };
    });
  }

  async renameConversation(
    tenantId: string,
    userId: string,
    conversationId: string,
    title: string,
  ): Promise<ConversationRecord | null> {
    return withTenantContext({ tenantId, userId }, async (client) => {
      const res = await timedQuery<ConversationRecord>(
        client,
        'conversations_rename',
        `UPDATE conversations
         SET title = $4
         WHERE tenant_id = $1 AND user_id = $2 AND id = $3
         RETURNING *`,
        [tenantId, userId, conversationId, title],
      );
      return res.rows[0] ?? null;
    });
  }

  async deleteConversation(tenantId: string, userId: string, conversationId: string): Promise<boolean> {
    return withTenantContext({ tenantId, userId }, async (client) => {
      const res = await timedQuery(
        client,
        'conversations_delete',
        `DELETE FROM conversations
         WHERE tenant_id = $1 AND user_id = $2 AND id = $3`,
        [tenantId, userId, conversationId],
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  async addMessage(input: {
    tenantId: string;
    userId: string;
    conversationId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    citations?: Citation[];
    tokenUsage?: Record<string, unknown> | null;
  }): Promise<MessageRecord> {
    return withTenantContext({ tenantId: input.tenantId, userId: input.userId }, async (client) => {
      const res = await timedQuery<MessageRecord>(
        client,
        'messages_create',
        `INSERT INTO messages (tenant_id, conversation_id, role, content, citations, token_usage)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
         RETURNING *`,
        [
          input.tenantId,
          input.conversationId,
          input.role,
          input.content,
          JSON.stringify(input.citations ?? []),
          input.tokenUsage ? JSON.stringify(input.tokenUsage) : null,
        ],
      );

      await timedQuery(
        client,
        'conversations_touch',
        `UPDATE conversations SET updated_at = now() WHERE tenant_id = $1 AND user_id = $2 AND id = $3`,
        [input.tenantId, input.userId, input.conversationId],
      );

      return res.rows[0]!;
    });
  }

  async getMessages(
    tenantId: string,
    userId: string,
    conversationId: string,
    limit = 100,
  ): Promise<MessageRecord[]> {
    return withTenantContext({ tenantId, userId }, async (client) => {
      const res = await timedQuery<MessageRecord>(
        client,
        'messages_list',
        `SELECT * FROM (
           SELECT * FROM messages
           WHERE tenant_id = $1 AND conversation_id = $2
           ORDER BY created_at DESC
           LIMIT $3
         ) sub
         ORDER BY created_at ASC`,
        [tenantId, conversationId, limit],
      );
      return res.rows;
    });
  }
}
