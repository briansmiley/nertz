// A round as it was played, to play back: the cards as play opened, and everything done to them since, in order, as
// it came (server/room.ts writes it; server/rounds.ts keeps it). Nothing in it is a measure of anyone's play: every
// measure is taken afterwards, of the round played back (`replay`; lab/notice.ts, lab/noticesim.ts).
//
// The rule of playing one back: what the engine alone decides, from the cards and the round's clock, is worked out
// again (a move made, a draw down, the stocks turned over, the round's end). What the room decided from anything else
// (who was here, what a window said it saw, the time of day) is never judged again: its verdict is read off the log
// (an intent refused, with why; who a call had yet to reach; `settled`, with who had a say; `judged`, a snipe or none).
import { applyIntent, expireGrace, isHidden, landed, NERTZ_SIZE, pileOf, refused, resolveEndVote, resolveJam, resolveStuck, scoreRound, SUITS, type Result, type Source } from '../shared/engine';
import { isId, isIndex, isObj, MAX_PLAYERS, MAX_SLOTS, MIN_PLAYERS, parseIntent, SLOTS_PER_PLAYER, WORK_PILES } from '../shared/protocol';
import { faceDown } from '../shared/settings';
import type { BotLevel, Card, GameState, Intent, PlayerState, RoundEnd, RoundScore, WorkPile } from '../shared/types';

/**
 * What the room does to a round after anything that can end it or turn its stocks over (server/room.ts `settle`), told
 * only when it did something: asked whether the table is jammed (`jam`: it had been quiet a while), then whether
 * everyone `here` is stuck, of the hands still `played`, then whether all the `people` with a say voted to end it.
 */
export interface Settled {
  k: 'settled';
  jam: boolean;
  played: number[];
  here: number[];
  people: number[];
}

/**
 * What is in a log beside the intents. Of the server's own doing: `settled`; `expired`, the grace after a call ran
 * out; `unheard`, the call's wait to be heard did (the `heard` after it are the server's word, not the windows');
 * `paused` (by the seat it is told of; by nobody, the server stopping) and `resumed`. Of who is at their cards: `up`
 * from them (for good: stood up, left, sent away; or `standing` for now) and `back`; `away`, their window gone (a
 * `release` and `heard` after any of these are the server's, for them), and `here` again.
 * `tried`: what a window said of the card in its hand (`held`) as it put it back, as it came (`seen`: the middle's tops
 * as it took the card up); of any other card, nothing.
 * `judged`: the server's verdict on whether the card in that seat's hand (`held`: the hand of the one sniped, if anyone
 * was) was sniped, of a `tried` or of a move refused on arrival at the pile `at`: `took`, the tops as the server had
 * them from before the card was taken up, and `snipe`, by whom (`by`) and with which card of theirs, already on the
 * pile (`sniperCard`), or none. (Both cards were called `card` in a log kept before this: `stepNow`.) `lag`: a round trip to that seat's window and back, ms, as the
 * server timed it (server/index.ts): every `t` is when a thing reached the server, about half of this after it was done.
 */
export type Step =
  | Settled
  | { k: 'expired' | 'unheard' | 'paused' | 'resumed' | 'back' | 'away' | 'here' }
  | { k: 'up'; how: 'stood' | 'left' | 'kicked' | 'standing' }
  | { k: 'tried'; held: string; seen: (string | null)[] }
  | { k: 'judged'; held: string; took: (string | null)[]; at?: number; snipe: { by: number; sniperCard: string } | null }
  | { k: 'lag'; ms: number };

/**
 * One thing that happened: when, on the round's clock (ms played: it stands still through a pause); the seat whose it
 * is (none: the table's); what (an intent exactly as the engine was given it, or a `Step`); for an intent that was
 * refused, why (none, or null, it was taken); and for a move, taken or refused, where its card was as it was made
 * (`from`, in the shape `to` has: the seat's nertz pile, its waste, or work pile `i`; null for a card not in any of
 * them). The engine is never given `from`, and playing back never reads it: a log from before it has none.
 */
export type Entry = [t: number, seat: number | null, did: Intent | Step, refused?: string | null, from?: Source | null];

/** The entry of `seat` giving `intent` to the round as it lay (`state`) at `t`, which the engine answered `result`. */
export function intentEntry(state: GameState, t: number, seat: number, intent: Intent, result: Result): Entry {
  const why = result.ok ? null : result.reason;
  if (intent.k === 'move') return [t, seat, intent, why, pileOf(state, seat, intent.cardId)];
  return why === null ? [t, seat, intent] : [t, seat, intent, why];
}

export interface RoundLog {
  /** The build of the server that played it (the image a deploy made of one commit); null where none is said. */
  engine: string | null;
  /** How many hands were dealt. */
  size: number;
  /** Whose each hand was as the round ended: a person signed in (`account`), a bot (`bot`), or a guest (neither). */
  /** (A log kept in December 2026 may have `llm` on a bot's seat as well: it was played by a language model then, and that says which and how its asking went. Nothing reads it.) */
  seats: { seat: number; account: string | null; bot: BotLevel | null }[];
  /** Every card as play opened (the word NERTZ!), the clock at 0. */
  dealt: GameState;
  events: Entry[];
}

/** `state`, a draw whose time had come down, after the room has settled it as `how` says. */
export function settled(state: GameState, how: Settled): GameState {
  return resolveEndVote(resolveStuck(how.jam ? resolveJam(state, how.played) : state, how.here, how.played), how.people);
}

const isIntent = (did: Intent | Step): did is Intent => ['move', 'draw', 'stuck', 'end', 'nertz', 'heard', 'clear', 'hold', 'release'].includes(did.k);

/**
 * The round played back, a step at a time: the cards as play opened, then as they lay after each entry of the log, one
 * for one, with its time. None is kept here once it is handed over: a long log played back for its end alone is never
 * all its states at once. Throws if an intent the log says was taken is not: the log is not this engine's. (But for
 * where a pile may be started, which is how the table was laid out when it was played, and is taken on the log's word:
 * `applyIntent`.)
 */
export function* playing(log: Pick<RoundLog, 'dealt' | 'events'>): Generator<{ t: number; state: GameState }, void, undefined> {
  let state = log.dealt;
  yield { t: 0, state };
  for (const [i, [t, seat, did, why]] of log.events.entries()) {
    if (did.k === 'settled') state = settled(landed(state, t), did);
    else if (did.k === 'expired') state = expireGrace(state);
    else if (isIntent(did) && seat !== null) {
      // (A refused drop still empties the hand, and a group whose time has come is down either way: as the room has it.)
      if (typeof why === 'string') state = refused(landed(state, t), seat, did);
      else {
        // (Taken then: where its pile may lie is not judged again, see `applyIntent`.)
        const result = applyIntent(state, seat, did, t, true);
        if (!result.ok) throw new Error(`entry ${i} (${did.k}, seat ${seat}, ${t} ms) was taken when played and is refused played back: ${result.reason}`);
        state = result.state;
      }
    }
    yield { t, state };
  }
}

/** The round played back (`playing`), every step of it at once: for whoever looks at each (lab/notice.ts). */
export const replay = (log: Pick<RoundLog, 'dealt' | 'events'>): { t: number; state: GameState }[] => [...playing(log)];

/**
 * The cards as play opened, of what a browser says they were: a clean copy, with nothing in it but what a deal is made
 * of, or null for anything a table could not have had as the word NERTZ! was said. Two hands to MAX_PLAYERS, in seat
 * order; each its own 52 cards, every one once, lying where a table of so many is dealt them (the engine's `deal`,
 * `withHands`); nothing played, drawn, held or said; an empty middle. (`roomy`: as it says, or not, for a round from
 * before a round started so.) What is played back from it is then no bigger than a round, whatever was sent.
 */
function dealtOf(v: unknown): GameState | null {
  if (!isObj(v) || !isObj(v.status) || v.status.at !== 'play' || !Array.isArray(v.players) || v.players.length < MIN_PLAYERS || v.players.length > MAX_PLAYERS) return null;
  const n = v.players.length;
  if (v.reshuffles !== 0 || (v.roomy !== undefined && typeof v.roomy !== 'boolean') || !Array.isArray(v.tray) || v.tray.length || !Array.isArray(v.slots) || v.slots.length !== SLOTS_PER_PLAYER * n || v.slots.some((s) => s !== null)) return null;
  const ids = new Set<string>();
  const players: PlayerState[] = [];
  for (const p of v.players as unknown[]) {
    if (!isObj(p) || !isIndex(p.seat, MAX_PLAYERS) || p.seat <= (players.at(-1)?.seat ?? -1) || p.draw !== null || p.stuck !== false || p.holding !== null) return null;
    const { seat } = p;
    const faces = new Set<string>();
    /** `pile` as so many cards of this hand's deck, none of them met before. */
    const cards = (pile: unknown, size: number): Card[] | null => {
      if (!Array.isArray(pile) || pile.length !== size) return null;
      const clean: Card[] = [];
      for (const c of pile as unknown[]) {
        if (!isObj(c) || !isId(c.id) || c.owner !== seat || !isIndex(c.rank, RANKS.length) || c.rank === 0) return null;
        const suit = SUITS.find((s) => s === c.suit);
        if (!suit || ids.has(c.id) || faces.has(`${c.rank}${suit}`)) return null;
        ids.add(c.id);
        faces.add(`${c.rank}${suit}`);
        clean.push({ id: c.id, owner: seat, suit, rank: c.rank });
      }
      return clean;
    };
    const nertz = cards(p.nertz, NERTZ_SIZE);
    if (!nertz || !Array.isArray(p.work) || p.work.length !== WORK_PILES || !Array.isArray(p.waste) || p.waste.length) return null;
    const work: WorkPile[] = [];
    for (const [i, down] of faceDown(n).entries()) {
      const w: unknown = p.work[i];
      const lying = isObj(w) && w.down === down ? cards(w.cards, down + 1) : null;
      if (!lying) return null;
      work.push({ cards: lying, down });
    }
    const stock = cards(p.stock, SUITS.length * (RANKS.length - 1) - faces.size);
    if (!stock) return null;
    players.push({ seat, nertz, work, stock, waste: [], draw: null, stuck: false, holding: null });
  }
  return { players, status: { at: 'play' }, slots: v.slots.map(() => null), tray: [], reshuffles: 0, roomy: v.roomy === true };
}

const seatsOf = (v: unknown): number[] | null => (Array.isArray(v) && v.length <= MAX_PLAYERS && v.every((s) => isIndex(s, MAX_PLAYERS)) ? (v as number[]) : null);
const topsOf = (v: unknown): (string | null)[] | null => (Array.isArray(v) && v.length <= MAX_SLOTS && v.every((c) => c === null || isId(c)) ? (v as (string | null)[]) : null);

/** A clean copy of a step the room writes (in the words of now: `stepNow`), with nothing in it but what that step is made of; null for anything else. */
function stepOf(v: unknown): Step | null {
  if (!isObj(v)) return null;
  switch (v.k) {
    case 'settled': {
      const [played, here, people] = [seatsOf(v.played), seatsOf(v.here), seatsOf(v.people)];
      return typeof v.jam === 'boolean' && played && here && people ? { k: 'settled', jam: v.jam, played, here, people } : null;
    }
    case 'expired':
    case 'unheard':
    case 'paused':
    case 'resumed':
    case 'back':
    case 'away':
    case 'here':
      return { k: v.k };
    case 'up': {
      const how = (['stood', 'left', 'kicked', 'standing'] as const).find((h) => h === v.how);
      return how ? { k: 'up', how } : null;
    }
    case 'tried': {
      const seen = topsOf(v.seen);
      return isId(v.held) && seen ? { k: 'tried', held: v.held, seen } : null;
    }
    case 'judged': {
      const took = topsOf(v.took);
      const snipe = v.snipe === null ? null : isObj(v.snipe) && isIndex(v.snipe.by, MAX_PLAYERS) && isId(v.snipe.sniperCard) ? { by: v.snipe.by, sniperCard: v.snipe.sniperCard } : undefined;
      if (!isId(v.held) || !took || snipe === undefined || (v.at !== undefined && !isIndex(v.at, MAX_SLOTS))) return null;
      return { k: 'judged', held: v.held, took, ...(v.at === undefined ? {} : { at: v.at }), snipe };
    }
    case 'lag':
      return typeof v.ms === 'number' && Number.isFinite(v.ms) && v.ms >= 0 ? { k: 'lag', ms: v.ms } : null;
    default:
      return null;
  }
}

/** The longest a refusal is told in (the engine's own are a few words, the longest some 60 characters). */
const MOST_WHY = 80;

/** A clean copy of one entry of a log, as the room writes one (`intentEntry`, or a step of a seat or of the table) or wrote one before moves said `from`: null for anything else, or of a seat not in `seats`. */
function entryOf(v: unknown, seats: ReadonlySet<number>): Entry | null {
  if (!Array.isArray(v) || v.length < 3 || v.length > 5) return null;
  const [t, seat, did, why, from] = v as unknown[];
  if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || (seat !== null && !seats.has(seat as number))) return null;
  const whose = seat as number | null;
  const intent = parseIntent(did);
  if (!intent) {
    const step = isObj(did) ? stepOf(stepNow(did as unknown as Step)) : null;
    return step && [t, whose, step];
  }
  if (why !== undefined && why !== null && (typeof why !== 'string' || why.length > MOST_WHY)) return null;
  if (intent.k !== 'move' || from === undefined) return from === undefined ? (typeof why === 'string' ? [t, whose, intent, why] : [t, whose, intent]) : null;
  const source: Source | null | undefined = from === null ? null : !isObj(from) ? undefined : from.k === 'nertz' || from.k === 'waste' ? { k: from.k } : from.k === 'work' && isIndex(from.i, WORK_PILES) ? { k: 'work', i: from.i } : undefined;
  return source === undefined ? null : [t, whose, intent, why ?? null, source];
}

/**
 * A log as a browser sends one (a round played offline, server/stats.ts), as a log: a clean copy of the cards as play
 * opened (`dealtOf`) and of each entry (`entryOf`), with nothing in it but what a log is made of. Null for anything
 * that is not one, or that comes to more than `bytes` counted as the room counts its own (server/room.ts `logged`): a
 * room drops a log past that, so no round played has one.
 */
export function logOf(dealt: unknown, events: unknown, bytes: number): Pick<RoundLog, 'dealt' | 'events'> | null {
  const opened = dealtOf(dealt);
  if (!opened || !Array.isArray(events)) return null;
  const seats = new Set(opened.players.map((p) => p.seat));
  const clean: Entry[] = [];
  let size = 0;
  for (const e of events as unknown[]) {
    const entry = entryOf(e, seats);
    if (!entry || (size += JSON.stringify(entry).length) > bytes) return null;
    clean.push(entry);
  }
  return { dealt: opened, events: clean };
}

const RANKS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

/**
 * Each card of `state` (every card of the round is in it, wherever it lies) by its id, and the name it is kept under
 * once the round is over: whose deck it is, then its rank and suit (`0:7H`, `1:AS`, `2:10D`). The ids are random so that
 * a window cannot read a face-down card off its id in play; a round over has nothing left to hide.
 */
export function faces(state: GameState): Map<string, string> {
  const cards = [...state.players.flatMap((p) => [...p.nertz, ...p.stock, ...p.waste, ...p.work.flatMap((w) => w.cards)]), ...state.slots.flatMap((s) => s?.cards ?? []), ...state.tray.flat()];
  return new Map(cards.flatMap((c): [string, string][] => (isHidden(c) ? [] : [[c.id, `${c.owner}:${RANKS[c.rank]}${c.suit}`]])));
}

/** `v` (as JSON has it: as it is kept) with every card id `names` has, wherever in it, put as that card's name. */
export function renamed<T>(v: T, names: Map<string, string>): T {
  return JSON.parse(JSON.stringify(v), (_, x: unknown) => (typeof x === 'string' ? (names.get(x) ?? x) : x)) as T;
}

/** A step as it is written now, of one written when `tried` and `judged` called the card in hand `card`, and `judged` the sniper's `card` too: any other, as it is. */
function stepNow(did: Intent | Step): Intent | Step {
  const old = did as { k: string; card?: string; seen: (string | null)[]; took: (string | null)[]; at?: number; snipe: { by: number; card?: string; sniperCard?: string } | null };
  if (did.k === 'tried' && old.card !== undefined) return { k: 'tried', held: old.card, seen: old.seen };
  if (did.k !== 'judged') return did;
  const snipe = old.snipe && old.snipe.card !== undefined ? { by: old.snipe.by, sniperCard: old.snipe.card } : did.snipe;
  return old.card === undefined && snipe === did.snipe ? did : { k: 'judged', held: old.card ?? did.held, took: old.took, ...(old.at === undefined ? {} : { at: old.at }), snipe };
}

/** How a round is kept to have ended (server/rounds.ts: its row, and its hands'): what its log, played back, has to come to. */
export interface Ended {
  ending: RoundEnd['by'];
  /** Null where they are not known. */
  reshuffles: number | null;
  /** Each hand that was scored: not every hand dealt (server/room.ts `acted`). */
  hands: Pick<RoundScore, 'seat' | 'played' | 'nertzLeft'>[];
}

/**
 * Whether `state`, a log played back to its end, is the round as it was kept (`ended`). That a log plays back without
 * a refusal does not say it plays back as it was played: under rules changed since, a step can be taken and do
 * something else (a `settled` that ended a jam then, and turns the stocks over now).
 */
function cameTo(state: GameState, ended: Ended): boolean {
  if (state.status.at !== 'over' || state.status.end.by !== ended.ending) return false;
  if (ended.reshuffles !== null && ended.reshuffles !== state.reshuffles) return false;
  const scores = scoreRound(state);
  return ended.hands.every((h) => scores.some((s) => s.seat === h.seat && s.played === h.played && s.nertzLeft === h.nertzLeft));
}

/**
 * A log kept before its cards were named and its moves said where they came from, as it is kept now: each card named
 * (`faces` of its deal) and each `tried` and `judged` in today's words (`stepNow`), neither of which needs it played
 * back; and, played back, each move given its `from` where it has none, with the round's reshuffles as it ended.
 * Only if it plays back to the round that was kept (`ended`: `cameTo`): one this engine refuses, or brings to another
 * end or other scores, would be given a `from` and reshuffles that never were, so it has its moves left as they are
 * and its reshuffles null. One kept so already comes back as it was. `end`: how it ended, played back (null with the
 * reshuffles): the whole of what the round's row keeps only the kind of.
 */
export function asKeptNow(log: Pick<RoundLog, 'dealt' | 'events'>, ended: Ended): KeptNow {
  const going = keepingNow(log, ended);
  for (;;) {
    const step = going.next();
    if (step.done) return step.value;
  }
}

/** How many entries are played back at a go by `asKeptNowSoon`: some milliseconds' worth. */
const SLICE = 200;

/**
 * `asKeptNow`, played back SLICE entries at a time, the game having its turn in between: a long log sent from outside
 * (server/stats.ts) holds no table up while it is played back.
 */
export async function asKeptNowSoon(log: Pick<RoundLog, 'dealt' | 'events'>, ended: Ended): Promise<KeptNow> {
  const going = keepingNow(log, ended);
  for (let n = 1; ; n++) {
    const step = going.next();
    if (step.done) return step.value;
    if (n % SLICE === 0) await new Promise<void>((next) => setImmediate(next));
  }
}

type KeptNow = { dealt: GameState; events: Entry[]; reshuffles: number | null; end: RoundEnd | null; names: Map<string, string> };

/** `asKeptNow`, a step for each entry played back: whoever drives it says when the next is played. */
function* keepingNow(log: Pick<RoundLog, 'dealt' | 'events'>, ended: Ended): Generator<void, KeptNow, undefined> {
  const names = faces(log.dealt);
  const dealt = renamed(log.dealt, names);
  const events = renamed(log.events, names).map((e): Entry => (stepNow(e[2]) === e[2] ? e : (e.with(2, stepNow(e[2])) as Entry)));
  const unplayed = { dealt, events, reshuffles: null, end: null, names };
  // Played back once, and none of it kept but where it has got to: each move given its `from` as it goes by, of the cards as they lay before it.
  const filled: Entry[] = [];
  let state = dealt;
  try {
    for (const step of playing({ dealt, events })) {
      state = step.state;
      const next = events[filled.length];
      if (!next) break; // (played to its end)
      const [t, seat, did, why, from] = next;
      filled.push(did.k === 'move' && seat !== null && from === undefined ? [t, seat, did, why ?? null, pileOf(state, seat, did.cardId)] : next);
      yield;
    }
  } catch {
    return unplayed;
  }
  if (!cameTo(state, ended) || state.status.at !== 'over') return unplayed;
  return { dealt, events: filled, reshuffles: state.reshuffles, end: state.status.end, names };
}
