// What is up, worked out here and nowhere else: from the address (client/address.ts), the table this window is at
// (client/net.ts) and who is signed in (client/account.ts). Whatever needs to know reads this.
import { signedIn, useAccount, waysIn, type Signed } from './account';
import { addressIn, decksIn, useAddress, type Address } from './address';
import { reachOf, useNet, type NetState } from './net';
import { useRemembered } from './who';

/**
 * The sides of the home page's pad: the form, the way in, your page, on it who you follow or who follows you, a real
 * game or all of yours, someone else's page; and for a page or the way in, until the server says who is signed in, loading (`wait`).
 */
export type Side = 'form' | 'in' | 'page' | 'following' | 'followers' | 'real' | 'games' | 'theirs' | 'wait';

/**
 * How deep in each side is, by where it is opened from (and back goes to): the form, and loading, at the top; the way
 * in from the form; your page from either; who you follow or who follows you, and all your real games, from your page;
 * a real game from your page or all of them; someone else's page from a list or a real game.
 */
const DEPTH: Record<Side, number> = { form: 0, wait: 0, in: 1, page: 2, following: 3, followers: 3, games: 3, real: 4, theirs: 5 };

/** Which way the pad turns over from `from` to `to`: deeper, -1 (its right edge lifted, over to the left); back out, 1; as deep, 0 (no turn). */
export const turnWay = (from: Side, to: Side): -1 | 0 | 1 => Math.sign(DEPTH[from] - DEPTH[to]) as -1 | 0 | 1;

/** The home page, its pad turned to `side`: of someone else's page, whose; of a real game, which kept one (none: the one being written). */
export type HomeView = { k: 'home'; side: Exclude<Side, 'theirs' | 'real'> } | { k: 'home'; side: 'theirs'; handle: string } | { k: 'home'; side: 'real'; game: string | null };

/** A table; the decks page; the home page; or nothing yet (`wait`), while a reload at a table sits back down. */
export type View = { k: 'wait' } | { k: 'table' } | { k: 'decks' } | HomeView;

/**
 * What is up. A table, whatever the address says. Else by the address: the decks page; someone's page, on the home
 * page's pad (yours, on it who you follow or who follows you or a real game, or someone else's, for you signed in; otherwise the way in, which comes back
 * to it); the way in; or the form. `remembered`: this browser knows who was signed in here last. With no server to ask, a page is no one's.
 */
export function view(at: Address, net: Pick<NetState, 'room' | 'status' | 'offline'>, account: Signed, remembered = false): View {
  if (net.room) return { k: 'table' };
  // (A reload at a table sits straight back down: nothing of the home page meanwhile, unless it cannot.)
  if (net.status === 'rejoining') return { k: 'wait' };
  if (decksIn(at.path)) return { k: 'decks' };
  const page = reachOf(net).server ? addressIn(at.path) : null;
  // (Whose page it is, yours or not, and whether there is a way in, is not known until the server says who is signed in.
  // But the real game being written is in this browser, under whoever was signed in here last.)
  if (page?.list === 'real' && !page.game && account === 'unknown' && remembered) return { k: 'home', side: 'real', game: null };
  if ((page || at.wayIn) && account === 'unknown') return { k: 'home', side: 'wait' };
  const you = signedIn(account);
  if (page && you) {
    if (page.handle !== you.handle) return { k: 'home', side: 'theirs', handle: page.handle };
    return page.list === 'real' ? { k: 'home', side: 'real', game: page.game ?? null } : { k: 'home', side: page.list ?? 'page' };
  }
  return { k: 'home', side: (page || at.wayIn) && waysIn(account) ? 'in' : 'form' };
}

export const useView = (): View => view(useAddress(), useNet(), useAccount(), !!useRemembered());
