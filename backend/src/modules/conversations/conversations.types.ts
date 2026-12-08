export interface Citation {
  documentId: string;
  documentTitle: string;
  document: string;
  page: number | null;
  chunkId: string;
  score: number;
}

export interface ConversationRecord {
  id: string;
  tenant_id: string;
  user_id: string;
  course_id: string | null;
  title: string;
  created_at: Date;
  updated_at: Date;
}

export interface MessageRecord {
  id: string;
  tenant_id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  citations: Citation[];
  token_usage: Record<string, unknown> | null;
  created_at: Date;
}

export interface ConversationDto {
  id: string;
  tenantId: string;
  userId: string;
  courseId: string | null;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageDto {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  citations: Citation[];
  tokenUsage: Record<string, unknown> | null;
  createdAt: string;
}

export function toConversationDto(row: ConversationRecord): ConversationDto {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    courseId: row.course_id,
    title: row.title,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function toMessageDto(row: MessageRecord): MessageDto {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    citations: Array.isArray(row.citations) ? row.citations : [],
    tokenUsage: row.token_usage ?? null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}
