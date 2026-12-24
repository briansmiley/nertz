// Accounts: who someone is beyond one table. Signing in is with Google, or with a code sent to one's email (by
// Resend), or with a password; nobody has to. A password makes no account: it is one someone signed in already sets
// for theirs (`setPassword`), as Google and a code prove the address and a password does not.
//
// Who signed in is Better Auth's `user`, as Google or their email says. Its address is theirs to change
// (`changeEmail`), by a code sent to the new one, and from then on is not Google's to say. One email is one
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
import { createHmac, hkdfSync, randomInt } from 'node:crypto';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { getMigrations } from 'better-auth/db/migration';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { AUTH_PATH } from '../shared/paths';
import { cleanName, isHandle, MAX_HANDLE_LENGTH, MIN_PASSWORD_LENGTH, parseDeckStyle, type DeckStyle } from '../shared/protocol';
import { PING_GAPS, type Account, type Beacon, type Change, type Device, type PingGap, type Way } from '../shared/types';
import { transaction, type Db } from './db';
import { forget } from './forget';
import { windowed, type Windowed } from './limit';
import { MAX_SENT_BYTES, pictureUrl, type Pictures } from './pictures';

/** One signing in: who, and the id of the session it began. */
export interface SignIn {
  account: Account;
  session: string;
  /** The address they sign in with. */
  email: string;
}

/** What came of asking for a code to change one's email with, and of saying the code: null for done, else why not (as a code to sign in with is refused). */
export type NotAsked = 'bad' | 'enough' | 'unsent' | 'lapsed';
export type NotTaken = 'wrong' | 'spent';
/** Why a password was not set: too short or too long, or not vouched for (not long enough ago). */
export type NotSet = 'bad' | 'lapsed';

export interface Accounts {
  /** The ways in there are, in the order they are offered. */
  ways: Way[];
  /** Answers a request under `AUTH_PATH`. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  /**
   * Who a request's cookie says is signed in: null for nobody (and for an account gone, or signed out elsewhere). Never
   * rejects: asking gone wrong is said in the log, and is nobody.
   */
  who(headers: IncomingHttpHeaders): Promise<Account | null>;
  /** As `who`, with which signing in of theirs it is: the id of its session, which stands until it is signed out or runs out. */
  session(headers: IncomingHttpHeaders): Promise<SignIn | null>;
  /**
   * As `session`, asked by a window to know who it shows (server/profile.ts): the one place a signing in is made to last
   * SIGNED_IN_FOR from now again, once a day at most, its row and its cookie together. `cookies`: the Set-Cookie lines
   * that tell the browser so, none if it was not.
   */
  comeBack(headers: IncomingHttpHeaders): Promise<{ as: SignIn | null; cookies: string[] }>;
  /** Whether session `id` still stands: begun, not ended since, and not run out. (None said: no.) */
  stands(id: string | undefined): boolean;
  /** Ends session `id` of `account`, if it has not ended: signed out. */
  end(account: string, id: string): void;
  /** Calls `l` each time a session has been ended, by whatever way. (One that runs out does so by itself: `stands`.) */
  onEnded(l: () => void): void;
  /** What `account`'s profile says now: null for an account gone. */
  current(account: string): Omit<Account, 'id' | 'admin' | 'password'> | null;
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
  /**
   * That whoever is signed in is who the account is, before how they sign in is changed. Being signed in is not enough for
   * it: whoever changes that has the account, for good, and a phone left lying about is signed in. So the password they
   * have is said (`byPassword`), or a code is sent to their address (`send`) and said back (`byCode`); and for
   * VOUCHED_MS, in that session alone, one change can be made, of what was said (`change`): the code's email says which. Someone who can do neither cannot make one here.
   */
  vouch: {
    /** (A wrong one counts as a try at signing in with it does: `enough` once there have been the day's.) */
    byPassword(as: Pick<SignIn, 'account' | 'session'>, change: Change, password: string): Promise<'wrong' | 'enough' | null>;
    send(as: Pick<SignIn, 'account'>, change: Change): Promise<NotAsked | null>;
    byCode(as: Pick<SignIn, 'account' | 'session'>, code: string): Promise<NotTaken | null>;
  };
  /**
   * A password for them to sign in with from now on, vouched for. Every other session of theirs is ended: whoever
   * else was signed in, or knew one they had, is signed out. A first one, just after signing in, needs no more vouching than that
   * (but does later: it could be used to vouch for a change of address, by whoever found them signed in).
   */
  setPassword(as: Pick<SignIn, 'account' | 'session'>, password: string): Promise<NotSet | null>;
  /**
   * Changing the address someone signs in with, vouched for: a code is sent to the new one (`ask`) and said back (`take`).
   * The old one is told, and what the new one is.
   */
  changeEmail: {
    /** (An address that has an account of its own is told so there instead, and the answer is the same: who has an account is nobody else's to learn.) */
    ask(as: Pick<SignIn, 'account' | 'session'>, headers: IncomingHttpHeaders, email: string): Promise<NotAsked | null>;
    take(as: Pick<SignIn, 'account' | 'session'>, headers: IncomingHttpHeaders, email: string, code: string): Promise<NotTaken | null>;
  };
  /** Makes `account`'s page its own alone, or anyone's signed in again. */
  setPrivate(account: string, on: boolean): void;
  /** Keeps the deck style `account` chose. */
  setDeckStyle(account: string, style: DeckStyle): void;
  /** Gives `account` picture `id` (server/pictures.ts), or none: the id of the one it had, null for none. */
  repicture(account: string, id: string | null): string | null;
  /**
   * Who `account` follows and who follows it, by name: who each one is, which way the following goes, and where their
   * page is and their picture, but for a page that is theirs alone (then a way for their follower alone to unfollow them).
   * With that key (`undo`), take the follow off as the list is read.
   */
  people(account: string, undo?: string): { id: string; unfollow?: string; bell?: boolean; name: string | null; handle: string | null; picture: string | null; following: boolean; follower: boolean }[];
  /** Who `other` is to `account` alone, for it to say them by (`RealPerson.who`, `Person.unfollow`): nothing anyone else could know them by, nor the account's id. */
  refer(account: string, other: string): string;
  /** Whether `who`, as `account` says it (`refer`), is nobody who still has an account. */
  isGone(account: string, who: string): boolean;
  /** `account` follows `followed`, or unfollows them. */
  follow(account: string, followed: string, on: boolean): void;
  /** Only existing follows have bells. Changing them never creates a follow or subscribes a device. */
  setAllBells(account: string, on: boolean): void;
  setBell(account: string, followed: string, on: boolean): boolean;
  /** Sets who `account`'s Beacon pings. */
  setBeacon(account: string, beacon: Beacon): void;
  /** Sets the least time between the pings `account` is sent. */
  setGap(account: string, gap: PingGap): void;
  /** This browser takes the pings of whoever `as` is, for as long as that signing in stands (and nobody else's: it was whoever's it was before). Past MAX_DEVICES, the one longest not heard from takes no more. */
  subscribe(as: Pick<SignIn, 'account' | 'session'>, device: Device): void;
  /** The browser reached at `was` is reached as `device` says from now on, for whoever it takes pings of already: false, and nothing done, if it takes none. */
  resubscribe(was: string, device: Device): boolean;
  /** The browser reached at `endpoint` takes no more pings of `account`'s (if it was told of with the secret `auth`, when that is said). */
  unsubscribe(account: string, endpoint: string, auth?: string): void;
  /** Whether `device` takes `account`'s pings now: told of, and the signing in it was told of by still standing. */
  takes(account: string, device: Device): boolean;
  /** Browsers whose signing in is over are forgotten. (Those of one ended are at once; this is for those that ran out.) */
  tidy(): void;
  /**
   * Who is pinged when `account` sits down, by its Beacon: nobody for one that is off, else those who follow it (for
   * `mutuals`, only those it follows back), each with the browsers they take pings on and are still signed in in.
   * Whoever takes them on none is left out.
   */
  pinged(account: string): Pinged[];
  /**
   * Local development only (server/index.ts says when): a new session for whoever's page `handle` is, as the Set-Cookie
   * lines that sign a browser in as them (and forget whoever it was before). Null for nobody's.
   */
  signInAs(handle: string): Promise<string[] | null>;
  /** Everything accounts keep of `account`: its profile, whoever it follows and whoever follows it, its sessions, its link to Google, and it. (Run it in a transaction, with whatever else of theirs goes too.) */
  forget(account: string): void;
}

/** The most browsers one account takes pings on. */
export const MAX_DEVICES = 10;

/** Someone a ping goes to (`Accounts.pinged`). */
export interface Pinged {
  id: string;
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
  /** The addresses of those who can see how much the game is played (`Account.admin`, server/stats.ts), in lower case: nobody's, unless said. */
  admins?: readonly string[];
}

/**
 * Codes sent to any one address in a day, whoever asks. Each allows three tries, so this caps the guesses at any
 * address, from anywhere, at 3 x CODES_A_DAY a day (the limit by place only slows each place down). Kept in memory:
 * there is one machine (fly.toml), and a restart forgiving a day's count costs little.
 */
export const CODES_A_DAY = 8;
/** Tries at any one code. */
const CODE_TRIES = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const SEND_PATH = '/email-otp/send-verification-otp';
const SIGN_IN_PATH = '/sign-in/email';
/** Wrong passwords tried at any one address in a day, from anywhere: as many as the guesses at its codes. Whoever has had them signs in another way. */
export const PASSWORD_TRIES_A_DAY = CODE_TRIES * CODES_A_DAY;

/** How many codes each address has been sent over the last day: `take` one if it may have another, `give` back one that never went. */
export const codeAllowance = (limit = CODES_A_DAY, windowMs = DAY_MS, now: () => number = Date.now): Windowed<string> => windowed(limit, windowMs, now);

/** Whether the code this request asked for went: Better Auth swallows a failed send and answers 200 regardless. And what it is for, where the sending has to know: what is asked for by whoever it vouches for (`vouching`), or changing the address `was` to the one it goes to. */
const sending = new AsyncLocalStorage<{ failed: boolean; vouching?: string; was?: string }>();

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
  return { url: url.replace(/\/+$/, ''), secret, google, email, admins };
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
function drawHandle(): string {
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

/** What each account's profile says now: null for one gone. A table comes back with each account as it is now, even on a boot without sign-in. */
export function currentProfiles(db: Db): Accounts['current'] {
  const profile = db.prepare('select name, picture, handle, private, deck_style, beacon, ping_gap from profile where account = ?');
  return (account) => {
    const p = profile.get(account) as { name: string | null; picture: string | null; handle: string; private: number; deck_style: string | null; beacon: Beacon; ping_gap: number } | undefined;
    const deckStyle = p?.deck_style ? styleIn(p.deck_style) : null; // (one that does not read is none chosen: it is never in the way of signing in)
    return p ? { name: p.name, picture: p.picture && pictureUrl(p.picture), handle: p.handle, private: p.private === 1, ...(deckStyle && { deckStyle }), beacon: p.beacon, gap: PING_GAPS.find((g) => g === p.ping_gap) ?? 0 } : null;
  };
}

/** How long someone stays signed in, from when they were last here (`comeBack`), and how often that is counted afresh, in seconds. */
const SIGNED_IN_FOR = 90 * 24 * 60 * 60;
const COUNTED_EVERY = 24 * 60 * 60;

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
  const tries = codeAllowance(PASSWORD_TRIES_A_DAY);
  /** Codes each account has asked for to change its address: as many a day, whatever the addresses, as one address is sent. */
  const changes = codeAllowance();
  /** What the code last sent to vouch for each account is for, and how long it is good. (In memory: a restart, and another is wanted.) */
  const vouchings = new Map<string, { change: Change; until: number }>();
  /** The sessions vouched for (`Accounts.vouch`), for which change, the address (`by`) their account had then, until when a change may be made from there, and the tries left at the code sent to a new address. (In memory: a restart, and it is asked for again.) */
  const vouches = new Map<string, { change: Change; by: string; until: number; tries: number }>();
  const ended: (() => void)[] = [];
  /** A session has been ended: so has what it was told of. */
  const over = (): void => (tidy(), ended.forEach((l) => l()));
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
    // said so, as 502, rather than the 200 Better Auth gives, and not counted. A password tried at an address that has
    // had its day's tries, refused; one that signs in was no guess, and is not counted. None of it depends on whether
    // there is an account at the address.
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // (Asked for by a request, a code is only ever to sign in with: any other would take the place of one `vouch` or `changeEmail` has sent.)
        if (ctx.path === SEND_PATH && !sending.getStore()?.vouching && (ctx.body as { type?: unknown } | null)?.type !== 'sign-in') throw new APIError('BAD_REQUEST', { message: 'Only a code to sign in with' });
        if (ctx.path === SEND_PATH && !allowance.take(addressOf(ctx.body))) throw new APIError('TOO_MANY_REQUESTS', { message: 'Enough codes for this address today', code: 'ADDRESS_LIMIT' });
        if (ctx.path === SIGN_IN_PATH && !tries.take(addressOf(ctx.body))) throw new APIError('TOO_MANY_REQUESTS', { message: 'Enough tries for this address today', code: 'ADDRESS_LIMIT' });
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === SIGN_IN_PATH && ctx.context.newSession) tries.give(addressOf(ctx.body));
        if (ctx.path !== SEND_PATH || !sending.getStore()?.failed) return;
        allowance.give(addressOf(ctx.body));
        throw new APIError('BAD_GATEWAY', { message: 'The code could not be sent', code: 'NOT_SENT' });
      }),
    },
    // Name and picture are Google's, taken afresh at each signing in: nobody sets their own.
    socialProviders: options.google ? { google: { clientId: options.google.id, clientSecret: options.google.secret, overrideUserInfoOnSignIn: true } } : {},
    // By email, a code: asked for (three a minute from any one place, as Better Auth has it), sent, and typed back
    // within ten minutes, three tries at most. Kept hashed. For signing in, vouching for oneself (`vouch`), or changing one's address (`changeEmail`): a password forgotten is set afresh signed in by a code.
    plugins: options.email ? [emailOTP({ otpLength: 6, expiresIn: 10 * 60, allowedAttempts: CODE_TRIES, storeOTP: 'hashed', changeEmail: { enabled: true }, sendVerificationOTP: sendCode(options.email) })] : [],
    // By email and password: signing in only (its hash kept as Better Auth keeps it, in `account`), five tries a minute from any one place.
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: MIN_PASSWORD_LENGTH },
    rateLimit: { customRules: { [SIGN_IN_PATH]: { window: 60, max: 5 } } },
    disabledPaths: [
      '/update-user',
      '/change-email',
      '/delete-user',
      '/link-social',
      '/unlink-account',
      '/list-accounts',
      '/email-otp/check-verification-otp',
      '/email-otp/verify-email',
      '/email-otp/request-password-reset',
      '/forget-password/email-otp',
      '/email-otp/reset-password',
      '/email-otp/request-email-change',
      '/email-otp/change-email',
      '/sign-up/email',
      '/change-password',
      '/request-password-reset',
      '/reset-password',
      '/verify-password',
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
        // Google says who they are afresh at each signing in, but not their address: it is the one they came with, or have changed it to since.
        update: { before: async (_, ctx) => (ctx?.path?.startsWith('/callback/') ? { data: { email: undefined, emailVerified: undefined } } : undefined) },
      },
      session: { create: { before: async (session) => ({ data: { ...session, ipAddress: null, userAgent: null } }), after: async (session) => void takeGooglePicture(session.userId) }, delete: { after: async () => over() } },
      account: {
        create: { before: async (account) => ({ data: { ...account, ...NO_KEYS } }) },
        update: { before: async (account) => ({ data: { ...account, ...NO_KEYS } }) },
      },
    },
    session: { expiresIn: SIGNED_IN_FOR, updateAge: COUNTED_EVERY },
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
    let place: (() => void) | null = null;
    try {
      place = pictures.place();
      if (!place) return; // (too many at once: the next time they sign in)
      const url = googlePictureUrl(had.image);
      const sent = url && (await fetchGoogle(url));
      const id = sent ? await pictures.put(sent) : null;
      const kept = (takeUp.get(id, account) as { picture: string | null } | undefined)?.picture ?? null;
      if (id && kept !== id) pictures.remove(id); // (theirs already, or the account gone meanwhile)
    } catch (err) {
      console.error('accounts: the picture Google has for an account could not be taken up', err);
    } finally {
      taking.delete(account);
      place?.();
    }
  };
  // Anyone with a picture from Google not yet taken up has it taken up now, one at a time, out of the boot's way.
  const untaken = db.prepare('select account from profile join "user" on "user".id = account where google_picture = 0 and "user".image is not null').all() as { account: string }[];
  void (async () => {
    for (const { account } of untaken) await takeGooglePicture(account);
  })();
  const named = db.prepare('select name, picture, handle, private, handle_chosen, deck_style, beacon from profile where account = ?');
  const whose = db.prepare('select account as id, name, picture, private from profile where handle = ?');
  const rename = db.prepare('update profile set name = ? where account = ?');
  const rehandle = db.prepare('update profile set handle = ?, handle_chosen = 1 where account = ?');
  const passwordOf = db.prepare(`select password from account where userId = ? and providerId = 'credential' and password is not null`);
  const emailed = db.prepare('select 1 from "user" where email = ?');
  const emailOf = db.prepare('select email from "user" where id = ?');
  const setPrivate = db.prepare('update profile set private = ? where account = ?');
  const setDeckStyle = db.prepare('update profile set deck_style = ? where account = ?');
  const setPicture = db.prepare('update profile set picture = ? where account = ?');
  // (A private page's handle is not said even to whoever follows it, as it is not at a table.)
  const people = db.prepare(
    `select profile.account as id, name, case when private then null else handle end as handle, case when private then null else picture end as picture,
       mine.account is not null as following, mine.bell,
       exists (select 1 from follow where account = profile.account and followed = :me) as follower
     from profile left join follow mine on mine.account = :me and mine.followed = profile.account
     where profile.account in (select followed from follow where account = :me union select account from follow where followed = :me)
     order by lower(coalesce(name, case when not private then handle end)), case when not private then handle end`,
  );
  const referKey = hkdfSync('sha256', options.secret, '', 'nertz/person', 32);
  const refer = (account: string, other: string): string => createHmac('sha256', referKey).update(JSON.stringify([account, other])).digest('hex');
  const everyone = db.prepare('select id from "user"');
  const follow = db.prepare('insert into follow (account, followed) values (?, ?) on conflict do nothing');
  const unfollow = db.prepare('delete from follow where account = ? and followed = ?');
  const setBell = db.prepare('update follow set bell = ? where account = ? and followed = ?');
  const setAllBells = db.prepare('update follow set bell = ? where account = ?');
  const setBeacon = db.prepare('update profile set beacon = ? where account = ?');
  const setGap = db.prepare('update profile set ping_gap = ? where account = ?');
  const subscribe = db.prepare('insert or replace into device (endpoint, account, session, p256dh, auth, added) values (?, ?, ?, ?, ?, (select coalesce(max(added), 0) + 1 from device))');
  const trim = db.prepare('delete from device where account = :me and endpoint not in (select endpoint from device where account = :me order by added desc limit :most)');
  const unsubscribe = db.prepare('delete from device where account = :account and endpoint = :endpoint and auth = coalesce(:auth, auth)');
  /** Whether a device's signing in still stands, as the database asks it. */
  const STANDS = 'exists (select 1 from session where session.id = device.session and session.userId = device.account and session.expiresAt > :now)';
  const resubscribe = db.prepare(`update or replace device set endpoint = :endpoint, p256dh = :p256dh, auth = :auth where endpoint = :was and ${STANDS}`);
  const takes = db.prepare(`select 1 from device where account = :account and endpoint = :endpoint and auth = :auth and ${STANDS}`);
  const unstood = db.prepare(`delete from device where not ${STANDS}`);
  const tidy = (): void => void (db.newer || unstood.run({ now: new Date().toISOString() })); // (a newer server may know these browsers another way; none is pinged here meanwhile, `STANDS`)
  // The browsers of whoever follows them (`mutuals`: and is followed back), signed in there still.
  const followers = db.prepare(
    `select follow.account as id, endpoint, p256dh, auth
       from follow join device on device.account = follow.account
      where follow.followed = :me and follow.bell = 1 and ${STANDS}
        and (:beacon = 'followers' or exists (select 1 from follow back where back.account = :me and back.followed = follow.account))
      order by follow.account, device.added`,
  );
  const forgets = ['delete from profile where account = ?', 'delete from "user" where id = ?'].map((sql) => db.prepare(sql));
  const auth = betterAuth(config);
  const current = currentProfiles(db);
  const handler = toNodeHandler(auth);
  const until = db.prepare('select expiresAt from session where id = ?');
  const begun = db.prepare('select createdAt from session where id = ?');
  const ending = db.prepare('delete from session where userId = ? and id = ?');
  const endingOthers = db.prepare('delete from session where userId = ? and id <> ?');
  const stands = (id: string | undefined): boolean => {
    const row = id === undefined ? undefined : (until.get(id) as { expiresAt: string } | undefined);
    return !!row && Date.parse(row.expiresAt) > Date.now();
  };
  const { sessionToken } = (await auth.$context).authCookies;
  const changing = auth.api as unknown as ChangingEmail;
  /** What lets `session` make `change` to how `account` signs in: having been vouched for not long ago, by the address it still has. */
  const vouchFor = (account: string, session: string, change: Change) => {
    const vouch = vouches.get(session);
    return vouch?.change === change && vouch.until > Date.now() && vouch.by === (emailOf.get(account) as { email: string }).email ? vouch : null;
  };
  /** `session`, of an account whose address is `by`, is vouched for from now, for `change`. */
  const vouched = (session: string, by: string, change: Change): void => {
    const now = Date.now();
    for (const [id, { until }] of vouches) if (until <= now) vouches.delete(id);
    vouches.set(session, { change, by, until: now + VOUCHED_MS, tries: 0 });
  };
  /** Whether `session` was signed in to not long ago. */
  const fresh = (session: string): boolean => Date.parse((begun.get(session) as { createdAt: string } | undefined)?.createdAt ?? '') > Date.now() - VOUCHED_MS;
  const asked = async (headers: IncomingHttpHeaders, renew: boolean): Promise<{ as: SignIn | null; cookies: string[] }> => {
    // (Asking gone wrong is nobody signed in; said in the log, since a hand played meanwhile is then nobody's.)
    const answer = await auth.api.getSession({ headers: fromNodeHeaders(headers), query: { disableRefresh: !renew }, returnHeaders: true }).catch((err: unknown) => (console.error('accounts: asking who is signed in', err), null));
    const signed = answer?.response;
    const profile = signed && stands(signed.session.id) ? current(signed.user.id) : null;
    if (!signed || !profile) return { as: null, cookies: [] }; // (no cookie is taken back either: by the time that was heard it could be someone else's)
    const admin = !!options.admins?.includes(signed.user.email.toLowerCase());
    return { as: { account: { id: signed.user.id, ...profile, ...(admin && { admin: true as const }), ...(passwordOf.get(signed.user.id) && { password: true as const }) }, session: signed.session.id, email: signed.user.email }, cookies: answer.headers.getSetCookie().filter((line) => line.startsWith(`${sessionToken.name}=`)) };
  };
  const session = async (headers: IncomingHttpHeaders): Promise<SignIn | null> => (await asked(headers, false)).as;
  return {
    ways: [...(options.google ? (['google'] as const) : []), ...(options.email ? (['email'] as const) : []), 'password'],
    handle: (req, res) => sending.run({ failed: false }, () => handler(req, res)),
    who: async (headers) => (await session(headers))?.account ?? null,
    session,
    comeBack: (headers) => asked(headers, true),
    stands,
    end: (account, id) => (ending.run(account, id), over()),
    onEnded: (l) => void ended.push(l),
    current,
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
    // (As Better Auth's own set-password does, but for one who has a password already too.)
    setPassword: async ({ account: { id: account }, session }, password) => {
      const ctx = await auth.$context;
      const { minPasswordLength, maxPasswordLength } = ctx.password.config;
      if (password.length < minPasswordLength || password.length > maxPasswordLength) return 'bad';
      if (!vouchFor(account, session, 'password') && (passwordOf.get(account) || !fresh(session))) return 'lapsed';
      vouches.delete(session); // (good for one change)
      const hash = await ctx.password.hash(password);
      if (await ctx.internalAdapter.findCredentialAccount(account)) await ctx.internalAdapter.updatePassword(account, hash);
      else await ctx.internalAdapter.linkAccount({ userId: account, providerId: 'credential', accountId: account, password: hash });
      endingOthers.run(account, session);
      over();
      return null;
    },
    vouch: {
      byPassword: async ({ account, session }, change, password) => {
        const { email } = emailOf.get(account.id) as { email: string };
        const kept = passwordOf.get(account.id) as { password: string } | undefined;
        if (!kept) return 'wrong';
        if (!tries.take(email)) return 'enough';
        if (!(await (await auth.$context).password.verify({ hash: kept.password, password }))) return 'wrong';
        tries.give(email);
        vouched(session, email, change);
        return null;
      },
      send: async ({ account }, change) => {
        if (!options.email) return 'unsent';
        const { email } = emailOf.get(account.id) as { email: string };
        const now = Date.now();
        for (const [id, { until }] of vouchings) if (until <= now) vouchings.delete(id);
        vouchings.set(account.id, { change, until: now + VOUCHED_MS }); // (the one before is good no more)
        const vouching = change === 'email' ? 'change your email' : passwordOf.get(account.id) ? 'change your password' : 'set your password';
        try {
          await sending.run({ failed: false, vouching }, () => changing.sendVerificationOTP({ body: { email, type: 'email-verification' } }));
          return null;
        } catch (err) {
          if (!(err instanceof APIError)) throw err;
          return err.statusCode === 429 ? 'enough' : 'unsent'; // (as the hooks above say of any code)
        }
      },
      byCode: async ({ account, session }, code) => {
        const asked = vouchings.get(account.id);
        if (!asked) return 'spent';
        const { email } = emailOf.get(account.id) as { email: string };
        const no = await said(() => changing.verifyEmailOTP({ body: { email, otp: code } }));
        if (no) return no;
        vouchings.delete(account.id);
        vouched(session, email, asked.change);
        return null;
      },
    },
    changeEmail: {
      ask: async ({ account, session }, headers, to) => {
        const email = to.trim().toLowerCase();
        if (!options.email) return 'unsent';
        const vouch = vouchFor(account.id, session, 'email');
        if (!vouch) return 'lapsed';
        const until = Date.now() + VOUCHED_MS;
        if (!changes.take(account.id)) return 'enough';
        if (!allowance.take(email)) return (changes.give(account.id), 'enough');
        const sent = { failed: false, was: vouch.by };
        try {
          await sending.run(sent, () => changing.requestEmailChangeEmailOTP({ body: { newEmail: email }, headers: fromNodeHeaders(headers) }));
          if (emailed.get(email)) await mail(options.email, { to: email, subject: 'This email already has a Nertz account', text: 'Someone asked to use this address for a Nertz account, but there is already an account associated with this email. If this wasn’t you, it’s safe to ignore.' });
          // (As long to say the code as it is good for, and as many tries, whether or not there is one to say: that would tell whose the address is.)
          if (!sent.failed) return (Object.assign(vouch, { until, tries: CODE_TRIES }), null);
        } catch (err) {
          if (err instanceof APIError && !sent.failed) return (changes.give(account.id), allowance.give(email), 'bad');
          console.error('accounts: a code to change an address could not be sent', err);
        }
        changes.give(account.id);
        allowance.give(email);
        return 'unsent';
      },
      take: async ({ account, session }, headers, to, code) => {
        const email = to.trim().toLowerCase();
        const vouch = vouchFor(account.id, session, 'email');
        if (!vouch?.tries) return 'spent';
        vouch.tries--;
        const no = await said(() => changing.changeEmailEmailOTP({ body: { newEmail: email, otp: code }, headers: fromNodeHeaders(headers) }));
        if (no) return no;
        vouches.delete(session); // (any other session's was by the old address, and good for nothing now)
        // (Changed all the same if it cannot be told.)
        if (options.email) await mail(options.email, { to: vouch.by, subject: 'Your Nertz email was changed', text: `Your Nertz account now signs in with ${email}.\n\nIf you did not request this change, reach out through the feedback form.` }).catch((err: unknown) => console.error('accounts: an old address could not be told it was changed', err));
        return null;
      },
    },
    setPrivate: (account, on) => void setPrivate.run(on ? 1 : 0, account),
    setDeckStyle: (account, style) => void setDeckStyle.run(JSON.stringify(style), account),
    // (Read and written with nothing between: the database is this process's alone, and node:sqlite is synchronous.)
    repicture: (account, id) => {
      const had = (named.get(account) as { picture: string | null } | undefined)?.picture ?? null;
      setPicture.run(id, account);
      return had;
    },
    people: (account, undo) => {
      const rows = people.all({ me: account }) as { id: string; name: string | null; handle: string | null; picture: string | null; following: number; bell: number | null; follower: number }[];
      return rows.flatMap(({ id, name, handle, picture, following, bell, follower }) => {
        // A private follow has a name of its own, different for each follower. Neither account id leaves the server.
        const key = following && !handle ? refer(account, id) : null;
        if (key && key === undo) {
          unfollow.run(account, id);
          following = 0;
        }
        if (!following && (!follower || (!handle && !name))) return [];
        return [{ id, name, handle, picture: picture && pictureUrl(picture), following: !!following, follower: !!follower, ...(following && bell !== null && { bell: !!bell }), ...(following && key && { unfollow: key }) }];
      });
    },
    refer,
    isGone: (account, who) => !(everyone.all() as { id: string }[]).some(({ id }) => refer(account, id) === who),
    follow: (account, followed, on) => void (on ? follow : unfollow).run(account, followed),
    setAllBells: (account, on) => void setAllBells.run(+on, account),
    setBell: (account, followed, bell) => setBell.run(+bell, account, followed).changes > 0,
    setBeacon: (account, beacon) => void setBeacon.run(beacon, account),
    setGap: (account, gap) => void setGap.run(gap, account),
    subscribe: ({ account, session }, { endpoint, p256dh, auth }) =>
      transaction(db, () => {
        subscribe.run(endpoint, account.id, session, p256dh, auth);
        trim.run({ me: account.id, most: MAX_DEVICES });
      }),
    resubscribe: (was, { endpoint, p256dh, auth }) => resubscribe.run({ was, endpoint, p256dh, auth, now: new Date().toISOString() }).changes > 0,
    unsubscribe: (account, endpoint, auth) => void unsubscribe.run({ account, endpoint, auth: auth ?? null }),
    takes: (account, { endpoint, auth }) => !!takes.get({ account, endpoint, auth, now: new Date().toISOString() }),
    tidy,
    pinged: (account) => {
      const beacon = (named.get(account) as { beacon: Beacon } | undefined)?.beacon ?? 'off';
      if (beacon === 'off') return [];
      const pinged: Pinged[] = [];
      for (const { id, ...device } of followers.all({ me: account, beacon, now: new Date().toISOString() }) as unknown as (Device & { id: string })[]) {
        if (pinged.at(-1)?.id !== id) pinged.push({ id, devices: [] });
        pinged.at(-1)!.devices.push(device);
      }
      return pinged;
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
    forget(account) {
      forget(db, 'people', account);
      for (const f of forgets) f.run(account);
    },
  };
}

/** The deck style kept as `kept`: null for what is none. */
function styleIn(kept: string): DeckStyle | null {
  try {
    return parseDeckStyle(JSON.parse(kept));
  } catch {
    return null;
  }
}

/** The address a request for a code names, as Better Auth keys it. */
const addressOf = (body: unknown): string => String((body as { email?: unknown } | null)?.email ?? '').trim().toLowerCase();

/** How long after someone is vouched for, or has signed in, how they sign in can be changed. */
const VOUCHED_MS = 10 * 60 * 1000;

/** Better Auth's calls that change an address, as they are used here (it types them only where codes are always on). */
interface ChangingEmail {
  sendVerificationOTP(asked: { body: { email: string; type: 'email-verification' } }): Promise<unknown>;
  verifyEmailOTP(asked: { body: { email: string; otp: string } }): Promise<unknown>;
  requestEmailChangeEmailOTP(asked: { body: { newEmail: string }; headers: Headers }): Promise<unknown>;
  changeEmailEmailOTP(asked: { body: { newEmail: string; otp: string }; headers: Headers }): Promise<unknown>;
}

/** What Better Auth makes of a code said: null for the one, else why not. */
async function said(saying: () => Promise<unknown>): Promise<NotTaken | null> {
  try {
    await saying();
    return null;
  } catch (err) {
    if (!(err instanceof APIError)) throw err;
    return err.statusCode === 403 || err.body?.code === 'OTP_EXPIRED' ? 'spent' : 'wrong';
  }
}

/** Sends a code to sign in with, to vouch for oneself, or for changing one's address, by Resend; throws if it is not taken to be sent. Any other code is not sent at all. */
function sendCode(by: NonNullable<AccountsOptions['email']>) {
  return async ({ email, otp, type }: { email: string; otp: string; type: string }): Promise<void> => {
    const { vouching, was } = sending.getStore() ?? {};
    const what =
      type === 'sign-in'
        ? `Use this code to sign in within ten minutes. If you didn't request this code, it is safe to ignore.`
        : type === 'email-verification' && vouching // (unasked for, it means someone is signed in as them)
          ? `We received a request to ${vouching}. Use this code to authorize the change. It expires in ten minutes. If you didn't request this code, someone else may be signed in to your account: do not share it, and change your password on your page to sign them out.`
          : type === 'change-email' && was
            ? `We received a request to change the email on your account from ${was} to ${email}. Use this code within ten minutes to authorize the change. If you didn't request this code, ignore it.`
            : null;
    if (!what) return;
    try {
      await mail(by, {
        to: email,
        subject: `${otp} is your Nertz code`,
        text: `${otp}\n\n${what}`,
        html: `${asCards(otp)}<p style="font:15px/1.4 sans-serif;color:#55616c;margin:0">${escaped(what)}</p>`,
      });
    } catch (err) {
      const said = sending.getStore();
      if (said) said.failed = true;
      throw err;
    }
  };
}

/** The suit marks, each with its ink: U+FE0E keeps a phone from drawing them as emoji. */
const PIPS = [['&#9824;&#65038;', '#1a1c23'], ['&#9829;&#65038;', '#cf2233'], ['&#9830;&#65038;', '#cf2233'], ['&#9827;&#65038;', '#1a1c23']] as const;
/**
 * A code as large-print playing cards, one a digit, its suits drawn by lot and meaning nothing. In plain HTML and
 * inline styles, as mail apps allow, and narrow enough for a 320px pane. The code is said again in plain text under
 * them, to be copied (the sign-in field cuts a paste at six characters before it drops what is not a digit) and to
 * be read aloud in the cards' place.
 */
function asCards(code: string): string {
  const cards = [...code].map((digit) => {
    const [pip, ink] = PIPS[Math.floor(Math.random() * PIPS.length)]!;
    const mark = (size: number) => `<span style="font-family:'Apple Symbols','Segoe UI Symbol','Noto Sans Symbols 2','DejaVu Sans',sans-serif;font-size:${size}px;font-weight:400;line-height:1">${pip}</span>`;
    return `<td width="42" height="62" align="center" valign="middle" bgcolor="#fffdf7" style="width:42px;height:62px;padding:0;background-color:#fffdf7;color:${ink};border:1px solid #c9c3b2;border-radius:5px;white-space:nowrap"><div style="font-family:'Barlow Condensed','Avenir Next Condensed','Roboto Condensed','Arial Narrow','Helvetica Neue',Arial,sans-serif;font-stretch:condensed;font-size:26px;font-weight:700;line-height:26px">${digit}${mark(13)}</div><div style="font-size:26px;line-height:28px">${mark(28)}</div></td>`;
  });
  return `<table role="presentation" aria-hidden="true" cellpadding="0" cellspacing="4" border="0" style="border-collapse:separate;border-spacing:4px;margin:-4px 0 4px -4px"><tr>${cards.join('')}</tr></table><p style="font:15px/1.4 sans-serif;letter-spacing:2px;color:#55616c;margin:0 0 16px">${code}</p>`;
}

/** `text` as HTML says it: an address may have an & in it. */
const escaped = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One email sent, by Resend; throws if it is not taken to be. */
async function mail({ resend, from }: NonNullable<AccountsOptions['email']>, { to, ...said }: { to: string; subject: string; text: string; html?: string }): Promise<void> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${resend}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from, to: [to], ...said }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend: ${res.status} ${await res.text().catch(() => '')}`);
}
