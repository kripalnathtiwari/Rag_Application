import { describe, expect, it } from 'vitest';
import {
  cleanTextBlock,
  removeRepeatedHeadersAndFooters,
  TextExtractorService,
} from '../../src/modules/ingestion/textExtractor.service.js';
import { ChunkerService, countTokens } from '../../src/modules/ingestion/chunker.service.js';
import { ScannedPdfNotSupportedError } from '../../src/modules/ingestion/ocr.provider.js';

describe('Phase 5: Text Extraction & Intelligent Chunking', () => {
  it('cleans excessive whitespace, artifacts, and repeated headers/footers across pages', () => {
    const raw = cleanTextBlock('Hello\u0000   world\r\n\r\n\r\n\r\nNext   line\u00AD');
    expect(raw).toBe('Hello world\n\nNext line');

    const cleanedPages = removeRepeatedHeadersAndFooters([
      { pageNumber: 1, text: 'ACME CONFIDENTIAL\nPage 1 body content about algorithms.\nCopyright 2026' },
      { pageNumber: 2, text: 'ACME CONFIDENTIAL\nPage 2 body content about trees.\nCopyright 2026' },
      { pageNumber: 3, text: 'ACME CONFIDENTIAL\nPage 3 body content about graphs.\nCopyright 2026' },
    ]);

    expect(cleanedPages).toHaveLength(3);
    expect(cleanedPages[0]!.text).toBe('Page 1 body content about algorithms.');
    expect(cleanedPages[1]!.text).toBe('Page 2 body content about trees.');
    expect(cleanedPages[2]!.text).toBe('Page 3 body content about graphs.');
  });

  it('extracts Markdown and CSV cleanly', async () => {
    const extractor = new TextExtractorService();

    const mdRes = await extractor.extract({
      buffer: Buffer.from('# Binary Search\n\nBinary search divides the sorted array in half.'),
      mimeType: 'text/markdown',
      filename: 'algo.md',
    });
    expect(mdRes.pages[0]!.text).toContain('# Binary Search');

    const csvRes = await extractor.extract({
      buffer: Buffer.from('algorithm,complexity\nBinary Search,O(log n)\nMerge Sort,O(n log n)'),
      mimeType: 'text/csv',
      filename: 'complexities.csv',
    });
    expect(csvRes.pages[0]!.text).toContain('Row 1: algorithm: Binary Search | complexity: O(log n)');
    expect(csvRes.pages[0]!.text).toContain('Row 2: algorithm: Merge Sort | complexity: O(n log n)');
  });

  it('chunks pages preserving token bounds, overlap, page numbers, and metadata', () => {
    const chunker = new ChunkerService();
    const longPara = Array.from({ length: 40 }, (_, i) => `Sentence number ${i + 1} explains binary search trees and balancing invariants clearly.`).join(' ');

    const chunks = chunker.chunkPages({
      pages: [
        { pageNumber: 1, text: `# Introduction\n\n${longPara}` },
        { pageNumber: 2, text: `# Advanced Topics\n\n${longPara}` },
      ],
      documentId: 'doc-1',
      tenantId: 'tenant-1',
      courseId: 'cs-101',
      sourceFilename: 'dsa.pdf',
      documentMetadata: { author: 'Dr. Ada' },
      options: { chunkSizeTokens: 200, chunkOverlapTokens: 40 },
    });

    expect(chunks.length).toBeGreaterThan(2);
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]!;
      expect(c.chunkIndex).toBe(i);
      expect(c.tenantId).toBe('tenant-1');
      expect(c.documentId).toBe('doc-1');
      expect(c.courseId).toBe('cs-101');
      expect(c.tokenCount).toBeLessThanOrEqual(220); // within tight bound around 200
      expect(c.pageNumber).toBeGreaterThanOrEqual(1);
      expect(c.metadata.sourceFilename).toBe('dsa.pdf');
      expect(c.metadata.author).toBe('Dr. Ada');
      expect(c.contentSha256).toHaveLength(64);
    }
    expect(countTokens('hello world')).toBe(2);
  });

  it('defines explicit ScannedPdfNotSupportedError when OCR yields nothing', () => {
    const err = new ScannedPdfNotSupportedError('scan.pdf', 'none');
    expect(err.message).toContain('scanned or image-only PDF');
  });
});
