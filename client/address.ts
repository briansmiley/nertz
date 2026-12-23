// The address, and the one place it is written. `/u/<handle>` is someone's page (yours or anyone's, on the home page's
// pad turned over), `/u/<handle>/following` who they follow, `/u/<handle>/followers` who follows them, and
// `/u/<handle>/real` the real game being written down, `/u/<handle>/real/<id>` one kept, `/u/<handle>/games` all of
// them (yours alone to see: on anyone else's it is their page),
// `/decks` your deck style (the backs and faces of your cards: a page of its own, `decksIn`), and anything else is no
// one's: home, with `?room=` the table this window is at, or was sent a link to. What is up is worked out from it in
// client/view.ts, and the service worker keeps the page at every address made here (public/sw.js). The address itself is
// never copied: it is read from `location` whenever it is wanted, and whoever wants it is told when it changes, by going
// to a page or back, or by the browser's own back. All that is kept is the table this window is at, which client/net.ts
// reports through `setRoom`, so that the browser's back or forward at a table can put the table's address back.
import { useSyncExternalStore } from 'react';
import { handleOf, isRoomCode } from '../shared/protocol';
import { signal } from './store';

/** A list on someone's page: who they follow, or who follows them. */
export type List = 'following' | 'followers';

/** What of a page the address is at, under it: one of its lists, a real game (`game`: a kept one, by its id), or all of them. */
export type Under = List | 'real' | 'games';

/** Where the address is: whose page, and what of it, if anything. */
export interface Addressed {
  handle: string;
  list: Under | null;
  game?: string;
}

/** Where `path` is (`/u/<handle>`, in any case, and `/following`, `/followers`, `/games`, `/real` or `/real/<id>` after it), if it is a page. */
export function addressIn(path: string): Addressed | null {
  const [, at, list, real, game] = /^\/u\/([^/]+)(?:\/(following|followers|games)|\/(real)(?:\/(\w+))?)?\/?$/.exec(path) ?? [];
  const handle = at ? handleOf(at) : null;
  return handle ? { handle, list: ((list ?? real) as Under | undefined) ?? null, ...(game && { game }) } : null;
}

const pathOf = ({ handle, list, game }: Addressed): string => `/u/${handle}${list ? `/${list}` : ''}${game ? `/${game}` : ''}`;

/** Whether `path` is the decks page (`/decks`, in any case): your deck style. */
export const decksIn = (path: string): boolean => /^\/decks\/?$/i.test(path);

/** The table named in the address, if any: the link someone was sent, or the table this window is at. */
export const roomInUrl = (): string => roomIn(location.search);

/**
 * The table a link (`https://…/?room=ABCD`, or only its query) names, if any, even among other words: a pasted invite
 * link, say, or a message with one in it.
 */
export function roomIn(text: string): string {
  for (const word of text.split(/\s+/)) {
    const query = word.slice(word.indexOf('?') + 1).split('#')[0]!;
    const code = (new URLSearchParams(query).get('room') ?? '').trim().toUpperCase();
    if (isRoomCode(code)) return code;
  }
  return '';
}

/** The link to table `code`, to send someone. */
export const linkTo = (code: string): string => `${location.origin}/?room=${code}`;

/** This very address, for somewhere else to come back to. */
export const here = (): string => location.pathname + location.search;

/** Off the site, to `url`. */
export const leaveFor = (url: string): void => location.assign(url);

const { tell: changed, on: subscribe } = signal();

/** Marks an address gone to from here, so that coming back from it is the browser's own back. */
const FROM_HERE = 'nertz.from-here';
/**
 * Marks the way in (the home page's pad turned to signing in), gone to from here like a page: it has no address of its
 * own, so Google comes back to the one it was turned to at (an invite link stays one).
 */
const WAY_IN = 'nertz.way-in';
const fromHere = (): boolean => history.state === FROM_HERE || history.state === WAY_IN;

/** What the address says: its path, and whether it is the way in. */
export interface Address {
  path: string;
  wayIn: boolean;
}

export function useAddress(): Address {
  const path = useSyncExternalStore(subscribe, () => location.pathname);
  const wayIn = useSyncExternalStore(subscribe, () => history.state === WAY_IN);
  return { path, wayIn };
}

/** Goes to `path`, from here: the browser's back comes back. */
function go(path: string, mark = FROM_HERE): void {
  history.pushState(mark, '', path);
  changed();
}

/**
 * Goes to `handle`'s page (or what is under it: a list, or a real game), from here: the browser's back comes back.
 * Already there (pressed again while the pad turns to it), it stays, so one back still leaves it.
 */
export function showPage(handle: string, list: Under | null = null, game?: string): void {
  const path = pathOf({ handle, list, game });
  if (location.pathname !== path) go(path);
}

/** From one of a page's lists to its other, in its place: back still leaves the lists, not the other one. */
export function switchList(list: List): void {
  const at = addressIn(location.pathname);
  if (!at?.list || at.list === 'real' || at.list === 'games' || at.list === list) return;
  history.replaceState(history.state, '', pathOf({ ...at, list }));
  changed();
}

/** The real game being written is kept, as `game`: its own address in the place of the sheet's, where that is up. */
export function keptAs(game: string): void {
  const at = addressIn(location.pathname);
  if (at?.list !== 'real' || at.game) return;
  history.replaceState(history.state, '', pathOf({ ...at, game }));
  changed();
}

/** Goes to the decks page, from here (unless already on it): the browser's back comes back. */
export function showDecks(): void {
  if (!decksIn(location.pathname)) go('/decks');
}

/** Turns to the way in, from here (unless already at it): the browser's back comes back. */
export function showWayIn(): void {
  if (history.state !== WAY_IN) go(here(), WAY_IN);
}

/** Signed in as `handle`, at the way in: their page in its place, so that back from it is still back from here. */
export function cameIn(handle: string): void {
  if (typeof history === 'undefined' || history.state !== WAY_IN) return;
  history.replaceState(FROM_HERE, '', pathOf({ handle, list: null }));
  changed();
}

/** Your page's address, once you have moved it from `was` to `now`: followed where it is up, as if it had been there all along. */
export function moved(was: string, now: string): void {
  const at = addressIn(location.pathname);
  if (at?.handle !== was) return;
  history.replaceState(history.state, '', pathOf({ ...at, handle: now }));
  changed();
}

/**
 * Back: the browser's own back where this address was gone to from here, else the address made `to`'s page in its
 * place, the home page for none (a page opened in a tab of its own, or by a link, has nothing here to go back to).
 */
export function goBack(to: string | null = null): void {
  if (fromHere()) return history.back();
  history.replaceState(null, '', to ? pathOf({ handle: to, list: null }) : '/');
  changed();
}

/** Off `handle`'s page, if it is up. */
export function leavePage(handle: string): void {
  if (addressIn(location.pathname)?.handle === handle) goBack();
}

/** The table this window is at, if it is one to come back to (client/net.ts `keep`). */
let table: string | null = null;

/**
 * The table this window is at is `code` (a link to share, and where a reload sits back down), or with null none any
 * more. Only `room` is the table's: anything else in the address's query (a set-up deal) stays as it was. While it is at
 * one, the address is that table's: no page's, and wherever the browser's back or forward lands, put back (`landed`).
 */
export function setRoom(code: string | null): void {
  table = code;
  if (typeof history === 'undefined') return;
  const query = new URLSearchParams(location.search);
  if (code) query.set('room', code);
  else query.delete('room');
  const q = query.toString(); // (not `query.size`: Safari has it only from 17)
  history.replaceState(null, '', q ? `/?${q}` : '/');
  changed();
}

/** Marks an entry of the same address, for the browser's back to put away what is laid over the table (`layOver`). */
const LAID = 'nertz.laid-over';

/**
 * Something laid over the table, which the browser's back puts away (`close`) as it would leave a page: an entry of
 * this same address for back to take. Put away any other way (what this returns), that entry is taken back with it.
 */
export function layOver(close: () => void): () => void {
  history.pushState(LAID, '', here());
  window.addEventListener('popstate', close);
  return () => {
    window.removeEventListener('popstate', close);
    if (history.state === LAID) history.back();
  };
}

/** How many things there are in this window that would be lost with it. */
let holds = 0;
const askFirst = (e: BeforeUnloadEvent): void => e.preventDefault();
/** Has the browser ask before this window goes, until it is let go of (what this returns) by everyone who holds it. */
export function holdWindow(): () => void {
  if (!holds++) addEventListener('beforeunload', askFirst);
  return () => void (--holds || removeEventListener('beforeunload', askFirst));
}

/** The page held (`holdPage`), and what is told of the browser leaving it. */
let holding: { path: string; left: () => void } | null = null;

/** Holds the window, and it at the page it is on, for something there that would be lost: the browser's back (or forward) comes to nothing but `left`, until it is let go of (what this returns). */
export function holdPage(left: () => void): () => void {
  const mine = (holding = { path: here(), left });
  const free = holdWindow();
  return () => (free(), void (holding === mine && (holding = null)));
}

/**
 * The browser's back or forward has landed on another address. At a table that address is put back as the table's:
 * left as it landed, it would name a page with the table still up, and a reload would go there instead of sitting
 * back down. Off a page that is held, that page is put back, to be gone back from once it is let go of.
 */
const landed = (): void => {
  if (table) return setRoom(table);
  if (!holding) return changed();
  history.pushState(FROM_HERE, '', holding.path);
  holding.left();
};
if (typeof window !== 'undefined') window.addEventListener('popstate', landed);
