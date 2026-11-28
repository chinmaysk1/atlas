// The write queue. Every write the app makes goes in here first (and into IndexedDB, so it survives a
// reload or a closed tab), then POST /sync sends it. Each op has its own id, so a replay is harmless.
// Offline, ops simply wait; they go out when the connection returns.
import { ApiError, type AtlasClient, type SyncOp, type SyncOpResult } from '@atlas/core/api';

type Target = string;

/** The node or link an op is about (used for the "Saving…" hint and to skip live updates we overwrite). */
export function targetOf(op: SyncOp): Target {
  switch (op.op) {
    case 'create_node':
      return op.node.id ?? op.opId;
    case 'create_link':
      return op.link.id ?? op.opId;
    default:
      return op.id;
  }
}

export interface OutboxState {
  online: boolean;
  queued: number;
  targets: ReadonlySet<Target>;
}

export interface OutboxHooks {
  /** An op was applied (or had been applied before). */
  applied(op: SyncOp, result: SyncOpResult): void;
  /** The server refused an op; it is dropped from the queue. */
  failed(op: SyncOp, error: { code: string; message: string }): void;
  /** The queue or connection changed. */
  state(s: OutboxState): void;
  /** The session is gone (401). */
  signedOut(): void;
}

interface Row {
  opId: string;
  n: number;
  op: SyncOp;
}

const DB = 'atlas-outbox';
const STORE = 'ops';

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'opId' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function tx<T>(db: IDBDatabase | null, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve) => {
    if (!db) return resolve(undefined);
    try {
      const t = db.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(r ? (r.result as T) : undefined);
      t.onerror = () => resolve(undefined);
      t.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export function createOutbox(client: AtlasClient, hooks: OutboxHooks) {
  let db: IDBDatabase | null = null;
  let rows: Row[] = [];
  let counter = 0;
  let inflight = new Set<string>();
  let flushing = false;
  let online = typeof navigator === 'undefined' ? true : navigator.onLine;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let backoff = 2000;
  let stopped = false;

  const emit = () => hooks.state({ online, queued: rows.length, targets: new Set(rows.map((r) => targetOf(r.op))) });
  const save = (r: Row) => void tx(db, 'readwrite', (s) => s.put(r));
  const drop = (ids: string[]) => void tx(db, 'readwrite', (s) => void ids.forEach((id) => s.delete(id)));

  const schedule = (ms: number) => {
    clearTimeout(retry);
    retry = setTimeout(() => void flush(), ms);
  };

  async function flush(): Promise<void> {
    if (flushing || stopped) return;
    flushing = true;
    try {
      while (rows.length && !stopped) {
        const batch = rows.slice(0, 50);
        inflight = new Set(batch.map((r) => r.opId));
        let res;
        try {
          res = await client.sync(batch.map((r) => r.op));
        } catch (err) {
          inflight = new Set();
          if (err instanceof ApiError && err.status === 401) {
            hooks.signedOut();
            return;
          }
          // network down, or the server is struggling: keep everything and try again soon
          if (err instanceof ApiError && err.isNetwork) online = false;
          emit();
          schedule(backoff);
          backoff = Math.min(30_000, backoff * 2);
          return;
        }
        backoff = 2000;
        if (!online) online = true;
        inflight = new Set();
        const byId = new Map(res.results.map((r) => [r.opId, r]));
        const done: string[] = [];
        for (const row of batch) {
          const r = byId.get(row.opId);
          if (!r) continue; // not answered: stays queued
          done.push(row.opId);
          if (r.status === 'error') hooks.failed(row.op, r.error ?? { code: 'error', message: 'Not saved' });
          else hooks.applied(row.op, r);
        }
        rows = rows.filter((r) => !done.includes(r.opId));
        drop(done);
        emit();
        if (!done.length) {
          schedule(backoff);
          return;
        }
      }
    } finally {
      flushing = false;
      inflight = new Set();
    }
  }

  const onOnline = () => {
    online = true;
    emit();
    void flush();
  };
  const onOffline = () => {
    online = false;
    emit();
  };

  return {
    /** Loads what a previous visit left behind and starts sending it. */
    async start() {
      db = await openDb();
      const saved = ((await tx(db, 'readonly', (s) => s.getAll() as IDBRequest<Row[]>)) ?? []).sort((a, b) => a.n - b.n);
      counter = saved.reduce((m, r) => Math.max(m, r.n), 0);
      // anything added while we were loading goes after the saved ops
      rows = [...saved.filter((s) => !rows.some((r) => r.opId === s.opId)), ...rows];
      if (typeof addEventListener === 'function') {
        addEventListener('online', onOnline);
        addEventListener('offline', onOffline);
      }
      emit();
      void flush();
    },
    stop() {
      stopped = true;
      clearTimeout(retry);
      if (typeof removeEventListener === 'function') {
        removeEventListener('online', onOnline);
        removeEventListener('offline', onOffline);
      }
    },
    /** Queues an op. Edits to the same node that haven't gone out yet are merged into one op. */
    add(op: SyncOp, delayMs = 120) {
      if (op.op === 'update_node') {
        const prev = rows.find((r) => r.op.op === 'update_node' && r.op.id === op.id && !inflight.has(r.opId));
        if (prev && prev.op.op === 'update_node') {
          prev.op = { ...prev.op, patch: { ...prev.op.patch, ...op.patch } };
          save(prev);
          emit();
          schedule(delayMs);
          return;
        }
      }
      const row: Row = { opId: op.opId, n: ++counter, op };
      rows.push(row);
      save(row);
      emit();
      schedule(delayMs);
    },
    /** Sends now (a reconnect, or the live stream came back). */
    flush,
    pending: (id: string) => rows.some((r) => targetOf(r.op) === id),
    get online() {
      return online;
    },
    get size() {
      return rows.length;
    },
  };
}

export type Outbox = ReturnType<typeof createOutbox>;
