// What the tests build their tables from: seeded generators, a round in play, a rigged hand, a pile in the middle, a
// whole table built by hand, the intents, and a room as one window sees it. For tests only: imported by *.test.ts files
// and server/testkit.ts.
import { expect } from 'vitest';
import { applyIntent, calledBy, canDrop, completedBy, deal, DRAW_COUNT, emptied, finishDeal, finishedOn, grab, hasOpened, inGrace, isComplete, isHidden, isLive, isOver, KING, landsAt, legalDrops, mustClear, NERTZ_SIZE, openPlay, piled, stacksOn, startCountdown, SUITS, viewFor, wentOut, type Rng } from './engine';
import { PLAIN_LOOK, SLOTS_PER_PLAYER, WORK_PILES } from './protocol';
import { MAX_PLAYERS } from './protocol';
import { mulberry32 } from './numbers';
import { placeNear, places, type Spot } from './table';
import type { AnyCard, Card, CentrePile, GameState, Intent, PileRef, PlayerState, RoomView, Sent, Suit, WorkPile } from './types';

// ---------------------------------------------------------------- seeded generators
// `seeded` is the one to use. `lcg` is left only for the tests that still call it: none hangs on the numbers it draws.

/** mulberry32. */
export const seeded: (seed: number) => Rng = mulberry32;

/** A linear congruential generator (Numerical Recipes' constants). */
export function lcg(seed: number): Rng {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

// ---------------------------------------------------------------- rounds

/** Seats 0 to `n` - 1. */
export const seats = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
/** Walks a round through its opening to `play`: the deal over, the dealer's Start pressed, the count done. */
export const toPlay = (s: GameState): GameState => openPlay(startCountdown(finishDeal(s)));
/** A round dealt and in play. (The deal and the opening have their own tests.) */
export const inPlay = (seats: readonly number[], rng: Rng): GameState => toPlay(deal(seats, rng));

/** A card by suit and rank: 'S1' is the Ace of spades, 'D13' the King of diamonds. */
export type Face = `${Suit}${number}`;
const is = (face: Face) => (c: AnyCard): c is Card => !isHidden(c) && c.suit === face[0] && c.rank === Number(face.slice(1));

/**
 * `g` with every player's hand rigged: their work piles single face-up cards, the given four; the waste the given
 * cards; the nertz pile the next 13 of what is left (none for the seats in `emptyNertz`); the stock the rest.
 */
export function rig(g: GameState, hand: { work: [Face, Face, Face, Face]; waste?: Face[]; emptyNertz?: readonly number[] }): GameState {
  return {
    ...g,
    players: g.players.map((p) => {
      const cards = [...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.stock, ...p.waste] as Card[];
      const take = (face: Face) => {
        const i = cards.findIndex(is(face));
        if (i < 0) throw new Error(`rig: no ${face} left in seat ${p.seat}'s hand`);
        return cards.splice(i, 1)[0]!;
      };
      const work = hand.work.map((f): WorkPile => ({ cards: [take(f)], down: 0 }));
      const waste = (hand.waste ?? []).map(take);
      const nertz = hand.emptyNertz?.includes(p.seat) ? [] : cards.splice(0, 13);
      return { ...p, work, nertz, stock: cards, waste, draw: null, holding: null };
    }),
  };
}

/** `suit` from rank `from` to rank `to`, one by one, as faces: run('S', 13, 1) is the spades from the King down to the Ace. */
export const run = (suit: Suit, from: number, to: number): Face[] =>
  Array.from({ length: Math.abs(from - to) + 1 }, (_, i) => `${suit}${from + (to < from ? -i : i)}` as Face);

/**
 * `g` with `seat`'s nertz pile exactly `faces`, bottom first (the last is its top), taken from its nertz pile and
 * stock; whatever else was in its nertz pile goes under its stock. A deal that leaves a run to be played out.
 */
export function nertzOf(g: GameState, seat: number, faces: readonly Face[]): GameState {
  return {
    ...g,
    players: g.players.map((p) => {
      if (p.seat !== seat) return p;
      const cards = [...p.nertz, ...p.stock] as Card[];
      const nertz = faces.map((face) => {
        const i = cards.findIndex(is(face));
        if (i < 0) throw new Error(`nertzOf: no ${face} in seat ${seat}'s nertz pile or stock`);
        return cards.splice(i, 1)[0]!;
      });
      return { ...p, nertz, stock: cards };
    }),
  };
}

/** `g` with `owner`'s `suit`, Ace up to `upTo`, taken from wherever it lies in their hand and lying in slot `i`. */
export function withPile(g: GameState, i: number, owner: number, suit: Suit, upTo: number, at: Spot = placeNear({ x: 0, y: 0 }, piled(g.slots), g.players.length)!): GameState {
  const p = g.players.find((q) => q.seat === owner)!;
  const mine = (c: AnyCard): c is Card => !isHidden(c) && c.suit === suit && c.rank <= upTo;
  const cards = [...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.waste, ...p.stock].filter(mine).sort((a, b) => a.rank - b.rank);
  expect(cards).toHaveLength(upTo);
  const rest = <T extends AnyCard>(pile: T[]) => pile.filter((c) => !mine(c));
  return {
    ...g,
    players: g.players.map((q) => (q === p ? { ...q, nertz: rest(q.nertz), work: q.work.map((w) => ({ ...w, cards: rest(w.cards) })), waste: rest(q.waste), stock: rest(q.stock) } : q)),
    slots: g.slots.map((s, k) => (k === i ? { cards: [cards[0]!, ...cards.slice(1)], at } : s)),
  };
}

// ---------------------------------------------------------------- tables built by hand

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

/**
 * A card of `owner`'s deck by suit and rank, the rank by number or by name: 'H5', 'SA' or 'S1', 'DK' or 'D13'. Its id
 * names it as it is called, after its owner: '0:H5', '0:SA', '0:DK'.
 */
export function card(face: string, owner = 0): Card {
  const suit = face[0] as Suit;
  const name = face.slice(1);
  const rank = RANKS.includes(name) ? RANKS.indexOf(name) + 1 : Number(name);
  if (!SUITS.includes(suit) || !Number.isInteger(rank) || rank < 1 || rank > 13) throw new Error(`no card ${face}`);
  return { id: `${owner}:${suit}${RANKS[rank - 1]}`, owner, suit, rank };
}
/** Cards by face, bottom first: 'C9 H6', or ['C9', 'H6']. */
export const cards = (faces: string | readonly string[] = [], owner = 0): Card[] =>
  (typeof faces === 'string' ? faces.split(' ').filter(Boolean) : faces).map((f) => card(f, owner));
/** A pile for the middle: `owner`'s Ace of the suit of `top`, up to `top`. */
export const pile = (top: string, owner = 0): Card[] => Array.from({ length: card(top).rank }, (_, r) => card(`${top[0]}${r + 1}`, owner));

/** Cards named by face, bottom first: 'C9 H6', or ['C9', 'H6']. */
type Faces = string | readonly string[];
/** A work pile by its cards, all face-up; or by its face-down cards and the face-up run on them. */
type WorkFaces = Faces | { down: Faces; up: Faces };
/** One seat at a table built by hand: each pile named bottom first. The cards not named go where `rest` says (under the stock by default). */
export interface Hand {
  nertz?: Faces;
  work?: readonly WorkFaces[];
  stock?: Faces;
  waste?: Faces;
  stuck?: boolean;
  /** Where the cards not named lie: under the stock (the default), or face-down under work pile `i` (one with cards named in it). */
  rest?: 'stock' | number;
}
/** A pile in the middle: the cards, at the free place nearest the middle, or nearest a given point. */
export type Laid = readonly Card[] | { cards: readonly Card[]; x: number; y: number } | null;

/**
 * A whole round in play, seat `i` holding `hands[i]`: the piles each hand names, `slots` and `tray` in the middle, and
 * every card of every deck somewhere, so it passes `checkInvariants` (it fails here if it does not).
 */
export function table(hands: readonly Hand[], { slots = [], tray = [], ...extra }: { slots?: readonly Laid[]; tray?: readonly Card[][] } & Partial<Omit<GameState, 'players' | 'slots' | 'tray'>> = {}): GameState {
  const n = hands.length;
  if (slots.length > 4 * n) throw new Error(`table: ${slots.length} slots for ${n} seats (at most ${4 * n})`);
  const placed: Spot[] = [];
  const laid = Array.from({ length: 4 * n }, (_, i): CentrePile | null => {
    const s = slots[i] ?? null;
    const [ace, ...more] = s === null ? [] : 'cards' in s ? s.cards : s;
    if (!ace) return null;
    const at = placeNear(s !== null && 'x' in s ? s : { x: 0, y: 0 }, placed, n)!;
    placed.push(at);
    return { cards: [ace, ...more], at };
  });
  const middle = new Set([...laid.flatMap((p) => p?.cards ?? []), ...tray.flat()].map((c) => c.id));
  const players = hands.map((h, seat): PlayerState => {
    const workPile = (w: WorkFaces = []): WorkPile => {
      if (typeof w === 'string' || !('up' in w)) return { cards: cards(w, seat), down: 0 };
      const under = cards(w.down, seat);
      return { cards: [...under, ...cards(w.up, seat)], down: under.length };
    };
    const p = { nertz: cards(h.nertz, seat), work: [0, 1, 2, 3].map((i) => workPile(h.work?.[i])), stock: cards(h.stock, seat), waste: cards(h.waste, seat) };
    const named = new Set([...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.stock, ...p.waste].map((c) => c.id));
    const left = SUITS.flatMap((s) => pile(`${s}13`, seat)).filter((c) => !named.has(c.id) && !middle.has(c.id));
    const under = h.rest ?? 'stock';
    if (under === 'stock') p.stock.unshift(...left);
    else {
      const w = p.work[under]!;
      p.work[under] = { cards: [...left, ...w.cards], down: w.down + left.length };
    }
    return { seat, ...p, draw: null, stuck: h.stuck ?? false, holding: null };
  });
  const state: GameState = { players, status: { at: 'play' }, slots: laid, tray: tray.map((t) => [...t]), reshuffles: 0, ...extra };
  expect(checkInvariants(state)).toBeNull();
  return state;
}

/** Work piles of these cards, every one face-up. */
export const upWork = (piles: readonly AnyCard[][]): WorkPile[] => piles.map((cards) => ({ cards, down: 0 }));
/** How many face-down cards each of `p`'s work piles has. */
export const downs = (p: PlayerState): number[] => p.work.map((w) => w.down);
/** What of `p`'s hand shows, or will once play opens: its nertz pile and the top of each work pile. */
export const faceUps = (p: PlayerState) => ({ seat: p.seat, nertz: p.nertz, tops: p.work.map((w) => w.cards.at(-1)) });

/** The top card of `seat`'s work pile `i`. */
export const workTop = (g: GameState, seat: number, i: number) => g.players.find((p) => p.seat === seat)!.work[i]!.cards.at(-1)!.id;

// ---------------------------------------------------------------- intents

/** `state` once every group whose time has come by `now` (the round's clock) has lain a while: no draw of those is left to call off. For tests that give the engine no clock, by which a group drawn is in flight for good. */
export const landed = (state: GameState, now = Infinity): GameState =>
  isLive(state) && state.players.some((p) => p.draw && now >= landsAt(p.draw)) ? { ...state, players: state.players.map((p) => (p.draw && now >= landsAt(p.draw) ? { ...p, draw: null } : p)) } : state;
/** Random play with no clock: the groups in flight are down (`landed`), or not yet, by chance. */
export const stepDraws = (state: GameState, rng: Rng): GameState => (state.players.some((p) => p.draw) && rng() < 0.5 ? landed(state) : state);
/**
 * `n` cards off `seat`'s stock, by whole draws: each puts its group on the waste in one step, and the group is down
 * (`landed`) before the next. On an empty stock a draw turns the waste over, which counts as one. Throws if a draw is
 * refused, or if `n` ends in the middle of a group.
 */
export function deals(state: GameState, seat: number, n = DRAW_COUNT): GameState {
  let s = state;
  for (let left = n; left > 0; ) {
    const r = applyIntent(s, seat, { k: 'draw' });
    if (!r.ok) throw new Error(`draw refused: ${r.reason}`);
    left -= r.state.players.find((p) => p.seat === seat)!.draw?.n ?? 1;
    if (left < 0) throw new Error(`${n} cards end in the middle of a group`);
    s = landed(r.state);
  }
  return s;
}
type To = PileRef | { k: 'slot'; i: number };
/** `count` is the number of cards lifted: 1 unless a run is being moved. */
export function move(cardId: string, to: PileRef, count?: number): Extract<Intent, { k: 'move' }>;
export function move(cardId: string, to: To, count?: number): Extract<Sent, { k: 'move' }>;
export function move(cardId: string, to: To, count = 1): Sent {
  return { k: 'move', cardId, count, to } as Sent;
}
/** A pile of the middle by its slot, as windows of before SMI-715 name it (`Sent`): handy where a test knows no Ace. `onto` names it as today's do. */
export const slot = (i: number) => ({ k: 'slot' as const, i });
export const onto = (ace: string) => ({ k: 'pile' as const, ace });
export const work = (i: number): PileRef => ({ k: 'work', i });
export const felt = (x: number, y: number): Extract<PileRef, { k: 'felt' }> => ({ k: 'felt', x, y });
export const hold = (cardId: string): Intent => ({ k: 'hold', cardId });

// ---------------------------------------------------------------- random play

/** Every card in `s`, wherever it lies (hidden ones included). */
export const allCards = (s: GameState): AnyCard[] => [
  ...s.players.flatMap((p) => [...p.nertz, ...p.stock, ...p.waste, ...p.work.flatMap((w) => w.cards)]),
  ...s.slots.flatMap((pile) => pile?.cards ?? []),
  ...s.tray.flat(),
];

/** Every move `seat` may make right now, each card with the run on top of it to every place it may go. */
export function legalMoves(s: GameState, seat: number): Intent[] {
  const p = s.players.find((q) => q.seat === seat)!;
  const lifts = [p.nertz.at(-1), p.waste.at(-1), ...p.work.flatMap((w) => w.cards)].flatMap((card) => {
    const lift = card && grab(s, seat, card.id, 0);
    return lift ? [{ id: card.id, count: lift.cards.length }] : [];
  });
  return lifts.flatMap(({ id, count }) => legalDrops(s, seat, id, 0).filter((to) => canDrop(s, seat, id, to, 0)).map((to) => move(id, to, count)));
}

/**
 * How often `randomIntent` sends each kind of intent, as weights. `legal` is a move the view says is legal (to the
 * middle mostly), `felt` one of one's own cards to a random point of the felt, `nonsense` any card at all to anywhere
 * (or a drag of it): almost always refused.
 */
export type Mix = Readonly<Record<'legal' | 'felt' | 'nonsense' | 'hold' | 'release' | 'draw' | 'stuck' | 'end' | 'nertz' | 'clear', number>>;

export const MIXES = {
  /** For the rules: as many drags, wrong moves and nonsense as plays. */
  wild: { legal: 26, felt: 3, nonsense: 14, hold: 18, release: 4, draw: 25, stuck: 4, end: 1, nertz: 5, clear: 4 },
  /** For a table: mostly play, so that rounds move on and the piles in the middle are fought over. No votes to end the round. */
  playing: { legal: 48, felt: 3, nonsense: 6, hold: 8, release: 4, draw: 20, stuck: 3, end: 0, nertz: 3, clear: 5 },
} as const satisfies Record<string, Mix>;

/**
 * What a careless, impatient, slightly dishonest player sends next, going by `view` (theirs, maybe stale, or the whole
 * state): an intent of a kind drawn from `mix`. Whatever the mix, someone with a finished pile waiting mostly clears it
 * (or play would lock up on clear-first), and someone mid-drag often finishes it first. Only looks at what is visible.
 */
export function randomIntent(view: GameState, seat: number, rng: Rng, mix: Mix): Sent {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
  const point = () => Math.round((rng() * 2 - 1) * 1000) / 1000;
  const me = view.players.find((q) => q.seat === seat)!;
  if (mustClear(view, seat) && rng() < 0.7) return { k: 'clear', slot: view.slots.findIndex((pile) => completedBy(pile) === seat) };
  if (me.holding !== null && rng() < 0.4) {
    // On a legal spot (an Ace's one listed place mostly swapped for any point of the felt), back where it was, or on a pile at random.
    const drops = legalDrops(view, seat, me.holding, 0);
    const roll = rng();
    if (drops.length && roll < 0.6) {
      const to = pick(drops);
      return move(me.holding, to.k === 'felt' && rng() < 0.8 ? felt(point(), point()) : to, grab(view, seat, me.holding, 0)!.cards.length);
    }
    return roll < 0.85 ? { k: 'release' } : move(me.holding, slot(Math.floor(rng() * view.slots.length)));
  }
  const mine = [me.nertz.at(-1), me.waste.at(-1), ...me.work.flatMap((w) => w.cards)].filter((x) => x !== undefined);
  let roll = rng() * Object.values(mix).reduce((a, b) => a + b, 0);
  const kind = (Object.keys(mix) as (keyof Mix)[]).find((k) => (roll -= mix[k]) < 0) ?? 'draw';
  switch (kind) {
    case 'legal': {
      const legal = legalMoves(view, seat);
      const toCentre = legal.filter((m) => m.k === 'move' && m.to.k !== 'work');
      return legal.length ? pick(toCentre.length && rng() < 0.8 ? toCentre : legal) : { k: 'draw' };
    }
    case 'felt':
      return mine.length ? move(pick(mine).id, felt(point(), point())) : { k: 'draw' };
    case 'hold': {
      const playable = mine.filter((x) => grab(view, seat, x.id, 0) && legalDrops(view, seat, x.id, 0).length > 0);
      return mine.length ? hold(pick(playable.length && rng() < 0.8 ? playable : mine).id) : { k: 'release' };
    }
    case 'clear': {
      const full = view.slots.flatMap((pile, i) => (pile && isComplete(pile.cards) ? [i] : []));
      return { k: 'clear', slot: full.length && rng() < 0.9 ? pick(full) : Math.floor(rng() * 24) }; // (24: past every table's last slot)
    }
    case 'stuck':
    case 'end':
      return { k: kind, on: rng() < 0.6 };
    case 'release':
    case 'draw':
    case 'nertz':
      return { k: kind };
    case 'nonsense': {
      const everything = allCards(view);
      const own = everything.filter((x) => x.owner === seat);
      const card = rng() < 0.1 ? 'no-such-card' : pick(rng() < 0.8 && own.length ? own : everything).id;
      if (rng() < 0.15) return hold(card);
      const targets: To[] = [slot(23), felt(point(), point()), ...view.slots.map((_, i) => slot(i)), ...[0, 1, 2, 3].map(work)];
      return move(card, pick(targets), 1 + Math.floor(rng() * 3));
    }
  }
}

/** The timeout of a long random run. Each is sized to take a few seconds on one slow core; this is room for a slower one, or a busy one. */
export const FUZZ_MS = 60_000;

/**
 * Runs `trial` on seeds 1, 2, 3, … until, between them, each goal has been reached as many times as `goals` says
 * (a list stands for once each), so that what a random run is meant to cover does not hang on a seed picked by hand.
 * Fails if the first `tries` seeds never get there. Each trial checks what it checks as it goes, and says what it
 * reached through `reached`.
 */
export function untilReached<G extends string>(goals: readonly G[] | Readonly<Record<G, number>>, tries: number, trial: (rng: Rng, reached: (goal: G) => void, seed: number) => void): void {
  const wanted = (Array.isArray(goals) ? Object.fromEntries(goals.map((g) => [g, 1])) : goals) as Record<G, number>;
  const seen = new Map<G, number>();
  const short = () => (Object.keys(wanted) as G[]).filter((g) => (seen.get(g) ?? 0) < wanted[g]);
  for (let seed = 1; seed <= tries; seed++) {
    trial(seeded(seed), (goal) => void seen.set(goal, (seen.get(goal) ?? 0) + 1), seed);
    if (short().length === 0) return;
  }
  expect(short(), `not reached in ${tries} seeds`).toEqual([]);
}

// ---------------------------------------------------------------- the wire

/** `v` as it arrives over the wire. */
export const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The room as `you` see it in the middle of `game`: everyone connected, nothing on the clocks. */
export const roomOf = (game: GameState, you: number, extra: Partial<RoomView> = {}): RoomView => ({
  code: 'ABCD',
  phase: 'playing',
  round: 1,
  me: you,
  seat: you,
  players: game.players.map((p) => ({ id: p.seat, seat: p.seat, name: `p${p.seat}`, connected: true, score: 0, rounds: 0, calls: 0, isHost: p.seat === 0, look: PLAIN_LOOK })),
  seats: { of: MAX_PLAYERS, taken: game.players.length },
  unlisted: false,
  game: viewFor(game, you),
  timerMs: null,
  clock: null,
  paused: null,
  rounds: [],
  testing: false,
  ...extra,
});

const DECK_SIZE = 52;

/**
 * Returns null if the state is well-formed, otherwise a description of the
 * first problem. Checks that every card of every deck is present exactly once,
 * that every pile has a legal shape, and that holds and grace are consistent.
 * Hidden cards (in a view) are counted but their faces are not checked.
 */
export function checkInvariants(state: GameState): string | null {
  const ids = new Set<string>();
  const faces = new Set<string>();
  const perOwner = new Map<number, number>();
  const seats = new Set(state.players.map((p) => p.seat));
  if (seats.size !== state.players.length) return 'duplicate seat';
  const count = (c: AnyCard, where: string): string | null => {
    if (ids.has(c.id)) return `card ${c.id} appears twice (${where})`;
    ids.add(c.id);
    if (!seats.has(c.owner)) return `card ${c.id} has unknown owner ${c.owner}`;
    perOwner.set(c.owner, (perOwner.get(c.owner) ?? 0) + 1);
    if (isHidden(c)) return null;
    if (!SUITS.includes(c.suit) || !Number.isInteger(c.rank) || c.rank < 1 || c.rank > KING) return `card ${c.id} has a bad face`;
    const face = `${c.owner}:${c.suit}${c.rank}`;
    if (faces.has(face)) return `duplicate face ${face} (${where})`;
    faces.add(face);
    return null;
  };
  for (const p of state.players) {
    const at = `seat ${p.seat}`;
    if (p.work.length !== WORK_PILES) return `${at}: expected ${WORK_PILES} work piles`;
    if (p.nertz.length > NERTZ_SIZE) return `${at}: nertz pile too big`;
    const piles: [string, AnyCard[]][] = [['nertz', p.nertz], ['stock', p.stock], ['waste', p.waste]];
    p.work.forEach((w, i) => piles.push([`work ${i}`, w.cards]));
    for (const [name, pile] of piles) {
      for (const c of pile) {
        const bad = count(c, `${at} ${name}`);
        if (bad) return bad;
        if (c.owner !== p.seat) return `${at} ${name}: holds a card owned by seat ${c.owner}`;
      }
    }
    for (const [i, { cards: w, down }] of p.work.entries()) {
      if (!Number.isInteger(down) || down < 0 || down > Math.max(0, w.length - 1)) return `${at} work ${i}: no face-up card on top`;
      // The face-up part must be a run. (A lone top card may be hidden in a predicted view: just turned over, face not yet sent.)
      for (let j = down + 1; j < w.length; j++) {
        const [below, above] = [w[j - 1]!, w[j]!];
        if (isHidden(below) || isHidden(above)) return `${at} work ${i}: face-down card`;
        if (!stacksOn(above, below)) return `${at} work ${i}: not a descending alternating run`;
      }
    }
    if (p.draw && (!Number.isInteger(p.draw.n) || p.draw.n < 1 || p.draw.n > DRAW_COUNT || p.draw.n > p.waste.length || !Number.isFinite(p.draw.at))) return `${at}: bad group in flight`;
    const held = p.holding === null ? null : grab(state, p.seat, p.holding, Infinity); // (taken once it was down: so it is)
    if (p.holding !== null && !held) return `${at}: holding a card they cannot pick up`;
  }
  if (state.slots.length !== SLOTS_PER_PLAYER * state.players.length) return 'wrong number of centre slots';
  for (const [i, pile] of state.slots.entries()) {
    if (!pile) continue;
    const there = (q: Spot) => q.x === pile.at.x && q.y === pile.at.y;
    if (!places(state.players.length).some(there) || state.slots.some((s, j) => j < i && s !== null && there(s.at))) return `slot ${i}: at no place of the table, or at another pile's`;
  }
  const middle: [string, Card[]][] = [...state.slots.map((s, i): [string, Card[]] => [`slot ${i}`, s?.cards ?? []]), ...state.tray.map((s, i): [string, Card[]] => [`tray ${i}`, s])];
  for (const [name, pile] of middle) {
    if (pile.length > KING) return `${name}: too many cards`;
    for (const [j, c] of pile.entries()) {
      const bad = count(c, name);
      if (bad) return bad;
      if (isHidden(c) || c.suit !== pile[0]!.suit || c.rank !== j + 1) return `${name}: not ace-up in suit`;
    }
  }
  if (state.tray.some((pile) => !isComplete(pile))) return 'unfinished pile in the tray';
  if (!Number.isInteger(state.reshuffles) || state.reshuffles < 0) return 'bad count of reshuffles';
  for (const seat of seats) {
    if (perOwner.get(seat) !== DECK_SIZE) return `seat ${seat}: has ${perOwner.get(seat) ?? 0} cards, expected ${DECK_SIZE}`;
  }
  const caller = calledBy(state);
  if (caller !== null && state.players.find((p) => p.seat === caller)?.nertz.length !== 0) return 'nertz called by a seat with cards left';
  if (caller !== null && wentOut(state).join() !== emptied(state).join()) return 'out is not every seat with an empty nertz pile';
  if (!hasOpened(state) && (middle.some(([, pile]) => pile.length > 0) || state.players.some((p) => p.holding !== null || p.waste.length > 0))) {
    return 'play began before the round was open';
  }
  if (state.players.some((p) => p.holding !== null && finishedOn(state, p.seat))) return 'holding a card with a finished pile still to clear';
  if (state.status.at === 'grace') {
    const { calledBy: by, unheard, clock } = state.status;
    if (!Number.isFinite(clock)) return 'a call at no time';
    if (new Set(unheard).size !== unheard.length || unheard.some((s) => s === by || !seats.has(s))) return 'the call waits to be heard where it cannot be';
    if (inGrace(state).length === 0 && unheard.length === 0) return 'grace with nobody holding a card or yet to hear the call';
    for (const p of state.players) {
      if (p.holding !== null && legalDrops(state, p.seat, p.holding, Infinity).length === 0) return `seat ${p.seat}: in grace without a playable held card`;
    }
  }
  if (isOver(state) && state.players.some((p) => p.holding !== null)) return 'a frozen player is holding a card';
  return null;
}
