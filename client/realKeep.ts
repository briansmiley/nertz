// What this window has written on real games' sheets that the server has not taken yet (client/realSheet.ts `Keeps`): kept
// in the browser until it has, or the writer lets it go. Each window has its own, a sheet each (the game being written,
// and each finished one edited), under a name that says whose, of which sheet and which window's: two windows at one game
// never write over or clear each other's. A window holds a lock for as long as it is there, so that what one since closed
// (or reloaded) has left is known for that, and taken over by the next to open that sheet. And each sheet here has one
// saver, gone back to as its page is: what a full browser could not keep is not lost by leaving the page, and the browser
// asks before the window goes with it.
import { uuid } from '../shared/ids';
import { realWriting, saveReal } from './account';
import { owed, readSheet, saver, type Keeps, type RealSheet, type Saver } from './realSheet';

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

/** Those the browser had no room for: this window alone has them. */
const roomless = new Set<string>();
const asks = (e: BeforeUnloadEvent): void => e.preventDefault();
const unkept = (key: string, is: boolean): void => {
  if (is) roomless.add(key);
  else roomless.delete(key);
  if (roomless.size) addEventListener('beforeunload', asks);
  else removeEventListener('beforeunload', asks);
};

/** What is kept of `account`'s sheet `of`: the id of a finished game, or 'writing' for the one being written. */
export function keepsOf(account: string, of: string): Keeps {
  const all = `nertz.real.${account}/${of}/`;
  const own = all + WINDOW;
  /** Where staging kept the one being written before this: one for all its windows. */
  const old = of === 'writing' ? `nertz.real.${account}` : null;
  const keep = (sheet: RealSheet | null): void => {
    let kept = true;
    try {
      if (sheet) localStorage.setItem(own, JSON.stringify({ ...sheet, at: Date.now() }));
      else localStorage.removeItem(own);
    } catch {
      kept = !sheet;
      try {
        localStorage.removeItem(own); // (an older one than this: not to be come back to for it)
      } catch {
        // storage unavailable altogether
      }
    }
    unkept(own, !kept);
  };
  const said = (key: string): unknown => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null');
    } catch {
      return null;
    }
  };
  const parsed = (key: string): RealSheet | null => readSheet(said(key));
  /** When it was kept. */
  const at = (key: string): number => Number((said(key) as { at?: unknown } | null)?.at ?? 0);
  /** What is there, here from now on. */
  const moved = (key: string): RealSheet | null => {
    const sheet = parsed(key);
    if (!sheet) return null;
    keep(sheet);
    if (!roomless.has(own)) localStorage.removeItem(key);
    return sheet;
  };
  return {
    keep,
    take: async () => {
      hold();
      const mine = parsed(own);
      if (mine) return mine;
      let keys: string[] = [];
      try {
        keys = Object.keys(localStorage).filter((k) => (k.startsWith(all) && k !== own) || k === old);
      } catch {
        return null;
      }
      // (The latest first. Any more are come to as this one is done with.)
      for (const key of keys.filter(parsed).sort((a, b) => at(b) - at(a))) {
        const sheet = key === old ? moved(key) : await ifGone(key.slice(all.length), () => moved(key));
        if (sheet) return sheet;
      }
      return null;
    },
  };
}

/** The savers of this window's sheets, by whose and which: each gone back to while there is something of it to keep, or to ask. */
const savers = new Map<string, Saver>();
const waits = ({ state }: Saver): boolean => state.get().kept === null && owed(state.get().sheet);
function one(account: string, of: string, make: (keeps: Keeps) => Saver): Saver {
  const key = `${account}/${of}`;
  const had = savers.get(key);
  if (had && waits(had)) return had;
  const its = make(keepsOf(account, of));
  const here = { ...its, letGo: () => (its.letGo(), void savers.delete(key)) };
  savers.set(key, here);
  return here;
}

/** The saver of the game `account` is writing. */
export const writingSaver = (account: string): Saver => one(account, 'writing', (keeps) => saver({ post: (sheet) => saveReal({ by: account, ...sheet }), keeps, read: () => realWriting(account) }));

/** The saver of `account`'s finished game `id`, edited from `start`. */
export const editingSaver = (account: string, id: string, start: RealSheet): Saver => one(account, id, (keeps) => saver({ post: (sheet) => saveReal({ by: account, ...sheet }), keeps, start }));

/** What was left of an edit of that game, here or in a window since gone: null for nothing. (The game itself may be gone by then.) */
export async function leftOf(account: string, id: string): Promise<RealSheet | null> {
  const here = savers.get(`${account}/${id}`);
  return here && waits(here) ? here.state.get().sheet : keepsOf(account, id).take();
}
