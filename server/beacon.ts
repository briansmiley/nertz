// Beacon: when someone signed in sits down at a public table with a seat free, those who follow them are pinged, and
// the ping leads to that table. Who is pinged is the sitter's to say (their Beacon: nobody unless they turn it on, those
// they follow back, or every follower); a ping arrives at each browser a receiver turned them on in (web push; server/accounts.ts `pinged`),
// and at none unless they did.
//
// What is sent is not that one sitting down but how things stand a moment after it: everyone the receiver follows
// who is at a table they may be called to just then. So several who sit down together are one ping; and a browser
// shows the one notification, which each ping writes over (public/sw.js), so none is left of a table that is over.
//
// How far apart the pings someone is sent are is theirs to say (`Account.gap`): one due sooner waits until then, and
// says how things stand by then, like any other.
//
// And what a browser shows is kept true: while someone has been pinged, how things stand for them is looked at again
// every so often, and once it has been otherwise for a while (`PING_GONE_MS`: not for a window that dropped and came
// back) the notification is written over, quietly, with who is playing now; or taken away, if nobody is, but not for someone
// at a table themselves, wherever it is: they are looking at the game already. Only while the server
// is up to see it: with nobody connected at all it sleeps (fly.toml), so the last to leave is often not told of. And
// never to an iPhone, which makes a sound for every push: a sound should mean someone is playing.
//
// A room says who has come to it (`RoomOptions.came`) and who of it followers may be called by (`Room.callers`:
// nobody at a private table, nor a full one); the server waits out a new table's first moments, its host's time to make
// it private (server/index.ts). What is here is the rest: who it goes to, how often, and the sending.
import { createECDH } from 'node:crypto';
import { getVapidHeaders, sendNotification, WebPushError } from 'web-push';
import { PING_GAPS, type Device } from '../shared/types';
import type { Accounts } from './accounts';
import { windowed } from './limit';

/** Whoever sat down is pinged of to any one follower once in this long, however often they leave and come back. */
export const PING_EVERY_MS = 60 * 60 * 1000;

/** How long a push service keeps a ping for a browser it cannot reach just now: a table found much later has moved on. */
const PING_KEPT_S = 10 * 60;
/** How many pings are on their way at once. Each is sealed for its browser first, which is the game's time: the rest wait, a batch at a time, with the game having its turn between. */
const AT_ONCE = 10;

/** How long whoever is to be pinged waits to be: those who sit down meanwhile are told of in the one ping. */
export const PING_WAIT_MS = 20_000;
/** How often how things stand is looked at again for those who have been pinged. */
export const PING_CHECK_MS = 30_000;
/** How long things have to have stood otherwise than a notification says before it is written over. */
export const PING_GONE_MS = 2 * 60_000;

/** A table followers may be called to just now (server/index.ts says which), and who of it they may be called by: each by their account and the name they go by there. */
export interface Calling {
  code: string;
  callers: { account: string; name: string }[];
  /** Whether `account` is at it already: nobody is called to where they are. */
  present(account: string): boolean;
}

/**
 * What one receiver is told: who of those they follow is playing, by the names their pages go by (theirs at the table,
 * for a page with none), those who just came first; at which tables; and where it leads, a path of this site's: the
 * table if they are all at one, the receiver's own Following list, which says who is where, if they are at several,
 * and home with nobody at any. `quiet`: not news but what the last one said set right, to be shown without a sound,
 * and only in the place of the one showing.
 */
export interface Ping {
  names: string[];
  codes: string[];
  url: string;
  quiet?: true;
}

/** What a ping says. */
export const said = ({ names }: Pick<Ping, 'names'>): string => {
  const [first, second, ...more] = names;
  if (first === undefined) return "No one's at a table now";
  if (second === undefined) return `${first} is playing`;
  return `${more.length === 0 ? `${first} and ${second}` : more.length === 1 ? `${first}, ${second} and ${more[0]}` : `${first}, ${second} and ${more.length} others`} are playing`;
};

/** A ping as it goes to a browser (public/sw.js shows it). `over`: nobody is at a table, and the one showing goes. */
export const sent = (ping: Ping): { title: string; body: string; url: string; quiet?: true; over?: true } => ({
  title: said(ping),
  body: ping.codes.length === 0 ? '' : ping.codes.length === 1 ? `Table ${ping.codes[0]}` : `${ping.codes.length} tables`,
  url: ping.url,
  ...(ping.quiet && { quiet: true as const }),
  ...(ping.codes.length === 0 && { over: true as const }),
});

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
      await sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify(sent(ping)), { vapidDetails: { subject, publicKey, privateKey }, TTL: PING_KEPT_S, timeout: 10_000 });
    } catch (err) {
      if (!(err instanceof WebPushError)) throw new Refused((err as NodeJS.ErrnoException).code ?? 'not sent');
      if (err.statusCode === 404 || err.statusCode === 410) return 'gone';
      throw new Refused(`answered ${err.statusCode}`);
    }
  };

export interface Beacon {
  /**
   * `account` has come to a table its followers may be called to. Each of them is pinged a moment on (`wait`), unless
   * pinged of this account within the hour: of everyone they follow who is at a table they may be called to by then, and only if one of those
   * who came meanwhile is still at one. One none of whose browsers could be reached was not pinged.
   */
  ping(account: string): void;
}

export function openBeacon({
  accounts,
  push,
  tables,
  here = () => false,
  wait = PING_WAIT_MS,
  check = PING_CHECK_MS,
  gone = PING_GONE_MS,
  now = Date.now,
}: {
  accounts: Pick<Accounts, 'pinged' | 'takes' | 'unsubscribe' | 'current'>;
  push: Push;
  tables: () => Calling[];
  /** Whether `account` is at a table just now, any table: listed or not, full or not. */
  here?: (account: string) => boolean;
  wait?: number;
  check?: number;
  gone?: number;
  now?: () => number;
}): Beacon {
  /** The one place a ping is counted: by who it is of and who it goes to. Kept in memory: a restart forgiving an hour's count costs little. */
  const allowance = windowed<string>(1, PING_EVERY_MS, now);
  /** Who waits to be pinged, and of whose coming. */
  const waiting = new Map<string, Set<string>>();
  /** When each was last pinged (not quietly), for as long as any gap they could ask for. */
  const last = new Map<string, number>();
  const LONGEST = Math.max(...PING_GAPS) * 60_000;
  /** What the browsers of each of those pinged say now (`key`), which browsers, and since when things have stood otherwise: null while they stand so. Until it says nobody is at a table, or would while they are at one. */
  const shown = new Map<string, { says: string; devices: Device[]; since: number | null }>();
  const key = ({ names, codes }: Ping): string => JSON.stringify([names, codes]);
  /** Sends `ping` to a browser of `to`'s, if it takes theirs still, and says in the log how it went, by its push service alone (a ping taken there and not seen was hidden by the device): whether it went. */
  const send = async (to: string, device: Device, ping: Ping): Promise<boolean> => {
    if (!accounts.takes(to, device)) return false; // (turned off, or signed out there, while it waited its turn)
    const log = (what: string): void => console.log(`beacon: a ping ${ping.codes.length ? `to table ${ping.codes.join(', ')}` : 'that nobody is at a table'} ${what} (${new URL(device.endpoint).hostname})`);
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
  /** Whether a browser can be shown something without a sound. Not Apple's (tried on an iPhone: it sounds for every push, whatever it is asked): those are left saying what they said, until the next ping or the game is opened. */
  const quietly = (device: Device): boolean => !/(^|\.)push\.apple\.com$/.test(new URL(device.endpoint).hostname);
  /** A few at a time. */
  const go = (sends: (() => Promise<void>)[]): void =>
    void (async () => {
      for (let i = 0; i < sends.length; i += AT_ONCE) await Promise.all(sends.slice(i, i + AT_ONCE).map((one) => one()));
    })();
  /** How things stand just now, for whoever is asked of: the tables they may be called to and who of those they follow is at each (`news`: one of `of` among them), as a ping says it, those with news first; and the browsers it would go to. */
  const standing = (): ((id: string, of?: Set<string>) => { ping: Ping; news: boolean; devices: Device[] }) => {
    const calling = tables();
    /** Who each caller's Beacon reaches, asked once. */
    const reached = new Map<string, Map<string, Device[]>>();
    const reaches = (account: string): Map<string, Device[]> => reached.get(account) ?? (reached.set(account, new Map(accounts.pinged(account).map(({ id, devices }) => [id, devices]))), reached.get(account)!);
    return (id, of) => {
      let devices: Device[] = [];
      const told = calling.flatMap(({ code, callers, present }) => {
        const theirs = present(id) ? [] : callers.filter(({ account }) => reaches(account).has(id));
        if (theirs.length === 0) return [];
        devices = reaches(theirs[0]!.account).get(id)!;
        return [{ news: theirs.some(({ account }) => !!of?.has(account)), code, names: theirs.map(({ account, name }) => accounts.current(account)?.name ?? name) }];
      });
      const first = [...told.filter((t) => t.news), ...told.filter((t) => !t.news)];
      const codes = first.map((t) => t.code);
      const handle = accounts.current(id)?.handle;
      const url = codes.length === 1 ? `/?room=${codes[0]}` : codes.length > 1 && handle ? `/u/${handle}/following` : '/';
      return { ping: { names: [...new Set(first.flatMap((t) => t.names))], codes, url }, news: first.some((t) => t.news), devices };
    };
  };
  /** Those who have waited are pinged, as things stand now. */
  const tell = (ids: string[]): void => {
    const stands = standing();
    go(
      ids.flatMap((id) => {
        const of = waiting.get(id)!;
        waiting.delete(id);
        const back = (): void => of.forEach((account) => allowance.give(`${account}\n${id}`));
        const { ping, news, devices } = stands(id, of);
        if (!news) return (back(), []); // (whoever came has gone, or the table is theirs too by now: the next time is their first)
        let [left, went] = [devices.length, false];
        return devices.map((device) => async (): Promise<void> => {
          went = (await send(id, device, ping)) || went;
          if (--left > 0) return;
          if (!went) return back(); // (not one of them reached)
          last.set(id, now());
          shown.set(id, { says: key(ping), devices, since: null });
          watch();
        });
      }),
    );
  };
  let watching: ReturnType<typeof setTimeout> | undefined;
  /** While any browser shows a ping, how things stand is looked at again. */
  const watch = (): void => {
    if (watching === undefined && shown.size > 0) watching = setTimeout(look, check).unref();
  };
  /** What each browser shows is set right, once things have stood otherwise for long enough: quietly, and for the last time once it says nobody is at a table. */
  const look = (): void => {
    watching = undefined;
    const stands = standing();
    go(
      [...shown].flatMap(([id, was]) => {
        const { ping, devices } = stands(id);
        if (ping.codes.length === 0 && here(id)) return (shown.delete(id), []); // (at a table themselves: it is not true that nobody is at one, and theirs is no news)
        if (key(ping) === was.says) return ((was.since = null), []);
        was.since ??= now();
        if (now() - was.since < gone) return [];
        // Long overdue: the server slept meanwhile, as it does with nobody connected (fly.toml), and woke who knows how
        // much later. What it would say is old news by now, and is not said: the notification is left as it is.
        if (now() - was.since >= gone + 2 * check) return (ping.codes.length === 0 ? shown.delete(id) : (was.since = now()), []);
        if (ping.codes.length === 0) shown.delete(id);
        else Object.assign(was, { says: key(ping), devices, since: null });
        return (devices.length ? devices : was.devices).filter(quietly).map((device) => async (): Promise<void> => void (await send(id, device, { ...ping, quiet: true })));
      }),
    );
    watch();
  };
  return {
    ping(account) {
      for (const [id, at] of last) if (now() - at >= LONGEST) last.delete(id);
      /** Those who begin to wait now, by how long: a moment, or until the pings they are sent are as far apart as they asked. */
      const due = new Map<number, string[]>();
      for (const { id } of accounts.pinged(account)) {
        if (!allowance.take(`${account}\n${id}`)) continue;
        const of = waiting.get(id);
        if (of) {
          of.add(account);
          continue;
        }
        waiting.set(id, new Set([account]));
        const until = Math.max(wait, (last.get(id) ?? -Infinity) + (accounts.current(id)?.gap ?? 0) * 60_000 - now());
        due.set(until, [...(due.get(until) ?? []), id]);
      }
      for (const [until, ids] of due) setTimeout(() => tell(ids), until).unref();
    },
  };
}
