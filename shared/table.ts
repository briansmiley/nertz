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
// (`cardSize`). So what a pile covers is the same rectangle on every screen,
// and the rules for putting one down are simply what everyone sees:
//  - two piles CLASH if their cards, with a small gap between, would overlap;
//  - a pile is ON THE TABLE if its whole card lies on the felt, tilted as far as a pile ever is (`tiltRoom`).
// A pile lies wherever its Ace was put down, as long as it keeps to those rules.
import { clamp, round3 } from './numbers';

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
/** The share of the felt that the cards of a full table (four piles per player) cover. */
const COVER = 0.3;
/** How much wider a roomy table's cards are than those of a full one: a round seldom has all its piles out at once. */
const LARGER = 1.2;
const seatsOf = (n: number): number => Math.max(2, Math.min(10, Math.round(n) || 2));

/**
 * Half the width of the felt of a table for `n` players. Up to three, nobody sits at the sides and the felt is wide.
 * From four on there are hands to the left and right of it: the felt is squarer, so that it can be taller on a screen
 * (and its cards larger) in the room they leave.
 */
export const feltHw = (n: number): number => (seatsOf(n) >= 4 ? 2.2 : TABLE.hw);
/** The area of the felt. */
const area = (n: number): number => 4 * feltHw(n) - (4 - Math.PI) * TABLE.corner ** 2;

/**
 * The widest a card ever is, however few the players: such that a row of piles
 * put down roughly along the middle of the felt (a card and a half and the gap
 * come to 0.9 of half its height) still leaves room for a pile above every one
 * of them and below. Larger, and one careless row would use up the table.
 */
const WIDEST = 0.4;

/**
 * What a card covers of a table for `n` players. The more players, the more
 * piles and the smaller the cards: sized so that all four piles per player
 * (every Ace in the round) together cover the same modest share of the felt,
 * which leaves room for every one of them even when they are put down
 * carelessly (shared/table.test.ts measures it).
 *
 * That is the size of a table that has filled up. A round seldom gets that far, so it starts out `roomy`
 * (`GameState.roomy`): its cards `LARGER` (as far as `WIDEST`), until places for piles that size run short
 * (`staysRoomy`). The cards are the smaller size from then on: every pile still lies clear of the others and on the
 * felt (smaller cards only leave more room), and there is room again for the rest.
 */
export function cardSize(n: number, roomy: boolean): { w: number; h: number } {
  const full = Math.sqrt((COVER * area(n)) / (4 * seatsOf(n) * CARD_RATIO));
  const w = Math.min(WIDEST, full * (roomy ? LARGER : 1));
  return { w, h: w * CARD_RATIO };
}

/** The clear felt kept between two piles of a table for `n` players, in table units. */
export const pileGap = (n: number, roomy: boolean): number => GAP * cardSize(n, roomy).w;

/** How far `p` is outside the felt of a table for `n` players (negative: that far inside its edge). */
export function offFelt(p: Pt, n: number): number {
  const x = Math.abs(p.x) - (feltHw(n) - TABLE.corner);
  const y = Math.abs(p.y) - (1 - TABLE.corner);
  return Math.hypot(Math.max(x, 0), Math.max(y, 0)) + Math.min(Math.max(x, y), 0) - TABLE.corner;
}

/** Would piles at `a` and `b` touch, or leave less than the gap between their cards? */
export function clash(a: Pt, b: Pt, n: number, roomy: boolean): boolean {
  const { w, h } = cardSize(n, roomy);
  const gap = GAP * w;
  return Math.abs(b.x - a.x) < w + gap && Math.abs(b.y - a.y) < h + gap;
}

/** The most a pile is ever tilted, either way, in degrees (`tiltAt`). */
const TILT = 2.5;

/**
 * How far in from the edge of the felt the corners of an upright card are kept, so that the card, tilted as far as a
 * pile ever is, still lies on the felt: as far as that tilt moves its corners, the points of it farthest from its middle.
 */
export function tiltRoom(n: number, roomy: boolean): number {
  const { w, h } = cardSize(n, roomy);
  return Math.hypot(w, h) * Math.sin((TILT * Math.PI) / 360);
}

/** Does a pile at `p` lie on the table: all four corners of its card on the felt, `tiltRoom` in from its edge? */
export function onTable(p: Pt, n: number, roomy: boolean): boolean {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  const { w, h } = cardSize(n, roomy);
  // The felt is convex and the same in all four quarters: the corner farthest from the middle decides.
  return offFelt({ x: Math.abs(p.x) + w / 2, y: Math.abs(p.y) + h / 2 }, n) <= 1e-9 - tiltRoom(n, roomy);
}

/** Repeatable noise in [-1, 1) from two integers. */
function noise(i: number, salt: number): number {
  let t = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (((t ^ (t >>> 14)) >>> 0) / 2147483648) - 1;
}

/** The tilt of a pile started at `p`: a degree or two, the same for everyone. */
export const tiltAt = (p: Pt): number => round3(noise(Math.round(p.x * 1000), Math.round(p.y * 1000)) * TILT);

/** Candidate places for a new pile, the middle of the table first. */
const scanOf = (n: number): readonly Pt[] => {
  const hw = feltHw(n);
  const step = 0.05;
  const pts: Pt[] = [];
  for (let i = -Math.floor(hw / step); i * step <= hw; i++) for (let j = -Math.floor(1 / step); j * step <= 1; j++) pts.push({ x: round3(i * step), y: round3(j * step) });
  const from = (p: Pt) => Math.hypot(p.x / hw, p.y);
  return pts.filter((p) => offFelt(p, n) < 0).sort((a, b) => from(a) - from(b));
};
const SCANS = [2, 3, 4, 5, 6, 7, 8, 9, 10].map(scanOf);
const scan = (n: number): readonly Pt[] => SCANS[seatsOf(n) - 2]!;

/** May a new pile go at `p`, given the piles already `placed`? On the table, and clear of every one of them. */
export const roomAt = (p: Pt, placed: readonly Pt[], n: number, roomy: boolean): boolean => onTable(p, n, roomy) && !placed.some((q) => clash(p, q, n, roomy));

/**
 * Some place where a new pile may go (the nearest to the middle of a fixed set
 * of candidates), or null when none of them is clear: the table is full.
 * Deterministic.
 */
export function openPlace(placed: readonly Pt[], n: number, roomy: boolean): Pt | null {
  return scan(n).find((p) => roomAt(p, placed, n, roomy)) ?? null;
}

/** How many more piles of the larger size per player a roomy table keeps places for (`staysRoomy`). */
const SPARE = 2;

/**
 * Do the middle's cards stay the larger size with the piles `placed`? While the felt still has places for SPARE more
 * piles per player of that size, counted as if put down tidily (each the clear one nearest the middle, as `openPlace`
 * has them). With fewer, what room is left is in a few gaps far apart, and an Ace let go would often find none near:
 * the cards step down while there is still room, not once there is none. Deterministic, and it stops counting as
 * soon as it has counted enough.
 */
export function staysRoomy(placed: readonly Pt[], n: number): boolean {
  const all = [...placed];
  for (const p of scan(n)) if (roomAt(p, all, n, true) && all.push(p) - placed.length >= SPARE * seatsOf(n)) return true;
  return false;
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

/**
 * The nearest place to `p` where a pile lies on the table (`onTable`), or null if `p` is one already. Where a card's
 * middle may be is the felt drawn in by `tiltRoom` and then half a card each way, with the felt's corners, that much
 * tighter (`roundedEdge`). (A thousandth in from that edge, so that rounding to thousandths keeps it on.)
 */
export function ontoTable(p: Pt, n: number, roomy: boolean): Pt | null {
  if (onTable(p, n, roomy)) return null;
  const { w, h } = cardSize(n, roomy);
  const m = tiltRoom(n, roomy) + 0.002;
  const q = roundedEdge(p, feltHw(n) - m - w / 2, 1 - m - h / 2, TABLE.corner - m);
  return { x: round3(q.x), y: round3(q.y) };
}

/**
 * The place nearest `p` where a new pile may go given the piles already `placed` (`p` itself if it is clear), however
 * far, or null when there is none: the table is full. Exact, not a search of a grid, so that a gap barely wider than a
 * card is found from wherever it is aimed at. Deterministic.
 */
export function roomNear(p: Pt, placed: readonly Pt[], n: number, roomy: boolean): Pt | null {
  // A pile's middle may be anywhere within the edge `ontoTable` brings it to, and outside every pile's card grown by a
  // card and the gap. So the nearest such point is `p`, or lies on one of those lines: straight across from `p`, or
  // where two of them meet. (A thousandth further out from each pile, so that rounding to thousandths keeps it clear.)
  const { w, h } = cardSize(n, roomy);
  const [dx, dy] = [w + GAP * w + 0.001, h + GAP * w + 0.001];
  const m = tiltRoom(n, roomy) + 0.002; // in from the felt's edge as far as `ontoTable` keeps a pile, tilt and all
  const [X, Y, r] = [feltHw(n) - m - w / 2, 1 - m - h / 2, TABLE.corner - m];
  const xs = [p.x, -X, X, ...placed.flatMap((q) => [q.x - dx, q.x + dx])];
  const ys = [p.y, -Y, Y, ...placed.flatMap((q) => [q.y - dy, q.y + dy])];
  // (Within that edge, corners and all, even where the felt would let a card a hair further out: so that the place
  // follows `p` smoothly round a corner, as `ontoTable`'s does.)
  const inside = (q: Pt): boolean => Math.hypot(Math.max(0, Math.abs(q.x) - X + r), Math.max(0, Math.abs(q.y) - Y + r)) <= r + 1e-9;
  let [best, least]: [Pt | null, number] = [null, Infinity];
  const consider = (t: Pt): void => {
    const q = { x: round3(t.x), y: round3(t.y) };
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d < least && inside(t) && roomAt(q, placed, n, roomy)) [best, least] = [q, d];
  };
  // The edge's round corners: straight out from `p`, and where each line meets them. (`a` along one axis, the corner's
  // middle `c` along it and `k` across: how far across the corner reaches there.)
  consider(roundedEdge(p, X, Y, r));
  const arc = (a: number, c: number, k: number): number[] => (Math.abs(a) > c && Math.abs(a) - c <= r ? [k + Math.sqrt(r ** 2 - (Math.abs(a) - c) ** 2)] : []);
  for (const x of xs) for (const y of arc(x, X - r, Y - r)) [y, -y].forEach((y) => consider({ x, y }));
  for (const y of ys) for (const x of arc(y, Y - r, X - r)) [x, -x].forEach((x) => consider({ x, y }));
  // Where two lines cross, nearest `p` first along each, no further than the nearest found so far.
  const out = (c: number) => (a: number, b: number) => Math.abs(a - c) - Math.abs(b - c);
  xs.sort(out(p.x));
  ys.sort(out(p.y));
  for (const x of xs) {
    if (Math.abs(x - p.x) > least + 0.001) break;
    for (const y of ys) {
      if (Math.abs(y - p.y) > least + 0.001) break;
      consider({ x, y });
    }
  }
  return best;
}
