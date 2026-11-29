import { describe, expect, it } from 'vitest';
import { CHUNK_MAX, chunkPages, chunkText } from '../src/services/chunk';

describe('chunkText', () => {
  it('returns nothing for empty text and one chunk for a short one', () => {
    expect(chunkText('  \n\n ')).toEqual([]);
    expect(chunkText('hello\n\nworld')).toEqual([{ page: null, text: 'hello\n\nworld' }]);
  });
  it('packs paragraphs up to about 1.2k and never exceeds the max, even for one huge paragraph', () => {
    const paras = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}. ${'word '.repeat(60)}`).join('\n\n');
    const chunks = chunkText(paras);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(CHUNK_MAX);
    const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
    expect(squash(chunks.map((c) => c.text).join(' '))).toBe(squash(paras));
    const huge = chunkText('Sentence one. '.repeat(1000));
    expect(huge.length).toBeGreaterThan(5);
    for (const c of huge) expect(c.text.length).toBeLessThanOrEqual(CHUNK_MAX);
  });
  it('a chunk never spans two pages', () => {
    const chunks = chunkPages([
      { page: 1, text: 'first page text' },
      { page: 2, text: 'second page text' },
    ]);
    expect(chunks).toEqual([
      { page: 1, text: 'first page text' },
      { page: 2, text: 'second page text' },
    ]);
  });
});
