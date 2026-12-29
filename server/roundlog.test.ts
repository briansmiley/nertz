// A round's log (server/roundlog.ts) is all of the round: played back, it comes to the cards the room had. (That what is
// measured of it played back is what was measured of it as it was played: lab/notice.test.ts.)
import { describe, expect, it, vi } from 'vitest';
import { deal, scoreRound } from '../shared/engine';
import { hold, rig, seeded, toPlay } from '../shared/testkit';
import type { GameState } from '../shared/types';
import { LOG_BYTES, RESHUFFLE_WAIT_MS } from './room';
import { cameToSoon, faces, logOf, renamed, replay, type Ended, type Entry, type Settled } from './roundlog';
import type { RoundRecord } from './rounds';
import { round as simulated } from './simulate';
import { aRoundAtATable, FakeConn, roomWith, startRound } from './testkit';

describe("a round's log", () => {
  it('of a round at a table, two people and a bot: played back it ends as the room had it', async () => {
    const { room, kept } = aRoundAtATable();
    expect(room.phase).toBe('results');
    const { log } = kept[0]!;
    const did = (seat: number | null) => log!.events.filter(([, s]) => s === seat).map(([, , d, refused]) => (typeof refused === 'string' ? `${d.k}: refused` : d.k));
    expect(log).toMatchObject({ size: 3, seats: [{ seat: 0, account: 'ada', bot: null }, { seat: 1, account: null, bot: null }, { seat: 2, account: null, bot: 'fast' }] });
    expect(log!.dealt.status).toEqual({ at: 'play' });
    expect(did(0)).toEqual(['here', 'hold', 'move', 'stuck', 'nertz'].slice(1));
    expect(did(1).slice(0, 9)).toEqual(['draw', 'hold', 'move: refused', 'judged', 'hold', 'tried', 'judged', 'release', 'lag']);
    expect(did(1).slice(9)).toEqual(['paused', 'stuck', 'heard']);
    expect(did(2)).toEqual(expect.arrayContaining(['hold', 'move', 'draw', 'stuck']));
    expect(did(null)).toEqual(['resumed', 'settled', 'unheard']);
    expect(log!.events.find(([, , d]) => d.k === 'nertz')![2]).toEqual({ k: 'nertz', unheard: [1] });

    // Every move, taken or refused, says where its card was; the round's reshuffles go with it.
    const moves = log!.events.filter(([, , d]) => d.k === 'move');
    expect(moves.every((e) => e.length === 5 && e[4] !== null)).toBe(true);
    expect(moves.filter(([, seat]) => seat !== 2).slice(0, 2).map(([, seat, , refused, from]) => [seat, refused === null, from])).toEqual([
      [0, true, { k: 'work', i: 0 }],
      [1, false, { k: 'work', i: 3 }],
    ]);
    expect(kept[0]!.reshuffles).toBe(room.game!.reshuffles);
    // Each card is named by its face, its deck's seat first, everywhere in the log and in the snipes: no random id is left.
    expect([...faces(log!.dealt).keys()].every((name) => /^[0-2]:(A|[2-9]|10|J|Q|K)[SHDC]$/.test(name))).toBe(true);
    expect(log!.events.find(([, seat, d]) => seat === 0 && d.k === 'move')![2]).toMatchObject({ cardId: '0:AS' });
    const kept0 = JSON.stringify(kept[0]);
    expect([...faces(room.game!).keys()].filter((id) => kept0.includes(`"${id}"`))).toEqual([]);

    const states = replay(log!);
    expect(states).toHaveLength(log!.events.length + 1);
    expect(states.at(-1)!.state).toEqual(renamed(room.game, faces(room.game!))); // (play itself keeps the random ids)
    expect(room.game!.status).toMatchObject({ at: 'over', end: { by: 'nertz', seat: 0 } });
    expect(log!.events.filter(([, , d]) => d.k === 'tried' || d.k === 'judged').map(([, , d]) => d)).toMatchObject([{ k: 'judged', held: '1:5D', at: 0, snipe: null }, { k: 'tried', held: '1:AH' }, { k: 'judged', held: '1:AH', snipe: null }]);
    expect(await cameToSoon(log!, { ending: 'nertz', reshuffles: 1, hands: kept[0]!.hands })).toMatchObject({ end: { by: 'nertz', seat: 0 }, reshuffles: 1 });
  });

  it('of before SMI-715, its piles named by their slots and a take of the card under a group by when that was drawn, plays back the same', () => {
    const opened = toPlay(deal([0, 1], seeded(5)));
    const dealt = renamed(opened, faces(opened));
    const p = dealt.players[0]!;
    const events = (to: unknown, named: object): unknown[] => [
      [100, 0, { k: 'draw' }, null],
      [700, 0, { k: 'draw' }, null],
      [1300, 0, { k: 'hold', cardId: p.stock.at(-3)!.id, ...named }, null],
      [1400, 0, { k: 'release' }, null],
      [1500, 1, { k: 'move', cardId: 'no such card', count: 1, to }, 'You do not have that card', null],
    ];
    const then = logOf(dealt, events({ k: 'slot', i: 0 }, { callsOff: 700 }), LOG_BYTES);
    const now = logOf(dealt, events({ k: 'pile', ace: 'x' }, {}), LOG_BYTES);
    const [a, b] = [replay(then!), replay(now!)];
    expect(a.map((x) => x.state)).toEqual(b.map((x) => x.state));
    expect(a.map(({ state }) => state.players[0]!.waste.length)).toEqual([0, 3, 6, 3, 3, 3]); // (called off, 90 ms after it was down)
  });

  it.each([2, 4])('of a round of %i bots simulated: played back it ends as it was played', (n) => {
    let last: GameState | null = null;
    const { log, timeout } = simulated(Array.from({ length: n }, () => 'faster' as const), 7, (state) => (last = state));
    expect(timeout).toBe(false);
    expect(replay(log).at(-1)!.state).toEqual(last);
  });

  /** Two people at a table, play open, and someone come to watch: every round kept. */
  const table = () => {
    const kept: RoundRecord[] = [];
    const { room, conns } = roomWith(2, { record: (r) => kept.push(r) });
    startRound(room, conns[0]!);
    const watcher = new FakeConn();
    room.join(watcher, 'Watcher', 'tok-000w');
    /** Both people vote to end it, which ends it. */
    const end = () => conns.forEach((c, i) => room.handle(c, { t: 'intent', seq: 100 + i, intent: { k: 'end', on: true } }));
    return { room, conns: conns as [FakeConn, FakeConn], watcher, kept, end };
  };

  it("has nothing of anyone with no hand, nothing refused for a pause, and nothing said of a card not in hand", () => {
    const { room, conns: [a, b], watcher, kept, end } = table();
    const top = room.game!.players[1]!.work[0]!.cards.at(-1)!.id;
    room.handle(watcher, { t: 'intent', seq: 0, intent: { k: 'hold', cardId: top } });
    room.handle(b, { t: 'tried', card: top, seen: [] }); // (not in their hand)
    room.handle(b, { t: 'pause', on: true });
    room.handle(a, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    end();
    expect(room.phase).toBe('results');
    expect(kept[0]!.log!.events.map(([, seat, did, refused]) => [seat, did.k, refused])).toEqual([
      [1, 'paused', undefined],
      [0, 'end', undefined],
      [1, 'end', undefined],
      [null, 'settled', undefined],
    ]);
  });

  it('a window has one say of each card it takes up, and of no more piles than the round has: said again, nothing more is written (SMI-623)', () => {
    const { room, conns: [, b], kept, end } = table();
    const top = room.game!.players[1]!.work[0]!.cards.at(-1)!.id;
    const seen = Array.from({ length: 40 }, () => 'x'.repeat(64)); // (as much as a window may say)
    room.handle(b, { t: 'intent', seq: 0, intent: { k: 'hold', cardId: top } });
    for (let i = 0; i < 5; i++) room.handle(b, { t: 'tried', card: top, seen });
    room.handle(b, { t: 'intent', seq: 1, intent: { k: 'release' } });
    room.handle(b, { t: 'tried', card: top, seen }); // (put down: no longer in their hand)
    room.handle(b, { t: 'intent', seq: 2, intent: { k: 'hold', cardId: top } }); // taken up again: one more say
    for (let i = 0; i < 5; i++) room.handle(b, { t: 'tried', card: top, seen });
    const piles = room.game!.slots.length;
    end();
    const said = kept[0]!.log!.events.map(([, , did]) => did).filter((did) => did.k === 'tried' || did.k === 'judged');
    expect(said.map((did) => did.k)).toEqual(['tried', 'judged', 'tried', 'judged']);
    expect(piles).toBeLessThan(seen.length);
    expect(said.flatMap((did) => (did.k === 'tried' ? [did.seen] : []))).toEqual([seen.slice(0, piles), seen.slice(0, piles)]);
  });

  it('a reshuffle that waited out a card in hand plays back as it went: the card put back, then the stocks turned over (SMI-779)', () => {
    vi.useFakeTimers();
    try {
      const { room, conns: [a, b], kept, end } = table();
      const top = room.game!.players[0]!.work[0]!.cards.at(-1)!.id;
      room.handle(a, { t: 'intent', seq: 0, intent: { k: 'draw' } });
      vi.advanceTimersByTime(1000);
      room.handle(a, { t: 'intent', seq: 1, intent: hold(top) });
      room.handle(a, { t: 'intent', seq: 2, intent: { k: 'stuck', on: true } });
      room.handle(b, { t: 'intent', seq: 0, intent: { k: 'stuck', on: true } });
      vi.advanceTimersByTime(RESHUFFLE_WAIT_MS);
      expect(room.game!.reshuffles).toBe(1);
      end();
      const { log } = kept[0]!;
      expect(log!.events.map(([, seat, did]) => [seat, did.k])).toEqual([[0, 'draw'], [0, 'hold'], [0, 'stuck'], [1, 'stuck'], [0, 'release'], [null, 'settled'], [0, 'end'], [1, 'end'], [null, 'settled']]);
      expect(log!.events[5]![2]).toMatchObject({ waits: true });
      expect(replay(log!).at(-1)!.state).toEqual(renamed(room.game, faces(room.game!)));
      expect(logOf(log!.dealt, log!.events, LOG_BYTES)!.events).toEqual(log!.events);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a round ended by a vote while a reshuffle waits plays back with no reshuffle; a log from before it waited, with one', () => {
    const dealt = toPlay(deal([0, 1], seeded(5)));
    const settled: Settled = { k: 'settled', jam: false, played: [0, 1], here: [0, 1], people: [0, 1] };
    const upTo: Entry[] = [
      [100, 0, { k: 'draw' }],
      [1000, 0, hold(dealt.players[0]!.stock.at(-3)!.id)], // (the top of the waste)
      [1100, 0, { k: 'stuck', on: true }],
      [1200, 1, { k: 'stuck', on: true }],
    ];
    const votes: Entry[] = [[1300, 0, { k: 'end', on: true }], [1400, 1, { k: 'end', on: true }]];
    const now = replay({ dealt, events: [...upTo, ...votes, [1400, null, { ...settled, waits: true }]] }).at(-1)!.state;
    expect([now.status, now.reshuffles, now.players[0]!.waste.length]).toEqual([{ at: 'over', end: { by: 'vote', voters: 2 } }, 0, 3]);
    const then = replay({ dealt, events: [...upTo, [1200, null, settled]] }).at(-1)!.state;
    expect([then.reshuffles, then.players[0]!.holding, then.players[0]!.waste.length]).toEqual([1, null, 0]);
  });

  it('past LOG_BYTES is dropped: the round is kept without one', () => {
    const { room, conns: [, b], kept, end } = table();
    room.handle(b, { t: 'intent', seq: 0, intent: { k: 'hold', cardId: room.game!.players[1]!.work[0]!.cards.at(-1)!.id } }); // (someone played it: it is kept)
    for (let i = 0; i * 20 < LOG_BYTES; i++) room.lagged(b, 42); // (each written, and more than 20 bytes of it)
    end();
    expect(room.phase).toBe('results');
    expect(kept[0]!.hands).toHaveLength(1);
    expect(kept[0]!.log).toBeUndefined();
  });

  /** `events` as a log from before `from` has them: kept so in the database, where it did not play back to fill them. */
  const old = (events: Entry[]): Entry[] => events.map((e) => e.slice(0, typeof e[3] === 'string' ? 4 : 3) as Entry);

  it('plays back the same with `from` on its moves and without', () => {
    const { log } = simulated(['faster', 'faster'], 7);
    expect(replay({ ...log, events: old(log.events) })).toEqual(replay(log));
  });

  /** A round of bots simulated (one that ends by a call), and how a room would have kept it to have ended. */
  const over = (n: number) => {
    const { dealt, events } = simulated(Array.from({ length: n }, () => 'faster' as const), 7).log;
    const { state } = replay({ dealt, events }).at(-1)!;
    const ended: Ended = { ending: 'nertz', reshuffles: null, hands: scoreRound(state) };
    return { dealt, events, state, ended };
  };

  it('played back a slice at a time, the game has its turn in between (SMI-601)', async () => {
    const { dealt, events, state, ended } = over(3);
    expect(events.length).toBeGreaterThan(200); // (more than a slice)
    let between = false;
    setImmediate(() => (between = true)); // (asked for before it starts: had in the first pause it makes)
    const soon = cameToSoon({ dealt, events }, ended);
    expect(await soon).toEqual({ end: (state.status as { end: unknown }).end, reshuffles: state.reshuffles });
    expect(between).toBe(true); // (played back in one go, it would be over before anything else had its turn)
  });

  it('played back to another round than was kept (its end, a score, its reshuffles), or refused, or short of its end: none', async () => {
    const { dealt, events, ended } = over(2);
    const [first, ...rest] = ended.hands;
    const i = events.findIndex(([, , d]) => d.k === 'move');
    expect(await cameToSoon({ dealt, events }, ended)).not.toBeNull();
    expect(await cameToSoon({ dealt, events }, { ...ended, ending: 'jam' })).toBeNull();
    expect(await cameToSoon({ dealt, events }, { ...ended, hands: [{ ...first!, played: first!.played + 1 }, ...rest] })).toBeNull();
    expect(await cameToSoon({ dealt, events }, { ...ended, hands: [{ ...first!, nertzLeft: first!.nertzLeft + 1 }, ...rest] })).toBeNull();
    expect(await cameToSoon({ dealt, events }, { ...ended, reshuffles: 99 })).toBeNull();
    expect(await cameToSoon({ dealt, events: events.toSpliced(i, 0, events[i]!) }, ended)).toBeNull(); // (a card played twice)
    expect(await cameToSoon({ dealt, events: events.slice(0, -1) }, ended)).toBeNull(); // (not over: its last word is missing)
  });

  it('an intent the log says was taken, and is not when played back, stops it: the log is not of these rules', () => {
    const { log } = simulated(['faster', 'faster'], 7);
    const i = log.events.findIndex(([, , d]) => d.k === 'move');
    expect(() => replay({ ...log, events: log.events.toSpliced(i, 0, log.events[i]!) })).toThrow(/played back/);
  });

  it('plays back a log from before piles had places of their own: an Ace put down anywhere, its pile at the nearest place', () => {
    // Both hands have the Ace of spades on a work pile. Seat 0's starts a pile; seat 1's is put down hard beside it.
    const dealt = toPlay(rig(deal([0, 1], () => 0.5), { work: ['S1', 'S2', 'H1', 'D5'] }));
    const ace = (seat: number): string => dealt.players[seat]!.work[0]!.cards[0]!.id;
    const at = { k: 'felt', x: 0, y: 0 } as const;
    const then = { ...dealt, roomy: true }; // (as a log from then has it)
    const log = { dealt: then, events: [[1000, 0, { k: 'move', cardId: ace(0), count: 1, to: at }], [2000, 1, { k: 'move', cardId: ace(1), count: 1, to: { ...at, x: 0.457 } }]] satisfies Entry[] };
    expect(replay(log).at(-1)!.state.slots.flatMap((pile) => (pile ? [pile.cards[0].id] : []))).toEqual([ace(0), ace(1)]);
    expect(logOf(renamed(then, faces(then)), [], LOG_BYTES)!.dealt).toEqual(renamed(dealt, faces(dealt)));
    // Anything else it would refuse is refused still: a Two is no start to a pile.
    const two = dealt.players[0]!.work[1]!.cards[0]!.id;
    expect(() => replay({ dealt, events: [[1000, 0, { k: 'move', cardId: two, count: 1, to: at }]] })).toThrow('Only an Ace starts a pile');
  });
});
