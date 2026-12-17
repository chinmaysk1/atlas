// Notifications on this device (REMINDERS S2): the permission, the push subscription and the server's copy of it.
// The permission request has to run inside the tap, before any other await, or iOS refuses it.
import { ApiError, type PushSubscriptionInfo } from '@atlas/core/api';
import { atlas } from './data/api';

/** off: not turned on yet. on: subscribed. blocked: refused in the system settings. install: iPhone, not opened from the Home Screen. */
export type PushState = 'unsupported' | 'install' | 'blocked' | 'off' | 'on';

const IOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** True when Atlas runs as the installed Home Screen app. */
export function isStandalone(): boolean {
  return (navigator as unknown as { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;
}

/** "This iPhone", "This iPad", "This phone" (Android) or "This computer". */
export const thisDevice = () => {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? 'This iPhone' : /iPad/.test(ua) ? 'This iPad' : /Android/.test(ua) ? 'This phone' : 'This computer';
};

/** What to do about notifications that can't be turned on from here. */
export const notificationsHelp = (state: 'install' | 'blocked') =>
  state === 'install'
    ? 'In Safari: Share → Add to Home Screen, then open Atlas from there.'
    : IOS()
      ? `${/iPad/.test(navigator.userAgent) ? 'iPad' : 'iPhone'} Settings → Notifications → Atlas`
      : 'Allow notifications for Atlas in your browser’s site settings.';

const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && new Uint8Array(a).length === b.length && new Uint8Array(a).every((v, i) => v === b[i]);

async function registration() {
  return navigator.serviceWorker.ready;
}

function payloadOf(sub: PushSubscription) {
  const j = sub.toJSON();
  // named on the server ("iPhone", "Firefox on Windows")
  return { endpoint: sub.endpoint, keys: { p256dh: j.keys?.p256dh ?? '', auth: j.keys?.auth ?? '' } };
}

/** Where this device stands. Heals the server's copy when the phone is subscribed but the server lost it. */
export async function pushState(): Promise<PushState> {
  if (!canPush()) return IOS() && !isStandalone() ? 'install' : 'unsupported';
  if (IOS() && !isStandalone()) return 'install';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted') return 'off';
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return 'off';
  try {
    const known = await atlas.listPushSubscriptions();
    if (!known.some((s) => s.endpoint === sub.endpoint)) await atlas.savePushSubscription(payloadOf(sub));
  } catch {
    /* offline: it is still subscribed here */
  }
  return 'on';
}

/**
 * Asks for permission and subscribes. Call it straight from the tap handler: the permission request is the first
 * thing that happens, before any await.
 */
export async function enablePush(): Promise<PushState> {
  if (!canPush()) return IOS() ? 'install' : 'unsupported';
  const permission = await Notification.requestPermission(); // first await, still inside the tap
  if (permission === 'denied') return 'blocked';
  if (permission !== 'granted') return 'off';
  const reg = await registration();
  const key = keyBytes(await atlas.pushKey());
  let sub = await reg.pushManager.getSubscription();
  // a subscription made for an older server key can never receive our pushes
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await atlas.savePushSubscription(payloadOf(sub));
  return 'on';
}

/** Turns notifications off on this device: the server forgets it and the browser drops it. */
export async function disablePush(): Promise<PushState> {
  if (!canPush()) return 'unsupported';
  const sub = await (await registration()).pushManager.getSubscription();
  if (sub) {
    try {
      const known = await atlas.listPushSubscriptions();
      const mine = known.find((s) => s.endpoint === sub.endpoint);
      if (mine) await atlas.deletePushSubscription(mine.id);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
    await sub.unsubscribe();
  }
  return Notification.permission === 'denied' ? 'blocked' : 'off';
}

/** The other devices that get notifications (this one left out). */
export async function otherDevices(): Promise<PushSubscriptionInfo[]> {
  const mine = canPush() && Notification.permission === 'granted' ? await (await registration()).pushManager.getSubscription() : null;
  return (await atlas.listPushSubscriptions()).filter((s) => s.endpoint !== mine?.endpoint);
}

/** A real test notification to this device. Returns a plain sentence for the screen. */
export async function sendTest(): Promise<{ ok: boolean; message: string }> {
  if (!canPush()) return { ok: false, message: 'This device cannot show notifications' };
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return { ok: false, message: 'Turn notifications on first' };
  try {
    const r = await atlas.pushTest(sub.endpoint);
    if (r.sent > 0) return { ok: true, message: 'Sent. It should arrive in a few seconds' };
    if (r.removed > 0) return { ok: false, message: 'This device was no longer valid. Turn notifications on again' };
    return { ok: false, message: r.error ? `The push service said no: ${r.error}` : 'Could not send' };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'not_subscribed') return { ok: false, message: 'Turn notifications on again' };
    return { ok: false, message: err instanceof ApiError && err.isNetwork ? 'Needs a connection' : 'Could not send' };
  }
}

/** On app start: if this device is subscribed, make sure the server has its current endpoint. */
export function syncPushOnStart() {
  if (!canPush() || Notification.permission !== 'granted') return;
  void pushState().catch(() => undefined);
}
