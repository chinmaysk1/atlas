import { describe, expect, it } from 'vitest';
import { fitBudget, MCP_MAX_CHARS } from '../src/mcp/budget';

describe('fitBudget', () => {
  it('leaves small replies untouched', () => {
    const d = { a: [1, 2, 3], b: 'hi' };
    expect(fitBudget(d)).toBe(d);
  });
  it('shortens long strings and halves the biggest list, marking what it dropped', () => {
    const d = { text: 'x'.repeat(50_000), items: Array.from({ length: 500 }, (_, i) => ({ id: i, note: 'n'.repeat(100) })), small: [1, 2] };
    const out = fitBudget(d);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(MCP_MAX_CHARS);
    expect(out.small).toEqual([1, 2]);
    expect(out.items.length).toBeLessThan(500);
    expect((out as { itemsOmitted?: number }).itemsOmitted).toBe(500 - out.items.length);
    expect((out as { truncated?: boolean }).truncated).toBe(true);
    expect(out.items[0]).toMatchObject({ id: 0 }); // the head of the list survives
  });
  it('copes with deep nesting and huge single strings', () => {
    const out = fitBudget({ a: { b: { c: 'y'.repeat(100_000) } } }, 2000);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(2000);
  });
});
