// Beacon: when someone signed in sits down at a public table with a seat free, those who follow them are pinged, and
// the ping leads to that table. Who is pinged is the sitter's to say (their Beacon: nobody unless they turn it on, those
// they follow back, or every follower); a ping arrives at each browser a receiver turned them on in (web push; server/accounts.ts `pinged`),
// and at none unless they did.
//
// A room says who has come to it (`RoomOptions.came`) and whether their followers may be called there (`Room.calls`:
// never to a private table, nor a full one); the server waits out a new table's first moments, its host's time to make
// it private (server/index.ts). What is here is the rest: who it goes to, how often, and the sending.
import { createECDH } from 'node:crypto';
import { getVapidHeaders, sendNotification, WebPushError } from 'web-push';
import type { Device } from '../shared/types';
import type { Accounts } from './accounts';
import { windowed } from './limit';

/** Whoever sat down is pinged of to any one follower once in this long, however often they leave and come back. */
export const PING_EVERY_MS = 60 * 60 * 1000;

/** How long a push service keeps a ping for a browser it cannot reach just now: a table found much later has moved on. */
const PING_KEPT_S = 10 * 60;
/** How many pings are on their way at once. Each is sealed for its browser first, which is the game's time: the rest wait, a batch at a time, with the game having its turn between. */
const AT_ONCE = 10;

/** A ping: who is at a table, by the name their page goes by (theirs at the table, if it has none), and where that table is: a path of this site's. */
export interface Ping {
  name: string;
  code: string;
  url: string;
}

/** What a ping says. */
export const said = ({ name }: Pick<Ping, 'name'>): string => `${name} is at a table`;

/** A push service's refusal of a ping, by its status alone: its own error names the browser's address, which is not for the log. */
class Refused extends Error {}

/** How a ping goes to a browser. Answers 'gone' for one that takes no more (its push service says so): it is forgotten. */
export type Push = (device: Device, ping: Ping) => Promise<'gone' | void>;

/** The keys pings to browsers are signed with (`npx web-push generate-vapid-keys`), and who to tell if they go wrong: a `mailto:` or `https:` address. */
export interface PushOptions {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** What is wrong with `keys`, as pings would be signed with them: null for nothing. */
function wrongWith({ publicKey, privateKey, subject }: PushOptions): string | null {
  try {
    getVapidHeaders('https://push.example', subject, publicKey, privateKey, 'aes128gcm');
    const pair = createECDH('prime256v1');
    pair.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    return pair.getPublicKey('base64url') === publicKey ? null : 'VAPID_PUBLIC_KEY is not the public key of VAPID_PRIVATE_KEY';
  } catch (err) {
    return (err as Error).message; // (web-push says which, and never what it is)
  }
}

/** What the environment asks for: the keys, or none (both or neither; the subject is the app's own address unless said). Keys no ping could be signed with are none: said as the server starts, not as each ping fails. */
export function pushFromEnv(env: NodeJS.ProcessEnv = process.env): PushOptions | null {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = env;
  const subject = env.VAPID_SUBJECT || env.PUBLIC_URL;
  if (!!publicKey !== !!privateKey) console.warn(`pings to browsers are off: ${publicKey ? 'VAPID_PRIVATE_KEY' : 'VAPID_PUBLIC_KEY'} not set`);
  if (!publicKey || !privateKey || !subject) return null;
  const wrong = wrongWith({ publicKey, privateKey, subject });
  if (wrong) console.warn(`pings to browsers are off: ${wrong}`);
  return wrong ? null : { publicKey, privateKey, subject };
}

/** To a browser, by web push: shown by the service worker (public/sw.js), which opens the table when it is tapped. */
export const byPush =
  ({ publicKey, privateKey, subject }: PushOptions): Push =>
  async ({ endpoint, p256dh, auth }, ping) => {
    try {
      await sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify({ title: said(ping), body: `Table ${ping.code}`, url: ping.url }), { vapidDetails: { subject, publicKey, privateKey }, TTL: PING_KEPT_S, timeout: 10_000 });
    } catch (err) {
      if (!(err instanceof WebPushError)) throw new Refused((err as NodeJS.ErrnoException).code ?? 'not sent');
      if (err.statusCode === 404 || err.statusCode === 410) return 'gone';
      throw new Refused(`answered ${err.statusCode}`);
    }
  };

export interface Beacon {
  /** `account`, who goes by `name` there, is at table `code`, and their followers may be called to it: each is pinged, unless they are `there` already, or were pinged of this account within the hour. One none of whose browsers could be reached was not pinged. */
  ping(account: string, name: string, code: string, there: (account: string) => boolean): void;
}

export function openBeacon({ accounts, push, now = Date.now }: { accounts: Pick<Accounts, 'pinged' | 'takes' | 'unsubscribe' | 'current'>; push: Push; now?: () => number }): Beacon {
  /** The one place a ping is counted: by who it is of and who it goes to. Kept in memory: a restart forgiving an hour's count costs little. */
  const allowance = windowed<string>(1, PING_EVERY_MS, now);
  /** Sends `ping` to a browser of `to`'s, if it takes theirs still, and says in the log how it went, by its push service alone (a ping taken there and not seen was hidden by the device): whether it went. */
  const send = async (to: string, device: Device, ping: Ping): Promise<boolean> => {
    if (!accounts.takes(to, device)) return false; // (turned off, or signed out there, while it waited its turn)
    const log = (what: string): void => console.log(`beacon: a ping to table ${ping.code} ${what} (${new URL(device.endpoint).hostname})`);
    try {
      const went = await push(device, ping);
      log(went === 'gone' ? 'found the browser gone' : 'sent');
      if (went === 'gone') accounts.unsubscribe(to, device.endpoint, device.auth); // (as it was tried: told of anew meanwhile, it is not gone)
      return went !== 'gone';
    } catch (err) {
      log(`not sent: ${err instanceof Refused ? err.message : 'failed'}`);
      return false;
    }
  };
  return {
    ping(account, name, code, there) {
      const ping: Ping = { name: accounts.current(account)?.name ?? name, code, url: `/?room=${code}` };
      const to = accounts.pinged(account).flatMap(({ id, devices }) => {
        const of = `${account}\n${id}`;
        if (there(id) || !allowance.take(of)) return [];
        let [left, went] = [devices.length, false];
        return devices.map((device) => async (): Promise<void> => {
          went = (await send(id, device, ping)) || went;
          if (--left === 0 && !went) allowance.give(of); // (not one of them reached: the next time is their first)
        });
      });
      void (async () => {
        for (let i = 0; i < to.length; i += AT_ONCE) await Promise.all(to.slice(i, i + AT_ONCE).map((go) => go()));
      })();
    },
  };
}
