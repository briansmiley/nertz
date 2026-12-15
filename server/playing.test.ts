// How someone plays, measured (server/playing.ts): of logs written by hand, on tables built by hand; and of a round of
// bots simulated.
import { describe, expect, it } from 'vitest';
import { round as simulated } from '../scripts/botsim';
import { STOCK_CARD_MS } from '../shared/protocol';
import { card, hold, move, pile, slot, table, work, type Hand } from '../shared/testkit';
import type { GameState } from '../shared/types';
import { botAt, botLike, BOTS, MOVE_KINDS } from './bot';
import { noticed, pooled, summary } from './notice';
import { profiling, type Profile } from './playing';
import type { Entry } from './roundlog';

const id = (owner: number, face: string) => card(face, owner).id;
/** Work piles with nowhere to go and nothing to take. */
const DEAD = [['S13'], ['C13'], ['H13'], ['D13']];
/** A hand with nothing to do but draw: nines come up, and nothing takes them. */
const IDLE: Hand = { nertz: ['C2'], work: DEAD, stock: ['S9', 'S8', 'S7', 'C9', 'C8', 'C7'] };
const NONE = { n: 0, p50: null, p90: null };
const one = (ms: number) => ({ n: 1, p50: ms, p90: ms });

/** How `seat` played the round that opened as `dealt` and went as `events` say. */
function profile(dealt: GameState, events: Entry[], seat = 0): Profile {
  const hands = profiling();
  hands.saw({ dealt, events }, [seat]);
  return hands.profile();
}

describe('a profile', () => {
  it('times following a run, and the hand that carried the card, as their window had it: the lag told is taken off', () => {
    // The 2 of hearts goes out, someone else's; they have the 3 on their nertz pile, and the 4 under it.
    const dealt = table([{ nertz: ['H4', 'H3'], work: DEAD }, { nertz: ['H2'], work: DEAD }], { slots: [pile('H1', 1)] });
    const events = (lag: number): Entry[] => [
      [0, 0, { k: 'lag', ms: lag }],
      [4000, 1, move(id(1, 'H2'), slot(0))],
      [4600, 0, hold(id(0, 'H3'))],
      [4850, 1, { k: 'lag', ms: lag }], // (seen by nobody: their clock goes on as it was)
      [4900, 0, move(id(0, 'H3'), slot(0))],
      [5500, 0, move(id(0, 'H4'), slot(0))],
    ];
    const plain = profile(dealt, events(0));
    // The 3 had lain there four seconds: it was waiting for the 2. Taken up 600 ms after; the 4 followed 600 ms after the 3.
    expect(plain.follow).toEqual({ ready: one(600), unready: NONE, then: one(600) });
    expect(plain.carry.nertz).toEqual({ middle: one(300), work: NONE });
    expect(plain.held).toEqual({ taken: 1, back: 0 });
    expect(plain.middle).toEqual({ tried: 2, refused: 0, won: 0, lost: 0 });
    // A round trip of 200 ms: they saw the 2 land 100 ms after the server did, and took the 3 up 100 ms before it heard.
    const lagged = profile(dealt, events(200));
    expect(lagged.follow).toEqual({ ready: one(400), unready: NONE, then: one(600) });
    expect(lagged.carry.nertz.middle).toEqual(one(300));
    // Whoever played the 2 followed nothing.
    expect(profile(dealt, events(0), 1).follow).toEqual({ ready: NONE, unready: NONE, then: NONE });
  });

  it('a card that had not lain there long was not waiting for it', () => {
    const dealt = table([{ nertz: ['H3'], work: DEAD }, { nertz: ['H2'], work: DEAD }], { slots: [pile('H1', 1)] });
    const p = profile(dealt, [
      [1000, 1, move(id(1, 'H2'), slot(0))],
      [2500, 0, move(id(0, 'H3'), slot(0))],
    ]);
    expect(p.follow).toEqual({ ready: NONE, unready: one(1500), then: NONE });
    expect(p.carry.nertz.middle).toEqual(NONE); // (no card taken up first: no carrying to time)
  });

  it('a card turned up by a draw has lain there since its group came down, not since the draw', () => {
    // The draw turns up the 3 of hearts at 1000 + 3 × 170 ms; the 2 goes out 3200 ms after the draw, 2690 after it landed.
    const dealt = table([{ nertz: ['C2'], work: DEAD, stock: ['H3', 'S9', 'S8'] }, { nertz: ['H2'], work: DEAD }], { slots: [pile('H1', 1)] });
    const p = profile(dealt, [
      [1000, 0, { k: 'draw' }],
      [4200, 1, move(id(1, 'H2'), slot(0))],
      [4700, 0, move(id(0, 'H3'), slot(0))],
    ]);
    expect(p.follow).toEqual({ ready: NONE, unready: one(500), then: NONE });
  });

  it('counts a move refused, the race the server judged, and a card put back', () => {
    const hand: Hand = { nertz: ['H2'], work: DEAD };
    const dealt = table([hand, hand], { slots: [pile('H1', 1)] });
    const events: Entry[] = [
      [500, 0, hold(id(0, 'H2'))],
      [1500, 1, move(id(1, 'H2'), slot(0))],
      [1600, 0, move(id(0, 'H2'), slot(0)), 'someone got there first'],
      [1600, 0, { k: 'judged', card: id(0, 'H2'), took: [id(1, 'H1')], at: 0, snipe: { by: 1, card: id(1, 'H2') } }],
      [2000, 0, hold(id(0, 'H2'))],
      [2400, 0, { k: 'release' }],
    ];
    const loser = profile(dealt, events);
    expect(loser.middle).toEqual({ tried: 1, refused: 1, won: 0, lost: 1 });
    expect(loser.held).toEqual({ taken: 2, back: 1 });
    expect(loser.carry.nertz.middle).toEqual(NONE);
    expect(profile(dealt, events, 1).middle).toEqual({ tried: 1, refused: 0, won: 1, lost: 0 });
  });

  it('times drawing from when a group is down: to the next draw with nothing to play, and to the play its card had', () => {
    const bare = profile(table([IDLE, IDLE]), [
      [1000, 0, { k: 'draw' }],
      [3000, 0, { k: 'draw' }],
      [3500, 0, { k: 'stuck', on: true }],
    ]);
    expect(bare.draws).toEqual({ bare: one(2000 - 3 * STOCK_CARD_MS), play: NONE });
    expect(bare.stuck).toEqual(one(3500));
    // Two at the table, nothing in the middle, one card on the nertz pile: where its pace is counted.
    expect(bare.full).toEqual({ low: { gap: one(2000), draws: 2, past: 0 }, mid: { gap: NONE, draws: 0, past: 0 }, high: { gap: NONE, draws: 0, past: 0 } });
    expect(bare.seats).toEqual({ 2: { gap: one(2000), draws: 2, past: 0 } });
    expect(bare.nertz).toEqual({ high: { gap: NONE, draws: 0, past: 0 }, low: { gap: one(2000), draws: 2, past: 0 } });
    expect(bare.notice.idle).toEqual(one(2000));

    // The draw turns up the 5 of clubs, which goes on the 6 of hearts.
    const play = profile(table([{ nertz: ['C2'], work: [['H6'], ...DEAD.slice(1)], waste: ['S5'], stock: ['C5', 'C9', 'C10'] }, IDLE]), [
      [900, 0, { k: 'draw' }],
      [4000, 0, move(id(0, 'C5'), work(0))],
    ]);
    expect(play.draws).toEqual({ bare: NONE, play: one(4000 - (900 + 3 * STOCK_CARD_MS)) });
  });

  it('counts a draw made past a card that could go out, by how full the middle was: the share of its slots holding a pile', () => {
    // Three of the eight slots hold a pile, the Ace of clubs among them: the nertz pile's 2 could go out, and they draw.
    const p = profile(table([IDLE, IDLE], { slots: [pile('C1', 1), pile('H1', 1), pile('S1', 1)] }), [
      [1000, 0, { k: 'draw' }],
      [3000, 0, { k: 'draw' }],
    ]);
    expect(p.full.mid).toEqual({ gap: one(2000), draws: 2, past: 2 });
    expect(p.full.low).toEqual({ gap: NONE, draws: 0, past: 0 });
    expect(p.draws.bare).toEqual(NONE); // (there was something to play)
  });

  it('takes in nothing of a log that no longer plays back', () => {
    const hands = profiling();
    expect(() => hands.saw({ dealt: table([IDLE, IDLE]), events: [[1000, 0, move(id(0, 'C2'), work(0))]] }, [0])).toThrow();
    expect(hands.profile().hands).toBe(0);
  });

  it('of bots simulated: how their moves are noticed is the one measure of it, and a bot can be given the profile to play from', () => {
    const { log } = simulated(['fast', 'fast'], 7);
    const hands = profiling();
    hands.saw(log, [0, 1]);
    const p = hands.profile();
    expect(p.hands).toBe(2);
    expect(p.notice).toEqual(summary(pooled([...noticed(log).values()])));
    expect(p.held.taken).toBe(0); // (a bot's moves have no taking up)

    const bot = botLike(p);
    // Read off fast bots, it pauses about as a fast bot does.
    expect(bot.delayMs).toBeGreaterThan(0.8 * BOTS.fast.delayMs);
    expect(bot.delayMs).toBeLessThan(1.25 * BOTS.fast.delayMs);
    expect(bot.busyFull).toBeGreaterThanOrEqual(1);
    expect(bot.observance).toBeGreaterThan(0);
    expect(bot.observance).toBeLessThan(1);
    expect(bot.release).toBeGreaterThan(0);
    expect(bot.release).toBeLessThan(1);
    for (const kind of MOVE_KINDS) expect(Number.isFinite(bot.focus[kind])).toBe(true);
    const played = simulated([bot, bot], 7);
    expect(played.timeout).toBe(false);
    expect(played.log.events.length).toBeGreaterThan(0);
  });

  it('a bot read off a profile notices each kind of move as often as they did, at the size of table they played at', () => {
    const hands = profiling();
    for (const seed of [1, 2, 3]) hands.saw(simulated(['fast', 'fast', 'fast', 'fast'], seed).log, [0, 1, 2, 3]);
    const p = hands.profile();
    const bot = botLike(p);
    const { observance } = botAt(bot, 4);
    for (const kind of MOVE_KINDS) {
      const { made, after, drew } = p.notice.moves[kind];
      const looked = made.n + after.n + drew.n;
      if (looked > 0) expect(observance ** bot.focus[kind]).toBeCloseTo(Math.min(0.99, Math.max(0.01, made.n / looked)));
    }
  });
});
