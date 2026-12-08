import { createHash } from 'node:crypto';
import path from 'node:path';
import { PayloadTooLargeError, UnsupportedMediaTypeError, ValidationError } from './errors.js';

export type SupportedDocumentType = 'pdf' | 'docx' | 'txt' | 'markdown' | 'csv';

const EXTENSION_TO_TYPE: Record<string, SupportedDocumentType> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.txt': 'txt',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.csv': 'csv',
};

const ALLOWED_MIMES: Record<SupportedDocumentType, Set<string>> = {
  pdf: new Set(['application/pdf']),
  docx: new Set([
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/octet-stream', // only accepted if DOCX magic & internal ZIP markers verify
  ]),
  txt: new Set(['text/plain']),
  markdown: new Set(['text/markdown', 'text/x-markdown', 'text/plain']),
  csv: new Set(['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel']),
};

const CANONICAL_MIME: Record<SupportedDocumentType, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  markdown: 'text/markdown',
  csv: 'text/csv',
};

export function computeSha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function validateAndSanitizeFilename(rawFilename: string): {
  originalFilename: string;
  safeStorageFilename: string;
  extension: string;
} {
  if (!rawFilename || typeof rawFilename !== 'string') {
    throw new ValidationError('Filename is required');
  }

  // Reject null bytes, path separators, or traversal sequences explicitly
  if (
    rawFilename.includes('\0') ||
    rawFilename.includes('..') ||
    rawFilename.includes('/') ||
    rawFilename.includes('\\')
  ) {
    throw new ValidationError('Filename contains disallowed path traversal or control characters');
  }

  const trimmed = rawFilename.trim();
  const base = path.basename(trimmed);
  if (!base || base.startsWith('.')) {
    throw new ValidationError('Invalid filename');
  }

  const ext = path.extname(base).toLowerCase();
  if (!ext || !(ext in EXTENSION_TO_TYPE)) {
    throw new UnsupportedMediaTypeError('Unsupported file extension. Supported types: PDF, DOCX, TXT, Markdown, CSV');
  }

  const nameWithoutExt = base.slice(0, base.length - ext.length);
  const sanitizedStem = nameWithoutExt.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_').slice(0, 120);
  if (!sanitizedStem) {
    throw new ValidationError('Filename does not contain valid characters');
  }

  return {
    originalFilename: base.slice(0, 255),
    safeStorageFilename: `${sanitizedStem}${ext}`,
    extension: ext,
  };
}

function isLikelyUtf8Text(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  // Reject binary null bytes or known binary signatures (PDF, ZIP, ELF, PE/MZ, PNG, JPEG)
  for (let i = 0; i < Math.min(buffer.length, 8192); i++) {
    if (buffer[i] === 0) {
      return false;
    }
  }
  const header4 = buffer.subarray(0, 4).toString('hex');
  if (
    header4 === '25504446' || // %PDF
    header4 === '504b0304' || // PK..
    header4 === '7f454c46' || // ELF
    header4 === '89504e47' // PNG
  ) {
    return false;
  }

  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function isDocxBuffer(buffer: Buffer): boolean {
  // DOCX is a ZIP container starting with PK\x03\x04 and containing word/ or [Content_Types].xml
  if (buffer.length < 30) return false;
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
    return false;
  }
  return buffer.includes(Buffer.from('word/')) || buffer.includes(Buffer.from('[Content_Types].xml'));
}

function isPdfBuffer(buffer: Buffer): boolean {
  if (buffer.length < 5) return false;
  // Allow optional leading whitespace/BOM before %PDF-
  const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1');
  return head.includes('%PDF-');
}

export function validateUploadedFile(params: {
  filename: string;
  mimeType: string;
  buffer: Buffer;
  maxBytes: number;
}): {
  documentType: SupportedDocumentType;
  canonicalMimeType: string;
  originalFilename: string;
  safeStorageFilename: string;
  sha256: string;
} {
  if (!params.buffer || params.buffer.length === 0) {
    throw new ValidationError('Uploaded file is empty');
  }

  if (params.buffer.length > params.maxBytes) {
    throw new PayloadTooLargeError(
      `File size exceeds maximum limit of ${Math.round(params.maxBytes / (1024 * 1024))} MB`,
    );
  }

  const { originalFilename, safeStorageFilename, extension } = validateAndSanitizeFilename(params.filename);
  const documentType = EXTENSION_TO_TYPE[extension]!;
  const normalizedMime = params.mimeType.split(';')[0]!.trim().toLowerCase();

  if (!ALLOWED_MIMES[documentType].has(normalizedMime)) {
    throw new UnsupportedMediaTypeError(
      `MIME type '${normalizedMime}' does not match expected file type '${documentType}'`,
    );
  }

  // Magic-byte / content signature verification
  if (documentType === 'pdf' && !isPdfBuffer(params.buffer)) {
    throw new UnsupportedMediaTypeError('File signature verification failed: invalid PDF header');
  }
  if (documentType === 'docx' && !isDocxBuffer(params.buffer)) {
    throw new UnsupportedMediaTypeError('File signature verification failed: invalid DOCX archive');
  }
  if ((documentType === 'txt' || documentType === 'markdown' || documentType === 'csv') && !isLikelyUtf8Text(params.buffer)) {
    throw new UnsupportedMediaTypeError(`File signature verification failed: invalid ${documentType.toUpperCase()} text encoding`);
  }

  return {
    documentType,
    canonicalMimeType: CANONICAL_MIME[documentType],
    originalFilename,
    safeStorageFilename,
    sha256: computeSha256(params.buffer),
  };
}
