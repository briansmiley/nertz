// The table, defined once for everybody. Pure geometry: no IO, no randomness.
//
// TABLE SPACE. The middle of the table is one felt, the same shape and the
// same way up on every screen: a wide rectangle with rounded corners, centre
// (0, 0), reaching to x = ±TABLE.hw and y = ±1, with y pointing down the
// screen. One unit is the same distance in both directions. A centre pile is a
// point of it (the middle of its cards), and that point is drawn at the same
// place of the felt in every window: a client only chooses where on its screen
// the felt goes and how many pixels a unit is (`toScreen` in client/layout.ts).
// Only the seating around the felt differs from window to window: everyone
// sees their own hand at the bottom.
//
// Cards lie upright, and a card is the same share of the felt for everybody
// (`cardSize`). A centre pile lies at one of a fixed set of places (`places`),
// the same for every round of so many players, with the gap between any two of
// them and each wholly on the felt. They are never drawn: an Ace let go over
// the felt starts its pile at the nearest one free (`placeNear`).
import { clamp, mulberry32, round3 } from './numbers';
import { SLOTS_PER_PLAYER } from './protocol';

export interface Pt {
  x: number;
  y: number;
}

/** A pile's place on the table: a point of the felt, and a degree or two of tilt (nobody squares a pile up). */
export interface Spot extends Pt {
  /** Degrees. */
  r: number;
}

/**
 * The felt: half its width at its widest (half its height is always 1) and the radius of its corners. How wide it is
 * depends on how many are playing (`feltHw`): `hw` is the widest it ever is, and what a message may name.
 */
export const TABLE = { hw: 2.8, corner: 0.25 } as const;
/** Height over width of a playing card (client/cards/Face.tsx draws 90 x 126). */
export const CARD_RATIO = 1.4;
/** The clear felt kept between two piles, as a share of a card's width. */
const GAP = 0.14;
/** The share of the felt that the cards of a full table (four piles per player) cover: what leaves room for a place for each of them. */
const COVER = 0.432;
const seatsOf = (n: number): number => clamp(Math.round(n) || 2, 2, 10);

/**
 * Half the width of the felt of a table for `n` players. Up to three, nobody sits at the sides and the felt is wide.
 * From four on there are hands to the left and right of it: the felt is squarer, so that it can be taller on a screen
 * (and its cards larger) in the room they leave.
 */
export const feltHw = (n: number): number => (seatsOf(n) >= 4 ? 2.2 : TABLE.hw);
/** The area of the felt. */
const area = (n: number): number => 4 * feltHw(n) - (4 - Math.PI) * TABLE.corner ** 2;

/** The widest a card ever is, however few the players: three rows of piles fit across the felt, with the gap between them. */
const WIDEST = 0.4;

/** What a card covers of a table for `n` players: the more players, the more piles and the smaller the cards. */
export function cardSize(n: number): { w: number; h: number } {
  const w = Math.min(WIDEST, Math.sqrt((COVER * area(n)) / (SLOTS_PER_PLAYER * seatsOf(n) * CARD_RATIO)));
  return { w, h: w * CARD_RATIO };
}

/** How far `p` is outside the felt of a table for `n` players (negative: that far inside its edge). */
export function offFelt(p: Pt, n: number): number {
  const x = Math.abs(p.x) - (feltHw(n) - TABLE.corner);
  const y = Math.abs(p.y) - (1 - TABLE.corner);
  return Math.hypot(Math.max(x, 0), Math.max(y, 0)) + Math.min(Math.max(x, y), 0) - TABLE.corner;
}

/** Would piles at `a` and `b` touch, or leave less than the gap between their cards? */
function clash(a: Pt, b: Pt, n: number): boolean {
  const { w, h } = cardSize(n);
  const gap = GAP * w;
  return Math.abs(b.x - a.x) < w + gap && Math.abs(b.y - a.y) < h + gap;
}

/** The most a pile is ever tilted, either way, in degrees. */
const TILT = 2.5;

/**
 * How far in from the edge of the felt the corners of an upright card are kept, so that the card, tilted as far as a
 * pile ever is, still lies on the felt: as far as that tilt moves its corners, the points of it farthest from its middle.
 */
function tiltRoom(n: number): number {
  const { w, h } = cardSize(n);
  return Math.hypot(w, h) * Math.sin((TILT * Math.PI) / 360);
}

/** Does a pile at `p` lie on the table: all four corners of its card on the felt, `tiltRoom` in from its edge? */
function onTable(p: Pt, n: number): boolean {
  const { w, h } = cardSize(n);
  // The felt is convex and the same in all four quarters: the corner farthest from the middle decides.
  return offFelt({ x: Math.abs(p.x) + w / 2, y: Math.abs(p.y) + h / 2 }, n) <= 1e-9 - tiltRoom(n);
}

/** The least from one row of places to the next, in heights of a card; and the most from one column to the next, in widths. */
const ROW = 1.15;
const COLUMN = 1.9;
/** How often each place is nudged, and the most it moves at a time, in widths of a card: enough that no line of the start is left. */
const NUDGES = 25;
const NUDGE = 0.5;
/**
 * The seed of the nudges for 2 players, 3, and so on to 10. Most leave a hole or a row somewhere: these were picked, by
 * measure and by eye, for places evenly spread and in no lines. Another size of card or felt wants them picked again.
 */
const SEEDS = [2399, 2399, 1798, 445, 1878, 2325, 1962, 2233, 2359];

/**
 * The places for `n` players: columns across the felt, every other one a place shorter (those at the ends are, clear
 * of the round corners), more places than a round has piles. Then each is nudged at random, never into another nor off
 * the felt, until the columns are gone and the piles look put down by hand. The same for everyone, every time.
 */
function layOut(n: number): readonly Spot[] {
  const { w, h } = cardSize(n);
  const edge = tiltRoom(n) + 0.002; // (so that rounding to thousandths keeps a place on)
  const [X, Y] = [feltHw(n) - edge - w / 2, 1 - edge - h / 2]; // how far from the middle of the felt a place may be
  const rows = 1 + Math.floor((2 * Y) / (ROW * h));
  const count = (cols: number): number => cols * (rows - 0.5) - 0.5;
  let cols = 3;
  while (count(cols) <= SLOTS_PER_PLAYER * n || (2 * X) / (cols - 1) > COLUMN * w) cols += 2;
  const at: Pt[] = [];
  for (let i = 0; i < cols; i++) {
    const high = i % 2 ? rows : rows - 1;
    for (let j = 0; j < high; j++) at.push({ x: round3(X * ((2 * i) / (cols - 1) - 1)), y: round3(((2 * Y) / (rows - 1)) * (j - (high - 1) / 2)) });
  }
  const random = mulberry32(SEEDS[n - 2]!);
  const upTo = (most: number): number => (2 * random() - 1) * most;
  for (let k = 0; k < NUDGES; k++) {
    for (const [i, p] of at.entries()) {
      const q = { x: round3(p.x + upTo(NUDGE * w)), y: round3(p.y + upTo(NUDGE * w)) };
      if (onTable(q, n) && !at.some((o, j) => j !== i && clash(q, o, n))) at[i] = q;
    }
  }
  return at.map((p) => ({ ...p, r: round3(upTo(TILT)) }));
}
/** Laid out the first time they are asked for (not as this file loads: it and protocol.ts load each other). */
const PLACES = new Map<number, readonly Spot[]>();

/**
 * Every place a centre pile may lie on a table for `n` players, with the tilt of a pile there: more of them than a round
 * has piles. Where they are is part of a kept table (its piles lie at them): moving any puts `KEPT` up (server/room.ts),
 * with an upgrade that moves the piles too, or a new one could overlap them.
 */
export function places(n: number): readonly Spot[] {
  const seats = seatsOf(n);
  const known = PLACES.get(seats) ?? layOut(seats);
  PLACES.set(seats, known);
  return known;
}

/** The place nearest `p` with none of the piles `lying` at it, or undefined if there is one at every place. */
export function placeNear(p: Pt, lying: readonly Pt[], n: number): Spot | undefined {
  const far = (q: Pt): number => (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
  return places(n)
    .filter((at) => !lying.some((q) => q.x === at.x && q.y === at.y))
    .reduce<Spot | undefined>((best, at) => (best && far(best) <= far(at) ? best : at), undefined);
}

/**
 * The nearest point to `p` of the edge of a rectangle round the middle of the table, `hw` and `hh` its half width and
 * height, with corners `r` round: `p` brought in to its straight sides, then out by the corner's radius. (`p` itself if
 * it lies within the straight sides.)
 */
export function roundedEdge(p: Pt, hw: number, hh: number, r: number): Pt {
  const c = { x: clamp(p.x, r - hw, hw - r), y: clamp(p.y, r - hh, hh - r) };
  const d = { x: p.x - c.x, y: p.y - c.y };
  const len = Math.hypot(d.x, d.y);
  return len === 0 ? c : { x: c.x + (d.x / len) * r, y: c.y + (d.y / len) * r };
}
