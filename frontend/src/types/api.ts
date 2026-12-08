export type UserRole = 'admin' | 'member' | 'viewer';

export interface AuthUser {
  id: string;
  tenantId: string;
  email: string;
  role: UserRole;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

export interface AuthSession {
  user: AuthUser;
  tenant?: { id: string; name: string };
  tokens: AuthTokens;
}

export type DocumentStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface DocumentItem {
  id: string;
  tenantId: string;
  courseId: string | null;
  uploadedBy: string | null;
  title: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  storageKey: string;
  status: DocumentStatus;
  errorMessage: string | null;
  chunkCount: number;
  embeddingModel: string | null;
  embeddingDimensions: number | null;
  metadata: Record<string, unknown>;
  processedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Citation {
  documentId: string;
  documentTitle: string;
  document: string;
  page: number | null;
  chunkId: string;
  score: number;
}

export interface ConversationItem {
  id: string;
  tenantId: string;
  userId: string;
  courseId: string | null;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageItem {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  citations: Citation[];
  tokenUsage: Record<string, unknown> | null;
  createdAt: string;
}

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  originalFilename: string;
  courseId: string | null;
  chunkIndex: number;
  pageNumber: number | null;
  content: string;
  semanticScore?: number;
  semanticRank?: number;
  keywordScore?: number;
  keywordRank?: number;
  rrfScore?: number;
  rerankScore?: number;
  finalScore: number;
}

export interface HybridSearchTimings {
  embeddingMs: number;
  semanticMs: number;
  keywordMs: number;
  rrfMs: number;
  rerankMs: number;
  totalMs: number;
}

export interface RagChatResult {
  conversationId: string;
  messageId: string;
  answer: string;
  citations: Citation[];
  model: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  timings: HybridSearchTimings & { generationMs: number };
}

export interface SystemReadiness {
  status: 'ready' | 'not_ready';
  checks: Record<string, string>;
}
