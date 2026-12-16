// What the reminder code needs from the outside world, so the scheduler is tested with fakes
// (no real push service, no real mail server).

export interface PushSub {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushPayload {
  title: string;
  body: string;
  /** A newer notification with the same tag replaces the older one. */
  tag: string;
  /** Opened when the notification is tapped, e.g. `/?item=<id>`. */
  url: string;
  nodeId?: string;
  test?: boolean;
}

/**
 * ok: the push service accepted it. gone: 404/410, the subscription is dead (delete it).
 * retry: a network error, 5xx or 429 (try again later). fail: refused for good (no retry).
 */
export type PushOutcome = { kind: 'ok' } | { kind: 'gone' } | { kind: 'retry'; error: string } | { kind: 'fail'; error: string };

export interface PushSender {
  /** The public VAPID key the browser subscribes with. */
  readonly publicKey: string;
  send(sub: PushSub, payload: PushPayload, opts?: { ttlSeconds?: number; topic?: string }): Promise<PushOutcome>;
}

export interface EmailMessage {
  subject: string;
  text: string;
  html: string;
}

export interface EmailSender {
  /** Where it goes (shown read-only in Settings). */
  readonly to: string;
  /** Throws when the mail server refuses or cannot be reached. */
  send(message: EmailMessage): Promise<void>;
}
