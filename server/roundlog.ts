// A round as it was played, to play back: the cards as play opened, and everything done to them since, in order, as
// it came (server/room.ts writes it; server/rounds.ts keeps it). Nothing in it is a measure of anyone's play: every
// measure is taken afterwards, of the round played back (`replay`; server/notice.ts, scripts/notice.ts).
//
// The rule of playing one back: what the engine alone decides, from the cards and the round's clock, is worked out
// again (a move made, a draw down, the stocks turned over, the round's end). What the room decided from anything else
// (who was here, what a window said it saw, the time of day) is never judged again: its verdict is read off the log
// (an intent refused, with why; who a call had yet to reach; `settled`, with who had a say; `judged`, a snipe or none).
import { applyIntent, expireGrace, isHidden, landed, pileOf, refused, resolveEndVote, resolveJam, resolveStuck, scoreRound, type Result, type Source } from '../shared/engine';
import type { BotLevel, GameState, Intent, RoundEnd, RoundScore } from '../shared/types';
import type { LlmStats } from './llm';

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
  /** `llm`: for a bot played by a language model, which, and how its asking went (server/llm.ts `LlmStats`). */
  seats: { seat: number; account: string | null; bot: BotLevel | null; llm?: LlmStats }[];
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
 * The round played back: the cards as play opened, then as they lay after each entry of the log, one for one, with its
 * time. Throws if an intent the log says was taken is not: the log is not this engine's. (But for where a pile may be
 * started, which is how the table was laid out when it was played, and is taken on the log's word: `applyIntent`.)
 */
export function replay(log: Pick<RoundLog, 'dealt' | 'events'>): { t: number; state: GameState }[] {
  let state = log.dealt;
  const states = [{ t: 0, state }];
  log.events.forEach(([t, seat, did, why], i) => {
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
    states.push({ t, state });
  });
  return states;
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
 * and its reshuffles null. One kept so already comes back as it was.
 */
export function asKeptNow(log: Pick<RoundLog, 'dealt' | 'events'>, ended: Ended): { dealt: GameState; events: Entry[]; reshuffles: number | null; names: Map<string, string> } {
  const names = faces(log.dealt);
  const dealt = renamed(log.dealt, names);
  const events = renamed(log.events, names).map((e): Entry => (stepNow(e[2]) === e[2] ? e : (e.with(2, stepNow(e[2])) as Entry)));
  let states: ReturnType<typeof replay>;
  try {
    states = replay({ dealt, events });
  } catch {
    return { dealt, events, reshuffles: null, names };
  }
  if (!cameTo(states.at(-1)!.state, ended)) return { dealt, events, reshuffles: null, names };
  const filled = events.map(([t, seat, did, why, from], i): Entry => (did.k === 'move' && seat !== null && from === undefined ? [t, seat, did, why ?? null, pileOf(states[i]!.state, seat, did.cardId)] : events[i]!));
  return { dealt, events: filled, reshuffles: states.at(-1)!.state.reshuffles, names };
}
