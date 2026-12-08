export interface ExtractedPage {
  pageNumber: number | null;
  text: string;
}

export interface ExtractionResult {
  pages: ExtractedPage[];
  pageCount: number;
  isScannedPdf: boolean;
  ocrApplied: boolean;
}

export interface DocumentChunkDraft {
  documentId: string;
  tenantId: string;
  courseId: string | null;
  chunkIndex: number;
  content: string;
  contentSha256: string;
  tokenCount: number;
  pageNumber: number | null;
  sourceFilename: string;
  metadata: Record<string, unknown>;
}

export interface ChunkingOptions {
  chunkSizeTokens: number;
  chunkOverlapTokens: number;
}
