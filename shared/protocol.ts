// Wire protocol (JSON over one websocket) and inbound validation.
import { parseSocialMsg, type SocialClientMsg, type SocialServerMsg, isId as isPlayerId } from './chat';
import { TABLE } from './table';
import type { AnyCard, BotLevel, GameState, PileRef, PlayerView, RoomView, RoundResult, Seats, Sent } from './types';
import { round3 } from './numbers';
import { BACK_KINDS, BACKS, type Back } from './backs';

/**
 * The card faces there are to choose from (client/cards/Face.tsx): this project's own, large print, one with faces on
 * its suit marks, and a traditional deck of picture files. Any of them can also be had dark (`Look.night`): light on a
 * dark card. (Every deck keeps the usual two colours: everyone sees everyone's cards, and a
 * suit must not be one colour in your hand and another in your neighbour's.)
 */
export const DECKS = { modern: 'Nertz', big: 'Big print', classic: 'Classic', pixel: 'Pixel', cute: 'Cute' } as const;
export type Deck = keyof typeof DECKS;
export const isDeck = (v: unknown): v is Deck => typeof v === 'string' && Object.hasOwn(DECKS, v);

/**
 * The backs there are to choose from (each described in shared/backs.ts; drawn by `backOf` in client/cards/Face.tsx):
 * the name each is shown by, by its key.
 */
export const CARD_BACKS = Object.fromEntries(BACKS.map((b) => [b.key, b.name])) as Record<Back, string>;
export type { Back };
/** The backs by kind, as they are shown to choose among (the gallery, your settings). */
export const BACK_GROUPS: readonly { name: string; backs: readonly Back[] }[] = BACK_KINDS.map((name) => ({ name, backs: BACKS.filter((b) => b.group === name).map((b) => b.key) }));
/**
 * A lot: backs to draw one from by chance, in place of a back of one's own choosing: once for a table, when its first
 * round is dealt (or the first after the lot was chosen), and kept there for every round after. 'all' is every back;
 * otherwise the name of a kind (a group above). Until it is drawn, such a player's back is shown as a card with a question
 * mark.
 */
export type Lot = string;
export const isLot = (v: unknown): v is Lot => typeof v === 'string' && (v === 'all' || BACK_GROUPS.some((g) => g.name === v));
export const backPool = (lot: Lot): readonly Back[] => BACK_GROUPS.find((g) => g.name === lot)?.backs ?? (Object.keys(CARD_BACKS) as Back[]);

/**
 * Where a player's backs come from: their own choice, or a lot. A back is drawn from a lot once for the table and kept
 * for every round there: `drawn` is null until it is, which is at the next deal, or at once if a round is on. Only
 * the table draws: a lot said by a client is always undrawn.
 */
export type Backs = { k: 'own'; back: Back } | { k: 'lot'; lot: Lot; drawn: Back | null };
/** The back `backs` come to: null for a lot not drawn yet (a card with a question mark). */
export const shownBack = (backs: Backs): Back | null => (backs.k === 'own' ? backs.back : backs.drawn);
/**
 * How a player's cards look, for everyone: their faces (`deck`, dark if `night`) and their backs (`bare`: without the
 * white edge, what is inside it drawn larger, out to the edge of the card), and the colour they would have them in
 * (`colour`: which of the table's colours, one to a seat, client/cards/Face.tsx `BACKS`; none: whichever their seat has).
 * Whose colour is which on a screen, where two would have the same, is that screen's to say (client/colours.ts).
 * And how their hand is laid out: `nertzLeft`, the nertz pile on the left of the work piles; not there: on the right, beside the stock (client/layout.ts `HandSpec.left`).
 */
export interface Look {
  deck: Deck;
  night: boolean;
  backs: Backs;
  bare: boolean;
  colour?: number;
  /** (Not how many cards are left in it, which is a score line's `nertzLeft`, types.ts. The name is kept with accounts, tables and browsers.) */
  nertzLeft?: boolean;
}
/**
 * What is kept with an account (`Account.deckStyle`): one's look, which is all that is chosen on the Deck style page
 * (client/BackPicker.tsx) and, from the settings, the nertz pile on the left (`Look.nertzLeft`; not there: on the
 * right); and whether one sees every card in four colours, which no table is told.
 */
export interface DeckStyle {
  look: Look;
  fourColour: boolean;
}
/** The look of a bot's cards, and of anyone's until they say theirs. */
export const PLAIN_LOOK: Look = { deck: 'modern', night: false, backs: { k: 'own', back: 'plain' }, bare: false };

export const isBack = (v: unknown): v is Back => typeof v === 'string' && Object.hasOwn(CARD_BACKS, v);
/**
 * A back drawn by chance from `pool` (all of them, unless a lot is given), never `had` while the pool has another:
 * what a card turned over shows (the hand on the home page), and a player's draw from their lot. `roll` is in [0, 1).
 */
export function anotherBack(had: Back | undefined, pool: readonly Back[] = Object.keys(CARD_BACKS) as Back[], roll: number = Math.random()): Back {
  const others = pool.length > 1 ? pool.filter((b) => b !== had) : pool;
  return others[Math.min(others.length - 1, Math.floor(roll * others.length))]!;
}

/**
 * For trying things out (never in production): the screens a new table can be opened straight into (`?screen=sheet`),
 * each built by the server's aids (server/aids.ts `screen`) with `seated` at the table (you and bots), the bots' names long if
 * asked. `sheet`: the score sheet after round 1; `later`: after round 3; `stalemate`: the score sheet after a round
 * everyone agreed to end; `seats`: round 2 dealt, its seats sheet open; `full`: the lobby with every seat taken;
 * `paused`: a round in play, paused; `feedback`, `settings`: a round in play with that slip open (the window opens
 * those itself); `scores`: round 4 in play, with the score sheet of the three before it open; `dealt`: a round ends,
 * and its host (someone else) deals the next while its end plays out; `followed`: a round in play, and someone follows you. `busy`: a round in play (`paused`, `feedback`, `settings`, `scores`, `followed`) has its middle full of piles and a few in
 * the tray. `watch`: you get up from the table first, to watch it (`seated` bots at it, without you). `away`: the
 * table (in its lobby, or on a sheet) is then someone else's, who is away, and waits for them. Each table so opened
 * is dealt the same every time. Only what a set-up code (`?setup=`, shared/setups.ts
 * `parseSetup`) cannot say is a screen: the cards of a round in play, and a bot going out of it, are a code's.
 */
export const SCREENS = ['sheet', 'later', 'stalemate', 'seats', 'full', 'paused', 'feedback', 'settings', 'scores', 'dealt', 'followed'] as const;
export type Screen = (typeof SCREENS)[number];
/** For trying things out: the longest set-up code a table may be asked to be laid out by (`?setup=`). */
const MAX_SETUP_CODE = 2000;
export type ScreenAsked = { screen: Screen; seated?: number; long?: boolean; busy?: boolean; watch?: boolean; away?: boolean };

export type ClientMsg =
  /** Open a new table, and sit down at it; the server picks the code and answers with the first snapshot (`room.code`). */
  | { t: 'create'; name: string; token: string }
  /** Come into (or reconnect to) an existing table: to a seat if one is free and no round is being played, and else to watch, until you ask for one (`sit`). An unknown code is an error. */
  | { t: 'join'; room: string; name: string; token: string; back?: true }
  | { t: 'start' }
  /** For trying things out, refused by a server in production: the table, just opened, is built into a screen at once (`SCREENS`). Whoever deals, in the lobby before the first round. */
  | ({ t: 'screen' } & ScreenAsked)
  /** For trying things out, refused by a server in production: the table, just opened, is laid out as a set-up code says (`?setup=`, shared/setups.ts `parseSetup`), in play at once. Whoever deals, in the lobby before the first round. */
  | { t: 'setup'; code: string }
  /** Dealer only, once the cards are dealt and the table is waiting (`game.status` is `ready`): count "1, 2, 3, Nertz!" and open play. */
  | { t: 'go' }
  /** Once the cards are dealt, before Start: I am ready (or, off, not after all). Shown to everyone; the dealer still says when. */
  | { t: 'ready'; on: boolean }
  /** Host only, between rounds: one seat more (1) or fewer (-1). The server keeps the number within `fewestSeats` and `MAX_PLAYERS`, so taps sent faster than the snapshots come back each count. */
  | { t: 'seats'; step: 1 | -1 }
  /** Whoever deals, at any time: keep the table off the home page's list of tables (on), or put it back there (off). Its code still lets anyone in. */
  | { t: 'unlisted'; on: boolean }
  | { t: 'intent'; seq: number; intent: Sent }
  | { t: 'leave' }
  /** Whoever deals, between rounds: start over. Everyone's score goes back to nothing and the table to its lobby, as before the first deal. */
  | { t: 'reset' }
  /** For trying things out, refused by a server in production: make a bot go out now (its nertz pile is put under its stock, and it calls). */
  | { t: 'debugBotOut' }
  /** For trying things out, refused by a server in production: this window is shown what the bots see (Shift+B, on), or no longer (off). */
  | { t: 'watchBots'; on: boolean }
  /** For trying things out (testing only): the table's time runs at `speed` (`Pace`: 0, frozen). The keys (Shift+F, Shift+S) and the menu's buttons and slider all send it (client/aids.ts). */
  | { t: 'pace'; speed: Pace }
  /** Whoever deals, during a round: deal it over. Nothing of it is scored, and everyone who is at the table now is dealt in. */
  | { t: 'redeal' }
  /** Pause the round for everyone (on), or unpause it (off). */
  | { t: 'pause'; on: boolean }
  /** How my cards look: everyone sees the cards of my deck drawn that way. Every part of it is said, every time. */
  | { t: 'deck'; look: Look }
  /** Host only, between rounds: seat a bot (as it was at another table: its `name`, if nobody here has it, and its `backs`), or send the bot in `seat` away. */
  | { t: 'addBot'; level: BotLevel; name?: string; backs?: Backs }
  | { t: 'removeBot'; seat: number }
  /** I put my one card `card` back unplayed, wherever I let it go; `seen` is the top of every pile in the middle when I took the card up (null: there was no pile). The server judges whether I was sniped meanwhile (`snipedBy`). */
  | { t: 'tried'; card: string; seen: (string | null)[] }
  /** From a window older than the server's own judgement of snipes, or than a snipe counting wherever the card is let go. Ignored. */
  | { t: 'sniped' }
  /** Ask for a seat (on: it is yours at once if one is free and no round is being played, and otherwise when your turn in the queue comes), or give up your seat or your place in the queue and just watch (off): yourself, or as whoever deals the person `id`. Not out of a round you hold cards in. */
  | { t: 'sit'; on: boolean; id?: number }
  /** Whoever deals: hand the table on to the person `id` (someone at it), who hosts it from then on. */
  | { t: 'host'; id: number }
  /** Whoever deals: send the person `id` away from the table. */
  | { t: 'kick'; id: number }
  /** Whoever deals: what the bot in `seat` is called. */
  | { t: 'botName'; seat: number; name: string }
  /** Host only: the back the bot in `seat` plays with, or the lot it is drawn from, once for the table. */
  | { t: 'botBack'; seat: number; backs: Backs }
  /** In the lobby: move to another seat nobody has. */
  | { t: 'seat'; seat: number }
  /** Cosmetic: where the card I am dragging is right now. Forwarded to the others, never stored. */
  | ({ t: 'drag' } & DragAt)
  /**
   * Are you still there? Answered at once with `pong`, at a table or not (see `PING_MS`). `at` is the asker's clock as it
   * asked, handed back in the pong: the asker's time for the round trip.
   */
  | { t: 'ping'; at?: number }
  /** Text chat, the host's chat switches, voice presence and WebRTC signalling: see chat.ts. */
  | SocialClientMsg;

export type ServerMsg =
  /** The first thing every socket is told: the build of the client this server serves (shared/build.ts), or null with none built (a page of another build is loaded again: client/net.ts `renew`); and who the socket is signed in as (`Account.id`), or null for nobody. Said again if it is signed out while it is open, in whichever window. */
  | { t: 'welcome'; build: string | null; as?: string | null }
  /** Full snapshot. `rev` rises on every room change; `ack` is the highest intent seq processed from this client. */
  | { t: 'state'; rev: number; ack: number; room: RoomView }
  /** A complaint about something this connection sent. It changes nothing: the connection goes on. */
  | { t: 'error'; message: string }
  /** To everyone in the room: seat `by` has just beaten seat `of` to a pile with the very card `of` was about to put there. */
  | { t: 'snipe'; by: number; of: number }
  /** The card in `seat`'s hand is here now. Not a move: the card lands only with a snapshot. */
  | ({ t: 'drag'; seat: number } & DragAt)
  /** The answer to `ping`, with its `at`. */
  | { t: 'pong'; at?: number }
  /**
   * To a window watching the bots (`watchBots`), as any of them looks: what each is about to move (`noticed`), the cards
   * of the moves it is overlooking, and the pause it is thinking through, if it is (`thinks`): how long, and how much is
   * left, on the table's time (ms), which runs at the clock's pace (`RoomView.clock`).
   */
  | { t: 'bots'; bots: { seat: number; noticed: string | null; missed: string[]; thinks?: { ms: number; left: number } }[] }
  | SocialServerMsg;

/**
 * In the socket's address (`/ws?packed`): this window reads a snapshot's piles packed (`fromWire`). A page from before
 * there was such a thing asks without it, and is sent them as they are until it is loaded again (client/net.ts `renew`).
 */
export const PACKED = 'packed';

/** A pile as it goes down the line: its cards in order, a space between, each `<id>.<owner>` and, face up, its suit and rank (`k3x9a2bq.0H12`). A third of the size of the cards themselves. */
const packPile = (cards: readonly AnyCard[]): string => cards.map((c) => `${c.id}.${c.owner}${'hidden' in c ? '' : `${c.suit}${c.rank}`}`).join(' ');

/** The pile `packPile` made of it; one that was never packed is itself. */
function unpackPile<C extends AnyCard>(pile: string | C[]): C[] {
  if (typeof pile !== 'string') return pile;
  return (pile ? pile.split(' ') : []).map((text) => {
    const dot = text.lastIndexOf('.');
    const [, owner, suit, rank] = /^(\d+)(?:([SHDC])(\d+))?$/.exec(text.slice(dot + 1))!;
    const card = { id: text.slice(0, dot), owner: Number(owner) };
    return (suit ? { ...card, suit, rank: Number(rank) } : { ...card, hidden: true }) as C;
  });
}

/** Every pile of a round, each through `pile`: its packing, or its unpacking. Nothing else of the round is touched. */
function withPiles(game: GameState, pile: (cards: never) => unknown): GameState {
  const of = pile as <T>(cards: T) => T;
  return {
    ...game,
    players: game.players.map((p) => ({ ...p, nertz: of(p.nertz), work: p.work.map((w) => ({ ...w, cards: of(w.cards) })), stock: of(p.stock), waste: of(p.waste) })),
    slots: game.slots.map((s) => s && { ...s, cards: of(s.cards) }),
    tray: game.tray.map(of),
  };
}

/** A message as the server sends it. `packed`: to a window that asked for a snapshot's piles so (`PACKED`). */
export function toWire(msg: ServerMsg, packed: boolean): string {
  const game = packed && msg.t === 'state' && msg.room.game;
  return JSON.stringify(game ? { ...msg, room: { ...msg.room, game: withPiles(game, packPile) } } : msg);
}

/** The message a window was sent (`toWire`), its piles packed or not. Throws on what is not JSON. */
export function fromWire(text: string): ServerMsg {
  const msg = JSON.parse(text) as ServerMsg;
  return msg.t === 'state' && msg.room.game ? { ...msg, room: { ...msg.room, game: withPiles(msg.room.game, unpackPile) } } : msg;
}

/** A round's sheet without its lines' looks: only the latest round's are drawn (the finished table, `RoundLine.look`). */
const withoutLooks = (r: RoundResult): RoundResult => (r.scores.some((l) => l.look) ? { ...r, scores: r.scores.map(({ look: _, ...l }) => l) } : r);

/**
 * A sitting's rounds, `had` so far, once `sent` are added: the latest of them, and whichever others before it are new
 * (`RoomView.rounds`). The one way a round joins the rest, for the table as it is scored (server/room.ts) and for a
 * window as each snapshot comes (client/net.ts). None sent: the table has started over, and has none.
 */
export const withRounds = (had: readonly RoundResult[], sent: readonly RoundResult[]): RoundResult[] =>
  sent.length ? [...had.filter((r) => r.round < sent[0]!.round).map(withoutLooks), ...sent] : [];

/**
 * A window that has heard nothing from the server for this long asks whether it is still there. A line can die without the window being told (the
 * network drops while the server gives up on the socket, or a phone moves from wifi to cellular): the socket looks open
 * and nothing ever comes down it. So a window that has heard nothing at all for `SILENT_MS` takes its line for dead and
 * reconnects, as it does when a socket says it has closed.
 */
export const PING_MS = 5_000;
export const SILENT_MS = 12_000;

/**
 * The close code of a connection the server is done with for good: refused a table, replaced by another window, or
 * sent away by whoever deals. The close reason is what to tell the player (at most 123 bytes). The window goes home and
 * does not come back by itself; any other close is a dropped line, and the window reconnects.
 */
export const CLOSE_OVER = 4000;

/**
 * The close code of a connection the server closes as it stops to start anew (a deploy): the websocket's own "service
 * restart". A dropped line like any other, and the window reconnects; but it knows why, and says so meanwhile.
 */
export const CLOSE_UPDATE = 1012;

/**
 * Where a held card (the one named by the sender's `hold`) is, in two frames
 * at once, so that every window can draw it in its own picture of the table:
 * - `h`: how far its centre is from where it lay in its owner's hand, in
 *   widths of that hand's cards: [along the row of piles, towards the middle
 *   of the table]. Right near the hand, whatever size and place a window
 *   gives that hand (hands are drawn upright everywhere, so "along the row"
 *   is to the right on every screen; "towards the middle" is up the owner's
 *   screen and down, or sideways, on everyone else's).
 * - `p`: its centre in table space (shared/table.ts): the same point of the
 *   felt on every screen. Right once it is where it is going.
 * - `w`: how far along its way it is, one number: 0 where it was taken, 1 at
 *   the edge of the felt, 2 over a pile in the middle that would take it (a
 *   card with no such pile, an Ace above all, stops at 1). A window draws the
 *   card that far along one path: out from that player's hand, wherever the
 *   window seats them, to the felt's edge, and on to the pile (`aloftPath` in
 *   client/layout.ts, which also says how a card with no pile to go by gets
 *   to `p`).
 */
export interface DragAt {
  id: string;
  w: number;
  h: [number, number];
  p: [number, number];
}

/** How often a dragging client reports its card (per second), and what the server lets through per player. */
export const DRAG_HZ = 18;
export const DRAG_RATE = 30;
export const DRAG_BURST = 12;
/** What the server lets one player change the table by (everything but drags, tries and voice signalling), per second: far above what a hand can do. */
export const CHANGE_RATE = 15;
/** Its burst: room for a whole table joining voice at once and for a quick run of plays. */
export const CHANGE_BURST = 30;

/** The largest frame a client may send. Each message is bounded field by field in `parseClientMsg`; this is room for a voice offer in one message. */
export const MAX_MESSAGE_BYTES = 16_384;
export const MAX_NAME_LENGTH = 20;
/** The shortest password one may set to sign in with (server/accounts.ts). */
export const MIN_PASSWORD_LENGTH = 8;
/** A code sent by email: how many characters, and which. Each is a card's rank, shown as that card as it is typed back (client/SignIn.tsx `Code`): so an ace but no 1, and no 0. */
export const EMAIL_CODE_LENGTH = 6;
export const EMAIL_CODE_RANKS = 'A23456789JQK';
export const MIN_PLAYERS = 2;
/** Beyond the seats, this many more may be in the room to watch (and wait for a seat). */
export const MAX_WATCHERS = 20;
/** Someone with a seat at the table (not: waiting for one, or just watching). */
export type SeatedView = PlayerView & { seat: number };
export const hasSeat = (p: PlayerView): p is SeatedView => p.seat !== null;
/**
 * Takes one of the table's seats, as the server keeps someone: has one, and is not up from the cards at it for good
 * (`out`: they hold it only for those). Everyone else in the room is watching, for the chat and voice too: a window's
 * `RoomView.seat` is null for them.
 */
export const taking = <P extends { seat: number | null; out?: unknown }>(p: P): p is P & { seat: number } => p.seat !== null && !p.out;
export const MAX_PLAYERS = 10; // (more than six is new: the table was drawn for six, and is laid out more tightly beyond)
/** Standing can put more than MAX_WATCHERS on the side, but never opens another place in the room as a whole. */
export const MAX_MEMBERS = MAX_PLAYERS + MAX_WATCHERS;
/** How many seats are still to be had: none when as many are taken as the table has (or more, if it was lowered while they were). */
export const freeSeats = (s: Seats): number => Math.max(0, s.of - s.taken);
/** The fewest seats the table may be set to: never fewer than are taken (nobody is stood up), nor than a round needs. */
export const fewestSeats = (s: Seats): number => Math.max(MIN_PLAYERS, s.taken);
export const WORK_PILES = 4;
/** How many cards a nertz pile is dealt. */
export const NERTZ_SIZE = 13;
/** Centre slots per player in the round. */
export const SLOTS_PER_PLAYER = 4;
/** How long a player who was holding a card when Nertz was called has to put it down. */
export const GRACE_MS = 4000;
/** How long after a call shows in a window a card can still be taken up there, to be put down within `GRACE_MS`: then the window says it has heard. The window keeps this time itself: the server only hears, in order, what it sent before and after. */
export const GRAB_MS = 100;
/**
 * The longest a call waits to be heard in a window, from when it is made (within `GRACE_MS`). A window says it has
 * heard a round trip and `GRAB_MS` after the call; one that has not by then (asleep in the background, or on a line
 * slower than this) is taken to have, and a card it takes up from then on is too late. So a window that chose to say
 * nothing would have most of this second for one card. Waiting less would cost honest players theirs, whenever a line or
 * a page stands still for a moment: from the server the two look alike.
 */
export const HEAR_MS = 1000;
/**
 * The deal at the start of a round, as every window draws it (client/layout.ts `dealWait`). After `lead` ms the work
 * piles are dealt off each deck, spread evenly over `work` ms however many cards there are (a small table deals fewer,
 * each at a slower step); then, after a `pause`, the nertz pile is counted off as one quick ribbon, a card every
 * `stream` ms. Each card takes `duration` s to land, and `rest` ms after the last is down the work tops turn over.
 */
export const DEAL = { lead: 255, work: 1450, pause: 180, stream: 55, duration: 0.38, ease: [0.2, 0.8, 0.2, 1], rest: 255 } as const;
/** How long the deal takes, from its first moment to the work tops turning over. Nobody can play, or see a face, until it is over. */
export const DEAL_MS = DEAL.lead + DEAL.work + DEAL.pause + (NERTZ_SIZE - 1) * DEAL.stream + DEAL.duration * 1000 + DEAL.rest;
/**
 * Dealing from the stock takes time, as it does with real cards: one draw deals a group of three, and its cards
 * come off the stock one at a time, this far apart, the group turning up this long after the third. So a draw takes
 * half a second, and the next can start once its group is up. The server puts the group on the waste in one step and
 * holds everyone to that time by the round's clock (`Draw`); each window deals the cards out on its own.
 */
export const STOCK_CARD_MS = 170;
/**
 * How long after its group is down by the round's clock a draw can still be called off by a take of the card under it:
 * the window that took it had the group in flight yet, a round trip behind. Past it, the take is too stale to rewind a
 * draw long looked at.
 */
export const CALL_OFF_MS = 1000;
/** The dealer's "1, 2, 3, NERTZ!": one beat per number, and play opens on the word. */
export const START_BEAT_MS = 700;
export const START_BEATS = 3;
export const START_MS = START_BEAT_MS * START_BEATS;
export const BOT_LEVELS: readonly BotLevel[] = ['slow', 'medium', 'fast', 'faster', 'insane'];
/** The levels whoever deals may seat a bot of: every one for an admin (server/accounts.ts), and for anyone else all but `insane`, for now. */
export const levelsFor = (admin: boolean): readonly BotLevel[] => (admin ? BOT_LEVELS : BOT_LEVELS.filter((level) => level !== 'insane'));

/** How fast a table's time may be made to run, for trying things out (server/room.ts `setPace`): an eighth up to three times. */
export const SPEEDS = [0.125, 0.25, 0.5, 1, 1.5, 2, 3] as const;
export type Speed = (typeof SPEEDS)[number];
/** How fast a table's time runs: a speed, or 0, frozen. The one thing said of it, by whoever sets it (`pace`) and to every window (`RoomView.clock`). */
export type Pace = Speed | 0;
/** A speed as it is shown: ⅛×, ½×, 1½×, 3×. */
export const speedText = (speed: number): string => `${({ 0.125: '⅛', 0.25: '¼', 0.5: '½', 1.5: '1½' } as Record<number, string>)[speed] ?? speed}×`;

/** No I, O (look like 1, 0). */
export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
export const ROOM_CODE_LENGTH = 4;
const ROOM_RE = new RegExp(`^[${ROOM_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);
const TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_ID_LENGTH = 64;

export const isRoomCode = (s: string): boolean => ROOM_RE.test(s);

/**
 * Where someone's page is (`Account.handle`), as it is kept: 3 to 20 lowercase letters and digits, with single hyphens
 * between them. Drawn at random until its owner claims one of their own (server/accounts.ts).
 */
export const MAX_HANDLE_LENGTH = 20;
const HANDLE_RE = new RegExp(`^(?=.{3,${MAX_HANDLE_LENGTH}}$)[a-z0-9]+(?:-[a-z0-9]+)*$`);
export const isHandle = (s: string): boolean => HANDLE_RE.test(s);
/** `s`, in any case, as the handle it is: null for none it could be. */
export const handleOf = (s: string): string | null => {
  const handle = s.toLowerCase();
  return isHandle(handle) ? handle : null;
};

/**
 * What no code drawn may have anywhere in it: every word of three or four letters the alphabet can spell on the LDNOOBW
 * and profane-words lists (less any with a shorter one in it), and a few more; but not SLUT, let by on purpose. Harmless ones among them cost nothing.
 */
const UNFIT = new RegExp(
  'ANAL ANUS ARSE ASS AZZ BBW BDSM BTCH BUNG BUTT CACA CAWK CHAV CHUG CHUJ CNTS CNTZ CNUT CRAP CUCK CUM CUNN CUNT DAMM DAMN DETH DLCK DUPA DVDA DYKE EVL FACK FAEN FAG FCK FCUK FECK FEG FUCK FUK FUX FVCK FVK FXCK GAE GAYS GAYZ GEY GFY GHAY GHEY GUB GYP HAPA HEBE HEEB HELL HERP JAP JUGG KAWK KKK KLAN KRAP KUK KUM KUNT KWA KYKE LECH LEZ LSD MAMS MERD MUFF MUNT NADS NGGA NGGR NSFW NUDE PAKY PCP PERV PHUC PHUK PHUQ PTHC PUBE PUDD PULA PUSS PUSY PUTA RAPE RAPY RERE SCAG SCAT SEX SHAG SHAT SHAV SHYT SKAG SKWE SLAG SMEG SMUT SPAC SPAZ SQEH SQUA STFU SUCK SUKA TAFF TARD TEAT TEEZ TERD TUSH TWAT VAG VGRA WAB WANG WANK WETB WTF WUSS XKWE XTC XXX YANK YED YURY'.replaceAll(' ', '|'),
);

export function randomRoomCode(rng: () => number = Math.random): string {
  for (;;) {
    let code = '';
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
      code += ROOM_ALPHABET[Math.min(ROOM_ALPHABET.length - 1, Math.floor(rng() * ROOM_ALPHABET.length))];
    }
    if (!UNFIT.test(code)) return code;
  }
}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH;

const isCoord = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max;
export const isIndex = (v: unknown, below: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < below;
export const MAX_SLOTS = SLOTS_PER_PLAYER * MAX_PLAYERS;
/** The longest run there is: King down to Ace. */
const MAX_RUN = 13;

function parsePileRef(raw: unknown): PileRef | { k: 'slot'; i: number } | null {
  if (!isObj(raw)) return null;
  if (raw.k === 'work') return isIndex(raw.i, WORK_PILES) ? { k: 'work', i: raw.i } : null;
  if (raw.k === 'pile') return isId(raw.ace) ? { k: 'pile', ace: raw.ace } : null;
  if (raw.k === 'slot') return isIndex(raw.i, MAX_SLOTS) ? { k: 'slot', i: raw.i } : null;
  if (raw.k === 'felt') return isCoord(raw.x, TABLE.hw) && isCoord(raw.y, 1) ? { k: 'felt', x: round3(raw.x), y: round3(raw.y) } : null;
  return null;
}

/** A clean copy of a card-position report, or null. Coordinates are bounded and rounded: nothing else is checked. */
function parseDrag(v: Record<string, unknown>): DragAt | null {
  const pair = (raw: unknown, max: number): [number, number] | null =>
    Array.isArray(raw) && raw.length === 2 && isCoord(raw[0], max) && isCoord(raw[1], max) ? [round3(raw[0]), round3(raw[1])] : null;
  const h = pair(v.h, 60);
  const p = pair(v.p, 8);
  return isId(v.id) && isCoord(v.w, 2) && v.w >= 0 && h && p ? { id: v.id, w: round3(v.w), h, p } : null;
}

/** Returns a clean copy of a well-formed intent, or null. Never throws. (One from before SMI-715 may say which draw a take calls off, `callsOff`: the card taken says that, and it is dropped.) */
export function parseIntent(raw: unknown): Sent | null {
  if (!isObj(raw)) return null;
  switch (raw.k) {
    case 'move': {
      const to = parsePileRef(raw.to);
      const count = raw.count;
      if (!isId(raw.cardId) || !Number.isInteger(count) || !to || !isIndex((count as number) - 1, MAX_RUN)) return null;
      const move = { k: 'move' as const, cardId: raw.cardId, count: count as number };
      return to.k === 'slot' ? { ...move, to } : { ...move, to };
    }
    case 'draw':
      return { k: 'draw' };
    case 'stuck':
      return typeof raw.on === 'boolean' ? { k: 'stuck', on: raw.on } : null;
    case 'end':
      return typeof raw.on === 'boolean' ? { k: 'end', on: raw.on } : null;
    case 'nertz': {
      const { unheard } = raw;
      if (unheard === undefined) return { k: 'nertz' };
      return Array.isArray(unheard) && unheard.length <= MAX_PLAYERS && unheard.every((s) => isIndex(s, MAX_PLAYERS)) ? { k: 'nertz', unheard: [...new Set(unheard as number[])] } : null;
    }
    case 'heard':
      return { k: 'heard' };
    case 'clear':
      return isId(raw.ace) ? { k: 'clear', ace: raw.ace } : isIndex(raw.slot, MAX_SLOTS) ? { k: 'clear', slot: raw.slot } : null;
    case 'hold':
      return isId(raw.cardId) ? { k: 'hold', cardId: raw.cardId } : null;
    case 'release':
      return { k: 'release' };
    default:
      return null;
  }
}

function parseBacks(raw: unknown): Backs | null {
  if (!isObj(raw)) return null;
  if (raw.k === 'own') return isBack(raw.back) ? { k: 'own', back: raw.back } : null;
  if (raw.k === 'lot') return isLot(raw.lot) ? { k: 'lot', lot: raw.lot, drawn: null } : null;
  return null;
}

function parseLook(raw: unknown): Look | null {
  if (!isObj(raw)) return null;
  const backs = parseBacks(raw.backs);
  return isDeck(raw.deck) && typeof raw.night === 'boolean' && typeof raw.bare === 'boolean' && backs ? { deck: raw.deck, night: raw.night, backs, bare: raw.bare, ...(isIndex(raw.colour, MAX_PLAYERS) && { colour: raw.colour }), ...(raw.nertzLeft === true && { nertzLeft: true }) } : null;
}

/** A deck style, if that is what `raw` is, all of it: null for anything else (a back or a deck there is no longer, or not yet; a colour that is none). */
export function parseDeckStyle(raw: unknown): DeckStyle | null {
  if (!isObj(raw) || !isObj(raw.look) || typeof raw.fourColour !== 'boolean') return null;
  const look = parseLook(raw.look);
  return look && look.colour === raw.look.colour ? { look, fourColour: raw.fourColour } : null;
}

/** Strips control characters, collapses whitespace, trims and caps length. May return ''. */
export function cleanName(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim();
}

/**
 * Validates one inbound client message. Accepts either the raw JSON text or an
 * already-parsed value. Returns a normalised message (room upper-cased, name
 * cleaned, unknown fields dropped) or null for anything malformed. Never throws.
 */
export function parseClientMsg(raw: unknown): ClientMsg | null {
  let v = raw;
  if (typeof v === 'string') {
    if (v.length > MAX_MESSAGE_BYTES) return null;
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!isObj(v)) return null;
  switch (v.t) {
    case 'create':
    case 'join': {
      if (typeof v.name !== 'string' || typeof v.token !== 'string' || v.name.length > 200) return null;
      const name = cleanName(v.name);
      if (!name || !TOKEN_RE.test(v.token)) return null;
      if (v.t === 'create') return { t: 'create', name, token: v.token };
      const room = typeof v.room === 'string' ? v.room.trim().toUpperCase() : '';
      return isRoomCode(room) ? { t: 'join', room, name, token: v.token, ...(v.back === true && { back: true as const }) } : null;
    }
    case 'start':
      return { t: 'start' };
    case 'screen': {
      const screen = SCREENS.find((s) => s === v.screen);
      const count = (n: unknown) => (Number.isInteger(n) && (n as number) >= 0 && (n as number) <= MAX_PLAYERS * 2 ? { n: n as number } : null);
      const seated = count(v.seated);
      return screen ? { t: 'screen', screen, ...(seated && { seated: seated.n }), ...(v.long === true && { long: true }), ...(v.busy === true && { busy: true }), ...(v.watch === true && { watch: true }), ...(v.away === true && { away: true }) } : null;
    }
    case 'setup':
      return typeof v.code === 'string' && v.code.length <= MAX_SETUP_CODE ? { t: 'setup', code: v.code } : null;
    case 'go':
      return { t: 'go' };
    case 'leave':
      return { t: 'leave' };
    case 'reset':
      return { t: 'reset' };
    case 'debugBotOut':
      return { t: 'debugBotOut' };
    case 'watchBots':
      return typeof v.on === 'boolean' ? { t: 'watchBots', on: v.on } : null;
    case 'pace': {
      const speed = v.speed === 0 ? 0 : SPEEDS.find((s) => s === v.speed);
      return speed === undefined ? null : { t: 'pace', speed };
    }
    case 'redeal':
      return { t: 'redeal' };
    case 'ping':
      return typeof v.at === 'number' && Number.isFinite(v.at) ? { t: 'ping', at: v.at } : { t: 'ping' };
    case 'ready':
      return typeof v.on === 'boolean' ? { t: 'ready', on: v.on } : null;
    case 'sit':
      return typeof v.on === 'boolean' && (v.id === undefined || isPlayerId(v.id)) ? { t: 'sit', on: v.on, ...(v.id === undefined ? {} : { id: v.id }) } : null;
    case 'pause':
      return typeof v.on === 'boolean' ? { t: 'pause', on: v.on } : null;
    case 'deck': {
      const look = parseLook(v.look);
      return look ? { t: 'deck', look } : null;
    }
    case 'addBot': {
      const level = v.level === undefined ? 'medium' : BOT_LEVELS.find((l) => l === v.level);
      const name = typeof v.name === 'string' && v.name.length <= 200 ? cleanName(v.name) : '';
      const backs = parseBacks(v.backs);
      return level ? { t: 'addBot', level, ...(name && { name }), ...(backs && { backs }) } : null;
    }
    case 'removeBot':
      return isIndex(v.seat, MAX_PLAYERS) ? { t: 'removeBot', seat: v.seat } : null;
    case 'tried':
      return isId(v.card) && Array.isArray(v.seen) && v.seen.length <= MAX_SLOTS && v.seen.every((c) => c === null || isId(c)) ? { t: 'tried', card: v.card, seen: v.seen } : null;
    case 'sniped':
      return { t: 'sniped' };
    case 'host':
      return isPlayerId(v.id) ? { t: 'host', id: v.id } : null;
    case 'kick':
      return isPlayerId(v.id) ? { t: 'kick', id: v.id } : null;
    case 'botName': {
      const name = typeof v.name === 'string' && v.name.length <= 200 ? cleanName(v.name) : '';
      return isIndex(v.seat, MAX_PLAYERS) && name ? { t: 'botName', seat: v.seat, name } : null;
    }
    case 'botBack': {
      const backs = parseBacks(v.backs);
      return isIndex(v.seat, MAX_PLAYERS) && backs ? { t: 'botBack', seat: v.seat, backs } : null;
    }
    case 'seat':
      return isIndex(v.seat, MAX_PLAYERS) ? { t: 'seat', seat: v.seat } : null;
    case 'seats':
      return v.step === 1 || v.step === -1 ? { t: 'seats', step: v.step } : null;
    case 'unlisted':
      return typeof v.on === 'boolean' ? { t: 'unlisted', on: v.on } : null;
    case 'drag': {
      const at = parseDrag(v);
      return at ? { t: 'drag', ...at } : null;
    }
    case 'intent': {
      const intent = parseIntent(v.intent);
      if (!Number.isSafeInteger(v.seq) || (v.seq as number) < 0 || !intent) return null;
      return { t: 'intent', seq: v.seq as number, intent };
    }
    default:
      return parseSocialMsg(v);
  }
}
