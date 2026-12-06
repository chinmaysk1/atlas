// AI mode ("Ask Atlas") state. It lives outside React so the thread survives the bar and panel re-rendering
// or remounting, and in sessionStorage (thread id + on/off) so a reload of the page picks the thread back up.
// Closing AI mode ends the thread on the server; the next question starts a fresh one.
import { useSyncExternalStore } from 'react';
import { ApiError, type AskCli, type AskEvent, type AskMessage } from '@atlas/core/api';
import { atlas } from '../../data/api';

export type AskMsg = AskMessage & { note?: string };

export interface AskState {
  on: boolean;
  threadId: string | null;
  messages: AskMsg[];
  running: boolean;
  /** The step the agent is on ("Searching", "Adding a place"), while running. */
  status: string | null;
  /** The question is on its way to the server (before the run starts). */
  sending: boolean;
  /** A problem sending (not a run error: those sit on the answer). */
  error: string | null;
}

const KEY = 'atlas.ask.v1';
const initial = (): AskState => ({ on: false, threadId: null, messages: [], running: false, status: null, sending: false, error: null });

let state: AskState = initial();
const subs = new Set<() => void>();
let unsubStream: (() => void) | null = null;

function set(patch: Partial<AskState> | ((s: AskState) => Partial<AskState>)) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ on: state.on, threadId: state.threadId }));
  } catch {
    /* storage can be unavailable */
  }
  for (const f of subs) f();
}

export const getAsk = () => state;
export function useAsk(): AskState {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => state,
  );
}

/** The open answer (the last assistant message while it is being written). */
function editAnswer(fn: (m: AskMsg) => AskMsg) {
  set((s) => {
    const i = s.messages.findLastIndex((m) => m.role === 'assistant');
    if (i < 0) return {};
    const messages = s.messages.slice();
    messages[i] = fn(messages[i]!);
    return { messages };
  });
}

function onEvent(e: AskEvent) {
  switch (e.type) {
    case 'snapshot':
      set({ messages: e.messages, running: e.running, status: null });
      return;
    case 'start':
      set((s) => ({
        // the optimistic pair is replaced by the server's
        messages: [...s.messages.filter((m) => !m.id.startsWith('local-') && m.id !== e.user.id && m.id !== e.answerId), e.user, { id: e.answerId, role: 'assistant', text: '', steps: [], pending: true }],
        running: true,
        sending: false,
        status: null,
      }));
      return;
    case 'cli':
      editAnswer((m) => ({ ...m, cli: e.cli, ...(e.note ? { note: e.note } : {}) }));
      return;
    case 'text':
      editAnswer((m) => ({ ...m, text: m.text + e.delta }));
      // writing now: the last tool label no longer applies
      if (state.status) set({ status: null });
      return;
    case 'step':
      editAnswer((m) => {
        const steps = (m.steps ?? []).slice();
        const k = steps.findIndex((x) => x.id === e.step.id);
        if (k >= 0) steps[k] = e.step;
        else steps.push(e.step);
        return { ...m, steps };
      });
      set({ status: e.step.label });
      return;
    case 'done':
      editAnswer((m) => ({ ...m, text: e.text || m.text, cli: e.cli as AskCli, pending: false }));
      set({ running: false, status: null });
      return;
    case 'error':
      editAnswer((m) => ({ ...m, pending: false, error: { kind: e.kind, message: e.message, resetAt: e.resetAt ?? null } }));
      set({ running: false, status: null });
      return;
  }
}

function listen(threadId: string, fromStart: boolean) {
  unsubStream?.();
  unsubStream = atlas.askSubscribe(threadId, onEvent, {
    // a thread we just started: replay it from its first event; a reload: start from a snapshot
    lastEventId: fromStart ? 0 : undefined,
    onClose: (err) => {
      if (err instanceof ApiError && err.status === 404 && state.threadId === threadId) {
        // ended elsewhere or expired: the next question starts a new thread
        unsubStream = null;
        set({ threadId: null, running: false, status: null });
      }
    },
  });
}

export function setAskOn(on: boolean) {
  if (on === state.on) return;
  if (!on) return endAsk();
  set({ ...initial(), on: true });
}

/** Closes AI mode: stops any answer and ends the thread. */
export function endAsk() {
  const t = state.threadId;
  unsubStream?.();
  unsubStream = null;
  if (t) void atlas.askEnd(t).catch(() => {});
  set(initial());
}

const plainError = (e: unknown) => {
  if (e instanceof ApiError) {
    if (e.isNetwork) return 'You are offline. AI mode needs a connection.';
    return e.message && e.message !== e.code ? e.message : `Something went wrong (${e.code}).`;
  }
  return 'Something went wrong.';
};

export async function sendAsk(text: string) {
  const message = text.trim();
  if (!message || state.sending || state.running) return;
  const local = Date.now().toString(36);
  set((s) => ({
    on: true,
    sending: true,
    error: null,
    messages: [...s.messages, { id: `local-u-${local}`, role: 'user', text: message }, { id: `local-a-${local}`, role: 'assistant', text: '', steps: [], pending: true }],
  }));
  const dropLocal = () => set((s) => ({ messages: s.messages.filter((m) => !m.id.startsWith('local-')) }));
  try {
    let r;
    try {
      r = await atlas.askSend({ threadId: state.threadId ?? undefined, message });
    } catch (e) {
      // the thread expired on the server: start a new one with the same question
      if (e instanceof ApiError && e.status === 404 && state.threadId) {
        unsubStream?.();
        unsubStream = null;
        set({ threadId: null });
        r = await atlas.askSend({ message });
      } else throw e;
    }
    const fresh = r.threadId !== state.threadId;
    set({ threadId: r.threadId });
    if (fresh || !unsubStream) listen(r.threadId, fresh);
  } catch (e) {
    dropLocal();
    set({ sending: false, error: plainError(e) });
  }
}

/** Stops the answer being written (the CLI is killed); the thread stays. */
export function stopAsk() {
  if (state.threadId) void atlas.askCancel(state.threadId).catch(() => {});
}

export function clearAskError() {
  if (state.error) set({ error: null });
}

// a reload in AI mode picks the thread back up
try {
  const saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { on?: boolean; threadId?: string | null } | null;
  if (saved?.on) {
    state = { ...initial(), on: true, threadId: saved.threadId ?? null };
    if (state.threadId) queueMicrotask(() => state.threadId && listen(state.threadId, false));
  }
} catch {
  /* storage can be unavailable */
}
