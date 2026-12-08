export type DocumentStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface DocumentRecord {
  id: string;
  tenant_id: string;
  course_id: string | null;
  uploaded_by: string | null;
  title: string;
  original_filename: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  storage_key: string;
  status: DocumentStatus;
  error_message: string | null;
  chunk_count: number;
  embedding_model: string | null;
  embedding_dimensions: number | null;
  metadata: Record<string, unknown>;
  processed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface DocumentDto {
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

export function toDocumentDto(doc: DocumentRecord): DocumentDto {
  return {
    id: doc.id,
    tenantId: doc.tenant_id,
    courseId: doc.course_id,
    uploadedBy: doc.uploaded_by,
    title: doc.title,
    originalFilename: doc.original_filename,
    mimeType: doc.mime_type,
    byteSize: Number(doc.byte_size),
    sha256: doc.sha256,
    storageKey: doc.storage_key,
    status: doc.status,
    errorMessage: doc.error_message,
    chunkCount: doc.chunk_count,
    embeddingModel: doc.embedding_model,
    embeddingDimensions: doc.embedding_dimensions,
    metadata: doc.metadata,
    processedAt: doc.processed_at ? new Date(doc.processed_at).toISOString() : null,
    createdAt: new Date(doc.created_at).toISOString(),
    updatedAt: new Date(doc.updated_at).toISOString(),
  };
}
