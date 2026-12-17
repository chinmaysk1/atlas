import { describe, expect, it, vi } from 'vitest';
import { createHistory, historyKey, isTyping, type Entry } from './history';

/** A tiny "document": a list of values with set/unset steps, so undo/redo results are visible. */
function doc() {
  const vals: string[] = [];
  const add = (v: string): Entry => {
    vals.push(v);
    return { label: `add ${v}`, undo: () => void vals.splice(vals.lastIndexOf(v), 1), redo: () => void vals.push(v) };
  };
  return { vals, add };
}

describe('undo history', () => {
  it('undoes back to nothing and redoes forward again, in order', async () => {
    const h = createHistory();
    const d = doc();
    for (const v of ['a', 'b', 'c']) h.push(d.add(v));
    expect(await h.undo()).toBe(true);
    expect(d.vals).toEqual(['a', 'b']);
    await h.undo();
    await h.undo();
    expect(d.vals).toEqual([]);
    expect(await h.undo()).toBe(false);
    await h.redo();
    await h.redo();
    await h.redo();
    expect(d.vals).toEqual(['a', 'b', 'c']);
    expect(await h.redo()).toBe(false);
  });

  it('a new action clears the redo stack', async () => {
    const h = createHistory();
    const d = doc();
    h.push(d.add('a'));
    h.push(d.add('b'));
    await h.undo();
    expect(h.redoSize).toBe(1);
    h.push(d.add('c'));
    expect(h.redoSize).toBe(0);
    expect(await h.redo()).toBe(false);
    expect(d.vals).toEqual(['a', 'c']);
  });

  it('keeps at least 50 steps (default 100) and drops the oldest past the limit', async () => {
    const h = createHistory();
    const d = doc();
    for (let i = 0; i < 120; i++) h.push(d.add(String(i)));
    expect(h.undoSize).toBe(100);
    for (let i = 0; i < 100; i++) await h.undo();
    expect(d.vals).toEqual(Array.from({ length: 20 }, (_, i) => String(i)));
    expect(await h.undo()).toBe(false);
  });

  it('runs async steps one after another, even when pressed fast', async () => {
    const h = createHistory();
    const log: string[] = [];
    const slow = (name: string, ms: number): Entry => ({
      label: name,
      undo: () => new Promise<void>((r) => setTimeout(() => (log.push(`undo ${name}`), r()), ms)),
      redo: () => void log.push(`redo ${name}`),
    });
    h.push(slow('a', 5));
    h.push(slow('b', 30));
    const p1 = h.undo();
    const p2 = h.undo();
    await Promise.all([p1, p2]);
    expect(log).toEqual(['undo b', 'undo a']);
  });

  it('reports each step (and failures) through onDone', async () => {
    const onDone = vi.fn();
    const h = createHistory({ onDone });
    h.push({ label: 'ok', undo: () => undefined, redo: () => undefined });
    h.push({ label: 'bad', undo: () => Promise.reject(new Error('boom')), redo: () => undefined });
    expect(await h.undo()).toBe(false);
    expect(onDone).toHaveBeenLastCalledWith('undo', expect.objectContaining({ label: 'bad' }), expect.any(Error));
    expect(await h.undo()).toBe(true);
    expect(onDone).toHaveBeenLastCalledWith('undo', expect.objectContaining({ label: 'ok' }));
  });

  it('merges same-key entries pushed close together (one "edit" for a run of autosaves)', async () => {
    let t = 0;
    const h = createHistory({ now: () => t, mergeMs: 3000 });
    let text = '';
    const edit = (to: string): Entry => {
      const from = text;
      text = to;
      return { label: 'edit', key: 'edit:1', undo: () => void (text = from), redo: () => void (text = to) };
    };
    h.push(edit('h'));
    t = 1000;
    h.push(edit('he'));
    t = 2000;
    h.push(edit('hey'));
    expect(h.undoSize).toBe(1);
    t = 9000;
    h.push(edit('hey!'));
    expect(h.undoSize).toBe(2);
    await h.undo();
    expect(text).toBe('hey');
    await h.undo();
    expect(text).toBe('');
    await h.redo();
    expect(text).toBe('hey');
  });

  it('group() makes one entry that undoes in reverse and redoes in order', async () => {
    const h = createHistory();
    const d = doc();
    const id = h.group('add x with links', () => {
      h.push(d.add('x'));
      h.push(d.add('link1'));
      h.push(d.add('link2'));
      return 7;
    });
    expect(id).toBe(7);
    expect(h.undoSize).toBe(1);
    expect(h.peekUndo()?.label).toBe('add x with links');
    await h.undo();
    expect(d.vals).toEqual([]);
    await h.redo();
    expect(d.vals).toEqual(['x', 'link1', 'link2']);
  });

  it('a toast Undo undoes its own entry, even after newer actions', async () => {
    const h = createHistory();
    const d = doc();
    const a = h.push(d.add('a'));
    h.push(d.add('b'));
    expect(await h.undoEntry(a)).toBe(true);
    expect(d.vals).toEqual(['b']);
    expect(h.undoSize).toBe(1);
    expect(await h.undoEntry(a)).toBe(false); // already undone
    await h.redo();
    expect(d.vals).toEqual(['b', 'a']);
  });

  it('an entry that cannot be redone clears the redo stack when undone', async () => {
    const h = createHistory();
    const d = doc();
    h.push(d.add('a'));
    h.push({ label: 'approve', undo: () => undefined, redo: null });
    await h.undo();
    expect(h.redoSize).toBe(0);
    await h.undo();
    expect(h.redoSize).toBe(1);
  });
});

describe('history keys', () => {
  const ev = (key: string, m: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...m,
  });
  it('maps Ctrl/Cmd+Z, Ctrl+Y and Ctrl/Cmd+Shift+Z', () => {
    expect(historyKey(ev('z', { ctrlKey: true }))).toBe('undo');
    expect(historyKey(ev('z', { metaKey: true }))).toBe('undo');
    expect(historyKey(ev('Z', { ctrlKey: true, shiftKey: true }))).toBe('redo');
    expect(historyKey(ev('z', { metaKey: true, shiftKey: true }))).toBe('redo');
    expect(historyKey(ev('y', { ctrlKey: true }))).toBe('redo');
    expect(historyKey(ev('z'))).toBe(null);
    expect(historyKey(ev('z', { ctrlKey: true, altKey: true }))).toBe(null);
    expect(historyKey(ev('x', { ctrlKey: true }))).toBe(null);
  });
  it('knows text fields', () => {
    const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, isContentEditable: false, closest: () => null, ...extra }) as unknown as EventTarget;
    expect(isTyping(el('INPUT', { type: 'text' }))).toBe(true);
    expect(isTyping(el('INPUT', { type: 'checkbox' }))).toBe(false);
    expect(isTyping(el('INPUT', { type: 'date' }))).toBe(false); // Ctrl+Z right after picking a date undoes it
    expect(isTyping(el('TEXTAREA'))).toBe(true);
    expect(isTyping(el('DIV', { isContentEditable: true }))).toBe(true);
    expect(isTyping(el('BUTTON'))).toBe(false);
    expect(isTyping(null)).toBe(false);
  });
});
