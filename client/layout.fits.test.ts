// Your cards are laid out round what stands by them (layout.ts, `roomRound`), and everyone else's clear of yours.
// What stands round the cards is drawn and measured on the page (fittings.ts): here it is fixed rectangles.
import { describe, expect, it } from 'vitest';
import { inPlay, lcg, seats } from '../shared/testkit';
import type { Card, GameState } from '../shared/types';
import { CARD_H, CARD_W } from './cards/Face';
import { computeLayout, countBox, NO_FITTINGS, TAG_H, type Fittings, type Insets, type Layout, type Rect } from './layout';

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
const insetsOf = (W: number, H: number): Insets[] => [{ l: 0, r: 0, b: 0 }, W > H ? { l: 47, r: 47, b: 21 } : { l: 0, r: 0, b: 34 }];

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
    const L = computeLayout(W, H, game, 0, 'live', null, undefined, [], { ...NO_FITTINGS, name: thing });
    const foot = (l: Layout, at: number) => Math.max(...drawn(l, true, at).map((r) => r.y + r.h));
    expect(foot(L, 1)).toBeLessThanOrEqual(thing.y - 4 + 0.01);
    expect(foot(bare, 1)).toBeGreaterThan(thing.y);
    // (The piles with nothing under them fan as far as they did.)
    for (const at of [0, 2, 3]) expect(foot(L, at)).toBeCloseTo(foot(bare, at), 6);
  });

  it('take no notice of what stands above the row, or beside the piles', () => {
    const [W, H] = [1280, 800];
    const game = longPiles(4, 8);
    const bare = computeLayout(W, H, game, 0);
    const pile = bare.me!.workAt[0]!;
    const fit: Fittings = { ...NO_FITTINGS, chat: { x: 10, y: 10, w: 78, h: 32 }, stuck: { x: bare.me!.stock.x, y: pile.y + pile.h + 16, w: 150, h: 39 } };
    expect(computeLayout(W, H, game, 0, 'live', null, undefined, [], fit).cards).toEqual(bare.cards);
  });

  it('have the count on your nertz pile at its top corner where the menu\'s button stands at the bottom one', () => {
    const [W, H] = [1280, 800];
    const game = inPlay(seats(4), lcg(4));
    const bare = computeLayout(W, H, game, 0);
    const hung = countBox(bare.me!.count, W, H);
    expect(hung.y).toBeGreaterThan(bare.me!.nertz.y);
    const L = computeLayout(W, H, game, 0, 'live', null, undefined, [], { ...NO_FITTINGS, knobs: { x: hung.x + 2, y: hung.y + 2, w: 36, h: 36 } });
    expect(L.me!.count.y).toBeLessThan(L.me!.nertz.y);
  });

  it("end the tray above feedback's own button, where it stands under it", () => {
    const [W, H] = [1280, 800];
    const game = inPlay(seats(4), lcg(4));
    const feedback: Rect = { x: W - 48, y: H - 46, w: 36, h: 36 };
    const L = computeLayout(W, H, game, 0, 'live', null, undefined, [], { ...NO_FITTINGS, feedback });
    expect(L.tray.y + L.tray.h).toBeLessThanOrEqual(feedback.y);
    expect(computeLayout(W, H, game, 0).tray.h).toBeGreaterThan(L.tray.h);
  });

  it("keep everyone else's hands off yours, up to ten at the table: more of them than fit lie over each other, never over you", () => {
    const bad: string[] = [];
    for (const [W, H] of WINDOWS) {
      for (let n = 2; n <= 10; n++) {
        for (const keep of insetsOf(W, H)) {
          const L = computeLayout(W, H, longPiles(n, 8), 0, 'live', null, keep);
          const me = L.me!;
          const others = L.opponents.map((o) => ({ ...o.box, y: o.box.y - TAG_H, h: o.box.h + TAG_H }));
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
          const L = computeLayout(W, H, game, 0, 'live', null, keep);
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
});
