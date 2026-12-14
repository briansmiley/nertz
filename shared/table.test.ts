import { describe, expect, it } from 'vitest';
import { SLOTS_PER_PLAYER } from './protocol';
import { cardSize, CARD_RATIO, clash, feltHw, offFelt, onTable, openPlace, pileGap, roomAt, roomNear, staysRoomy, TABLE, tiltAt, tiltRoom, type Pt, ontoTable } from './table';
import { lcg } from './testkit';

const COUNTS = [2, 3, 4, 5, 6, 7, 8, 9, 10];
/** Somewhere in the box round the felt. */
const anywhere = (r: () => number, reach = 1, n = 2): Pt => ({ x: (r() * 2 - 1) * feltHw(n) * reach, y: (r() * 2 - 1) * reach });

/** A card's rectangle with its middle at `p`, grown by `m` all round. */
const rect = (p: Pt, n: number, roomy: boolean, m = 0) => {
  const { w, h } = cardSize(n, roomy);
  return { l: p.x - w / 2 - m, r: p.x + w / 2 + m, t: p.y - h / 2 - m, b: p.y + h / 2 + m };
};
type R = ReturnType<typeof rect>;
const intersect = (a: R, b: R): boolean => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
/** The four corners of a card at `p`. */
const corners = (p: Pt, n: number, roomy: boolean): Pt[] => {
  const c = rect(p, n, roomy);
  return [{ x: c.l, y: c.t }, { x: c.r, y: c.t }, { x: c.l, y: c.b }, { x: c.r, y: c.b }];
};
/**
 * Is `p` on the felt (at least `m` in from its edge), worked out the long way: in the cross of the two plain
 * rectangles, or within the radius of a corner's centre.
 */
const onFelt = (p: Pt, n: number, m = 0): boolean => {
  const [x, y] = [Math.abs(p.x), Math.abs(p.y)];
  const hw = feltHw(n);
  if (x > hw - m || y > 1 - m) return false;
  if (x <= hw - TABLE.corner || y <= 1 - TABLE.corner) return true;
  return Math.hypot(x - (hw - TABLE.corner), y - (1 - TABLE.corner)) <= TABLE.corner - m;
};
/** The four corners of a card at `p` turned by `deg` degrees about its middle. */
const turned = (p: Pt, n: number, roomy: boolean, deg: number): Pt[] => {
  const [cos, sin] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
  return corners(p, n, roomy).map((c) => ({ x: p.x + (c.x - p.x) * cos - (c.y - p.y) * sin, y: p.y + (c.x - p.x) * sin + (c.y - p.y) * cos }));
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

  it('gives a card the same shape for everyone, smaller the more players there are, never tiny: at the larger size a round starts out with, and at the smaller', () => {
    for (const roomy of [true, false]) for (const n of COUNTS) {
      const { w, h } = cardSize(n, roomy);
      expect(h / w).toBeCloseTo(CARD_RATIO); // one unit is one distance both ways: a card is card-shaped in table space
      expect(pileGap(n, roomy)).toBeGreaterThan(0);
      expect(pileGap(n, roomy)).toBeLessThan(w * 0.2); // a small gap
      if (n > 2) expect(w).toBeLessThanOrEqual(cardSize(n - 1, roomy).w);
      if (n > (roomy ? 4 : 3)) expect(w).toBeLessThan(cardSize(n - 1, roomy).w); // (with four, a roomy card is as wide as it ever is too)
      expect(w).toBeGreaterThan(n > 6 ? 0.2 : 0.25); // more than an eighth of the felt's height (a tenth, at the crowded tables of more than six)
      expect(1.5 * h + pileGap(n, roomy)).toBeLessThanOrEqual(0.9 + 1e-9); // a pile near the middle line leaves room above and below it
    }
    for (const roomy of [true, false]) {
      expect(cardSize(1, roomy)).toEqual(cardSize(2, roomy));
      expect(cardSize(13, roomy)).toEqual(cardSize(10, roomy));
      expect(cardSize(NaN, roomy)).toEqual(cardSize(2, roomy));
    }
  });

  it('a roomy table has cards a fifth wider: from five players on; with four, as wide as a card ever is; with two or three, that already', () => {
    for (const n of COUNTS) {
      const [large, small] = [cardSize(n, true).w, cardSize(n, false).w];
      if (n < 4) expect(large).toBe(small);
      else if (n === 4) expect(large).toBe(cardSize(2, false).w);
      else expect(large / small).toBeCloseTo(1.2);
    }
  });
});

describe('where piles may go', () => {
  it('two piles clash exactly when their cards, grown by half the gap each, overlap: what everyone sees', () => {
    for (const roomy of [true, false]) for (const n of COUNTS) {
      const r = lcg(n);
      const { w, h } = cardSize(n, roomy);
      const gap = pileGap(n, roomy);
      let clashes = 0;
      for (let k = 0; k < 3000; k++) {
        const [a, b] = [anywhere(r, 0.5), anywhere(r, 0.5)];
        const c = clash(a, b, n, roomy);
        if (c) clashes++;
        expect(clash(b, a, n, roomy)).toBe(c);
        expect(c).toBe(intersect(rect(a, n, roomy, gap / 2), rect(b, n, roomy, gap / 2)));
        // The same thing, as the table draws it: the one card against the other's keep-out (the card grown by the whole gap).
        expect(c).toBe(intersect(rect(a, n, roomy), rect(b, n, roomy, gap)));
        // It is about the two cards only: wherever on the table they are.
        expect(clash({ x: a.x + 1.3, y: a.y - 0.4 }, { x: b.x + 1.3, y: b.y - 0.4 }, n, roomy)).toBe(c);
      }
      expect(clashes).toBeGreaterThan(100);
      expect(clash({ x: 0, y: 0 }, { x: 0, y: 0 }, n, roomy)).toBe(true);
      // Side by side: touching is too close, the gap is enough. Likewise one above the other.
      expect(clash({ x: 0, y: 0 }, { x: w + gap * 0.99, y: 0 }, n, roomy)).toBe(true);
      expect(clash({ x: 0, y: 0 }, { x: w + gap * 1.01, y: 0 }, n, roomy)).toBe(false);
      expect(clash({ x: 0, y: 0 }, { x: 0, y: h + gap * 0.99 }, n, roomy)).toBe(true);
      expect(clash({ x: 0, y: 0 }, { x: 0, y: -(h + gap * 1.01) }, n, roomy)).toBe(false);
      // Clear one way is clear, however close the other way.
      expect(clash({ x: 0, y: 0 }, { x: w + gap * 1.01, y: h * 0.9 }, n, roomy)).toBe(false);
    }
  });

  it('a pile is on the table exactly when all four corners of its card are on the felt, the room for its tilt in from the edge', () => {
    for (const roomy of [true, false]) for (const n of COUNTS) {
      const { w, h } = cardSize(n, roomy);
      const m = tiltRoom(n, roomy);
      const r = lcg(50 + n);
      let on = 0;
      for (let k = 0; k < 4000; k++) {
        const p = anywhere(r, 1.1, n);
        const inside = corners(p, n, roomy).every((c) => onFelt(c, n, m));
        if (inside) on++;
        expect(onTable(p, n, roomy), `${n}: ${p.x}, ${p.y}`).toBe(inside);
      }
      expect(on).toBeGreaterThan(1000);
      expect(onTable({ x: 0, y: 0 }, n, roomy)).toBe(true);
      // Right up to that line, and not over it.
      expect(onTable({ x: 0, y: 1 - m - h / 2 }, n, roomy)).toBe(true);
      expect(onTable({ x: 0, y: 1 - m - h / 2 + 0.002 }, n, roomy)).toBe(false);
      expect(onTable({ x: -(feltHw(n) - m - w / 2), y: 0 }, n, roomy)).toBe(true);
      expect(onTable({ x: -(feltHw(n) - m - w / 2) - 0.002, y: 0 }, n, roomy)).toBe(false);
      expect(onTable({ x: feltHw(n) - m - w / 2, y: 1 - m - h / 2 }, n, roomy)).toBe(false); // the corner of the box is rounded off
      // The room is a few thousandths of the felt: a degree or two's worth of a card, no more.
      expect(m).toBeGreaterThan(0.005);
      expect(m).toBeLessThan(0.02);
      for (const bad of [NaN, Infinity, -Infinity]) {
        expect(onTable({ x: bad, y: 0 }, n, roomy)).toBe(false);
        expect(onTable({ x: 0, y: bad }, n, roomy)).toBe(false);
      }
    }
  });

  it('nearly all of the felt can be used: wherever there is visibly room for a card, a pile may go', () => {
    for (const roomy of [true, false]) for (const n of COUNTS) {
      const { w, h } = cardSize(n, roomy);
      const step = 0.02;
      let felt = 0;
      let covered = 0;
      for (let x = -feltHw(n); x <= feltHw(n); x += step) {
        for (let y = -1; y <= 1; y += step) {
          if (offFelt({ x, y }, n) > 0) continue;
          felt++;
          // Can some pile on an empty table cover this point of the felt? Try the card with this point at its
          // middle, and at each of its edges and corners on the side away from the middle of the table.
          const tries = [0, w / 2 - 1e-6].flatMap((dx) => [0, h / 2 - 1e-6].map((dy) => ({ x: x - Math.sign(x) * dx, y: y - Math.sign(y) * dy })));
          if (tries.some((p) => roomAt(p, [], n, roomy))) covered++;
        }
      }
      expect(covered / felt, `${n} players`).toBeGreaterThan(0.95); // (asked for: more than 0.85; the room kept round the edge for a pile's tilt is a row or two of this grid)
      // And the rule is exactly the shape: no place where a card fits on the felt (tilt and all) is refused, none where it does not is allowed.
      const r = lcg(70 + n);
      for (let k = 0; k < 2000; k++) {
        const p = anywhere(r, 1, n);
        expect(roomAt(p, [], n, roomy)).toBe(corners(p, n, roomy).every((c) => onFelt(c, n, tiltRoom(n, roomy))));
      }
    }
  });

  it('beside one pile there is room again a card and a gap away: one pile shuts off no more than that', () => {
    for (const roomy of [true, false]) for (const n of COUNTS) {
      const { w, h } = cardSize(n, roomy);
      const gap = pileGap(n, roomy);
      const pile = { x: 0, y: 0 };
      expect(roomAt({ x: w + gap + 0.001, y: 0 }, [pile], n, roomy)).toBe(true);
      expect(roomAt({ x: -(w + gap + 0.001), y: h / 3 }, [pile], n, roomy)).toBe(true);
      expect(roomAt({ x: w * 0.3, y: h + gap + 0.001 }, [pile], n, roomy)).toBe(true); // (even under a pile in the very middle, with the largest cards)
      expect(roomAt({ x: w + gap - 0.001, y: 0 }, [pile], n, roomy)).toBe(false);
      // The share of the felt's places that one pile takes away: about four cards' worth, a few per cent.
      const r = lcg(90 + n);
      let free = 0;
      let shut = 0;
      for (let k = 0; k < 6000; k++) {
        const p = anywhere(r, 1, n);
        if (!roomAt(p, [], n, roomy)) continue;
        free++;
        if (!roomAt(p, [pile], n, roomy)) shut++;
      }
      expect(shut / free, `${n} players`).toBeLessThan(0.22);
      expect(shut / free).toBeGreaterThan(0.02);
    }
  });

  it('there is room on the table for every pile the round can have, even put down carelessly', () => {
    /** Piles put down from `placed` on, each with `next`, the cards stepping down as the engine has them do (`staysRoomy`). */
    const fill = (placed: Pt[], n: number, roomy: boolean, next: (placed: Pt[], roomy: boolean) => Pt | null | undefined, most: number): Pt[] => {
      while (placed.length < most) {
        const at = next(placed, roomy);
        if (at === undefined) break;
        if (!at) continue;
        expect(roomAt(at, placed, n, roomy)).toBe(true);
        placed.push(at);
        roomy &&= staysRoomy(placed, n);
      }
      return placed;
    };
    for (const n of COUNTS) {
      const all = SLOTS_PER_PLAYER * n;
      const tidily = (placed: Pt[], roomy: boolean) => openPlace(placed, n, roomy) ?? undefined;
      for (const roomy of [true, false]) {
        // Tidy: always the nearest clear place to the middle. Room for them all, starting at the larger size; for a
        // third as many again at the smaller.
        expect(fill([], n, roomy, tidily, 60).length, `${n} players, tidy`).toBeGreaterThanOrEqual(all * (roomy ? 1 : 1.35));
        // One careless row: piles along the middle line, a little up and down, with wasteful spaces between. There is
        // still room for the rest above and below it.
        const row: Pt[] = [];
        const { w } = cardSize(n, roomy);
        const jog = lcg(40 + n);
        for (let x = -feltHw(n) + w; x < feltHw(n) - w; x += w * 1.7) row.push({ x, y: (jog() - 0.5) * 0.18 });
        expect(row.every((p, i) => roomAt(p, row.slice(0, i), n, roomy))).toBe(true);
        expect(fill(row, n, roomy, tidily, 60).length, `${n} players, after a careless row`).toBeGreaterThanOrEqual(all);
      }
      // Careless: each Ace let go anywhere at random, landing where the game lands it (client/hand.ts): there if that is
      // clear, else the nearest place that is. All four per player fit, every time.
      const r = lcg(100 + n);
      const trials = 60;
      for (let t = 0; t < trials; t++) {
        let tries = 0;
        const anyhow = (placed: Pt[], roomy: boolean) => (++tries > 4000 ? undefined : roomNear(anywhere(r, 1, n), placed, n, roomy));
        expect(fill([], n, true, anyhow, all).length, `${n} players, careless`).toBe(all);
      }
    }
  });

  it('a table with no place left for a card of the larger size has room again at the smaller, and every pile on it still lies clear', () => {
    for (const n of COUNTS) {
      // Put down anywhere at random, and then wherever there is a place yet, until there is none.
      const r = lcg(200 + n);
      const placed: Pt[] = [];
      for (let k = 0; k < 3000; k++) {
        const p = anywhere(r, 1, n);
        if (roomAt(p, placed, n, true)) placed.push(p);
      }
      for (let at = openPlace(placed, n, true); at; at = openPlace(placed, n, true)) placed.push(at);
      // Smaller cards only leave more room: nothing has to move.
      expect(placed.every((p, i) => roomAt(p, placed.slice(0, i), n, false))).toBe(true);
      const more = [...placed];
      for (let at = openPlace(more, n, false); at; at = openPlace(more, n, false)) more.push(at);
      if (n < 4) expect(more.length).toBe(placed.length); // (one size only)
      else expect(more.length, `${n} players`).toBeGreaterThan(placed.length);
    }
  });

  it('openPlace finds the clear place nearest to the middle, or says the table is full', () => {
    const n = 4;
    for (const roomy of [true, false]) {
      expect(openPlace([], n, roomy)).toEqual({ x: 0, y: 0 });
      const taken = [{ x: 0, y: 0 }];
      const next = openPlace(taken, n, roomy)!;
      expect(clash(next, taken[0]!, n, roomy)).toBe(false);
      expect(openPlace(taken, n, roomy)).toEqual(next); // deterministic
      const full: Pt[] = [];
      for (let at = openPlace(full, n, roomy); at; at = openPlace(full, n, roomy)) full.push(at);
      expect(openPlace(full, n, roomy)).toBeNull();
      expect(roomAt({ x: 0.2, y: 0.2 }, full, n, roomy)).toBe(false);
    }
  });

  it('roomNear finds the clear place nearest to a point, exactly and however far, and only says the table is full when it is', () => {
    for (const n of [2, 4, 6]) for (const roomy of [true, false]) {
      const r = lcg(300 + n);
      const placed: Pt[] = [];
      while (placed.length < 3 * n) {
        const p = anywhere(r, 1, n);
        if (roomAt(p, placed, n, roomy)) placed.push(p);
      }
      for (let k = 0; k < 40; k++) {
        const p = anywhere(r, 1.1, n);
        const at = roomNear(p, placed, n, roomy)!;
        expect(roomAt(at, placed, n, roomy)).toBe(true);
        expect(roomNear(p, placed, n, roomy)).toEqual(at); // deterministic
        // Nowhere nearer is clear (but for the thousandths it keeps off the lines it lies on).
        const d = Math.hypot(at.x - p.x, at.y - p.y);
        for (let j = 0; j < 400; j++) {
          const [a, e] = [r() * 2 * Math.PI, Math.sqrt(r()) * (d - 0.003)];
          const q = { x: p.x + e * Math.cos(a), y: p.y + e * Math.sin(a) };
          if (e > 0) expect(roomAt(q, placed, n, roomy), `${q.x}, ${q.y}`).toBe(false);
        }
      }
      const full = [...placed];
      for (let at = roomNear({ x: 0, y: 0 }, full, n, roomy); at; at = roomNear({ x: 0, y: 0 }, full, n, roomy)) full.push(at);
      expect(roomNear({ x: 0.3, y: -0.2 }, full, n, roomy)).toBeNull();
      expect(openPlace(full, n, roomy)).toBeNull();
    }
  });

  it('roomNear finds a gap barely wider than a card and the gap, from wherever round it it is aimed: a grid a tenth of a card fine would miss it', () => {
    const n = 2;
    const { w, h } = cardSize(n, true);
    const gap = pileGap(n, true);
    // Four piles round a hole that leaves a pile's middle 0.006 units to move in, each way.
    const hole = { x: 0.3, y: 0.1 };
    const placed = [
      { x: hole.x - (w + gap + 0.003), y: hole.y },
      { x: hole.x + w + gap + 0.003, y: hole.y },
      { x: hole.x, y: hole.y - (h + gap + 0.003) },
      { x: hole.x, y: hole.y + h + gap + 0.003 },
    ];
    let missed = 0;
    for (let a = 0; a < 360; a += 7.5) for (const e of [0.05, 0.13, 0.21, 0.29]) {
      const p = { x: hole.x + e * Math.cos((a * Math.PI) / 180), y: hole.y + e * Math.sin((a * Math.PI) / 180) };
      const at = roomNear(p, placed, n, true)!;
      expect(Math.hypot(at.x - hole.x, at.y - hole.y), `${a}°, ${e}`).toBeLessThan(0.005);
      // The grid the old search laid out from the pointer, a tenth of a card apart: does any point of it fall in the hole?
      const step = (2 * w) / 20;
      const hits = (c: number, h0: number) => Math.abs((c - h0) / step - Math.round((c - h0) / step)) * step <= 0.003;
      if (!(hits(p.x, hole.x) && hits(p.y, hole.y))) missed++;
    }
    expect(missed).toBeGreaterThan(100); // (of 192)
  });

  it('the cards stay the larger size while there are places for two more piles that size per player, put down tidily', () => {
    for (const n of COUNTS) {
      expect(staysRoomy([], n)).toBe(true); // every round starts out roomy
      // Put down tidily, the nearest place to the middle each time: they step down with two places per player left.
      const placed: Pt[] = [];
      for (let at = openPlace(placed, n, true); at; at = openPlace(placed, n, true)) placed.push(at);
      for (let k = 0; k <= placed.length; k++) {
        expect(staysRoomy(placed.slice(0, k), n), `${n} players, ${k} piles`).toBe(placed.length - k >= 2 * n);
      }
      // Never past the point where there is no place left for one: the old rule's.
      const r = lcg(400 + n);
      const careless: Pt[] = [];
      for (let k = 0; k < 2000; k++) {
        const p = anywhere(r, 1, n);
        if (!roomAt(p, careless, n, true)) continue;
        careless.push(p);
        if (staysRoomy(careless, n)) expect(openPlace(careless, n, true)).not.toBeNull();
      }
      expect(staysRoomy(careless, n)).toBe(false);
    }
  });

  it('fills up: on a crowded table the cards step down before an Ace finds no room near where it is let go, and one let go there still lands', () => {
    // Aces let go at random, landing as the game lands them, at the larger size. Before, the cards stayed that size
    // until there was no place left for one, and an Ace let go in a crowd found no room within two cards and went home.
    const far = (p: Pt, at: Pt, n: number, roomy: boolean) => Math.hypot(at.x - p.x, at.y - p.y) > 2 * cardSize(n, roomy).w;
    for (const n of [4, 6, 8]) {
      const r = lcg(500 + n);
      let [farOld, farNew, dropsOld, dropsNew] = [0, 0, 0, 0];
      for (let t = 0; t < 12; t++) {
        for (const rule of ['old', 'new'] as const) {
          const placed: Pt[] = [];
          let roomy = true;
          while (placed.length < SLOTS_PER_PLAYER * n) {
            const p = anywhere(r, 1, n);
            const at = roomNear(p, placed, n, roomy);
            expect(at, `${n} players: every Ace finds a place`).not.toBeNull();
            expect(roomAt(at!, placed, n, roomy)).toBe(true);
            if (roomy) rule === 'old' ? dropsOld++ : dropsNew++;
            if (roomy && far(p, at!, n, roomy)) rule === 'old' ? farOld++ : farNew++;
            placed.push(at!);
            roomy &&= rule === 'old' ? openPlace(placed, n, true) !== null : staysRoomy(placed, n);
          }
        }
      }
      // Of the Aces let go while the cards were large, the share that found no room within two cards: well under half what it was.
      expect(farNew / dropsNew, `${n} players`).toBeLessThan((farOld / dropsOld) * 0.5);
    }
    // One such table: four players, Aces let go carelessly until the cards step down, well short of all sixteen.
    // The old rule kept them the larger size (there was a place left for one), and an Ace let go at the left end of
    // the felt found no room within two cards and went home. Now the cards are smaller, and it lands, however far.
    const n = 4;
    const r = lcg(1);
    const placed: Pt[] = [];
    while (staysRoomy(placed, n)) placed.push(roomNear(anywhere(r, 1, n), placed, n, true)!);
    expect(placed.length).toBeLessThan(12);
    expect(openPlace(placed, n, true)).not.toBeNull();
    const p = { x: -2, y: 0 };
    expect(far(p, roomNear(p, placed, n, true)!, n, true)).toBe(true);
    for (const roomy of [false, true]) expect(roomAt(roomNear(p, placed, n, roomy)!, placed, n, roomy)).toBe(true);
  });

  it('roomNear finds a gap a little wider than a card between piles', () => {
    const n = 2;
    const placed = [{ x: 0, y: 0 }, { x: 0.91, y: 0 }, { x: -0.91, y: 0 }, { x: -0.42, y: 0.62 }, { x: 0.5, y: 0.62 }];
    const near = roomNear({ x: 0, y: 0.26 }, placed, n, true);
    expect(near).not.toBeNull();
    expect(roomAt(near!, placed, n, true)).toBe(true);
    expect(near!.y).toBeCloseTo(0.62, 1); // in the gap between the two lower piles
  });

  it('a pile started somewhere gets a small tilt that depends only on where', () => {
    expect(tiltAt({ x: 0.123, y: -0.4 })).toBe(tiltAt({ x: 0.123, y: -0.4 }));
    const tilts = [0.1, 0.2, 0.3, 0.4, 0.5].map((x) => tiltAt({ x, y: 0.1 }));
    expect(new Set(tilts).size).toBeGreaterThan(2);
    for (const t of tilts) expect(Math.abs(t)).toBeLessThanOrEqual(2.5);
    // Tilted as far as it ever is, a card still keeps clear of its neighbours and on the felt.
    for (const roomy of [true, false]) for (const n of COUNTS) expect(Math.sin((2.5 * Math.PI) / 180) * (cardSize(n, roomy).h / 2)).toBeLessThan(pileGap(n, roomy) / 2);
  });

  it('a pile pushed hard against the edge of the felt, tilted as far as a pile ever is either way, keeps every corner of its card on the felt', () => {
    // Regression: the rule held the upright card on the felt, and a pile started right at the edge had a tilted corner
    // over the walnut rim round it.
    for (const roomy of [true, false]) for (const n of COUNTS) {
      // Off the felt on every side and round every corner, brought onto it as far out as the rule allows.
      const edge = Array.from({ length: 72 }, (_, i) => ontoTable({ x: (feltHw(n) + 1) * Math.cos((i * Math.PI) / 36), y: 2 * Math.sin((i * Math.PI) / 36) }, n, roomy)!);
      for (const p of edge) {
        expect(onTable(p, n, roomy)).toBe(true);
        for (const deg of [-2.5, -1.25, 1.25, 2.5, tiltAt(p)]) for (const c of turned(p, n, roomy, deg)) expect(onFelt(c, n), `${n}: ${p.x}, ${p.y} at ${deg}`).toBe(true);
      }
      // And it is really out at the edge: a hair further out, tilted, and a corner would be off the felt.
      const further = edge.map((p) => ({ x: p.x * 1.01, y: p.y * 1.01 }));
      expect(further.some((p) => [-2.5, 2.5].some((deg) => turned(p, n, roomy, deg).some((c) => !onFelt(c, n))))).toBe(true);
    }
  });

  it('brings a place off the table to the nearest one on it, smoothly round a corner, so an Ace there does not flick between two', () => {
    for (const roomy of [true, false]) for (const n of [2, 4, 7, 10]) {
      let [was, near]: (Pt | null)[] = [null, null];
      for (let a = 0; a <= 90; a += 0.5) {
        const t = (a * Math.PI) / 180;
        const p = { x: 3 * Math.cos(t), y: 1.4 * Math.sin(t) };
        const q = ontoTable(p, n, roomy)!;
        expect(onTable(q, n, roomy)).toBe(true);
        if (was) expect(Math.hypot(q.x - was.x, q.y - was.y)).toBeLessThan(0.1);
        was = q;
        // So does the nearest room on an empty table: as near as that place (to the thousandths a place is rounded to).
        const r = roomNear(p, [], n, roomy)!;
        expect(Math.abs(Math.hypot(r.x - p.x, r.y - p.y) - Math.hypot(q.x - p.x, q.y - p.y))).toBeLessThan(0.001);
        if (near) expect(Math.hypot(r.x - near.x, r.y - near.y)).toBeLessThan(0.1);
        near = r;
      }
    }
  });
});

