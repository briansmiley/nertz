// Pings to this browser (server/beacon.ts): whether it takes them is the browser's own to say (its subscription at its
// push service, made with the server's key and shown by the service worker, public/sw.js), and the server is told
// which account each is for. All that is kept here is whose pings they are (`OF_KEY`): once someone else is signed in, or
// nobody, the browser takes none (`settlePush`), however the signing in ended.
import { useEffect, useState } from 'react';
import { PUSH_PATH } from '../shared/paths';
import { askJson } from './ask';

/**
 * What this browser can do about pings. `none`: nothing, and no switch is shown (the server sends none, or this one
 * cannot take them). `home`: an iPhone, which can only once the game is on its home screen and opened from
 * there. `blocked`: it has been told never to show the game's notifications. Else whether it takes them, or could not be
 * made to just now (`failed`).
 */
export type Pushes = 'none' | 'home' | 'blocked' | 'off' | 'on' | 'failed';

const tell = (method: 'PUT' | 'DELETE', body: object): Promise<boolean> =>
  fetch(PUSH_PATH, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(
    (res) => res.ok,
    () => false,
  );

/** The service worker, if this browser has one that can take pings and show them. */
const worker = async (): Promise<ServiceWorkerRegistration | null> => ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window ? ((await navigator.serviceWorker.getRegistration()) ?? null) : null);
/** Its own way to the push service. */
const manager = async (): Promise<PushManager | null> => (await worker())?.pushManager ?? null;

const iPhone = (): boolean => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const onHomeScreen = (): boolean => (navigator as { standalone?: boolean }).standalone === true;

const OF_KEY = 'nertz.pushOf';
/** Whose pings this browser takes (an account's id), if it takes any. */
function takenFor(): string | null {
  try {
    return localStorage.getItem(OF_KEY);
  } catch {
    return null;
  }
}
function setTakenFor(who: string | null): void {
  try {
    if (who) localStorage.setItem(OF_KEY, who);
    else localStorage.removeItem(OF_KEY);
  } catch {
    // no storage: it takes pings until the page is next opened
  }
}

/** What is done to the subscription, one thing at a time: each sees what the one before it left. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const done = last.then(job);
  last = done.catch(() => {});
  return done;
}

async function drop(push: PushManager | null): Promise<void> {
  const had = await push?.getSubscription();
  if (had) await Promise.all([had.unsubscribe(), tell('DELETE', { endpoint: had.endpoint })]);
  setTakenFor(null);
}

/** This browser takes no more pings, whoever's they were. */
export const forgetPush = (): Promise<void> => inTurn(async () => drop(await manager()));

/** The server has said who is signed in (an account's id, or null for nobody): pings taken here for anyone else are taken no more. */
export const settlePush = (who: string | null): Promise<void> =>
  inTurn(async () => {
    if (who === null || takenFor() !== who) await drop(await manager());
  });

/** Whether `had` was made with the server's `key`: one made with another takes none of its pings. */
function madeWith(had: PushSubscription, key: string): boolean {
  const its = had.options?.applicationServerKey;
  return !its || btoa(String.fromCharCode(...new Uint8Array(its))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === key;
}

/** Has this browser take the pings of `who`: whether it does, and the server knows. */
async function take(push: PushManager, who: string, key: string): Promise<boolean> {
  let had = await push.getSubscription();
  if (had && !madeWith(had, key)) had = (await drop(push), null);
  const now = had ?? (await push.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  const taken = await tell('PUT', now.toJSON());
  if (taken) setTakenFor(who);
  else await drop(push);
  return taken;
}

/** How this browser stands with the pings of `who`, the server's key being `key`. One that takes them is told to the server again, in case it has forgotten; and one that did with an older key takes them with this one. */
export const pushesFor = (who: string, key: string): Promise<Pushes> =>
  inTurn(async () => {
    const push = await manager().catch(() => null);
    if (!push) return iPhone() && !onHomeScreen() ? 'home' : 'none';
    if (Notification.permission === 'denied') return 'blocked';
    const had = await push.getSubscription();
    if (!had || takenFor() !== who) return 'off';
    if (!madeWith(had, key)) return (await take(push, who, key).catch(() => false)) ? 'on' : 'failed';
    await tell('PUT', had.toJSON());
    return 'on';
  });

/** Turns the pings of `who` on in this browser, asking for its leave: how it then stands. */
export async function turnOn(who: string, key: string): Promise<Pushes> {
  const leave = await Notification.requestPermission(); // (first: it has to come of the press itself)
  if (leave !== 'granted') return leave === 'denied' ? 'blocked' : 'off';
  const taken = await inTurn(async () => {
    const push = await manager();
    return !!push && take(push, who, key);
  }).catch(() => false);
  if (!taken) return 'failed';
  // (Shown at once: a computer that hides the browser's notifications says nothing of it, and the one not seen does.)
  await (await worker())?.showNotification('Notifications are on', { icon: '/icon-512.png', tag: 'on' }).catch(() => {});
  return 'on';
}

/** Whether this browser takes the pings of `who` (whoever is signed in), the way to say it should or should not, and whether the server sends pings at all (with none sent there is no Beacon to show). */
export function usePush(who: string): [Pushes, (on: boolean) => Promise<void>, boolean] {
  const [pushes, setPushes] = useState<Pushes>('none');
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    void (async () => {
      const { status, body } = await askJson(PUSH_PATH);
      const said = (body as { key?: unknown } | null)?.key;
      if (status !== 200 || typeof said !== 'string') return;
      const now = await pushesFor(who, said).catch((): Pushes => 'none');
      if (stale) return;
      setKey(said);
      setPushes(now);
    })();
    return () => {
      stale = true;
    };
  }, [who]);
  const set = async (on: boolean): Promise<void> => {
    if (!key) return;
    if (on) return setPushes(await turnOn(who, key).catch((): Pushes => 'failed'));
    await forgetPush().catch(() => {});
    setPushes('off');
  };
  return [pushes, set, key !== null];
}
