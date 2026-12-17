// UI5 #1: the session's undo/redo stack (Ctrl+Z / Ctrl+Y). Pure: it only orders and runs the steps
// the store gives it; each step does its own optimistic change + real API call.
//
// - push() records a user action and clears the redo stack.
// - undo()/redo() run one step each, strictly one after another (a fast Ctrl+Z Ctrl+Z waits for the
//   first to finish), and say what they did through `onDone`.
// - Entries with the same `key` pushed within `mergeMs` of each other merge into one (autosaved
//   typing in a note is one "edit", not one per pause).
// - group() turns everything pushed inside it into one entry (add a thought + its links).

export type Step = () => void | Promise<void>;

export interface Entry {
  /** What it was, lower case: "rename Cal Poly", "delete “Buy eggs”". */
  label: string;
  undo: Step;
  /** Null: this one can't be redone (redo stack is cleared when it is undone). */
  redo: Step | null;
  key?: string;
  at?: number;
}

export interface HistoryOptions {
  limit?: number;
  mergeMs?: number;
  now?: () => number;
  /** Called after a step ran: kind, the entry, and the error if it failed. */
  onDone?: (kind: 'undo' | 'redo', e: Entry, err?: unknown) => void;
}

export interface History {
  push(e: Entry): Entry;
  undo(): Promise<boolean>;
  redo(): Promise<boolean>;
  /** Undo this exact entry (a toast's Undo button): the top one normally, or out of order if newer actions followed. */
  undoEntry(e: Entry): Promise<boolean>;
  group<T>(label: string, fn: () => T): T;
  clear(): void;
  readonly undoSize: number;
  readonly redoSize: number;
  peekUndo(): Entry | undefined;
  peekRedo(): Entry | undefined;
  /** Resolves when every queued step has run. */
  idle(): Promise<void>;
}

export function createHistory(o: HistoryOptions = {}): History {
  const limit = o.limit ?? 100;
  const mergeMs = o.mergeMs ?? 3000;
  const now = o.now ?? (() => Date.now());
  const undos: Entry[] = [];
  let redos: Entry[] = [];
  let chain: Promise<void> = Promise.resolve();
  let grouping: Entry[] | null = null;

  const run = (kind: 'undo' | 'redo', e: Entry, step: Step): Promise<boolean> => {
    const p = chain.then(async () => {
      try {
        await step();
        o.onDone?.(kind, e);
        return true;
      } catch (err) {
        o.onDone?.(kind, e, err);
        return false;
      }
    });
    chain = p.then(() => undefined);
    return p;
  };

  const h: History = {
    push(e) {
      const entry: Entry = { ...e, at: now() };
      if (grouping) {
        grouping.push(entry);
        return entry;
      }
      redos = [];
      const top = undos[undos.length - 1];
      if (entry.key && top?.key === entry.key && entry.at! - (top.at ?? 0) < mergeMs) {
        // same thing again a moment later: keep the oldest "before", take the newest "after"
        const merged: Entry = { label: entry.label, key: entry.key, at: entry.at, undo: top.undo, redo: entry.redo };
        undos[undos.length - 1] = merged;
        return merged;
      }
      undos.push(entry);
      if (undos.length > limit) undos.splice(0, undos.length - limit);
      return entry;
    },
    undo() {
      const e = undos.pop();
      if (!e) return Promise.resolve(false);
      if (e.redo) redos.push(e);
      else redos = [];
      return run('undo', e, e.undo);
    },
    redo() {
      const e = redos.pop();
      if (!e || !e.redo) return Promise.resolve(false);
      undos.push(e);
      return run('redo', e, e.redo);
    },
    undoEntry(e) {
      const i = undos.lastIndexOf(e);
      if (i < 0) return Promise.resolve(false);
      if (i === undos.length - 1) return h.undo();
      undos.splice(i, 1);
      if (e.redo) redos.push(e);
      return run('undo', e, e.undo);
    },
    group<R>(label: string, fn: () => R): R {
      if (grouping) return fn();
      const list: Entry[] = [];
      grouping = list;
      let out: R;
      try {
        out = fn();
      } finally {
        grouping = null;
      }
      if (list.length === 1) h.push({ ...list[0]!, label });
      else if (list.length > 1) {
        const canRedo = list.every((x) => x.redo);
        h.push({
          label,
          undo: async () => {
            for (const x of [...list].reverse()) await x.undo();
          },
          redo: canRedo
            ? async () => {
                for (const x of list) await x.redo!();
              }
            : null,
        });
      }
      return out;
    },
    clear() {
      undos.length = 0;
      redos = [];
    },
    get undoSize() {
      return undos.length;
    },
    get redoSize() {
      return redos.length;
    },
    peekUndo: () => undos[undos.length - 1],
    peekRedo: () => redos[redos.length - 1],
    idle: () => chain,
  };
  return h;
}

/** True when the key event belongs to a text field (the browser's own text undo wins there; date and time fields have none). */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['button', 'checkbox', 'radio', 'range', 'color', 'submit', 'reset', 'file', 'image', 'date', 'time'].includes(type);
  }
  return !!el.closest('[contenteditable=""], [contenteditable="true"]');
}

/** Which history command a key event is, if any: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo. */
export function historyKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): 'undo' | 'redo' | null {
  if (e.altKey || !(e.ctrlKey || e.metaKey)) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (k === 'y' && !e.shiftKey) return 'redo';
  return null;
}
