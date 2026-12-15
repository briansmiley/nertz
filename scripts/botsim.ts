// Bots against bots, headless: `npx tsx scripts/botsim.ts [rounds]` (default 100; about a minute per 100 on one core).
// Straight on the engine, with no Room: each bot looks, acts and pauses as server/room.ts has it (`look`, `decide`,
// `wake`), a move taking its flight time out of the next pause. Prints, per level, how long a round of four takes,
// who calls Nertz and scores what at a table of one of each, and how often each level beats the one below, two up.
// For tuning `BOTS` (server/bot.ts): run it before and after a change. Seeded, so the same code gives the same numbers.
import { fileURLToPath } from 'node:url';
import { applyIntent, calledBy, deal, finishDeal, isLive, landed, landsAt, openPlay, startCountdown, viewFor, type Rng } from '../shared/engine';
import { FLIGHT_MS, FLIGHT_STEP_MS } from '../shared/flight';
import type { BotLevel, GameState, Intent } from '../shared/types';
import { botAt, chooseIntent, freshMemory, type BotMemory } from '../server/bot';
import { BOT_REACT_MS } from '../server/room';
import { settled, type RoundLog, type Settled } from '../server/roundlog';

export const LEVELS: readonly BotLevel[] = ['slow', 'medium', 'fast', 'faster', 'insane'];
/** A round still going after this long is called off (and counted). */
const LIMIT_MS = 20 * 60_000;

/** mulberry32 (as shared/testkit.ts, which needs vitest). */
function seeded(seed: number): Rng {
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
  level: BotLevel;
  memory: BotMemory;
  pending: { intent: Intent; memory: BotMemory } | null;
  /** When it next looks, in ms of play. */
  next: number;
}

/**
 * One round, a bot of each of `levels` in seats 0, 1, …: how long it went, who called Nertz, each seat's score, and
 * its `log`, as a room would have written it (server/roundlog.ts; scripts/notice.ts measures the round from that).
 * `saw` is shown the table as play opens and after each thing a bot does, with the time.
 */
export function round(levels: readonly BotLevel[], seed: number, saw: (state: GameState, now: number) => void = () => {}) {
  const rng = seeded(seed);
  const seats = levels.map((_, i) => i);
  let state: GameState = openPlay(startCountdown(finishDeal(deal(seats, rng))));
  const bots: Bot[] = levels.map((level) => ({ level, memory: freshMemory(), pending: null, next: 0 }));
  const level = (b: Bot) => botAt(b.level, levels.length, state.slots.filter((pile) => pile !== null).length);
  for (const b of bots) b.next = level(b).delayMs * (0.5 + rng());
  const log: RoundLog = { engine: null, size: seats.length, seats: levels.map((bot, seat) => ({ seat, account: null, bot })), dealt: state, events: [] };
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
    const { observance, release, delayMs, hand, pageMs, plans } = level(b);
    b.pending = chooseIntent(viewFor(landed(state, now), seat), seat, b.memory, rng, observance, release, plans);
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
      log.events.push(done.ok ? [now, seat, intent] : [now, seat, intent, done.reason]);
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

// (Only when run itself: scripts/notice.ts takes `round` from here.)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const N = Number(process.argv[2] ?? 100);
  const f1 = (x: number) => x.toFixed(1);

  console.log(`== four of a level (${N} rounds each): round length, mean score, jams, rounds called off at ${LIMIT_MS / 60_000} min`);
  for (const l of LEVELS) {
    let ms = 0, score = 0, jams = 0, off = 0;
    for (let i = 0; i < N; i++) {
      const r = round([l, l, l, l], 1000 + i);
      ms += r.ms;
      score += r.scores.reduce((a, b) => a + b) / 4;
      jams += +r.jam;
      off += +r.timeout;
    }
    console.log(`${l.padEnd(7)} ${f1(ms / N / 1000).padStart(6)} s  score ${f1(score / N).padStart(5)}  jams ${jams}  off ${off}`);
  }

  console.log('== one of each level, seats rotated: share of Nertz calls, mean score');
  {
    const calls = LEVELS.map(() => 0);
    const score = LEVELS.map(() => 0);
    let ms = 0;
    for (let i = 0; i < N; i++) {
      const order = LEVELS.map((_, j) => LEVELS[(j + i) % LEVELS.length]!);
      const r = round(order, 5000 + i);
      ms += r.ms;
      order.forEach((l, s) => {
        const k = LEVELS.indexOf(l);
        score[k]! += r.scores[s]!;
        if (r.caller === s) calls[k]!++;
      });
    }
    LEVELS.forEach((l, k) => console.log(`${l.padEnd(7)} calls ${f1((100 * calls[k]!) / N).padStart(5)}%  score ${f1(score[k]! / N).padStart(6)}`));
    console.log(`round ${f1(ms / N / 1000)} s`);
  }

  console.log('== two up, each level against the one below: how often the higher scores more (a tie is half)');
  for (let j = 1; j < LEVELS.length; j++) {
    let wins = 0;
    for (let i = 0; i < N; i++) {
      const hi = i % 2; // the higher level's seat, alternating
      const r = round(hi ? [LEVELS[j - 1]!, LEVELS[j]!] : [LEVELS[j]!, LEVELS[j - 1]!], 9000 + j * 10_000 + i);
      const [mine, theirs] = [r.scores[hi]!, r.scores[1 - hi]!];
      wins += mine > theirs ? 1 : mine === theirs ? 0.5 : 0;
    }
    console.log(`${LEVELS[j]} over ${LEVELS[j - 1]}: ${f1((100 * wins) / N)}%`);
  }
}
