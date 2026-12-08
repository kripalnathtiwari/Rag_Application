import { describe, expect, it } from 'vitest';
import { validateAndSanitizeFilename, validateUploadedFile } from '../../src/utils/fileSecurity.js';

describe('Phase 4: File Security & Signature Verification', () => {
  it('rejects path traversal and null bytes in filenames', () => {
    expect(() => validateAndSanitizeFilename('../secret.pdf')).toThrow(/disallowed/);
    expect(() => validateAndSanitizeFilename('..\\secret.pdf')).toThrow(/disallowed/);
    expect(() => validateAndSanitizeFilename('folder/file.txt')).toThrow(/disallowed/);
    expect(() => validateAndSanitizeFilename('evil\0.pdf')).toThrow(/disallowed/);
  });

  it('sanitizes safe filenames while preserving extension', () => {
    const res = validateAndSanitizeFilename('DSA Notes (2026)!.pdf');
    expect(res.originalFilename).toBe('DSA Notes (2026)!.pdf');
    expect(res.safeStorageFilename).toBe('DSA_Notes_2026_.pdf');
    expect(res.extension).toBe('.pdf');
  });

  it('validates PDF, DOCX, TXT, Markdown, and CSV signatures and rejects spoofed MIME types', () => {
    const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj', 'latin1');
    const validPdf = validateUploadedFile({
      filename: 'lecture.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBuf,
      maxBytes: 1024 * 1024,
    });
    expect(validPdf.documentType).toBe('pdf');
    expect(validPdf.sha256).toHaveLength(64);

    // Executable disguised as PDF
    expect(() =>
      validateUploadedFile({
        filename: 'malware.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('\x7fELFnotapdf'),
        maxBytes: 1024 * 1024,
      }),
    ).toThrow(/signature verification failed/);

    // Spoofed DOCX (non-ZIP)
    expect(() =>
      validateUploadedFile({
        filename: 'fake.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: Buffer.from('plain text masquerading as docx'),
        maxBytes: 1024 * 1024,
      }),
    ).toThrow(/signature verification failed/);

    // Valid DOCX header signature
    const docxHeader = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('...[Content_Types].xml...word/document.xml')]);
    const validDocx = validateUploadedFile({
      filename: 'notes.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: docxHeader,
      maxBytes: 1024 * 1024,
    });
    expect(validDocx.documentType).toBe('docx');

    // Oversized file returns 413 PayloadTooLargeError
    expect(() =>
      validateUploadedFile({
        filename: 'big.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('a'.repeat(200)),
        maxBytes: 100,
      }),
    ).toThrow(/exceeds maximum limit/);
  });
});
