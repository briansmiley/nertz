// A round as it was played, to play back: the cards as play opened, and everything done to them since, in order, as
// it came (server/room.ts writes it; server/rounds.ts keeps it). Nothing in it is a measure of anyone's play: every
// measure is taken afterwards, of the round played back (`replay`; server/notice.ts, scripts/notice.ts).
//
// The rule of playing one back: what the engine alone decides, from the cards and the round's clock, is worked out
// again (a move made, a draw down, the stocks turned over, the round's end). What the room decided from anything else
// (who was here, what a window said it saw, the time of day) is never judged again: its verdict is read off the log
// (an intent refused, with why; who a call had yet to reach; `settled`, with who had a say; `judged`, a snipe or none).
import { applyIntent, expireGrace, landed, refused, resolveEndVote, resolveJam, resolveStuck } from '../shared/engine';
import type { BotLevel, GameState, Intent } from '../shared/types';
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
 * `tried`: what a window said of the card in its hand as it put it back, as it came (`seen`: the middle's tops as it
 * took the card up); of any other card, nothing.
 * `judged`: the server's verdict on whether the card in that seat's hand was sniped, of a `tried` or of a move refused
 * on arrival at the pile `at`: `took`, the tops as the server had them from before the card was taken up, and
 * `snipe`, by whom and with which card, or none. `lag`: a round trip to that seat's window and back, ms, as the
 * server timed it (server/index.ts): every `t` is when a thing reached the server, about half of this after it was done.
 */
export type Step =
  | Settled
  | { k: 'expired' | 'unheard' | 'paused' | 'resumed' | 'back' | 'away' | 'here' }
  | { k: 'up'; how: 'stood' | 'left' | 'kicked' | 'standing' }
  | { k: 'tried'; card: string; seen: (string | null)[] }
  | { k: 'judged'; card: string; took: (string | null)[]; at?: number; snipe: { by: number; card: string } | null }
  | { k: 'lag'; ms: number };

/**
 * One thing that happened: when, on the round's clock (ms played: it stands still through a pause); the seat whose it
 * is (none: the table's); what (an intent exactly as the engine was given it, or a `Step`); and, for an intent that
 * was refused, why (none: it was taken).
 */
export type Entry = [t: number, seat: number | null, did: Intent | Step, refused?: string];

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
 * time. Throws if an intent the log says was taken is not: the log is not this engine's.
 */
export function replay(log: Pick<RoundLog, 'dealt' | 'events'>): { t: number; state: GameState }[] {
  let state = log.dealt;
  const states = [{ t: 0, state }];
  log.events.forEach(([t, seat, did, why], i) => {
    if (did.k === 'settled') state = settled(landed(state, t), did);
    else if (did.k === 'expired') state = expireGrace(state);
    else if (isIntent(did) && seat !== null) {
      // (A refused drop still empties the hand, and a group whose time has come is down either way: as the room has it.)
      if (why !== undefined) state = refused(landed(state, t), seat, did);
      else {
        const result = applyIntent(state, seat, did, t);
        if (!result.ok) throw new Error(`entry ${i} (${did.k}, seat ${seat}, ${t} ms) was taken when played and is refused played back: ${result.reason}`);
        state = result.state;
      }
    }
    states.push({ t, state });
  });
  return states;
}
