// How a hand notices its moves, measured (lab/notice.ts): on tables built by hand, each state shown as a room would; and
// of a round played back from its log (server/roundlog.ts), the same as was measured of it as it was played.
import { describe, expect, it } from 'vitest';
import { applyIntent, legalDrops } from '../shared/engine';
import { STOCK_CARD_MS } from '../shared/protocol';
import { card, hold, pile, slot, table, work, type Hand } from '../shared/testkit';
import type { GameState, Sent } from '../shared/types';
import { round as simulated } from '../server/simulate';
import { aRoundAtATable } from '../server/testkit';
import { noticed, noticing, pooled, summary, type Notice } from './notice';

const id = (owner: number, face: string) => card(face, owner).id;
/** Work piles with nowhere to go and nothing to take. */
const DEAD = [['S13'], ['C13'], ['H13'], ['D13']];
/** A hand with nothing to do but draw: nines come up, and nothing takes them. */
const IDLE: Hand = { nertz: ['C2'], work: DEAD, stock: ['S9', 'S8', 'S7', 'C9', 'C8', 'C7'] };

/** A table watched from the moment play opens: `does` plays an intent at a time on its clock, and the watch sees what comes of it. */
function watched(opened: GameState) {
  const watch = noticing();
  let state = opened;
  watch.saw(state, 0);
  return {
    does(seat: number, intent: Sent, now: number): void {
      const done = applyIntent(state, seat, intent, now);
      if (!done.ok) throw new Error(done.reason);
      state = done.state;
      watch.saw(state, now);
    },
    of: (seat: number, now = Infinity) => watch.of(seat, now)!,
    state: () => state,
  };
}
const move = (owner: number, face: string, to: Sent & { k: 'move' } extends { to: infer T } ? T : never): Sent => ({ k: 'move', cardId: id(owner, face), count: 1, to }) as Sent;

describe('noticing', () => {
  it('times a move from when it could be made to when the card was taken up for it: or to when it was put down, if it never was', () => {
    const t = watched(table([{ nertz: ['S5'], work: [['H6'], ...DEAD.slice(1)] }, { nertz: ['S5'], work: [['H6'], ...DEAD.slice(1)] }]));
    t.does(0, hold(id(0, 'S5')), 800);
    t.does(0, move(0, 'S5', work(0)), 1100);
    t.does(1, move(1, 'S5', work(0)), 1500);
    expect(t.of(0).moves['nertz-work']).toEqual({ made: [[800, 0]], drew: [], elsewhere: [], gone: [] });
    expect(t.of(1).moves['nertz-work']).toEqual({ made: [[1500, 0]], drew: [], elsewhere: [], gone: [] });
  });

  it('a move waits, its clock standing still, while a finished pile has to be carried to the tray first', () => {
    // Its King finishes the spades; the 5 of clubs under it goes on the 6, but not till the pile is in the tray.
    const t = watched(table([{ nertz: ['C5', 'S13'], work: [['H6'], ...DEAD.slice(1)] }, { nertz: ['D13'] }], { slots: [pile('S12', 0)] }));
    t.does(0, move(0, 'S13', slot(0)), 1000);
    t.does(0, { k: 'clear', slot: 0 }, 5000);
    t.does(0, move(0, 'C5', work(0)), 5800);
    expect(t.of(0).moves['nertz-work']).toEqual({ made: [[800, 0]], drew: [], elsewhere: [], gone: [] });
  });

  it("a move someone else's card takes away is gone, after as long as it was there", () => {
    const hand: Hand = { nertz: ['H2'], work: DEAD };
    const t = watched(table([hand, hand], { slots: [pile('H1', 1)] }));
    t.does(1, move(1, 'H2', slot(0)), 1500);
    expect(t.of(0).moves['nertz-middle']).toEqual({ made: [], drew: [], elsewhere: [], gone: [[1500, 0]] });
    expect(t.of(1).moves['nertz-middle']).toEqual({ made: [[1500, 0]], drew: [], elsewhere: [], gone: [] });
  });

  it('a waste card drawn past is passed up; and the card the draw turns up can be played from when its group is down, not from when the table is next seen', () => {
    const t = watched(table([{ nertz: ['C2'], work: [['H6'], ...DEAD.slice(1)], waste: ['S5'], stock: ['C5', 'C9', 'C10'] }, IDLE]));
    t.does(0, { k: 'draw' }, 900);
    expect(t.of(0).moves['waste-work']).toEqual({ made: [], drew: [[900, 0]], elsewhere: [], gone: [] });
    t.does(0, move(0, 'C5', work(0)), 4000);
    expect(t.of(0).moves['waste-work']).toEqual({ made: [[4000 - (900 + 3 * STOCK_CARD_MS), 0]], drew: [[900, 0]], elsewhere: [], gone: [] });
    expect(t.of(0).gaps).toEqual([3100]);
    expect(t.of(0).idle).toEqual([]); // (it drew with a move to make)
  });

  it('a card that goes out to the middle was played elsewhere, not missed, on its way to a work pile; and the other way about', () => {
    const t = watched(table([{ nertz: ['S1'], work: [['H2'], ...DEAD.slice(1)] }, IDLE]));
    t.does(0, move(0, 'S1', legalDrops(t.state(), 0, id(0, 'S1'), 0).find((to) => to.k === 'felt')!), 700);
    expect(t.of(0).moves['nertz-middle']).toEqual({ made: [[700, 0]], drew: [], elsewhere: [], gone: [] });
    expect(t.of(0).moves['nertz-work']).toEqual({ made: [], drew: [], elsewhere: [[700, 0]], gone: [] });
    const u = watched(table([{ nertz: ['H2'], work: [['S3'], ...DEAD.slice(1)] }, IDLE], { slots: [pile('H1', 1)] }));
    u.does(0, move(0, 'H2', work(0)), 2500);
    expect(u.of(0).moves['nertz-middle']).toEqual({ made: [], drew: [], elsewhere: [[2500, 0]], gone: [] });
    expect(u.of(0).moves['nertz-work']).toEqual({ made: [[2500, 0]], drew: [], elsewhere: [], gone: [] });
  });

  it('counts the actions of its own a move waited through', () => {
    // The nertz 5 goes on the 6, and the waste's 8 on the 9: it plays the 5, then the 8.
    const t = watched(table([{ nertz: ['C2', 'S5'], work: [['H6'], ['D9'], ...DEAD.slice(2)], waste: ['C8'] }, IDLE]));
    t.does(0, move(0, 'S5', work(0)), 1000);
    t.does(0, move(0, 'C8', work(1)), 3500);
    expect(t.of(0).moves['nertz-work'].made).toEqual([[1000, 0]]);
    expect(t.of(0).moves['waste-work'].made).toEqual([[3500, 1]]);
    // One action gone by is not yet a move overlooked: no chance to come back to it has been counted.
    expect(summary(t.of(0)).moves['waste-work'].back).toEqual({ came: 0, chances: 0 });
    // Made after three actions, it was overlooked from the second, and come back to at the second chance after; one that
    // went unmade after three had one chance, not taken.
    const late: Notice = { ...t.of(0), moves: { ...t.of(0).moves, run: { made: [[9000, 3]], drew: [], elsewhere: [], gone: [[7000, 3], [500, 0]] } } };
    expect(summary(late).moves.run.back).toEqual({ came: 1, chances: 3 });
  });

  it('is the same move while the card has somewhere of that kind to go, whatever changes about where', () => {
    const t = watched(table([{ nertz: ['H2'], work: DEAD }, { nertz: ['H1'], work: DEAD }], { slots: [pile('H1', 0)] }));
    t.does(1, move(1, 'H1', legalDrops(t.state(), 1, id(1, 'H1'), 0).find((to) => to.k === 'felt')!), 1000); // (a second pile that takes it)
    t.does(0, move(0, 'H2', slot(1)), 3000);
    expect(t.of(0).moves['nertz-middle']).toEqual({ made: [[3000, 0]], drew: [], elsewhere: [], gone: [] });
  });

  it('whatever is still there to make at a call, or at the end, has gone away then; asked sooner, so far', () => {
    const t = watched(table([{ nertz: ['S5'], work: [['H6'], ...DEAD.slice(1)] }, { nertz: [], work: DEAD }]));
    expect(t.of(0, 500).moves['nertz-work'].gone).toEqual([[500, 0]]);
    t.does(1, { k: 'nertz' }, 2000);
    expect(t.state().status.at).toBe('over');
    expect(t.of(0, 9000).moves['nertz-work']).toEqual({ made: [], drew: [], elsewhere: [], gone: [[2000, 0]] });
  });

  it('keeps the time between one action and the next, and apart those before a draw made with no move to make', () => {
    const t = watched(table([IDLE, IDLE]));
    t.does(0, { k: 'draw' }, 1000);
    t.does(0, { k: 'stuck', on: true }, 1500); // (not an action: no card of theirs moved)
    t.does(0, { k: 'draw' }, 3000);
    expect(t.of(0)).toMatchObject({ gaps: [2000], idle: [2000] });
    expect(t.of(1)).toMatchObject({ gaps: [], idle: [] });
  });

  it('adds up how long its cards waited on a move, each card once, by what it waited for: the nertz card, the middle, or a move it may leave', () => {
    // The nertz 2 goes on the Ace in the middle or on the 3: one card, the nertz card's.
    const nertz = watched(table([{ nertz: ['C2', 'H2'], work: [['S3'], ...DEAD.slice(1)] }, IDLE], { slots: [pile('H1', 1)] }));
    nertz.does(0, move(0, 'H2', slot(0)), 2500);
    expect(nertz.of(0, 2500).waiting).toEqual({ nertz: 2500, middle: 0, optional: 0, watched: 2500, cards: { nertz: 1, middle: 0, optional: 0 } });
    // The waste's 2 goes out to the Ace, or onto the 3: the middle's.
    const middle = watched(table([{ nertz: ['C9'], work: [['S3'], ...DEAD.slice(1)], waste: ['H2'] }, IDLE], { slots: [pile('H1', 1)] }));
    middle.does(0, move(0, 'H2', slot(0)), 1500);
    expect(middle.of(0, 3000).waiting).toEqual({ nertz: 0, middle: 1500, optional: 0, watched: 3000, cards: { nertz: 0, middle: 1, optional: 0 } });
    // The waste's 8 goes on the 9 and nowhere else: a move it may leave.
    const optional = watched(table([{ nertz: ['C2'], work: [['D9'], ...DEAD.slice(1)], waste: ['C8'] }, IDLE]));
    expect(optional.of(0, 4000).waiting).toEqual({ nertz: 0, middle: 0, optional: 4000, watched: 4000, cards: { nertz: 0, middle: 0, optional: 1 } });
  });

  it('watches only the seats it is told to', () => {
    const watch = noticing((seat) => seat === 1);
    watch.saw(table([IDLE, IDLE]), 0);
    expect(watch.of(0, 0)).toBeUndefined();
    expect(watch.of(1, 0)).toBeDefined();
  });
});

describe('summary', () => {
  const none = { made: [], drew: [], elsewhere: [], gone: [] };
  const hand = (run: Notice['moves']['run'], gaps: number[] = [], waiting: Notice['waiting'] = { nertz: 0, middle: 0, optional: 0, watched: 0, cards: { nertz: 0, middle: 0, optional: 0 } }): Notice => ({ moves: { 'nertz-middle': none, 'nertz-work': none, 'top-middle': none, run, 'waste-work': none , split: none }, gaps, idle: [], waiting });

  it('times the moves made apart by whether it went straight to them or made others first, and the rest by how they went', () => {
    const s = summary(
      hand({ made: [[500, 0], [1000, 0], [4000, 0], [3000, 2]], drew: [[300, 0]], elsewhere: [[400, 1]], gone: [[2000, 0], [5000, 2]] }, [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]),
    );
    expect(s.moves.run).toEqual({
      seen: 8,
      made: { n: 3, p50: 1000, p90: 4000 },
      after: { n: 1, p50: 3000, p90: 3000 },
      gone: { n: 2, p50: 2000, p90: 5000 },
      drew: { n: 1, p50: 300, p90: 300 },
      elsewhere: { n: 1, p50: 400, p90: 400 },
      // The move made after two actions was overlooked from the second, and come back to at the one chance after.
      back: { came: 1, chances: 1 },
    });
    expect(s.gap).toEqual({ n: 10, p50: 500, p90: 900 });
    expect(s.idle).toEqual({ n: 0, p50: null, p90: null });
    expect(s.waiting).toEqual({ atOnce: { nertz: null, middle: null, optional: null }, perCard: { nertz: null, middle: null, optional: null } });
  });

  it('gives how many cards were waiting on a move at any moment, on average, and how long each waited', () => {
    const w = summary(hand(none, [], { nertz: 3000, middle: 1000, optional: 0, watched: 2000, cards: { nertz: 2, middle: 0, optional: 0 } })).waiting;
    expect(w).toEqual({ atOnce: { nertz: 1.5, middle: 0.5, optional: 0 }, perCard: { nertz: 1500, middle: null, optional: null } });
  });

  it('of several hands is of every time in them together', () => {
    const both = pooled([hand({ ...none, made: [[100, 0]] }, [1]), hand({ ...none, made: [[300, 1]], drew: [[50, 0]] }, [2])]);
    expect(both.moves.run).toEqual({ made: [[100, 0], [300, 1]], drew: [[50, 0]], elsewhere: [], gone: [] });
    expect(both.gaps).toEqual([1, 2]);
  });
});

describe('of a round played back from its log', () => {
  it('of a round at a table, two people and a bot: what is noticed is what was noticed as it was played', () => {
    const live = noticing();
    const { kept } = aRoundAtATable((room) => live.saw(room.game!, room.kept().played!));
    const { log, ms } = kept[0]!;
    const again = noticed(log!);
    for (const seat of [0, 1, 2]) expect(again.get(seat)).toEqual(live.of(seat, ms));
    expect(again.get(0)!.moves['top-middle'].made).toContainEqual([700, 0]);
  });

  it.each([2, 4])('of a round of %i bots simulated: the same', (n) => {
    const live = noticing();
    const { log, ms, timeout } = simulated(Array.from({ length: n }, () => 'faster' as const), 7, (state, now) => live.saw(state, now));
    expect(timeout).toBe(false);
    const again = noticed(log);
    for (const { seat } of log.seats) expect(again.get(seat)).toEqual(live.of(seat, ms));
  });
});
