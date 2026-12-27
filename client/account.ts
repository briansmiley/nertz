// Who is signed in on this browser, and who they are at the table, as the server says (server/profile.ts). Signing in
// is with Google or with a code sent to one's email; the server keeps the session in a cookie, so this file holds
// nothing of its own: it asks, and writes down who it is (client/who.ts) for every window of this browser. It asks again
// as another window does so, as this one comes back in front, as something it asked is refused, and as the line to its
// table says someone else. Only an answer to that says who is signed in; the answer to a change says what became of what
// was changed, and nothing else (`change`). The same for their record (`/stats`), someone's page (`/stats/<handle>`), who they follow
// and who follows them (`/profile/people`), the real games they wrote down or are in (`/real`), and for an admin how
// much the game is played (`/usage`).
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { askJson, each, onRefused, useAnswer, whole, type Answer, type Asking } from './ask';
import { leftBy, writingSaver } from './realKeep';
import type { Said, Saver } from './realSheet';
import { addressIn, cameIn, here, leaveFor, leavePage, moved } from './address';
import { onSignedOnLine, reach, redial, signedOnLine, subscribe as onNet } from './net';
import { dropRounds } from './record';
import './push'; // (pings to this browser go by who is signed in: client/who.ts `onWho`)
import { forgetStyle } from './style'; // (and so does how the cards are dressed)
import { store } from './store';
import { alone } from './queue';
import { change as changedHere, changed, forget, forgetAll, heard, onElsewhere, onWho, owedOf, owing, paid, readKey, remembered, revised, shown, writeKey } from './who';
import { AUTH_PATH, EMAIL_PATH, PASSWORD_PATH, PEOPLE_PATH, PICTURE_PATH, PICTURES_PATH, PROFILE_PATH, REAL_GUESTS_PATH, REAL_PATH, REAL_PEOPLE_PATH, REAL_WRITING_PATH, SESSION_PATH, STATS_PATH, USAGE_PATH, VOUCH_PATH } from '../shared/paths';
import { handleOf, isRoomCode, levelsFor, parseDeckStyle } from '../shared/protocol';
import { type Change, BEACONS, PING_GAPS, REAL_LISTED, type Account, type Among, type Beacon, type BotMatchups, type Crop, type Page, type Person, type PingGap, type Played, type RealGame, type RealGameSent, type RealPerson, type RealLine, type RealPlayer, type RecordAmong, type RecordSpan, type Results, type RoundEnd, type RoundLine, type RoundResult, type Stats, type Usage, type Versus, type Way } from '../shared/types';

/**
 * `unknown` until the server has answered; `off` when there is no signing in (it keeps no accounts), and nothing about
 * signing in is shown; nobody signed in, and the ways in there are; else who is.
 */
export type Signed = 'unknown' | 'off' | { ways: Way[] } | Account;

/** Who is signed in, if anyone is. */
export const signedIn = (s: Signed): Account | null => (typeof s === 'object' && 'id' in s ? s : null);
/** The ways in, for nobody signed in; null for someone signed in, or no signing in at all. */
export const waysIn = (s: Signed): Way[] | null => (typeof s === 'object' && 'ways' in s ? s.ways : null);

const signed = store<Signed>('unknown');
/** The server has said who is signed in, or it is not known any more: this window shows that, and all that goes by it is told (client/who.ts `heard`). What was being changed of anyone else is let go of. */
const set = (next: Signed): void => {
  const you = signedIn(next);
  if (you?.id !== shown()) changing.clear();
  const was = signedIn(signed.get());
  if (you) cameIn(you.handle); // (signed in from the way in: it is your page)
  if (you && was?.id === you.id && was.handle !== you.handle) moved(was.handle, you.handle); // (the address following your page)
  signed.set(next);
  heard(you ?? (waysIn(next) ? null : undefined));
  // (A real game written here that the server has not heard: its sheet, if that is up, sends it itself.)
  const at = typeof location === 'undefined' ? null : addressIn(location.pathname);
  if (you && leftBy(you.id) && !(at?.list === 'real' && !at.game)) void writer(you.id).refresh();
};
/** Nobody is signed in here, whatever the server has yet to say: the ways in are for it to say. */
const nobody = (over: () => void): void => {
  changing.clear();
  leaveYourPage();
  if (reach().server) signed.set('unknown');
  over();
};
/** Who this window shows, to whoever looks at it (an account's id): online, as the server said; offline, whoever was last. Null for nobody, or not known. */
export const displayed = (): string | null => shown() ?? (reach().server ? null : (remembered()?.id ?? null));

/**
 * Who sits down, at the top of the pad. Signed in (with a name): you, your picture and name, which open your page.
 * Signed out where the server keeps accounts: a guest, in that same place, with Sign in beside it and the name they
 * play under written below. Where there are no accounts (or signed in with no name yet), only a name to write. While
 * the server has not said which: a guest if this browser has sat down as one `before`, else nothing yet.
 */
export type Sitter = 'you' | 'guest' | 'name' | 'wait';
export const sitter = (signed: Signed, before: boolean): Sitter => {
  const you = signedIn(signed);
  if (you) return you.name ? 'you' : 'name';
  if (signed === 'unknown') return before ? 'guest' : 'wait';
  return waysIn(signed) ? 'guest' : 'name';
};

/**
 * What an answer from `/profile` comes to: only the ways in (a 200, or the 401 a server from before said it with) is
 * nobody signed in; no answer (none at all, the server gone wrong or restarting, a proxy with no server behind it, too
 * many asks) is not known yet; and anything else but a profile (the 404 for no accounts kept) is no signing in.
 */
export function read(status: number, body: unknown): Signed {
  if (status === 0 || status === 429 || status >= 500) return 'unknown';
  const nobody = body as { id?: unknown; ways?: unknown } | null;
  const said = nobody?.ways;
  if (status === 401 || (status === 200 && Array.isArray(said) && nobody?.id === undefined)) {
    const ways = (Array.isArray(said) ? said : []).filter((w): w is Way => w === 'google' || w === 'email' || w === 'password');
    return ways.length ? { ways } : 'off';
  }
  const v = body as { id?: unknown; name?: unknown; image?: unknown; picture?: unknown; handle?: unknown; private?: unknown; deckStyle?: unknown; admin?: unknown; beacon?: unknown; gap?: unknown; bells?: unknown; password?: unknown; session?: unknown; email?: unknown } | null;
  if (status !== 200 || !v || typeof v.id !== 'string' || typeof v.handle !== 'string') return 'off';
  const deckStyle = parseDeckStyle(v.deckStyle);
  return { id: v.id, name: typeof v.name === 'string' && v.name ? v.name : null, picture: ownPicture(v.picture), handle: v.handle, private: v.private === true, ...(deckStyle && { deckStyle }), ...(v.admin === true && { admin: true as const }), beacon: BEACONS.find((b) => b === v.beacon) ?? 'off', gap: PING_GAPS.find((g) => g === v.gap) ?? 0, ...(v.bells === true && { bells: true as const }), ...(v.password === true && { password: true as const }), ...(typeof v.session === 'string' && { session: v.session }), ...(typeof v.email === 'string' && { email: v.email }) };
}

const OWN_PICTURE = new RegExp(`^${PICTURES_PATH}/[0-9a-f]{16}\\.webp$`);
/** A picture's address, if it is one of ours (server/pictures.ts): nothing else is shown as anyone's picture. */
const ownPicture = (v: unknown): string | null => (typeof v === 'string' && OWN_PICTURE.test(v) ? v : null);

/** How long after a `/profile` that got no answer it is asked again: soon at first, then every 30s until one comes. */
const AGAIN_MS = [1000, 2000, 5000, 30_000];
/** The next try, while the last ask got no answer (one at a time: any ask puts it off), and how many in a row got none. */
let again: ReturnType<typeof setTimeout> | undefined;
let unanswered = 0;
/** How long the server is waited for to take a sign-out. */
const PATIENCE_MS = 5000;
/** How often it has been asked: only the last answer is heard (one from before a sign-in must not undo it). */
let asks = 0;
/** Whether it has been asked at all: until something wants to know, nothing is asked of itself. */
let asked = false;

/**
 * Who is signed in, asked of the server; with no answer, what was known stays as it was and it is asked again. A sign-out
 * owed it (client/who.ts `forget`) is told it first, by which signing in it is: it ends that one if it is the one here
 * still, and no other. Until it has, they are not taken to be signed in again.
 */
async function ask(): Promise<void> {
  asked = true;
  const n = ++asks;
  clearTimeout(again);
  again = undefined;
  if (!reach().server) return set('off'); // no server to ask: nobody is signed in, and there is no signing in
  const owed = owing();
  if (owed) {
    const { status } = await askJson(owed.session ? `${SESSION_PATH}?of=${owed.session}` : SESSION_PATH, { method: 'DELETE', as: owed.id, patience: PATIENCE_MS });
    if (status === 204 || status === 401) paid(owed); // (401: nobody is signed in there any more, or someone else is)
    if (n !== asks || !reach().server) return;
  }
  const before = changed();
  const { status, body } = await askJson(PROFILE_PATH, { as: null }); // (as nobody in particular: who it is is what is asked)
  if (n !== asks || !reach().server) return; // (asked again meanwhile, or offline, which asks again itself)
  if (before !== changed()) return ask(); // (something of theirs was changed meanwhile, in whichever window: this may be from before it)
  const said = read(status, body);
  const you = signedIn(said);
  if (you && owedOf(you)) set('unknown');
  else if (said !== 'unknown') {
    unanswered = 0;
    return set(said);
  }
  again = setTimeout(() => void ask(), AGAIN_MS[Math.min(unanswered++, AGAIN_MS.length - 1)]);
}

let looking: Promise<void> | null = null;
/** Who is signed in is asked again, if anything here has wanted to know: once, for all that has it do so while it is at it. */
const look = (): void => {
  if (asked && reach().server) looking ??= ask().finally(() => (looking = null));
};

// Back in front, or the network back: asked again. (Another window may have said nothing of what was done in it: one
// with no storage has no way to.)
if (typeof window !== 'undefined') {
  const inFront = (): void => {
    if (document.visibilityState === 'hidden') return;
    dialled = false;
    look();
  };
  window.addEventListener('focus', inFront);
  window.addEventListener('online', inFront);
  document.addEventListener('visibilitychange', inFront);
}
// Something asked as whoever this window shows was refused (client/ask.ts): it learns why.
onRefused((as) => void (as === shown() && look()));
// Another window of this browser has been told that someone else is signed in, or has changed something of theirs.
onElsewhere(() => void (asked && reach().server && ask()));

/** The line to this window's table has been opened anew for who it shows, and has not said them yet: until it does, or the window is next in front, that is not tried again. */
let dialled = false;
/**
 * The line to this window's table says who it was as it opened. If the server has since said someone else, it is opened
 * anew, and its seat, its hand and the round's record go on as whoever it is now, by their name (or a guest's, if they
 * are at that table already). (Signed out, the server tells it itself.)
 */
onWho(() => {
  const [line, now] = [signedOnLine(), shown()];
  if (line === undefined || now === undefined || owing()) return;
  if (line === now) dialled = false;
  else if (!dialled) dialled = redial();
});
onSignedOnLine((line) => {
  if (line === undefined || shown() === undefined) return;
  if (line === shown()) dialled = false;
  else look();
});

/** The first to want to know sets the asking off. */
const subscribe = (l: () => void): (() => void) => {
  const off = signed.subscribe(l);
  if (!asked) void ask();
  return off;
};

// Offline, or back from it: who is signed in is asked again (and until the server has said, is not known).
let server = reach().server;
onNet(() => {
  if (server === reach().server) return;
  server = reach().server;
  if (!asked) return;
  if (server) set('unknown');
  void ask();
});

export function useAccount(): Signed {
  return useSyncExternalStore(subscribe, signed.get);
}

const post = (path: string, body: object): Promise<Response> => fetch(`${AUTH_PATH}${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** Off to Google, and back to this very page (an invite link stays one) whether they went through with it there or not. */
export async function signIn(): Promise<void> {
  const back = here();
  const url = await post('/sign-in/social', { provider: 'google', callbackURL: back, errorCallbackURL: back })
    .then(async (res) => ((await res.json()) as { url?: unknown }).url)
    .catch(() => null);
  if (typeof url === 'string') leaveFor(url);
  else await ask(); // no way to Google: see whether there is still any signing in, so the way in is not left there doing nothing
}

/** What came of asking for a code: sent; not, for an address that is none; not yet, for asking too often from here; not today, for an address sent its day's codes; not, for the email not going; or no answer. */
export type Asked = 'sent' | 'bad' | 'busy' | 'enough' | 'unsent' | 'failed';

/** A code to sign in with, sent to `email`. */
export async function sendCode(email: string): Promise<Asked> {
  const res = await post('/email-otp/send-verification-otp', { email, type: 'sign-in' }).catch(() => null);
  if (!res) return 'failed';
  if (res.ok) return 'sent';
  if (res.status === 429) return ((await res.json().catch(() => null)) as { code?: unknown } | null)?.code === 'ADDRESS_LIMIT' ? 'enough' : 'busy';
  return res.status === 400 ? 'bad' : res.status === 502 ? 'unsent' : 'failed';
}

/** What came of typing a code in: signed in; the wrong code (or one too old); one tried too often, so a new one is wanted; not yet, for trying too often; or no answer. */
export type Entered = 'in' | 'wrong' | 'spent' | 'busy' | 'failed';

/** Whether a password is what was last used, or set, to sign in with in this browser: the way in then opens at it. */
const BY_PASSWORD_KEY = 'nertz.byPassword';
export const byPassword = (): boolean => readKey(BY_PASSWORD_KEY) === '1';

/** Who last signed in here with a code since the page was opened, and by which address. */
const coded = store<{ id: string; email: string } | null>(null);
/** The address `account` has just signed in by with a code; null if it was not by one. */
export function useCodedBy(account: Account): string | null {
  const last = useSyncExternalStore(coded.subscribe, coded.get);
  return last?.id === account.id ? last.email : null;
}

/** Signs in with the code sent to `email`. */
export async function enterCode(email: string, otp: string): Promise<Entered> {
  const res = await post('/sign-in/email-otp', { email, otp }).catch(() => null);
  if (res?.ok) {
    const id = ((await res.json().catch(() => null)) as { user?: { id?: unknown } } | null)?.user?.id;
    coded.set(typeof id === 'string' ? { id, email } : null);
    writeKey(BY_PASSWORD_KEY, null);
    paid(); // (whoever was signed in before is no more: there is no one left to sign out)
    await ask();
    return 'in';
  }
  if (!res) return 'failed';
  const code = ((await res.json().catch(() => null)) as { code?: unknown } | null)?.code;
  return res.status === 429 ? 'busy' : res.status === 403 || code === 'OTP_EXPIRED' ? 'spent' : res.status === 400 ? 'wrong' : 'failed';
}

/** What came of typing a password in: signed in; not, for the wrong address or password (or one with none); not yet, for trying too often from here; not today, for an address tried its day's tries; or no answer. */
export type Opened = 'in' | 'wrong' | 'busy' | 'enough' | 'failed';

/** Signs in with `email`'s password. */
export async function enterPassword(email: string, password: string): Promise<Opened> {
  const res = await post('/sign-in/email', { email, password }).catch(() => null);
  if (res?.ok) {
    writeKey(BY_PASSWORD_KEY, '1');
    paid(); // (as with a code)
    await ask();
    return 'in';
  }
  if (!res) return 'failed';
  if (res.status === 429) return ((await res.json().catch(() => null)) as { code?: unknown } | null)?.code === 'ADDRESS_LIMIT' ? 'enough' : 'busy';
  return res.status === 401 || res.status === 400 ? 'wrong' : 'failed';
}

/** What the server says of a change to how you sign in not made (server/profile.ts); too many asks from here, or no word of why. */
const saidOf = <T extends string>({ status, body }: Answer, known: readonly T[]): T | 'busy' | 'failed' => known.find((k) => k === (body as { said?: unknown } | null)?.said) ?? (status === 429 ? 'busy' : 'failed');

/** What came of asking for a code to change how you sign in with: as for one to sign in with; or too long since you were vouched for. */
export type AskedEmail = Asked | 'lapsed';

/** That it is you, before how you sign in is changed: by the password you have, or by a code sent to your address (`sendVouch`) and said back. Good for one change, the one said, soon. */
export async function vouchByPassword(change: Change, password: string): Promise<Opened> {
  const answer = await askJson(VOUCH_PATH, { method: 'PUT', body: { change, password } });
  return answer.status === 204 ? 'in' : saidOf(answer, ['wrong', 'enough'] as const);
}
export async function sendVouch(change: Change): Promise<AskedEmail> {
  const answer = await askJson(VOUCH_PATH, { method: 'PUT', body: { change } });
  return answer.status === 204 ? 'sent' : saidOf(answer, ['enough', 'unsent'] as const);
}
export async function vouchByCode(code: string): Promise<Entered> {
  const answer = await askJson(VOUCH_PATH, { method: 'PUT', body: { code } });
  return answer.status === 204 ? 'in' : saidOf(answer, ['wrong', 'spent'] as const);
}

/** A password to sign in with from now on, in place of any you had: set; not, for you have to be vouched for first (`lapsed`); or not, for anything else. */
export async function setPassword(password: string): Promise<'set' | 'lapsed' | 'failed'> {
  const answer = await askJson(PASSWORD_PATH, { method: 'PUT', body: { password } });
  if (answer.status !== 204) return saidOf(answer, ['lapsed'] as const) === 'lapsed' ? 'lapsed' : 'failed';
  writeKey(BY_PASSWORD_KEY, '1');
  changedHere();
  await ask();
  return 'set';
}

/** A code sent to `email`, to change your address to it with, once vouched for. */
export async function askEmail(email: string): Promise<AskedEmail> {
  const answer = await askJson(EMAIL_PATH, { method: 'PUT', body: { email } });
  return answer.status === 204 ? 'sent' : saidOf(answer, ['bad', 'enough', 'unsent', 'lapsed'] as const);
}

/** Your address changed to `email`, by the code sent to it. */
export async function takeEmail(email: string, code: string): Promise<Entered> {
  const answer = await askJson(EMAIL_PATH, { method: 'PUT', body: { email, code } });
  if (answer.status !== 204) return saidOf(answer, ['wrong', 'spent'] as const);
  changedHere();
  await ask();
  return 'in';
}

/** Off your own page, if it is up: signed out, it is nobody's you can see. */
function leaveYourPage(): void {
  const you = signedIn(signed.get());
  if (you) leavePage(you.handle);
}

/** Signed out: here at once, in every window, and at the server as soon as it can be told (`ask`), if it cannot be now. */
export async function signOut(): Promise<void> {
  const you = shown();
  if (you && remembered() && remembered()!.id !== you) return ask(); // (someone else has signed in since in another window, and this one is yet to hear: nobody is signed out but who was shown)
  nobody(forget);
  if (reach().server) await ask();
}

/** What of your account can be changed, and shown as the server's answer says it now is. */
type Part = 'name' | 'handle' | 'private' | 'beacon' | 'gap' | 'picture';
/** The last change begun of each part, while it is on its way. */
const changing = new Map<Part, symbol>();

/**
 * `parts` of your account changed, as `asking` says: you as the server now has you, or else its no (0 for none). What
 * this window shows of each part is the answer's, if it is still you it shows, and nothing has been begun here since to
 * change that part again. With anything of yours changed meanwhile, in whichever window, or no answer (it may have been
 * taken all the same), the server is asked how it all came out. Every window hears of it.
 */
async function change(parts: Part[], path: string, asking: Asking): Promise<Account | number> {
  const as = asking.as ?? shown();
  if (!as) return 0;
  const mine = Symbol();
  for (const part of parts) changing.set(part, mine);
  const before = changed();
  const { status, body } = await askJson(path, { ...asking, as });
  const next = signedIn(read(status, body));
  const last = parts.filter((part) => changing.get(part) === mine);
  for (const part of last) changing.delete(part);
  if (!next) {
    if (status < 400 || status >= 500) (changedHere(), await ask());
    return status === 200 ? 0 : status;
  }
  const alone = before === changed();
  changedHere();
  const you = signedIn(signed.get());
  if (shown() !== as || you?.id !== next.id) return next; // (taken, but this window shows someone else by now, or nobody)
  if (!alone) return (await ask(), next);
  const now: Account = { ...you, ...Object.fromEntries(last.map((part) => [part, next[part]])) };
  signed.set(now);
  revised(now);
  if (you.handle !== now.handle) moved(you.handle, now.handle); // (the address following your page)
  if (last.length < parts.length) void ask();
  return next;
}
/** Some of your profile changed: whether it was taken; else, the server's no. (Your page goes by your name, until you choose its handle.) */
async function put(fields: { name?: string; handle?: string; private?: boolean; beacon?: Beacon; gap?: PingGap }): Promise<true | number> {
  const parts = Object.keys(fields) as Part[];
  const now = await change(fields.name === undefined ? parts : [...parts, 'handle'], PROFILE_PATH, { method: 'PUT', body: fields });
  return typeof now === 'number' ? now : true;
}

/** A new name to go by (cleaned by the server): whether it was taken. */
export const rename = async (name: string): Promise<boolean> => (await put({ name })) === true;

/** What came of claiming a handle: yours now; someone else's, or the site's; or not, for no answer, or any other no. */
export type Claimed = 'yours' | 'taken' | 'failed';

/** What the server's answer to a claim comes to (`put`'s: taken, or its no, 0 for none). */
export const claimedBy = (answer: true | number): Claimed => (answer === true ? 'yours' : answer === 409 ? 'taken' : 'failed');

/** Your page moved to `handle` (in any case: the server keeps it in lower). */
export const rehandle = async (handle: string): Promise<Claimed> => claimedBy(await put({ handle }));

/** Your page made yours alone, or anyone's signed in again: whether it was taken. */
export const setPrivate = async (on: boolean): Promise<boolean> => (await put({ private: on })) === true;

/** How far apart the pings you are sent are, at the least: whether it was taken. */
export const setGap = async (gap: PingGap): Promise<boolean> => (await put({ gap })) === true;

/** Save Send to in tap order, even across windows with Web Locks. Ignoring a stale reply alone would
 * still let a slow earlier request overwrite Off on the server. Without locks, wait for this window's last save. */
let lastBeacon: Promise<boolean> | undefined;
export function setBeacon(beacon: Beacon): Promise<boolean> {
  const you = signedIn(signed.get());
  if (!you) return Promise.resolve(false);
  const before = lastBeacon;
  lastBeacon = alone('nertz.beacon', async () => {
    await before;
    const now = signedIn(signed.get());
    if (now?.id !== you.id || now.session !== you.session) return false;
    return (await put({ beacon })) === true;
  }).catch(() => false);
  return lastBeacon;
}

/** The longest side of a picture as it is sent: the server draws it afresh (server/pictures.ts); this only keeps what is sent small, whatever a phone's camera made. */
const SENT_SIDE = 1024;

/** A picture turned upright, as its camera said, and shrunk to SENT_SIDE (never grown): as a JPEG, which every browser will make. */
async function shrunk(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const by = Math.min(1, SENT_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * by));
  canvas.height = Math.max(1, Math.round(bitmap.height * by));
  const draw = canvas.getContext('2d')!;
  draw.imageSmoothingQuality = 'high';
  draw.fillStyle = '#fff'; // (under a picture that can be seen through: a JPEG cannot)
  draw.fillRect(0, 0, canvas.width, canvas.height);
  draw.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((done, failed) => canvas.toBlob((b) => (b ? done(b) : failed(new Error('no picture'))), 'image/jpeg', 0.9));
}

/** Where the original of the picture you have (its address) is, for you alone (server/profile.ts). Another for each picture, so the page never shows the one before from its own memory. */
export const originalOf = (picture: string): string => `${PICTURE_PATH}?of=${picture}`;

/**
 * A picture of you put up: the square `crop` of a file, or (for its address) another square of the original of the one
 * you have, which the server cuts. Or yours taken down, for null. Whether it went; or `unread` for a file that could not be read as a picture, or `busy` for a server with no room for another just now.
 */
export async function repicture(picture: Blob | string, crop: Crop): Promise<boolean | 'unread' | 'busy'>;
export async function repicture(picture: null): Promise<boolean>;
export async function repicture(picture: Blob | string | null, crop?: Crop): Promise<boolean | 'unread' | 'busy'> {
  const as = shown(); // (whose window it is now: not who may be signed in by the time the picture is shrunk)
  const body = picture instanceof Blob ? await shrunk(picture).catch(() => null) : undefined;
  if (body === null) return 'unread';
  const square = crop && `crop=${crop.x},${crop.y},${crop.side}`;
  const at = typeof picture === 'string' ? `${originalOf(picture)}&${square}` : square ? `${PICTURE_PATH}?${square}` : PICTURE_PATH;
  const now = await change(['picture'], at, { method: picture ? 'PUT' : 'DELETE', as, ...(body && { body }) });
  if (now === 409) void ask(); // (changed in another window: here is the one you have)
  return now === 429 ? 'busy' : typeof now !== 'number';
}

/** The account gone for good, and with it the signing in, and what this browser keeps of it, from when the server says so: whether it went. */
export async function deleteAccount(): Promise<boolean> {
  const id = shown();
  if (!id) return false;
  const { status } = await askJson(PROFILE_PATH, { method: 'DELETE' });
  const gone = status === 204;
  if (gone) {
    forgetAll(id);
    forgetStyle(id);
    void dropRounds(id);
    if (shown() === id && (remembered()?.id ?? id) === id) nobody(() => heard(null));
  }
  void ask();
  return gone;
}

function readResults({ contested, won, tied }: Partial<Record<keyof Results, unknown>>): Results | null {
  if (!whole(contested) || !whole(won) || !whole(tied) || won < 0 || tied < 0 || won + tied > contested) return null;
  return { contested, won, tied };
}

/** A share either way, as an edge is. */
const signedShare = (n: unknown): n is number => typeof n === 'number' && n >= -1 && n <= 1;

/** Matchups against each level of bot, as the server says them: null for an answer that is not that. */
function readBots(body: unknown): BotMatchups[] | null {
  if (!Array.isArray(body)) return null;
  const bots = body.map((v: Partial<Record<keyof BotMatchups, unknown>> | null): BotMatchups | null => {
    const level = levelsFor(false).find((l) => l === v?.level);
    const results = v && readResults(v);
    return level && results && signedShare(v.edge) ? { level, ...results, edge: v.edge } : null;
  });
  return bots.every((b) => b !== null) ? bots : null;
}

/** What an answer to "what is my record?" comes to: null for none to show (nobody signed in, nothing kept, no good answer). */
export function readStats(status: number, body: unknown): Stats | null {
  const v = body as Partial<Record<keyof Stats, unknown>> | null;
  const most = (n: unknown): n is number | null => n === null || whole(n);
  const share = (n: unknown): n is number | null => n === null || (typeof n === 'number' && n >= 0 && n <= 1);
  if (status !== 200 || !v) return null;
  const { rounds, won, nertz, points, bestPoints, cards, nertzLeft, ahead, snipes, sniped } = v;
  if (!whole(rounds) || !whole(won) || !whole(nertz) || !whole(points) || !most(bestPoints) || !whole(cards) || !whole(nertzLeft) || !share(ahead) || !whole(snipes) || !whole(sniped)) return null;
  // An older server did not say how many rounds had someone to beat.
  const contested = v.contested === undefined ? (ahead === null ? 0 : rounds) : v.contested;
  if (!whole(contested) || contested > rounds || won < 0 || won > contested) return null;
  // (Nor did one say anything of bots.)
  const bots = v.bots === undefined ? [] : readBots(v.bots);
  if (!bots) return null;
  return { rounds, contested, won, nertz, points, bestPoints, cards, nertzLeft, ahead, snipes, sniped, bots };
}

/** How you have done against someone, as the server says it: null for an answer that is not that. */
function readVersus(body: unknown): Versus | null {
  const v = body as Partial<Record<keyof Versus | 'rounds' | 'ahead' | 'behind', unknown>> | null;
  if (!v) return null;
  const { rounds, ahead, behind, edge, points, theirs, snipes, sniped } = v;
  // An older server said how many each won, with the ties left over.
  const results = v.contested === undefined && whole(rounds) && whole(ahead) && whole(behind)
    ? readResults({ contested: rounds, won: ahead, tied: rounds - ahead - behind })
    : readResults(v);
  // (Nor did one say how many of them were with nobody else.)
  const alone = v.alone === undefined ? { contested: 0, won: 0, tied: 0 } : readResults(v.alone ?? {});
  if (!results || !alone || !signedShare(edge) || !whole(points) || !whole(theirs) || !whole(snipes) || !whole(sniped)) return null;
  return { ...results, alone, edge, points, theirs, snipes, sniped };
}

/**
 * What an answer to "whose page is this?" comes to: theirs; `nobody` for nobody signed in to see it (401); `failed` for
 * no answer, or the server failing (5xx), so it is worth asking again; `none` for no such page, or no good answer.
 */
export function readPage(status: number, body: unknown): Page | 'nobody' | 'failed' | 'none' {
  if (status === 401) return 'nobody';
  if (status === 0 || status >= 500) return 'failed';
  const v = body as { name?: unknown; picture?: unknown; stats?: unknown; versus?: unknown } | null;
  if (status !== 200 || !v) return 'none';
  const stats = readStats(200, v.stats);
  const versus = v.versus === null ? null : readVersus(v.versus);
  if (!stats || (v.versus !== null && !versus) || (v.name !== null && typeof v.name !== 'string')) return 'none';
  return { name: typeof v.name === 'string' && v.name ? v.name : null, picture: ownPicture(v.picture), stats, versus };
}

/** The rounds a record is over, as chosen: which, and how far back. */
export type Over = { among: RecordAmong; span: RecordSpan };
/** Keep the last figures up, with the choice of rounds they came from, until the next answer or a failure. */
type Counted<T> = T & Over;
const record = store<{ of: string; stats: Counted<Stats> | null } | null>(null);

/** Your record, asked for afresh each time it comes up, the choice changes or a real game is written down or taken off. */
export function useStats({ among, span }: Over): Counted<Stats> | null {
  const who = signedIn(useAccount())?.id ?? null;
  const known = record.use();
  // (And afresh as a real game is written down or taken off: `realChanges`.)
  useAnswer(
    who && `${STATS_PATH}?among=${among}&span=${span}`,
    (status, body) => readStats(status, body),
    (stats) => who && record.set({ of: who, stats: stats && { ...stats, among, span } }),
    { again: `${who} ${realChanges.use()}` },
  );
  return known?.of === who ? known.stats : null;
}

type TheirPage = Counted<Page> | 'nobody' | 'failed' | 'none';

/** Someone's page as seen by whoever is signed in here. Undefined until known for these two, or while trying again. */
export function usePage(handle: string, { among, span }: Over): [page: TheirPage | undefined, again: () => void] {
  const who = signedIn(useAccount())?.id ?? null;
  const [page, setPage] = useState<{ of: string; who: string | null; page: TheirPage }>();
  const [tries, setTries] = useState(0);
  useAnswer(
    `${STATS_PATH}/${handle}?among=${among}&span=${span}`,
    (status, body) => readPage(status, body),
    (page) => setPage({ of: handle, who, page: typeof page === 'object' ? { ...page, among, span } : page }),
    { again: `${who} ${tries}` },
  );
  const again = (): void => {
    setPage(undefined);
    setTries((n) => n + 1);
  };
  return [page?.of === handle && page.who === who ? page.page : undefined, again];
}

/**
 * What an answer about who you follow and who follows you comes to: null for none to show (nobody signed in, no good
 * answer). Where a page is theirs alone, the follower hears how to undo it in place of a handle.
 */
export function readPeople(status: number, body: unknown): Person[] | null {
  if (status !== 200) return null;
  const read = (f: unknown): Person | null => {
    const v = f as { name?: unknown; handle?: unknown; picture?: unknown; unfollow?: unknown; table?: unknown; following?: unknown; bell?: unknown; follower?: unknown } | null;
    if (!v || (v.name !== null && typeof v.name !== 'string') || typeof v.following !== 'boolean' || typeof v.follower !== 'boolean') return null;
    const { following, follower } = v;
    const choice = following && typeof v.bell === 'boolean' ? { bell: v.bell } : {};
    const name = v.name || null;
    if (v.handle === null) {
      const unfollow = following && typeof v.unfollow === 'string' && /^[a-f0-9]{64}$/.test(v.unfollow) ? v.unfollow : null;
      return { name, handle: null, picture: null, table: null, following, follower, ...choice, ...(unfollow && { unfollow }) };
    }
    if (typeof v.handle !== 'string' || handleOf(v.handle) !== v.handle) return null;
    const table = typeof v.table === 'string' && isRoomCode(v.table) ? v.table : null; // (from a server before there were tables here: none)
    return { name, handle: v.handle, picture: ownPicture(v.picture), table, following, follower, ...choice };
  };
  return each(body, read);
}

/** A real game's player, as the server said them on a line of a list. */
function readListed(p: unknown): RealLine['players'][number] | null {
  const said = p as { name?: unknown; you?: unknown; handle?: unknown } | null;
  return said && text(said.name) && typeof said.you === 'boolean' && (said.handle === null || (text(said.handle) && handleOf(said.handle) === said.handle)) ? { name: said.name, you: said.you, handle: said.handle } : null;
}
/** And on its sheet. */
function readPlayer(p: unknown): RealPlayer | null {
  const listed = readListed(p);
  const { id, who } = (p ?? {}) as { id?: unknown; who?: unknown };
  return listed && text(id) && (who === null || text(who)) ? { id, who, ...listed } : null;
}

/** A real game, as the server said it: null for what is not one. */
export function readGame(g: unknown): RealGame | null {
  const v = g as Partial<Record<keyof RealGame, unknown>> | null;
  const players = each(v?.players, readPlayer);
  const rounds = players && each(v!.rounds, (r) => (Array.isArray(r) && r.length === players.length && r.every((n) => n === null || whole(n)) ? (r as (number | null)[]) : null));
  const yours = v?.yours as { draft?: unknown; rev?: unknown } | null | undefined;
  if (!v || !players || !rounds || !text(v.id) || !whole(v.at) || typeof v.finished !== 'boolean' || yours === undefined || (yours && (!text(yours.draft) || !text(yours.rev)))) return null;
  return { id: v.id, at: v.at, yours: yours && { draft: yours.draft as string, rev: yours.rev as string }, finished: v.finished, players, rounds };
}

/** What an answer about your real games comes to: null for none to show (nobody signed in, no good answer). */
export const readReal = (status: number, body: unknown): RealLine[] | null =>
  status !== 200
    ? null
    : each(body, (g) => {
        const v = g as Partial<Record<keyof RealLine, unknown>> | null;
        const players = each(v?.players, readListed);
        return v && players && text(v.id) && whole(v.at) && typeof v.finished === 'boolean' && (v.total === null || whole(v.total)) ? { id: v.id, at: v.at, finished: v.finished, players, total: v.total } : null;
      });

/** Your real games as last heard: the first of them, as many as have been asked for, and whether those are `all`; and who you are. */
interface Reals {
  of: string;
  games: RealLine[];
  all: boolean;
}
const real = store<Reals | null>(null);
/** How many times a real game has been finished, edited or taken off here: your record of them is asked for afresh at each. */
const realChanges = store(0);
/** How often they have been asked for: only the last asking is heard. */
let realAsks = 0;

/** Asks for the first of `who`'s real games afresh, until there are more than `past` of them or no more: list by list, each those after the last of the one before. */
async function askReal(who: string, past = 0): Promise<void> {
  const n = ++realAsks;
  const games: RealLine[] = [];
  for (let all = false; !all && games.length <= past; ) {
    const last = games.at(-1);
    const { status, body } = await askJson(last ? `${REAL_PATH}?${new URLSearchParams({ at: String(last.at), id: last.id })}` : REAL_PATH, { as: who });
    const got = readReal(status, body);
    if (!got || n !== realAsks || signedIn(signed.get())?.id !== who) return;
    games.push(...got);
    all = got.length < REAL_LISTED;
    if (all || games.length > past) real.set({ of: who, games, all });
  }
}
/** As many of them afresh as are listed. */
const againReal = (who: string): Promise<void> => askReal(who, Math.max(0, (real.get()?.of === who ? real.get()!.games.length : 0) - 1));

/**
 * The real games you wrote down or are in, your unfinished one first, then the latest: as many as have been asked for
 * (`more`, for as many again as are listed at once), asked for afresh each time something that shows them comes up. Null until they are known.
 */
export function useReal(): (Pick<Reals, 'games' | 'all'> & { more: () => Promise<void> }) | null {
  const who = signedIn(useAccount())?.id ?? null;
  const known = real.use();
  useEffect(() => void (who && againReal(who)), [who]);
  return who && known?.of === who ? { games: known.games, all: known.all, more: () => askReal(who, known.games.length) } : null;
}

/** The real game `by` is writing, as it is kept: null for none, undefined for no answer. */
export async function realWriting(by: string): Promise<RealGame | null | undefined> {
  const { status, body } = await askJson(REAL_WRITING_PATH, { as: by });
  const game = status === 200 ? (body as { game?: unknown } | null)?.game : undefined; // (an answer cut short is none)
  return game === null ? null : (readGame(game) ?? undefined);
}

/** Each real game as it was last heard of, however it was (asked for, or answered to a change of it), by whose window heard and its id: 'none' for none of theirs. */
const heardGames = store<Record<string, RealGame | 'none'>>({});
const heardGame = (of: string, id: string, game: RealGame | 'none'): void => heardGames.set({ ...heardGames.get(), [`${of} ${id}`]: game });

/** The real game `id`, yours or one you are in, afresh as one is changed here: 'none' for none of those, null until known. */
export function useRealGame(id: string): RealGame | 'none' | null {
  const who = signedIn(useAccount())?.id ?? null;
  const heard = heardGames.use();
  useAnswer(
    who && `${REAL_PATH}/${encodeURIComponent(id)}`,
    (status, body) => (status === 404 ? 'none' : status === 200 ? readGame(body) : null),
    (g) => g && who && heardGame(who, id, g),
    { again: realChanges.use(), as: who },
  );
  return heard[`${who} ${id}`] ?? null;
}

/**
 * A change to the real games of `by`, whose window this is, asked of the server (which does nothing for anyone else):
 * what it answered (status 0 for nothing); once taken, and `counts`, or if one was changed elsewhere, your games and your
 * record of them asked for afresh.
 */
async function changeReal(path: string, method: 'POST' | 'DELETE', by: string, body?: object, counts = true): Promise<Answer> {
  const answer = await askJson(path, { method, body, as: by });
  const game = readGame((answer.body as { game?: unknown } | null)?.game);
  if (game) heardGame(by, game.id, game);
  if ((answer.status === 200 && counts) || answer.status === 409) {
    await againReal(by);
    realChanges.set(realChanges.get() + 1);
  }
  return answer;
}

/** What an answer to a sheet sent comes to. */
export function readSaid(status: number, body: unknown): Said {
  const said = body as { game?: unknown; off?: unknown; full?: unknown } | null;
  if (status === 200 || status === 409) {
    const game = readGame(said?.game);
    return game ? (status === 200 ? { game } : { stale: game }) : status === 409 && said?.game === null ? { stale: null } : null;
  }
  if (status === 0 || status === 401 || status === 429 || status >= 500) return null; // (401: it waits for its writer)
  const off = status === 400 && said?.off && typeof said.off === 'object' ? Object.entries(said.off).filter((o): o is [string, string] => text(o[1])) : [];
  if (off.length) return { off: Object.fromEntries(off) };
  return status === 400 && said?.full === true ? 'full' : 'no';
}

/** Sends the sheet of a real game of `by`'s as it is now written, to be kept (server/real.ts). */
export async function saveReal(by: string, game: RealGameSent): Promise<Said> {
  const { status, body } = await changeReal(REAL_PATH, 'POST', by, game, game.finished);
  const said = readSaid(status, body);
  if (said && typeof said === 'object' && 'off' in said) knownAsks.set(knownAsks.get() + 1);
  return said;
}

/** The saver of the real game `of` is writing. */
export const writer = (of: string): Saver => writingSaver(of, { post: (sheet) => saveReal(of, sheet), read: () => realWriting(of) });

/** Who can be put in a real game, as last heard, and whose window heard. */
const known = store<{ of: string; list: RealPerson[] } | null>(null);
/** How many times someone was found not to be one of them: they are asked for afresh at each. */
const knownAsks = store(0);

/** What an answer to who can be put in one comes to: null for no good one. */
export const readKnown = (status: number, body: unknown): RealPerson[] | null =>
  status !== 200
    ? null
    : each(body, (p) => {
        const listed = readListed(p);
        const { who } = (p ?? {}) as { who?: unknown };
        return listed && listed.handle !== null && text(who) ? { who, name: listed.name, handle: listed.handle, you: listed.you } : null;
      });

/** Who you can put in a real game, you first, afresh each time something that offers them comes up: none until they are known. */
export function useKnown(): RealPerson[] {
  const who = signedIn(useAccount())?.id ?? null;
  const heard = known.use();
  useAnswer(who && REAL_PEOPLE_PATH, readKnown, (list) => list && who && known.set({ of: who, list }), { again: knownAsks.use(), as: who });
  return heard?.of === who ? heard.list : NOBODY;
}
const NOBODY: RealPerson[] = [];

/** The same as they are now: null until the server has said since this came up, and said again every so often, for as long as it is. */
export function useKnownNow(by: string): RealPerson[] | null {
  const [now, setNow] = useState<RealPerson[] | null>(null);
  useAnswer(REAL_PEOPLE_PATH, readKnown, (list) => list && setNow(list), { every: KNOWN_MS, as: by });
  return now;
}
const KNOWN_MS = 5000;

/** The finished real games `by` wrote down that have a guest of this name in them, and not `who`, each at its revision: none, for no answer. */
export async function guestGames(by: string, name: string, who: string): Promise<Record<string, string>> {
  const { status, body } = await askJson(`${REAL_GUESTS_PATH}?${new URLSearchParams({ name, who })}`, { as: by });
  const games = status === 200 && (body as { games?: unknown } | null)?.games;
  return games && typeof games === 'object' ? Object.fromEntries(Object.entries(games).filter((g): g is [string, string] => text(g[1]))) : {};
}

/** Makes the guest of this name `who` in those `games` (`guestGames`), where they are as they were: whether it was heard. (`guestGames` again says which were not.) */
export const linkGuests = async (by: string, name: string, who: string, games: Record<string, string>): Promise<boolean> => (await changeReal(REAL_GUESTS_PATH, 'POST', by, { name, who, games })).status === 200;

/** Deletes a real game `by` wrote down, as it was at this revision: whether it is gone. (Another by now, it is not, and `useRealGame` has it.) */
export async function deleteReal(by: string, id: string, rev: string): Promise<boolean> {
  const { status } = await changeReal(`${REAL_PATH}/${encodeURIComponent(id)}`, 'DELETE', by, { rev });
  return status === 200 || status === 404;
}
/** Takes `by` off a real game someone else wrote down: whether they are off it. */
export async function leaveReal(by: string, id: string): Promise<boolean> {
  const { status } = await changeReal(`${REAL_PATH}/${encodeURIComponent(id)}/me`, 'DELETE', by);
  return status === 200 || status === 404;
}

/** Who you follow and who follows you as last heard, and who you are. */
const people = store<{ of: string; list: Person[] } | null>(null);
/** How long a follow waits for its answer, and the next for it. Longer than a question: it may have been taken all the same, so then the list is asked for again. */
const FOLLOW_MS = 15_000;
// Every answer is the whole list. Ask in order so a read cannot undo a change, nor one change undo another.
// Everyone wanting the same list at once shares the last ask.
let lastPeople: { reading: string | null; answer: Promise<boolean> } | null = null;

function askPeople(who: string, change?: { handle: string; method: 'PUT' | 'DELETE'; body?: { bell: boolean } }): Promise<boolean> {
  if (!change && lastPeople?.reading === who) return lastPeople.answer;
  const before = lastPeople?.answer;
  const ask = async (): Promise<boolean> => {
    await before;
    if (signedIn(signed.get())?.id !== who) return false;
    const path = change ? `${PEOPLE_PATH}/${change.handle}` : PEOPLE_PATH;
    const { status, body } = await askJson(path, change ? { method: change.method, body: change.body, as: who, patience: FOLLOW_MS } : { as: who });
    const list = readPeople(status, body);
    if (!list) {
      if (change && (!status || status === 200)) void askPeople(who); // (no answer, or one that does not read: it may have been taken all the same)
      return false;
    }
    if (change) changedHere(); // another tab may have the same bell up at the table
    if (signedIn(signed.get())?.id === who) people.set({ of: who, list });
    return true;
  };
  const answer = ask().finally(() => {
    if (lastPeople?.answer === answer) lastPeople = null;
  });
  lastPeople = { reading: change ? null : who, answer };
  return answer;
}

export function follow(handle: string, on: boolean): Promise<boolean> {
  const who = signedIn(signed.get())?.id;
  return who ? askPeople(who, { handle, method: on ? 'PUT' : 'DELETE' }) : Promise.resolve(false);
}

/** A bulk change and an individual tap share the follow queue. Show the last pending choice for each bell until
 * the updated list arrives. A muted list followed by one tap can thus be set up without waiting between presses. */
type BellChange = { who: string; handle: string | null; bell: boolean };
const pendingBells = store<BellChange[]>([]);

export function useBell(handle: string, saved = true): boolean | undefined {
  const you = signedIn(useAccount());
  const pending = pendingBells.use();
  if (!you?.bells) return undefined;
  return pending.findLast((p) => p.who === you.id && (p.handle === null || p.handle === handle))?.bell ?? saved;
}

/** A null handle addresses all current follows. The value itself is always on or off. */
export function setBell(handle: string | null, bell: boolean): Promise<boolean> {
  const who = signedIn(signed.get())?.id;
  if (!who) return Promise.resolve(false);
  const change = { who, handle, bell };
  pendingBells.set([...pendingBells.get(), change]);
  const target = handle === null ? 'all/bells' : `${handle}/bell`;
  return askPeople(who, { handle: target, method: 'PUT', body: { bell } }).finally(() => {
    pendingBells.set(pendingBells.get().filter((p) => p !== change));
  });
}

/** Only the two lists themselves ask for your record against each person. Older servers send it with the list. */
export function useComparisons(): Map<string, Results> | null {
  const who = signedIn(useAccount())?.id ?? null;
  const [known, setKnown] = useState<{ of: string; results: Map<string, Results> | null }>();
  useAnswer(who && `${PEOPLE_PATH}?versus`, (status, body) => {
    if (status !== 200 || !Array.isArray(body)) return null;
    const results = new Map<string, Results>();
    for (const row of body) {
      if (!row || typeof row.handle !== 'string' || handleOf(row.handle) !== row.handle) continue;
      const result = readResults(row) ?? readVersus(row.versus);
      if (result) results.set(row.handle, result);
    }
    return results;
  }, (results) => who && setKnown({ of: who, results }), { again: who });
  return known?.of === who ? known.results : null;
}

/**
 * Who whoever is signed in follows and who follows them, asked for afresh each time something that shows them comes
 * up (what was last heard staying up meanwhile): null until it is known, and if there is none to know.
 */
export function usePeople(): Person[] | null {
  const you = signedIn(useAccount());
  const known = people.use();
  // A profile refresh also picks up a follow or bell changed in another window.
  useEffect(() => void (you && askPeople(you.id)), [you]);
  return known && known.of === you?.id ? known.list : null;
}

const text = (v: unknown): v is string => typeof v === 'string';

/** How much was played, as the server says it: null for an answer that is not that. */
function readPlayed(body: unknown): Played | null {
  const v = body as Partial<Record<keyof Played, unknown>> | null;
  if (!v) return null;
  const { games, rounds, players, guests, bots } = v;
  return whole(games) && whole(rounds) && whole(players) && whole(guests) && whole(bots) ? { games, rounds, players, guests, bots } : null;
}

/** What an answer to "how much is the game played?" comes to: null for none to show (not an admin, nothing kept, no good answer). */
export function readUsage(status: number, body: unknown): Usage | null {
  const v = body as Partial<Record<keyof Usage, unknown>> | null;
  if (status !== 200 || !v) return null;
  const total = v.total === undefined ? undefined : readPlayed(v.total);
  const days = each(v.days, (d) => {
    const played = readPlayed(d);
    const day = (d as { day?: unknown } | null)?.day;
    return played && text(day) ? { ...played, day } : null;
  });
  const games = each(v.games, (g): Usage['games'][number] | null => {
    const { game, at, code, rounds, ms, players } = (g ?? {}) as Partial<Record<keyof Usage['games'][number], unknown>>;
    const who = each(players, (p): Usage['games'][number]['players'][number] | null => {
      const { name, as } = (p ?? {}) as { name?: unknown; as?: unknown };
      return text(name) && (as === 'account' || as === 'guest' || as === 'bot') ? { name, as } : null;
    });
    return text(game) && whole(at) && text(code) && whole(rounds) && whole(ms) && who ? { game, at, code, rounds, ms, players: who } : null;
  });
  if (total === null || !days || typeof v.earlier !== 'boolean' || !games) return null;
  return { ...(total && { total }), days, earlier: v.earlier, games };
}

/** How a round ended, as the server says it: null for an answer that is not that. */
function readEnd(body: unknown): RoundEnd | null {
  const v = (body ?? {}) as { by?: unknown; seat?: unknown; out?: unknown; voters?: unknown };
  if (v.by === 'jam') return { by: 'jam' };
  if (v.by === 'vote') return whole(v.voters) ? { by: 'vote', voters: v.voters } : null;
  const out = each(v.out, (seat) => (whole(seat) ? seat : null));
  return v.by === 'nertz' && whole(v.seat) && out ? { by: 'nertz', seat: v.seat, out } : null;
}

/** A round as it was scored, as the server says it (its lines without their cards' looks, which a sheet of rounds long over has none of): null for an answer that is not that. */
function readRound(body: unknown): RoundResult | null {
  const v = (body ?? {}) as Partial<Record<keyof RoundResult, unknown>>;
  const end = readEnd(v.end);
  const scores = each(v.scores, (line): RoundLine | null => {
    const { seat, id, name, played, nertzLeft, delta, total, rounds, calls } = (line ?? {}) as Partial<Record<keyof RoundLine, unknown>>;
    return whole(seat) && whole(id) && text(name) && whole(played) && whole(nertzLeft) && whole(delta) && whole(total) && whole(rounds) && whole(calls) ? { seat, id, name, played, nertzLeft, delta, total, rounds, calls } : null;
  });
  const snipes =
    v.snipes === undefined
      ? undefined
      : each(v.snipes, (snipe) => {
          const { by, of, n } = (snipe ?? {}) as { by?: unknown; of?: unknown; n?: unknown };
          return whole(by) && whole(of) && whole(n) ? { by, of, n } : null;
        });
  if (!whole(v.round) || !whole(v.ms) || (v.at !== undefined && !whole(v.at)) || !end || !scores || snipes === null) return null;
  return { round: v.round, ms: v.ms, ...(v.at !== undefined && { at: v.at }), end, scores, ...(snipes && { snipes }) };
}

/** What an answer to "what was that sitting's score sheet?" comes to: its rounds; null for none to show (no such sitting, no good answer). */
export function readSitting(status: number, body: unknown): RoundResult[] | null {
  const rounds = status === 200 ? each(body, readRound) : null;
  return rounds?.length ? rounds : null;
}

/**
 * How much the game is played, for an admin (`GET /usage`), its days as dates here, the window of them `back`
 * windows before the latest, over the sittings `among` picks: asked for each time something that shows it comes up, or
 * changes which (what was last heard staying up meanwhile, with the window it is of). The figures all told are asked
 * for only with another `among`: stepping through the days does not change them. Undefined until it is known; null for
 * no good answer.
 */
export function useUsage(among: Among, back: number): (Usage & { total: Played; back: number }) | null | undefined {
  const [usage, setUsage] = useState<(Usage & { total: Played; back: number }) | null>();
  const totals = useRef<{ among: Among; total: Played }>(undefined);
  useEffect(() => {
    let stale = false;
    const had = totals.current?.among === among ? totals.current.total : undefined;
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    void askJson(`${USAGE_PATH}?zone=${encodeURIComponent(zone)}&among=${among}&back=${back}${had ? '' : '&total'}`).then(({ status, body }) => {
      const u = readUsage(status, body);
      const total = u?.total ?? had;
      if (u?.total) totals.current = { among, total: u.total };
      if (!stale) setUsage(u && total ? { ...u, total, back } : null);
    });
    return () => void (stale = true);
  }, [among, back]);
  return usage;
}

/** The score sheet of a sitting `useUsage` listed among those `among` picks (`GET /usage/<game>`), for an admin: undefined until it is known; null for no good answer. */
export function useSitting(game: string, among: Among): RoundResult[] | null | undefined {
  const [sheet, setSheet] = useState<{ of: string; rounds: RoundResult[] | null }>();
  useAnswer(`${USAGE_PATH}/${encodeURIComponent(game)}?among=${among}`, (status, body) => readSitting(status, body), (rounds) => setSheet({ of: game, rounds }));
  return sheet?.of === game ? sheet.rounds : undefined;
}
