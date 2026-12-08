import { randomUUID } from 'node:crypto';
import { getEnv } from '../../config/env.js';
import { getLogger } from '../../config/logger.js';
import { resolveCourseAccess } from '../../middleware/authorize.js';
import type { IngestionQueueClient } from '../../queues/ingestion.queue.js';
import type { AuthenticatedUser } from '../../types/common.js';
import { recordAuditLog } from '../../utils/audit.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { validateUploadedFile } from '../../utils/fileSecurity.js';
import type { AuthRepository } from '../auth/auth.repository.js';
import { buildDocumentStorageKey } from '../storage/storage.service.js';
import type { StorageProvider } from '../storage/storage.types.js';
import type { DocumentsRepository } from './documents.repository.js';
import { toDocumentDto, type DocumentDto } from './documents.types.js';
import type { ListDocumentsQuery, UploadDocumentBody } from './documents.validation.js';

export class DocumentsService {
  constructor(
    private readonly repo: DocumentsRepository,
    private readonly storage: StorageProvider,
    private readonly queue: IngestionQueueClient,
    private readonly authRepo: Pick<AuthRepository, 'getUserCourseIds'>,
  ) {}

  async uploadDocument(params: {
    user: AuthenticatedUser;
    file: { originalname: string; mimetype: string; buffer: Buffer };
    body: UploadDocumentBody;
    ipAddress?: string;
  }): Promise<{ document: DocumentDto; jobId: string }> {
    const env = getEnv();
    const logger = getLogger();
    const courseId = params.body.courseId ?? null;

    await resolveCourseAccess(this.authRepo, params.user, courseId ?? undefined);

    const validated = validateUploadedFile({
      filename: params.file.originalname,
      mimeType: params.file.mimetype,
      buffer: params.file.buffer,
      maxBytes: env.MAX_UPLOAD_MB * 1024 * 1024,
    });

    const existing = await this.repo.findBySha256(params.user.tenantId, courseId, validated.sha256);
    if (existing) {
      throw new ConflictError(
        `Duplicate document detected (matches existing document '${existing.original_filename}' with ID ${existing.id})`,
      );
    }

    const documentId = randomUUID();
    const storageKey = buildDocumentStorageKey(params.user.tenantId, documentId, validated.safeStorageFilename);

    await this.storage.uploadObject({
      key: storageKey,
      body: params.file.buffer,
      contentType: validated.canonicalMimeType,
      metadata: {
        tenantId: params.user.tenantId,
        documentId,
        sha256: validated.sha256,
      },
    });

    let created;
    try {
      created = await this.repo.createDocument({
        id: documentId,
        tenantId: params.user.tenantId,
        courseId,
        uploadedBy: params.user.userId,
        title: params.body.title ?? validated.originalFilename,
        originalFilename: validated.originalFilename,
        mimeType: validated.canonicalMimeType,
        byteSize: params.file.buffer.length,
        sha256: validated.sha256,
        storageKey,
        metadata: params.body.metadata ?? {},
      });
    } catch (err) {
      // Compensating cleanup if DB insert fails (e.g. concurrent duplicate race)
      await this.storage.deleteObject(storageKey).catch((cleanupErr) => {
        logger.error({ err: cleanupErr, storageKey }, 'Failed compensating R2 object cleanup');
      });
      if (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === '23505') {
        throw new ConflictError('Duplicate document already exists');
      }
      throw err;
    }

    const jobId = await this.queue.enqueueDocumentIngestion({
      documentId: created.id,
      tenantId: params.user.tenantId,
      courseId,
      storageKey,
      mimeType: created.mime_type,
      originalFilename: created.original_filename,
    });

    await recordAuditLog({
      tenantId: params.user.tenantId,
      userId: params.user.userId,
      action: 'document.upload',
      resourceType: 'document',
      resourceId: created.id,
      ipAddress: params.ipAddress,
      metadata: { courseId, byteSize: created.byte_size, jobId },
    }).catch(() => undefined);

    return {
      document: toDocumentDto(created),
      jobId,
    };
  }

  async listDocuments(user: AuthenticatedUser, query: ListDocumentsQuery) {
    const decision = await resolveCourseAccess(this.authRepo, user, query.courseId);
    const result = await this.repo.listDocuments({
      tenantId: user.tenantId,
      courseId: query.courseId,
      allowedCourseIds: decision.allowedCourseIds,
      status: query.status,
      limit: query.limit,
      offset: query.offset,
    });

    return {
      documents: result.documents.map(toDocumentDto),
      pagination: {
        total: result.total,
        limit: query.limit,
        offset: query.offset,
      },
    };
  }

  async getDocument(user: AuthenticatedUser, documentId: string): Promise<DocumentDto> {
    const doc = await this.repo.findById(user.tenantId, documentId);
    if (!doc) {
      throw new NotFoundError('Document not found');
    }

    const decision = await resolveCourseAccess(this.authRepo, user, doc.course_id ?? undefined);
    if (decision.restricted && (!doc.course_id || !decision.allowedCourseIds?.includes(doc.course_id))) {
      throw new ForbiddenError('Access denied for this document');
    }

    return toDocumentDto(doc);
  }

  async deleteDocument(user: AuthenticatedUser, documentId: string, ipAddress?: string): Promise<void> {
    const existing = await this.repo.findById(user.tenantId, documentId);
    if (!existing) {
      throw new NotFoundError('Document not found');
    }

    const decision = await resolveCourseAccess(this.authRepo, user, existing.course_id ?? undefined);
    if (decision.restricted && (!existing.course_id || !decision.allowedCourseIds?.includes(existing.course_id))) {
      throw new ForbiddenError('Access denied for this document');
    }

    const deleted = await this.repo.deleteDocument(user.tenantId, documentId);
    if (!deleted) {
      throw new NotFoundError('Document not found');
    }

    await this.storage.deleteObject(deleted.storage_key);

    await recordAuditLog({
      tenantId: user.tenantId,
      userId: user.userId,
      action: 'document.delete',
      resourceType: 'document',
      resourceId: documentId,
      ipAddress,
      metadata: { storageKey: deleted.storage_key },
    }).catch(() => undefined);
  }

  async reprocessDocument(
    user: AuthenticatedUser,
    documentId: string,
    ipAddress?: string,
  ): Promise<{ document: DocumentDto; jobId: string }> {
    const existing = await this.repo.findById(user.tenantId, documentId);
    if (!existing) {
      throw new NotFoundError('Document not found');
    }

    const decision = await resolveCourseAccess(this.authRepo, user, existing.course_id ?? undefined);
    if (decision.restricted && (!existing.course_id || !decision.allowedCourseIds?.includes(existing.course_id))) {
      throw new ForbiddenError('Access denied for this document');
    }

    const updated = await this.repo.markQueuedForReprocess(user.tenantId, documentId);
    if (!updated) {
      throw new NotFoundError('Document not found');
    }

    const jobId = await this.queue.enqueueDocumentIngestion({
      documentId: updated.id,
      tenantId: user.tenantId,
      courseId: updated.course_id,
      storageKey: updated.storage_key,
      mimeType: updated.mime_type,
      originalFilename: updated.original_filename,
      reprocess: true,
    });

    await recordAuditLog({
      tenantId: user.tenantId,
      userId: user.userId,
      action: 'document.reprocess',
      resourceType: 'document',
      resourceId: documentId,
      ipAddress,
      metadata: { jobId },
    }).catch(() => undefined);

    return {
      document: toDocumentDto(updated),
      jobId,
    };
  }
}
