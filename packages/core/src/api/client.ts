// Typed client for the Atlas API. The web app uses only this. Works anywhere `fetch` does (browser, Node,
// or `app.request` in tests). Adds the CSRF token to writes (fetching it from GET /me when needed) and
// turns error responses into `ApiError`.
import type { z } from 'zod';
import {
  routes,
  sseEvent,
  askEvent,
  type AskEvent,
  type AskSendInput,
  type AskSendResult,
  type Activity,
  type Attachment,
  type AttachmentResult,
  type SearchMiss,
  type StorageInfo,
  type UploadResult,
  attachmentLimitFor,
  type ChangePasswordInput,
  type CreateLinkInput,
  type CreateNodeInput,
  type CreateTokenInput,
  type CreateTokenResult,
  type McpSetup,
  type PushSubscriptionInfo,
  type PushSubscriptionInput,
  type PushTestResult,
  type PutRulesInput,
  type RulesResult,
  type RulesState,
  type TokenInfo,
  type LinkResult,
  type LocationInput,
  type LocationPatch,
  type MergeResult,
  type MoveNodeInput,
  type MutationResult,
  type NodeDetail,
  type NodeList,
  type RouteName,
  type RouteRequest,
  type RouteResponse,
  type SearchResult,
  type SessionInfo,
  type Settings,
  type SettingsPatch,
  type SseEvent,
  type SuggestHomeResult,
  type Suggestion,
  type SuggestionList,
  type SyncOp,
  type SyncResult,
  type UndoResult,
  type UpdateNodeInput,
  type WorldData,
  type TodoList,
  type Revision,
  type NodeKind,
} from './contract';

export type FetchLike = (input: string, init?: RequestInit) => Response | Promise<Response>;

export interface ClientOptions {
  /** Extra headers on every request (tests send `origin` and `cookie` here). */
  headers?: Record<string, string>;
  /** Parse every response with its zod schema (off by default). */
  validate?: boolean;
  /** A CSRF token you already have (from GET /me). */
  csrfToken?: string | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly fields?: Record<string, string[]>,
    readonly retryAfter?: number,
  ) {
    super(message ?? code);
    this.name = 'ApiError';
  }
  /** True for network-level failures too (status 0): the caller should queue the write offline. */
  get isNetwork() {
    return this.status === 0;
  }
}

/** The slice of XMLHttpRequest the upload uses (this package has no DOM types). */
interface Xhr {
  open(method: string, url: string): void;
  withCredentials: boolean;
  setRequestHeader(k: string, v: string): void;
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  status: number;
  responseText: string;
  abort(): void;
  send(body: unknown): void;
}

export interface UploadOptions {
  /** Called with the share of bytes sent (0..1). Uses XMLHttpRequest, because fetch cannot report upload progress. */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
  /** Overrides the file's own name. */
  filename?: string;
}

export interface SubscribeOptions {
  /** Resume after this event seq (sent as Last-Event-ID). */
  lastEventId?: number;
  /** Called each time the stream opens. `reconnected` is true after a drop: refetch what you cache. */
  onOpen?: (info: { reconnected: boolean }) => void;
  /** Called when the stream drops (it will retry unless you unsubscribed). */
  onClose?: (error?: unknown) => void;
  /** Validate every event with zod (off by default). */
  validate?: boolean;
  /** Stop reconnecting (default true). */
  reconnect?: boolean;
}

/** Minimal Server-Sent Events parser: feed it text chunks, get complete messages. */
export function createSseParser(onMessage: (m: { id?: string; event: string; data: string }) => void) {
  let buf = '';
  let id: string | undefined;
  let event = 'message';
  let data: string[] = [];
  const flush = () => {
    if (data.length) onMessage({ id, event, data: data.join('\n') });
    event = 'message';
    data = [];
  };
  return {
    push(text: string) {
      buf += text;
      let i: number;
      while ((i = buf.search(/\r\n|\n|\r/)) >= 0) {
        const line = buf.slice(0, i);
        const eol = buf.slice(i).startsWith('\r\n') ? 2 : 1;
        // a lone \r at the very end may be half of \r\n: wait for more
        if (eol === 1 && buf[i] === '\r' && i + 1 === buf.length) return;
        buf = buf.slice(i + eol);
        if (line === '') flush();
        else if (line.startsWith(':')) continue;
        else {
          const c = line.indexOf(':');
          const field = c < 0 ? line : line.slice(0, c);
          let value = c < 0 ? '' : line.slice(c + 1);
          if (value.startsWith(' ')) value = value.slice(1);
          if (field === 'data') data.push(value);
          else if (field === 'event') event = value;
          else if (field === 'id') id = value;
        }
      }
    },
  };
}

const IDLE_MS = 70_000; // the server pings every 25 s

export function createClient(fetchImpl: FetchLike, base = '', options: ClientOptions = {}) {
  let csrf: string | null = options.csrfToken ?? null;
  const api = `${base.replace(/\/$/, '')}/api`;

  async function raw(name: RouteName, req: { params?: unknown; query?: unknown; body?: unknown }): Promise<Response> {
    const def = routes[name] as (typeof routes)[RouteName];
    let path: string = def.path;
    for (const [k, v] of Object.entries((req.params ?? {}) as Record<string, string>)) {
      path = path.replace(`:${k}`, encodeURIComponent(v));
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries((req.query ?? {}) as Record<string, unknown>)) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
    const url = `${api}${path}${qs.size ? `?${qs}` : ''}`;
    const headers: Record<string, string> = { accept: 'application/json', ...options.headers };
    const init: RequestInit = { method: def.method, headers, credentials: 'same-origin' };
    if (def.csrf) {
      if (!csrf && name !== 'login' && name !== 'setup') await me();
      if (csrf) headers['x-csrf-token'] = csrf;
    }
    if (req.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(req.body);
    }
    try {
      return await fetchImpl(url, init);
    } catch (err) {
      throw new ApiError(0, 'network', err instanceof Error ? err.message : 'Network error');
    }
  }

  /** Opens an SSE stream and keeps it open (reconnects with backoff, resumes from the last seen id). */
  function openStream(path: string, onData: (data: string) => void, o: SubscribeOptions): () => void {
    let stopped = false;
    let lastId = o.lastEventId;
    let attempt = 0;
    let opened = false;
    let current: AbortController | null = null;

    const run = async () => {
      while (!stopped) {
        const ac = new AbortController();
        current = ac;
        let idle: ReturnType<typeof setTimeout> | undefined;
        const bump = () => {
          clearTimeout(idle);
          idle = setTimeout(() => ac.abort(), IDLE_MS);
        };
        let failure: unknown;
        try {
          const headers: Record<string, string> = { accept: 'text/event-stream', ...options.headers };
          if (lastId !== undefined) headers['last-event-id'] = String(lastId);
          const res = await fetchImpl(`${api}${path}`, { headers, credentials: 'same-origin', signal: ac.signal });
          if (!res.ok || !res.body) throw new ApiError(res.status, `http_${res.status}`);
          attempt = 0;
          o.onOpen?.({ reconnected: opened });
          opened = true;
          bump();
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          const parser = createSseParser((m) => {
            if (m.id !== undefined && /^\d+$/.test(m.id)) lastId = Number(m.id);
            try {
              onData(m.data);
            } catch {
              /* ignore a malformed message */
            }
          });
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bump();
            parser.push(dec.decode(value, { stream: true }));
          }
        } catch (err) {
          failure = err;
          // 401: signed out; 404: an ask thread that is gone. Neither comes back by retrying.
          if (err instanceof ApiError && (err.status === 401 || err.status === 404)) stopped = true;
        } finally {
          clearTimeout(idle);
        }
        if (stopped) {
          if (failure instanceof ApiError && failure.status === 404) o.onClose?.(failure);
          break;
        }
        o.onClose?.(failure);
        if (o.reconnect === false) break;
        attempt++;
        await new Promise((r) => setTimeout(r, Math.min(10_000, 400 * 2 ** Math.min(attempt, 5))));
      }
    };
    void run();
    return () => {
      stopped = true;
      current?.abort();
    };
  }

  async function call<K extends RouteName>(name: K, req: Partial<RouteRequest<K>> = {}): Promise<RouteResponse<K>> {
    let res = await raw(name, req);
    if (res.status === 403 && routes[name].csrf && name !== 'login' && name !== 'setup') {
      const body = (await res.clone().json().catch(() => null)) as { error?: string } | null;
      if (body?.error === 'bad_csrf') {
        csrf = null;
        await me();
        res = await raw(name, req);
      }
    }
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        /* not JSON */
      }
    }
    if (!res.ok) {
      const e = (json ?? {}) as { error?: string; message?: string; fields?: Record<string, string[]>; retryAfter?: number };
      throw new ApiError(res.status, e.error ?? `http_${res.status}`, e.message, e.fields, e.retryAfter);
    }
    if (options.validate) return (routes[name].res as z.ZodTypeAny).parse(json) as RouteResponse<K>;
    return json as RouteResponse<K>;
  }

  async function me() {
    const m = await call('me');
    csrf = m.csrfToken;
    return m;
  }

  /** One multipart upload (the `uploadAttachment` route). Checks the size limit first; retries once on a stale CSRF token. */
  async function upload(nodeId: string, file: Blob, o: UploadOptions = {}): Promise<UploadResult> {
    const name = o.filename ?? (file as File).name ?? 'file';
    const mime = file.type || 'application/octet-stream';
    const limit = attachmentLimitFor(mime);
    if (file.size > limit) {
      const mb = Math.round(limit / 1048576);
      throw new ApiError(413, 'too_large', `That file is ${(file.size / 1048576).toFixed(1)} MB; the limit is ${mb} MB${mb === 25 ? ' (200 MB for video)' : ''}.`);
    }
    const url = `${api}/nodes/${encodeURIComponent(nodeId)}/attachments`;
    const attempt = async (): Promise<{ status: number; text: string }> => {
      if (!csrf) await me();
      const form = new FormData();
      form.append('file', file, name);
      if (o.onProgress && typeof (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest !== 'undefined') {
        return new Promise((resolve, reject) => {
          const xhr = new (globalThis as unknown as { XMLHttpRequest: new () => Xhr }).XMLHttpRequest();
          xhr.open('POST', url);
          xhr.withCredentials = true;
          xhr.setRequestHeader('accept', 'application/json');
          if (csrf) xhr.setRequestHeader('x-csrf-token', csrf);
          for (const [k, v] of Object.entries(options.headers ?? {})) xhr.setRequestHeader(k, v);
          xhr.upload.onprogress = (e) => e.lengthComputable && o.onProgress!(e.loaded / e.total);
          xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText });
          xhr.onerror = () => reject(new ApiError(0, 'network', 'Network error'));
          xhr.onabort = () => reject(new ApiError(0, 'aborted', 'Upload cancelled'));
          o.signal?.addEventListener('abort', () => xhr.abort());
          xhr.send(form);
        });
      }
      const headers: Record<string, string> = { accept: 'application/json', ...options.headers };
      if (csrf) headers['x-csrf-token'] = csrf;
      try {
        const res = await fetchImpl(url, { method: 'POST', headers, body: form, credentials: 'same-origin', signal: o.signal });
        const text = await res.text();
        o.onProgress?.(1);
        return { status: res.status, text };
      } catch (err) {
        throw new ApiError(0, 'network', err instanceof Error ? err.message : 'Network error');
      }
    };
    let r = await attempt();
    if (r.status === 403 && /bad_csrf/.test(r.text)) {
      csrf = null;
      r = await attempt();
    }
    let json: unknown = null;
    try {
      json = r.text ? JSON.parse(r.text) : null;
    } catch {
      /* not JSON */
    }
    if (r.status < 200 || r.status >= 300) {
      const e = (json ?? {}) as { error?: string; message?: string };
      throw new ApiError(r.status, e.error ?? `http_${r.status}`, e.message);
    }
    if (options.validate) return routes.uploadAttachment.res.parse(json);
    return json as UploadResult;
  }

  const client = {
    /** Generic typed call by route name (the methods below are thin wrappers). */
    call,
    /** The current CSRF token, if known. */
    get csrfToken() {
      return csrf;
    },
    setCsrfToken(t: string | null) {
      csrf = t;
    },

    health: () => call('health'),
    /** UI6: attachment storage use and the 5 GB warning flag (from the health response). */
    storage: async (): Promise<StorageInfo | null> => (await call('health')).storage ?? null,
    importStatus: () => call('importStatus'),
    me,
    setup: (body: { setupCode: string; username: string; password: string }) => call('setup', { body }),
    login: async (body: { username: string; password: string }) => {
      const r = await call('login', { body });
      csrf = null; // new session, new token
      return r;
    },
    logout: async () => {
      const r = await call('logout');
      csrf = null;
      return r;
    },

    world: (): Promise<WorldData> => call('world'),

    listNodes: (q: { parentId?: string; kinds?: NodeKind[]; status?: 'open' | 'done' | 'archived'; deleted?: boolean; limit?: number; cursor?: string } = {}): Promise<NodeList> =>
      call('listNodes', { query: { ...q, kinds: q.kinds?.join(','), deleted: q.deleted === undefined ? undefined : q.deleted ? '1' : '0' } }),
    getNode: (id: string, depth = 1): Promise<NodeDetail> => call('getNode', { params: { id }, query: { depth } }),
    createNode: (body: CreateNodeInput): Promise<MutationResult> => call('createNode', { body }),
    patchNode: (id: string, body: UpdateNodeInput): Promise<MutationResult> => call('patchNode', { params: { id }, body }),
    moveNode: (id: string, body: MoveNodeInput): Promise<MutationResult> => call('moveNode', { params: { id }, body }),
    deleteNode: (id: string): Promise<MutationResult> => call('deleteNode', { params: { id } }),
    restoreNode: (id: string): Promise<MutationResult> => call('restoreNode', { params: { id } }),
    mergeNodes: (keep: string, merge: string[]): Promise<MergeResult> => call('mergeNodes', { body: { keep, merge } }),
    listRevisions: async (id: string): Promise<Revision[]> => (await call('listRevisions', { params: { id } })).revisions,
    restoreRevision: (id: string, rev: string): Promise<MutationResult> => call('restoreRevision', { params: { id, rev } }),
    addLocation: (id: string, body: LocationInput): Promise<MutationResult> => call('addLocation', { params: { id }, body }),
    updateLocation: (id: string, loc: string, body: LocationPatch): Promise<MutationResult> => call('updateLocation', { params: { id, loc }, body }),
    removeLocation: (id: string, loc: string): Promise<MutationResult> => call('removeLocation', { params: { id, loc } }),

    createLink: (body: CreateLinkInput): Promise<LinkResult> => call('createLink', { body }),
    deleteLink: (id: string) => call('deleteLink', { params: { id } }),

    search: async (q: string, o: { types?: NodeKind[]; under?: string; limit?: number; attachments?: boolean } = {}): Promise<SearchResult[]> =>
      (await call('search', { query: { q, types: o.types?.join(','), under: o.under, limit: o.limit, attachments: o.attachments === undefined ? undefined : o.attachments ? '1' : '0' } })).results,
    /** UI6: searches that found nothing, newest first. */
    searchMisses: async (limit?: number): Promise<SearchMiss[]> => (await call('searchMisses', { query: { limit } })).misses,
    suggestHome: (text: string, kind: 'note' | 'task' | 'idea' | 'project' | 'decision' | 'someday' = 'note'): Promise<SuggestHomeResult> =>
      call('suggestHome', { body: { text, kind } }),

    activity: async (o: { since?: string; limit?: number } = {}): Promise<Activity[]> => (await call('activity', { query: o })).activity,
    undo: (id: string): Promise<UndoResult> => call('undo', { params: { id } }),

    /** REMINDERS S5: the To do list: open tasks (nearest due first) and tasks done in the last 24 h. */
    listTodo: (): Promise<TodoList> => call('listTodo', { query: { view: 'todo' } }),
    listSuggestions: (state?: 'pending' | 'approved' | 'dismissed'): Promise<SuggestionList> => call('listSuggestions', { query: { state } }),
    approveSuggestion: (id: string) => call('approveSuggestion', { params: { id } }),
    dismissSuggestion: (id: string) => call('dismissSuggestion', { params: { id } }),
    setSuggestionLocations: (id: string, locations: LocationInput[]): Promise<Suggestion> => call('setSuggestionLocations', { params: { id }, body: { locations } }),

    /** SUGGESTION TUNING (docs/TUNING-NOTES.md). The active rules, the version history and the proposal waiting. */
    getRules: (): Promise<RulesState> => call('getRules'),
    /** Edit the rules by hand: a new version (rules you write or change are locked from the tuner). */
    putRules: (body: PutRulesInput): Promise<RulesResult> => call('putRules', { body }),
    /** Make an older version's rules the next version. */
    revertRules: (version: number): Promise<RulesResult> => call('revertRules', { body: { version } }),
    /** Propose: tell the tuner what to change in a rules proposal (the answer arrives as a suggestion `updated` event). */
    sendSuggestionMessage: (id: string, body: string): Promise<Suggestion> => call('sendSuggestionMessage', { params: { id }, body: { body } }),
    retrySuggestionRevision: (id: string): Promise<Suggestion> => call('retrySuggestionRevision', { params: { id } }),

    getSettings: (): Promise<Settings> => call('getSettings'),
    putSettings: (body: SettingsPatch): Promise<Settings> => call('putSettings', { body }),

    changePassword: (body: ChangePasswordInput) => call('changePassword', { body }),
    listSessions: async (): Promise<SessionInfo[]> => (await call('listSessions')).sessions,
    deleteSession: (id: string) => call('deleteSession', { params: { id } }),
    listTokens: async (): Promise<TokenInfo[]> => (await call('listTokens')).tokens,
    createToken: (body: CreateTokenInput): Promise<CreateTokenResult> => call('createToken', { body }),
    revokeToken: async (id: string): Promise<TokenInfo> => (await call('deleteToken', { params: { id } })).token,
    mcpSetup: (): Promise<McpSetup> => call('mcpSetup'),

    /** REMINDERS: web push. The public VAPID key a browser subscribes with. */
    pushKey: async (): Promise<string> => (await call('getPushKey')).publicKey,
    listPushSubscriptions: async (): Promise<PushSubscriptionInfo[]> => (await call('listPushSubscriptions')).subscriptions,
    savePushSubscription: (body: PushSubscriptionInput): Promise<PushSubscriptionInfo> => call('savePushSubscription', { body }),
    deletePushSubscription: (id: string) => call('deletePushSubscription', { params: { id } }),
    /** Where the backup email goes, or null when the server has no email set up. */
    backupEmail: async (): Promise<string | null> => (await call('getBackupEmail')).address,
    /** A real test notification to this device (its endpoint) or to every device. */
    pushTest: (endpoint?: string): Promise<PushTestResult> => call('pushTest', { body: endpoint ? { endpoint } : {} }),

    /** UI6: live attachments of a node (`deleted: true`: the trashed ones). */
    listAttachments: async (nodeId: string, o: { deleted?: boolean } = {}): Promise<Attachment[]> =>
      (await call('listAttachments', { params: { id: nodeId }, query: { deleted: o.deleted === undefined ? undefined : o.deleted ? '1' : '0' } })).attachments,
    /** UI6: uploads one file (multipart, streamed). Throws `ApiError` 413 `too_large` over 25 MB (200 MB for video). */
    uploadAttachment: upload,
    getAttachment: (id: string): Promise<Attachment> => call('getAttachment', { params: { id } }),
    deleteAttachment: (id: string): Promise<AttachmentResult> => call('deleteAttachment', { params: { id } }),
    restoreAttachment: (id: string): Promise<AttachmentResult> => call('restoreAttachment', { params: { id } }),
    purgeAttachment: (id: string) => call('purgeAttachment', { params: { id } }),
    /** UI6: where the bytes are (img/video/audio/iframe `src`, or a download link with `download`). */
    attachmentUrl: (id: string, o: { download?: boolean } = {}): string => `${api}/attachments/${encodeURIComponent(id)}/file${o.download ? '?download=1' : ''}`,

    /** Sends an offline outbox batch. Safe to replay: each op carries its own `opId`. */
    sync: (ops: SyncOp[]): Promise<SyncResult> => call('sync', { body: { ops } }),

    /**
     * Opens the live event stream and keeps it open (reconnects with backoff, resumes from the last
     * seen event). Returns a function that closes it.
     */
    subscribe(onEvent: (e: SseEvent) => void, o: SubscribeOptions = {}): () => void {
      return openStream('/events', (data) => {
        const ev = JSON.parse(data) as SseEvent;
        onEvent(o.validate ? sseEvent.parse(ev) : ev);
      }, o);
    },

    /** AI mode: asks a question (a new thread, or a follow-up with `threadId`). The answer arrives on `askSubscribe`. */
    askSend: (body: AskSendInput): Promise<AskSendResult> => call('askSend', { body }),
    /** Stops the answer being written; the thread stays. */
    askCancel: (threadId: string) => call('askCancel', { params: { id: threadId } }),
    /** Ends the thread (AI mode closed). */
    askEnd: (threadId: string) => call('askEnd', { params: { id: threadId } }),
    /**
     * The thread's live stream: a `snapshot` first, then changes; reconnects and resumes like `subscribe`.
     * A 404 (the thread expired or was ended) stops it and calls `onClose` with that ApiError.
     */
    askSubscribe(threadId: string, onEvent: (e: AskEvent) => void, o: SubscribeOptions = {}): () => void {
      return openStream(`/ask/${encodeURIComponent(threadId)}/stream`, (data) => {
        const ev = JSON.parse(data) as AskEvent;
        onEvent(o.validate ? askEvent.parse(ev) : ev);
      }, o);
    },
  };
  return client;
}

export type AtlasClient = ReturnType<typeof createClient>;
export type { Suggestion };
