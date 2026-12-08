export interface EmbeddingBatchResult {
  embeddings: number[][];
  model: string;
  dimensions: number;
  totalTokens: number;
}

export interface EmbeddingProvider {
  embedQuery(text: string): Promise<number[]>;
  embedTexts(texts: string[]): Promise<EmbeddingBatchResult>;
}
