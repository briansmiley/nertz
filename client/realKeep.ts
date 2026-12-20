// What this window has written on the real game being written that the server has not taken yet (client/realSheet.ts
// `Keeps`): kept in the browser until it has, under a name that says whose and which window's: two windows at one game
// never write over or clear each other's. A window holds a lock for as long as it is there, so that what one since closed
// (or reloaded) has left is known for that, and taken over by the next to open the sheet. Each account has one saver
// here at a time, gone back to as its page is: no older one is left to clear what a newer keeps. With its writer's
// account deleted, or signed out of, all of it goes, in every window (`forgetSheets`).
import { uuid } from '../shared/ids';
import type { RealGame } from '../shared/types';
import { readSheet, saver, type Keeps, type RealSheet, type Saver } from './realSheet';

const WINDOW = uuid();
const lockOf = (window: string): string => `nertz.real.${window}`;
/** How long a window just gone (this one, before a reload) is given to let go of its lock. */
const GONE_MS = 300;

let held = false;
/** Holds this window's lock until it is gone. (With no locks to be had, as on plain http, every other window is taken for gone: each still has what it wrote for as long as it is there.) */
function hold(): void {
  if (held) return;
  held = true;
  void navigator.locks?.request(lockOf(WINDOW), () => new Promise(() => {}));
}

/** Does `does` if the window of that id is gone. */
async function ifGone(window: string, does: () => RealSheet | null): Promise<RealSheet | null> {
  if (!navigator.locks) return does();
  const waiting = new AbortController();
  const late = setTimeout(() => waiting.abort(), GONE_MS);
  try {
    return await navigator.locks.request(lockOf(window), { signal: waiting.signal }, does);
  } catch {
    return null; // (it is there still)
  } finally {
    clearTimeout(late);
  }
}

/** Has the browser ask before the window goes, for something in it that is nowhere else. */
export const askFirst = (e: BeforeUnloadEvent): void => e.preventDefault();

const keysOf = (account: string): string[] => {
  try {
    return Object.keys(localStorage).filter((k) => k === `nertz.real.${account}` || k.startsWith(`nertz.real.${account}/`));
  } catch {
    return []; // storage unavailable altogether
  }
};
const kept = (key: string): RealSheet | null => {
  try {
    return readSheet(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch {
    return null;
  }
};

/** What is kept of the game `account` is writing. */
export function keepsOf(account: string): Keeps {
  /** Where staging kept it before this: one for all its windows. */
  const old = `nertz.real.${account}`;
  const own = `${old}/${WINDOW}`;
  const keep = (sheet: RealSheet | null): void => {
    let room = true;
    try {
      localStorage.removeItem(own); // (an older one is not to be come back to, if there is no room for this)
      if (sheet) localStorage.setItem(own, JSON.stringify(sheet));
    } catch {
      room = !sheet;
    }
    if (room) removeEventListener('beforeunload', askFirst);
    else addEventListener('beforeunload', askFirst);
  };
  /** What is there, here from now on, and there no more (nor what does not read, or was the server's already). */
  const moved = (key: string): RealSheet | null => {
    const sheet = kept(key);
    localStorage.removeItem(key);
    if (sheet) keep(sheet);
    return sheet;
  };
  return {
    keep,
    take: async () => {
      hold();
      const mine = kept(own);
      if (mine) return mine;
      // (One of them: any more are come to as it is done with.)
      for (const key of keysOf(account)) {
        const sheet = key === old ? moved(key) : await ifGone(key.slice(old.length + 1), () => moved(key));
        if (sheet) return sheet;
      }
      return null;
    },
  };
}

const savers = new Map<string, Saver>();

/** The saver of the game `account` is writing: the one there was, until that is finished or deleted. */
export function writingSaver(account: string, its: Pick<Parameters<typeof saver>[0], 'post'> & { read: () => Promise<RealGame | null | undefined> }): Saver {
  const had = savers.get(account);
  const now = had?.state.get();
  if (had && now?.kept === null && now.standing !== 'deleted') return had;
  const made = saver({ ...its, keeps: keepsOf(account) });
  savers.set(account, made);
  others();
  return made;
}

const forget = (account: string): void => {
  savers.get(account)?.retire();
  savers.delete(account);
  for (const key of keysOf(account)) localStorage.removeItem(key);
};

let channel: BroadcastChannel | null = null;
/** This browser's other windows, to tell whose sheets to forget, and be told. */
function others(): BroadcastChannel | null {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('nertz.real');
    channel.onmessage = (e) => forget(String(e.data));
  }
  return channel;
}

/** Nothing `account` was writing is left in this browser: it is deleted, or signed out of. */
export function forgetSheets(account: string): void {
  forget(account);
  others()?.postMessage(account);
}
