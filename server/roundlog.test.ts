// A round's log (server/roundlog.ts) is all of the round: played back, it comes to the cards the room had, and what is
// measured of it played back (server/notice.ts) is what was measured of it as it was played.
import { describe, expect, it, vi } from 'vitest';
import { round as simulated } from '../scripts/botsim';
import { applyIntent, deal, scoreRound, type Rng } from '../shared/engine';
import { rig, toPlay } from '../shared/testkit';
import type { GameState, Intent } from '../shared/types';
import { noticed, noticing } from './notice';
import { LOG_BYTES } from './room';
import { asKeptNowSoon, faces, renamed, replay, type Ended, type Entry } from './roundlog';
import type { RoundRecord } from './rounds';
import { FakeConn, roomWith, signedAs, startRound } from './testkit';

describe("a round's log", () => {
  it('of a round at a table, two people and a bot: played back it ends as the room had it, and what was noticed is the same', async () => {
    vi.useFakeTimers();
    // Everyone's work piles are the Ace and Two of spades, the Ace of hearts and the Five of diamonds; Ada (seat 0) has only to call.
    const rigged = (seats: readonly number[], rng: Rng): GameState => rig(deal(seats, rng), { work: ['S1', 'S2', 'H1', 'D5'], emptyNertz: [0] });
    const kept: RoundRecord[] = [];
    const { room } = roomWith(0, { deal: rigged, record: (r) => kept.push(r), hearMs: 500 });
    const [a, b] = [new FakeConn(), new FakeConn()];
    room.join(a, 'Ada', 'tok-000a', true, signedAs('ada'));
    room.join(b, 'Guest', 'tok-000b', true);
    room.handle(a, { t: 'addBot', level: 'fast' });
    startRound(room, a);

    // As it is played: the room's cards after everything that happens, at what the round's clock reads.
    const live = noticing();
    const see = () => live.saw(room.game!, room.kept().played!);
    const seqs = new Map<FakeConn, number>();
    const does = (conn: FakeConn, intent: Intent) => {
      room.handle(conn, { t: 'intent', seq: seqs.set(conn, (seqs.get(conn) ?? -1) + 1).get(conn)!, intent });
      see();
    };
    /** The bot's timers, and the table's, one at a time. */
    const wait = (timers: number) => {
      for (let i = 0; i < timers && room.phase === 'playing'; i++) (vi.advanceTimersToNextTimer(), see());
    };
    const top = (seat: number, i: number) => room.game!.players[seat]!.work[i]!.cards.at(-1)!.id;
    see();

    vi.advanceTimersByTime(700);
    does(a, { k: 'hold', cardId: top(0, 0) });
    does(a, { k: 'move', cardId: top(0, 0), count: 1, to: { k: 'felt', x: 0, y: 0 } }); // Ada's Ace of spades, out
    does(b, { k: 'draw' });
    does(b, { k: 'hold', cardId: top(1, 3) });
    does(b, { k: 'move', cardId: top(1, 3), count: 1, to: { k: 'slot', i: 0 } }); // the guest's Five on that Ace: refused
    does(b, { k: 'hold', cardId: top(1, 2) });
    room.handle(b, { t: 'tried', card: top(1, 2), seen: [room.game!.slots[0]!.cards.at(-1)!.id] }); // (their window says it put the card back)
    does(b, { k: 'release' });
    room.lagged(b, 42);
    wait(40);
    room.handle(b, { t: 'pause', on: true });
    see();
    room.handle(b, { t: 'pause', on: false });
    see();
    wait(40);
    does(a, { k: 'stuck', on: true });
    does(b, { k: 'stuck', on: true });
    for (let i = 0; i < 5000 && room.game!.reshuffles === 0; i++) wait(1); // (the bot plays on until it is stuck too: then the stocks are turned over)
    expect(room.game!.reshuffles).toBe(1);
    wait(40);
    does(a, { k: 'nertz' });
    wait(1000); // (the guest's window never says it heard)
    vi.useRealTimers();

    expect(room.phase).toBe('results');
    const { log, ms } = kept[0]!;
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
    const again = noticed(log!);
    for (const seat of [0, 1, 2]) expect(again.get(seat)).toEqual(live.of(seat, ms));
    expect(again.get(0)!.moves['top-middle'].made).toContainEqual([700, 0]);

    // Had it been kept before all this (no `from`, the steps' cards both `card`), it would be brought to exactly this,
    // with the one time its stocks were turned over; and brought again, stay so.
    expect(log!.events.filter(([, , d]) => d.k === 'tried' || d.k === 'judged').map(([, , d]) => d)).toMatchObject([{ k: 'judged', held: '1:5D', at: 0, snipe: null }, { k: 'tried', held: '1:AH' }, { k: 'judged', held: '1:AH', snipe: null }]);
    const ended: Ended = { ending: 'nertz', reshuffles: null, hands: kept[0]!.hands };
    const now = await asKeptNowSoon({ dealt: log!.dealt, events: old(log!.events) }, ended);
    expect(now.events).toEqual(log!.events);
    expect(now.reshuffles).toBe(1);
    expect(await asKeptNowSoon(now, { ...ended, reshuffles: 1 })).toEqual(now);
  });

  it.each([2, 4])('of a round of %i bots simulated: the same', (n) => {
    const live = noticing();
    let last: GameState | null = null;
    const { log, ms, timeout } = simulated(Array.from({ length: n }, () => 'faster' as const), 7, (state, now) => (live.saw(state, now), (last = state)));
    expect(timeout).toBe(false);
    expect(replay(log).at(-1)!.state).toEqual(last);
    const again = noticed(log);
    for (const { seat } of log.seats) expect(again.get(seat)).toEqual(live.of(seat, ms));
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

  it('past LOG_BYTES is dropped: the round is kept without one', () => {
    const { room, conns: [, b], kept, end } = table();
    room.handle(b, { t: 'intent', seq: 0, intent: { k: 'hold', cardId: room.game!.players[1]!.work[0]!.cards.at(-1)!.id } }); // (someone played it: it is kept)
    for (let i = 0; i * 20 < LOG_BYTES; i++) room.lagged(b, 42); // (each written, and more than 20 bytes of it)
    end();
    expect(room.phase).toBe('results');
    expect(kept[0]!.hands).toHaveLength(1);
    expect(kept[0]!.log).toBeUndefined();
  });

  /** `log`'s events as a log from before `from` has them, and before `tried` and `judged` said whose each card is. */
  const old = (events: Entry[]): Entry[] =>
    events.map(([t, seat, did, refused]): Entry => {
      const was = (did.k === 'tried' ? { k: did.k, card: did.held, seen: did.seen } : did.k === 'judged' ? { ...did, held: undefined, card: did.held, snipe: did.snipe && { by: did.snipe.by, card: did.snipe.sniperCard } } : did) as Entry[2];
      return typeof refused === 'string' ? [t, seat, JSON.parse(JSON.stringify(was)), refused] : [t, seat, JSON.parse(JSON.stringify(was))];
    });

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

  it('kept before, it is brought to how it is kept now: named by face, each move given where it came from, and its reshuffles; and again, it stays so', async () => {
    const { dealt, events, state, ended } = over(3);
    const names = faces(dealt);
    const now = await asKeptNowSoon({ dealt, events: old(events) }, ended);
    expect(now.events).toEqual(renamed(events, names)); // (`from` as the room would have written it)
    expect(now.dealt).toEqual(renamed(dealt, names));
    expect(now.reshuffles).toBe(state.reshuffles);
    expect(await asKeptNowSoon(now, ended)).toEqual({ ...now, names: new Map([...names.values()].map((n) => [n, n])) });
  });

  it('played back a slice at a time, the game has its turn in between (SMI-601)', async () => {
    const { dealt, events, ended } = over(3);
    expect(events.length).toBeGreaterThan(200); // (more than a slice)
    let between = false;
    setImmediate(() => (between = true)); // (asked for before it starts: had in the first pause it makes)
    const soon = asKeptNowSoon({ dealt, events: old(events) }, ended);
    expect((await soon).events).toEqual(renamed(events, faces(dealt)));
    expect(between).toBe(true); // (played back in one go, it would be over before anything else had its turn)
  });

  it('kept before and no longer played back: named all the same, its moves left as they were, its reshuffles not known', async () => {
    const { dealt, events: whole, ended } = over(2);
    const i = whole.findIndex(([, , d]) => d.k === 'move');
    const events = old(whole.toSpliced(i, 0, whole[i]!));
    const now = await asKeptNowSoon({ dealt, events }, ended);
    expect(now.events).toEqual(renamed(events, faces(dealt)));
    expect(now.reshuffles).toBeNull();
  });

  it('kept before and played back to another round than was kept (its end, a score, its reshuffles): as one not played back', async () => {
    const { dealt, events, ended } = over(2);
    const left = { events: renamed(old(events), faces(dealt)), reshuffles: null };
    const [first, ...rest] = ended.hands;
    expect((await asKeptNowSoon({ dealt, events: old(events) }, ended)).reshuffles).not.toBeNull();
    expect(await asKeptNowSoon({ dealt, events: old(events) }, { ...ended, ending: 'jam' })).toMatchObject(left);
    expect(await asKeptNowSoon({ dealt, events: old(events) }, { ...ended, hands: [{ ...first!, played: first!.played + 1 }, ...rest] })).toMatchObject(left);
    expect(await asKeptNowSoon({ dealt, events: old(events) }, { ...ended, hands: [{ ...first!, nertzLeft: first!.nertzLeft + 1 }, ...rest] })).toMatchObject(left);
    expect(await asKeptNowSoon({ dealt, events: old(events) }, { ...ended, reshuffles: 99 })).toMatchObject(left);
    expect(await asKeptNowSoon({ dealt, events: old(events.slice(0, -1)) }, ended)).toMatchObject({ reshuffles: null }); // (not over: its last word is missing)
  });

  it('an intent the log says was taken, and is not when played back, stops it: the log is not of these rules', () => {
    const { log } = simulated(['faster', 'faster'], 7);
    const i = log.events.findIndex(([, , d]) => d.k === 'move');
    expect(() => replay({ ...log, events: log.events.toSpliced(i, 0, log.events[i]!) })).toThrow(/played back/);
  });

  it('plays back a pile started where the table would no longer have room for it: the log says it was taken, and where a pile may lie is not judged again', () => {
    // Both hands have the Ace of spades on a work pile. Seat 0's starts a pile; seat 1's is put on the very same place.
    const dealt = toPlay(rig(deal([0, 1], () => 0.5), { work: ['S1', 'S2', 'H1', 'D5'] }));
    const ace = (seat: number): string => dealt.players[seat]!.work[0]!.cards[0]!.id;
    const at = { k: 'felt', x: 0, y: 0 } as const;
    const first = applyIntent(dealt, 0, { k: 'move', cardId: ace(0), count: 1, to: at }, 1000);
    if (!first.ok) throw new Error(first.reason);
    expect(applyIntent(first.state, 1, { k: 'move', cardId: ace(1), count: 1, to: at }, 2000)).toEqual({ ok: false, reason: 'No room for a pile there' });
    const log = { dealt, events: [[1000, 0, { k: 'move', cardId: ace(0), count: 1, to: at }], [2000, 1, { k: 'move', cardId: ace(1), count: 1, to: at }]] satisfies Entry[] };
    const end = replay(log).at(-1)!.state;
    expect(end.slots.filter((pile) => pile !== null).map((pile) => [pile.cards[0].id, pile.at.x, pile.at.y])).toEqual([[ace(0), 0, 0], [ace(1), 0, 0]]);
    // Anything else it would refuse is refused still: a Two is no start to a pile.
    const two = dealt.players[0]!.work[1]!.cards[0]!.id;
    expect(() => replay({ dealt, events: [[1000, 0, { k: 'move', cardId: two, count: 1, to: at }]] })).toThrow('Only an Ace starts a pile');
  });
});
