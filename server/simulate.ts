// A round of bots simulated, headless: straight on the engine, with no Room, each bot looking, acting and pausing as
// server/room.ts has it (`look`, `decide`, `wake`), a move taking its flight time out of the next pause. Seeded, so the
// same code gives the same round. The game never runs it: the server's tests play rounds with it (server/roundlog.test.ts,
// server/fill.test.ts), and so do the lab's tools (lab/botsim.ts, lab/noticesim.ts).
import { applyIntent, calledBy, deal, finishDeal, isLive, landed, landsAt, openPlay, startCountdown, viewFor, type Rng } from '../shared/engine';
import { FLIGHT_MS, FLIGHT_STEP_MS } from '../shared/flight';
import type { BotLevel, GameState, Intent } from '../shared/types';
import { botAt, botOf, chooseIntent, freshMemory, type BotMemory, type BotPlay } from './bot';
import { BOT_REACT_MS } from './room';
import { intentEntry, settled, type RoundLog, type Settled } from './roundlog';

/** A round still going after this long is called off (and counted). */
export const LIMIT_MS = 20 * 60_000;

/** mulberry32 (as shared/testkit.ts, which needs vitest). */
export function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Bot {
  play: BotPlay;
  memory: BotMemory;
  pending: { intent: Intent; memory: BotMemory } | null;
  /** When it next looks, in ms of play. */
  next: number;
}

/**
 * One round, a bot of each of `levels` (or one that plays as it is told: lab/playing.ts `botLike`) in seats 0, 1, …:
 * how long it went, who called Nertz, each seat's score, and its `log`, as a room would have written it
 * (server/roundlog.ts; lab/noticesim.ts measures the round from that). (One playing as it is told has no level for the
 * log to tell.)
 * `saw` is shown the table as play opens and after each thing a bot does, with the time.
 */
export function round(levels: readonly (BotLevel | BotPlay)[], seed: number, saw: (state: GameState, now: number) => void = () => {}) {
  const rng = seeded(seed);
  const seats = levels.map((_, i) => i);
  let state: GameState = openPlay(startCountdown(finishDeal(deal(seats, rng))));
  const bots: Bot[] = levels.map((level) => ({ play: typeof level === 'string' ? botOf(level) : level, memory: freshMemory(), pending: null, next: 0 }));
  const level = (b: Bot) => botAt(b.play, levels.length, state.slots.filter((pile) => pile !== null).length);
  for (const b of bots) b.next = level(b).delayMs * (0.5 + rng());
  const log: RoundLog = { engine: null, size: seats.length, seats: levels.map((bot, seat) => ({ seat, account: null, bot: typeof bot === 'string' ? bot : null })), dealt: state, events: [] };
  /** (As Room.settle, of a table of bots: all of them here, and none with a vote to end it.) */
  const how: Settled = { k: 'settled', jam: false, played: seats, here: seats, people: [] };
  saw(state, 0);

  const decide = (seat: number, now: number, spent: number) => {
    const b = bots[seat]!;
    const draw = state.players[seat]!.draw;
    if (draw && landsAt(draw) > now) {
      b.next = landsAt(draw); // it waits to see what its draw turns up
      return;
    }
    // (Only its look is ahead of the table's clock, by the flight of the card it just put down: the table is not.)
    const { observance, release, focus, delayMs, hand, pageMs, plans } = level(b);
    b.pending = chooseIntent(viewFor(landed(state, now), seat), seat, b.memory, rng, observance, release, focus, plans);
    if (b.pending) b.memory = { ...b.memory, blind: b.pending.memory.blind }; // (as Room.choose)
    const k = b.pending?.intent.k;
    const react = Math.min(BOT_REACT_MS, delayMs) * (0.75 + 0.5 * rng());
    const reflex = k === 'clear' ? react + FLIGHT_MS.centre * hand : k === 'nertz' ? react : null;
    const jitter = reflex === null ? 0.5 + rng() : 0; // (drawn only when it is used, as before there was a `pageMs`: the same seed, the same round)
    b.next = now + Math.max(FLIGHT_STEP_MS, reflex ?? delayMs * jitter - spent) + (k === 'draw' ? pageMs * jitter : 0);
  };

  let now = 0;
  while (isLive(state) && now < LIMIT_MS) {
    const seat = seats.reduce((a, s) => (bots[s]!.next < bots[a]!.next ? s : a));
    const b = bots[seat]!;
    now = b.next;
    state = landed(state, now);
    let spent = 0;
    if (b.pending) {
      const { intent, memory } = b.pending;
      b.pending = null;
      const done = applyIntent(state, seat, intent, now);
      log.events.push(intentEntry(state, now, seat, intent, done));
      if (done.ok) {
        state = done.state;
        b.memory = memory;
        if (intent.k === 'move') spent = (intent.to.k === 'work' ? FLIGHT_MS.row : FLIGHT_MS.centre) * level(b).hand;
      }
      const was = state;
      state = settled(state, how);
      if (state !== was) log.events.push([now, null, how]);
      saw(state, now);
    }
    if (!isLive(state)) break;
    decide(seat, now + spent, spent);
  }
  const played = (seat: number) => [...state.slots.flatMap((p) => p?.cards ?? []), ...state.tray.flat()].filter((c) => c.owner === seat).length;
  return {
    ms: now,
    caller: calledBy(state),
    scores: seats.map((s) => played(s) - 2 * state.players[s]!.nertz.length),
    jam: state.status.at === 'over' && state.status.end.by === 'jam',
    timeout: now >= LIMIT_MS,
    log,
  };
}
