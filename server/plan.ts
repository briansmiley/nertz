// A bot that plans. Pure, like server/bot.ts, and as fair: it goes by the view a person in its seat is sent, and of
// that only by what a person is shown (its own face-up cards, the top card of its waste, the middle). The faces the view carries
// ahead of time, for the window's own prediction (engine.ts `comingUp`), it does not read.
//
// It looks a few moves ahead over its own hand, where nothing is hidden and nobody else can interfere: every sequence
// of up to `DEPTH` moves is tried on a small model of the hand, each move that gains something is worth its points,
// sooner being better (`SOON_MS`), and the first move of the best sequence is the one it makes. Then it looks again.
import { faceUp, isHidden, isRed } from '../shared/engine';
import { FLIGHT_MS } from '../shared/flight';
import type { AnyCard, Card, GameState } from '../shared/types';

/** How many moves ahead it looks. */
const DEPTH = 3;
/** A gain this far off is worth 1/e of one made now: what makes it take the big, quick gains first. */
const SOON_MS = 3000;
/** A gain this far off is worth 1/e of one made now: what makes it take the big, quick gains first. */
/** What a move gains, in points: a card off the nertz pile (it costs 2 while it lies there), a card in the middle, and a face-down card turned up (no points, but a card more to play). */
const GAIN = { nertz: 2, middle: 1, turned: 0.5 } as const;

/** One move of a plan: `card` (and the `count - 1` cards on it) onto the work pile `to`, or with no `to` out to the middle. `from`: the work pile a run leaves. */
export interface Step {
  card: Card;
  count: number;
  to?: number;
  from?: number;
}

/** A work pile as the model has it: the face-up run, how many lie face-down under it, and whether its top is a card just turned up (nobody knows it yet, so nothing goes on it). */
interface Pile {
  down: number;
  up: readonly Card[];
  shut: boolean;
}

/** The hand, as far as its own moves change it. `nertz`: the top card while it is known. `mid`: how many piles of each suit stand at each height. */
interface Hand {
  nertz: Card | null;
  /** How many cards its nertz pile holds. With none it calls Nertz at once (bot.ts, a), so nothing after that is ever played. */
  left: number;
  /** The top card of the waste while it is known: what is under it is not, until it is the top. */
  waste: Card | null;
  work: readonly Pile[];
  mid: ReadonlyMap<string, number>;
  /** Places left in the middle for a new pile. */
  free: number;
}

const top = <T>(pile: readonly T[]): T | undefined => pile[pile.length - 1];
const fits = (card: Card, pile: Pile): boolean => {
  const onto = top(pile.up);
  return !pile.shut && (onto ? card.rank === onto.rank - 1 && isRed(card.suit) !== isRed(onto.suit) : pile.down === 0);
};
const goesOut = (h: Hand, card: Card): boolean => (card.rank === 1 ? h.free > 0 : (h.mid.get(`${card.suit}${card.rank - 1}`) ?? 0) > 0);

/** `seat`'s hand in `view`, or null if it is not theirs to see. `room`: is there a place on the felt for a new pile? */
function handOf(view: GameState, seat: number, room: boolean): Hand | null {
  const me = view.players.find((p) => p.seat === seat);
  if (!me) return null;
  const known = (c: AnyCard | undefined): Card | null => (c && !isHidden(c) ? c : null);
  const mid = new Map<string, number>();
  for (const pile of view.slots) {
    if (!pile) continue;
    const key = `${pile.cards[0].suit}${pile.cards.length}`;
    mid.set(key, (mid.get(key) ?? 0) + 1);
  }
  return {
    nertz: known(top(me.nertz)),
    left: me.nertz.length,
    // (A group in flight is not there to play yet, and its faces are not shown. Nor is any card under the top one: what
    // lies there is found out when the top is played, as a person finds it out.)
    waste: me.draw ? null : known(top(me.waste)),
    work: me.work.map((w) => ({ down: w.down, up: faceUp(w).filter((c): c is Card => !isHidden(c)), shut: false })),
    mid,
    free: room ? view.slots.filter((s) => s === null).length : 0,
  };
}

interface Tried {
  step: Step;
  gain: number;
  ms: number;
  next: Hand;
}

/** `h` with `card` put on its pile in the middle. */
function out(h: Hand, card: Card): Pick<Hand, 'mid' | 'free'> {
  const mid = new Map(h.mid);
  if (card.rank > 1) mid.set(`${card.suit}${card.rank - 1}`, mid.get(`${card.suit}${card.rank - 1}`)! - 1);
  mid.set(`${card.suit}${card.rank}`, (mid.get(`${card.suit}${card.rank}`) ?? 0) + 1);
  return { mid, free: card.rank === 1 ? h.free - 1 : h.free };
}

/** The work piles with the top `n` cards of pile `i` gone (and, if that leaves only face-down cards, the next turned up: `turned`), and `cards` put on pile `to`, if any. */
function shifted(work: readonly Pile[], i: number, n: number, to?: number): { work: Pile[]; turned: boolean } {
  const from = work[i]!;
  const left = from.up.slice(0, from.up.length - n);
  const turned = left.length === 0 && from.down > 0;
  const moved = from.up.slice(from.up.length - n);
  return {
    work: work.map((p, k) => (k === i ? { down: turned ? from.down - 1 : from.down, up: left, shut: turned } : k === to ? { ...p, up: [...p.up, ...moved] } : p)),
    turned,
  };
}

/** Every move the hand has, with what it gains at once and the hand after. */
function moves(h: Hand): Tried[] {
  const found: Tried[] = [];
  const put = (card: Card, to: number): Pile[] => h.work.map((p, k) => (k === to ? { ...p, up: [...p.up, card] } : p));
  /** The piles a single card should be tried on: each it builds down on, and an empty one only if there is none. */
  const homes = (card: Card): number[] => {
    const all = h.work.flatMap((p, i) => (fits(card, p) ? [i] : []));
    const builds = all.filter((i) => h.work[i]!.up.length > 0);
    return builds.length > 0 ? builds : all.slice(0, 1);
  };
  const { nertz } = h;
  const { waste } = h;
  if (nertz) {
    if (goesOut(h, nertz)) found.push({ step: { card: nertz, count: 1 }, gain: GAIN.nertz + GAIN.middle, ms: FLIGHT_MS.centre, next: { ...h, ...out(h, nertz), nertz: null, left: h.left - 1 } });
    for (const to of homes(nertz)) found.push({ step: { card: nertz, count: 1, to }, gain: GAIN.nertz, ms: FLIGHT_MS.row, next: { ...h, nertz: null, left: h.left - 1, work: put(nertz, to) } });
  }
  if (waste) {
    if (goesOut(h, waste)) found.push({ step: { card: waste, count: 1 }, gain: GAIN.middle, ms: FLIGHT_MS.centre, next: { ...h, ...out(h, waste), waste: null } });
    // (Only where it builds down: an empty pile is the nertz card's.)
    for (const to of homes(waste)) if (h.work[to]!.up.length > 0) found.push({ step: { card: waste, count: 1, to }, gain: 0, ms: FLIGHT_MS.row, next: { ...h, waste: null, work: put(waste, to) } });
  }
  for (const [i, pile] of h.work.entries()) {
    const card = top(pile.up);
    if (card && goesOut(h, card)) {
      const { work, turned } = shifted(h.work, i, 1);
      found.push({ step: { card, count: 1 }, gain: GAIN.middle + (turned ? GAIN.turned : 0), ms: FLIGHT_MS.centre, next: { ...h, ...out(h, card), work } });
    }
    // A run, from any of its cards up, onto another pile. (A whole pile onto an empty one changes nothing: the engine refuses it.)
    for (let j = 0; j < pile.up.length; j++) {
      const first = pile.up[j]!;
      const count = pile.up.length - j;
      const whole = j === 0;
      for (const [to, onto] of h.work.entries()) {
        if (to === i || !fits(first, onto) || (onto.up.length === 0 && whole && pile.down === 0)) continue;
        const { work, turned } = shifted(h.work, i, count, to);
        found.push({ step: { card: first, count, to, from: i }, gain: turned ? GAIN.turned : 0, ms: FLIGHT_MS.row, next: { ...h, work } });
      }
    }
  }
  return found;
}

/** The most that can be gained from `h` in `depth` more moves, `ms` from now. */
function best(h: Hand, depth: number, ms: number): number {
  if (depth === 0 || h.left === 0) return 0;
  let most = 0;
  for (const m of moves(h)) {
    const at = ms + m.ms;
    const worth = m.gain * Math.exp(-at / SOON_MS) + best(m.next, depth - 1, at);
    if (worth > most) most = worth;
  }
  return most;
}

/**
 * The move to make now: the first of the sequence of moves that gains the most, soonest; null if nothing the hand can
 * do in `DEPTH` moves gains anything. `barred`: a move it will not make (its own last run, undone).
 */
export function plan(view: GameState, seat: number, room: boolean, barred: (step: Step) => boolean = () => false): Step | null {
  const hand = handOf(view, seat, room);
  if (!hand) return null;
  let pick: Step | null = null;
  let most = 0;
  for (const m of moves(hand)) {
    if (barred(m.step)) continue;
    const worth = m.gain * Math.exp(-m.ms / SOON_MS) + best(m.next, DEPTH - 1, m.ms);
    if (worth > most) [pick, most] = [m.step, worth];
  }
  return pick;
}
