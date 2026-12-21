// Pings to this browser (server/beacon.ts): whether it takes them is the browser's own to say (its subscription at its
// push service, made with the server's key and shown by the service worker, public/sw.js), and the server is told
// which account each is for, and by which signing in: it sends none once that is over. All that is kept here is whose
// pings they are (`OF_KEY`), until one end or the other has ended them (`drop`): each time it is known who is
// signed in (client/who.ts), the server is told again of a browser that takes theirs, and one that takes anyone else's,
// or was turned off, takes none from then on (`settlePush`), however the signing in ended, and with no server to tell.
import { useEffect, useRef, useState } from 'react';
import { PUSH_PATH } from '../shared/paths';
import { askJson } from './ask';
import { alone } from './queue';
import { onWho, readKey, writeKey } from './who';

/**
 * What this browser can do about pings. `none`: nothing, and no switch is shown (the server sends none, or this one
 * cannot take them). `home`: an iPhone, which can only once the game is on its home screen and opened from
 * there. `blocked`: it has been told never to show the game's notifications. Else whether it takes them, or could not be
 * made to just now (`failed`), or be made not to (`stuck`: turned off, and it may be pinged still).
 */
export type Pushes = 'none' | 'home' | 'blocked' | 'off' | 'on' | 'failed' | 'stuck';

/** The server told that this browser takes the pings of `who`: whether it was. */
const tell = async (who: string, sub: PushSubscription): Promise<boolean> => (await askJson(PUSH_PATH, { method: 'PUT', body: sub.toJSON(), as: who })).status === 204;
/** The key the server signs pings with: null for none. */
async function serverKey(): Promise<string | null> {
  const { status, body } = await askJson(PUSH_PATH);
  const key = (body as { key?: unknown } | null)?.key;
  return status === 200 && typeof key === 'string' ? key : null;
}

/** The service worker, if this browser has one that can take pings and show them. */
const worker = async (): Promise<ServiceWorkerRegistration | null> => ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window ? ((await navigator.serviceWorker.getRegistration()) ?? null) : null);
/** Its own way to the push service. */
const manager = async (): Promise<PushManager | null> => (await worker())?.pushManager ?? null;

const iPhone = (): boolean => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const onHomeScreen = (): boolean => (navigator as { standalone?: boolean }).standalone === true;

const OF_KEY = 'nertz.pushOf';
/** Whose pings this browser takes (an account's id), if it takes any. (One with no room to keep that takes none: loaded again, it could neither say so nor end them.) */
const takenFor = (): string | null => readKey(OF_KEY);
const setTakenFor = (who: string | null): boolean => (writeKey(OFF_KEY, null), writeKey(OF_KEY, who));
/** Kept while they were turned off and neither end has heard. */
const OFF_KEY = 'nertz.pushOff';

/** What is done to the subscription, one thing at a time, in whichever window (and by the service worker, under the same lock): each sees what the one before it left. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const done = last.then(() => alone(OF_KEY, job));
  last = done.catch(() => {});
  return done;
}

/** How long after pings could be ended at neither end that is tried again. */
const AGAIN_MS = 30_000;
let again: ReturnType<typeof setTimeout> | undefined;
/**
 * This browser takes nobody's pings from now on: its subscription is given up, and the server told, of whoever's it was.
 * Either will do: whether one did. If neither, it is tried again in a while, and each time it is known who is signed in.
 */
async function drop(push: PushManager | null): Promise<boolean> {
  clearTimeout(again);
  const had = await push?.getSubscription();
  const of = takenFor();
  if (had) {
    const told = of !== null && askJson(PUSH_PATH, { method: 'DELETE', body: { endpoint: had.endpoint, of }, as: null, patience: 10_000 });
    const [here, there] = await Promise.all([had.unsubscribe().catch(() => false), told]);
    if (!here && !(there && there.status === 204)) {
      if (of !== null) again = setTimeout(() => void inTurn(async () => void (takenFor() === of && (await drop(await manager())))).catch(() => {}), AGAIN_MS);
      return false;
    }
  }
  setTakenFor(null);
  return true;
}

/** This browser takes no more pings, whoever's they were: whether either end has ended them yet. */
export const forgetPush = (): Promise<boolean> =>
  inTurn(async () => {
    if (takenFor() !== null) writeKey(OFF_KEY, '1');
    return drop(await manager());
  });

/**
 * Who is signed in is known (an account's id, or null for nobody): pings taken here for anyone else are taken no more;
 * and the server is told again of a browser that takes theirs, as it is now and by the signing in there is now (its push
 * service may have given it another address, or forgotten it: then it asks for one again).
 */
export const settlePush = (who: string | null): Promise<void> =>
  inTurn(async () => {
    const of = takenFor();
    if (of === null) return;
    const push = await manager();
    if (of !== who || readKey(OFF_KEY)) return void (await drop(push));
    if (!push || Notification.permission !== 'granted') return;
    let sub = await push.getSubscription();
    if (!sub) {
      const key = await serverKey();
      if (key) sub = await push.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    if (sub) await tell(who, sub);
  });
onWho((you) => void settlePush(you?.id ?? null).catch(() => {}));

/** The game is looked at: whatever its pings showed has been seen, and goes. */
export async function seen(): Promise<void> {
  for (const shown of (await (await worker())?.getNotifications().catch(() => [])) ?? []) shown.close();
}
if (typeof document !== 'undefined') {
  const look = (): void => void (document.visibilityState === 'visible' && seen().catch(() => {}));
  document.addEventListener('visibilitychange', look);
  look();
}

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
  const taken = await tell(who, now);
  if (taken) return setTakenFor(who) || (await drop(push), false);
  if (!had) await now.unsubscribe(); // (one there was already is left: it may be someone else's, signed in here since)
  return false;
}

/** How this browser stands with the pings of `who`, the server's key being `key`. One that takes them is told to the server again, in case it has forgotten; and one that did with an older key takes them with this one. */
export const pushesFor = (who: string, key: string): Promise<Pushes> =>
  inTurn(async () => {
    const push = await manager().catch(() => null);
    if (!push) return iPhone() && !onHomeScreen() ? 'home' : 'none';
    if (Notification.permission === 'denied') return 'blocked';
    const had = await push.getSubscription();
    if (!had || takenFor() !== who) return 'off';
    if (readKey(OFF_KEY)) return (await drop(push)) ? 'off' : 'stuck';
    if (!madeWith(had, key)) return (await take(push, who, key).catch(() => false)) ? 'on' : 'failed';
    return (await tell(who, had)) ? 'on' : 'failed';
  });

/** The game's icon as this site wears it: the page's own (index.html). */
const ICON = (): string => (typeof document !== 'undefined' && document.querySelector<HTMLLinkElement>('#touch-icon')?.href) || '/icon-180.png';

/** Turns the pings of `who` on in this browser, asking for its leave: how it then stands. */
export async function turnOn(who: string, key: string, wanted = () => true): Promise<Pushes> {
  const leave = await Notification.requestPermission(); // (first: it has to come of the press itself)
  if (!wanted()) return 'off'; // switched back while the permission prompt was open
  if (leave !== 'granted') return leave === 'denied' ? 'blocked' : 'off';
  const taken = await inTurn(async () => {
    const push = await manager();
    return !!push && take(push, who, key);
  }).catch(() => false);
  if (!taken) return 'failed';
  if (!wanted()) return 'off';
  // (Shown at once: a computer that hides the browser's notifications says nothing of it, and the one not seen does.)
  await (await worker())?.showNotification('Notifications are on', { icon: ICON(), tag: 'on' }).catch(() => {});
  return 'on';
}

/** Whether this browser takes the pings of `who` (whoever is signed in), the way to say it should or should not, and whether the server sends pings at all (with none sent there is no Beacon to show). */
export function usePush(who: string): [Pushes, (on: boolean) => Promise<void>, boolean] {
  const latest = useRef(0);
  const [pushes, setPushes] = useState<Pushes>('none');
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    void (async () => {
      const said = await serverKey();
      if (!said) return;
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
    // Show each tap immediately. Subscription changes run in order, but only the last tap can settle the display.
    const request = ++latest.current;
    const current = () => latest.current === request;
    setPushes(on ? 'on' : 'off');
    if (!on) await forgetPush().catch(() => {});
    if (!current()) return;
    const result = on ? turnOn(who, key, current) : pushesFor(who, key);
    const actual = await result.catch((): Pushes => on ? 'failed' : 'stuck');
    if (current()) setPushes(actual);
  };
  return [pushes, set, key !== null];
}
