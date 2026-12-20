// Pings to this browser (server/beacon.ts): whether it takes them is the browser's own to say (its subscription at its
// push service, made with the server's key and shown by the service worker, public/sw.js), and the server is told
// which account each is for. So nothing is kept here: the browser is asked.
import { useEffect, useState } from 'react';
import { PUSH_PATH } from '../shared/paths';
import { askJson } from './ask';

/**
 * What this browser can do about pings. `none`: nothing, and no switch is shown (the server sends none, or this one
 * cannot take them). `home`: an iPhone, which can only once the game is on its home screen and opened from
 * there. `blocked`: it has been told never to show the game's notifications. Else whether it takes them.
 */
export type Pushes = 'none' | 'home' | 'blocked' | 'off' | 'on';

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

/** Signing out: this browser takes no more pings, whoever's they were (a browser left signed out is nobody's to ping). */
export async function forgetPush(): Promise<void> {
  const had = await (await manager())?.getSubscription();
  if (had) await Promise.all([had.unsubscribe(), tell('DELETE', { endpoint: had.endpoint })]);
}

/**
 * Whether this browser takes the pings of `who` (whoever is signed in), the way to say it should or should not, and
 * whether the server sends pings at all (with none sent there is no Beacon to show). One that already takes them is
 * theirs from now on, whoever's it was.
 */
export function usePush(who: string): [Pushes, (on: boolean) => Promise<void>, boolean] {
  const [pushes, setPushes] = useState<Pushes>('none');
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    void (async () => {
      const { status, body } = await askJson(PUSH_PATH);
      const said = (body as { key?: unknown } | null)?.key;
      if (status !== 200 || typeof said !== 'string') return;
      const push = await manager().catch(() => null);
      const had = await push?.getSubscription().catch(() => null);
      if (stale) return;
      setKey(said);
      if (!push) return setPushes(iPhone() && !onHomeScreen() ? 'home' : 'none');
      if (Notification.permission === 'denied') return setPushes('blocked');
      const on = !!had && (await tell('PUT', had.toJSON()));
      if (!stale) setPushes(on ? 'on' : 'off');
    })();
    return () => {
      stale = true;
    };
  }, [who]);
  const set = async (on: boolean): Promise<void> => {
    const push = await manager();
    if (!push || !key) return;
    if (!on) return (await forgetPush(), setPushes('off'));
    const had = await push.getSubscription();
    if ((await Notification.requestPermission()) !== 'granted') return setPushes(Notification.permission === 'denied' ? 'blocked' : 'off');
    const now = had ?? (await push.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
    const taken = await tell('PUT', now.toJSON());
    setPushes(taken ? 'on' : 'off');
    // (Shown at once: a computer that hides the browser's notifications says nothing of it, and the one not seen does.)
    if (taken) await (await worker())?.showNotification('Notifications are on', { icon: '/icon-512.png', tag: 'on' });
  };
  return [pushes, (on) => set(on).catch(() => {}), key !== null];
}
