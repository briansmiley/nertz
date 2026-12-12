// Beacon: when someone signed in sits down at a public table with a seat free, those who follow them are pinged, and
// the ping leads to that table. Who is pinged is the sitter's to say (their Beacon: nobody unless they turn it on, those
// they follow back, or every follower); how a ping arrives is each receiver's (server/accounts.ts `pinged`): by email
// (Resend, as the codes to sign in with go), to a browser of theirs (web push), or by a DM from the game's Discord bot
// (to whoever they linked their account to there), and by no way unless they turned one on.
//
// A room says who has come to it (`RoomOptions.came`) and whether their followers may be called there (`Room.calls`:
// never to a private table, nor a full one); the server waits out a new table's first moments, its host's time to make
// it private (server/index.ts). What is here is the rest: who it goes to, how often, and the sending.
import { sendNotification, WebPushError } from 'web-push';
import type { Device } from '../shared/types';
import { mail, type Accounts, type AccountsOptions } from './accounts';
import { windowed } from './limit';

/** Whoever sat down is pinged of to any one follower once in this long, however often they leave and come back. */
export const PING_EVERY_MS = 60 * 60 * 1000;

/** A ping: who is at a table, going by what name there, and where that table is. */
export interface Ping {
  name: string;
  code: string;
  url: string;
}

/** What a ping says, whichever way it goes. */
export const said = ({ name }: Pick<Ping, 'name'>): string => `${name} is at a table`;

/** The ways a ping can go, each only where the server is set up for it. */
export interface Ways {
  email?: (to: string, ping: Ping) => Promise<void>;
  /** Answers 'gone' for a browser that takes no more (its push service says so): it is forgotten. */
  push?: (device: Device, ping: Ping) => Promise<'gone' | void>;
  /** To `user`, a Discord user's id. Answers 'failed' for one the bot cannot write to: they are told on their switch. */
  discord?: (user: string, ping: Ping) => Promise<'failed' | void>;
}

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

const escaped = (text: string): string => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** By email, through Resend. */
export const byEmail =
  (options: NonNullable<AccountsOptions['email']>): NonNullable<Ways['email']> =>
  (to, ping) =>
    mail(options, to, {
      subject: said(ping),
      text: `${said(ping)}: ${ping.url}\n\nYou follow them, and asked for these by email. Turn them off in the game's menu, under Beacon.`,
      html: `<p style="font:700 20px/1.3 sans-serif;margin:0 0 12px">${escaped(said(ping))}</p><p style="font:16px/1.4 sans-serif;margin:0 0 16px"><a href="${escaped(ping.url)}">Join table ${escaped(ping.code)}</a></p><p style="font:13px/1.4 sans-serif;color:#55616c;margin:0">You follow them, and asked for these by email. Turn them off in the game's menu, under Beacon.</p>`,
    });

/** To a browser, by web push: shown by the service worker (public/sw.js), which opens the table when it is tapped. */
export const byPush =
  ({ publicKey, privateKey, subject }: PushOptions): NonNullable<Ways['push']> =>
  async ({ endpoint, p256dh, auth }, ping) => {
    try {
      // (Kept by the push service for as long as a ping is worth having: a table found an hour on has moved on.)
      await sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify({ title: said(ping), body: `Table ${ping.code}`, url: ping.url }), { vapidDetails: { subject, publicKey, privateKey }, TTL: PING_EVERY_MS / 1000, timeout: 10_000 });
    } catch (err) {
      if (err instanceof WebPushError && (err.statusCode === 404 || err.statusCode === 410)) return 'gone';
      throw err;
    }
  };

/**
 * By a DM from the bot whose token this is: a channel with them is opened (or the one there is, found), and the ping
 * written in it. Discord refuses either for someone the bot shares no server with, or who takes no DMs from it.
 */
export const byDiscord = (token: string): NonNullable<Ways['discord']> => {
  const post = (path: string, body: object): Promise<Response> =>
    fetch(`https://discord.com/api/v10${path}`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  return async (user, ping) => {
    const channel = await post('/users/@me/channels', { recipient_id: user });
    const sent = channel.ok ? await post(`/channels/${((await channel.json()) as { id: string }).id}/messages`, { content: `${said(ping)}: ${ping.url}`, allowed_mentions: { parse: [] } }) : channel;
    if (sent.ok) return;
    if (sent.status === 400 || sent.status === 403) return 'failed';
    throw new Error(`Discord: ${sent.status} ${await sent.text().catch(() => '')}`);
  };
};

export interface Beacon {
  /** `account`, who goes by `name` there, is at table `code`, and their followers may be called to it: each is pinged, unless they were of this account within the hour. */
  ping(account: string, name: string, code: string): void;
}

/** `url`: where the app is reached from outside. */
export function openBeacon({ accounts, url, ways, now = Date.now }: { accounts: Pick<Accounts, 'pinged' | 'unsubscribe' | 'delivered'>; url: string; ways: Ways; now?: () => number }): Beacon {
  /** The one place a ping is counted: by who it is of and who it goes to. Kept in memory: a restart forgiving an hour's count costs little. */
  const allowance = windowed<string>(1, PING_EVERY_MS, now);
  const failed = (err: unknown): void => console.error('beacon: a ping not sent', err);
  return {
    ping(account, name, code) {
      const ping: Ping = { name, code, url: `${url}/?room=${code}` };
      for (const to of accounts.pinged(account)) {
        if (!allowance.take(`${account}\n${to.id}`)) continue;
        if (to.email !== null) void ways.email?.(to.email, ping).catch(failed);
        if (to.discord !== null) void ways.discord?.(to.discord, ping).then((went) => accounts.delivered(to.id, went !== 'failed'), failed);
        for (const device of to.devices) void ways.push?.(device, ping).then((went) => went === 'gone' && accounts.unsubscribe(device.endpoint), failed);
      }
    },
  };
}
