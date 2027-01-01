// Data shapes shared by server and client. Types only: no runtime code here.
//
// Pile convention, everywhere: the TOP of a pile is the LAST array element.

import type { DeckStyle, Look } from './protocol';
import type { Spot } from './table';

export type Suit ='S' | 'H' | 'D' | 'C';

/** A card whose face is known. `rank` is 1 (Ace) .. 13 (King). `owner` is the seat whose deck it came from. */
export interface Card {
  id: string;
  owner: number;
  suit: Suit;
  rank: number;
}

/** A face-down card as seen through `viewFor`. Same id as the real card, so it can animate when revealed. */
export interface HiddenCard {
  id: string;
  owner: number;
  hidden: true;
}

export type AnyCard = Card | HiddenCard;

export interface PlayerState {
  seat: number;
  /** Up to 13 cards; only the top (last) one is face-up. */
  nertz: AnyCard[];
  /** Always exactly 4 piles. */
  work: WorkPile[];
  /** Face-down. */
  stock: AnyCard[];
  /** Face-up; only the top is playable. While a group is in flight onto it (`draw`) that is still the card under the group, and taking it calls the draw off. */
  waste: AnyCard[];
  /** The latest draw, for as long as its group lies as it was dealt, the top of the waste; null once the waste has changed since, or with none made. */
  draw: Draw | null;
  stuck: boolean;
  /** Has voted to end the round where it stands (see `RoundEnd`). */
  ending?: boolean;
  /**
   * Id of the card this player is dragging right now (the bottom card of the
   * lifted run), or null. Always a card they could pick up. Visible to everyone.
   */
  holding: string | null;
}

/**
 * A draw: its `n` cards, put on top of the waste in one step, and when it was made (`at`, on the round's clock:
 * `RoomView.clock`). That is all there is of it. Whether the group is in flight or down, and which card can be taken
 * meanwhile, follows from what that clock reads (the engine's `inFlight` and `grab`), so nothing is written when its time comes.
 * Its cards count as dealt one at a time, STOCK_CARD_MS apart, and turned up together one step after the last; each
 * window deals them out on its own clock (client/net.ts `dealOut`). The card under the group is the draw's name: taking
 * it calls the draw off, and the group goes back on the stock as it came off.
 */
export interface Draw {
  n: number;
  at: number;
}

/**
 * One of a player's work piles: its cards, and how many of them, from the bottom,
 * are still face-down. Everything above those is a face-up descending
 * alternating-colour run. A non-empty pile always has a face-up top: when the
 * face-up cards leave, the next card turns over (`down` drops by one).
 */
export interface WorkPile {
  cards: AnyCard[];
  down: number;
}

/**
 * A pile in the middle: its cards, Ace up to King in one suit (never none: the
 * Ace starts it), and where it lies. A pile of 13 is complete: it takes nothing
 * more and stays until the player who placed its King (that King's `owner`)
 * clears it.
 */
export interface CentrePile {
  cards: [Card, ...Card[]];
  /**
   * In table space (the same for every player, and drawn at the same place of
   * the felt on every screen): one of `places` (shared/table.ts).
   */
  at: Spot;
}

/** One round. The server holds it with every card known; clients get it via `viewFor`. */
export interface GameState {
  players: PlayerState[];
  /** Where the round is: the one field that says so. */
  status: RoundStatus;
  /**
   * The shared middle: 4 x players slots, each holding one centre pile or
   * nothing (null). A pile takes the first empty slot when its Ace is put
   * down and keeps it until it is cleared. The slot is only where it is kept:
   * a pile is named by its Ace (`PileRef`).
   */
  slots: (CentrePile | null)[];
  /** Completed piles cleared off the table, oldest first. Each has 13 cards, King on top. Still scores. */
  tray: Card[][];
  /** How many times in this round the whole table has said it was stuck and had its stocks turned over (`resolveStuck`). */
  reshuffles: number;
}

/**
 * How far a round has got. Only `play` takes every intent; `grace` takes one move of a card already in hand.
 * - `dealing`: the cards are being dealt out; no face is shown to anyone. Until the server's deal timer (`finishDeal`).
 * - `ready`: the work piles' tops are face-up, every nertz top is still face-down. Waits, without limit, for the dealer (`startCountdown`).
 * - `countdown`: "1, 2, 3": as `ready`, until the server's start timer (`openPlay`).
 * - `play`: the nertz tops are turned over and the round is on.
 * - `grace`: `calledBy` called "Nertz!". Everyone is frozen but those who were holding a playable card at the call:
 *   each may still make exactly one move with it. Who they are is not kept here: exactly the seats holding a card (`inGrace`).
 *   The call reaches each window a moment after it is made, and is heard there `GRAB_MS` after it shows: `unheard` are
 *   the seats whose windows have not said so yet (`heard`). Until then a seat may still take a card up, and that card
 *   earns it grace too. Its one play with it hears the call as well. `clock`: what the round's clock read at the call.
 *   Draws stand still from then: a group in flight at the call stays in flight.
 * - `over`: nothing can change any more; `end` says how it came to that.
 */
type RoundStatus = { at: 'dealing' | 'ready' | 'countdown' | 'play' } | { at: 'grace'; calledBy: number; unheard: number[]; clock: number } | { at: 'over'; end: RoundEnd };

/**
 * How a round ended: `seat` called Nertz, and `out` got it: every seat whose nertz pile was empty when the round ended
 * (in seat order, the caller among them; another may have emptied theirs without calling, or with the last move of
 * grace). Or without a call, scored as it stands: a 'jam' when everyone said they were stuck and no hand could ever
 * get a card to the middle or off its nertz pile (`canProgress`); a 'vote' when every connected person voted to end
 * it: `voters` of them had a say (`endVote`).
 */
export type RoundEnd = { by: 'nertz'; seat: number; out: number[] } | { by: 'jam' } | { by: 'vote'; voters: number };

/**
 * Where a card can be dropped: one of your own work piles, one specific pile of the middle, named by the id of its
 * Ace (which a window knows before the server has said which slot the pile got), or (an Ace) a point of the bare felt,
 * in table space, where a new pile is to start.
 */
export type PileRef = { k: 'work'; i: number } | { k: 'pile'; ace: string } | { k: 'felt'; x: number; y: number };

/** An intent as it may reach the engine: today's, or with a pile of the middle named by its slot, as windows and logs of before SMI-715 have it (the engine's `named` makes it today's). */
export type Sent = Intent | { k: 'move'; cardId: string; count: number; to: { k: 'slot'; i: number } } | { k: 'clear'; slot: number };

export type Intent =
  /**
   * Put `cardId` on exactly `to`. `count` is how many cards the sender lifted:
   * the card itself plus the run on top of it, as they saw it. If that is not
   * what lies there now (a card they thought had left came back), the move is
   * refused rather than carrying cards that were never picked up.
   */
  | { k: 'move'; cardId: string; count: number; to: PileRef }
  /**
   * A group of three off the stock, all at once (`Draw`). Refused
   * while a group is in flight.
   * On an empty stock: turn the waste back over into the stock.
   */
  | { k: 'draw' }
  | { k: 'stuck'; on: boolean }
  /** Vote (or stop voting) to end the round where it stands. */
  | { k: 'end'; on: boolean }
  /**
   * Call Nertz. `unheard`: the others whose windows the call has yet to reach, whom the round waits for a moment (see
   * `RoundStatus`). Only the server can say who they are, and it always does; none, and everyone hears it at once.
   */
  | { k: 'nertz'; unheard?: number[] }
  /** Nertz has been called, and has shown in this window for `GRAB_MS`. */
  | { k: 'heard' }
  /** Move the completed pile on `ace` to the tray. Only for the player who placed its King, and the only thing they may do until it is done. */
  | { k: 'clear'; ace: string }
  /** A drag started on `cardId`. */
  | { k: 'hold'; cardId: string }
  /** The drag ended without a move. (A move ends the hold by itself, whether it is accepted or refused.) */
  | { k: 'release' };

export interface RoundScore {
  seat: number;
  /** Own cards played to the middle: centre slots plus tray (+1 each). */
  played: number;
  /** Cards left in own nertz pile (-2 each). */
  nertzLeft: number;
  /** played - 2 * nertzLeft. Nothing else: no bonus for going out. */
  delta: number;
}

/** One line of the score sheet. Carries the name and total so the sheet stays right if that player leaves the table: and their cards' faces and backs, so the cards they left on it stay as they were. */
export interface RoundLine extends RoundScore {
  /** Whose line it is (`PlayerView.id`): the person, wherever they sit now, or if they are gone. `seat` is where they sat that round, and so whose cards on its table were theirs. */
  id: number;
  name: string;
  /**
   * Their page (`PlayerView.handle`) as it now is, changed with it (`Room.reaccount`), so the sheet can still offer to
   * follow them once they have left. Told as a player's is: only to someone signed in, never on one's own line, never of
   * a private account (server/room.ts). None for a guest or a bot, nor on a round kept before there were any, so `KEPT` stands.
   */
  handle?: string;
  /** Whose account `handle` is (`Account.id`), to change it with their handle, and take it back when they go private or delete it. Kept with the table, never told (server/room.ts). None where `handle` is none, nor on a round kept before there were any, so `KEPT` stands. */
  account?: string;
  /** Running total including this round. */
  total: number;
  /** How many rounds that is the total of, this one included. */
  rounds: number;
  /** How many of those rounds they got Nertz in (`RoundEnd.out`), this one included if they did. */
  calls: number;
  /** Their faces and backs, and the colour they chose (`Look.colour`), as they last had them while the finished table was up: when the round ended, or as they changed them since. On the latest round's lines only (the finished table draws them, whoever has left since), and dropped once another is played. */
  look?: Look;
}

/** A round as it was scored. Never changed after, whoever leaves or is sent away since: but for its lines' looks (`RoundLine.look`). */
export interface RoundResult {
  /** Which round of the sitting it was (`RoomView.round` while it was played). */
  round: number;
  /** How long it took: the round's clock as it stopped (`RoomView.clock`). */
  ms: number;
  /** When it ended, in real time (epoch ms). Absent on a round scored before this was kept. */
  at?: number;
  /** How the round ended: what its `status` came to. */
  end: RoundEnd;
  scores: RoundLine[];
  /** Who beat whom to a pile in the middle with the very card the other was about to put there, and how often (`n`): most first. Absent if nobody did. */
  snipes?: { by: number; of: number; n: number }[];
}

export type Phase = 'lobby' | 'playing' | 'results';

/** How quick and how observant a bot is (the numbers are in server/bot.ts). */
export type BotLevel = 'slow' | 'medium' | 'fast' | 'faster' | 'insane';

/**
 * Up from one's cards in the round being played: for now ('now': as good as away until they sit back down, by saying
 * so or by playing; watching from the next round if they have not by its end), or for good, playing no more of it:
 * stood up to watch ('stood': their own word, that of whoever deals, or away as play opened), left ('left'), or sent
 * away by whoever deals ('kicked'). Once it is over whoever stood up is watching; whoever left or was sent away is
 * gone, and back by the same token is someone new.
 */
export type Up = 'now' | 'stood' | 'left' | 'kicked';

/**
 * Someone in the room. Who they are is `id`; where they are is one of three things: at the table (`seat`), waiting
 * for a seat (`queued`), or neither: just watching. Whether they are here or away (`connected`) is apart from that.
 */
export interface PlayerView {
  /** Who this is, for as long as the table stands: it never changes and is never anyone else's. Everything about a person goes by it (who you are, who said what, who is in voice, whose line of the score sheet); what is about cards goes by `seat`. */
  id: number;
  /** Their seat at the table, which is whose cards are theirs, and their colour unless they chose one (`Look.colour`); null for someone without one (watching). */
  seat: number | null;
  /** With a seat: when they sat down (a count; lower is earlier). The lobby lists by it, so whoever sits down goes to the end, whichever seat they take. */
  sat?: number;
  /** When they came by the colour they would have (the one they chose, else their seat's), by the same count: of two who would have one colour, the earlier has it (client/colours.ts). Kept by someone who has stood up, for their cards of the finished round. */
  claim?: number;
  name: string;
  /** Where the picture they put up of themselves is (server/pictures.ts), if they are signed in and did. */
  picture?: string;
  /**
   * Where their page is (`/u/<handle>`), for someone else signed in, and told only to someone signed in: never who
   * they are signed in as (server/room.ts). Never one's own: that is in one's `Account`.
   */
  handle?: string;
  /**
   * Set for a person who is not signed in here, yourself too: what is played is on nobody's record. (Someone signed in
   * whose page is theirs alone has no `handle` either, but is no guest.) At a table of a window's own (client/local.ts),
   * where nobody is signed in, everyone is one: not shown there.
   */
  guest?: true;
  connected: boolean;
  /** Up from their cards in the round being played (`Up`). Their cards lie there meanwhile, and they have no say in its votes. */
  up?: Up;
  /** Total across finished rounds. */
  score: number;
  /** How many rounds that is the total of: the ones they played a card of (fewer than the table has played, for someone who came later, was away, or never touched their hand). */
  rounds: number;
  /** How many of those rounds they got Nertz in (`RoundEnd.out`). */
  calls: number;
  isHost: boolean;
  /** Once the cards are dealt, until play opens: has said they are ready for the dealer's Start (a bot always is). */
  ready?: boolean;
  /** Has done something with their cards in the round now dealt (a move, a draw, a hold; not a vote): the room's word for whether the round counts for them (server/room.ts `Player.acted`, rule 3). Cleared at each deal. */
  acted?: true;
  /** Without a seat, and waiting for one: it is theirs when one is free and no round is being played, in the order they asked (the order of the list). Without a seat and without this: watching by choice. */
  queued?: boolean;
  /** Set for a bot the host added (it always counts as connected); absent for a person. */
  bot?: BotLevel;
  /** The faces and backs this player chose: the cards of their deck are drawn so for everyone. A bot's, and anyone's who has not said yet, are the plain ones. */
  look: Look;
}

/**
 * The seats at a table: how many it has (`of`: the host's to set, between rounds, from `MIN_PLAYERS` to `MAX_PLAYERS`)
 * and how many of them are taken. Taken is held by someone at the table, but not by anyone up from their cards in the
 * round (they keep it only for those). Not a house rule: what it may be set to, and who sits down when it changes, depend
 * on who is at the table. See `freeSeats` and `fewestSeats`.
 */
export interface Seats {
  of: number;
  taken: number;
}


/**
 * Who paused a round in play: a player (`id`); or the server, stopped for an update. While the server that stopped is
 * going down the update is under way; `done` once a server is back with the table (server/room.ts `restored`), and
 * only then: the stopping server's last word is not yet done, whatever the line is doing when it is heard.
 * `resuming`: unpaused, it is counting back in (`RoomView.timerMs`), and still paused until the count is done.
 */
export type Pause = ({ by: 'player'; id: number } | { by: 'update'; done: boolean }) & { resuming?: true };
/** Everything one client needs to render, personalised for the player `me`. */
export interface RoomView {
  code: string;
  phase: Phase;
  /** Rounds started so far (0 in the first lobby). */
  round: number;
  /** Who you are: your `PlayerView.id`. */
  me: number;
  /** The seat whose cards are yours to play: null if you have none (watching), or are up from yours for good (`PlayerView.up`), when your line of `players` still has it. */
  seat: number | null;
  /** Those at the table by seat; then those waiting for a seat, first to be seated first; then those just watching. */
  players: PlayerView[];
  seats: Seats;
  /** The table is kept off the home page's list (and its count): the host's to set, at any time. */
  unlisted: boolean;
  /**
   * Redacted current round; null in the lobby. Kept through 'results' as the
   * final table (centre slots, tray, hands), so the client can play the
   * end-of-round sequence from it.
   */
  game: GameState | null;
  /**
   * Milliseconds left of the round's timed status when this snapshot was sent, which `game.status` names: the deal
   * (`dealing`), the "1, 2, 3" (`countdown`: play opens, on the word NERTZ!, when it reaches 0) or the held-card
   * window (`grace`); or, while the round counts back in from a pause, what is left of that count (`Pause.resuming`:
   * play goes on when it reaches 0). Null otherwise. A duration, not a timestamp: count it down locally from when the
   * snapshot arrives.
   */
  timerMs: number | null;
  /**
   * The round's clock: how long it had been played when this snapshot was sent (from the word NERTZ!, not counting
   * time paused), and whether it is running: count on locally while it is. It stops when the round ends, and stays
   * at what the round took. Null before the first round is under way.
   */
  /** `pace`: where testing has changed how fast the table's time runs (protocol.ts `Pace`: 0, frozen); absent at full speed. A window counts the clock on at it (client/Clock.tsx, client/net.ts `roundNow`). */
  clock: { ms: number; running: boolean; pace?: number } | null;
  /** The round is paused (`Pause`): every card is hidden, no move is taken and the bots wait. Null otherwise. */
  paused: Pause | null;
  /**
   * The rounds played since the table last started over, the first first: the latest is the last. Each has the lines
   * of who played it, so someone who sat down since has none in the rounds before. A round never changes once it is
   * scored, so each goes to a connection once: a snapshot has those it has not been sent (all of them in its first),
   * and always the latest, which says where they go (shared/protocol.ts `withRounds`). A window keeps them: the room
   * it draws (client/net.ts) has them all.
   */
  rounds: RoundResult[];
  /** The server has its aids for trying things out on (locally, and on previews): set-up codes (`?setup=`), Shift+N. */
  testing: boolean;
}

/** What of how someone signs in is being changed: they are vouched for (`VOUCH_PATH`) for that alone. */
export type Change = 'email' | 'password';
/** A way to sign in: with Google, with a code sent to one's email, or with a password one has set signed in. */
export type Way = 'google' | 'email' | 'password';

/** The square of a picture that is shown of it: its top left corner, and how wide, in shares of the picture's shorter side (so the same at any size). */
export type Crop = { x: number; y: number; side: number };

/** Someone signed in (server/accounts.ts): `id` is who they are, for good. */
export interface Account {
  id: string;
  /** The name they go by, theirs to change (server/profile.ts): null for none chosen yet. */
  name: string | null;
  /** Where their picture is (server/pictures.ts), if they have one: the one they put up, or the one Google had for them, taken up as theirs (server/accounts.ts). The only one shown, to them or anyone else. */
  picture: string | null;
  /** Where their page is: `/u/<handle>`. Drawn at random, and what anyone else is shown of them, as `id` never is. */
  handle: string;
  /** Their page is theirs alone: to anyone else it is not there, and nobody at a table is told where it is. */
  private: boolean;
  /** The deck style they chose, and which side their nertz pile is on, whichever browser they chose it in (client/account.ts). None until they have. Said to them alone. */
  deckStyle?: DeckStyle;
  /** Theirs is an address the server's ADMIN_EMAILS names: they can see how much the game is played (`Usage`). */
  admin?: true;
  /** Their Beacon: who is pinged when they sit down at a public table with a seat free (server/beacon.ts). */
  beacon: Beacon;
  /** The least time between the pings they are sent, whoever they are of, in minutes: theirs to choose, 0 for none (server/beacon.ts). */
  gap: PingGap;
  /** This server supports per-person notification bells. */
  bells?: true;
  /** They have a password to sign in with. Said to them alone. */
  password?: true;
  /** Which signing in of theirs it is (its id, good for nothing by itself), said to the window that asks who is signed in: the one it signs out. */
  session?: string;
  /** The address they sign in with, said to that window too, and nowhere else. */
  email?: string;
}

/** Who someone's Beacon pings, from all followers to those they follow back to nobody. */
export const BEACONS = ['followers', 'mutuals', 'off'] as const;
export type Beacon = (typeof BEACONS)[number];

/** The least time between the pings someone is sent, in minutes: from none, as often as there is something to say. */
export const PING_GAPS = [0, 15, 60, 180] as const;
export type PingGap = (typeof PING_GAPS)[number];

/** A browser that takes pings, as it gives itself to be reached (`PushSubscription.toJSON`), flat. */
export interface Device {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * What kind of game a round was, by who held hands in it (a guest is a person): every hand a person's (`humans`); two
 * people or more, and bots (`mixed`); one person or none, the rest bots (`bots`).
 */
export const GAME_KINDS = ['humans', 'mixed', 'bots'] as const;

/** Which rounds are counted, for someone's record and for how much the game is played: every one, or one kind. */
export const AMONG = ['all', ...GAME_KINDS] as const;
export type Among = (typeof AMONG)[number];
/**
 * Which rounds a record is over: those played here (`Among`), or ('real') those of games played with real cards and
 * written down (`RealGame`). The two are kept apart: no real round is among any of the others, 'all' included.
 */
export const RECORD_AMONG = [...AMONG, 'real'] as const;
export type RecordAmong = (typeof RECORD_AMONG)[number];

/**
 * How far back a record goes: all of it; the last so many days (of 24 hours each, up to now); or the latest so many
 * rounds of those `RecordAmong` picks: of whoever's record it is, or, of one against another, that both played. In the
 * order they are offered.
 */
export const RECORD_SPANS = {
  all: { days: null, rounds: null },
  '7d': { days: 7, rounds: null },
  '30d': { days: 30, rounds: null },
  '10r': { days: null, rounds: 10 },
  '100r': { days: null, rounds: 100 },
} as const;
export type RecordSpan = keyof typeof RECORD_SPANS;
export const isRecordSpan = (v: unknown): v is RecordSpan => typeof v === 'string' && Object.hasOwn(RECORD_SPANS, v);

/** The most a real game is written down with: players and rounds. */
export const MAX_REAL_PLAYERS = 12;
export const MAX_REAL_ROUNDS = 100;
/** Whether a round can come to `n` for someone: every card of theirs in the middle at most, and at least none, with a whole nertz pile (13) left. */
export const isRealScore = (n: number): boolean => Number.isInteger(n) && n >= -26 && n <= 52;
/** The most real games listed at once (`GET /real`): more are asked for past them. */
export const REAL_LISTED = 50;
/** The most real games one writer has kept: some ten years of two a week. (They are in the one file everything kept is in, and anyone signed in can write them.) */
export const MAX_REAL_GAMES = 1000;

/** A real game's sheet: each round's score for each player, in the players' order; null for one who sat it out. */
export type RealRounds = (number | null)[][];

/**
 * A real game as it is sent to be kept (`POST /real`), whole each time: as it is being written, and `finished`. `draft`
 * is drawn by the browser for the sheet it is written on: a writer has one game of it. `was` is the revision of the game
 * this was made from (`RealGame.yours`), null for none: of the game of that draft, or for an unfinished one of a draft not
 * kept yet, of the writer's unfinished one, whose place it takes. A game kept at any other is not touched. `rev` is drawn
 * for what is sent, and is the game's revision once it is kept: sent again (its answer never came), it is kept already.
 * Each player is a column, with an `id` drawn for it when it was added, which stays with it through every revision; the
 * `name` it is written under; and `who` they are (`RealPlayer.who`, `RealPerson.who`), null for a guest (a name on this
 * game alone).
 */
export interface RealGameSent {
  draft: string;
  was: string | null;
  rev: string;
  players: { id: string; name: string; who: string | null }[];
  rounds: RealRounds;
  finished: boolean;
}

/** Someone you can put in a real game (`GET /real/people`): you, and those you follow who follow you. */
export interface RealPerson {
  /** Who they are, to you and nobody else, whatever they go by and wherever their page is: the same each time, and nothing to anyone but you. */
  who: string;
  name: string;
  handle: string;
  you: boolean;
}

/** A game played with real cards that you wrote down (finished or not), or are in and is finished (`GET /real/<id>`), as its sheet. */
export interface RealGame {
  id: string;
  /** When it was begun. */
  at: number;
  /** You wrote it down: it is yours to edit (as `draft`, from this revision of it) and delete. Null for anyone else in it, who can only take themselves off it. */
  yours: { draft: string; rev: string } | null;
  /** Counted, on the record of everyone in it; until then, its writer's alone to see. */
  finished: boolean;
  /**
   * Its players, in the order of the sheet's columns: the name each was written under (none left, for an account since
   * gone), which is you, and the handle of one with an account (not of one whose page is private, unless you wrote it down).
   */
  players: RealPlayer[];
  rounds: RealRounds;
}

/** Rounds with someone to beat, and how many were won. Those neither won nor tied (`Results`) were lost. */
export interface Wins {
  contested: number;
  won: number;
}

/** Against one person a round may be tied too, and is then not won. */
export interface Results extends Wins {
  tied: number;
}

export interface RealPlayer {
  /** Their column's (`RealGameSent`). */
  id: string;
  name: string;
  you: boolean;
  handle: string | null;
  /** Who they are, to whoever wrote the game down (`RealPerson.who`): null for a guest, and to anyone else. */
  who: string | null;
}

/** A real game as a line of the list of yours (`GET /real`): what you came to in it, null for one you are not in. */
export interface RealLine extends Omit<RealGame, 'yours' | 'rounds' | 'players'> {
  players: Pick<RealPlayer, 'name' | 'you' | 'handle'>[];
  total: number | null;
}

/**
 * One person's record, over the rounds they played to the end signed in (server/rounds.ts): all of them, or some
 * (`RecordAmong`). A round is won by whoever nobody beat: a shared first is a win for each. Of a real game only the points are known: its cards, Nertz calls and snipes count as none.
 */
export interface Stats extends Wins {
  /** Every round played, even one with nobody else in it. */
  rounds: number;
  /** Rounds they ended by calling Nertz. */
  nertz: number;
  /** Everything they scored, added up; and the most in one round (null with no round played). */
  points: number;
  bestPoints: number | null;
  /** Their own cards played to the middle, added up. */
  cards: number;
  /** Cards left in their nertz pile at the end of each round, added up. */
  nertzLeft: number;
  /**
   * How far ahead they finish, on average over the rounds with someone else in them: in each, the share of the others
   * who scored less than they did, a tie counting half (1 first, 0 last, ½ the middle of any table). Null for no such round.
   */
  ahead: number | null;
  /** Times they sniped someone, and times someone sniped them. */
  snipes: number;
  sniped: number;
  /** Against bots of each level everyone may play, slowest first: none where the rounds are of a kind with no bots in them. */
  bots: BotMatchups[];
}

/**
 * How someone has done against the bots of one level, as against one person: every such bot in a round is a matchup of
 * its own, whoever else was in it. Over every round with a bot in it, as far back as the record goes (`RecordSpan`; the
 * latest so many are of the rounds with a bot of this level, however long since), so the same whichever kind with bots in
 * it the record is over.
 */
export interface BotMatchups extends Results {
  level: BotLevel;
  /** How far ahead of the bot they finished, on average over the matchups (as `Versus.edge`). */
  edge: number;
}

/** How one person has done against another, over the rounds they both played signed in (of those `RecordAmong` says). */
export interface Versus extends Results {
  /** Of those rounds, the ones with nobody else in them. */
  alone: Results;
  /**
   * How far ahead of the other they finished, on average over those rounds: the places between them over the size of
   * the table less one, a tie counting half (−1 to 1; 0 with no rounds).
   */
  edge: number;
  /** Everything they scored in those rounds, and everything the other did. */
  points: number;
  theirs: number;
  /** Times they sniped the other in those rounds, and times the other sniped them. */
  snipes: number;
  sniped: number;
}

/** Someone's page, as someone signed in sees it (`GET /stats/<handle>`): the name they go by, their record, and yours against them (null on your own). */
export interface Page {
  name: string | null;
  /** The picture they put up (server/pictures.ts), if they have one: as at a table. */
  picture: string | null;
  stats: Stats;
  versus: Versus | null;
}

/**
 * Someone you follow, or who follows you, or both (`GET /profile/people`): the name they go by; where their page is,
 * and their picture, but for a page that is theirs alone (null, each of them).
 */
export interface Person {
  name: string | null;
  handle: string | null;
  picture: string | null;
  /** A private follow, to undo it without being told the handle. */
  unfollow?: string;
  /** The code of the listed table they are at just now (seated or watching), if they are at one and their page is not private. */
  table: string | null;
  /** You follow them. */
  following: boolean;
  /** On or off for this follow. Absent for non-follows and servers without notifications. */
  bell?: boolean;
  /** They follow you. */
  follower: boolean;
}

/** How much was played (server/rounds.ts): sittings, rounds, the accounts that played, and hands played as a guest or by a bot. */
export interface Played {
  games: number;
  rounds: number;
  players: number;
  guests: number;
  bots: number;
}

/**
 * How much the game is played (`GET /usage`, for an admin alone): all told, when asked for; each day of a window of
 * them, oldest first, by the date it was where the asker is; whether any round was played before it; and the latest
 * sittings that ended in it, latest first. A sitting is on one day, its last round's, and counts whole.
 */
export interface Usage {
  total?: Played;
  days: (Played & { day: string })[];
  earlier: boolean;
  games: {
    /** Which sitting it was (`GET /usage/<game>` its score sheet). */
    game: string;
    /** When its last round ended (ms), the table's code, its rounds and how long they were played (ms). */
    at: number;
    code: string;
    rounds: number;
    ms: number;
    /** Who played in it, by the name they played under: signed in, a guest, or a bot. */
    players: { name: string; as: 'account' | 'guest' | 'bot' }[];
  }[];
}

/**
 * A table as the home page lists it (`GET /tables`), for anyone to see before coming to it: what it is doing and who is
 * at it by the names they go by. Nothing that says who anyone is beyond that (no `id`, never a token).
 */
export interface TableSummary {
  code: string;
  /** Those at the table: people first, then bots, each by seat. */
  names: string[];
  /** How many it seats. */
  seats: number;
  /** Those here without a seat: watching, or waiting for one. */
  watching: number;
  /** Rounds started so far (0: none yet). */
  round: number;
  /** Round `round` is on: dealt, and not yet scored. */
  playing: boolean;
  /** Nobody has done anything there for a while (server/room.ts `IDLE_MS`), though a window is still open at it. */
  idle: boolean;
}

/** What `GET /tables` answers: how many tables someone is at just now, and the first of them (the list is cut short): the latest opened first, with the idle ones after all the others. */
export interface OpenTables {
  open: number;
  tables: TableSummary[];
}

/** What `GET /healthz` answers. */
export interface Health {
  /** Whether what was asked for is working. The HTTP status says only whether the game is up. */
  ok: boolean;
  /** No database asked for, opened, failed to open, or a failure keeping games since it opened. */
  database: 'off' | 'open' | 'failed' | 'lost';
  accounts: 'off' | 'open' | 'failed';
  rooms: number;
  connections: number;
  /** Tables someone is at that have dealt (in a round or between rounds). */
  games: number;
  /** The shape this server keeps its tables in (server/room.ts `KEPT`). A deploy to main that cannot read this version waits for no game on (.github/workflows/deploy.yml). */
  kept: number;
  /** Whether the aids for trying things out are on (never on production). */
  testing: boolean;
  /** The build of the client this server serves (shared/build.ts), or null with none built: a page of another build is loaded again (client/net.ts `renew`). */
  build: string | null;
}
