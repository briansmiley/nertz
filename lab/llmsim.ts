// The language-model benchmark (lab/README.md): bots played by language models against each other and against the
// built-in bots, headless, to compare them:
//   npx tsx --env-file-if-exists=.env lab/llmsim.ts [rounds] <seat> <seat> [...]
// Each seat is a built-in level (slow, medium, fast, faster) or a model's code (openai:<model>, stub:first, ...; see
// lab/models.ts: its provider's BOTS_*_KEY must be set). Default: 10 rounds of
// `stub:first stub:random fast medium`. Seats are rotated round by round. Prints, per seat kind, what it scored and, for
// a model, how its asking went (lab/llm.ts `LlmStats`).
// Straight on the engine, as server/simulate.ts is, and in the table's own time: a model's answer is waited for, and
// the time it really took is how much later its bot acts, as at a table. So a round takes as long as its models take
// to answer, one at a time; the built-in bots cost nothing.
import { applyIntent, calledBy, deal, finishDeal, isLive, landed, landsAt, openPlay, startCountdown, viewFor } from '../shared/engine';
import { FLIGHT_MS, FLIGHT_STEP_MS } from '../shared/flight';
import { BOT_LEVELS } from '../shared/protocol';
import type { BotLevel, GameState, Intent } from '../shared/types';
import { botAt, botOf, chooseIntent, freshMemory, type BotMemory } from '../server/bot';
import { BOT_REACT_MS } from '../server/room';
import { settled, type Settled } from '../server/roundlog';
import { seeded } from '../server/simulate';
import { count, decide, encode, freshTally, PASS, stats, turn, type Tally } from './llm';
import { llmFromEnv } from './models';

/** A model's bot plays at the pace of the quickest built-in bot that every dealer may seat: never quicker than one, however fast its model answers. */
const LLM_LEVEL: BotLevel = 'faster';

/** A round still going after this long (of the table's time) is called off. */
const LIMIT_MS = 20 * 60_000;

interface Bot {
  /** A level, or a model's code. */
  kind: string;
  level: BotLevel;
  memory: BotMemory;
  pending: { intent: Intent; memory: BotMemory } | null;
  plan: string[];
  /** When it next looks, in ms of play. */
  next: number;
}

const args = process.argv.slice(2);
const N = /^\d+$/.test(args[0] ?? '') ? Number(args.shift()) : 10;
const kinds = args.length ? args : ['stub:first', 'stub:random', 'fast', 'medium'];
const isLevel = (kind: string): kind is BotLevel => BOT_LEVELS.some((l) => l === kind);
const models = kinds.filter((k) => !isLevel(k));
const llm = llmFromEnv();
const missing = models.filter((m) => !llm.can(m));
if (missing.length) {
  console.error(`not to be had (no such provider, or its BOTS_*_KEY is not set): ${missing.join(', ')}`);
  process.exit(1);
}

/** One round, `order[i]` in seat i: each seat's score, cards played, whether it called Nertz; the asking of a model in seat i is added to `tallies[i]`. */
async function round(order: readonly string[], seed: number, tallies: readonly Tally[]) {
  const rng = seeded(seed);
  const seats = order.map((_, i) => i);
  let state: GameState = openPlay(startCountdown(finishDeal(deal(seats, rng))));
  const at = (b: Bot) => botAt(botOf(b.level), order.length, state.slots.filter((pile) => pile !== null).length);
  const bots: Bot[] = order.map((kind) => ({ kind, level: isLevel(kind) ? kind : LLM_LEVEL, memory: freshMemory(), pending: null, plan: [], next: 0 }));
  for (const b of bots) b.next = at(b).delayMs * (0.5 + rng());
  /** (As Room.settle, of a table of bots: all of them here, and none with a vote to end it; as server/simulate.ts has it.) */
  const how: Settled = { k: 'settled', jam: false, played: seats, here: seats, people: [] };

  /** Its look (as server/room.ts `decide` has a built-in bot's): what it will do next, and when. */
  const look = async (seat: number, now: number, spent: number): Promise<void> => {
    const b = bots[seat]!;
    const draw = state.players[seat]!.draw;
    if (draw && landsAt(draw) > now) return void (b.next = landsAt(draw));
    const { observance, release, focus, delayMs, plans } = at(b);
    const view = viewFor(landed(state, now), seat);
    let took = 0;
    if (isLevel(b.kind)) {
      b.pending = chooseIntent(view, seat, b.memory, rng, observance, release, focus, plans);
      if (b.pending) b.memory = { ...b.memory, blind: b.pending.memory.blind };
    } else {
      const before = turn(view, seat, b.memory, rng);
      if (!before) b.pending = null;
      else if ('reflex' in before) b.pending = before.reflex;
      else {
        const { choices } = before;
        const pass = choices.find((c) => c.key === PASS);
        const planned = choices.find((c) => c.key === b.plan[0] && c.legal);
        b.plan = planned ? b.plan.slice(1) : [];
        if (planned || (choices.length === 1 && choices[0]!.legal)) b.pending = (planned ?? choices[0]!).take();
        else {
          const got = await decide(llm.ask, b.kind, encode(view, seat, choices), new AbortController().signal);
          count(tallies[seat]!, got);
          const picked = got.picks.map((i) => choices[i]!);
          b.plan = picked.slice(1).map((c) => c.key);
          b.pending = (picked[0] ?? pass)?.take() ?? null;
          took = got.ms;
        }
      }
    }
    const k = b.pending?.intent.k;
    const react = BOT_REACT_MS * (0.75 + 0.5 * rng());
    const reflex = k === 'clear' ? react + FLIGHT_MS.centre : k === 'nertz' ? react : null;
    b.next = now + (reflex ?? Math.max(took + FLIGHT_STEP_MS, delayMs * (0.5 + rng()) - spent));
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
      if (done.ok) {
        state = done.state;
        b.memory = memory;
        if (intent.k === 'move') spent = intent.to.k === 'work' ? FLIGHT_MS.row : FLIGHT_MS.centre;
      } else b.plan = [];
      state = settled(state, how);
    }
    if (!isLive(state)) break;
    await look(seat, now + spent, spent);
  }
  const played = (seat: number) => [...state.slots.flatMap((p) => p?.cards ?? []), ...state.tray.flat()].filter((c) => c.owner === seat).length;
  return seats.map((s) => ({ played: played(s), score: played(s) - 2 * state.players[s]!.nertz.length, called: calledBy(state) === s }));
}

// (One to each of `kinds`, as `totals`: the same model named twice is two bots, each with its own.)
const tallies = kinds.map(() => freshTally());
const totals = kinds.map(() => ({ score: 0, played: 0, calls: 0 }));
for (let i = 0; i < N; i++) {
  const order = kinds.map((_, j) => (j + i) % kinds.length); // (which of `kinds` sits in seat j this round)
  const hands = await round(order.map((k) => kinds[k]!), 7000 + i, order.map((k) => tallies[k]!));
  hands.forEach((h, seat) => {
    const t = totals[order[seat]!]!;
    t.score += h.score;
    t.played += h.played;
    t.calls += +h.called;
  });
  process.stderr.write(`round ${i + 1}/${N}\r`);
}

const f1 = (x: number) => x.toFixed(1);
console.log(`== ${N} rounds, seats rotated: mean score and cards played, share of Nertz calls; for a model, its asking over all rounds`);
console.table(
  Object.fromEntries(
    kinds.map((kind, k) => {
      const t = totals[k]!;
      const line = { score: f1(t.score / N), played: f1(t.played / N), 'nertz %': f1((100 * t.calls) / N) };
      if (isLevel(kind)) return [`${k} ${kind}`, line];
      const { model: _, ...asked } = stats(kind, tallies[k]!);
      return [`${k} ${kind}`, { ...line, ...asked }];
    }),
  ),
);
