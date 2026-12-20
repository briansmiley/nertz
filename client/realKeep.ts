// The real game being written, kept in this browser (client/realSheet.ts `Keeps`) under its writer's account: it is there
// whether or not the server answers, waits for its writer whoever is signed in meanwhile, and goes with the account
// (`forgetSheets`), or as the game is finished, deleted or let go. It is two things. One for all the windows, the game as
// the server last had it: there only while its writer is who is signed in here, or was last (`onRemembered`), since the
// server has it. And what each window has written on it that the server has not taken yet, under a name that says
// which window's: two windows at one game never write over or clear each other's. A window holds a lock for as long as it
// is there, so that what one since closed (or reloaded) has left is known for that, and taken over by the next to open
// the sheet. Each account has one saver here at a time, gone back to as its page is: no older one is left to clear what a
// newer keeps.
import { holdWindow } from './address';
import { uuid } from '../shared/ids';
import type { RealGame } from '../shared/types';
import { onRemembered, remembered } from './record';
import { owed, readSheet, saver, sheetOf, type Keeps, type RealSheet, type Saver } from './realSheet';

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
/** Where the game `account` is writing is kept, as the server last had it. */
const GAME = 'nertz.realGame.';
const gameKey = (account: string): string => GAME + account;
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
  /** The game as the server had it, as this window last heard or found it: kept as it hears another, not over one another window has heard since. */
  let heard: RealGame | null = null;
  const hear = (game: RealGame | null): void => {
    if (game === heard) return;
    heard = game;
    try {
      localStorage.removeItem(gameKey(account));
      if (game && remembered()?.id === account) localStorage.setItem(gameKey(account), JSON.stringify(sheetOf(game)));
    } catch {
      // no room for it: it is the server's
    }
  };
  const unfinished = (sheet: RealSheet | null): RealGame | null => (sheet?.game && !sheet.game.finished ? sheet.game : null);
  const keep = (now: RealSheet | null): void => {
    const sheet = now && owed(now) ? now : null;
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
    hear(unfinished(now));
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
          if (sheet) ((heard = unfinished(sheet)), keep(sheet));
          return sheet;
        };
        const sheet = window ? await ifGone(window, moved) : moved();
        if (sheet) return sheet;
      }
      const last = kept(gameKey(account));
      heard = last?.game ?? null;
      return last;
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

let last = remembered()?.id;
// Signed out, or someone else signed in: the server has what is kept as it had it, and it is asked for it again. (What it
// has not taken is left, and the saver that has it.)
onRemembered(() => {
  const now = remembered()?.id;
  if (now === last) return;
  last = now;
  for (const [account, its] of savers) if (!owed(its.state.get().sheet)) savers.delete(account);
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(GAME) && key !== gameKey(now ?? '')) localStorage.removeItem(key);
  } catch {
    // no storage: nothing is kept
  }
});

/** Whether there is anything `account` wrote in this browser that the server has not taken, in this window or another. */
export const leftBy = (account: string): boolean => keysOf(account).length > 0;

/** Account `account` is gone for good: so is what it was writing, in every window of this browser. */
export function forgetSheets(account: string): void {
  for (const key of [...keysOf(account), gameKey(account)]) localStorage.removeItem(key);
}
