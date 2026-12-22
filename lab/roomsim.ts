// Rounds played at the real table, headless: `npx tsx lab/roomsim.ts [options]` (lab/README.md). Each round is a
// `Room` of its own (server/room.ts), on a fake clock and seeded, so the same seed plays the same round. The host
// opens it and seats the bots, as anyone does, and then sits at it idle, plays it, or watches; whoever plays in the
// host's seat plays from a window's snapshots and through a window's messages. Prints, per seat, the mean score with
// its standard error, how far that is from the table's mean, and the share of wins; how the rounds ended; and, if
// asked, the same line-up played by server/simulate.ts beside it, which the lab's other tools go by.
import { fileURLToPath } from 'node:url';
import { inFlight, isLive, landsAt, yetToHear } from '../shared/engine';
import { FLIGHT_MS, FLIGHT_STEP_MS } from '../shared/flight';
import { mulberry32 } from '../shared/numbers';
import { BOT_LEVELS, DEAL_MS, GRAB_MS, HEAR_MS, START_MS, type ServerMsg } from '../shared/protocol';
import type { BotLevel, GameState, Intent, RoomView } from '../shared/types';
import { botAt, botOf, chooseIntent, freshMemory, type BotMemory, type BotPlay } from '../server/bot';
import { BOT_REACT_MS, Room, type Conn } from '../server/room';
import { LIMIT_MS, round as simulated } from '../server/simulate';

// ---------------------------------------------------------------- the clock

/**
 * The one clock everything here runs by: `Date.now`, `setTimeout` and `clearTimeout` are its, for the whole process.
 * A timer falls due a whole number of ms on, and at least 1, and timers due together fire in the order they were set,
 * as Node's do. Nothing runs between timers but what a timer did asked to run straight after it (`soon`: a room's
 * flush, as `setImmediate`).
 */
const clock = (() => {
  let now = 0;
  let made = 0;
  const heap: { due: number; n: number; fn: () => void; off: boolean }[] = [];
  const before = (a: (typeof heap)[number], b: (typeof heap)[number]) => a.due < b.due || (a.due === b.due && a.n < b.n);
  const push = (t: (typeof heap)[number]) => {
    heap.push(t);
    for (let i = heap.length - 1; i > 0; ) {
      const up = (i - 1) >> 1;
      if (!before(heap[i]!, heap[up]!)) break;
      [heap[i], heap[up]] = [heap[up]!, heap[i]!];
      i = up;
    }
  };
  const pop = () => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const [l, r] = [2 * i + 1, 2 * i + 2];
        let m = i;
        if (l < heap.length && before(heap[l]!, heap[m]!)) m = l;
        if (r < heap.length && before(heap[r]!, heap[m]!)) m = r;
        if (m === i) break;
        [heap[i], heap[m]] = [heap[m]!, heap[i]!];
        i = m;
      }
    }
    return top;
  };
  const soon: (() => void)[] = [];
  const drain = () => {
    while (soon.length) soon.shift()!();
  };
  const g = globalThis as Record<string, unknown>;
  Date.now = () => now;
  g.setTimeout = (fn: () => void, ms = 0) => {
    const t = { due: now + Math.max(1, Math.ceil(ms)), n: made++, fn, off: false };
    push(t);
    return Object.assign(t, { unref: () => t, ref: () => t, hasRef: () => false });
  };
  g.clearTimeout = (t?: { off: boolean }) => t && (t.off = true);
  return {
    now: () => now,
    soon: (fn: () => void) => soon.push(fn),
    /** Runs the next timer due, if any is: false once none is left. */
    step(): boolean {
      drain();
      while (heap.length && heap[0]!.off) pop();
      if (!heap.length) return false;
      const t = pop();
      now = Math.max(now, t.due);
      t.fn();
      drain();
      return true;
    },
    /** Runs every timer due in the next `ms`, and the clock stands at its end. */
    run(ms: number): void {
      const end = now + ms;
      for (;;) {
        drain();
        while (heap.length && heap[0]!.off) pop();
        if (!heap.length || heap[0]!.due > end) break;
        this.step();
      }
      now = Math.max(now, end);
    },
    /** Forgets every timer: a round over, its room closed. */
    clear(): void {
      heap.length = 0;
      soon.length = 0;
    },
  };
})();

// ---------------------------------------------------------------- the host's seat

/** What sits in the host's seat: nobody (`out`: the host only watches), a hand nobody plays (`idle`), or a player playing as `play` says, through a window's messages. */
export type Host = { k: 'out' } | { k: 'idle' } | { k: 'plays'; name: string; play: BotPlay };

/**
 * A window at the table, playing as a bot of `play` would, but as a person does: from the snapshots it is sent, on
 * its own clock and its own luck, and only by what a window sends (an intent with its number; a card taken up, then
 * put down once the hand has carried it; the call heard `GRAB_MS` after it shows). It never knows whether its move went
 * through, so it keeps what it meant to remember either way.
 */
function person(play: BotPlay, seed: number) {
  const rng = mulberry32(seed ^ 0x5eed);
  let room: Room | null = null;
  let view: RoomView | null = null;
  let seen = 0; // (when the snapshot came)
  let seq = 0;
  let memory: BotMemory = freshMemory();
  let pending: { intent: Intent; memory: BotMemory } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let playing = false;
  let heard = -1;
  const conn: Conn = {
    send(msg: ServerMsg) {
      if (msg.t !== 'state') return;
      view = msg.room;
      seen = clock.now();
      const game = view.game;
      if (!game || view.seat === null) return;
      if (game.status.at === 'play' && !playing) {
        playing = true;
        later(now() + botAt(play, game.players.length).delayMs * (0.5 + rng()), look);
      }
      if (yetToHear(game).includes(view.seat) && heard !== view.round) {
        heard = view.round;
        setTimeout(() => say({ k: 'heard' }), GRAB_MS);
      }
    },
    close() {},
  };
  const game = (): GameState | null => view?.game ?? null;
  /** The round's clock as this window reckons it: the last snapshot's, counted on. */
  const now = () => (view?.clock ? view.clock.ms + (view.clock.running ? clock.now() - seen : 0) : 0);
  const later = (at: number, fn: () => void) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(fn, Math.max(0, at - now()));
  };
  const say = (intent: Intent) => room!.handle(conn, { t: 'intent', seq: seq++, intent } as never);
  const live = () => {
    const g = game();
    return !!g && isLive(g) && !view!.paused;
  };
  const look = () => {
    if (!live()) return;
    if (pending?.intent.k === 'move') {
      const { intent } = pending;
      say({ k: 'hold', cardId: intent.cardId });
      const carry = (intent.to.k === 'work' ? FLIGHT_MS.row : FLIGHT_MS.centre) * play.hand;
      return void (timer = setTimeout(() => {
        if (!live()) return;
        say(intent);
        memory = pending!.memory;
        pending = null;
        decide(carry);
      }, carry));
    }
    if (pending) {
      say(pending.intent);
      memory = pending.memory;
      pending = null;
    }
    decide(0);
  };
  /** As a bot's: a look, and what it noticed done at the next (server/room.ts `decide`, `wake`). */
  const decide = (spent: number) => {
    const g = game();
    if (!g || !live()) return;
    const at = now();
    const me = g.players.find((p) => p.seat === view!.seat)!;
    const draw = inFlight(g, me, at);
    if (draw) return later(landsAt(draw), () => decide(0));
    const { observance, release, focus, delayMs, hand, pageMs, plans } = botAt(play, g.players.length, g.slots.filter((pile) => pile !== null).length);
    pending = chooseIntent(g, view!.seat!, at, memory, rng, observance, release, focus, plans);
    if (pending) memory = { ...memory, blind: pending.memory.blind };
    const k = pending?.intent.k;
    const jitter = 0.5 + rng();
    const react = Math.min(BOT_REACT_MS, delayMs) * (0.75 + 0.5 * rng());
    const reflex = k === 'clear' ? react + FLIGHT_MS.centre * hand : k === 'nertz' ? react : null;
    later(at + Math.max(FLIGHT_STEP_MS, reflex ?? delayMs * jitter - spent) + (k === 'draw' ? pageMs * jitter : 0), look);
  };
  return {
    conn,
    at(r: Room) {
      room = r;
    },
  };
}

// ---------------------------------------------------------------- a round

export interface Played {
  /** Each bot's score, in the order seated; and the host's, if their hand was scored. */
  bots: number[];
  host: number | null;
  end: 'nertz' | 'jam' | 'vote' | 'timeout';
  ms: number;
}

const ADMIN = { id: 'roomsim', handle: '', picture: null, private: true, admin: true } as const;

/** One round at a room of its own: the host opens it, seats `bots` in order, deals, says Start, and plays as `host` says. */
export function atRoom(bots: readonly BotLevel[], host: Host, seed: number): Played {
  clock.clear();
  const you = host.k === 'plays' ? person(host.play, seed) : null;
  const conn: Conn = you?.conn ?? { send() {}, close() {} };
  const room = new Room('SIM', { rng: mulberry32(seed), schedule: clock.soon, hearMs: HEAR_MS });
  you?.at(room);
  if (room.join(conn, 'Host', 'tok-host', true, ADMIN) !== null) throw new Error('the host could not sit down');
  if (host.k === 'out') room.handle(conn, { t: 'sit', on: false }); // (whoever comes to a table with a seat free takes it: they get up to watch, and still deal)
  for (const level of bots) room.handle(conn, { t: 'addBot', level });
  room.handle(conn, { t: 'start' });
  clock.run(DEAL_MS);
  room.handle(conn, { t: 'go' });
  clock.run(START_MS);
  if (room.game?.status.at !== 'play') throw new Error(`play did not open: ${room.phase} ${room.game?.status.at}`);
  if (room.game.players.length !== bots.length + (host.k === 'out' ? 0 : 1)) throw new Error(`${room.game.players.length} hands dealt`);
  const opened = clock.now();
  while (room.phase === 'playing' && clock.now() - opened < LIMIT_MS && clock.step());
  const sheet = room.phase === 'results' ? room.lastRound : null;
  room.close();
  if (!sheet) return { bots: bots.map(() => 0), host: null, end: 'timeout', ms: clock.now() - opened };
  // (By who, not seat: the host came first, and the bots in the order seated.)
  const of = (id: number) => sheet.scores.find((s) => s.id === id)?.delta;
  return {
    bots: bots.map((_, i) => of(1 + i) ?? 0),
    host: host.k === 'plays' ? (of(0) ?? 0) : null, // (an idle hand is nobody's: not on the sheet)
    end: sheet.end.by,
    ms: sheet.ms,
  };
}

/** The same line-up played by server/simulate.ts: a player in the host's seat plays as seat 0 there. There is no idle hand there, nor anyone watching. */
export function atSimulator(bots: readonly BotLevel[], host: Host, seed: number): Played {
  const r = simulated(host.k === 'plays' ? [host.play, ...bots] : bots, seed);
  const scores = host.k === 'plays' ? r.scores.slice(1) : r.scores;
  return { bots: scores, host: host.k === 'plays' ? r.scores[0]! : null, end: r.timeout ? 'timeout' : r.jam ? 'jam' : 'nertz', ms: r.ms };
}

// ---------------------------------------------------------------- what it comes to

interface Tally {
  names: string[];
  rounds: Played[];
}

/** Each scored seat: mean, its standard error, its mean less the table's mean that round (with that difference's error), and its share of wins (ties split). */
export function summed({ names, rounds }: Tally) {
  const n = rounds.filter((r) => r.end !== 'timeout').length;
  const kept = rounds.filter((r) => r.end !== 'timeout');
  const scores = (r: Played) => [...(r.host === null ? [] : [r.host]), ...r.bots];
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const se = (xs: number[]) => Math.sqrt(xs.reduce((a, x) => a + (x - mean(xs)) ** 2, 0) / (xs.length - 1) / xs.length);
  const seats = names.map((name, i) => {
    const mine = kept.map((r) => scores(r)[i]!);
    const less = kept.map((r) => scores(r)[i]! - mean(scores(r)));
    const wins = kept.map((r) => {
      const all = scores(r);
      const best = Math.max(...all);
      return all[i] === best ? 1 / all.filter((x) => x === best).length : 0;
    });
    return { name, mean: mean(mine), se: se(mine), less: mean(less), lessSe: se(less), wins: mean(wins) };
  });
  const ends: Record<string, number> = {};
  for (const r of rounds) ends[r.end] = (ends[r.end] ?? 0) + 1;
  return { n, seats, ends, table: mean(kept.flatMap(scores)), ms: mean(kept.map((r) => r.ms)) };
}

const f = (x: number, d = 2) => x.toFixed(d);

function report(title: string, t: Tally): ReturnType<typeof summed> {
  const s = summed(t);
  console.log(`\n${title}: ${s.n} rounds, table mean ${f(s.table)}, round ${f(s.ms / 1000, 1)} s; ends ${Object.entries(s.ends).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  console.log('seat            mean ± se       less table ± se    wins');
  for (const x of s.seats) console.log(`${x.name.padEnd(14)} ${f(x.mean).padStart(6)} ± ${f(x.se)}   ${(x.less >= 0 ? '+' : '') + f(x.less)} ± ${f(x.lessSe)}    ${f(100 * x.wins, 1)}%`);
  return s;
}

// ---------------------------------------------------------------- run itself

const USAGE = `npx tsx lab/roomsim.ts [--rounds N | --seconds S] [--seed N] [--host out|idle|<level>] [--sim] <level> <level> ...
  the bots' levels in seat order (${BOT_LEVELS.join(', ')}); --host: nobody in the host's seat (out, the default),
  a hand nobody plays (idle), or a player playing as a bot of that level would, through a window's messages;
  --sim: the same line-up played by server/simulate.ts too, beside it`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i < 0 ? undefined : args.splice(i, 2)[1];
  };
  const flag = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && !!args.splice(i, 1);
  };
  const rounds = Number(opt('rounds') ?? Infinity);
  const seconds = Number(opt('seconds') ?? (rounds === Infinity ? 60 : Infinity));
  const seed = Number(opt('seed') ?? 1);
  const hostOpt = opt('host') ?? 'out';
  const sim = flag('sim');
  const bots = args as BotLevel[];
  if (bots.length < 1 || bots.some((l) => !BOT_LEVELS.includes(l)) || !(hostOpt === 'out' || hostOpt === 'idle' || BOT_LEVELS.includes(hostOpt as BotLevel)) || (hostOpt === 'out' && bots.length < 2)) {
    console.error(USAGE);
    process.exit(2);
  }
  const host: Host = hostOpt === 'out' || hostOpt === 'idle' ? { k: hostOpt } : { k: 'plays', name: `you (${hostOpt})`, play: botOf(hostOpt as BotLevel) };
  const names = [...(host.k === 'plays' ? [host.name] : []), ...bots.map((l, i) => `${i + 1}. ${l}`)];
  const played = (how: typeof atRoom) => {
    const t: Tally = { names, rounds: [] };
    const until = performance.now() + seconds * 1000;
    for (let i = 0; i < rounds && performance.now() < until; i++) t.rounds.push(how(bots, host, seed + i));
    return t;
  };
  console.log(`seed ${seed}, host ${hostOpt}, bots ${bots.join(' ')}`);
  const room = report('room (server/room.ts)', played(atRoom));
  if (sim) {
    const at = report('simulator (server/simulate.ts)', played(atSimulator));
    console.log('\nroom less simulator, per seat (± se of the difference)');
    room.seats.forEach((x, i) => {
      const y = at.seats[i]!;
      console.log(`${x.name.padEnd(14)} ${f(x.mean - y.mean).padStart(6)} ± ${f(Math.hypot(x.se, y.se))}`);
    });
  }
}
