// Your cards are laid out round what stands by them (layout.ts, `roomRound`), and everyone else's clear of yours.
// What stands round the cards is drawn and measured on the page (fittings.ts): here it is fixed rectangles.
import { describe, expect, it } from 'vitest';
import { inPlay, lcg, seats } from '../shared/testkit';
import type { Card, GameState } from '../shared/types';
import { CARD_H, CARD_W } from './cards/Face';
import { computeLayout, countBox, NO_FITTINGS, shapeOf, TAG_H, tagged, tagOf, type Fittings, type Insets, type Layout, type Rect, type Seat } from './layout';
import { clockAt, nameAt, pillsAt } from './fittings';

/** Phones upright and on their sides, small and low desktop windows, and the usual ones. */
const WINDOWS: [number, number][] = [
  [320, 568],
  [360, 640],
  [390, 844],
  [402, 359],
  [480, 320],
  [568, 320],
  [640, 360],
  [667, 375],
  [736, 414],
  [844, 390],
  [640, 500],
  [800, 520],
  [800, 600],
  [1024, 520],
  [1280, 600],
  [1366, 625],
  [1280, 800],
  [1024, 768],
  [1174, 1043],
  [1920, 1080],
];
const PLAYERS = [2, 3, 4, 5, 6, 7, 8, 9, 10];
/** No notch; or the notch and the bar of a phone, at the sides and the bottom when it is on its side, at the bottom when it is upright. */
const insetsOf = (W: number, H: number): Insets[] => [{ t: 0, l: 0, r: 0, b: 0 }, W > H ? { t: 0, l: 47, r: 47, b: 21 } : { t: 0, l: 0, r: 0, b: 34 }];

/** A round in play in which every one of your work piles is a long run: `long` cards more than it was dealt. */
function longPiles(n: number, long: number): GameState {
  const game = inPlay(seats(n), lcg(n));
  const players = game.players.map((p) =>
    p.seat !== 0 ? p : { ...p, work: p.work.map((w, i) => ({ ...w, cards: [...w.cards, ...Array.from({ length: long }, (_, j): Card => ({ id: `long${i}.${j}`, owner: 0, suit: j % 2 ? 'H' : 'S', rank: 12 - j }))] })) },
  );
  return { ...game, players };
}

const meets = (a: Rect, b: Rect) => a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;
const drawn = (L: Layout, mine: boolean, at?: number): Rect[] => L.cards.filter((c) => c.mine === mine && c.pile !== 'slot' && c.pile !== 'tray' && (at === undefined || (c.pile === 'work' && c.at === at))).map((c) => ({ x: c.x, y: c.y, w: c.s * CARD_W, h: c.s * CARD_H }));

describe('your cards and what stands round them', () => {
  it('fan each work pile down as far as the first thing under it, and no further', () => {
    const [W, H] = [1280, 800];
    const game = longPiles(4, 8);
    const bare = computeLayout(W, H, game, 0);
    const pile = bare.me!.workAt[1]!;
    const base = pile.y + pile.h;
    // Something measured on the page under your second work pile alone, a little below the row.
    const thing: Rect = { x: pile.x + 4, y: base + 30, w: pile.w - 8, h: 20 };
    const L = computeLayout(W, H, game, 0, { fit: { ...NO_FITTINGS, name: thing } });
    const foot = (l: Layout, at: number) => Math.max(...drawn(l, true, at).map((r) => r.y + r.h));
    expect(foot(L, 1)).toBeLessThanOrEqual(thing.y - 4 + 0.01);
    expect(foot(bare, 1)).toBeGreaterThan(thing.y);
    // (The piles with nothing under them fan as far as they did.)
    for (const at of [0, 2, 3]) expect(foot(L, at)).toBeCloseTo(foot(bare, at), 6);
  });

  it('fan to the foot of the window on a phone on its side, with a notch at either side or none: your own line and the clock keep off your work piles, and off each other (SMI-740)', () => {
    const size = { w: 42, h: 22 }; // the clock, "0:10"
    for (const [W, H] of [[844, 390], [852, 393], [874, 402], [932, 430], [844, 340]] as const) {
      for (const [l, r] of [[0, 0], [59, 0], [0, 59], [47, 47]] as const) {
        for (const n of [2, 5, 6, 10]) {
          for (const onLeft of [[], [0]]) {
            for (const written of [70, 170]) {
              const where = `${W}x${H}, ${l} and ${r} kept, ${n} players, ${onLeft.length ? 'left' : 'right'}, a name ${written} wide`;
              const buttons: Fittings = { ...NO_FITTINGS, chat: { x: Math.max(10, l), y: 10, w: 78, h: 32 }, knobs: { x: Math.max(12, l), y: H - 46, w: 36, h: 36 } };
              const laid = (fit: Fittings) => computeLayout(W, H, longPiles(n, 8), 0, { keep: { t: 0, l, r, b: 0 }, fit, onLeft });
              // As on the page: each is measured where it was put, and what follows from that put again.
              let fit: Fittings = { ...buttons, clock: { x: -999, y: 0, ...size } };
              for (let turn = 0; turn < 3; turn++) {
                const L = laid(fit);
                const [clock, name] = [clockAt(L)!, nameAt(L)!];
                expect(clock && name, where).toBeTruthy();
                expect(name.w, where).toBeGreaterThanOrEqual(105);
                const w = Math.min(written, name.w);
                fit = { ...buttons, clock: { x: clock.x, y: clock.y, ...size }, name: { x: name.x + name.w - w, y: name.y, w, h: 20 } };
              }
              const L = laid(fit);
              expect([clockAt(L), nameAt(L)], `${where}: settled`).toMatchObject([{ x: fit.clock!.x, y: fit.clock!.y }, { y: fit.name!.y }]);
              expect(L.cards, where).toEqual(laid(buttons).cards);
              expect(meets(fit.name!, fit.clock!), where).toBe(false);
              for (const o of L.opponents.map(tagged)) expect(meets(o, fit.clock!) || meets(o, fit.name!), where).toBe(false);
            }
          }
        }
      }
    }
  });

  it('take no notice of what stands above the row, or beside the piles', () => {
    const [W, H] = [1280, 800];
    const game = longPiles(4, 8);
    const bare = computeLayout(W, H, game, 0);
    const pile = bare.me!.workAt[0]!;
    const fit: Fittings = { ...NO_FITTINGS, chat: { x: 10, y: 10, w: 78, h: 32 }, stuck: { x: bare.me!.stock.x, y: pile.y + pile.h + 16, w: 150, h: 39 } };
    expect(computeLayout(W, H, game, 0, { fit }).cards).toEqual(bare.cards);
  });

  it('have the count on your nertz pile at its top corner where the menu\'s button stands at the bottom one', () => {
    const [W, H] = [1280, 800];
    const game = inPlay(seats(4), lcg(4));
    const bare = computeLayout(W, H, game, 0);
    const hung = countBox(bare.me!.count, W, H);
    expect(hung.y).toBeGreaterThan(bare.me!.nertz.y);
    const L = computeLayout(W, H, game, 0, { fit: { ...NO_FITTINGS, knobs: { x: hung.x + 2, y: hung.y + 2, w: 36, h: 36 } } });
    expect(L.me!.count.y).toBeLessThan(L.me!.nertz.y);
  });

  it("end the tray above feedback's own button, where it stands under it", () => {
    const [W, H] = [1280, 800];
    const game = inPlay(seats(4), lcg(4));
    const feedback: Rect = { x: W - 48, y: H - 46, w: 36, h: 36 };
    const L = computeLayout(W, H, game, 0, { fit: { ...NO_FITTINGS, feedback } });
    expect(L.tray.y + L.tray.h).toBeLessThanOrEqual(feedback.y);
    expect(computeLayout(W, H, game, 0).tray.h).toBeGreaterThan(L.tray.h);
  });

  it("keep everyone else's hands off yours, up to ten at the table: more of them than fit lie over each other, never over you", () => {
    const bad: string[] = [];
    for (const [W, H] of WINDOWS) {
      for (let n = 2; n <= 10; n++) {
        for (const keep of insetsOf(W, H)) {
          const L = computeLayout(W, H, longPiles(n, 8), 0, { keep });
          const me = L.me!;
          const others = L.opponents.map(tagged);
          const yours: Record<string, Rect[]> = {
            count: [countBox(me.count, W, H, L.keep)],
            cards: [...drawn(L, true), me.nertz, ...me.workAt, me.stockPad, me.waste],
            tray: [{ x: L.tray.x, y: L.tray.y, w: W - L.tray.x, h: L.tray.h }],
          };
          const hit = Object.entries(yours).filter(([, rs]) => rs.some((r) => others.some((o) => meets(r, o))));
          if (hit.length) bad.push(`${W}x${H}, ${n} players${keep.l || keep.b ? ', notched' : ''}: ${hit.map(([name]) => name).join(', ')}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('keeps the felt clear of every hand on a small phone held upright with eight to ten at the table: the rows of hands give up the height (SMI-610)', () => {
    // (Eight at the table on an iPhone SE in Safari, 375x553: the felt was drawn at its least height all the same, its
    // rim on the last row of hands and on your own.)
    const bad: string[] = [];
    for (const [W, H] of [[375, 553], [360, 560], [320, 568], [390, 664]] as const) {
      for (const n of [8, 9, 10]) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, { keep: { t: 0, l: 0, r: 0, b: 0 } });
        const above = Math.max(...L.opponents.map((o) => o.box.y + o.box.h));
        const where = `${W}x${H}, ${n} players`;
        expect(L.shape, where).toBe('tall');
        if (L.middle.y - above < 14 - 0.01) bad.push(`${where}: ${(L.middle.y - above).toFixed(1)}px between the hands and the felt`);
        if (L.me!.box.y - (L.middle.y + L.middle.h) < 14 - 0.01) bad.push(`${where}: ${(L.me!.box.y - L.middle.y - L.middle.h).toFixed(1)}px between the felt and your hand`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('spreads those smaller hands across their rows, so each name line keeps the room a hand of the least size would have: the names still read (SMI-610)', () => {
    const bad: string[] = [];
    for (const [W, H] of [[375, 553], [360, 560], [320, 568]] as const) {
      for (const n of [8, 9, 10]) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, { keep: { t: 0, l: 0, r: 0, b: 0 } });
        const where = `${W}x${H}, ${n} players`;
        const tags = L.opponents.map(tagOf);
        tags.forEach((t, i) => {
          if (t.w < 90) bad.push(`${where}: a name line ${t.w.toFixed(0)}px wide`);
          if (t.x < 0 || t.x + t.w > W) bad.push(`${where}: a name line off the side`);
          if (tags.some((u, j) => j > i && meets(t, u))) bad.push(`${where}: two name lines meet`);
          const o = L.opponents[i]!;
          if (Math.abs(o.box.x + o.box.w / 2 - (t.x + t.w / 2)) > 0.01) bad.push(`${where}: a hand off the middle of its name line`);
        });
      }
    }
    expect(bad).toEqual([]);
    // Where the cards are as large as the rows allow, a name line is as wide as its hand, as it always was.
    for (const [W, H] of [[375, 553], [320, 568], [390, 664], [393, 852], [390, 844]] as const) {
      for (const n of [4, 5, 6, 7, ...(W >= 390 ? [8, 9, 10] : [])]) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, { keep: { t: 0, l: 0, r: 0, b: 0 } });
        expect(L.opponents.every((o) => !o.tag), `${W}x${H}, ${n} players`).toBe(true);
      }
    }
  });

  it("writes everyone's name clear of the cards above it in the columns of a phone on its side, up to four in a column", () => {
    // (Eight at the table on an iPhone on its side under a browser's bar, 844x340: the four down the left stopped above
    // your hand, pressed together, each name under the cards above it, with the room beside your hand left empty.)
    // (A smaller phone on its side, 568x320, has not the height for four at the smallest cards: they lie over each other.)
    const sides: [number, number][] = [[667, 375], [736, 414], [844, 390], [844, 340], [932, 430]];
    const bad: string[] = [];
    for (const [W, H] of sides) {
      for (const n of PLAYERS.filter((n) => n <= 9)) {
        for (const keep of insetsOf(W, H)) {
          const game = inPlay(seats(n), lcg(n));
          const L = computeLayout(W, H, game, 0, { keep });
          expect(L.shape).toBe('low');
          for (const left of [true, false]) {
            const column = L.opponents.filter((o) => (o.box.x < W / 2) === left).sort((a, b) => a.box.y - b.box.y);
            column.slice(1).forEach((o, i) => {
              const above = column[i]!;
              const tag: Rect = { x: o.box.x, y: o.box.y - TAG_H, w: o.box.w, h: TAG_H };
              const cards = L.cards.filter((c) => c.card.owner === above.seat).map((c) => ({ x: c.x, y: c.y, w: c.s * CARD_W, h: c.s * CARD_H }));
              if (cards.some((c) => meets(tag, c))) bad.push(`${W}x${H}, ${n} players${keep.l ? ', notched' : ''}: ${o.seat}'s name on ${above.seat}'s cards`);
            });
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('keeps the foot of your stock in the window, in a tall window where your cards are wide (SMI-615)', () => {
    // (An iPad in split view, a narrow desktop window, a small tablet, 600x960: the stock's lowest card ended at 962.)
    const sizes: [number, number][] = [[600, 960], [480, 900], [639, 1000], ...WINDOWS];
    const bad: string[] = [];
    for (const [W, H] of sizes) {
      for (const n of [2, 5, 10]) {
        for (const keep of insetsOf(W, H)) {
          const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, { keep });
          const low = Math.max(...L.cards.filter((c) => c.mine).map((c) => c.y + c.s * CARD_H));
          if (low > H - keep.b + 0.01) bad.push(`${W}x${H}, ${n} players${keep.b ? ', notched' : ''}: ${low.toFixed(1)}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('has everyone in the window and room for "I\'m stuck" whole on a folding phone\'s cover screen, 280 wide, up to ten at the table (SMI-615)', () => {
    // (Three hands to a row ran 13 px off each side, and "I'm stuck" was 58 px wide.)
    for (const n of [2, 5, 8, 9, 10]) {
      const L = computeLayout(280, 653, inPlay(seats(n), lcg(n)), 0, { keep: { t: 0, l: 0, r: 0, b: 0 } });
      const where = `${n} players`;
      expect(L.shape, where).toBe('tall');
      for (const o of L.opponents) {
        expect(o.box.x, where).toBeGreaterThanOrEqual(0);
        expect(o.box.x + o.box.w, where).toBeLessThanOrEqual(280);
      }
      expect(pillsAt(L)!.w, where).toBeGreaterThanOrEqual(84 - 0.01); // (layout.ts `STUCK_LEAST`)
    }
  });

  it('spreads the others\' hands across their rows at 280 wide, where a row holds two because three don\'t fit (SMI-615)', () => {
    // (Two hands to a row stood together in the middle, 40 px from each side.)
    for (const [W, H] of [[280, 653]] as const) {
      for (const n of [5, 8, 9, 10]) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0);
        for (const y of new Set(L.opponents.map((o) => o.box.y))) {
          const xs = L.opponents.filter((o) => o.box.y === y).map((o) => o.box).sort((a, b) => a.x - b.x);
          if (xs.length < 2) continue;
          const side = Math.min(xs[0]!.x, W - xs.at(-1)!.x - xs.at(-1)!.w);
          const between = Math.min(...xs.slice(1).map((b, i) => b.x - xs[i]!.x - xs[i]!.w));
          expect(side, `${W}x${H}, ${n} players`).toBeGreaterThanOrEqual(0);
          expect(side, `${W}x${H}, ${n} players`).toBeLessThanOrEqual(between);
        }
      }
    }
  });

  it('lowers the bar of a phone held upright under a camera\'s cutout at the top, and everyone under it; with none, it is where it was (SMI-615)', () => {
    // (The bar's buttons stand under the cutout by the stylesheet, `--keep-t`.)
    for (const [W, H] of WINDOWS.filter(([w, h]) => shapeOf(w, h) === 'tall')) {
      for (const n of [2, 5, 10]) {
        const game = longPiles(n, 8);
        const where = `${W}x${H}, ${n} players`;
        expect(computeLayout(W, H, game, 0, { keep: { t: 0, l: 0, r: 0, b: 34 } }).bar, where).toBe(50);
        const L = computeLayout(W, H, game, 0, { keep: { t: 30, l: 0, r: 0, b: 34 } });
        expect(L.bar, where).toBe(73);
        for (const o of L.opponents) expect(o.box.y - TAG_H, where).toBeGreaterThanOrEqual(L.bar);
      }
    }
  });

  it('by default, with your nertz pile on the right, has your work piles from the fourth to the first and then your nertz pile, the stock and the waste where they were (upright: the row mirrored, at the right edge the nertz pile), and nothing over anything else', () => {
    for (const [W, H] of [...WINDOWS, [280, 653], [393, 852], [852, 393], [1210, 339]] as [number, number][]) {
      for (const keep of insetsOf(W, H)) {
        const where = `${W}x${H}${keep.l || keep.b ? ', notched' : ''}`;
        const game = longPiles(4, 8);
        const [usual, L] = [computeLayout(W, H, game, 0, { keep, onLeft: [0] }), computeLayout(W, H, game, 0, { keep })];
        const me = L.me!;
        const xs = [...me.workAt].reverse().map((r) => r.x);
        expect(xs, where).toEqual([...xs].sort((a, b) => a - b));
        // (Upright the nertz pile is in the row under the work piles.)
        if (L.shape !== 'tall') expect(me.nertz.x, where).toBeGreaterThan(me.workAt[0]!.x + me.workAt[0]!.w);
        if (L.shape === 'tall') {
          // (Upright, the second row is the one for the nertz pile on the left mirrored, the stock still before the waste: stock, waste, then the nertz pile at the right edge, its count at its left corner.)
          expect([me.box, me.stock.w], where).toEqual([usual.me!.box, usual.me!.stock.w]);
          expect(me.stock.x, where).toBe(me.box.x);
          expect(me.waste.x - me.stock.x, where).toBeCloseTo(usual.me!.waste.x - usual.me!.stock.x);
          expect(me.nertz.x + me.nertz.w, where).toBeCloseTo(me.box.x + me.box.w);
          expect(me.count.x, where).toBeLessThan(me.nertz.x);
        } else expect([me.stock, me.stockPad, me.waste, me.box], where).toEqual([usual.me!.stock, usual.me!.stockPad, usual.me!.waste, usual.me!.box]);
        expect([L.opponents, L.middle, L.tray], where).toEqual([usual.opponents, usual.middle, usual.tray]);
        const piles = [me.nertz, ...me.workAt, me.stock, me.waste];
        expect(piles.some((a, i) => piles.some((b, j) => j > i && meets(a, b))), where).toBe(false);
        const count = countBox(me.count, W, H, L.keep);
        expect([...me.workAt, me.stock, me.waste].some((r) => meets(count, r)), where).toBe(false);
        // Each work pile is taken hold of, and dropped on, where it lies.
        me.workHit.forEach((r, i) => expect(r.x < me.workAt[i]!.x && r.x + r.w > me.workAt[i]!.x + me.workAt[i]!.w, where).toBe(true));
        if (L.shape === 'tall') expect(pillsAt(L)!.w, where).toBeGreaterThanOrEqual(84 - 0.01); // (layout.ts `STUCK_LEAST`)
      }
    }
  });

  it('a work pile risen all the way to the felt takes no drop over it, wherever the nertz pile is', () => {
    for (const [W, H] of [...WINDOWS, [1502, 1390], [393, 852], [852, 393]] as [number, number][]) {
      for (const n of [2, 4, 10]) {
        for (const onLeft of [[], [0]]) {
          const [L, short] = [computeLayout(W, H, longPiles(n, 13), 0, { onLeft }), computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, { onLeft })];
          const foot = (r: Rect) => r.y + r.h;
          L.me!.workHit.forEach((r, i) => {
            expect(r.y, `${W}x${H}, ${n} players`).toBeGreaterThanOrEqual(foot(L.middle) - 1e-9);
            expect(foot(r)).toBeCloseTo(foot(short.me!.workHit[i]!), 6); // (down to where it always reaches)
          });
        }
      }
    }
  });

  it("has everyone else's hand with the nertz pile where they have it, beside the stock or at the other end, in the very place it had: across, at a side, in columns and rows", () => {
    const boxes = (o: Seat) => [o.nertz, ...o.workAt, o.stock, o.waste].map((r) => (o.turn ? { x: r.x + (r.w - r.h) / 2, y: r.y + (r.h - r.w) / 2, w: r.h, h: r.w } : r));
    const gap = (a: Rect, b: Rect) => Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2);
    for (const [W, H] of [...WINDOWS, [393, 852], [852, 393], [1210, 339]] as [number, number][]) {
      for (const n of [2, 4, 6, 8, 10]) {
        const game = inPlay(seats(n), lcg(n));
        const left = seats(n).filter((s) => s % 2 === 1);
        const at = (onLeft: number[], you = 0) => computeLayout(W, H, game, you, { onLeft });
        for (const you of [0, -1]) {
          const [usual, L] = [at(left, you), at([], you)];
          L.opponents.forEach((o, i) => {
            const where = `${W}x${H}, ${n} players, seat ${o.seat} seen by ${you}`;
            const was = usual.opponents[i]!;
            if (!left.includes(o.seat)) return expect(o, where).toEqual(was);
            expect([o.stock, o.waste, o.box, o.tag], where).toEqual([was.stock, was.waste, was.box, was.tag]);
            // From the stock: the nertz pile, then the work piles from the first to the fourth.
            const far = [o.nertz, ...o.workAt].map((r) => gap(r, o.stock));
            expect(far, where).toEqual([...far].sort((a, b) => a - b));
            const piles = boxes(o);
            expect(piles.some((a, j) => piles.some((b, k) => k > j && meets(a, b))), where).toBe(false);
            const { x, y, d } = o.count;
            const disc = { x: x - d / 2, y: y - d / 2, w: d, h: d };
            // (On cards under 10 px wide the least count that reads, 15 px, is wider than the pile and its gaps.)
            if (o.nertz.w >= 10) expect(piles.slice(1).some((r) => meets(disc, r)), `the count, ${where}`).toBe(false);
          });
        }
      }
    }
  });
});
