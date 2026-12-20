// What this window has written on the real game being written that the server has not taken yet (client/realSheet.ts
// `Keeps`): kept in the browser until it has, under a name that says whose and which window's: two windows at one game
// never write over or clear each other's. A window holds a lock for as long as it is there, so that what one since closed
// (or reloaded) has left is known for that, and taken over by the next to open the sheet. Each account has one saver
// here at a time, gone back to as its page is: no older one is left to clear what a newer keeps. It is kept under its
// writer's account, waits for it whoever is signed in meanwhile, and goes with it (`forgetSheets`).
import { holdWindow } from './address';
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

const PRE = 'nertz.real.';
/** Where each window has kept what `account` wrote there; and staging, before this, one for all its windows (with no window's id in it). */
const keysOf = (account: string): string[] => {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(PRE) && k.endsWith(`.${account}`));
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
  const own = `${PRE}${WINDOW}.${account}`;
  let there = false;
  /** With no room for it in the browser: the window asks before it goes. */
  let free: (() => void) | null = null;
  const keep = (sheet: RealSheet | null): void => {
    let room = true;
    try {
      if (there && localStorage.getItem(own) === null) return; // (gone by no doing of this window's: with its account)
      localStorage.removeItem(own); // (an older one is not to be come back to, if there is no room for this)
      there = false;
      if (sheet) localStorage.setItem(own, JSON.stringify(sheet));
      there = !!sheet;
    } catch {
      room = !sheet;
    }
    if (!room) free ??= holdWindow();
    else free = (free?.(), null);
  };
  return {
    keep,
    take: async () => {
      hold();
      // (One of them: any more are come to as it is done with.)
      for (const key of keysOf(account)) {
        const window = key.slice(PRE.length, -account.length - 1);
        /** What is there, here from now on, and there no more (nor what does not read, or was the server's already). */
        const moved = (): RealSheet | null => {
          const sheet = kept(key);
          localStorage.removeItem(key);
          if (sheet) keep(sheet);
          return sheet;
        };
        const sheet = window ? await ifGone(window, moved) : moved();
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
  return made;
}

/** Whether there is anything `account` wrote in this browser that the server has not taken, in this window or another. */
export const leftBy = (account: string): boolean => keysOf(account).length > 0;

/** Account `account` is gone for good: so is what it was writing, in every window of this browser. */
export function forgetSheets(account: string): void {
  for (const key of keysOf(account)) localStorage.removeItem(key);
}
