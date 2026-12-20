import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SLOTS_PER_PLAYER } from './protocol';
import { cardSize, CARD_RATIO, feltHw, offFelt, placeNear, places, TABLE, type Pt, type Spot } from './table';
import { lcg } from './testkit';

const COUNTS = [2, 3, 4, 5, 6, 7, 8, 9, 10];
/** Somewhere in the box round the felt. */
const anywhere = (r: () => number, reach = 1, n = 2): Pt => ({ x: (r() * 2 - 1) * feltHw(n) * reach, y: (r() * 2 - 1) * reach });

/**
 * Is `p` on the felt, worked out the long way: in the cross of the two plain
 * rectangles, or within the radius of a corner's centre.
 */
const onFelt = (p: Pt, n: number): boolean => {
  const [x, y] = [Math.abs(p.x), Math.abs(p.y)];
  const hw = feltHw(n);
  if (x > hw || y > 1) return false;
  if (x <= hw - TABLE.corner || y <= 1 - TABLE.corner) return true;
  return Math.hypot(x - (hw - TABLE.corner), y - (1 - TABLE.corner)) <= TABLE.corner;
};
/** The four corners of the card of a pile at `at`, tilted as it lies. */
const corners = ({ x, y, r }: Spot, n: number): Pt[] => {
  const { w, h } = cardSize(n);
  const [cos, sin] = [Math.cos((r * Math.PI) / 180), Math.sin((r * Math.PI) / 180)];
  return [[-w, -h], [w, -h], [-w, h], [w, h]].map(([a, b]) => ({ x: x + (a! * cos - b! * sin) / 2, y: y + (a! * sin + b! * cos) / 2 }));
};

describe('the felt', () => {
  it('is one wide shape with rounded corners: widest with up to three players, squarer once there are hands at its sides', () => {
    expect(TABLE.corner).toBeGreaterThan(0);
    expect(TABLE.corner).toBeLessThanOrEqual(1);
    for (const n of COUNTS) {
      const hw = feltHw(n);
      expect(hw).toBeGreaterThanOrEqual(2);
      expect(hw).toBeLessThanOrEqual(TABLE.hw); // what a message may name
      if (n > 2) expect(hw).toBeLessThanOrEqual(feltHw(n - 1));
      const r = lcg(n);
      for (let k = 0; k < 4000; k++) {
        const p = anywhere(r, 1.3, n);
        expect(offFelt(p, n) <= 0, `${p.x}, ${p.y}`).toBe(onFelt(p, n));
      }
      // A distance: so far inside in the middle, zero on the edge, so far outside beyond it.
      expect(offFelt({ x: 0, y: 0 }, n)).toBeCloseTo(-1);
      expect(offFelt({ x: hw, y: 0 }, n)).toBeCloseTo(0);
      expect(offFelt({ x: 0, y: -1 }, n)).toBeCloseTo(0);
      expect(offFelt({ x: 0, y: 1.5 }, n)).toBeCloseTo(0.5);
      expect(offFelt({ x: -hw - 2, y: 0 }, n)).toBeCloseTo(2);
      expect(offFelt({ x: hw, y: 1 }, n)).toBeCloseTo(TABLE.corner * (Math.SQRT2 - 1)); // the corner of the box is cut off
    }
    expect(feltHw(2)).toBe(TABLE.hw);
    expect(feltHw(9)).toBe(feltHw(6));
  });
});

describe('the places', () => {
  it('a card is upright, and no larger the more players there are', () => {
    for (const n of COUNTS) {
      const { w, h } = cardSize(n);
      expect(h / w).toBeCloseTo(CARD_RATIO);
      if (n > 2) expect(w).toBeLessThanOrEqual(cardSize(n - 1).w);
    }
    expect([1, 13, NaN].map(cardSize)).toEqual([2, 10, 2].map(cardSize));
  });

  it('are more than a round has piles, each wholly on the felt as it is tilted, the gap between any two', () => {
    for (const n of COUNTS) {
      const { w, h } = cardSize(n);
      const all = places(n);
      expect(all.length, `${n} players`).toBeGreaterThan(SLOTS_PER_PLAYER * n);
      for (const [i, a] of all.entries()) {
        expect(corners(a, n).every((c) => onFelt(c, n)), `${n} players, place ${i}`).toBe(true);
        // (Upright, at least 0.14 of a card's width apart one way or the other.)
        for (const b of all.slice(i + 1)) expect(Math.max(Math.abs(a.x - b.x) - w, Math.abs(a.y - b.y) - h), `${n} players, ${i}`).toBeGreaterThan(0.1399 * w);
      }
    }
  });

  it('are uneven: no two level or squarely one above the other, but a few, and nearly every one tilted its own way', () => {
    for (const n of COUNTS) {
      const all = places(n);
      for (const of of [(p: Spot) => p.x, (p: Spot) => p.y, (p: Spot) => p.r]) expect(new Set(all.map(of)).size, `${n} players`).toBeGreaterThan(all.length * 0.8);
    }
  });

  it('lie in no rows, columns or diagonals, yet evenly: nowhere is a card let go far from one', () => {
    for (const n of COUNTS) {
      const { w, h } = cardSize(n);
      const all = places(n);
      // Lines `2 * PI / hypot(a, b)` of a card apart, across the way (a, b): how far the places keep to them, from 0 to 1 (every one on a line).
      for (let a = -7; a <= 7; a += 0.5) {
        for (let b = 0; b <= 7; b += 0.5) {
          const apart = Math.hypot(a, b);
          if (apart < 2.6 || apart > 7) continue;
          const turns = all.map((p) => (a * p.x) / w + (b * p.y) / h);
          const sum = (f: (v: number) => number): number => turns.reduce((t, v) => t + f(v), 0);
          expect(Math.hypot(sum(Math.cos), sum(Math.sin)) / all.length, `${n} players, lines across ${a}, ${b}`).toBeLessThan(0.65);
        }
      }
      const r = lcg(n);
      for (let k = 0; k < 2000; k++) {
        const p = anywhere(r, 1, n);
        if (!corners({ ...p, r: 0 }, n).every((c) => onFelt(c, n))) continue;
        const at = placeNear(p, [], n)!;
        expect(Math.hypot(at.x - p.x, at.y - p.y), `${n} players, ${p.x}, ${p.y}`).toBeLessThan(1.5 * w);
      }
    }
  });

  it('are where they were: kept tables have piles lying at them', () => {
    const now = createHash('sha256').update(JSON.stringify(COUNTS.map(places))).digest('hex').slice(0, 12);
    expect(now, `a place has moved, and a kept table has its piles at the old ones, where a new pile could lie over one. Put KEPT up, with an upgrade that moves kept piles to the new places (server/room.ts, as UPGRADES[14] did), and then put '${now}' here`).toBe('cd6a72ad82f8');
  });

  it('placeNear is the nearest free one, wherever it is aimed, until there is a pile at every one', () => {
    for (const n of COUNTS) {
      const r = lcg(n);
      const lying: Spot[] = [];
      for (let k = 0; k < places(n).length; k++) {
        const p = anywhere(r, 1.2, n);
        const at = placeNear(p, lying, n)!;
        const far = (q: Pt) => Math.hypot(q.x - p.x, q.y - p.y);
        expect(places(n)).toContain(at);
        expect(lying).not.toContain(at);
        expect(far(at)).toBeCloseTo(Math.min(...places(n).filter((q) => !lying.includes(q)).map(far)));
        lying.push(at);
      }
      expect(placeNear({ x: 0, y: 0 }, lying, n)).toBeUndefined();
    }
  });
});
