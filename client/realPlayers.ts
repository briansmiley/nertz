// The players of a real game (client/Real.tsx): who is offered for one being written and in what order, whether taking
// one out is asked about first, and what each comes to.
import { cleanName } from '../shared/protocol';
import type { RealGame, RealRounds } from '../shared/types';
import type { Offer } from './Combo';

/** Someone with an account, who can be put in a game. */
export interface Known {
  name: string;
  handle: string;
}

/** Whether what is typed is in that name. */
export const named = (name: string, typed: string): boolean => name.toLowerCase().includes(typed.trim().toLowerCase());

/** Those of these of this name, in any case. */
export const called = <T extends { name: string }>(name: string, players: T[]): T[] => players.filter((p) => p.name.toLowerCase() === name.toLowerCase());

/**
 * These with those of your real games (`games`, the latest first) before the rest, whoever was in the last of them
 * first: of many, they are the likeliest to be at the table again. Otherwise in the order they came in.
 */
export function latestFirst(people: Known[], games: RealGame[]): Known[] {
  /** The latest game each was in, by its place among them. */
  const last = new Map<string, number>();
  games.forEach((g, i) => g.players.forEach((p) => p.handle && !last.has(p.handle) && last.set(p.handle, i)));
  const at = (k: Known): number => last.get(k.handle) ?? games.length;
  return [...people].sort((a, b) => at(a) - at(b));
}

/** The most of those you know that are offered at once over the sheet (but for one more, sooner than say there is one more): typing narrows them. */
export const OFFERED = 8;

/**
 * Who is offered as another player, of `free` (who you know and are not on the sheet yet) and what is `typed`: those
 * of them it is in, no more than are offered at once (`more`: how many besides), and after them a guest by that name.
 * So a guest can be added whoever is on the sheet already, and whether or not there is anyone to offer.
 */
export function toAdd(free: Offer[], typed: string): { offers: Offer[]; more: number } {
  const found = free.filter((k) => named(k.name, typed));
  const some = found.length > OFFERED + 1 ? OFFERED : found.length;
  const guest = cleanName(typed);
  return { offers: [...found.slice(0, some), ...(guest ? [{ name: guest, note: 'guest' }] : [])], more: found.length - some };
}

/** Whether the player at `seat` has a score in any round: taken out, there is something to lose. */
export const hasScore = (rounds: RealRounds, seat: number): boolean => rounds.some((r) => r[seat] != null);

/** What the player at `seat` comes to: their total, or (`average`) that over the rounds they have a score in, none for one with no score at all. */
export function comesTo(rounds: RealRounds, seat: number, average: boolean): number | null {
  const scores = rounds.flatMap((r) => r[seat] ?? []);
  const total = scores.reduce((sum, n) => sum + n, 0);
  return average ? (scores.length ? total / scores.length : null) : total;
}
