import { expect, it } from 'vitest';
import { applyIntent, isHidden } from '../shared/engine';
import { STOCK_CARD_MS } from '../shared/protocol';
import { inPlay, lcg, roomOf } from '../shared/testkit';
import type { PlayerState } from '../shared/types';
import { changesIn, dealt, glideMs, onItsWay, onward, type Glide, type Glides } from './glide';

const AT = 1000;
const start = inPlay([0, 1], lcg(2));
/** Seat 0's hand once it has drawn at AT, of the round `g`. */
const drawn = (g = start): PlayerState => {
  const r = applyIntent(g, 0, { k: 'draw' }, AT);
  if (!r.ok) throw new Error(r.reason);
  return r.state.players[0]!;
};
const ids = (cards: readonly { id: string }[] = []) => cards.map((c) => c.id);
const fresh: Glide = { seat: 0, at: 1, ran: 0 };
const record = (p: PlayerState, at: 1 | 2 | 3 | 'gliding' | 'over'): Glides => new Map([[p.waste.at(-1)!.id, { ...fresh, at }]]);

it('a draw is shown in this window\'s own time: a card off the stock every step, held whole a step, down, gliding, and over', () => {
  const p = drawn();
  expect(p.draw).toEqual({ n: 3, at: AT });
  const DOWN = 3 * STOCK_CARD_MS;
  /** Shown from its first card for `ms`, the group down by the rules once that is `lands`. */
  const after = (ms: number, lands = DOWN, hand = p) => onward(fresh, hand, ms, ms - lands);
  for (const k of [1, 2, 3]) {
    expect(after((k - 1) * STOCK_CARD_MS)).toMatchObject({ at: k, ran: (k - 1) * STOCK_CARD_MS });
    expect(changesIn(after((k - 1) * STOCK_CARD_MS), 3)).toBe(STOCK_CARD_MS);
  }
  expect([STOCK_CARD_MS - 1, -50, DOWN - 1, DOWN, DOWN + glideMs() - 1, DOWN + glideMs()].map((ms) => after(ms).at)).toEqual([1, 1, 3, 'gliding', 'gliding', 'over']);
  expect([changesIn(after(DOWN), 3), changesIn(after(DOWN + glideMs()), 3)]).toEqual([glideMs(), Infinity]);
  // It does not come down before it is down by the rules, nor (the rules having it down) before its last card has been off a step.
  expect([DOWN, DOWN + 80].map((ms) => after(ms, DOWN + 80).at)).toEqual([3, 'gliding']);
  expect([DOWN - 100, DOWN].map((ms) => after(ms, DOWN - 100).at)).toEqual([3, 'gliding']);
  // Once it has come down it stays down, whatever the rules are then said to have.
  expect(onward(after(DOWN), p, 10, -500)).toMatchObject({ at: 'gliding', ran: 10 });
  expect(onward(after(DOWN + glideMs()), p, 10, -500)).toEqual(after(DOWN + glideMs()));
  // Your own draw before the server has answered: its faces are not here, so it does not turn up, however late; and there is nothing to look again for.
  const waits = after(60_000, DOWN, drawn(roomOf(start, 0).game!));
  expect([waits.at, changesIn(waits, 3)]).toEqual([3, Infinity]);
});

it('the cards of a draw off the stock so far are held above it, and the rest still lie on it, all face-down; down, the hand is drawn as it is, the group landing', () => {
  const p = drawn();
  const group = ids(p.waste.slice(-3)); // in the order dealt
  for (const k of [1, 2, 3] as const) {
    const hand = dealt(p, record(p, k));
    expect(ids(hand.held)).toEqual(group.slice(0, k));
    expect(ids(hand.stock)).toEqual([...ids(p.stock), ...group.slice(k).reverse()]); // the next to come off is on top
    expect(hand.waste).toEqual(p.waste.slice(0, -3));
    expect([...hand.held!, ...hand.stock.slice(p.stock.length)].every(isHidden)).toBe(true);
  }
  expect(dealt(p, record(p, 'gliding'))).toEqual({ ...p, landing: 3 });
  for (const lies of [record(p, 'over'), new Map()]) expect(dealt(p, lies)).toBe(p);
  // The record is of that draw and no other: of the round still on screen when the next is dealt, say.
  const other: Glides = new Map([['another', { ...fresh, at: 2 }]]);
  expect([dealt(p, other), onItsWay(other, p)]).toEqual([p, null]);
  expect(onItsWay(record(p, 'gliding'), p)).not.toBeNull();
  expect(onItsWay(record(p, 'over'), p)).toBeNull();
});
