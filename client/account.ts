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
import { cameIn, here, leaveFor, leavePage, moved } from './address';
import { onSignedOnLine, reach, redial, signedOnLine, subscribe as onNet } from './net';
import { dropRounds } from './record';
import './push'; // (pings to this browser go by who is signed in: client/who.ts `onWho`)
import { forgetStyle } from './style'; // (and so does how the cards are dressed)
import { store } from './store';
import { change as changedHere, changed, forget, forgetAll, heard, onElsewhere, onWho, owedOf, owing, paid, remembered, revised, shown } from './who';
import { AUTH_PATH, PEOPLE_PATH, PICTURE_PATH, PICTURES_PATH, PROFILE_PATH, REAL_GUESTS_PATH, REAL_PATH, SESSION_PATH, STATS_PATH, USAGE_PATH } from '../shared/paths';
import { handleOf, isRoomCode, parseDeckStyle } from '../shared/protocol';
import { BEACONS, type Account, type Among, type Beacon, type Crop, type Page, type Person, type Played, type RealGame, type RealGameSent, type RecordAmong, type Results, type RoundEnd, type RoundLine, type RoundResult, type Stats, type Usage, type Versus, type Way } from '../shared/types';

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
    const ways = (Array.isArray(said) ? said : []).filter((w): w is Way => w === 'google' || w === 'email');
    return ways.length ? { ways } : 'off';
  }
  const v = body as { id?: unknown; name?: unknown; image?: unknown; picture?: unknown; handle?: unknown; private?: unknown; deckStyle?: unknown; admin?: unknown; beacon?: unknown; session?: unknown } | null;
  if (status !== 200 || !v || typeof v.id !== 'string' || typeof v.handle !== 'string') return 'off';
  const deckStyle = parseDeckStyle(v.deckStyle);
  return { id: v.id, name: typeof v.name === 'string' && v.name ? v.name : null, picture: ownPicture(v.picture), handle: v.handle, private: v.private === true, ...(deckStyle && { deckStyle }), ...(v.admin === true && { admin: true as const }), beacon: BEACONS.find((b) => b === v.beacon) ?? 'off', ...(typeof v.session === 'string' && { session: v.session }) };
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

/** Signs in with the code sent to `email`. */
export async function enterCode(email: string, otp: string): Promise<Entered> {
  const res = await post('/sign-in/email-otp', { email, otp }).catch(() => null);
  if (res?.ok) {
    paid(); // (whoever was signed in before is no more: there is no one left to sign out)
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

/** Signed out: here at once, in every window, and at the server as soon as it can be told (`ask`), if it cannot be now. */
export async function signOut(): Promise<void> {
  const you = shown();
  if (you && remembered() && remembered()!.id !== you) return ask(); // (someone else has signed in since in another window, and this one is yet to hear: nobody is signed out but who was shown)
  nobody(forget);
  if (reach().server) await ask();
}

/** What of your account can be changed, and shown as the server's answer says it now is. */
type Part = 'name' | 'handle' | 'private' | 'beacon' | 'picture';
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
async function put(fields: { name?: string; handle?: string; private?: boolean; beacon?: Beacon }): Promise<true | number> {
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

/** Who your Beacon pings when you sit down at a public table: whether it was taken. */
export const setBeacon = async (beacon: Beacon): Promise<boolean> => (await put({ beacon })) === true;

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

/** What an answer to "what is my record?" comes to: null for none to show (nobody signed in, nothing kept, no good answer). */
export function readStats(status: number, body: unknown): Stats | null {
  const v = body as Partial<Record<keyof Stats, unknown>> | null;
  const most = (n: unknown): n is number | null => n === null || whole(n);
  const share = (n: unknown): n is number | null => n === null || (typeof n === 'number' && n >= 0 && n <= 1);
  if (status !== 200 || !v) return null;
  const { rounds, won, nertz, points, bestPoints, cards, bestCards, nertzLeft, ahead, snipes, sniped } = v;
  if (!whole(rounds) || !whole(won) || !whole(nertz) || !whole(points) || !most(bestPoints) || !whole(cards) || !most(bestCards) || !whole(nertzLeft) || !share(ahead) || !whole(snipes) || !whole(sniped)) return null;
  // An older server did not say how many rounds had someone to beat.
  const contested = v.contested === undefined ? (ahead === null ? 0 : rounds) : v.contested;
  if (!whole(contested) || contested > rounds || won < 0 || won > contested) return null;
  return { rounds, contested, won, nertz, points, bestPoints, cards, bestCards, nertzLeft, ahead, snipes, sniped };
}

/** How you have done against someone, as the server says it: null for an answer that is not that. */
function readVersus(body: unknown): Versus | null {
  const v = body as Partial<Record<keyof Versus | 'rounds' | 'ahead' | 'behind', unknown>> | null;
  if (!v) return null;
  const { rounds, ahead, behind, edge, points, theirs, snipes, sniped } = v;
  const signedShare = (n: unknown): n is number => typeof n === 'number' && n >= -1 && n <= 1;
  // An older server said how many each won, with the ties left over.
  const results = v.contested === undefined && whole(rounds) && whole(ahead) && whole(behind)
    ? readResults({ contested: rounds, won: ahead, tied: rounds - ahead - behind })
    : readResults(v);
  if (!results || !signedShare(edge) || !whole(points) || !whole(theirs) || !whole(snipes) || !whole(sniped)) return null;
  return { ...results, edge, points, theirs, snipes, sniped };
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

/** Keep the last figures up, with the choice of rounds they came from, until the next answer or a failure. */
type Counted<T> = T & { among: RecordAmong };
const record = store<{ of: string; stats: Counted<Stats> | null } | null>(null);

/** Your record, asked for afresh each time it comes up, the choice changes or a real game is written down or taken off. */
export function useStats(among: RecordAmong = 'all'): Counted<Stats> | null {
  const who = signedIn(useAccount())?.id ?? null;
  const known = record.use();
  // (And afresh as a real game is written down or taken off: `realChanges`.)
  useAnswer(
    who && `${STATS_PATH}?among=${among}`,
    (status, body) => readStats(status, body),
    (stats) => who && record.set({ of: who, stats: stats && { ...stats, among } }),
    { again: `${who} ${realChanges.use()}` },
  );
  return known?.of === who ? known.stats : null;
}

type TheirPage = Counted<Page> | 'nobody' | 'failed' | 'none';

/** Someone's page as seen by whoever is signed in here. Undefined until known for these two, or while trying again. */
export function usePage(handle: string, among: RecordAmong): [page: TheirPage | undefined, again: () => void] {
  const who = signedIn(useAccount())?.id ?? null;
  const [page, setPage] = useState<{ of: string; who: string | null; page: TheirPage }>();
  const [tries, setTries] = useState(0);
  useAnswer(
    `${STATS_PATH}/${handle}?among=${among}&results`,
    (status, body) => readPage(status, body),
    (page) => setPage({ of: handle, who, page: typeof page === 'object' ? { ...page, among } : page }),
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
    const v = f as { name?: unknown; handle?: unknown; picture?: unknown; unfollow?: unknown; table?: unknown; following?: unknown; follower?: unknown } | null;
    if (!v || (v.name !== null && typeof v.name !== 'string') || typeof v.following !== 'boolean' || typeof v.follower !== 'boolean') return null;
    const { following, follower } = v;
    const name = v.name || null;
    if (v.handle === null) {
      const unfollow = following && typeof v.unfollow === 'string' && /^[a-f0-9]{64}$/.test(v.unfollow) ? v.unfollow : null;
      return { name, handle: null, picture: null, table: null, following, follower, ...(unfollow && { unfollow }) };
    }
    if (typeof v.handle !== 'string' || handleOf(v.handle) !== v.handle) return null;
    const table = typeof v.table === 'string' && isRoomCode(v.table) ? v.table : null; // (from a server before there were tables here: none)
    return { name, handle: v.handle, picture: ownPicture(v.picture), table, following, follower };
  };
  return each(body, read);
}

/** A real game, as the server said it: null for what is not one. */
function readGame(g: unknown): RealGame | null {
  const v = g as { id?: unknown; at?: unknown; mine?: unknown; draft?: unknown; finished?: unknown; players?: unknown; rounds?: unknown } | null;
  if (!v || !text(v.id) || !whole(v.at) || typeof v.mine !== 'boolean' || typeof v.finished !== 'boolean' || (v.draft !== undefined && !text(v.draft))) return null;
  const players = each(v.players, (p) => {
    const said = p as { name?: unknown; you?: unknown; handle?: unknown } | null;
    return said && text(said.name) && typeof said.you === 'boolean' && (said.handle === null || (text(said.handle) && handleOf(said.handle) === said.handle)) ? { name: said.name, you: said.you, handle: said.handle } : null;
  });
  const rounds = players && each(v.rounds, (r) => (Array.isArray(r) && r.length === players.length && r.every((n) => n === null || whole(n)) ? (r as (number | null)[]) : null));
  return players && rounds ? { id: v.id, at: v.at, mine: v.mine, ...(v.draft !== undefined && { draft: v.draft }), finished: v.finished, players, rounds } : null;
}

/** What an answer about your real games comes to: null for none to show (nobody signed in, no good answer). */
export function readReal(status: number, body: unknown): RealGame[] | null {
  return status === 200 ? each(body, readGame) : null;
}

/** Your real games as last heard (the first `REAL_LISTED`), and who you are. */
const real = store<{ of: string; games: RealGame[] } | null>(null);
/** How many times a real game has been finished, edited or taken off here: your record of them is asked for afresh at each. */
const realChanges = store(0);

async function askReal(who: string): Promise<void> {
  const { status, body } = await askJson(REAL_PATH);
  const games = readReal(status, body);
  if (games && signedIn(signed.get())?.id === who) real.set({ of: who, games });
}

/** The real games you wrote down or are in, your unfinished one first, then the latest, asked for afresh each time something that shows them comes up: null until they are known. */
export function useReal(): RealGame[] | null {
  const who = signedIn(useAccount())?.id ?? null;
  const known = real.use();
  useEffect(() => void (who && askReal(who)), [who]);
  return known?.of === who ? known.games : null;
}

/** Your real games past the first `skip`, as many as are listed at once: null for no answer. */
export async function moreReal(skip: number): Promise<RealGame[] | null> {
  const { status, body } = await askJson(`${REAL_PATH}?skip=${skip}`);
  return readReal(status, body);
}

/** The real game `id`, yours or one you are in, afresh as one is changed here: 'none' for none of those, null until known. */
export function useRealGame(id: string): RealGame | 'none' | null {
  const who = signedIn(useAccount())?.id ?? null;
  const [game, setGame] = useState<{ id: string; game: RealGame | 'none' }>();
  useAnswer(
    who && `${REAL_PATH}/${encodeURIComponent(id)}`,
    (status, body) => (status === 404 ? 'none' : status === 200 ? readGame(body) : null),
    (g) => g && setGame({ id, game: g }),
    { again: realChanges.use() },
  );
  return game?.id === id ? game.game : null;
}

/** A change to your real games, asked of the server: what it answered (status 0 for nothing); once taken, and `counts`, your games and your record of them asked for afresh. */
async function changeReal(path: string, method: 'POST' | 'DELETE', body?: object, counts = true): Promise<Answer> {
  const who = signedIn(signed.get())?.id;
  const answer = who ? await askJson(path, { method, body, as: who }) : { status: 0, body: null };
  if (who && answer.status === 200 && counts) {
    await askReal(who);
    realChanges.set(realChanges.get() + 1);
  }
  return answer;
}

/**
 * Keeps a real game as it is written now (server/real.ts): its id (null, for an unfinished one emptied). `{ player }`
 * for one not taken because of that player, by their place on the sheet; null for one not taken otherwise.
 */
export async function saveReal(game: RealGameSent): Promise<{ id: string | null } | { player: number } | null> {
  const { status, body } = await changeReal(REAL_PATH, 'POST', game, game.finished);
  const said = body as { id?: unknown; player?: unknown } | null;
  if (status === 200) return said && (said.id === null || text(said.id)) ? { id: said.id } : null;
  if (status !== 400 || !said || !whole(said.player)) return null;
  // (Who you know, asked afresh: added again, that player is whoever they are now.)
  const who = signedIn(signed.get())?.id;
  if (who) await askPeople(who);
  return { player: said.player };
}

/** How many of the finished real games you wrote down have a guest of this name in them, and not the person of this handle: none, for no answer. */
export async function guestGames(name: string, handle: string): Promise<number> {
  const { status, body } = await askJson(`${REAL_GUESTS_PATH}?${new URLSearchParams({ name, handle })}`);
  const said = body as { games?: unknown } | null;
  return status === 200 && said && whole(said.games) ? said.games : 0;
}

/** Makes the guest of this name that person in all of those (`guestGames`): whether it was done. */
export const linkGuests = async (name: string, handle: string): Promise<boolean> => (await changeReal(REAL_GUESTS_PATH, 'POST', { name, handle })).status === 200;

/** Takes the real game `id` off your record (the game itself, if you wrote it down): whether it was taken. */
export const unreal = async (id: string): Promise<boolean> => (await changeReal(`${REAL_PATH}/${encodeURIComponent(id)}`, 'DELETE')).status === 200;

/** Who you follow and who follows you as last heard, and who you are. */
const people = store<{ of: string; list: Person[] } | null>(null);
/** How long a follow waits for its answer, and the next for it. Longer than a question: it may have been taken all the same, so then the list is asked for again. */
const FOLLOW_MS = 15_000;
// Every answer is the whole list. Ask in order so a read cannot undo a change, nor one change undo another.
// Everyone wanting the same list at once shares the last ask.
let lastPeople: { reading: string | null; answer: Promise<boolean> } | null = null;

function askPeople(who: string, change?: { handle: string; on: boolean }): Promise<boolean> {
  if (!change && lastPeople?.reading === who) return lastPeople.answer;
  const before = lastPeople?.answer;
  const ask = async (): Promise<boolean> => {
    await before;
    if (signedIn(signed.get())?.id !== who) return false;
    const path = change ? `${PEOPLE_PATH}/${change.handle}` : PEOPLE_PATH;
    const { status, body } = await askJson(`${path}?list`, change ? { method: change.on ? 'PUT' : 'DELETE', as: who, patience: FOLLOW_MS } : { as: who });
    const list = readPeople(status, body);
    if (!list) {
      if (change && (!status || status === 200)) void askPeople(who); // (no answer, or one that does not read: it may have been taken all the same)
      return false;
    }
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
  return who ? askPeople(who, { handle, on }) : Promise.resolve(false);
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
  const who = signedIn(useAccount())?.id ?? null;
  const known = people.use();
  useEffect(() => void (who && askPeople(who)), [who]);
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
