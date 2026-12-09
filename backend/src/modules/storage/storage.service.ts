import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getEnv } from '../../config/env.js';
import { PostgresStorageService } from './postgresStorage.service.js';
import type { StorageObjectMetadata, StorageProvider, UploadObjectInput } from './storage.types.js';

export class R2StorageService implements StorageProvider {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(options?: {
    endpoint?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    bucket?: string;
    client?: S3Client;
  }) {
    const env = getEnv();
    this.bucket = options?.bucket ?? env.R2_BUCKET ?? '';
    this.client =
      options?.client ??
      new S3Client({
        region: 'auto',
        endpoint: options?.endpoint ?? env.R2_ENDPOINT ?? '',
        credentials: {
          accessKeyId: options?.accessKeyId ?? env.R2_ACCESS_KEY_ID ?? '',
          secretAccessKey: options?.secretAccessKey ?? env.R2_SECRET_ACCESS_KEY ?? '',
        },
        forcePathStyle: true,
      });
  }

  async uploadObject(input: UploadObjectInput): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
        Metadata: input.metadata,
      }),
    );
  }

  async downloadObject(key: string): Promise<Buffer> {
    const response = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );

    if (!response.Body) {
      throw new Error(`Storage object body missing for key: ${key}`);
    }

    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
  }

  async headObject(key: string): Promise<StorageObjectMetadata | null> {
    try {
      const head = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
      return {
        key,
        contentLength: head.ContentLength,
        contentType: head.ContentType,
        etag: head.ETag,
      };
    } catch (err: unknown) {
      if (
        typeof err === 'object' &&
        err !== null &&
        '$metadata' in err &&
        (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404
      ) {
        return null;
      }
      throw err;
    }
  }

  async getPresignedDownloadUrl(key: string, expiresInSeconds = 300): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });
    return getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
  }
}

export function buildDocumentStorageKey(tenantId: string, documentId: string, safeFilename: string): string {
  return `tenants/${tenantId}/documents/${documentId}/${safeFilename}`;
}

export function createStorageProviderFromEnv(): StorageProvider {
  const env = getEnv();
  if (env.STORAGE_PROVIDER === 'r2') {
    return new R2StorageService();
  }
  return new PostgresStorageService();
}
