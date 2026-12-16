// A bot that asks a language model what to do (see the README's "LLM bots"). The harness only: what the model is
// shown, what it may answer and how that is read. No IO of its own: whoever asks is handed in (`Ask`; the providers
// are in server/models.ts), so this also runs where a table is played in the browser, which offers no model.
//
// It plays as fair as the built-in bot does (server/bot.ts): it is shown only the view a person in its seat is sent,
// and nothing else: not the moves there are. It has to see them for itself, and writes the one it makes (a card, and
// where it goes); the engine says whether that is a move, and one that is not is counted against it (`illegal`).
import { completedBy, faceUp, grab, isHidden, legalDrops, type Rng } from '../shared/engine';
import { WORK_PILES } from '../shared/protocol';
import type { AnyCard, Card, GameState, Intent } from '../shared/types';
import { chooseIntent, drawOn, freshMemory, slotFor, type BotMemory } from './bot';

/**
 * What a model is asked: who it is and how to answer (`system`), and the table (`user`). With them, never in what it
 * is sent as text: every move its hand could be asked to make, legal or not, as an answer writes it (`moves`: "7H m",
 * "9D w2", "d") and in words (`says`), for a model that picks one of a list (Jev) instead of writing one; and which of
 * them the engine would take now (`legal`), to judge the answer by, and for the stand-ins, which ask nobody.
 */
export interface Prompt {
  system: string;
  user: string;
  moves: string[];
  says: string[];
  legal: boolean[];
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
/** The most moves a model may line up in one answer: the first is made, the rest after it as long as each is still one. */
export const PLAN = 3;
/** The pass, as an answer writes it: a draw off the stock (or the waste turned over). */
export const PASS = 'd';

/** The game, as a model is told it: the rules, and how a card is written. */
export const RULES =
  'You play Nertz, a race: everyone plays their own hand at once, and nobody takes turns. The middle piles are shared: ' +
  'each starts with an Ace and builds up in one suit (A, 2, 3 ... K). Your work piles build down in alternating colours ' +
  '(a black 9 on a red 10), and an empty work pile takes any card. You may move the top card of your nertz pile or of ' +
  'your waste, or any face-up card of a work pile together with the cards on top of it; only a single card goes to the ' +
  'middle. Each card you put in the middle scores 1; each card left in your nertz pile when the round ends costs 2, and ' +
  'the round ends when someone empties theirs. Cards are written rank then suit: A, 2 to 10, J, Q, K and S, H, D, C ' +
  '(7H is the seven of hearts). You are shown your nertz top and how many cards are under it, your waste top and how ' +
  'many cards are left in your stock, each of your work piles w1 to w4 (how many cards are face down, then its ' +
  'face-up cards from the bottom up: the last is its top), and the top card of each pile in the middle.';
/** What a model that writes its answer is told: the rules, and how to write a move. */
export const SYSTEM =
  RULES +
  ' A move is a card of yours and where it goes: "m" for the middle, "w1" to "w4" for a ' +
  `work pile ("7H m", "9D w2"). "${PASS}" draws three cards from your stock onto your waste (or turns the waste over ` +
  'when the stock is empty). Check a move before you make it: a card goes to the middle only onto its own suit one rank ' +
  'lower (so where the middle has no pile of its suit, only an Ace goes there), and onto a work pile only in the other ' +
  'colour one rank lower than the card on top of it. Only the cards you are shown are yours to move. If no move works, ' +
  `answer "${PASS}". Answer with one move and nothing else (or, if you think it through first, end with a line ` +
  '"MOVE: " and your move). You may add up to ' +
  `${PLAN - 1} more, separated by commas, to be made right after it in that order ("7H m, 9D w2").`;

const RANKS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const face = (c: AnyCard | undefined): string => (!c ? '-' : isHidden(c) ? '?' : `${RANKS[c.rank]}${c.suit}`);
const top = <T>(pile: readonly T[]): T | undefined => pile[pile.length - 1];

/**
 * A move the bot could be asked to make: `key` as an answer writes it ("7H m", "9D w2", `PASS`), `says` it in words,
 * `legal` whether the engine would take it now, and `take` makes it: the intent, and the memory to keep if it is
 * accepted. (`take` of one that is not legal is not to be called.)
 */
export interface Choice {
  key: string;
  says: string;
  legal: boolean;
  take: () => { intent: Intent; memory: BotMemory };
}

/**
 * What a bot that asks has before it at a look: nothing to do (null), something that needs no deciding (`reflex`:
 * calling Nertz, carrying its finished pile off, both as the built-in bot does them), or `choices`: every move its hand
 * could be asked to make, legal or not (each card it could take up, to the middle and to each other work pile), and
 * last the pass (draw off the stock; "stuck" once it has drawn all the way round, which is counted for it as for the
 * built-in bot; there is none for a hand that is stuck with nothing left to draw). Null too where none of them is
 * legal: nothing to ask about, nor to pay for. One choice is nothing to ask about.
 */
export function turn(view: GameState, seat: number, memory: BotMemory, rng: Rng): { reflex: { intent: Intent; memory: BotMemory } } | { choices: Choice[] } | null {
  const me = view.players.find((p) => p.seat === seat);
  if (!me) return null;
  // (The built-in bot missing nothing does first what needs no deciding. Whether there is anything else to do is not
  // its to say: it never lifts part of a run, which may be the only move a hand has left.)
  const most = chooseIntent(view, seat, freshMemory(), rng, 1, 1);
  if (most?.intent.k === 'nertz' || most?.intent.k === 'clear') return { reflex: { intent: most.intent, memory: { ...memory, draws: 0, last: null } } };
  // Each card it could take up: its nertz top, its waste top, and every face-up card of its work piles.
  const cards: { card: Card; from: 'nertz' | 'waste' | number }[] = [
    ...[top(me.nertz)].map((card) => ({ card, from: 'nertz' as const })),
    ...[top(me.waste)].map((card) => ({ card, from: 'waste' as const })),
    ...me.work.flatMap((pile, i) => faceUp(pile).map((card) => ({ card, from: i }))),
  ].filter((c): c is { card: Card; from: 'nertz' | 'waste' | number } => !!c.card && !isHidden(c.card) && grab(view, seat, c.card.id) !== null);
  const choices: Choice[] = cards.flatMap(({ card, from }) => {
    const lifted = grab(view, seat, card.id)!.cards.length;
    const drops = legalDrops(view, seat, card.id);
    const where = from === 'nertz' ? 'your nertz pile' : from === 'waste' ? 'your waste' : `work pile ${from + 1}`;
    const what = `${face(card)}${lifted > 1 ? ` and the ${lifted - 1} on it` : ''} from ${where}`;
    const memo = (): BotMemory => ({ draws: 0, last: typeof from === 'number' ? { cardId: card.id, from } : null, blind: [] });
    const middle: Choice = {
      key: `${face(card)} m`,
      says: `${what} to the middle`,
      legal: lifted === 1 && drops.some((d) => d.k !== 'work'),
      take: () => ({ intent: { k: 'move', cardId: card.id, count: 1, to: slotFor(view, seat, card, rng)! }, memory: memo() }),
    };
    const works = Array.from({ length: WORK_PILES }, (_, i) => i)
      .filter((i) => i !== from)
      .map(
        (i): Choice => ({
          key: `${face(card)} w${i + 1}`,
          says: `${what} onto work pile ${i + 1}`,
          legal: drops.some((d) => d.k === 'work' && d.i === i),
          take: () => ({ intent: { k: 'move', cardId: card.id, count: lifted, to: { k: 'work', i } }, memory: memo() }),
        }),
      );
    return [middle, ...works];
  });
  const pass = drawOn(me, memory);
  if (pass) choices.push({ key: PASS, says: pass.intent.k === 'stuck' ? 'pass (say you are stuck)' : me.stock.length ? 'draw' : 'turn the waste over', legal: true, take: () => pass });
  return choices.some((c) => c.legal) ? { choices } : null;
}

/** The table as the model is shown it: the hand of `seat` in `view` and the tops of the middle, a few short lines; and, not as text, the `choices`. */
export function encode(view: GameState, seat: number, choices: readonly Choice[]): Prompt {
  const me = view.players.find((p) => p.seat === seat)!;
  const middle = view.slots.flatMap((pile) => (pile && completedBy(pile) === null ? [face(top(pile.cards))] : []));
  const lines = [
    `nertz ${face(top(me.nertz))} (+${Math.max(0, me.nertz.length - 1)} under)`,
    `waste ${face(top(me.waste))}, stock ${me.stock.length}`,
    ...me.work.map((pile, i) => `w${i + 1} ${pile.down ? `(${pile.down} down) ` : ''}${faceUp(pile).map(face).join(' ') || '-'}`),
    `middle ${middle.join(' ') || '-'}`,
  ];
  return { system: SYSTEM, user: lines.join('\n'), moves: choices.map((c) => c.key), says: choices.map((c) => c.says), legal: choices.map((c) => c.legal) };
}

/**
 * The moves an answer names, by their place in `moves`. Only an answer as `SYSTEM` asks for it is read: moves and
 * nothing else, separated by commas, each a card and where it goes ("7h W2" too) or `PASS`; or anything at all
 * ending in a line "MOVE: " and such moves (a model that thinks out loud first). Up to `PLAN`
 * of them, stopping at one that is no move its hand could be asked to make (a card not its own, or not one it can take
 * up). Null if it is anything else ("I play 7H m" is not read), or its first is no such move: nothing to go by.
 */
export function parse(text: string, moves: readonly string[]): number[] | null {
  const said = /(?:^|\n)\s*\**MOVE:\**\s*([^\n]*)\s*$/i.exec(text.trim())?.[1] ?? text;
  const parts = said.trim().split(/\s*[,;\n]\s*/);
  const read = parts.map((part) => {
    const m = /^(?:(10|[2-9AJQK])([SHDC])\s*(m|w\s*[1-4])|(d))\.?$/i.exec(part);
    return !m ? null : m[4] ? PASS : `${m[1]!.toUpperCase()}${m[2]!.toUpperCase()} ${m[3]!.toLowerCase().replace(/\s/g, '')}`;
  });
  if (!read.length || read.some((r) => r === null)) return null;
  const picks: number[] = [];
  for (const move of read) {
    const i = moves.indexOf(move!);
    if (i < 0 || picks.length >= PLAN) break;
    picks.push(i);
  }
  return picks.length ? picks : null;
}

/** How asking went: answered with a move the engine takes (`ok`), with none (`illegal`: no move, or one that is not legal now), not in time (`late`), or not at all (`error`: the provider refused or could not be reached). */
export type Outcome = 'ok' | 'illegal' | 'late' | 'error';
export interface Decision {
  how: Outcome;
  /** The moves picked, by their place in `Prompt.moves`; none unless `ok`. */
  picks: number[];
  /** How long the answer took, ms. */
  ms: number;
  tokensIn: number;
  tokensOut: number;
}

/**
 * One decision: `model` is shown `prompt` and has `timeoutMs` to answer with a move. Never rejects: whatever goes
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
    // (Its first move has to be one the engine takes now; those after it are judged when their turn comes.)
    const picks = parse(asked.text, prompt.moves);
    return picks && prompt.legal[picks[0]!] ? done('ok', picks, asked) : done('illegal', [], asked);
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
