// One game room. No IO: it is handed parsed messages for opaque connection
// handles and decides what each connection is sent. Its only clocks are the
// deal timer and the "1, 2, 3" start timer at the opening of a round, the
// held-card grace timer at its end (and within it, the wait for a call to reach every window), the round's clock
// (which a draw is timed by), and one timer per bot (see server/bot.ts); every rule about them lives in the engine.
// Nor anything of Node's own: a window that plays offline runs this same room (client/local.ts).
//
// Concurrency: every method runs to completion on Node's single thread, so the
// order in which messages arrive IS the order of play. An intent is applied to
// the authoritative state or rejected, the sender's `ack` advances either way,
// and one full snapshot per player goes out per event-loop turn (`flush`).
import { applyIntent, beforeStart, deal, emptied, expireGrace, feltFree, finishDeal, hasOpened, inRound, isLive, landed, landsAt, openPlay, piled, refused, scoreRound, snipedBy, startCountdown, viewFor, wentOut, withHands, yetToHear, type Rng } from '../shared/engine';
import { anotherBack, backPool, DEAL_MS, CHANGE_BURST, CHANGE_RATE, DRAG_BURST, DRAG_RATE, fewestSeats, freeSeats, GRACE_MS, levelsFor, LLM_LEVEL, MAX_PLAYERS, MAX_WATCHERS, MIN_PLAYERS, PLAIN_LOOK, START_MS, taking, withRounds, type Backs, type ClientMsg, type DragAt, type Look, type ServerMsg, type Speed } from '../shared/protocol';
import type { Account, BotLevel, GameState, Intent, Pause, Phase, PlayerState, RoomView, RoundResult, Seats, TableSummary, Up } from '../shared/types';
import { botOut, screen, setup, startSetUp, testing, type Aided } from './aids';
import { blindCard, botAt, chooseIntent, freshMemory, type BotLevelOf, type BotMemory } from './bot';
import { backoff, count, decide, encode, freshTally, PASS, stats, turn, type Llm, type Tally } from './llm';
import { FLIGHT_MS, FLIGHT_STEP_MS, flightFrames } from '../shared/flight';
import { uuid } from '../shared/ids';
import { DEFAULT_SETTINGS, type TableSettings } from '../shared/settings';
import { roomNear } from '../shared/table';
import type { Named } from '../shared/chat';
import { PICKUP_GRACE, pastTops, type Tops } from '../shared/tops';
import { roundOver, Social, type KeptSocial } from './chat';
import { guard } from './guard';
import { bucket, type Bucket } from './limit';
import { faces, intentEntry, renamed, settled, type Entry } from './roundlog';
import type { RoundRecord } from './rounds';

/**
 * Who someone at a table is signed in as, as far as a room cares: who (never sent to anyone), where their page is and
 * whether it is theirs alone, and the picture they put up. As it was when they joined, or since changed (`reaccount`).
 */
export type SignedAs = Pick<Account, 'id' | 'handle' | 'picture' | 'private' | 'admin'>;
/** Only what a room keeps, of whatever it is handed. */
const kept = ({ id, handle, picture, private: hidden, admin }: SignedAs): SignedAs => ({ id, handle, picture, private: hidden, ...(admin && { admin }) });

/** A live client connection, as far as a room cares. */
export interface Conn {
  send(msg: ServerMsg): void;
  /** The server is done with this connection for good (`CLOSE_OVER`): `reason` is what the player is told. */
  close(reason: string): void;
}

/**
 * Someone in the room: a person, or a bot.
 *
 * WHO they are is `id`, for as long as the room stands. Everything about a person goes by it: who said what, who is
 * in voice, whose line of the score sheet, who hosts. What is about cards goes by seat (a hand, a card's owner).
 *
 * WHERE they are is exactly one of three things:
 *   at the table   `seat` is a number: dealt into every round that begins while they are here
 *   in the queue   `queued` is a number: waiting for a seat, first come first
 *   watching       neither: no seat, and not asking for one
 * It changes only in `fill` (queue to table), on `sit` (asking for a seat), in `sendOff` and in `remove`.
 * Someone at the table takes one of its seats (`Room.seats`), unless they are `out`.
 *
 * Apart from that, what an event records of them (the facts of `who is where`, which says what follows from each):
 * here or away (`conn`); chose to watch (`standing` for now, `out` for good); left for good (`out`).
 */
interface Player {
  id: number;
  /** Secret chosen by the client; maps a reconnect back to who they are. Never sent to anyone. */
  token: string;
  /**
   * Who they are signed in as (server/accounts.ts), if they are: what their connection said as it joined. Its id is
   * never sent to anyone; where their page is, only to someone else signed in, and not if it is private; the picture
   * it put up, to everyone.
   */
  account: SignedAs | null;
  name: string;
  seat: number | null;
  /** When they last sat down (a count, not a clock: lower is earlier). The lobby lists by this, not by seat: whoever sits down goes to the end. And of two who would have the same colour, whoever sat down first has it (client/colours.ts). */
  sat?: number;
  /** Their number in the queue for a seat (a count, not a clock: lower is earlier); null when they are not in it. Never set together with `seat`. */
  queued: number | null;
  /**
   * Up from the table for good: they chose to watch ('stood': their own word, that of whoever deals, or away as play
   * opened, rule 2), left ('left'), or were sent away by whoever deals ('kicked'). A fact, recorded in `up` and nowhere
   * else; what follows from it is rule 4 (`who is where`). With cards of theirs in a round not over it is all one for
   * the round: the cards lie where they are and are scored as they lie (if they played them: rule 3); they play no more
   * of it and have no say in its votes; and they hold the seat only for those cards. What becomes of them once none
   * lie there (`sendOff`: at once, with none) is what this says: whoever stood up is watching, and whoever left or was
   * sent away is off the list (their lines on the score sheet stay). Only someone who stood up is still here meanwhile: the
   * other two are gone now (`gone`), and back by their token they are someone new.
   */
  out?: Exclude<Up, 'now'>;
  /**
   * Chose to watch, for now, from their cards in the round being played: a fact, their own word (`sit` off), which they
   * may take back until the round is over (`sit` on, or any move of theirs: `sitBack`). Meanwhile they are as good as away: their
   * cards lie as they are and they have no say in its votes (`playing`). When it is over (`sendOff`) they are watching.
   */
  standing?: true;
  score: number;
  conn: Conn | null;
  /** Highest intent seq processed from the current connection (-1 = none yet). */
  ack: number;
  /** Owes this player a snapshot at the next flush. */
  dirty: boolean;
  /** How many of the sitting's rounds the current connection has been sent: a snapshot has the rest (`RoomView.rounds`). */
  told: number;
  /** How many rounds their score is the sum of: those they played (rule 3, `settle`). */
  rounds?: number;
  /** How many of those rounds they ended by calling Nertz. */
  calls?: number;
  /** The faces and backs this player chose; everyone sees their cards drawn so. */
  look: Look;
  /** Where the chat begins for them: see `Member.chatFrom` (server/chat.ts). Set as they first join, and kept with them. */
  chatFrom?: number;
  /** This player's allowance of card-position reports (`drag`). */
  drags?: Bucket;
  /** This player's allowance of messages that change the table: it bounds what one connection can make the server send everyone. */
  changes?: Bucket;
  /** Said they are ready for Start, for the round now dealt. */
  ready?: boolean;
  /**
   * Has done something with their cards in the round now dealt: a move, a draw, a hold (anything the engine takes but
   * a vote, or hearing a call). Only their hand is scored and recorded (rule 3, `settle`): one nobody touched was
   * nobody's round, and counts for and against nobody. Set in `intent`, the one way anything is played; cleared at each deal.
   */
  acted?: true;
  /** Set for a bot. A bot is a player like any other, except that its `conn` is `BOT_CONN` and it never hosts. */
  bot?: {
    level: BotLevel;
    memory: BotMemory;
    timer: Later | null;
    pending: { intent: Intent; memory: BotMemory } | null;
    thinks?: { timer: Later; ms: number };
    /**
     * Set for a bot that asks a language model what to do (server/llm.ts) where the built-in one looks for itself:
     * which `model`, the moves it lined up after the one it is making (`plan`, by their keys), the question it is
     * waiting on an answer to (`asking`: aborted, the answer is nobody's), what it has run up this round (`tally`), and
     * how many times in a row its model could not be asked (`failed`: it waits longer each time, `backoff`).
     */
    llm?: { model: string; plan: string[]; asking: AbortController | null; tally: Tally; failed: number };
  };
}

/** The server stopping for an update, or a server back with the table once it is over (`Pause`). */
type UpdatePause = Extract<Pause, { by: 'update' }>;
/** Who paused the round in play, as the room knows it: `Pause`, with the player themself. */
type Paused = { by: 'player'; player: Player } | UpdatePause;

/**
 * What `was` becomes when the player (or, for a bot, whoever deals) says `to`; `was` itself if that changes nothing.
 * A back drawn by lot is the table's to keep: the same lot said again keeps what was drawn from it.
 */
function rechosen(was: Backs, to: Backs): Backs {
  if (to.k === 'lot') return was.k === 'lot' && was.lot === to.lot ? was : { k: 'lot', lot: to.lot, drawn: null };
  return was.k === 'own' && was.back === to.back ? was : to;
}

type Seated = Player & { seat: number };
const seated = (p: Player): p is Seated => p.seat !== null;
/** Plays the cards at their seat: takes it, and is not standing up from them for now (`standing`). Who a round's votes and jams go by, and who a deal over gives cards to. */
const playing = (p: Player): p is Seated => taking(p) && !p.standing;
/** Gone from the room, but for cards of theirs that lie there: they left, or were sent away (see `out`). */
const gone = (p: Player): boolean => p.out === 'left' || p.out === 'kicked';
/** The seat to ask the engine about for `p`: the one whose cards they play, or one that no hand has (they have none, or are up from theirs). */
const at = (p: Player): number => (taking(p) ? p.seat : -1);
/** `p` as a line of the chat names them. */
const named = (p: Player): Named => ({ who: p.id, name: p.name });
/**
 * A round as `you` are told it: its lines' handles as players' are (`Room.view`), only to someone signed in and never
 * their own: by who they are, or by their page, for a line of theirs from before they left and came back.
 */
const told = (you: Player) => {
  const tell = (handle: string, id: number): boolean => !!you.account && id !== you.id && handle !== you.account.handle;
  return (r: RoundResult): RoundResult =>
    r.scores.some((l) => l.handle) ? { ...r, scores: r.scores.map(({ handle, account, ...l }) => (handle && tell(handle, l.id) ? { ...l, handle } : l)) } : r;
};

/** What a bot has for a connection: it counts as connected and is told nothing (it looks for itself, on its timer). */
const BOT_CONN: Conn = { send: () => {}, close: () => {} };
/** Why a window goes home when its player opens the table again elsewhere: in another tab or on another device, which the server cannot tell apart (a token is a tab's; an account is wherever it is signed in). */
const ELSEWHERE = 'Joined the table in another window.';
/** What a new bot may be called: one of these not already at the table, drawn at random (`addBot`). Short (a name of at most six letters), to fit beside cards on a phone. */
export const BOT_NAMES = [
  '🤖 Abe', '🤖 Ada', '🤖 Amy', '🤖 Ari', '🤖 Archie', '🤖 Astrid',
  '🤖 Bea', '🤖 Ben', '🤖 Bix', '🤖 Boo', '🤖 Bertie', '🤖 Bonnie',
  '🤖 Cal', '🤖 Cass', '🤖 Cleo', '🤖 Cole', '🤖 Cosmo', '🤖 Clover',
  '🤖 Dan', '🤖 Dex', '🤖 Dot', '🤖 Dru', '🤖 Dottie', '🤖 Dmitri',
  '🤖 Eli', '🤖 Eva', '🤖 Eve', '🤖 Ezra', '🤖 Esther', '🤖 Elmo',
  '🤖 Fay', '🤖 Fig', '🤖 Finn', '🤖 Flo', '🤖 Fergus', '🤖 Frida',
  '🤖 Gem', '🤖 Gil', '🤖 Gus', '🤖 Gwen', '🤖 Gordo', '🤖 Greta',
  '🤖 Hal', '🤖 Hank', '🤖 Hope', '🤖 Hugo', '🤖 Hattie', '🤖 Hector',
  '🤖 Ian', '🤖 Ida', '🤖 Iggy', '🤖 Ivy', '🤖 Igor', '🤖 Inez',
  '🤖 Jax', '🤖 Jem', '🤖 Joy', '🤖 Jude', '🤖 Jasper', '🤖 Junipe',
  '🤖 Kai', '🤖 Kay', '🤖 Kira', '🤖 Kit', '🤖 Kermit', '🤖 Kiki',
  '🤖 Lena', '🤖 Leo', '🤖 Liv', '🤖 Lou', '🤖 Lupin', '🤖 Luella',
  '🤖 Mae', '🤖 Max', '🤖 Mina', '🤖 Moe', '🤖 Mabel', '🤖 Marvin',
  '🤖 Nan', '🤖 Ned', '🤖 Nico', '🤖 Nova', '🤖 Nigel', '🤖 Nellie',
  '🤖 Ola', '🤖 Opal', '🤖 Otto', '🤖 Oz', '🤖 Olive', '🤖 Oswald',
  '🤖 Pax', '🤖 Peg', '🤖 Pip', '🤖 Pru', '🤖 Pepper', '🤖 Percy',
  '🤖 Quill', '🤖 Quin', '🤖 Quip', '🤖 Quincy', '🤖 Queeni',
  '🤖 Ray', '🤖 Rex', '🤖 Rosa', '🤖 Rue', '🤖 Rufus', '🤖 Ramona',
  '🤖 Sid', '🤖 Sky', '🤖 Sol', '🤖 Sue', '🤖 Sprout', '🤖 Stella',
  '🤖 Taz', '🤖 Tess', '🤖 Tia', '🤖 Tom', '🤖 Tilly', '🤖 Turnip',
  '🤖 Ugo', '🤖 Uma', '🤖 Una', '🤖 Uri', '🤖 Ursula', '🤖 Ulric',
  '🤖 Val', '🤖 Vera', '🤖 Vic', '🤖 Vin', '🤖 Vinnie', '🤖 Violet',
  '🤖 Wes', '🤖 Win', '🤖 Wren', '🤖 Wyn', '🤖 Waldo', '🤖 Winnie',
  '🤖 Xan', '🤖 Xeno', '🤖 Xia', '🤖 Xavier', '🤖 Xena',
  '🤖 Yan', '🤖 Yara', '🤖 Yule', '🤖 Yuri', '🤖 Yvette', '🤖 Yogi',
  '🤖 Zed', '🤖 Zeke', '🤖 Zia', '🤖 Zoe', '🤖 Zelda', '🤖 Ziggy',
];

/**
 * Which `Kept` this server writes. Whatever changes what is in one (a field of the room, of a player, of the engine's
 * `GameState`) puts it up by one, and adds to `UPGRADES` how one of the last version becomes one of this, where it can:
 * a table kept by a server from before is then brought back upgraded, and without one it is not brought back. The same
 * change deletes every upgrade from a version older than production's (the `kept` of https://nertz.fly.dev/healthz):
 * once production writes a version, no table of an older one is left.
 */
export const KEPT = 10;
/**
 * The shape of a `Kept` of each version: its fingerprint, as server/room.test.ts takes it (every path in one, and the
 * kind of value there). That test fails when a table's shape is not the one written here for `KEPT`: then put `KEPT`
 * up by one and add the new shape under it. Never change one already here.
 */
export const KEPT_SHAPES: Readonly<Record<number, string>> = { 2: '54d987844e44', 3: 'eb04bb1f703b', 4: '984c1401271b', 5: 'e032cac88e2e', 6: 'ae020c89bbfe', 7: '9b0caf20197d', 8: 'be06cd8ef5a4', 9: 'd77d3ea3223e', 10: 'd77d3ea3223e' };

/**
 * How a `Kept` of each version before `KEPT` becomes one of the next, on the JSON as it was written: `Room.restored`
 * takes one up step by step to `KEPT`, and puts its `v` up with each. A version with none here is not brought back.
 */
const UPGRADES: Readonly<Partial<Record<number, (kept: Kept) => Kept>>> = {
  // The chat keeps who it has said is in voice (SMI-490). Nobody yet: whoever rejoins as they reconnect is said to join.
  7: (kept) => ({ ...kept, social: { ...kept.social, told: [] } }),
  // The middle's cards start a round larger, and step down once the table fills (SMI-483). A round under way was played with the smaller: so it goes on with them.
  8: (kept) => ({ ...kept, state: kept.state && { ...kept.state, roomy: false } }),
  // A line of voice names everyone who joined (or left) close together (SMI-502): one from before names one.
  9: (kept) => ({ ...kept, social: { ...kept.social, lines: kept.social.lines.map((l) => (l.k === 'voice' && !Array.isArray(l.by) ? { ...l, by: [l.by as Named] } : l)) } }),
};

/** Someone in the room as they are kept: all of a `Player` but what goes with a connection, and of a bot only how quick it is. */
interface KeptPlayer extends Omit<Player, 'conn' | 'ack' | 'dirty' | 'told' | 'drags' | 'changes' | 'bot'> {
  bot?: BotLevel;
  /** For a bot played by a language model: which, and what it has run up in the round being played. */
  model?: string;
  tally?: Tally;
}

/**
 * A table as it is kept over a restart of the server (server/index.ts, in the database): plain JSON. Everything the
 * room is but what belongs to a connection or a clock: no socket, no timer, nothing a bot had in mind, and not who
 * paused it (it comes back with nobody at it, and stopped). Written by `Room.kept` and read by `Room.restored`; each
 * field is the room's own of that name. (One other writer: a window that has lost its line makes one of the last
 * snapshot it had, client/rebuild.ts, to play the table on by itself.)
 */
export interface Kept {
  v: number;
  code: string;
  phase: Phase;
  round: number;
  rounds: RoundResult[];
  settings: TableSettings;
  capacity: number;
  /** Only on a private table. One kept before there were any has none and comes back public, so `KEPT` stands. */
  unlisted?: boolean;
  social: KeptSocial;
  snipes: { by: number; of: number; card: string }[];
  sitting: string;
  queue: number;
  sittings: number;
  ids: number;
  state: GameState | null;
  aside: { hand: PlayerState; from: number }[];
  players: KeptPlayer[];
  /** Who opened the room: their `Player.id`. */
  host: number | null;
  startTold: number;
  /** What the round's clock had run up. */
  played: number | null;
}

export interface RoomOptions {
  rng?: Rng;
  /** How a round's cards are dealt: the engine's `deal` (the default), or one that rigs the hands, for a test. */
  deal?: typeof deal;
  /** How to defer the coalesced flush; defaults to once per event-loop turn. */
  schedule?: (flush: () => void) => void;
  /**
   * The longest a Nertz call waits to reach the windows of the others who play the round (ms, see HEAR_MS). 0, the
   * default here: it waits for nobody, and reaches them all at once.
   */
  hearMs?: number;
  /** Told each round as it is scored (server/rounds.ts keeps them). */
  record?: (round: RoundRecord) => void;
  /** Whether the aids for trying things out are on (server/aids.ts), asked each time: `testing` (the default), which goes by this process's environment. */
  testing?: () => boolean;
  /** The language models a bot can be played by, and the way to ask one (server/models.ts). None unless given: every bot is the built-in one. */
  llm?: Llm;
  /** What a player may change the table by (see `CHANGE_BURST`, `CHANGE_RATE`); a test that floods on purpose raises it. */
  changes?: { burst: number; rate: number };
}

/** A bot as it sits down, with nothing in mind: of `level`, or played by `model` at the pace of `LLM_LEVEL`. */
const newBot = (level: BotLevel, model?: string): NonNullable<Player['bot']> => ({
  level: model ? LLM_LEVEL : level,
  memory: freshMemory(),
  timer: null,
  pending: null,
  ...(model && { llm: { model, plan: [], asking: null, tally: freshTally(), failed: 0 } }),
});

/** How long a bot takes to change its mind when the move it had settled on is no longer there, ms (about: 0.6 to 1.4 times this). */
const RETHINK_MS = 500;
/**
 * Where a bot's card carried over to the middle is put down: where it was aimed, or, for a new pile (an Ace) whose
 * place was taken while it was on its way, the clear place nearest to it, as a person's hand would (client/hand.ts
 * `homeOf`). With no room left anywhere, where it was aimed: the drop is refused and the card goes home.
 */
export function landing(game: GameState, intent: Extract<Intent, { k: 'move' }>): Intent {
  const to = intent.to;
  if (to.k !== 'felt' || feltFree(game, to) || !game.slots.includes(null)) return intent;
  const near = roomNear(to, piled(game.slots), game.players.length, game.roomy);
  return near ? { ...intent, to: { k: 'felt', x: near.x, y: near.y } } : intent;
}

/** How long a bot takes to react where there is nothing to decide (its finished pile to the tray; calling Nertz): the same for every level. */
export const BOT_REACT_MS = 300;
/**
 * How much further back than PICKUP_GRACE (ms) the server looks, from a hold's arrival, for what the card was racing
 * for: the hold's time on the wire, and the window's being behind the table. No card played before then beats it.
 */
export const HOLD_LAG_MS = 1000;
/**
 * How long the round being played must go without a card taken up or put down (anyone's, a bot's too) before the room
 * asks whether the table is jammed (`resolveJam`), which ends it with nobody having said they are stuck (`quiet`). The
 * question is cheap; the wait is so that a dead table does not snap shut the instant its last card lands.
 */
export const QUIET_MS = 2000;
/** How long the people in a round may go without playing before its bots played by models stop asking (and paying): until one of them plays again. */
export const LLM_IDLE_MS = 2 * 60_000;
/** How long a host may be away (no window of theirs here) and keep the table: after it, it falls to its heir (`Room.keepHost`). */
export const HOST_AWAY_MS = 60_000;
/** The most a bot played by a model asks in one round; past it, it plays the rest as a built-in bot. At about one question a second, some ten minutes of play. */
export const LLM_ROUND_ASKS = 600;
/**
 * The most a round's log (server/roundlog.ts) may come to, as it is kept (its events as JSON, about bytes): an ordinary
 * round's are some 50 KB, a full table of the fastest bots runs up about 45 KB a minute. Past it the log is dropped, and
 * the round kept without one: a log that long is someone sending what they can, not a round being played.
 */
export const LOG_BYTES = 2_000_000;

/** A timer the room has set (`Room.later`): when it is due on the table's time, what it does, and the timeout that runs it (none while the table is frozen). */
interface Later {
  due: number;
  fn: () => void;
  handle: ReturnType<typeof setTimeout> | null;
}

/** What Shift+S steps through, slower and slower and round again (the menu's slider has every speed, protocol.ts SPEEDS). */
const SLOWER: readonly Speed[] = [1, 0.5, 0.25, 0.125];

export class Room {
  phase: Phase = 'lobby';
  round = 0;
  /** Bumped on every change, including a rejected intent (its sender's ack changed). */
  rev = 0;
  /** When the last of those changes was (ms epoch). */
  changedAt = Date.now();
  /** When the table was opened, or brought back by a server started anew (ms epoch). */
  readonly openedAt = Date.now();
  /** The authoritative round, every card known. Null in the lobby; kept through 'results'. Changed only from in here. */
  get game(): GameState | null {
    return this.state;
  }
  /** The rounds played at this sitting, the first first (`RoomView.rounds`). */
  rounds: RoundResult[] = [];
  /** The round just scored, whose sheet is up: the last of `rounds`. */
  get lastRound(): RoundResult | null {
    return this.rounds.at(-1) ?? null;
  }
  /** House rules: they change only between rounds. */
  settings: TableSettings = { ...DEFAULT_SETTINGS };
  /** How many seats the table has: the host's to set, between rounds (`resize`). See `seats`. */
  private capacity = MAX_PLAYERS;
  /** Kept off the home page's list of tables (server/index.ts `/tables`): the host's to set, at any time (`unlist`). Its code still lets anyone in. */
  unlisted = false;
  /** Text chat, voice presence and the host's two chat switches. Never part of a snapshot. */
  readonly social = new Social();
  /** This round's snipes (see `sniped`): who, whom, and with which card. */
  private snipes: { by: number; of: number; card: string }[] = [];
  /** The middle's piles over the last moment, from the deal on, each game as `changed` sees it (shared/tops.ts). */
  private past: ReturnType<typeof pastTops> | null = null;
  /** For each seat, of the card it last took up: the middle's tops from before it did (`past`: how far back its snipes go), and whether its window has said what it saw of it (`tried`: once a hold, `sniped`). */
  private took = new Map<number, { tops: Tops; tried: boolean }>();
  /** The round being played, to play back (server/roundlog.ts): the cards as play opened, each thing done since, and how much that comes to (`logged`). None for a round come back to after the server was started anew, or rearranged by the aids: it could not be played back whole. Nor for one whose log ran past LOG_BYTES. */
  private log: { dealt: GameState; events: Entry[]; bytes: number } | null = null;
  /** This sitting at the table (see `RoundRecord.game`): made when the table opens, and again when it starts over. */
  private sitting: string = uuid();
  /** The last number given out to someone who began to wait for a seat (`Player.queued`), and the last `Player.id`. */
  private queue = 0;
  /** The count `sat` goes by. */
  private sittings = 0;
  private ids = 0;
  private state: GameState | null = null;
  /**
   * The rest of the round's deal, beside the hands on the table (`state.players`). A hand is its seat's for the round:
   * shuffled once, at the deal or when someone first sits down there before the dealer's Start, and buried as deep as
   * the hands on the table call for (`withHands`). Getting up, or being away, before Start puts it aside here (`from`: who, a
   * `Player.id`) and sitting down there puts it back, so nobody's face-up cards change, and nobody has other cards by
   * getting up and sitting down again. Kept until Start (`go`), or a deal over.
   */
  private aside: { hand: PlayerState; from: number }[] = [];

  private players: Player[] = []; // everyone in the room, in the order they came
  private conns = new Map<Conn, Player>();
  /** The windows watching the bots (`watchBots`, where testing is on): each is told what they see as they look (`showBots`). */
  private readonly botWatchers = new Set<Conn>();
  /** Whose table it is: whoever opened the room, until it is handed on (`host`) or falls to its heir (`remove`, `keepHost`). Only they deal, here or away. */
  private host: Player | null = null;
  /** While the host is away: since when (the table's time, `tableMs`), and the timer that hands the table on once that is `HOST_AWAY_MS` ago. See `keepHost`. */
  private hostAway: { since: number; timer: Later | null } | null = null;
  private flushScheduled = false;
  /**
   * The timer of the round's timed status, while one runs, and when it is up (ms epoch): the deal (`dealing`), the
   * "1, 2, 3" (`countdown`) or the wait for held cards once Nertz is called (`grace`); the status says which. Each is
   * set on the way into its status (`timeRound`, which calls off whatever ran before) and is gone on the way out: it
   * fired, or the round was dealt anew or is over.
   */
  private roundTimer: { handle: Later; endsAt: number; fn: () => void } | null = null;
  /** Within the grace after a call, the end of its wait to be heard (`hearMs`): set with the round timer, and called off with it. */
  private hearTimer: Later | null = null;
  /** While the round is played and not paused, the end of its quiet since the last move taken (`QUIET_MS`, `quiet`): called off with the round timer, and by a pause. */
  private quietTimer: Later | null = null;
  /** The last round whose start the chat was told of. */
  private startTold = 0;
  /** A fact of the table: back from a restart (`restored`), with everyone away, and play not opened since (`opened`). Rule 2 goes by it: nobody is stood up for being away yet. */
  private back = false;
  /** Who paused the round in play, if it is paused (`Pause`, with the player themself): someone in the room, or the server stopping for an update (`halt`). */
  private pausedBy: Paused | null = null;
  /** The round's clock: what it had run up before it was last stopped, and since when it is running now (ms epoch; null while it is not). */
  private played: number | null = null;
  /** When a person in the round last played (by the round's clock, `playedMs`): its bots played by models stop asking once nobody has for a while (`LLM_IDLE_MS`). */
  private playedAt = 0;
  private playingSince: number | null = null;
  /**
   * For trying things out (testing only, `setPace`): how fast the table's time runs, and whether it is frozen. Every
   * timer the room sets (`later`) and the round's clock (`playedMs`) go by it, so a slowed table is the same table in
   * slow motion: bots think and carry their cards, draws land, the deal and the grace run out, all at `rate`. Frozen,
   * none of that happens, and nothing shows as paused: the people at the table may still play.
   */
  private pace: { speed: Speed; frozen: boolean } = { speed: 1, frozen: false };
  /** The table's own time (ms), which runs at `rate`: what it had run up at the last change of pace, and since when (ms epoch). */
  private paced = { ms: 0, since: Date.now() };
  /** Every timer set and not yet run or called off, to be set again at a change of pace. */
  private readonly timers = new Set<Later>();
  private readonly rng: Rng;
  private readonly deal: typeof deal;
  private readonly schedule: (flush: () => void) => void;
  private readonly hearMs: number;
  private readonly record: RoomOptions['record'];
  private readonly testing: () => boolean;
  private readonly llm: Llm | undefined;
  private readonly changes: { burst: number; rate: number };

  constructor(
    readonly code: string,
    options: RoomOptions = {},
  ) {
    this.rng = options.rng ?? Math.random;
    this.deal = options.deal ?? deal;
    this.schedule = options.schedule ?? setImmediate;
    this.hearMs = options.hearMs ?? 0;
    this.record = options.record;
    this.testing = options.testing ?? testing;
    this.llm = options.llm;
    this.changes = options.changes ?? { burst: CHANGE_BURST, rate: CHANGE_RATE };
  }

  /** Number of live connections. */
  get connected(): number {
    return this.conns.size;
  }

  /** True when no person is in the room any more. Bots do not count. */
  get empty(): boolean {
    return !this.players.some((p) => !p.bot);
  }

  /**
   * Brings `conn` into the room, or re-attaches it to the player its token already is. Whoever is new sits down at
   * once if a seat is free and no round is being played, and otherwise comes in to watch, with a seat only by asking
   * for one (`sit`); with `sit`, they ask at once whatever the table is doing (whoever opens it).
   * Returns an error message on refusal.
   */
  join(conn: Conn, name: string, token: string, sit = false, signed: SignedAs | null = null): string | null {
    const account = signed && kept(signed);
    if (this.conns.has(conn)) this.drop(conn, false);
    // Who someone is goes by their account, signed in, wherever they sign in from (another tab, another device); and
    // otherwise by their token alone. (A name proves nothing: anyone can type one. An account is its cookie's.)
    // Whoever left is gone for good: back, they are someone new. (Only someone away comes back to their seat.)
    let player = (account && this.players.find((p) => p.account?.id === account.id && !gone(p))) || this.players.find((p) => p.token === token && !gone(p));
    const fresh = !player;
    if (!player) {
      // (Whoever sits down at once, below, takes no place among those watching: nobody makes room for them.)
      if ((this.roundOn || this.seatFor() === null) && !this.room(true)) return 'That room is full.';
      player = { id: this.ids++, token, account: null, name, seat: null, queued: null, look: PLAIN_LOOK, score: 0, conn: null, ack: -1, dirty: false, told: 0 };
      this.players.push(player);
    } else if (player.conn) {
      // A second socket as them (another tab or device, or a reconnect racing the old socket's close): newest wins.
      const old = player.conn;
      this.conns.delete(old);
      old.close(ELSEWHERE);
      this.letGo(player); // whatever the old socket was dragging is not in this one's hand
    }
    // Whoever this window was before it was signed in as them, only watching, was them all along: there is one of them.
    const was = this.players.find((p) => p !== player && p.token === token && !gone(p) && !seated(p) && !p.bot);
    if (was) {
      if (was.conn) {
        this.conns.delete(was.conn);
        was.conn.close(ELSEWHERE);
      }
      this.remove(was);
    }
    player.token = token; // this window is them now: its reconnects find them
    // (Come back signed in as someone already seated at the table, in another window, they are nobody here: one hand to an account.)
    const as = seated(player) && this.seatedAs(account, player) ? null : account;
    Object.assign(player, { name, account: as, conn, ack: -1, told: 0 });
    this.conns.set(conn, player);
    this.note(player, { k: 'here' });
    this.social.joined(player, this.players);
    if (fresh && (sit || (!this.roundOn && this.seatFor(player) !== null))) player.queued = ++this.queue;
    this.fill(); // a seat for them if they are waiting for one; cards, if theirs were dealt while they were away
    this.settle();
    this.changed();
    return null;
  }

  /** Any message other than `join`/`create` from a connection that has joined. Unknown connections are ignored. */
  handle(conn: Conn, msg: Exclude<ClientMsg, { t: 'join' | 'create' | 'ping' | 'carry' }>): void {
    const player = this.conns.get(conn);
    if (!player) return;
    // Past the allowance a message is dropped, not the socket closed: the sender is sent the table again, so its window stays
    // right. A dropped intent is answered as a refused one is (its ack moves), or the window would go on showing it played.
    if (msg.t !== 'drag' && msg.t !== 'tried' && msg.t !== 'signal' && !(player.changes ??= bucket(this.changes.burst, this.changes.rate)).take()) {
      if (msg.t === 'intent') player.ack = Math.max(player.ack, msg.seq);
      return this.changed(player);
    }
    switch (msg.t) {
      case 'start':
        return msg.deal ? startSetUp(this.aided(player), msg.deal) : this.start(player);
      case 'go':
        return this.go(player);
      case 'ready': {
        const stage = this.state?.status.at;
        if ((stage !== 'dealing' && stage !== 'ready') || !this.inRound(player) || !!player.ready === msg.on) return;
        player.ready = msg.on;
        return this.changed();
      }
      case 'settings':
        return this.configure(player, msg.patch);
      case 'seats':
        return this.resize(player, msg.step);
      case 'unlisted':
        return this.unlist(player, msg.on);
      case 'intent':
        return void this.intent(player, msg.seq, msg.intent);
      case 'drag':
        return this.dragged(player, msg);
      case 'leave':
        return this.drop(conn, true);
      case 'tried':
        return this.sniped(player, msg.card, msg.seen);
      case 'sniped':
        return;
      case 'sit': {
        // Asking for a seat, or giving it (or a place in the queue) up to watch: oneself, or whoever deals for someone else.
        // (Not someone up for good with cards still lying: until the round is over they are neither playing nor watching. See `out`.)
        const who = msg.id === undefined ? player : this.players.find((p) => p.id === msg.id);
        if (!who || who.bot || who.out || (who !== player && player !== this.host)) return;
        // Someone getting up from their own cards in a round being played stands, and may sit back down until it is over.
        // (Before play opens, or by the word of whoever deals, it is for good: `up`, below.)
        if (who === player && this.holds(who) && hasOpened(this.state!)) {
          if (msg.on) return this.sitBack(who);
          if (who.standing) return;
          who.standing = true;
          this.note(who, { k: 'up', how: 'standing' });
          this.settle(); // (without their say, everyone else may now all be stuck, or all have voted)
          this.quiet(false); // (and without their hand, the table may be jammed)
          return this.changed();
        }
        if (msg.on) {
          if (seated(who) || who.queued !== null) return;
          who.queued = ++this.queue; // behind whoever is waiting already
        } else {
          if (!seated(who) && who.queued === null) return;
          return this.up(who, 'stood'); // (a place among those watching whether or not there is room: `watch`)
        }
        this.fill(); // a seat is theirs at once if there is one; or the one they left is someone's who was waiting
        return this.changed();
      }
      case 'host': {
        // Whoever deals may hand the table on, to a person at it: theirs from then on. (A host who stands up to watch keeps it unless they do.)
        const to = this.players.find((p) => p.id === msg.id);
        if (player !== this.host || !to || to.bot || to.out || !seated(to) || to === this.host) return;
        this.host = to;
        return this.changed();
      }
      case 'kick': {
        // Whoever deals may send a person away, at any time (a round in play too): wherever they are in the room, and whether they are here or away.
        const out = this.players.find((p) => p.id === msg.id);
        if (player !== this.host || !out || out.bot || out === player || out.out === 'kicked') return;
        return this.sendAway(out, 'You were removed from the table by whoever deals.');
      }
      case 'addBot':
        // (A level they are not offered: asked for by hand, and not given.)
        if (!levelsFor(!!player.account?.admin).includes(msg.level)) return;
        return this.addBot(player, msg.level, msg.name, msg.backs, msg.model);
      case 'removeBot':
        return this.removeBot(player, msg.seat);
      case 'reset':
        return this.reset(player);
      case 'redeal':
        // Whoever deals may deal the round over, at any point of it: nothing of it is scored, and everyone who is here now is in it.
        if (player !== this.host || this.phase !== 'playing' || !this.state || this.dealtTo().length < MIN_PLAYERS) return;
        this.stopBots();
        for (const p of this.players) if (p.bot) p.bot.pending = null; // what a bot was about to do was about cards that are gone
        return this.dealOut();
      case 'debugBotOut':
        return botOut(this.aided(player));
      case 'watchBots':
        if (!this.testing()) return;
        if (!msg.on) return void this.botWatchers.delete(conn);
        this.botWatchers.add(conn);
        return this.showBots();
      case 'freeze':
        if (!this.testing()) return;
        return this.setPace({ ...this.pace, frozen: !this.pace.frozen });
      case 'slower':
        if (!this.testing()) return;
        return this.setPace({ ...this.pace, speed: SLOWER[(SLOWER.indexOf(this.pace.speed) + 1) % SLOWER.length]! });
      case 'pace':
        if (!this.testing()) return;
        return this.setPace({ ...this.pace, speed: msg.speed });
      case 'screen':
        return screen(this.aided(player), msg);
      case 'setup':
        return setup(this.aided(player), msg.code);
      case 'botName': {
        // Whoever deals names the bots: any time, like their backs. (Not a name someone at the table has.)
        const bot = this.players.find((p) => p.seat === msg.seat);
        if (player !== this.host || !bot?.bot || this.players.some((p) => p !== bot && p.name === msg.name)) return;
        bot.name = msg.name;
        return this.changed();
      }
      case 'botBack': {
        // Whoever deals dresses the bots: any time, since it changes nothing but how their cards look.
        const bot = this.players.find((p) => p.seat === msg.seat);
        if (player !== this.host || !bot?.bot) return;
        if (!this.dress(bot, { ...bot.look, backs: msg.backs })) return;
        return this.changed();
      }
      case 'pause':
        return this.pause(player, msg.on);
      case 'seat':
        // A seat is a place round the table (and its colour, for whoever has chosen none: `Look.colour`). Only before the first deal (a round's cards go by seat), and only an empty one.
        // (Not for someone without one: a seat is theirs by asking, and by the queue.)
        if (this.phase !== 'lobby' || !seated(player) || this.players.some((p) => p.seat === msg.seat)) return;
        player.seat = msg.seat;
        return this.changed();
      case 'deck':
        if (!this.dress(player, msg.look)) return;
        return this.changed();
      default:
        return this.social.handle(player, this.players, player === this.host, msg);
    }
  }

  /** The socket went away. The player stays where they were and can come back with the same token. */
  disconnect(conn: Conn): void {
    this.drop(conn, false);
  }

  /** The room is being forgotten: stops its timers and its bots. */
  close(): void {
    this.stopRoundTimer();
    this.stopBots();
    this.cancel(this.hostAway?.timer);
    this.hostAway = null;
    this.social.close();
  }

  /**
   * The server is stopping, to start anew (a deploy): the round stands still, with nothing of it on a timer. One being
   * played is paused, by nobody at the table, and anyone in it unpauses it as ever; a deal or a count under way is
   * back to waiting for the dealer's Start; the grace after a call is over, and the round scored. It is as it is kept
   * (`kept`), and as it comes back (`restored`).
   * What anyone had said of a round being played (stuck, or to end it) is unsaid: such a word counts once it is that of
   * everyone here (`settle`), and the windows go, and come back, one at a time. Kept, it would be everyone's as soon as
   * whoever said it was the only one here, and the update would end the round, or turn its stocks over.
   */
  halt(by: UpdatePause = { by: 'update', done: false }): void {
    if (this.phase !== 'playing' || !this.state) return;
    const { at } = this.state.status;
    if (at === 'grace') return this.graceExpired();
    this.backToStart();
    if (at === 'play') {
      this.state = { ...this.state, players: this.state.players.map(({ ending, ...p }) => ({ ...p, stuck: false })) };
      this.log = null; // (it comes back in a server started anew, which has none of it)
      this.stopPlay(by);
    }
    this.changed();
  }

  /**
   * Whatever of the round is on a timer stops, and a deal or a count under way is back to waiting for the dealer's
   * Start: as the server stops for an update (`halt`), and as anyone gets up from their cards in the count (`up`). Who
   * is dealt in then follows as before any Start (rule 1, `dealIn`), and only the dealer's Start counts again.
   */
  private backToStart(): void {
    this.stopRoundTimer();
    const at = this.state?.status.at;
    if (at === 'dealing' || at === 'countdown') this.state = { ...this.state!, status: { at: 'ready' } };
  }

  /** The table as it is now, to keep: see `Kept`. */
  kept(): Kept {
    return {
      v: KEPT,
      code: this.code,
      phase: this.phase,
      round: this.round,
      rounds: this.rounds,
      settings: this.settings,
      capacity: this.capacity,
      ...(this.unlisted ? { unlisted: true } : {}),
      snipes: this.snipes,
      sitting: this.sitting,
      queue: this.queue,
      sittings: this.sittings,
      ids: this.ids,
      state: this.state,
      aside: this.aside,
      startTold: this.startTold,
      social: this.social.kept(),
      players: this.players.map(({ conn, ack, dirty, told, drags, changes, bot, ...p }) => ({ ...p, ...(bot ? { bot: bot.level, ...(bot.llm && { model: bot.llm.model, tally: bot.llm.tally }) } : {}) })),
      host: this.host?.id ?? null,
      played: this.played === null ? null : this.playedMs(),
    };
  }

  /**
   * Whether whoever `conn` is is the one person in the room, with bots: nobody else at the table or watching, here or
   * away, or gone with cards of theirs still lying. The table is then nobody else's to come back to.
   */
  alone(conn: Conn): boolean {
    const player = this.conns.get(conn);
    return !!player && !this.players.some((p) => !p.bot && p !== player);
  }

  /**
   * Whoever `conn` is takes the table away, to play it on in a window of their own (client/local.ts): only the one
   * person in the room, with bots (`alone`). With anyone else there it stays, and this is null. Taken, it is as it is
   * kept, and over here: nobody is at it (`empty`), nothing of it runs, and its round is told to nobody.
   */
  carried(conn: Conn): Kept | null {
    const player = this.conns.get(conn);
    if (!player || !this.alone(conn)) return null;
    const kept = this.kept();
    this.close();
    this.conns.clear();
    this.players = [];
    return { ...kept, rounds: kept.rounds.map(told(player)) }; // (its lines' handles as they would be told to them here)
  }

  /**
   * The table that was kept, back in a server started anew: everyone where they were and away (each comes back to
   * their place by their token, signed in or not), the bots with nothing in mind, and the round stopped (`halt`).
   * One kept by a server from before is upgraded first (`UPGRADES`); null for one that cannot be (`KEPT`).
   */
  static restored(kept: Kept, options: RoomOptions = {}): Room | null {
    for (let up = UPGRADES[kept.v]; up; up = UPGRADES[kept.v]) kept = { ...up(kept), v: kept.v + 1 };
    if (kept.v !== KEPT) return null;
    const room = new Room(kept.code, options);
    room.phase = kept.phase;
    room.round = kept.round;
    room.rounds = kept.rounds;
    room.settings = kept.settings;
    room.capacity = kept.capacity;
    room.unlisted = kept.unlisted ?? false;
    room.social.restore(kept.social);
    room.snipes = kept.snipes;
    room.sitting = kept.sitting;
    room.queue = kept.queue;
    room.sittings = kept.sittings;
    room.ids = kept.ids;
    room.state = kept.state;
    room.aside = kept.aside;
    // (A bot whose model is not to be had here, as at a table taken offline, plays on as the built-in bot of its pace.)
    const asked = (model: string | undefined) => (model !== undefined && options.llm?.can(model) ? model : undefined);
    // (What it had run up in a round being played is that round's still: it goes on, and is kept with it whole.)
    const again = (level: BotLevel, model?: string, tally?: Tally) => {
      const bot = newBot(level, model);
      if (bot.llm && tally) bot.llm.tally = tally;
      return bot;
    };
    room.players = kept.players.map(({ bot, model, tally, ...p }): Player => ({ ...p, conn: bot ? BOT_CONN : null, ack: -1, dirty: false, told: 0, ...(bot ? { bot: again(bot, asked(model), tally) } : {}) }));
    room.host = room.players.find((p) => p.id === kept.host) ?? null;
    room.startTold = kept.startTold;
    room.played = kept.played;
    room.halt({ by: 'update', done: true }); // (back with the table: the update is over)
    room.back = true;
    room.dealIn(); // (everyone is away now: before the dealer's Start, rule 1 puts their hands aside)
    return room;
  }

  /** Sends every player who is owed one their latest snapshot. Runs once per event-loop turn. */
  flush(): void {
    this.flushScheduled = false;
    for (const p of this.players) {
      if (!p.dirty) continue;
      p.dirty = false;
      // (One snapshot that fails costs nobody else theirs, and leaves its rounds still to send.)
      guard(`table ${this.code}`, () => {
        p.conn?.send({ t: 'state', rev: this.rev, ack: p.ack, room: this.view(p) });
        p.told = this.rounds.length;
      });
    }
  }

  /** The room as the home page lists it, for anyone: see `TableSummary`. */
  /** Whether someone signed in as `account` is here just now (seated or watching, with a window open), their page not private. */
  hasHere(account: string): boolean {
    return this.players.some((p) => p.account?.id === account && !p.account.private && p.conn && !gone(p) && !p.bot);
  }

  summary(): TableSummary {
    return {
      code: this.code,
      names: this.table.filter(taking).map((p) => p.name),
      seats: this.capacity,
      watching: this.players.filter((p) => !seated(p) && p.conn).length,
      round: this.round,
      playing: this.phase === 'playing',
    };
  }

  // ------------------------------------------------------------ internals

  /**
   * A host who is away keeps the table, and nobody stands in for them: what only the host may do waits. Back within
   * `HOST_AWAY_MS` (a reload, a tunnel, a locked phone), it is theirs as it was. Away that long, or gone (left, their
   * cards still lying in a round not over), they have lost it: it falls to its heir, as when a host leaves outside a
   * round, and is theirs for good; with nobody at the table here to have it, to whoever at it is next here (still the
   * host's, if that is them: nobody took it). Kept at every change (`changed`), so the time runs however the table
   * comes to have a host who is away (their window going, a server started anew, a host leaving it to someone away),
   * and its timer only while someone is here to have it: a table nobody is at runs none.
   */
  private keepHost(): void {
    if (!this.host || this.host.conn) {
      this.cancel(this.hostAway?.timer);
      this.hostAway = null;
      return;
    }
    const away = (this.hostAway ??= { since: this.tableMs(), timer: null });
    const heir = this.heir();
    const left = away.since + HOST_AWAY_MS - this.tableMs();
    if (heir?.conn && left > 0 && !gone(this.host)) {
      away.timer ??= this.later(left, () => {
        away.timer = null;
        this.changed();
      });
      return;
    }
    this.cancel(away.timer);
    away.timer = null;
    if (heir?.conn) [this.host, this.hostAway] = [heir, null];
  }

  /** Table settings belong to whoever may deal, and stand still while a round is on. Anyone else is ignored. */
  private configure(player: Player, patch: Partial<TableSettings>): void {
    if (player !== this.host || this.phase === 'playing') return;
    this.settings = { ...this.settings, ...patch };
    this.changed();
  }

  /**
   * One seat more or fewer, for whoever may deal and between rounds, like the settings. Never fewer than are taken
   * (nobody is stood up: lowered, it only leaves fewer to be had), nor than a round needs, nor more than the table
   * seats; raised, the queue sits down.
   */
  private resize(player: Player, step: 1 | -1): void {
    if (player !== this.host || this.phase === 'playing') return;
    const to = Math.min(MAX_PLAYERS, Math.max(fewestSeats(this.seats), this.capacity + step));
    if (to === this.capacity) return;
    this.capacity = to;
    this.fill();
    this.changed();
  }

  /** On or off the home page's list: for whoever may deal, like the seats, but at any time, a round on or not. */
  private unlist(player: Player, on: boolean): void {
    if (player !== this.host || on === this.unlisted) return;
    this.unlisted = on;
    this.changed();
  }

  private start(player: Player, rng: Rng = this.rng, rig?: (dealt: GameState) => GameState): void {
    // Only people who are here get cards. Someone away keeps their seat and score and sits the round out.
    if (player !== this.host || this.phase === 'playing' || this.dealtTo().length < MIN_PLAYERS) return;
    this.round++;
    this.dealOut(rng, rig);
  }

  /**
   * The cards of the round are dealt to everyone who is here: at Start in the lobby or on the score sheet, and when
   * whoever deals says to deal it over. Never otherwise: whoever sits down (or comes back) after the deal but before
   * the dealer has said Start is dealt into it as it lies (`fill`). (`rng`, `rig`: for trying things out, server/aids.ts.)
   */
  private dealOut(rng: Rng = this.rng, rig?: (dealt: GameState) => GameState): void {
    // The cards of whatever round there was are gone with it. So whoever was up from theirs is where they chose to be
    // (rule 4), and with no round on the queue sits down. Done here, where a round is replaced, and in `settle`, where
    // one ends: the only two places a round goes away, so that no caller has to remember.
    this.state = null;
    this.sendOff();
    this.aside = [];
    this.seatQueue();
    const dealt = this.dealtTo().filter(seated); // (all of them, now that the queue has sat down)
    this.snipes = [];
    this.past = null;
    this.took.clear();
    this.log = null;
    for (const p of this.players) {
      delete p.ready;
      delete p.acted; // (whatever they did was with cards that are gone)
    }
    for (const p of this.players) this.draw(p); // (whoever is on a lot with nothing drawn: dealt in or not, here or away)
    this.state = this.deal(dealt.map((p) => p.seat), rng);
    if (rig) this.state = rig(this.state);
    this.phase = 'playing';
    this.pausedBy = null;
    this.played = 0; // the clock starts on the word NERTZ!
    this.playedAt = 0;
    this.playingSince = null;
    // The deal is a phase of its own: the engine refuses every intent and shows nobody a face until this fires.
    this.timeRound(DEAL_MS, () => this.dealt());
    this.changed();
  }

  /** The deal timer fired: the work piles show their tops, and the table waits (for as long as it takes) for the dealer to press Start. */
  private dealt(): void {
    if (this.phase !== 'playing' || !this.state) return;
    this.state = finishDeal(this.state);
    this.changed();
  }

  /**
   * Whoever may deal says "1, 2, 3...": only once the cards are dealt and the table is waiting, and while enough of
   * those dealt in still play their cards (here or away: someone away may be back, someone up from theirs will not
   * be). Too few, and the table waits for whoever sits down next, who is dealt in (`fill`). Anyone else, any other
   * time, is ignored.
   */
  private go(player: Player): void {
    if (player !== this.host || this.state?.status.at !== 'ready' || this.players.filter((p) => this.inRound(p)).length < MIN_PLAYERS) return;
    this.state = startCountdown(this.state);
    this.aside = []; // (from here on nobody sits down at a hand)
    this.timeRound(START_MS, () => this.opened());
    this.changed();
  }

  /** "...NERTZ!": play opens, and everyone's next snapshot (one flush) shows the nertz tops. */
  private opened(): void {
    if (this.phase !== 'playing' || !this.state) return;
    this.state = openPlay(this.state);
    this.log = { dealt: this.state, events: [], bytes: 0 };
    // Told once a round, where the chat is: not again if the round is dealt over and started anew.
    if (this.startTold !== this.round) this.social.tell(this.players, { k: 'started', round: (this.startTold = this.round) });
    this.played = 0;
    this.playedAt = 0;
    this.playingSince = Date.now();
    // Rule 2 (see `who is where`): whoever is still away as play opens is stood up; they watch, their score kept, and
    // may take a seat again once back. (Not the first time after a restart: everyone came back away, and their windows
    // may not have found it yet. Nor with nobody here at all: then the round waits for them, `settle`.)
    const away = this.table.filter((q) => taking(q) && !q.conn);
    if (!this.back && this.table.some((q) => !q.bot && q.conn)) for (const p of away) this.up(p, 'stood');
    this.back = false;
    // Play is open: the bots start looking at their cards now, like everyone else.
    for (const p of this.players) if (p.bot && this.inRound(p)) this.wake(p, true);
    this.settle();
    this.changed();
  }

  /**
   * Was `victim` sniped with `card` in hand? The one judge of it (`snipedBy`), asked of the pile at `slot` for a move
   * refused on arrival there, and of every pile for a card its window put back, wherever it was let go (`seen`: each
   * pile's top a moment before the card was taken up, shared/tops.ts `PICKUP_GRACE`). Only while the card is in their
   * hand, and never of a card played before `took` says, whatever the window says. Counted once for each card that
   * did it, shown with the round's scores, and told to everyone in the room at once, and where the chat is.
   * A window has one say of each card it takes up (`took`), and of no more piles than the round has: what it says is
   * written in the round's log, which is not a window's to fill.
   */
  private sniped(victim: Player, card: string, seen: (string | null)[], at?: number): void {
    if (this.phase !== 'playing' || !this.state || !taking(victim)) return;
    const { state } = this;
    const hold = this.took.get(victim.seat);
    if (!hold || state.players.find((p) => p.seat === victim.seat)?.holding !== card) return;
    const took = hold.tops;
    if (at === undefined) {
      if (hold.tried) return;
      hold.tried = true;
      this.note(victim, { k: 'tried', held: card, seen: seen.slice(0, state.slots.length) });
    }
    // Of the two tops, the window's and the server's own, the later: whatever lies above it was played since.
    const since = (i: number): string | null => {
      const cards = state.slots[i]?.cards ?? [];
      const told = seen[i] ?? null;
      const known = took[i] ?? null;
      return cards.findIndex((c) => c.id === known) > cards.findIndex((c) => c.id === told) ? known : told;
    };
    const judge = (i: number) => snipedBy(state, victim.seat, card, i, since(i));
    const slot = at ?? state.slots.findIndex((_, i) => judge(i));
    const snipe = slot < 0 ? null : judge(slot);
    this.note(victim, { k: 'judged', held: card, took: took.map((c) => c ?? null), ...(at === undefined ? {} : { at }), snipe: snipe && { by: snipe.by, sniperCard: snipe.card } });
    if (!snipe || this.snipes.some((s) => s.of === victim.seat && s.card === snipe.card)) return;
    this.snipes.push({ by: snipe.by, of: victim.seat, card: snipe.card });
    const msg: ServerMsg = { t: 'snipe', by: snipe.by, of: victim.seat };
    for (const p of this.players) p.conn?.send(msg);
    const by = this.players.find((p) => p.seat === snipe.by);
    if (by) this.social.tell(this.players, { k: 'sniped', by: named(by), of: named(victim) });
  }

  private pastOf(game: GameState): ReturnType<typeof pastTops> {
    return (this.past ??= pastTops(game, PICKUP_GRACE + HOLD_LAG_MS));
  }

  /** How fast the table's time runs just now: 1 but where testing has slowed it (`pace`); 0 frozen. */
  private get rate(): number {
    return this.pace.frozen ? 0 : this.pace.speed;
  }

  /** The table's time, ms: the clock every timer goes by (`later`). Real time, but for a table slowed or frozen (`pace`). */
  private tableMs(): number {
    return this.paced.ms + (Date.now() - this.paced.since) * this.rate;
  }

  /** Every timer the room sets: `fn` runs once `ms` of the table's time has gone (`tableMs`), guarded (see server/guard.ts), and the timer never holds the process open. */
  private later(ms: number, fn: () => void): Later {
    const timer: Later = { due: this.tableMs() + ms, fn, handle: null };
    this.timers.add(timer);
    this.arm(timer);
    return timer;
  }

  /** Sets the timeout that runs `timer` when the table's time reaches it; none while the table is frozen. */
  private arm(timer: Later): void {
    if (timer.handle) clearTimeout(timer.handle);
    timer.handle = null;
    if (this.rate === 0) return;
    timer.handle = setTimeout(() => {
      this.timers.delete(timer);
      guard(`table ${this.code}`, timer.fn);
    }, Math.max(0, (timer.due - this.tableMs()) / this.rate));
    timer.handle.unref?.();
  }

  /** Calls `timer` off: it never runs. */
  private cancel(timer: Later | null | undefined): void {
    if (!timer) return;
    if (timer.handle) clearTimeout(timer.handle);
    this.timers.delete(timer);
  }

  /**
   * For trying things out: the table's time is frozen or let go (`freeze`), or made slower (`slower`: 1, then ½, then
   * ¼, then 1 again). The round's clock and the table's time keep what they have run up, and every timer is set again
   * to run when the table's time reaches it at the new rate.
   */
  private setPace(pace: { speed: Speed; frozen: boolean }): void {
    if (this.playingSince !== null) [this.played, this.playingSince] = [this.playedMs(), Date.now()];
    this.paced = { ms: this.tableMs(), since: Date.now() };
    this.pace = pace;
    for (const timer of this.timers) this.arm(timer);
    this.changed();
  }

  /** The round's timed status lasts `ms`, then `fn` moves it on. Whatever was timed before is called off. */
  private timeRound(ms: number, fn: () => void): void {
    this.stopRoundTimer();
    this.roundTimer = {
      endsAt: this.tableMs() + ms,
      fn,
      handle: this.later(ms, () => {
        this.roundTimer = null; // (a timer called off never fires: one that fires is this one)
        fn();
      }),
    };
  }

  private stopRoundTimer(): void {
    this.cancel(this.roundTimer?.handle);
    this.cancel(this.hearTimer);
    this.cancel(this.quietTimer);
    this.roundTimer = this.hearTimer = this.quietTimer = null;
  }

  /**
   * A card was taken up, put down or put back, or play went on after a pause: the table's quiet starts again, and once
   * it has lasted `QUIET_MS` the room asks whether it is jammed (`settle`, `quiet`). Only while the round is played and
   * not paused. Not `again`: a draw, a vote, or a hand no longer played (its player up from it) starts it if it is not
   * running, and leaves it be if it is (a draw changes nothing of whether the table is jammed, and bots draw on and on
   * at a dead one).
   */
  private quiet(again = true): void {
    if (!again && this.quietTimer) return;
    this.cancel(this.quietTimer);
    this.quietTimer = null;
    if (this.phase !== 'playing' || !this.state || !isLive(this.state) || this.pausedBy) return;
    this.quietTimer = this.later(QUIET_MS, () => {
      this.quietTimer = null;
      if (this.phase !== 'playing' || !this.state || this.pausedBy) return;
      this.settle(true);
      this.changed();
    });
  }

  /**
   * The windows a call by `caller` has yet to reach, once it is made: everyone else who plays the round from a window of
   * their own (here, sitting at their cards, a person). The round waits for them to say they have it, or `hearMs`.
   */
  private listening(caller: Player): number[] {
    return this.hearMs > 0 ? this.table.filter((p) => p !== caller && playing(p) && !p.bot && p.conn).map((p) => p.seat) : [];
  }

  /** The one way anything is played: a person's intent off their socket, or a bot's. Was it accepted? (A bot goes by the answer; a person hears in their next snapshot.) */
  private intent(player: Player, seq: number, sent: Extract<ClientMsg, { t: 'intent' }>['intent']): boolean {
    if (seq <= player.ack) return false; // duplicate or out of order: already answered
    player.ack = seq;
    if (this.phase !== 'playing' || !this.state || (this.pausedBy && sent.k !== 'end')) return this.changed(player), false; // while paused, only the vote to end the round
    // Who a call has yet to reach is the room's to say, whoever sent it.
    const intent: Intent = sent.k === 'nertz' ? { k: 'nertz', unheard: this.listening(player) } : sent;
    const now = this.playedMs();
    const result = applyIntent(this.state, at(player), intent, now);
    if (taking(player)) this.logged(intentEntry(this.state, now, at(player), intent, result)); // (someone with no hand: nothing of theirs is the round's)
    if (result.ok && intent.k === 'hold') this.took.set(at(player), { tops: this.pastOf(this.state).then(), tried: false });
    if (result.ok && intent.k !== 'heard') this.sitBack(player); // playing is sitting back down (hearing a call is not)
    if (result.ok && intent.k !== 'heard' && intent.k !== 'stuck' && intent.k !== 'end') player.acted = true; // (a vote is not playing one's cards)
    if (result.ok && !player.bot && intent.k !== 'heard') this.playedAt = now;
    if (!result.ok && intent.k === 'move' && intent.to.k === 'slot') this.sniped(player, intent.cardId, [], intent.to.i); // (a race lost on the way here)
    // A refused drop still empties the hand (see `refused`), which everyone sees and which can end the grace window.
    // And a group whose time has come is down whether or not the intent is taken: its sender's window has it down already.
    const next = result.ok ? result.state : refused(landed(this.state, now), at(player), intent);
    if (next === this.state) return this.changed(player), false; // rejected: only the sender needs to hear (its ack moved)
    const called = next.status.at === 'grace' && this.state.status.at !== 'grace';
    this.state = next;
    // Nertz is called: the round waits (at most GRACE_MS) for the players the engine left in grace, and (at most
    // `hearMs`) for the call to reach the windows it has not yet. This is the one way into grace (bots and the aids' `botOut`
    // call Nertz through `intent` too), so the grace window is timed here and nowhere else.
    if (called) {
      this.timeRound(GRACE_MS, () => this.graceExpired());
      if (yetToHear(next).length > 0) this.hearTimer = this.later(this.hearMs, () => this.hearingOver());
    }
    this.settle();
    if (result.ok) this.quiet(intent.k !== 'draw' && intent.k !== 'stuck' && intent.k !== 'end' && intent.k !== 'heard');
    this.changed();
    return result.ok;
  }

  /**
   * A player reports where the card in their hand is. Purely for show: it is
   * forwarded to everyone else at the table with the seat stamped on, and
   * nothing is kept, checked against the rules or put in a snapshot. It is
   * forwarded only while the game says that player is holding that very card
   * (their `hold` came down the same socket just before), so nobody can make
   * a card fly that is not in their hand; and only DRAG_RATE times a second.
   */
  private dragged(player: Player, where: { t: 'drag' } & DragAt): void {
    if (this.phase !== 'playing' || this.pausedBy || !taking(player) || this.state?.players.find((p) => p.seat === player.seat)?.holding !== where.id) return;
    if (!(player.drags ??= bucket(DRAG_BURST, DRAG_RATE)).take()) return;
    const msg: ServerMsg = { t: 'drag', seat: player.seat, id: where.id, w: where.w, h: where.h, p: where.p };
    for (const p of this.players) if (p !== player) p.conn?.send(msg);
  }

  /**
   * After anything that can end the round or complete an "everyone is stuck"
   * vote. Once it is over, however it ended, it is scored. `quiet`: the table has
   * been quiet a while (`QUIET_MS`), and is asked whether it is jammed whoever
   * has said they are stuck.
   */
  private settle(quiet = false): void {
    if (this.phase !== 'playing' || !this.state) return;
    // A round being played that none of its people is here for, however the last of them went (a line lost, left,
    // sent away, stood up) or play opened on nobody, waits for them: paused, in the name of one who is away. Nor is any
    // vote of it complete without one of them. Otherwise its bots would play it out, or turn its stocks over, against
    // hands nobody holds, and it would be scored and recorded so. It is a pause like one of theirs: back, they unpause
    // it, as anyone in the round does. A round with someone of its own still here goes on.
    const ours = this.players.filter((p) => !p.bot && this.inRound(p));
    const waitsFor = ours.some((p) => p.conn) ? undefined : ours[0];
    if (waitsFor && !this.pausedBy && isLive(this.state)) this.stopPlay({ by: 'player', player: waitsFor });
    // Who has a say in its votes: whoever plays it and is here (not anyone away, standing, or up from their cards). A
    // bot goes along with ending it. And the table is jammed when no hand that is played (here or away) can get
    // anywhere: cards lying where someone got up from them will never be moved, nor will a standing player's be unless
    // they sit back down, which a jam no longer waits for. (With nobody left playing it at all, that is at once; and so
    // it is once every person dealt into it is up from their cards for good: the bots would play it out against hands
    // nobody holds.)
    const people = this.table.filter((p) => !p.bot && this.holds(p));
    const played = people.length > 0 && !people.some(taking) ? [] : this.table.filter(playing);
    const here = waitsFor ? [] : played.filter((p) => p.conn);
    // A group whose time has come is down first, as before an intent: nothing may have been played since, and the end
    // of the round puts back on the stock only what is still in flight.
    const now = this.playedMs();
    const landing = landed(this.state, now);
    // Asked unbidden, it leaves be a table where a hand played has its nertz pile empty: that player has Nertz to call,
    // and a jam must not cut the call off. (Said stuck, they have had their say.)
    const calling = emptied(landing);
    const how = { k: 'settled' as const, jam: quiet && !played.some((p) => calling.includes(p.seat)), played: played.map((p) => p.seat), here: here.map((p) => p.seat), people: here.filter((p) => !p.bot).map((p) => p.seat) };
    this.state = settled(landing, how);
    if (this.state !== landing) this.logged([now, null, how]);
    const { status } = this.state;
    // (A round ended without a call, by a jam or a vote, is over at once: nobody was in grace.)
    if (status.at !== 'over') return;
    this.stopRoundTimer();
    const out = wentOut(this.state);
    // Scored (rule 3, see `who is where`): a hand whose player did something with it. One nobody touched (away since
    // the deal, or idle) was nobody's round: it has no line on the sheet, so it costs them nothing and is not among
    // their rounds, and no record keeps it (nor any snipe of it).
    const scored = scoreRound(this.state).flatMap((s) => {
      const p = this.players.find((q) => q.seat === s.seat); // (a hand is always someone's: the player stays listed, `out`, until the round is over)
      return p?.acted ? [{ s, p }] : [];
    });
    const scores = scored.map(({ s, p }) => {
      const called = out.includes(s.seat) ? 1 : 0;
      p.score += s.delta;
      p.rounds = (p.rounds ?? 0) + 1;
      p.calls = (p.calls ?? 0) + called;
      return { ...s, id: p.id, name: p.name, ...(p.account && !p.account.private ? { handle: p.account.handle, account: p.account.id } : {}), total: p.score, rounds: p.rounds, calls: p.calls, look: p.look };
    });
    const inScore = new Set(scored.map(({ s }) => s.seat));
    const sniped = this.snipes.filter((s) => inScore.has(s.by) && inScore.has(s.of)); // (a snipe is between two hands scored)
    const pairs = new Map<string, { by: number; of: number; n: number }>();
    for (const s of sniped) {
      const pair = pairs.get(`${s.by}>${s.of}`) ?? { by: s.by, of: s.of, n: 0 };
      pair.n++;
      pairs.set(`${s.by}>${s.of}`, pair);
    }
    const snipes = [...pairs.values()].sort((a, b) => b.n - a.n || a.by - b.by || a.of - b.of);
    this.stopClock();
    const ms = this.played ?? 0;
    this.rounds = withRounds(this.rounds, [{ round: this.round, ms, end: status.end, scores, ...(snipes.length ? { snipes } : {}) }]);
    this.phase = 'results';
    this.pausedBy = null;
    this.stopBots();
    // (With none played, the round is told all the same, and kept nowhere: see `RoundRecord.hands`.)
    const asked = (p: Player | undefined) => (p?.bot?.llm ? { llm: stats(p.bot.llm.model, p.bot.llm.tally) } : {});
    const hands = scored.map(({ s, p }) => ({ ...s, player: p.id, name: p.name, account: p.account?.id ?? null, bot: p.bot?.level ?? null, ...asked(p), out: p.out ?? null }));
    const whose = (seat: number) => this.players.find((p) => p.seat === seat);
    const log = this.log && { dealt: this.log.dealt, events: this.log.events, size: this.log.dealt.players.length, seats: this.log.dealt.players.map(({ seat }) => ({ seat, account: whose(seat)?.account?.id ?? null, bot: whose(seat)?.bot?.level ?? null, ...asked(whose(seat)) })) };
    this.log = null;
    // (Handed over with each card named by its face, in the log and the snipes alike: play is over, and nothing is hidden.)
    const names = faces(this.state);
    this.record?.({ game: this.sitting, code: this.code, number: this.round, end: status.end, ms, hands, snipes: renamed(sniped, names), reshuffles: this.state.reshuffles, ...(log ? { log: renamed(log, names) } : {}) });
    this.sendOff();
    this.fill(); // the round is over: whoever waited for a seat sits down, as far as there are seats
    this.social.tell(this.players, roundOver(this.round, this.lastRound!));
  }

  /**
   * Anyone in the round may pause it while it is being played (not once Nertz is called). Cards in hand go back, and
   * the bots stop. Anyone in the round unpauses it, and so does the host, who may be watching.
   */
  private pause(player: Player, on: boolean): void {
    if (!this.state || !(this.inRound(player) || (!on && player === this.host))) return;
    if (on) {
      if (this.pausedBy || !isLive(this.state)) return;
      this.stopPlay({ by: 'player', player });
    } else {
      if (!this.pausedBy) return;
      this.pausedBy = null;
      this.note(null, { k: 'resumed' });
      this.playingSince = Date.now();
      this.quiet();
      for (const p of this.players) if (p.bot && this.inRound(p)) this.wake(p);
    }
    this.changed();
  }

  /** Written in the round's log (server/roundlog.ts), at what its clock reads: something of `whose` (their seat's; the table's, with nobody), which is not an intent the engine was just given (`intent` writes those, at the time it gave it). */
  private note(whose: Player | null, did: Entry[2]): void {
    if (whose && !seated(whose)) return; // (someone watching: nothing of theirs is the round's)
    this.logged([this.playedMs(), whose?.seat ?? null, did]);
  }

  /** The one way the round's log is written: `entry` goes at its end, unless that takes the log past LOG_BYTES, when the log is dropped. */
  private logged(entry: Entry): void {
    if (!this.log) return;
    this.log.bytes += JSON.stringify(entry).length;
    if (this.log.bytes > LOG_BYTES) this.log = null;
    else this.log.events.push(entry);
  }

  /** A round trip to `conn`'s window and back took `ms` (server/index.ts): noted in the round being played, of whoever sits there. */
  lagged(conn: Conn, ms: number): void {
    const player = this.conns.get(conn);
    if (player) this.note(player, { k: 'lag', ms });
  }

  /** What the round's clock reads: how long the round has been played, not counting time paused. A draw is timed by it (`PlayerState.draw`). */
  private playedMs(): number {
    return (this.played ?? 0) + (this.playingSince === null ? 0 : (Date.now() - this.playingSince) * this.rate);
  }

  /** The one way a round being played is paused, by `by`: its clock stops, cards in hand go back, and the bots wait (and the groups in flight, which go by that clock). */
  private stopPlay(by: Paused): void {
    this.pausedBy = by;
    this.stopClock();
    this.note(by.by === 'player' ? by.player : null, { k: 'paused' });
    this.quiet(); // (paused: called off)
    for (const p of this.players) this.letGo(p);
    this.stopBots();
  }

  /** The round's clock stops (a pause, or the end of the round), keeping what it has run up. */
  private stopClock(): void {
    if (this.playingSince !== null) this.played = this.playedMs();
    this.playingSince = null;
  }

  private graceExpired(): void {
    if (this.phase !== 'playing' || !this.state) return;
    this.state = expireGrace(this.state);
    this.note(null, { k: 'expired' });
    this.settle();
    this.changed();
  }

  /** The call has waited as long as it waits to be heard: every window that has not said it has it is taken to have. */
  private hearingOver(): void {
    this.hearTimer = null;
    if (this.phase !== 'playing' || !this.state || yetToHear(this.state).length === 0) return; // (every window has said)
    this.note(null, { k: 'unheard' });
    for (const seat of yetToHear(this.state)) this.heard(seat);
    this.settle();
    this.changed();
  }

  /** The call has reached `seat`'s window, or it never will now: no card it takes up from now on is in hand at the call. */
  private heard(seat: number): void {
    const result = applyIntent(this.state!, seat, { k: 'heard' });
    if (!result.ok) return;
    this.state = result.state;
    this.logged([this.playedMs(), seat, { k: 'heard' }]);
  }

  /**
   * The player's connection is gone, or they are getting up from their cards: a card in their hand is put back, which
   * also cuts them off if they were in grace, and a call is not waited for in a window that is no longer theirs.
   */
  private letGo(player: Player): void {
    if (this.phase !== 'playing' || !this.state || !taking(player)) return;
    const result = applyIntent(this.state, at(player), { k: 'release' });
    if (result.ok) this.state = result.state;
    if (result.ok) this.note(player, { k: 'release' });
    this.heard(at(player));
  }

  private drop(conn: Conn, leaving: boolean): void {
    const player = this.conns.get(conn);
    if (!player) return;
    this.conns.delete(conn);
    player.conn = null;
    if (leaving) return this.up(player, 'left');
    // Away for now: they stay where they were, seat and all. Before the dealer's Start their hand is put aside (rule 1),
    // and back by then they are at it again; still away as play opens, they are stood up (rule 2).
    this.note(player, { k: 'away' });
    this.letGo(player);
    this.dealIn();
    this.social.away(player, this.players);
    this.settle(); // the remaining connected players may now all be stuck
    this.changed();
  }

  // ------------------------------------------------------------ who is where
  //
  // What is known of anyone at a table is three facts, and all an event does is record one:
  //   here or away      `conn`: a window of theirs comes (`join`) or goes (`drop`). After a restart everyone is away,
  //                     and the table knows it is back from one until play next opens (`back`).
  //   chose to watch    `standing`, for now: their own word once play is open, theirs to take back (`sit`, or playing
  //                     a card). `out: 'stood'`, for good: their own word otherwise, or that of whoever deals (`sit`),
  //                     or rule 2 (`up`).
  //   left for good     `out: 'left'`, or `'kicked'` by whoever deals (`up`).
  // Whether anyone is in a round, keeps their seat, or is scored follows from four rules, each applied in one place:
  //   1. Dealt in: before the dealer's Start, a round's hands are exactly those of whoever plays at the table and is
  //      here (`dealIn`). Away, standing up or gone, their hand is put aside; back, they have it again. From Start on
  //      the hands on the table are the round's, whatever becomes of their players.
  //   2. Seat kept: whoever is at the table but away as play opens is stood up to watch, their score kept (`opened`).
  //      (Not the first time after a restart, when everyone came back away; nor with nobody here, when it waits.)
  //   3. Scored: a hand is scored, recorded and counted among its player's rounds only if they did something with it
  //      (`acted`; `settle`). One nobody touched was nobody's round: an idle hand is as good as an away one.
  //   4. Up from the table: whoever chose to watch or left plays no more of the round (`playing`); up for good, they take
  //      no seat (`taking`), and are where they chose to be (watching, or off the list) once no cards of theirs
  //      lie in a round not over (`sendOff`): at once with none, or before Start, when theirs are put aside (rule 1);
  //      otherwise when it is over, or dealt over, and their cards lie until then, scored as they lie (rule 3). Up for
  //      now, they are watching when it is over, unless they sat back down. Getting up from cards in the count takes
  //      it back to before Start (`up`), so up for good or for now, nobody is ever up with cards of theirs in it.

  /** Those at the table, in seat order. */
  private get table(): Seated[] {
    return this.players.filter(seated).sort((a, b) => a.seat - b.seat);
  }

  /** The table's seats, and how many are taken: the one count every way of sitting down goes by (`seatFor`, a deal over, `resize`). */
  private get seats(): Seats {
    return { of: this.capacity, taken: this.players.filter(taking).length };
  }

  /**
   * Who a deal now would give cards to (`dealOut`): whoever plays at the table and is here (rule 1: not anyone up from
   * their cards, for good or for now, who give their seats up as the round goes, rule 4); and as many of those waiting
   * for a seat who are here as the seats left then hold, first come first (`seatQueue`). Asked before anyone is moved,
   * so that a deal refused changes nothing (Start, a deal over), and by the deal itself once they are.
   */
  private dealtTo(): Player[] {
    const staying = this.table.filter(playing);
    // One seat to an account, as `seatQueue` has it: against those seated, and among those waiting (the first of its windows).
    const accounts = new Set(staying.flatMap((p) => (p.account ? [p.account.id] : [])));
    const waiting = this.players
      .filter((p) => p.queued !== null && p.conn)
      .sort((a, b) => a.queued! - b.queued!)
      .filter((p) => {
        if (!p.account) return true;
        if (accounts.has(p.account.id)) return false;
        accounts.add(p.account.id);
        return true;
      });
    return [...staying.filter((p) => p.conn), ...waiting.slice(0, Math.max(0, this.capacity - staying.length))];
  }

  /** Are cards of `p`'s in a round that is not over, dealt into the one now on the table? (Played by them, or lying there: see `out`.) What `sendOff` waits for. */
  private holds(p: Player): boolean {
    return this.phase === 'playing' && seated(p) && !!this.state?.players.some((g) => g.seat === p.seat);
  }

  /** Does `p` play the round that is on: dealt into it, and not up from their cards? (The rule is the engine's, `inRound`: the window asks it too.) */
  private inRound(p: Player): boolean {
    return this.phase === 'playing' && !!this.state && inRound(this.state, at(p));
  }

  /** Is a round being played (the count, and play)? Not: the lobby, the score sheet, or cards dealt that nobody has played yet. */
  private get roundOn(): boolean {
    const stage = this.state?.status.at;
    return stage === 'countdown' || stage === 'play' || stage === 'grace';
  }

  /** Are the cards on the table dealt, and none of them played: the deal, and the wait for the dealer's Start? */
  private get unplayed(): boolean {
    return this.phase === 'playing' && !!this.state && beforeStart(this.state);
  }

  /**
   * Is there room for one more without a seat? If not, someone without one whose window is long gone gives up their
   * place (never the host). For someone new (`fresh`), failing that, whoever came last of those here only watching is
   * sent away: never anyone waiting for a seat, signed in, or the host. (So windows that only watch, however many,
   * never shut the table to anyone else.)
   */
  private room(fresh = false): boolean {
    const seatless = this.players.filter((p) => !seated(p));
    if (seatless.length < MAX_WATCHERS) return true;
    const away = seatless.find((p) => !p.conn && p !== this.host);
    if (away) {
      this.remove(away);
      return true;
    }
    const last = fresh && seatless.findLast((p) => p.queued === null && !p.account && p !== this.host);
    if (last) this.sendAway(last, 'The table filled up: your place watching went to someone new.');
    return !!last;
  }

  /** Sends `p` away for good (`up`), and their window, if open, home with `why` (it does not come straight back). */
  private sendAway(p: Player, why: string): void {
    const theirs = p.conn;
    if (theirs) {
      this.conns.delete(theirs);
      p.conn = null;
    }
    this.up(p, 'kicked');
    theirs?.close(why);
  }

  /**
   * The seat for `p` to take: the one they had in the last round if nobody has it (their colour, and their place), or
   * else the lowest free one; null when the table is full (no seat of `seats` free). A bot, new, has no last round.
   */
  /** `account` is gone (server/profile.ts): whoever here was signed in as it plays on as nobody's, no hand of theirs is kept as its, and nobody is told where its page was. */
  forgetAccount(account: string): void {
    const theirs = this.players.filter((p) => p.account?.id === account);
    for (const p of theirs) p.account = null;
    if (this.reline(account, null) || theirs.length) this.changed();
  }

  /** `account` has changed (server/profile.ts): whoever here is signed in as it is it as it now is. */
  reaccount(account: SignedAs): void {
    const theirs = this.players.filter((p) => p.account?.id === account.id);
    for (const p of theirs) p.account = kept(account);
    if (this.reline(account.id, account.private ? null : account.handle) || theirs.length) this.changed();
  }

  /**
   * The score sheet's lines of `account` (their players may have left) link its page as it now is: `handle`, or none
   * (and no account) for a page made private or gone, even to those who join later. Every window is sent the whole
   * sheet again (`told`), so the earlier rounds it has change too. True if any line changed.
   */
  private reline(account: string, handle: string | null): boolean {
    const theirs = (l: RoundResult['scores'][number]): boolean => l.account === account && l.handle !== handle;
    let any = false;
    this.rounds = this.rounds.map((r) => {
      if (!r.scores.some(theirs)) return r;
      any = true;
      return { ...r, scores: r.scores.map((l) => (!theirs(l) ? l : handle === null ? (({ handle: _, account: __, ...rest }) => rest)(l) : { ...l, handle })) };
    });
    if (any) for (const p of this.players) p.told = 0;
    return any;
  }

  /** Someone other than `but` seated as `account` (and never anyone, for nobody's). */
  private seatedAs(account: SignedAs | null, but: Player): boolean {
    return account !== null && this.players.some((q) => q !== but && q.account?.id === account.id && seated(q));
  }

  /** Where anyone, person or bot, sits down: at `seat` (from `seatFor`), and at the end of the order they sat in. */
  private sitDown(p: Player, seat: number): void {
    p.seat = seat;
    p.sat = this.sittings++;
    p.queued = null;
  }

  private seatFor(p?: Player): number | null {
    if (freeSeats(this.seats) === 0) return null;
    const free = (seat: number) => !this.players.some((q) => q.seat === seat);
    // (Before any of that, the seat they got up from since the deal: sitting back down is back at the same cards.)
    const left = p && this.aside.find((a) => a.from === p.id)?.hand.seat;
    if (left !== undefined && free(left)) return left;
    const own = p && this.lastRound?.scores.find((l) => l.id === p.id)?.seat;
    if (own !== undefined && free(own)) return own;
    for (let seat = 0; seat < MAX_PLAYERS; seat++) if (free(seat)) return seat;
    return null;
  }

  /**
   * The one place where anyone sits down. Free seats go to those in the queue who are here, first come first (someone
   * away keeps their place in it). Not while a round is being played: then when it is over. And whoever sits down, or
   * comes back, before the dealer's Start is in the round (rule 1, `dealIn`).
   */
  private fill(): void {
    if (this.roundOn) return;
    this.seatQueue();
    this.dealIn();
  }

  /**
   * Rule 1 (see `who is where`), the one place it is applied: before the dealer's Start, the hands on the table are
   * exactly those of whoever plays at it and is here. Anyone else's comes off and is put aside (`putAside`); anyone's
   * missing goes on, the one put aside at that seat or, the first time anyone has sat there since the deal, one
   * shuffled now. Every hand on the table is then buried as deep as so many hands are dealt (`withHands`); no face-up
   * card changes.
   */
  private dealIn(): void {
    if (!this.unplayed) return;
    for (const p of this.table) {
      const dealt = playing(p) && !!p.conn;
      if (dealt === this.holds(p)) continue;
      if (!dealt) {
        this.putAside(p);
        continue;
      }
      const i = this.aside.findIndex((a) => a.hand.seat === p.seat);
      const hand = i < 0 ? this.deal([p.seat], this.rng).players[0]! : this.aside.splice(i, 1)[0]!.hand;
      this.state = withHands(this.state!, [...this.state!.players, hand]);
    }
  }

  private seatQueue(): void {
    for (const p of this.players.filter((q) => q.queued !== null && q.conn).sort((a, b) => a.queued! - b.queued!)) {
      if (this.seatedAs(p.account, p)) continue; // one seat to an account: a second window of it waits until the first stands up
      const seat = this.seatFor(p);
      if (seat === null) break;
      this.sitDown(p, seat);
      this.host ??= p;
    }
  }

  /**
   * The one place where it is recorded that `p` is up from the table for good (`Player.out`): they chose to watch (their
   * word, or that of whoever deals: `sit`; away as play opened: `opened`), left (`drop`), or were sent away (`kick`, a
   * bot taken off). Nothing here says where that puts them: the rules do (rule 1, `dealIn`: before Start their hand is
   * put aside; rule 4, `sendOff`: with no cards lying they are there at once). With cards of theirs in the count, it is
   * taken back to before Start first (`backToStart`), so that is where it is. With cards of theirs in the round, one
   * in their hand goes home first, and whoever remains may now all be stuck, or all have voted to end it (`settle`).
   */
  private up(p: Player, how: NonNullable<Player['out']>): void {
    // Getting up from cards in the count takes it back to before the dealer's Start: from there it is as before any
    // Start (their hand put aside, and they are where they chose to be at once), and the dealer presses Start again.
    if (this.holds(p) && this.state!.status.at === 'countdown') this.backToStart();
    const cards = this.holds(p);
    if (cards) this.note(p, { k: 'up', how });
    if (cards) this.letGo(p);
    p.out = how;
    delete p.standing; // (for good, now)
    if (gone(p)) this.social.left(p, this.players);
    else this.social.unseated(p, this.players); // (watching, as far as the chat goes, from now: their seat is held only for their cards)
    this.dealIn();
    if (!this.holds(p)) delete p.ready; // (ready for the hand they had, not whichever they sit down to)
    this.sendOff();
    this.fill(); // (whoever waits for a seat has the one this frees, once no round is being played)
    if (cards) {
      this.settle();
      this.quiet(false);
    }
    this.changed();
  }

  /** The one place where `p`, standing up from their cards for now, sits back down at them: their word (`sit`), or a move of theirs the engine took (`intent`). */
  private sitBack(p: Player): void {
    if (!p.standing) return;
    delete p.standing;
    this.note(p, { k: 'back' });
    this.changed();
  }

  /**
   * Before the dealer's Start, `p`'s hand comes off the table and is put aside under them (`aside`: sitting down at
   * that seat again puts it back, `dealIn`), and the others are buried as deep as the hands left call for (`withHands`:
   * no face-up card changes).
   */
  private putAside(p: Player): void {
    const game = this.state!;
    const hand = game.players.find((g) => g.seat === p.seat)!;
    this.aside.push({ hand, from: p.id });
    this.state = withHands(game, game.players.filter((g) => g !== hand));
  }

  /**
   * Rule 4 (see `who is where`), the one place it is applied, and the one place where anyone gives up their place at
   * the table (or in the queue): whoever is up for good (`out`) with no cards lying in a round not over is where they
   * chose to be, watching or off the list; and once the round goes away (scored, or dealt over), so is whoever stood up
   * for now. Asked after each such fact is recorded (`up`), and wherever a round goes away (`settle`, `dealOut`).
   */
  private sendOff(): void {
    for (const p of this.players.filter((q) => q.out && !this.holds(q))) {
      if (p.out === 'stood') {
        delete p.out;
        this.watch(p);
      } else this.remove(p);
    }
    if (this.phase === 'playing' && this.state) return; // (standing is for the round: until it is scored, or dealt over)
    for (const p of this.players.filter((q) => q.standing)) {
      delete p.standing;
      this.watch(p);
    }
  }

  /**
   * `p` gives up their seat to watch. Room is made among those watching if it can be (`room`), but they watch whether
   * or not: nobody up from a seat is refused a place to be. (Over `MAX_WATCHERS` only by seats given up, so the room
   * never holds more than `MAX_PLAYERS + MAX_WATCHERS`.)
   */
  private watch(p: Player): void {
    if (seated(p)) this.room(); // (someone only queued is among the unseated already: no room to make, and never themself to remove)
    p.seat = p.queued = null;
    this.social.unseated(p, this.players);
  }

  /**
   * The one place where anyone is taken off the list. Their lines of the rounds played stay on the score sheet as
   * theirs (they go by who, not by seat). The table falls to its heir if they hosted it.
   */
  private remove(p: Player): void {
    this.hush(p);
    this.players = this.players.filter((q) => q !== p);
    if (this.host === p) this.host = this.heir();
    this.social.left(p, this.players);
  }

  /** Who the table falls to when its host is gone: a person at it, and one who is here if there is one. */
  private heir(): Player | null {
    const people = this.table.filter((p) => !p.bot && !p.out);
    return people.find((p) => p.conn) ?? people[0] ?? null;
  }

  // ------------------------------------------------------------ bots

  /** What a bot is at this table just now: its level, at the number of players dealt in and the piles out in the middle. */
  private botNow(bot: NonNullable<Player['bot']>): BotLevelOf {
    return botAt(bot.level, this.state?.players.length ?? 2, this.state?.slots.filter((pile) => pile !== null).length ?? 0);
  }

  /**
   * Whoever deals seats a bot, and takes one off (`removeBot`): in the lobby, on the score sheet, and before their
   * Start, never once it is pressed. A bot sits down and gets up the way a person does: before Start it is dealt its
   * seat's hand (`fill`), and taken off it puts that hand aside (`up`). Nobody else's face-up cards change.
   * `as` and `backs`: what it was called and played with at the table it comes from (client/net.ts `playOnline`).
   * `model`: it is played by that language model (any `llm.can` ask, seated by an admin, or nobody sits down), not by the built-in bot of `level`.
   */
  private addBot(by: Player, level: BotLevel, as?: string, backs?: Backs, model?: string): void {
    if (by !== this.host || (this.phase === 'playing' && !this.unplayed)) return;
    if (model !== undefined && !(this.models(by) && this.llm!.can(model))) return; // (not a model this server can ask, or not theirs to seat)
    const seat = this.seatFor();
    if (seat === null) return;
    const free = (n: string): boolean => !this.players.some((p) => p.name === n);
    // A letter no other bot at the table has, drawn at random, then a name of it nobody has (any free name once the letters run out).
    const letter = (n: string): string => n.replace(/^🤖 /u, '')[0] ?? '';
    const had = new Set(this.players.filter((p) => p.bot).map((p) => letter(p.name)));
    const left = BOT_NAMES.filter(free);
    const fresh = left.filter((n) => !had.has(letter(n)));
    const letters = [...new Set((fresh.length > 0 ? fresh : left).map(letter))];
    const pick = letters[Math.floor(this.rng() * letters.length)];
    const ofIt = left.filter((n) => letter(n) === pick);
    const name = as && free(as) ? as : (ofIt[Math.floor(this.rng() * ofIt.length)] ?? '🤖');
    // The token contains a character no client token may: nobody can join into a bot's seat. A bot has a deck like anyone: the plain one.
    const id = this.ids++;
    const bot: Player = { id, token: `bot:${id}`, account: null, name, seat: null, queued: null, look: PLAIN_LOOK, score: 0, conn: BOT_CONN, ack: -1, dirty: false, told: 0, bot: newBot(level, model) };
    this.players.push(bot);
    if (backs) this.dress(bot, { ...bot.look, backs });
    this.sitDown(bot, seat);
    this.fill(); // (before Start, its seat's hand goes on the table)
    this.changed();
  }

  /**
   * Starts the table over, for whoever deals and only between rounds: every score back to nothing, no round played,
   * no last round to show, and the table in its lobby again (where colours can be changed) with everyone who is still
   * sitting at it. Its rules, and everyone's cards and seats, stay as they are.
   */
  private reset(by: Player): void {
    if (by !== this.host || this.phase !== 'results') return;
    for (const p of this.players) {
      p.score = 0;
      delete p.rounds;
      delete p.calls;
      if (p.look.backs.k === 'lot') p.look = { ...p.look, backs: { ...p.look.backs, drawn: null } }; // a table started over draws its lots over
    }
    this.round = 0;
    this.sitting = uuid();
    this.startTold = 0;
    this.rounds = [];
    this.state = null;
    this.phase = 'lobby';
    this.fill();
    this.social.tell(this.players, { k: 'reset', by: named(by) });
    this.changed();
  }

  /** `player`'s cards now look as `to` says (`rechosen`, for their backs); false if that is how they looked. A lot chosen while a round is on is drawn at once. */
  private dress(player: Player, to: Look): boolean {
    const was = player.look;
    const backs = rechosen(was.backs, to.backs);
    if (was.deck === to.deck && was.night === to.night && was.bare === to.bare && was.colour === to.colour && was.backs === backs) return false;
    player.look = { ...to, backs };
    if (this.phase === 'playing') this.draw(player);
    // On the finished table their cards are theirs still: their line of it keeps up, so they stay as they last had them once they have left.
    const line = this.phase === 'results' ? this.lastRound?.scores.find((l) => l.id === player.id) : undefined;
    if (line?.look) line.look = player.look;
    return true;
  }

  /** Draws `player` a back from their lot, if they are on one with nothing drawn from it yet. */
  private draw(player: Player): void {
    const { backs } = player.look;
    if (backs.k !== 'lot' || backs.drawn) return;
    player.look = { ...player.look, backs: { ...backs, drawn: anotherBack(undefined, backPool(backs.lot), this.rng()) } };
  }

  /**
   * What `by` may seat a bot played by a language model of: for an admin (server/accounts.ts), any model of the
   * providers this server has the key of, and a few suggested; for anyone else, signed in or not, nothing. Whoever runs
   * the server pays for every question a model is asked, and a bot asks about once a second. Their snapshot has this
   * (`view`), and `addBot` takes a model from nobody else.
   */
  private models(by: Player): RoomView['models'] {
    if (!by.account?.admin || !this.llm?.providers().length) return undefined;
    return { providers: [...this.llm.providers()], suggested: [...this.llm.suggested()] };
  }

  private removeBot(by: Player, seat: number): void {
    const player = this.players.find((p) => p.seat === seat);
    if (by !== this.host || (this.phase === 'playing' && !!this.state && hasOpened(this.state)) || !player?.bot) return;
    this.up(player, 'kicked');
  }

  /**
   * Schedules the bot's next look, a human-ish pause from now: its level's mean delay, half to one and a half times.
   * `fresh`: a new round, which the bot starts with nothing remembered and nothing in hand.
   */
  private wake(player: Player, fresh = false, spent = 0): void {
    const bot = player.bot!;
    if (fresh) {
      bot.memory = freshMemory();
      bot.pending = null;
      if (bot.llm) Object.assign(bot.llm, { plan: [], tally: freshTally() });
    }
    this.cancel(bot.timer);
    const { delayMs, hand, pageMs } = this.botNow(bot);
    const jitter = 0.5 + this.rng();
    const think = delayMs * jitter;
    // What needs no thinking takes no thinking time, whatever the bot's level or the size of the table: a pile it has
    // just finished is carried to the tray (a moment to react, and the time a hand takes to carry it there), and
    // Nertz is called as soon as there is nothing left to put down (a moment to react).
    const k = bot.pending?.intent.k;
    const page = k === 'draw' ? pageMs * jitter : 0; // (before a draw, whatever came before it)
    const react = Math.min(BOT_REACT_MS, delayMs) * (0.75 + 0.5 * this.rng()); // (a bot that does not pause to think does not pause to react)
    const reflex = k === 'clear' ? react + FLIGHT_MS.centre * hand : k === 'nertz' ? react : null;
    // (The time spent carrying a card counts towards the pause: its wheel starts part run down, not full.)
    this.nap(player, Math.max(FLIGHT_STEP_MS, reflex ?? think - spent) + page, reflex === null, Math.max(think, FLIGHT_STEP_MS) + page);
  }

  /** The bot's next look is `ms` away: a pause it thinks through (`thinks`, shown to whoever watches the bots; `of` the whole pause, if some of it is gone already), or not. */
  private nap(player: Player, ms: number, thinks: boolean, of = ms): void {
    const bot = player.bot!;
    bot.timer = this.later(ms, () => this.look(player));
    bot.thinks = thinks ? { timer: bot.timer, ms: of } : undefined;
    this.showBots();
  }

  /**
   * One look, one action, a look late. At each look the bot first does what it
   * noticed at its PREVIOUS look, then looks again: so nothing it does is a
   * reaction faster than one pause, as with a person who has to see a card,
   * then move it. It decides from the view a person in its seat would be sent,
   * and its intent goes through `intent` like anyone's. If the table has moved
   * on meanwhile and the intent is refused (someone got there first), the bot
   * keeps its old memory and simply looks again. A move is not made on the
   * spot: the bot picks the card up and carries it over (`fly`) first.
   */
  private look(player: Player): void {
    const bot = player.bot!;
    bot.timer = null;
    if (this.phase !== 'playing' || !this.state || this.pausedBy) return;
    if (bot.pending) {
      const before = this.state;
      const { intent, memory } = bot.pending;
      // The table moved on while it was making up its mind and the move it meant to make is gone (someone took the
      // pile): it does not go through the motions of a move it can see is lost. It thinks again, briefly.
      if (intent.k === 'move' && !applyIntent(before, at(player), intent).ok) return this.rethink(player);
      if (intent.k === 'move' && flightFrames(before, at(player), intent, this.botNow(bot).hand).length > 0) return this.fly(player);
      bot.pending = null;
      if (this.intent(player, player.ack + 1, intent)) bot.memory = memory;
    }
    this.decide(player);
  }

  /** The bot looks the table over and picks its next action, done after a pause (less `spent`: time already gone on a move). */
  private decide(player: Player, spent = 0): void {
    const bot = player.bot!;
    if (this.phase !== 'playing' || !this.state) return;
    // A bot waits to see what its draw turns up (bot.ts): it looks its hand over when the group is down.
    const draw = this.state.players.find((p) => p.seat === at(player))?.draw;
    const wait = draw ? landsAt(draw) - this.playedMs() : 0;
    if (wait > 0) {
      this.cancel(bot.timer);
      bot.timer = this.later(wait, () => this.decide(player));
      return;
    }
    this.state = landed(this.state, this.playedMs());
    if (bot.llm) return this.consult(player, spent);
    bot.pending = this.choose(player);
    this.wake(player, false, spent);
  }

  /**
   * The look of a bot played by a language model (server/llm.ts): what needs no deciding it does as the built-in bot
   * does; a move it lined up in its last answer it makes if it is still a legal one; otherwise it asks, shown what a
   * person in its seat is sent, and not the moves there are (server/llm.ts). While it waits it does nothing; the answer
   * is its next action, made after what is left of its pause (so never sooner than a built-in bot of its pace would, and
   * later if the model is slow). No move, one that is not legal, no answer in time, or none at all: it passes (a draw),
   * and that is counted. An answer nobody waits for any more (the round over or paused, the bot taken off) is dropped.
   * With no window at the table at all it asks nothing, and looks again a pause on: nobody is there to play against or
   * to watch, and each question costs. Nor while the people in the round have all gone `LLM_IDLE_MS` without playing;
   * and past `LLM_ROUND_ASKS` questions in a round it plays the rest of it as a built-in bot. And when its model could not be asked, it waits longer before its next look,
   * and longer again each time in a row (`backoff`).
   */
  private consult(player: Player, spent: number): void {
    const bot = player.bot!;
    const llm = bot.llm!;
    const seat = at(player);
    const view = viewFor(this.state!, seat);
    const before = turn(view, seat, bot.memory, this.rng);
    const act = (pending: NonNullable<Player['bot']>['pending'], gone = spent): void => {
      bot.pending = pending;
      this.wake(player, false, gone);
    };
    if (!before) return act(null);
    if ('reflex' in before) return act(before.reflex);
    const { choices } = before;
    const pass = choices.find((c) => c.key === PASS);
    const planned = choices.find((c) => c.key === llm.plan[0] && c.legal);
    llm.plan = planned ? llm.plan.slice(1) : [];
    if (planned || (choices.length === 1 && choices[0]!.legal)) return act((planned ?? choices[0]!).take());
    if (!this.conns.size) return act(null);
    // What it may spend: nothing while the people in the round have all stopped playing (someone left the tab open), and
    // only so much in a round, after which it plays the rest of it as a built-in bot of its pace would.
    const people = this.table.some((p) => !p.bot && this.inRound(p));
    if (people && this.playedMs() - this.playedAt > LLM_IDLE_MS) return act(null);
    if (llm.tally.decisions >= LLM_ROUND_ASKS) return act(this.choose(player));
    this.cancel(bot.timer);
    bot.timer = null;
    const asking = (llm.asking = new AbortController());
    void decide(this.llm?.ask ?? (() => Promise.reject(new Error('no models here'))), llm.model, encode(view, seat, choices), asking.signal).then((got) =>
      guard(`table ${this.code}`, () => {
        if (llm.asking !== asking) return;
        llm.asking = null;
        count(llm.tally, got);
        const picked = got.picks.map((i) => choices[i]!);
        llm.plan = picked.slice(1).map((c) => c.key);
        act((picked[0] ?? pass)?.take() ?? null, spent + got.ms);
        // (An answer that is late is a failure as one that never comes is: a model that keeps taking too long is asked
        // less often, and so costs less, until it answers in time.)
        if (got.how === 'ok' || got.how === 'illegal') return void (llm.failed = 0);
        this.cancel(bot.timer);
        this.nap(player, backoff(++llm.failed), false);
      }),
    );
  }

  /**
   * The bot's pending move, carried out the way a person does it: it picks the card up (so it counts as held, for the
   * grace window and for anyone watching), its card is shown crossing the table (made-up drag reports, see
   * shared/flight.ts), and then it is put down. Someone may take the place meanwhile: then the drop is refused and the
   * card goes home, as anyone's would. A pause, or the end of the round, cuts the flight off; the move stays pending.
   */
  private fly(player: Player): void {
    const bot = player.bot!;
    const { intent, memory } = bot.pending!;
    if (intent.k !== 'move') return;
    if (!this.intent(player, player.ack + 1, { k: 'hold', cardId: intent.cardId })) {
      bot.pending = null; // it could not pick that card up any more
      return this.decide(player);
    }
    const frames = flightFrames(this.state!, at(player), intent, this.botNow(bot).hand);
    let i = 0;
    const step = () => {
      bot.timer = null;
      const game = this.state;
      if (this.phase !== 'playing' || !game || this.pausedBy) return;
      if (game.players.find((p) => p.seat === at(player))?.holding !== intent.cardId) {
        bot.pending = null; // taken out of its hand (the grace window closed): start afresh
        return this.decide(player);
      }
      const frame = frames[i++];
      if (frame) {
        const msg: ServerMsg = { t: 'drag', seat: at(player), ...frame };
        for (const p of this.players) p.conn?.send(msg);
        bot.timer = this.later(FLIGHT_STEP_MS, step);
        return;
      }
      bot.pending = null;
      if (this.intent(player, player.ack + 1, landing(game, intent))) bot.memory = memory; // (a refused drop changes the table too: the card goes home)
      else if (bot.llm) bot.llm.plan = []; // (and what it lined up to make after it was lined up on that move)
      this.decide(player, frames.length * FLIGHT_STEP_MS);
    };
    step();
  }

  /**
   * The room as the aids for trying things out are handed it, for `by` (server/aids.ts `Aided`): what they read of it,
   * its own steps as `by` takes them, and (from `hurry` on) the few writes that no step makes, and only the aids do.
   */
  private aided(by: Player): Aided {
    return {
      allowed: () => this.testing() && by === this.host,
      phase: () => this.phase,
      round: () => this.round,
      game: () => this.state,
      paused: () => !!this.pausedBy,
      seated: () => this.table.length,
      capacity: () => this.capacity,
      free: () => this.seatFor() !== null,
      seat: () => at(by),
      bots: () => this.players.filter((p) => p.bot && this.state?.players.some((g) => g.seat === p.seat)).map((p) => p.seat!),
      watch: () => this.up(by, 'stood'),
      hostAway: (name) => {
        const id = this.ids++;
        // (Their token, like a bot's, is one no client's may be: nobody comes back as them.)
        const host: Player = { id, token: `away:${id}`, account: null, name, seat: null, queued: null, look: PLAIN_LOOK, score: 0, conn: null, ack: -1, dirty: false, told: 0 };
        this.players.push(host);
        const seat = this.seatFor();
        if (seat !== null) this.sitDown(host, seat);
        this.host = host;
      },
      addBot: (level = 'slow') => this.addBot(by, level),
      start: (rng, rig) => this.start(by, rng, rig),
      go: () => this.go(by),
      pause: () => this.pause(by, true),
      later: (ms, fn) => void this.later(ms, fn),
      changed: () => this.changed(),
      hurry: () => {
        const timer = this.roundTimer;
        if (!timer) return;
        this.stopRoundTimer();
        timer.fn();
      },
      rearrange: (to) => {
        this.log = null;
        if (this.state) this.state = to(this.state);
      },
      nameBots: (names) => this.players.filter((p) => p.bot).forEach((p, i) => (p.name = names[i % names.length]!)),
      played: (ms) => {
        for (const p of this.table) p.acted = true;
        this.played = ms; // (play opened just now: the clock reads this)
        this.playedAt = ms;
        this.log = null;
      },
      call: (seat) => {
        const bot = this.players.find((p) => p.bot && p.seat === seat);
        if (!bot?.bot) return;
        this.hush(bot);
        bot.bot.pending = null;
        this.intent(bot, bot.ack + 1, { k: 'nertz' });
      },
      settle: () => this.settle(),
    };
  }

  /**
   * The bot looks the table over and picks what to do. What it overlooked on this look stays overlooked whether or not
   * what it picked goes through (the rest of its memory is kept only if it does).
   */
  private choose(player: Player): { intent: Intent; memory: BotMemory } | null {
    const bot = player.bot!;
    const { observance, release, plans } = this.botNow(bot);
    const choice = chooseIntent(viewFor(this.state!, at(player)), at(player), bot.memory, this.rng, observance, release, plans);
    if (choice) bot.memory = { ...bot.memory, blind: choice.memory.blind };
    return choice;
  }

  /**
   * Every window watching the bots (`botWatchers`) is told, for each bot at the table, the card it is about to move, the
   * cards of the moves it is overlooking, and the pause it is thinking through, if it is (`thinks`: on the table's time,
   * which each window runs at the pace it is shown).
   */
  private showBots(): void {
    for (const c of this.botWatchers) if (!this.conns.has(c)) this.botWatchers.delete(c);
    if (!this.botWatchers.size || !this.testing()) return;
    const bots = this.players.flatMap((p) => {
      if (!p.bot || !seated(p)) return [];
      const { pending, thinks } = p.bot;
      const thinking = thinks && thinks.timer === p.bot.timer ? { ms: thinks.ms, left: Math.max(0, thinks.timer.due - this.tableMs()) } : undefined;
      return [{ seat: p.seat, noticed: pending?.intent.k === 'move' ? pending.intent.cardId : null, missed: [...new Set(p.bot.memory.blind.map(blindCard))], ...(thinking && { thinks: thinking }) }];
    });
    for (const c of this.botWatchers) c.send({ t: 'bots', bots });
  }

  /** The bot's plan came to nothing before it acted on it: it picks another and acts on that after a short pause, not a whole one. */
  private rethink(player: Player): void {
    const bot = player.bot!;
    // (One that asks has nothing in mind until it has asked again, which it does at its next look, after the same pause.)
    if (bot.llm) bot.llm.plan = [];
    bot.pending = bot.llm ? null : this.choose(player);
    this.cancel(bot.timer);
    this.nap(player, Math.max(FLIGHT_STEP_MS, Math.min(RETHINK_MS, this.botNow(bot).delayMs) * (0.6 + 0.8 * this.rng())), true);
  }

  private stopBots(): void {
    for (const p of this.players) this.hush(p);
  }

  /** A bot stops where it is: its timer is called off, and an answer it was waiting on from its model is nobody's any more. */
  private hush(p: Player): void {
    if (!p.bot) return;
    this.cancel(p.bot.timer);
    p.bot.timer = null;
    p.bot.llm?.asking?.abort();
    if (p.bot.llm) p.bot.llm.asking = null;
  }

  /** Records a change: bumps rev, marks who is owed a snapshot (default everyone) and schedules one flush. */
  private changed(only?: Player): void {
    if (!only) this.keepHost(); // (what only one of them is told is no change to who is here)
    if (this.state) this.pastOf(this.state).saw(this.state);
    this.rev++;
    this.changedAt = Date.now();
    for (const p of only ? [only] : this.players) p.dirty = true;
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    this.schedule(() => this.flush());
  }

  private view(you: Player): RoomView {
    const game = this.state && viewFor(this.state, at(you));
    const hand = (p: Player) => (this.inRound(p) ? game?.players.find((g) => g.seat === p.seat) : undefined);
    const dealt = !!game && beforeStart(game);
    return {
      code: this.code,
      phase: this.phase,
      round: this.round,
      me: you.id,
      seat: taking(you) ? you.seat : null,
      players: [...this.table, ...this.players.filter((p) => p.queued !== null).sort((a, b) => a.queued! - b.queued!), ...this.players.filter((p) => !seated(p) && p.queued === null)].map((p) => ({
        id: p.id,
        seat: p.seat,
        ...(seated(p) ? { sat: p.sat ?? 0 } : {}),
        name: p.name,
        ...(p.account?.picture ? { picture: p.account.picture } : {}),
        ...(you.account && p.account && !p.account.private && p !== you ? { handle: p.account.handle } : {}),
        ...(!p.account && !p.bot && p !== you ? { guest: true as const } : {}),
        connected: p.conn !== null,
        ...(p.out ? { up: p.out } : p.standing ? { up: 'now' as const } : {}),
        score: p.score,
        rounds: p.rounds ?? 0,
        calls: p.calls ?? 0,
        isHost: p === this.host,
        ...(dealt && (p.bot || p.ready) && hand(p) ? { ready: true } : {}),
        ...(p.acted ? { acted: true as const } : {}),
        bot: p.bot?.level,
        ...(p.bot?.llm && { model: p.bot.llm.model }),
        ...(p.queued !== null ? { queued: true } : {}),
        look: p.look,
      })),
      settings: this.settings,
      seats: this.seats,
      unlisted: this.unlisted,
      game,
      timerMs: this.roundTimer ? Math.max(0, this.roundTimer.endsAt - this.tableMs()) : null,
      clock: this.played === null ? null : { ms: this.playedMs(), running: this.playingSince !== null, ...((this.pace.frozen || this.pace.speed !== 1) && { pace: { ...this.pace } }) },
      paused: this.pausedBy?.by === 'player' ? { by: 'player', id: this.pausedBy.player.id } : this.pausedBy,
      rounds: this.rounds.slice(Math.min(you.told, Math.max(0, this.rounds.length - 1))).map(told(you)), // (what this connection has not had, and always the latest)
      testing: this.testing(),
      ...(this.models(you) && { models: this.models(you) }),
    };
  }
}
