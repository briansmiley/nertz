// A very basic Nertz bot. Pure: no IO, no clock, RNG injected. It is handed the
// same redacted view a human in its seat is sent and answers with one ordinary
// intent, or nothing. The Room owns the timers and submits the intent through
// the same path as a human's, so the engine may still refuse it (a lost race):
// the bot then simply looks again later.
import { completedBy, DRAW_COUNT, faceUp, goesToMiddle, inFlight, isHidden, isLive, legalDrops, piled, type Rng } from '../shared/engine';
import { SLOTS_PER_PLAYER } from '../shared/protocol';
import { feltHw, placeNear } from '../shared/table';
import { plan } from './plan';
import type { AnyCard, BotLevel, GameState, Intent, PileRef, PlayerState } from '../shared/types';

/**
 * A level is three numbers: the mean pause between looks, the chance of noticing a move on a look, and the chance,
 * on each look after, of coming to see a move it overlooked (`release`). A move overlooked stays overlooked: a person
 * who has missed a play does not usually see it a moment later, but goes on with something else until the play wears
 * on them, the pile it goes on changes, or they are stuck and look the table over properly (see `BotMemory.blind`).
 */
export type BotLevelOf = { delayMs: number; observance: number; release: number; hand: number; pageMs: number; plans: boolean };
/** How a person plays: a hand that takes its time over a card (`FLIGHT_MS`), and the first move it notices. */
const HUMAN = { hand: 1, pageMs: 0, plans: false } as const;
export const BOTS: Record<BotLevel, BotLevelOf> = {
  slow: { delayMs: 3200, observance: 0.6, release: 0.2, ...HUMAN },
  medium: { delayMs: 2200, observance: 0.75, release: 0.25, ...HUMAN },
  fast: { delayMs: 1400, observance: 0.9, release: 0.3, ...HUMAN },
  faster: { delayMs: 900, observance: 0.96, release: 0.35, ...HUMAN },
  // `faster`'s pace and hand, but it plays better: nothing missed, and the move chosen by looking ahead (server/plan.ts).
  sharp: { delayMs: 900, observance: 1, release: 1, ...HUMAN, plans: true },
  // Nearly as fast as the table allows, and as well as we know how: no pause, nothing missed, a quicker hand (`hand`,
  // a share of FLIGHT_MS), and the move chosen by looking ahead (server/plan.ts). Before a draw alone it waits a moment
  // (`pageMs`, jittered as a pause is): nobody deals the next three the instant the last are down.
  insane: { delayMs: 0, observance: 1, release: 1, hand: 0.75, pageMs: 150, plans: true },
};

/**
 * A bigger table is harder to keep an eye on, for a bot as for a person: there are more hands moving. For every player
 * beyond two, a bot's pause between looks is this much longer (`delay`, as a share of its level's), and its miss rate
 * grows (`miss`: added to an exponent on the observance, so a careful bot loses less than a careless one). At two
 * players, with an empty middle, a bot is exactly its level (a busy middle slows it too: `BUSY_FULL`).
 */
export const CROWD = { delay: 0.05, miss: 0.07 } as const;

/**
 * A busy middle takes longer to search, for a bot as for a person: with the middle full, a bot's pause between looks
 * is this many times its level's, and in proportion to how full it is short of that (half full, half as much more).
 * By how full, not how many piles, so a big table is slowed no more than a small one; and pace, not observance, so
 * every level slows by the same share.
 */
export const BUSY_FULL = 1.5;

/** How full the middle is with `piles` out at a table where `players` were dealt in: the share of its slots holding one. */
export const fullness = (players: number, piles: number): number => Math.min(1, piles / (SLOTS_PER_PLAYER * players));

/**
 * What a bot plays from. A level's three numbers, as they are at a table of two with nothing in the middle; `focus`,
 * for each kind of move an exponent on the observance (under 1, that kind is noticed more reliably; over, less); and
 * what a bigger table (`crowd`: as `CROWD`) and a full middle (`busyFull`: as `BUSY_FULL`) do to it. A level gives
 * one (`botOf`), and so does how a person plays (lab/playing.ts `botLike`): whichever, it is played the same
 * (`botAt`, `chooseIntent`).
 */
export interface BotPlay extends BotLevelOf {
  focus: Record<MoveKind, number>;
  crowd: { delay: number; miss: number };
  busyFull: number;
}

/** A bot as it is at a table just now: its mean pause, its chance of noticing a move and of coming to see one overlooked, and its `focus`. */
export type BotNow = BotLevelOf & Pick<BotPlay, 'focus'>;

/** A bot of `level`. */
export const botOf = (level: BotLevel): BotPlay => ({ ...BOTS[level], focus: FOCUS, crowd: CROWD, busyFull: BUSY_FULL });

/**
 * `bot` at a table where `players` were dealt in and `piles` centre piles are out: its mean pause and its chance of
 * noticing a move.
 */
export function botAt(bot: BotPlay, players: number, piles = 0): BotNow {
  const extra = Math.max(0, players - 2);
  const full = fullness(players, piles);
  return {
    delayMs: bot.delayMs * (1 + bot.crowd.delay * extra) * (1 + (bot.busyFull - 1) * full),
    observance: bot.observance ** (1 + bot.crowd.miss * extra),
    release: bot.release,
    hand: bot.hand,
    pageMs: bot.pageMs,
    plans: bot.plans,
    focus: bot.focus,
  };
}

/** Moves with its own nertz card are noticed more reliably (at these levels the miss chance is about halved)... */
const NERTZ_FOCUS = 0.5;
/** ...and plays to the middle from the waste or a work pile a bit less, and a run between work piles less again. All are exponents on the observance. */
const CENTRE_FOCUS = 1.25;
const RUN_FOCUS = 1.5;
/** Part of a run, moved to get at the card under it, is much the hardest to see: people seldom do. (0.72 of the time at the `faster` level, 0.43 at `fast`, 0.1 at `medium`.) */
const SPLIT_FOCUS = 8;

/** The kinds of move a hand has to make, in the order a bot looks for them: rules c to h of `chooseIntent`. */
export const MOVE_KINDS = ['nertz-middle', 'nertz-work', 'top-middle', 'run', 'waste-work', 'split'] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];
export const FOCUS: Record<MoveKind, number> = { 'nertz-middle': NERTZ_FOCUS, 'nertz-work': NERTZ_FOCUS, 'top-middle': CENTRE_FOCUS, run: RUN_FOCUS, 'waste-work': 1, split: SPLIT_FOCUS };

/** What a bot carries from one look to the next. */
export interface BotMemory {
  /** Draws off the stock (and turns of the waste) since its last real move. Not counted while it is flagged stuck, so a reshuffle starts a fresh count. */
  draws: number;
  /** Its last run move between work piles (the bottom card of the run and the pile it left), so it is never undone. */
  last: { cardId: string; from: number } | null;
  /**
   * The moves it has overlooked and not yet come to see, each by the card, where it would go, and what lies there now
   * (`seen`): so a change to that pile (anyone's card put on it) makes it a new move, looked at afresh. Kept whatever
   * becomes of the look's own intent, and dropped as soon as the move is no longer there to make.
   */
  blind: readonly string[];
}

export const freshMemory = (): BotMemory => ({ draws: 0, last: null, blind: [] });

/** The card a move it overlooked (`BotMemory.blind`) is of: its key up to where it goes (`>`), less a work move's count (`x2`). */
export const blindCard = (key: string): string => {
  const [card, to] = key.split('>') as [string, string];
  return to.startsWith('w') ? card.slice(0, card.lastIndexOf('x')) : card;
};

const top = <T>(pile: readonly T[]): T | undefined => pile[pile.length - 1];

/**
 * A move a hand could make: `card` (and for a run the `count - 1` cards on it, leaving the work pile `from`) onto the
 * work pile `to`, or with no `to` out to the middle, wherever there takes it. `key` is the card, where it would go, and
 * what lies there now.
 */
export interface Candidate {
  kind: MoveKind;
  key: string;
  card: AnyCard;
  count: number;
  to?: Extract<PileRef, { k: 'work' }>;
  from?: number;
}

/**
 * Every move of rules c to h (see `chooseIntent`) that `seat` could make in `view`, in that order, going purely by the
 * cards (as `legalDrops` does). The one list of what there is to notice: a bot looks it over, and a hand is measured
 * against it (lab/notice.ts). `now`, here and below: the round's clock, which says whether its draw is down.
 */
export function candidates(view: GameState, seat: number, now: number): Candidate[] {
  const me = view.players.find((p) => p.seat === seat);
  if (!me) return [];
  const nertz = top(me.nertz);
  const waste = top(me.waste);
  // (Asked once of each card: a card is looked at under more than one rule, and a hand is measured at every change.)
  const asked = new Map<string, PileRef[]>();
  const drops = (card: AnyCard): PileRef[] => {
    const places = asked.get(card.id) ?? legalDrops(view, seat, card.id, now);
    asked.set(card.id, places);
    return places;
  };
  /** The work pile a single card should go to: one it builds down on, else an empty one. */
  const workFor = (card: AnyCard): Extract<PileRef, { k: 'work' }> | undefined => {
    const piles = drops(card).filter((to): to is Extract<PileRef, { k: 'work' }> => to.k === 'work');
    return piles.find((to) => me.work[to.i]!.cards.length > 0) ?? piles[0];
  };
  const workKey = (card: AnyCard, to: Extract<PileRef, { k: 'work' }>, count = 1) => `${card.id}x${count}>w${to.i}:${top(me.work[to.i]!.cards)?.id ?? '-'}`;
  const found: Candidate[] = [];
  const toMiddle = (kind: MoveKind, card: AnyCard): void => {
    const places = drops(card).filter((to) => to.k !== 'work');
    // (A place in the middle is only ever taken by the card it takes, so which places take the card says what lies there.)
    if (places.length) found.push({ kind, key: `${card.id}>mid:${places.map((to) => (to.k === 'pile' ? to.ace : 'felt')).join(',')}`, card, count: 1 });
  };
  // c
  if (nertz) toMiddle('nertz-middle', nertz);
  // d
  const home = nertz && workFor(nertz);
  if (home) found.push({ kind: 'nertz-work', key: workKey(nertz, home), card: nertz, count: 1, to: home });
  // e
  for (const card of [waste, ...me.work.map((w) => top(w.cards))]) if (card) toMiddle('top-middle', card);
  // f: a whole face-up run, which uncovers or empties. Uncovering first.
  const runs = me.work.map((pile, i) => ({ i, down: pile.down, cards: faceUp(pile) })).filter((r) => r.cards.length > 0);
  for (const { i, cards } of runs.sort((a, b) => b.down - a.down)) {
    const first = cards[0]!;
    // Onto an empty pile it uncovers but empties nothing; the engine refuses a whole pile going to an empty one.
    const to = workFor(first);
    if (to) found.push({ kind: 'run', key: workKey(first, to, cards.length), card: first, count: cards.length, to, from: i });
  }
  // g: only where it builds down. Empty piles are kept for the nertz card.
  const shelf = waste && drops(waste).find((to): to is Extract<PileRef, { k: 'work' }> => to.k === 'work' && me.work[to.i]!.cards.length > 0);
  if (shelf) found.push({ kind: 'waste-work', key: workKey(waste, shelf), card: waste, count: 1, to: shelf });
  // h: only where it builds down, as g; and only for a card the middle takes now, so that cards are not moved to and fro for nothing.
  for (const { i, cards } of runs) {
    for (let j = cards.length - 1; j > 0; j--) {
      const [under, first] = [cards[j - 1]!, cards[j]!];
      if (isHidden(under) || !goesToMiddle(view.slots, under)) continue;
      const to = workFor(first);
      if (to && me.work[to.i]!.cards.length > 0) found.push({ kind: 'split', key: workKey(first, to, cards.length - j), card: first, count: cards.length - j, to, from: i });
    }
  }
  return found;
}

/**
 * A place in the middle that takes the card: any of them, if several do. An
 * Ace starts its pile at any free place: of a handful it glances at all over
 * the felt, the one nearest the middle.
 */
export function slotFor(view: GameState, seat: number, card: AnyCard, now: number, rng: Rng): PileRef | undefined {
  const slots = legalDrops(view, seat, card.id, now).filter((to) => to.k !== 'work');
  const any = slots.length > 1 ? slots[Math.min(slots.length - 1, Math.floor(rng() * slots.length))] : slots[0];
  if (any?.k !== 'felt') return any;
  let best = any;
  let nearest = Infinity;
  const hw = feltHw(view.players.length);
  for (let look = 0; look < 5; look++) {
    const { x, y } = placeNear({ x: (rng() * 2 - 1) * hw, y: rng() * 2 - 1 }, piled(view.slots), view.players.length)!;
    const d = Math.hypot(x / hw, y);
    if (d < nearest) [best, nearest] = [{ k: 'felt', x, y }, d];
  }
  return best;
}

/** The intent that makes the move `c` (one of `candidates(view, seat)`): onto its work pile, or out to a place in the middle that takes it (`slotFor`). */
function candidateIntent(view: GameState, seat: number, c: Candidate, now: number, rng: Rng): Intent {
  return { k: 'move', cardId: c.card.id, count: c.count, to: c.to ?? slotFor(view, seat, c.card, now, rng)! };
}

/**
 * Rule i of `chooseIntent`, for a hand with no move to make (or none it noticed): draw off the stock, or, once it has
 * drawn all the way round without a move, say "stuck". With the memory to keep if the intent is accepted; null when
 * it is stuck with nothing left to draw.
 */
export function drawOn(me: PlayerState, memory: BotMemory): { intent: Intent; memory: BotMemory } | null {
  if (me.stuck) return me.stock.length + me.waste.length > 0 ? { intent: { k: 'draw' }, memory } : null;
  // From any point, this many draws (one per group, and one to turn the waste over) bring the stock and waste back to
  // the same state: every waste top has been seen.
  const cycle = Math.ceil(me.stock.length / DRAW_COUNT) + Math.ceil(me.waste.length / DRAW_COUNT) + 1;
  if (memory.draws >= cycle || cycle === 1) return { intent: { k: 'stuck', on: true }, memory: { ...memory, draws: 0 } };
  return { intent: { k: 'draw' }, memory: { ...memory, draws: memory.draws + 1 } };
}

/**
 * One look at the table. Rules in priority order; every candidate move is
 * noticed with a probability, and the highest-priority noticed one is taken. While its draw is in flight it does
 * nothing but a and b: it waits to see what comes up (the Room has it look again when the group is down).
 *
 *   a. nertz pile empty: call Nertz (always noticed), finished pile or not
 *   b. carry one of its finished centre piles to the tray (always noticed: until it has, the engine lets it do nothing else)
 *   c. nertz top to the middle (it scores there, and is off the nertz pile all the same)
 *   d. nertz top to a work pile (an empty pile only if it builds down nowhere)
 *   e. waste top or a work pile's top to the middle
 *      (an Ace, in c or e, is always noticed: nobody deals past an Ace)
 *   f. a work pile's whole face-up run onto another pile, if that turns over a face-down card or empties the pile
 *   g. waste top onto a work pile it builds down on
 *   h. part of a work pile's run onto another pile, if the middle takes the card that was under it (seldom noticed)
 *   i. draw off the stock (always noticed); after a whole fruitless cycle, look once more and miss nothing, then say
 *      "stuck" instead
 *
 * A bot that `plans` (its level says: `BotLevelOf`) notices everything and has no such list for c to h: it makes the
 * first move of the best few it can see ahead (server/plan.ts), and g when nothing gains.
 *
 * Returns the intent and the memory to keep IF the intent is accepted, or null
 * when there is nothing to do: play has not opened, the round is called, it is
 * not in it, or it cannot see its own face-up cards.
 */
export function chooseIntent(
  view: GameState,
  seat: number,
  now: number,
  memory: BotMemory,
  rng: Rng,
  observance = 1,
  release = 1,
  focus: Record<MoveKind, number> = FOCUS,
  plans = false,
  fresh = false,
): { intent: Intent; memory: BotMemory } | null {
  const me = view.players.find((p) => p.seat === seat);
  if (!me || !isLive(view)) return null;
  const nertz = top(me.nertz);
  const waste = top(me.waste);
  const flying = inFlight(view, me, now);
  // Cards that are face-up in play but hidden in this view: the table is not open yet. Look again later.
  if ([nertz, ...(flying ? [] : [waste]), ...me.work.map((w) => top(w.cards))].some((c) => c && isHidden(c))) return null;

  const noticed = (by: number): boolean => fresh || rng() < observance ** by;
  /** Nobody overlooks an Ace: it always goes out to the middle. */
  const ace = (card: AnyCard): boolean => !isHidden(card) && card.rank === 1;
  const acted = (intent: Intent, last: BotMemory['last'] = null) => ({ intent, memory: { draws: 0, last, blind: memory.blind } });
  const withBlind = (choice: { intent: Intent; memory: BotMemory }, blind: string[]) => ({ ...choice, memory: { ...choice.memory, blind } });

  // a
  if (!nertz) return acted({ k: 'nertz' });
  // b
  const finished = view.slots.find((pile) => completedBy(pile) === seat);
  if (finished) return acted({ k: 'clear', ace: finished.cards[0].id });
  if (flying) return null;
  if (plans) {
    // In place of c to h: the first move of the best few it can see ahead (server/plan.ts), never its own last run undone.
    const step = plan(view, seat, view.slots.includes(null), (s) => s.from !== undefined && memory.last?.cardId === s.card.id && memory.last.from === s.to);
    const to: PileRef | undefined = step ? (step.to === undefined ? slotFor(view, seat, step.card, now, rng) : { k: 'work', i: step.to }) : undefined;
    if (step && to) return acted({ k: 'move', cardId: step.card.id, count: step.count, to }, step.from === undefined ? null : { cardId: step.card.id, from: step.from });
    // Nothing gains: g, the waste's top onto a work pile it builds down on (in reach there, and the card under it up).
    const dig = candidates(view, seat, now).find((c) => c.kind === 'waste-work');
    if (dig) return acted(candidateIntent(view, seat, dig, now, rng));
  }
  // c to h: every move it could make, in priority order. Each is looked at in turn until one is noticed and taken;
  // the ones below it are not looked at, so not overlooked either. One it overlooked before stays overlooked unless it
  // comes to see it now (`release`); one it looks at and does not notice is overlooked from now on.
  type Option = { key: string; always: boolean; focus: number; take: () => { intent: Intent; memory: BotMemory } };
  const options = (plans ? [] : candidates(view, seat, now))
    .filter((c) => !(c.from !== undefined && memory.last?.cardId === c.card.id && memory.last.from === c.to!.i)) // never undo its own last move
    .map(
      (c): Option => ({
        key: c.key,
        always: !c.to && ace(c.card),
        focus: focus[c.kind],
        take: () => acted(candidateIntent(view, seat, c, now, rng), c.from === undefined ? null : { cardId: c.card.id, from: c.from }),
      }),
    );

  const there = new Set(options.map((o) => o.key));
  const blind = new Set(memory.blind.filter((key) => there.has(key))); // a move no longer there is forgotten
  const keep = () => [...blind];
  for (const option of options) {
    if (option.always) {
      blind.delete(option.key);
      return withBlind(option.take(), keep());
    }
    if (blind.has(option.key)) {
      if (rng() >= release) continue; // still overlooked
      blind.delete(option.key); // it comes to see it: looked at afresh
    }
    if (noticed(option.focus)) return withBlind(option.take(), keep());
    blind.add(option.key);
  }
  memory = { ...memory, blind: keep() };
  // i
  const pass = drawOn(me, memory);
  // Before saying stuck, it looks the whole table over properly (`fresh`): nothing it overlooked stays overlooked, and nothing is missed.
  if (pass?.intent.k === 'stuck' && !fresh && memory.blind.length > 0) return chooseIntent(view, seat, now, { ...memory, blind: [] }, rng, observance, release, focus, plans, true);
  return pass;
}
