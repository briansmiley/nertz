// Who this browser was last told is signed in: the one record of it, every window's of this browser, in localStorage.
// The server says who it is (client/account.ts asks, and tells `heard`), or whoever signs out here with no server to
// tell (`forget`); it is written here and nowhere else, and whatever goes by it is told in one way, who it is now
// (`onWho`): rounds played offline are sent (client/record.ts), pings to this browser are told of again or end
// (client/push.ts), the cards are dressed as theirs (client/style.ts), and the line to the table is opened anew as them
// (client/account.ts). Something of theirs changed is no such thing: it is only put right here (`revised`). Another window hears of it through the storage, and asks the server for itself
// (`onElsewhere`). What is kept for an account (a deck style not saved yet, a real game being written) is kept under
// its id, and waits for it whoever is signed in meanwhile; it goes with the account (`forgetAll`).
//
// What one window knows besides is who it shows (`shown`): said with all it asks of the server (client/ask.ts), which
// does nothing to the account of anyone else.
import { useSyncExternalStore } from 'react';
import type { DeckStyle } from '../shared/protocol';
import type { Account } from '../shared/types';
import { signal } from './store';

/** Who was signed in, the last the server said: who you still are offline. */
const ACCOUNT_KEY = 'nertz.account';
/** Signed out here: the signing in the server still has (`Owed`), until it has taken the sign-out. */
const OWED_KEY = 'nertz.signOut';
/** Another each time a window has changed something of the account's on the server. */
const CHANGES_KEY = 'nertz.changes';

/** What could not be kept, for want of storage: this window has it all the same, until the page is closed. */
const unkept = new Map<string, string>();
/** What this browser keeps under `key`: null for nothing. */
export function readKey(key: string): string | null {
  try {
    return unkept.get(key) ?? localStorage.getItem(key);
  } catch {
    return unkept.get(key) ?? null;
  }
}
/** Keeps `value` under `key`, or nothing, for null: whether the browser keeps it, or only this window (no storage, or no room in it). */
export function writeKey(key: string, value: string | null): boolean {
  unkept.delete(key);
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    if (value !== null) unkept.set(key, value);
    return false;
  }
}

/** Who was signed in here last, as the server said: their id, and what is shown of them offline. */
export type Remembered = Pick<Account, 'id' | 'name' | 'picture' | 'session'>;

/** What was last read of who is remembered, as it was kept: read again only when what is kept changes. */
let read: { kept: string | null; who: Remembered | null } = { kept: null, who: null };

/** Who was signed in here last, as the server said: what is played offline is kept for them; null for nobody. */
export function remembered(): Remembered | null {
  const kept = readKey(ACCOUNT_KEY);
  if (kept !== read.kept) read = { kept, who: rememberedFrom(kept) };
  return read.who;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
function rememberedFrom(kept: string | null): Remembered | null {
  try {
    const v = kept && (JSON.parse(kept) as Partial<Record<keyof Remembered, unknown>> | null);
    const id = v && text(v.id);
    const session = v && text(v.session);
    return id ? { id, name: text(v.name), picture: text(v.picture), ...(session && { session }) } : null;
  } catch {
    return null;
  }
}

const reread = signal();
/** Who is remembered here, as it changes, in whichever window. */
export const useRemembered = (): Remembered | null => useSyncExternalStore(reread.on, remembered);
/** Calls `l` as who is remembered here may have changed, in whichever window. Returns the way to stop. */
export const onRemembered = reread.on;

/** Who is signed in, as the server says it: with the deck style they keep, if any. */
export type Known = Remembered & { deckStyle?: DeckStyle };
const known = signal<Known | null>();
/** Calls `l` each time it is known who is signed in here (null for nobody), changed or not. Returns the way to stop. */
export const onWho = known.on;

let here: Remembered | null | undefined;
/** Who this window shows as signed in, as the server last told it (an account's id): null for nobody, undefined while that is not known (offline, or not answered yet). */
export const shown = (): string | null | undefined => here && here.id;

/**
 * Who is signed in, as it is now known: an account (remembered from now on); nobody (then nobody is remembered either:
 * a sign-in that is over counts for nothing offline); or `undefined`, not known (offline, or not answered yet: whoever
 * was remembered still is).
 */
export function heard(account: Known | null | undefined): void {
  here = account;
  if (account === undefined) return;
  remember(account);
  known.tell(account);
}
const remember = (account: Remembered | null): void => {
  writeKey(ACCOUNT_KEY, account && JSON.stringify({ id: account.id, name: account.name, picture: account.picture, session: account.session }));
  reread.tell();
};
/** Something of `account`'s is now so: remembered, if that is who is. Who is signed in is none of its business. */
export function revised(account: Remembered): void {
  if (remembered()?.id === account.id) remember(account);
}

/**
 * Signed out here: nobody is remembered from now on, with a server to tell or none, and it is owed a sign-out of who was.
 * (The account's room is given back first: the debt is smaller, so it is kept wherever the account could be.)
 */
export function forget(): void {
  const was = remembered() ?? here;
  if (was) (writeKey(ACCOUNT_KEY, null), writeKey(OWED_KEY, JSON.stringify({ id: was.id, session: was.session } satisfies Owed)));
  heard(null);
}

/** A sign-out the server is owed (`forget`): of whom (an account's id), and which signing in of theirs (none said: whichever is, for one remembered from before that was). */
export type Owed = { id: string; session?: string };
/** The sign-out the server is owed: null for none. (A debt kept before they named anyone, `'1'`, is none: it could only end whoever is signed in by now.) */
export const owing = (): Owed | null => rememberedFrom(readKey(OWED_KEY)) ?? bareOwed(readKey(OWED_KEY));
/** FOR THIS RELEASE ONLY: the builds before this (main's d004e57) kept the account's id as it is, and not which signing in of theirs: whichever is here. */
const bareOwed = (kept: string | null): Owed | null => (kept && kept !== '1' && !kept.startsWith('{') ? { id: kept } : null);
/** Whether `you` are signed in by the very signing in the server is owed the end of. */
export function owedOf(you: Remembered): boolean {
  const owed = owing();
  return owed?.id === you.id && (owed.session === undefined || owed.session === you.session);
}

/** The server is owed `owed` no more: it took it, or that signing in is here no longer. (None said: whichever it is, for someone has just signed in here.) */
export function paid(owed?: Owed): void {
  const now = owing();
  if (owed && now && (now.id !== owed.id || now.session !== owed.session)) return;
  writeKey(OWED_KEY, null);
  reread.tell();
}

/** Whether a sign-out is still owed that only this window knows of, the browser not keeping it: closed before the server takes it, it would leave them signed in. */
export const useUnfinished = (): boolean => useSyncExternalStore(reread.on, () => unkept.has(OWED_KEY) && owing() !== null);

/** How often something of the account's has been changed from this browser: what the server said of it before the last time may be from before it. */
export const changed = (): string | null => readKey(CHANGES_KEY);
/** This window has changed something of the account's on the server: the others ask it what that is now. */
export const change = (): void => void writeKey(CHANGES_KEY, String((Number(changed()) || 0) + 1));

const elsewhere = signal();
/** Calls `l` when another window of this browser has been told that someone else is signed in, or has changed something of theirs. */
export const onElsewhere = elsewhere.on;
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === null) unkept.clear(); // (all of it cleared)
    else unkept.delete(e.key);
    if (e.key !== null && e.key !== ACCOUNT_KEY && e.key !== CHANGES_KEY) return;
    reread.tell();
    elsewhere.tell();
  });

/** Account `id` is gone for good: so is whatever this browser keeps under its id. */
export const forgetAll = (id: string): void => dropKeys((key) => key.startsWith('nertz.') && key.endsWith(`.${id}`));
/** Whatever is kept under a key that is one of `its` is no more. */
export function dropKeys(its: (key: string) => boolean): void {
  for (const key of [...unkept.keys()].filter(its)) unkept.delete(key);
  try {
    for (const key of Object.keys(localStorage).filter(its)) localStorage.removeItem(key);
  } catch {
    // no storage: nothing is kept
  }
}
