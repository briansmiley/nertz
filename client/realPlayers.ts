// The players of a real game (client/Real.tsx): who is offered for one being written and in what order, whether taking
// one out is asked about first, and what each comes to.
import { cleanName } from '../shared/protocol';
import { MAX_REAL_SCORE, type RealLine, type RealPerson, type RealRounds } from '../shared/types';
import type { Offer } from './Combo';

/** Those of these what is typed is in: in their name, and after them in their handle (of two of one name, it is what tells them apart). */
export function found<T extends { name: string; handle?: string }>(people: T[], typed: string): T[] {
  const it = typed.trim().toLowerCase();
  const named = people.filter((p) => p.name.toLowerCase().includes(it));
  return [...named, ...people.filter((p) => p.handle?.includes(it) && !named.includes(p))];
}

/** Those of these of this name, in any case. */
export const called = <T extends { name: string }>(name: string, players: T[]): T[] => players.filter((p) => p.name.toLowerCase() === name.toLowerCase());

/** These as offered: you said to be you, and one of a name another has too told apart by their handle. */
export function offered(people: RealPerson[]): Offer[] {
  const names = new Map<string, number>();
  for (const { name } of people) names.set(name.toLowerCase(), (names.get(name.toLowerCase()) ?? 0) + 1);
  return people.map(({ who, name, handle, you }) => ({ who, name, handle, ...(you ? { note: 'you' } : names.get(name.toLowerCase())! > 1 && { note: handle }) }));
}

/**
 * These with those of your real games (`games`, the latest first) before the rest, whoever was in the last of them
 * first, and after you: of many, they are the likeliest to be at the table again. Otherwise in the order they came in.
 */
export function latestFirst(people: RealPerson[], games: Pick<RealLine, 'players'>[]): RealPerson[] {
  /** The latest game each was in, by its place among them. */
  const last = new Map<string, number>();
  games.forEach((g, i) => g.players.forEach((p) => p.handle && !last.has(p.handle) && last.set(p.handle, i)));
  const at = (k: RealPerson): number => (k.you ? -1 : (last.get(k.handle) ?? games.length));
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
  const those = found(free, typed);
  const some = those.length > OFFERED + 1 ? OFFERED : those.length;
  const guest = cleanName(typed);
  return { offers: [...those.slice(0, some), ...(guest ? [{ name: guest, note: 'guest' }] : [])], more: those.length - some };
}

/** The score that is typed, or pasted (with either minus, and spaces around it): none (null) for nothing at all, and undefined for what is not one, or not one yet (a minus alone). */
export function scoreOf(typed: string): number | null | undefined {
  if (typed === '') return null;
  const n = /^\s*[-\u2212]?\d+\s*$/.test(typed) ? Number(typed.replace('\u2212', '-')) + 0 : NaN; // (+ 0: no minus nought)
  return Math.abs(n) <= MAX_REAL_SCORE ? n : undefined;
}

/** Whether the player at `seat` has a score in any round: taken out, there is something to lose. */
export const hasScore = (rounds: RealRounds, seat: number): boolean => rounds.some((r) => r[seat] != null);

/** What the player at `seat` comes to: their total, or (`average`) that over the rounds they have a score in, none for one with no score at all. */
export function comesTo(rounds: RealRounds, seat: number, average: boolean): number | null {
  const scores = rounds.flatMap((r) => r[seat] ?? []);
  const total = scores.reduce((sum, n) => sum + n, 0);
  return average ? (scores.length ? total / scores.length : null) : total;
}

/** The best of what they come to (`comesTo`), once those with a score differ: null before, and whoever has none is no part of it. */
export function bestOf(rounds: RealRounds, players: number, average: boolean): number | null {
  const reached = Array.from({ length: players }, (_, seat) => (hasScore(rounds, seat) ? comesTo(rounds, seat, average)! : null)).filter((n) => n !== null);
  return new Set(reached).size > 1 ? Math.max(...reached) : null;
}
