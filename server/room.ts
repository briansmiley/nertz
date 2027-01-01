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
import { applyIntent, beforeStart, deal, emptied, expireGrace, finishDeal, hasOpened, inFlight, inRound, isLive, landsAt, named, openPlay, reshuffleWaits, type Rng, scoreRound, slotOf, snipedBy, startCountdown, viewFor, wentOut, withHands, yetToHear } from '../shared/engine';
import { anotherBack, backPool, type Backs, CHANGE_BURST, CHANGE_RATE, type ClientMsg, DEAL_MS, DRAG_BURST, DRAG_RATE, type DragAt, fewestSeats, freeSeats, GRACE_MS, levelsFor, type Look, MAX_MEMBERS, MAX_PLAYERS, MAX_WATCHERS, MIN_PLAYERS, type Pace, PLAIN_LOOK, type ServerMsg, START_MS, taking, withRounds } from '../shared/protocol';
import type { Account, BotLevel, CentrePile, Draw, GameState, Intent, Pause, Phase, PlayerState, RoomView, RoundResult, Seats, TableSummary, Up } from '../shared/types';
import { botOut, screen, setup, testing, type Aided } from './aids';
import { blindCard, botAt, botOf, chooseIntent, freshMemory, type BotMemory, type BotNow } from './bot';
import { FLIGHT_MS, FLIGHT_STEP_MS, flightFrames } from '../shared/flight';
import { uuid } from '../shared/ids';
import { placeNear, type Spot } from '../shared/table';
import { PICKUP_GRACE, pastTops, type Tops } from '../shared/tops';
import { roundOver, Social, type KeptSocial } from './chat';
import { guard } from './guard';
import { bucket, type Bucket } from './limit';
import { faces, intentEntry, renamed, settled, type Entry } from './roundlog';
import type { RoundRecord } from './rounds';

/**
 * Who someone at a table is signed in as, as far as a room cares: who (never sent to anyone), where their page is and
 * whether it is theirs alone, the picture they put up and the name they go by (which is theirs at the table). As it was
 * when they joined, or since changed (`reaccount`). And which signing in of theirs holds the seat: once that is over
 * (`RoomOptions.stands`), whether they are here or away, the seat is nobody's (`lapse`).
 */
export type SignedAs = Pick<Account, 'id' | 'handle' | 'picture' | 'private' | 'admin'> & { name?: string | null; session?: string };
/** Only what a room keeps, of whatever it is handed. */
const kept = ({ id, handle, picture, private: hidden, admin, session }: SignedAs): SignedAs => ({ id, handle, picture, private: hidden, ...(admin && { admin }), ...(session && { session }) });

/** A live client connection, as far as a room cares. */
export interface Conn {
  send(msg: ServerMsg): void;
  /** The server is done with this connection for good (`CLOSE_OVER`): `reason` is what the player is told. */
  close(reason: string): void;
  /** Who it is signed in as, now: nobody (or not said), a guest. */
  signed?(): SignedAs | null;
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
  /** When they last sat down (a count, not a clock: lower is earlier). The lobby lists by this, not by seat: whoever sits down goes to the end. */
  sat?: number;
  /** When they came by the colour they would have (the one they chose, else their seat's): sitting down, moving to another seat, or choosing another (the same count as `sat`). Of two who would have one colour, whoever had it first keeps it (client/colours.ts). */
  claim?: number;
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
  bot?: { level: BotLevel; memory: BotMemory; timer: Later | null; pending: { intent: Intent; memory: BotMemory } | null; thinks?: { timer: Later; ms: number } };
}

/** The server stopping for an update, or a server back with the table once it is over (`Pause`). */
type UpdatePause = Extract<Pause, { by: 'update' }>;
/** Who paused the round in play, as the room knows it: `Pause`, with the player themself. */
type Paused = ({ by: 'player'; player: Player } | UpdatePause) & Pick<Pause, 'resuming'>;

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
  '🤖 Bea', '🤖 Ben', '🤖 Bix', '🤖 Boo', '🤖 Bertie', '🤖 Bonnie', '🤖 Bel',
  '🤖 Cal', '🤖 Cass', '🤖 Cleo', '🤖 Cole', '🤖 Cosmo', '🤖 Clover',
  '🤖 Dan', '🤖 Dex', '🤖 Dot', '🤖 Dru', '🤖 Dottie', '🤖 Dmitri', '🤖 Dax',
  '🤖 Eli', '🤖 Eva', '🤖 Eve', '🤖 Ezra', '🤖 Esther', '🤖 Elmo',
  '🤖 Fay', '🤖 Fig', '🤖 Finn', '🤖 Flo', '🤖 Fergus', '🤖 Frida', '🤖 Fry',
  '🤖 Gem', '🤖 Gil', '🤖 Gus', '🤖 Gwen', '🤖 Gordo', '🤖 Gort',
  '🤖 Hal', '🤖 Hank', '🤖 Hope', '🤖 Hugo', '🤖 Hattie', '🤖 Hector',
  '🤖 Ian', '🤖 Ida', '🤖 Ivy', '🤖 Igor', '🤖 Inez',
  '🤖 Jax', '🤖 Jem', '🤖 Joy', '🤖 Jude', '🤖 Jasper', '🤖 Junipe', '🤖 Jean', '🤖 Jay',
  '🤖 Kai', '🤖 Kay', '🤖 Kira', '🤖 Kit', '🤖 Kermit', '🤖 Kiki', '🤖 Kat',
  '🤖 Lena', '🤖 Leo', '🤖 Liv', '🤖 Lou', '🤖 Lupin', '🤖 Luella',
  '🤖 Mae', '🤖 Max', '🤖 Mina', '🤖 Moe', '🤖 Mabel', '🤖 Marvin', '🤖 Marv',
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
export const KEPT = 18;
/**
 * The shape of a `Kept` of each version: its fingerprint, as server/room.test.ts takes it (every path in one, and the
 * kind of value there). That test fails when a table's shape is not the one written here for `KEPT`: then put `KEPT`
 * up by one and add the new shape under it. Never change one already here.
 */
export const KEPT_SHAPES: Readonly<Record<number, string>> = { 10: 'd77d3ea3223e', 11: 'd77d3ea3223e', 12: '2c06f461ee3c', 13: '566085320da7', 14: 'a4bcf50c6679', 15: '545e914fab41', 16: '68c85b667a48', 17: '68c85b667a48', 18: 'd8fb1b3b4d75' };

/**
 * How a `Kept` of each version before `KEPT` becomes one of the next, on the JSON as it was written: `Room.restored`
 * takes one up step by step to `KEPT`, and puts its `v` up with each. A version with none here is not brought back.
 */
const UPGRADES: Readonly<Partial<Record<number, (kept: Kept) => Kept>>> = {
  // The middle's piles lie at the places of the table, at the one size (SMI-702): each goes to the free one nearest where it lay.
  14: (kept) => {
    if (!kept.state) return kept;
    const { roomy: _, ...state } = kept.state as GameState & { roomy?: boolean };
    const lying: Spot[] = [];
    const slots = state.slots.map((pile): CentrePile | null => {
      if (!pile) return null;
      const at = placeNear(pile.at, lying, state.players.length)!;
      lying.push(at);
      return { ...pile, at };
    });
    return { ...kept, state: { ...state, slots } };
  },
  // Nothing of the chat is kept but the host's switches (SMI-653): where it was up to goes.
  15: (was) => {
    const { startTold: _, ...kept } = was as Kept & { startTold?: number };
    const { text, voice, watchText, watchVoice } = kept.social;
    const players = kept.players.map(({ chatFrom: _, ...p }: KeptPlayer & { chatFrom?: number }) => p);
    return { ...kept, social: { text, voice, watchText, watchVoice }, players };
  },
  // A draw is one thing, in flight or down, for as long as its group is the top of the waste (SMI-715). It was two: a
  // `draw` in flight, and one down (`drew`), to be called off a moment yet. In the grace after a call (which is kept too,
  // should the server die in it) the first was in flight at the call, whose time nothing said: the latest draw's will do,
  // for each was in flight then. The second was down for good.
  16: (kept) => {
    if (!kept.state) return kept;
    const { status } = kept.state;
    const called = status.at === 'grace';
    const players = kept.state.players.map(({ drew, ...p }: PlayerState & { drew?: Draw & { top: string } }): PlayerState => ({
      ...p,
      draw: p.draw ?? (!called && drew && p.waste.at(-1)?.id === drew.top ? { n: drew.n, at: drew.at } : null),
    }));
    const clock = Math.max(0, ...players.flatMap((p) => p.draw?.at ?? []));
    return { ...kept, state: { ...kept.state, status: called ? { ...status, clock } : status, players } };
  },
  // A round says when it ended (SMI-718): those scored before do not (`RoundResult.at`).
  17: (kept) => kept,
};

/** Whether a table kept as version `v` comes back: it is `KEPT`, or `UPGRADES` has a step from it and from each version after it up to `KEPT`. The deploy asks this (scripts/kept.ts). */
export function upgradesFrom(v: number): boolean {
  while (v < KEPT && UPGRADES[v]) v++;
  return v === KEPT;
}

/** Someone in the room as they are kept: all of a `Player` but what goes with a connection, and of a bot only how quick it is. */
interface KeptPlayer extends Omit<Player, 'conn' | 'ack' | 'dirty' | 'told' | 'drags' | 'changes' | 'bot'> {
  bot?: BotLevel;
}

/**
 * A table as it is kept over a restart of the server (server/index.ts, in the database): plain JSON. Everything the
 * room is but what belongs to a connection or a clock: no socket, no timer, nothing a bot had in mind, and not who
 * paused it (it comes back with nobody at it, and stopped). Written by `Room.kept` and read by `Room.restored`; each
 * field is the room's own of that name.
 */
export interface Kept {
  v: number;
  code: string;
  phase: Phase;
  round: number;
  rounds: RoundResult[];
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
  /** Who hosts the room: their `Player.id`. */
  host: number | null;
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
  /** Keeps the table at once, for a change that cannot wait until the next half minute. */
  keep?: (room: Room) => void;
  /**
   * Told whenever someone new comes to the table signed in as `account`: server/beacon.ts pings their followers. Not for
   * someone coming back, nor for someone here already who has signed in since.
   */
  came?: (room: Room, account: string) => void;
  /** Whether the signing in `session` still stands (server/accounts.ts): every one does, unless said. */
  stands?: (session: string | undefined) => boolean;
  /** Whether the aids for trying things out are on (server/aids.ts), asked each time: `testing` (the default), which goes by this process's environment. */
  testing?: () => boolean;
  /** What a player may change the table by (see `CHANGE_BURST`, `CHANGE_RATE`); a test that floods on purpose raises it. */
  changes?: { burst: number; rate: number };
}

/** How long a bot takes to change its mind when the move it had settled on is no longer there, ms (about: 0.6 to 1.4 times this). */
const RETHINK_MS = 500;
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
/** How long a reshuffle waits for the cards in hand (`reshuffleWaits`), from when it was first held up, before the room puts them back and turns the stocks over. */
export const RESHUFFLE_WAIT_MS = 4000;
/** How long a host may be away (no window of theirs here) and keep the table: after it, it falls to its heir (`Room.keepHost`). */
export const HOST_AWAY_MS = 60_000;
/** How long a table goes with no person doing anything there before it is idle (`Room.idle`): longer than anyone at it takes over a move or a score sheet, or is gone for on a short break. */
export const IDLE_MS = 10 * 60_000;
/**
 * What a window may send with nobody at it, which so does not say that anyone is there: on every new line, its deck,
 * its place in voice (`voice`) and what it asks to be shown (`watchBots`); the wiring of voice, with every window that
 * comes to it (`signal`); and where a card left in hand is, as the table changes under it (`drag`; taking the card up
 * and letting it go are intents). And, of the intents, that it heard a call.
 */
const UNATTENDED: ReadonlySet<ClientMsg['t']> = new Set(['deck', 'voice', 'signal', 'watchBots', 'drag']);
const attended = (msg: ClientMsg): boolean => !UNATTENDED.has(msg.t) && !(msg.t === 'intent' && msg.intent.k === 'heard');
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

export class Room {
  phase: Phase = 'lobby';
  round = 0;
  /** Bumped on every change, including a rejected intent (its sender's ack changed). */
  rev = 0;
  /** When the table was opened, or brought back by a server started anew (ms epoch). */
  readonly openedAt = Date.now();
  /** When a person last did something here (ms epoch): came to the table, or anything `attended` since. Never a bot, nor a window back by itself. */
  private touchedAt = this.openedAt;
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
  /** The next change is to be kept at once (`changed`): someone here is signed in otherwise than before (`become`), or it cannot wait (`keepNow`). */
  private keeping = false;
  /**
   * The timer of the round's timed status, while one runs, and when it is up (ms epoch): the deal (`dealing`), the
   * "1, 2, 3" (`countdown`) or the wait for held cards once Nertz is called (`grace`); the status says which; or, in
   * play, the count back in from a pause (`Pause.resuming`). Each is set on the way into its status (`timeRound`, which
   * calls off whatever ran before) and is gone on the way out: it fired, or the round was dealt anew or is over.
   */
  private roundTimer: { handle: Later; endsAt: number; fn: () => void } | null = null;
  /** Within the grace after a call, the end of its wait to be heard (`hearMs`): set with the round timer, and called off with it. */
  private hearTimer: Later | null = null;
  /** While the round is played and not paused, the end of its quiet since the last move taken (`QUIET_MS`, `quiet`): called off with the round timer, and by a pause. */
  private quietTimer: Later | null = null;
  /** While a reshuffle waits for a card in hand (`reshuffleWaits`), the end of its patience (`RESHUFFLE_WAIT_MS`): set and called off by `settle`, and called off with the round timer and by a pause. */
  private reshuffleTimer: Later | null = null;
  /** A fact of the table: back from a restart (`restored`), with everyone away, and still to play a first round (`opened`). Rule 2 goes by it: nobody is stood up for being away yet. */
  private back = false;
  /** Who paused the round in play, if it is paused (`Pause`, with the player themself): someone in the room, or the server stopping for an update (`halt`). */
  private pausedBy: Paused | null = null;
  /** The round's clock: what it had run up before it was last stopped, and since when it is running now (ms epoch; null while it is not). */
  private played: number | null = null;
  private playingSince: number | null = null;
  /**
   * For trying things out (testing only, `setPace`): how fast the table's time runs; 0, frozen. Every
   * timer the room sets (`later`) and the round's clock (`playedMs`) go by it, so a slowed table is the same table in
   * slow motion: bots think and carry their cards, draws land, the deal and the grace run out, all at this pace. Frozen,
   * none of that happens, and nothing shows as paused: the people at the table may still play. Every window is told
   * it with the clock (`RoomView.clock`), and reckons the round's time at it.
   */
  private pace: Pace = 1;
  /** The table's own time (ms), which runs at `pace`: what it had run up at the last change of pace, and since when (ms epoch). */
  private paced = { ms: 0, since: Date.now() };
  /** Every timer set and not yet run or called off, to be set again at a change of pace. */
  private readonly timers = new Set<Later>();
  private readonly rng: Rng;
  private readonly deal: typeof deal;
  private readonly schedule: (flush: () => void) => void;
  private readonly hearMs: number;
  private readonly record: RoomOptions['record'];
  private keep: RoomOptions['keep'];
  private readonly came: RoomOptions['came'];
  private readonly stands: NonNullable<RoomOptions['stands']>;
  private readonly testing: () => boolean;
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
    this.keep = options.keep;
    this.came = options.came;
    this.stands = options.stands ?? (() => true);
    this.testing = options.testing ?? testing;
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
   * `back`: it says it was at this table already, and only its line is new. Returns an error message on refusal.
   */
  join(conn: Conn, name: string, token: string, sit = false, signed: SignedAs | null = null, back = false): string | null {
    // A window that only comes back (its line was lost, or it was loaded again) is who it was here, by its token,
    // whoever it is signed in as by now. Whoever comes to the table is whoever they are signed in as, wherever they were
    // here from (another tab, another device), and takes that window's place; and otherwise goes by their token alone.
    // (A name proves nothing: anyone can type one. An account is its cookie's.)
    // Whoever left is gone for good: back, they are someone new. (Only someone away comes back to their seat.)
    const byToken = this.players.find((p) => p.token === token && !gone(p));
    const theirs = signed && this.players.find((p) => p.account?.id === signed.id && !gone(p));
    if (back && !byToken && theirs?.conn && theirs.conn !== conn) return ELSEWHERE; // (they have come to it in another window since, as that one would have been told)
    let player = back ? (byToken ?? theirs) : (theirs ?? byToken);
    // Whoever else this window was here, they were all along: a table it hosted is still theirs, and a place it only
    // watched from is folded into this one. Any other place, of this window or on this line, is given up altogether,
    // even if the new one is refused.
    const was = player && byToken !== player ? byToken : undefined;
    if (was && this.host === was) this.host = player!;
    const other = [this.conns.get(conn), was].find((p) => p && p !== player && (p !== was || seated(p)));
    if (other) {
      const old = this.unbind(other);
      this.up(other, 'left');
      if (old !== conn) old?.close(ELSEWHERE);
      // Leaving may have ended a round and moved people on or off the list. Look again at the table as it is now.
      return this.join(conn, name, token, sit, signed, back);
    }
    const came = !player || !back;
    const fresh = !player;
    if (!player) {
      if (!this.room(this.roundOn || this.seatFor() === null ? 'watch' : 'sit')) return 'That room is full.';
      player = { id: this.ids++, token, account: null, name, seat: null, queued: null, look: PLAIN_LOOK, score: 0, conn: null, ack: -1, dirty: false, told: 0 };
      this.players.push(player);
    } else if (player.conn) {
      // A second socket as them (another tab or device, or a reconnect racing the old socket's close): newest wins.
      const old = this.unbind(player);
      if (old !== conn) old?.close(ELSEWHERE);
      this.letGo(player); // whatever the old socket was dragging is not in this one's hand
    }
    if (was) {
      const old = this.fold(was, player);
      if (old !== conn) old?.close(ELSEWHERE);
    }
    player.token = token; // this window is them now: its reconnects find them
    Object.assign(player, { ...(came && { name }), conn, ack: -1, told: 0 });
    this.sign(player, signed);
    this.conns.set(conn, player);
    if (!back) this.touchedAt = Date.now();
    this.note(player, { k: 'here' });
    this.social.joined(player, () => this.players);
    if (fresh && (sit || (!this.roundOn && this.seatFor(player) !== null))) player.queued = ++this.queue;
    this.fill(); // a seat for them if they are waiting for one; cards, if theirs were dealt while they were away
    this.settle();
    if (fresh && player.account) this.came?.(this, player.account.id);
    return null;
  }

  /**
   * The one place it is said who a person here is signed in as: and so whose their hand is, and by what name they go (the
   * account's, if it has one; as nobody, the name they had). Someone here already from another window has one place at
   * the table, and keeps it: they are nobody in this one. (A place they only watched from and are away from is given up.)
   */
  private sign(player: Player, signed: SignedAs | null): void {
    const others = signed ? this.players.filter((p) => p !== player && p.account?.id === signed.id && this.hasPlace(p, player)) : [];
    for (const p of others) if (!seated(p) && !p.conn) this.fold(p, player);
    this.become(player, signed && !others.some((p) => this.players.includes(p)) ? kept(signed) : null);
    if (player.account) player.name = signed!.name ?? player.name;
  }
  /** `p` is signed in as `account` from now on. Voice was not theirs if it was somebody else who joined it: whoever is there now presses Join. (A guest who signs in is who they were.) */
  private become(p: Player, account: Player['account']): void {
    const other = p.account && p.account.id !== account?.id;
    if (p.account?.id !== account?.id || p.account?.session !== account?.session) this.keeping = true;
    p.account = account;
    if (other) this.social.replaced(p, this.players);
  }
  /** `was`, only watching here, is `player` from now on: a table they hosted is still theirs. The window `was` had, if any, is whoever asked's to close. */
  private fold(was: Player, player: Player): Conn | null {
    const old = this.unbind(was);
    if (this.host === was) this.host = player;
    this.remove(was);
    return old;
  }
  /** Who was a guest here only because the account they are signed in as had a place already is that account once it has none. Asked as places are given up (`sendOff`) and accounts let go of (`unsign`). */
  private signGuests(): void {
    for (const p of [...this.players]) {
      const as = p.account ? null : p.conn?.signed?.();
      if (as) this.sign(p, as);
    }
  }
  /** Whether `p`'s place here is theirs still, with `beside` to be signed in as the same account: not once they are gone, unless a hand of theirs lies in the round `beside` has one in too (a round has one hand of an account at most). */
  private hasPlace(p: Player, beside: Player): boolean {
    return !gone(p) || (this.holds(p) && this.holds(beside));
  }

  /**
   * The name `account` goes by here, if its followers may be called to this table (server/beacon.ts): it is here, the
   * table is public, a seat is free, and their page is not private (nobody is then told where they are). Else null.
   */
  calls(account: string): string | null {
    const who = this.present(account);
    return who && !who.account!.private && !this.unlisted && freeSeats(this.seats) > 0 ? who.name : null;
  }

  /** Everyone here whose followers may be called to this table (`calls`), each once: by their account and the name they go by here. */
  callers(): { account: string; name: string }[] {
    const ids = new Set(this.players.flatMap((p) => (p.account ? [p.account.id] : [])));
    return [...ids].flatMap((account) => {
      const name = this.calls(account);
      return name === null ? [] : [{ account, name }];
    });
  }

  /** Whoever is signed in as `account` here just now: seated or watching, with a window open. */
  present(account: string): Player | undefined {
    return this.players.find((p) => p.account?.id === account && p.conn && !gone(p));
  }

  /** A message at the table, once joined and until Leave (`seatAt`). Unknown connections are ignored. */
  handle(conn: Conn, msg: Exclude<ClientMsg, { t: 'join' | 'create' | 'ping' | 'leave' }>): void {
    const player = this.conns.get(conn);
    if (!player) return;
    if (attended(msg)) this.touchedAt = Date.now();
    // Past the allowance a message is dropped, not the socket closed: the sender is sent the table again, so its window stays
    // right. A dropped intent is answered as a refused one is (its ack moves), or the window would go on showing it played.
    if (msg.t !== 'drag' && msg.t !== 'tried' && msg.t !== 'signal' && !(player.changes ??= bucket(this.changes.burst, this.changes.rate)).take()) {
      if (msg.t === 'intent') player.ack = Math.max(player.ack, msg.seq);
      return this.changed(player);
    }
    switch (msg.t) {
      case 'start':
        return this.start(player);
      case 'go':
        return this.go(player);
      case 'ready': {
        const stage = this.state?.status.at;
        if ((stage !== 'dealing' && stage !== 'ready') || !this.inRound(player) || !!player.ready === msg.on) return;
        player.ready = msg.on;
        return this.changed();
      }
      case 'seats':
        return this.resize(player, msg.step);
      case 'unlisted':
        return this.unlist(player, msg.on);
      case 'intent':
        return void this.intent(player, msg.seq, msg.intent);
      case 'drag':
        return this.dragged(player, msg);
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
          if (msg.on) {
            this.sitBack(who);
            return this.settle(); // (with their say, a reshuffle that waits for a card in hand may be off)
          }
          if (who.standing) return;
          who.standing = true;
          this.note(who, { k: 'up', how: 'standing' });
          this.settle(); // (without their say, everyone else may now all be stuck, or all have voted)
          this.quiet(false); // (and without their hand, the table may be jammed)
          return;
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
        return this.sendAway(out, 'You were removed from the table by the host.');
      }
      case 'addBot':
        // (A level they are not offered: asked for by hand, and not given.)
        if (!levelsFor(!!player.account?.admin).includes(msg.level)) return;
        return this.addBot(player, msg.level, msg.name, msg.backs);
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
      case 'pace':
        if (!this.testing()) return;
        return this.setPace(msg.speed);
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
        if (player.look.colour === undefined) player.claim = this.sittings++; // (another colour: whoever has it already keeps it)
        return this.changed();
      case 'deck':
        if (!this.dress(player, msg.look)) return;
        return this.changed();
      default:
        if (this.social.handle(player, this.players, player === this.host, msg)) this.changed();
    }
  }

  /** The room is being forgotten: stops its timers and its bots. */
  close(): void {
    this.social.close();
    this.stopRoundTimer();
    this.stopBots();
    this.cancel(this.hostAway?.timer);
    this.hostAway = null;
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

  /** The table as it is now, to keep: see `Kept`. `stopping`: as the server stops, and not in case it crashes (`Social.kept`). */
  kept(stopping = false): Kept {
    return {
      v: KEPT,
      code: this.code,
      phase: this.phase,
      round: this.round,
      rounds: this.rounds,
      capacity: this.capacity,
      ...(this.unlisted ? { unlisted: true } : {}),
      snipes: this.snipes,
      sitting: this.sitting,
      queue: this.queue,
      sittings: this.sittings,
      ids: this.ids,
      state: this.state,
      aside: this.aside,
      social: this.social.kept(stopping),
      players: this.players.map(({ conn, ack, dirty, told, drags, changes, bot, ...p }) => ({ ...p, ...(bot ? { bot: bot.level } : {}) })),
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
   * The table that was kept, back in a server started anew: everyone where they were and away (each comes back to
   * their place by their token, signed in or not), the bots with nothing in mind, and the round stopped (`halt`).
   * One kept by a server from before is upgraded first (`UPGRADES`); null for one that cannot be (`KEPT`). Each
   * account it holds (at it, or on its score sheet) is as `now` says it is (null for one gone), as if the table had
   * been here as it changed: what was kept of it before then is never told.
   */
  static restored(kept: Kept, options: RoomOptions = {}, now?: (account: string) => Pick<SignedAs, 'handle' | 'picture' | 'private'> | null): Room | null {
    for (let up = UPGRADES[kept.v]; up; up = UPGRADES[kept.v]) kept = { ...up(kept), v: kept.v + 1 };
    if (kept.v !== KEPT) return null;
    // Keep the table once it is all back, not part way through bringing its accounts up to date.
    const room = new Room(kept.code, { ...options, keep: undefined });
    room.phase = kept.phase;
    room.round = kept.round;
    room.rounds = kept.rounds;
    room.capacity = kept.capacity;
    room.unlisted = kept.unlisted ?? false;
    room.snipes = kept.snipes;
    room.sitting = kept.sitting;
    room.queue = kept.queue;
    room.sittings = kept.sittings;
    room.ids = kept.ids;
    room.state = kept.state;
    room.aside = kept.aside;
    room.players = kept.players.map(({ bot, ...p }): Player => ({ ...p, conn: bot ? BOT_CONN : null, ack: -1, dirty: false, told: 0, ...(bot ? { bot: { level: bot, memory: freshMemory(), timer: null, pending: null } } : {}) }));
    room.social.restore(kept.social, () => room.players);
    room.host = room.players.find((p) => p.id === kept.host) ?? null;
    room.played = kept.played;
    room.halt({ by: 'update', done: true }); // (back with the table: the update is over)
    room.back = room.phase !== 'playing' || !room.state || !hasOpened(room.state);
    room.dealIn(); // (everyone is away now: before the dealer's Start, rule 1 puts their hands aside)
    const held = new Set([...room.players.flatMap((p) => (p.account ? [p.account.id] : [])), ...room.rounds.flatMap((r) => r.scores.flatMap((l) => (l.account ? [l.account] : [])))]);
    if (now)
      for (const id of held) {
        const is = now(id);
        if (is) room.reaccount({ ...room.players.find((p) => p.account?.id === id)?.account, id, ...is });
        else room.forgetAccount(id);
      }
    room.keep = options.keep;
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

  /** Whether someone signed in as `account` is here just now (seated or watching, with a window open), their page not private. */
  hasHere(account: string): boolean {
    return this.present(account)?.account?.private === false;
  }

  /** Whether no person has done anything here for `IDLE_MS`, whatever the bots are at. */
  idle(now = Date.now()): boolean {
    return now - this.touchedAt >= IDLE_MS;
  }

  /** The room as the home page lists it, for anyone: see `TableSummary`. */
  summary(now = Date.now()): TableSummary {
    return {
      code: this.code,
      names: this.table.filter(taking).sort((a, b) => Number(!!a.bot) - Number(!!b.bot)).map((p) => p.name),
      seats: this.capacity,
      watching: this.players.filter((p) => !seated(p) && p.conn).length,
      round: this.round,
      playing: this.phase === 'playing',
      idle: this.idle(now),
    };
  }

  // ------------------------------------------------------------ internals

  /**
   * A host who is away keeps the table, and nobody stands in for them: what only the host may do waits. Back within
   * `HOST_AWAY_MS` (a reload, a tunnel, a locked phone), it is theirs as it was. Away that long, they lose it for
   * good if an heir is here. While everyone seated is away, the table waits. Leaving gives it up at once, even
   * with cards still lying in the round. Kept at every change (`changed`), so the time runs however the table
   * comes to have a host who is away (their window going, a server started anew, a host leaving it to someone away),
   * and its timer only while someone is here to have it: a table nobody is at runs none.
   */
  private keepHost(): void {
    if (!this.host || gone(this.host)) this.host = this.heir();
    if (!this.host || this.host.conn) {
      this.cancel(this.hostAway?.timer);
      this.hostAway = null;
      return;
    }
    const away = (this.hostAway ??= { since: this.tableMs(), timer: null });
    const heir = this.heir();
    const left = away.since + HOST_AWAY_MS - this.tableMs();
    if (heir?.conn && left > 0) {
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

  /**
   * One seat more or fewer, for whoever may deal and between rounds. Never fewer than are taken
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
    this.keepNow();
  }

  private start(player: Player, rng: Rng = this.rng): void {
    // Only people who are here get cards. Someone away keeps their seat and score and sits the round out.
    if (player !== this.host || this.phase === 'playing' || this.dealtTo().length < MIN_PLAYERS) return;
    this.round++;
    this.dealOut(rng);
  }

  /**
   * The cards of the round are dealt to everyone who is here: at Start in the lobby or on the score sheet, and when
   * whoever deals says to deal it over. Never otherwise: whoever sits down (or comes back) after the deal but before
   * the dealer has said Start is dealt into it as it lies (`fill`). (`rng`: for trying things out, server/aids.ts.)
   */
  private dealOut(rng: Rng = this.rng): void {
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
    this.phase = 'playing';
    this.pausedBy = null;
    this.played = 0; // the clock starts on the word NERTZ!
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
    this.played = 0;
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
  }

  /**
   * Was `victim` sniped with `card` in hand? The one judge of it (`snipedBy`), asked of the pile at `slot` for a move
   * refused on arrival there, and of every pile for a card its window put back, wherever it was let go (`seen`: each
   * pile's top a moment before the card was taken up, shared/tops.ts `PICKUP_GRACE`). Only while the card is in their
   * hand, and never of a card played before `took` says, whatever the window says. Counted once for each card that
   * did it, shown with the round's scores, and told to everyone in the room at once.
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
    const judge = (i: number) => snipedBy(state, victim.seat, card, i, since(i), this.playedMs());
    const slot = at ?? state.slots.findIndex((_, i) => judge(i));
    const snipe = slot < 0 ? null : judge(slot);
    this.note(victim, { k: 'judged', held: card, took: took.map((c) => c ?? null), ...(at === undefined ? {} : { at }), snipe: snipe && { by: snipe.by, sniperCard: snipe.card } });
    if (!snipe || this.snipes.some((s) => s.of === victim.seat && s.card === snipe.card)) return;
    this.snipes.push({ by: snipe.by, of: victim.seat, card: snipe.card });
    const msg: ServerMsg = { t: 'snipe', by: snipe.by, of: victim.seat };
    for (const p of this.players) p.conn?.send(msg);
  }

  private pastOf(game: GameState): ReturnType<typeof pastTops> {
    return (this.past ??= pastTops(game, PICKUP_GRACE + HOLD_LAG_MS));
  }

  /** The table's time, ms: the clock every timer goes by (`later`). Real time, but for a table slowed or frozen (`pace`). */
  private tableMs(): number {
    return this.paced.ms + (Date.now() - this.paced.since) * this.pace;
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
    if (this.pace === 0) return;
    timer.handle = setTimeout(() => {
      this.timers.delete(timer);
      guard(`table ${this.code}`, timer.fn);
    }, Math.max(0, (timer.due - this.tableMs()) / this.pace));
    timer.handle.unref?.();
  }

  /** Calls `timer` off: it never runs. */
  private cancel(timer: Later | null | undefined): void {
    if (!timer) return;
    if (timer.handle) clearTimeout(timer.handle);
    this.timers.delete(timer);
  }

  /**
   * For trying things out (`pace`): the table's time runs at `pace` from now; 0, frozen. The round's clock and the
   * table's time keep what they have run up, and every timer is set again to run when the table's time reaches it at
   * the new pace.
   */
  private setPace(pace: Pace): void {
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
    this.reshuffleWaiting(false);
  }

  /** Whether a reshuffle is waiting for a card in hand: its time runs from when it began to wait, whoever holds what since. */
  private reshuffleWaiting(waits: boolean): void {
    if (waits) {
      this.reshuffleTimer ??= this.later(RESHUFFLE_WAIT_MS, () => {
        this.reshuffleTimer = null;
        for (const p of this.players) this.letGo(p);
        this.settle();
      });
    } else {
      this.cancel(this.reshuffleTimer);
      this.reshuffleTimer = null;
    }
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
    });
  }

  /**
   * The windows a call by `caller` has yet to reach, once it is made: everyone else who plays the round from a window of
   * their own (here, sitting at their cards, a person). The round waits for them to say they heard it, or `hearMs`.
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
    const intent = sent.k === 'nertz' ? { k: 'nertz' as const, unheard: this.listening(player) } : named(this.state, sent);
    const now = this.playedMs();
    const result = applyIntent(this.state, at(player), intent, now);
    if (taking(player)) this.logged(intentEntry(this.state, now, at(player), intent, result)); // (someone with no hand: nothing of theirs is the round's)
    if (result.ok && intent.k === 'hold') this.took.set(at(player), { tops: this.pastOf(this.state).then(), tried: false });
    if (result.ok && intent.k !== 'heard') this.sitBack(player); // playing is sitting back down (hearing a call is not)
    if (result.ok && intent.k !== 'heard' && intent.k !== 'stuck' && intent.k !== 'end') player.acted = true; // (a vote is not playing one's cards)
    if (!result.ok && intent.k === 'move' && intent.to.k === 'pile') {
      const slot = slotOf(this.state.slots, intent.to.ace);
      if (slot >= 0) this.sniped(player, intent.cardId, [], slot); // (a race lost on the way here)
    }
    // (A refused drop still empties the hand, which everyone sees and which can end the grace window.)
    const next = result.state;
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
   * vote. Records the change (`changed`), scoring and keeping the table at once
   * if the round is over. `quiet`: the table has been quiet a while (`QUIET_MS`),
   * and is asked whether it is jammed whoever has said they are stuck.
   */
  private settle(quiet = false): void {
    if (this.phase !== 'playing' || !this.state) return this.changed();
    // A round being played that none of its people is here for, however the last of them went (a line lost, left,
    // sent away, stood up) or play opened on nobody, waits for them: paused, in the name of one who is away. Nor is any
    // vote of it complete without one of them. Otherwise its bots would play it out, or turn its stocks over, against
    // hands nobody holds, and it would be scored and recorded so. It is a pause like one of theirs: back, they unpause
    // it, as anyone in the round does. A round with someone of its own still here goes on.
    const ours = this.players.filter((p) => !p.bot && this.inRound(p));
    const waitsFor = ours.some((p) => p.conn) ? undefined : ours[0];
    if (waitsFor && (!this.pausedBy || this.pausedBy.resuming) && isLive(this.state)) this.stopPlay({ by: 'player', player: waitsFor });
    // Who has a say in its votes: whoever plays it and is here (not anyone away, standing, or up from their cards). A
    // bot goes along with ending it. And the table is jammed when no hand that is played (here or away) can get
    // anywhere: cards lying where someone got up from them will never be moved, nor will a standing player's be unless
    // they sit back down, which a jam no longer waits for. (With nobody left playing it at all, that is at once; and so
    // it is once every person dealt into it is up from their cards for good: the bots would play it out against hands
    // nobody holds.)
    const people = this.table.filter((p) => !p.bot && this.holds(p));
    const played = people.length > 0 && !people.some(taking) ? [] : this.table.filter(playing);
    const here = waitsFor ? [] : played.filter((p) => p.conn);
    const now = this.playedMs();
    const was = this.state;
    // Asked unbidden, it leaves be a table where a hand played has its nertz pile empty: that player has Nertz to call,
    // and a jam must not cut the call off. (Said stuck, they have had their say.)
    const calling = emptied(was);
    // The stocks are not turned over while the round is paused, nor under a card in hand (`reshuffleWaits`): nobody is
    // asked whether they are stuck, only, with a card in hand, whether the table is jammed, which no card undoes.
    const waits = !this.pausedBy && reshuffleWaits(was, here.map((p) => p.seat));
    const how = { k: 'settled' as const, jam: (quiet || waits) && !played.some((p) => calling.includes(p.seat)), played: played.map((p) => p.seat), here: (this.pausedBy || waits ? [] : here).map((p) => p.seat), people: here.filter((p) => !p.bot).map((p) => p.seat) };
    this.state = settled(was, how, now);
    if (this.state !== was) this.logged([now, null, how]);
    this.reshuffleWaiting(waits);
    const { status } = this.state;
    // (A round ended without a call, by a jam or a vote, is over at once: nobody was in grace.)
    if (status.at !== 'over') return this.changed();
    this.stopRoundTimer();
    const out = wentOut(this.state);
    this.unsign(); // (a hand is whoever's it is by now; kept with the round's sheet, below)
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
    this.rounds = withRounds(this.rounds, [{ round: this.round, ms, at: Date.now(), end: status.end, scores, ...(snipes.length ? { snipes } : {}) }]);
    this.phase = 'results';
    this.pausedBy = null;
    this.stopBots();
    // (With none played, the round is on the sheet all the same, but on nobody's record: see `RoundRecord.hands`.)
    const hands = scored.map(({ s, p }) => ({ ...s, player: p.id, name: p.name, account: p.account?.id ?? null, bot: p.bot?.level ?? null, out: p.out ?? null }));
    const whose = (seat: number) => this.players.find((p) => p.seat === seat);
    const log = this.log && { dealt: this.log.dealt, events: this.log.events, size: this.log.dealt.players.length, seats: this.log.dealt.players.map(({ seat }) => ({ seat, account: whose(seat)?.account?.id ?? null, bot: whose(seat)?.bot?.level ?? null })) };
    this.log = null;
    // (Handed over with each card named by its face, in the log and the snipes alike: play is over, and nothing is hidden.)
    const names = faces(this.state);
    this.record?.({ game: this.sitting, code: this.code, number: this.round, end: status.end, ms, hands, snipes: renamed(sniped, names), reshuffles: this.state.reshuffles, ...(log ? { log: renamed(log, names) } : {}) });
    this.sendOff();
    this.fill(); // the round is over: whoever waited for a seat sits down, as far as there are seats
    this.keepNow();
    this.social.tell(this.players, roundOver(this.round, this.lastRound!));
  }

  /**
   * Anyone in the round may pause it while it is being played (not once Nertz is called), and again as it counts back
   * in. Cards in hand go back, and the bots stop. Anyone in the round unpauses it, and so does the host, who may be
   * watching: it counts back in as play opens (`START_MS`, with no word), still paused, and then play goes on.
   */
  private pause(player: Player, on: boolean): void {
    if (!this.state || !(this.inRound(player) || (!on && player === this.host))) return;
    if (on) {
      if ((this.pausedBy && !this.pausedBy.resuming) || !isLive(this.state)) return;
      this.stopPlay({ by: 'player', player });
    } else {
      if (!this.pausedBy || this.pausedBy.resuming) return;
      this.pausedBy = { ...this.pausedBy, resuming: true };
      this.timeRound(START_MS, () => this.resumed());
    }
    this.changed();
  }

  /** The count back in from a pause is done: play goes on, and the round's clock, its quiet and the bots with it; and a reshuffle the pause held off is made. */
  private resumed(): void {
    if (this.phase !== 'playing' || !this.pausedBy?.resuming) return;
    this.pausedBy = null;
    this.note(null, { k: 'resumed' });
    this.playingSince = Date.now();
    this.quiet();
    for (const p of this.players) if (p.bot && this.inRound(p)) this.wake(p);
    this.settle();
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

  /** What the round's clock reads: how long the round has been played, not counting time paused. A draw is timed by it (`Draw`). */
  private playedMs(): number {
    return (this.played ?? 0) + (this.playingSince === null ? 0 : (Date.now() - this.playingSince) * this.pace);
  }

  /** The one way a round being played is paused, by `by`: its clock stops, cards in hand go back, and the bots wait (and the groups in flight, which go by that clock). */
  private stopPlay(by: Paused): void {
    if (this.pausedBy) this.stopRoundTimer(); // (paused already, and counting back in, maybe: the count is called off)
    else this.note(by.by === 'player' ? by.player : null, { k: 'paused' });
    this.pausedBy = by;
    this.stopClock();
    this.quiet(); // (paused: called off)
    this.reshuffleWaiting(false);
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
  }

  /** The call has waited as long as it waits to be heard: every window that has not said it has it is taken to have. */
  private hearingOver(): void {
    this.hearTimer = null;
    if (this.phase !== 'playing' || !this.state || yetToHear(this.state).length === 0) return; // (every window has said)
    this.note(null, { k: 'unheard' });
    for (const seat of yetToHear(this.state)) this.heard(seat);
    this.settle();
  }

  /** The call has reached `seat`'s window, or it never will now: no card it takes up from now on is in hand at the call. */
  private heard(seat: number): void {
    const result = applyIntent(this.state!, seat, { k: 'heard' }, this.playedMs());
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
    const result = applyIntent(this.state, at(player), { k: 'release' }, this.playedMs());
    if (result.ok) this.state = result.state;
    if (result.ok) this.note(player, { k: 'release' });
    this.heard(at(player));
  }

  /** A window goes, for now, for good, or to be replaced. From here on its close can do nothing more. */
  private unbind(player: Player): Conn | null {
    const conn = player.conn;
    if (conn) {
      this.conns.delete(conn);
      this.botWatchers.delete(conn);
      player.conn = null;
    }
    return conn;
  }

  /** A lost line keeps its place. Leave gives it up, however much the player has just changed the table. */
  disconnect(conn: Conn, how: 'away' | 'left' = 'away'): void {
    const player = this.conns.get(conn);
    if (!player) return;
    this.unbind(player);
    if (how === 'left') return this.up(player, how);
    // Away for now: they stay where they were, seat and all. Before the dealer's Start their hand is put aside (rule 1),
    // and back by then they are at it again; still away as play opens, they are stood up (rule 2).
    this.note(player, { k: 'away' });
    this.letGo(player);
    this.dealIn();
    this.social.dropped(player, () => this.players);
    this.settle(); // the remaining connected players may now all be stuck
  }

  // ------------------------------------------------------------ who is where
  //
  // What is known of anyone at a table is three facts, and all an event does is record one:
  //   here or away      `conn`: a window of theirs comes (`join`) or goes (`disconnect`). After a restart everyone is away,
  //                     and nobody is stood up for it in the first round played (`back`).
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
    return [...staying.filter((p) => p.conn), ...this.waiting.slice(0, Math.max(0, this.capacity - staying.length))];
  }

  /** Whoever is here waiting for a seat, first asked first. An account has only one place here (`sign`). */
  private get waiting(): Player[] {
    return this.players.filter((p) => p.queued !== null && p.conn).sort((a, b) => a.queued! - b.queued!);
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
   * A place for someone new, or someone getting up. Standing may put the watchers over their number, so even
   * someone sitting down must fit in the room as a whole. An away watcher gives way first (never the host).
   * For someone new, failing that, whoever came last of those here only watching is
   * sent away: never anyone waiting for a seat, signed in, or the host. (So windows that only watch, however many,
   * never shut the table to anyone else.)
   */
  private room(forWhom: 'sit' | 'watch' | 'stand'): boolean {
    if (forWhom === 'sit' && this.players.length < MAX_MEMBERS) return true;
    if (forWhom !== 'stand' && this.players.length > MAX_MEMBERS) return false; // a table kept before the limit
    const seatless = this.players.filter((p) => !seated(p));
    if (seatless.length < MAX_WATCHERS) return true;
    const away = seatless.find((p) => !p.conn && p !== this.host);
    if (away) {
      this.remove(away);
      return true;
    }
    const last = forWhom !== 'stand' && seatless.findLast((p) => p.queued === null && !p.account && p !== this.host);
    if (last) this.sendAway(last, 'The table filled up: your place watching went to someone new.');
    return !!last;
  }

  /** Sends `p` away for good (`up`), and their window, if open, home with `why` (it does not come straight back). */
  private sendAway(p: Player, why: string): void {
    const theirs = this.unbind(p);
    this.up(p, 'kicked');
    theirs?.close(why);
  }

  /** Whoever `conn` is, here, is signed in as `signed` from now on (null: as nobody): they play on as that, and their hand with them. */
  resigned(conn: Conn, signed: SignedAs | null): void {
    const player = this.conns.get(conn);
    if (!player) return;
    this.sign(player, signed);
    this.keepNow();
  }

  /** Some signing in may be over (server/accounts.ts): whoever here, or away, was signed in by it plays on as nobody. */
  lapse(): void {
    if (this.unsign()) this.keepNow();
  }

  /**
   * Whoever here, or away, was signed in by a signing in that is over is nobody, and their hand nobody's. True if anyone was.
   */
  private unsign(): boolean {
    const over = this.players.filter((p) => p.account && !this.stands(p.account.session));
    for (const p of over) this.become(p, null);
    if (over.length) this.signGuests();
    return over.length > 0;
  }

  /** `account` is gone (server/profile.ts): whoever here was signed in as it plays on as nobody's, no hand of theirs is kept as its, and nobody is told where its page was. */
  forgetAccount(account: string): void {
    const theirs = this.players.filter((p) => p.account?.id === account);
    for (const p of theirs) this.become(p, null);
    if (this.reline(account, null) || theirs.length) this.keepNow();
  }

  /** `account` has changed (server/profile.ts): whoever here is signed in as it is it as it now is. */
  reaccount(account: SignedAs): void {
    const theirs = this.players.filter((p) => p.account?.id === account.id);
    for (const p of theirs) {
      p.account = kept({ ...account, session: p.account!.session });
      p.name = account.name ?? p.name;
    }
    if (this.reline(account.id, account.private ? null : account.handle) || theirs.length) this.keepNow();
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

  /** Where anyone, person or bot, sits down: at `seat` (from `seatFor`), and at the end of the order they sat in. */
  private sitDown(p: Player, seat: number): void {
    p.seat = seat;
    p.sat = this.sittings++;
    p.claim = p.sat;
    p.queued = null;
  }

  /**
   * The seat for `p` to take: the one they had in the last round if nobody has it (their colour, and their place), or
   * else the lowest free one; null when the table is full (no seat of `seats` free). A bot, new, has no last round.
   */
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
    for (const p of this.waiting) {
      const seat = this.seatFor(p);
      if (seat === null) break;
      this.sitDown(p, seat);
    }
  }

  /**
   * The one place where it is recorded that `p` is up from the table for good (`Player.out`): they chose to watch (their
   * word, or that of whoever deals: `sit`; away as play opened: `opened`), left (`disconnect`), or were sent away (`kick`, a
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
    if (gone(p)) this.social.away(p, this.players);
    else this.social.unseated(p, this.players); // (watching, as far as the chat goes, from now: their seat is held only for their cards)
    this.dealIn();
    if (!this.holds(p)) delete p.ready; // (ready for the hand they had, not whichever they sit down to)
    this.sendOff();
    this.fill(); // (whoever waits for a seat has the one this frees, once no round is being played)
    if (!cards) return this.changed();
    this.settle();
    this.quiet(false);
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
    this.signGuests();
    if (this.phase === 'playing' && this.state) return; // (standing is for the round: until it is scored, or dealt over)
    for (const p of this.players.filter((q) => q.standing)) {
      delete p.standing;
      this.watch(p);
    }
  }

  /**
   * `p` gives up their seat to watch. Room is made among those watching if it can be (`room`), but they watch whether
   * or not: nobody up from a seat is refused a place to be. (Over `MAX_WATCHERS` only by seats given up, so the room
   * never holds more than `MAX_MEMBERS`.)
   */
  private watch(p: Player): void {
    if (seated(p)) this.room('stand'); // (someone only queued is among the unseated already: no room to make, and never themself to remove)
    p.seat = p.queued = null;
    this.social.unseated(p, this.players);
  }

  /**
   * The one place where anyone is taken off the list. Their lines of the rounds played stay on the score sheet as
   * theirs (they go by who, not by seat). The table falls to its heir if they hosted it.
   */
  private remove(p: Player): void {
    this.cancel(p.bot?.timer);
    this.players = this.players.filter((q) => q !== p);
    if (this.host === p) this.host = null; // keepHost chooses once everyone is in place
    this.social.away(p, this.players);
  }

  /** A person at a seat, one here if possible. Only with no such seats (even away) can someone waiting or watching inherit. */
  private heir(): Player | null {
    const people = this.table.filter((p) => !p.bot && !p.out);
    return people.find((p) => p.conn) ?? people[0] ?? this.waiting[0] ?? this.players.find((p) => p.conn && !p.bot) ?? null;
  }

  // ------------------------------------------------------------ bots

  /** What a bot is at this table just now: its level, at the number of players dealt in and the piles out in the middle. */
  private botNow(bot: NonNullable<Player['bot']>): BotNow {
    return botAt(botOf(bot.level), this.state?.players.length ?? 2, this.state?.slots.filter((pile) => pile !== null).length ?? 0);
  }

  /**
   * Whoever deals seats a bot, and takes one off (`removeBot`): in the lobby, on the score sheet, and before their
   * Start, never once it is pressed. A bot sits down and gets up the way a person does: before Start it is dealt its
   * seat's hand (`fill`), and taken off it puts that hand aside (`up`). Nobody else's face-up cards change.
   * `as` and `backs`: what it was called and played with at the table it comes from (client/net.ts `playOnline`).
   */
  private addBot(by: Player, level: BotLevel, as?: string, backs?: Backs): void {
    if (by !== this.host || (this.phase === 'playing' && !this.unplayed)) return;
    const seat = this.seatFor();
    if (seat === null || this.players.length >= MAX_MEMBERS) return;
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
    const bot: Player = { id, token: `bot:${id}`, account: null, name, seat: null, queued: null, look: PLAIN_LOOK, score: 0, conn: BOT_CONN, ack: -1, dirty: false, told: 0, bot: { level, memory: freshMemory(), timer: null, pending: null } };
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
    this.rounds = [];
    this.state = null;
    this.phase = 'lobby';
    this.fill();
    this.changed();
  }

  /** `player`'s cards now look as `to` says (`rechosen`, for their backs); false if that is how they looked. A lot chosen while a round is on is drawn at once. */
  private dress(player: Player, to: Look): boolean {
    const was = player.look;
    const backs = rechosen(was.backs, to.backs);
    if (was.deck === to.deck && was.night === to.night && was.bare === to.bare && was.colour === to.colour && was.nertzLeft === to.nertzLeft && was.backs === backs) return false;
    player.look = { ...to, backs };
    if (was.colour !== to.colour) player.claim = this.sittings++; // another colour: whoever has it already keeps it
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
    if (this.phase !== 'playing' || !this.state || !isLive(this.state) || this.pausedBy) return;
    if (bot.pending) {
      const before = this.state;
      const { intent, memory } = bot.pending;
      // The table moved on while it was making up its mind and the move it meant to make is gone (someone took the
      // pile): it does not go through the motions of a move it can see is lost. It thinks again, briefly.
      if (intent.k === 'move' && !applyIntent(before, at(player), intent, this.playedMs()).ok) return this.rethink(player);
      if (intent.k === 'move') return this.fly(player);
      bot.pending = null;
      if (this.intent(player, player.ack + 1, intent)) bot.memory = memory;
    }
    this.decide(player);
  }

  /**
   * The bot looks the table over and picks its next action, done after a pause (less `spent`: time already gone on a
   * move). Once play has closed there is none: a card it was carrying at a Nertz call still lands (`fly`), and that is all.
   */
  private decide(player: Player, spent = 0): void {
    const bot = player.bot!;
    if (this.phase !== 'playing' || !this.state || !isLive(this.state)) return;
    // A bot waits to see what its draw turns up (bot.ts): it looks its hand over when the group is down.
    const now = this.playedMs();
    const mine = this.state.players.find((p) => p.seat === at(player));
    const draw = mine && inFlight(this.state, mine, now);
    if (draw) {
      this.cancel(bot.timer);
      bot.timer = this.later(landsAt(draw) - now, () => this.decide(player));
      return;
    }
    bot.pending = this.choose(player);
    this.wake(player, false, spent);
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
    const frames = flightFrames(this.state!, at(player), intent, this.botNow(bot).hand, player.look.nertzLeft);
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
      if (this.intent(player, player.ack + 1, intent)) bot.memory = memory; // (a refused drop changes the table too: the card goes home)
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
      free: () => this.players.length < MAX_MEMBERS && this.seatFor() !== null,
      seat: () => at(by),
      bots: () => this.players.filter((p) => p.bot && this.state?.players.some((g) => g.seat === p.seat)).map((p) => p.seat!),
      watch: () => this.up(by, 'stood'),
      dropBot: () => {
        const player = this.table.findLast((p) => p.bot);
        if (!player?.bot) return;
        this.cancel(player.bot.timer);
        player.bot = undefined;
        player.conn = null;
      },
      hostAway: (name) => {
        if (this.players.length >= MAX_MEMBERS) return;
        const id = this.ids++;
        // (Their token, like a bot's, is one no client's may be: nobody comes back as them.)
        const host: Player = { id, token: `away:${id}`, account: null, name, seat: null, queued: null, look: PLAIN_LOOK, score: 0, conn: null, ack: -1, dirty: false, told: 0 };
        this.players.push(host);
        const seat = this.seatFor();
        if (seat !== null) this.sitDown(host, seat);
        this.host = host;
      },
      addBot: (level = 'slow') => this.addBot(by, level),
      start: (rng) => this.start(this.host ?? by, rng),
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
      nertzLeft: () => this.players.filter((p) => p.bot).forEach((p, i) => i % 2 === 0 && this.dress(p, { ...p.look, nertzLeft: true })),
      played: (ms) => {
        for (const p of this.table) p.acted = true;
        this.played = ms; // (play opened just now: the clock reads this)
        this.log = null;
      },
      call: (seat) => {
        const bot = this.players.find((p) => p.bot && p.seat === seat);
        if (!bot?.bot) return;
        this.cancel(bot.bot.timer);
        bot.bot.timer = null;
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
    const { observance, release, focus, plans } = this.botNow(bot);
    const choice = chooseIntent(viewFor(this.state!, at(player)), at(player), this.playedMs(), bot.memory, this.rng, observance, release, focus, plans);
    if (choice) bot.memory = { ...bot.memory, blind: choice.memory.blind };
    return choice;
  }

  /**
   * Every window watching the bots (`botWatchers`) is told, for each bot at the table, the card it is about to move, the
   * cards of the moves it is overlooking, and the pause it is thinking through, if it is (`thinks`: on the table's time,
   * which each window runs at the pace it is shown).
   */
  private showBots(): void {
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
    bot.pending = this.choose(player);
    this.cancel(bot.timer);
    this.nap(player, Math.max(FLIGHT_STEP_MS, Math.min(RETHINK_MS, this.botNow(bot).delayMs) * (0.6 + 0.8 * this.rng())), true);
  }

  private stopBots(): void {
    for (const p of this.players) {
      this.cancel(p.bot?.timer);
      if (p.bot) p.bot.timer = null;
    }
  }

  /** A new score sheet, a change of account or the table going private or public: keep the new revision at once. */
  private keepNow(): void {
    this.keeping = true;
    this.changed();
  }

  /** Records a change: bumps rev, marks who is owed a snapshot (default everyone) and schedules one flush. */
  private changed(only?: Player): void {
    if (!only) this.keepHost(); // (what only one of them is told is no change to who is here)
    if (this.state) this.pastOf(this.state).saw(this.state);
    this.rev++;
    if (this.keeping && !only) {
      this.keeping = false;
      this.keep?.(this);
    }
    for (const p of only ? [only] : this.players) if (!p.bot && p.conn) p.dirty = true;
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
        ...(p.claim !== undefined ? { claim: p.claim } : {}),
        name: p.name,
        ...(p.account?.picture ? { picture: p.account.picture } : {}),
        ...(you.account && p.account && !p.account.private && p !== you ? { handle: p.account.handle } : {}),
        ...(!p.account && !p.bot ? { guest: true as const } : {}),
        connected: p.conn !== null,
        ...(p.out ? { up: p.out } : p.standing ? { up: 'now' as const } : {}),
        score: p.score,
        rounds: p.rounds ?? 0,
        calls: p.calls ?? 0,
        isHost: p === this.host,
        ...(dealt && (p.bot || p.ready) && hand(p) ? { ready: true } : {}),
        ...(p.acted ? { acted: true as const } : {}),
        bot: p.bot?.level,
        ...(p.queued !== null ? { queued: true } : {}),
        look: p.look,
      })),
      seats: this.seats,
      unlisted: this.unlisted,
      game,
      timerMs: this.roundTimer ? Math.max(0, this.roundTimer.endsAt - this.tableMs()) : null,
      clock: this.played === null ? null : { ms: this.playedMs(), running: this.playingSince !== null, ...(this.pace !== 1 && { pace: this.pace }) },
      paused: this.pausedBy?.by === 'player' ? { by: 'player', id: this.pausedBy.player.id, ...(this.pausedBy.resuming && { resuming: true as const }) } : this.pausedBy,
      rounds: this.rounds.slice(Math.min(you.told, Math.max(0, this.rounds.length - 1))).map(told(you)), // (what this connection has not had, and always the latest)
      testing: this.testing(),
    };
  }
}
