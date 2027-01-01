// The aids for trying things out (README, "Trying things out"; never in production): a table
// laid out by a code (`?setup=`) or opened straight into a screen a code cannot say (`?screen=`), and a bot going out on demand (Shift+N). All of them are here, so that the
// room (server/room.ts) holds only the game: it hands an aid its own steps, as whoever asked takes them (`Aided`), and
// each aid is a recipe over those. Nothing of Node's own: a window that plays offline runs these with its room
// (client/local.ts; client/bundle.test.ts holds every such file to it).
import { isLive, type Rng } from '../shared/engine';
import { MIN_PLAYERS, type ScreenAsked } from '../shared/protocol';
import { parseSetup, setUpBusy, setUpCoded, setUpFinished, setUpStuck, type CodedTable } from '../shared/setups';
import type { BotLevel, GameState, Phase } from '../shared/types';

/**
 * Whether the aids for trying things out are on: tables laid out by a code (`?setup=`) or built into a screen
 * (`?screen=`), the table's pace, and a bot going out on demand (Shift+N). On in local development (any NODE_ENV but production) and wherever `TESTING=1` is
 * set (previews and staging); off on production. Read each time, so that a test can set it. Every window is told, in `RoomView.testing`.
 */
export const testing = (env: NodeJS.ProcessEnv = typeof process === 'undefined' ? {} : process.env): boolean => env.TESTING === '1' || env.NODE_ENV !== 'production';

/**
 * A room, as an aid is handed it for whoever asked (server/room.ts `aided`): what it reads of the table, the room's own
 * steps as they would take them (each refused as the room refuses it of anyone), and last the few things no step of
 * the room's does, which only the aids here do.
 */
export interface Aided {
  /** The aids are on (`testing`), and whoever asked deals. */
  allowed(): boolean;
  phase(): Phase;
  round(): number;
  game(): GameState | null;
  paused(): boolean;
  /** How many sit at the table, how many seats it has, and whether one more may sit down. */
  seated(): number;
  capacity(): number;
  free(): boolean;
  /** The seat whose cards whoever asked plays. */
  seat(): number;
  /** The seats of the bots dealt into the round, in the order they came to the table. */
  bots(): number[];

  /** Whoever asked gets up from the table to watch it, as their own word does (`sit`, off). */
  watch(): void;
  /** The table is someone else's, called `name`, who sits down at it (with a seat free) and is away: whoever asked hosts it no more. */
  hostAway(name: string): void;
  /** The last bot seated is from now on a person who is away: no step makes one of a bot, or takes a window's connection. */
  dropBot(): void;
  /** A bot sits down: slow if not said. */
  addBot(level?: BotLevel): void;
  /** Start, by whoever deals: the round is dealt, by `rng` if given (the room's own if not). */
  start(rng?: Rng): void;
  /** The dealer's "1, 2, 3...". */
  go(): void;
  pause(): void;
  /** `fn` runs in `ms`, as every timer of the room's does. */
  later(ms: number, fn: () => void): void;
  /** Everyone is owed a snapshot. */
  changed(): void;

  /** The round's timed status (the deal, the "1, 2, 3", the grace after a call) is up now. */
  hurry(): void;
  /** The round's cards are `to` of what they were (nothing, with no round). */
  rearrange(to: (game: GameState) => GameState): void;
  /** The bots are named `names`, in turn. */
  nameBots(names: readonly string[]): void;
  /** The first bot, and every other after it, has its nertz pile on the left (`Look.nertzLeft`). */
  nertzLeft(): void;
  /** Everyone at the table has played in the round, and its clock has run `ms`. */
  played(ms: number): void;
  /** The bot at `seat` drops whatever it was about to do, and calls Nertz. */
  call(seat: number): void;
  /** The round is scored if it is over (as it is after anything that can end it). */
  settle(): void;
}

/** The bots' names at a table opened with long names (`&long` of a screen, `long` in a code): as long as a name may be. */
const LONG_NAMES = ['Bartholomew Quincey', 'Maximiliana Rosewood', 'Constantinople Jones', 'Wilhelmina Blackwood', 'Archibald Pennyworth', 'Seraphina Montgomery', 'Ptolemy Vanderbilt', 'Evangeline Holloway', 'Leopoldine Ashcombe'];
/** How long after play opens a bot goes out, at a table whose code says one does (`out`). */
const OUT_MS = 1500;
/** How often a table whose code says `held` looks whether you have a card in hand. */
const IN_HAND_MS = 1000;
/** How long into the end of the round its host deals the next, at a table opened into `dealt`. */
const DEALT_MS = 2500;
/** How long each round played out on the way to a screen's sheet ran, in turn: 4:12, 6:47, 2:58. */
const SCREEN_ROUND_MS = [252_000, 407_000, 178_000];
/** What a table opened into a screen is dealt by, so that it is dealt the same every time: a seeded linear congruential generator. */
const screenRng = (): Rng => {
  let s = 433;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
};

/** A table just opened has its first round dealt (the same every time, `screenRng`) and opened at once: each timed step of the room's done now (`hurry`). */
function open(room: Aided, rng: Rng): void {
  room.start(rng);
  room.hurry(); // dealt
  room.go();
  room.hurry(); // "...NERTZ!"
}

/** The round just opened, as though well under way (`setUpBusy`, each `variant` its own): everyone has played (every hand is scored), and the clock has run. */
function underWay(room: Aided, variant: number): void {
  room.rearrange((game) => setUpBusy(game, variant));
  room.played(SCREEN_ROUND_MS[variant % SCREEN_ROUND_MS.length]!);
}

/**
 * Seeing and hearing a bot go out without playing a round through (Shift+N): only where the aids are on, and only for
 * whoever deals. The first bot in the round (the `nth`, counting round them, for a screen's rounds) has its nertz pile
 * put under its stock, drops whatever it was about to do, and calls.
 */
export function botOut(room: Aided, nth = 0): void {
  const now = room.game();
  if (!room.allowed() || room.paused() || !now || !isLive(now)) return;
  const bots = room.bots();
  const seat = bots[nth % Math.max(1, bots.length)];
  if (seat === undefined) return;
  room.rearrange((game) => ({ ...game, players: game.players.map((g) => (g.seat === seat ? { ...g, holding: null, nertz: [], stock: [...g.nertz, ...g.stock] } : g)) }));
  room.call(seat);
}

/**
 * A table just opened, taken to a screen (`SCREENS`): only where the aids are on, for whoever deals. Bots sit down
 * until `seated` are at it, and the table is taken there by the room's own steps, each timed one done at once
 * (`hurry`): the deal, the dealer's Start, a bot going out, a pause. Each is dealt the same every time (`screenRng`).
 * A round played out on the way (to a sheet) is one well under way (`underWay`), each its own: another bot goes out
 * of each, after another time (`SCREEN_ROUND_MS`). `watch`: whoever asked gets up first, so `seated` bots sit at it, and
 * they watch. `away`: once the table is there, it is someone else's, who is away (`hostAway`): what a table that waits
 * for its host looks like to the others, until it is theirs (only between rounds: the lobby, where `full` keeps a seat
 * for them, and the sheets, where one of three or more who played the round drops too, `dropBot`).
 */
export function screen(room: Aided, { screen, seated = 2, long = false, busy = false, watch = false, away = false }: ScreenAsked): void {
  if (!room.allowed() || room.phase() !== 'lobby' || room.round() > 0) return;
  if (watch) room.watch();
  const want = screen === 'full' ? room.capacity() - (away ? 1 : 0) : Math.min(Math.max(seated, MIN_PLAYERS), room.capacity());
  while (room.seated() < want && room.free()) room.addBot();
  if (long) room.nameBots(LONG_NAMES);
  const rng = screenRng();
  const playOut = (i: number) => {
    open(room, rng);
    underWay(room, i);
    botOut(room, i);
    room.hurry(); // the grace after the call
  };
  if (screen === 'sheet' || screen === 'seats') playOut(0);
  if (screen === 'stalemate') {
    open(room, rng);
    underWay(room, 0);
    // (Everyone voted to end it: a table of two people, though only you are here to say so.)
    room.rearrange((game) => ({ ...game, status: { at: 'over', end: { by: 'vote', voters: 2 } } }));
    room.settle();
  }
  if (screen === 'dealt') {
    open(room, rng);
    underWay(room, 0);
    // (Each in its own time, for a window there to see the round end.)
    room.later(OUT_MS, () => {
      botOut(room);
      room.hurry();
      room.hostAway(long ? LONG_NAMES.at(-1)! : 'Sam');
      room.changed();
      room.later(DEALT_MS, () => room.start(rng));
    });
  }
  if (screen === 'later' || screen === 'scores') for (let i = 0; i < 3; i++) playOut(i);
  if (screen === 'seats') {
    room.start(rng);
    room.hurry(); // round 2 dealt: the window opens its seats sheet
  }
  if (screen === 'paused' || screen === 'feedback' || screen === 'settings' || screen === 'scores') {
    open(room, rng);
    if (busy) underWay(room, 0);
  }
  if (screen === 'paused') room.pause();
  // (Last: nothing above is theirs to do once the table is someone else's.)
  if (away && room.phase() === 'results' && room.seated() > MIN_PLAYERS) room.dropBot(); // (enough stay to be dealt the next round)
  if (away && room.phase() !== 'playing') room.hostAway(long ? LONG_NAMES.at(-1)! : 'Sam');
  room.changed();
}

/** For a code's `held`, while the round is played: whoever asked says they are stuck once they have a card in hand, as nobody can with the one pointer that drags it. */
function stuckInHand(room: Aided): void {
  room.later(IN_HAND_MS, () => {
    const game = room.game();
    if (!game || !isLive(game)) return;
    if (game.players.some((p) => p.seat === room.seat() && p.holding !== null && !p.stuck)) {
      room.rearrange((g) => ({ ...g, players: g.players.map((p) => (p.seat === room.seat() ? { ...p, stuck: true } : p)) }));
      room.settle();
    }
    stuckInHand(room);
  });
}

/**
 * A table just opened, laid out as a set-up code says (`?setup=10_nA`, shared/setups.ts `parseSetup`): only where the
 * aids are on, for whoever deals. Bots sit down until as many are at it as the code says (as fast as it says, named
 * long, and every other with its nertz pile on the left, if it says), and the round is dealt (the same every time, `screenRng`) and opened at once, as a screen's is,
 * then laid out: whole, by the code's word (`busy`, `finished`, `jam`, `stuck`, `held`), or hand by hand. `out`: a bot goes
 * out a moment after, so that a window there sees the call come and the round end. A bad code is said why in the
 * server's log, and the table dealt as usual.
 */
export function setup(room: Aided, code: string): void {
  if (!room.allowed() || room.phase() !== 'lobby' || room.round() > 0) return;
  const read = parseSetup(code);
  if ('error' in read) console.warn(`?setup=${code}: ${read.error}. Dealt as usual.`);
  const table: CodedTable = 'error' in read ? { seated: MIN_PLAYERS, hands: [] } : read;
  while (room.seated() < Math.min(table.seated, room.capacity()) && room.free()) room.addBot(table.level);
  if (table.long) room.nameBots(LONG_NAMES);
  if (table.left) room.nertzLeft();
  open(room, screenRng());
  const laid = table.laid;
  if (laid?.as === 'busy') underWay(room, 0);
  else if (laid?.as === 'finished') room.rearrange((game) => setUpFinished(game, room.seat(), laid.tray));
  else if (laid) room.rearrange((game) => setUpStuck(game, room.seat(), laid.as === 'jam' ? 'jam' : 'stuck', room.bots()));
  else if (!('error' in read)) room.rearrange((game) => setUpCoded(game, table));
  if (laid?.as === 'held') stuckInHand(room);
  if (table.out) room.later(OUT_MS, () => botOut(room));
  room.changed();
}
