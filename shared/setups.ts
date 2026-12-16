// The set-ups for trying things out (never in production): a deal or a round in play rearranged into one that shows
// something at once (`?deal=`, `?screen=`, `?setup=`: README, "Trying things out"). Pure, like the engine, and no part of the rules:
// only the server's aids (server/aids.ts) call them.
import { isHidden, isRed, KING, NERTZ_SIZE, piled, SUITS } from './engine';
import { MAX_PLAYERS, MIN_PLAYERS, type SetUp } from './protocol';
import { faceDown } from './settings';
import { openPlace, tiltAt } from './table';
import type { AnyCard, BotLevel, Card, CentrePile, GameState, PlayerState, Suit } from './types';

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

/**
 * For trying things out (`?setup=`): a pile as a set-up code names it, its cards top first, and whether the deal's own
 * lie under them as dealt (`rest`), or nothing does (written `-` after the cards).
 */
export type CodedPile = { cards: { suit: Suit; rank: number }[]; rest: boolean };
/**
 * The piles of a hand a set-up code can name, by the letter it names them with: the nertz pile, the work piles from
 * the left, the waste, the stock, and the middle (each card the top of a pile of this deck's from its Ace).
 */
const PILE_KEYS = ['n', '1', '2', '3', '4', 'w', 's', 'm'] as const;
type PileKey = (typeof PILE_KEYS)[number];
export type CodedHand = Partial<Record<PileKey, CodedPile>>;
/** For trying things out (`?setup=`): a table as a set-up code gives it. One hand is everyone's; several, one each in seat order. */
export type CodedTable = { seated: number; hands: CodedHand[]; level?: BotLevel };

/** The letter after the seat count that says how fast the bots it seats play (`10f`): Slow if none. */
const LEVELS: Record<string, BotLevel> = { s: 'slow', m: 'medium', f: 'fast', x: 'faster', i: 'insane' };

const RANKS = 'A23456789TJQK';
// A rank with no suit (or with *) is all four suits: a link often loses a trailing *.
const CARD = /^(10|[A2-9TJQK])([SHDC*]?)/;

/**
 * For trying things out (README, "Trying things out"): a table set up from a code in the address, `?setup=10_nA`.
 * Parts are separated by `_`: first, if a number, how many sit at the table (two if not said, or one per hand given);
 * then the hands. The number may have a letter after it for how fast the bots it seats play (`LEVELS`). A hand is its piles separated by `.`, each a letter (`PILE_KEYS`) and its cards, top first: a rank
 * (A 2-9 T or 10 J Q K) and a suit (S H D C; none, or `*`, for all four). The deal's own cards lie under them, as many as are
 * dealt there; `-` after the cards, none. Whatever a hand does not name is dealt as usual from the rest of its deck.
 * A bad code is said why (`error`).
 */
export function parseSetup(code: string): CodedTable | { error: string } {
  const parts = code.trim().split('_');
  const head = /^(\d+)([a-z])?$/i.exec(parts[0]!);
  if (head) parts.shift();
  const count = head ? Number(head[1]) : null;
  const letter = head?.[2]?.toLowerCase();
  const level = letter ? LEVELS[letter] : undefined;
  if (letter && !level) return { error: `"${head![0]}": the bots' speed is s, m, f, x or i` };
  const hands: CodedHand[] = [];
  for (const part of parts) {
    const hand: CodedHand = {};
    const seen = new Set<string>();
    for (const field of part ? part.split('.') : []) {
      const key = PILE_KEYS.find((k) => k === field[0]);
      if (!key) return { error: `"${field}": a pile is n, 1 to 4, w, s or m, then its cards` };
      if (hand[key]) return { error: `"${part}": ${key} named twice` };
      let left = field.slice(1).toUpperCase();
      const rest = !left.endsWith('-');
      if (!rest) left = left.slice(0, -1);
      if (!rest && key === 's') return { error: `"${field}": the stock takes every card not laid elsewhere, so no "-"` };
      const cards: CodedPile['cards'] = [];
      while (left) {
        const m = CARD.exec(left);
        if (!m) return { error: `"${left}" in "${field}": not a card (a rank A 2-9 T J Q K, then a suit S H D C, or none for all four)` };
        const rank = m[1] === '10' ? 10 : RANKS.indexOf(m[1]!) + 1;
        cards.push(...(m[2] === '*' || m[2] === '' ? SUITS : [m[2] as Suit]).map((suit) => ({ suit, rank })));
        left = left.slice(m[0].length);
      }
      // (A card in the middle stands for its pile: every card of its suit from the Ace up.)
      for (const { suit, rank } of cards.flatMap((c) => (key === 'm' ? Array.from({ length: c.rank }, (_, r) => ({ ...c, rank: r + 1 })) : [c]))) {
        const name = `${RANKS[rank - 1]}${suit}`;
        if (seen.has(name)) return { error: `"${part}": ${name} twice in one deck` };
        seen.add(name);
      }
      if (key === 'n' && cards.length > NERTZ_SIZE) return { error: `"${field}": a nertz pile holds at most ${NERTZ_SIZE}` };
      const run = cards.every((c, i) => i === 0 || (c.rank === cards[i - 1]!.rank + 1 && isRed(c.suit) !== isRed(cards[i - 1]!.suit)));
      if ('1234'.includes(key) && !run) return { error: `"${field}": a work pile's cards go down a rank at a time in alternate colours` };
      hand[key] = { cards, rest };
    }
    hands.push(hand);
  }
  const seated = count ?? Math.max(MIN_PLAYERS, hands.length > 1 ? hands.length : 0);
  if (seated < MIN_PLAYERS || seated > MAX_PLAYERS) return { error: `${seated} at the table: from ${MIN_PLAYERS} to ${MAX_PLAYERS}` };
  if (hands.length > seated) return { error: `${hands.length} hands for ${seated} at the table` };
  return { seated, hands, ...(level && { level }) };
}

/** A table as its set-up code (`parseSetup`), written out in full: how many at the table, and each card by itself (`T` for 10). */
export const setupCode = ({ seated, hands, level }: CodedTable): string =>
  [
    `${seated}${level ? Object.keys(LEVELS).find((k) => LEVELS[k] === level) : ''}`,
    ...hands.map((hand) =>
      PILE_KEYS.flatMap((k) => {
        const pile = hand[k];
        return pile ? [`${k}${pile.cards.map((c) => `${RANKS[c.rank - 1]}${c.suit}`).join('')}${pile.rest ? '' : '-'}`] : [];
      }).join('.'),
    ),
  ].join('_');

/**
 * For trying things out (server/aids.ts `setUpCoded`): a round just opened, laid out as a set-up code says
 * (`parseSetup`), hand by hand in seat order (one hand given: every hand). The middle's piles first (`setUpMiddle`),
 * then each pile named, with as many of the deal's own under it as are dealt there (face down, under a work pile's),
 * then those not named as dealt; the stock takes whatever is left, under any it names.
 */
export function setUpCoded(state: GameState, { hands }: CodedTable): GameState {
  const handOf = (i: number): CodedHand => (hands.length === 1 ? hands[0]! : (hands[i] ?? {}));
  const runs = state.players.flatMap((p, i) => (handOf(i).m?.cards ?? []).map((c): Run => ({ seat: p.seat, suit: c.suit, top: c.rank })));
  const mid = setUpMiddle(state, runs, []);
  const down = faceDown(state.players.length);
  const players = mid.players.map((p, i): PlayerState => {
    const hand = handOf(i);
    const pool = [...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.stock, ...p.waste].filter((c): c is Card => !isHidden(c));
    // Every card named comes out of the pool first (bottom first, as a pile lies), so that none is dealt under another.
    const named = (key: PileKey): Card[] => (hand[key]?.cards ?? []).map(({ suit, rank }) => pool.splice(pool.findIndex((c) => c.suit === suit && c.rank === rank), 1)[0]!).reverse();
    const tops = { n: named('n'), w: named('w'), s: named('s'), work: (['1', '2', '3', '4'] as const).map(named) };
    const under = (key: PileKey, n: number): Card[] => (hand[key]?.rest === false ? [] : pool.splice(0, Math.max(0, n)));
    const nertz = [...under('n', NERTZ_SIZE - tops.n.length), ...tops.n];
    const work = p.work.map((_, j) => {
      const key = (['1', '2', '3', '4'] as const)[j]!;
      if (!hand[key]) {
        const cards = under(key, down[j]! + 1);
        return { cards, down: Math.max(0, cards.length - 1) };
      }
      const hidden = under(key, down[j]!);
      const cards = [...hidden, ...tops.work[j]!];
      return { cards, down: Math.max(0, Math.min(hidden.length, cards.length - 1)) };
    });
    return { ...p, nertz, work, waste: tops.w, stock: [...pool, ...tops.s] };
  });
  return { ...mid, players };
}
