// Who is signed in on this browser, and who they are at the table, as the server says (server/profile.ts). Signing in
// is with Google or with a code sent to one's email; the server keeps the session in a cookie, so this file holds
// nothing of its own (but `WHOSE_KEY`): it asks. The same for their record (`/stats`), someone's page (`/stats/<handle>`), who they follow
// and who follows them (`/profile/people`), the real games they wrote down or are in (`/real`), and for an admin how
// much the game is played (`/usage`).
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { askJson, each, useAnswer, whole, type Answer } from './ask';
import { forgetSheets, leftBy, writingSaver } from './realKeep';
import type { Said, Saver } from './realSheet';
import { addressIn, cameIn, here, leaveFor, leavePage, moved } from './address';
import { reach, subscribe as onNet } from './net';
import { deckStyleOf, DEFAULT_PREFS, getPrefs, onStyleChosen, sameStyle, takeStyle } from './prefs';
import { heard, owesSignOut, remembered, signedOut } from './record';
import { forgetPush, settlePush } from './push';
import { store } from './store';
import { AUTH_PATH, PEOPLE_PATH, PICTURE_PATH, PICTURES_PATH, PROFILE_PATH, REAL_GUESTS_PATH, REAL_PATH, REAL_PEOPLE_PATH, REAL_WRITING_PATH, STATS_PATH, USAGE_PATH } from '../shared/paths';
import { handleOf, isRoomCode, parseDeckStyle, type DeckStyle } from '../shared/protocol';
import { BEACONS, REAL_LISTED, type Account, type Among, type Beacon, type Crop, type Page, type Person, type Played, type RealGame, type RealGameSent, type RealPerson, type RealLine, type RealPlayer, type RecordAmong, type RoundEnd, type RoundLine, type RoundResult, type Stats, type Usage, type Versus, type Way } from '../shared/types';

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
const set = (next: Signed): void => {
  const you = signedIn(next);
  heard(you ?? (waysIn(next) ? null : undefined)); // (rounds played offline go to whoever this is: client/record.ts)
  if (you) cameIn(you.handle); // (signed in from the way in: it is your page)
  signed.set(next);
  // (A real game written here that the server has not heard: its sheet, if that is up, sends it itself.)
  const at = typeof location === 'undefined' ? null : addressIn(location.pathname);
  if (you && leftBy(you.id) && !(at?.list === 'real' && !at.game)) void writer(you.id).refresh();
};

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
    const ways = (Array.isArray(said) ? said : []).filter((w): w is Way => w === 'google' || w === 'email');
    return ways.length ? { ways } : 'off';
  }
  const v = body as { id?: unknown; name?: unknown; image?: unknown; picture?: unknown; handle?: unknown; private?: unknown; deckStyle?: unknown; admin?: unknown; beacon?: unknown } | null;
  if (status !== 200 || !v || typeof v.id !== 'string' || typeof v.handle !== 'string') return 'off';
  const deckStyle = parseDeckStyle(v.deckStyle);
  return { id: v.id, name: typeof v.name === 'string' && v.name ? v.name : null, picture: ownPicture(v.picture), handle: v.handle, private: v.private === true, ...(deckStyle && { deckStyle }), ...(v.admin === true && { admin: true as const }), beacon: BEACONS.find((b) => b === v.beacon) ?? 'off' };
}

const OWN_PICTURE = new RegExp(`^${PICTURES_PATH}/[0-9a-f]{16}\\.webp$`);
/** A picture's address, if it is one of ours (server/pictures.ts): nothing else is shown as anyone's picture. */
const ownPicture = (v: unknown): string | null => (typeof v === 'string' && OWN_PICTURE.test(v) ? v : null);

/** How long after a `/profile` that got no answer it is asked again: soon at first, then every 30s until one comes. */
const AGAIN_MS = [1000, 2000, 5000, 30_000];
/** The next try, while the last ask got no answer (one at a time: any ask puts it off), and how many in a row got none. */
let again: ReturnType<typeof setTimeout> | undefined;
let unanswered = 0;
/** How often it has been asked: only the last answer is heard (one from before a sign-in must not undo it). */
let asks = 0;
/** How many times a deck style has been saved to the account (`saveStyle`): an answer asked for before one may have that from before it. */
let saves = 0;

/** Who is signed in, asked of the server; with no answer, what was known stays as it was and it is asked again. */
async function ask(): Promise<void> {
  const n = ++asks;
  const before = saves;
  clearTimeout(again);
  again = undefined;
  if (!reach().server) return set('off'); // no server to ask: nobody is signed in, and there is no signing in
  const { status, body } = await askJson(PROFILE_PATH);
  if (n !== asks || !reach().server) return; // (asked again meanwhile, or offline, which asks again itself)
  if (before !== saves) return ask();
  const said = read(status, body);
  const you = signedIn(said);
  if (you && owesSignOut(you.id)) {
    // Signed out here while offline (client/record.ts): until the server takes the sign-out, nobody is known to be
    // signed in here, and it is tried again as a `/profile` with no answer is.
    const res = await post('/sign-out', {}).catch(() => null);
    if (n !== asks || !reach().server) return;
    if (res?.ok) {
      signedOut();
      return ask();
    }
    set('unknown');
  } else if (said !== 'unknown') {
    if (you || waysIn(said)) signedOut(); // (nobody signed in, or someone else: no sign-out is owed; with no accounts kept, it waits for them)
    unanswered = 0;
    set(said);
    if (you || waysIn(said)) void settlePush(you?.id ?? null).catch(() => {});
    return settleStyle(said);
  }
  again = setTimeout(() => void ask(), AGAIN_MS[Math.min(unanswered++, AGAIN_MS.length - 1)]);
}

// Back in front, or the network back, while the server has not answered: asked now, not at the next try.
if (typeof window !== 'undefined') {
  const inFront = (): void => void (again !== undefined && document.visibilityState !== 'hidden' && ask());
  window.addEventListener('focus', inFront);
  window.addEventListener('online', inFront);
  document.addEventListener('visibilitychange', inFront);
}

/**
 * The status of an answer to any of the accounts calls but `/profile`'s own asking, heard: a 401 while someone is signed
 * in here is the signing in ended (signed out in another window, or the cookie run out), so who is signed in is asked
 * again, and this window learns it: once, for any number of 401s heard together.
 */
function lapsed(status: number): number {
  if (status === 401 && signedIn(signed.get()) && !reasking) reasking = ask().finally(() => (reasking = null));
  return status;
}
let reasking: Promise<void> | null = null;

let asked = false;
/** The first to want to know sets the asking off. */
const subscribe = (l: () => void): (() => void) => {
  const off = signed.subscribe(l);
  if (!asked) {
    asked = true;
    void ask();
  }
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

/** Signs in with the code sent to `email`. */
export async function enterCode(email: string, otp: string): Promise<Entered> {
  const res = await post('/sign-in/email-otp', { email, otp }).catch(() => null);
  if (res?.ok) {
    await ask();
    return 'in';
  }
  if (!res) return 'failed';
  const code = ((await res.json().catch(() => null)) as { code?: unknown } | null)?.code;
  return res.status === 429 ? 'busy' : res.status === 403 || code === 'OTP_EXPIRED' ? 'spent' : res.status === 400 ? 'wrong' : 'failed';
}

/** Off your own page, if it is up: signed out, it is nobody's you can see. */
function leaveYourPage(): void {
  const you = signedIn(signed.get());
  if (you) leavePage(you.handle);
}

export async function signOut(): Promise<void> {
  await forgetPush().catch(() => {});
  await post('/sign-out', {}).catch(() => null);
  leaveYourPage();
  await ask();
}

/** Asks the server to change what is said of your profile: with an `id`, only if that is who is signed in (else a 401). Null for no answer. */
const put = (fields: { name?: string; handle?: string; private?: boolean; beacon?: Beacon; deckStyle?: DeckStyle; id?: string }): Promise<Response | null> =>
  fetch(PROFILE_PATH, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields) }).catch(() => null);

/** Some of your profile changed: whether it was taken (and the address following your page, if that moved); else, the server's no (0 for none). */
async function change(fields: { name?: string; handle?: string; private?: boolean; beacon?: Beacon }): Promise<true | number> {
  const res = await put(fields);
  if (!res?.ok) return lapsed(res?.status ?? 0);
  const was = signedIn(signed.get())?.handle;
  const next = read(res.status, await res.json().catch(() => null));
  if (typeof next !== 'object') return 0;
  asks++; // (an answer still on its way to who is signed in may be from before this)
  set(next);
  const now = signedIn(next)?.handle;
  if (was && now && now !== was) moved(was, now);
  return true;
}

/** A new name to go by (cleaned by the server): whether it was taken. */
export const rename = async (name: string): Promise<boolean> => (await change({ name })) === true;

/** What came of claiming a handle: yours now; someone else's, or the site's; or not, for no answer, or any other no. */
export type Claimed = 'yours' | 'taken' | 'failed';

/** What the server's answer to a claim comes to (`change`'s: taken, or its no, 0 for none). */
export const claimedBy = (answer: true | number): Claimed => (answer === true ? 'yours' : answer === 409 ? 'taken' : 'failed');

/** Your page moved to `handle` (in any case: the server keeps it in lower). */
export const rehandle = async (handle: string): Promise<Claimed> => claimedBy(await change({ handle }));

/** Your page made yours alone, or anyone's signed in again: whether it was taken. */
export const setPrivate = async (on: boolean): Promise<boolean> => (await change({ private: on })) === true;

/** Who your Beacon pings when you sit down at a public table: whether it was taken. */
export const setBeacon = async (beacon: Beacon): Promise<boolean> => (await change({ beacon })) === true;

// Your deck style (with which side your nertz pile is on) is kept with your account, so that it is yours wherever you sign in. The screen goes by this browser's
// (client/prefs.ts); here it is taken from the account when the server says who is signed in, and saved to it as you
// change it.

/**
 * Whose this browser's deck style is (an account's id, or '' for whoever the server will say is signed in), and whether
 * that account has it yet. Until it has (however long the server could not be reached, and through a reload), what it has
 * does not undo it. Null for nobody's: chosen by a guest, or before any was kept with an account.
 */
interface Whose {
  of: string;
  saved: boolean;
}
const WHOSE_KEY = 'nertz.deckStyle';
function whose(): Whose | null {
  try {
    const v = JSON.parse(localStorage.getItem(WHOSE_KEY) ?? 'null') as Partial<Record<keyof Whose, unknown>> | null;
    return typeof v?.of === 'string' ? { of: v.of, saved: v.saved === true } : null;
  } catch {
    return null;
  }
}
function setWhose(next: Whose | null): void {
  try {
    if (next) localStorage.setItem(WHOSE_KEY, JSON.stringify(next));
    else localStorage.removeItem(WHOSE_KEY);
  } catch {
    // no storage: it is saved now or not at all
  }
}

/** Whether this browser's deck style is still to be saved to account `id`: never one someone else chose. (With no storage, whose it is is not known: it is.) */
const due = (id: string): boolean => {
  const w = whose();
  return !w || (!w.saved && (w.of === id || w.of === ''));
};

let saving = false;
/**
 * This browser's deck style saved to the account signed in, while it is `due` there: one save at a time, then again if it
 * was changed meanwhile, so that the last chosen is the last saved. With no answer, who is signed in is asked again in a
 * while, which saves it (`settleStyle`). The answer is not heard as who is signed in: they may have signed out since.
 */
async function saveStyle(): Promise<void> {
  if (saving) return;
  saving = true;
  for (let you = signedIn(signed.get()); you && due(you.id); you = signedIn(signed.get())) {
    const deckStyle = deckStyleOf(getPrefs());
    const res = await put({ deckStyle, id: you.id });
    if (!res?.ok) {
      if (read(lapsed(res?.status ?? 0), null) === 'unknown') again ??= setTimeout(() => void ask(), AGAIN_MS.at(-1));
      break;
    }
    saves++;
    if (!due(you.id) || !sameStyle(deckStyle, deckStyleOf(getPrefs()))) continue;
    setWhose({ of: you.id, saved: true });
    break;
  }
  saving = false;
}

/**
 * The server has said who is signed in: their account's deck style is taken as this browser's. But if one chosen here is
 * still to be saved to it, that is; and if it has none, it is given this browser's, unless that is the default, or
 * someone else's.
 */
function settleStyle(said: Signed): void {
  const had = whose();
  const you = signedIn(said);
  if (!you) return void (waysIn(said) && had?.of === '' && setWhose(null)); // (it was a guest who chose it)
  const owed = had && due(you.id);
  if (!owed && you.deckStyle) {
    takeStyle(you.deckStyle);
    return setWhose({ of: you.id, saved: true });
  }
  if (!owed && (had || sameStyle(deckStyleOf(getPrefs()), deckStyleOf(DEFAULT_PREFS)))) return;
  setWhose({ of: you.id, saved: false });
  void saveStyle();
}

onStyleChosen(() => {
  const now = signed.get();
  setWhose(waysIn(now) ? null : { of: signedIn(now)?.id ?? remembered()?.id ?? '', saved: false });
  void saveStyle();
});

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
 * you have, which the server cuts. Or yours taken down, for null. Whether it went, or `unread` for a file that could not be read as a picture.
 */
export async function repicture(picture: Blob | string, crop: Crop): Promise<boolean | 'unread'>;
export async function repicture(picture: null): Promise<boolean>;
export async function repicture(picture: Blob | string | null, crop?: Crop): Promise<boolean | 'unread'> {
  const body = picture instanceof Blob ? await shrunk(picture).catch(() => null) : undefined;
  if (body === null) return 'unread';
  const square = crop && `crop=${crop.x},${crop.y},${crop.side}`;
  const at = typeof picture === 'string' ? `${originalOf(picture)}&${square}` : square ? `${PICTURE_PATH}?${square}` : PICTURE_PATH;
  const res = await fetch(at, { method: picture ? 'PUT' : 'DELETE', credentials: 'same-origin', ...(body && { headers: { 'content-type': body.type }, body }) }).catch(() => null);
  if (!res?.ok) {
    lapsed(res?.status ?? 0);
    if (res?.status === 409) void ask(); // (changed in another window: here is the one you have)
    return false;
  }
  const next = read(res.status, await res.json().catch(() => null));
  if (typeof next === 'object') set(next);
  return typeof next === 'object';
}

/** The account gone for good, and with it the signing in: whether it went. */
export async function deleteAccount(): Promise<boolean> {
  const you = signedIn(signed.get());
  const res = await fetch(PROFILE_PATH, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
  if (you && res?.ok) forgetSheets(you.id);
  if (res?.ok) leaveYourPage();
  await ask();
  return !!res?.ok;
}

/** What an answer to "what is my record?" comes to: null for none to show (nobody signed in, nothing kept, no good answer). */
export function readStats(status: number, body: unknown): Stats | null {
  const v = body as Partial<Record<keyof Stats, unknown>> | null;
  const most = (n: unknown): n is number | null => n === null || whole(n);
  const share = (n: unknown): n is number | null => n === null || (typeof n === 'number' && n >= 0 && n <= 1);
  if (status !== 200 || !v) return null;
  const { rounds, won, nertz, points, bestPoints, cards, bestCards, nertzLeft, ahead, snipes, sniped } = v;
  if (!whole(rounds) || !whole(won) || !whole(nertz) || !whole(points) || !most(bestPoints) || !whole(cards) || !most(bestCards) || !whole(nertzLeft) || !share(ahead) || !whole(snipes) || !whole(sniped)) return null;
  return { rounds, won, nertz, points, bestPoints, cards, bestCards, nertzLeft, ahead, snipes, sniped };
}

/** How you have done against someone, as the server says it: null for an answer that is not that. */
function readVersus(body: unknown): Versus | null {
  const v = body as Partial<Record<keyof Versus, unknown>> | null;
  if (!v) return null;
  const { rounds, ahead, behind, edge, points, theirs, snipes, sniped } = v;
  const signedShare = (n: unknown): n is number => typeof n === 'number' && n >= -1 && n <= 1;
  if (!whole(rounds) || !whole(ahead) || !whole(behind) || !signedShare(edge) || !whole(points) || !whole(theirs) || !whole(snipes) || !whole(sniped)) return null;
  return { rounds, ahead, behind, edge, points, theirs, snipes, sniped };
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

/** The record last heard, and whose it is: shown at once when it is wanted again, while it is asked for afresh. */
const record = store<{ of: string; stats: Stats | null } | null>(null);

/**
 * The record of whoever is signed in, over the rounds `among` says, asked for afresh each time something that shows it
 * comes up or asks for other rounds (the figures last heard staying up meanwhile): null until it is known, and if there is none.
 */
export function useStats(among: RecordAmong = 'all'): Stats | null {
  const who = signedIn(useAccount())?.id ?? null;
  const known = record.use();
  // (And afresh as a real game is written down or taken off: `realChanges`.)
  useAnswer(who && `${STATS_PATH}?among=${among}`, (status, body) => readStats(lapsed(status), body), (stats) => who && record.set({ of: who, stats }), { again: `${who} ${realChanges.use()}` });
  return known?.of === who ? known.stats : null;
}

/**
 * The page of whoever `handle` is, over the rounds `among` says, as whoever is signed in here sees it: asked for afresh
 * as either changes, or someone else signs in (what was last heard staying up meanwhile), and when `again` is called
 * (undefined meanwhile). Undefined until it is known.
 */
export function usePage(handle: string, among: RecordAmong): [page: Page | 'nobody' | 'failed' | 'none' | undefined, again: () => void] {
  const who = signedIn(useAccount())?.id ?? null;
  const [page, setPage] = useState<{ of: string; page: Page | 'nobody' | 'failed' | 'none' }>();
  const [tries, setTries] = useState(0);
  useAnswer(`${STATS_PATH}/${handle}?among=${among}`, (status, body) => readPage(lapsed(status), body), (page) => setPage({ of: handle, page }), { again: `${who} ${tries}` });
  const again = (): void => {
    setPage(undefined);
    setTries((n) => n + 1);
  };
  return [page?.of === handle ? page.page : undefined, again];
}

/**
 * What an answer about who you follow and who follows you comes to: null for none to show (nobody signed in, no good
 * answer). Where a page is theirs alone, nothing but their name is heard (and which way the following goes).
 */
export function readPeople(status: number, body: unknown): Person[] | null {
  if (status !== 200) return null;
  const read = (f: unknown): Person | null => {
    const v = f as { name?: unknown; handle?: unknown; picture?: unknown; versus?: unknown; table?: unknown; following?: unknown; follower?: unknown } | null;
    if (!v || (v.name !== null && typeof v.name !== 'string') || typeof v.following !== 'boolean' || typeof v.follower !== 'boolean') return null;
    const { following, follower } = v;
    const name = v.name || null;
    if (v.handle === null) return { name, handle: null, picture: null, versus: null, table: null, following, follower };
    if (typeof v.handle !== 'string' || handleOf(v.handle) !== v.handle) return null;
    const versus = v.versus === null ? null : readVersus(v.versus);
    const table = typeof v.table === 'string' && isRoomCode(v.table) ? v.table : null; // (from a server before there were tables here: none)
    return v.versus !== null && !versus ? null : { name, handle: v.handle, picture: ownPicture(v.picture), versus, table, following, follower };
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

/** Something about the real games of `by`, asked as them: a window that has not heard someone else sign in since is told nothing of theirs. */
const realAt = (path: string, by: string, more: Record<string, string> = {}): string => `${path}?${new URLSearchParams({ by, ...more })}`;

/** Asks for the first of `who`'s real games afresh, until there are more than `past` of them or no more: list by list, each those after the last of the one before. */
async function askReal(who: string, past = 0): Promise<void> {
  const n = ++realAsks;
  const games: RealLine[] = [];
  for (let all = false; !all && games.length <= past; ) {
    const last = games.at(-1);
    const { status, body } = await askJson(realAt(REAL_PATH, who, last && { at: String(last.at), id: last.id }));
    const got = readReal(lapsed(status), body);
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
  const { status, body } = await askJson(realAt(REAL_WRITING_PATH, by));
  const game = lapsed(status) === 200 ? (body as { game?: unknown } | null)?.game : undefined; // (an answer cut short is none)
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
    who && realAt(`${REAL_PATH}/${encodeURIComponent(id)}`, who),
    (status, body) => (lapsed(status) === 404 ? 'none' : status === 200 ? readGame(body) : null),
    (g) => g && who && heardGame(who, id, g),
    { again: realChanges.use() },
  );
  return heard[`${who} ${id}`] ?? null;
}

/**
 * A change to the real games of `by`, whose window this is, asked of the server (which does nothing for anyone else):
 * what it answered (status 0 for nothing); once taken, and `counts`, or if one was changed elsewhere, your games and your
 * record of them asked for afresh.
 */
async function changeReal(path: string, method: 'POST' | 'DELETE', by: string, body: object = {}, counts = true): Promise<Answer> {
  const res = await fetch(path, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, by }) }).catch(() => null);
  const answer = { status: lapsed(res?.status ?? 0), body: res ? await res.json().catch(() => null) : null };
  const game = readGame((answer.body as { game?: unknown } | null)?.game);
  if (game) heardGame(by, game.id, game);
  if ((res?.ok && counts) || res?.status === 409) {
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

/** Sends a real game's sheet as it is now written, to be kept (server/real.ts). */
export async function saveReal(game: RealGameSent): Promise<Said> {
  const { status, body } = await changeReal(REAL_PATH, 'POST', game.by, game, game.finished);
  const said = readSaid(status, body);
  if (said && typeof said === 'object' && 'off' in said) knownAsks.set(knownAsks.get() + 1);
  return said;
}

/** The saver of the real game `of` is writing. */
export const writer = (of: string): Saver => writingSaver(of, { post: (sheet) => saveReal({ by: of, ...sheet }), read: () => realWriting(of) });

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
  useAnswer(who && realAt(REAL_PEOPLE_PATH, who), (status, body) => readKnown(lapsed(status), body), (list) => list && who && known.set({ of: who, list }), { again: knownAsks.use() });
  return heard?.of === who ? heard.list : NOBODY;
}
const NOBODY: RealPerson[] = [];

/** The same as they are now: null until the server has said since this came up, and said again every so often, for as long as it is. */
export function useKnownNow(by: string): RealPerson[] | null {
  const [now, setNow] = useState<RealPerson[] | null>(null);
  useAnswer(realAt(REAL_PEOPLE_PATH, by), (status, body) => readKnown(lapsed(status), body), (list) => list && setNow(list), { every: KNOWN_MS });
  return now;
}
const KNOWN_MS = 5000;

/** The finished real games `by` wrote down that have a guest of this name in them, and not `who`, each at its revision: none, for no answer. */
export async function guestGames(by: string, name: string, who: string): Promise<Record<string, string>> {
  const { status, body } = await askJson(realAt(REAL_GUESTS_PATH, by, { name, who }));
  const games = lapsed(status) === 200 && (body as { games?: unknown } | null)?.games;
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
/** How often they have been asked about: only the last answer is heard (a follow answered after a later unfollow must not undo it). */
let peopleAsks = 0;
/** Whose people are being asked for just now: everything that shows them, come up together, asks once. */
let askingPeople: string | null = null;

/** Asks who `who` follows and who follows them, or (`handle`, `on`) follows or unfollows someone: whether the server took it. */
async function askPeople(who: string, change?: { handle: string; on: boolean }): Promise<boolean> {
  const n = ++peopleAsks;
  const { status, body } = await askJson(change ? `${PEOPLE_PATH}/${change.handle}` : PEOPLE_PATH, change ? (change.on ? 'PUT' : 'DELETE') : 'GET');
  const list = readPeople(lapsed(status), body);
  if (!list) return false;
  if (n === peopleAsks && signedIn(signed.get())?.id === who) people.set({ of: who, list });
  return true;
}

/** Whoever's page `handle` is, followed or unfollowed: whether it was taken. */
export async function follow(handle: string, on: boolean): Promise<boolean> {
  const who = signedIn(signed.get())?.id;
  return !!who && (await askPeople(who, { handle, on }));
}

/**
 * Who whoever is signed in follows and who follows them, asked for afresh each time something that shows them comes
 * up (what was last heard staying up meanwhile): null until it is known, and if there is none to know.
 */
export function usePeople(): Person[] | null {
  const who = signedIn(useAccount())?.id ?? null;
  const known = people.use();
  useEffect(() => {
    if (!who || askingPeople === who) return;
    askingPeople = who;
    void askPeople(who).finally(() => {
      if (askingPeople === who) askingPeople = null;
    });
  }, [who]);
  return known?.of === who ? known.list : null;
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
  if (!whole(v.round) || !whole(v.ms) || !end || !scores || snipes === null) return null;
  return { round: v.round, ms: v.ms, end, scores, ...(snipes && { snipes }) };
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
      const u = readUsage(lapsed(status), body);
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
  useAnswer(`${USAGE_PATH}/${encodeURIComponent(game)}?among=${among}`, (status, body) => readSitting(lapsed(status), body), (rounds) => setSheet({ of: game, rounds }));
  return sheet?.of === game ? sheet.rounds : undefined;
}
