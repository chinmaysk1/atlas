// Web Push: the VAPID keys (a file on the data volume, never in the repo) and the sender.
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as webpush from 'web-push';
import type { PushOutcome, PushPayload, PushSender, PushSub } from './types';

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/** Reads `<dataDir>/vapid.json`, making it on the first boot. Two servers starting together end up with one file. */
export function loadVapid(dataDir: string): VapidKeys {
  const file = join(dataDir, 'vapid.json');
  const read = (): VapidKeys | null => {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8')) as Partial<VapidKeys>;
      return j.publicKey && j.privateKey ? { publicKey: j.publicKey, privateKey: j.privateKey } : null;
    } catch {
      return null;
    }
  };
  const have = read();
  if (have) return have;
  const keys = webpush.generateVAPIDKeys();
  try {
    writeFileSync(file, JSON.stringify(keys), { flag: 'wx', mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      /* not supported on this file system */
    }
    return keys;
  } catch {
    // another process wrote it first
    const theirs = read();
    if (theirs) return theirs;
    throw new Error(`Could not read or create ${file}`);
  }
}

/** The `sub` claim: a mailto: or an https URL. Apple rejects some values, so a mailto is the fallback. */
export function vapidSubject(env: { vapidSubject?: string | null; publicOrigin?: string | null }): string {
  return env.vapidSubject || env.publicOrigin || 'mailto:atlas@localhost.invalid';
}

/** `keys` may be a function: the file is then read (or made) on first use, not when the server starts. */
export function createWebPushSender(opts: {
  keys: VapidKeys | (() => VapidKeys);
  subject: string;
  timeoutMs?: number;
  /** The function that talks to the push service (tests pass a fake). */
  transport?: typeof webpush.sendNotification;
}): PushSender {
  const transport = opts.transport ?? webpush.sendNotification;
  let loaded: VapidKeys | null = typeof opts.keys === 'function' ? null : opts.keys;
  const keys = () => (loaded ??= (opts.keys as () => VapidKeys)());
  return {
    get publicKey() {
      return keys().publicKey;
    },
    async send(sub: PushSub, payload: PushPayload, o = {}): Promise<PushOutcome> {
      try {
        await transport({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
          vapidDetails: { subject: opts.subject, publicKey: keys().publicKey, privateKey: keys().privateKey },
          TTL: o.ttlSeconds ?? 6 * 3600,
          urgency: 'high',
          ...(o.topic ? { topic: o.topic } : {}),
          timeout: opts.timeoutMs ?? 15_000,
        });
        return { kind: 'ok' };
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) return { kind: 'gone' };
        const error = status ? `push service answered ${status}` : `network error: ${(err as Error).message ?? 'unknown'}`;
        if (!status || status >= 500 || status === 429) return { kind: 'retry', error };
        return { kind: 'fail', error };
      }
    },
  };
}

/**
 * Test and e2e only (ATLAS_PUSH_DRIVER=fake): accepts every push, writes it to `<dataDir>/fake-push.jsonl`,
 * and treats an endpoint containing "gone" as a dead subscription. It never touches the network.
 */
export function createFakePushSender(dataDir: string): PushSender {
  const keys = webpush.generateVAPIDKeys();
  return {
    publicKey: keys.publicKey,
    async send(sub, payload) {
      if (sub.endpoint.includes('gone')) return { kind: 'gone' };
      if (!existsSync(dataDir)) return { kind: 'retry', error: 'no data dir' };
      appendFileSync(join(dataDir, 'fake-push.jsonl'), `${JSON.stringify({ endpoint: sub.endpoint, payload })}\n`);
      return { kind: 'ok' };
    },
  };
}
