// Who this browser was last told is signed in: the one record of it, every window's of this browser, in localStorage.
// The server says who it is (client/account.ts asks, and tells `heard`), or whoever signs out here with no server to
// tell (`forget`); it is written here and nowhere else, and whatever goes by it is told of each change in one way, who
// it was and who it is now (`onWho`): rounds played offline are sent (client/record.ts), pings to this browser are told
// of again or end (client/push.ts). Another window hears of it through the storage, and asks the server for itself
// (`onElsewhere`). What is kept for an account (a deck style not saved yet, a real game being written) is kept under
// its id, and waits for it whoever is signed in meanwhile; it goes with the account (`forgetAll`).
//
// What one window knows besides is who it shows (`shown`): said with all it asks of the server (client/ask.ts), which
// does nothing to the account of anyone else.
import { useSyncExternalStore } from 'react';
import type { Account } from '../shared/types';
import { signal } from './store';

/** Who was signed in, the last the server said: who you still are offline. */
const ACCOUNT_KEY = 'nertz.account';
/** Signed out here: the id of the account the server still has signed in, until it has taken the sign-out. */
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
/** Keeps `value` under `key`, or nothing, for null. */
export function writeKey(key: string, value: string | null): void {
  unkept.delete(key);
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    if (value !== null) unkept.set(key, value);
  }
}

/** Who was signed in here last, as the server said: their id, and what is shown of them offline. */
export type Remembered = Pick<Account, 'id' | 'name' | 'picture'>;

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
    return id ? { id, name: text(v.name), picture: text(v.picture) } : null;
  } catch {
    return null;
  }
}

const reread = signal();
/** Who is remembered here, as it changes, in whichever window. */
export const useRemembered = (): Remembered | null => useSyncExternalStore(reread.on, remembered);

/** Who it was, and who it is now (an account's id, null for nobody): the same, where the server has said again who it is. */
export interface Change {
  was: string | null;
  now: string | null;
}
const changes = signal<Change>();
/** Calls `l` each time it is known who is signed in here, changed or not. Returns the way to stop. */
export const onWho = changes.on;

let here: string | null | undefined;
/** Who this window shows as signed in, as the server last told it (an account's id): null for nobody, undefined while that is not known (offline, or not answered yet). */
export const shown = (): string | null | undefined => here;

/**
 * Who is signed in, as it is now known: an account (remembered from now on); nobody (then nobody is remembered either:
 * a sign-in that is over counts for nothing offline); or `undefined`, not known (offline, or not answered yet: whoever
 * was remembered still is).
 */
export function heard(account: Remembered | null | undefined): void {
  const was = remembered()?.id ?? null;
  here = account === undefined ? undefined : (account?.id ?? null);
  if (account === undefined) return;
  writeKey(ACCOUNT_KEY, account && JSON.stringify({ id: account.id, name: account.name, picture: account.picture }));
  reread.tell();
  changes.tell({ was, now: here! });
}

/** Signed out here: nobody is remembered from now on, with a server to tell or none, and it is owed a sign-out of who was. */
export function forget(): void {
  const id = remembered()?.id;
  if (id) writeKey(OWED_KEY, id);
  heard(null);
}

/** Whether the server is owed a sign-out of this account (`forget`): never of anyone else, who signed in since. A flag kept before it named one (`'1'`) is owed for whoever it is. */
export function owesSignOut(id: string): boolean {
  const owed = readKey(OWED_KEY);
  return owed === id || owed === '1';
}

/** The server took the sign-out it was owed, or none is owed any more (it says nobody, or someone else, is signed in). */
export const signedOut = (): void => writeKey(OWED_KEY, null);

/** How often something of the account's has been changed from this browser: what the server said of it before the last time may be from before it. */
export const changed = (): string | null => readKey(CHANGES_KEY);
/** This window has changed something of the account's on the server: the others ask it what that is now. */
export const change = (): void => writeKey(CHANGES_KEY, String((Number(changed()) || 0) + 1));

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
export function forgetAll(id: string): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('nertz.') && key.endsWith(`.${id}`)) localStorage.removeItem(key);
  } catch {
    // no storage: nothing is kept
  }
}
