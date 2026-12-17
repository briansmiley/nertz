// Accounts: who someone is beyond one table. Signing in is with Google, or with a code sent to one's email (by
// Resend); nobody has to.
//
// Who signed in is Better Auth's `user`, as Google or their email says, and nothing here writes to it. One email is one
// user, whichever way they come in by: Google's word for an address and a code sent to it are both proof of it. Who they are at the table is
// their `profile` (server/db.ts), ours, theirs to change: made with the account, from Google's first name, and gone with it.
// Where their page is, its `handle`, is made with it from the name they go by (drawn at random for none, and following
// the first name they take, until they choose one themselves), and theirs to change: what anyone else is shown of
// them, never the account's id.
//
// The game runs without any of this. Accounts are on when there is a database to keep them in (server/db.ts) and the
// environment gives a way in: a Google OAuth client, a Resend key, or both (see .env.example); otherwise /api/auth
// answers 404 and the client shows no way to sign in.
//
// Better Auth does the work: the OAuth exchange, the session cookie, and its own tables (user, session, account,
// verification) in the database, which it brings up to date on boot. This file is the only one that knows it.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, randomInt } from 'node:crypto';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { getMigrations } from 'better-auth/db/migration';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { AUTH_PATH } from '../shared/paths';
import { cleanName, isHandle, MAX_HANDLE_LENGTH } from '../shared/protocol';
import type { Account, Beacon, Device, DiscordPings, Way } from '../shared/types';
import { transaction, type Db } from './db';
import { windowed, type Windowed } from './limit';
import { MAX_SENT_BYTES, pictureUrl, type Pictures } from './pictures';

export interface Accounts {
  /** The ways in there are, in the order they are offered. */
  ways: Way[];
  /** Answers a request under `AUTH_PATH`. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  /**
   * Who a request's cookie says is signed in: null for nobody (and for an account gone, whose cookie may still be good
   * for a few minutes). Never rejects: asking gone wrong is said in the log, and is nobody.
   */
  who(headers: IncomingHttpHeaders): Promise<Account | null>;
  /** Where `account`'s page is now, the picture it put up, and whether the page is theirs alone: null for an account gone. */
  current(account: string): Pick<Account, 'handle' | 'picture' | 'private'> | null;
  /** Whose page `handle` is, the name they go by, the picture they put up, and whether it is theirs alone: null for nobody's. */
  whose(handle: string): { id: string; name: string | null; picture: string | null; private: boolean } | null;
  /**
   * Gives `account` a name to go by, already clean and not empty: the handle it has now, which is made from that name
   * if it is the first it has taken and its handle is still the one made for it.
   */
  rename(account: string, name: string): string;
  /**
   * Moves `account`'s page to `handle` (one `isHandle`), chosen: freeing the one it had, and never made for it again. False, and
   * nothing changed, for one that is someone else's or kept for the site's own.
   */
  rehandle(account: string, handle: string): boolean;
  /** Makes `account`'s page its own alone, or anyone's signed in again. */
  setPrivate(account: string, on: boolean): void;
  /** Gives `account` picture `id` (server/pictures.ts), or none: the id of the one it had, null for none. */
  repicture(account: string, id: string | null): string | null;
  /**
   * Who `account` follows and who follows it, by name: who each one is, which way the following goes, and where their
   * page is and their picture, but for a page that is theirs alone (and one of those with no name to list it by is not listed).
   */
  people(account: string): { id: string; name: string | null; handle: string | null; picture: string | null; following: boolean; follower: boolean }[];
  /** `account` follows `followed`, or unfollows them. */
  follow(account: string, followed: string, on: boolean): void;
  /** Sets who `account`'s Beacon pings. */
  setBeacon(account: string, beacon: Beacon): void;
  /** Whether the pings of those `account` follows come to its address. */
  setPingEmail(account: string, on: boolean): void;
  /** Whether the pings of those `account` follows come by Discord DM. */
  setPingDiscord(account: string, on: boolean): void;
  /** A DM to `account` went, or could not be delivered: said on their switch, for as long as it is on. */
  delivered(account: string, went: boolean): void;
  /** This browser takes `account`'s pings from now on (and nobody else's: it was whoever's it was before). */
  subscribe(account: string, device: Device): void;
  /** The browser reached at `endpoint` takes no more pings. */
  unsubscribe(endpoint: string): void;
  /**
   * Who is pinged when `account` sits down, by its Beacon: nobody for one that is off, else those who follow it (for
   * `mutuals`, only those it follows back); and how a ping reaches each: their address, if they take pings there, who
   * they are on Discord, if they linked it and take pings there, and the browsers they take them on. Whoever takes them
   * no way at all is left out.
   */
  pinged(account: string): Pinged[];
  /**
   * Local development only (server/index.ts says when): a new session for whoever's page `handle` is, as the Set-Cookie
   * lines that sign a browser in as them (and forget whoever it was before). Null for nobody's.
   */
  signInAs(handle: string): Promise<string[] | null>;
  /** Signs out whoever the cookie in `headers` is: the Set-Cookie lines that forget them in their browser. */
  signOut(headers: IncomingHttpHeaders): Promise<string[]>;
  /** Everything accounts keep of `account`: its profile, whoever it follows and whoever follows it, its sessions, its link to Google, and it. (Run it in a transaction, with whatever else of theirs goes too.) */
  forget(account: string): void;
}

/** Someone a ping goes to (`Accounts.pinged`). */
export interface Pinged {
  id: string;
  email: string | null;
  discord: string | null;
  devices: Device[];
}

export interface AccountsOptions {
  /** Where the app is reached from outside, with no trailing slash: `https://nertz.binarysmile.com`. */
  url: string;
  /** Signs the session cookies. */
  secret: string;
  /** Signing in with Google, if there is a client for it. */
  google: { id: string; secret: string } | null;
  /** Signing in with a code sent to one's email, if there is a Resend key to send it with, and who it is sent from. */
  email: { resend: string; from: string } | null;
  /**
   * Pings by Discord DM, if all of it is there: an OAuth client, by which someone links their Discord to their account
   * (never a way to sign in); the token of the bot that writes to them; and the invite to the server the bot is in.
   */
  discord?: { id: string; secret: string; bot: string; invite: string } | null;
  /** The addresses of those who can see how much the game is played (`Account.admin`, server/stats.ts), in lower case: nobody's, unless said. */
  admins?: readonly string[];
}

/**
 * Codes sent to any one address in a day, whoever asks. Each allows three tries, so this caps the guesses at any
 * address, from anywhere, at 3 x CODES_A_DAY a day (the limit by place only slows each place down). Kept in memory:
 * there is one machine (fly.toml), and a restart forgiving a day's count costs little.
 */
export const CODES_A_DAY = 8;
const DAY_MS = 24 * 60 * 60 * 1000;
const SEND_PATH = '/email-otp/send-verification-otp';

/** How many codes each address has been sent over the last day: `take` one if it may have another, `give` back one that never went. */
export const codeAllowance = (limit = CODES_A_DAY, windowMs = DAY_MS, now: () => number = Date.now): Windowed<string> => windowed(limit, windowMs, now);

/** Whether the code this request asked for went: Better Auth swallows a failed send and answers 200 regardless. */
const sending = new AsyncLocalStorage<{ failed: boolean }>();

/** Who the codes come from, unless EMAIL_FROM says: an address of a domain Resend has verified. */
export const EMAIL_FROM = 'Nertz <nertz@mail.binarysmile.com>';

/**
 * What the environment asks for: the options, or the names of what it would still take, and whether any of it was
 * asked for at all (with none of it there, nobody meant to set accounts up; with only some, somebody did).
 */
export function accountsFromEnv(env: NodeJS.ProcessEnv = process.env): AccountsOptions | { missing: string[]; asked: boolean } {
  const dev = env.NODE_ENV !== 'production';
  const url = env.PUBLIC_URL ?? (dev ? `http://localhost:${Number(env.VITE_PORT) || 5173}` : undefined);
  const { AUTH_SECRET: secret, GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: googleSecret, RESEND_API_KEY: resend } = env;
  const google = id && googleSecret ? { id, secret: googleSecret } : null;
  const email = resend ? { resend, from: env.EMAIL_FROM || EMAIL_FROM } : null;
  const missing = [
    !!id !== !!googleSecret && (id ? 'GOOGLE_CLIENT_SECRET' : 'GOOGLE_CLIENT_ID'),
    !google && !email && !id && !googleSecret && 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or RESEND_API_KEY',
    !secret && 'AUTH_SECRET',
    !url && 'PUBLIC_URL',
  ].filter((name) => typeof name === 'string');
  if (missing.length || !url || !secret) return { missing, asked: !!(id || googleSecret || resend || secret) };
  const admins = (env.ADMIN_EMAILS ?? '').split(',').map((a) => a.trim().toLowerCase()).filter(Boolean);
  return { url: url.replace(/\/+$/, ''), secret, google, email, admins, ...discordFromEnv(env) };
}

/** Pings by Discord DM, if the environment has all four of what they take; with only some, none, and the log says what is missing. */
function discordFromEnv(env: NodeJS.ProcessEnv): Pick<AccountsOptions, 'discord'> {
  const names = ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_BOT_TOKEN', 'DISCORD_INVITE_URL'] as const;
  const [id, secret, bot, invite] = names.map((name) => env[name]);
  if (id && secret && bot && invite) return { discord: { id, secret, bot, invite } };
  const missing = names.filter((name) => !env[name]);
  if (missing.length < names.length) console.warn(`pings by Discord are off: ${missing.join(', ')} not set`);
  return {};
}

/** The name a profile starts from: the first of the names Google gives, null for none. */
export const firstName = (name: string): string | null => cleanName(name.trim().split(' ')[0] ?? '') || null;

/** Handles that would read as the site's own: nobody's to claim (and never drawn). */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set(
  'about account accounts admin administrator api app auth anonymous bot bots everyone guest help here home login logout me mod moderator new nertz null official pictures privacy profile root settings signin signout signup staff stats status support system terms u undefined user users www you'.split(' '),
);

/** What a handle is drawn from: lowercase letters and digits, but for those easily taken for one another (0 o, 1 l i). */
export const HANDLE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const DRAWN_HANDLE_LENGTH = 6;

/** A handle drawn at random, `k3f9x2`: one in about 900 million, so a clash with one kept is rare, and drawn again. */
export function drawHandle(): string {
  for (;;) {
    let handle = '';
    for (let i = 0; i < DRAWN_HANDLE_LENGTH; i++) handle += HANDLE_ALPHABET[randomInt(HANDLE_ALPHABET.length)];
    if (!RESERVED_HANDLES.has(handle)) return handle;
  }
}

/**
 * The handle a name makes: in lower case with its accents dropped, its letters and digits, anything else between them
 * one hyphen, cut to the most a handle can be. Null for a name with nothing in it a handle can have. (Not always a
 * handle by itself: `Al` makes `al`, one too short.)
 */
export function handleFrom(name: string): string | null {
  const words = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return words.slice(0, MAX_HANDLE_LENGTH).replace(/-$/, '') || null;
}

/** How far a name is counted on (`ada-2`, `ada-3`, …) before handles are drawn at random instead. */
export const NAMED_TRIES = 99;

/**
 * The handles a profile could be given, best first: its name's, then that with `-2`, `-3`, …; with no name to make one
 * from (or every count taken), handles drawn at random. Some may be no handle or kept for the site: `giveHandle` skips them.
 */
export function* handlesFor(name: string | null, draw = drawHandle): Generator<string> {
  const made = name === null ? null : handleFrom(name);
  if (made) {
    yield made;
    for (let n = 2; n <= NAMED_TRIES; n++) yield `${made.slice(0, MAX_HANDLE_LENGTH - `-${n}`.length).replace(/-+$/, '')}-${n}`;
  }
  for (;;) yield draw();
}

/** Whether `err` is the database refusing a handle someone else has (the unique index on `profile.handle`). */
const taken = (err: unknown): boolean => err instanceof Error && /UNIQUE constraint failed: profile\.handle/.test(err.message);

/**
 * Runs `give` with the first of `handles` that is one, not the site's, and nobody's (the database says, by its unique
 * index). A few clashes past the name's (more would mean something else is wrong) is an error.
 */
export function giveHandle(give: (handle: string) => void, handles: Iterable<string>): void {
  let clashes = 0;
  for (const handle of handles) {
    if (!isHandle(handle) || RESERVED_HANDLES.has(handle)) continue;
    try {
      return give(handle);
    } catch (err) {
      if (!taken(err) || ++clashes >= NAMED_TRIES + 8) throw err;
    }
  }
}

/** How long Google is given to send someone's picture. */
const GOOGLE_PICTURE_WAIT_MS = 10_000;

/**
 * The address of the picture Google has for someone, asked for at the size it is kept (server/pictures.ts) or more:
 * Google's addresses end in the size they are drawn at (`=s96-c`, smaller than that). Null for one that is not Google's,
 * which is never fetched.
 */
export function googlePictureUrl(image: string): string | null {
  let url: URL;
  try {
    url = new URL(image);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.googleusercontent.com')) return null;
  return url.href.replace(/=s\d+(-c)?$/, '=s256-c');
}

/**
 * The picture at `url`, as it was sent: null for none (an answer that is not 200, or too big to be one: said so, or
 * sent so, which is read no further than the chunk that goes past MAX_SENT_BYTES). Throws if Google could not be reached.
 */
export async function fetchPicture(url: string): Promise<Buffer | null> {
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(GOOGLE_PICTURE_WAIT_MS) });
  if (!res.ok || !res.body || Number(res.headers.get('content-length') ?? 0) > MAX_SENT_BYTES) return (void res.body?.cancel().catch(() => {}), null);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.length;
    if (size > MAX_SENT_BYTES) return (void reader.cancel().catch(() => {}), null);
    chunks.push(value);
  }
}

/** Google's keys to someone's account, which signing in hands over and nothing here needs. */
const NO_KEYS = { accessToken: null, refreshToken: null, idToken: null };

/**
 * `pictures`, where the picture Google has for someone is kept as theirs (`takeGooglePicture`): without it (a database in
 * memory), it is not. `fetchGoogle`, how it is fetched (a test's own).
 */
export async function openAccounts(db: Db, options: AccountsOptions, pictures: Pictures | null = null, fetchGoogle = fetchPicture): Promise<Accounts> {
  // A profile, made with its account (its name from Google's, if it came from there) and a handle made from that name.
  const made = db.prepare('insert into profile (account, name, handle) values (?, ?, ?) on conflict (account) do nothing');
  const make = (account: string, googled: string): void => {
    const name = firstName(googled);
    giveHandle((handle) => made.run(account, name, handle), handlesFor(name));
  };
  const allowance = codeAllowance();
  const config = {
    appName: 'Nertz',
    baseURL: options.url,
    basePath: AUTH_PATH,
    secret: options.secret,
    database: db,
    telemetry: { enabled: false },
    // (Said outright because Better Auth leaves these checks off by itself when it is run by a test.)
    // Whose request it is, for the limit on how often anyone may try to sign in: Fly's word for it, which a client cannot forge.
    advanced: { disableOriginCheck: false, disableCSRFCheck: false, ipAddress: { ipAddressHeaders: ['fly-client-ip'] } },
    // A code asked for: to an address that has had its day's codes, refused; one that did not go (Resend refused it),
    // said so, as 502, rather than the 200 Better Auth gives, and not counted. Neither depends on whether there is an
    // account at the address.
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Discord is linked to an account by whoever is signed in to it, and is no way in; nothing else is linked.
        const provider = (ctx.body as { provider?: unknown } | null)?.provider;
        if ((ctx.path === '/sign-in/social' && provider === 'discord') || (ctx.path === '/link-social' && provider !== 'discord')) throw new APIError('FORBIDDEN', { message: 'Not a way in', code: 'NOT_A_WAY_IN' });
        if (ctx.path === SEND_PATH && !allowance.take(addressOf(ctx.body))) throw new APIError('TOO_MANY_REQUESTS', { message: 'Enough codes for this address today', code: 'ADDRESS_LIMIT' });
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== SEND_PATH || !sending.getStore()?.failed) return;
        allowance.give(addressOf(ctx.body));
        throw new APIError('BAD_GATEWAY', { message: 'The code could not be sent', code: 'NOT_SENT' });
      }),
    },
    // Name and picture are Google's, taken afresh at each signing in: nobody sets their own.
    socialProviders: {
      ...(options.google && { google: { clientId: options.google.id, clientSecret: options.google.secret, overrideUserInfoOnSignIn: true } }),
      // (Only who they are there: their Discord address is not asked for, and need not be the account's.)
      ...(options.discord && { discord: { clientId: options.discord.id, clientSecret: options.discord.secret, disableDefaultScope: true, scope: ['identify'] } }),
    },
    // (Linked by whoever is signed in, on purpose: whatever address they have at Discord, which is not asked for.)
    ...(options.discord && { account: { accountLinking: { allowDifferentEmails: true, trustedProviders: ['discord'] } } }),
    // By email, a code: asked for (three a minute from any one place, as Better Auth has it), sent, and typed back
    // within ten minutes, three tries at most. Kept hashed. Only for signing in: there are no passwords here to reset.
    plugins: options.email ? [emailOTP({ otpLength: 6, expiresIn: 10 * 60, allowedAttempts: 3, storeOTP: 'hashed', sendVerificationOTP: sendCode(options.email) })] : [],
    disabledPaths: [
      '/update-user',
      '/change-email',
      '/delete-user',
      ...(options.discord ? [] : ['/link-social']),
      '/unlink-account',
      '/list-accounts',
      '/email-otp/check-verification-otp',
      '/email-otp/verify-email',
      '/email-otp/request-password-reset',
      '/forget-password/email-otp',
      '/email-otp/reset-password',
      '/email-otp/request-email-change',
      '/email-otp/change-email',
    ],
    // Kept: who someone is (name, email, picture). Not kept: where they signed in from and on what, nor Google's own
    // keys to their account, which nothing here has a use for. (public/privacy.html says as much.)
    databaseHooks: {
      // An account made any way but Google's has no name or picture from the request that made it (Better Auth would
      // take them from the body of a first sign-in by email): its owner chooses a name on their page.
      user: {
        create: {
          before: async (user, ctx) => (ctx?.path?.startsWith('/callback/') ? undefined : { data: { ...user, name: '', image: null } }),
          after: async (user) => make(user.id, user.name),
        },
      },
      session: { create: { before: async (session) => ({ data: { ...session, ipAddress: null, userAgent: null } }), after: async (session) => void takeGooglePicture(session.userId) } },
      account: {
        create: { before: async (account) => ({ data: { ...account, ...NO_KEYS } }) },
        update: { before: async (account) => ({ data: { ...account, ...NO_KEYS } }) },
      },
    },
    // A cookie that is good for five minutes without asking the database: a socket reconnecting does not cost a query.
    session: { cookieCache: { enabled: true, maxAge: 5 * 60 } },
  } satisfies Parameters<typeof betterAuth>[0];
  await (await getMigrations(config)).runMigrations();
  // Anyone signed up before there were profiles has one made now, as if just signed up. (Here, not in db.ts: `user` is
  // not there until Better Auth has made it.)
  const unmade = db.prepare('select id, name from "user" where id not in (select account from profile)').all() as { id: string; name: string }[];
  if (unmade.length) transaction(db, () => unmade.forEach((u) => make(u.id, u.name)));
  // A handle made for a profile, not chosen: from its name, as a new one's is.
  const handled = db.prepare('update profile set handle = ? where account = ?');
  const handleFor = (account: string, name: string | null): void => giveHandle((handle) => handled.run(handle, account), handlesFor(name));
  // And any profile made before there were pages is given its handle now (server/db.ts says why here): the first to
  // have signed up has the name's own, and anyone after with the same name the next count.
  const unhandled = db.prepare('select account, profile.name from profile left join "user" on "user".id = account where handle is null order by "user".createdAt, account').all() as { account: string; name: string | null }[];
  if (unhandled.length) transaction(db, () => unhandled.forEach(({ account, name }) => handleFor(account, name)));
  // The picture Google has for someone, taken up as the one they put up themselves: everyone at a table sees it, and it
  // is theirs to change or take down like any other. Once for each account (`profile.google_picture`), the first time
  // there is one from Google: at signing in with Google, and at boot for anyone who had before this. One they have put up
  // already is kept, and Google's let go. Google out of reach, it is tried again the next time.
  const googled = db.prepare('select "user".image, profile.google_picture as taken from profile join "user" on "user".id = profile.account where profile.account = ?');
  const takeUp = db.prepare('update profile set picture = coalesce(picture, ?), google_picture = 1 where account = ? and google_picture = 0 returning picture');
  const taking = new Set<string>();
  const takeGooglePicture = async (account: string): Promise<void> => {
    if (!pictures || taking.has(account)) return;
    const had = googled.get(account) as { image: string | null; taken: number } | undefined;
    if (!had?.image || had.taken) return;
    taking.add(account);
    try {
      const url = googlePictureUrl(had.image);
      const sent = url && (await fetchGoogle(url));
      const id = sent ? await pictures.put(sent) : null;
      const kept = (takeUp.get(id, account) as { picture: string | null } | undefined)?.picture ?? null;
      if (id && kept !== id) pictures.remove(id); // (theirs already, or the account gone meanwhile)
    } catch (err) {
      console.error('accounts: the picture Google has for an account could not be taken up', err);
    } finally {
      taking.delete(account);
    }
  };
  // Anyone with a picture from Google not yet taken up has it taken up now, one at a time, out of the boot's way.
  const untaken = db.prepare('select account from profile join "user" on "user".id = account where google_picture = 0 and "user".image is not null').all() as { account: string }[];
  void (async () => {
    for (const { account } of untaken) await takeGooglePicture(account);
  })();
  const named = db.prepare('select name, picture, handle, private, handle_chosen, beacon, ping_email, ping_discord from profile where account = ?');
  const discordOf = db.prepare("select accountId as id from account where userId = ? and providerId = 'discord'");
  const whose = db.prepare('select account as id, name, picture, private from profile where handle = ?');
  const rename = db.prepare('update profile set name = ? where account = ?');
  const rehandle = db.prepare('update profile set handle = ?, handle_chosen = 1 where account = ?');
  const setPrivate = db.prepare('update profile set private = ? where account = ?');
  const setPicture = db.prepare('update profile set picture = ? where account = ?');
  // (A private page's handle is not said even to whoever follows it, as it is not at a table.)
  const people = db.prepare(
    `select profile.account as id, name, case when private then null else handle end as handle, case when private then null else picture end as picture,
       exists (select 1 from follow where account = :me and followed = profile.account) as following,
       exists (select 1 from follow where account = profile.account and followed = :me) as follower
     from profile
     where profile.account in (select followed from follow where account = :me union select account from follow where followed = :me)
       and not (private and name is null)
     order by lower(coalesce(name, handle)), handle`,
  );
  const follow = db.prepare('insert into follow (account, followed) values (?, ?) on conflict do nothing');
  const unfollow = db.prepare('delete from follow where account = ? and followed = ?');
  const setBeacon = db.prepare('update profile set beacon = ? where account = ?');
  const setPingEmail = db.prepare('update profile set ping_email = ? where account = ?');
  const setPingDiscord = db.prepare('update profile set ping_discord = ? where account = ?');
  const delivered = db.prepare("update profile set ping_discord = ? where account = ? and ping_discord <> 'off'");
  const subscribe = db.prepare('insert or replace into device (endpoint, account, p256dh, auth) values (?, ?, ?, ?)');
  const unsubscribe = db.prepare('delete from device where endpoint = ?');
  const devices = db.prepare('select endpoint, p256dh, auth from device where account = ?');
  // Who follows them (`mutuals`: and is followed back), each with their address if they take pings there.
  const followers = db.prepare(
    `select follow.account as id, case when profile.ping_email then "user".email end as email,
       case when profile.ping_discord <> 'off' then (select accountId from account where userId = follow.account and providerId = 'discord') end as discord
     from follow join profile on profile.account = follow.account join "user" on "user".id = follow.account
     where follow.followed = ? and (? = 'followers' or exists (select 1 from follow back where back.account = ? and back.followed = follow.account))`,
  );
  const forgets = ['delete from follow where ? in (account, followed)', 'delete from device where account = ?', 'delete from profile where account = ?', 'delete from session where userId = ?', 'delete from account where userId = ?', 'delete from "user" where id = ?'].map((sql) => db.prepare(sql));
  const auth = betterAuth(config);
  const handler = toNodeHandler(auth);
  return {
    ways: [...(options.google ? (['google'] as const) : []), ...(options.email ? (['email'] as const) : [])],
    handle: (req, res) => sending.run({ failed: false }, () => handler(req, res)),
    who: async (headers) => {
      // (Asking gone wrong is nobody signed in; said in the log, since a hand played meanwhile is then nobody's.)
      const session = await auth.api.getSession({ headers: fromNodeHeaders(headers) }).catch((err: unknown) => (console.error('accounts: asking who is signed in', err), null));
      const profile = session && (named.get(session.user.id) as { name: string | null; picture: string | null; handle: string; private: number; beacon: Beacon; ping_email: number; ping_discord: DiscordPings } | undefined);
      const admin = !!session && !!options.admins?.includes(session.user.email.toLowerCase());
      return profile ? { id: session.user.id, name: profile.name, picture: profile.picture && pictureUrl(profile.picture), handle: profile.handle, private: profile.private === 1, ...(admin && { admin: true as const }), beacon: profile.beacon, pingEmail: options.email ? profile.ping_email === 1 : null, discord: options.discord ? { linked: !!discordOf.get(session.user.id), pings: profile.ping_discord, invite: options.discord.invite } : null } : null;
    },
    current: (account) => {
      const profile = named.get(account) as { picture: string | null; handle: string; private: number } | undefined;
      return profile ? { handle: profile.handle, picture: profile.picture && pictureUrl(profile.picture), private: profile.private === 1 } : null;
    },
    whose: (handle) => {
      const them = whose.get(handle) as { id: string; name: string | null; picture: string | null; private: number } | undefined;
      return them ? { ...them, picture: them.picture && pictureUrl(them.picture), private: them.private === 1 } : null;
    },
    // (The one place a name is taken, and so where the handle made for a profile with none follows its first.)
    rename: (account, name) =>
      transaction(db, () => {
        const had = named.get(account) as { name: string | null; handle: string; handle_chosen: number } | undefined;
        rename.run(name, account);
        if (had && had.name === null && !had.handle_chosen) handleFor(account, name);
        return (named.get(account) as { handle: string }).handle;
      }),
    // (The one place a handle is claimed. Whether it is free is the database's to say: its unique index.)
    rehandle: (account, handle) => {
      if (!isHandle(handle) || RESERVED_HANDLES.has(handle)) return false;
      try {
        rehandle.run(handle, account);
        return true;
      } catch (err) {
        if (taken(err)) return false;
        throw err;
      }
    },
    setPrivate: (account, on) => void setPrivate.run(on ? 1 : 0, account),
    // (Read and written with nothing between: the database is this process's alone, and node:sqlite is synchronous.)
    repicture: (account, id) => {
      const had = (named.get(account) as { picture: string | null } | undefined)?.picture ?? null;
      setPicture.run(id, account);
      return had;
    },
    people: (account) =>
      (people.all({ me: account }) as { id: string; name: string | null; handle: string | null; picture: string | null; following: number; follower: number }[]).map((p) => ({
        ...p,
        picture: p.picture && pictureUrl(p.picture),
        following: p.following === 1,
        follower: p.follower === 1,
      })),
    follow: (account, followed, on) => void (on ? follow : unfollow).run(account, followed),
    setBeacon: (account, beacon) => void setBeacon.run(beacon, account),
    setPingEmail: (account, on) => void setPingEmail.run(on ? 1 : 0, account),
    setPingDiscord: (account, on) => void setPingDiscord.run(on ? 'on' : 'off', account),
    delivered: (account, went) => void delivered.run(went ? 'on' : 'failed', account),
    subscribe: (account, { endpoint, p256dh, auth }) => void subscribe.run(endpoint, account, p256dh, auth),
    unsubscribe: (endpoint) => void unsubscribe.run(endpoint),
    pinged: (account) => {
      const beacon = (named.get(account) as { beacon: Beacon } | undefined)?.beacon ?? 'off';
      if (beacon === 'off') return [];
      return (followers.all(account, beacon, account) as { id: string; email: string | null; discord: string | null }[])
        .map((to) => ({ ...to, email: options.email ? to.email : null, discord: options.discord ? to.discord : null, devices: devices.all(to.id) as unknown as Device[] }))
        .filter((to) => to.email !== null || to.discord !== null || to.devices.length > 0);
    },
    signInAs: async (handle) => {
      const them = whose.get(handle) as { id: string } | undefined;
      if (!them) return null;
      const ctx = await auth.$context;
      const { token } = await ctx.internalAdapter.createSession(them.id);
      // (Signed as Better Auth signs it: the token, a dot, and its HMAC-SHA256 under the secret, in base64.)
      const signed = encodeURIComponent(`${token}.${createHmac('sha256', ctx.secret).update(token).digest('base64')}`);
      // (Secure as Better Auth's own are, over https: there their names start __Secure-, which a browser refuses without it.)
      const { sessionToken, sessionData } = ctx.authCookies;
      const secure = sessionToken.attributes.secure ? '; Secure' : '';
      return [`${sessionToken.name}=${signed}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ctx.sessionConfig.expiresIn}${secure}`, `${sessionData.name}=; Path=/; Max-Age=0${secure}`];
    },
    signOut: async (headers) => (await auth.api.signOut({ headers: fromNodeHeaders(headers), returnHeaders: true })).headers.getSetCookie(),
    forget: (account) => forgets.forEach((f) => f.run(account)),
  };
}

/** The address a request for a code names, as Better Auth keys it. */
const addressOf = (body: unknown): string => String((body as { email?: unknown } | null)?.email ?? '').trim().toLowerCase();

/** Sends a code to sign in with, by Resend; throws if it is not taken to be sent. Anything but a code to sign in with is not sent at all. */
function sendCode({ resend, from }: NonNullable<AccountsOptions['email']>) {
  return async ({ email, otp, type }: { email: string; otp: string; type: string }): Promise<void> => {
    if (type !== 'sign-in') return;
    try {
      await post({ email, otp });
    } catch (err) {
      const said = sending.getStore();
      if (said) said.failed = true;
      throw err;
    }
  };
  function post({ email, otp }: { email: string; otp: string }): Promise<void> {
    return mail({ resend, from }, email, {
      subject: `${otp} is your Nertz code`,
      text: `${otp}\n\nUse it to sign in within ten minutes. If you didn't request this code, it is safe to ignore.`,
      html: `<p style="font:700 32px/1.2 sans-serif;letter-spacing:4px;margin:0 0 16px">${otp}</p><p style="font:15px/1.4 sans-serif;color:#55616c;margin:0">Use it to sign in within ten minutes. If you didn't request this code, it is safe to ignore.</p>`,
    });
  }
}

/** Sends one email to `to`, by Resend; throws if it is not taken to be sent. */
export async function mail({ resend, from }: NonNullable<AccountsOptions['email']>, to: string, letter: { subject: string; text: string; html: string }): Promise<void> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${resend}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from, to: [to], ...letter }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend: ${res.status} ${await res.text().catch(() => '')}`);
}
