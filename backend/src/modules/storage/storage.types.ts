export interface UploadObjectInput {
  key: string;
  body: Buffer;
  contentType: string;
  metadata?: Record<string, string>;
}

export interface StorageObjectMetadata {
  key: string;
  contentLength?: number;
  contentType?: string;
  etag?: string;
}

export interface StorageProvider {
  uploadObject(input: UploadObjectInput): Promise<void>;
  downloadObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
  headObject(key: string): Promise<StorageObjectMetadata | null>;
  getPresignedDownloadUrl(key: string, expiresInSeconds?: number): Promise<string>;
}
