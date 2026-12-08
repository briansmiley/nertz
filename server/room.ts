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
import { applyIntent, beforeStart, deal, expireGrace, finishDeal, hasOpened, inRound, isLive, landed, landsAt, openPlay, refused, resolveEndVote, resolveStuck, scoreRound, setUpBusy, setUpDeal, setUpFinished, snipedBy, startCountdown, viewFor, wentOut, withHands, yetToHear, type Rng } from '../shared/engine';
import { anotherBack, backPool, DEAL_MS, DRAG_BURST, DRAG_RATE, fewestSeats, freeSeats, GRACE_MS, MAX_PLAYERS, MAX_WATCHERS, MIN_PLAYERS, PLAIN_LOOK, START_MS, taking, type Backs, type ClientMsg, type DragAt, type Look, type ScreenAsked, type ServerMsg, type SetUp } from '../shared/protocol';
import type { Account, BotLevel, GameState, Intent, Pause, Phase, PlayerState, RoomView, RoundResult, Seats, TableSummary, Up } from '../shared/types';
import { botAt, chooseIntent, freshMemory, type BotMemory } from './bot';
import { FLIGHT_MS, FLIGHT_STEP_MS, flightFrames } from '../shared/flight';
import { DEFAULT_SETTINGS, type TableSettings } from '../shared/settings';
import type { Named } from '../shared/chat';
import { PICKUP_GRACE, pastTops, type Tops } from '../shared/tops';
import { roundOver, Social, type KeptSocial } from './chat';
import { guard } from './guard';
import type { RoundRecord } from './rounds';

/**
 * Whether the aids for trying things out are on: set-up deals (`?deal=`) and a bot going out on demand (Shift+N). On in
 * local development (any NODE_ENV but production) and wherever `TESTING=1` is set (previews and staging); off on
 * production. Read each time, so that a test can set it. Every window is told, in `RoomView.testing`.
 */
export const testing = (env: NodeJS.ProcessEnv = process.env): boolean => env.TESTING === '1' || env.NODE_ENV !== 'production';

/**
 * Who someone at a table is signed in as, as far as a room cares: who (never sent to anyone), where their page is and
 * whether it is theirs alone, and the picture they put up. As it was when they joined, or since changed (`reaccount`).
 */
export type SignedAs = Pick<Account, 'id' | 'handle' | 'picture' | 'private'>;
/** Only what a room keeps, of whatever it is handed. */
const kept = ({ id, handle, picture, private: hidden }: SignedAs): SignedAs => ({ id, handle, picture, private: hidden });

/** A random id. (A window that plays offline has no `randomUUID` where its page is not a secure one: plain http, on anything but localhost.) */
function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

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
  /** When they last sat down (a count, not a clock: lower is earlier). Their seat is their colour, so the lobby lists by this instead: whoever sits down goes to the end. */
  sat?: number;
  /** Their number in the queue for a seat (a count, not a clock: lower is earlier); null when they are not in it. Never set together with `seat`. */
  queued: number | null;
  /**
   * Up from the table for good: they chose to watch ('stood': their own word, that of whoever deals, or away as play
   * opened, rule 2), left ('left'), or were sent away by whoever deals ('kicked'). A fact, recorded in `up` and nowhere
   * else; what follows from it is rule 4 (`who is where`). With cards of theirs in a round not over it is all one for
   * the round: the cards lie where they are and are scored as they lie (if they played them: rule 3); they play no more
   * of it and have no say in its votes; and they hold the seat only for those cards. What becomes of them once none
   * lie there (`sendOff`: at once, with none) is what this says: whoever stood up is watching, whoever left is off the
   * list, and whoever was sent away is off the score sheet too. Only someone who stood up is still here meanwhile: the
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
  /** How many rounds their score is the sum of: those they played (rule 3, `settle`). */
  rounds?: number;
  /** How many of those rounds they ended by calling Nertz. */
  calls?: number;
  /** The faces and backs this player chose; everyone sees their cards drawn so. */
  look: Look;
  /** Where the chat begins for them: see `Member.chatFrom` (server/chat.ts). Set as they first join, and kept with them. */
  chatFrom?: number;
  /** What is left of this player's allowance of card-position reports (`drag`), and when it was last topped up. */
  drags?: { left: number; at: number };
  /** Said they are ready for Start, for the round now dealt. */
  ready?: boolean;
  /**
   * Has done something with their cards in the round now dealt: a move, a draw, a hold (anything the engine takes but
   * a vote, or hearing a call). Only their hand is scored and recorded (rule 3, `settle`): one nobody touched was
   * nobody's round, and counts for and against nobody. Set in `intent`, the one way anything is played; cleared at each deal.
   */
  acted?: true;
  /** Set for a bot. A bot is a player like any other, except that its `conn` is `BOT_CONN` and it never hosts. */
  bot?: { level: BotLevel; memory: BotMemory; timer: ReturnType<typeof setTimeout> | null; pending: { intent: Intent; memory: BotMemory } | null };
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

/** What a bot has for a connection: it counts as connected and is told nothing (it looks for itself, on its timer). */
const BOT_CONN: Conn = { send: () => {}, close: () => {} };
/** The bots' names at a table opened into a screen with long names (`screen`): as long as a name may be. */
const LONG_NAMES = ['Bartholomew Quincey', 'Maximiliana Rosewood', 'Constantinople Jones', 'Wilhelmina Blackwood', 'Archibald Pennyworth', 'Seraphina Montgomery', 'Ptolemy Vanderbilt', 'Evangeline Holloway', 'Leopoldine Ashcombe'];
/** How long after play opens a bot goes out, at a table opened into the `nertz` screen. */
const NERTZ_SCREEN_MS = 1500;
/** How long each round played out on the way to a screen's sheet ran, in turn: 4:12, 6:47, 2:58. */
const SCREEN_ROUND_MS = [252_000, 407_000, 178_000];
/** What a table opened into a screen is dealt by, so that it is dealt the same every time: a seeded linear congruential generator. */
const screenRng = (): Rng => {
  let s = 433;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
};
const BOT_NAMES = ['Bot Ada', 'Bot Bix', 'Bot Cleo', 'Bot Dot', 'Bot Eli', 'Bot Fay', 'Bot Gus', 'Bot Hal', 'Bot Ivy', 'Bot Jem'];

/**
 * Which `Kept` this server writes. Whatever changes what is in one (a field of the room, of a player, of the engine's
 * `GameState`) puts it up by one, and adds to `UPGRADES` how one of the last version becomes one of this, where it can:
 * a table kept by a server from before is then brought back upgraded, and without one it is not brought back. The same
 * change deletes every upgrade from a version older than production's (the `kept` of https://nertz.fly.dev/healthz):
 * once production writes a version, no table of an older one is left.
 */
export const KEPT = 7;
/**
 * The shape of a `Kept` of each version: its fingerprint, as server/room.test.ts takes it (every path in one, and the
 * kind of value there). That test fails when a table's shape is not the one written here for `KEPT`: then put `KEPT`
 * up by one and add the new shape under it. Never change one already here.
 */
export const KEPT_SHAPES: Readonly<Record<number, string>> = { 2: '54d987844e44', 3: 'eb04bb1f703b', 4: '984c1401271b', 5: 'e032cac88e2e', 6: 'ae020c89bbfe', 7: '9b0caf20197d' };

/**
 * How a `Kept` of each version before `KEPT` becomes one of the next, on the JSON as it was written: `Room.restored`
 * takes one up step by step to `KEPT`, and puts its `v` up with each. A version with none here is not brought back.
 */
const UPGRADES: Readonly<Partial<Record<number, (kept: Kept) => Kept>>> = {
  // Each player keeps where their chat begins (SMI-378). Before, everyone at the table was shown all of it: so they still are.
  4: (kept) => ({ ...kept, players: kept.players.map((p) => ({ ...p, chatFrom: 0 })) }),
  // Only a hand played is recorded (SMI-403). Of a round under way, nobody's was known to be: so each is, as before.
  5: (kept) => {
    const under = kept.phase === 'playing' && kept.state && hasOpened(kept.state) ? kept.state : null; // (a count comes back before Start: `halt`)
    return { ...kept, players: kept.players.map((p) => (under?.players.some((g) => g.seat === p.seat) ? { ...p, acted: true as const } : p)) };
  },
  // The sitting's rounds are kept (SMI-423), where only the last was: it is the first of them. (Its time is known only while its sheet is up.)
  6: (kept) => {
    const { lastRound, ...rest } = kept as Kept & { lastRound: Omit<RoundResult, 'round' | 'ms'> | null };
    const up = kept.phase === 'results';
    return { ...rest, rounds: lastRound ? [{ ...lastRound, round: up ? kept.round : kept.round - 1, ms: up ? (kept.played ?? 0) : 0 }] : [] };
  },
};

/** Someone in the room as they are kept: all of a `Player` but what goes with a connection, and of a bot only how quick it is. */
interface KeptPlayer extends Omit<Player, 'conn' | 'ack' | 'dirty' | 'drags' | 'bot'> {
  bot?: BotLevel;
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
  /** Whether the aids for trying things out are on, asked each time: `testing` (the default), which goes by this process's environment. */
  testing?: () => boolean;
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
  /** For each seat, the middle's tops from before it took up the card it last did (`past`): how far back its snipes go. */
  private took = new Map<number, Tops>();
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
  /** Whoever opened the room. See `dealer` for who may actually start a round. */
  private host: Player | null = null;
  private flushScheduled = false;
  /**
   * The timer of the round's timed status, while one runs, and when it is up (ms epoch): the deal (`dealing`), the
   * "1, 2, 3" (`countdown`) or the wait for held cards once Nertz is called (`grace`); the status says which. Each is
   * set on the way into its status (`timeRound`, which calls off whatever ran before) and is gone on the way out: it
   * fired, or the round was dealt anew or is over.
   */
  private roundTimer: { handle: ReturnType<typeof setTimeout>; endsAt: number; fn: () => void } | null = null;
  /** Within the grace after a call, the end of its wait to be heard (`hearMs`): set with the round timer, and called off with it. */
  private hearTimer: ReturnType<typeof setTimeout> | null = null;
  /** The last round whose start the chat was told of. */
  private startTold = 0;
  /** A fact of the table: back from a restart (`restored`), with everyone away, and play not opened since (`opened`). Rule 2 goes by it: nobody is stood up for being away yet. */
  private back = false;
  /** Who paused the round in play, if it is paused (`Pause`, with the player themself): someone in the room, or the server stopping for an update (`halt`). */
  private pausedBy: Paused | null = null;
  /** The round's clock: what it had run up before it was last stopped, and since when it is running now (ms epoch; null while it is not). */
  private played: number | null = null;
  private playingSince: number | null = null;
  private readonly rng: Rng;
  private readonly deal: typeof deal;
  private readonly schedule: (flush: () => void) => void;
  private readonly hearMs: number;
  private readonly record: RoomOptions['record'];
  private readonly testing: () => boolean;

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
      if (!this.room()) return 'That room is full.';
      player = { id: this.ids++, token, account: null, name, seat: null, queued: null, look: PLAIN_LOOK, score: 0, conn: null, ack: -1, dirty: false };
      this.players.push(player);
    } else if (player.conn) {
      // A second socket as them (another tab or device, or a reconnect racing the old socket's close): newest wins.
      const old = player.conn;
      this.conns.delete(old);
      old.close(player.token === token ? 'This seat was opened in another tab.' : 'This seat was opened somewhere else.');
      this.letGo(player); // whatever the old socket was dragging is not in this one's hand
    }
    // Whoever this window was before it was signed in as them, only watching, was them all along: there is one of them.
    const was = this.players.find((p) => p !== player && p.token === token && !gone(p) && !seated(p) && !p.bot);
    if (was) {
      if (was.conn) {
        this.conns.delete(was.conn);
        was.conn.close('This seat was opened somewhere else.');
      }
      this.remove(was);
    }
    player.token = token; // this window is them now: its reconnects find them
    // (Come back signed in as someone already seated at the table, in another window, they are nobody here: one hand to an account.)
    const as = seated(player) && this.seatedAs(account, player) ? null : account;
    Object.assign(player, { name, account: as, conn, ack: -1 });
    this.conns.set(conn, player);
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
    switch (msg.t) {
      case 'start':
        return this.start(player, msg.deal);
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
        if (!who || who.bot || who.out || (who !== player && player !== this.dealer)) return;
        // Someone getting up from their own cards in a round being played stands, and may sit back down until it is over.
        // (Before play opens, or by the word of whoever deals, it is for good: `up`, below.)
        if (who === player && this.holds(who) && hasOpened(this.state!)) {
          if (msg.on) return this.sitBack(who);
          if (who.standing) return;
          who.standing = true;
          this.settle(); // (without their say, everyone else may now all be stuck, or all have voted)
          return this.changed();
        }
        if (msg.on) {
          if (seated(who) || who.queued !== null) return;
          who.queued = ++this.queue; // behind whoever is waiting already
        } else {
          if (!seated(who) && who.queued === null) return;
          if (seated(who) && !this.room()) return; // (no room among those watching)
          return this.up(who, 'stood');
        }
        this.fill(); // a seat is theirs at once if there is one; or the one they left is someone's who was waiting
        return this.changed();
      }
      case 'host': {
        // Whoever deals may hand the table on, to a person at it: theirs from then on. (A host who stands up to watch keeps it unless they do.)
        const to = this.players.find((p) => p.id === msg.id);
        if (player !== this.dealer || !to || to.bot || to.out || !seated(to) || to === this.host) return;
        this.host = to;
        return this.changed();
      }
      case 'kick': {
        // Whoever deals may send a person away, at any time (a round in play too): wherever they are in the room, and whether they are here or away.
        const out = this.players.find((p) => p.id === msg.id);
        if (player !== this.dealer || !out || out.bot || out === player || out.out === 'kicked') return;
        const theirs = out.conn;
        if (theirs) {
          this.conns.delete(theirs);
          out.conn = null;
        }
        this.up(out, 'kicked');
        theirs?.close('You were removed from the table by whoever deals.'); // (their window goes home, and does not come straight back)
        return;
      }
      case 'addBot':
        return this.addBot(player, msg.level, msg.name, msg.backs);
      case 'removeBot':
        return this.removeBot(player, msg.seat);
      case 'reset':
        return this.reset(player);
      case 'redeal':
        // Whoever deals may deal the round over, at any point of it: nothing of it is scored, and everyone who is here now is in it.
        if (player !== this.dealer || this.phase !== 'playing' || !this.state || this.dealtTo().length < MIN_PLAYERS) return;
        this.stopBots();
        for (const p of this.players) if (p.bot) p.bot.pending = null; // what a bot was about to do was about cards that are gone
        return this.dealOut();
      case 'debugBotOut':
        return this.debugBotOut(player);
      case 'screen':
        return this.screen(player, msg);
      case 'botName': {
        // Whoever deals names the bots: any time, like their backs. (Not a name someone at the table has.)
        const bot = this.players.find((p) => p.seat === msg.seat);
        if (player !== this.dealer || !bot?.bot || this.players.some((p) => p !== bot && p.name === msg.name)) return;
        bot.name = msg.name;
        return this.changed();
      }
      case 'botBack': {
        // Whoever deals dresses the bots: any time, since it changes nothing but how their cards look.
        const bot = this.players.find((p) => p.seat === msg.seat);
        if (player !== this.dealer || !bot?.bot) return;
        if (!this.dress(bot, { ...bot.look, backs: msg.backs })) return;
        return this.changed();
      }
      case 'pause':
        return this.pause(player, msg.on);
      case 'seat':
        // A seat is a colour, and a place round the table. Only before the first deal (a round's cards go by seat), and only an empty one.
        // (Not for someone without one: a seat is theirs by asking, and by the queue.)
        if (this.phase !== 'lobby' || !seated(player) || this.players.some((p) => p.seat === msg.seat)) return;
        player.seat = msg.seat;
        return this.changed();
      case 'deck':
        if (!this.dress(player, msg.look)) return;
        return this.changed();
      default:
        return this.social.handle(player, this.players, player === this.dealer, msg);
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
      players: this.players.map(({ conn, ack, dirty, drags, bot, ...p }) => ({ ...p, ...(bot ? { bot: bot.level } : {}) })),
      host: this.host?.id ?? null,
      played: this.played === null ? null : this.playedMs(),
    };
  }

  /**
   * Whoever `conn` is takes the table away, to play it on in a window of their own (client/local.ts): only the one
   * person in the room, with bots. With anyone else there (at the table or watching, here or away, or gone with cards
   * of theirs still lying) it stays, and this is null. Taken, it is as it is kept, and over here: nobody is at it
   * (`empty`), nothing of it runs, and its round is told to nobody.
   */
  carried(conn: Conn): Kept | null {
    const player = this.conns.get(conn);
    if (!player || this.players.some((p) => !p.bot && p !== player)) return null;
    const kept = this.kept();
    this.close();
    this.conns.clear();
    this.players = [];
    return kept;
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
    room.players = kept.players.map(({ bot, ...p }): Player => ({ ...p, conn: bot ? BOT_CONN : null, ack: -1, dirty: false, ...(bot ? { bot: { level: bot, memory: freshMemory(), timer: null, pending: null } } : {}) }));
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
      guard(`table ${this.code}`, () => p.conn?.send({ t: 'state', rev: this.rev, ack: p.ack, room: this.view(p) })); // (one snapshot that fails costs nobody else theirs)
    }
  }

  /** The room as the home page lists it, for anyone: see `TableSummary`. */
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
   * Who may start a round: the host, or while the host has no live connection
   * the first connected player. The role returns to the host when they do
   * (a reload must not cost them the table).
   */
  private get dealer(): Player | null {
    return this.host?.conn ? this.host : (this.table.find((p) => p.conn && !p.bot) ?? this.host);
  }

  /** Table settings belong to whoever may deal, and stand still while a round is on. Anyone else is ignored. */
  private configure(player: Player, patch: Partial<TableSettings>): void {
    if (player !== this.dealer || this.phase === 'playing') return;
    this.settings = { ...this.settings, ...patch };
    this.changed();
  }

  /**
   * One seat more or fewer, for whoever may deal and between rounds, like the settings. Never fewer than are taken
   * (nobody is stood up: lowered, it only leaves fewer to be had), nor than a round needs, nor more than the table
   * seats; raised, the queue sits down.
   */
  private resize(player: Player, step: 1 | -1): void {
    if (player !== this.dealer || this.phase === 'playing') return;
    const to = Math.min(MAX_PLAYERS, Math.max(fewestSeats(this.seats), this.capacity + step));
    if (to === this.capacity) return;
    this.capacity = to;
    this.fill();
    this.changed();
  }

  /** On or off the home page's list: for whoever may deal, like the seats, but at any time, a round on or not. */
  private unlist(player: Player, on: boolean): void {
    if (player !== this.dealer || on === this.unlisted) return;
    this.unlisted = on;
    this.changed();
  }

  private start(player: Player, setUp?: SetUp, rng: Rng = this.rng): void {
    // Only people who are here get cards. Someone away keeps their seat and score and sits the round out.
    if (player !== this.dealer || this.phase === 'playing' || this.dealtTo().length < MIN_PLAYERS) return;
    this.round++;
    this.dealOut(setUp, rng);
  }

  /**
   * The cards of the round are dealt to everyone who is here: at Start in the lobby or on the score sheet, and when
   * whoever deals says to deal it over. Never otherwise: whoever sits down (or comes back) after the deal but before
   * the dealer has said Start is dealt into it as it lies (`fill`). (`rng`: a table opened into a screen is dealt by its own.)
   */
  private dealOut(setUp?: SetUp, rng: Rng = this.rng): void {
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
    for (const p of this.players) {
      delete p.ready;
      delete p.acted; // (whatever they did was with cards that are gone)
    }
    for (const p of this.players) this.draw(p); // (whoever is on a lot with nothing drawn: dealt in or not, here or away)
    this.state = this.deal(dealt.map((p) => p.seat), rng);
    // A set-up deal (`?deal=aces`) is for trying things out: only where `testing` is on.
    if (setUp && this.testing()) this.state = setUpDeal(this.state, setUp);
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
    if (player !== this.dealer || this.state?.status.at !== 'ready' || this.players.filter((p) => this.inRound(p)).length < MIN_PLAYERS) return;
    this.state = startCountdown(this.state);
    this.aside = []; // (from here on nobody sits down at a hand)
    this.timeRound(START_MS, () => this.opened());
    this.changed();
  }

  /** "...NERTZ!": play opens, and everyone's next snapshot (one flush) shows the nertz tops. */
  private opened(): void {
    if (this.phase !== 'playing' || !this.state) return;
    this.state = openPlay(this.state);
    // Told once a round, where the chat is: not again if the round is dealt over and started anew.
    if (this.startTold !== this.round) this.social.tell(this.players, { k: 'started', round: (this.startTold = this.round) });
    this.played = 0;
    this.playingSince = Date.now();
    // Rule 2 (see `who is where`): whoever is still away as play opens is stood up; they watch, their score kept, and
    // may take a seat again once back. (Not the first time after a restart: everyone came back away, and their windows
    // may not have found it yet. Nor with nobody here at all: then the round waits for them, `unattended`.)
    const away = this.table.filter((q) => taking(q) && !q.conn);
    if (!this.back && this.table.some((q) => !q.bot && q.conn)) for (const p of away) this.up(p, 'stood');
    this.back = false;
    // Play is open: the bots start looking at their cards now, like everyone else.
    for (const p of this.players) if (p.bot && this.inRound(p)) this.wake(p, true);
    this.unattended();
    this.settle();
    this.changed();
  }

  /**
   * Was `victim` sniped with `card` in hand? The one judge of it (`snipedBy`), asked of the pile at `slot` for a move
   * refused on arrival there, and of every pile for a card its window put back, wherever it was let go (`seen`: each
   * pile's top a moment before the card was taken up, shared/tops.ts `PICKUP_GRACE`). Only while the card is in their
   * hand, and never of a card played before `took` says, whatever the window says. Counted once for each card that
   * did it, shown with the round's scores, and told to everyone in the room at once, and where the chat is.
   */
  private sniped(victim: Player, card: string, seen: (string | null)[], at?: number): void {
    if (this.phase !== 'playing' || !this.state || !taking(victim)) return;
    const { state } = this;
    const took = this.took.get(victim.seat);
    if (!took || state.players.find((p) => p.seat === victim.seat)?.holding !== card) return;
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
    if (!snipe || this.snipes.some((s) => s.of === victim.seat && s.card === snipe.card)) return;
    this.snipes.push({ by: snipe.by, of: victim.seat, card: snipe.card });
    const msg: ServerMsg = { t: 'snipe', by: snipe.by, of: victim.seat, slot };
    for (const p of this.players) p.conn?.send(msg);
    const by = this.players.find((p) => p.seat === snipe.by);
    if (by) this.social.tell(this.players, { k: 'sniped', by: named(by), of: named(victim) });
  }

  private pastOf(game: GameState): ReturnType<typeof pastTops> {
    return (this.past ??= pastTops(game, PICKUP_GRACE + HOLD_LAG_MS));
  }

  /** Every timer the room sets: `fn` runs in `ms`, guarded (see server/guard.ts), and the timer never holds the process open. */
  private later(ms: number, fn: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => guard(`table ${this.code}`, fn), ms);
    timer.unref?.();
    return timer;
  }

  /** The round's timed status lasts `ms`, then `fn` moves it on. Whatever was timed before is called off. */
  private timeRound(ms: number, fn: () => void): void {
    this.stopRoundTimer();
    this.roundTimer = {
      endsAt: Date.now() + ms,
      fn,
      handle: this.later(ms, () => {
        this.roundTimer = null; // (a timer called off never fires: one that fires is this one)
        fn();
      }),
    };
  }

  private stopRoundTimer(): void {
    if (this.roundTimer) clearTimeout(this.roundTimer.handle);
    if (this.hearTimer) clearTimeout(this.hearTimer);
    this.roundTimer = this.hearTimer = null;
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
    if (result.ok && intent.k === 'hold') this.took.set(at(player), this.pastOf(this.state).then());
    if (result.ok && intent.k !== 'heard') this.sitBack(player); // playing is sitting back down (hearing a call is not)
    if (result.ok && intent.k !== 'heard' && intent.k !== 'stuck' && intent.k !== 'end') player.acted = true; // (a vote is not playing one's cards)
    if (!result.ok && intent.k === 'move' && intent.to.k === 'slot') this.sniped(player, intent.cardId, [], intent.to.i); // (a race lost on the way here)
    // A refused drop still empties the hand (see `refused`), which everyone sees and which can end the grace window.
    // And a group whose time has come is down whether or not the intent is taken: its sender's window has it down already.
    const next = result.ok ? result.state : refused(landed(this.state, now), at(player), intent);
    if (next === this.state) return this.changed(player), false; // rejected: only the sender needs to hear (its ack moved)
    const called = next.status.at === 'grace' && this.state.status.at !== 'grace';
    this.state = next;
    // Nertz is called: the round waits (at most GRACE_MS) for the players the engine left in grace, and (at most
    // `hearMs`) for the call to reach the windows it has not yet. This is the one way into grace (bots and debugBotOut
    // call Nertz through `intent` too), so the grace window is timed here and nowhere else.
    if (called) {
      this.timeRound(GRACE_MS, () => this.graceExpired());
      if (yetToHear(next).length > 0) this.hearTimer = this.later(this.hearMs, () => this.hearingOver());
    }
    this.settle();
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
    const now = Date.now();
    const drags = (player.drags ??= { left: DRAG_BURST, at: now });
    drags.left = Math.min(DRAG_BURST, drags.left + ((now - drags.at) / 1000) * DRAG_RATE);
    drags.at = now;
    if (drags.left < 1) return;
    drags.left--;
    const msg: ServerMsg = { t: 'drag', seat: player.seat, id: where.id, w: where.w, h: where.h, p: where.p };
    for (const p of this.players) if (p !== player) p.conn?.send(msg);
  }

  /**
   * After anything that can end the round or complete an "everyone is stuck"
   * vote. Once it is over, however it ended, it is scored.
   */
  private settle(): void {
    if (this.phase !== 'playing' || !this.state) return;
    // Who has a say in its votes: whoever plays it and is here (not anyone away, standing, or up from their cards). A
    // bot goes along with ending it. And the table is jammed when no hand that is played (here or away) can get
    // anywhere: cards lying where someone got up from them will never be moved, nor will a standing player's be unless
    // they sit back down, which a jam no longer waits for. (With nobody left playing it at all, that is at once; and so
    // it is once every person dealt into it is up from their cards for good: the bots would play it out against hands
    // nobody holds.)
    const people = this.table.filter((p) => !p.bot && this.holds(p));
    const played = people.length > 0 && !people.some(taking) ? [] : this.table.filter(playing);
    const here = played.filter((p) => p.conn);
    // A group whose time has come is down first, as before an intent: nothing may have been played since, and the end
    // of the round puts back on the stock only what is still in flight.
    const state = landed(this.state, this.playedMs());
    this.state = resolveEndVote(resolveStuck(state, here.map((p) => p.seat), played.map((p) => p.seat)), here.filter((p) => !p.bot).map((p) => p.seat));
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
      return { ...s, id: p.id, name: p.name, total: p.score, rounds: p.rounds, calls: p.calls, look: p.look };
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
    this.rounds = [...this.rounds, { round: this.round, ms: this.playedMs(), end: status.end, scores, ...(snipes.length ? { snipes } : {}) }];
    this.phase = 'results';
    this.stopClock();
    this.pausedBy = null;
    this.stopBots();
    // (With none played, the round is told all the same, and kept nowhere: see `RoundRecord.hands`.)
    const hands = scored.map(({ s, p }) => ({ ...s, player: p.id, name: p.name, account: p.account?.id ?? null, bot: p.bot?.level ?? null, out: p.out ?? null }));
    this.record?.({ game: this.sitting, code: this.code, number: this.round, end: status.end, ms: this.played ?? 0, hands, snipes: sniped });
    this.sendOff();
    this.fill(); // the round is over: whoever waited for a seat sits down, as far as there are seats
    this.social.tell(this.players, roundOver(this.round, this.lastRound!)); // (as `sendOff` has left it: without whoever was sent away)
  }

  /**
   * Anyone in the round may pause it while it is being played (not once Nertz is called). Cards in hand go back, and
   * the bots stop. Anyone in the round unpauses it, and so does the dealer, who may be watching.
   */
  private pause(player: Player, on: boolean): void {
    if (!this.state || !(this.inRound(player) || (!on && player === this.dealer))) return;
    if (on) {
      if (this.pausedBy || !isLive(this.state)) return;
      this.stopPlay({ by: 'player', player });
    } else {
      if (!this.pausedBy) return;
      this.pausedBy = null;
      this.playingSince = Date.now();
      for (const p of this.players) if (p.bot && this.inRound(p)) this.wake(p);
    }
    this.changed();
  }

  /**
   * A round being played that none of its people is here for waits for them: paused, in the name of one who is away,
   * the moment the last of them goes (`drop`) or play opens on nobody (`opened`). Otherwise its bots would play it out
   * against hands nobody holds, and it would be scored and recorded so. It is a pause like one of theirs: back, they
   * unpause it, as anyone in the round does. A round with someone of its own still here goes on.
   */
  private unattended(): void {
    if (this.pausedBy || !this.state || !isLive(this.state)) return;
    const people = this.players.filter((p) => !p.bot && this.inRound(p));
    const away = people.find((p) => !p.conn);
    if (away && !people.some((p) => p.conn)) this.stopPlay({ by: 'player', player: away });
  }

  /** What the round's clock reads: how long the round has been played, not counting time paused. A draw is timed by it (`PlayerState.draw`). */
  private playedMs(): number {
    return (this.played ?? 0) + (this.playingSince === null ? 0 : Date.now() - this.playingSince);
  }

  /** The one way a round being played is paused, by `by`: its clock stops, cards in hand go back, and the bots wait (and the groups in flight, which go by that clock). */
  private stopPlay(by: Paused): void {
    this.pausedBy = by;
    this.stopClock();
    for (const p of this.players) this.letGo(p);
    this.stopBots();
  }

  /** The round's clock stops (a pause, or the end of the round), keeping what it has run up. */
  private stopClock(): void {
    if (this.playingSince !== null) this.played = (this.played ?? 0) + Date.now() - this.playingSince;
    this.playingSince = null;
  }

  private graceExpired(): void {
    if (this.phase !== 'playing' || !this.state) return;
    this.state = expireGrace(this.state);
    this.settle();
    this.changed();
  }

  /** The call has waited as long as it waits to be heard: every window that has not said it has it is taken to have. */
  private hearingOver(): void {
    this.hearTimer = null;
    if (this.phase !== 'playing' || !this.state || yetToHear(this.state).length === 0) return; // (every window has said)
    for (const seat of yetToHear(this.state)) this.heard(seat);
    this.settle();
    this.changed();
  }

  /** The call has reached `seat`'s window, or it never will now: no card it takes up from now on is in hand at the call. */
  private heard(seat: number): void {
    const result = applyIntent(this.state!, seat, { k: 'heard' });
    if (result.ok) this.state = result.state;
  }

  /**
   * The player's connection is gone, or they are getting up from their cards: a card in their hand is put back, which
   * also cuts them off if they were in grace, and a call is not waited for in a window that is no longer theirs.
   */
  private letGo(player: Player): void {
    if (this.phase !== 'playing' || !this.state || !taking(player)) return;
    const result = applyIntent(this.state, at(player), { k: 'release' });
    if (result.ok) this.state = result.state;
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
    this.letGo(player);
    this.dealIn();
    this.social.left(player, this.players);
    this.unattended();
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

  /** Is there room for one more without a seat? If not, someone without one whose window is long gone gives up their place (never the host). */
  private room(): boolean {
    if (this.players.filter((p) => !seated(p)).length < MAX_WATCHERS) return true;
    const away = this.players.find((p) => !seated(p) && !p.conn && p !== this.host);
    if (away) this.remove(away);
    return !!away;
  }

  /**
   * The seat for `p` to take: the one they had in the last round if nobody has it (their colour, and their place), or
   * else the lowest free one; null when the table is full (no seat of `seats` free). A bot, new, has no last round.
   */
  /** `account` is gone (server/profile.ts): whoever here was signed in as it plays on as nobody's, no hand of theirs is kept as its, and nobody is told where its page was. */
  forgetAccount(account: string): void {
    const theirs = this.players.filter((p) => p.account?.id === account);
    for (const p of theirs) p.account = null;
    if (theirs.length) this.changed();
  }

  /** `account` has changed (server/profile.ts): whoever here is signed in as it is it as it now is. */
  reaccount(account: SignedAs): void {
    const theirs = this.players.filter((p) => p.account?.id === account.id);
    for (const p of theirs) p.account = kept(account);
    if (theirs.length) this.changed();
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
    if (cards) this.letGo(p);
    p.out = how;
    delete p.standing; // (for good, now)
    if (gone(p)) this.social.left(p, this.players);
    else this.social.unseated(p, this.players); // (watching, as far as the chat goes, from now: their seat is held only for their cards)
    this.dealIn();
    if (!this.holds(p)) delete p.ready; // (ready for the hand they had, not whichever they sit down to)
    this.sendOff();
    this.fill(); // (whoever waits for a seat has the one this frees, once no round is being played)
    if (cards) this.settle();
    this.changed();
  }

  /** The one place where `p`, standing up from their cards for now, sits back down at them: their word (`sit`), or a move of theirs the engine took (`intent`). */
  private sitBack(p: Player): void {
    if (!p.standing) return;
    delete p.standing;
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
      } else this.remove(p, p.out === 'kicked');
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
   * The one place where anyone is taken off the list. Their line of the last round stays on the score sheet as
   * theirs (it goes by who, not by seat), unless `offSheet`: a bot, or a person, that whoever deals sent away. The
   * table falls to its heir if they hosted it.
   */
  private remove(p: Player, offSheet = false): void {
    if (p.bot?.timer) clearTimeout(p.bot.timer);
    this.players = this.players.filter((q) => q !== p);
    if (offSheet && this.lastRound) this.rounds = [...this.rounds.slice(0, -1), { ...this.lastRound, scores: this.lastRound.scores.map((l) => (l.id === p.id ? { ...l, gone: true } : l)) }];
    if (this.host === p) this.host = this.heir();
    this.social.left(p, this.players);
  }

  /** Who the table falls to when its host is gone: a person at it, and one who is here if there is one. */
  private heir(): Player | null {
    const people = this.table.filter((p) => !p.bot && !p.out);
    return people.find((p) => p.conn) ?? people[0] ?? null;
  }

  // ------------------------------------------------------------ bots

  /** What a bot is at this table just now: its level, at the number of players dealt in. */
  private botNow(bot: NonNullable<Player['bot']>): { delayMs: number; observance: number } {
    return botAt(bot.level, this.state?.players.length ?? 2);
  }

  /**
   * Whoever deals seats a bot, and takes one off (`removeBot`): in the lobby, on the score sheet, and before their
   * Start, never once it is pressed. A bot sits down and gets up the way a person does: before Start it is dealt its
   * seat's hand (`fill`), and taken off it puts that hand aside (`up`). Nobody else's face-up cards change.
   * `as` and `backs`: what it was called and played with at the table it comes from (client/net.ts `playOnline`).
   */
  private addBot(by: Player, level: BotLevel, as?: string, backs?: Backs): void {
    if (by !== this.dealer || (this.phase === 'playing' && !this.unplayed)) return;
    const seat = this.seatFor();
    if (seat === null) return;
    const free = (n: string): boolean => !this.players.some((p) => p.name === n);
    const name = as && free(as) ? as : (BOT_NAMES.find(free) ?? 'Bot');
    // The token contains a character no client token may: nobody can join into a bot's seat. A bot has a deck like anyone: the plain one.
    const id = this.ids++;
    const bot: Player = { id, token: `bot:${id}`, account: null, name, seat: null, queued: null, look: PLAIN_LOOK, score: 0, conn: BOT_CONN, ack: -1, dirty: false, bot: { level, memory: freshMemory(), timer: null, pending: null } };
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
    if (by !== this.dealer || this.phase !== 'results') return;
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
    if (was.deck === to.deck && was.night === to.night && was.bare === to.bare && was.backs === backs) return false;
    player.look = { ...to, backs };
    if (this.phase === 'playing') this.draw(player);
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
    if (by !== this.dealer || (this.phase === 'playing' && !!this.state && hasOpened(this.state)) || !player?.bot) return;
    this.up(player, 'kicked'); // (its line of the last round stays for the cards it left on the table, but off the score sheet: a bot sent away is gone)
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
    if (bot.timer) clearTimeout(bot.timer);
    const think = this.botNow(bot).delayMs * (0.5 + this.rng());
    // What needs no thinking takes no thinking time, whatever the bot's level or the size of the table: a pile it has
    // just finished is carried to the tray (a moment to react, and the time a hand takes to carry it there), and
    // Nertz is called as soon as there is nothing left to put down (a moment to react).
    const k = bot.pending?.intent.k;
    const react = BOT_REACT_MS * (0.75 + 0.5 * this.rng());
    const reflex = k === 'clear' ? react + FLIGHT_MS.centre : k === 'nertz' ? react : null;
    bot.timer = this.later(reflex ?? Math.max(FLIGHT_STEP_MS, think - spent), () => this.look(player));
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
      if (intent.k === 'move' && flightFrames(before, at(player), intent).length > 0) return this.fly(player);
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
      if (bot.timer) clearTimeout(bot.timer);
      bot.timer = this.later(wait, () => this.decide(player));
      return;
    }
    this.state = landed(this.state, this.playedMs());
    bot.pending = chooseIntent(viewFor(this.state, at(player)), at(player), bot.memory, this.rng, this.botNow(bot).observance);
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
    const frames = flightFrames(this.state!, at(player), intent);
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
   * For trying things out (seeing and hearing a bot go out without playing a round through): only where `testing` is on, and only for whoever deals.
   * The first bot in the round (the `nth`, counting round them, for a screen's rounds) has its nertz pile put under its
   * stock, drops whatever it was about to do, and calls.
   */
  private debugBotOut(by: Player, nth = 0): void {
    if (!this.testing() || by !== this.dealer || this.pausedBy || !this.state || !isLive(this.state)) return;
    const bots = this.players.filter((p) => p.bot && this.state!.players.some((g) => g.seat === p.seat));
    const bot = bots[nth % Math.max(1, bots.length)];
    if (!bot?.bot) return;
    if (bot.bot.timer) clearTimeout(bot.bot.timer);
    bot.bot.timer = null;
    bot.bot.pending = null;
    this.state = { ...this.state, players: this.state.players.map((g) => (g.seat === bot.seat ? { ...g, holding: null, nertz: [], stock: [...g.nertz, ...g.stock] } : g)) };
    this.intent(bot, bot.ack + 1, { k: 'nertz' });
  }

  /**
   * For trying things out (`SCREENS`): only where `testing` is on, for whoever deals, at a table just opened. Bots sit
   * down until `seated` are at it, and the table is taken to the screen by the room's own steps, each timed one done at
   * once (`hurry`): the deal, the dealer's Start, a bot going out, a pause. Each is dealt the same every time (`screenRng`).
   * A round played out on the way (to a sheet) is one well under way (`setUpBusy`), each its own: another bot goes out
   * of each, after another time (`SCREEN_ROUND_MS`).
   */
  private screen(by: Player, { screen, seated = 2, tray = 0, long = false, busy = false }: ScreenAsked): void {
    if (!this.testing() || by !== this.dealer || this.phase !== 'lobby' || this.round > 0) return;
    const want = screen === 'full' ? this.capacity : Math.min(Math.max(seated, MIN_PLAYERS), this.capacity);
    while (this.table.length < want && this.seatFor() !== null) this.addBot(by, 'slow');
    if (long) this.players.filter((p) => p.bot).forEach((p, i) => (p.name = LONG_NAMES[i % LONG_NAMES.length]!));
    const rng = screenRng();
    const open = () => {
      this.start(by, undefined, rng);
      this.hurry(); // dealt
      this.go(by);
      this.hurry(); // "...NERTZ!"
    };
    // The round just opened, as though well under way: everyone has played, and the clock has run.
    const underWay = (i: number) => {
      for (const p of this.table) p.acted = true; // (every hand is scored)
      if (this.state) this.state = setUpBusy(this.state, i);
      this.played = SCREEN_ROUND_MS[i % SCREEN_ROUND_MS.length]!; // (play opened just now: the clock reads this)
    };
    const playOut = (i: number) => {
      open();
      underWay(i);
      this.debugBotOut(by, i);
      this.hurry(); // the grace after the call
    };
    if (screen === 'sheet' || screen === 'seats') playOut(0);
    if (screen === 'later') for (let i = 0; i < 3; i++) playOut(i);
    if (screen === 'seats') {
      this.start(by, undefined, rng);
      this.hurry(); // round 2 dealt: the window opens its seats sheet
    }
    if (screen === 'nertz' || screen === 'paused' || screen === 'finished' || screen === 'feedback' || screen === 'settings') open();
    if (busy && screen !== 'finished' && this.state && isLive(this.state)) underWay(0);
    // (A moment after play opens, so that a window there sees the call come and the round end.)
    if (screen === 'nertz') this.later(NERTZ_SCREEN_MS, () => this.debugBotOut(by));
    if (screen === 'paused') this.pause(by, true);
    if (screen === 'finished' && this.state) this.state = setUpFinished(this.state, at(by), tray);
    this.changed();
  }

  /** For trying things out (`screen`): the round's timed status (the deal, the "1, 2, 3", the grace after a call) is up now. */
  private hurry(): void {
    const timer = this.roundTimer;
    if (!timer) return;
    this.stopRoundTimer();
    timer.fn();
  }

  /** The bot's plan came to nothing before it acted on it: it picks another and acts on that after a short pause, not a whole one. */
  private rethink(player: Player): void {
    const bot = player.bot!;
    bot.pending = chooseIntent(viewFor(this.state!, at(player)), at(player), bot.memory, this.rng, this.botNow(bot).observance);
    if (bot.timer) clearTimeout(bot.timer);
    bot.timer = this.later(RETHINK_MS * (0.6 + 0.8 * this.rng()), () => this.look(player));
  }

  private stopBots(): void {
    for (const p of this.players) {
      if (p.bot?.timer) clearTimeout(p.bot.timer);
      if (p.bot) p.bot.timer = null;
    }
  }

  /** Records a change: bumps rev, marks who is owed a snapshot (default everyone) and schedules one flush. */
  private changed(only?: Player): void {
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
    const dealer = this.dealer;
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
        connected: p.conn !== null,
        ...(p.out ? { up: p.out } : p.standing ? { up: 'now' as const } : {}),
        score: p.score,
        rounds: p.rounds ?? 0,
        calls: p.calls ?? 0,
        isHost: p === dealer,
        ...(dealt && (p.bot || p.ready) && hand(p) ? { ready: true } : {}),
        bot: p.bot?.level,
        ...(p.queued !== null ? { queued: true } : {}),
        look: p.look,
      })),
      settings: this.settings,
      seats: this.seats,
      unlisted: this.unlisted,
      game,
      timerMs: this.roundTimer ? Math.max(0, this.roundTimer.endsAt - Date.now()) : null,
      clock: this.played === null ? null : { ms: this.playedMs(), running: this.playingSince !== null },
      paused: this.pausedBy?.by === 'player' ? { by: 'player', id: this.pausedBy.player.id } : this.pausedBy,
      rounds: this.phase === 'results' ? this.rounds : this.rounds.slice(-1),
      testing: this.testing(),
    };
  }
}
