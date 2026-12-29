// The set-ups for trying things out (never in production): a round in play rearranged into one that shows
// something at once (`?setup=`, `?screen=`: README, "Trying things out"). Pure, like the engine, and no part of the rules:
// only the server's aids (server/aids.ts) call them.
import { isHidden, isRed, KING, NERTZ_SIZE, piled, SUITS } from './engine';
import { clamp } from './numbers';
import { MAX_PLAYERS, MIN_PLAYERS } from './protocol';
import { faceDown } from './settings';
import { placeNear } from './table';
import type { AnyCard, BotLevel, Card, CentrePile, GameState, PlayerState, Suit } from './types';

/** For trying things out (`setUpMiddle`): `seat`'s cards of `suit` from the Ace up to `top`, as one pile. */
type Run = { seat: number; suit: Suit; top: number };

/**
 * For trying things out (never in production, server/aids.ts): a round in play rearranged so that the middle
 * holds the `centre` piles (each at the free place nearest the middle, in turn; one there is no slot for is left out) and the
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
    const slot = slots.indexOf(null);
    if (slot >= 0) slots[slot] = { cards: cardsOf(run) as CentrePile['cards'], at: placeNear({ x: 0, y: 0 }, piled(slots), n)! };
    return slot >= 0;
  });
  const runs = [...placed, ...tray];
  const gone = (c: AnyCard) => !isHidden(c) && runs.some((r) => r.seat === c.owner && r.suit === c.suit && c.rank <= r.top);
  const players = state.players.map((p): PlayerState => {
    // A card taken out of the nertz pile or a work pile has its place filled from the stock, while the stock lasts.
    const stock = [...p.stock, ...p.waste].filter((c) => !gone(c));
    const refill = (cards: AnyCard[]): AnyCard[] => cards.flatMap((c) => (!gone(c) ? [c] : stock.length ? [stock.pop()!] : []));
    const work = p.work.map((w) => {
      const cards = refill(w.cards);
      return { cards, down: clamp(w.down, 0, cards.length - 1) };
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
 * For trying things out (a set-up code's `jam` or `stuck`): a round just opened, rearranged so that no hand can do anything,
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
type CodedPile = { cards: { suit: Suit; rank: number }[]; rest: boolean };
/**
 * The piles of a hand a set-up code can name, by the letter it names them with: the nertz pile, the work piles from
 * the one beside it out, the waste, the stock, and the middle (each card the top of a pile of this deck's from its Ace).
 */
const PILE_KEYS = ['n', '1', '2', '3', '4', 'w', 's', 'm'] as const;
type PileKey = (typeof PILE_KEYS)[number];
type CodedHand = Partial<Record<PileKey, CodedPile>>;
/**
 * What a set-up code may say of the whole table in a word, in place of hands: `busy`, a round well under way
 * (`setUpBusy`); `finished`, your King just put on a pile of your spades, with `tray` finished piles in the tray
 * (`finished3`; `setUpFinished`); `jam` and `stuck`, nobody can move (`setUpStuck`); `held`, as `stuck`, and you say you
 * are stuck whenever you have a card in hand (server/aids.ts `stuckInHand`).
 */
export type CodedLayout = { as: 'busy' } | { as: 'jam' | 'stuck' | 'held' } | { as: 'finished'; tray: number };
/**
 * For trying things out (`?setup=`): a table as a set-up code gives it. One hand is everyone's; several, one each in
 * seat order; or none, and the table laid out whole (`laid`). `out`: a bot goes out a moment after play opens.
 * `long`: the bots' names are as long as a name may be. `left`: every other bot has its nertz pile on the left.
 */
export type CodedTable = { seated: number; hands: CodedHand[]; level?: BotLevel; laid?: CodedLayout; out?: true; long?: true; left?: true };

/** The letter after the seat count that says how fast the bots it seats play (`10f`): Slow if none. */
const LEVELS: Record<string, BotLevel> = { s: 'slow', m: 'medium', f: 'fast', x: 'faster', i: 'insane' };

const RANKS = 'A23456789TJQK';
// A rank with no suit (or with *) is all four suits: a link often loses a trailing *.
const CARD = /^(10|[A2-9TJQK])([SHDC*]?)/;
/** A part of a code that is a word, not a hand (none of them reads as one): `finished` may have the tray's piles after it. */
const WORD = /^(?:(out|long|left|busy|jam|stuck|held)|(finished)(\d{0,2}))$/i;

/**
 * For trying things out (README, "Trying things out"): a table set up from a code in the address, `?setup=10_nA`.
 * Parts are separated by `_`: first, if a number, how many sit at the table (two if not said, or one per hand given);
 * then the hands. The number may have a letter after it for how fast the bots it seats play (`LEVELS`). A hand is its piles separated by `.`, each a letter (`PILE_KEYS`) and its cards, top first: a rank
 * (A 2-9 T or 10 J Q K) and a suit (S H D C; none, or `*`, for all four). The deal's own cards lie under them, as many as are
 * dealt there; `-` after the cards, none. Whatever a hand does not name is dealt as usual from the rest of its deck.
 * A part that is a word is no hand: `out`, `long` and `left` (`CodedTable`), which go with anything, and one of `busy`,
 * `finished` (`finished3`: three piles in the tray), `jam`, `stuck` and `held`, which lay the whole table out (`CodedLayout`)
 * and so go with no hands. A bad code is said why (`error`).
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
  const said: Pick<CodedTable, 'laid' | 'out' | 'long' | 'left'> = {};
  for (const part of parts) {
    const word = WORD.exec(part);
    if (word) {
      const name = (word[1] ?? word[2])!.toLowerCase();
      if (name === 'out' || name === 'long' || name === 'left') said[name] = true;
      else if (said.laid) return { error: `"${part}": the table is laid out as ${said.laid.as} already` };
      else said.laid = name === 'finished' ? { as: 'finished', tray: Number(word[3]) } : name === 'busy' ? { as: 'busy' } : { as: name as 'jam' | 'stuck' | 'held' };
      continue;
    }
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
  if (said.laid && hands.some((hand) => Object.keys(hand).length)) return { error: `${said.laid.as} lays out every hand: no hands with it` };
  return { seated, hands, ...(level && { level }), ...said };
}

/**
 * For trying things out (server/aids.ts `setup`): a round just opened, laid out as a set-up code's hands say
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
      return { cards, down: clamp(hidden.length, 0, cards.length - 1) };
    });
    return { ...p, nertz, work, waste: tops.w, stock: [...pool, ...tops.s] };
  });
  return { ...mid, players };
}
