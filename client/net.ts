// Connection + prediction store.
//
// The server is the only authority. We keep its last snapshot (`server`) and
// the intents we have sent that it has not yet acknowledged (`pending`). What
// is rendered is `predict(sync)`: the pending intents replayed over
// the snapshot with the same reducer the server runs. An intent that no longer
// applies (someone beat us to a pile or a slot) is skipped, so the card simply
// animates back - there is no rollback code anywhere. Picking a card up and
// putting it back (`hold`, `release`) are intents like any other.
//
// A draw comes as one step, its group on the waste and the time it was made.
// This window deals it out card by card on its own clock (`dealOut`,
// client/glide.ts): no snapshot sets the pace.
import { roomInUrl, setRoom } from './address';
import { askSetup, screenInUrl, setupInUrl, testing } from './aids';
import { getPrefs, lookOf, setPrefs, watchPrefs } from './prefs';
import { wire, type Line } from './line';
import { local } from './local';
import { changesIn, onItsWay, onward, type Glide, type Glides } from './glide';
import { signal, store } from './store';
import { applyIntent, grab, inFlight, isLive, landsAt, mustClear, seatedPeople, yetToHear } from '../shared/engine';
import type { SocialServerMsg } from '../shared/chat';
import { BUILD_META } from '../shared/build';
import { randomHex } from '../shared/ids';
import type { FeedbackSetup } from '../shared/feedback';
import { HEALTHZ_PATH } from '../shared/paths';
import { CLOSE_OVER, CLOSE_UPDATE, fromWire, GRAB_MS, hasSeat, PING_MS, SILENT_MS, STOCK_CARD_MS, withRounds, type Backs, type ClientMsg, type ServerMsg } from '../shared/protocol';
import type { AnyCard, BotLevel, GameState, Health, Intent, PlayerState, RoomView } from '../shared/types';

// ---------------------------------------------------------------- pure reconciliation

export interface Pending {
  seq: number;
  intent: Intent;
  /** What the round's clock read here when it was sent (`roundNow`), put on by how late what went before it proved to get there (`lateness`): it is replayed by it, and a draw timed by it. */
  at: number;
}

/** What belongs to ONE connection (a `Line`). A new one starts from `freshLink`. */
export interface Link {
  /** Highest snapshot rev seen on this connection. */
  rev: number;
  /** Sent, not yet acknowledged; ascending seq. */
  pending: readonly Pending[];
  /** Last seq handed out. */
  seq: number;
  /** It has brought a snapshot: `server` is the table as this connection has it, and can be played on. */
  synced: boolean;
}

export const freshLink: Link = { rev: -1, pending: [], seq: 0, synced: false };

/**
 * What a session has of its table: the table itself and its clock, whichever connection brought them (a line that
 * drops takes neither with it), and the connection it is on now (`Link`). A new session starts from `freshSync`.
 */
export interface Sync extends Link {
  /**
   * The latest snapshot, with every round the session has been sent (`RoomView.rounds`: a snapshot has only the new
   * ones, and a new connection is sent them all again). Null until the first.
   */
  server: RoomView | null;
  /**
   * While the round's clock runs: how far ahead of this window's own (`performance.now`) it reads, going by the
   * snapshot of this round that got here quickest. So it is reckoned steadily whatever the network does to the
   * snapshots after, never runs backwards, and is never ahead of the server's. Null while it is stopped. Where testing
   * has changed the clock's pace (`paceOf`), it is ahead of this window's clock run at that pace, and reckoned anew at
   * each change of it; and on each connection, for the clock may have been stopped while the line was down.
   */
  lead: number | null;
}

/** How fast the round's clock runs while it runs (`RoomView.clock.pace`): 1, but where testing has slowed, hurried or frozen (0) the table. */
const paceOf = (room: RoomView | null): number => room?.clock?.pace ?? 1;

export const freshSync: Sync = { ...freshLink, server: null, lead: null };

/** A snapshot arrived (at `heardAt` by this window's clock): adopt it unless it is older than what we have, and drop the intents it answers. */
export function onSnapshot(sync: Sync, msg: { rev: number; ack: number; room: RoomView }, heardAt = performance.now()): Sync {
  if (msg.rev < sync.rev) return sync;
  const lead = msg.room.clock?.running ? msg.room.clock.ms - heardAt * paceOf(msg.room) : null;
  const had = sync.synced && sync.server?.round === msg.room.round && paceOf(sync.server) === paceOf(msg.room) ? sync.lead : null;
  const room = { ...msg.room, rounds: withRounds(sync.server?.rounds ?? [], msg.room.rounds) };
  const late = lateness(sync.pending.filter((p) => p.seq <= msg.ack), msg.room);
  const pending = sync.pending.filter((p) => p.seq > msg.ack).map((p) => (late > 0 ? { ...p, at: p.at + late } : p));
  return { ...sync, rev: msg.rev, synced: true, server: room, pending, lead: lead !== null && had !== null ? Math.max(lead, had) : lead };
}

/**
 * How much later than they were sent the intents in `answered` got to the table, as `room` shows by the time it has your
 * draw made at: 0 if it has none to tell by. What was sent after them gets there as much later, and is replayed so
 * (`predict`): the next draw, sent when this group was down here, is not taken for one made while it is in flight there.
 */
function lateness(answered: Sync['pending'], room: RoomView): number {
  const drew = answered.filter((p) => p.intent.k === 'draw').at(-1);
  const draw = room.game?.players.find((p) => p.seat === room.seat)?.draw;
  return drew && draw ? Math.max(0, draw.at - drew.at) : 0;
}

/** What the round's clock reads (`RoomView.clock`) as this window reckons it, `at` by its own clock. */
export const roundNow = (sync: Sync, at = performance.now()): number => (sync.lead !== null ? at * paceOf(sync.server) + sync.lead : (sync.server?.clock?.ms ?? 0));

/**
 * `intent` as it is sent from the table `room`. A Nertz call has yet to reach everyone else who plays the round from a
 * window of their own, and is predicted so: the round waits for them, as the server will have it (it says who they are
 * itself, whatever it is sent: server/room.ts `listening`).
 */
export function asSent(room: RoomView | null, intent: Intent): Intent {
  return intent.k === 'nertz' && room ? { k: 'nertz', unheard: seatedPeople(room.players).filter((seat) => seat !== room.seat) } : intent;
}

/** We are about to send `intent`: give it the next seq and remember it until it is acknowledged. */
export function onSend(sync: Sync, intent: Intent, at = roundNow(sync)): Sync {
  const seq = sync.seq + 1;
  return { ...sync, seq, pending: [...sync.pending, { seq, intent, at }] };
}

/** The room to render: pending intents replayed over the server snapshot, skipping any that no longer apply. */
export function predict(sync: Sync): RoomView | null {
  const room = sync.server;
  if (!room || room.phase !== 'playing' || !room.game) return room;
  const seat = room.seat ?? -1;
  let game = room.game;
  for (const p of sync.pending) {
    const result = applyIntent(game, seat, p.intent, p.at); // as the server will see it
    game = result.ok ? unconfirmed(game, result.state, seat, p.intent, p.at) : result.state;
  }
  return game === room.game ? room : { ...room, game };
}

/**
 * A move to the middle can lose a race the client has not heard about yet. So the card it uncovers (the next on the
 * nertz pile, or the face-down card on a work pile), though its face was sent ahead, is not turned up until the server
 * says the move landed: it lies face-up with its face unknown (drawn part way over, layout.ts `Showing`), never shown
 * and then hidden again. A move between your own piles cannot be refused by anyone else, and turns it up at once.
 */
function unconfirmed(before: GameState, after: GameState, seat: number, intent: Intent, at: number): GameState {
  if (intent.k !== 'move' || intent.to.k === 'work') return after;
  const from = grab(before, seat, intent.cardId, at)?.from;
  const me = after.players.find((p) => p.seat === seat)!;
  const swap = (p: PlayerState): GameState => ({ ...after, players: after.players.map((q) => (q === me ? p : q)) });
  if (from?.k === 'nertz') {
    const top = me.nertz.at(-1);
    return top ? swap({ ...me, nertz: [...me.nertz.slice(0, -1), unknown(top)] }) : after;
  }
  if (from?.k !== 'work') return after;
  const was = before.players.find((p) => p.seat === seat)!.work[from.i]!;
  const pile = me.work[from.i]!;
  const top = pile.cards.at(-1);
  if (!top || pile.down === was.down) return after; // nothing was turned over
  return swap({ ...me, work: me.work.map((w, i) => (i === from.i ? { ...w, cards: [...w.cards.slice(0, -1), unknown(top)] } : w)) });
}

const unknown = (c: AnyCard): AnyCard => ({ id: c.id, owner: c.owner, hidden: true as const });

/**
 * How far this window has got with showing the draws on the table: what it needs to go on with them at its own pace,
 * whenever the snapshots come (`dealOut`). Leaving the table starts afresh.
 */
export interface Dealing {
  /** The record of each draw here (client/glide.ts). */
  glides: Glides;
  /** When the room was last dealt out, by this window's clock, and how fast the records have run since: at the round's pace, and not while it is paused. */
  seen: number;
  speed: number;
  /** This connection has had the table on screen: a draw first seen from now on is seen as it is made. */
  looking: boolean;
  /**
   * The draw you pressed for with a group of yours on its way, to go once that group lies on the waste, its glide over
   * and the rules having it down (`pressStock`): the group, by its top card. Null: none. It is dropped when there is nothing left to wait for: that card
   * is not the waste's top (the draw called off, the stocks turned over, another deal, the card played) or is in your
   * hand, or the round is not being played (over, called, paused); and (`unqueue`) with the line, and as you stand up
   * (playing would sit you back down).
   */
  queued: string | null;
}

export const freshDealing: Dealing = { glides: new Map(), seen: 0, speed: 0, looking: false, queued: null };

/**
 * The room to put on screen `at` (this window's clock), the `predict`ed one; what the round's clock reads, which whatever
 * is asked of its game is asked by; and the dealing as it now stands: the one place a draw's `Glide` is begun and put
 * forward. With them, how long until it must be dealt out again, or null if nothing is due: the first moment at which
 * anything changes, a group landing by the rules or a record going on. That is by this window's clock: longer at a
 * slower pace, and never while the table is frozen. `next`: the queued draw (`Dealing.queued`) is to be sent now, and
 * is queued no more.
 *
 * A glide begins as this window first has the draw, and runs on by itself, never back: only a snapshot that has the
 * group down already hurries it, for then the table has moved on, and it comes down here too. It is over once
 * its group lies on the waste; as its top card is taken up, which nobody can who does not have it lying there; and from
 * the first for a group that was down at the table before this window had it. It is kept while the draw is there, and
 * your own until all you have sent is answered (a play that takes its top card away may yet be refused) or the group is back on the stock. A group in flight at a Nertz call stays as it lies. A new connection has seen none of it: it begins each anew from the draw's
 * own time, finding the cards due by then already off.
 */
export function dealOut(dealing: Dealing, sync: Sync, at = performance.now()): { dealing: Dealing; room: RoomView | null; now: number; wait: number | null; next: boolean } {
  const room = predict(sync);
  const game = room?.game;
  const now = roundNow(sync, at);
  if (!room || !game) return { dealing: { ...freshDealing, looking: dealing.looking || sync.synced }, room, now, wait: null, next: false };
  const anew = sync.synced && !dealing.looking;
  const had = anew ? freshDealing.glides : dealing.glides;
  const ms = (at - dealing.seen) * dealing.speed;
  const speed = room.paused ? 0 : paceOf(room);
  const live = isLive(game);
  const stood = game.status.at === 'grace' ? game.status.clock : now; // (at a call the clock stands for a group in flight)
  const told = sync.server?.clock?.ms ?? 0; // (what the clock read at the table as this came)
  const glides = new Map<string, Glide>();
  let due = Infinity;
  for (const p of game.players) {
    const { draw, seat } = p;
    if (!draw) continue;
    const card = p.waste.at(-1)!.id;
    const was = had.get(card);
    const flying = inFlight(game, p, now) !== null;
    const down = !inFlight(game, p, told); // (at the table, as this came)
    let glide: Glide = was ?? { seat, at: 1, ran: anew ? stood - draw.at : 0 };
    if (down && typeof glide.at === 'number') glide = { ...glide, ran: Math.max(glide.ran, draw.n * STOCK_CARD_MS - ms) };
    if (p.holding === card || (!was && down)) glide = { ...glide, at: 'over' };
    else if (live || !flying || !was) glide = onward(glide, p, was ? ms : 0, flying ? -1 : Math.max(0, now - landsAt(draw)));
    glides.set(card, glide);
    if (live || !flying) due = Math.min(due, changesIn(glide, draw.n));
    if (live && flying && sync.lead !== null) due = Math.min(due, landsAt(draw) - now);
  }
  const mine = game.players.find((p) => p.seat === room.seat);
  if (sync.pending.length > 0) for (const [card, glide] of had) if (glide.seat === room.seat && !glides.has(card) && !mine?.stock.some((c) => c.id === card)) glides.set(card, glide);
  const waiting = live && !room.paused && dealing.queued !== null && mine?.waste.at(-1)?.id === dealing.queued && mine.holding !== dealing.queued;
  const next = waiting && !onItsWay(glides, mine) && !inFlight(game, mine, now);
  return { dealing: { glides, seen: at, speed, looking: sync.synced, queued: waiting && !next ? dealing.queued : null }, room, now, wait: speed > 0 && due < Infinity ? due / speed : null, next };
}

/** A Nertz call is on the table that this window has not yet said it heard (it has not sent `heard`, or not been answered). */
export const hearsCall = (room: RoomView | null): boolean => !!room?.game && room.seat !== null && yetToHear(room.game).includes(room.seat);

/** What a socket says first: sit down at the table we know (`back`: we were at it, and this is another line to it), or ask the server to open one. */
export function hello(room: string | null, name: string, token: string, back = false): ClientMsg {
  return room ? { t: 'join', room, name, token, ...(back && { back }) } : { t: 'create', name, token };
}

// ---------------------------------------------------------------- store

/**
 * `rejoining`: connecting, to sit back down at the table it was at, after a reload (`resume`), until it is seated or
 * gives up. `reconnecting`: the line is down (`NetState.down`), and the window is trying to get back.
 */
export type Status = 'idle' | 'connecting' | 'rejoining' | 'online' | 'reconnecting';

/**
 * The session's line is down: `since` when (`Date.now()`, as it first went: however many reconnects have failed
 * since), and `why`: the server stopped to be put up anew, and said so as it closed the line (`CLOSE_UPDATE`); or it
 * is lost (the network, a server that is not there, a table not yet reached at all); or this window hung up, to open it
 * anew (`redial`), and has not failed to.
 */
export interface Down {
  since: number;
  why: 'update' | 'lost' | 'anew';
}

/**
 * How long a line the server closed for an update is taken to be down for that: a deploy's machine swap takes about
 * 20s (the server stops within `kill_timeout`, 15s, the new one is checked after 5s), so a server not back in 2
 * minutes is not coming back soon (a preview torn down, a deploy that failed).
 */
export const UPDATE_MS = 120_000;

/** Is the line down for an update still (`now`)? Past `UPDATE_MS` it is as good as lost. */
export const updating = (down: Down | null, now = Date.now()): boolean => down?.why === 'update' && now - down.since < UPDATE_MS;

export interface NetState {
  status: Status;
  /** While `reconnecting`, and only then: since when the line is down, and why. */
  down: Down | null;
  /** Predicted room, or null when not in one. */
  room: RoomView | null;
  /** What the round's clock read as `room` was put on screen: whatever is asked of its game is asked by that. */
  now: number;
  /** And how far the draws in it had got here (client/glide.ts). */
  glides: Glides;
  error: string | null;
  /**
   * This window plays offline: its tables are its own (client/local.ts), with bots and nobody else, and nothing is
   * asked of the game server. At no table it is what the settings say (`Prefs.offline`); at one, whether the table is
   * the window's own (opened so), until it is left. Never set: reckoned (`offline`) each time the state is.
   */
  offline: boolean;
}

const TOKEN_KEY = 'nertz.token';
const SEAT_KEY = 'nertz.seat';

/**
 * This window's session: the table it is at, or on its way to, and as whom. `room` is null until the server has told
 * us the code of the table we asked it to open. It ends only in `end`: whichever way the window leaves (`stop`), or as another takes its place (`open`).
 * `local`: the table is this window's own, and so is its line: the settings said offline as the session began. As it
 * began, so it is until it ends.
 * `name`: what it came to the table under: what it goes by there is the table's to say (an account's is its own).
 * `back`: it has been at that table, and only comes back to it: whoever is signed in by now, it keeps its seat.
 * `company`: the bots a table it asks the server to open is opened with (`playOnline`).
 */
let session: { room: string | null; name: string; back: boolean; local: boolean; company?: readonly Bot[] } | null = null;
/** A bot as it sits at one table, to be seated so at another. */
type Bot = Pick<Extract<ClientMsg, { t: 'addBot' }>, 'level' | 'name' | 'backs'>;
/** `NetState.offline` as it is now: the session's way, and with none the settings'. */
const offline = (): boolean => session?.local ?? getPrefs().offline;
const state = store<NetState>({ status: 'idle', down: null, room: null, now: 0, glides: freshDealing.glides, error: null, offline: offline() });
let socket: Line | null = null;
let sync: Sync = freshSync;
let dealing: Dealing = freshDealing;
const unqueue = (): void => void (dealing = { ...dealing, queued: null });
let step: ReturnType<typeof setTimeout> | undefined;
let attempts = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
/** The Nertz call the server still waits for this window to hear (`hear`): when it first showed here, and the timer from then. It goes with the line. */
let call: { at: number; wait?: ReturnType<typeof setTimeout> } | undefined;
/** When this window's socket last heard anything from the server (or was opened): see `SILENT_MS`. */
let heard = 0;
let watch: ReturnType<typeof setInterval> | undefined;
/** How long a window that has just come back (online again, or to the front) gives the server to answer before it reconnects. */
const PROBE_MS = 3_000;
let memoryToken: string | undefined;

/** What the state is next: `reconnecting` comes with its `down`, and any other status leaves none. */
type Next = Partial<Pick<NetState, 'room' | 'now' | 'glides' | 'error'>> & ({ status?: Exclude<Status, 'reconnecting'> } | { status: 'reconnecting'; down: Down });

function set(next: Next = {}): void {
  state.set({ ...state.get(), ...next, ...(next.status && next.status !== 'reconnecting' && { down: null }), offline: offline() });
}

/**
 * Puts the room on screen as it is now, with how far this window has got with each group in flight (`dealOut`). And
 * again when its next card is due, or it lands: the pace is this window's own, whenever the snapshots come. A draw
 * queued behind your group goes once that lies on the waste.
 */
function show(next: Next = {}): void {
  clearTimeout(step);
  const out = dealOut(dealing, sync);
  dealing = out.dealing;
  if (out.wait !== null) step = setTimeout(show, out.wait);
  set({ ...next, room: out.room, now: out.now, glides: dealing.glides });
  if (out.next) send({ k: 'draw' });
}

/**
 * Per-window identity. sessionStorage, not localStorage: two windows of one
 * browser are two players, while a reload keeps its seat.
 */
function token(): string {
  const make = () => randomHex(16);
  try {
    let t = sessionStorage.getItem(TOKEN_KEY);
    if (!t) sessionStorage.setItem(TOKEN_KEY, (t = make()));
    return t;
  } catch {
    return (memoryToken ??= make());
  }
}

/** Somebody sniped somebody (the server says so, to everyone): told to the table (client/Table.tsx). Returns the way to stop listening. */
const snipes = signal<Extract<ServerMsg, { t: 'snipe' }>>();
export const onSnipe = snipes.on;

/** Chat and voice messages go to whoever asked for them (client/social.ts); this store only knows the game. */
const social = signal<SocialServerMsg>();
export const onSocial = social.on;

/**
 * When the server last said anything (`Date.now()`, which a laptop asleep goes by too). A new connection is not a word
 * yet, unlike `heard`: so as the first one comes, `onWord` is told, and this still says how long the page was away.
 */
let word = 0;
export const lastWord = (): number => word;
const words = signal<void>();
export const onWord = words.on;

/** Reports of where another player's held card is go to the table (client/Table.tsx). Returns the way to stop listening. */
const drags = signal<Extract<ServerMsg, { t: 'drag' }>>();
export const onDrag = drags.on;

/** What the bots see, for a window watching them (client/BotSight.tsx). Returns the way to stop listening. */
const botSights = signal<Extract<ServerMsg, { t: 'bots' }>>();
export const onBots = botSights.on;

// A change of deck in the settings is passed on to the table.
let toldDeck: string | null = null;
/** Tells the table my cards' faces and backs, if it has not been told just that already. A back by lot is drawn by the table, once: at its first deal after the lot was chosen. */
function tell(): void {
  const look = lookOf(getPrefs());
  const now = JSON.stringify(look);
  if (now !== toldDeck && post({ t: 'deck', look })) toldDeck = now;
}
watchPrefs(tell);
// Offline or not is the settings' to say while this window is at no table (`NetState.offline`): where they say
// otherwise than the window has it, it goes by them. On its way to a table it has not got to (a server that cannot be
// reached, which is when offline is wanted; or one it was at before a reload) it gives that up for what they say.
// At a table it is what it is until it is left.
watchPrefs(() => {
  if (getPrefs().offline === state.get().offline) return;
  if (state.get().room) return;
  if (session) return stop(null);
  set();
  peek(); // (back online: the server may have been put up anew meanwhile)
});

/** Sends one message if the line is open. Game intents go through `send` instead. */
export function post(msg: ClientMsg): boolean {
  if (!socket?.open) return false;
  socket.send(JSON.stringify(msg));
  return true;
}

/**
 * What survives a reload: from the window's first snapshot of a table until its session ends, sessionStorage says
 * where it sits and as whom, and the address names the table (a link to share: client/address.ts `setRoom`). Kept and
 * cleared here alone.
 * Not for a table of this window's own (`session.local`): it is gone with the page, and nobody else can come to it.
 */
function keep(seat: { room: string; name: string } | null): void {
  try {
    if (seat) sessionStorage.setItem(SEAT_KEY, JSON.stringify(seat));
    else sessionStorage.removeItem(SEAT_KEY);
  } catch {
    // storage unavailable: a reload just lands at home
  }
  setRoom(seat?.room ?? null);
}

/** On page load: if this window was at the table in the address, it sits back down. */
export function resume(): void {
  let seat: { room?: unknown; name?: unknown } | null;
  try {
    seat = JSON.parse(sessionStorage.getItem(SEAT_KEY) ?? 'null') as typeof seat;
  } catch {
    return peek(); // storage unavailable (or not ours): home
  }
  const room = roomInUrl();
  if (room && seat?.room === room && typeof seat.name === 'string') open(room, seat.name, 'rejoining');
  else peek(!room && (!!screenInUrl() || setupInUrl() !== undefined));
}

/** The one way out of a session but another taking its place (`open`): leaving, sent away, refused. Home at once. */
function stop(error: string | null): void {
  end();
  show({ status: 'idle', error });
  renew(); // (the table may be gone because the server was put up anew: then this page is not its build)
}

/** The session is over, its line and all it had of the table with it. What is on screen is left to whoever ends it: `stop` goes home, `open` keeps it until its own table is there. */
function end(): void {
  clearTimeout(retry);
  call = void clearTimeout(call?.wait);
  clearInterval(watch);
  if (!session?.local) keep(null);
  session = null;
  const old = socket;
  socket = null;
  old?.close();
  sync = freshSync;
  dealing = freshDealing;
  timed(null);
  unanswered.set([]);
}

/** The build this page is (shared/build.ts), or null: not built (the dev server's), and never taken for another's. */
const BUILD = (typeof document !== 'undefined' && document.querySelector<HTMLMetaElement>(`meta[name="${BUILD_META}"]`)?.content) || null;
const RENEWED_KEY = 'nertz.renewed';
/** The build the server serves, as it last said (`welcome` to every socket, `peek` at no table); null until it has, or with none to say. */
let serving: string | null = null;
/** How many things (a feedback report being written or sent) are keeping the page from being loaded again. */
let holds = 0;
/** Keeps the page from being loaded for a new build until the returned release is called; which then loads it, if by then it is not the server's build. */
export function holdReload(): () => void {
  holds++;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    holds--;
    if (!session?.local) renew(); // (as at a first snapshot: a table of this window's own would be gone with the page)
  };
}
/**
 * A page that is not the server's build draws and plays by another's rules, and says what the server may no longer
 * take: a window left open over a deploy, a phone asleep through one, or a page the service worker gave its kept copy
 * of while the server was down (public/sw.js). So it is loaded again: at no table as soon as the server has said
 * (`peek`, or the session ending: `stop`), and at a table with the first snapshot of a connection, when the seat is
 * kept for the reload to sit back down at (`resume`). Once for each build of the server's, which sessionStorage says: a
 * page that comes back the same is not loaded over and over. Whether it is being loaded again. Not while something is
 * being written that the page would lose (`holdReload`): it is loaded when that is let go.
 */
function renew(): boolean {
  if (!BUILD || !serving || serving === BUILD || holds) return false;
  try {
    if (sessionStorage.getItem(RENEWED_KEY) === serving) return false;
    sessionStorage.setItem(RENEWED_KEY, serving);
  } catch {
    return false; // (storage unavailable: nowhere to say it was done once)
  }
  location.reload();
  return true;
}
/**
 * A window at no table holds no socket: it asks the server which build it serves, on its way in and whenever it is back in front or on the network. (Offline it asks nothing.)
 * `screen`: the page was loaded with a screen in the address (`?screen=`) and no table, and where `testing` is on a new table is opened into it at once.
 */
function peek(screen = false): void {
  if (session || typeof document === 'undefined' || !reach().server) return;
  fetch(HEALTHZ_PATH, { cache: 'no-store' })
    .then((res) => res.json() as Promise<Health>)
    .then((health) => {
      serving = health.build;
      if (session) return; // (sat down meanwhile: its line says, and its first snapshot renews)
      if (renew()) return; // (on its way out: no table opened for a page about to go)
      if (screen && health.testing) create('You');
    })
    .catch(() => {}); // no answer: next time
}
/**
 * Gone from in front (another tab, the screen off), the round at a table of this window's own is paused: there is
 * nobody else it is played on for, and the bots would play on. Asked as the window goes, and of every snapshot that
 * comes while it is gone: a round not yet live then (its cards being dealt, "1, 2, 3") is paused as soon as it is.
 */
function rest(): void {
  const room = state.get().room;
  if (!session?.local || typeof document === 'undefined' || document.visibilityState !== 'hidden') return;
  if (room?.game && isLive(room.game) && (!room.paused || room.paused.resuming)) pause(true); // (counting back in from a pause, too)
}
// Back in front: at a table, is the line still up (`probe`)? At none, is this page still the server's build (`peek`)?
if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') (probe(), peek());
    else rest();
  });

/**
 * For `GRAB_MS` after a Nertz call first shows here a card can still be taken up; then the table is told it was heard,
 * for the round waits for that. A play with such a card says so too, but not if the server had put the card back before
 * it: so the call is on until the server has it as heard, and a play refused does not start the time again.
 */
function hear(): void {
  clearTimeout(call?.wait);
  if (!hearsCall(sync.server)) return void (call = undefined);
  call ??= { at: performance.now() };
  const left = call.at + GRAB_MS - performance.now();
  if (left > 0) call.wait = setTimeout(hear, left);
  else if (hearsCall(state.get().room)) send({ k: 'heard' });
}

/**
 * Who the server has this window's line signed in as (an account's id, null for nobody), as it said: what its cookie said
 * as it opened, until that is signed out. Undefined until it has said, and for a table of this window's own.
 */
let lineAs: string | null | undefined;
export const signedOnLine = (): string | null | undefined => lineAs;
const told = signal<string | null | undefined>();
/** Calls `l` as the server says who the line is signed in as. Returns the way to stop. */
export const onSignedOnLine = told.on;

/**
 * Opens the line anew, at once, at the same table and in the same seat: who it is signed in as is its cookie's to say as
 * it opens, and that says someone else by now (client/account.ts). As for any line that is lost, but that nobody lost it
 * (`Down`), and it is known to have its way back. Whether it was: not for a table still being opened, which the new line would open again.
 */
export function redial(): boolean {
  if (!session?.room || session.local || !socket) return false;
  dropped(state.get().down?.why ?? 'anew');
  clearTimeout(retry);
  attempts = 0;
  connect();
  return true;
}

/** What each message from the server does, by its type: one that is in `ServerMsg` and not here does not compile. */
const receive: { [T in ServerMsg['t']]: (msg: Extract<ServerMsg, { t: T }>) => void } = {
  state: (msg) => {
    attempts = 0;
    const first = !sync.synced; // (of this connection)
    if (session && !sync.server) {
      const opened = session.room === null; // (a table this window opened, not one it came to or sat back down at)
      [session.room, session.back] = [msg.room.code, true]; // a reconnect rejoins this table instead of opening another
      if (!session.local) keep({ room: session.room, name: session.name });
      // A table just opened, with a screen in the address to open it into (`?screen=`): asked for at once.
      const asked = opened && testing(msg.room) ? screenInUrl() : undefined;
      if (asked) post({ t: 'screen', ...asked });
      // Or a set-up code to lay it out by (`?setup=`).
      const code = opened && testing(msg.room) ? setupInUrl() : undefined;
      if (code !== undefined) askSetup(code, post);
    }
    sync = onSnapshot(sync, msg);
    show({ status: 'online', error: null });
    hear();
    rest();
    if (first && !session?.local) renew(); // (a table of this window's own would be gone with the page)
  },
  welcome: (msg) => {
    serving = msg.build;
    lineAs = msg.as;
    told.tell(msg.as);
  },
  error: (msg) => set({ error: msg.message }),
  snipe: snipes.tell,
  drag: drags.tell,
  bots: botSights.tell,
  chat: social.tell,
  social: social.tell,
  signal: social.tell,
  outOfVoice: social.tell,
  followed: social.tell,
  pong: (msg) => {
    if (msg.at !== undefined) heardBack(msg.at);
  },
};

function connect(): void {
  if (!session) return;
  const line: Line = (session.local ? local : wire)({
    open: () => {
      if (socket !== line || !session) return;
      post(hello(session.room, session.name, token(), session.back));
      if (!session.room) for (const bot of session.company ?? []) post({ t: 'addBot', ...bot });
      toldDeck = null;
      tell(); // my cards' faces and backs, for everyone at the table
      if (getPrefs().ping) ping(); // (and the time to the server, at once rather than at the next look)
    },
    message: (text) => {
      if (socket !== line) return;
      words.tell();
      heard = word = Date.now();
      let msg: ServerMsg;
      try {
        msg = fromWire(text);
      } catch {
        return;
      }
      if (Object.hasOwn(receive, msg.t)) (receive[msg.t] as (msg: ServerMsg) => void)(msg);
    },
    close: (code, reason) => {
      if (socket !== line) return;
      if (code === CLOSE_OVER) return stop(reason);
      dropped(code === CLOSE_UPDATE ? 'update' : 'lost');
    },
  });
  socket = line;
  lineAs = undefined;
  heard = Date.now();
  sync = { ...sync, ...freshLink }; // (the table and its clock are the session's: they stay)
  dealing = { ...dealing, looking: false };
}

/**
 * The line is down: the socket said it closed, or it has gone silent (`SILENT_MS`), which is all a window is told of a
 * line that died while it was off the network. Either way the socket is done with, and the window reconnects; its seat
 * is waiting for it. The one place the state is `reconnecting`, and `down` said: since the first drop (each failed
 * reconnect drops here again), and for an update once the server has said so.
 */
function dropped(why: Down['why'] = 'lost'): void {
  const old = socket;
  socket = null;
  old?.close();
  const was = state.get().down;
  if (state.get().status === 'online') known.drops++; // (a failed reconnect drops here again: it is the same outage)
  // Unacknowledged intents died with the connection: show the plain snapshot until we are back, its groups in flight
  // as far as this window's clock has them now (one that is down here stays down), and no further until the next try.
  sync = { ...sync, pending: [] };
  unqueue();
  timed(null);
  unanswered.set([]);
  call = void clearTimeout(call?.wait);
  // (Not yet at its table, a session is not at one it replaced either: that goes with the line.)
  show({ status: 'reconnecting', down: { since: was?.since ?? Date.now(), why: was?.why === 'update' ? 'update' : why }, error: null });
  clearTimeout(step);
  clearTimeout(retry);
  retry = setTimeout(() => connect(), Math.min(5000, 250 * 2 ** attempts++));
}

/**
 * Play offline (actions.ts, which says when it is open: at no table). The settings say Offline, which also gives up
 * a table the window was on its way to (the `watchPrefs` above).
 */
export const playOffline = (): void => setPrefs({ offline: true });

/** Can the table `room` be left for one like it on the server (`playOnline`)? One of this window's own, before its first deal: a game begun offline stays offline. */
export const returnable = (room: RoomView | null, r: Reach = reach()): boolean => !r.others && room?.phase === 'lobby';

/**
 * Play online. At no table: the settings say so. In the lobby of a table of this window's own (`returnable`): that
 * table is left, the settings say Online, and the server is asked for a new one under the same name, with the same
 * bots (how quick, what called, their backs). The one way from offline to online at a table; there is none once it
 * has dealt.
 */
export function playOnline(): void {
  const room = state.get().room;
  if (!room) return setPrefs({ offline: false });
  if (!session || !returnable(room)) return;
  const company = room.players.flatMap((p) => (p.bot && hasSeat(p) ? [{ level: p.bot, name: p.name, backs: p.look.backs }] : []));
  const { name } = session;
  setPrefs({ offline: false });
  open(null, name, 'connecting', false, company);
}

/**
 * Every `PING_MS` while there is a session: a line silent for `SILENT_MS` is dropped. Anything the server sends says the
 * line is up, so only one that has been quiet since the last look is asked to answer: during play it never is.
 */
function check(): void {
  if (!session || !socket) return; // (no socket: a reconnect is on its way)
  if (session.local) return; // (a table of this window's own has no line to die: quiet for however long, a window frozen in the background, it is there)
  const quiet = Date.now() - heard;
  if (quiet > SILENT_MS) return dropped();
  if (quiet >= PING_MS || getPrefs().ping) ping();
}

/**
 * The window is back on the network, or back in front: its socket may have died meanwhile without a word. An open one
 * has `PROBE_MS` to answer a ping; with none, a reconnect waiting out its backoff goes now.
 */
function probe(): void {
  if (!session || session.local) return;
  if (!socket) {
    clearTimeout(retry);
    attempts = 0;
    return connect();
  }
  if (!socket.open) return; // (still connecting: `check` sees to it)
  const ws = socket;
  const asked = Date.now();
  ping();
  setTimeout(() => socket === ws && heard < asked && dropped(), PROBE_MS);
}
if (typeof window !== 'undefined') window.addEventListener('online', () => (relink(), probe(), peek()));

/**
 * `local`: at a table of this window's own. Only a table it opens can be: one that is there already (come to by its code,
 * or sat back down at after a reload) is the server's. A session it replaces at a table (`playOnline`) leaves that table on
 * screen as it was until the new one's first snapshot takes its place, or the line is lost on the way (`dropped`): never
 * the home page in between.
 */
function open(room: string | null, name: string, status: 'connecting' | 'rejoining' = 'connecting', local = false, company?: readonly Bot[]): void {
  if (session) end();
  session = { room, name, back: status === 'rejoining', local, ...(company && { company }) };
  attempts = 0;
  if (!state.get().room) set({ status, error: null });
  connect();
  watch = setInterval(check, PING_MS);
}

/** Opens a new table. The server picks its code; it arrives as `room.code` in the first snapshot. */
/** Offline (the settings say), the table is this window's own, and is there at once. */
export const create = (name: string): void => open(null, name, 'connecting', getPrefs().offline);

/** Sits down at an existing table. A code nobody opened is refused: the server closes with CLOSE_OVER and the reason. */
export const join = (room: string, name: string): void => open(room, name);

export function leave(): void {
  post({ t: 'leave' });
  stop(null);
}

export const start = (): void => void post({ t: 'start' });

/** The dealer's Start, once the cards are dealt: "1, 2, 3, Nertz!". The server ignores it from anyone else, or at any other time. */
export const go = (): void => void post({ t: 'go' });

/** Once the cards are dealt: say you are ready for Start (or not after all). */
export const ready = (on: boolean): void => void post({ t: 'ready', on });

/** Ask for a seat (on), or give up your seat or your place in the queue and just watch (off): yourself, or as whoever deals the person `id`. */
export function sit(on: boolean, id?: number): void {
  if (!on && id === undefined) unqueue();
  post({ t: 'sit', on, ...(id === undefined ? {} : { id }) });
}

export const pause = (on: boolean): void => void post({ t: 'pause', on });

export const addBot = (level: BotLevel): void => void post({ t: 'addBot', level });
export const nameBot = (seat: number, name: string): void => void post({ t: 'botName', seat, name });
export const kick = (id: number): void => void post({ t: 'kick', id });
/** Whoever deals: the table is the person `id`'s from now on. */
export const passHost = (id: number): void => void post({ t: 'host', id });
export const removeBot = (seat: number): void => void post({ t: 'removeBot', seat });
/** Whoever deals, at any point of a round: the round dealt over, unscored, to everyone who is here now. */
export const redeal = (): void => void post({ t: 'redeal' });
/** Whoever deals, between rounds: everyone back to nothing, and the table back in its lobby. */
export const resetTable = (): void => void post({ t: 'reset' });
/** Whoever deals: the back a bot plays with. */
export const botBack = (seat: number, backs: Backs): void => void post({ t: 'botBack', seat, backs });

/** Host only, between rounds: one seat more or fewer. A step, not a number, so that taps quicker than the snapshots each count. */
export const setSeats = (step: 1 | -1): void => void post({ t: 'seats', step });

/** Whoever deals, at any time: the table off the home page's list (on), or back on it (off). */
export const setUnlisted = (on: boolean): void => void post({ t: 'unlisted', on });

/** Your hand as it is on screen. */
const mine = (room: RoomView | null): PlayerState | undefined => room?.game?.players.find((p) => p.seat === room.seat);

/** Is `intent` yours to play in `room`, the round's clock reading `now`? The rules say, and nothing else: not how far this window has got with showing it. */
export function allowed(room: RoomView | null, now: number, intent: Intent): boolean {
  const me = mine(room);
  return !!room?.game && !!me && room.phase === 'playing' && applyIntent(room.game, me.seat, intent, now).ok;
}

/**
 * Would `send` play this intent right now? Not if it is not yours to play in
 * the state we are looking at (`allowed`), or if this connection has not had
 * its first snapshot yet (just reconnected: what is on screen is the table as
 * it was before the drop, and there is nothing to predict over).
 */
export const playable = (intent: Intent): boolean => !!socket?.open && sync.synced && allowed(state.get().room, roundNow(sync), intent);

/**
 * Plays an intent: applied locally at once, sent to the server, reconciled
 * when its ack comes back. Returns false (and sends nothing) if it is not
 * `playable`.
 */
export function send(taken: Intent): boolean {
  const intent = asSent(state.get().room, taken);
  if (!playable(intent)) return false;
  sync = onSend(sync, intent);
  post({ t: 'intent', seq: sync.seq, intent });
  show();
  return true;
}

/**
 * A press on the stock: the next draw, or the waste turned over. It goes at once if the rules have it so and your last
 * group lies on the waste here. With that on its way here, or down here and not yet by the rules (the server had the
 * draw later than this window did), the press is kept, and goes once both are so (`Dealing.queued`): one, however often you press.
 * None is kept that the rules refuse before the group's last card is off the stock (a double-click is one draw); nor
 * with the last of the stock drawn: there are no next cards to ask for, and the waste turned over would take the group
 * away as it turns up.
 */
export function pressStock(): void {
  const { room, glides } = state.get();
  const me = mine(room);
  const glide = onItsWay(glides, me);
  if (!glide && send({ k: 'draw' })) return;
  if (!socket?.open || !sync.synced || !me?.draw || mustClear(room!.game!, me.seat)) return;
  const late = !glide || glide.at === 'gliding' || glide.at === me.draw.n || playable({ k: 'draw' });
  if (late && me.stock.length > 0) dealing = { ...dealing, queued: me.waste.at(-1)!.id };
}

export const subscribe = state.subscribe;

/** The store as it is right now (what `useNet` renders). */
export const current = state.get;

export const useNet = state.use;
/**
 * What this window can reach, which is what there is to show for it. The two things offline is the lack of:
 * `others`: anyone else can come to its table (so the table has a code and a link, can be come to by one, is listed or
 * private, has seats to count and to stand up from, chat, voice, a host, and a line whose time is worth showing);
 * `server`: the game server can be asked (who is signed in, their page and record, feedback, whether the page is new).
 * Derived from the store's state and nothing else: whoever shows or asks something goes by this, never by the setting.
 */
export interface Reach {
  others: boolean;
  server: boolean;
}
const ONLINE: Reach = { others: true, server: true };
const OFFLINE: Reach = { others: false, server: false };
export const reachOf = (net: Pick<NetState, 'offline'>): Reach => (net.offline ? OFFLINE : ONLINE);
export const reach = (): Reach => reachOf(state.get());
export const useReach = (): Reach => reachOf(useNet());

// ---------------------------------------------------------------- the network

/**
 * Could this window come to the game server, were it to ask? Not without a network, which the browser says
 * (`navigator.onLine`, kept in step by its `online` and `offline` events; no browser, or one that does not say, has
 * one). That is all a window playing offline knows of it: it asks nothing of the server. The one rule it makes: Play
 * online (actions.ts) is not open without. A window that plays online is not asked this: its line says (`Status`), and
 * what it is offered is Play offline, which is always open.
 */
const network = (): boolean => typeof navigator === 'undefined' || navigator.onLine !== false;
const linked = store(network());
const relink = (): void => linked.set(network());
if (typeof window !== 'undefined') window.addEventListener('offline', relink); // (and `online`, with what else it does: above)
export const connected = linked.get;
export const useConnected = linked.use;

// ---------------------------------------------------------------- round trip

/**
 * The time the last ping took to the server and back, in ms; null when there is no line (or no answer yet). Every ping
 * carries this window's clock as it went (`at`), and the pong hands it back: a pong times its own ping, whichever that
 * was. Pings go every `PING_MS` while the time is shown (`Prefs.ping`), and otherwise only to a quiet line.
 */
const rtt = store<number | null>(null);
const timed = (ms: number | null): void => rtt.set(ms);

/** When (by `performance.now`) each ping still unanswered went out, oldest first: pongs come back in the order their pings went. Forgotten with the line. */
const unanswered = store<readonly number[]>([]);

/**
 * What the time shown should say: the last reading, unless a ping has been out longer than that, in which case it is "at
 * least this long" (`late`). Null with no reading yet.
 */
export function rttShown(last: number | null, waitingSince: number | null, now: number): { ms: number; late: boolean } | null {
  if (last === null) return null;
  const waited = waitingSince === null ? 0 : now - waitingSince;
  return waited > last ? { ms: waited, late: true } : { ms: last, late: false };
}

/**
 * The line as this window has known it, for a report (client/Feedback.tsx): each ping answered in the last minute (when
 * it came back, by `performance.now`, and what it took), and how many times the line has gone down since the page was
 * loaded. Unlike the time shown, neither is forgotten when the line drops.
 */
const known = { pings: [] as { at: number; ms: number }[], drops: 0 };
const MINUTE_MS = 60_000;

/** A ping, if there is a line to the server: a table of this window's own has none to time, though it answers. */
function ping(): void {
  if (!session || session.local) return;
  const at = performance.now();
  if (post({ t: 'ping', at })) unanswered.set([...unanswered.get(), at]);
}

/** A pong came back with the `at` of its ping. */
function heardBack(at: number): void {
  const now = performance.now();
  const ms = now - at;
  if (ms < 0) return;
  unanswered.set(unanswered.get().filter((t) => t > at));
  timed(ms);
  known.pings = [...known.pings.filter((p) => now - p.at < MINUTE_MS), { at: now, ms }];
}

/** One ping now, if there is a line to the server: a report sent soon after has the time it takes, whether or not the time is shown. */
export const pingNow = ping;

/** The line, as a report says it (`now` by `performance.now`). */
export function lineNow(now = performance.now()): Pick<FeedbackSetup, 'ping' | 'pings' | 'reconnects'> {
  const ms = known.pings.filter((p) => now - p.at < MINUTE_MS).map((p) => p.ms);
  const last = rtt.get();
  const pings = ms.length ? { min: Math.round(Math.min(...ms)), avg: Math.round(ms.reduce((a, b) => a + b) / ms.length), max: Math.round(Math.max(...ms)), n: ms.length } : undefined;
  return { ...(last !== null && { ping: Math.round(last) }), ...(pings && { pings }), reconnects: known.drops };
}

// Turned on: a reading at once, not at the next look.
let pingShown = getPrefs().ping;
watchPrefs(() => {
  const now = getPrefs().ping;
  if (now && !pingShown) ping();
  pingShown = now;
});

/** The round trip as it is right now (what `useRtt` renders). */
export const rttNow = rtt.get;
export const useRtt = rtt.use;
/** When the oldest ping still unanswered went out (`performance.now`), or null (what the time shown counts up from). */
export const unansweredNow = (): number | null => unanswered.get()[0] ?? null;
export const useUnanswered = (): number | null => unanswered.use()[0] ?? null;
