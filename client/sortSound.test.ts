// The sound of each player's cards sorted out to them at the end of a round: one whisper per card as it lands (none
// for none), timed by the very schedule the canvas draws the cards' flights to.
import { describe, expect, it } from 'vitest';
import type { Card, GameState, RoundScore } from '../shared/types';
import { FAST, frameAt, gatherOrder, LAND_MS, sortAt, sortings, TIMING, turnsOf, type Mover, type Plan } from './Finale';

const card = (owner: number, i: number): Card => ({ id: `${owner}.${i}`, owner, suit: 'S', rank: (i % 13) + 1 });
const cards = (owner: number, n: number): Card[] => Array.from({ length: n }, (_, i) => card(owner, i));

/** Three players: seat 0 got 9 cards to the middle (5 still in a slot, 4 in a finished pile), seat 1 got 2, seat 2 none. */
const game = {
  players: [{ seat: 0 }, { seat: 1 }, { seat: 2 }],
  slots: [{ cards: [...cards(0, 5), ...cards(1, 2)] }, null],
  tray: [cards(0, 9).slice(5)],
} as unknown as GameState;
const scores: RoundScore[] = [
  { seat: 0, played: 9, nertzLeft: 0, delta: 9 },
  { seat: 1, played: 2, nertzLeft: 3, delta: -4 },
  { seat: 2, played: 0, nertzLeft: 5, delta: -10 },
];

describe('the sorting schedule', () => {
  it('gathers the lowest score first and the best last', () => {
    expect(gatherOrder([9, -4, -10])).toEqual([2, 1, 0]);
    expect(gatherOrder([1, 1, 0])).toEqual([1, 1, 0]);
  });

  it('gives players with the same score one turn between them', () => {
    expect(gatherOrder([5, -2, 5, -2, 7])).toEqual([1, 0, 1, 0, 2]);
    expect(turnsOf(gatherOrder([5, -2, 5, -2, 7]))).toBe(3);
    expect(turnsOf(gatherOrder([3, 3, 3]))).toBe(1);
    expect(turnsOf(gatherOrder([9, -4, -10]))).toBe(3);
    expect(turnsOf([])).toBe(0);
  });

  it("lands tied players' cards at the same times", () => {
    const tied = { ...game, slots: [{ cards: [...cards(0, 4), ...cards(1, 4), ...cards(2, 3)] }, null], tray: [] } as unknown as GameState;
    const even: RoundScore[] = [
      { seat: 0, played: 4, nertzLeft: 0, delta: 4 },
      { seat: 1, played: 4, nertzLeft: 0, delta: 4 },
      { seat: 2, played: 3, nertzLeft: 2, delta: -1 },
    ];
    const [a, b, c] = sortings(tied, even, false);
    expect(a!.lands).toEqual(b!.lands);
    const from = sortAt(0, false);
    expect(c!.lands[0]).toBe(from + LAND_MS); // the lower score first
    expect(a!.lands[0]).toBe(from + 1 * TIMING.sortEach + LAND_MS); // then the two together, in the second (and last) turn
  });

  it("lands each player's own cards, in their turn", () => {
    const [a, b, c] = sortings(game, scores, false);
    expect([a!.lands.length, b!.lands.length, c!.lands.length]).toEqual([9, 2, 0]);
    const from = sortAt(1, false);
    expect(b!.lands[0]).toBe(from + 1 * TIMING.sortEach + LAND_MS); // second to be gathered
    expect(a!.lands[0]).toBe(from + 2 * TIMING.sortEach + LAND_MS); // the best, last
    expect(a!.lands).toEqual([...a!.lands].sort((x, y) => x - y));
    expect(a!.lands.at(-1)! - a!.lands[0]!).toBeLessThan(TIMING.sortEach);
    // On a phone the table is cleared first: everything later by just that much.
    const [phone] = sortings(game, scores, true);
    expect(phone!.lands[0]! - a!.lands[0]!).toBe(sortAt(1, true) - from);
  });

  it('comes twice as soon when the end of the round plays fast, every landing', () => {
    const slow = sortings(game, scores, true);
    const fast = sortings(game, scores, true, FAST);
    expect(fast.map((s) => s.lands)).toEqual(slow.map((s) => s.lands.map((at) => at / FAST)));
  });

  it('is when the canvas puts each card down on its pile', () => {
    const [sorted] = sortings(game, scores, false);
    const of = 9;
    const pile = { seat: 0, x: 0, y: 0, w: 40, h: 56, total: of, label: { x: 0, y: 0, w: 1, h: 1 }, side: 'below' as const };
    const movers = Array.from({ length: of }, (_, k): Mover => ({ id: `${k}`, owner: 0, x: 0, y: 0, angle: 0, radius: 0, spin: 0, delay: 0, tray: false, pile: 0, k, of, tilt: 0, rot0: 0 }));
    const plan = { area: { x: 0, y: 0, w: 100, h: 100 }, movers, sortAt: sortAt(1, false), piles: [pile], w: 40, h: 56, scale: 1, cx: 50, cy: 50, rx: 10, ry: 10 } as unknown as Plan;
    sorted!.lands.forEach((t, k) => {
      expect(frameAt(plan, 'sort', t - 1, 0, [2]).landed[0]).toBe(k);
      expect(frameAt(plan, 'sort', t, 0, [2]).landed[0]).toBe(k + 1);
    });
  });
});
