// Beacon: when someone signed in sits down at a public table with a seat free, those who follow them are pinged, and
// the ping leads to that table. Who is pinged is the sitter's to say (their Beacon: nobody unless they turn it on, those
// they follow back, or every follower); a ping arrives at each browser a receiver turned them on in (web push; server/accounts.ts `pinged`),
// and at none unless they did.
//
// A room says who has come to it (`RoomOptions.came`) and whether their followers may be called there (`Room.calls`:
// never to a private table, nor a full one); the server waits out a new table's first moments, its host's time to make
// it private (server/index.ts). What is here is the rest: who it goes to, how often, and the sending.
import { sendNotification, WebPushError } from 'web-push';
import type { Device } from '../shared/types';
import type { Accounts } from './accounts';
import { windowed } from './limit';

/** Whoever sat down is pinged of to any one follower once in this long, however often they leave and come back. */
export const PING_EVERY_MS = 60 * 60 * 1000;

/** A ping: who is at a table, going by what name there, and where that table is. */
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

/** What the environment asks for: the keys, or none (both or neither; the subject is the app's own address unless said). */
export function pushFromEnv(env: NodeJS.ProcessEnv = process.env): PushOptions | null {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = env;
  const subject = env.VAPID_SUBJECT || env.PUBLIC_URL;
  if (!!publicKey !== !!privateKey) console.warn(`pings to browsers are off: ${publicKey ? 'VAPID_PRIVATE_KEY' : 'VAPID_PUBLIC_KEY'} not set`);
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

/** To a browser, by web push: shown by the service worker (public/sw.js), which opens the table when it is tapped. */
export const byPush =
  ({ publicKey, privateKey, subject }: PushOptions): Push =>
  async ({ endpoint, p256dh, auth }, ping) => {
    try {
      // (Kept by the push service for as long as a ping is worth having: a table found an hour on has moved on.)
      await sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify({ title: said(ping), body: `Table ${ping.code}`, url: ping.url }), { vapidDetails: { subject, publicKey, privateKey }, TTL: PING_EVERY_MS / 1000, timeout: 10_000 });
    } catch (err) {
      if (!(err instanceof WebPushError)) throw new Refused((err as NodeJS.ErrnoException).code ?? 'not sent');
      if (err.statusCode === 404 || err.statusCode === 410) return 'gone';
      throw new Refused(`answered ${err.statusCode}`);
    }
  };

export interface Beacon {
  /** `account`, who goes by `name` there, is at table `code`, and their followers may be called to it: each is pinged, unless they are `there` already, or were pinged of this account within the hour. */
  ping(account: string, name: string, code: string, there: (account: string) => boolean): void;
}

/** `url`: where the app is reached from outside. */
export function openBeacon({ accounts, url, push, now = Date.now }: { accounts: Pick<Accounts, 'pinged' | 'unsubscribe'>; url: string; push: Push; now?: () => number }): Beacon {
  /** The one place a ping is counted: by who it is of and who it goes to. Kept in memory: a restart forgiving an hour's count costs little. */
  const allowance = windowed<string>(1, PING_EVERY_MS, now);
  return {
    ping(account, name, code, there) {
      const ping: Ping = { name, code, url: `${url}/?room=${code}` };
      for (const to of accounts.pinged(account)) {
        if (there(to.id) || !allowance.take(`${account}\n${to.id}`)) continue;
        for (const device of to.devices) {
          // (Said in the log, by the push service alone: a ping taken there and not seen was hidden by the device.)
          const log = (what: string): void => console.log(`beacon: a ping to table ${code} ${what} (${new URL(device.endpoint).hostname})`);
          void push(device, ping).then(
            (went) => {
              log(went === 'gone' ? 'found the browser gone' : 'sent');
              if (went === 'gone') accounts.unsubscribe(device.endpoint);
            },
            (err: unknown) => log(`not sent: ${err instanceof Refused ? err.message : 'failed'}`),
          );
        }
      }
    },
  };
}
