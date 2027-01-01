import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { calledBy, canProgress, deal, endVote, legalDrops, finishDeal, inFlight, inGrace, isHidden, mustClear, seatedPeople, startCountdown, viewFor, whereabouts, yetToHear, type Rng } from '../shared/engine';
import { setUpStuck } from '../shared/setups';
import { BOT_LEVELS, levelsFor, PLAIN_LOOK, STOCK_CARD_MS } from '../shared/protocol';
import { CLOSE_OVER, CLOSE_UPDATE, DEAL_MS, GRACE_MS, HEAR_MS, START_BEAT_MS, START_MS, isRoomCode, MAX_MESSAGE_BYTES, MAX_PLAYERS, MAX_WATCHERS, type ServerMsg } from '../shared/protocol';
import { checkInvariants, downs, faceUps, felt, FUZZ_MS, hold, landed, MIXES, move, nertzOf, randomIntent, rig, run, seeded, slot, table, toPlay, untilReached, upWork, wire, workTop, type Hand } from '../shared/testkit';
import type { Card, GameState, Sent, RoundResult } from '../shared/types';
import { CLOSE_FLOOD, startServer, type NertzServer } from './index';
import { PICKUP_GRACE } from '../shared/tops';
import { placeNear } from '../shared/table';
import { seatAt } from './seat';
import { testing } from './aids';
import { HOLD_LAG_MS, HOST_AWAY_MS, KEPT, KEPT_SHAPES, QUIET_MS, RESHUFFLE_WAIT_MS, Room, upgradesFrom, type Conn, type Kept } from './room';
import type { RoundRecord } from './rounds';
import { Client, FakeConn, opening, roomWith, rows, send, signedAs, startOver, startRound, unpause, type StateMsg } from './testkit';

// ---------------------------------------------------------------- helpers

const sendIntent = (room: Room, conn: Conn, seq: number, intent: Sent) => room.handle(conn, { t: 'intent', seq, intent });

/**
 * A deal (the room's `deal`) where every player's work piles are single face-up cards: A-spades, 2-spades, A-hearts
 * and 5-diamonds (the 5 has nowhere legal to go). The seats in `emptyNertz` have no nertz pile: they can call.
 */
const rigged = (emptyNertz: readonly number[] = []) => (seats: readonly number[], rng: Rng): GameState => rig(deal(seats, rng), { work: ['S1', 'S2', 'H1', 'D5'], emptyNertz });
const filled = (g: GameState) => g.slots.flatMap((pile) => (pile ? [pile.cards.map((c) => c.id)] : []));

// ---------------------------------------------------------------- Room, driven directly

describe('Room', () => {
  afterEach(() => void vi.useRealTimers());

  it('seats players, makes the first one host and starts only for the host with enough players', () => {
    const { room, conns } = roomWith(1);
    room.handle(conns[0]!, { t: 'start' });
    expect(room.phase).toBe('lobby'); // one player is not enough
    const b = new FakeConn();
    room.join(b, 'Bea', 'tok-bbbb', true);
    room.handle(b, { t: 'start' });
    expect(room.phase).toBe('lobby'); // not the host
    room.handle(conns[0]!, { t: 'start' });
    room.flush();
    expect(room.phase).toBe('playing');
    const view = b.last.room;
    expect(view).toMatchObject({ code: 'TEST', phase: 'playing', round: 1, me: 1, seat: 1 });
    expect(view.players.map((p) => [p.seat, p.name, p.isHost, p.connected])).toEqual([[0, 'P0', true, true], [1, 'Bea', false, true]]);
    expect(view.game).toEqual(wire(viewFor(room.game!, 1)));
    expect(checkInvariants(room.game!)).toBeNull();
    expect(JSON.stringify(b.states) + JSON.stringify(conns[0]!.states)).not.toMatch(/tok-/);
  });

  it('has its aids where testing is on (locally, or TESTING=1), never in production otherwise', () => {
    vi.useFakeTimers();
    /** A table just opened, asked to be laid out by a code: in play at once where the aids are on, and still in its lobby where they are not. */
    const laid = () => {
      const { room, conns } = roomWith(1);
      send(room, conns[0]!, { t: 'setup', code: '2' });
      room.flush();
      return [room.phase, conns[0]!.last.room.testing];
    };
    expect(laid()).toEqual(['playing', true]);
    expect([testing({ NODE_ENV: 'production' }), testing({ NODE_ENV: 'production', TESTING: '1' }), testing({ NODE_ENV: 'development' }), testing({})]).toEqual([false, true, true, true]);
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(laid()).toEqual(['lobby', false]);
      vi.stubEnv('TESTING', '1'); // a preview
      expect(laid()).toEqual(['playing', true]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('lays a new table out by a set-up code (`?setup=`) where testing is on, in play at once; a bad code deals as usual; refused where it is off', () => {
    vi.useFakeTimers();
    const open = (code: unknown, on = true) => {
      const { room, conns } = roomWith(1, { testing: () => on });
      const sent = send(room, conns[0]!, { t: 'setup', code });
      room.flush();
      return { sent, room, view: conns[0]!.last.room };
    };
    const aces = open('10_nA*');
    expect([aces.room.phase, aces.room.game!.status.at, aces.view.players.length]).toEqual(['playing', 'play', 10]);
    expect(checkInvariants(aces.room.game!)).toBeNull();
    for (const p of aces.room.game!.players) expect(p.nertz.slice(-4).map((c) => (isHidden(c) ? '?' : `${c.suit}${c.rank}`))).toEqual(['C1', 'D1', 'H1', 'S1']);
    expect(aces.view.players.filter((p) => p.bot).map((p) => p.bot)).toEqual(Array(9).fill('slow'));
    const fast = open('4f_nA');
    expect(fast.view.players.filter((p) => p.bot).map((p) => p.bot)).toEqual(['fast', 'fast', 'fast']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad = open('10_nZZ');
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/not a card.*Dealt as usual/));
    warn.mockRestore();
    expect([bad.room.game!.status.at, bad.view.players.length]).toEqual(['play', 2]);
    expect(open(42).sent).toBe(false);
    const refused = open('10_nA*', false);
    expect([refused.room.phase, refused.room.round, refused.view.players.length]).toEqual(['lobby', 0, 1]);
  });

  it('lays a table out whole by a word of the code: a bot going out (`out`), a King just put down (`finished3`), long names (`long`)', () => {
    vi.useFakeTimers();
    const open = (code: string) => {
      const { room, conns } = roomWith(1, { testing: () => true });
      expect(send(room, conns[0]!, { t: 'setup', code })).toBe(true);
      room.flush();
      return { room, view: conns[0]!.last.room };
    };
    const out = open('3_long_out');
    expect([out.room.game!.status.at, out.view.players.length]).toEqual(['play', 3]);
    expect(out.view.players.filter((p) => p.bot).every((p) => p.name.length >= 18)).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(out.room.phase).toBe('results'); // a bot went out a moment after play opened
    const finished = open('finished3');
    expect(mustClear(finished.room.game!, 0)).toBe(true);
    expect(finished.room.game!.tray).toHaveLength(3);
    expect(checkInvariants(finished.room.game!)).toBeNull();
    expect(open('finished').room.game!.tray).toHaveLength(0);
  });

  it('opens a new table straight into a screen (`?screen=`) where testing is on, by the room\'s own steps; refused where it is off', () => {
    vi.useFakeTimers();
    const open = (screen: unknown, more: object = {}, on = true) => {
      const { room, conns } = roomWith(1, { testing: () => on });
      expect(send(room, conns[0]!, { t: 'screen', screen, ...more })).toBe(true);
      room.flush();
      return { room, view: conns[0]!.last.room };
    };
    const first = open('sheet');
    expect([first.room.phase, first.room.round, first.room.lastRound?.scores.length, first.room.lastRound?.end.by]).toEqual(['results', 1, 2, 'nertz']);
    const later = open('later', { seated: 5, long: true });
    expect([later.room.phase, later.room.round, later.room.lastRound?.scores.length]).toEqual(['results', 3, 5]);
    expect(later.view.players.filter((p) => p.bot).every((p) => p.name.length >= 18)).toBe(true);
    expect(later.view.rounds.at(-1)!.scores.every((s) => s.rounds === 3)).toBe(true);
    const paused = open('paused', { seated: 3 });
    expect([paused.room.game!.status.at, paused.view.paused?.by, paused.view.players.length]).toEqual(['play', 'player', 3]);
    const stalemate = open('stalemate');
    expect([stalemate.room.phase, stalemate.room.lastRound?.end]).toEqual(['results', { by: 'vote', voters: 2 }]);
    const seats = open('seats');
    expect([seats.room.phase, seats.room.round, seats.room.game!.status.at]).toEqual(['playing', 2, 'ready']);
    expect(open('full').view.seats).toEqual({ of: MAX_PLAYERS, taken: MAX_PLAYERS });
    // (`&away`: the table is then someone else's, who sits at it and is away.)
    for (const [screen, phase] of [['full', 'lobby'], ['sheet', 'results']] as const) {
      const away = open(screen, { away: true, seated: 3 });
      expect([away.room.phase, away.view.seats.taken]).toEqual([phase, screen === 'full' ? MAX_PLAYERS : 4]);
      expect(away.view.players.filter((p) => p.isHost)).toMatchObject([{ name: 'Sam', connected: false }]);
      // (On a sheet, one who played the round is away too.)
      const scores = away.view.rounds.at(-1)?.scores ?? [];
      expect(away.view.players.filter((p) => !p.connected && scores.some((s) => s.id === p.id))).toHaveLength(screen === 'sheet' ? 1 : 0);
    }
    expect(open('settings').room.game!.status.at).toBe('play');
    const scores = open('scores', { seated: 3 });
    expect([scores.room.round, scores.room.game!.status.at, scores.view.rounds.length]).toEqual([4, 'play', 3]);
    // (`dealt`: the round ends, and its host, someone else, deals the next in their own time.)
    const dealt = open('dealt', { seated: 3 });
    expect([dealt.room.round, dealt.room.phase]).toEqual([1, 'playing']);
    vi.advanceTimersByTime(2000);
    expect([dealt.room.round, dealt.room.phase]).toEqual([1, 'results']);
    vi.advanceTimersByTime(2500);
    expect([dealt.room.round, dealt.room.phase]).toEqual([2, 'playing']);
    // (`&watch`: you get up first, and watch the bots play, without a seat.)
    const watched = open('paused', { seated: 3, watch: true });
    expect([watched.room.game!.status.at, watched.view.players.length, watched.view.seats.taken]).toEqual(['play', 4, 3]);
    expect(watched.view.players.find((p) => p.id === watched.view.me)).toMatchObject({ seat: null });

    const none = roomWith(1, { testing: () => true });
    expect(send(none.room, none.conns[0]!, { t: 'screen', screen: 'no-such-screen' })).toBe(false);
    expect(send(none.room, none.conns[0]!, { t: 'screen', screen: 'nertz' })).toBe(false); // (a set-up code's now: `out`)
    const refused = open('later', { seated: 5 }, false);
    expect([refused.room.phase, refused.room.round, refused.view.players.length]).toEqual(['lobby', 0, 1]);
  });

  it('seats an insane bot for an admin who deals, and for nobody else: asked for by hand, it is not given', () => {
    const bots = (who: Parameters<Room['join']>[4]): string[] => {
      const { room } = roomWith(0);
      const me = new FakeConn();
      room.join(me, 'Ada', 'tok-000a', true, who);
      room.handle(me, { t: 'addBot', level: 'insane' });
      room.handle(me, { t: 'addBot', level: 'faster' });
      return room.kept().players.flatMap((p) => (p.bot ? [p.bot] : []));
    };
    expect(bots({ ...signedAs('ada'), admin: true })).toEqual(['insane', 'faster']);
    expect(bots(signedAs('ada'))).toEqual(['faster']);
    expect(bots(null)).toEqual(['faster']);
    expect([levelsFor(true), levelsFor(false)]).toEqual([BOT_LEVELS, BOT_LEVELS.filter((level) => level !== 'insane')]);
  });

  it('shows a window watching the bots (Shift+B) what each is about to move and is overlooking: that window alone, while it watches, where testing is on', () => {
    vi.useFakeTimers();
    /** Two slow bots, and `me` watching them for half a minute of a round: what `me` was shown, and `other` was not. */
    const watch = (on: boolean, rng: Rng) => {
      const { room, conns } = roomWith(2, { rng, testing: () => on });
      const [me, other] = conns as [FakeConn, FakeConn];
      room.handle(me, { t: 'addBot', level: 'slow' });
      room.handle(me, { t: 'addBot', level: 'slow' });
      startRound(room, me);
      expect(send(room, me, { t: 'watchBots', on: true })).toBe(true);
      vi.advanceTimersByTime(30_000);
      expect(other.of('bots')).toEqual([]);
      return { room, me, seen: me.of('bots') };
    };
    expect(watch(false, seeded(1)).seen).toEqual([]);
    // Between a few rounds, a bot that has noticed a move and one that has overlooked one.
    untilReached(['noticed', 'missed'], 10, (rng, reached) => {
      const { room, me, seen } = watch(true, rng);
      expect(seen.length).toBeGreaterThan(5);
      const game = room.game!;
      const cards = [...game.players.flatMap((p) => [...p.nertz, ...p.stock, ...p.waste, ...p.work.flatMap((w) => w.cards)]), ...game.slots.flatMap((s) => s?.cards ?? []), ...game.tray.flat()];
      const owner = new Map(cards.map((c) => [c.id, c.owner]));
      const all = seen.flatMap((m) => m.bots);
      for (const b of all) expect([b.noticed, ...b.missed].filter((id) => id !== null).every((id) => owner.get(id!) === b.seat)).toBe(true); // (each its own cards)
      expect(seen.every((m) => m.bots.map((b) => b.seat).join() === '2,3')).toBe(true);
      if (all.some((b) => b.noticed !== null)) reached('noticed');
      if (all.some((b) => b.missed.length > 0)) reached('missed');
      send(room, me, { t: 'watchBots', on: false });
      vi.advanceTimersByTime(30_000);
      expect(me.of('bots')).toHaveLength(seen.length);
    });
  });

  it('tells a window watching the bots the pause each is thinking through, on the table\'s time: slower at a slower pace, still while frozen', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(1, { testing: () => true });
    const me = conns[0]!;
    room.handle(me, { t: 'addBot', level: 'slow' });
    startRound(room, me);
    vi.advanceTimersByTime(10_000);
    /** The bot's pause as the window is told it now (asking again tells it). */
    const thinks = () => {
      room.handle(me, { t: 'watchBots', on: true });
      return me.of('bots').at(-1)!.bots[0]!.thinks;
    };
    let now = thinks();
    while (!now || now.left < 300) {
      vi.advanceTimersByTime(20);
      now = thinks();
    }
    expect(now.left).toBeLessThanOrEqual(now.ms);
    room.handle(me, { t: 'pace', speed: 0.5 });
    vi.advanceTimersByTime(200);
    expect(thinks()).toEqual({ ms: now.ms, left: now.left - 100 });
    room.handle(me, { t: 'pace', speed: 0 });
    vi.advanceTimersByTime(60_000);
    expect(thinks()).toEqual({ ms: now.ms, left: now.left - 100 });
  });

  it('opens a table with a busy middle (`busy`): every hand\'s piles in it and a few in the tray, the same every time; and `later`\'s three rounds each its own', () => {
    vi.useFakeTimers();
    const open = (msg: object, rng: Rng = seeded(1)) => {
      const { room, conns } = roomWith(1, { testing: () => true, rng });
      expect(send(room, conns[0]!, msg)).toBe(true);
      room.flush();
      return { room, view: conns[0]!.last.room };
    };
    const { room } = open({ t: 'setup', code: '5_busy_out' });
    const busy = room.game!;
    expect(checkInvariants(busy)).toBeNull();
    expect(busy.status.at).toBe('play');
    expect(busy.tray).toHaveLength(3);
    const piles = busy.slots.flatMap((s) => (s ? [s] : []));
    expect(piles.length).toBeGreaterThanOrEqual(12);
    expect(new Set(piles.map((p) => p.cards[0].owner)).size).toBe(5);
    const looks = (g: GameState) => JSON.stringify([g.slots.map((s) => s && { at: s.at, cards: s.cards.map((c) => `${c.owner}${c.suit}${c.rank}`) }), g.players.map((p) => p.nertz.map((c) => (isHidden(c) ? '?' : `${c.suit}${c.rank}`)))]);
    expect(looks(open({ t: 'setup', code: '5_busy_out' }, seeded(2)).room.game!)).toBe(looks(busy)); // (whatever the room's own rng)
    expect(looks(open({ t: 'screen', screen: 'paused', busy: true, seated: 5 }).room.game!)).toBe(looks(busy)); // (and a screen's `&busy` is the same table)
    vi.advanceTimersByTime(2000);
    expect(room.phase).toBe('results'); // a bot went out as without `busy`
    expect(room.lastRound!.scores.map((s) => s.played > 0)).toEqual([true, true, true, true, true]); // everyone's hand is scored, as played

    const rounds = open({ t: 'screen', screen: 'later', seated: 3 }).view.rounds;
    expect(rounds).toHaveLength(3);
    expect(new Set(rounds.map((r) => r.ms)).size).toBe(3);
    expect(new Set(rounds.map((r) => JSON.stringify(r.scores.map((s) => s.delta)))).size).toBe(3);
    expect(new Set(rounds.map((r) => (r.end.by === 'nertz' ? r.end.seat : null))).size).toBe(2); // each of the two bots goes out in turn
  });

  it('opens a table one move from a jam (`jam`): the bots are stuck, and once your Ace is down it ends jammed on its own', () => {
    vi.useFakeTimers();
    for (const seated of [2, 5]) {
      const { room, conns } = roomWith(1, { testing: () => true });
      const me = conns[0]!;
      expect(send(room, me, { t: 'setup', code: `${seated}_jam` })).toBe(true);
      const game = room.game!;
      expect(checkInvariants(game)).toBeNull();
      expect(game.players.map((p) => p.stuck)).toEqual([false, ...Array(seated - 1).fill(true)]);
      expect(game.players.map((p) => canProgress(game, p.seat))).toEqual([true, ...Array(seated - 1).fill(false)]);
      vi.advanceTimersByTime(20_000); // the bots look, and draw, and find nothing
      expect(room.game!.slots.every((s) => s === null)).toBe(true);
      const ace = room.game!.players[0]!.nertz.at(-1) as Card;
      expect([ace.suit, ace.rank]).toEqual(['S', 1]);
      sendIntent(room, me, 0, move(ace.id, felt(0, 0)));
      expect(room.game!.slots.filter((s) => s !== null)).toHaveLength(1);
      expect(room.game!.players.some((p) => canProgress(room.game!, p.seat))).toBe(false);
      vi.advanceTimersByTime(20_000); // the table goes quiet, and nobody need say they are stuck
      expect([room.phase, room.lastRound?.end]).toEqual(['results', { by: 'jam' }]);
    }
  });

  it('opens a stuck table that a reshuffle frees (`stuck`): no draw turns up anything that goes, till the stocks are turned over and the next turns up your Ace', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(1, { testing: () => true });
    const me = conns[0]!;
    expect(send(room, me, { t: 'setup', code: '3_stuck' })).toBe(true);
    expect(checkInvariants(room.game!)).toBeNull();
    expect(room.game!.players.map((p) => p.stuck)).toEqual([false, true, true]);
    const hand = () => room.game!.players[0]!;
    /** Where the top of your waste could go, once the group in flight is down. */
    const drops = () => {
      vi.advanceTimersByTime(10 * STOCK_CARD_MS);
      const top = hand().waste.at(-1);
      return top ? legalDrops(landed(room.game!), 0, top.id, 0) : [];
    };
    const nertz = hand().nertz.at(-1)!;
    expect([nertz, ...hand().work.map((w) => w.cards.at(-1)!)].flatMap((c) => legalDrops(room.game!, 0, c.id, 0))).toEqual([]);
    let seq = 0;
    const passes = Math.ceil(hand().stock.length / 3);
    for (let i = 0; i < passes; i++) {
      sendIntent(room, me, seq++, { k: 'draw' });
      expect(drops()).toEqual([]);
    }
    sendIntent(room, me, seq++, { k: 'draw' }); // the waste turned over
    expect(hand().waste).toHaveLength(0);
    vi.advanceTimersByTime(20_000);
    expect(room.game!.slots.every((s) => s === null)).toBe(true); // nor have the bots anything
    sendIntent(room, me, seq++, { k: 'stuck', on: true });
    expect([room.phase, room.game!.status.at, room.game!.reshuffles]).toEqual(['playing', 'play', 1]);
    sendIntent(room, me, seq++, { k: 'draw' });
    expect(drops()).not.toEqual([]);
    const ace = hand().waste.at(-1) as Card;
    expect([ace.suit, ace.rank]).toEqual(['S', 1]);
    sendIntent(room, me, seq++, move(ace.id, felt(0, 0)));
    expect(room.game!.slots.filter((s) => s !== null)).toHaveLength(1);
    expect(room.phase).toBe('playing');
  });

  it('counts a snipe: beaten to a pile by the very card one was about to play there, once, and says so with the scores', () => {
    const kept: RoundRecord[] = [];
    const { room, conns } = roomWith(2, { deal: rigged([0]), record: (r) => kept.push(r) });
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    const [aceA, aceB, twoA, twoB] = [workTop(room.game!, 0, 0), workTop(room.game!, 1, 0), workTop(room.game!, 0, 1), workTop(room.game!, 1, 1)]; // spades
    sendIntent(room, b, 0, { k: 'draw' }); // (b plays: a snipe is between two hands scored)
    sendIntent(room, a, 0, move(aceA, felt(0, 0)));
    sendIntent(room, b, 1, move(aceB, felt(0, 0))); // an Ace beaten to a place is no snipe: it goes to another
    sendIntent(room, a, 1, move(twoA, slot(0)));
    sendIntent(room, b, 2, hold(twoB));
    sendIntent(room, b, 3, move(twoB, slot(0))); // too late: a's two is on it
    room.handle(b, { t: 'tried', card: twoB, seen: [aceA] }); // and their window had refused it too: counted once
    room.handle(a, { t: 'tried', card: twoA, seen: [aceA] }); // (theirs is on the pile)
    expect(send(room, b, { t: 'sniped', slot: 0 })).toBe(true); // a window from before: taken, and nothing comes of it
    sendIntent(room, a, 2, { k: 'nertz' });
    expect(room.phase).toBe('results');
    expect(room.lastRound!.snipes).toEqual([{ by: 0, of: 1, n: 1 }]);
    expect(kept[0]!.snipes).toEqual([{ by: 0, of: 1, card: '0:2S' }]); // (kept with its card named by its face: server/roundlog.ts `faces`)
    // (In the log, each card says whose it is: the one in the hand of whoever was sniped, and the sniper's on the pile.)
    expect(kept[0]!.log!.events.map(([, , d]) => d).filter((d) => d.k === 'judged')[0]).toMatchObject({ held: '1:2S', at: 0, snipe: { by: 0, sniperCard: '0:2S' } });
    expect(b.of('error')).toEqual([]);
  });

  it('tells everyone in the room of a snipe, once: the one who did it, the one it was done to, and whoever watches', () => {
    const { room, conns } = roomWith(2, { deal: rigged([0]) });
    const [a, b] = conns as [FakeConn, FakeConn];
    const c = new FakeConn();
    room.join(c, 'Cy', 'tok-cccc'); // only watching
    startRound(room, a);
    const [aceA, twoA, twoB] = [workTop(room.game!, 0, 0), workTop(room.game!, 0, 1), workTop(room.game!, 1, 1)];
    sendIntent(room, a, 0, move(aceA, felt(0, 0)));
    sendIntent(room, b, 0, hold(twoB)); // b takes their two up while the Ace is the top
    sendIntent(room, a, 1, move(twoA, slot(0)));
    // b's window sees a's two arrive, and b puts their own back, wherever; the window tells the server.
    room.handle(b, { t: 'tried', card: twoB, seen: [aceA] });
    room.handle(b, { t: 'tried', card: twoB, seen: [aceA] }); // said again: still one
    for (const conn of [a, b, c]) {
      expect(conn.of('snipe')).toEqual([{ t: 'snipe', by: 0, of: 1 }]);
      expect(conn.lines).toEqual([]); // (it flashes: there is no line of it where the chat is)
    }
  });

  it('a card let go where it never had a race to lose is no snipe', () => {
    const { room, conns } = roomWith(2, { deal: rigged([0]) });
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    const [aceA, twoA, twoB, aceHB] = [workTop(room.game!, 0, 0), workTop(room.game!, 0, 1), workTop(room.game!, 1, 1), workTop(room.game!, 1, 2)];
    sendIntent(room, a, 0, move(aceA, felt(0, 0)));
    sendIntent(room, a, 1, move(twoA, slot(0)));
    sendIntent(room, b, 0, hold(twoB));
    room.handle(b, { t: 'tried', card: twoB, seen: [twoA] }); // a's two lay there already when b took theirs up
    room.handle(b, { t: 'tried', card: twoB, seen: ['no such card'] });
    room.handle(b, { t: 'tried', card: twoB, seen: [twoA, null, null] }); // (nor on any other pile: there is none)
    sendIntent(room, b, 1, hold(aceHB));
    room.handle(b, { t: 'tried', card: aceHB, seen: [aceA] }); // a card that never went there
    sendIntent(room, b, 2, { k: 'release' });
    expect([...a.of('snipe'), ...b.of('snipe')]).toEqual([]);
    sendIntent(room, a, 2, { k: 'nertz' });
    expect(room.lastRound!.snipes).toBeUndefined();
  });

  it('a snipe goes back to a moment before the card was taken up and no further, whatever the window says it saw then', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3, { deal: rigged([0]) });
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    const [aceA, twoA, twoB, twoC] = [workTop(room.game!, 0, 0), workTop(room.game!, 0, 1), workTop(room.game!, 1, 1), workTop(room.game!, 2, 1)];
    sendIntent(room, a, 0, move(aceA, felt(0, 0)));
    vi.advanceTimersByTime(10_000);
    sendIntent(room, a, 1, move(twoA, slot(0)));
    vi.advanceTimersByTime(PICKUP_GRACE - 50);
    sendIntent(room, b, 0, hold(twoB)); // only just after a's two: a race lost all the same
    sendIntent(room, b, 1, move(twoB, slot(0)));
    vi.advanceTimersByTime(HOLD_LAG_MS + 100);
    sendIntent(room, c, 0, hold(twoC)); // well after: never a race
    room.handle(c, { t: 'tried', card: twoC, seen: [null] });
    room.handle(c, { t: 'tried', card: twoC, seen: [aceA] });
    sendIntent(room, c, 1, move(twoC, slot(0)));
    expect(a.of('snipe')).toEqual([{ t: 'snipe', by: 0, of: 1 }]);
  });

  it('tells the table where the chat is of how a round went, with the score sheet\'s numbers, and of nothing else; not with text chat switched off', () => {
    const { room, conns } = roomWith(2, { deal: rigged([0, 1]) });
    const [a, b] = conns as [FakeConn, FakeConn];
    const got: ServerMsg[] = [];
    const cy: Conn = { send: (m) => void got.push(wire(m)), close: () => {} };
    room.join(cy, 'Cy', 'tok-cccc');
    room.handle(cy, { t: 'sit', on: false }); // only watching
    const told = (msgs: ServerMsg[]) => msgs.flatMap((m) => (m.t === 'chat' ? [m.line] : []));
    vi.useFakeTimers();
    room.handle(a, { t: 'start' });
    opening(room, a); // "...NERTZ!": play opens
    expect(told(got)).toEqual([]);
    sendIntent(room, a, 0, move(workTop(room.game!, 0, 0), felt(-0.6, 0)));
    sendIntent(room, a, 1, move(workTop(room.game!, 0, 1), slot(0)));
    sendIntent(room, b, 0, move(workTop(room.game!, 1, 0), felt(0.6, 0)));
    sendIntent(room, b, 1, move(workTop(room.game!, 1, 1), slot(1)));
    sendIntent(room, b, 2, move(workTop(room.game!, 1, 2), felt(1.5, 0)));
    sendIntent(room, a, 2, { k: 'nertz' }); // called by a, with fewer cards played than b (whose nertz pile is empty too: both got Nertz)
    expect(room.phase).toBe('results');
    expect(room.lastRound!.scores.map((s) => s.delta)).toEqual([2, 3]);
    room.handle(a, { t: 'reset' });
    const lines = [
      { k: 'over', round: 1, end: [{ who: 0, name: 'P0', points: 2 }, { who: 1, name: 'P1', points: 3 }], best: [{ who: 1, name: 'P1', points: 3 }] },
    ];
    expect(told(got)).toEqual(lines);
    room.handle(a, { t: 'social', text: false });
    room.handle(a, { t: 'start' });
    opening(room, a);
    for (const c of [a, b]) sendIntent(room, c, 3, { k: 'end', on: true });
    expect(room.phase).toBe('results');
    expect(told(got)).toEqual(lines);
    room.close();
  });

  // ---- who is where: at the table, in the queue for a seat, or just watching

  /** Everyone in the room as one window sees them: `name@seat`, or `name:q` in the queue, or `name:w` just watching. */
  const whereAll = (room: Room, conn: FakeConn) => (room.flush(), conn.last.room.players.map((p) => `${p.name}${p.seat !== null ? `@${p.seat}` : p.queued ? ':q' : ':w'}`));
  const sitDown = (room: Room, conn: Conn, id?: number) => room.handle(conn, { t: 'sit', on: true, ...(id === undefined ? {} : { id }) });
  const standUp = (room: Room, conn: Conn, id?: number) => room.handle(conn, { t: 'sit', on: false, ...(id === undefined ? {} : { id }) });

  it('joining as someone else on the same line gives up the old place, joining as oneself keeps it', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    room.join(b, 'Bo', 'tok-0001');
    room.flush();
    expect(b.room.me).toBe(1);
    for (let i = 0; i < MAX_PLAYERS; i++) expect(room.join(b, 'Cy', `tok-fresh-${i}`)).toBeNull();
    expect(whereAll(room, a)).toEqual(['P0@0', 'Cy@1']);
    expect(room.connected).toBe(2);
    expect(b.closed).toBe(false);
  });

  it('a connection out of changes can still leave or move on, and gives its place up just once', () => {
    for (const t of ['leave', 'create']) {
      const { room } = roomWith(0, { changes: { burst: 1, rate: 0 } });
      const released = vi.fn();
      const seat = seatAt(new FakeConn(), { find: () => room, open: () => roomWith(0).room, taken() {}, released });
      const create = { t: 'create', name: 'Ann', token: 'tok-aaaa' };
      seat.hear(JSON.stringify({ ...create, t: 'join', room: room.code }));
      seat.hear(JSON.stringify({ t: 'unlisted', on: true }));
      seat.hear(JSON.stringify(t === 'leave' ? { t } : create));
      expect(room.connected).toBe(0);
      expect(room.empty).toBe(true);
      seat.detach();
      expect(released.mock.calls.filter(([left]) => left === room)).toHaveLength(1);
    }
  });

  it('the host who comes as someone with another place here hosts as them, and is gone from the place they had', () => {
    const { room, conns } = roomWith(2);
    const phone = new FakeConn();
    room.join(phone, 'Ann', 'tok-phone', true, signedAs('ann'));
    const back = new FakeConn();
    room.join(back, 'Ann', 'tok-0000', false, signedAs('ann')); // (from the window that hosts, seated as a guest)
    expect(whereAll(room, back)).toEqual(['P1@1', 'Ann@2']);
    expect(back.room.players.find((p) => p.isHost)?.id).toBe(back.room.me);
    expect([conns[0]!.closed, phone.closed]).toEqual([true, true]);
    // And where it is their old place watching that goes, as they sign in where they are.
    standUp(room, back);
    room.disconnect(back);
    room.resigned(conns[1]!, signedAs('ann'));
    expect(whereAll(room, conns[1]!)).toEqual(['P1@1']);
    expect(conns[1]!.room.players.find((p) => p.isHost)?.id).toBe(conns[1]!.room.me);
  });

  it('keeps the table at once as a window comes back signed in as someone else, and as a guest is their account again', () => {
    const kept: string[] = [];
    const { room, conns } = roomWith(1, { keep: (r) => kept.push(r.kept().players.map((p) => p.account?.handle ?? '-').join()) });
    const now = (does: () => void): string[] => (kept.splice(0), does(), kept.splice(0));
    const [ann, guest] = [new FakeConn(), new FakeConn()];
    expect(now(() => room.join(ann, 'Ann', 'tok-ann0', true, { ...signedAs('ann'), session: 's' }))).toEqual(['-,ann-page']);
    guest.signed = () => signedAs('ann');
    room.join(guest, 'Guest', 'tok-gue0', true, null);
    room.disconnect(conns[0]!);
    expect(now(() => room.join(new FakeConn(), 'P0', 'tok-0000', false, signedAs('bob'), true))).toEqual(['bob-page,ann-page,-']);
    expect(now(() => room.disconnect(ann, 'left'))).toEqual(['bob-page,ann-page']);
  });

  it('keeps the table at once as an account at it ends, changes, signs in or out, and a round it ends with only once it is scored', () => {
    const kept: string[] = [];
    let stands = true;
    const { room, conns } = roomWith(1, { keep: (r) => kept.push(`${r.phase} ${r.kept().players.map((p) => p.account?.handle ?? '-').join()}`), stands: () => stands });
    const ann = new FakeConn();
    room.join(ann, 'Ann', 'tok-ann0', true, { ...signedAs('ann'), session: 's' });
    const now = (does: () => void): string[] => (kept.splice(0), does(), kept.splice(0));
    expect(now(() => room.reaccount({ ...signedAs('ann'), handle: 'annie' }))).toEqual(['lobby -,annie']);
    expect(now(() => room.resigned(ann, null))).toEqual(['lobby -,-']);
    expect(now(() => room.resigned(ann, { ...signedAs('ann'), session: 's' }))).toEqual(['lobby -,ann-page']);
    stands = false;
    expect(now(() => room.lapse())).toEqual(['lobby -,-']);
    expect(now(() => room.lapse())).toEqual([]);
    stands = true;
    room.resigned(ann, { ...signedAs('ann'), session: 's' });
    startRound(room, conns[0]!);
    for (const c of [conns[0]!, ann]) sendIntent(room, c, 0, { k: 'draw' });
    stands = false; // (run out unheard, as the round ends)
    expect(now(() => [conns[0]!, ann].forEach((c) => sendIntent(room, c, 1, { k: 'end', on: true })))).toEqual(['results -,-']);
  });

  it('the watching host who signs in as someone seated still hosts as that player', () => {
    const { room, conns } = roomWith(2);
    const host = conns[0]!;
    const phone = new FakeConn();
    room.join(phone, 'Ann', 'tok-phone', true, signedAs('ann'));
    standUp(room, host);
    const back = new FakeConn();
    room.join(back, 'Ann', 'tok-0000', false, signedAs('ann'));
    expect(whereAll(room, back)).toEqual(['P1@1', 'Ann@2']);
    expect(back.room.players.find((p) => p.isHost)?.id).toBe(back.room.me);
    expect(phone.closed && host.closed).toBe(true);
  });

  it('only moving a chat switch changes the table', () => {
    const { room, conns } = roomWith(2);
    const [host, other] = conns as [FakeConn, FakeConn];
    room.flush();
    const rev = room.rev;
    room.handle(host, { t: 'social', voice: true });
    room.handle(other, { t: 'social', text: false });
    expect(room.rev).toBe(rev);
    room.handle(host, { t: 'social', voice: true, watchText: false });
    room.flush();
    expect(other.last.rev).toBe(rev + 1);
    expect(room.kept().social.watchText).toBe(false);
  });

  it('nobody watching or waiting inherits ahead of a person away at a seat', () => {
    vi.useFakeTimers();
    for (const how of ['away', 'left', 'restart']) {
      const { room, conns } = roomWith(how === 'away' ? 1 : 3);
      const host = conns[0]!;
      if (how === 'away') room.handle(host, { t: 'addBot', level: 'slow' });
      startRound(room, host);
      const table = how === 'restart' ? Room.restored(wire(room.kept()), { schedule: () => {} })! : room;
      if (table !== room) room.close();
      else {
        for (const other of conns.slice(1)) room.disconnect(other);
        room.disconnect(host, how === 'left' ? 'left' : 'away');
      }
      const guest = new FakeConn();
      table.join(guest, 'Guest', 'tok-guest', how === 'left');
      vi.advanceTimersByTime(HOST_AWAY_MS);
      const id = how === 'left' ? 1 : 0;
      expect(table.kept().host).toBe(id);
      const back = new FakeConn();
      table.join(back, 'Back', `tok-000${id}`);
      table.handle(guest, { t: 'kick', id });
      expect(back.closed).toBe(false);
      expect(table.kept().host).toBe(id);
      table.close();
    }
  });

  it('a full table of bots falls to whoever is waiting, or watching, even if they come after the host goes', () => {
    vi.useFakeTimers();
    for (const when of ['waiting', 'watching', 'later', 'away']) {
      const { room, conns } = roomWith(1);
      const host = conns[0]!;
      standUp(room, host);
      for (let i = 2; i < MAX_PLAYERS; i++) room.handle(host, { t: 'seats', step: -1 });
      for (let i = 0; i < 2; i++) room.handle(host, { t: 'addBot', level: 'slow' });
      const ann = new FakeConn();
      const bo = new FakeConn();
      if (when === 'later') room.disconnect(host, 'left');
      room.join(ann, 'Ann', 'tok-aaaa');
      if (when === 'waiting') room.join(bo, 'Bo', 'tok-bbbb', true);
      if (when === 'away') {
        room.disconnect(host);
        vi.advanceTimersByTime(HOST_AWAY_MS);
      } else if (when !== 'later') room.disconnect(host, 'left');
      room.flush();
      const next = when === 'waiting' ? bo : ann;
      expect(next.room.players.find((p) => p.isHost)?.id).toBe(next.room.me);
      expect(next.room.seat).toBeNull();
      room.handle(next, { t: 'start' });
      expect(room.phase).toBe('playing');
      room.close();
    }
  });

  it('everyone may stand up, but even with seats free the room as a whole can be full', () => {
    const { room, conns } = roomWith(MAX_PLAYERS);
    for (let i = 0; i < MAX_WATCHERS; i++) room.join(new FakeConn(), 'Ann', `tok-ann-${i}`, false, signedAs(`ann-${i}`));
    const host = conns[0]!;
    standUp(room, host);
    expect(room.join(new FakeConn(), 'Bo', 'tok-bbbb')).toBe('That room is full.');
    room.handle(host, { t: 'addBot', level: 'slow' });
    expect(whereAll(room, host)).toHaveLength(MAX_PLAYERS + MAX_WATCHERS);
    expect(host.room.seat).toBeNull();
    room.disconnect(host);
    expect(room.join(host, 'P0', 'tok-0000')).toBeNull();
    room.handle(host, { t: 'sit', on: true });
    room.flush();
    expect(host.room.seat).toBe(0);
  });

  it('whoever comes to a table sits down if a seat is free and no round is on, and may stand up to watch; else they watch until they ask for a seat', () => {
    const { room } = roomWith(0, { deal: rigged([0]) });
    const [a, b, c, d] = [new FakeConn(), new FakeConn(), new FakeConn(), new FakeConn()];
    room.join(a, 'A', 'tok-aaaa', true); // (as the server does for `create`)
    room.join(b, 'B', 'tok-bbbb');
    room.join(c, 'C', 'tok-cccc');
    expect(whereAll(room, a)).toEqual(['A@0', 'B@1', 'C@2']);
    expect(b.last.room).toMatchObject({ me: 1, seat: 1 });
    standUp(room, b);
    standUp(room, c);
    expect(whereAll(room, a)).toEqual(['A@0', 'B:w', 'C:w']);
    room.handle(a, { t: 'start' }); // nobody to deal to: those watching are not players
    expect(room.phase).toBe('lobby');
    room.join(b, 'B', 'tok-bbbb'); // (back by their token they are who they were: still watching)
    expect(whereAll(room, a)).toEqual(['A@0', 'B:w', 'C:w']);
    sitDown(room, b);
    expect(whereAll(room, a)).toEqual(['A@0', 'B@1', 'C:w']);
    expect(b.last.room).toMatchObject({ me: 1, seat: 1 });
    room.handle(c, { t: 'seat', seat: 4 }); // a seat is not to be had by asking for a colour
    room.handle(c, { t: 'start' }); // nor is the table theirs to deal
    expect(whereAll(room, a)).toEqual(['A@0', 'B@1', 'C:w']);
    startRound(room, a);
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1]);
    room.flush();
    expect(c.last.room.game).not.toBeNull(); // but they see the round
    room.join(d, 'D', 'tok-dddd'); // come in the middle of a round: to watch, and not in the queue for a seat
    expect(whereAll(room, a)).toEqual(['A@0', 'B@1', 'C:w', 'D:w']);
    room.disconnect(d, 'left');
    // Asking while a round is played: in the queue, and seated when it is over. And one can think again.
    sitDown(room, c);
    expect(whereAll(room, a)).toEqual(['A@0', 'B@1', 'C:q']);
    standUp(room, c);
    expect(whereAll(room, a)).toEqual(['A@0', 'B@1', 'C:w']);
    sitDown(room, c);
    sendIntent(room, a, 0, { k: 'nertz' });
    expect(whereAll(room, a)).toEqual(['A@0', 'B@1', 'C@2']);
    room.handle(a, { t: 'start' });
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
  });

  it('nobody takes a seat by typing the name of someone who is away: who one is goes by the token alone', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    room.disconnect(b);
    const other = new FakeConn();
    room.join(other, 'P1', 'tok-other', true);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P1:q']); // a stranger of the same name, waiting like anyone
    expect(other.last.room).toMatchObject({ me: 2, seat: null });
    expect(a.last.room.players.map((p) => p.connected)).toEqual([true, false, true]);
    const back = new FakeConn();
    room.join(back, 'P1', 'tok-0001'); // the token is what brings one back
    room.flush();
    expect(back.last.room).toMatchObject({ me: 1, seat: 1 });
  });

  it('lets an eleventh wait for a seat: no cards, no deal of their own; and the room has an end too', () => {
    const { room, conns } = roomWith(MAX_PLAYERS);
    const late = new FakeConn();
    expect(room.join(late, 'Late', 'tok-late', true)).toBeNull();
    room.flush();
    expect(late.last.room).toMatchObject({ me: MAX_PLAYERS, seat: null });
    expect(late.last.room.players.at(-1)).toMatchObject({ name: 'Late', seat: null, queued: true, isHost: false });
    expect(late.last.room.players.filter((p) => p.seat === null)).toHaveLength(1);
    room.handle(late, { t: 'start' }); // not theirs to deal
    expect(room.phase).toBe('lobby');
    room.handle(conns[0]!, { t: 'start' });
    expect(room.game!.players.map((p) => p.seat)).toEqual(Array.from({ length: MAX_PLAYERS }, (_, i) => i)); // the ten, not the eleventh
    room.flush();
    expect(late.last.room.game).not.toBeNull(); // but they see the round
    const more = Array.from({ length: MAX_WATCHERS - 1 }, () => new FakeConn());
    more.forEach((c, i) => expect(room.join(c, `W${i}`, `tok-w${String(i).padStart(3, '0')}`)).toBeNull());
    // As many without a seat as may be: someone long gone without one gives their place to whoever is new first.
    room.disconnect(more[3]!);
    expect(room.join(new FakeConn(), 'One more', 'tok-more')).toBeNull();
    expect(more.some((c) => c.closed)).toBe(false);
    expect(whereAll(room, late).filter((w) => !w.includes('@'))).toHaveLength(MAX_WATCHERS);
  });

  it('lets those watching into the chat and into voice, unless whoever hosts says not: and then out of voice on standing up', () => {
    const { room, conns } = roomWith(MAX_PLAYERS);
    const got: ServerMsg[] = [];
    const w: Conn = { send: (m) => void got.push(wire(m)), close: () => {} };
    room.join(w, 'Watcher', 'tok-watch');
    const said = () => got.flatMap((m) => (m.t === 'chat' && m.line.k === 'said' ? [m.line.text] : []));
    const inVoice = () => (got.filter((m) => m.t === 'social').at(-1) as Extract<ServerMsg, { t: 'social' }>).inVoice.map((v) => v.id);
    room.handle(w, { t: 'chat', text: 'hello' });
    room.handle(w, { t: 'voice', on: true, muted: false });
    room.handle(conns[2]!, { t: 'voice', on: true, muted: false });
    expect(said()).toEqual(['hello']);
    expect(inVoice()).toEqual([MAX_PLAYERS, 2]);
    // (Standing up changes nothing about who one is: still in voice, where those watching may be.)
    standUp(room, conns[2]!);
    expect(inVoice()).toEqual([MAX_PLAYERS, 2]);
    sitDown(room, conns[2]!);
    room.handle(w, { t: 'social', watchText: false }); // not theirs to switch
    room.handle(w, { t: 'chat', text: 'still here' });
    expect(said()).toEqual(['hello', 'still here']);
    room.handle(conns[0]!, { t: 'social', watchText: false, watchVoice: false });
    expect(inVoice()).toEqual([2]); // put out of voice at once, and told so
    expect(got.filter((m) => m.t === 'outOfVoice')).toHaveLength(1);
    expect(conns.flatMap((c) => c.of('outOfVoice'))).toEqual([]);
    expect(got.filter((m) => m.t === 'social').at(-1)).toMatchObject({ text: true, voice: true, watchText: false, watchVoice: false });
    room.handle(w, { t: 'chat', text: 'anyone?' });
    room.handle(w, { t: 'voice', on: true, muted: false });
    expect(got.at(-1)).toEqual({ t: 'outOfVoice' }); // refused, and told so
    room.handle(conns[1]!, { t: 'chat', text: 'seated people still can' });
    expect(said()).toEqual(['hello', 'still here', 'seated people still can']);
    expect(inVoice()).toEqual([2]);
    standUp(room, conns[2]!); // and whoever stands up is one of those watching
    expect(inVoice()).toEqual([]);
    expect(conns[2]!.of('outOfVoice')).toHaveLength(1);
  });

  it('someone sent away is gone at once, their line of the round as it was scored; someone who stands up watches until they ask for a seat again', () => {
    const { room, conns } = roomWith(3, { deal: rigged([0]) });
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    standUp(room, c);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2:w']);
    startRound(room, a);
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1]); // not dealt in, though seats are free
    sendIntent(room, b, 0, { k: 'draw' });
    sendIntent(room, a, 0, { k: 'nertz' });
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2:w']); // nor seated when the round ends: they chose to watch
    sitDown(room, b, 2); // not theirs to seat
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2:w']);
    sitDown(room, c);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2@2']);
    standUp(room, a, 1); // whoever deals stands someone up
    expect(whereAll(room, a)).toEqual(['P0@0', 'P2@2', 'P1:w']);
    sitDown(room, a, 1); // and seats them again: in the seat they had
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2@2']);
    const scored = structuredClone(room.rounds);
    room.handle(a, { t: 'kick', id: 1 }); // on the score sheet: gone, not "away, in next round"
    expect(whereAll(room, a)).toEqual(['P0@0', 'P2@2']);
    expect(room.rounds).toEqual(scored);
    expect(b.closed).toBe(true);
    room.handle(a, { t: 'kick', id: 0 }); // (not oneself)
    expect(whereAll(room, a)).toEqual(['P0@0', 'P2@2']);
  });

  it('gives a seat that comes free to the first in the queue, in the order they asked; and not to someone who is away', () => {
    const { room, conns } = roomWith(MAX_PLAYERS);
    const [a, b, c, d] = [new FakeConn(), new FakeConn(), new FakeConn(), new FakeConn()];
    const at = (name: string) => (room.flush(), conns[0]!.last.room.players.find((p) => p.name === name)!.seat);
    const waiting = () => (room.flush(), conns[0]!.last.room.players.filter((p) => p.queued).map((p) => p.name));
    room.join(a, 'A', 'tok-aaaa');
    room.join(b, 'B', 'tok-bbbb');
    room.join(c, 'C', 'tok-cccc');
    room.join(d, 'D', 'tok-dddd');
    sitDown(room, b); // B asks before A does: it is the asking that counts, not the coming
    sitDown(room, a);
    sitDown(room, c);
    expect(waiting()).toEqual(['B', 'A', 'C']);
    room.disconnect(conns[3]!, 'left');
    expect(at('B')).toBe(3); // in the lobby at once: the seat that came free, and its colour
    expect(waiting()).toEqual(['A', 'C']);
    // A's window goes: the next seat is not theirs while they are away, and they keep their place for when they are back.
    room.disconnect(a);
    room.disconnect(conns[4]!, 'left');
    expect(at('C')).toBe(4);
    expect(waiting()).toEqual(['A']);
    room.disconnect(conns[5]!, 'left');
    expect(at('A')).toBeNull();
    room.join(new FakeConn(), 'A', 'tok-aaaa');
    expect(at('A')).toBe(5);
    expect(at('D')).toBeNull(); // (and whoever never asked has none, however many are free)
    room.handle(conns[0]!, { t: 'start' });
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('deals in whoever sits down after the deal but before Start; and deals nothing over to one player and someone watching', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3, { deal: rigged([0, 1]) });
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    standUp(room, c);
    room.handle(a, { t: 'start' });
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1]);
    const dealt = room.game!.players;
    sitDown(room, c); // the cards are dealt, nothing is played: theirs are dealt beside them, and everyone's buried as three are
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
    expect(room.game!.players.slice(0, 2).map(faceUps)).toEqual(dealt.map(faceUps));
    expect(room.game!.players.map(downs)).toEqual([[0, 0, 1, 2], [0, 0, 1, 2], [0, 0, 1, 2]]);
    expect(room.game!.status.at).toBe('dealing');
    standUp(room, c); // up from cards that are dealt but not played: they come off the table, and C watches at once
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2:w']);
    expect(room.game!.players).toEqual(dealt);
    expect(room.game!.status.at).toBe('dealing');
    opening(room, a);
    sendIntent(room, a, 0, { k: 'nertz' });
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2:w']);
    startRound(room, a);
    room.disconnect(b);
    const before = room.game;
    room.handle(a, { t: 'redeal' }); // one at the table and one watching by choice: not a round
    expect(room.game).toBe(before);
    // Whoever sits down while everyone dealt in is away is dealt in beside them: someone away keeps the cards they were dealt.
    room.handle(a, { t: 'host', id: 1 }); // (the table is B's from here: nobody deals for a host who is away)
    room.disconnect(a);
    sitDown(room, c); // mid-round: waits
    room.join(b, 'P1', 'tok-0001');
    unpause(room, b); // (with nobody of the round here, it waited)
    sendIntent(room, b, 0, { k: 'nertz' });
    room.handle(b, { t: 'start' });
    // Away before Start, their hands are put aside for them; whoever sits down meanwhile is dealt in beside what is left.
    const theirs = room.game!.players;
    expect(theirs.map((p) => p.seat)).toEqual([1, 2]);
    room.disconnect(b);
    room.disconnect(c);
    expect(room.game!.players).toEqual([]);
    const d = new FakeConn();
    room.join(d, 'D', 'tok-dddd', true);
    expect(room.game!.players.map((p) => p.seat)).toEqual([3]);
    room.join(b, 'P1', 'tok-0001');
    room.join(c, 'P2', 'tok-0002');
    expect(room.game!.players.map((p) => p.seat)).toEqual([1, 2, 3]);
    expect(room.game!.players.slice(0, 2).map(faceUps)).toEqual(theirs.map(faceUps));
  });

  it("before Start, sitting down and standing up change nobody else's face-up cards, only how deep they are buried, and whoever sits back down has the hand they got up from: a hand is its seat's for the round", () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const hands = () => JSON.stringify(room.game!.players);
    const them = () => (room.flush(), a.last.room.players.find((p) => p.id === 2)!);
    room.handle(c, { t: 'seat', seat: 5 }); // (a seat of their own choosing: not the lowest that is free)
    room.handle(a, { t: 'start' });
    const dealt = hands();
    const others = room.game!.players.slice(0, 2).map(faceUps);
    // During the deal, and again while the table waits for Start.
    for (const wait of [0, DEAL_MS]) {
      vi.advanceTimersByTime(wait);
      standUp(room, c);
      expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2:w']);
      expect(room.game!.players.map(faceUps)).toEqual(others);
      expect(room.game!.players.map(downs)).toEqual([[0, 0, 0, 0], [0, 0, 0, 0]]); // (two hands: nothing face-down)
      expect(room.game!.slots).toHaveLength(8);
      expect(checkInvariants(room.game!)).toBeNull();
      sitDown(room, c);
      expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2@5']);
      expect(hands()).toBe(dealt);
      expect(room.game!.slots).toHaveLength(12);
      expect(checkInvariants(room.game!)).toBeNull();
    }
    expect(room.game!.status.at).toBe('ready');
    expect(vi.getTimerCount()).toBe(0); // (nothing is dealt over: the table goes on waiting)
    room.handle(c, { t: 'ready', on: true });
    expect(them()).toMatchObject({ ready: true });
    standUp(room, c);
    sitDown(room, c);
    expect(them()).not.toHaveProperty('ready'); // (ready for the hand they got up from: they say so again)

    // Someone new sits down: dealt in beside the others, and every hand buried as four are.
    const d = new FakeConn();
    room.join(d, 'D', 'tok-dddd');
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'D@2', 'P2@5']);
    expect(room.game!.players.filter((p) => p.seat !== 2).map(faceUps)).toEqual(JSON.parse(dealt).map(faceUps));
    expect(room.game!.players.map(downs)).toEqual(Array.from({ length: 4 }, () => [0, 1, 2, 3]));
    expect(room.game!.slots).toHaveLength(16);
    expect(room.game!.status.at).toBe('ready');
    expect(checkInvariants(room.game!)).toBeNull();
    // Up and down again, by their own word or the dealer's, is back at the same seat and the same cards, even with a lower seat free.
    const four = hands();
    standUp(room, a, 3);
    standUp(room, b);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P2@5', 'P1:w', 'D:w']);
    sitDown(room, d);
    sitDown(room, b);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'D@2', 'P2@5']);
    expect(hands()).toBe(four);
    // Whoever takes a seat someone left has the hand that was dealt there.
    room.disconnect(d, 'left');
    expect(hands()).toBe(dealt);
    room.join(new FakeConn(), 'E', 'tok-eeee');
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'E@2', 'P2@5']);
    expect(hands()).toBe(four);

    // Only a deal over shuffles again. And standing up in "1, 2, 3" takes it back to before Start: up at once, as above.
    room.handle(a, { t: 'redeal' });
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2, 5]);
    expect(hands()).not.toBe(four);
    expect(downs(room.game!.players[0]!)).toEqual([0, 1, 2, 3]);
    vi.advanceTimersByTime(DEAL_MS);
    room.handle(a, { t: 'go' });
    expect(room.game!.status.at).toBe('countdown');
    standUp(room, c);
    expect(room.game!.status.at).toBe('ready');
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'E@2', 'P2:w']);
    expect(them()).not.toHaveProperty('up');
  });

  it('before Start, whoever leaves or is sent away takes their hand off the table, and the others are buried as deep as the hands left call for', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(4);
    const [a, , , d] = conns as [FakeConn, FakeConn, FakeConn, FakeConn];
    room.handle(a, { t: 'start' });
    vi.advanceTimersByTime(DEAL_MS);
    const dealt = room.game!.players;
    expect(dealt.map(downs)).toEqual(Array.from({ length: 4 }, () => [0, 1, 2, 3]));
    room.disconnect(d, 'left'); // four to three
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
    expect(room.game!.players.map(downs)).toEqual(Array.from({ length: 3 }, () => [0, 0, 1, 2]));
    expect(room.game!.players.map(faceUps)).toEqual(dealt.slice(0, 3).map(faceUps));
    for (const [i, p] of room.game!.players.entries()) {
      // The three no longer face-down are back at the bottom of the stock (the end drawn last), the rest as it was.
      expect(p.stock).toHaveLength(32);
      expect(p.stock.slice(3)).toEqual(dealt[i]!.stock);
    }
    expect(checkInvariants(room.game!)).toBeNull();
    room.handle(a, { t: 'kick', id: 2 }); // three to two
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1]);
    expect(room.game!.players.map(downs)).toEqual([[0, 0, 0, 0], [0, 0, 0, 0]]);
    expect(room.game!.players.map((p) => p.stock.length)).toEqual([35, 35]);
    expect(room.game!.players.map(faceUps)).toEqual(dealt.slice(0, 2).map(faceUps));
    expect(checkInvariants(room.game!)).toBeNull();
  });

  // SMI-403: someone dealt in who was away at Start kept their hand, which nobody played, and it was scored and recorded.
  it('before Start, someone away has their hand put aside but keeps their seat: back before Start, the same cards; still away as play opens, they are stood up to watch, and sit down again by asking', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    const [a, b] = conns as [FakeConn, FakeConn, FakeConn];
    const hands = () => JSON.stringify(room.game!.players);
    room.handle(a, { t: 'start' });
    const dealt = hands();
    const others = room.game!.players.slice(0, 2).map(faceUps);
    // During the deal, and again while the table waits for Start.
    let c = conns[2]!;
    for (const wait of [0, DEAL_MS]) {
      vi.advanceTimersByTime(wait);
      room.disconnect(c);
      expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2@2']);
      expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1]);
      expect(room.game!.players.map(faceUps)).toEqual(others);
      expect(room.game!.slots).toHaveLength(8);
      expect(checkInvariants(room.game!)).toBeNull();
      c = new FakeConn();
      expect(room.join(c, 'P2', 'tok-0002', true)).toBeNull();
      expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2@2']);
      expect(hands()).toBe(dealt);
    }
    expect(room.game!.status.at).toBe('ready');

    // Still away as play opens (the host until now, who hands the table on first: nobody starts for a host who is away), they are stood up then.
    room.handle(a, { t: 'host', id: 1 });
    room.disconnect(a);
    expect(room.game!.players.map((p) => p.seat)).toEqual([1, 2]);
    room.handle(b, { t: 'go' });
    expect(whereAll(room, b)).toEqual(['P0@0', 'P1@1', 'P2@2']); // (during the count, still seated)
    vi.advanceTimersByTime(START_MS);
    expect(room.game!.status.at).toBe('play');
    expect(whereAll(room, b)).toEqual(['P1@1', 'P2@2', 'P0:w']);
    const a2 = new FakeConn();
    room.join(a2, 'P0', 'tok-0000');
    room.flush();
    expect(a2.last.room).toMatchObject({ seat: null, game: { status: { at: 'play' } } });
    expect(room.game!.players.map((p) => p.seat)).toEqual([1, 2]);
    sendIntent(room, b, 0, { k: 'draw' });
    sendIntent(room, c, 0, { k: 'draw' });
    sendIntent(room, b, 1, { k: 'end', on: true });
    sendIntent(room, c, 1, { k: 'end', on: true });
    expect(room.phase).toBe('results');
    expect(room.lastRound!.scores.map((s) => s.seat)).toEqual([1, 2]);
    // Watching; a seat is theirs by asking, and they are dealt into the next.
    sitDown(room, a2);
    expect(whereAll(room, a2)).toEqual(['P0@0', 'P1@1', 'P2@2']);
    room.handle(b, { t: 'start' });
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
  });

  // SMI-405: someone who closed their window stayed at the table, away, round after round.
  it('away during the count, someone is still at their cards if back before play opens; still away then, they are up from them, and watching once the round is over, their score kept', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    room.handle(a, { t: 'start' });
    vi.advanceTimersByTime(DEAL_MS);
    room.handle(a, { t: 'go' });
    room.disconnect(c);
    const c2 = new FakeConn();
    room.join(c2, 'P2', 'tok-0002');
    vi.advanceTimersByTime(START_MS);
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2@2']);
    sendIntent(room, c2, 0, { k: 'draw' });
    sendIntent(room, a, 0, { k: 'end', on: true });
    sendIntent(room, b, 0, { k: 'end', on: true });
    sendIntent(room, c2, 1, { k: 'end', on: true });
    const before = room.lastRound!.scores.find((s) => s.seat === 2)!;

    room.handle(a, { t: 'start' });
    vi.advanceTimersByTime(DEAL_MS);
    room.handle(a, { t: 'go' });
    room.disconnect(c2);
    vi.advanceTimersByTime(START_MS);
    // Their cards lie as they are, the seat held for them, and the round goes on without their say.
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
    sendIntent(room, a, 1, { k: 'end', on: true });
    sendIntent(room, b, 1, { k: 'end', on: true });
    expect(room.phase).toBe('results');
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2:w']);
    // Their cards were never touched: the round has no line of theirs, and their score and rounds are as they were.
    expect(room.lastRound!.scores.some((s) => s.seat === 2)).toBe(false);
    room.flush();
    expect(a.last.room.players.find((p) => p.name === 'P2')).toMatchObject({ score: before.total, rounds: before.rounds });
  });

  // SMI-405: a hand nobody touched is not scored at the table either, as it is not recorded (SMI-403).
  it('scores only the hands someone played: an untouched one has no line, and its player\'s total and rounds stay as they were', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    room.handle(a, { t: 'addBot', level: 'slow' }); // (with no time going by, it never moves)
    startRound(room, a);
    sendIntent(room, b, 0, { k: 'draw' });
    for (const x of [a, b, c]) sendIntent(room, x, 1, { k: 'end', on: true }); // (a vote is not playing)
    expect(room.lastRound).toMatchObject({ end: { by: 'vote' } });
    expect(room.lastRound!.scores.map((s) => [s.name, s.delta, s.total, s.rounds])).toEqual([['P1', -26, -26, 1]]);
    room.flush();
    expect(a.last.room.players.map((p) => [p.name, p.score, p.rounds])).toEqual([['P0', 0, 0], ['P1', -26, 1], ['P2', 0, 0], [expect.stringMatching(/^🤖 /u), 0, 0]]);
  });

  it('tells everyone who has done something with their cards in the round (`acted`): not for a vote, and nobody again once the next is dealt', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const acted = () => (room.flush(), c.last.room.players.map((p) => [p.name, !!p.acted]));
    startRound(room, a);
    expect(acted()).toEqual([['P0', false], ['P1', false], ['P2', false]]);
    sendIntent(room, b, 0, { k: 'draw' });
    sendIntent(room, a, 0, { k: 'end', on: true }); // (a vote is not playing)
    expect(acted()).toEqual([['P0', false], ['P1', true], ['P2', false]]);
    for (const [x, seq] of [[b, 1], [c, 0]] as const) sendIntent(room, x, seq, { k: 'end', on: true });
    expect(room.phase).toBe('results');
    startRound(room, a);
    expect(acted()).toEqual([['P0', false], ['P1', false], ['P2', false]]);
  });

  it('whoever is away as play opens is stood up, whoever hosted it too, away so long that the table is no longer theirs; not with nobody here, nor the first time after a restart', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    const [a, b] = conns as [FakeConn, FakeConn, FakeConn];
    room.handle(a, { t: 'addBot', level: 'slow' });
    room.disconnect(a); // (the host, for a minute more)
    vi.advanceTimersByTime(HOST_AWAY_MS);
    startRound(room, b);
    expect(whereAll(room, b)).toEqual(['P1@1', 'P2@2', expect.stringMatching(/^🤖 \w+@3$/u), 'P0:w']); // (a bot is never away)
    const a2 = new FakeConn();
    room.join(a2, 'P0', 'tok-0000');
    room.flush();
    expect(a2.last.room.players.find((p) => p.name === 'P0')).toMatchObject({ seat: null, isHost: false });
    const before = room.game;
    room.handle(a2, { t: 'redeal' }); // (no longer theirs to deal over)
    expect(room.game).toBe(before);
    room.handle(b, { t: 'redeal' });
    expect(room.game).not.toBe(before);

    // Nobody of the round here as play opens: it waits for them, and nobody is stood up.
    const two = roomWith(2);
    const [x, y] = two.conns as [FakeConn, FakeConn];
    two.room.handle(x, { t: 'start' });
    vi.advanceTimersByTime(DEAL_MS);
    two.room.handle(x, { t: 'go' });
    two.room.disconnect(x);
    two.room.disconnect(y);
    vi.advanceTimersByTime(START_MS);
    expect(two.room.game!.status.at).toBe('play');
    two.room.join(x, 'P0', 'tok-0000');
    expect(whereAll(two.room, x)).toEqual(['P0@0', 'P1@1']);

    // Back from a restart, everyone is away: the first round played after it stands nobody up, the next does.
    const three = roomWith(3);
    const back = Room.restored(wire(three.room.kept()), { rng: seeded(2), schedule: () => {} })!;
    const [p, q] = [new FakeConn(), new FakeConn()];
    back.join(p, 'P0', 'tok-0000');
    back.join(q, 'P1', 'tok-0001');
    startRound(back, p);
    expect(whereAll(back, p)).toEqual(['P0@0', 'P1@1', 'P2@2']);
    sendIntent(back, p, 0, { k: 'end', on: true });
    sendIntent(back, q, 0, { k: 'end', on: true });
    startRound(back, p);
    expect(whereAll(back, p)).toEqual(['P0@0', 'P1@1', 'P2:w']);
  });

  it('away before Start and given a seat no more by whoever deals, someone is not ready for whichever hand they sit down to next', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    const [a, , c] = conns as [FakeConn, FakeConn, FakeConn];
    room.handle(a, { t: 'start' });
    vi.advanceTimersByTime(DEAL_MS);
    room.handle(c, { t: 'ready', on: true });
    room.flush();
    const id = c.room.me;
    room.disconnect(c);
    room.handle(a, { t: 'sit', id, on: false });
    room.handle(a, { t: 'addBot', level: 'slow' }); // (at the seat they had, with the hand put aside there)
    const c2 = new FakeConn();
    room.join(c2, 'P2', 'tok-0002');
    room.handle(c2, { t: 'sit', on: true });
    room.flush();
    const them = a.last.room.players.find((p) => p.id === id)!;
    expect(them.seat).toBe(3);
    expect(them.ready).toBeUndefined();
  });

  it("before Start, whoever deals may seat a bot and take one off, the way a person sits down and gets up: nobody else's face-up cards change; not once play is open", () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    const hands = () => JSON.stringify(room.game!.players);
    const bots = () => (room.flush(), a.last.room.players.filter((p) => p.bot));
    room.handle(a, { t: 'start' });
    const dealt = hands();
    // During the deal, and again while the table waits for Start.
    for (const wait of [0, DEAL_MS]) {
      vi.advanceTimersByTime(wait);
      room.handle(b, { t: 'addBot', level: 'slow' }); // (not theirs to seat)
      expect(bots()).toEqual([]);
      room.handle(a, { t: 'addBot', level: 'slow' });
      expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', `${bots()[0]!.name}@2`]);
      expect(room.game!.players.slice(0, 2).map(faceUps)).toEqual(JSON.parse(dealt).map(faceUps));
      expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
      expect(room.game!.players.map(downs)).toEqual([[0, 0, 1, 2], [0, 0, 1, 2], [0, 0, 1, 2]]); // (everyone buried as three are)
      expect(bots()[0]).toMatchObject({ ready: true }); // (a bot never holds up Start)
      expect(room.game!.slots).toHaveLength(12);
      expect(checkInvariants(room.game!)).toBeNull();
      const three = hands();
      room.handle(b, { t: 'removeBot', seat: 2 }); // (not theirs to take off)
      expect(hands()).toBe(three);
      room.handle(a, { t: 'removeBot', seat: 2 });
      expect(bots()).toEqual([]);
      expect(hands()).toBe(dealt);
      expect(room.game!.slots).toHaveLength(8);
      expect(checkInvariants(room.game!)).toBeNull();
      // A bot seated where one was taken off has the hand that was dealt there, as a person would.
      room.handle(a, { t: 'addBot', level: 'slow' });
      expect(hands()).toBe(three);
      room.handle(a, { t: 'removeBot', seat: 2 });
    }
    expect(room.game!.status.at).toBe('ready');
    expect(vi.getTimerCount()).toBe(0); // (nothing is dealt over: the table goes on waiting)
    // In "1, 2, 3" no bot sits down; one taken off takes the count back to before Start, as a person getting up does.
    room.handle(a, { t: 'addBot', level: 'slow' });
    room.handle(a, { t: 'go' });
    const counting = room.game;
    room.handle(a, { t: 'addBot', level: 'slow' });
    expect(room.game).toBe(counting);
    expect(bots()).toHaveLength(1);
    room.handle(a, { t: 'removeBot', seat: 2 });
    expect(room.game!.status.at).toBe('ready');
    expect(bots()).toEqual([]);
    expect(hands()).toBe(dealt);
    // From play on, neither.
    room.handle(a, { t: 'addBot', level: 'slow' });
    room.handle(a, { t: 'go' });
    vi.advanceTimersByTime(START_MS);
    expect(room.game!.status.at).toBe('play');
    room.handle(a, { t: 'addBot', level: 'slow' });
    room.handle(a, { t: 'removeBot', seat: 2 });
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
    expect(bots()).toHaveLength(1);
  });

  describe('getting up in the deal or the count (SMI-419)', () => {
    /**
     * P0 (who deals), P1, a bot at seat 3, and at seat 2 whoever gets up: P2, or a bot (id 2 either way). P1 has said
     * ready. Each way of getting up is what `up` records; where it puts them is what each case expects.
     */
    const WAYS = [
      { how: 'stands up', bot: false, to: 'watching', up: (room: Room, [, , c]: FakeConn[]) => standUp(room, c!) },
      { how: 'is stood up by whoever deals', bot: false, to: 'watching', up: (room: Room, [a]: FakeConn[]) => standUp(room, a!, 2) },
      { how: 'leaves', bot: false, to: 'gone', up: (room: Room, [, , c]: FakeConn[]) => room.disconnect(c!, 'left') },
      { how: 'is sent away', bot: false, to: 'gone', up: (room: Room, [a]: FakeConn[]) => room.handle(a!, { t: 'kick', id: 2 }) },
      { how: 'is taken off (a bot)', bot: true, to: 'gone', up: (room: Room, [a]: FakeConn[]) => room.handle(a!, { t: 'removeBot', seat: 2 }) },
    ] as const;
    const table = (bot: boolean) => {
      const { room, conns } = roomWith(bot ? 2 : 3);
      const [a, b] = conns as [FakeConn, FakeConn];
      if (bot) room.handle(a, { t: 'addBot', level: 'slow' });
      else room.handle(a, { t: 'seat', seat: 3 }); // (keeps seat 2 for P2, below)
      if (!bot) room.handle(conns[2]!, { t: 'seat', seat: 2 });
      room.handle(a, { t: 'addBot', level: 'slow' });
      room.handle(a, { t: 'start' });
      room.handle(b, { t: 'ready', on: true });
      return { room, conns, a, b };
    };
    /** Where id 2 is, as P0's window sees them: at a seat, watching, or off the list. */
    const where = (room: Room, a: FakeConn) => {
      room.flush();
      const p = a.last.room.players.find((q) => q.id === 2);
      return !p ? 'gone' : p.seat === null ? 'watching' : `@${p.seat}`;
    };

    for (const { how, bot, to, up } of WAYS) {
      it(`whoever ${how} in the count takes it back to waiting for Start: they are ${to} at once, the others' hands stay and are rebalanced, and only the dealer's Start counts again`, () => {
        vi.useFakeTimers();
        const { room, conns, a, b } = table(bot);
        vi.advanceTimersByTime(DEAL_MS);
        room.handle(a, { t: 'go' });
        expect(room.game!.status.at).toBe('countdown');
        expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2, 3]);
        const others = room.game!.players.filter((p) => p.seat !== 2).map(faceUps);
        up(room, conns);
        expect(room.game!.status.at).toBe('ready');
        expect(where(room, a)).toBe(to);
        expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 3]);
        expect(room.game!.players.map(faceUps)).toEqual(others);
        expect(room.game!.players.map(downs)).toEqual(Array.from({ length: 3 }, () => [0, 0, 1, 2])); // (buried as three are)
        expect(room.game!.slots).toHaveLength(12);
        expect(checkInvariants(room.game!)).toBeNull();
        // Everyone is told, and nothing of the count runs on: no timer, no bot.
        for (const conn of [a, b]) expect(conn.last.room).toMatchObject({ timerMs: null, game: { status: { at: 'ready' } } });
        expect(b.last.room.players.find((p) => p.id === 1)).toMatchObject({ ready: true }); // (the others' word stands, as before any Start)
        expect(vi.getTimerCount()).toBe(0);
        vi.advanceTimersByTime(START_MS * 3);
        expect(room.game!.status.at).toBe('ready');
        // The dealer's Start is the one way on.
        room.handle(a, { t: 'go' });
        vi.advanceTimersByTime(START_MS);
        expect(room.game!.status.at).toBe('play');
        expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 3]);
        room.close();
      });

      it(`whoever ${how} in the deal is ${to} at once, the deal going on to the wait for Start, and the others' hands rebalanced`, () => {
        vi.useFakeTimers();
        const { room, conns, a } = table(bot);
        expect(room.game!.status.at).toBe('dealing');
        up(room, conns);
        expect(room.game!.status.at).toBe('dealing');
        expect(where(room, a)).toBe(to);
        expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 3]);
        expect(room.game!.players.map(downs)).toEqual(Array.from({ length: 3 }, () => [0, 0, 1, 2]));
        expect(checkInvariants(room.game!)).toBeNull();
        vi.advanceTimersByTime(DEAL_MS + START_MS * 3);
        expect(room.game!.status.at).toBe('ready'); // (and no further: Start is the dealer's)
        room.close();
      });
    }

    it('someone merely away in the count takes nothing back: it goes on, their cards with it', () => {
      vi.useFakeTimers();
      const { room, conns, a } = table(false);
      vi.advanceTimersByTime(DEAL_MS);
      room.handle(a, { t: 'go' });
      room.disconnect(conns[2]!);
      expect(room.game!.status.at).toBe('countdown');
      expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2, 3]);
      vi.advanceTimersByTime(START_MS);
      expect(room.game!.status.at).toBe('play');
      room.close();
    });
  });

  it('a line of the score sheet is its player\'s, not its seat\'s: whoever has the seat next is not shown as them, and they are back in it if it is free', () => {
    const { room, conns } = roomWith(MAX_PLAYERS, { deal: rigged([0]) });
    const w = new FakeConn();
    room.join(w, 'W', 'tok-wwww', true);
    startRound(room, conns[0]!);
    for (const c of conns) sendIntent(room, c, 0, { k: 'draw' }); // (everyone plays: a hand nobody touched has no line)
    sendIntent(room, conns[0]!, 1, { k: 'nertz' });
    standUp(room, conns[3]!);
    room.flush();
    expect(w.last.room).toMatchObject({ me: MAX_PLAYERS, seat: 3 });
    expect(w.last.room.rounds.at(-1)!.scores.find((s) => s.seat === 3)).toMatchObject({ id: 3, name: 'P3' }); // still on the sheet, as P3's
    expect(w.last.room.rounds.at(-1)!.scores.some((s) => s.id === MAX_PLAYERS)).toBe(false);
    // (Up and straight down again: into the same seat.)
    standUp(room, conns[5]!);
    sitDown(room, conns[5]!);
    room.flush();
    expect(w.last.room.players.find((p) => p.name === 'P5')).toMatchObject({ seat: 5 });
    // (Also when a lower seat is free: P8 is sent away, P9 stands up and sits down, and has seat 9 again, not 8.)
    room.handle(conns[8]!, { t: 'kick', id: 3 }); // not theirs to send away
    room.handle(conns[0]!, { t: 'kick', id: 8 });
    standUp(room, conns[9]!);
    sitDown(room, conns[9]!);
    room.flush();
    expect(w.last.room.players.find((p) => p.name === 'P9')).toMatchObject({ seat: 9 });
    // P3, whose seat W has: the lowest that is free.
    sitDown(room, conns[3]!);
    room.flush();
    expect(w.last.room.players.find((p) => p.name === 'P3')).toMatchObject({ seat: 8 });
  });

  it('someone sent away while their cards are in a round is gone when it ends: their line staying, not back by their token', () => {
    const { room, conns } = roomWith(3, { deal: rigged([1]) });
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, c, 0, { k: 'draw' });
    room.disconnect(c); // (away or here, they can be sent away)
    room.handle(b, { t: 'kick', id: 2 }); // not theirs to send away
    room.handle(a, { t: 'kick', id: 2 });
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]); // the cards stay for the round
    const back = new FakeConn();
    room.join(back, 'P2', 'tok-0002', true); // not back into them: a stranger, waiting for a seat
    room.flush();
    expect(back.last.room).toMatchObject({ me: 3, seat: null });
    room.disconnect(back, 'left');
    sendIntent(room, b, 0, { k: 'nertz' });
    room.flush();
    expect(room.phase).toBe('results');
    expect(a.last.room.players.map((p) => p.name)).toEqual(['P0', 'P1']);
    expect(a.last.room.rounds.at(-1)!.scores.find((s) => s.seat === 2)).toMatchObject({ id: 2, name: 'P2' });
  });

  it('whoever leaves in the middle of a round is gone for good: their cards lie there until it is over, back they are someone new; after it they are off the list, their line staying', () => {
    const { room, conns } = roomWith(3, { deal: rigged([0]) });
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const late = new FakeConn();
    startRound(room, a);
    sendIntent(room, b, 0, { k: 'draw' });
    sendIntent(room, c, 0, { k: 'draw' });
    room.disconnect(c, 'left');
    room.join(late, 'Late', 'tok-late', true);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2@2', 'Late:q']); // listed while their cards lie there, as having left
    expect(a.last.room.players.filter((p) => p.up).map((p) => [p.name, p.up])).toEqual([['P2', 'left']]);
    const again = new FakeConn();
    room.join(again, 'P2', 'tok-0002'); // back, by their token: not into their cards, but to watch
    room.flush();
    expect(again.last.room).toMatchObject({ me: 4, seat: null });
    room.disconnect(again, 'left'); // (and off again: a watcher goes at once)
    sendIntent(room, a, 0, { k: 'nertz' });
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'Late@2']); // the round is over: gone, and the seat is the next one's
    expect(a.last.room.rounds.at(-1)!.scores.find((s) => s.seat === 2)).toMatchObject({ id: 2, name: 'P2', delta: -26, total: -26 });
    expect(a.last.room.rounds.at(-1)!.scores.find((s) => s.seat === 2)).not.toHaveProperty('gone');
    // On the score sheet there is nothing to wait for: whoever leaves is off the list at once.
    room.disconnect(b, 'left');
    expect(whereAll(room, a)).toEqual(['P0@0', 'Late@2']);
    expect(a.last.room.rounds.at(-1)!.scores.map((s) => s.name)).toEqual(['P0', 'P1', 'P2']);
    room.handle(a, { t: 'start' });
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 2]);
    expect(checkInvariants(room.game!)).toBeNull();
  });

  it("a line of the sheet keeps the handle of whoever played it signed in, so they can still be followed from it once they have left; told as a player's is", () => {
    const room = new Room('TEST', { rng: seeded(1), schedule: () => {}, deal: rigged([0]) });
    const [a, b, c, d] = [new FakeConn(), new FakeConn(), new FakeConn(), new FakeConn()];
    const as = (handle: string, hidden = false) => ({ id: `account-${handle}`, handle, picture: null, private: hidden });
    room.join(a, 'Ann', 'tok-aaaa', true, as('ann'));
    room.join(b, 'Bo', 'tok-bbbb', true, as('bo'));
    room.join(c, 'Cy', 'tok-cccc', true, as('cy', true)); // private: no handle anywhere
    room.join(d, 'Di', 'tok-dddd', true); // a guest
    startRound(room, a);
    for (const conn of [b, c, d]) sendIntent(room, conn, 0, { k: 'draw' });
    sendIntent(room, a, 0, { k: 'nertz' });
    expect(room.rounds.at(-1)!.scores.map((s) => [s.name, s.handle])).toEqual([['Ann', 'ann'], ['Bo', 'bo'], ['Cy', undefined], ['Di', undefined]]);
    room.disconnect(b, 'left');
    room.flush();
    const handles = (conn: FakeConn) => conn.last.room.rounds.at(-1)!.scores.map((s) => s.handle);
    expect(handles(a)).toEqual([undefined, 'bo', undefined, undefined]); // Bo's, though gone; never one's own
    expect(handles(c)).toEqual(['ann', 'bo', undefined, undefined]);
    expect(handles(d)).toEqual([undefined, undefined, undefined, undefined]); // nobody's, to a guest
    const b2 = new FakeConn();
    room.join(b2, 'Bo', 'tok-bbbb', true, as('bo')); // back, someone new here: their old line is still their own
    room.flush();
    expect(handles(b2)).toEqual(['ann', undefined, undefined, undefined]);
  });

  it('a line of the sheet loses its handle once the account goes private or is deleted, whether or not its player is still here, and a newcomer is not told it', () => {
    const room = new Room('TEST', { rng: seeded(1), schedule: () => {}, deal: rigged([0]) });
    const [a, b, c] = [new FakeConn(), new FakeConn(), new FakeConn()];
    const as = (handle: string, hidden = false) => ({ id: `account-${handle}`, handle, picture: null, private: hidden });
    room.join(a, 'Ann', 'tok-aaaa', true, as('ann'));
    room.join(b, 'Bo', 'tok-bbbb', true, as('bo'));
    room.join(c, 'Cy', 'tok-cccc', false, as('cy'));
    startRound(room, a);
    sendIntent(room, b, 0, { k: 'draw' });
    sendIntent(room, a, 0, { k: 'nertz' });
    room.disconnect(b, 'left');
    room.flush();
    const handles = (conn: FakeConn) => conn.last.room.rounds.at(-1)!.scores.map((s) => s.handle);
    expect(handles(c)).toEqual(['ann', 'bo']);
    room.reaccount(as('bo', true)); // Bo, long gone from the table, makes their page private
    room.flush();
    expect(handles(c)).toEqual(['ann', undefined]);
    const d = new FakeConn();
    room.join(d, 'Di', 'tok-dddd', false, as('di'));
    room.flush();
    expect(handles(d)).toEqual(['ann', undefined]);
    room.forgetAccount('account-ann'); // Ann deletes their account
    room.flush();
    expect(handles(c)).toEqual([undefined, undefined]);
    const e = new FakeConn();
    room.join(e, 'Ed', 'tok-eeee', false, as('ed'));
    room.flush();
    expect(handles(e)).toEqual([undefined, undefined]);
    expect(room.kept().rounds.at(-1)!.scores.map((s) => [s.handle, s.account])).toEqual([[undefined, undefined], [undefined, undefined]]);
    expect(JSON.stringify(e.last.room.rounds)).not.toContain('account-'); // (and the account of a line that has one is never told)
  });

  describe('an earlier round of the sheet links the page of its player as it now is', () => {
    const as = (handle: string, hidden = false, id = handle) => ({ id: `account-${id}`, handle, picture: null, private: hidden });
    /** Ann and Bob, signed in, play two rounds (and Ann leaves): Bob's window has both. */
    const twoRounds = () => {
      const room = new Room('TEST', { rng: seeded(1), schedule: () => {}, deal: rigged([0]) });
      const [a, b] = [new FakeConn(), new FakeConn()];
      room.join(a, 'Ann', 'tok-aaaa', true, as('ann'));
      room.join(b, 'Bob', 'tok-bbbb', true, as('bob'));
      for (let n = 0; n < 2; n++) {
        startRound(room, a);
        sendIntent(room, b, n, { k: 'draw' });
        sendIntent(room, a, n, { k: 'nertz' });
        room.flush();
      }
      room.disconnect(a, 'left');
      room.flush();
      return { room, b };
    };
    const anns = (rounds: readonly RoundResult[]) => rounds.map((r) => r.scores.find((s) => s.name === 'Ann')!.handle);

    it('a page made private is no longer linked from any round the window already has', () => {
      const { room, b } = twoRounds();
      expect(anns(b.rounds)).toEqual(['ann', 'ann']);
      room.reaccount(as('ann', true));
      room.flush();
      expect(anns(room.kept().rounds)).toEqual([undefined, undefined]);
      expect(b.last.room.rounds.map((r) => r.round)).toEqual([1, 2]); // (the whole sheet again)
      expect(anns(b.rounds)).toEqual([undefined, undefined]);
    });

    it('a handle changed after leaving is the one linked, to the window that was there and to a newcomer', () => {
      const { room, b } = twoRounds();
      room.reaccount(as('annie', false, 'ann'));
      const c = new FakeConn();
      room.join(c, 'Cy', 'tok-cccc', false, as('cy'));
      room.flush();
      expect(anns(b.rounds)).toEqual(['annie', 'annie']);
      expect(anns(c.rounds)).toEqual(['annie', 'annie']);
      const sent = b.states.length;
      room.reaccount(as('annie', false, 'ann')); // (the same again changes no line, and nothing is sent again)
      room.flush();
      expect(b.states.length).toBe(sent);
    });
  });

  it('whoever deals may stand someone up in the middle of a round: their cards lie there, the votes go on without them, and they watch once it is over', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    const held = room.game!.players[2]!.nertz.at(-1)!.id;
    sendIntent(room, c, 0, hold(held)); // C picks a card up, and then is no longer looking
    sendIntent(room, a, 0, { k: 'draw' });
    sendIntent(room, a, 1, { k: 'stuck', on: true });
    sendIntent(room, b, 0, { k: 'stuck', on: true });
    standUp(room, b, 2); // not theirs to do
    expect(room.game!.players.map((p) => p.stuck)).toEqual([true, true, false]); // C, here, holds the table up
    standUp(room, a, 2);
    // Those who remain were all stuck: the stocks are turned over. C's card went home.
    expect(room.game!.players.map((p) => p.stuck)).toEqual([false, false, false]);
    expect(room.game!.players[0]!.waste).toHaveLength(0);
    expect(room.game!.players[2]!).toMatchObject({ holding: null });
    expect(room.game!.players[2]!.nertz.at(-1)!.id).toBe(held);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2@2']); // the seat is held for their cards, which lie there
    expect(a.last.room.players.filter((p) => p.up).map((p) => [p.name, p.up])).toEqual([['P2', 'stood']]);
    expect(c.closed).toBe(false);
    expect(c.last.room).toMatchObject({ me: 2, seat: null }); // here, watching
    expect(endVote(a.last.room.game!, seatedPeople(a.last.room.players))).toEqual({ voters: 2, voted: 0 }); // (as every window counts it)
    // Their cards are not theirs to play any more, nor to sit back down to until the round is over; nor are they back in them by a reload.
    const before = room.game;
    sendIntent(room, c, 1, { k: 'draw' });
    sitDown(room, c);
    sitDown(room, a, 2);
    room.disconnect(c);
    const c2 = new FakeConn();
    room.join(c2, 'P2', 'tok-0002');
    room.flush();
    expect(c2.last.room).toMatchObject({ me: 2, seat: null });
    expect(room.game).toBe(before);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2@2']);
    // The vote to end the round is had between the two who play it.
    sendIntent(room, a, 2, { k: 'end', on: true });
    sendIntent(room, b, 1, { k: 'end', on: true });
    expect(room.phase).toBe('results');
    expect(room.lastRound).toMatchObject({ end: { by: 'vote' } });
    // Scored as they lie, as theirs; and watching now, free to sit down again.
    const line = room.lastRound!.scores.find((s) => s.seat === 2)!;
    expect(line).toMatchObject({ id: 2, name: 'P2', delta: -26, total: -26, rounds: 1 });
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2:w']);
    sitDown(room, c2);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2@2']);
  });

  it('whoever deals may send away someone who holds a round up: the vote to end it is had among those who remain', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, c, 0, { k: 'draw' });
    sendIntent(room, a, 0, { k: 'end', on: true });
    sendIntent(room, b, 0, { k: 'end', on: true });
    expect(room.phase).toBe('playing'); // C, here, has not voted
    room.handle(b, { t: 'kick', id: 2 }); // not theirs to do
    expect(c.closed).toBe(false);
    room.handle(a, { t: 'kick', id: 2 });
    expect(c.closed).toBe(true);
    expect(room.phase).toBe('results');
    expect(room.lastRound).toMatchObject({ end: { by: 'vote' } });
    expect(room.lastRound!.scores.find((s) => s.seat === 2)).toMatchObject({ id: 2, name: 'P2' }); // scored as they lie, as theirs
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1']);
    // Someone stood up from their cards may still be sent away before the round is over: then it is as if they had been at once.
    const d = new FakeConn();
    room.join(d, 'D', 'tok-dddd', true);
    startRound(room, a);
    sendIntent(room, d, 0, { k: 'draw' });
    standUp(room, a, 3);
    room.handle(a, { t: 'kick', id: 3 });
    expect(d.closed).toBe(true);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'D@2']); // (their cards lie there till the round is over)
    sendIntent(room, a, 1, { k: 'end', on: true });
    sendIntent(room, b, 1, { k: 'end', on: true });
    expect(room.phase).toBe('results');
    expect(room.lastRound!.scores.find((s) => s.id === 3)).toMatchObject({ name: 'D' });
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1']);
  });

  // SMI-86: whoever paused left, and the window of someone in the queue offered to unpause, which the server ignored.
  it('paused: anyone in the round unpauses it, and whoever deals, even watching; nobody else, and nobody but those in it pauses', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const paused = () => (room.flush(), c.last.room.paused);
    standUp(room, a); // whoever deals watches this round
    startRound(room, a);
    const w = new FakeConn();
    room.join(w, 'W', 'tok-wwww', true); // in the queue: the round is on
    room.handle(a, { t: 'pause', on: true });
    room.handle(w, { t: 'pause', on: true });
    expect(paused()).toBeNull();

    room.handle(b, { t: 'pause', on: true });
    room.disconnect(b, 'left'); // and goes, for good
    expect(paused()).toEqual({ by: 'player', id: 1 });
    room.handle(w, { t: 'pause', on: false });
    expect(paused()).toEqual({ by: 'player', id: 1 });
    unpause(room, c);
    expect(paused()).toBeNull();

    room.handle(c, { t: 'pause', on: true });
    unpause(room, a);
    expect(paused()).toBeNull();
  });

  it('unpaused, the round counts back in, still paused, then play goes on; paused again, stopped for an update or left by everyone of it as it counts, it stays paused', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    room.handle(a, { t: 'addBot', level: 'fast' });
    startRound(room, a);
    const w = new FakeConn();
    room.join(w, 'W', 'tok-wwww'); // watching: not of the round
    const view = () => (room.flush(), w.last.room);
    room.handle(a, { t: 'pause', on: true });
    const lying = JSON.stringify(room.game);
    room.handle(b, { t: 'pause', on: false });
    expect(view()).toMatchObject({ paused: { by: 'player', id: 0, resuming: true }, timerMs: START_MS, clock: { running: false } });
    room.handle(a, { t: 'pause', on: false }); // (counting already: nothing changes)
    vi.advanceTimersByTime(START_MS - 1);
    sendIntent(room, b, 0, { k: 'draw' }); // nobody moves as it counts, and no bot plays
    expect(JSON.stringify(room.game)).toBe(lying);
    room.flush();
    expect(b.last.room).toMatchObject({ paused: { resuming: true }, timerMs: 1, clock: { running: false } }); // (as told B, whose draw was refused: nothing changed for W)
    vi.advanceTimersByTime(1);
    expect(view()).toMatchObject({ paused: null, timerMs: null, clock: { running: true } });
    sendIntent(room, b, 1, { k: 'draw' });
    expect(JSON.stringify(room.game)).not.toBe(lying);

    // Paused again as it counts: the count is called off.
    room.handle(a, { t: 'pause', on: true });
    room.handle(a, { t: 'pause', on: false });
    vi.advanceTimersByTime(START_BEAT_MS);
    room.handle(b, { t: 'pause', on: true });
    expect(view()).toMatchObject({ paused: { by: 'player', id: 1 }, timerMs: null });
    vi.advanceTimersByTime(START_MS);
    expect(view().paused).toEqual({ by: 'player', id: 1 });

    // Stopped for an update as it counts: paused by the update, and unpaused as ever.
    room.handle(a, { t: 'pause', on: false });
    room.halt();
    vi.advanceTimersByTime(START_MS);
    expect(view()).toMatchObject({ paused: { by: 'update', done: false }, timerMs: null });
    unpause(room, a);
    expect(view().paused).toBeNull();

    // Everyone of it gone as it counts: it waits for them.
    room.handle(a, { t: 'pause', on: true });
    room.handle(a, { t: 'pause', on: false });
    room.disconnect(a);
    room.disconnect(b);
    vi.advanceTimersByTime(START_MS);
    expect(view().paused).toEqual({ by: 'player', id: 0 });
  });

  it('a round nobody plays any more is over; and one paused by someone who then got up from it is anyone\'s to unpause', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const paused = () => (room.flush(), c.last.room.paused);
    startRound(room, a);
    room.handle(b, { t: 'pause', on: true });
    standUp(room, a, 1); // whoever deals stands B up, for good
    expect(paused()).toEqual({ by: 'player', id: 1 });
    room.handle(b, { t: 'pause', on: false }); // not theirs any more: they play none of it
    expect(paused()).toEqual({ by: 'player', id: 1 });
    unpause(room, c);
    expect(paused()).toBeNull();
    standUp(room, a, 2);
    expect(room.phase).toBe('playing'); // A plays on
    standUp(room, a); // and stands up too, for now: nobody plays it any more
    expect(room.phase).toBe('results'); // scored as it lies
    expect(room.lastRound).toMatchObject({ end: { by: 'jam' } });
    expect(whereAll(room, a)).toEqual(['P0:w', 'P1:w', 'P2:w']);
  });

  describe('a table quiet for a moment is asked whether it is jammed (SMI-499)', () => {
    // Every work pile taken by a black card and no Ace up anywhere: nothing can ever go anywhere (engine.test.ts,
    // "everyone stuck"). The rest of each deck lies face-down under the first work pile.
    const blocked = ['C9', 'C7', 'S5', 'S3'];
    const dead: Hand = { work: blocked, stock: 'SJ S9 S7 C5 CJ CQ', nertz: 'C2', rest: 0 };
    const dealing = (hands: readonly Hand[]) => (): GameState => ({ ...table(hands), status: { at: 'dealing' } });

    it('a jammed table ends as a jam, with nobody saying they are stuck, once nobody has moved for QUIET_MS', () => {
      vi.useFakeTimers();
      const { room, conns } = roomWith(2, { deal: dealing([dead, { ...dead, stock: 'SQ SK', nertz: 'S2' }]) });
      const [a, b] = conns as [FakeConn, FakeConn];
      startRound(room, a);
      vi.advanceTimersByTime(QUIET_MS * 3);
      expect(room.phase).toBe('playing'); // (nobody has moved yet: nothing to wait out)
      sendIntent(room, a, 0, { k: 'draw' }); // a draw starts the quiet...
      vi.advanceTimersByTime(QUIET_MS - 100);
      sendIntent(room, b, 0, hold('1:S3')); // ...and a card taken up, or put back, starts it over
      sendIntent(room, b, 1, { k: 'release' });
      vi.advanceTimersByTime(QUIET_MS - 100);
      expect(room.phase).toBe('playing');
      sendIntent(room, a, 1, { k: 'draw' }); // (a draw does not: bots draw on and on at a dead table)
      room.handle(b, { t: 'pause', on: true }); // a pause calls it off
      vi.advanceTimersByTime(QUIET_MS * 3);
      expect(room.phase).toBe('playing');
      unpause(room, b); // and play going on starts it again
      vi.advanceTimersByTime(QUIET_MS - 100);
      sendIntent(room, a, 2, { k: 'draw' });
      expect(room.phase).toBe('playing');
      vi.advanceTimersByTime(100);
      expect(room.phase).toBe('results');
      expect(room.lastRound).toMatchObject({ end: { by: 'jam' } });
      expect(room.game!.players.some((p) => p.stuck)).toBe(false);
    });

    it('a table jammed but for a hand whose nertz pile is empty plays on: that player has Nertz to call', () => {
      vi.useFakeTimers();
      const { room, conns } = roomWith(2, { deal: dealing([dead, { ...dead, stock: 'SQ SK', nertz: [] }]) });
      const [a] = conns as [FakeConn];
      startRound(room, a);
      sendIntent(room, a, 0, { k: 'draw' });
      vi.advanceTimersByTime(QUIET_MS * 3);
      expect([room.phase, room.game!.status.at]).toEqual(['playing', 'play']);
    });

    it('a table that is only stuck (a hand has a way on, three moves off) plays on, for the stuck vote to turn the stocks over', () => {
      vi.useFakeTimers();
      // C9 on D10, D8 on C9, and nothing else ever; but for the third hand the 7 of spades then comes off the nertz pile.
      const nowhere: Hand = { work: ['D10', 'C6', 'S5', 'S3'], stock: 'C9 D8', nertz: 'C2', rest: 0 };
      const { room, conns } = roomWith(3, { deal: dealing([nowhere, nowhere, { ...nowhere, nertz: 'S7' }]) });
      const [a] = conns as [FakeConn];
      startRound(room, a);
      sendIntent(room, a, 0, { k: 'draw' });
      vi.advanceTimersByTime(QUIET_MS * 3);
      expect([room.phase, room.game!.status.at]).toEqual(['playing', 'play']);
    });
  });

  it('a bot may be seated as it was at another table: its name, unless someone here has it, and its backs', () => {
    const { room, conns } = roomWith(1);
    const [a] = conns as [FakeConn];
    expect(send(room, a, { t: 'addBot', level: 'fast', name: '  Zed ', backs: { k: 'own', back: 'braid' } })).toBe(true);
    expect(send(room, a, { t: 'addBot', level: 'slow', name: 'Zed' })).toBe(true); // (taken: it gets one of the usual)
    expect(send(room, a, { t: 'addBot', level: 'slow', name: 'P0', backs: { k: 'lot', lot: 'nonsense' } })).toBe(true);
    room.flush();
    expect(a.room.players.filter((p) => p.bot).map((p) => [p.name, p.bot, p.look.backs])).toEqual([
      ['Zed', 'fast', { k: 'own', back: 'braid' }],
      [expect.stringMatching(/^🤖 /u), 'slow', PLAIN_LOOK.backs],
      [expect.stringMatching(/^🤖 /u), 'slow', PLAIN_LOOK.backs],
    ]);
  });

  // SMI-281: the bots played a round out against the hand of the one person at it, whose line had dropped, and it was recorded.
  it('a round whose only person has gone waits for them: paused as theirs, its bots still, nothing recorded; back, they unpause it', () => {
    vi.useFakeTimers();
    const kept: unknown[] = [];
    const { room, conns } = roomWith(1, { record: (r) => kept.push(r) });
    const [a] = conns as [FakeConn];
    room.handle(a, { t: 'addBot', level: 'fast' });
    room.handle(a, { t: 'addBot', level: 'fast' });
    startRound(room, a);
    room.disconnect(a);
    const lying = JSON.stringify(room.game);
    vi.advanceTimersByTime(10 * 60_000);
    expect(JSON.stringify(room.game)).toBe(lying); // no bot has played a card
    expect(room.phase).toBe('playing');
    expect(kept).toEqual([]);

    const back = new FakeConn();
    expect(room.join(back, 'P0', 'tok-0000')).toBeNull();
    room.flush();
    expect(back.room).toMatchObject({ seat: 0, paused: { by: 'player', id: 0 }, clock: { running: false } });
    unpause(room, back);
    room.flush();
    expect(back.room.paused).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(JSON.stringify(room.game)).not.toBe(lying); // and the bots play on
    vi.useRealTimers();
  });

  it('a round goes on while anyone of its own is here; it waits once the last of them has gone, and when play opens on nobody', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    const w = new FakeConn();
    room.handle(a, { t: 'addBot', level: 'slow' });
    startRound(room, a);
    room.join(w, 'W', 'tok-wwww'); // watching: not of the round
    const paused = () => (room.flush(), w.last.room.paused);
    room.disconnect(b);
    expect(paused()).toBeNull(); // A plays on
    room.disconnect(a);
    expect(paused()).toEqual({ by: 'player', id: 0 });
    room.join(b, 'P1', 'tok-0001');
    unpause(room, b); // anyone in it unpauses it
    expect(paused()).toBeNull();

    // Gone during "1, 2, 3": the round is paused as soon as it is played.
    vi.useFakeTimers();
    const alone = roomWith(1);
    const c = alone.conns[0]!;
    alone.room.handle(c, { t: 'addBot', level: 'slow' });
    alone.room.handle(c, { t: 'start' });
    vi.advanceTimersByTime(DEAL_MS);
    alone.room.handle(c, { t: 'go' });
    alone.room.disconnect(c);
    vi.advanceTimersByTime(START_MS);
    expect(alone.room.game!.status.at).toBe('play');
    const back = new FakeConn();
    alone.room.join(back, 'P0', 'tok-0000');
    alone.room.flush();
    expect(back.room.paused).toEqual({ by: 'player', id: 0 });
    vi.useRealTimers();
  });

  // SMI-536: with one line already lost, the other person left (or was sent away, or stood up), and the bot played the round out.
  it('a round waits once the last of its people has gone, however they went: left, sent away, or stood up by whoever deals', () => {
    vi.useFakeTimers();
    for (const how of ['left', 'kicked', 'stood'] as const) {
      const kept: unknown[] = [];
      // Whoever deals watches, to send someone away or stand them up; to leave, they play.
      const { room, conns } = roomWith(how === 'left' ? 2 : 3, { record: (r) => kept.push(r) });
      const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn | undefined];
      if (c) standUp(room, a);
      room.handle(a, { t: 'addBot', level: 'fast' });
      startRound(room, a);
      const [goes, gone, drops] = c ? [1, 2, c] : [0, 1, b];
      room.disconnect(drops); // a phone sleeps: the other plays on
      room.flush();
      expect(a.last.room.paused).toBeNull();
      if (how === 'left') room.disconnect(a, 'left');
      else if (how === 'kicked') room.handle(a, { t: 'kick', id: goes });
      else standUp(room, a, goes);
      const lying = JSON.stringify(room.game);
      vi.advanceTimersByTime(10 * 60_000);
      expect(JSON.stringify(room.game)).toBe(lying); // the bot has played no card
      expect([room.phase, kept]).toEqual(['playing', []]);
      const back = new FakeConn();
      room.join(back, `P${gone}`, `tok-000${gone}`);
      room.flush();
      expect(back.room.paused).toEqual({ by: 'player', id: gone }); // in the name of the one away
    }
    vi.useRealTimers();
  });

  // SMI-536: the bots had said they were stuck, and the one person's line dropping for a moment turned the stocks over.
  it('a lost line is never a say in the stuck vote: with nobody of the round here, the bots alone turn no stock over', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(1, { testing: () => true });
    const me = conns[0]!;
    expect(send(room, me, { t: 'setup', code: '3_stuck' })).toBe(true);
    expect(room.game!.players.map((p) => p.stuck)).toEqual([false, true, true]);
    sendIntent(room, me, 0, { k: 'draw' });
    vi.advanceTimersByTime(10 * STOCK_CARD_MS);
    const mine = () => room.game!.players[0]!;
    const before = { waste: mine().waste.length, stock: mine().stock.length };
    expect(before.waste).toBeGreaterThan(0);
    room.disconnect(me);
    expect([room.game!.reshuffles, mine().waste.length, mine().stock.length]).toEqual([0, before.waste, before.stock]);
    const back = new FakeConn();
    room.join(back, 'You', 'tok-0000');
    room.flush();
    expect(back.room.paused).toEqual({ by: 'player', id: 0 });
    expect([room.game!.reshuffles, mine().waste.length]).toEqual([0, before.waste]);
    vi.useRealTimers();
  });

  describe('a reshuffle waits for a card in hand (SMI-779)', () => {
    /** Two people at a table, both stuck, the first with their Ace of spades in hand (it can go down): and what each does next. */
    const waiting = () => {
      vi.useFakeTimers();
      const { room, conns } = roomWith(2, { deal: rigged() });
      const [a, b] = conns as [FakeConn, FakeConn];
      startRound(room, a);
      const ace = workTop(room.game!, 0, 0);
      const seqs = [0, 0];
      const does = (seat: 0 | 1, intent: Sent) => sendIntent(room, conns[seat]!, seqs[seat]!++, intent);
      const reshuffles = () => room.game!.reshuffles;
      const holding = () => room.game!.players.map((p) => p.holding);
      does(0, { k: 'draw' });
      vi.advanceTimersByTime(10 * STOCK_CARD_MS);
      does(0, { k: 'stuck', on: true });
      does(0, hold(ace));
      does(1, { k: 'stuck', on: true });
      expect([reshuffles(), holding()]).toEqual([0, [ace, null]]);
      return { room, a, b, ace, does, reshuffles, holding };
    };

    it('put down where it goes, it calls the reshuffle off', () => {
      const { room, ace, does, reshuffles } = waiting();
      does(0, move(ace, felt(0, 0)));
      expect(room.game!.players.map((p) => p.stuck)).toEqual([false, true]);
      vi.advanceTimersByTime(RESHUFFLE_WAIT_MS * 3);
      expect([reshuffles(), room.game!.players[0]!.waste.length]).toEqual([0, 3]);
    });

    it('let go, or put down where it does not go, the stocks are turned over at once', () => {
      const one = waiting();
      one.does(0, { k: 'release' });
      expect([one.reshuffles(), one.room.game!.players[0]!.waste.length]).toEqual([1, 0]);
      const two = waiting();
      two.does(0, move(two.ace, { k: 'work', i: 1 }));
      expect([two.reshuffles(), two.holding()]).toEqual([1, [null, null]]);
    });

    it('waits RESHUFFLE_WAIT_MS from when it began to, whatever is taken up since, and then puts the cards back itself', () => {
      const { room, ace, does, reshuffles, holding } = waiting();
      expect(RESHUFFLE_WAIT_MS).toBeGreaterThan(QUIET_MS); // (so the table's quiet is asked about meanwhile)
      vi.advanceTimersByTime(QUIET_MS + 100);
      const theirs = workTop(room.game!, 1, 0);
      does(1, hold(theirs));
      does(0, { k: 'release' }); // (the other still has one)
      does(0, hold(ace));
      vi.advanceTimersByTime(RESHUFFLE_WAIT_MS - QUIET_MS - 101);
      expect([reshuffles(), holding()]).toEqual([0, [ace, theirs]]);
      vi.advanceTimersByTime(1);
      expect([reshuffles(), holding()]).toEqual([1, [null, null]]);
      expect(room.game!.players.some((p) => p.stuck)).toBe(false);
      expect(checkInvariants(room.game!)).toBeNull();
    });

    it('a wait called off leaves nothing of its time to the next', () => {
      const { does, ace, reshuffles } = waiting();
      vi.advanceTimersByTime(RESHUFFLE_WAIT_MS - 500);
      does(0, { k: 'stuck', on: false }); // (they take it back, the card still in hand)
      does(0, { k: 'stuck', on: true });
      vi.advanceTimersByTime(RESHUFFLE_WAIT_MS - 1);
      expect(reshuffles()).toBe(0);
      does(0, move(ace, felt(0, 0)));
      vi.advanceTimersByTime(RESHUFFLE_WAIT_MS);
      expect(reshuffles()).toBe(0);
    });

    it('a pause puts the card back and stops the wait: the stocks are turned over as play goes on', () => {
      const { room, b, reshuffles, holding } = waiting();
      room.handle(b, { t: 'pause', on: true });
      expect(holding()).toEqual([null, null]);
      room.join(new FakeConn(), 'C', 'tok-cccc'); // (to watch: nothing is turned over for that either)
      vi.advanceTimersByTime(RESHUFFLE_WAIT_MS * 3);
      expect(reshuffles()).toBe(0);
      unpause(room, b);
      expect(reshuffles()).toBe(1);
      vi.advanceTimersByTime(RESHUFFLE_WAIT_MS * 3);
      expect(reshuffles()).toBe(1);
    });

    it('whoever holds the card gone, or up from their cards, it waits for them no more', () => {
      const gone = waiting();
      gone.room.disconnect(gone.a);
      expect([gone.reshuffles(), gone.holding()]).toEqual([1, [null, null]]);
      const stood = waiting();
      standUp(stood.room, stood.a);
      expect(stood.reshuffles()).toBe(1);
    });

    it('someone sitting back down, not stuck, calls it off: the card stays in hand', () => {
      vi.useFakeTimers();
      const { room, conns } = roomWith(3, { deal: rigged() });
      const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
      startRound(room, a);
      const ace = workTop(room.game!, 0, 0);
      standUp(room, c);
      sendIntent(room, a, 0, hold(ace));
      sendIntent(room, a, 1, { k: 'stuck', on: true });
      sendIntent(room, b, 0, { k: 'stuck', on: true });
      vi.advanceTimersByTime(QUIET_MS + 100); // (so nothing else asks of the table after they are back)
      sitDown(room, c);
      vi.advanceTimersByTime(RESHUFFLE_WAIT_MS);
      expect([room.game!.reshuffles, room.game!.players[0]!.holding]).toEqual([0, ace]);
    });

    it('a table laid out to see it (`held`): you are stuck once you have a card in hand', () => {
      vi.useFakeTimers();
      const { room, conns } = roomWith(1, { testing: () => true });
      const me = conns[0]!;
      expect(send(room, me, { t: 'setup', code: '4_held' })).toBe(true);
      vi.advanceTimersByTime(3000);
      expect(room.game!.players.map((p) => p.stuck)).toEqual([false, true, true, true]);
      sendIntent(room, me, 0, hold(room.game!.players[0]!.nertz.at(-1)!.id));
      vi.advanceTimersByTime(1000);
      expect([room.game!.players.every((p) => p.stuck), room.game!.reshuffles]).toEqual([true, 0]);
      vi.advanceTimersByTime(RESHUFFLE_WAIT_MS);
      expect([room.game!.players[0]!.holding, room.game!.reshuffles]).toEqual([null, 1]);
    });
  });

  // SMI-536 review: the dealer watching a round of bots alone, the bots stuck, and the stocks never turned over.
  it('a round of bots alone, the dealer watching, is no round waiting for anyone: stuck, the bots turn the stocks over', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(1, { deal: (seats, rng) => setUpStuck(deal(seats, rng), seats[0]!, 'stuck', []) });
    const a = conns[0]!;
    standUp(room, a);
    room.handle(a, { t: 'addBot', level: 'fast' });
    room.handle(a, { t: 'addBot', level: 'fast' });
    startRound(room, a);
    vi.advanceTimersByTime(60_000);
    room.flush();
    expect(a.last.room.paused).toBeNull();
    expect(room.game!.reshuffles).toBeGreaterThan(0);
    vi.useRealTimers();
  });

  it('someone may stand up from their cards for now: as good as away, back by saying so or by playing; watching once the round is over', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const them = () => (room.flush(), a.last.room.players.find((p) => p.id === 2)!);
    startRound(room, a);
    standUp(room, c);
    expect(them()).toMatchObject({ seat: 2, up: 'now' });
    expect(endVote(a.last.room.game!, seatedPeople(a.last.room.players))).toEqual({ voters: 2, voted: 0 }); // (as every window counts it)
    sitDown(room, c);
    expect(them()).not.toHaveProperty('up');
    standUp(room, c);
    sendIntent(room, c, 0, { k: 'draw' }); // playing is sitting back down
    expect(them()).not.toHaveProperty('up');
    // Standing, the other two end the round between them; C's cards are scored as they lie, and C watches from then on.
    standUp(room, c);
    sendIntent(room, a, 0, { k: 'end', on: true });
    sendIntent(room, b, 0, { k: 'end', on: true });
    expect(room.phase).toBe('results');
    expect(room.lastRound!.scores.find((s) => s.seat === 2)).toMatchObject({ id: 2, name: 'P2' });
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1', 'P2:w']);
    expect(them()).not.toHaveProperty('up');
  });

  it('with the cards dealt and one of two gone before Start, the dealer cannot start alone: Start waits for a second player, who is dealt in', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    room.handle(a, { t: 'start' });
    vi.advanceTimersByTime(DEAL_MS);
    const dealt = room.game!.players;
    room.disconnect(b, 'left');
    expect(room.game!.players).toEqual([dealt[0]]); // (B's cards are off the table with them)
    room.handle(a, { t: 'go' });
    expect(room.game!.status.at).toBe('ready');
    const c = new FakeConn();
    room.join(c, 'C', 'tok-cccc'); // (the seat B left, and the hand that was dealt there)
    expect(room.game!.players).toEqual(dealt);
    expect(whereAll(room, a)).toEqual(['P0@0', 'C@1']);
    opening(room, a);
    expect(room.game!.status.at).toBe('play');
    vi.useRealTimers();
  });

  it('a deal over counts nobody who is standing up from their cards: with one other at the table it is refused, and the round goes on', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    standUp(room, b);
    const before = room.game;
    room.handle(a, { t: 'redeal' }); // (it would stand B up to watch, and deal to A alone)
    expect(room.game).toBe(before);
    expect(whereAll(room, a)).toEqual(['P0@0', 'P1@1']);
    sitDown(room, b);
    room.handle(a, { t: 'redeal' });
    expect(room.game).not.toBe(before);
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1]);
  });

  it('says of everyone at the table where they are, on every screen alike: standing for now, stood up, left, sent away, or away as play opened', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(6);
    const [a, b, , d, , f] = conns as FakeConn[];
    room.handle(a!, { t: 'start' });
    vi.advanceTimersByTime(DEAL_MS);
    room.handle(a!, { t: 'go' });
    room.disconnect(f!); // away from the count on: stood up as play opens, their cards lying there
    vi.advanceTimersByTime(START_MS);
    standUp(room, b!); // for now
    standUp(room, a!, 2); // by whoever deals
    room.disconnect(d!, 'left');
    room.handle(a!, { t: 'kick', id: 4 });
    room.flush();
    expect(a!.last.room.players.map((p) => [p.name, p.seat, p.up ?? null, whereabouts(p)])).toEqual([
      ['P0', 0, null, null],
      ['P1', 1, 'now', 'away'],
      ['P2', 2, 'stood', 'watching'],
      ['P3', 3, 'left', 'left'],
      ['P4', 4, 'kicked', 'kicked'],
      ['P5', 5, 'stood', 'away'],
    ]);
    vi.useRealTimers();
  });

  it('a deal over goes by whom it would deal to: someone standing up gives their seat to whoever waits for one, who is dealt in', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    for (let i = 0; i < MAX_PLAYERS; i++) room.handle(a, { t: 'seats', step: -1 }); // (two seats)
    startRound(room, a);
    const c = new FakeConn();
    room.join(c, 'C', 'tok-cccc', true);
    standUp(room, b);
    const before = room.game;
    room.handle(a, { t: 'redeal' });
    expect(room.game).not.toBe(before);
    expect(whereAll(room, a)).toEqual(['P0@0', 'C@1', 'P1:w']);
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1]);
  });

  it('an intent refused does not sit someone standing back down: everyone still sees them standing, and the vote goes on without them', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    standUp(room, c);
    sendIntent(room, c, 0, { k: 'nertz' }); // (their nertz pile is full: refused)
    room.flush();
    expect(a.last.room.players.find((p) => p.id === 2)).toMatchObject({ up: 'now' });
    sendIntent(room, a, 0, { k: 'end', on: true });
    sendIntent(room, b, 0, { k: 'end', on: true });
    expect(room.phase).toBe('results');
  });

  it('a round whose last person leaves it ends at once, as it lies: its bots do not play it out', () => {
    const kept: RoundRecord[] = [];
    const { room, conns } = roomWith(1, { record: (r) => kept.push(r) });
    const [a] = conns as [FakeConn];
    room.handle(a, { t: 'addBot', level: 'fast' });
    room.handle(a, { t: 'addBot', level: 'fast' });
    startRound(room, a);
    sendIntent(room, a, 0, { k: 'draw' });
    const lying = room.game!.players.map((p) => p.stock.length + p.waste.length);
    room.disconnect(a, 'left');
    expect(room.phase).toBe('results');
    expect(room.game!.players.map((p) => p.stock.length + p.waste.length)).toEqual(lying);
    expect(kept.map((r) => [r.end.by, r.hands.map((h) => h.name)])).toEqual([['jam', ['P0']]]);
  });

  it('whoever gives up a seat to watch has a place among those watching even when they are as many as may be: someone long gone makes room', () => {
    const { room, conns } = roomWith(3);
    const [a, , c] = conns as [FakeConn, FakeConn, FakeConn];
    for (let i = 0; i < MAX_PLAYERS; i++) room.handle(a, { t: 'seats', step: -1 }); // (three seats, all taken)
    const watchers = Array.from({ length: MAX_WATCHERS }, () => new FakeConn());
    watchers.forEach((w, i) => expect(room.join(w, `W${i}`, `tok-w${String(i).padStart(3, '0')}`)).toBeNull());
    room.disconnect(watchers[5]!);
    room.disconnect(c);
    startRound(room, a); // (P2, away as play opens, is stood up to watch)
    room.flush();
    const seatless = a.last.room.players.filter((p) => p.seat === null).map((p) => p.name);
    expect(seatless).toHaveLength(MAX_WATCHERS);
    expect(seatless).toContain('P2');
    expect(seatless).not.toContain('W5');
  });

  it('someone only waiting for a seat, stood up to watch, makes no room among those watching: nobody long gone is put out, nor are they', () => {
    const { room, conns } = roomWith(MAX_PLAYERS);
    const q = new FakeConn();
    expect(room.join(q, 'Q', 'tok-qqqq', true)).toBeNull(); // (in the queue: the table is full)
    const watchers = Array.from({ length: MAX_WATCHERS - 1 }, () => new FakeConn());
    watchers.forEach((w, i) => expect(room.join(w, `W${i}`, `tok-w${String(i).padStart(3, '0')}`)).toBeNull());
    room.disconnect(watchers[5]!);
    room.disconnect(q);
    standUp(room, conns[0]!, MAX_PLAYERS); // whoever deals stands Q up, away and waiting
    const seatless = whereAll(room, conns[0]! as FakeConn).filter((w) => !w.includes('@'));
    expect(seatless).toHaveLength(MAX_WATCHERS);
    expect(seatless).toContain('Q:w');
    expect(seatless).toContain('W5:w');
  });

  it('windows that only watch, as many as may be, shut the table to nobody: whoever is new puts the last of them out, and the seated still stand up', () => {
    const { room, conns } = roomWith(MAX_PLAYERS);
    const watchers = Array.from({ length: MAX_WATCHERS }, () => new FakeConn());
    watchers.forEach((w, i) => expect(room.join(w, `W${i}`, `tok-watch-${i}`)).toBeNull());
    const friend = new FakeConn();
    expect(room.join(friend, 'Friend', 'tok-friend-1')).toBeNull();
    expect(watchers.map((w) => w.closed)).toEqual(watchers.map((_, i) => i === MAX_WATCHERS - 1)); // (the last to come, and only them)
    const seatless = whereAll(room, friend).filter((w) => !w.includes('@'));
    expect(seatless).toHaveLength(MAX_WATCHERS);
    expect(seatless).toContain('Friend:w');
    expect(seatless).not.toContain(`W${MAX_WATCHERS - 1}:w`);
    room.handle(watchers[MAX_WATCHERS - 1]!, { t: 'chat', text: 'still here?' }); // (their window is nobody's now)
    expect(friend.said).toEqual([]);
    send(room, conns[3]!, { t: 'sit', on: false });
    room.flush();
    expect(conns[3]!.last.room.seat).toBeNull(); // (a place to watch whether or not there is room)
    expect(whereAll(room, friend).filter((w) => !w.includes('@'))).toHaveLength(MAX_WATCHERS + 1);
  });

  it('nobody is put out for someone new who sits down at once', () => {
    const { room, conns } = roomWith(MAX_PLAYERS);
    const watchers = Array.from({ length: MAX_WATCHERS }, () => new FakeConn());
    watchers.forEach((w, i) => expect(room.join(w, `W${i}`, `tok-watch-${i}`)).toBeNull());
    room.disconnect(conns[9]!, 'left'); // (a seat free, and twenty watching who never asked for it)
    const friend = new FakeConn();
    expect(room.join(friend, 'Friend', 'tok-friend-1')).toBeNull();
    expect(watchers.some((w) => w.closed)).toBe(false);
    room.flush();
    expect(friend.last.room.seat).not.toBeNull();
  });

  it('nobody waiting for a seat, signed in or hosting is put out for someone new: with only them watching, the room is full', () => {
    const { room, conns } = roomWith(MAX_PLAYERS);
    const host = conns[0]!;
    standUp(room, host); // (the host, watching)
    const queued = Array.from({ length: 10 }, () => new FakeConn()); // (the first takes the seat the host gave up; the rest wait)
    queued.forEach((q, i) => expect(room.join(q, `Q${i}`, `tok-queue-${i}`, true)).toBeNull());
    const signed = Array.from({ length: MAX_WATCHERS - 10 }, () => new FakeConn());
    signed.forEach((w, i) => expect(room.join(w, `S${i}`, `tok-sign-${i}`, false, signedAs(`acct-${i}`))).toBeNull());
    expect(room.join(new FakeConn(), 'Late', 'tok-late')).toBe('That room is full.');
    expect([host, ...queued, ...signed].some((c) => c.closed)).toBe(false);
    expect(whereAll(room, host).filter((w) => !w.includes('@'))).toHaveLength(MAX_WATCHERS);
  });

  it('someone stood up with their cards still lying is watching for the chat too', () => {
    const { room, conns } = roomWith(3);
    const [a, , c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, c, 0, { k: 'draw' });
    room.handle(a, { t: 'social', watchText: false });
    standUp(room, a, 2);
    room.handle(c, { t: 'chat', text: 'still at the table?' });
    expect(a.said).toEqual([]);
    expect(whereAll(room, a)).toContain('P2@2'); // (their cards lie there)
  });

  it('a host who stands up still hosts, unless they hand the table on: to a person at it, who has it for good', () => {
    const { room, conns } = roomWith(3, { deal: rigged([1]) });
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const host = () => (room.flush(), c.last.room.players.find((p) => p.isHost)!.name);
    room.handle(a, { t: 'addBot', level: 'slow' }); // (id 3)
    standUp(room, a);
    expect(host()).toBe('P0'); // watching, and still the one who deals
    startRound(room, a);
    expect(room.game!.players.map((p) => p.seat)).toEqual([1, 2, 3]);
    sendIntent(room, b, 0, { k: 'nertz' });
    room.handle(b, { t: 'host', id: 1 }); // not theirs to hand on
    room.handle(a, { t: 'host', id: 3 }); // not to a bot
    room.handle(a, { t: 'host', id: 9 }); // nor to nobody
    expect(host()).toBe('P0');
    room.handle(a, { t: 'host', id: 2 });
    expect(host()).toBe('P2');
    room.handle(a, { t: 'start' }); // no longer theirs
    expect(room.phase).toBe('results');
    room.disconnect(c); // away, the host still hosts: nobody deals in their place
    room.flush();
    expect(b.last.room.players.find((p) => p.isHost)!.name).toBe('P2');
    room.handle(b, { t: 'start' });
    expect(room.phase).toBe('results');
    room.join(c, 'P2', 'tok-0002');
    expect(host()).toBe('P2');
    standUp(room, c);
    room.handle(c, { t: 'host', id: 0 }); // (P0 has no seat: not to someone watching)
    expect(host()).toBe('P2');
  });

  it('lists those at the table, then the queue in the order it will be seated, then those just watching; and moves nobody when a deal over is refused', () => {
    const { room, conns } = roomWith(MAX_PLAYERS);
    const [a, b] = [new FakeConn(), new FakeConn()];
    const seatless = () => (room.flush(), conns[1]!.last.room.players.filter((p) => p.seat === null).map((p) => `${p.name}${p.queued ? ':q' : ':w'}`));
    standUp(room, conns[9]!);
    room.join(a, 'A', 'tok-aaaa', true); // (takes P9's seat)
    room.join(b, 'B', 'tok-bbbb', true);
    expect(seatless()).toEqual(['B:q', 'P9:w']); // P9 came first, but is not waiting
    sitDown(room, conns[9]!);
    expect(seatless()).toEqual(['B:q', 'P9:q']); // and now waits behind B
    // A round with only two of them here; one goes; the dealer's deal over is refused, and B stays where they are.
    for (const c of conns.slice(2)) room.disconnect(c); // (all but two: away as play opens, they are stood up, and P9 waits away)
    room.disconnect(a);
    startRound(room, conns[0]!);
    room.disconnect(conns[1]!);
    room.disconnect(b);
    const before = room.game;
    room.handle(conns[0]!, { t: 'redeal' });
    expect(room.game).toBe(before);
    room.join(b, 'B', 'tok-bbbb');
    room.flush();
    expect(b.last.room.seat).toBeNull();
  });

  it('coalesces a burst into one snapshot per player, and tells only the sender about a rejection', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    room.flush();
    const [sentA, sentB, rev] = [a.states.length, b.states.length, room.rev];

    for (let seq = 0; seq < 5; seq++) sendIntent(room, a, seq, { k: 'draw' });
    room.flush();
    expect(a.states.length).toBe(sentA + 1);
    expect(b.states.length).toBe(sentB + 1);
    expect(a.last).toMatchObject({ ack: 4, rev: rev + 5 });
    expect(b.last).toMatchObject({ ack: -1, rev: rev + 5 });
    expect(a.last.room.game!.players[0]!).toMatchObject({ waste: { length: 3 }, draw: { n: 3 } }); // one draw: the rest were refused while its group is in flight

    const before = room.game;
    sendIntent(room, a, 5, move('no-such-card', { k: 'work', i: 0 }));
    sendIntent(room, a, 5, { k: 'draw' }); // replayed seq: ignored
    sendIntent(room, a, 3, { k: 'draw' }); // stale seq: ignored
    room.flush();
    expect(room.game).toBe(before);
    expect(a.states.length).toBe(sentA + 2);
    expect(a.last).toMatchObject({ ack: 5, rev: rev + 6 });
    expect(b.states.length).toBe(sentB + 1); // nothing changed for b
  });

  it('linearises a race for one pile: first arrival lands, the loser is rejected and its card stays put', () => {
    const { room, conns } = roomWith(2, { deal: rigged() });
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    const [aceA, aceB] = [workTop(room.game!, 0, 0), workTop(room.game!, 1, 0)];
    sendIntent(room, a, 0, move(aceA, felt(-0.5, 0)));
    sendIntent(room, b, 0, move(aceB, felt(0.5, 0)));
    // Both players aim their 2 of spades at a's ace before either has heard about the other.
    const [twoA, twoB] = [workTop(room.game!, 0, 1), workTop(room.game!, 1, 1)];
    sendIntent(room, b, 1, move(twoB, slot(0)));
    sendIntent(room, a, 1, move(twoA, slot(0)));
    room.flush();
    // No fallback: a's 2 would fit b's ace in slot 1, but it was dropped on slot 0, so it goes home.
    expect(room.game!.slots[0]!.cards.map((c) => c.id)).toEqual([aceA, twoB]);
    expect(room.game!.slots[1]!.cards.map((c) => c.id)).toEqual([aceB]);
    expect(filled(room.game!)).toHaveLength(2);
    expect(workTop(room.game!, 0, 1)).toBe(twoA); // a's card never left its pile
    expect(a.last.ack).toBe(1);
    expect(b.last.ack).toBe(1);
    expect(a.last.room.game).toEqual(wire(viewFor(room.game!, a.last.room.seat!)));
    expect(b.last.room.game).toEqual(wire(viewFor(room.game!, b.last.room.seat!)));
    expect(checkInvariants(room.game!)).toBeNull();
  });

  it('two aces racing for one place of the felt both land, each at a place of its own', () => {
    const { room, conns } = roomWith(2, { deal: rigged() });
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    const [aceA, aceB] = [workTop(room.game!, 0, 2), workTop(room.game!, 1, 2)]; // both hearts
    sendIntent(room, b, 0, move(aceB, felt(0, 0)));
    sendIntent(room, a, 0, move(aceA, felt(0, 0)));
    room.flush();
    expect(filled(room.game!)).toEqual([[aceB], [aceA]]);
    expect([a.last.ack, b.last.ack]).toEqual([0, 0]);
    expect(checkInvariants(room.game!)).toBeNull();
  });

  it('resumes the same seat and hand on reconnect, seats a stranger mid-round only to watch, and lets the newest socket win', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, b, 9, { k: 'draw' });
    room.flush();
    const hand = b.last.room.game;

    room.disconnect(b);
    room.flush();
    expect(a.last.room.players[1]).toMatchObject({ seat: 1, connected: false });
    // A stranger who arrives in the middle of the round watches it: no seat yet (a place in the queue), and no cards.
    const stranger = new FakeConn();
    expect(room.join(stranger, 'Stranger', 'tok-zzzz', true)).toBeNull();
    room.flush();
    expect(stranger.last.room).toMatchObject({ me: 2, seat: null, phase: 'playing' });
    expect(stranger.last.room.game!.players.map((p) => p.seat)).toEqual([0, 1]);
    expect(stranger.last.room.players[2]).toMatchObject({ name: 'Stranger', score: 0, rounds: 0, seat: null, queued: true });
    room.handle(stranger, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.flush();
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1]);

    const b2 = new FakeConn();
    expect(room.join(b2, 'P1 again', 'tok-0001', true)).toBeNull();
    room.flush();
    expect(b2.last.room).toMatchObject({ me: 1, seat: 1, phase: 'playing' });
    expect(b2.last.room.game).toEqual(hand);
    expect(b2.last.ack).toBe(-1); // seq numbering is per connection
    expect(a.last.room.players[1]).toMatchObject({ name: 'P1 again', connected: true });

    const b3 = new FakeConn(); // a second tab with the same token takes the seat over
    room.join(b3, 'P1', 'tok-0001', true);
    expect(b2.closed).toBe(true);
    const rev = room.rev;
    sendIntent(room, b2, 0, { k: 'draw' }); // the replaced socket no longer speaks for the seat
    room.disconnect(b2);
    expect(room.rev).toBe(rev);
    expect(room.connected).toBe(3); // a, b and the stranger watching
  });

  it('hands the host role on when the host leaves outside a round, and frees a seat on leaving the lobby', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    room.disconnect(a, 'left');
    room.flush();
    expect(c.last.room.players.map((p) => [p.seat, p.isHost])).toEqual([[1, true], [2, false]]);
    const d = new FakeConn();
    room.join(d, 'Dee', 'tok-dddd', true);
    room.flush();
    expect(d.last.room.seat).toBe(0); // the freed seat is reused
    room.handle(c, { t: 'start' }); // not theirs to deal
    expect(room.phase).toBe('lobby');
    room.handle(b, { t: 'start' });
    expect(room.phase).toBe('playing');
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
  });

  it('a host who leaves in the middle of a round has lost the table at once, their cards lying there: the next person at it who is here has it', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    room.disconnect(a, 'left');
    room.flush();
    expect(c.last.room.players.map((p) => [p.name, p.isHost])).toEqual([['P0', false], ['P1', true], ['P2', false]]);
    const before = room.game;
    room.handle(b, { t: 'redeal' });
    expect(room.game).not.toBe(before);
  });

  // SMI-600: whoever was first at the table and here dealt for a host whose window had gone, and could hand the table
  // to themself: a reload of the host's was enough to lose it for good, and to be sent away.
  it('a host who drops for a moment keeps the table: nobody stands in for them, hands it on or sends them away, and back, it is theirs as it was', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const host = () => (room.flush(), c.room.players.find((p) => p.isHost)?.name);
    room.disconnect(a);
    room.flush();
    expect(c.room.players.map((p) => [p.name, p.isHost, p.connected])).toEqual([['P0', true, false], ['P1', false, true], ['P2', false, true]]); // the host still, and away
    const rev = room.rev;
    expect(send(room, b, { t: 'host', id: 1 })).toBe(true); // (a message the server takes: not theirs to send)
    expect(send(room, b, { t: 'kick', id: 0 })).toBe(true);
    room.handle(b, { t: 'sit', on: false, id: 2 });
    room.handle(b, { t: 'seats', step: -1 });
    room.handle(b, { t: 'unlisted', on: true });
    room.handle(b, { t: 'addBot', level: 'slow' });
    room.handle(b, { t: 'start' });
    vi.advanceTimersByTime(HOST_AWAY_MS - 1);
    expect(room.rev).toBe(rev); // nothing any of it changed
    expect(host()).toBe('P0');
    const back = new FakeConn();
    room.join(back, 'P0', 'tok-0000');
    expect(host()).toBe('P0');
    expect(c.room.players.map((p) => p.name)).toEqual(['P0', 'P1', 'P2']);
    expect(back.closed).toBe(false);
    vi.advanceTimersByTime(HOST_AWAY_MS); // (back, their time away is not running on)
    expect(vi.getTimerCount()).toBe(0);
    room.handle(b, { t: 'start' });
    expect(room.phase).toBe('lobby');
    room.handle(back, { t: 'start' });
    expect(room.phase).toBe('playing');
  });

  it('a host away for a minute has lost the table: it falls to the first person at it who is here, for good, and back they are a player like any other', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const host = (conn = c) => (room.flush(), conn.room.players.find((p) => p.isHost)?.name);
    room.disconnect(a);
    vi.advanceTimersByTime(HOST_AWAY_MS - 1);
    expect(host()).toBe('P0');
    vi.advanceTimersByTime(1);
    expect(host()).toBe('P1');
    expect(vi.getTimerCount()).toBe(0);
    const back = new FakeConn();
    room.join(back, 'P0', 'tok-0000');
    expect(host()).toBe('P1');
    expect(back.room).toMatchObject({ me: 0, seat: 0 }); // in their seat as they were, and not the host
    room.handle(back, { t: 'start' });
    expect(room.phase).toBe('lobby');
    room.handle(b, { t: 'host', id: 0 }); // (theirs again only by the new host's word)
    expect(host()).toBe('P0');

    // With nobody at the table here to have it, no timer runs (a table nobody is at has none), and it is theirs still
    // if they are the first back, however long they were; anyone else first back after the minute has it at once.
    for (const conn of [back, b, c]) room.disconnect(conn);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10 * HOST_AWAY_MS);
    const again = new FakeConn();
    room.join(again, 'P0', 'tok-0000');
    expect(host(again)).toBe('P0');
    room.disconnect(again);
    vi.advanceTimersByTime(HOST_AWAY_MS);
    const c2 = new FakeConn();
    room.join(c2, 'P2', 'tok-0002');
    expect(host(c2)).toBe('P2');
  });

  it('with its host away a table waits for them, in the lobby, before Start and after a round alike, the others shown whose it is and that they are away; a round being played goes on, and anyone in it pauses it', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3, { deal: rigged([1]) });
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    /** Whom the table waits for, as C's window has it: who hosts it, and whether they are here. */
    const waitsFor = () => (room.flush(), c.room.players.filter((p) => p.isHost).map((p) => [p.name, p.connected]));
    room.disconnect(a); // in the lobby
    room.handle(b, { t: 'start' });
    expect(room.phase).toBe('lobby');
    expect(waitsFor()).toEqual([['P0', false]]);
    const a2 = new FakeConn();
    room.join(a2, 'P0', 'tok-0000');
    room.handle(a2, { t: 'start' });
    vi.advanceTimersByTime(DEAL_MS);
    expect(room.game!.status.at).toBe('ready');

    room.disconnect(a2); // the cards dealt, before Start
    room.handle(b, { t: 'go' });
    room.handle(b, { t: 'redeal' });
    expect(room.game!.status.at).toBe('ready');
    expect(waitsFor()).toEqual([['P0', false]]);
    const a3 = new FakeConn();
    room.join(a3, 'P0', 'tok-0000');
    room.handle(a3, { t: 'go' });
    vi.advanceTimersByTime(START_MS);
    expect(room.game!.status.at).toBe('play');

    room.disconnect(a3); // a round being played: it goes on without them
    room.handle(b, { t: 'pause', on: true });
    room.flush();
    expect(c.room.paused).toEqual({ by: 'player', id: 1 });
    unpause(room, c);
    room.flush();
    expect(c.room.paused).toBeNull();
    sendIntent(room, b, 0, { k: 'nertz' });
    expect(room.phase).toBe('results');

    room.handle(b, { t: 'start' }); // the round over
    room.handle(b, { t: 'reset' });
    expect(room).toMatchObject({ phase: 'results', round: 1 });
    expect(waitsFor()).toEqual([['P0', false]]);
    const a4 = new FakeConn();
    room.join(a4, 'P0', 'tok-0000');
    room.handle(a4, { t: 'start' });
    expect(room.phase).toBe('playing');
  });

  it('deals only to players who are connected; someone away keeps seat and score and sits the round out', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    room.disconnect(c);
    vi.useFakeTimers();
    room.handle(a, { t: 'start' });
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1]);
    vi.advanceTimersByTime(DEAL_MS);
    room.handle(a, { t: 'go' }); // "1, 2, 3": from here on whoever comes is too late for this round
    // Back mid-round: seated, listed, but with no cards, and unable to act or to hold up a stuck vote.
    const c2 = new FakeConn();
    expect(room.join(c2, 'P2', 'tok-0002', true)).toBeNull();
    sendIntent(room, c2, 0, { k: 'draw' });
    room.flush();
    expect(c2.last.ack).toBe(0);
    expect(c2.last.room.seat).toBe(2);
    expect(c2.last.room.players.map((p) => p.seat)).toEqual([0, 1, 2]);
    expect(c2.last.room.game!.players.map((p) => p.seat)).toEqual([0, 1]);
    sendIntent(room, a, 0, { k: 'draw' });
    sendIntent(room, a, 1, { k: 'stuck', on: true });
    sendIntent(room, b, 0, { k: 'stuck', on: true });
    expect(room.game!.players.every((p) => !p.stuck && p.waste.length === 0)).toBe(true);
    expect(checkInvariants(room.game!)).toBeNull();
    // One connected player is not a game.
    const solo = roomWith(2);
    solo.room.disconnect(solo.conns[1]!);
    solo.room.handle(solo.conns[0]!, { t: 'start' });
    expect(solo.room.phase).toBe('lobby');
  });

  it('unsticks the table when every connected player is stuck, re-checking when someone disconnects', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    const firstTop = room.game!.players[0]!.stock.at(-1)!.id;
    sendIntent(room, a, 0, { k: 'draw' });
    sendIntent(room, a, 1, { k: 'stuck', on: true });
    sendIntent(room, b, 0, { k: 'stuck', on: true });
    room.flush();
    expect(c.last.room.game!.players.map((p) => p.stuck)).toEqual([true, true, false]);
    expect(room.game!.players[0]!).toMatchObject({ waste: { length: 3 }, draw: { n: 3 } }); // a group left in flight

    room.disconnect(c); // the only hold-out leaves: the two who remain are both stuck
    room.flush();
    const p0 = room.game!.players[0]!;
    expect(p0.waste).toHaveLength(0);
    expect(p0.draw).toBeNull(); // the group in flight went back with the rest
    expect(p0.stock).toHaveLength(32); // three players: the small-table deal (on by default)
    expect(p0.stock[0]!.id).toBe(firstTop); // old top card went to the bottom
    expect(a.last.room.game!.players.map((p) => p.stuck)).toEqual([false, false, false]);
    expect(checkInvariants(room.game!)).toBeNull();
    // Everyone is told how often that has happened this round; the next deal starts from none.
    expect(a.last.room.game!.reshuffles).toBe(1);
    sendIntent(room, a, 2, { k: 'stuck', on: true });
    sendIntent(room, b, 1, { k: 'stuck', on: true });
    room.flush();
    expect(b.last.room.game!.reshuffles).toBe(2);
  });

  it('the round clock starts on the word, stands still while the round is paused, and stops when it is over', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2, { deal: rigged([0]) });
    const [a, b] = conns as [FakeConn, FakeConn];
    const clock = () => (room.flush(), b.last.room.clock); // (as the latest snapshot says it: one is sent on every change)
    expect(clock()).toBeNull(); // the lobby
    room.handle(a, { t: 'start' });
    expect(clock()).toEqual({ ms: 0, running: false }); // the deal
    opening(room, a);
    expect(clock()).toEqual({ ms: 0, running: true }); // "...NERTZ!"
    vi.advanceTimersByTime(4000);
    room.handle(b, { t: 'pause', on: true });
    expect(clock()).toEqual({ ms: 4000, running: false });
    vi.advanceTimersByTime(60_000);
    unpause(room, b);
    expect(clock()).toEqual({ ms: 4000, running: true }); // (not running through the count back in)
    vi.advanceTimersByTime(1000);
    sendIntent(room, a, 0, { k: 'nertz' });
    expect(room.phase).toBe('results');
    expect(clock()).toEqual({ ms: 5000, running: false });
    expect(room.lastRound).toMatchObject({ ms: 5000, at: Date.now() }); // (and the round says when that was)
  });

  it('ends the round where it stands when every connected person votes to end it, without a caller', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, a, 0, { k: 'end', on: true });
    room.flush();
    expect(room.phase).toBe('playing');
    expect(b.last.room.game!.players.map((p) => !!p.ending)).toEqual([true, false]);
    sendIntent(room, b, 0, { k: 'end', on: true });
    room.flush();
    expect(room.phase).toBe('results');
    expect(room.lastRound).toMatchObject({ end: { by: 'vote', voters: 2 } });
  });

  it('a round ended by vote says how many had a say: one person among bots is one, and stays one when a bot is taken off', () => {
    const { room, conns } = roomWith(1);
    const [a] = conns as [FakeConn];
    room.handle(a, { t: 'addBot', level: 'slow' });
    room.handle(a, { t: 'addBot', level: 'slow' });
    startRound(room, a);
    sendIntent(room, a, 0, { k: 'end', on: true });
    expect(room.phase).toBe('results');
    expect(room.lastRound!.end).toEqual({ by: 'vote', voters: 1 });
    room.handle(a, { t: 'removeBot', seat: 1 });
    room.flush();
    expect(a.last.room.players).toHaveLength(2);
    expect(a.last.room.rounds.at(-1)!.end).toEqual({ by: 'vote', voters: 1 });
  });

  it('a round ended by vote is over on the final table like any other: no card is left in a hand, no finished pile left to clear', () => {
    // Seat 1 is dealt its spades from 3 to the King as its nertz pile, the Ace and 2 on its work piles: it plays them all out, and has not carried them to the tray.
    const { room, conns } = roomWith(2, { deal: (seats, rng) => nertzOf(rigged()(seats, rng), 1, run('S', 13, 3)) });
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, b, 0, move(workTop(room.game!, 1, 0), felt(0, 0)));
    sendIntent(room, b, 1, move(workTop(room.game!, 1, 1), slot(0)));
    for (let seq = 2; seq <= 12; seq++) sendIntent(room, b, seq, move(room.game!.players[1]!.nertz.at(-1)!.id, slot(0)));
    expect(room.game!.slots[0]!.cards).toHaveLength(13);
    sendIntent(room, a, 0, hold(workTop(room.game!, 0, 2)));
    sendIntent(room, a, 1, { k: 'end', on: true });
    room.flush();
    expect(b.last.room.game!.players.map((p) => p.holding)).toEqual([workTop(room.game!, 0, 2), null]);
    expect(mustClear(b.last.room.game!, 1)).toBe(true);
    sendIntent(room, b, 13, { k: 'end', on: true }); // (the vote is the one thing a finished pile does not hold up)
    room.flush();
    for (const conn of [a, b]) {
      const { phase, game } = conn.last.room;
      expect([phase, game!.status]).toEqual(['results', { at: 'over', end: { by: 'vote', voters: 2 } }]);
      expect(game!.players.map((p) => p.holding)).toEqual([null, null]);
      expect(mustClear(game!, 1)).toBe(false);
    }
  });

  it('counts the end vote as the server does: not someone back after the deal, a bot, or someone watching', () => {
    const { room, conns } = roomWith(4);
    const [a, b, c, d] = conns as [FakeConn, FakeConn, FakeConn, FakeConn];
    room.handle(a, { t: 'addBot', level: 'slow' });
    standUp(room, d);
    room.disconnect(c);
    startRound(room, a);
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 4]);
    const c2 = new FakeConn();
    expect(room.join(c2, 'P2', 'tok-0002', true)).toBeNull(); // back, at seat 2, with no cards
    const slips = () => (room.flush(), [a, b, c2, d].map((x) => endVote(x.last.room.game!, seatedPeople(x.last.room.players))));
    expect(slips()).toEqual(Array(4).fill({ voters: 2, voted: 0 }));
    sendIntent(room, a, 0, { k: 'end', on: true });
    expect(slips()).toEqual(Array(4).fill({ voters: 2, voted: 1 }));
    expect(room.phase).toBe('playing');
    sendIntent(room, b, 0, { k: 'end', on: true });
    room.flush();
    expect(room.lastRound).toMatchObject({ end: { by: 'vote' } });
  });

  it('counts Nertz for everyone whose nertz pile is empty when it is called, not only for the one who called', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3, { deal: rigged([0, 1]) });
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, a, 0, { k: 'draw' });
    sendIntent(room, c, 0, { k: 'draw' });
    sendIntent(room, b, 0, { k: 'nertz' });
    room.flush();
    expect(room.phase).toBe('results');
    expect(room.lastRound!.end).toEqual({ by: 'nertz', seat: 1, out: [0, 1] });
    expect(room.lastRound!.scores.map((s) => s.calls)).toEqual([1, 1, 0]);
    expect(a.last.room.players.map((p) => p.calls)).toEqual([1, 1, 0]);
  });

  it('ends the round on "Nertz!" (at once when nobody holds a card), scores it, and deals the next round without players who left', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3, { deal: rigged([1]) });
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, a, 0, { k: 'nertz' }); // 13 cards left: refused
    expect(room.phase).toBe('playing');
    sendIntent(room, a, 1, move(workTop(room.game!, 0, 0), felt(-0.6, 0)));
    sendIntent(room, b, 0, move(workTop(room.game!, 1, 0), felt(0.6, 0)));
    sendIntent(room, b, 1, move(workTop(room.game!, 1, 2), felt(1.5, 0)));
    sendIntent(room, c, 0, { k: 'draw' });
    room.flush();
    expect(a.last.room.timerMs).toBeNull();
    sendIntent(room, b, 2, { k: 'nertz' });
    sendIntent(room, a, 2, { k: 'draw' }); // too late
    room.flush();
    expect(room.phase).toBe('results');
    expect(vi.getTimerCount()).toBe(0); // no grace window was opened
    expect(a.last.ack).toBe(2);
    expect(a.last.room.timerMs).toBeNull();
    expect(a.last.room.rounds.at(-1)).toEqual({
      round: 1,
      ms: expect.any(Number),
      at: expect.any(Number),
      end: { by: 'nertz', seat: 1, out: [1] },
      scores: [
        { seat: 0, id: 0, name: 'P0', played: 1, nertzLeft: 13, rounds: 1, calls: 0, delta: -25, total: -25, look: PLAIN_LOOK },
        { seat: 1, id: 1, name: 'P1', played: 2, nertzLeft: 0, rounds: 1, calls: 1, delta: 2, total: 2, look: PLAIN_LOOK }, // no bonus for going out
        { seat: 2, id: 2, name: 'P2', played: 0, nertzLeft: 13, rounds: 1, calls: 0, delta: -26, total: -26, look: PLAIN_LOOK },
      ],
    });
    expect(a.last.room.players.map((p) => p.score)).toEqual([-25, 2, -26]);
    // The final table stays in the snapshot for the end-of-round sequence.
    expect(a.last.room.game).toEqual(wire(viewFor(room.game!, 0)));
    expect(calledBy(a.last.room.game!)).toBe(1);
    expect(filled(a.last.room.game!)).toHaveLength(3);

    room.disconnect(c, 'left');
    room.flush();
    expect(a.last.room.players).toHaveLength(2); // gone from the list at once; their line of the round stays
    expect(a.last.room.rounds.at(-1)!.scores).toHaveLength(3);
    expect(filled(a.last.room.game!)).toHaveLength(3);
    const d = new FakeConn();
    expect(room.join(d, 'Dee', 'tok-dddd', true)).toBeNull(); // newcomers are welcome between rounds
    room.flush();
    expect(d.last.room.game).toEqual(a.last.room.game); // and see the finished table too
    room.handle(b, { t: 'start' }); // not the host
    expect(room.phase).toBe('results');
    room.handle(a, { t: 'start' });
    room.flush();
    expect(a.last.room).toMatchObject({ phase: 'playing', round: 2 });
    expect(a.last.room.players.map((p) => [p.seat, p.name, p.score])).toEqual([[0, 'P0', -25], [1, 'P1', 2], [2, 'Dee', 0]]);
    expect(room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
    expect(room.game!.slots).toHaveLength(12);
    expect(checkInvariants(room.game!)).toBeNull();
  });

  it("counts the rounds each player ended by calling Nertz, beside their total: the caller's alone goes up, a round ended without a call adds to nobody's, and starting over clears it", () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2, { deal: rigged([1]) });
    const [a, b] = conns as [FakeConn, FakeConn];
    const calls = () => (room.flush(), a.last.room.players.map((p) => [p.name, p.calls]));
    expect(calls()).toEqual([['P0', 0], ['P1', 0]]);
    startRound(room, a);
    sendIntent(room, a, 0, { k: 'draw' });
    sendIntent(room, b, 0, { k: 'nertz' });
    expect(room.lastRound!.scores.map((s) => [s.name, s.calls])).toEqual([['P0', 0], ['P1', 1]]);
    expect(calls()).toEqual([['P0', 0], ['P1', 1]]);
    startRound(room, a);
    sendIntent(room, a, 1, { k: 'draw' });
    sendIntent(room, b, 1, { k: 'draw' });
    sendIntent(room, a, 2, { k: 'end', on: true });
    sendIntent(room, b, 2, { k: 'end', on: true });
    expect(room.lastRound).toMatchObject({ end: { by: 'vote' } });
    expect(room.lastRound!.scores.map((s) => s.calls)).toEqual([0, 1]);
    // Away and back by the same token, they are who they were: their count with them, as their score is.
    room.disconnect(b);
    const b2 = new FakeConn();
    room.join(b2, 'P1', 'tok-0001');
    expect(calls()).toEqual([['P0', 0], ['P1', 1]]);
    startRound(room, a);
    sendIntent(room, a, 3, { k: 'draw' });
    sendIntent(room, b2, 0, { k: 'nertz' });
    expect(room.lastRound!.scores.map((s) => [s.calls, s.rounds])).toEqual([[0, 3], [2, 3]]);
    // Gone from the table, the count stays in their line of the round.
    room.disconnect(b2, 'left');
    room.flush();
    expect(a.last.room.rounds.at(-1)!.scores.find((s) => s.name === 'P1')).toMatchObject({ calls: 2, total: room.lastRound!.scores[1]!.total });
    room.handle(a, { t: 'reset' });
    expect(calls()).toEqual([['P0', 0]]);
  });

  it("keeps the sitting's rounds, each with its number, time and lines as they were; starting over clears them", () => {
    vi.useFakeTimers();
    const records: RoundRecord[] = [];
    const { room, conns } = roomWith(2, { record: (r) => records.push(r) });
    const [a, b] = conns as [FakeConn, FakeConn];
    /** A round played for `ms` by `players`: each draws, then all of them end it. */
    const played = (players: FakeConn[], seq: number, ms: number) => {
      for (const p of players) sendIntent(room, p, seq, { k: 'draw' });
      vi.advanceTimersByTime(ms);
      for (const p of players) sendIntent(room, p, seq + 1, { k: 'end', on: true });
      expect(room.phase).toBe('results');
    };
    startRound(room, a);
    played([a, b], 0, 1000);
    startRound(room, a);
    played([a, b], 2, 2000);
    const c = new FakeConn();
    expect(room.join(c, 'P2', 'tok-0002', true)).toBeNull(); // sits down after two rounds
    startRound(room, a);
    played([a, b, c], 4, 3000);
    room.flush();
    const sheet = (rounds: RoundResult[]) => rounds.map((r) => [r.round, r.ms, r.scores.map((l) => `${l.name}:${l.rounds}`)]);
    // The latest last, and the late one's line only in the round they played: the rounds before are as they were.
    expect(sheet(c.rounds)).toEqual([
      [1, 1000, ['P0:1', 'P1:1']],
      [2, 2000, ['P0:2', 'P1:2']],
      [3, 3000, ['P0:3', 'P1:3', 'P2:1']],
    ]);
    expect(a.rounds).toEqual(c.rounds);
    expect(a.rounds).toEqual(wire(room.rounds));
    expect(records.map((r) => r.ms)).toEqual([1000, 2000, 3000]); // (the record's time is the sheet's)
    // Only the latest round's lines carry their looks: the finished table is drawn with them, and only it.
    expect(a.rounds.map((r) => r.scores.every((l) => !!l.look))).toEqual([false, false, true]);
    const scored = structuredClone(room.rounds);
    room.handle(a, { t: 'kick', id: 1 }); // sent away on the sheet: no round's lines change
    room.flush();
    expect(room.rounds).toEqual(scored);
    expect(a.rounds).toEqual(scored);
    room.handle(a, { t: 'reset' });
    room.flush();
    expect(room.rounds).toEqual([]);
    expect(a.room.rounds).toEqual([]);
    expect(a.rounds).toEqual([]);
    room.close();
  });

  it('sends each connection the rounds once: all of them in its first snapshot, then only what is new, and always the latest (SMI-464)', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    const sent = (conn: FakeConn) => conn.room.rounds.map((r) => r.round);
    const seqs = new Map<FakeConn, number>();
    /** A round played and ended by `players`. */
    const played = (...players: FakeConn[]) => {
      startRound(room, a);
      for (const k of ['draw', 'end'] as const) {
        for (const p of players) {
          const seq = seqs.get(p) ?? 0;
          seqs.set(p, seq + 1);
          sendIntent(room, p, seq, k === 'draw' ? { k } : { k, on: true });
        }
      }
      expect(room.phase).toBe('results');
    };
    room.flush();
    expect(sent(a)).toEqual([]);
    for (let i = 0; i < 3; i++) {
      played(a, b);
      room.flush();
    }
    expect(a.states.slice(-3).map((s) => s.room.rounds.map((r) => r.round))).toEqual([[1], [2], [3]]); // each as it is scored
    // While the sheet is up, whatever else changes at the table carries the latest alone.
    room.handle(a, { t: 'addBot', level: 'slow' });
    room.flush();
    expect([sent(a), sent(b)]).toEqual([[3], [3]]);
    // Someone who sits down late is sent them all, once.
    const late = new FakeConn();
    expect(room.join(late, 'Late', 'tok-late')).toBeNull();
    room.flush();
    expect([sent(late), sent(a)]).toEqual([[1, 2, 3], [3]]);
    room.handle(a, { t: 'addBot', level: 'slow' });
    room.flush();
    expect(sent(late)).toEqual([3]);
    // A window that was away while a round was played is a new connection: it is sent them all again.
    room.disconnect(b);
    played(a, late);
    room.flush();
    expect(sent(a)).toEqual([4]);
    const b2 = new FakeConn();
    expect(room.join(b2, 'P1', 'tok-0001')).toBeNull();
    room.flush();
    expect(sent(b2)).toEqual([1, 2, 3, 4]);
    // In play too: the latest alone with every move. And so to someone who comes to watch then.
    startRound(room, a);
    room.flush();
    const watching = new FakeConn();
    expect(room.join(watching, 'Watching', 'tok-watching')).toBeNull();
    room.flush();
    expect([sent(a), sent(late), sent(b2), sent(watching)]).toEqual([[4], [4], [4], [1, 2, 3, 4]]);
    sendIntent(room, a, seqs.get(a)!, { k: 'draw' });
    room.flush();
    expect(sent(watching)).toEqual([4]);
    for (const conn of [a, late, b2, watching]) expect(conn.rounds).toEqual(wire(room.rounds));
    // A table kept over a restart comes back with them, and everyone is new to it.
    const back = Room.restored(wire(room.kept()), { schedule: () => {} })!;
    room.close();
    const a2 = new FakeConn();
    expect(back.join(a2, 'P0', 'tok-0000')).toBeNull();
    back.flush();
    expect(sent(a2)).toEqual([1, 2, 3, 4]);
    back.close();
  });

  it('sends rounds scored between two snapshots together: none is passed over (a screen opened after its rounds)', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(1, { testing: () => true });
    room.flush();
    expect(send(room, conns[0]!, { t: 'screen', screen: 'later', seated: 3 })).toBe(true);
    room.flush();
    expect(conns[0]!.room.rounds.map((r) => r.round)).toEqual([1, 2, 3]);
    room.handle(conns[0]!, { t: 'addBot', level: 'slow' });
    room.flush();
    expect(conns[0]!.room.rounds.map((r) => r.round)).toEqual([3]);
    room.close();
  });

  it('counts cleared piles in the tray, only lets the player who placed the King clear, and lets them do nothing else first', () => {
    // Seat 1 plays its spades, Ace to Queen, out of its nertz pile into slot 0; seat 0 has the King on a work pile, and an Ace for a nertz pile.
    const kingUp = (seats: readonly number[], rng: Rng): GameState =>
      nertzOf(nertzOf(rig(deal(seats, rng), { work: ['S13', 'H2', 'H1', 'D5'] }), 0, ['S1']), 1, run('S', 12, 1));
    const { room, conns } = roomWith(2, { deal: kingUp });
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, b, 0, move(room.game!.players[1]!.nertz.at(-1)!.id, felt(0, 0)));
    for (let seq = 1; seq < 12; seq++) sendIntent(room, b, seq, move(room.game!.players[1]!.nertz.at(-1)!.id, slot(0)));
    const pile = room.game!.slots[0]!.cards;
    expect(pile).toHaveLength(12);
    const king = room.game!.players[0]!.work[0]!.cards[0] as Card;
    expect(checkInvariants(room.game!)).toBeNull();
    sendIntent(room, a, 0, move(king.id, slot(0)));
    sendIntent(room, b, 12, { k: 'clear', slot: 0 }); // not theirs to clear
    expect(room.game!.tray).toHaveLength(0);
    // Clear-first: until the pile is in the tray everything else from seat 0 is refused (and acked), the Nertz call included; seat 1 plays on.
    const waiting = room.game!;
    const tries: Sent[] = [{ k: 'draw' }, { k: 'stuck', on: true }, hold(waiting.players[0]!.nertz[0]!.id), move(waiting.players[0]!.nertz[0]!.id, felt(0.8, 0)), { k: 'nertz' }];
    tries.forEach((intent, i) => sendIntent(room, a, 1 + i, intent));
    expect(room.game).toBe(waiting);
    expect(room.phase).toBe('playing');
    room.flush();
    expect(a.last.ack).toBe(tries.length);
    sendIntent(room, b, 13, { k: 'draw' });
    expect(room.game!.players[1]!.waste).toHaveLength(3);
    sendIntent(room, a, 10, { k: 'clear', slot: 0 });
    room.flush();
    expect(b.last.room.game!.tray).toEqual([wire([...pile, king])]);
    expect(b.last.room.game!.slots[0]).toBeNull();
    const ace = room.game!.players[0]!.nertz[0]!.id;
    sendIntent(room, a, 11, move(ace, felt(0, 0))); // the freed slot, and the felt it lay on, take a new Ace
    expect(room.game!.slots[0]!.cards.map((c) => c.id)).toEqual([ace]);
    sendIntent(room, a, 12, { k: 'nertz' });
    room.flush();
    expect(a.last.room.rounds.at(-1)!.scores).toEqual([
      { seat: 0, id: 0, name: 'P0', played: 2, nertzLeft: 0, rounds: 1, calls: 1, delta: 2, total: 2, look: PLAIN_LOOK },
      { seat: 1, id: 1, name: 'P1', played: 12, nertzLeft: room.game!.players[1]!.nertz.length, rounds: 1, calls: 1, delta: 12 - 2 * room.game!.players[1]!.nertz.length, total: 12 - 2 * room.game!.players[1]!.nertz.length, look: PLAIN_LOOK }, // (their nertz pile is empty too: Nertz for them as well)
    ]);
    expect(a.last.room.game!.tray).toHaveLength(1); // still there for the end-of-round sequence
    expect(checkInvariants(room.game!)).toBeNull();
  });

  describe('the deal', () => {
    const faces = (msg: StateMsg) => /"suit"|"rank"/.test(JSON.stringify(msg));
    const nertzFaces = (msg: StateMsg) => msg.room.game!.players.flatMap((p) => p.nertz).filter((c) => !isHidden(c)).length;
    const cardIds = (g: GameState) => g.players.flatMap((p) => [...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.stock, ...p.waste].map((c) => c.id));
    function table() {
      vi.useFakeTimers();
      const { room, conns } = roomWith(3);
      const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
      room.handle(a, { t: 'start' });
      room.flush();
      return { room, conns, a, b, c };
    }

    it('is a phase of its own: no faces on the wire, every intent refused and acked, then the work tops turn over for everyone in one flush and the table waits', () => {
      const { room, conns, a } = table();
      const dealt = room.game!;
      expect(vi.getTimerCount()).toBe(1);
      for (const conn of conns) {
        expect(conn.last.room).toMatchObject({ phase: 'playing', round: 1, timerMs: DEAL_MS, game: { status: { at: 'dealing' } } });
        expect(faces(conn.last)).toBe(false);
        expect(cardIds(conn.last.room.game!)).toEqual(cardIds(dealt));
      }

      // Everything a client could try, from every seat, on real card ids.
      vi.advanceTimersByTime(900);
      for (const [seat, conn] of conns.entries()) {
        const p = dealt.players[seat]!;
        const top = p.nertz.at(-1)!.id;
        const tries: Sent[] = [{ k: 'stuck', on: true }, { k: 'draw' }, hold(top), move(top, { k: 'work', i: 0 }), move(p.work[0]!.cards[0]!.id, felt(0, 0)), { k: 'release' }, { k: 'nertz' }, { k: 'clear', slot: 0 }];
        const others = conns.filter((x) => x !== conn).map((x) => x.states.length);
        tries.forEach((intent, seq) => sendIntent(room, conn, seq, intent));
        room.flush();
        expect(room.game).toBe(dealt); // nothing happened
        expect(conn.last).toMatchObject({ ack: tries.length - 1, room: { timerMs: DEAL_MS - 900, game: { status: { at: 'dealing' } } } }); // acked all the same
        expect(faces(conn.last)).toBe(false);
        expect(conns.filter((x) => x !== conn).map((x) => x.states.length)).toEqual(others); // only the sender hears of a refusal
      }
      expect(a.last.room.game!.players.map((p) => p.stuck)).toEqual([false, false, false]);

      vi.advanceTimersByTime(DEAL_MS - 901);
      expect(room.game).toBe(dealt);
      const sent = conns.map((x) => x.states.length);
      const anyFaceBefore = conns.some((x) => x.states.some(faces));
      expect(anyFaceBefore).toBe(false);

      vi.advanceTimersByTime(1); // the deal timer
      expect(vi.getTimerCount()).toBe(0);
      expect(conns.map((x) => x.states.length)).toEqual(sent); // nobody has been told yet...
      room.flush(); // ...and everybody is told in the same flush
      expect(conns.map((x) => x.states.length)).toEqual(sent.map((n) => n + 1));
      for (const conn of conns) {
        expect(conn.last.room).toMatchObject({ phase: 'playing', timerMs: null, game: { status: { at: 'ready' } } });
        expect(conn.last.rev).toBe(a.last.rev);
        expect(conn.last.room.game).toEqual(wire(viewFor(finishDeal(dealt), 0)));
        expect(cardIds(conn.last.room.game!)).toEqual(cardIds(dealt)); // the same cards, the work tops turned over
        expect(faces(conn.last)).toBe(true);
        expect(nertzFaces(conn.last)).toBe(0);
      }
      sendIntent(room, a, 100, { k: 'draw' }); // not yet
      expect(room.game!.players[0]!.waste).toHaveLength(0);
      expect(checkInvariants(room.game!)).toBeNull();
    });

    it('a reconnect mid-deal gets the remainder as a duration and still no faces; disconnects do not hold up the start', () => {
      const { room, a, b, c } = table();
      vi.advanceTimersByTime(1000);
      room.disconnect(b);
      const b2 = new FakeConn();
      expect(room.join(b2, 'P1', 'tok-0001', true)).toBeNull();
      room.flush();
      expect(b2.last.room).toMatchObject({ me: 1, seat: 1, timerMs: DEAL_MS - 1000, game: { status: { at: 'dealing' } } });
      expect(faces(b2.last)).toBe(false);
      expect(faces(a.last)).toBe(false);
      expect(vi.getTimerCount()).toBe(1); // one deal, not restarted

      // Everyone drops before the cards are down: the deal still ends on time, the table waits with no timer running
      // (so the room expires like any table nobody is at), and whoever returns can start and play.
      room.disconnect(a);
      room.disconnect(b2);
      room.disconnect(c);
      vi.advanceTimersByTime(DEAL_MS - 1000);
      expect(vi.getTimerCount()).toBe(0);
      expect(room).toMatchObject({ phase: 'playing', connected: 0, game: { status: { at: 'ready' } } });
      vi.advanceTimersByTime(60 * 60_000);
      expect(room.game!.status.at).toBe('ready');
      expect(room.game!.players).toEqual([]); // (every hand put aside, for whoever comes back to it)
      const a2 = new FakeConn();
      room.join(a2, 'P0', 'tok-0000', true);
      room.join(new FakeConn(), 'P1', 'tok-0001', true);
      room.flush();
      expect(a2.last.room).toMatchObject({ timerMs: null, game: { status: { at: 'ready' } } });
      expect(faces(a2.last)).toBe(true);
      expect(nertzFaces(a2.last)).toBe(0);
      room.handle(a2, { t: 'go' });
      vi.advanceTimersByTime(START_MS);
      sendIntent(room, a2, 0, { k: 'draw' });
      expect(room.game!.players[0]!.waste).toHaveLength(3);
    });

    it('someone who comes back during the deal is dealt in: it goes on, redacted the same', () => {
      vi.useFakeTimers();
      const { room, conns } = roomWith(3);
      const [a, , c] = conns as [FakeConn, FakeConn, FakeConn];
      room.disconnect(c);
      room.handle(a, { t: 'start' });
      vi.advanceTimersByTime(600);
      const c2 = new FakeConn();
      room.join(c2, 'P2', 'tok-0002', true);
      room.flush();
      expect(c2.last.room).toMatchObject({ me: 2, seat: 2, timerMs: DEAL_MS - 600, game: { status: { at: 'dealing' } } });
      expect(c2.last.room.game!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
      expect(faces(c2.last)).toBe(false);
      sendIntent(room, c2, 0, { k: 'draw' }); // nothing is taken while the cards are being dealt
      vi.advanceTimersByTime(DEAL_MS);
      room.flush();
      expect(faces(c2.last)).toBe(true);
    });

    it('stops its timer when the room is closed, and every later round is dealt the same way', () => {
      const { room } = table();
      room.close();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(DEAL_MS * 2);
      expect(room.game!.status.at).toBe('dealing'); // nothing fired on a forgotten room

      // A second round on a live room: scored round 1, then a fresh deal with its own timer.
      const next = roomWith(2, { deal: rigged([0]) });
      const [x, y] = next.conns as [FakeConn, FakeConn];
      startRound(next.room, x);
      sendIntent(next.room, x, 0, { k: 'nertz' });
      expect(next.room.phase).toBe('results');
      expect(vi.getTimerCount()).toBe(0);
      next.room.handle(x, { t: 'start' });
      next.room.flush();
      expect(vi.getTimerCount()).toBe(1);
      expect(y.last.room).toMatchObject({ phase: 'playing', round: 2, timerMs: DEAL_MS, game: { status: { at: 'dealing' } } });
      expect(faces(y.last)).toBe(false);
      vi.advanceTimersByTime(DEAL_MS);
      next.room.flush();
      expect(y.last.room).toMatchObject({ timerMs: null, game: { status: { at: 'ready' } } });
    });
  });

  describe('the start: the table waits for the dealer, then "1, 2, 3, NERTZ!"', () => {
    const nertzFaces = (msg: StateMsg) => msg.room.game!.players.flatMap((p) => p.nertz).filter((c) => !isHidden(c)).length;
    const workFaces = (msg: StateMsg) => msg.room.game!.players.flatMap((p) => p.work.flatMap((w) => w.cards)).filter((c) => !isHidden(c)).length;
    const everything = (g: GameState, seat: number): Sent[] => {
      const p = g.players[seat]!;
      const top = p.nertz.at(-1)!.id;
      return [{ k: 'stuck', on: true }, { k: 'draw' }, hold(top), hold(p.work[0]!.cards[0]!.id), move(top, { k: 'work', i: 0 }), move(p.work[0]!.cards[0]!.id, felt(0, 0)), { k: 'release' }, { k: 'nertz' }, { k: 'clear', slot: 0 }];
    };
    /** Three players, the cards dealt: the table is ready and waiting. */
    function ready(n = 3) {
      vi.useFakeTimers();
      const { room, conns } = roomWith(n);
      const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
      room.handle(a, { t: 'start' });
      vi.advanceTimersByTime(DEAL_MS);
      room.flush();
      return { room, conns, a, b, c };
    }

    it('ready waits without limit: no timer, no faces on any nertz pile, every intent refused and acked; only the dealer can start', () => {
      const { room, conns, a, b, c } = ready();
      const waiting = room.game!;
      expect(waiting.status.at).toBe('ready');
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(24 * 60 * 60_000);
      expect(room.game).toBe(waiting);
      for (const conn of conns) {
        expect(conn.last.room).toMatchObject({ phase: 'playing', timerMs: null, game: { status: { at: 'ready' } } });
        expect(nertzFaces(conn.last)).toBe(0);
        expect(workFaces(conn.last)).toBe(3 * 4);
      }
      let seq = 0;
      for (const [seat, conn] of conns.entries()) {
        for (const intent of everything(waiting, seat)) sendIntent(room, conn, seq++, intent);
        room.flush();
        expect(conn.last.ack).toBe(seq - 1);
      }
      expect(room.game).toBe(waiting);

      // Not the dealer: ignored, and nobody hears of it.
      const sent = conns.map((x) => x.states.length);
      room.handle(b, { t: 'go' });
      room.handle(c, { t: 'go' });
      room.flush();
      expect(room.game).toBe(waiting);
      expect(vi.getTimerCount()).toBe(0);
      expect(conns.map((x) => x.states.length)).toEqual(sent);

      room.handle(a, { t: 'go' });
      expect(room.game!.status.at).toBe('countdown');
      expect(vi.getTimerCount()).toBe(1);
    });

    it('the countdown is one server timer reported as a duration; play opens for everybody in the same flush, nertz tops turned', () => {
      const { room, conns, a, b } = ready();
      const waiting = room.game!;
      room.handle(a, { t: 'go' });
      room.flush();
      expect(START_MS).toBe(3 * START_BEAT_MS);
      for (const conn of conns) {
        expect(conn.last.room).toMatchObject({ phase: 'playing', timerMs: START_MS, game: { status: { at: 'countdown' } } });
        expect(nertzFaces(conn.last)).toBe(0);
        expect(conn.last.room.game).toEqual(wire(viewFor(startCountdown(waiting), 0)));
      }

      // Pressing again (or anyone else pressing) neither restarts nor shortens it; everything is still refused.
      vi.advanceTimersByTime(500);
      room.handle(a, { t: 'go' });
      room.handle(b, { t: 'go' });
      expect(vi.getTimerCount()).toBe(1);
      let seq = 0;
      for (const [seat, conn] of conns.entries()) {
        for (const intent of everything(waiting, seat)) sendIntent(room, conn, seq++, intent);
        room.flush();
        expect(conn.last).toMatchObject({ ack: seq - 1, room: { timerMs: START_MS - 500, game: { status: { at: 'countdown' } } } });
        expect(nertzFaces(conn.last)).toBe(0);
      }
      expect(room.game).toEqual(startCountdown(waiting));

      vi.advanceTimersByTime(START_MS - 501);
      expect(room.game!.status.at).toBe('countdown');
      const sent = conns.map((x) => x.states.length);
      vi.advanceTimersByTime(1); // NERTZ!
      expect(vi.getTimerCount()).toBe(0);
      expect(room.game!.status.at).toBe('play');
      expect(conns.map((x) => x.states.length)).toEqual(sent); // nobody has been told yet...
      room.flush(); // ...and everybody is told in the same flush
      expect(conns.map((x) => x.states.length)).toEqual(sent.map((n) => n + 1));
      for (const conn of conns) {
        expect(conn.last.room).toMatchObject({ phase: 'playing', timerMs: null, game: { status: { at: 'play' } } });
        expect(conn.last.rev).toBe(a.last.rev);
        expect(nertzFaces(conn.last)).toBe(3 + 1); // every top, and the card under its own (sent ahead)
        expect(conn.last.room.game).toEqual(wire(viewFor(toPlay(waiting), conn.last.room.seat!)));
      }
      room.handle(a, { t: 'go' }); // nothing to start any more
      expect(vi.getTimerCount()).toBe(0);
      sendIntent(room, a, 100, { k: 'draw' });
      sendIntent(room, b, 100, { k: 'draw' });
      expect(room.game!.players.map((p) => p.waste.length)).toEqual([3, 3, 0]);
      expect(checkInvariants(room.game!)).toBeNull();
    });

    it('is ignored in the lobby, while the cards are being dealt, during play and on the score sheet', () => {
      vi.useFakeTimers();
      const { room, conns } = roomWith(2, { deal: rigged([0]) });
      const [a] = conns as [FakeConn, FakeConn];
      room.handle(a, { t: 'go' });
      expect(room.phase).toBe('lobby');
      expect(vi.getTimerCount()).toBe(0);
      room.handle(a, { t: 'start' });
      vi.advanceTimersByTime(DEAL_MS - 1);
      room.handle(a, { t: 'go' });
      expect(room.game!.status.at).toBe('dealing');
      expect(vi.getTimerCount()).toBe(1); // only the deal timer
      vi.advanceTimersByTime(1);
      room.handle(a, { t: 'go' });
      vi.advanceTimersByTime(START_MS);
      const open = room.game;
      room.handle(a, { t: 'go' });
      expect(room.game).toBe(open);
      sendIntent(room, a, 0, { k: 'nertz' });
      expect(room.phase).toBe('results');
      const rev = room.rev;
      room.handle(a, { t: 'go' });
      expect(room.rev).toBe(rev);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('a reconnect or reload in any stage gets that stage: the remaining count as a duration, never a second timer', () => {
      const { room, a, b } = ready();
      const again = (token: string, name: string) => {
        const conn = new FakeConn();
        expect(room.join(conn, name, token, true)).toBeNull();
        room.flush();
        return conn;
      };
      room.disconnect(b);
      const b2 = again('tok-0001', 'P1');
      expect(b2.last.room).toMatchObject({ me: 1, seat: 1, timerMs: null, game: { status: { at: 'ready' } } });
      expect(nertzFaces(b2.last)).toBe(0);

      room.handle(a, { t: 'go' });
      vi.advanceTimersByTime(800);
      const b3 = again('tok-0001', 'P1'); // a reload: the same token on a new socket
      expect(b2.closed).toBe(true);
      expect(b3.last.room).toMatchObject({ timerMs: START_MS - 800, game: { status: { at: 'countdown' } } });
      expect(nertzFaces(b3.last)).toBe(0);
      const a2 = again('tok-0000', 'P0'); // the dealer reloading does not stop the count either
      expect(a2.last.room).toMatchObject({ timerMs: START_MS - 800, game: { status: { at: 'countdown' } } });
      expect(vi.getTimerCount()).toBe(1);

      vi.advanceTimersByTime(START_MS - 800);
      room.flush();
      expect(b3.last.room).toMatchObject({ timerMs: null, game: { status: { at: 'play' } } });
      const b4 = again('tok-0001', 'P1');
      expect(b4.last.room).toMatchObject({ timerMs: null, game: { status: { at: 'play' } } });
      expect(nertzFaces(b4.last)).toBe(3 + 1); // (and the card under its own top)
      expect(vi.getTimerCount()).toBe(0);
    });

    it('the host away: Start waits for them, whoever presses it; back again, it is theirs to press; everyone gone mid-count, play still opens', () => {
      const { room, a, b, c } = ready();
      room.disconnect(a);
      room.flush();
      expect(b.last.room.players.map((p) => p.isHost)).toEqual([true, false, false]);
      room.handle(b, { t: 'go' }); // not b's to press, nor c's
      room.handle(c, { t: 'go' });
      expect(room.game!.status.at).toBe('ready');
      const a2 = new FakeConn();
      room.join(a2, 'P0', 'tok-0000', true);
      room.handle(a2, { t: 'go' });
      expect(room.game!.status.at).toBe('countdown');

      for (const conn of [a2, b, c]) room.disconnect(conn);
      expect(room.connected).toBe(0);
      vi.advanceTimersByTime(START_MS);
      expect(room.game!.status.at).toBe('play');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('someone sitting the round out watches the same opening', () => {
      vi.useFakeTimers();
      const { room, conns } = roomWith(3);
      const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
      room.handle(a, { t: 'host', id: 1 });
      room.disconnect(a); // away at the deal (b's to deal, the table handed on): a is not in the round
      room.handle(b, { t: 'start' });
      vi.advanceTimersByTime(DEAL_MS);
      room.handle(b, { t: 'go' }); // (back before this, they would have been dealt in)
      const a2 = new FakeConn();
      room.join(a2, 'P0', 'tok-0000', true);
      room.flush();
      expect(a2.last.room.game!.players.map((p) => p.seat)).toEqual([1, 2]);
      expect(nertzFaces(a2.last)).toBe(0);
      expect(a2.last.room.players.map((p) => p.isHost)).toEqual([false, true, false]);
      for (const conn of [a2, b, c]) expect(conn.last.room).toMatchObject({ timerMs: START_MS, game: { status: { at: 'countdown' } } });
      sendIntent(room, a2, 0, { k: 'draw' }); // not in the round at all
      vi.advanceTimersByTime(START_MS);
      room.flush();
      for (const conn of [a2, b, c]) {
        expect(conn.last.room).toMatchObject({ timerMs: null, game: { status: { at: 'play' } } });
        expect(nertzFaces(conn.last)).toBe(conn === a2 ? 2 : 2 + 1); // the two tops; and, for each player in the round, the card under its own
      }
    });

    it('closing the room stops the count, and the next round starts from a clean slate', () => {
      const { room, a } = ready();
      room.handle(a, { t: 'go' });
      expect(vi.getTimerCount()).toBe(1);
      room.close();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(START_MS * 3);
      expect(room.game!.status.at).toBe('countdown'); // nothing fired on a forgotten room

      const next = roomWith(2, { deal: rigged([0]) });
      const [x, y] = next.conns as [FakeConn, FakeConn];
      startRound(next.room, x);
      sendIntent(next.room, x, 0, { k: 'nertz' });
      next.room.handle(x, { t: 'start' });
      vi.advanceTimersByTime(DEAL_MS);
      next.room.flush();
      expect(y.last.room).toMatchObject({ round: 2, timerMs: null, game: { status: { at: 'ready' } } });
      expect(vi.getTimerCount()).toBe(0);
      next.room.handle(x, { t: 'go' });
      next.room.flush();
      expect(y.last.room).toMatchObject({ timerMs: START_MS, game: { status: { at: 'countdown' } } });
    });
  });

  describe('held-card grace', () => {
    /** Three players on the rigged deal, and then `also`; seat 1's nertz pile is empty, so `b` can call. `hearMs`: see RoomOptions. */
    function table(also = (g: GameState) => g, hearMs = 0) {
      vi.useFakeTimers();
      const { room, conns } = roomWith(3, { deal: (seats, rng) => also(rigged([1])(seats, rng)), hearMs });
      const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
      startRound(room, a);
      const g = room.game!;
      const cards = (seat: number) => ({ aceS: workTop(g, seat, 0), twoS: workTop(g, seat, 1), aceH: workTop(g, seat, 2), fiveD: workTop(g, seat, 3) });
      return { room, a, b, c, A: cards(0), C: cards(2) };
    }
    const holding = (room: Room) => room.game!.players.map((p) => p.holding);

    it('tracks holds: visible to everyone, cleared by a release, a move, a disconnect or a takeover', () => {
      const { room, a, b, c, A } = table();
      sendIntent(room, a, 0, hold(A.aceS));
      room.flush();
      expect(c.last.room.game!.players.map((p) => p.holding)).toEqual([A.aceS, null, null]);
      sendIntent(room, a, 1, hold(workTop(room.game!, 1, 0))); // someone else's card: refused, the earlier hold stands
      sendIntent(room, a, 2, hold(room.game!.players[0]!.stock[0]!.id)); // a face-down card: refused
      expect(holding(room)).toEqual([A.aceS, null, null]);
      sendIntent(room, a, 3, { k: 'release' });
      expect(holding(room)).toEqual([null, null, null]);
      sendIntent(room, a, 4, hold(A.aceS));
      sendIntent(room, a, 5, move(A.aceS, felt(0, 0)));
      expect(holding(room)).toEqual([null, null, null]);
      sendIntent(room, a, 6, hold(A.twoS));
      sendIntent(room, c, 0, hold(workTop(room.game!, 2, 0)));
      room.disconnect(a);
      expect(holding(room)).toEqual([null, null, workTop(room.game!, 2, 0)]);
      const c2 = new FakeConn();
      room.join(c2, 'P2', 'tok-0002', true); // same seat from a new socket: nothing is in that hand
      expect(c.closed).toBe(true);
      expect(holding(room)).toEqual([null, null, null]);
      sendIntent(room, b, 0, { k: 'nertz' }); // so nobody is in grace
      expect(room.phase).toBe('results');
      expect(vi.getTimerCount()).toBe(1); // (nothing of the round's: the minute a, who hosts, has to be back)
    });

    it('a holder with a legal spot gets a window: everyone else is frozen, only the held card moves, and the move ends the round and scores', () => {
      const { room, a, b, c, A } = table();
      sendIntent(room, c, 0, { k: 'draw' }); // (c plays too, and so is scored)
      sendIntent(room, a, 0, hold(A.aceS));
      sendIntent(room, b, 0, { k: 'nertz' });
      room.flush();
      expect(room.phase).toBe('playing');
      for (const conn of [a, b, c]) {
        expect(conn.last.room).toMatchObject({ phase: 'playing', timerMs: GRACE_MS, rounds: [] });
        expect(conn.last.room.game!.status).toEqual({ at: 'grace', calledBy: 1, unheard: [], clock: 0 });
        expect(conn.last.room.game!.players.map((p) => p.holding)).toEqual([A.aceS, null, null]);
      }
      expect(GRACE_MS).toBe(4000);

      vi.advanceTimersByTime(1500);
      const before = room.game;
      sendIntent(room, c, 1, { k: 'draw' }); // frozen
      sendIntent(room, c, 2, move(workTop(room.game!, 2, 0), felt(0, 0)));
      sendIntent(room, c, 3, hold(workTop(room.game!, 2, 0)));
      sendIntent(room, b, 1, { k: 'draw' });
      sendIntent(room, a, 1, { k: 'draw' }); // in grace, but that is not putting the card down
      sendIntent(room, a, 2, hold(A.aceH));
      expect(room.game).toBe(before);
      room.flush();
      expect(a.last).toMatchObject({ ack: 2, room: { phase: 'playing', timerMs: GRACE_MS - 1500 } }); // a duration, counted down
      expect(c.last.ack).toBe(3);

      sendIntent(room, a, 4, move(A.aceS, felt(0.5, 0.3)));
      room.flush();
      expect(room.phase).toBe('results');
      expect(vi.getTimerCount()).toBe(0);
      expect(a.last.room).toMatchObject({ phase: 'results', timerMs: null });
      expect(a.last.room.game!.status).toEqual({ at: 'over', end: { by: 'nertz', seat: 1, out: [1] } });
      expect(a.last.room.game!.slots[0]!.cards.map((x) => x.id)).toEqual([A.aceS]);
      expect(a.last.room.rounds.at(-1)!.scores.map((x) => [x.played, x.delta])).toEqual([[1, -25], [0, 0], [0, -26]]); // the grace move counted
      const rev = room.rev;
      vi.advanceTimersByTime(10_000);
      sendIntent(room, a, 5, move(A.aceH, felt(-0.5, 0))); // exactly one move
      expect(room.game!.slots[1]).toBeNull();
      expect(room.rev).toBe(rev + 1); // only the rejection's ack
    });

    it('a round dealt over in its window: the deal is the one thing timed, and the window never runs out', () => {
      const { room, a, b, A } = table();
      sendIntent(room, a, 0, hold(A.aceS));
      sendIntent(room, b, 0, { k: 'nertz' });
      vi.advanceTimersByTime(1000);
      room.handle(a, { t: 'redeal' });
      room.flush();
      expect(vi.getTimerCount()).toBe(1);
      expect(a.last.room).toMatchObject({ phase: 'playing', timerMs: DEAL_MS, game: { status: { at: 'dealing' } } });
      vi.advanceTimersByTime(GRACE_MS);
      room.flush();
      expect(vi.getTimerCount()).toBe(0);
      expect(a.last.room).toMatchObject({ phase: 'playing', timerMs: null, rounds: [], game: { status: { at: 'ready' } } });
    });

    // Regression: a drop that lost a race used to leave `holding` set on the server (only an accepted move or an
    // explicit release cleared it), so a later Nertz call opened a 4-second window for a player holding nothing.
    it('a refused drop empties the hand: losing a race and then hearing Nertz does not open a window', () => {
      const { room, a, b, c, A, C } = table();
      sendIntent(room, c, 0, move(C.aceS, felt(0, 0)));
      // Both drag their 2 of spades to that pile, exactly as the client sends it: hold, then move. Seat 2 arrives first.
      sendIntent(room, a, 0, hold(A.twoS));
      sendIntent(room, c, 1, hold(C.twoS));
      sendIntent(room, c, 2, move(C.twoS, slot(0)));
      room.flush();
      const sent = b.states.length;
      sendIntent(room, a, 1, move(A.twoS, slot(0))); // refused: the pile has its 2
      expect(filled(room.game!)).toEqual([[C.aceS, C.twoS]]);
      expect(workTop(room.game!, 0, 1)).toBe(A.twoS); // back where it came from
      expect(holding(room)).toEqual([null, null, null]);
      room.flush();
      expect(b.states.length).toBe(sent + 1); // the others are told that hand is empty
      expect(b.last.room.game!.players.map((p) => p.holding)).toEqual([null, null, null]);

      sendIntent(room, a, 2, { k: 'draw' });
      sendIntent(room, b, 0, { k: 'nertz' });
      expect(inGrace(room.game!)).toEqual([]);
      expect(room.phase).toBe('results'); // at once
      expect(vi.getTimerCount()).toBe(0);
    });

    it('a drop during grace ends that player\'s grace, refused or not: two Aces let go at one place both land, and finish the round at once', () => {
      const { room, a, b, c, A, C } = table();
      sendIntent(room, a, 0, hold(A.aceS));
      sendIntent(room, c, 0, hold(C.aceS));
      sendIntent(room, b, 0, { k: 'nertz' });
      expect(inGrace(room.game!)).toEqual([0, 2]);
      vi.advanceTimersByTime(500);
      sendIntent(room, a, 1, move(A.aceS, felt(0, 0)));
      expect(inGrace(room.game!)).toEqual([2]);
      sendIntent(room, c, 1, move(C.aceS, felt(0, 0))); // on the place that was just taken
      expect(holding(room)).toEqual([null, null, null]);
      expect(room.phase).toBe('results');
      expect(vi.getTimerCount()).toBe(0);
      expect(filled(room.game!)).toEqual([[A.aceS], [C.aceS]]);

      // A drop on a spot that never took the card is a drop all the same.
      const again = table();
      sendIntent(again.room, again.a, 0, hold(again.A.aceS));
      sendIntent(again.room, again.b, 0, { k: 'nertz' });
      sendIntent(again.room, again.a, 1, move(again.A.aceS, { k: 'work', i: 1 }));
      expect(again.room.phase).toBe('results');
      expect(filled(again.room.game!)).toEqual([]);
    });

    // Regression (R1): a move used to lift whatever lay on the named card NOW. A client that had predicted its top
    // card gone and dragged the card beneath it would carry the refused card along to a pile it was never dropped on.
    it('a move says how many cards were lifted: a refused card is not carried along by a drag of the card under it', () => {
      // Seat 0: Ace of spades on the 2 of hearts in pile 0, the 3 of clubs alone in pile 1.
      const { room, a, c, A, C } = table((g) => {
        const me = g.players[0]!;
        const pool = [...me.nertz, ...me.stock] as Card[];
        const [twoH, threeC] = [pool.find((x) => x.suit === 'H' && x.rank === 2)!, pool.find((x) => x.suit === 'C' && x.rank === 3)!];
        const rest = (pile: readonly unknown[]) => (pile as Card[]).filter((x) => x !== twoH && x !== threeC);
        return { ...g, players: g.players.map((p) => (p.seat === 0 ? { ...p, nertz: rest(p.nertz), stock: [...rest(p.stock), p.work[1]!.cards[0]!], work: [...upWork([[twoH, p.work[0]!.cards[0]!], [threeC]]), p.work[2]!, p.work[3]!] } : p)) };
      });
      const [twoH, threeC] = [room.game!.players[0]!.work[0]!.cards[0] as Card, room.game!.players[0]!.work[1]!.cards[0] as Card];
      expect(checkInvariants(room.game!)).toBeNull();

      sendIntent(room, c, 0, move(C.aceS, felt(0, 0)));
      // Seat 0 drops the Ace where it does not go, then at once drags the 2 it thinks uncovered to the 3.
      sendIntent(room, a, 0, hold(A.aceS));
      sendIntent(room, a, 1, move(A.aceS, slot(0)));
      sendIntent(room, a, 2, hold(twoH.id));
      sendIntent(room, a, 3, move(twoH.id, { k: 'work', i: 1 })); // "one card", but two lie there now
      const work = room.game!.players[0]!.work.map((pile) => pile.cards.map((x) => x.id));
      expect(work.slice(0, 2)).toEqual([[twoH.id, A.aceS], [threeC.id]]); // both are back where they came from
      expect(room.game!.players[0]!.holding).toBeNull();
      sendIntent(room, a, 4, move(twoH.id, { k: 'work', i: 1 }, 2)); // lifting both on purpose is an ordinary run move
      expect(room.game!.players[0]!.work[1]!.cards.map((x) => x.id)).toEqual([threeC.id, twoH.id, A.aceS]);
      expect(checkInvariants(room.game!)).toBeNull();
    });

    it('the window closes by itself after 4 seconds: the card goes back and the round is scored without it', () => {
      const { room, a, b, c, A } = table();
      sendIntent(room, c, 0, { k: 'draw' }); // (c plays too, and so is scored)
      sendIntent(room, a, 0, hold(A.aceS));
      sendIntent(room, b, 0, { k: 'nertz' });
      room.flush();
      vi.advanceTimersByTime(GRACE_MS - 1);
      expect(room.phase).toBe('playing');
      sendIntent(room, c, 1, { k: 'draw' });
      room.flush();
      expect(c.last.room.timerMs).toBe(1);
      const sent = a.states.length;
      vi.advanceTimersByTime(1);
      expect(room.phase).toBe('results');
      room.flush();
      expect(a.states.length).toBe(sent + 1); // everyone is told
      expect(a.last.room).toMatchObject({ phase: 'results', timerMs: null });
      expect(a.last.room.game!.status).toEqual({ at: 'over', end: { by: 'nertz', seat: 1, out: [1] } });
      expect(holding(room)).toEqual([null, null, null]); // the drag is cancelled
      expect(workTop(room.game!, 0, 0)).toBe(A.aceS);
      expect(filled(room.game!)).toEqual([]);
      expect(a.last.room.rounds.at(-1)!.scores.map((x) => x.delta)).toEqual([-26, 0, -26]);
      expect(a.last.room.players.map((p) => p.score)).toEqual([-26, 0, -26]);
      sendIntent(room, a, 1, move(A.aceS, felt(0, 0))); // too late
      expect(filled(room.game!)).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
      // The next round is not disturbed by anything left over.
      room.handle(a, { t: 'start' });
      vi.advanceTimersByTime(60_000);
      expect(room.phase).toBe('playing');
      expect(calledBy(room.game!)).toBeNull();
    });

    it('a holder whose card has nowhere legal to go is cut off at the call: no window at all', () => {
      const { room, a, b, c, C } = table();
      sendIntent(room, c, 0, hold(C.fiveD));
      sendIntent(room, b, 0, { k: 'nertz' });
      expect(room.phase).toBe('results');
      expect(vi.getTimerCount()).toBe(0);
      room.flush();
      expect(a.last.room.game!.players.map((p) => p.holding)).toEqual([null, null, null]);
    });

    it('a target taken during grace by another grace player cuts the other one off and ends the window early', () => {
      const { room, a, b, c, A, C } = table();
      sendIntent(room, a, 0, move(A.aceS, felt(0, 0)));
      // Both 2s of spades fit only that one pile.
      sendIntent(room, a, 1, hold(A.twoS));
      sendIntent(room, c, 0, hold(C.twoS));
      sendIntent(room, b, 0, { k: 'nertz' });
      expect(inGrace(room.game!)).toEqual([0, 2]);
      expect(room.phase).toBe('playing');
      vi.advanceTimersByTime(700);
      sendIntent(room, c, 1, move(C.twoS, slot(0)));
      expect(room.phase).toBe('results'); // nobody is left who could do anything
      expect(vi.getTimerCount()).toBe(0);
      sendIntent(room, a, 2, move(A.twoS, slot(0)));
      room.flush();
      expect(room.game!.slots[0]!.cards.map((x) => x.id)).toEqual([A.aceS, C.twoS]);
      expect(workTop(room.game!, 0, 1)).toBe(A.twoS);
      expect(holding(room)).toEqual([null, null, null]);
      expect(a.last.room.rounds.at(-1)!.scores.map((x) => x.played)).toEqual([1, 0, 1]);
    });

    it('waits for every holder: the window stays open until the last one has moved or released', () => {
      const { room, a, b, c, A, C } = table();
      sendIntent(room, a, 0, hold(A.aceS));
      sendIntent(room, c, 0, hold(C.aceH));
      sendIntent(room, b, 0, { k: 'nertz' });
      expect(inGrace(room.game!)).toEqual([0, 2]);
      vi.advanceTimersByTime(1000);
      sendIntent(room, c, 1, { k: 'release' });
      expect(room.phase).toBe('playing');
      expect(inGrace(room.game!)).toEqual([0]);
      sendIntent(room, c, 2, move(C.aceH, felt(0, 0))); // they let go: frozen now
      expect(filled(room.game!)).toEqual([]);
      room.flush();
      expect(a.last.room.timerMs).toBe(GRACE_MS - 1000); // one window, not restarted
      vi.advanceTimersByTime(1000);
      sendIntent(room, a, 1, move(A.aceS, felt(0, 0)));
      expect(room.phase).toBe('results');
      expect(filled(room.game!)).toEqual([[A.aceS]]);
    });

    it('a player who disconnects while in grace is cut off', () => {
      const { room, a, b, c, A, C } = table();
      sendIntent(room, a, 0, hold(A.aceS));
      sendIntent(room, c, 0, hold(C.aceS));
      sendIntent(room, b, 0, { k: 'nertz' });
      room.disconnect(a);
      expect(inGrace(room.game!)).toEqual([2]);
      expect(room.phase).toBe('playing');
      const a2 = new FakeConn();
      room.join(a2, 'P0', 'tok-0000', true); // coming straight back does not reopen it
      sendIntent(room, a2, 0, move(A.aceS, felt(0, 0)));
      expect(filled(room.game!)).toEqual([]);
      room.flush();
      expect(a2.last.room).toMatchObject({ phase: 'playing', timerMs: GRACE_MS });
      room.disconnect(c, 'left'); // walking out counts as letting go too
      expect(room.phase).toBe('results');
      expect(vi.getTimerCount()).toBe(0);
      expect(holding(room)).toEqual([null, null, null]);
    });

    it('whoever stood up for now is scored for the hand they played when the last one in grace walks out', () => {
      const { room, a, b, c, C } = table();
      sendIntent(room, a, 0, { k: 'draw' }); // (a plays, and so is scored)
      room.handle(a, { t: 'sit', on: false }); // and stands up, for now
      sendIntent(room, c, 0, hold(C.aceS));
      sendIntent(room, b, 0, { k: 'nertz' });
      expect(inGrace(room.game!)).toEqual([2]);
      room.disconnect(c, 'left'); // the round is over with it, and scored with a's hand as a's
      expect(room.phase).toBe('results');
      expect(room.lastRound!.scores.map((s) => [s.name, s.seat])).toEqual([['P0', 0], ['P1', 1], ['P2', 2]]); // prettier-ignore
    });

    it('a bot with a draw in flight at the call decides nothing more, and has nothing on a timer while somebody puts their card down', () => {
      vi.useFakeTimers();
      const { room, conns } = roomWith(2, { deal: rigged([1]) });
      const [a, b] = conns as [FakeConn, FakeConn];
      room.handle(a, { t: 'addBot', level: 'slow' });
      startRound(room, a);
      const bot = () => room.game!.players[2]!;
      for (let i = 0; i < 2000 && !inFlight(room.game!, bot(), room.kept().played!); i++) vi.advanceTimersByTime(50);
      expect(bot().draw).not.toBeNull();
      const ace = workTop(room.game!, 0, 0);
      sendIntent(room, a, 0, hold(ace));
      sendIntent(room, b, 0, { k: 'nertz' });
      const called = bot();
      const timed = vi.spyOn(globalThis, 'setTimeout');
      vi.advanceTimersByTime(1250);
      expect(timed.mock.calls).toEqual([]);
      timed.mockRestore();
      expect(vi.getTimerCount()).toBe(1); // (the end of grace)
      expect(bot()).toEqual(called);
      sendIntent(room, a, 1, move(ace, felt(0, 0)));
      expect(room.phase).toBe('results');
      expect(room.lastRound!.scores.find((x) => x.seat === 0)).toMatchObject({ played: 1 });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('a bot with its card on the way at the call still puts it down, and does nothing after', () => {
      vi.useFakeTimers();
      const { room, conns } = roomWith(2, { deal: rigged([1]) });
      const [a, b] = conns as [FakeConn, FakeConn];
      room.handle(a, { t: 'addBot', level: 'slow' });
      startRound(room, a);
      const bot = () => room.game!.players[2]!;
      for (let i = 0; i < 2000 && bot().holding === null; i++) vi.advanceTimersByTime(20);
      const card = bot().holding!;
      const ace = workTop(room.game!, 0, 0);
      sendIntent(room, a, 0, hold(ace)); // (so the round waits for somebody else too)
      sendIntent(room, b, 0, { k: 'nertz' });
      expect(inGrace(room.game!)).toEqual([0, 2]);
      vi.advanceTimersByTime(GRACE_MS - 1);
      expect(inGrace(room.game!)).toEqual([0]);
      expect(filled(room.game!).flat().concat(bot().work.flatMap((w) => w.cards.map((x) => x.id)))).toContain(card);
      expect(vi.getTimerCount()).toBe(1);
      sendIntent(room, a, 1, { k: 'release' });
      expect(room.phase).toBe('results');
    });

    describe('a call reaches each window a moment after it is made', () => {
      /** The same table, waiting for a call to reach the others' windows as the server does. */
      const listening = () => table(undefined, HEAR_MS);
      const HEARD: Sent = { k: 'heard' };

      it('a card taken up as the call went out, its hold reaching the server after the call, has its one move', () => {
        const { room, a, b, c, A, C } = listening();
        sendIntent(room, c, 0, { k: 'draw' }); // (c plays too, and so is scored)
        sendIntent(room, b, 0, { k: 'nertz' });
        expect([calledBy(room.game!), inGrace(room.game!), yetToHear(room.game!)]).toEqual([1, [], [0, 2]]);
        expect(room.phase).toBe('playing'); // nobody holds a card, but the call has not reached a's window, nor c's
        sendIntent(room, a, 0, hold(A.aceS)); // sent before a's window had the call
        sendIntent(room, a, 1, HEARD);
        sendIntent(room, c, 1, HEARD);
        sendIntent(room, c, 2, hold(C.aceS)); // sent after c's window had it: too late
        expect([inGrace(room.game!), yetToHear(room.game!), holding(room)]).toEqual([[0], [], [A.aceS, null, null]]);
        room.flush();
        expect(a.last.room).toMatchObject({ phase: 'playing', timerMs: GRACE_MS });
        sendIntent(room, a, 2, move(A.aceS, felt(0, 0)));
        expect(room.phase).toBe('results');
        expect(vi.getTimerCount()).toBe(0);
        expect(filled(room.game!)).toEqual([[A.aceS]]);
        expect(room.lastRound!.scores.map((x) => x.played)).toEqual([1, 0, 0]);
      });

      it('with nobody holding a card it is over once the last window has heard; a bot, anyone away or standing, and the caller are not waited for', () => {
        vi.useFakeTimers();
        const { room, conns } = roomWith(4, { deal: rigged([0]), hearMs: HEAR_MS });
        const [a, b, c, d] = conns as [FakeConn, FakeConn, FakeConn, FakeConn];
        room.handle(a, { t: 'addBot', level: 'slow' });
        startRound(room, a);
        room.disconnect(c);
        standUp(room, d);
        send(room, a, { t: 'intent', seq: 0, intent: { k: 'nertz', unheard: [] } }); // who has yet to hear it is the room's to say
        expect(yetToHear(room.game!)).toEqual([1]);
        expect(room.phase).toBe('playing');
        sendIntent(room, b, 0, HEARD);
        expect(room.phase).toBe('results');
        expect(room.lastRound!.end).toEqual({ by: 'nertz', seat: 0, out: [0] });
      });

      it('waits HEAR_MS at most: then a window that has not said is taken to have, and the round goes on only for cards in hand', () => {
        const { room, a, b, c, A } = listening();
        sendIntent(room, b, 0, { k: 'nertz' });
        sendIntent(room, c, 0, HEARD);
        vi.advanceTimersByTime(HEAR_MS - 1);
        expect(room.phase).toBe('playing');
        vi.advanceTimersByTime(1);
        expect(room.phase).toBe('results');
        expect(vi.getTimerCount()).toBe(0);
        sendIntent(room, a, 0, hold(A.aceS)); // too late
        expect(holding(room)).toEqual([null, null, null]);

        const held = listening();
        sendIntent(held.room, held.a, 0, hold(held.A.aceS));
        sendIntent(held.room, held.b, 0, { k: 'nertz' });
        vi.advanceTimersByTime(HEAR_MS);
        expect([yetToHear(held.room.game!), inGrace(held.room.game!)]).toEqual([[], [0]]);
        sendIntent(held.room, held.c, 0, hold(held.C.aceS)); // c's window never said it had the call: too late now
        expect(holding(held.room)).toEqual([held.A.aceS, null, null]);
        held.room.flush();
        expect(held.a.last.room.timerMs).toBe(GRACE_MS - HEAR_MS); // the one grace window, timed from the call
        vi.advanceTimersByTime(GRACE_MS - HEAR_MS);
        expect(held.room.phase).toBe('results');
        expect(vi.getTimerCount()).toBe(0);
      });

      it('a card taken up before its window had the call, and held up on the way, has its one move all the same', () => {
        const { room, a, b, c, A } = listening();
        sendIntent(room, b, 0, { k: 'nertz' });
        sendIntent(room, c, 0, HEARD);
        vi.advanceTimersByTime(560); // (the line, or the window itself, stood still for half a second)
        expect(room.phase).toBe('playing');
        sendIntent(room, a, 0, hold(A.aceS));
        sendIntent(room, a, 1, HEARD);
        expect(inGrace(room.game!)).toEqual([0]);
        sendIntent(room, a, 2, move(A.aceS, felt(0, 0)));
        expect(filled(room.game!)).toEqual([[A.aceS]]);
        expect(room.phase).toBe('results');
      });

      it('a window that goes away is not waited for', () => {
        const { room, a, b, c } = listening();
        sendIntent(room, b, 0, { k: 'nertz' });
        sendIntent(room, a, 0, HEARD);
        room.disconnect(c);
        expect(room.phase).toBe('results');
        expect(vi.getTimerCount()).toBe(0);
      });
    });
  });

  it('keeps every invariant through thousands of random intents decided on stale views', () => {
    // Seeds until the middle has filled up and face-down work cards have been turned over.
    untilReached(['centre', 'reveal'], 8, (rnd, reached) => {
      vi.useFakeTimers(); // (the round's clock, which each group in flight lands by, goes on at random moments between the intents)
      const { room, conns } = roomWith(4, { rng: rnd });
      startRound(room, conns[0]!);
      room.flush();
      const seqs = [0, 0, 0, 0];
      let accepted = 0;
      for (let n = 0; n < 2000; n++) {
        const seat = Math.floor(rnd() * 4);
        const conn = conns[seat]!;
        const before = room.game;
        sendIntent(room, conn, seqs[seat]!++, randomIntent(conn.last.room.game!, seat, rnd, MIXES.playing));
        if (room.game !== before) accepted++;
        expect(checkInvariants(room.game!)).toBeNull();
        if (rnd() < 0.15) room.flush(); // views lag behind by a handful of intents
        if (rnd() < 0.3) vi.advanceTimersByTime(STOCK_CARD_MS);
      }
      room.flush();
      vi.useRealTimers();
      expect(accepted).toBeGreaterThan(400);
      if (filled(room.game!).length + room.game!.tray.length > 4) reached('centre'); // these players often play every last card out
      if (room.game!.players.some((p) => p.work.some((w, i) => w.down < i))) reached('reveal'); // face-down work cards were turned over
      conns.forEach((conn, seat) => {
        expect(conn.last.ack).toBe(seqs[seat]! - 1);
        expect(conn.last.room.game).toEqual(wire(viewFor(room.game!, seat)));
        expect(checkInvariants(conn.last.room.game!)).toBeNull();
        const revs = conn.states.map((m) => m.rev);
        expect(revs.every((r, i) => i === 0 || r > revs[i - 1]!)).toBe(true);
      });
    });
  }, FUZZ_MS);
});

// ---------------------------------------------------------------- the real server, over real sockets

describe('server over real sockets', () => {
  let server: NertzServer;
  let dist: string;
  const clients: Client[] = [];
  const open = async (...args: Parameters<typeof Client.open> extends [number, ...infer R] ? R : never) => {
    const c = await Client.open(server.port, ...args);
    clients.push(c);
    return c;
  };
  /** How the server deals the next table's round (`table`). */
  let dealing: typeof deal = deal;
  /** A new table with `n` players, its round dealt (`how`) and walked to play. */
  const table = async (n: number, how: typeof deal = deal): Promise<{ room: Room; code: string; players: Client[] }> => {
    const players = [await open(null, 'P0')];
    const code = players[0]!.code;
    for (let i = 1; i < n; i++) players.push(await open(code, `P${i}`));
    const room = server.rooms.get(code)!;
    dealing = how;
    await startOver(room, players[0]!, players);
    return { room, code, players };
  };

  beforeAll(async () => {
    dist = mkdtempSync(join(tmpdir(), 'nertz-dist-'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>nertz test</title>');
    server = await startServer({ port: 0, dist, changes: { burst: 1e9, rate: 1e9 }, rate: 1e9, deal: (seats, rng) => dealing(seats, rng) }); // the swarm test floods on purpose, stock included
  });
  afterAll(async () => {
    await server.close();
    rmSync(dist, { recursive: true, force: true });
  });

  it('answers /healthz, serves the client with an SPA fallback and does not leak files', async () => {
    const get = (path: string) => fetch(`http://127.0.0.1:${server.port}${path}`);
    expect(await (await get('/healthz')).json()).toMatchObject({ ok: true, database: 'off', games: 0, kept: KEPT, testing: true });
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(await (await get('/healthz')).json()).toMatchObject({ testing: false });
    } finally {
      vi.unstubAllEnvs();
    }
    for (const path of ['/', '/?room=ABCD', '/some/route']) {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/html/);
      expect(await res.text()).toContain('nertz test');
    }
    expect((await get('/assets/missing.js')).status).toBe(404);
    expect((await get('/%2e%2e/%2e%2e/package.json')).status).toBe(404);
    expect((await get('/%00')).status).toBe(200); // falls back to the app, does not throw
    expect((await get('/%E0%A4%A')).status).toBe(400); // undecodable path
    expect((await get('/ws')).status).toBe(200); // plain GET on the socket path is just an app route
  });

  it('lets the browser keep what is asked for by its issue (built assets, back pictures), and nothing else', async () => {
    const get = (path: string) => fetch(`http://127.0.0.1:${server.port}${path}`);
    for (const dir of ['assets', 'cards/backs', 'cards/classic']) mkdirSync(join(dist, dir), { recursive: true });
    writeFileSync(join(dist, 'assets/index-abc123.js'), '');
    writeFileSync(join(dist, 'cards/backs/tartan.png'), '');
    writeFileSync(join(dist, 'cards/classic/AS.svg'), '');
    const keep = 'public, max-age=31536000, immutable';
    expect((await get('/assets/index-abc123.js')).headers.get('cache-control')).toBe(keep);
    expect((await get('/cards/backs/tartan.png?v=0123456789ab')).headers.get('cache-control')).toBe(keep);
    expect((await get('/cards/classic/AS.svg')).headers.get('cache-control')).toBe('no-cache'); // faces carry no issue
    expect((await get('/')).headers.get('cache-control')).toBe('no-cache');
  });

  it('create makes a table with a server-chosen code; joining a code that does not exist is an error, not a new table', async () => {
    let lost = await open('ZZZZ', 'Lost', randomUUID(), false);
    await vi.waitFor(() => expect(lost.closeCode).toBe(CLOSE_OVER));
    expect(lost.states).toHaveLength(0);
    expect(server.rooms.has('ZZZZ')).toBe(false);

    const ann = await open(null, 'Ann');
    expect(isRoomCode(ann.code)).toBe(true);
    expect(server.rooms.has(ann.code)).toBe(true);
    expect(ann.last.room).toMatchObject({ phase: 'lobby', me: 0, seat: 0, players: [{ name: 'Ann', isHost: true }] });
    const other = await open(null, 'Zed');
    expect(other.code).not.toBe(ann.code); // every create is its own table
    expect(other.last.room.players).toHaveLength(1);

    const bob = await open(ann.code.toLowerCase(), 'Bob');
    expect(bob.last.room).toMatchObject({ code: ann.code, me: 1, seat: 1 });
    await vi.waitFor(() => expect(ann.last.room.players.map((p) => p.name)).toEqual(['Ann', 'Bob']));

    // A refused socket is closed; the same window can still come in on another: to a seat, there being one and no round on.
    lost = await open(ann.code, 'Lost', lost.token, false);
    await vi.waitFor(() => expect(lost.last?.room).toMatchObject({ me: 2, seat: 2 }));
    // A second create from a seated socket moves it to a fresh table of its own.
    lost.send({ t: 'create', name: 'Lost', token: lost.token });
    await vi.waitFor(() => expect(lost.code).not.toBe(ann.code));
    // Going to another table from a lobby gives the seat up: nothing is left behind to hold a place.
    await vi.waitFor(() => expect(ann.last.room.players.map((p) => p.name)).toEqual(['Ann', 'Bob']));
  });

  // Regression: every `create` left its previous table behind with a seated, disconnected player, kept for ten
  // minutes. A handful of sockets could fill all 2000 tables in a second or two.
  it('one connection holds at most one never-started table, and an abandoned lobby is forgotten after a minute', async () => {
    const before = server.rooms.size;
    const spam = await open(null, 'Spam');
    const codes = new Set([spam.code]);
    for (let i = 0; i < 100; i++) spam.send({ t: 'create', name: 'Spam', token: spam.token });
    spam.send('not json'); // answered in order, so its error means all hundred creates have been handled
    await vi.waitFor(() => expect(spam.errors).toHaveLength(1));
    expect(server.rooms.size).toBe(before + 1); // each create gave up the table before it
    await vi.waitFor(() => expect(codes.has(spam.code)).toBe(false)); // and the socket sits at the newest one
    expect(server.rooms.has(spam.code)).toBe(true);

    // Closing the socket keeps a lobby seat for a reload, but only briefly.
    const code = spam.code;
    await spam.close();
    await vi.waitFor(() => expect(server.rooms.get(code)!.connected).toBe(0));
    server.sweep(Date.now() + 30_000);
    expect(server.rooms.has(code)).toBe(true);
    server.sweep(Date.now() + 61_000);
    expect(server.rooms.has(code)).toBe(false);
  });

  it('(a) two clients racing the same rank onto one pile, and two aces onto one place of the felt: one of the first lands and the loser stays put, both of the second, and all are acked', async () => {
    const { room, players } = await table(2, rigged());
    const [a, b] = players as [Client, Client];
    const ace = workTop(room.game!, a.seat, 0);
    const twos = [workTop(room.game!, 0, 1), workTop(room.game!, 1, 1)];
    a.intent(move(ace, felt(-0.6, 0)));
    await vi.waitFor(() => expect(a.last.ack).toBe(0));
    // Same tick, both sockets: whichever frame the server reads first wins. Two red aces go for one place as well.
    const hearts = [workTop(room.game!, 0, 2), workTop(room.game!, 1, 2)];
    a.intent(move(twos[0]!, slot(0)));
    b.intent(move(twos[1]!, slot(0)));
    const seqA = a.intent(move(hearts[0]!, felt(0.6, 0)));
    const seqB = b.intent(move(hearts[1]!, felt(0.6, 0)));
    await vi.waitFor(() => {
      expect(a.last.ack).toBe(seqA);
      expect(b.last.ack).toBe(seqB);
    });
    const pile = room.game!.slots[0]!.cards.map((c) => c.id);
    expect(pile).toHaveLength(2);
    expect(twos).toContain(pile[1]);
    const loser = twos.find((id) => id !== pile[1])!;
    expect(room.game!.players.some((p) => p.work[1]!.cards.at(-1)?.id === loser)).toBe(true); // still where it was
    expect(filled(room.game!).slice(1).flat().sort()).toEqual([...hearts].sort());
    expect(filled(room.game!)).toHaveLength(3); // nothing was rerouted anywhere else
    expect(checkInvariants(room.game!)).toBeNull();
    await vi.waitFor(() => {
      for (const c of [a, b]) expect(c.last.room.game).toEqual(wire(viewFor(room.game!, c.seat)));
    });
  });

  it('held-card grace over the wire: hold, call, countdown duration, one last move, then results with the final table', async () => {
    const { room, players } = await table(3, rigged([1]));
    const [a, b, c] = players as [Client, Client, Client];
    const [aceA, aceC] = [workTop(room.game!, 0, 0), workTop(room.game!, 2, 0)];
    a.intent({ k: 'hold', cardId: aceA });
    c.intent({ k: 'hold', cardId: aceC });
    await vi.waitFor(() => expect(b.last.room.game!.players.map((p) => p.holding)).toEqual([aceA, null, aceC]));
    b.intent({ k: 'nertz' });
    await vi.waitFor(() => expect(calledBy(c.last.room.game!)).toBe(1));
    for (const p of players) {
      await vi.waitFor(() => expect(inGrace(p.last.room.game!)).toEqual([0, 2]));
      expect(p.last.room.phase).toBe('playing');
      expect(p.last.room.timerMs).toBeGreaterThan(GRACE_MS - 1000);
      expect(p.last.room.timerMs).toBeLessThanOrEqual(GRACE_MS);
    }
    const flip = b.intent({ k: 'draw' }); // frozen
    a.intent(move(aceA, felt(0, 0)));
    await vi.waitFor(() => expect(b.last.ack).toBe(flip));
    await vi.waitFor(() => expect(inGrace(b.last.room.game!)).toEqual([2]));
    expect(b.last.room.phase).toBe('playing');
    expect(b.last.room.game!.players[1]!.waste).toHaveLength(0);
    await c.close(); // the last one in grace drops off the network: no need to wait out the clock
    await vi.waitFor(() => expect(a.last.room.phase).toBe('results'));
    expect(a.last.room).toMatchObject({ timerMs: null, rounds: [{ end: { by: 'nertz', seat: 1 } }] });
    expect(a.last.room.rounds.at(-1)!.scores.map((x) => x.played)).toEqual([1, 0, 0]);
    expect(a.last.room.game).toEqual(wire(viewFor(room.game!, 0)));
    expect(a.last.room.game!.slots[0]!.cards.map((x) => x.id)).toEqual([aceA]);
    expect(a.last.room.game!.players.every((p) => p.holding === null)).toBe(true);
  });

  it('(b) a swarm of four bots firing as fast as they can never breaks the table', async () => {
    // (Dealt with an Ace on top in every hand, so there is always a card for the middle: a plain deal now and then gave
    // the swarm none it could play there, and the check that play reached the middle failed with nothing wrong.)
    const { room, players } = await table(4, (seats, rng) => rig(deal(seats, rng), { work: ['S1', 'S2', 'H1', 'H2'] }));
    const rnd = seeded(2024);
    const PER_BOT = 1500;
    const BURST = 4;
    const problems: string[] = [];
    let checks = 0;
    for (const bot of players) {
      bot.ws.on('message', () => {
        // Runs between server turns, so this samples the authoritative state all the way through.
        const bad = checkInvariants(room.game!) ?? checkInvariants(bot.last.room.game!);
        if (bad) problems.push(bad);
        checks++;
      });
    }
    await Promise.all(
      players.map(async (bot) => {
        while (bot.seq < PER_BOT) {
          for (let i = 0; i < BURST && bot.seq < PER_BOT; i++) {
            if (rnd() < 0.03) bot.send(rnd() < 0.5 ? 'not json {' : { t: 'intent', seq: bot.seq, intent: { k: 'teleport' } });
            // Always finish on something well-formed, so the last seq is one the server can ack.
            bot.intent(bot.seq === PER_BOT - 1 ? { k: 'draw' } : randomIntent(bot.last.room.game!, bot.seat, rnd, MIXES.playing));
          }
          // Let snapshots in, and wait for the one that answers the burst before this one: the view stays a burst or two
          // behind, however fast this loop spins. (Without the wait a busy machine got through all 1200 on the very first
          // view, the fully redacted deal, and nothing but stock cards ever moved.)
          const answered = bot.seq - 2 * BURST;
          do await new Promise((next) => setImmediate(next));
          while (bot.last.ack < answered);
        }
      }),
    );
    await vi.waitFor(
      () => {
        for (const bot of players) {
          expect(bot.last.ack).toBe(PER_BOT - 1);
          expect(bot.last.room.game).toEqual(wire(viewFor(room.game!, bot.seat)));
        }
      },
      { timeout: 10_000 },
    );
    expect(problems).toEqual([]);
    expect(checks).toBeGreaterThan(100);
    expect(filled(room.game!).length + room.game!.tray.length).toBeGreaterThan(0);
    for (const bot of players) {
      const revs = bot.states.map((m) => m.rev);
      expect(revs.every((r, i) => i === 0 || r > revs[i - 1]!)).toBe(true);
      const acks = bot.states.map((m) => m.ack);
      expect(acks.every((k, i) => i === 0 || k >= acks[i - 1]!)).toBe(true);
      expect(bot.errors.every((e) => e === 'Malformed message')).toBe(true);
    }
  }, FUZZ_MS);

  it('(c) reconnecting with the same token resumes the seat with the same hand', async () => {
    const { room, code, players } = await table(2);
    const [a, b] = players as [Client, Client];
    b.intent({ k: 'draw' });
    await vi.waitFor(() => expect(b.last.room.game!.players.find((p) => p.seat === b.last.room.seat)).toMatchObject({ draw: { n: 3 }, waste: { length: 3 } })); // the group is on the waste
    const before = b.last;
    await b.close();
    await vi.waitFor(() => expect(a.last.room.players[1]!.connected).toBe(false));

    const stranger = await open(code, 'Stranger', randomUUID()); // sits down to watch: a seat of their own, and no cards
    expect(stranger.last.room.game!.players.some((p) => p.seat === stranger.last.room.seat)).toBe(false);

    const b2 = await open(code, 'P1', b.token);
    expect(b2.last.room.seat).toBe(before.room.seat);
    expect(b2.last.room.game).toEqual(before.room.game);
    expect(b2.last.rev).toBeGreaterThan(before.rev);
    await vi.waitFor(() => expect(a.last.room.players[1]!.connected).toBe(true));

    const b3 = await open(code, 'P1', b.token); // e.g. a duplicated tab: the newer socket takes over
    await vi.waitFor(() => expect(b2.closeCode).toBe(CLOSE_OVER));
    expect(b3.last.room.seat).toBe(before.room.seat);
    expect(room.connected).toBe(3); // a, b and the stranger watching
  });

  it('(d) malformed and oversized messages neither crash the server nor change any state', async () => {
    const { room, code, players } = await table(2);
    const [a, b] = players as [Client, Client];
    const [game, rev, seen] = [room.game, room.rev, b.states.length];
    const junk: unknown[] = [
      'not json',
      '',
      'null',
      '[]',
      '{"t":"intent"}',
      { t: 'intent', seq: -1, intent: { k: 'draw' } },
      { t: 'intent', seq: 1.5, intent: { k: 'draw' } },
      { t: 'intent', seq: 0, intent: { k: 'move', cardId: 'x', count: 1, to: { k: 'work', i: 99 } } },
      { t: 'intent', seq: 0, intent: { k: 'move', cardId: { $ne: 1 }, to: null } },
      { t: 'intent', seq: 0, intent: { k: 'move', cardId: 'x', to: { k: 'newFoundation' } } },
      { t: 'intent', seq: 0, intent: { k: 'hold' } },
      { t: 'intent', seq: 0, intent: { k: 'clear', slot: 99 } },
      { t: 'create', name: '', token: randomUUID() },
      { t: 'join', room: 'JUNK', name: '', token: 'short' },
      { t: 'join', room: '../etc', name: 'x', token: randomUUID() },
      { t: 'selfdestruct' },
      { __proto__: null, t: 'start', constructor: 'x' },
    ];
    for (const j of junk) a.send(j);
    a.ws.send(Buffer.from([0, 1, 2, 255])); // binary frame
    await vi.waitFor(() => expect(a.errors).toHaveLength(junk.length)); // every text frame but the valid 'start', plus the binary one
    expect(room.game).toBe(game); // the stray 'start' mid-round was ignored too
    expect(room.rev).toBe(rev);
    expect(b.states.length).toBe(seen);

    a.send(JSON.stringify({ t: 'intent', seq: 0, intent: { k: 'draw' }, pad: 'x'.repeat(MAX_MESSAGE_BYTES) }));
    await vi.waitFor(() => expect(a.closeCode).toBe(1009)); // "message too big": the socket is dropped
    await vi.waitFor(() => expect(b.last.room.players[0]!.connected).toBe(false));
    expect(room.game).toBe(game);

    // The server and the room are still perfectly usable.
    b.intent({ k: 'draw' });
    await vi.waitFor(() => expect(b.last.ack).toBe(0));
    expect(checkInvariants(room.game!)).toBeNull();
    const a2 = await open(code, 'P0', a.token);
    expect(a2.last.room.seat).toBe(0);
  });

  it('closes a connection that floods, at the default rate limit, and lets it come back to its seat', async () => {
    const limited = await startServer({ port: 0, dist });
    try {
      const token = randomUUID();
      const flooder = await Client.open(limited.port, null, 'Flo', token);
      const code = flooder.code;
      const closed = new Promise<number>((ok) => flooder.ws.once('close', (code) => ok(code)));
      for (let i = 0; i < 1000; i++) flooder.intent({ k: 'stuck', on: i % 2 === 0 });
      expect(await closed).toBe(CLOSE_FLOOD);
      const back = await Client.open(limited.port, code, 'Flo', token);
      expect(back.seat).toBe(0);
      await back.close();
    } finally {
      await limited.close();
    }
  });

  it('(e) never sends a token to anyone', () => {
    const tokens = new Set(clients.map((c) => c.token));
    expect(tokens.size).toBeGreaterThan(8);
    let messages = 0;
    for (const c of clients) {
      for (const text of c.raw) {
        messages++;
        for (const token of tokens) expect(text.includes(token)).toBe(false);
      }
    }
    expect(messages).toBeGreaterThan(300);
  });

  it('forgets empty rooms at once and idle ones after ten minutes', async () => {
    const a = await open(null, 'Ann');
    const code = a.code;
    const b = await open(code, 'Bob');
    const solo = await open(null, 'Sol');
    const lane = solo.code;
    expect(server.rooms.has(code) && server.rooms.has(lane)).toBe(true);

    solo.send({ t: 'leave' }); // last player walks out of a lobby: nothing left to keep
    await vi.waitFor(() => expect(server.rooms.has(lane)).toBe(false));
    const late = await open(lane, 'Late', randomUUID(), false); // and the code is not quietly revived
    await vi.waitFor(() => expect(late.closeCode).toBe(CLOSE_OVER));
    expect(server.rooms.has(lane)).toBe(false);

    a.send({ t: 'start' });
    await vi.waitFor(() => expect(b.last.room.phase).toBe('playing'));
    await a.close();
    await b.close();
    await vi.waitFor(() => expect(server.rooms.get(code)!.connected).toBe(0));
    server.sweep(Date.now() + 9 * 60_000);
    expect(server.rooms.has(code)).toBe(true);
    const a2 = await open(code, 'Ann', a.token); // coming back resets the clock
    expect(a2.last.room.phase).toBe('playing');
    server.sweep(Date.now() + 11 * 60_000);
    expect(server.rooms.has(code)).toBe(true);
    await a2.close();
    await vi.waitFor(() => expect(server.rooms.get(code)!.connected).toBe(0));
    server.sweep(Date.now() + 11 * 60_000);
    expect(server.rooms.has(code)).toBe(false);
  });
});

describe('a draw is one intent and one step, and the server holds it to its time', () => {
  afterEach(() => vi.useRealTimers());
  const drawing = () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    return { room, a, b, me: () => room.game!.players[1]! };
  };

  it('puts the whole group on the waste at once, with when it was made: one state change, one snapshot each, faces and all', () => {
    const { room, a, b, me } = drawing();
    vi.advanceTimersByTime(1000);
    room.flush();
    const three = me().stock.slice(-3).reverse().map((c) => c.id); // in the order dealt: the stock's top card first
    const [stock, rev, sentA, sentB] = [me().stock.length, room.rev, a.states.length, b.states.length];
    sendIntent(room, b, 0, { k: 'draw' });
    expect(room.rev).toBe(rev + 1);
    expect(me()).toMatchObject({ draw: { n: 3 }, waste: { length: 3 }, stock: { length: stock - 3 } });
    expect(me().waste.map((c) => c.id)).toEqual(three);
    room.flush();
    expect(b.last.room.clock).toEqual({ ms: me().draw!.at, running: true }); // made now, by the round's clock
    vi.advanceTimersByTime(10 * STOCK_CARD_MS);
    room.flush();
    expect([room.rev, a.states.length, b.states.length]).toEqual([rev + 1, sentA + 1, sentB + 1]); // nothing per card, nothing when it lands
    for (const conn of [a, b]) {
      const seen = conn.last.room.game!.players[1]!;
      expect(seen.draw).toEqual(me().draw);
      expect(seen.waste.some(isHidden)).toBe(false);
      expect(seen.stock.every(isHidden)).toBe(true);
    }
    expect(checkInvariants(room.game!)).toBeNull();
  });

  it('until three steps have passed another draw and its top card are refused; from then on both are taken', () => {
    const { room, b, me } = drawing();
    const stock = me().stock.length;
    sendIntent(room, b, 0, { k: 'draw' });
    const top = me().waste.at(-1)!.id;
    vi.advanceTimersByTime(3 * STOCK_CARD_MS - 1);
    const flying = room.game;
    sendIntent(room, b, 1, { k: 'draw' }); // in flight: refused, and nothing more comes off the stock
    sendIntent(room, b, 2, hold(top));
    expect(room.game).toBe(flying);
    expect(me()).toMatchObject({ draw: { n: 3 }, holding: null, stock: { length: stock - 3 } });
    vi.advanceTimersByTime(1);
    sendIntent(room, b, 3, hold(top));
    expect(me().holding).toBe(top);
    sendIntent(room, b, 4, { k: 'release' });
    vi.advanceTimersByTime(10 * STOCK_CARD_MS);
    expect(me().waste).toHaveLength(3); // nothing more without another draw, which now deals
    sendIntent(room, b, 5, { k: 'draw' });
    expect(me()).toMatchObject({ draw: { n: 3 }, waste: { length: 6 }, stock: { length: stock - 6 } });
    expect(checkInvariants(room.game!)).toBeNull();
  });

  it('a group is down once its time has come, whatever is sent or refused since: every window works that out from the draw and the clock it is sent', () => {
    const { room, a, b, me } = drawing();
    sendIntent(room, b, 0, { k: 'draw' });
    vi.advanceTimersByTime(3 * STOCK_CARD_MS);
    sendIntent(room, b, 1, hold('not a card'));
    const { game } = room;
    expect(inFlight(game!, me(), 3 * STOCK_CARD_MS)).toBeNull();
    room.handle(a, { t: 'chat', text: 'hello' });
    room.flush();
    for (const { last } of [a, b]) {
      expect(last.room.game!.players[1]!.draw).toEqual(me().draw);
      expect(inFlight(last.room.game!, last.room.game!.players[1]!, last.room.clock!.ms)).toBeNull();
    }
    expect(room.game).toBe(game);
  });

  it('a pause holds a group in flight: the time paused does not count', () => {
    const { room, a, b, me } = drawing();
    sendIntent(room, b, 0, { k: 'draw' });
    vi.advanceTimersByTime(STOCK_CARD_MS);
    room.handle(a, { t: 'pause', on: true });
    vi.advanceTimersByTime(10 * STOCK_CARD_MS);
    unpause(room, a);
    vi.advanceTimersByTime(2 * STOCK_CARD_MS - 1);
    sendIntent(room, b, 1, { k: 'draw' });
    expect(me()).toMatchObject({ draw: { n: 3 }, waste: { length: 3 } }); // still in flight
    vi.advanceTimersByTime(1);
    sendIntent(room, b, 2, { k: 'draw' });
    expect(me().waste).toHaveLength(6);
  });

  it('a group in flight at the call does not land: the round over, it is back on the stock as it came off, then and after', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2, { deal: rigged([0]) });
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    const before = room.game!.players[1]!;
    sendIntent(room, b, 0, { k: 'draw' });
    expect(room.game!.players[1]!.draw).toMatchObject({ n: 3 });
    sendIntent(room, a, 0, { k: 'nertz' });
    expect(room.game!.status.at).not.toBe('play');
    vi.advanceTimersByTime(GRACE_MS + 10 * STOCK_CARD_MS);
    expect(room.phase).toBe('results');
    expect(room.game!.players[1]).toMatchObject({ draw: null, waste: [], stock: before.stock });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a group whose time had come when the round ends is down, though nothing was played since: it stays turned up on the waste', () => {
    const { room, a, b, me } = drawing();
    sendIntent(room, b, 0, { k: 'end', on: true });
    sendIntent(room, b, 1, { k: 'draw' });
    vi.advanceTimersByTime(3 * STOCK_CARD_MS);
    room.disconnect(a); // the vote is b's alone now, and b has voted: the round is over with no intent since the draw
    expect(room.lastRound).toMatchObject({ end: { by: 'vote' } });
    expect(me()).toMatchObject({ draw: null, waste: { length: 3 } });
  });

  it('a reconnect mid-group is sent the group whole, with when it was drawn and what the clock reads now', () => {
    const { room, b, me } = drawing();
    sendIntent(room, b, 0, { k: 'draw' });
    vi.advanceTimersByTime(STOCK_CARD_MS);
    room.disconnect(b);
    const back = new FakeConn();
    expect(room.join(back, 'P1', 'tok-0001', true)).toBeNull();
    room.flush();
    const mine = () => back.last.room.game!.players[1]!;
    expect(mine()).toMatchObject({ draw: { n: 3 }, waste: { length: 3 } });
    expect(mine().waste.some(isHidden)).toBe(false);
    expect(back.last.room.clock!.ms - mine().draw!.at).toBe(STOCK_CARD_MS); // a step of it gone: this window deals the rest on its own
    expect(me().waste).toEqual(mine().waste);
  });
});

describe('ready, before Start', () => {
  it('whoever was dealt in says ready and everyone sees it; it is forgotten once play opens and at the next deal', () => {
    vi.useFakeTimers();
    try {
      const { room, conns } = roomWith(3);
      const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
      room.handle(a, { t: 'start' });
      room.handle(b, { t: 'ready', on: true }); // while the cards are still being dealt is fine
      vi.advanceTimersByTime(DEAL_MS);
      room.flush();
      expect(c.last.room.players.map((p) => !!p.ready)).toEqual([false, true, false]);
      room.handle(b, { t: 'ready', on: false });
      room.handle(c, { t: 'ready', on: true });
      room.flush();
      expect(a.last.room.players.map((p) => !!p.ready)).toEqual([false, false, true]);
      expect(room.game!.status.at).toBe('ready'); // the dealer still says when
      room.handle(a, { t: 'go' });
      vi.advanceTimersByTime(START_MS);
      room.handle(c, { t: 'ready', on: false }); // too late to matter: ignored
      room.flush();
      expect(a.last.room.players.some((p) => p.ready)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------- kept over a restart of the server

describe('a table kept over a restart of the server', () => {
  afterEach(() => void vi.useRealTimers());
  /** `room` as the next server has it: what it keeps, through the database's JSON. */
  const restart = (room: Room): Room => Room.restored(wire(room.kept()), { rng: seeded(2), schedule: () => {} })!;
  /** Where every card of the round lies (not what is in whose hand). */
  const cards = (g: GameState) => ({ slots: g.slots, hands: g.players.map(({ seat, nertz, work, stock, waste, draw }) => ({ seat, nertz, work, stock, waste, draw })) });
  const hand = (g: GameState, seat: number) => g.players.find((p) => p.seat === seat)!;
  const lines = (c: FakeConn) => c.room.players.map(({ id, name, seat, score }) => ({ id, name, seat, score }));

  it('a round scored as the table comes back leaves the same first deal as one scored just before', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3, { deal: rigged([0]) });
    startRound(room, conns[0]!);
    sendIntent(room, conns[1]!, 0, hold(workTop(room.game!, 1, 0)));
    sendIntent(room, conns[0]!, 0, { k: 'nertz' });
    expect(room.game!.status.at).toBe('grace');
    const grace = restart(room);
    room.halt();
    for (const back of [grace, restart(room)]) {
      expect(back.phase).toBe('results');
      const a = new FakeConn();
      back.join(a, 'P0', 'tok-0000');
      back.join(new FakeConn(), 'P1', 'tok-0001');
      startRound(back, a);
      back.flush();
      expect(a.room.players.find((p) => p.id === 2)?.seat).toBe(2);
      back.close();
    }
    room.close();
  });

  it('back in the middle of play, someone away as the next round opens is stood up as usual', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    startRound(room, conns[0]!);
    const back = restart(room);
    room.close();
    const [a, b] = [new FakeConn(), new FakeConn()];
    back.join(a, 'P0', 'tok-0000');
    back.join(b, 'P1', 'tok-0001');
    back.handle(a, { t: 'pause', on: false });
    for (const c of [a, b]) sendIntent(back, c, 0, { k: 'end', on: true });
    startRound(back, a);
    back.flush();
    expect(a.room.players.find((p) => p.id === 2)?.seat).toBeNull();
    back.close();
  });

  it('comes back as it was, everyone away and the round paused by nobody: the same cards and scores, no card in hand, each back in their seat by their token, and anyone in it unpauses', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    room.handle(a, { t: 'addBot', level: 'slow' });
    startRound(room, a);
    sendIntent(room, a, 0, { k: 'draw' });
    sendIntent(room, b, 0, { k: 'draw' });
    sendIntent(room, a, 1, { k: 'end', on: true });
    sendIntent(room, b, 1, { k: 'end', on: true }); // a first round, for there to be scores
    expect(room.phase).toBe('results');
    startRound(room, a);
    sendIntent(room, a, 2, { k: 'draw' }); // a group in flight off a's stock
    sendIntent(room, b, 2, hold(workTop(room.game!, 1, 0))); // and a card in b's hand
    sendIntent(room, b, 3, { k: 'end', on: true }); // and b's word that it should end, which is not a's
    room.flush();
    const was = room.game!;
    expect(hand(was, 0).draw).toMatchObject({ n: 3 });
    expect(hand(was, 1).holding).not.toBeNull();
    expect(lines(b).some((l) => l.score !== 0)).toBe(true);
    const back = restart(room);
    room.close();

    expect(back).toMatchObject({ code: room.code, phase: 'playing', round: 2 });
    expect(back.connected).toBe(0);
    expect(back.lastRound).toEqual(room.lastRound);
    expect(cards(back.game!)).toEqual(cards(was));
    expect(back.game!.players.map((p) => p.holding)).toEqual([null, null, null]);
    expect(back.game!.players.some((p) => p.stuck || p.ending)).toBe(false); // (or b, first back, would be everyone here, and it would end)

    const b2 = new FakeConn();
    expect(back.join(b2, 'P1', 'tok-0001')).toBeNull(); // (a guest: who they are is their token)
    back.flush();
    expect(b2.room).toMatchObject({ me: b.room.me, seat: 1, phase: 'playing', round: 2, paused: { by: 'update', done: true } });
    expect(lines(b2)).toEqual(lines(b));
    expect(b2.room.players.find((p) => p.id === a.room.me)).toMatchObject({ connected: false });

    // Paused, nothing of it moves: no intent is taken, the group in flight waits, and so does the bot.
    sendIntent(back, b2, 0, { k: 'draw' });
    vi.advanceTimersByTime(30_000);
    expect(cards(back.game!)).toEqual(cards(was));

    unpause(back, b2);
    back.flush();
    expect(b2.room.paused).toBeNull();
    expect(b2.room.clock).toMatchObject({ running: true });
    vi.advanceTimersByTime(30_000);
    back.flush();
    expect(inFlight(back.game!, hand(back.game!, 0), b2.room.clock!.ms)).toBeNull(); // a's group is down: its time came once the clock ran again
    expect(hand(back.game!, 2)).not.toEqual(hand(was, 2)); // and the bot plays on
    back.close();
  });

  it('keeps a table in the shape its version says: a change to what is kept, without `KEPT` put up for it, fails here', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    room.handle(a, { t: 'addBot', level: 'slow' });
    room.handle(a, { t: 'chat', text: 'hello' });
    startRound(room, a);
    sendIntent(room, a, 0, { k: 'draw' });
    sendIntent(room, b, 0, { k: 'draw' });
    sendIntent(room, a, 1, { k: 'end', on: true });
    sendIntent(room, b, 1, { k: 'end', on: true }); // a round over, for `rounds`
    startRound(room, a);
    sendIntent(room, a, 2, { k: 'draw' }); // a group in flight
    sendIntent(room, b, 2, hold(workTop(room.game!, 1, 0))); // a card in hand
    vi.advanceTimersByTime(1000);
    /** Every path in `v` and the kind of value at it: an array's items as one, and a key that is a number as any number. */
    const paths = (v: unknown, at: string, into: Set<string>): Set<string> => {
      into.add(`${at}:${v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v}`);
      if (Array.isArray(v)) for (const item of v) paths(item, `${at}[]`, into);
      else if (v && typeof v === 'object') for (const [k, item] of Object.entries(v)) paths(item, `${at}.${/^\d+$/.test(k) ? '#' : k}`, into);
      return into;
    };
    const shape = createHash('sha256')
      .update([...paths(wire(room.kept()), '', new Set())].sort().join('\n'))
      .digest('hex')
      .slice(0, 12);
    expect(shape, `what a table keeps has changed: put KEPT up to ${KEPT + 1}, add ${KEPT + 1}: '${shape}' to KEPT_SHAPES, and add to UPGRADES how a table of version ${KEPT} becomes one, where it can (server/room.ts)`).toBe(KEPT_SHAPES[KEPT]);
    room.close();
  });

  it("kept while its cards were being dealt, the round comes back waiting for the dealer's Start, with each hand put aside until its player is back; a table kept by a server that kept them otherwise does not come back", () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    room.handle(conns[0]!, { t: 'start' });
    expect(room.game!.status.at).toBe('dealing');
    const dealt = room.game!.players;
    const back = restart(room);
    expect(back.game!.status.at).toBe('ready');
    expect(back.game!.players).toEqual([]); // (everyone is away)
    const [a, b] = [new FakeConn(), new FakeConn()];
    back.join(a, 'P0', 'tok-0000');
    back.join(b, 'P1', 'tok-0001');
    expect(back.game!.players.map(({ seat, nertz }) => ({ seat, nertz }))).toEqual(dealt.slice(0, 2).map(({ seat, nertz }) => ({ seat, nertz }))); // (the same cards)
    back.handle(a, { t: 'go' }); // (whoever opened the table deals, as before)
    vi.advanceTimersByTime(START_MS);
    expect(back.game!.status.at).toBe('play');
    expect(back.game!.players.map((p) => p.seat)).toEqual([0, 1]); // (P2, still away at Start, sits the round out: SMI-403)
    back.close();

    expect(Room.restored({ ...wire(room.kept()), v: 0 })).toBeNull();
    room.close();
  });

  it('a deploy just after someone got up in the count finds nobody stuck: whoever stood up watches and may sit back down, whoever left is off the list (SMI-419)', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(4);
    const [a, , c, d] = conns as [FakeConn, FakeConn, FakeConn, FakeConn];
    room.handle(a, { t: 'start' });
    vi.advanceTimersByTime(DEAL_MS);
    room.handle(a, { t: 'go' });
    room.handle(c, { t: 'sit', on: false }); // (the count is back to waiting for Start)
    room.handle(a, { t: 'go' });
    room.disconnect(d, 'left'); // (and again)
    expect(room.game!.status.at).toBe('ready');
    room.halt();
    const back = restart(room);
    room.close();
    expect(back.game!.status.at).toBe('ready');
    const [a2, c2] = [new FakeConn(), new FakeConn()];
    back.join(a2, 'P0', 'tok-0000');
    back.join(c2, 'P2', 'tok-0002');
    back.flush();
    expect(a2.room.players.map(({ name, seat }) => ({ name, seat }))).toEqual([
      { name: 'P0', seat: 0 },
      { name: 'P1', seat: 1 },
      { name: 'P2', seat: null },
    ]);
    expect(a2.room.players.find((p) => p.name === 'P2')).not.toHaveProperty('standing');
    back.handle(c2, { t: 'sit', on: true });
    back.flush();
    expect(a2.room.players.find((p) => p.name === 'P2')).toMatchObject({ seat: 2 });
    expect(back.game!.players.map((p) => p.seat)).toEqual([0, 2]); // (P1 still away: their hand put aside until they are back)
    back.close();
  });

  it('kept by a server of version 14 (its piles anywhere on the felt, its cards at one of two sizes), comes back with each pile at a place of its own, as near as may be to where it lay', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2, { deal: rigged() });
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, a, 0, move(workTop(room.game!, 0, 0), felt(0, 0)));
    sendIntent(room, b, 0, move(workTop(room.game!, 1, 0), felt(0, 0)));
    const now = wire(room.kept());
    room.close();
    const slots = now.state!.slots.map((pile, i) => pile && { ...pile, at: { x: i * 0.457, y: 0, r: 1 } });
    const back = Room.restored({ ...now, v: 14, state: { ...now.state!, slots, roomy: false } } as unknown as Kept, { rng: seeded(2), schedule: () => {} })!;
    const first = placeNear({ x: 0, y: 0 }, [], 2)!;
    expect(back.game!.slots.slice(0, 2).map((pile) => pile!.at)).toEqual([first, placeNear({ x: 0.457, y: 0 }, [first], 2)]);
    expect(back.game).not.toHaveProperty('roomy');
    expect(checkInvariants(back.game!)).toBeNull();
    back.close();
  });

  it('keeps no chat, and kept from before an account went or was made private, comes back with it as it now is', () => {
    vi.useFakeTimers();
    const room = new Room('TEST', { rng: seeded(1), schedule: () => {} });
    const [a, b] = [new FakeConn(), new FakeConn()];
    const bo = { id: 'account-bo', handle: 'bo', picture: null, private: false };
    room.join(a, 'Ann', 'tok-aaaa', true, { id: 'account-ann', handle: 'ann', picture: null, private: false });
    room.join(b, 'Bo', 'tok-bbbb', true, bo);
    room.handle(a, { t: 'chat', text: 'early' });
    startRound(room, a);
    const blob = JSON.stringify(room.kept()); // what server/index.ts writes to the `room` table
    expect(blob).not.toContain('early');
    expect(blob).toContain('tok-aaaa'); // (a window sits back down by its token)
    expect(blob).toContain('account-ann');
    room.close();

    // The server dies before it keeps the table again: since then, Ann's account has gone and Bo's page is private.
    const now = (id: string) => (id === bo.id ? { ...bo, private: true } : null);
    const back = Room.restored(JSON.parse(blob) as Kept, { schedule: () => {} }, now)!;
    expect(JSON.stringify(back.kept())).not.toContain('account-ann');
    const c = new FakeConn();
    back.join(c, 'Cy', 'tok-cccc', false, { id: 'account-cy', handle: 'cy', picture: null, private: false });
    back.flush();
    expect(c.last.room.players.find((p) => p.name === 'Ann')).not.toHaveProperty('handle');
    expect(c.last.room.players.find((p) => p.name === 'Bo')).not.toHaveProperty('handle');
    back.close();
  });

  it('kept by a server of version 15 (with where its chat was up to), comes back with the host\'s switches and none of that', () => {
    const { room, conns } = roomWith(2);
    room.handle(conns[0]!, { t: 'social', watchText: false });
    const now = wire(room.kept());
    room.close();
    const old = { ...now, v: 15, startTold: 2, social: { ...now.social, lines: [], nextId: 9, told: [1] }, players: now.players.map((p) => ({ ...p, chatFrom: 3 })) };
    const back = Room.restored(old as unknown as Kept, { schedule: () => {} })!;
    expect(back.social.watchText).toBe(false);
    const again = JSON.stringify(back.kept());
    for (const gone of ['startTold', 'nextId', 'chatFrom', '"lines":[]']) expect(again).not.toContain(gone);
    back.close();
  });

  it('kept by a server of version 16 (a group off the stock noted apart once it was down), comes back with each draw as the one thing it is, its group to be called off as it was', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    startRound(room, a);
    const under = room.game!.players[1]!.stock.at(-3)!.id;
    sendIntent(room, a, 0, { k: 'draw' });
    sendIntent(room, b, 0, { k: 'draw' });
    vi.advanceTimersByTime(600);
    sendIntent(room, b, 1, { k: 'draw' });
    const now = wire(room.kept());
    const game = room.game!;
    room.close();
    const [mine, theirs] = game.players;
    // a's is down, and known by its top card; b's is in flight, over the one before it.
    const players = [
      { ...mine!, draw: null, drew: { ...mine!.draw!, top: mine!.waste.at(-1)!.id } },
      { ...theirs!, drew: { n: 3, at: 0, top: under } },
    ];
    const back = Room.restored(wire({ ...now, v: 16, state: { ...now.state!, players } }) as unknown as Kept, { rng: seeded(2), schedule: () => {} })!;
    expect(back.game!.players.map((p) => p.draw)).toEqual([mine!.draw, theirs!.draw]);
    expect(JSON.stringify(back.kept())).not.toContain('"drew"');
    const b2 = new FakeConn();
    back.join(b2, 'P1', 'tok-0001');
    unpause(back, b2);
    sendIntent(back, b2, 0, hold(under));
    expect(back.game!.players[1]).toMatchObject({ holding: under, draw: null, waste: { length: 3 } });
    expect(checkInvariants(back.game!)).toBeNull();
    back.close();
  });

  it('kept in the grace after a call by a server of version 14, 15 or 16: a group in flight at the call goes back on the stock, and one that was down by then stays', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3, { deal: (seats, rng) => rigged([1])(seats, rng) });
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    startRound(room, a);
    sendIntent(room, c, 0, { k: 'draw' });
    vi.advanceTimersByTime(1000);
    sendIntent(room, a, 0, { k: 'draw' });
    sendIntent(room, c, 1, hold(workTop(room.game!, 2, 0)));
    vi.advanceTimersByTime(100);
    sendIntent(room, b, 0, { k: 'nertz' });
    vi.advanceTimersByTime(600); // (a's group would be down by now, had nobody called)
    const now = wire(room.kept());
    const { clock: _, ...status } = room.game!.status as Extract<GameState['status'], { at: 'grace' }>;
    const [mine, caller, down] = room.game!.players;
    const stock = mine!.stock.length;
    room.close();
    for (const v of [14, 15, 16]) {
      const state = { ...now.state!, status, players: [mine, caller, { ...down!, draw: null, drew: { ...down!.draw!, top: down!.waste.at(-1)!.id } }] };
      const back = Room.restored(wire({ ...now, v, state }) as unknown as Kept, { rng: seeded(2), schedule: () => {} })!;
      expect(back.phase).toBe('results');
      expect([0, 2].map((i) => back.game!.players[i]!).map((p) => [p.stock.length - stock, p.waste.length]), `version ${v}`).toEqual([[3, 0], [0, 3]]);
      back.close();
    }
  });

  it('upgradesFrom says of each version what the next server does with a table kept as it: brings it back, or not', () => {
    const { room } = roomWith(2);
    const now = wire(room.kept());
    room.close();
    for (let v = 0; v <= KEPT + 1; v++) {
      const back = Room.restored({ ...now, v }, { rng: seeded(2), schedule: () => {} });
      expect(upgradesFrom(v), `version ${v}`).toBe(back !== null);
      back?.close();
    }
    expect(upgradesFrom(KEPT)).toBe(true);
    expect(upgradesFrom(KEPT + 1)).toBe(false);
  });

  describe('by the server, in its database', () => {
    let dir: string;
    let server: NertzServer;
    const start = async (): Promise<void> => void (server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db') }));
    /** The server is gone, and another is up on the same database. */
    const restarted = async (): Promise<void> => {
      await server.close();
      await start();
    };
    /** The tables in the database now. */
    const keptCodes = () => rows(join(dir, 'nertz.db'), 'room').map((r) => r.code);
    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), 'nertz-kept-'));
      await start();
    });
    afterEach(async () => {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it('leaves a table from a newer server where it is, even as the others are forgotten', async () => {
      const file = join(dir, 'nertz.db');
      const db = new DatabaseSync(file);
      const kept = JSON.stringify({ v: KEPT + 1, code: 'NEXT', more: [1, 2] });
      db.prepare('insert into room values (?, ?)').run('NEXT', kept);
      db.prepare('insert into room values (?, ?)').run('PAST', '{"v":1}');
      db.close();
      const said = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await restarted();
        expect(said).toHaveBeenCalledWith('1 table from a newer server left alone');
      } finally {
        said.mockRestore();
      }
      expect(server.rooms.size).toBe(0);
      server.sweep(Date.now() + 11 * 60_000);
      server.update();
      expect(rows(file, 'room')).toEqual([{ code: 'NEXT', kept }]);
    });

    it('says when it stops keeping tables without cutting off a game', async () => {
      const a = await Client.open(server.port, null, 'Ann');
      const b = await Client.open(server.port, a.code, 'Bob');
      await startOver(server.rooms.get(a.code)!, a, [a, b]);
      const health = () => fetch(`http://127.0.0.1:${server.port}/healthz`);
      expect(await (await health()).json()).toMatchObject({ ok: true, database: 'open', games: 1 });
      const db = new DatabaseSync(join(dir, 'nertz.db'));
      db.exec("create trigger full before insert on room begin select raise(abort, 'full'); end");
      db.close();
      const said = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        server.keep();
        const res = await health();
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ ok: false, database: 'lost', games: 1, rooms: 1 });
        await a.did({ k: 'draw' });
      } finally {
        said.mockRestore();
        await a.close();
        await b.close();
      }
    });

    it('stopped for an update, the server pauses every round, tells every window why as it closes it, and keeps the tables; the next one has them back, and a window sits back down by its token', async () => {
      const a = await Client.open(server.port, null, 'Ann');
      const b = await Client.open(server.port, a.code, 'Bob');
      const code = a.code;
      await startOver(server.rooms.get(code)!, a, [a, b]);
      const hands = server.rooms.get(code)!.game!.players;
      await b.did({ k: 'end', on: true }); // (said by one of two: it must not end the round as the other's window goes, nor as Bob's comes back first)
      server.update();
      await vi.waitFor(() => expect([a.closeCode, b.closeCode]).toEqual([CLOSE_UPDATE, CLOSE_UPDATE]));
      expect(a.last.room.paused).toEqual({ by: 'update', done: false }); // (the update under way: not yet `done`)
      expect(b.last.room.paused).toEqual({ by: 'update', done: false });

      await restarted();
      const room = server.rooms.get(code)!;
      expect(room.game!.players).toEqual(hands);
      const back = await Client.open(server.port, code, 'Bob', b.token, false);
      await vi.waitFor(() => expect(back.states.length).toBeGreaterThan(0));
      expect(back.last.room).toMatchObject({ me: b.last.room.me, seat: b.seat, phase: 'playing', paused: { by: 'update', done: true } }); // (back: the update over)
      back.send({ t: 'pause', on: false });
      await vi.waitFor(() => expect(back.last.room.paused).toBeNull(), { timeout: START_MS + 2000 }); // (once it has counted back in)
      await back.did({ k: 'draw' });
      expect(room.game!.players).not.toEqual(hands);
      await back.close();
    });

    it('whoever is in voice as it stops has their place in what is kept, also if that is kept once more before it is gone; one that just dies has none', async () => {
      const a = await Client.open(server.port, null, 'Ann');
      const b = await Client.open(server.port, a.code, 'Bob');
      const room = server.rooms.get(a.code)!;
      await startOver(room, a, [a, b]);
      b.send({ t: 'voice', on: true, muted: true });
      await vi.waitFor(() => expect(room.kept(true).social.places).toHaveLength(1));
      const places = () => (JSON.parse(rows(join(dir, 'nertz.db'), 'room')[0]!.kept as string) as Kept).social.places?.map(({ id, muted }) => ({ id, muted }));
      server.keep();
      expect(places()).toBeUndefined();
      server.update();
      expect(places()).toEqual([{ id: b.last.room.me, muted: true }]);
      await vi.waitFor(() => expect(room.connected).toBe(0));
      server.keep();
      expect(places()).toEqual([{ id: b.last.room.me, muted: true }]);
    });

    it('and at a table nothing else has changed at since it was last kept', async () => {
      const a = await Client.open(server.port, null, 'Ann');
      const room = server.rooms.get(a.code)!;
      server.keep();
      a.send({ t: 'voice', on: true, muted: false });
      await vi.waitFor(() => expect(room.kept(true).social.places).toHaveLength(1));
      server.update();
      await vi.waitFor(() => expect(a.closeCode).toBe(CLOSE_UPDATE));
      await restarted();
      expect(server.rooms.get(a.code)!.kept(true).social.places).toMatchObject([{ id: a.last.room.me, muted: false }]);
    });

    it('the host changing just the chat switches still changes what is kept', async () => {
      const a = await Client.open(server.port, null, 'Ann');
      const b = await Client.open(server.port, a.code, 'Bo');
      const room = server.rooms.get(a.code)!;
      await startOver(room, a, [a, b]);
      server.keep();
      a.send({ t: 'social', watchText: false });
      await vi.waitFor(() => expect(room.social.watchText).toBe(false));
      server.keep();
      await restarted();
      expect(server.rooms.get(a.code)?.social.watchText).toBe(false);
    });

    it('a lobby made private stays private if the server dies before the next keep', async () => {
      const a = await Client.open(server.port, null, 'Ann');
      server.update();
      await vi.waitFor(() => expect(a.closeCode).toBe(CLOSE_UPDATE));
      await restarted();
      const back = await Client.open(server.port, a.code, 'Ann', a.token);
      back.send({ t: 'unlisted', on: true });
      await vi.waitFor(() => expect(back.last.room.unlisted).toBe(true));
      await restarted();
      expect(server.rooms.get(a.code)?.unlisted).toBe(true);
    });

    it('a changed lobby is kept too, until it is forgotten', async () => {
      const a = await Client.open(server.port, null, 'Ann');
      server.keep();
      expect(keptCodes()).toEqual([a.code]);
      a.send({ t: 'addBot', level: 'slow' });
      await vi.waitFor(() => expect(a.last.room.players).toHaveLength(2));
      server.keep();
      await restarted();
      expect(server.rooms.get(a.code)?.kept().players).toHaveLength(2);
      server.sweep(Date.now() + 11 * 60_000);
      expect(keptCodes()).toEqual([]);
    });

    it('a round nobody played leaves a sheet and a new host, and goes on no record', async () => {
      const a = await Client.open(server.port, null, 'Ann');
      const b = await Client.open(server.port, a.code, 'Bob');
      const room = server.rooms.get(a.code)!;
      await startOver(room, a, [a, b]);
      await b.did({ k: 'end', on: true });
      a.send({ t: 'leave' }); // Bob's vote ends it
      await vi.waitFor(() => expect(room.phase).toBe('results'));
      await restarted();
      const back = server.rooms.get(a.code)!;
      expect(back.kept()).toMatchObject({ host: b.last.room.me, players: [{ name: 'Bob' }], rounds: [{ scores: [] }] });
      expect(rows(join(dir, 'nertz.db'), 'round')).toHaveLength(0);
    });

    it('a failed table write cannot cost a round its record or give it a second one after a crash', async () => {
      const a = await Client.open(server.port, null, 'Ann');
      const b = await Client.open(server.port, a.code, 'Bob');
      const room = server.rooms.get(a.code)!;
      await startOver(room, a, [a, b]);
      await a.did({ k: 'draw' });
      server.keep();
      const records = () => rows(join(dir, 'nertz.db'), 'round');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        vi.spyOn(room, 'kept').mockImplementationOnce(() => {
          throw new Error('cannot save table');
        });
        await a.did({ k: 'end', on: true });
        await b.did({ k: 'end', on: true });
        expect(errors).toHaveBeenCalledOnce();
        expect(records()).toHaveLength(1);
      } finally {
        errors.mockRestore();
      }
      await restarted();
      const back = server.rooms.get(a.code)!;
      expect(back.phase).toBe('playing');
      const ann = await Client.open(server.port, a.code, 'Ann', a.token);
      await ann.did({ k: 'end', on: true });
      expect(back.phase).toBe('results');
      expect(records()).toHaveLength(1);
    });

    it('a crash just after scoring brings the sheet back once, and during play brings back the last keep', async () => {
      const a = await Client.open(server.port, null, 'Ann');
      const b = await Client.open(server.port, a.code, 'Bob');
      const code = a.code;
      const room = server.rooms.get(code)!;
      await startOver(room, a, [a, b]);
      server.keep();
      expect(keptCodes()).toEqual([code]);
      await a.did({ k: 'draw' });
      await a.did({ k: 'end', on: true });
      await b.did({ k: 'end', on: true });
      await vi.waitFor(() => expect(room.phase).toBe('results'));
      const write = vi.spyOn(room, 'kept');
      server.keep();
      expect(write).not.toHaveBeenCalled(); // the sheet was already kept at this revision
      await restarted();
      const back = server.rooms.get(code)!;
      expect(back).toMatchObject({ phase: 'results', rounds: wire(room.rounds) });
      expect(rows(join(dir, 'nertz.db'), 'round')).toHaveLength(1);
      const ann = await Client.open(server.port, code, 'Ann', a.token);
      const bob = await Client.open(server.port, code, 'Bob', b.token);
      await startOver(back, ann, [ann, bob]);
      server.keep();
      await ann.drop();
      await bob.drop();
      await restarted(); // (it was told nothing: what it has is what was last kept)
      expect(server.rooms.get(code)).toMatchObject({ phase: 'playing', round: 2 });
      expect(keptCodes()).toEqual([code]);
      server.sweep(Date.now() + 11 * 60_000); // nobody came back to it
      expect(server.rooms.has(code)).toBe(false);
      expect(keptCodes()).toEqual([]);
    });
  });
});

describe('one connection may change a table only so often (SMI-602)', () => {
  afterEach(() => vi.useRealTimers());

  it('drops most of 60 `stuck` toggles in a second, sends the sender its table, and keeps the socket', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    const [me, other] = [conns[0]!, conns[1]!];
    startRound(room, me);
    room.flush();
    const [seen, mine] = [other.states.length, me.states.length];
    for (let i = 0; i < 60; i++) {
      expect(send(room, me, { t: 'intent', seq: i + 1, intent: { k: 'stuck', on: i % 2 === 0 } })).toBe(true);
      room.flush();
      vi.advanceTimersByTime(1000 / 60);
    }
    const taken = other.states.length - seen;
    expect(taken).toBeGreaterThan(30); // the burst, and what filled again
    expect(taken).toBeLessThanOrEqual(30 + 15 + 1);
    expect(me.states.length - mine).toBe(60); // every message heard back, taken or not
    expect(me.states.slice(mine).map((s) => s.ack)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1)); // and answered, so the window lets go of those dropped
    expect(me.closed).toBe(false);
  });

  it('refuses nothing in ordinary play at a full table, or when the whole table joins voice at once', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(6);
    startRound(room, conns[0]!);
    room.flush();
    const seen = conns[1]!.states.length;
    for (let i = 0; i < 25; i++) {
      for (const c of conns) send(room, c, { t: 'intent', seq: i + 1, intent: { k: 'stuck', on: i % 2 === 0 } });
      room.flush();
      vi.advanceTimersByTime(200); // five a second each, quicker than a hand
    }
    expect(conns[1]!.states.length - seen).toBe(25);
    for (const c of conns) send(room, c, { t: 'voice', on: true, muted: false });
    for (const [n, c] of conns.entries()) for (let to = 0; to < 6; to++) for (let k = 0; k < 3; k++) if (to !== n) send(room, c, { t: 'signal', to, data: '.x' });
    expect(conns[1]!.of('signal')).toHaveLength(5 * 3);
    expect(conns[1]!.social.inVoice).toHaveLength(6);
  });
});
