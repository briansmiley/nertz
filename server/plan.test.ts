// The planner goes only by what a person in its seat is shown: of the waste, its top card.
import { describe, expect, it } from 'vitest';
import type { Card, GameState, Suit } from '../shared/types';
import { plan } from './plan';

const card = (suit: Suit, rank: number): Card => ({ id: `${suit}${rank}`, owner: 0, suit, rank });
/** Seat 0 with one card on each work pile, a nertz top with nowhere to go, `waste` (top last), and diamonds in the middle up to the 3. */
const view = (waste: Card[], mine: Partial<GameState['players'][number]> = {}): GameState => ({
  players: [
    {
      seat: 0,
      nertz: [card('C', 13)],
      work: [card('H', 10), card('S', 13), card('H', 13), card('D', 13)].map((c) => ({ cards: [c], down: 0 })),
      stock: [],
      waste,
      draw: null,
      stuck: false,
      holding: null,
      ...mine,
    },
  ],
  status: { at: 'play' },
  slots: [{ cards: [card('D', 1), card('D', 2), card('D', 3)], at: { x: 0, y: 0, r: 0 } }, null, null, null],
  tray: [],
  reshuffles: 0,
  roomy: true,
});

describe('plan', () => {
  it('does not move the top of the waste for the sake of the card under it, which nobody is shown', () => {
    // (The 9 of spades goes on the 10 of hearts and gains nothing: only the 4 of diamonds under it would, out to the middle.)
    expect(plan(view([card('D', 4), card('S', 9)]), 0, true)).toBeNull();
  });

  it('counts nothing after its last nertz card: off that pile it calls Nertz, and the round is over', () => {
    // (The 3 of spades goes on the 4 of diamonds, the quickest way off its pile, and from there out to the middle: one more point, if there is time to make it.)
    const hand = (nertz: Card[]) => view([], { nertz, work: [card('D', 4), card('S', 13), card('H', 13), card('C', 13)].map((c) => ({ cards: [c], down: 0 })) });
    const at = (nertz: Card[]): GameState => ({ ...hand(nertz), slots: [{ cards: [card('S', 1), card('S', 2)], at: { x: 0, y: 0, r: 0 } }, null, null, null] });
    expect(plan(at([card('C', 12), card('S', 3)]), 0, true)).toEqual({ card: card('S', 3), count: 1, to: 0 });
    expect(plan(at([card('S', 3)]), 0, true)).toEqual({ card: card('S', 3), count: 1 });
  });

  it('plays the top of the waste when that gains something itself', () => {
    expect(plan(view([card('S', 9), card('D', 4)]), 0, true)).toMatchObject({ card: { id: 'D4' }, count: 1 });
  });
});
