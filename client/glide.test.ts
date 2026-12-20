import { expect, it } from 'vitest';
import { applyIntent, isHidden, landsAt } from '../shared/engine';
import { STOCK_CARD_MS } from '../shared/protocol';
import { inPlay, lcg, roomOf } from '../shared/testkit';
import type { PlayerState } from '../shared/types';
import { dealt, glideMs, onItsWay, reached, type Glides } from './glide';

const AT = 1000;
const start = inPlay([0, 1], lcg(2));
/** Seat 0's hand once it has drawn at AT, of the round `g`. */
const drawn = (g = start): PlayerState => {
  const r = applyIntent(g, 0, { k: 'draw' }, AT);
  if (!r.ok) throw new Error(r.reason);
  return r.state.players[0]!;
};
const ids = (cards: readonly { id: string }[] = []) => cards.map((c) => c.id);
const at = (p: PlayerState, now: number, from = AT) => reached(p, p.draw!, now, from).at;
const record = (p: PlayerState, at: 1 | 2 | 3 | 'gliding' | 'over'): Glides => new Map([[p.seat, { card: p.waste.at(-1)!.id, from: AT, at }]]);

it('a group in flight is dealt out by the round\'s clock: a card off the stock every step, held whole a step, down at its time, gliding, and over', () => {
  const p = drawn();
  expect(p.draw).toEqual({ n: 3, at: AT });
  for (const k of [1, 2, 3]) expect(reached(p, p.draw!, AT + (k - 1) * STOCK_CARD_MS, AT)).toEqual({ at: k, next: AT + k * STOCK_CARD_MS });
  expect(at(p, AT + STOCK_CARD_MS - 1)).toBe(1);
  expect(at(p, AT - 50)).toBe(1); // (the first card is off when the draw is seen)
  const down = landsAt(p.draw!);
  expect(at(p, down - 1)).toBe(3);
  expect(reached(p, p.draw!, down, AT)).toEqual({ at: 'gliding', next: down + glideMs() });
  expect(at(p, down + glideMs() - 1)).toBe('gliding');
  expect(reached(p, p.draw!, down + glideMs(), AT)).toEqual({ at: 'over', next: Infinity });
  // The cards leave from when the draw was first seen here; the group lands by the draw's own time (your own draw's is the server's, once it answers).
  const answered = { ...p, draw: { n: 3, at: AT + 80 } };
  expect([STOCK_CARD_MS, 3 * STOCK_CARD_MS, 80 + 3 * STOCK_CARD_MS].map((ms) => at(answered, AT + ms))).toEqual([2, 3, 'gliding']);
  // Seen a little late, its cards still leave a step apart from then, and it is down a step after the last of them.
  expect([down, AT + 100 + 3 * STOCK_CARD_MS].map((now) => at(p, now, AT + 100))).toEqual([3, 'gliding']);
  // Your own draw before the server has answered: its faces are not here, so it does not turn up, however late.
  expect(at(drawn(roomOf(start, 0).game!), AT + 60_000)).toBe(3);
});

it('the cards of a draw off the stock so far are held above it, and the rest still lie on it, all face-down; down, the hand is drawn as it is', () => {
  const p = drawn();
  const group = ids(p.waste.slice(-3)); // in the order dealt
  for (const k of [1, 2, 3] as const) {
    const hand = dealt(p, record(p, k));
    expect(ids(hand.held)).toEqual(group.slice(0, k));
    expect(ids(hand.stock)).toEqual([...ids(p.stock), ...group.slice(k).reverse()]); // the next to come off is on top
    expect(hand.waste).toEqual(p.waste.slice(0, -3));
    expect([...hand.held!, ...hand.stock.slice(p.stock.length)].every(isHidden)).toBe(true);
  }
  for (const lies of [record(p, 'gliding'), record(p, 'over'), new Map()]) expect(dealt(p, lies)).toBe(p);
  // The record is of that draw and no other: of the round still on screen when the next is dealt, say.
  const other: Glides = new Map([[0, { card: 'another', from: AT, at: 2 }]]);
  expect([dealt(p, other), onItsWay(other, p)]).toEqual([p, null]);
  expect(onItsWay(record(p, 'gliding'), p)).not.toBeNull();
  expect(onItsWay(record(p, 'over'), p)).toBeNull();
});
