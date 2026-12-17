// Web push over HTTP (REMINDERS S2): the key, subscriptions, the test notification, the VAPID file, the real sender's
// wiring (no network), the backup email's settings and message, and the reminder fields through REST and MCP.
import { createECDH, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as webpush from 'web-push';
import { ApiError, createClient, createEventBus, createServices, migrate, seedDatabase, seedId, type AtlasClient } from '@atlas/core';
import { createApp } from '../src/app';
import { loadConfig, type Config } from '../src/config';
import { createDb } from '../src/db';
import nodemailer from 'nodemailer';
import { createSmtpEmailSender, reminderEmail, smtpFromEnv } from '../src/reminders/email';
import { createFakePushSender, createWebPushSender, loadVapid } from '../src/reminders/push';
import type { PushOutcome, PushPayload, PushSender, PushSub } from '../src/reminders/types';
import { deviceLabel } from '../src/routes/push';
import { SetupCode } from '../src/setup-code';

const url = process.env.TEST_DATABASE_URL!;
const { sql, db } = createDb(url);
const dirs: string[] = [];
const ORIGIN = 'http://atlas.test';
const spotter = seedId('spotter');
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'atlas-push-'));
  dirs.push(d);
  return d;
};
afterAll(async () => {
  await sql.end();
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

class RecordingPush implements PushSender {
  publicKey = webpush.generateVAPIDKeys().publicKey;
  calls: { sub: PushSub; payload: PushPayload }[] = [];
  next = new Map<string, PushOutcome>();
  async send(sub: PushSub, payload: PushPayload): Promise<PushOutcome> {
    this.calls.push({ sub, payload });
    return this.next.get(sub.endpoint) ?? { kind: 'ok' };
  }
}

interface Rig {
  app: ReturnType<typeof createApp>;
  client: AtlasClient;
  push: RecordingPush;
  dataDir: string;
  cookie: string;
  csrf: string;
  raw: (path: string, init?: RequestInit & { cookie?: string | null; csrf?: string | null }) => Promise<Response> | Response;
}

async function makeRig(): Promise<Rig> {
  await migrate(sql);
  await sql`TRUNCATE users, sessions, auth_throttle, tokens, push_subscriptions CASCADE`;
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true, again: true });
  await sql`UPDATE settings SET time_zone = 'America/Los_Angeles', all_day_reminder_time = '09:00', default_reminders = '{0,1440}', email_backup = true`;
  const dataDir = tmp();
  const setupCode = new SetupCode(dataDir);
  await setupCode.ensure();
  const config: Config = { databaseUrl: url, port: 0, dataDir, webDist: null, publicOrigin: null, cookieSecure: true, trustProxy: true, rateLimitPerMinute: 1000 };
  const push = new RecordingPush();
  const app = createApp({ db, config, setupCode, services: createServices(db, createEventBus()), push, email: null });
  const base = { host: 'atlas.test', 'x-forwarded-for': '10.0.0.9', 'x-forwarded-proto': 'https' };
  const setup = await app.request('/api/setup', { method: 'POST', headers: { ...base, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ setupCode: (await setupCode.read())!, username: 'chinmay', password: 'correct horse battery' }) });
  expect(setup.status).toBe(201);
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;
  const client = createClient((u, init) => app.request(u, init), '', { validate: true, headers: { ...base, origin: ORIGIN, cookie, 'user-agent': IPHONE_UA } });
  const csrf = (await client.me()).csrfToken!;
  const raw: Rig['raw'] = (path, init = {}) => {
    const headers: Record<string, string> = { ...base, 'content-type': 'application/json', origin: ORIGIN };
    if (init.cookie !== null) headers.cookie = init.cookie ?? cookie;
    if (init.csrf !== null) headers['x-csrf-token'] = init.csrf ?? csrf;
    return app.request(path, { ...init, headers: { ...headers, ...(init.headers as object) } });
  };
  return { app, client, push, dataDir, cookie, csrf, raw };
}

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const sub = (n = 1, extra: Record<string, unknown> = {}) => ({ endpoint: `https://push.example.test/send/${n}`, keys: { p256dh: 'BPublicKey', auth: 'authsecret' }, ...extra });

describe('push routes', () => {
  it('need a session; writes need CSRF', async () => {
    expect((await rig.raw('/api/push/key', { cookie: null })).status).toBe(401);
    expect((await rig.raw('/api/push/subscriptions', { cookie: null })).status).toBe(401);
    expect((await rig.raw('/api/push/subscriptions', { method: 'POST', cookie: null, body: JSON.stringify(sub()) })).status).toBe(401);
    expect((await rig.raw('/api/push/subscriptions', { method: 'POST', csrf: null, body: JSON.stringify(sub()) })).status).toBe(403);
    expect((await rig.raw('/api/push/test', { method: 'POST', csrf: null, body: '{}' })).status).toBe(403);
    expect((await rig.raw('/api/push/subscriptions/00000000-0000-4000-8000-000000000000', { method: 'DELETE', csrf: null })).status).toBe(403);
  });

  it('gives the public VAPID key', async () => {
    expect(await rig.client.pushKey()).toBe(rig.push.publicKey);
  });

  it('says where the backup email goes, to the signed-in user only; null when email is not set up', async () => {
    expect(await rig.client.backupEmail()).toBeNull();
    expect((await rig.raw('/api/push/email', { cookie: null })).status).toBe(401);
    const config: Config = { databaseUrl: url, port: 0, dataDir: rig.dataDir, webDist: null, publicOrigin: null, cookieSecure: true, trustProxy: true, rateLimitPerMinute: 1000 };
    const withMail = createApp({ db, config, setupCode: new SetupCode(rig.dataDir), services: createServices(db, createEventBus()), push: rig.push, email: { to: 'me@example.test', send: async () => undefined } });
    const r = await withMail.request('/api/push/email', { headers: { host: 'atlas.test', 'x-forwarded-for': '10.0.0.9', 'x-forwarded-proto': 'https', cookie: rig.cookie } });
    expect(await r.json()).toEqual({ address: 'me@example.test' });
  });

  it('saves a subscription (label guessed from the browser), once per endpoint, and lists and removes it', async () => {
    const a = await rig.client.savePushSubscription(sub(1));
    expect(a).toMatchObject({ endpoint: sub(1).endpoint, label: 'iPhone', failCount: 0, lastOkAt: null });
    const again = await rig.client.savePushSubscription(sub(1, { label: 'My phone', keys: { p256dh: 'BNewKey', auth: 'newauth' } }));
    expect(again.id).toBe(a.id);
    expect(again.label).toBe('My phone');
    await rig.client.savePushSubscription(sub(2, { label: 'Firefox on Windows' }));
    const list = await rig.client.listPushSubscriptions();
    expect(list.map((s) => s.label)).toEqual(['My phone', 'Firefox on Windows']);
    expect((await sql`SELECT p256dh, auth FROM push_subscriptions WHERE id = ${a.id}`)[0]).toMatchObject({ p256dh: 'BNewKey', auth: 'newauth' });
    await rig.client.deletePushSubscription(a.id);
    expect((await rig.client.listPushSubscriptions()).map((s) => s.label)).toEqual(['Firefox on Windows']);
    await expect(rig.client.deletePushSubscription(a.id)).rejects.toMatchObject({ status: 404 });
  });

  it('refuses addresses that are not a public https push service', async () => {
    for (const endpoint of ['http://push.example.test/x', 'https://127.0.0.1/x', 'https://192.168.1.5/x', 'https://localhost/x', 'https://[::1]/x', 'https://intranet/x', 'https://printer.local/x', 'not a url']) {
      await expect(rig.client.savePushSubscription({ endpoint, keys: sub().keys })).rejects.toMatchObject({ status: 400 });
    }
    expect(await rig.client.listPushSubscriptions()).toEqual([]);
  });

  it('sends a real test notification to this device only, or to all', async () => {
    await rig.client.savePushSubscription(sub(1));
    await rig.client.savePushSubscription(sub(2));
    expect(await rig.client.pushTest(sub(1).endpoint)).toEqual({ sent: 1, failed: 0, removed: 0, error: null });
    expect(rig.push.calls.map((c) => c.sub.endpoint)).toEqual([sub(1).endpoint]);
    expect(rig.push.calls[0]!.payload).toMatchObject({ title: 'Atlas', url: '/', test: true });
    expect((await rig.client.pushTest()).sent).toBe(2);
    expect((await rig.client.listPushSubscriptions())[0]!.lastOkAt).not.toBeNull();
  });

  it('a test to a dead subscription removes it; a failing one is reported; none subscribed is a 404', async () => {
    await rig.client.savePushSubscription(sub(1));
    rig.push.next.set(sub(1).endpoint, { kind: 'gone' });
    expect(await rig.client.pushTest(sub(1).endpoint)).toMatchObject({ sent: 0, removed: 1 });
    expect(await rig.client.listPushSubscriptions()).toEqual([]);
    await expect(rig.client.pushTest(sub(1).endpoint)).rejects.toMatchObject({ status: 404, code: 'not_subscribed' });
    await rig.client.savePushSubscription(sub(3));
    rig.push.next.set(sub(3).endpoint, { kind: 'fail', error: 'push service answered 403' });
    expect(await rig.client.pushTest()).toMatchObject({ sent: 0, failed: 1, error: 'push service answered 403' });
    expect((await rig.client.listPushSubscriptions())[0]!.lastError).toBe('push service answered 403');
  });

  it('guesses a device name', () => {
    expect(deviceLabel(IPHONE_UA)).toBe('iPhone');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0')).toBe('Firefox on Windows');
    expect(deviceLabel(undefined)).toBe('Browser');
  });
});

describe('reminders through REST, settings, health and MCP', () => {
  it('creates and edits a task with a due date, All-day and reminders over REST', async () => {
    const due = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const made = await rig.client.createNode({ kind: 'task', title: 'Lab report', parentId: spotter, dueAt: due });
    expect(made.node).toMatchObject({ reminders: [0, 1440], dueAllDay: false });
    const edited = await rig.client.patchNode(made.node.id, { dueAllDay: true, reminders: [0, 10_080] });
    expect(edited.node).toMatchObject({ dueAllDay: true, reminders: [0, 10_080] });
    await expect(rig.client.patchNode(made.node.id, { reminders: [0, 60, 120] })).rejects.toBeInstanceOf(ApiError);
    await expect(rig.client.patchNode(made.node.id, { reminders: [60] })).rejects.toMatchObject({ status: 400 }); // all-day: whole days only
  });

  it('reads and saves the reminder settings', async () => {
    expect(await rig.client.getSettings()).toMatchObject({ timeZone: 'America/Los_Angeles', allDayReminderTime: '09:00', defaultReminders: [0, 1440], emailBackup: true });
    const s = await rig.client.putSettings({ timeZone: 'America/New_York', emailBackup: false });
    expect(s).toMatchObject({ timeZone: 'America/New_York', emailBackup: false });
    await expect(rig.client.putSettings({ timeZone: 'Nowhere/Land' })).rejects.toMatchObject({ status: 400 });
  });

  it('shows the reminder state in /api/health', async () => {
    const h = (await (await rig.raw('/api/health', { cookie: null, csrf: null })).json()) as { ok: boolean; reminders: { lastTickAt: string | null; due24h: number; failed24h: number } };
    expect(h.ok).toBe(true);
    expect(h.reminders).toEqual({ lastTickAt: null, due24h: 0, failed24h: 0 });
    await rig.app.reminders.tick();
    const h2 = (await (await rig.raw('/api/health', { cookie: null, csrf: null })).json()) as typeof h;
    expect(h2.reminders.lastTickAt).not.toBeNull();
  });

  it('an agent sets and reads them over MCP', async () => {
    const token = await rig.client.createToken({ name: 'reminders MCP test', scope: 'full' });
    const mcp = new Client({ name: 'test', version: '1' });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        fetch: async (input, init) => rig.app.request(input as string, init),
        requestInit: { headers: { host: 'atlas.test', 'x-forwarded-for': '10.0.0.9', 'x-forwarded-proto': 'https', authorization: `Bearer ${token.secret}` } },
      }),
    );
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = (await mcp.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
      let data: Json = {};
      try {
        data = JSON.parse(r.content[0]!.text) as Json;
      } catch {
        /* an error message */
      }
      return { isError: !!r.isError, data };
    };
    const due = new Date(Date.now() + 4 * 86_400_000).toISOString();
    const made = await call('create_node', { kind: 'task', title: 'MCP task', parentId: spotter, dueAt: due, reason: 'test' });
    expect(made.isError).toBe(false);
    const nid = (made.data.id ?? made.data.node?.id) as string;
    expect((await rig.client.getNode(nid)).node.reminders).toEqual([0, 1440]);
    expect((await call('update_node', { id: nid, reminders: [60], dueAllDay: false, reason: 'test' })).isError).toBe(false);
    expect((await call('update_node', { id: nid, reminders: [1, 2, 3], reason: 'test' })).isError).toBe(true);
    const got = await call('get_node', { id: nid });
    expect(got.data.node).toMatchObject({ dueAllDay: false, reminders: [60] });
    // just a day = an all-day due, on both tools
    expect((await call('update_node', { id: nid, dueAt: '2027-03-19', reason: 'test' })).isError).toBe(false);
    expect((await call('get_node', { id: nid })).data.node).toMatchObject({ dueAt: '2027-03-19T19:00:00.000Z', dueAllDay: true, reminders: [0] });
    const day = await call('create_node', { kind: 'task', title: 'MCP day task', parentId: spotter, dueAt: '2027-03-19', reason: 'test' });
    expect((await rig.client.getNode((day.data.id ?? day.data.node?.id) as string)).node).toMatchObject({ dueAt: '2027-03-19T19:00:00.000Z', dueAllDay: true, reminders: [0, 1440] });
    await mcp.close();
  });
});

describe('VAPID keys and the web push sender', () => {
  it('makes vapid.json once, keeps it, and reads the same keys again', () => {
    const dir = tmp();
    const a = loadVapid(dir);
    expect(a.publicKey).toMatch(/^[\w-]{80,}$/);
    expect(existsSync(join(dir, 'vapid.json'))).toBe(true);
    expect(loadVapid(dir)).toEqual(a);
    if (process.platform !== 'win32') expect(statSync(join(dir, 'vapid.json')).mode & 0o077).toBe(0);
    writeFileSync(join(dir, 'vapid.json'), '{broken');
    expect(() => loadVapid(dir)).toThrow(); // a damaged file is never silently replaced (it would end every subscription)
  });

  it('never puts the private key in the API or the health check', async () => {
    const dir = tmp();
    const keys = loadVapid(dir);
    const sender = createWebPushSender({ keys: () => loadVapid(dir), subject: 'mailto:test@example.test' });
    expect(sender.publicKey).toBe(keys.publicKey);
    expect(JSON.stringify(await (await rig.raw('/api/health')).json())).not.toContain(keys.privateKey);
  });

  it('sends with VAPID, urgency, TTL and topic, and the keys and subject it uses are valid to web-push (no network)', async () => {
    const dir = tmp();
    const keys = loadVapid(dir);
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const subscription = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
    const seen: { sub: unknown; body: unknown; opts: Record<string, unknown> }[] = [];
    const transport = (async (s: unknown, body: unknown, opts: Record<string, unknown>) => {
      seen.push({ sub: s, body, opts });
      return { statusCode: 201, body: '', headers: {} };
    }) as unknown as typeof webpush.sendNotification;
    for (const subject of ['https://atlas.example.test', 'mailto:me@example.test']) {
      seen.length = 0;
      const sender = createWebPushSender({ keys: () => keys, subject, transport });
      const out = await sender.send({ id: '1', endpoint: subscription.endpoint, p256dh: subscription.keys.p256dh, auth: subscription.keys.auth }, { title: 'T', body: 'B', tag: 't', url: '/' }, { ttlSeconds: 6 * 3600, topic: 'abcdef0123456789abcdef0123456789' });
      expect(out).toEqual({ kind: 'ok' });
      expect(seen[0]!.sub).toEqual(subscription);
      expect(JSON.parse(seen[0]!.body as string)).toMatchObject({ title: 'T', body: 'B', tag: 't', url: '/' });
      expect(seen[0]!.opts).toMatchObject({ TTL: 21_600, urgency: 'high', topic: 'abcdef0123456789abcdef0123456789', vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey } });
      // the real library accepts those VAPID details and builds a valid Authorization header from them
      const h = webpush.getVapidHeaders('https://web.push.apple.com', subject, keys.publicKey, keys.privateKey, 'aes128gcm');
      expect(h.Authorization).toMatch(/^vapid t=.+, k=.+$/);
    }
    // and the payload can be encrypted for a browser-style subscription key
    const enc = await webpush.encrypt(subscription.keys.p256dh, subscription.keys.auth, Buffer.from('{"title":"T"}'), 'aes128gcm');
    expect(Buffer.isBuffer(enc) || typeof enc === 'object').toBe(true);
  });

  it('turns the push service answers into outcomes: 404/410 gone, 429/5xx/network retry, other 4xx fail', async () => {
    const reply: { statusCode?: number } = {};
    const transport = (async () => {
      throw Object.assign(new Error('x'), reply.statusCode ? { statusCode: reply.statusCode } : {});
    }) as unknown as typeof webpush.sendNotification;
    const sender = createWebPushSender({ keys: () => loadVapid(tmp()), subject: 'mailto:test@example.test', transport });
    const s = { id: '1', endpoint: 'https://push.example.test/x', p256dh: 'p', auth: 'a' };
    const p = { title: 'T', body: 'B', tag: 't', url: '/' };
    const answer = async (statusCode?: number) => {
      reply.statusCode = statusCode;
      return sender.send(s, p);
    };
    expect(await answer(410)).toEqual({ kind: 'gone' });
    expect(await answer(404)).toEqual({ kind: 'gone' });
    expect(await answer(429)).toMatchObject({ kind: 'retry' });
    expect(await answer(503)).toMatchObject({ kind: 'retry' });
    expect(await answer(undefined)).toMatchObject({ kind: 'retry', error: expect.stringContaining('network error') });
    expect(await answer(403)).toEqual({ kind: 'fail', error: 'push service answered 403' });
    expect(await answer(413)).toEqual({ kind: 'fail', error: 'push service answered 413' });
  });

  it('the fake driver (tests and e2e only) records pushes and never touches the network', async () => {
    const dir = tmp();
    const fake = createFakePushSender(dir);
    expect(await fake.send({ id: '1', endpoint: 'https://push.example.test/x', p256dh: 'p', auth: 'a' }, { title: 'T', body: 'B', tag: 't', url: '/' })).toEqual({ kind: 'ok' });
    expect(readFileSync(join(dir, 'fake-push.jsonl'), 'utf8')).toContain('"title":"T"');
    expect(await fake.send({ id: '2', endpoint: 'https://push.example.test/gone', p256dh: 'p', auth: 'a' }, { title: 'T', body: 'B', tag: 't', url: '/' })).toEqual({ kind: 'gone' });
    expect(loadConfig({ DATABASE_URL: 'postgres://x' }).pushDriver).toBe('web');
    expect(loadConfig({ DATABASE_URL: 'postgres://x', ATLAS_PUSH_DRIVER: 'fake' }).pushDriver).toBe('fake');
  });
});

describe('backup email setup', () => {
  const env = { ALERT_SMTP_HOST: 'smtp.example.test', ALERT_SMTP_PORT: '587', ALERT_SMTP_USER: 'bot@example.test', ALERT_SMTP_PASSWORD: 'secret', ALERT_FROM: 'Atlas <bot@example.test>', ALERT_TO: 'me@example.test' };

  it('reads the six ALERT_* values from the environment, all or nothing', () => {
    expect(smtpFromEnv(env)).toEqual({ host: 'smtp.example.test', port: 587, user: 'bot@example.test', password: 'secret', from: 'Atlas <bot@example.test>', to: 'me@example.test' });
    expect(smtpFromEnv({ ...env, ALERT_FROM: undefined })).toMatchObject({ from: 'bot@example.test' });
    expect(smtpFromEnv({ ...env, ALERT_SMTP_PASSWORD: undefined })).toBeNull();
    expect(smtpFromEnv({ ...env, ALERT_TO: '' })).toBeNull();
    expect(smtpFromEnv({})).toBeNull();
    expect(loadConfig({ DATABASE_URL: 'postgres://x', ...env }).smtp?.host).toBe('smtp.example.test');
    expect(loadConfig({ DATABASE_URL: 'postgres://x' }).smtp).toBeNull();
  });

  it('sends from ALERT_FROM to ALERT_TO with the subject, text and html (nodemailer JSON transport, nothing leaves this machine)', async () => {
    const cfg = smtpFromEnv(env)!;
    const sender = createSmtpEmailSender(cfg, nodemailer.createTransport({ jsonTransport: true }) as never);
    expect(sender.to).toBe('me@example.test');
    const sent: unknown[] = [];
    const spy = nodemailer.createTransport({ jsonTransport: true });
    const orig = spy.sendMail.bind(spy);
    spy.sendMail = (async (m: never) => (sent.push(await orig(m)), sent.at(-1))) as never;
    await createSmtpEmailSender(cfg, spy).send(reminderEmail({ title: 'Hand in lab', when: 'Due tomorrow', place: 'Spotter', link: 'https://atlas.example.test/?item=abc' }));
    const msg = JSON.parse((sent[0] as { message: string }).message);
    expect(msg).toMatchObject({ subject: 'Reminder: Hand in lab', from: { name: 'Atlas', address: 'bot@example.test' }, to: [{ address: 'me@example.test' }] });
    expect(msg.html).toContain('Open in Atlas');
    expect(msg.text).toContain('Hand in lab');
  });

  it('writes a plain mail with a link, and escapes the title', () => {
    const m = reminderEmail({ title: 'Read <b>ch. 4</b> & "quiz"', when: 'Due tomorrow 5:00 PM', place: 'CSC 4553', link: 'https://atlas.example.test/?item=abc' });
    expect(m.subject).toBe('Reminder: Read <b>ch. 4</b> & "quiz"');
    expect(m.text).toBe('Read <b>ch. 4</b> & "quiz"\nDue tomorrow 5:00 PM · CSC 4553\nhttps://atlas.example.test/?item=abc');
    expect(m.html).toContain('Read &lt;b&gt;ch. 4&lt;/b&gt; &amp; &quot;quiz&quot;');
    expect(m.html).not.toContain('<b>ch. 4</b>');
    expect(m.html).toContain('href="https://atlas.example.test/?item=abc"');
    expect(reminderEmail({ title: 'x', when: 'y', place: null, link: null }).html).not.toContain('Open in Atlas');
  });
});
