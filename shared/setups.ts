// The set-ups for trying things out (never in production): a deal or a round in play rearranged into one that shows
// something at once (`?deal=`, `?screen=`: README, "Trying things out"). Pure, like the engine, and no part of the rules:
// only the server's aids (server/aids.ts) call them.
import { isHidden, KING, piled, SUITS } from './engine';
import type { SetUp } from './protocol';
import { openPlace, tiltAt } from './table';
import type { AnyCard, Card, CentrePile, GameState, PlayerState, Suit } from './types';

/**
 * For trying things out (never in production): what each set-up puts on top of each hand's piles (`nertz`, or a work
 * pile by number), and how many cards it leaves in the nertz pile (the rest go under the stock).
 */
const SET_UP_TOPS: Record<SetUp, { tops: [pile: 'nertz' | number, suit: Suit, rank: number][]; nertz?: number }> = {
  // An Ace to put down and a 2 to put on it, twice over.
  aces: { tops: [[0, 'S', 1], [1, 'S', 2], [2, 'H', 1], [3, 'H', 2]] },
  // Everyone's Ace of spades is up, and their 2 of spades waits on their nertz pile: once two of the Aces are down, each 2 has two piles to go to.
  'two-piles': { tops: [[0, 'S', 1], ['nertz', 'S', 2]] },
  // Two Aces left in the nertz pile: put them down and call.
  out: { tops: [['nertz', 'D', 1], ['nertz', 'C', 1]], nertz: 2 },
  // A King of spades up, and the nertz pile from the Queen down to the Ace in alternate colours: play it all onto the King, the longest work pile there is.
  run: { tops: [[0, 'S', 13], ...Array.from({ length: 12 }, (_, i): ['nertz', Suit, number] => ['nertz', i % 2 ? 'S' : 'H', 12 - i])] },
};

/**
 * A freshly dealt round (`deal`) rearranged into a set-up: within each hand, each card the set-up names is swapped
 * onto the top it names (for several on one pile, the first named on top and the next under it), and the card that
 * lay there goes where it came from. Everything else stays as dealt.
 */
export function setUpDeal(state: GameState, name: SetUp): GameState {
  const { tops, nertz: left } = SET_UP_TOPS[name];
  const players = state.players.map((p): PlayerState => {
    const nertz = [...p.nertz];
    const work = p.work.map((w) => ({ ...w, cards: [...w.cards] }));
    const stock = [...p.stock];
    const piles = [nertz, ...work.map((w) => w.cards), stock];
    const placed = new Map<AnyCard[], number>();
    for (const [at, suit, rank] of tops) {
      const to = at === 'nertz' ? nertz : work[at]!.cards;
      const i = to.length - 1 - (placed.get(to) ?? 0);
      placed.set(to, (placed.get(to) ?? 0) + 1);
      const is = (c: AnyCard) => !isHidden(c) && c.suit === suit && c.rank === rank;
      const from = piles.find((pile) => pile.some(is))!;
      const j = from.findIndex(is);
      [to[i], from[j]] = [from[j]!, to[i]!];
    }
    const under = left === undefined ? [] : nertz.splice(0, nertz.length - left);
    return { ...p, nertz, work, stock: [...under, ...stock] };
  });
  return { ...state, players };
}

/** For trying things out (`setUpMiddle`): `seat`'s cards of `suit` from the Ace up to `top`, as one pile. */
type Run = { seat: number; suit: Suit; top: number };

/**
 * For trying things out (never in production, server/aids.ts `screen`): a round in play rearranged so that the middle
 * holds the `centre` piles (each where a new pile may next go, in turn; one there is no room for is left out) and the
 * tray the `tray` piles (each up to its King). Their cards come out of wherever they lay in the hands, the gaps they
 * leave filled from the stock while it lasts (the waste goes back onto it).
 */
function setUpMiddle(state: GameState, centre: readonly Run[], tray: readonly Run[]): GameState {
  const n = state.players.length;
  const cardsOf = ({ seat, suit, top }: Run): Card[] => {
    const p = state.players.find((q) => q.seat === seat)!;
    const all = [...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.stock, ...p.waste].filter((c): c is Card => !isHidden(c) && c.suit === suit && c.rank <= top);
    return all.sort((a, b) => a.rank - b.rank);
  };
  const slots = [...state.slots];
  const placed = centre.filter((run) => {
    const at = slots.includes(null) ? openPlace(piled(slots), n, state.roomy) : null;
    if (at) slots[slots.indexOf(null)] = { cards: cardsOf(run) as CentrePile['cards'], at: { ...at, r: tiltAt(at) } };
    return at !== null;
  });
  const runs = [...placed, ...tray];
  const gone = (c: AnyCard) => !isHidden(c) && runs.some((r) => r.seat === c.owner && r.suit === c.suit && c.rank <= r.top);
  const players = state.players.map((p): PlayerState => {
    // A card taken out of the nertz pile or a work pile has its place filled from the stock, while the stock lasts.
    const stock = [...p.stock, ...p.waste].filter((c) => !gone(c));
    const refill = (cards: AnyCard[]): AnyCard[] => cards.flatMap((c) => (!gone(c) ? [c] : stock.length ? [stock.pop()!] : []));
    const work = p.work.map((w) => {
      const cards = refill(w.cards);
      return { cards, down: Math.max(0, Math.min(w.down, cards.length - 1)) };
    });
    return { ...p, nertz: refill(p.nertz), work, stock, waste: [], holding: null, draw: null };
  });
  return { ...state, players, slots, tray: [...state.tray, ...tray.map(cardsOf)] };
}

/**
 * For trying things out (`setUpMiddle`): `seat` has just put the King on a pile of its own spades in the middle (to be
 * carried to the tray before anything else), and the tray already holds `tray` finished piles: hearts, then diamonds,
 * of each hand in turn (at most two each).
 */
export function setUpFinished(state: GameState, seat: number, tray: number): GameState {
  const n = state.players.length;
  const trayed = Array.from({ length: Math.min(tray, 2 * n) }, (_, i): Run => ({ seat: state.players[i % n]!.seat, suit: (['H', 'D'] as const)[Math.floor(i / n)]!, top: KING }));
  return setUpMiddle(state, [{ seat, suit: 'S', top: KING }], trayed);
}

/**
 * For trying things out (`setUpMiddle`): a round well under way. The clubs of the first three hands are finished in the
 * tray (of the first two in `variant` 1, the first in 2), and every other suit of every hand lies in the middle, run up
 * from its Ace to somewhere between the 2 and the 9: to other cards in each `variant`, so that rounds set up so differ.
 */
export function setUpBusy(state: GameState, variant = 0): GameState {
  const tray = state.players.slice(0, 3 - (variant % 3)).map((p): Run => ({ seat: p.seat, suit: 'C', top: KING }));
  // (A suit at a time, round the hands: the middle a mix of everyone's, as play leaves it.)
  const centre = SUITS.flatMap((suit, k) =>
    state.players.flatMap((p, i): Run[] => (tray.some((t) => t.seat === p.seat && t.suit === suit) ? [] : [{ seat: p.seat, suit, top: 2 + ((5 * i + 3 * k + 7 * variant) % 8) }])),
  );
  return setUpMiddle(state, centre, tray);
}

/**
 * For trying things out (server/aids.ts `screen`): a round just opened, rearranged so that no hand can do anything,
 * and the hands at `said` (the bots) have said they are stuck. Each hand's work piles show the red Kings and Queens,
 * and its nertz top and stock hold nothing that goes on them or in the middle: the cards that could (every Ace, the
 * black Queens and Jacks, the 2 of spades) lie under the nertz pile's top. Face-down cards stay as many as dealt. Only
 * `seat`'s Ace of spades is a way out: on top of its nertz pile (`jam`), the one move at the table, after which
 * nobody can move; or in its stock where no draw of three shows it until the stock is turned over and its top card
 * goes to the bottom (`stuck`; `resolveStuck`), so that a reshuffle frees it.
 */
export function setUpStuck(state: GameState, seat: number, ace: 'jam' | 'stuck', said: readonly number[]): GameState {
  const players = state.players.map((p): PlayerState => {
    const cards = [...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.stock, ...p.waste].filter((c): c is Card => !isHidden(c));
    const take = (suit: Suit, rank: number): Card => cards.splice(cards.findIndex((c) => c.suit === suit && c.rank === rank), 1)[0]!;
    const out = take('S', 1);
    const tops = [take('H', 13), take('D', 13), take('H', 12), take('D', 12)];
    const live = [take('S', 2), take('H', 1), take('D', 1), take('C', 1), take('S', 12), take('C', 12), take('S', 11), take('C', 11)];
    const work = p.work.map((w, i) => ({ cards: [...cards.splice(0, w.down), tops[i]!], down: w.down }));
    const n = p.nertz.length;
    if (p.seat !== seat) return { ...p, nertz: [out, ...live, ...cards.splice(0, n - live.length - 1)], work, stock: cards, waste: [], stuck: said.includes(p.seat) };
    if (ace === 'jam') return { ...p, nertz: [...live, ...cards.splice(0, n - live.length - 1), out], work, stock: cards, waste: [] };
    const nertz = [...live, ...cards.splice(0, n - live.length)];
    // Draws of three turn up the stock's 3rd card from the top, its 6th, ... and its bottom one: never its 4th, until a
    // reshuffle puts its top card at the bottom and makes that its 3rd.
    cards.splice(cards.length - 3, 0, out);
    return { ...p, nertz, work, stock: cards, waste: [] };
  });
  return { ...state, players };
}
