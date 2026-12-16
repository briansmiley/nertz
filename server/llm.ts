// A bot that asks a language model what to do (see the README's "LLM bots"). The harness only: what the model is
// shown, what it may answer and how that is read. No IO of its own: whoever asks is handed in (`Ask`; the providers
// are in server/models.ts), so this also runs where a table is played in the browser, which offers no model.
//
// It plays as fair as the built-in bot does (server/bot.ts): it is shown only the view a person in its seat is sent,
// and what it picks is one of the moves that hand could make (`candidates`), submitted by the room as an ordinary
// intent, which the engine may still refuse.
import { completedBy, faceUp, isHidden, type Rng } from '../shared/engine';
import type { AnyCard, GameState, Intent } from '../shared/types';
import { candidateIntent, candidates, chooseIntent, drawOn, freshMemory, type BotMemory } from './bot';

/** What a model is asked: who it is and how to answer (`system`), the table (`user`), and the moves to pick from, in words (`choices`: the numbered list at the end of `user`, for a model that takes a list). */
export interface Prompt {
  system: string;
  user: string;
  choices: string[];
}
/** What it said, and what that cost where the provider says. */
export interface Asked {
  text: string;
  tokensIn?: number;
  tokensOut?: number;
}
/** Asks the model `model` (a code, `provider:name`). Rejects if it cannot be asked or `signal` aborts. */
export type Ask = (model: string, prompt: Prompt, signal: AbortSignal) => Promise<Asked>;
/**
 * The language models a server can ask: any of a provider it has the key of (`can`), which is whatever an admin types
 * at the seat; those `providers`; a few `suggested` to fill the code in with; and the way to ask one.
 */
export interface Llm {
  providers(): string[];
  suggested(): readonly { code: string; note: string }[];
  can(code: string): boolean;
  ask: Ask;
}

/** How long a model has to answer, ms: past it the answer is late, and the bot passes. */
export const LLM_TIMEOUT_MS = 10_000;
/** The most moves a model may line up in one answer: the first is made, the rest after it as long as each is still there. */
export const PLAN = 3;

export const SYSTEM =
  'You play Nertz, a race: everyone plays their own hand at once. Middle piles build up by suit from the Ace, and are shared; ' +
  'your work piles build down in alternating colours. Each card you put in the middle scores 1; each card left in your nertz pile ' +
  'when the round ends costs 2, and the round ends when someone empties theirs. You are shown your hand, the middle, and a numbered ' +
  `list of the moves you can make. Answer with the number of your move and nothing else. You may add up to ${PLAN - 1} more numbers from the ` +
  'list, separated by spaces, to be made right after it in that order.';

const RANKS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const face = (c: AnyCard | undefined): string => (!c ? '-' : isHidden(c) ? '?' : `${RANKS[c.rank]}${c.suit}`);
const top = <T>(pile: readonly T[]): T | undefined => pile[pile.length - 1];

/** A move the bot can pick: `key` says which (a candidate's, or `draw`), `says` puts it in words, `take` makes it: the intent, and the memory to keep if it is accepted. */
export interface Choice {
  key: string;
  says: string;
  take: () => { intent: Intent; memory: BotMemory };
}

/**
 * What a bot that asks has before it at a look: nothing to do (null), something that needs no deciding (`reflex`:
 * calling Nertz, carrying its finished pile off, both as the built-in bot does them), or `choices`: every move its hand
 * could make, in the built-in bot's order, and last the pass (draw off the stock; "stuck" once it has drawn all the
 * way round, which is counted for it as for the built-in bot; its key is `draw`, and there is none for a hand that is
 * stuck with nothing left to draw). One choice is nothing to ask about.
 */
export function turn(view: GameState, seat: number, memory: BotMemory, rng: Rng): { reflex: { intent: Intent; memory: BotMemory } } | { choices: Choice[] } | null {
  // (The built-in bot missing nothing: it says whether there is anything to do at all, and does first what needs no deciding.)
  const most = chooseIntent(view, seat, freshMemory(), rng, 1, 1);
  if (!most) return null;
  if (most.intent.k === 'nertz' || most.intent.k === 'clear') return { reflex: { intent: most.intent, memory: { ...memory, draws: 0, last: null } } };
  const me = view.players.find((p) => p.seat === seat)!;
  const waste = top(me.waste);
  const moves = candidates(view, seat)
    .filter((c) => !(c.kind === 'run' && memory.last?.cardId === c.card.id && memory.last.from === c.to!.i)) // never undo its own last move
    .map((c): Choice => {
      const from = c.kind.startsWith('nertz') ? 'nertz' : c.kind === 'waste-work' || c.card.id === waste?.id ? 'waste' : 'work';
      return {
        key: c.key,
        says: `${from} ${face(c.card)}${c.count > 1 ? ` (run of ${c.count})` : ''} > ${c.to ? `work ${c.to.i + 1}` : 'middle'}`,
        take: () => ({ intent: candidateIntent(view, seat, c, rng), memory: { draws: 0, last: c.from === undefined ? null : { cardId: c.card.id, from: c.from }, blind: [] } }),
      };
    });
  const pass = drawOn(me, memory);
  const choices = pass ? [...moves, { key: 'draw', says: pass.intent.k === 'stuck' ? 'pass (say you are stuck)' : me.stock.length ? 'draw' : 'turn the waste over', take: () => pass }] : moves;
  return choices.length ? { choices } : null;
}

/** The table as the model is shown it: the hand of `seat` in `view`, the tops of the middle, and the numbered `choices`. A few short lines, not prose. */
export function encode(view: GameState, seat: number, choices: readonly Choice[]): Prompt {
  const me = view.players.find((p) => p.seat === seat)!;
  const middle = view.slots.flatMap((pile) => (pile && completedBy(pile) === null ? [face(top(pile.cards))] : []));
  const lines = [
    `nertz ${face(top(me.nertz))} (+${Math.max(0, me.nertz.length - 1)} under)`,
    `waste ${face(top(me.waste))}, stock ${me.stock.length}`,
    `work ${me.work.map((pile) => `${pile.down ? `(${pile.down} down) ` : ''}${faceUp(pile).map(face).join(' ') || '-'}`).join(' | ')}`,
    `middle ${middle.join(' ') || '-'}`,
    'moves',
    ...choices.map((c, i) => `${i} ${c.says}`),
  ];
  return { system: SYSTEM, user: lines.join('\n'), choices: choices.map((c) => c.says) };
}

/**
 * The moves an answer picks, of `n` listed. Only an answer as `SYSTEM` asks for it is read: whole numbers and nothing
 * else, with spaces or commas between ("There are 3 moves; I play 1" picks nothing, nor does "0.5" or "-1"). Its
 * numbers in order, up to `PLAN`, stopping at one that is not on the list. Null if it is anything else, or its first
 * number is not on the list: nothing to go by.
 */
export function parse(text: string, n: number): number[] | null {
  if (!/^\s*\d+(?:[\s,]+\d+)*\s*$/.test(text)) return null;
  const picks: number[] = [];
  for (const [digits] of text.matchAll(/\d+/g)) {
    const i = Number(digits);
    if (i >= n || picks.length >= PLAN) break;
    picks.push(i);
  }
  return picks.length ? picks : null;
}

/** How asking went: answered with a move on the list (`ok`), with none (`illegal`), not in time (`late`), or not at all (`error`: the provider refused or could not be reached). */
export type Outcome = 'ok' | 'illegal' | 'late' | 'error';
export interface Decision {
  how: Outcome;
  /** The moves picked, by their place in the list; none unless `ok`. */
  picks: number[];
  /** How long the answer took, ms. */
  ms: number;
  tokensIn: number;
  tokensOut: number;
}

/**
 * One decision: `model` is shown `prompt` and has `timeoutMs` to pick from its choices. Never rejects: whatever goes
 * wrong is an outcome. `signal` calls it off (nobody is waiting any more); the answer then reads as late.
 */
export async function decide(ask: Ask, model: string, prompt: Prompt, signal: AbortSignal, timeoutMs = LLM_TIMEOUT_MS, now: () => number = Date.now): Promise<Decision> {
  const started = now();
  const late = new AbortController();
  const off = () => late.abort();
  const timer = setTimeout(off, timeoutMs);
  signal.addEventListener('abort', off);
  if (signal.aborted) off();
  const done = (how: Outcome, picks: number[] = [], asked?: Asked): Decision => ({ how, picks, ms: now() - started, tokensIn: asked?.tokensIn ?? 0, tokensOut: asked?.tokensOut ?? 0 });
  try {
    const asked = await Promise.race([
      // (A provider that does not listen to the signal is not waited for either.)
      new Promise<null>((resolve) => late.signal.addEventListener('abort', () => resolve(null))),
      late.signal.aborted ? null : ask(model, prompt, late.signal),
    ]);
    if (!asked) return done('late');
    const picks = parse(asked.text, prompt.choices.length);
    return picks ? done('ok', picks, asked) : done('illegal', [], asked);
  } catch {
    return done(late.signal.aborted ? 'late' : 'error');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', off);
  }
}

/** What a bot that asks has run up in the round being played: each decision's outcome, time and cost. */
export interface Tally {
  decisions: number;
  illegal: number;
  late: number;
  errors: number;
  ms: number[];
  tokensIn: number;
  tokensOut: number;
}
/** How long a bot whose model could not be asked waits before it asks again, ms: doubled with each failure in a row, so that a key revoked or a provider's limit reached is not asked about every second. */
export const BACKOFF_MS = 2000;
/** The longest it waits, ms: once a minute is as slow as it gets. */
export const BACKOFF_MOST_MS = 60_000;
/** The wait after `failures` in a row (1 or more). */
export const backoff = (failures: number): number => Math.min(BACKOFF_MOST_MS, BACKOFF_MS * 2 ** (failures - 1));

export const freshTally = (): Tally => ({ decisions: 0, illegal: 0, late: 0, errors: 0, ms: [], tokensIn: 0, tokensOut: 0 });

export function count(tally: Tally, d: Decision): void {
  tally.decisions++;
  if (d.how === 'illegal') tally.illegal++;
  if (d.how === 'late') tally.late++;
  if (d.how === 'error') tally.errors++;
  tally.ms.push(d.ms);
  tally.tokensIn += d.tokensIn;
  tally.tokensOut += d.tokensOut;
}

/**
 * A round of one model's play, as it is kept with the round (server/roundlog.ts `RoundLog.seats`): how often it was
 * asked, how many answers were no move on the list, late, or never came, how long it took to answer (mean and 95th
 * percentile, ms), and the tokens it was sent and wrote. (What it scored and played is the hand's.)
 */
export interface LlmStats {
  model: string;
  decisions: number;
  illegal: number;
  late: number;
  errors: number;
  meanMs: number;
  p95Ms: number;
  tokensIn: number;
  tokensOut: number;
}

export function stats(model: string, tally: Tally): LlmStats {
  const sorted = [...tally.ms].sort((a, b) => a - b);
  const mean = sorted.length ? sorted.reduce((a, b) => a + b, 0) / sorted.length : 0;
  const p95 = sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
  const { ms: _, ...counts } = tally;
  return { model, ...counts, meanMs: Math.round(mean), p95Ms: Math.round(p95) };
}
