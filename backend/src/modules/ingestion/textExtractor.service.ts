import mammoth from 'mammoth';
import { parse as parseCsv } from 'csv-parse/sync';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { DisabledOcrProvider, ScannedPdfNotSupportedError, type OcrProvider } from './ocr.provider.js';
import type { ExtractedPage, ExtractionResult } from './ingestion.types.js';
import { UnsupportedMediaTypeError } from '../../utils/errors.js';

const MIN_CHARS_PER_PAGE_FOR_TEXT_PDF = 20;

export function cleanTextBlock(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u00AD\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Removes repeated top/bottom header and footer lines across multi-page documents.
 */
export function removeRepeatedHeadersAndFooters(pages: ExtractedPage[]): ExtractedPage[] {
  if (pages.length < 3) {
    return pages.map((p) => ({ ...p, text: cleanTextBlock(p.text) })).filter((p) => p.text.length > 0);
  }

  const firstLineCounts = new Map<string, number>();
  const lastLineCounts = new Map<string, number>();

  const splitPages = pages.map((page) => {
    const lines = cleanTextBlock(page.text)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length >= 3) {
      const first = lines[0]!;
      const last = lines[lines.length - 1]!;
      if (first.length <= 120) {
        firstLineCounts.set(first, (firstLineCounts.get(first) ?? 0) + 1);
      }
      if (last.length <= 120) {
        lastLineCounts.set(last, (lastLineCounts.get(last) ?? 0) + 1);
      }
    }
    return { pageNumber: page.pageNumber, lines };
  });

  const threshold = Math.ceil(pages.length * 0.6);

  return splitPages
    .map(({ pageNumber, lines }) => {
      const filtered = [...lines];
      if (filtered.length >= 3 && (firstLineCounts.get(filtered[0]!) ?? 0) >= threshold) {
        filtered.shift();
      }
      if (filtered.length >= 2 && (lastLineCounts.get(filtered[filtered.length - 1]!) ?? 0) >= threshold) {
        filtered.pop();
      }
      return {
        pageNumber,
        text: cleanTextBlock(filtered.join('\n')),
      };
    })
    .filter((p) => p.text.length > 0);
}

export class TextExtractorService {
  constructor(private readonly ocrProvider: OcrProvider = new DisabledOcrProvider()) {}

  async extract(params: {
    buffer: Buffer;
    mimeType: string;
    filename: string;
  }): Promise<ExtractionResult> {
    const mime = params.mimeType.toLowerCase();
    const ext = params.filename.toLowerCase();

    if (mime === 'application/pdf' || ext.endsWith('.pdf')) {
      return this.extractPdf(params.buffer, params.filename);
    }

    if (
      mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      ext.endsWith('.docx')
    ) {
      const result = await mammoth.extractRawText({ buffer: params.buffer });
      const cleaned = cleanTextBlock(result.value ?? '');
      return {
        pages: cleaned ? [{ pageNumber: null, text: cleaned }] : [],
        pageCount: 1,
        isScannedPdf: false,
        ocrApplied: false,
      };
    }

    if (mime === 'text/csv' || mime === 'application/csv' || ext.endsWith('.csv')) {
      const rawCsv = params.buffer.toString('utf8');
      const rows = parseCsv(rawCsv, {
        skip_empty_lines: true,
        relax_column_count: true,
      }) as string[][];

      if (rows.length === 0) {
        return { pages: [], pageCount: 1, isScannedPdf: false, ocrApplied: false };
      }

      const headers = rows[0] ?? [];
      const formattedRows =
        rows.length > 1
          ? rows.slice(1).map((row, idx) => {
              const pairs = row.map((cell, colIdx) => {
                const header = headers[colIdx]?.trim() || `col_${colIdx + 1}`;
                return `${header}: ${String(cell).trim()}`;
              });
              return `Row ${idx + 1}: ${pairs.join(' | ')}`;
            })
          : [headers.join(' | ')];

      const cleaned = cleanTextBlock(formattedRows.join('\n'));
      return {
        pages: cleaned ? [{ pageNumber: null, text: cleaned }] : [],
        pageCount: 1,
        isScannedPdf: false,
        ocrApplied: false,
      };
    }

    if (
      mime === 'text/plain' ||
      mime === 'text/markdown' ||
      mime === 'text/x-markdown' ||
      ext.endsWith('.txt') ||
      ext.endsWith('.md') ||
      ext.endsWith('.markdown')
    ) {
      const cleaned = cleanTextBlock(params.buffer.toString('utf8'));
      return {
        pages: cleaned ? [{ pageNumber: null, text: cleaned }] : [],
        pageCount: 1,
        isScannedPdf: false,
        ocrApplied: false,
      };
    }

    throw new UnsupportedMediaTypeError(`Unsupported MIME type for extraction: ${params.mimeType}`);
  }

  private async extractPdf(buffer: Buffer, filename: string): Promise<ExtractionResult> {
    const loadingTask = getDocument({
      data: new Uint8Array(buffer),
      useWorkerFetch: false,
      verbosity: 0,
    });

    const pdfDoc = await loadingTask.promise;
    const rawPages: ExtractedPage[] = [];
    let totalExtractedChars = 0;

    try {
      for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
        const page = await pdfDoc.getPage(pageNum);
        const content = await page.getTextContent();
        const pageText = content.items
          .map((item) => ('str' in item ? item.str : ''))
          .join(' ');
        const cleaned = cleanTextBlock(pageText);
        totalExtractedChars += cleaned.length;
        rawPages.push({ pageNumber: pageNum, text: cleaned });
      }
    } finally {
      await pdfDoc.cleanup().catch(() => undefined);
      await loadingTask.destroy().catch(() => undefined);
    }

    const avgCharsPerPage = pdfDoc.numPages > 0 ? totalExtractedChars / pdfDoc.numPages : 0;
    const looksScanned = pdfDoc.numPages > 0 && avgCharsPerPage < MIN_CHARS_PER_PAGE_FOR_TEXT_PDF;

    if (looksScanned) {
      const ocrPages = await this.ocrProvider.extractTextFromScannedPdf(buffer, filename);
      const cleanedOcrPages = removeRepeatedHeadersAndFooters(ocrPages);
      if (cleanedOcrPages.length === 0) {
        throw new ScannedPdfNotSupportedError(filename, this.ocrProvider.name);
      }
      return {
        pages: cleanedOcrPages,
        pageCount: pdfDoc.numPages,
        isScannedPdf: true,
        ocrApplied: true,
      };
    }

    const cleanedPages = removeRepeatedHeadersAndFooters(rawPages);
    return {
      pages: cleanedPages,
      pageCount: pdfDoc.numPages,
      isScannedPdf: false,
      ocrApplied: false,
    };
  }
}
