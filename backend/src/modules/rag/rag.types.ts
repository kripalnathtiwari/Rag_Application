import type { Citation } from '../conversations/conversations.types.js';
import type { HybridSearchTimings } from '../retrieval/retrieval.types.js';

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
