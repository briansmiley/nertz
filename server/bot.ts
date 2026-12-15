// A very basic Nertz bot. Pure: no IO, no clock, RNG injected. It is handed the
// same redacted view a human in its seat is sent and answers with one ordinary
// intent, or nothing. The Room owns the timers and submits the intent through
// the same path as a human's, so the engine may still refuse it (a lost race):
// the bot then simply looks again later.
import { completedBy, DRAW_COUNT, faceUp, feltFree, isHidden, isLive, legalDrops, type Rng } from '../shared/engine';
import { SLOTS_PER_PLAYER } from '../shared/protocol';
import { feltHw, type Pt } from '../shared/table';
import type { AnyCard, BotLevel, GameState, Intent, PileRef } from '../shared/types';
import type { Pace, Profile } from './playing';

/**
 * A level is three numbers: the mean pause between looks, the chance of noticing a move on a look, and the chance,
 * on each look after, of coming to see a move it overlooked (`release`). A move overlooked stays overlooked: a person
 * who has missed a play does not usually see it a moment later, but goes on with something else until the play wears
 * on them, the pile it goes on changes, or they are stuck and look the table over properly (see `BotMemory.blind`).
 */
export type BotLevelOf = { delayMs: number; observance: number; release: number };
export const BOTS: Record<BotLevel, BotLevelOf> = {
  slow: { delayMs: 3200, observance: 0.6, release: 0.2 },
  medium: { delayMs: 2200, observance: 0.75, release: 0.25 },
  fast: { delayMs: 1400, observance: 0.9, release: 0.3 },
  faster: { delayMs: 900, observance: 0.96, release: 0.35 },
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
 * one (`botOf`), and so does how a person plays (`botLike`): whichever, it is played the same (`botAt`, `chooseIntent`).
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
 * Fewer than this many of a thing say nothing of how someone plays: a share of 20 is good to about a tenth either way
 * (one standard error, at a half), which is the step between two levels' observance; of one or two it is 0 or 1. The
 * one line between a figure read off a profile and a medium bot's in its place (`botLike`), and what a profile itself
 * wants of a pace before it measures another against it (server/playing.ts `Profile.full`).
 */
export const ENOUGH = 20;

/**
 * What a bot read off a profile is kept within, however the profile reads: a pause no shorter than a person can
 * react in nor longer than a few of a slow bot's, a full middle that slows it from not at all to four times as much
 * as it does a level (`BUSY_FULL`), a focus from half the keenest of a level's to more than twice the dullest, and a
 * chance of coming to see a move overlooked from a quarter of the slow level's to half again the fastest's.
 */
const SANE = { delayMs: [250, 15_000], busyFull: [1, 3], focus: [0.25, 4], release: [0.05, 0.5] } as const;
const within = (x: number, [least, most]: readonly [number, number]): number => Math.min(most, Math.max(least, x));

/**
 * A bot that plays like `p` (server/playing.ts), as far as a bot's numbers go: read off the profile, not tuned till
 * the bot's own profile reads as `p` does (read off a level's own bots, its pace comes out close to the level's and
 * its noticing lower: scripts/notice.ts prints a person and the bots like them side by side).
 * - A full middle slows it by as much as theirs did: their middle pause with the middle at its fullest third over
 *   that at its emptiest, table size taken out (`Profile.full`), each third taken at its middle.
 * - Its pause: their middle pause (`Pace.pause`: a draw's coming down is not in it, as a bot waits for its draw, then
 *   pauses) with the middle at its emptiest, at each size of table they played at, brought back to a table of two by
 *   what a bigger table does to a level (`CROWD`) and to an empty middle by the slowing above; or, with too little at
 *   the emptiest, their pause however full the middle was, taken as at a middle half full.
 * - It notices a move, kind by kind, as often as they went straight to one of the moves they got a look at (made, at
 *   once or after others, or drawn past).
 * - It comes to see a move it overlooked (`release`) as soon as they came back to one, counted in looks. A profile has
 *   no looks in it, so a look is taken to be an action of theirs (a bot acts on every look), and a move to be
 *   overlooked once two of their actions have gone by with it lying there (`Summary.back`, which says why two). Of all
 *   the chances they then had, the share at which they made the move is their chance per look of coming back to it
 *   AND then noticing it; a move never made (drawn past, gone) counts for the chances it had and no more, not as one
 *   they would never have made. That share over their chance of noticing a move is `release`. (In times instead: with
 *   a look every d ms and overlooked moves made after a middle T ms, it is about 1 - 0.5^(d/T), over the same.)
 *   An approximation, of every kind of move together: a move made late because likelier ones were made first was not
 *   overlooked, and reads as one come back to at once, so a hand that seldom overlooks anything reads high (read off
 *   the levels' own bots, a few rounds of four: slow and medium within 0.1, fast and faster up to 0.2 over).
 * Whatever `p` has too little of to say (`ENOUGH`) is a medium bot's, and every number is kept within `SANE`.
 */
export function botLike(p: Profile): BotPlay {
  const share = (n: number, of: number): number | null => (of >= ENOUGH ? Math.min(0.99, Math.max(0.01, n / of)) : null);
  const moves = p.notice.moves;
  const looked = (k: MoveKind): number => moves[k].made.n + moves[k].after.n + moves[k].drew.n;
  const sum = (of: (k: MoveKind) => number): number => MOVE_KINDS.reduce((n, k) => n + of(k), 0);
  // The tables they played at, by how many players beyond two; and how many beyond two they sat with, on average over their actions.
  const tables = Object.entries(p.seats).map(([seats, table]) => ({ more: Math.max(0, Number(seats) - 2), table }));
  const acted = tables.reduce((n, { table }) => n + table.gap.n, 0);
  const extra = acted > 0 ? tables.reduce((n, { more, table }) => n + more * table.gap.n, 0) / acted : 0;
  // A third of the way to full is taken at its middle, a sixth full and five sixths: r = (1 + 5s/6) / (1 + s/6), for s.
  const [quiet, busy] = [p.full.low, p.full.high];
  const r = quiet.n >= ENOUGH && busy.n >= ENOUGH && quiet.p50 ? busy.p50! / quiet.p50 : null;
  const busyFull = r === null ? BUSY_FULL : within(r < 5 ? 1 + (r - 1) / (5 / 6 - r / 6) : Infinity, SANE.busyFull);
  /** Their middle pause at every size of table that has enough of them, `full` being how full the middle was then, as it would be at a table of two with nothing in the middle. */
  const paused = (of: (table: Profile['seats'][number]) => Pace, full: number): number | null => {
    const had = tables.map(({ more, table }) => ({ more, ...of(table).pause })).filter((x) => x.n >= ENOUGH);
    const n = had.reduce((sum, x) => sum + x.n, 0);
    return n > 0 ? had.reduce((ms, x) => ms + (x.n * x.p50!) / (1 + CROWD.delay * x.more), 0) / n / (1 + (busyFull - 1) * full) : null;
  };
  // (As they noticed at the tables they played at; a kind's `focus` is taken against this, as `botAt` puts it back there.)
  const seen = share(sum((k) => moves[k].made.n), sum(looked));
  const focus = (k: MoveKind): number => {
    const made = seen === null ? null : share(moves[k].made.n, looked(k));
    return made === null ? FOCUS[k] : within(Math.log(made) / Math.log(seen!), SANE.focus);
  };
  const [came, chances] = [sum((k) => moves[k].back.came), sum((k) => moves[k].back.chances)];
  return {
    delayMs: within(paused((table) => table.full.low, 1 / 6) ?? paused((table) => table, 1 / 2) ?? BOTS.medium.delayMs, SANE.delayMs),
    observance: seen === null ? BOTS.medium.observance : seen ** (1 / (1 + CROWD.miss * extra)),
    release: seen === null || chances < ENOUGH ? BOTS.medium.release : within(came / chances / seen, SANE.release),
    focus: Object.fromEntries(MOVE_KINDS.map((k) => [k, focus(k)])) as Record<MoveKind, number>,
    crowd: CROWD,
    busyFull,
  };
}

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
    focus: bot.focus,
  };
}

/** Moves with its own nertz card are noticed more reliably (at these levels the miss chance is about halved)... */
const NERTZ_FOCUS = 0.5;
/** ...and plays to the middle from the waste or a work pile a bit less, and a run between work piles less again. All are exponents on the observance. */
const CENTRE_FOCUS = 1.25;
const RUN_FOCUS = 1.5;

/** The kinds of move a hand has to make, in the order a bot looks for them: rules c to g of `chooseIntent`. */
export const MOVE_KINDS = ['nertz-middle', 'nertz-work', 'top-middle', 'run', 'waste-work'] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];
const FOCUS: Record<MoveKind, number> = { 'nertz-middle': NERTZ_FOCUS, 'nertz-work': NERTZ_FOCUS, 'top-middle': CENTRE_FOCUS, run: RUN_FOCUS, 'waste-work': 1 };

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
 * Every move of rules c to g (see `chooseIntent`) that `seat` could make in `view`, in that order, going purely by the
 * cards (as `legalDrops` does). The one list of what there is to notice: a bot looks it over, and a hand is measured
 * against it (server/notice.ts).
 */
export function candidates(view: GameState, seat: number): Candidate[] {
  const me = view.players.find((p) => p.seat === seat);
  if (!me) return [];
  const nertz = top(me.nertz);
  const waste = top(me.waste);
  // (Asked once of each card: a card is looked at under more than one rule, and a hand is measured at every change.)
  const asked = new Map<string, PileRef[]>();
  const drops = (card: AnyCard): PileRef[] => {
    const places = asked.get(card.id) ?? legalDrops(view, seat, card.id);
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
    if (places.length) found.push({ kind, key: `${card.id}>mid:${places.map((to) => (to.k === 'slot' ? to.i : 'felt')).join(',')}`, card, count: 1 });
  };
  // c
  if (nertz) toMiddle('nertz-middle', nertz);
  // d
  const home = nertz && workFor(nertz);
  if (home) found.push({ kind: 'nertz-work', key: workKey(nertz, home), card: nertz, count: 1, to: home });
  // e
  for (const card of [waste, ...me.work.map((w) => top(w.cards))]) if (card) toMiddle('top-middle', card);
  // f: only a whole face-up run can uncover or empty anything. Uncovering first.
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
  return found;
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
 *   h. draw off the stock (always noticed); after a whole fruitless cycle, say "stuck" instead
 *
 * Returns the intent and the memory to keep IF the intent is accepted, or null
 * when there is nothing to do: play has not opened, the round is called, it is
 * not in it, or it cannot see its own face-up cards.
 */
export function chooseIntent(
  view: GameState,
  seat: number,
  memory: BotMemory,
  rng: Rng,
  observance = 1,
  release = 1,
  focus: Record<MoveKind, number> = FOCUS,
  fresh = false,
): { intent: Intent; memory: BotMemory } | null {
  const me = view.players.find((p) => p.seat === seat);
  if (!me || !isLive(view)) return null;
  const nertz = top(me.nertz);
  const waste = top(me.waste);
  // Cards that are face-up in play but hidden in this view: the table is not open yet. Look again later.
  if ([nertz, ...(me.draw ? [] : [waste]), ...me.work.map((w) => top(w.cards))].some((c) => c && isHidden(c))) return null;

  const noticed = (by: number): boolean => rng() < observance ** by;
  /** Nobody overlooks an Ace: it always goes out to the middle. */
  const ace = (card: AnyCard): boolean => !isHidden(card) && card.rank === 1;
  const acted = (intent: Intent, last: BotMemory['last'] = null) => ({ intent, memory: { draws: 0, last, blind: memory.blind } });
  const withBlind = (choice: { intent: Intent; memory: BotMemory }, blind: string[]) => ({ ...choice, memory: { ...choice.memory, blind } });
  const move = (card: AnyCard, to: PileRef, count = 1): Intent => ({ k: 'move', cardId: card.id, count, to });
  /**
   * A place in the middle that takes the card: any of them, if several do. An
   * Ace starts its pile anywhere there is room: of a handful of places it
   * glances at all over the felt, the clear one nearest the middle; and if none
   * of those is clear, wherever the engine says there is room.
   */
  const slotFor = (card: AnyCard): PileRef | undefined => {
    const slots = legalDrops(view, seat, card.id).filter((to) => to.k !== 'work');
    const any = slots.length > 1 ? slots[Math.min(slots.length - 1, Math.floor(rng() * slots.length))] : slots[0];
    if (any?.k !== 'felt') return any;
    let best: Pt = any;
    let nearest = Infinity;
    for (let look = 0; look < 5; look++) {
      // (To the thousandth, as it goes over the wire: the place that is checked is the very place that is asked for.)
      const at = { x: Math.round((rng() * 2 - 1) * feltHw(view.players.length) * 1000) / 1000, y: Math.round((rng() * 2 - 1) * 1000) / 1000 };
      const d = Math.hypot(at.x / feltHw(view.players.length), at.y);
      if (d < nearest && feltFree(view, at)) [best, nearest] = [at, d];
    }
    return { k: 'felt', x: best.x, y: best.y };
  };

  // a
  if (!nertz) return acted({ k: 'nertz' });
  // b
  const finished = view.slots.findIndex((pile) => completedBy(pile) === seat);
  if (finished >= 0) return acted({ k: 'clear', slot: finished });
  if (me.draw) return null;
  // c to g: every move it could make, in priority order. Each is looked at in turn until one is noticed and taken;
  // the ones below it are not looked at, so not overlooked either. One it overlooked before stays overlooked unless it
  // comes to see it now (`release`); one it looks at and does not notice is overlooked from now on.
  type Option = { key: string; always: boolean; focus: number; take: () => { intent: Intent; memory: BotMemory } };
  const options = candidates(view, seat)
    .filter((c) => !(c.kind === 'run' && memory.last?.cardId === c.card.id && memory.last.from === c.to!.i)) // never undo its own last move
    .map(
      (c): Option => ({
        key: c.key,
        always: !c.to && ace(c.card),
        focus: focus[c.kind],
        take: () => acted(c.to ? move(c.card, c.to, c.count) : move(c.card, slotFor(c.card)!), c.from === undefined ? null : { cardId: c.card.id, from: c.from }),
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
  // h
  if (me.stuck) return me.stock.length + me.waste.length > 0 ? { intent: { k: 'draw' }, memory } : null;
  // From any point, this many draws (one per group, and one to turn the waste over) bring the stock and waste back to
  // the same state: every waste top has been seen.
  const cycle = Math.ceil(me.stock.length / DRAW_COUNT) + Math.ceil(me.waste.length / DRAW_COUNT) + 1;
  if (memory.draws >= cycle || cycle === 1) {
    // Before saying stuck, it looks the whole table over properly: nothing it overlooked stays overlooked.
    if (!fresh && memory.blind.length > 0) return chooseIntent(view, seat, { ...memory, blind: [] }, rng, observance, release, focus, true);
    return { intent: { k: 'stuck', on: true }, memory: { ...memory, draws: 0 } };
  }
  return { intent: { k: 'draw' }, memory: { ...memory, draws: memory.draws + 1 } };
}
