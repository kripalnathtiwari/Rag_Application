import { createHash } from 'node:crypto';
import { getEncoding, type Tiktoken } from 'js-tiktoken';
import type { ChunkingOptions, DocumentChunkDraft, ExtractedPage } from './ingestion.types.js';

let encoder: Tiktoken | null = null;

function getEncoder(): Tiktoken {
  if (!encoder) {
    encoder = getEncoding('cl100k_base');
  }
  return encoder;
}

export function countTokens(text: string): number {
  if (!text) return 0;
  return getEncoder().encode(text).length;
}

function splitLongTextBySentencesOrTokens(text: string, maxTokens: number): string[] {
  if (countTokens(text) <= maxTokens) {
    return [text];
  }

  // Try sentence-level splitting first
  const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 0);
  const units: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (countTokens(sentence) > maxTokens) {
      if (current) {
        units.push(current.trim());
        current = '';
      }
      // Hard token slice for extraordinarily long single sentences/blobs
      const enc = getEncoder();
      const tokens = enc.encode(sentence);
      for (let i = 0; i < tokens.length; i += maxTokens) {
        const slice = enc.decode(tokens.slice(i, i + maxTokens)).trim();
        if (slice) units.push(slice);
      }
      continue;
    }

    const candidate = current ? `${current} ${sentence}` : sentence;
    if (countTokens(candidate) <= maxTokens) {
      current = candidate;
    } else {
      if (current) units.push(current.trim());
      current = sentence;
    }
  }

  if (current.trim()) {
    units.push(current.trim());
  }

  return units;
}

function splitIntoParagraphUnits(text: string, maxTokens: number): string[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const units: string[] = [];
  for (const para of paragraphs) {
    // Keep Markdown heading attached to the immediately following paragraph if possible
    if (countTokens(para) <= maxTokens) {
      units.push(para);
    } else {
      units.push(...splitLongTextBySentencesOrTokens(para, maxTokens));
    }
  }
  return units;
}

function isHeading(block: string): boolean {
  return /^#{1,6}\s+\S/.test(block.trim());
}

export class ChunkerService {
  chunkPages(params: {
    pages: ExtractedPage[];
    documentId: string;
    tenantId: string;
    courseId: string | null;
    sourceFilename: string;
    documentMetadata: Record<string, unknown>;
    options: ChunkingOptions;
  }): DocumentChunkDraft[] {
    const { chunkSizeTokens, chunkOverlapTokens } = params.options;

    if (chunkSizeTokens <= 0) {
      throw new Error('chunkSizeTokens must be positive');
    }
    if (chunkOverlapTokens < 0 || chunkOverlapTokens >= chunkSizeTokens) {
      throw new Error('chunkOverlapTokens must be >= 0 and < chunkSizeTokens');
    }

    // Build atomic paragraph units annotated with source pageNumber
    const units: Array<{ text: string; tokens: number; pageNumber: number | null }> = [];
    for (const page of params.pages) {
      const pageUnits = splitIntoParagraphUnits(page.text, chunkSizeTokens);
      for (const text of pageUnits) {
        units.push({
          text,
          tokens: countTokens(text),
          pageNumber: page.pageNumber,
        });
      }
    }

    if (units.length === 0) {
      return [];
    }

    const chunks: DocumentChunkDraft[] = [];
    let startIdx = 0;

    while (startIdx < units.length) {
      let currentTokens = 0;
      let endIdx = startIdx;
      const selectedUnits: typeof units = [];

      while (endIdx < units.length) {
        const next = units[endIdx]!;
        const separatorTokens = selectedUnits.length > 0 ? 1 : 0;
        if (selectedUnits.length > 0 && currentTokens + next.tokens + separatorTokens > chunkSizeTokens) {
          break;
        }
        // Avoid ending a chunk with a dangling markdown heading if we can start the next chunk with it instead
        if (
          selectedUnits.length > 0 &&
          isHeading(next.text) &&
          endIdx + 1 < units.length &&
          currentTokens + next.tokens + units[endIdx + 1]!.tokens > chunkSizeTokens
        ) {
          break;
        }
        selectedUnits.push(next);
        currentTokens += next.tokens + separatorTokens;
        endIdx++;
      }

      const content = selectedUnits.map((u) => u.text).join('\n\n').trim();
      const firstPage = selectedUnits[0]?.pageNumber ?? null;
      const lastPage = selectedUnits[selectedUnits.length - 1]?.pageNumber ?? null;
      const chunkIndex = chunks.length;

      if (content.length > 0) {
        const contentSha256 = createHash('sha256').update(content).digest('hex');
        chunks.push({
          documentId: params.documentId,
          tenantId: params.tenantId,
          courseId: params.courseId,
          chunkIndex,
          content,
          contentSha256,
          tokenCount: countTokens(content),
          pageNumber: firstPage,
          sourceFilename: params.sourceFilename,
          metadata: {
            ...params.documentMetadata,
            sourceFilename: params.sourceFilename,
            pageStart: firstPage,
            pageEnd: lastPage,
          },
        });
      }

      if (endIdx >= units.length) {
        break;
      }

      // Compute overlap start index walking backwards up to chunkOverlapTokens
      if (chunkOverlapTokens === 0) {
        startIdx = endIdx;
      } else {
        let overlapTokens = 0;
        let nextStartIdx = endIdx;
        while (nextStartIdx > startIdx + 1) {
          const prevUnit = units[nextStartIdx - 1]!;
          if (overlapTokens + prevUnit.tokens > chunkOverlapTokens) {
            break;
          }
          overlapTokens += prevUnit.tokens;
          nextStartIdx--;
        }
        // Ensure forward progress
        startIdx = nextStartIdx <= startIdx ? endIdx : nextStartIdx;
      }
    }

    return chunks;
  }
}
