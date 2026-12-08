import type { ExtractedPage } from './ingestion.types.js';

export interface OcrProvider {
  readonly name: string;
  extractTextFromScannedPdf(buffer: Buffer, filename: string): Promise<ExtractedPage[]>;
}

export class DisabledOcrProvider implements OcrProvider {
  readonly name = 'none';

  async extractTextFromScannedPdf(_buffer: Buffer, _filename: string): Promise<ExtractedPage[]> {
    return [];
  }
}

export class ScannedPdfNotSupportedError extends Error {
  constructor(filename: string, ocrProvider: string) {
    super(
      `Document '${filename}' appears to be a scanned or image-only PDF with insufficient extractable text, and OCR provider '${ocrProvider}' did not yield readable text.`,
    );
    this.name = 'ScannedPdfNotSupportedError';
  }
}
