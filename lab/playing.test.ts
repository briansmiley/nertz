// How someone plays, measured (lab/playing.ts): of logs written by hand, on tables built by hand; and of a round of
// bots simulated.
import { describe, expect, it } from 'vitest';
import { round as simulated } from '../server/simulate';
import { STOCK_CARD_MS } from '../shared/protocol';
import { card, hold, move, pile, slot, table, work, type Hand } from '../shared/testkit';
import type { GameState } from '../shared/types';
import { botAt, botOf, BOTS, BUSY_FULL, MOVE_KINDS } from '../server/bot';
import { noticed, pooled, summary } from './notice';
import { botLike, ENOUGH, profiling, type Profile } from './playing';
import type { Entry } from '../server/roundlog';

const id = (owner: number, face: string) => card(face, owner).id;
/** Work piles with nowhere to go and nothing to take. */
const DEAD = [['S13'], ['C13'], ['H13'], ['D13']];
/** A hand with nothing to do but draw: nines come up, and nothing takes them. */
const IDLE: Hand = { nertz: ['C2'], work: DEAD, stock: ['S9', 'S8', 'S7', 'C9', 'C8', 'C7'] };
const NONE = { n: 0, p50: null, p90: null };
const one = (ms: number) => ({ n: 1, p50: ms, p90: ms });
/** A pace with nothing in it, and all of a table's with nothing in them. */
const STILL = { gap: NONE, pause: NONE, draws: 0, past: 0 };
const UNSEEN = { others: { ready: NONE, unready: NONE }, own: { ready: NONE, unready: NONE } };
/** A draw's coming down: a step for each card of its group. */
const FLIGHT = 3 * STOCK_CARD_MS;
/** The log as #436 writes it: a move that was taken has null for why it was refused, and where its card was after it. */
const told = (events: Entry[]): Entry[] => events.map((e) => (e[2].k === 'move' && e.length === 3 ? ([...e, null, { k: 'nertz' }] as unknown as Entry) : e));
/** `n` draws by `seat`, `every` ms apart. */
const drawing = (seat: number, n: number, every: number): Entry[] => Array.from({ length: n }, (_, i): Entry => [(i + 1) * every, seat, { k: 'draw' }]);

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
    // The 3 had lain there four seconds: it was waiting for the 2. Taken up 600 ms after, and played 900 ms after: it is
    // the play that follows. The 4 followed 600 ms after the 3, which had covered it till then: it was not waiting.
    expect(plain.follow).toEqual({ others: { ready: one(900), unready: NONE }, own: { ready: NONE, unready: one(600) } });
    expect(plain.carry.nertz).toEqual({ middle: one(300), work: NONE });
    expect(plain.held).toEqual({ taken: 1, back: 0 });
    expect(plain.middle).toEqual({ tried: 2, refused: 0, won: 0, lost: 0 });
    // A round trip of 200 ms: they saw the 2 land 100 ms after the server did, and took the 3 up 100 ms before it heard.
    const lagged = profile(dealt, events(200));
    expect(lagged.follow).toEqual({ others: { ready: one(700), unready: NONE }, own: { ready: NONE, unready: one(600) } });
    expect(lagged.carry.nertz.middle).toEqual(one(300));
    // Whoever played the 2 followed nothing.
    expect(profile(dealt, events(0), 1).follow).toEqual(UNSEEN);
    // A move that was taken reads the same with null for why it was refused (as the logs will have it) as with nothing.
    expect(profile(dealt, told(events(200)))).toEqual(lagged);
    expect(told(events(200))[4]).toHaveLength(5);
  });

  it('a card of their own that had lain on top was waiting for the one they played before it', () => {
    // The 3 of hearts on the nertz pile, the 4 on the waste all along: their own 3 goes out, and the 4 after it.
    const dealt = table([{ nertz: ['H3'], work: DEAD, waste: ['H4'] }, IDLE], { slots: [pile('H2', 1)] });
    const p = profile(dealt, [
      [3500, 0, move(id(0, 'H3'), slot(0))],
      [4300, 0, move(id(0, 'H4'), slot(0))],
    ]);
    expect(p.follow).toEqual({ ...UNSEEN, own: { ready: one(800), unready: NONE } });
  });

  it("times a hand's own doings on its own clock: someone else's move, seen after, does not put them forward", () => {
    // A round trip of 200 ms. They take the 5 up at 900 on their window and put it down at 1400: between the two the
    // server hears someone else's move, at 1450, which their window shows them only at 1550.
    const dealt = table([{ nertz: ['S5'], work: [['H6'], ...DEAD.slice(1)] }, { nertz: ['H2'], work: DEAD }], { slots: [pile('H1', 1)] });
    const p = profile(dealt, [
      [0, 0, { k: 'lag', ms: 200 }],
      [1000, 0, hold(id(0, 'S5'))],
      [1450, 1, move(id(1, 'H2'), slot(0))],
      [1500, 0, move(id(0, 'S5'), work(0))],
    ]);
    expect(p.carry.nertz.work).toEqual(one(500));
  });

  it('a card that had not lain there long was not waiting for it', () => {
    const dealt = table([{ nertz: ['H3'], work: DEAD }, { nertz: ['H2'], work: DEAD }], { slots: [pile('H1', 1)] });
    const p = profile(dealt, [
      [1000, 1, move(id(1, 'H2'), slot(0))],
      [2500, 0, move(id(0, 'H3'), slot(0))],
    ]);
    expect(p.follow).toEqual({ ...UNSEEN, others: { ready: NONE, unready: one(1500) } });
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
    expect(p.follow).toEqual({ ...UNSEEN, others: { ready: NONE, unready: one(500) } });
  });

  it('counts a move refused, the race the server judged, and a card put back', () => {
    const hand: Hand = { nertz: ['H2'], work: DEAD };
    const dealt = table([hand, hand], { slots: [pile('H1', 1)] });
    const events: Entry[] = [
      [500, 0, hold(id(0, 'H2'))],
      [1500, 1, move(id(1, 'H2'), slot(0))],
      [1600, 0, move(id(0, 'H2'), slot(0)), 'someone got there first'],
      [1600, 0, { k: 'judged', held: id(0, 'H2'), took: [id(1, 'H1')], at: 0, snipe: { by: 1, sniperCard: id(1, 'H2') } }],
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
    expect(bare.draws).toEqual({ bare: one(2000 - FLIGHT), play: NONE });
    expect(bare.stuck).toEqual(one(3500));
    // Two at the table, nothing in the middle, one card on the nertz pile: where its pace is counted. The time between
    // the two draws, and the pause in it: the first one's group was coming down for the rest.
    const paced = { gap: one(2000), pause: one(2000 - FLIGHT), draws: 2, past: 0 };
    expect(bare.seats).toEqual({ 2: { ...paced, full: { low: paced, mid: STILL, high: STILL } } });
    expect(bare.nertz).toEqual({ high: STILL, low: paced });
    expect(bare.notice.idle).toEqual(one(2000));
    // (One pause is nothing to measure a fuller middle against.)
    expect(bare.full).toEqual({ low: NONE, mid: NONE, high: NONE });

    // The draw turns up the 5 of clubs, which goes on the 6 of hearts.
    const play = profile(table([{ nertz: ['C2'], work: [['H6'], ...DEAD.slice(1)], waste: ['S5'], stock: ['C5', 'C9', 'C10'] }, IDLE]), [
      [900, 0, { k: 'draw' }],
      [4000, 0, move(id(0, 'C5'), work(0))],
    ]);
    expect(play.draws).toEqual({ bare: NONE, play: one(4000 - (900 + FLIGHT)) });
  });

  it('a group is down when their window had it down, for how its card was noticed as for how long they paused on it', () => {
    // As above, at a round trip of 200 ms: they drew at 800 on their window, and played the 5 at 3900. The server has
    // the group down at 900 + its flight, their window 100 ms sooner; someone else's draw comes between the two.
    const dealt = table([{ nertz: ['C2'], work: [['H6'], ...DEAD.slice(1)], waste: ['S5'], stock: ['C5', 'C9', 'C10'] }, IDLE]);
    const p = profile(dealt, [
      [0, 0, { k: 'lag', ms: 200 }],
      [900, 0, { k: 'draw' }],
      [900 + FLIGHT - 150, 1, { k: 'draw' }],
      [4000, 0, move(id(0, 'C5'), work(0))],
    ]);
    const paused = 3900 - (800 + FLIGHT);
    expect(p.draws.play).toEqual(one(paused));
    // The 5 of spades was drawn past, and the 5 of clubs played from when it came down: two moves, each there once.
    expect(p.notice.moves['waste-work']).toMatchObject({ seen: 2, made: one(paused), drew: one(800), gone: NONE });
  });

  it('a draw is told by what there was to play as its group came down, whatever became of the play after', () => {
    // The draw turns up the 2 of hearts, which goes on the Ace: someone else's 2 takes the place, and they draw again.
    const dealt = table([{ nertz: ['C2'], work: DEAD, stock: ['S9', 'S8', 'S7', 'H2', 'C8', 'C7'] }, { nertz: ['H2'], work: DEAD }], { slots: [pile('H1', 1)] });
    const p = profile(dealt, [
      [1000, 0, { k: 'draw' }],
      [2000, 1, move(id(1, 'H2'), slot(0))],
      [3000, 0, { k: 'draw' }],
    ]);
    expect(p.draws).toEqual({ bare: NONE, play: one(3000 - (1000 + FLIGHT)) });
  });

  it('a draw called off is no pause on its card, though the group was down on the server by then', () => {
    // They take the 5 of spades from under the group, on a window that still had it in flight: the draw is undone.
    const dealt = table([{ nertz: ['C2'], work: [['H6'], ...DEAD.slice(1)], waste: ['S5'], stock: ['C5', 'C9', 'C10'] }, IDLE]);
    const p = profile(dealt, [
      [1000, 0, { k: 'draw' }],
      [1000 + FLIGHT + 90, 0, { k: 'hold', cardId: id(0, 'S5'), callsOff: 1000 }],
      [1900, 0, move(id(0, 'S5'), work(0))],
    ]);
    expect(p.draws).toEqual({ bare: NONE, play: NONE });
    expect(p.carry.waste.work).toEqual(one(1900 - (1000 + FLIGHT + 90)));
  });

  it('counts a draw made past a card that could go out, by how full the middle was: the share of its slots holding a pile', () => {
    // Three of the eight slots hold a pile, the Ace of clubs among them: the nertz pile's 2 could go out, and they draw.
    const p = profile(table([IDLE, IDLE], { slots: [pile('C1', 1), pile('H1', 1), pile('S1', 1)] }), [
      [1000, 0, { k: 'draw' }],
      [3000, 0, { k: 'draw' }],
    ]);
    expect(p.seats[2]!.full.mid).toEqual({ gap: one(2000), pause: one(2000 - FLIGHT), draws: 2, past: 2 });
    expect(p.seats[2]!.full.low).toEqual(STILL);
    expect(p.draws.bare).toEqual(NONE); // (there was something to play)
  });

  it('a fuller middle is measured against their own pace at that size of table: a size that slows them does not read as the middle doing it', () => {
    // At tables of two they draw every second, the middle empty. At tables of three, every three seconds, with the
    // middle empty and with it three quarters full alike: it is the table that slows them, not the middle.
    const full = ['D1', 'H1', 'S1'].flatMap((ace) => [0, 1, 2].map((owner) => pile(ace, owner)));
    const hands = profiling();
    hands.saw({ dealt: table([IDLE, IDLE]), events: drawing(0, 40, 1000) }, [0]);
    hands.saw({ dealt: table([IDLE, IDLE, IDLE]), events: drawing(0, 30, 3000) }, [0]);
    hands.saw({ dealt: table([IDLE, IDLE, IDLE], { slots: full }), events: drawing(0, 30, 3000) }, [0]);
    const p = hands.profile();
    // (All together, their times with the middle full are three times those with it empty.)
    expect(p.seats[2]!.full.low.gap.p50).toBe(1000);
    expect(p.seats[3]!.full).toMatchObject({ low: { gap: { n: 29, p50: 3000 } }, high: { gap: { n: 29, p50: 3000 } } });
    expect(p.full.low).toMatchObject({ n: 39 + 29, p50: 1 });
    expect(p.full.high).toMatchObject({ n: 29, p50: 1 });
    const bot = botLike(p);
    expect(bot.busyFull).toBe(1);
    // Its pause is theirs at a table of two, less each draw's coming down: a table of three is brought back to it by `CROWD`.
    expect(bot.delayMs).toBeGreaterThan(1000 - FLIGHT);
    expect(bot.delayMs).toBeLessThan((3000 - FLIGHT) / 1.05);
  });

  it('takes in nothing of a log that no longer plays back', () => {
    const hands = profiling();
    expect(() => hands.saw({ dealt: table([IDLE, IDLE]), events: [[1000, 0, move(id(0, 'C2'), work(0))]] }, [0])).toThrow();
    expect(hands.profile().hands).toBe(0);
  });

  /** Three rounds of four bots of a level, every hand. */
  const read = (level: 'slow' | 'fast') => {
    let p: Profile | undefined;
    return (): Profile => {
      if (p) return p;
      const hands = profiling();
      for (const seed of [1, 2, 3]) hands.saw(simulated([level, level, level, level], seed).log, [0, 1, 2, 3]);
      return (p = hands.profile());
    };
  };
  const [slow, fast] = [read('slow'), read('fast')];

  it('of bots simulated: how their moves are noticed is the one measure of it, and their pace is counted as it counts it', () => {
    const { log } = simulated(['fast', 'fast'], 7);
    const hands = profiling();
    hands.saw(log, [0, 1]);
    const p = hands.profile();
    expect(p.hands).toBe(2);
    expect(p.notice).toEqual(summary(pooled([...noticed(log).values()])));
    expect(p.seats[2]!.gap).toEqual(p.notice.gap);
    expect(p.held.taken).toBe(0); // (a bot's moves have no taking up)
  });

  it(
    "a bot read off a level's own bots is about that level: its pause within a tenth, a full middle's slowing within 0.15, its noticing no higher and at most 0.2 lower",
    () => {
      const p = fast();
      const bot = botLike(p);
      expect(Math.abs(bot.delayMs / BOTS.fast.delayMs - 1)).toBeLessThan(0.1);
      expect(Math.abs(bot.busyFull - BUSY_FULL)).toBeLessThan(0.15);
      // (Read off, noticing comes out low: a move made after a likelier one was not overlooked, and reads as if it were.)
      expect(bot.observance).toBeLessThanOrEqual(BOTS.fast.observance);
      expect(bot.observance).toBeGreaterThan(BOTS.fast.observance - 0.2);
      // Coming to see a move overlooked reads high off a hand that overlooks little: up to 0.2 over, and no more than a bot may.
      expect(bot.release).toBeGreaterThanOrEqual(BOTS.fast.release);
      expect(bot.release).toBeLessThanOrEqual(0.5);
      for (const kind of MOVE_KINDS) {
        expect(bot.focus[kind]).toBeGreaterThanOrEqual(0.25);
        expect(bot.focus[kind]).toBeLessThanOrEqual(4);
      }
      const played = simulated([bot, bot], 7);
      expect(played.timeout).toBe(false);
      expect(played.log.events.length).toBeGreaterThan(0);
    },
    30_000,
  );

  it(
    'a bot read off a profile notices each kind of move as often as they did, at the size of table they played at: a kind they had enough of, and within what a bot may be',
    () => {
      const p = fast();
      const bot = botLike(p);
      const { observance } = botAt(bot, 4);
      for (const kind of MOVE_KINDS) {
        const { made, after, drew } = p.notice.moves[kind];
        const looked = made.n + after.n + drew.n;
        expect(looked).toBeGreaterThanOrEqual(ENOUGH);
        if (bot.focus[kind] > 0.25 && bot.focus[kind] < 4) expect(observance ** bot.focus[kind]).toBeCloseTo(made.n / looked);
      }
      expect(MOVE_KINDS.some((kind) => bot.focus[kind] > 0.25 && bot.focus[kind] < 4)).toBe(true);
    },
    30_000,
  );

  it(
    "a bot read off a level's bots comes to see a move it overlooked about as that level does: a slow level's within 0.1, and less readily than a fast one's",
    () => {
      const [off, quick] = [botLike(slow()), botLike(fast())];
      expect(Math.abs(off.release - BOTS.slow.release)).toBeLessThan(0.1);
      expect(off.release).toBeLessThan(quick.release);
      expect(Math.abs(off.delayMs / BOTS.slow.delayMs - 1)).toBeLessThan(0.1);
    },
    60_000,
  );

  it('a bot read off too little is a medium bot in whatever there was too little of', () => {
    // Two draws say nothing.
    const little = profile(table([IDLE, IDLE]), drawing(0, 2, 2000));
    expect(botLike(little)).toEqual(botOf('medium'));

    const p = fast();
    const spreadOf = (n: number, p50: number) => ({ n, p50, p90: p50 });
    // One long wait with the middle full does not make it a bot that the middle all but stops; and enough of them, slower
    // than any fit allows, make it one slowed as much as a bot may be, its pace with the middle empty still its own.
    const once = botLike({ ...p, full: { ...p.full, high: spreadOf(1, 4.7) } });
    expect(once.busyFull).toBe(BUSY_FULL);
    for (const share of [1.9, 4.7, 5, 60]) {
      const often = botLike({ ...p, full: { ...p.full, high: spreadOf(ENOUGH, share) } });
      expect(often.busyFull).toBeGreaterThan(BUSY_FULL);
      expect(often.busyFull).toBeLessThanOrEqual(3);
      expect(often.delayMs).toBeGreaterThan(0.6 * BOTS.fast.delayMs);
    }
    // Quicker with the middle full: not slowed, and not sped up either.
    expect(botLike({ ...p, full: { ...p.full, high: spreadOf(ENOUGH, 0.5) } }).busyFull).toBe(1);

    // One nertz card they could have put on a work pile and drew past: that kind is noticed as a level notices it.
    const blank = { made: NONE, after: NONE, gone: NONE, drew: NONE, elsewhere: NONE, back: { came: 0, chances: 0 } };
    const missed = botLike({ ...p, notice: { ...p.notice, moves: { ...p.notice.moves, 'nertz-work': { ...blank, seen: 1, drew: one(900) } } } });
    expect(missed.focus['nertz-work']).toBe(botOf('medium').focus['nertz-work']);
    // And with every such card missed, of enough: seldom, but no less than a bot may.
    const never = botLike({ ...p, notice: { ...p.notice, moves: { ...p.notice.moves, 'nertz-work': { ...blank, seen: ENOUGH, drew: spreadOf(ENOUGH, 900) } } } });
    expect(never.focus['nertz-work']).toBe(4);

    // Coming back to a move overlooked: one chance, taken, says nothing; of enough, it is the share taken over the share
    // of moves they notice, and never more than a bot may.
    const moves = (came: number, chances: number) => Object.fromEntries(MOVE_KINDS.map((kind, i) => [kind, { ...p.notice.moves[kind], back: i ? { came: 0, chances: 0 } : { came, chances } }])) as Profile['notice']['moves'];
    const back = (came: number, chances: number) => botLike({ ...p, notice: { ...p.notice, moves: moves(came, chances) } });
    expect(back(1, 1).release).toBe(BOTS.medium.release);
    const noticed = (kind: (typeof MOVE_KINDS)[number]) => p.notice.moves[kind].made.n + p.notice.moves[kind].after.n + p.notice.moves[kind].drew.n;
    const seen = MOVE_KINDS.reduce((n, kind) => n + p.notice.moves[kind].made.n, 0) / MOVE_KINDS.reduce((n, kind) => n + noticed(kind), 0);
    expect(back(ENOUGH / 5, ENOUGH).release).toBeCloseTo(0.2 / seen);
    expect(back(ENOUGH, ENOUGH).release).toBe(0.5);
    expect(back(0, ENOUGH).release).toBe(0.05);

    // No pause at all between their actions is still a pause for a bot.
    const quiet = { ...p.seats[4]!, full: { ...p.seats[4]!.full, low: { ...p.seats[4]!.full.low, pause: spreadOf(ENOUGH, 0) } } };
    expect(botLike({ ...p, seats: { 4: quiet } }).delayMs).toBe(250);
    // And with too little at an empty middle, their pause however full it was, taken as at a middle half full.
    const sparse = { ...p.seats[4]!, full: { ...p.seats[4]!.full, low: { ...p.seats[4]!.full.low, pause: spreadOf(ENOUGH - 1, 1) } } };
    const any = botLike({ ...p, seats: { 4: sparse } });
    expect(any.delayMs).toBeCloseTo(p.seats[4]!.pause.p50! / (1 + 2 * 0.05) / (1 + (any.busyFull - 1) / 2));
  });
});
