import { describe, expect, it } from 'vitest';
import { edgeScroll, gapAt, reorderSort } from './reorder';

describe('edgeScroll (a dragged row near a list edge scrolls it)', () => {
  it('still in the middle, scrolling near or past an edge, faster further out, capped', () => {
    expect(edgeScroll(100, 0, 200)).toBe(0);
    expect(edgeScroll(195, 0, 200)).toBeGreaterThan(0);
    expect(edgeScroll(5, 0, 200)).toBeLessThan(0);
    expect(edgeScroll(260, 0, 200)).toBe(10);
    expect(edgeScroll(-100, 0, 200)).toBe(-10);
  });
});

const rows = [
  { id: 'a', top: 0, bottom: 40 },
  { id: 'b', top: 40, bottom: 80 },
  { id: 'c', top: 80, bottom: 120 },
];

describe('gapAt (where a dragged row lands in its own list)', () => {
  it('above the first row goes first; below the last goes last', () => {
    expect(gapAt(rows, -10, 'b')).toEqual({ before: 'a', y: 0 });
    expect(gapAt(rows, 200, 'b')).toEqual({ before: null, y: 120 });
  });
  it("a row's top edge goes before it, its bottom edge before the next", () => {
    expect(gapAt(rows, 44, 'a')).toEqual({ before: 'b', y: 40 });
    expect(gapAt(rows, 78, 'a')).toEqual({ before: 'c', y: 80 });
    expect(gapAt(rows, 118, 'a')).toEqual({ before: null, y: 120 });
  });
  it("the middle of another row is a link, the middle of its own row isn't", () => {
    expect(gapAt(rows, 60, 'a')).toBe('link');
    expect(gapAt(rows, 60, 'b')).toEqual({ before: 'b', y: 40 });
  });
  it('an empty list', () => {
    expect(gapAt([], 10, 'a')).toEqual({ before: null, y: 10 });
  });
});

describe('reorderSort (the new sort value; highest sort is on top)', () => {
  const items = [
    { id: 'a', sort: 30 },
    { id: 'b', sort: 20 },
    { id: 'c', sort: 10 },
  ];
  it('to the top: above the first', () => expect(reorderSort(items, 'c', 'a')).toBe(31));
  it('to the bottom: below the last', () => expect(reorderSort(items, 'a', null)).toBe(9));
  it('between two: halfway', () => expect(reorderSort(items, 'a', 'c')).toBe(15));
  it('where it already is: no change', () => {
    expect(reorderSort(items, 'a', 'b')).toBeNull();
    expect(reorderSort(items, 'b', 'b')).toBeNull();
    expect(reorderSort(items, 'c', null)).toBeNull();
  });
  it('an unknown row: no change', () => {
    expect(reorderSort(items, 'x', 'a')).toBeNull();
    expect(reorderSort(items, 'a', 'x')).toBeNull();
  });
  it('a list of one: no change', () => expect(reorderSort([{ id: 'a', sort: 1 }], 'a', null)).toBeNull());
});
