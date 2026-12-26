import { describe, expect, it } from 'vitest';
import { applyIntent, DEAL, DEAL_MS, isHidden, NERTZ_SIZE, viewFor } from '../shared/engine';
import { flightFrames } from '../shared/flight';
import { CARD_RATIO, cardSize, feltHw, offFelt, placeNear, TABLE, type Spot } from '../shared/table';
import { checkInvariants, inPlay, lcg, pile, seats, table, upWork, withPile } from '../shared/testkit';
import type { AnyCard, Card, CentrePile, GameState, PlayerState } from '../shared/types';
import { blockParts, boxOf, clearedAt, frameAt, LABEL, planFinale, redraw, restAt, sortAt, sortMs, stampAt, TILT, TIMING, trayAt, washedAt, type Box, type Shown } from './Finale';
import { aloftAt, aloftPath, computeLayout, NO_FITTINGS, pileFor, countBox, countdownTop, dealOrder, dealWait, drawnMini, dropTarget, fanOut, inside, isTall, MINI_BELOW, MINI_SLACK, nertzCanWait, onCanvas, seatDir, seating, TAG_H, TAG_SIDE_W, tagged, toScreen, toTable, trayOf, undealt, WATCH, type Layout, type Rect, type Stage } from './layout';
import { CARD_H, CARD_W } from './cards/Face';
import { dealt } from './glide';

/** `game` with a full middle: every Ace in it started as a pile, each at the free place nearest the middle. */
function aced(game: GameState): GameState {
  const n = game.players.length;
  const aces: Card[] = [];
  const players = game.players.map((p) => {
    const ace = (c: AnyCard) => !isHidden(c) && c.rank === 1;
    aces.push(...([...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.waste, ...p.stock].filter(ace) as Card[]));
    // (Whatever lay where an Ace was gets a card off the stock in its place.)
    const stock = p.stock.filter((c) => !ace(c));
    const swap = (c: AnyCard) => (ace(c) ? stock.pop()! : c);
    return { ...p, nertz: p.nertz.map(swap), work: p.work.map((w) => ({ ...w, cards: w.cards.map(swap) })), waste: p.waste.map(swap), stock };
  });
  const placed: Spot[] = [];
  const slots = aces.map((c): CentrePile => {
    const at = placeNear({ x: 0, y: 0 }, placed, n)!;
    placed.push(at);
    return { cards: [c], at };
  });
  return { ...game, players, slots };
}

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** The sizes the table is laid out for (desktop first), and a small laptop. */
const WINDOWS: [number, number][] = [
  [1280, 720],
  [1440, 900],
  [1920, 1080],
  [1024, 700],
];
const grow = (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });
const slotsOf = (L: Layout) => L.slots.filter((r) => r !== null);
/** Is any point of the rectangle on the felt as drawn? (Nearer than the corner radius to the felt's inner box.) */
/** How many are at the table a layout was made for. */
const nOf = (L: Layout): number => L.opponents.length + (L.me ? 1 : 0);
const hwOf = (L: Layout): number => feltHw(nOf(L));
const onFelt = (L: Layout, r: Rect): boolean => {
  const [a, b] = [toTable(L.felt, r.x, r.y), toTable(L.felt, r.x + r.w, r.y + r.h)];
  const apart = (lo: number, hi: number, half: number) => Math.max(0, lo - half, -half - hi);
  return Math.hypot(apart(a.x, b.x, hwOf(L) - TABLE.corner), apart(a.y, b.y, 1 - TABLE.corner)) < TABLE.corner;
};
const cornersOf = (r: Rect) => [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]] as const;
/** The windows the table is checked in for the size of its cards. */
const DESKTOPS: [number, number][] = [
  [1280, 720],
  [1440, 900],
  [1920, 1080],
];

/** When the finished piles come out of the tray, ms on the finale's clock: the middle's cards lie spread, and the tray has slid out. */
const outAt = TIMING.spread + TIMING.open;

/** Moves every player's whole spade suit into the tray and three hearts into slot 1, as if they had been played. */
function played(game: GameState): GameState {
  const g = withPile(game, 1, 0, 'H', 3);
  const hand = (p: GameState['players'][number]) => [...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.stock] as Card[];
  const tray = g.players.map((p) => hand(p).filter((c) => c.suit === 'S').sort((a, b) => a.rank - b.rank));
  return {
    ...g,
    tray,
    players: g.players.map((p) => {
      const rest = hand(p).filter((c) => c.suit !== 'S');
      return { ...p, nertz: rest.slice(0, 3), work: upWork([[rest[3]!], [rest[4]!], [rest[5]!], [rest[6]!]]), stock: rest.slice(7) };
    }),
  };
}

/** The grace countdown as a page would have measured it in a window `W` wide (table.css: 14 from the right edge, 44 high, 168 wide at most), where the table puts it. */
function graceAt(L: Layout, W: number): Rect {
  const box: Rect = { x: W - 14 - 168, y: 0, w: 168, h: 44 };
  return { ...box, y: countdownTop({ ...L, fit: { ...L.fit, countdown: box } }) };
}

describe('table layout', () => {
  it('seats 2 to 6 players around the felt with nothing overlapping anything, from every chair', () => {
    for (const [W, H] of WINDOWS) {
      for (let n = 2; n <= 6; n++) {
        const game = aced(inPlay(seats(n), lcg(n)));
        expect(checkInvariants(game)).toBeNull();
        for (let you = 0; you < n; you++) {
          const at = `${n} players, seat ${you}, ${W}x${H}`;
          const L = computeLayout(W, H, game, you);
          const me = L.me!.box;
          const hands = L.opponents.map(tagged);
          expect(L.opponents, at).toHaveLength(n - 1);
          // The corners that belong to something else: the chat button, the mute button and gear, the grace countdown.
          const chat: Rect = { x: 0, y: 0, w: 96, h: 46 };
          const knobs: Rect = { x: 0, y: H - 56, w: 104, h: 56 };
          const pill: Rect = graceAt(L, W);
          const trayOnScreen: Rect = { ...L.tray, w: W - L.tray.x };
          // (In a window narrower than the table is laid out for, your hand reaches the mute button's corner: a known limit.)
          const things = [...hands, me, trayOnScreen, chat, pill, ...(W >= 1280 ? [knobs] : [])];
          for (const [i, a] of things.entries()) for (const [j, b] of things.slice(i + 1).entries()) expect(overlap(a, b), `${at}: thing ${i} and thing ${i + 1 + j}`).toBe(false);
          // Someone else's count lies under your hand (table.css): so it never meets it.
          for (const o of L.opponents) expect(overlap(countBox(o.count, W, H), me), `${at}: seat ${o.seat}'s count`).toBe(false);
          for (const r of [...hands, me]) {
            expect(r.x, at).toBeGreaterThanOrEqual(0);
            expect(r.y, at).toBeGreaterThanOrEqual(0);
            expect(r.x + r.w, at).toBeLessThanOrEqual(W);
            expect(r.y + r.h, at).toBeLessThanOrEqual(H);
          }
          // The felt is in the middle of the window, on screen, above your hand, and no hand, tray or corner reaches onto it.
          expect(L.felt.cx, at).toBeCloseTo(W / 2);
          expect(L.middle, at).toEqual({ x: L.felt.cx - hwOf(L) * L.felt.u, y: L.felt.cy - L.felt.u, w: 2 * hwOf(L) * L.felt.u, h: 2 * L.felt.u });
          expect(L.middle.x, at).toBeGreaterThan(0);
          expect(L.middle.y, at).toBeGreaterThan(0);
          expect(L.middle.x + L.middle.w, at).toBeLessThan(W);
          expect(L.middle.y + L.middle.h, at).toBeLessThan(me.y);
          for (const r of things) expect(onFelt(L, r), at).toBe(false);
          // A full middle: 4 piles per player, each wholly on the felt, no two touching, none small.
          const piles = slotsOf(L);
          expect(piles, at).toHaveLength(4 * n);
          for (const [i, a] of piles.entries()) {
            expect(a.w, at).toBeGreaterThan(W >= 1280 ? 43 : 31); // (the small laptop: its side hands leave the felt less width)
            expect(a.w, at).toBeCloseTo(cardSize(n).w * L.felt.u);
            expect(a.h / a.w, at).toBeCloseTo(CARD_H / CARD_W);
            for (const [x, y] of cornersOf(a)) expect(offFelt(toTable(L.felt, x, y), nOf(L)), at).toBeLessThanOrEqual(1e-9);
            for (const b of piles.slice(i + 1)) expect(overlap({ x: a.x - 2, y: a.y - 2, w: a.w + 4, h: a.h + 4 }, b), at).toBe(false);
          }
          // The tray: as much of it beyond the right edge as on the table, beside your hand.
          expect(W - L.tray.x, at).toBeCloseTo(L.tray.w / 2);
          expect(L.tray.y, at).toBeGreaterThanOrEqual(me.y - 1);
        }
      }
    }
    expect(CARD_RATIO).toBeCloseTo(CARD_H / CARD_W); // the table's idea of a card is the one that is drawn
  });

  it('says how many of the others sit at your left, across the top and at your right: by their chairs up to six at the table, in a U beyond, in columns on a phone on its side and in rows on one held upright', () => {
    const at = (others: number, W: number, H: number) => Object.values(seating(others, W, H)).join(' ');
    // Up to six at the table: one at each side from four on, the rest across the top.
    expect([1, 2, 3, 4, 5].map((others) => at(others, 1280, 800))).toEqual(['0 1 0', '0 2 0', '1 1 1', '1 2 1', '1 3 1']);
    // Seven to ten: a third of the others at each side, as near as it comes. Never more than three in a column or in the row.
    expect([6, 7, 8, 9].map((others) => at(others, 1280, 800))).toEqual(['2 2 2', '2 3 2', '3 2 3', '3 3 3']);
    for (const [W, H] of [[800, 600], [1024, 768], [1366, 625], [1920, 1080]] as const) expect(at(9, W, H)).toBe('3 3 3');
    // A phone on its side has nobody above the felt, and a phone held upright nobody beside it.
    expect([1, 5, 6, 9].map((others) => at(others, 844, 390))).toEqual(['1 0 0', '3 0 2', '3 0 3', '5 0 4']);
    expect([1, 5, 9].map((others) => at(others, 390, 844))).toEqual(['0 1 0', '0 5 0', '0 9 0']);
  });

  it('seats seven to ten in a U in a window that is no phone\'s: a column of upright hands at each side that ends above your own, a row across the top between the two, and nothing on anything', () => {
    for (const [W, H] of [[1024, 768], [1280, 800], [1366, 625], [1920, 1080], [800, 600]] as const) {
      for (let n = 7; n <= 10; n++) {
        const game = aced(inPlay(seats(n), lcg(n)));
        const { left, top, right } = seating(n - 1, W, H);
        for (const you of [0, n - 1]) {
          const at = `${n} players, seat ${you}, ${W}x${H}`;
          const L = computeLayout(W, H, game, you);
          expect([L.shape, L.cols], at).toEqual(['wide', true]);
          // Everyone else in seat order, clockwise from your left: up the left side, across the top, down the right side.
          expect(L.opponents.map((o) => o.seat), at).toEqual(seats(n - 1).map((k) => (you + 1 + k) % n));
          const [lefts, tops, rights] = [L.opponents.slice(0, left), L.opponents.slice(left, left + top), L.opponents.slice(left + top)];
          expect([lefts.length, tops.length, rights.length], at).toEqual([left, top, right]);
          const me = L.me!.box;
          const felt = L.middle;
          // Someone is across the top (not everyone in two columns, as on a phone on its side): above the felt, from left
          // to right, each hand the other way round as one seen from across the table is.
          expect(top, at).toBeGreaterThan(0);
          tops.forEach((o, i) => {
            expect(o.box.y + o.box.h, at).toBeLessThan(felt.y);
            expect([o.flip, o.turn], at).toEqual([true, 0]);
            if (i > 0) expect(o.box.x, at).toBeGreaterThan(tops[i - 1]!.box.x + tops[i - 1]!.box.w);
          });
          // The columns: upright hands beside the felt, the left one from the bottom up and the right one from the top
          // down. Both end above your hand: none runs down beside it.
          for (const [side, column] of [['left', lefts], ['right', rights]] as const) {
            column.forEach((o, i) => {
              expect(o.turn, at).toBe(0);
              if (side === 'left') expect(o.box.x + o.box.w, at).toBeLessThan(felt.x);
              else expect(o.box.x, at).toBeGreaterThan(felt.x + felt.w);
              expect(o.box.y + o.box.h, at).toBeLessThan(me.y);
              if (i > 0) expect(o.box.y > column[i - 1]!.box.y, at).toBe(side === 'right');
            });
          }
          // The row is between the two columns, not over them.
          expect(tops[0]!.box.x, at).toBeGreaterThan(lefts[0]!.box.x + lefts[0]!.box.w);
          expect(tops.at(-1)!.box.x + tops.at(-1)!.box.w, at).toBeLessThan(rights[0]!.box.x);
          // Nothing overlaps anything: no hand another, yours, the tray, or a corner that belongs to something else (the
          // chat button, the menu's, the grace countdown, which keeps its corner). And the felt is clear of them all.
          const chat: Rect = { x: 0, y: 0, w: 96, h: 46 };
          const knobs: Rect = { x: 0, y: H - 56, w: 104, h: 56 };
          const pill: Rect = graceAt(L, W);
          expect(pill.y, at).toBe(12);
          const hands = L.opponents.map(tagged);
          const things = [...hands, me, { ...L.tray, w: W - L.tray.x }, chat, pill, ...(W >= 1280 ? [knobs] : [])];
          for (const [i, a] of things.entries()) for (const [j, b] of things.slice(i + 1).entries()) expect(overlap(a, b), `${at}: thing ${i} and thing ${i + 1 + j}`).toBe(false);
          for (const r of hands) expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H, at).toBe(true);
          for (const r of things) expect(onFelt(L, r), at).toBe(false);
          expect(felt.y + felt.h, at).toBeLessThan(me.y);
          expect(slotsOf(L), at).toHaveLength(4 * n);
        }
      }
    }
  });

  it('keeps a phone on its side in two columns and a phone held upright in rows, however many are at the table', () => {
    for (const n of [4, 7, 10]) {
      const game = inPlay(seats(n), lcg(n));
      const side = computeLayout(844, 390, game, 0);
      expect([side.shape, side.cols], `${n} players`).toEqual(['low', true]);
      // Nobody above the felt: everyone beside it, upright.
      for (const o of side.opponents) expect(o.turn === 0 && (o.box.x + o.box.w <= side.middle.x || o.box.x >= side.middle.x + side.middle.w), `${n} players`).toBe(true);
      const upright = computeLayout(390, 844, game, 0);
      expect([upright.shape, upright.cols], `${n} players`).toEqual(['tall', false]);
      for (const o of upright.opponents) expect(o.box.y + o.box.h, `${n} players`).toBeLessThanOrEqual(upright.middle.y);
    }
  });

  it('whoever watches a table of more than six without a seat has the first player\'s hand at the bottom and the rest in the U', () => {
    for (const n of [7, 10]) {
      const L = computeLayout(1280, 800, aced(inPlay(seats(n), lcg(n))), 99);
      const { left, top } = seating(n - 1, 1280, 800);
      expect(L.me).toBeNull();
      expect(L.opponents.map((o) => o.seat)).toEqual(seats(n));
      const [first, ...rest] = L.opponents;
      expect(first!.box.y).toBeGreaterThan(L.middle.y + L.middle.h);
      expect(first!.box.x + first!.box.w / 2).toBeCloseTo(640);
      rest.forEach((o, i) => {
        if (i < left) expect(o.box.x + o.box.w).toBeLessThan(L.middle.x);
        else if (i < left + top) expect(o.box.y + o.box.h).toBeLessThan(L.middle.y);
        else expect(o.box.x).toBeGreaterThan(L.middle.x + L.middle.w);
      });
      const hands = L.opponents.map(tagged);
      for (const [i, a] of hands.entries()) {
        expect(onFelt(L, a)).toBe(false);
        expect(a.y >= 0 && a.y + a.h <= 800).toBe(true);
        for (const b of hands.slice(i + 1)) expect(overlap(a, b)).toBe(false);
      }
    }
  });

  it('cards in the middle are a good size at desktop sizes: 50px and up at 1280x720', () => {
    const sizes: Record<string, number[]> = {};
    for (const [W, H] of DESKTOPS) {
      sizes[`${W}x${H}`] = [2, 3, 4, 5, 6].map((n) => {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0);
        // Never larger than your own cards, and not much smaller than half of them even with six at the table.
        expect(L.fs).toBeLessThanOrEqual(L.me!.s);
        expect(L.fs).toBeGreaterThan(L.me!.s * 0.42);
        return Math.round(L.fs * CARD_W * 10) / 10;
      });
    }
    // The widths, in px, for 2, 3, 4, 5 and 6 players. (Before the felt stopped being turned for every seat, 1280x720
    // had 49/37/34/26/28.)
    expect(sizes).toEqual({
      '1280x720': [64.6, 66.8, 70.6, 66.9, 61.3],
      '1440x900': [84.7, 87.5, 87.6, 80.5, 73.5],
      '1920x1080': [104.9, 108.3, 113.8, 107.6, 100.6],
    });
  });

  it('is one felt for everybody, the same way up from every chair: only the seating differs', () => {
    for (const [W, H] of [[1280, 720], [1440, 900], [1920, 1080]] as const) {
      for (let n = 2; n <= 6; n++) {
        const game = aced(inPlay(seats(n), lcg(n)));
        const layouts = seats(n).map((you) => computeLayout(W, H, game, you));
        for (const [you, L] of layouts.entries()) {
          // The same felt in the same place of the window, and every pile at the same place on it, whoever looks.
          expect(L.felt).toEqual(layouts[0]!.felt);
          expect(L.slots).toEqual(layouts[0]!.slots);
          expect(L.fs).toBe(layouts[0]!.fs);
          L.slots.forEach((r, i) => {
            const c = { x: r!.x + r!.w / 2, y: r!.y + r!.h / 2 };
            // Each pile is drawn at its place in table space: so far across and so far down the felt, not turned.
            expect((c.x - L.felt.cx) / L.felt.u).toBeCloseTo(game.slots[i]!.at.x, 6);
            expect((c.y - L.felt.cy) / L.felt.u).toBeCloseTo(game.slots[i]!.at.y, 6);
            const p = toTable(L.felt, c.x, c.y);
            expect(p.x).toBeCloseTo(game.slots[i]!.at.x, 6);
            expect(p.y).toBeCloseTo(game.slots[i]!.at.y, 6);
          });
          // You are at the bottom: your hand lies straight below the felt.
          expect(L.me!.seat).toBe(you);
          expect(L.me!.box.y).toBeGreaterThan(L.middle.y + L.middle.h);
          expect(L.me!.box.x + L.me!.box.w / 2).toBeCloseTo(W / 2);
          // Everyone else in seat order, clockwise from your left: where the kth chair round a table from yours is.
          expect(L.opponents.map((o) => o.seat)).toEqual(seats(n - 1).map((k) => (you + 1 + k) % n));
          L.opponents.forEach((o, k) => {
            const dir = seatDir(k + 1, n);
            const from = { x: o.box.x + o.box.w / 2 - L.felt.cx, y: o.box.y + o.box.h / 2 - L.felt.cy };
            if (Math.abs(dir.x) > 0.3) expect(Math.sign(from.x)).toBe(Math.sign(dir.x));
            if (dir.y < -0.4) expect(o.box.y + o.box.h).toBeLessThan(L.middle.y); // across: along the top edge
            else expect(Math.abs(from.x)).toBeGreaterThan(hwOf(L) * L.felt.u); // a neighbour: beside the felt
          });
        }
        // The hands are where they are for the chair, not for the player: every chair sees the same arrangement of
        // hands, with different people in them.
        for (const L of layouts) expect(L.opponents.map((o) => [o.box.x, o.box.y, o.flip])).toEqual(layouts[0]!.opponents.map((o) => [o.box.x, o.box.y, o.flip]));
        if (n % 2 === 0) {
          // The player opposite is at the top of my screen and I am at the top of theirs; the piles are where they are for both.
          const [mine, theirs] = [layouts[0]!, layouts[n / 2]!];
          expect(mine.opponents.find((o) => o.seat === n / 2)!.box.y).toBeLessThan(mine.middle.y);
          expect(theirs.opponents.find((o) => o.seat === 0)!.box.y).toBeLessThan(theirs.middle.y);
        }
      }
    }
    expect(seatDir(0, 4)).toEqual({ x: -0, y: 1 }); // your own chair: straight down
    for (const [k, n, x, y] of [[1, 4, -1, 0], [2, 4, 0, -1], [3, 4, 1, 0], [1, 2, 0, -1], [1, 6, -Math.sin(Math.PI / 3), 0.5]] as const) {
      expect(seatDir(k, n).x).toBeCloseTo(x);
      expect(seatDir(k, n).y).toBeCloseTo(y);
    }
  });

  it('puts the count of every nertz pile at the bottom right corner of the pile as it lies in its hand, mostly off the card and clear of the first work pile', () => {
    // A card as it is drawn: one turned on its side covers its box turned about its middle.
    const drawn = (r: Rect, turn: number): Rect => (turn ? { x: r.x + (r.w - r.h) / 2, y: r.y + (r.h - r.w) / 2, w: r.h, h: r.w } : r);
    for (const [W, H] of [...WINDOWS, [390, 780], [844, 390]] as [number, number][]) {
      for (let n = 2; n <= 6; n++) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, { onLeft: seats(n) }); // (every hand with its nertz pile on the left: the count is at the pile's right corner, beside the first work pile)
        for (const s of [L.me!, ...L.opponents]) {
          const { x, y, d } = s.count;
          const pile = drawn(s.nertz, s.turn);
          const disc = { x: x - d / 2, y: y - d / 2, w: d, h: d };
          expect(overlap(disc, pile)).toBe(true);
          // Out from its owner's side of the pile: the far side from the felt for a neighbour, the bottom otherwise.
          const out = s.turn === 90 ? pile.x - x : s.turn ? x - (pile.x + pile.w) : y - (pile.y + pile.h);
          expect(out).toBeGreaterThan(0);
          expect(out).toBeLessThan(d / 2);
          expect(overlap(disc, drawn(s.workAt[0]!, s.turn))).toBe(false);
          if (!s.turn) expect(x).toBeGreaterThan(pile.x + pile.w / 2); // the right-hand corner
          expect(d).toBeLessThanOrEqual(Math.max(15, s.nertz.w)); // (15 across is the least that reads)
        }
        // Larger on your own cards than on anyone else's, never smaller.
        for (const o of L.opponents) expect(L.me!.count.d).toBeGreaterThanOrEqual(o.count.d);
      }
    }
  });

  it('draws the hand of a player across the table the other way round, and a neighbour\'s the same way as yours', () => {
    for (let n = 2; n <= 6; n++) {
      const L = computeLayout(1280, 720, inPlay(seats(n), lcg(n)), 0);
      expect(L.me!.flip).toBe(false);
      expect(L.me!.nertz.x).toBeLessThan(L.me!.stock.x);
      for (const o of L.opponents) {
        const across = o.box.y + o.box.h < L.middle.y; // along the top edge
        expect(o.flip).toBe(across);
        if (o.turn) {
          // A neighbour's hand runs down the side, facing the felt: their left is up on your left, down on your right.
          expect(across).toBe(false);
          expect(o.turn).toBe(o.box.x < L.middle.x ? 90 : -90);
          expect(o.nertz.y < o.stock.y).toBe(o.turn === 90);
        } else {
          // Their left is your right: the nertz pile, leftmost for its owner, is at the right-hand end.
          expect(o.nertz.x < o.stock.x).toBe(!across);
        }
        for (const r of [o.nertz, o.stock, o.waste, ...o.work]) {
          // Each pile's middle is within the hand's box.
          expect(inside(grow(o.box, 0.01), r.x + r.w / 2, r.y + r.h / 2)).toBe(true);
        }
      }
    }
  });

  it('sits a neighbour\'s hand beside the felt, level with its middle, and their name off the felt (SMI-552)', () => {
    for (const [W, H] of [...WINDOWS, [1280, 800], [1600, 900]] as [number, number][]) {
      for (let n = 4; n <= 6; n++) {
        const at = `${W}x${H}, ${n} players`;
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0);
        const sides = L.opponents.filter((o) => o.turn);
        expect(sides, at).toHaveLength(2);
        const felt = grow(L.middle, L.rim + 1); // (with its rim)
        for (const o of sides) {
          const mid = o.box.y + o.box.h / 2;
          expect(mid, at).toBeGreaterThan(L.middle.y);
          expect(mid, at).toBeLessThan(L.middle.y + L.middle.h);
          // The name line as wide as it may be, from the window's edge.
          const name: Rect = { x: o.turn === 90 ? o.box.x : o.box.x + o.box.w - TAG_SIDE_W, y: o.box.y - TAG_H, w: TAG_SIDE_W, h: TAG_H };
          expect(overlap(name, felt), at).toBe(false);
          // Beside the felt it is level with the felt's middle (over it, above the felt's top).
          if (name.x + name.w <= felt.x || name.x >= felt.x + felt.w) expect(Math.abs(mid - (L.middle.y + L.middle.h / 2)), at).toBeLessThan(1);
        }
      }
    }
  });

  it('an upright tablet seats the others in rows above a felt the width of the window, their cards larger than round the felt; a desktop keeps them round it (SMI-679)', () => {
    for (const [W, H] of [[768, 1024], [820, 1180], [1024, 1366]] as const) {
      for (let n = 3; n <= 10; n++) {
        const at = `${W}x${H}, ${n} players`;
        const L = computeLayout(W, H, aced(inPlay(seats(n), lcg(n))), 0);
        expect([L.cols, L.opponents.some((o) => o.turn)], at).toEqual([false, false]);
        expect(L.middle.w, at).toBeCloseTo(W - 32); // (the felt is held by the window's width alone)
        for (const o of L.opponents) expect(o.nertz.w, at).toBeGreaterThanOrEqual(n <= 6 ? 36 : 28);
        const things = [...L.opponents.map(tagged), L.me!.box];
        for (const [i, a] of things.entries()) for (const [j, b] of things.slice(i + 1).entries()) expect(overlap(a, b), `${at}: thing ${i} and thing ${i + 1 + j}`).toBe(false);
        for (const o of L.opponents) {
          expect(onFelt(L, tagged(o)), at).toBe(false);
          expect(o.box.x >= 0 && o.box.x + o.box.w <= W && o.box.y + o.box.h < L.middle.y, at).toBe(true);
          expect(o.box.y - TAG_H, at).toBeGreaterThanOrEqual(44); // under the buttons in the corners and the grace countdown (44 high: table.css `.grace`)
        }
      }
    }
    for (const [W, H] of [[1024, 768], [1280, 800], [1440, 900]] as const) {
      for (let n = 4; n <= 8; n++) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0);
        expect(L.cols || L.opponents.filter((o) => o.turn).length === 2, `${W}x${H}, ${n} players`).toBe(true);
      }
    }
  });

  it('someone who is not in the round watches from the first player\'s chair, with that player\'s hand small at the bottom', () => {
    for (let n = 2; n <= 6; n++) {
      const L = computeLayout(1280, 720, aced(inPlay(seats(n), lcg(n))), 99);
      expect(L.me).toBeNull();
      expect(L.opponents).toHaveLength(n);
      const hands = L.opponents.map(tagged);
      for (const [i, a] of hands.entries()) {
        expect(onFelt(L, a)).toBe(false);
        expect(a.y + a.h).toBeLessThanOrEqual(720);
        for (const b of hands.slice(i + 1)) expect(overlap(a, b)).toBe(false);
      }
      expect(L.opponents[0]!.box.y).toBeGreaterThan(L.middle.y + L.middle.h);
      expect(slotsOf(L)).toHaveLength(4 * n);
    }
  });

  it('whoever watches without a seat has the foot of the window for the line that says so: the felt is above it, and so is every hand round the felt or in the right-hand column, and the count on its nertz pile', () => {
    for (const [W, H] of [[1374, 701], [1024, 600], [1280, 720], [1920, 1080], [800, 520], [844, 390], [390, 844]] as const) {
      for (let n = 2; n <= 8; n++) {
        const L = computeLayout(W, H, aced(inPlay(seats(n), lcg(n))), -1);
        const at = `${W}x${H}, ${n} playing`;
        const line = H - 12 - WATCH.h;
        expect(L.me, at).toBeNull();
        expect(L.middle.y + L.middle.h, at).toBeLessThanOrEqual(line);
        // (In rows above the felt, nobody is near the line. In columns, the right-hand one stops above it; the left-hand
        // one comes down beside it as it does beside a hand, as far as the menu's button.)
        const over = L.shape === 'tall' ? [] : L.shape === 'low' ? L.opponents.filter((o) => o.box.x > W / 2) : L.opponents;
        for (const o of over) {
          expect(o.box.y + o.box.h, at).toBeLessThanOrEqual(line + 0.01);
          const count = countBox(o.count, W, H);
          expect(count.y + count.h, at).toBeLessThanOrEqual(line + 0.01);
        }
      }
    }
  });

  it('keeps everyone\'s hand and its count off the tray: seated, come in mid-round, or watching without a seat (SMI-380)', () => {
    const bad: string[] = [];
    for (const [W, H] of [[734, 224], [734, 340], [667, 375], [844, 390], [800, 520], [1280, 600], [1280, 800], [1920, 1080], [393, 609]] as const) {
      for (let n = 2; n <= 8; n++) {
        const game = aced(inPlay(seats(n), lcg(n)));
        for (const keep of [{ t: 0, l: 0, r: 0, b: 0 }, { t: 0, l: 47, r: 47, b: 21 }]) {
          for (const [who, L] of [['seated', computeLayout(W, H, game, 0, { keep })], ['sitting', computeLayout(W, H, game, n, { keep, sitting: [n] })], ['watching', computeLayout(W, H, game, -1, { keep })]] as const) {
            const tray = { ...L.tray, w: W - L.tray.x };
            const hit = L.opponents.filter((o) => overlap(tray, tagged(o)) || overlap(tray, countBox(o.count, W, H, keep)));
            if (hit.length) bad.push(`${W}x${H}, ${n} playing${keep.l ? ', notched' : ''}, ${who}: ${hit.map((o) => o.seat).join(', ')}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('whoever watches on a phone on its side sees every hand whole, up to 7 at the table (8 from 360 high): the tray leaves the right-hand column its height (SMI-588)', () => {
    const bad: string[] = [];
    const on = (a: Rect, b: Rect) => overlap({ x: a.x + 0.25, y: a.y + 0.25, w: a.w - 0.5, h: a.h - 0.5 }, b);
    for (const [W, H] of [[568, 320], [640, 360], [667, 375], [740, 360], [800, 360], [844, 390], [844, 340], [852, 393], [932, 430], [932, 380]] as const) {
      for (let n = 2; n <= (H >= 360 ? 8 : 7); n++) {
        // (Someone watching, their eye on its own top right; the chat's buttons top left.)
        const fit = { ...NO_FITTINGS, chat: { x: 10, y: 10, w: 78, h: 32 }, eye: { x: W - 10 - 50, y: 10, w: 50, h: 32 } };
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), -1, { fit });
        expect(L.shape).toBe('low');
        const hands = L.opponents.map(tagged);
        hands.forEach((a, i) => hands.slice(i + 1).forEach((b) => on(a, b) && bad.push(`${W}x${H}, ${n} playing`)));
      }
    }
    expect(bad).toEqual([]);
  });

  it('maps table space to the screen and back exactly, on the felt and off it, the same from every chair', () => {
    const game = inPlay(seats(5), lcg(5));
    const L = computeLayout(1280, 720, game, 3);
    for (const p of [{ x: 0, y: 0 }, { x: 0.3, y: -0.8 }, { x: -hwOf(L), y: 0 }, { x: 4.5, y: 1.7 }]) {
      const s = toScreen(L.felt, p);
      const back = toTable(L.felt, s.x, s.y);
      expect(back.x).toBeCloseTo(p.x, 9);
      expect(back.y).toBeCloseTo(p.y, 9);
      // The same point of the table is the same point of the window for every player (in windows of one size).
      for (let you = 0; you < 5; you++) expect(toScreen(computeLayout(1280, 720, game, you).felt, p)).toEqual(s);
    }
    // The centre of the table is the centre of the felt; one unit is the same distance across and down; the felt's
    // box is its box as drawn.
    expect(toScreen(L.felt, { x: 0, y: 0 })).toEqual({ x: L.felt.cx, y: L.felt.cy });
    expect(toScreen(L.felt, { x: 1, y: 1 })).toEqual({ x: L.felt.cx + L.felt.u, y: L.felt.cy + L.felt.u });
    expect(toScreen(L.felt, { x: -hwOf(L), y: -1 })).toEqual({ x: L.middle.x, y: L.middle.y });
    // In a larger window the felt is larger and somewhere else, and the same point of the table is still the same
    // share of the way across and down it.
    const big = computeLayout(1920, 1080, game, 0);
    expect(big.felt.u).toBeGreaterThan(L.felt.u);
    for (const p of [{ x: 1.3, y: -0.4 }, { x: -2, y: 0.7 }]) {
      const [a, b] = [toScreen(L.felt, p), toScreen(big.felt, p)];
      expect((a.x - L.middle.x) / L.middle.w).toBeCloseTo((b.x - big.middle.x) / big.middle.w, 9);
      expect((a.y - L.middle.y) / L.middle.h).toBeCloseTo((b.y - big.middle.y) / big.middle.h, 9);
    }
  });

  it('draws a pile exactly where it lies and nothing where there is none', () => {
    const game = inPlay(seats(4), lcg(4));
    const ace = (owner: number): Card => ({ id: `ace${owner}`, owner, suit: 'S', rank: 1 });
    const placed: GameState = { ...game, slots: game.slots.map((s, i) => (i === 2 ? { cards: [ace(0)], at: { x: 1.25, y: -0.4, r: 1.5 } } : s)) };
    const L = computeLayout(1280, 720, placed, 1);
    expect(L.slots.map((r) => r !== null)).toEqual(seats(16).map((i) => i === 2));
    const r = L.slots[2]!;
    const p = toTable(L.felt, r.x + r.w / 2, r.y + r.h / 2);
    expect([p.x, p.y]).toEqual([expect.closeTo(1.25, 6), expect.closeTo(-0.4, 6)]);
    expect(r.rot).toBe(1.5);
    const card = L.cards.find((c) => c.card.id === 'ace0')!;
    expect([card.x, card.y, card.rot, card.pile, card.at]).toEqual([r.x, r.y, 1.5, 'slot', 2]);
    // Everyone has it at that very place.
    for (let you = 0; you < 4; you++) expect(computeLayout(1280, 720, placed, you).slots[2]).toEqual(r);
    // What is drawn is what the places go by: the card's rectangle on screen is its footprint in table space.
    const size = cardSize(4);
    expect(r.w / L.felt.u).toBeCloseTo(size.w, 9);
    expect(r.h / L.felt.u).toBeCloseTo(size.h, 9);
  });

  it('keeps the tray where it is whatever is in it, shows the near side of every pile, and takes a drop anywhere out to the edge', () => {
    for (const [W, H] of [[1280, 720], [1440, 900]] as [number, number][]) {
      for (let n = 2; n <= 6; n++) {
        const full = played(inPlay(seats(n), lcg(n)));
        const empty = computeLayout(W, H, { ...full, tray: [] }, 0);
        for (const piles of [0, 1, n]) {
          const game = { ...full, tray: full.tray.slice(0, piles) };
          const L = computeLayout(W, H, game, 0);
          expect(L.tray).toEqual(empty.tray);
          expect(L.slots).toEqual(empty.slots);
          const kings = L.cards.filter((c) => c.pile === 'tray' && 'rank' in c.card && c.card.rank === 13);
          expect(kings).toHaveLength(piles);
          for (const c of kings) {
            const w = c.s * CARD_W;
            expect(w).toBeGreaterThanOrEqual(slotsOf(L)[0]!.w - 1e-9); // never smaller than in the middle
            expect(inside(L.tray, c.x + 1, c.y + 1)).toBe(true);
            expect(Math.min(c.x - L.tray.x, c.y - L.tray.y)).toBeGreaterThanOrEqual(L.trayPad - 1e-9); // in from its edge: its rail (table.css), then clear felt
            expect(L.trayPad - L.trayRail).toBeGreaterThanOrEqual(6 - 1e-9);
            expect(W - c.x).toBeGreaterThan(w * 0.5); // more than half of the King is on the table...
            expect(c.x + w).toBeGreaterThan(W); // ...and the rest of it is over the edge
            expect(c.y + w * (CARD_H / CARD_W)).toBeLessThanOrEqual(L.tray.y + L.tray.h + 0.01);
          }
        }
        // The drop area: all of the visible tray and more, out past the edge of the window, and never a pile or your hand.
        const L = computeLayout(W, H, full, 0);
        const mid = L.tray.y + L.tray.h / 2;
        expect(inside(L.trayHit, L.tray.x + 2, L.tray.y + 2)).toBe(true);
        expect(inside(L.trayHit, L.tray.x - 5, mid)).toBe(true);
        expect(inside(L.trayHit, W - 1, mid)).toBe(true);
        expect(inside(L.trayHit, W + 200, mid)).toBe(true); // a captured pointer can be outside the window
        for (const r of slotsOf(L)) expect(overlap(L.trayHit, r)).toBe(false);
        // Slid out for a finished pile in hand: further in and taller, the piles spread over it, every one still showing; the drop area takes all of it.
        const out = computeLayout(W, H, full, 0, { hands: full.players, tray: 'open' });
        expect(out.tray).toEqual(L.tray);
        expect(out.trayHit).toEqual(L.trayHit);
        expect(out.trayOpen.x).toBeLessThan(L.tray.x - slotsOf(L)[0]!.w);
        expect(out.trayOpen.y).toBeLessThan(L.tray.y);
        expect(inside(out.trayHit, out.trayOpen.x + 1, out.trayOpen.y + 1)).toBe(true);
        // Your stock and waste, where the slid-out tray does not lie over them (upright, under it), put a pile back: they are not the tray.
        for (const c of out.cards.filter((c) => c.mine && (c.pile === 'stock' || c.pile === 'waste'))) {
          const foot = { x: c.x + 2, y: c.y + c.s * CARD_H - 2 };
          if (!inside(out.trayOpen, foot.x, foot.y)) expect(inside(out.trayHit, foot.x, foot.y)).toBe(false);
        }
        const spread = out.cards.filter((c) => c.pile === 'tray' && 'rank' in c.card && c.card.rank === 13);
        expect(spread).toHaveLength(n);
        for (const c of spread) {
          const w = c.s * CARD_W;
          expect(inside(out.trayOpen, c.x + 1, c.y + 1)).toBe(true);
          expect(Math.min(c.x - out.trayOpen.x, c.y - out.trayOpen.y)).toBeGreaterThanOrEqual(out.trayPad - 1e-9);
          expect(W - c.x).toBeGreaterThan(w * 0.5);
          expect(c.y + w * (CARD_H / CARD_W)).toBeLessThanOrEqual(out.trayOpen.y + out.trayOpen.h + 0.01);
        }
        const rest = L.cards.filter((c) => c.pile === 'tray' && 'rank' in c.card && c.card.rank === 13);
        expect(spread.at(-1)!.y - spread[0]!.y).toBeGreaterThan(rest.at(-1)!.y - rest[0]!.y);
      }
    }
  });

  it('slid out, every tilted pile lies clear of the rail and wholly in the window (SMI-435)', () => {
    const full = played(inPlay(seats(6), lcg(6)));
    for (const [W, H] of [[1280, 800], [852, 393], [393, 852], [734, 337]] as [number, number][]) {
      for (const piles of [1, 3, 6]) {
        const L = computeLayout(W, H, { ...full, tray: full.tray.slice(0, piles) }, 0, { hands: full.players, tray: 'open' });
        const at = `${W}x${H}, ${piles} piles`;
        expect(L.trayPad - L.trayRail, at).toBeGreaterThanOrEqual(6 - 1e-9);
        const kings = L.cards.filter((c) => c.pile === 'tray' && 'rank' in c.card && c.card.rank === 13);
        expect(kings, at).toHaveLength(piles);
        const xs: number[] = [];
        for (const c of kings) {
          // The card turns about its middle (cards.css: .flip); its four corners, turned.
          const w = c.s * CARD_W;
          const h = c.s * CARD_H;
          const a = (c.rot * Math.PI) / 180;
          const mid = { x: c.x + w / 2, y: c.y + h / 2 };
          for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
            const px = mid.x + (dx * w * Math.cos(a)) / 2 - (dy * h * Math.sin(a)) / 2;
            const py = mid.y + (dx * w * Math.sin(a)) / 2 + (dy * h * Math.cos(a)) / 2;
            expect(px, at).toBeGreaterThanOrEqual(L.trayOpen.x + L.trayPad - 1e-6);
            expect(py, at).toBeGreaterThanOrEqual(L.trayOpen.y + L.trayPad - 1e-6);
            expect(py, at).toBeLessThanOrEqual(L.trayOpen.y + L.trayOpen.h - L.trayPad + 1e-6);
            expect(px, at).toBeLessThanOrEqual(W + 1e-6);
          }
          xs.push(c.x);
        }
        // Still a scatter, not a column.
        if (piles >= 3) expect(Math.max(...xs) - Math.min(...xs), at).toBeGreaterThan(kings[0]!.s * CARD_W * 0.3);
      }
    }
  });

  it('drop areas never touch: a card released between two piles is on neither', () => {
    for (const [W, H] of WINDOWS) {
      for (let n = 2; n <= 6; n++) {
        const L = computeLayout(W, H, aced(inPlay(seats(n), lcg(n))), 0);
        const hits = [...L.slotHit.filter((r) => r !== null), ...L.me!.workHit];
        for (const [i, a] of hits.entries()) for (const b of hits.slice(i + 1)) expect(overlap(a, b)).toBe(false);
        // Each area holds its own pile, and reaches only a little way past it.
        L.slots.forEach((r, i) => {
          expect(inside(L.slotHit[i]!, r!.x + r!.w / 2, r!.y + r!.h / 2)).toBe(true);
          expect(inside(L.slotHit[i]!, r!.x - r!.w * 0.07, r!.y + r!.h / 2)).toBe(false);
        });
        const [w0, w1] = [L.me!.work[0]!, L.me!.work[1]!];
        expect(hits.some((h) => inside(h, (w0.x + w0.w + w1.x) / 2, w0.y + 10))).toBe(false);
      }
    }
  });

  it('shows face-down work cards as backs under the face-up card, in every hand', () => {
    const game = viewFor(inPlay(seats(3), lcg(9)), 0); // what a client is actually sent
    const L = computeLayout(1280, 800, game, 0);
    for (const p of game.players) {
      p.work.forEach(({ cards: pile, down }) => {
        const placed = pile.map((c) => L.cards.find((x) => x.card.id === c.id)!);
        expect(placed.map((c) => c.face === 'up')).toEqual(pile.map((_, j) => j >= down));
        for (let j = 1; j < placed.length; j++) expect(placed[j]!.y).toBeGreaterThan(placed[j - 1]!.y);
      });
    }
  });

  it('every work card says which pile of its hand it lies in, looked at or not: a pile fanning out is cards shifting where they are, not travelling', () => {
    const game = viewFor(inPlay(seats(3), lcg(9)), 0);
    for (const peek of [null, 2]) {
      const L = computeLayout(1280, 800, game, 0, { peek });
      for (const p of game.players) {
        p.work.forEach(({ cards: pile }, i) => {
          const placed = pile.map((c) => L.cards.find((x) => x.card.id === c.id)!);
          expect(placed.map((c) => [c.pile, c.at])).toEqual(pile.map(() => ['work', i]));
          for (let j = 1; j < placed.length; j++) expect(placed[j]!.z).toBeGreaterThan(placed[j - 1]!.z);
        });
      }
    }
  });

  it('loosens the centre piles out from under their top cards, then turns them over where they lie', () => {
    const game = played(inPlay(seats(4), lcg(11)));
    for (const [W, H] of [[1280, 800], [1024, 700], [852, 393], [393, 852]] as const) {
      const [live, ruffle, flip] = [computeLayout(W, H, game, 0), computeLayout(W, H, game, 0, { stage: 'ruffle' }), computeLayout(W, H, game, 0, { stage: 'flip' })];
      const at = (L: Layout) => new Map(L.cards.map(({ card, x, y, s, rot }) => [card.id, { x, y, s, rot }]));
      // The hands stay where they were in play.
      const loosened = at(ruffle);
      for (const c of live.cards.filter((c) => c.pile !== 'slot')) expect(loosened.get(c.card.id), `${W}×${H} ${c.card.id}`).toEqual(at(live).get(c.card.id));
      // Every card of a centre pile comes out from the pile's place, still face-up, and lies a little off the last.
      for (const c of ruffle.cards.filter((c) => c.pile === 'slot')) {
        const r = ruffle.slots[c.at]!;
        expect(c.from).toEqual({ x: r.x, y: r.y, rot: r.rot });
        expect(c.face).toBe('up');
      }
      // Then nothing moves while they turn over: they only turn.
      const turned = at(flip);
      for (const [id, was] of loosened) expect(turned.get(id), `${W}×${H} ${id}`).toEqual(was);
      expect(flip.cards.filter((c) => c.pile === 'slot').every((c) => c.face === 'down')).toBe(true);
    }
  });

  it('cascades tray piles so that a strip of each shows, face-down, and brings them out for the end of the round', () => {
    const game = played(inPlay(seats(4), lcg(11)));
    const live = computeLayout(1280, 800, game, 0);
    const kings = live.cards.filter((c) => c.pile === 'tray' && 'rank' in c.card && c.card.rank === 13).sort((a, b) => a.at - b.at);
    expect(kings).toHaveLength(4);
    for (let k = 1; k < kings.length; k++) {
      expect(kings[k]!.y - kings[k - 1]!.y).toBeGreaterThan(8); // a strip of each King stays visible
      expect(kings[k]!.z).toBeGreaterThan(kings[k - 1]!.z);
    }
    for (const c of kings) expect(inside(live.tray, c.x + 1, c.y + 1)).toBe(true);

    const flip = computeLayout(1280, 800, game, 0, { stage: 'flip' });
    expect(flip.cards.filter((c) => c.pile === 'slot').every((c) => c.face !== 'up')).toBe(true);
    // A finished pile lies face-down in the tray from the moment it is put aside.
    expect([...live.cards, ...flip.cards].filter((c) => c.pile === 'tray').every((c) => c.face !== 'up')).toBe(true);
    // The centre piles are spread out first (on the finale's canvas); the tray's piles are still in the tray.
    const spread = computeLayout(1280, 800, game, 0, { stage: 'spread' });
    expect(spread.cards.some((c) => c.pile === 'slot')).toBe(false);
    expect(spread.cards.filter((c) => c.pile === 'tray').every((c) => inside(spread.tray, c.x + 1, c.y + 1))).toBe(true);
    const out = computeLayout(1280, 800, game, 0, { stage: 'out' });
    expect(out.cards.filter((c) => c.pile === 'tray').every((c) => c.face !== 'up' && !inside(out.tray, c.x + 1, c.y + 1))).toBe(true);
    // The tray is in one state, said in one place (`trayOf`). In play it is slid out while it is wanted, whatever
    // wants it. The round's end goes by its schedule: at rest while the middle turns and spreads, slid out with its
    // piles spread over it ('open'), its piles out of it ('out'), and put away once the wash has them.
    expect((['live', 'flip', 'spread', 'open', 'out', 'wash', 'sort', 'won', 'sheet'] as const).map((stage) => [trayOf(stage, false), trayOf(stage, true)])).toEqual([
      ['rest', 'open'],
      ['rest', 'rest'],
      ['rest', 'rest'],
      ['open', 'open'],
      ['out', 'out'],
      ['rest', 'rest'],
      ['rest', 'rest'],
      ['rest', 'rest'],
      ['rest', 'rest'],
    ]);
    const at = (stage: Stage, wanted = false) => computeLayout(1280, 800, game, 0, { stage, hands: game.players, tray: trayOf(stage, wanted) });
    const from = (L: Layout) => L.cards.filter((c) => c.pile === 'tray').map(({ card, x, y, z, rot }) => ({ id: card.id, x, y, z, rot }));
    // From the round's end every card of every pile is drawn: where its Ace and King lay in play, so nothing is seen to change.
    const [turned, opened] = [at('flip'), at('open')];
    expect(turned.trayNow).toEqual(live.tray);
    expect(opened.trayNow).toEqual(live.trayOpen);
    for (const L of [turned, at('spread'), opened]) expect(L.cards.filter((c) => c.pile === 'tray')).toHaveLength(game.tray.flat().length);
    expect(from(turned).filter((c) => from(live).some((l) => l.id === c.id))).toEqual(from(live));
    for (const c of opened.cards.filter((c) => c.pile === 'tray')) expect(inside(opened.trayOpen, c.x + 1, c.y + 1)).toBe(true);
    expect(opened.cards.some((c) => c.pile === 'tray' && !inside(opened.tray, c.x + 1, c.y + 1))).toBe(true);
    expect(from(at('out'))).toEqual(from(out));
    expect(at('out').trayNow).toEqual(live.trayOpen);
    // In play only two cards of a pile are: its King, seen as it flies in, and its Ace, whose back is what shows. Slid out
    // to meet a pile in hand or at rest, they lie where every card of the pile does once the round is over.
    const slid = at('live', true);
    expect(from(slid).map(({ id, x, y, z, rot }) => ({ id, x, y, z, rot }))).toEqual(from(opened).filter((c) => from(slid).some((l) => l.id === c.id)));
    for (const L of [live, slid]) {
      game.tray.forEach((pile, k) => {
        const drawn = L.cards.filter((c) => c.pile === 'tray' && c.at === k).sort((a, b) => a.z - b.z);
        expect(drawn.map((c) => c.card.id)).toEqual([pile.at(-1)!.id, pile[0]!.id]);
      });
    }
    // Each pile lies turned over, as a real stack would: the King at the bottom and the Ace's back on top, in the tray and
    // out of it at the end of the round.
    for (const L of [turned, opened, out]) {
      game.tray.forEach((pile, k) => {
        const drawn = L.cards.filter((c) => c.pile === 'tray' && c.at === k).sort((a, b) => a.z - b.z);
        expect(drawn.map((c) => c.card.id)).toEqual([...pile].reverse().map((c) => c.id));
      });
    }
    // From the wash on, the middle's cards are the canvas's business.
    expect(computeLayout(1280, 800, game, 0, { stage: 'wash' }).cards.some((c) => c.pile === 'slot' || c.pile === 'tray')).toBe(false);
  });

  it('draws of a pile in the middle its top two cards, and of a finished one its Ace under them: carried to the tray, its King and its Ace are the two that lie there', () => {
    const game = table([{ nertz: 'C3', work: ['C5', 'H4', 'DA', 'CK'] }, {}], { slots: [pile('S13', 0), pile('H7', 1)] });
    const drawn = (L: Layout, pile: string, at: number) => L.cards.filter((c) => c.pile === pile && c.at === at).sort((a, b) => a.z - b.z);
    const L = computeLayout(1280, 800, game, 0);
    expect(drawn(L, 'slot', 0).map((c) => c.card.id)).toEqual(['0:SA', '0:SQ', '0:SK']);
    expect(drawn(L, 'slot', 1).map((c) => c.card.id)).toEqual(['1:H6', '1:H7']);
    // Squared up and face-up, so the Ace is not seen till the pile is turned over.
    const [ace, , king] = drawn(L, 'slot', 0);
    expect([ace!.x, ace!.y, ace!.rot, ace!.face]).toEqual([king!.x, king!.y, king!.rot, 'up']);
    const cleared = applyIntent(game, 0, { k: 'clear', slot: 0 });
    if (!cleared.ok) throw new Error(cleared.reason);
    const after = computeLayout(1280, 800, cleared.state, 0);
    expect(drawn(after, 'tray', 0).map((c) => [c.card.id, c.face])).toEqual([['0:SK', 'down'], ['0:SA', 'down']]);
    expect(after.cards.some((c) => c.card.id === '0:SQ')).toBe(false);
  });

  it("plans the round's end once: laid out for the sorting, the plan is the one every stage of the end would make for itself", () => {
    for (const [W, H, n] of [[1280, 800, 4], [1440, 900, 10], [393, 852, 6], [852, 393, 5], [800, 600, 9]] as const) {
      const game = played(inPlay(seats(n), lcg(n)));
      const plan = planFinale(computeLayout(W, H, game, 0, { stage: 'sort' }), game);
      for (const stage of ['spread', 'open', 'out', 'wash', 'won'] as const) expect(planFinale(computeLayout(W, H, game, 0, { stage }), game), `${n} players at ${W}x${H}, ${stage}`).toEqual(plan);
    }
  });

  it('plans the wash: every card in the middle, sorted into one pile per player', () => {
    const game = played(inPlay(seats(4), lcg(11)));
    const L = computeLayout(1280, 800, game, 0, { stage: 'wash' });
    const plan = planFinale(L, game);
    expect(plan.movers).toHaveLength(4 * 13 + 3);
    expect(plan.piles.map((p) => p.total)).toEqual([16, 13, 13, 13]);
    // The finished piles join the wash in the order they lie turned over, so the Ace that was on top stays on top.
    expect(plan.movers.filter((m) => m.tray).map((m) => m.id)).toEqual(game.tray.flatMap((pile) => [...pile].reverse().map((c) => c.id)));
    for (const m of plan.movers) expect(plan.piles[m.pile]!.seat).toBe(m.owner);
    for (const [i, a] of plan.piles.entries()) for (const b of plan.piles.slice(i + 1)) expect(overlap(a, b)).toBe(false);
    // The wash is an even heap, if anything thicker in the middle: every disc round the middle holds at least its share of the cards (no hole there).
    for (const r of [0.2, 0.5, 0.8]) expect(plan.movers.filter((m) => m.radius < r).length, `within ${r}`).toBeGreaterThanOrEqual(r * r * plan.movers.length);
  });

  it('hands every card of the middle from the table to the wash once, where it lies: through the end of a round each is drawn by exactly one of the two, whatever the canvas\'s clock says', () => {
    for (const n of [2, 4, 6]) {
      const base = played(inPlay(seats(n), lcg(11)));
      // Besides the piles in the tray, one that was finished and not yet cleared when Nertz was called: it lies in the middle.
      const whole = base.players[1]!.stock.slice(0, 13) as Card[];
      const game: GameState = { ...base, slots: base.slots.map((s, i): CentrePile | null => (i === 0 ? { cards: [whole[0]!, ...whole.slice(1)], at: { x: 0.6, y: 0, r: 0 } } : s)), players: base.players.map((p, i) => (i === 1 ? { ...p, stock: p.stock.slice(13) } : p)) };
      const middle = [...game.slots.flatMap((s) => s?.cards ?? []), ...game.tray.flat()].map((c) => c.id).sort();
      expect(middle).toHaveLength(13 + 3 + 13 * n);
      const drawn = (stage: Stage, t: number) => {
        // (The tray's piles come out the size the plan gives them, as Table.tsx lays them out.)
        const plan = planFinale(computeLayout(1280, 800, game, 0, { stage }), game);
        const L = computeLayout(1280, 800, game, 0, { stage, outScale: plan.clears ? 1 : plan.scale });
        return { table: L.cards.filter((c) => c.pile === 'slot' || c.pile === 'tray'), canvas: frameAt(planFinale(L, game), stage, t, trayAt).cards, w: L.fs * CARD_W };
      };
      // The canvas's clock starts when it is first drawn and is read once a frame, so it runs a little behind the
      // table's stages or ahead of them: a card is on one layer or the other all the same, never on neither or both.
      const STAGES: Stage[] = ['flip', 'spread', 'open', 'out', 'wash', 'sort', 'won', 'sheet'];
      for (const stage of STAGES) {
        for (const t of [-30, 0, TIMING.spread, trayAt - 30, trayAt, trayAt + 30, 60000]) {
          const { table, canvas } = drawn(stage, t);
          expect([...table.map((c) => c.card.id), ...canvas.map(([mv]) => mv.id)].sort()).toEqual(middle);
          expect(canvas.every(([mv]) => onCanvas(stage, mv.tray ? 'tray' : 'slot'))).toBe(true);
        }
      }
      // And where the table last drew a card is where the canvas first draws it: the same middle, tilt and size, back up.
      const taken = (from: Stage, to: Stage, t: number): number => {
        const was = new Map(drawn(from, t).table.map((c) => [c.card.id, c]));
        const { canvas, w } = drawn(to, t);
        const got = canvas.filter(([mv]) => was.has(mv.id));
        for (const [mv, x, y, rot, size] of got) {
          const c = was.get(mv.id)!;
          expect(c.face).toBe('down');
          expect(x).toBeCloseTo(c.x + (c.s * CARD_W) / 2, 6);
          expect(y).toBeCloseTo(c.y + (c.s * CARD_H) / 2, 6);
          expect(rot).toBeCloseTo((c.rot * Math.PI) / 180, 9);
          expect(size * w).toBeCloseTo(c.s * CARD_W, 6);
        }
        return got.length;
      };
      expect(taken('flip', 'spread', 0)).toBe(13 + 3);
      expect(taken('flip', 'spread', -12)).toBe(13 + 3); // (a frame stamped before the clock started)
      expect(taken('spread', 'open', TIMING.spread)).toBe(0);
      expect(taken('open', 'out', outAt)).toBe(0);
      expect(taken('out', 'wash', trayAt)).toBe(13 * n);
      expect(taken('out', 'wash', trayAt - 12)).toBe(13 * n);
      // A centre pile's cards are drawn in the order they lay, so the canvas has on top the card the table showed there.
      const { movers } = planFinale(computeLayout(1280, 800, game, 0, { stage: 'spread' }), game);
      for (const pile of game.slots) {
        const ids = (pile?.cards ?? []).map((c) => c.id);
        expect(movers.map((m) => m.id).filter((id) => ids.includes(id))).toEqual(ids);
      }
    }
  });

  it("brings each card of the wash to a sorted pile's size where the piles are gathered, and keeps it so until it lies on its pile: spreading out on the felt (out of the tray, that size already), drawn in to a cleared table", () => {
    // (Upright, six at the table: a pile's card is larger than the felt's, so the wash keeps the felt's size among the hands.)
    for (const [W, H, n] of [[1924, 1019, 4], [1280, 800, 5], [393, 852, 6], [852, 393, 4]] as const) {
      const game = played(inPlay(seats(n), lcg(11)));
      const plan = planFinale(computeLayout(W, H, game, 0, { stage: 'sort' }), game);
      const end = plan.sortAt + sortMs(n) + 2000;
      // (From when the last card, out of the tray, has spread out, or the wash has been drawn in.)
      const from = plan.clears ? plan.clears.at + 1000 : trayAt + 1500;
      // On the felt a tray's pile is that size from when it comes out of the tray: on the table, then on the canvas.
      if (!plan.clears) {
        const out = computeLayout(W, H, game, 0, { stage: 'out', outScale: plan.scale }).cards.filter((c) => c.pile === 'tray');
        expect(out).toHaveLength(game.tray.flat().length);
        for (const c of out) {
          expect(c.s * CARD_W, `${W}x${H} ${n}: card ${c.card.id} out of the tray`).toBeCloseTo(plan.w * plan.scale, 9);
          expect(c.as! * CARD_W, 'its back drawn as the canvas draws it').toBeCloseTo(plan.w, 9);
        }
      }
      for (let t = trayAt; t < end; t += 97) {
        for (const [mv, , , , size] of frameAt(plan, 'sort', t, trayAt).cards) {
          const where = `${W}x${H} ${n}: card ${mv.id} at ${t}`;
          if (t >= from || (mv.tray && !plan.clears)) expect(size, where).toBeCloseTo(plan.scale, 9);
          else if (plan.clears && t < plan.clears.at) expect(size, where).toBe(1);
        }
      }
    }
  });

  it('draws only what has changed from one frame of the wash to the next, and never leaves a stale card: nothing while it lies still, one card for each that lands on its pile', () => {
    const game = played(inPlay(seats(6), lcg(11)));
    const k = 2;
    const meet = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    const end = washedAt(game.tray.length) + sortMs(6);
    const stages: [Stage, number, number][] = [['spread', 0, TIMING.spread], ['open', TIMING.spread, outAt], ['out', outAt, trayAt], ['wash', trayAt, washedAt(game.tray.length)], ['sort', washedAt(game.tray.length), end + 100]];
    const drawn = { sorted: 0, loose: 0, whole: 0, stillOut: 0 };
    for (const [stage, from, to] of stages) {
      const plan = planFinale(computeLayout(1280, 800, game, 0, { stage }), game);
      // The two canvases: the sorted piles, and the wash over them. Each starts a stage with nothing to go by.
      const was: Record<'sorted' | 'loose', Shown | null> = { sorted: null, loose: null };
      for (let t = from; t < to; t += 1000 / 60) {
        const frame = frameAt(plan, stage, t, trayAt);
        const layers = { sorted: frame.cards.slice(0, frame.sorted), loose: frame.cards.slice(frame.sorted) };
        for (const which of ['sorted', 'loose'] as const) {
          const now: Shown = { cards: layers[which], boxes: layers[which].map((s) => boxOf(plan, s, k)) };
          const before = was[which];
          const plot = redraw(before, now);
          was[which] = now;
          drawn.whole += now.cards.length;
          if (plot.all) {
            expect(before === null || which === 'loose', `${stage} ${t}: the sorted piles are never drawn afresh`).toBe(true);
            drawn[which] += now.cards.length;
            continue;
          }
          drawn[which] += plot.within.length + plot.onTop.length;
          if (stage === 'out') drawn.stillOut += plot.within.length + plot.onTop.length + plot.clear.length;
          if (which === 'sorted') expect(plot.clear, `${stage} ${t}: a card lands on top of its pile`).toEqual([]);
          const old = new Map(before!.cards.map((s, i) => [s[0].id, i]));
          const redone = new Set([...plot.within, ...plot.onTop]);
          now.cards.forEach((s, i) => {
            const j = old.get(s[0].id);
            const b = j === undefined ? null : before!.cards[j]!;
            const same = b !== null && s.every((v, n) => v === b[n]);
            // A card that moved or came is drawn again, and where it was is cleared.
            if (!same) expect(redone.has(i), `${stage} ${t}: card ${s[0].id} changed and is drawn`).toBe(true);
            if (!same && b) expect(plot.clear).toContain(before!.boxes[j!]);
            // Whatever reaches into a cleared box is drawn again there; whatever is drawn whole on top has nothing over it.
            if (plot.clear.some((d) => meet(now.boxes[i]!, d))) expect(redone.has(i), `${stage} ${t}: card ${s[0].id} lies in a cleared box`).toBe(true);
            if (plot.onTop.includes(i)) expect(now.boxes.slice(i + 1).some((o) => meet(o, now.boxes[i]!))).toBe(false);
          });
          // Where a card that has gone was is cleared too.
          const here = new Set(now.cards.map((s) => s[0].id));
          before!.cards.forEach((s, j) => here.has(s[0].id) || expect(plot.clear).toContain(before!.boxes[j]));
        }
      }
    }
    // Nothing is drawn while the wash lies still; each card is drawn once on its pile; and over the whole wash far fewer
    // cards are drawn than drawing every card every frame takes.
    expect(drawn.stillOut).toBe(0);
    expect(drawn.sorted).toBe(game.slots.reduce((n, p) => n + (p?.cards.length ?? 0), 0) + game.tray.reduce((n, p) => n + p.length, 0));
    expect(drawn.loose).toBeLessThan(drawn.whole * 0.5);
  });

  it('gathers each pile out in front of its player, on the felt and clear of the wash, with a label that touches nothing else: 2 to 6 players, every chair', () => {
    for (const [W, H] of [[1280, 720], [1440, 900]] as const) {
      for (let n = 2; n <= 6; n++) {
        const game = played(inPlay(seats(n), lcg(n)));
        for (let you = 0; you < n; you++) {
          const L = computeLayout(W, H, game, you, { stage: 'wash' });
          const plan = planFinale(L, game);
          const where = `${n} players at ${W}x${H}, seat ${you}`;
          const d = { cx: L.felt.cx, cy: L.felt.cy, rx: hwOf(L) * L.felt.u, ry: L.felt.u };
          expect(plan.piles.map((p) => p.seat), where).toEqual(game.players.map((p) => p.seat));
          const hands = [...L.opponents.map(tagged), { ...L.me!.box, h: H - L.me!.box.y }];
          for (const [i, pile] of plan.piles.entries()) {
            const at = `${where}, pile of seat ${pile.seat}`;
            // On the felt, every corner of it.
            for (const [x, y] of cornersOf(pile)) expect(offFelt(toTable(L.felt, x, y), nOf(L)), at).toBeLessThan(0);
            // Out towards its own player's chair as this window seats them: the way from the middle of the felt
            // to the pile is the way to that chair, as far out as the felt goes, so nearer to them than to anyone else.
            const v = seatDir((i - you + n) % n, n);
            const out = { x: (pile.x + pile.w / 2 - d.cx) / d.rx, y: (pile.y + pile.h / 2 - d.cy) / d.ry };
            expect(Math.hypot(out.x, out.y), at).toBeGreaterThan(0.45);
            expect((out.x * v.x + out.y * v.y) / Math.hypot(out.x, out.y), at).toBeGreaterThan(0.999);
            // A little further out that way and it would hang over the edge.
            const far = Math.hypot(out.x * d.rx, out.y * d.ry) / 16;
            const on = { x: (out.x * d.rx) / far, y: (out.y * d.ry) / far };
            expect(cornersOf({ ...pile, x: pile.x + on.x, y: pile.y + on.y }).some(([x, y]) => offFelt(toTable(L.felt, x, y), nOf(L)) > 0), at).toBe(true);
            const hand = pile.seat === you ? L.me! : L.opponents.find((o) => o.seat === pile.seat)!;
            const gap = (r: Rect) => Math.hypot(Math.max(r.x - (pile.x + pile.w / 2), 0, pile.x + pile.w / 2 - (r.x + r.w)), Math.max(r.y - (pile.y + pile.h / 2), 0, pile.y + pile.h / 2 - (r.y + r.h)));
            // (Your own hand runs the whole width of the window under the felt, so it is near every pile low on the
            // felt: a neighbour's pile is compared with the other opponents' hands only.)
            for (const other of pile.seat === you ? L.opponents : L.opponents.filter((o) => o !== hand)) expect(gap(hand.box), `${at} vs the hand of seat ${other.seat}`).toBeLessThan(gap(other.box));
            // Clear of the wash once it has been drawn in, and of every other pile.
            expect(overlap(pile, plan.heap), at).toBe(false);
            for (const other of plan.piles.slice(i + 1)) expect(overlap(pile, other), at).toBe(false);
            // Its label: the right size, right beside it, inside the window, and over nothing: no hand (the
            // NERTZ! stamp lies across a hand), no name, not the tray, not the wash, no pile, no other label.
            const label = pile.label;
            expect([label.w, label.h], at).toEqual([LABEL.w, LABEL.h]);
            expect(gap(label), at).toBeLessThan(Math.hypot(pile.w, pile.h) / 2 + 8 + pile.h * 0.2); // (beside the pile as drawn: it leans up and to the left)
            expect(label.x >= 0 && label.y >= 0 && label.x + label.w <= W && label.y + label.h <= H, at).toBe(true);
            for (const hand of hands) expect(overlap(label, hand), `${at}: label over a hand`).toBe(false);
            expect(overlap(label, L.tray), `${at}: label over the tray`).toBe(false);
            expect(overlap(label, plan.heap), `${at}: label over the wash`).toBe(false);
            for (const other of plan.piles) expect(overlap(label, other), `${at}: label over the pile of seat ${other.seat}`).toBe(false);
            // ...and no pile as it is DRAWN: a pile leans up and to the left as it grows, and its cards lie a little
            // askew. Regression: labels kept off the bare rectangle only, and one to the left of a tall pile (or
            // above it) had the ends of its lines under the cards. Every card of a pile of 5 and of 45, turned
            // as far as a card is turned either way.
            for (const other of plan.piles) {
              for (const of of [5, 45]) {
                for (let k = 0; k < of; k++) {
                  const c = restAt(other, k, of);
                  const [cos, sin] = [Math.cos(TILT / 2), Math.sin(TILT / 2)];
                  const hw = (other.w * cos + other.h * sin) / 2;
                  const hh = (other.h * cos + other.w * sin) / 2;
                  expect(overlap(label, { x: c.x - hw, y: c.y - hh, w: 2 * hw, h: 2 * hh }), `${at}: label under card ${k} of ${of} of the pile of seat ${other.seat}`).toBe(false);
                }
              }
            }
            for (const other of plan.piles.slice(i + 1)) expect(overlap(label, other.label), `${at}: label over the label of seat ${other.seat}`).toBe(false);
          }
          // The wash itself stays on the felt.
          expect(plan.rx + plan.w / 2, where).toBeLessThanOrEqual(d.rx);
          expect(plan.ry + plan.h / 2, where).toBeLessThanOrEqual(d.ry);
          expect(plan.heap.y >= d.cy - d.ry && plan.heap.y + plan.heap.h <= d.cy + d.ry, where).toBe(true);
        }
      }
    }
  });

  // Regression (SMI-687): the search kept labels off each other but not the blocks behind them, so two labels a few
  // pixels apart had one block between them (10 seated at 1440x900).
  it('no two blocks behind the gathered piles and their labels meet on the felt at 1440x900: 2 to 10 players', () => {
    for (let n = 2; n <= 10; n++) {
      const game = played(inPlay(seats(n), lcg(n)));
      const plan = planFinale(computeLayout(1440, 900, game, 0, { stage: 'wash' }), game);
      expect(plan.clears, `${n} players: gathered on the felt`).toBe(null);
      const blocks = plan.piles.map((p) => blockParts(p));
      for (const [i, parts] of blocks.entries())
        for (const [j, other] of blocks.entries()) if (j > i) for (const a of parts) for (const b of other) expect(overlap(a, b), `${n} players: the blocks of seats ${plan.piles[i]!.seat} and ${plan.piles[j]!.seat}`).toBe(false);
    }
  });

  it('on a phone the table is cleared for the end of a round: the piles stand round the edges of the window, each with its label, touching nothing: 2 to 10 players, upright and on its side', () => {
    const PHONES: [number, number, number][] = [[393, 660, 0], [375, 550, 0], [360, 640, 0], [430, 740, 0], [852, 321, 59], [734, 321, 0], [667, 331, 0], [568, 280, 0], [932, 380, 59]];
    for (const [W, H, notch] of PHONES) {
      for (let n = 2; n <= 10; n++) {
        const game = played(inPlay(seats(n), lcg(n)));
        for (const you of [0, n - 1]) {
          const where = `${n} players at ${W}x${H}, seat ${you}`;
          const keep = { t: 0, l: notch, r: notch, b: 0 };
          const L = computeLayout(W, H, game, you, { stage: 'sort', keep });
          const plan = planFinale(L, game);
          expect(clearedAt(plan, 'flip'), where).toBe(false);
          expect(clearedAt(plan, 'wash'), where).toBe(false); // the wash lies on the felt, among the hands
          expect(clearedAt(plan, 'sort'), where).toBe(true);
          expect(plan.piles.map((p) => p.seat), where).toEqual(game.players.map((p) => p.seat));
          expect(plan.label.k, where).toBeGreaterThan(n > 8 ? 0.5 : 0.7);
          // What a pile and its label cover: the block drawn behind the two.
          const blocks = plan.piles.map((p) => blockParts(p));
          for (const [i, parts] of blocks.entries()) {
            const at = `${where}, pile of seat ${plan.piles[i]!.seat}`;
            for (const r of parts) expect(r.x >= notch - 0.01 && r.y >= (L.shape === 'tall' ? L.bar : 0) - 0.01 && r.x + r.w <= W - notch + 0.01 && r.y + r.h <= H, `${at}: off the window`).toBe(true);
            for (const other of blocks.slice(i + 1)) for (const a of parts) for (const b of other) expect(overlap(a, b), `${at}: over another`).toBe(false);
            // The wash, spread out, is clear of them all.
            const [ox, oy] = [plan.heap.x + plan.heap.w / 2, plan.heap.y + plan.heap.h / 2];
            const span = Math.hypot(plan.w, plan.h) / 2; // (the heap's box allows for cards lying upright; one turned reaches this far from its middle)
            const [ax, ay] = [plan.heap.w / 2 - plan.w / 2 + span, plan.heap.h / 2 - plan.h / 2 + span];
            for (const r of parts) expect(Math.hypot(Math.max(r.x - ox, 0, ox - r.x - r.w) / ax, Math.max(r.y - oy, 0, oy - r.y - r.h) / ay), `${at}: under the wash`).toBeGreaterThanOrEqual(1);
            // The NERTZ! stamp, were this the caller's: on the window, on this block, and off every other.
            const s = stampAt(plan.piles[i]!, plan.label.k, plan.piles);
            expect(s.x >= 0 && s.y >= 0 && s.x + s.w <= W && s.y + s.h <= H, `${at}: stamp off the window`).toBe(true);
            expect(parts.some((r) => overlap(r, s)), `${at}: stamp away from its block`).toBe(true);
            for (const other of blocks.filter((_, j) => j !== i)) for (const b of other) expect(overlap(s, b), `${at}: stamp over another`).toBe(false);
          }
          // Yours is at the bottom, in the middle; everyone else in the order of the seats, clockwise from there.
          const mid = (p: Rect & { label: Rect }) => ({ x: (Math.min(p.x, p.label.x) + Math.max(p.x + p.w, p.label.x + p.label.w)) / 2, y: p.y + p.h / 2 });
          const ring = plan.piles.map((_, i) => mid(plan.piles[(you + i) % n]!));
          expect(Math.abs(ring[0]!.x - W / 2), where).toBeLessThan(4);
          for (const m of ring.slice(1)) expect(m.y, where).toBeLessThan(ring[0]!.y + 1);
          const turn = ring.map((m) => Math.atan2(-(m.x - W / 2), m.y - plan.cy)); // 0 straight down, growing clockwise (to your left first)
          const angles = turn.slice(1).map((a) => (a + 2 * Math.PI) % (2 * Math.PI));
          for (let i = 1; i < angles.length; i++) expect(angles[i]!, `${where}: seat order`).toBeGreaterThan(angles[i - 1]! - 1e-6);
        }
      }
    }
  });

  // Regression (SMI-436): the wash spread over the gathered piles low on the felt, and its cards lay over them. Where
  // the felt has no room for it clear of every pile (a phone on its side for 2, a small window for 9), it was squashed
  // to a line or a point. And SMI-687: the table is never cleared before the wash, on any window; the wash always lies
  // on the felt first, among the hands, and only then is the table cleared, if it is.
  it('keeps the wash clear of every gathered pile: a real oval on the felt, with no card of it over a pile or the block behind it while the piles are shown, and the table cleared only once it is washed', () => {
    /** Whether a card `w` x `h` centred at (x, y) and turned `rot` meets the rectangle `r` (by the axes of the two). */
    const meets = (x: number, y: number, rot: number, w: number, h: number, r: Rect): boolean => {
      const reach = Math.hypot(w, h) / 2;
      if (x + reach <= r.x || r.x + r.w <= x - reach || y + reach <= r.y || r.y + r.h <= y - reach) return false; // (nowhere near)
      const [c, s] = [Math.cos(rot), Math.sin(rot)];
      const card: (readonly [number, number])[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [x + (i! * w * c - j! * h * s) / 2, y + (i! * w * s + j! * h * c) / 2]);
      const axes: [number, number][] = [[1, 0], [0, 1], [c, s], [-s, c]];
      return axes.every(([ax, ay]) => {
        const along = (ps: readonly (readonly [number, number])[]) => ps.map(([px, py]) => px * ax + py * ay);
        const [a, b] = [along(card), along(cornersOf(r))];
        return Math.min(...a) < Math.max(...b) && Math.min(...b) < Math.max(...a);
      });
    };
    // The issue's own windows, and those it went wrong in: a phone on its side, a small one upright, small desktops.
    const CASES: [number, number, number[]][] = [
      [393, 852, [2, 5, 8, 10]],
      [852, 393, [2, 5, 8, 10]],
      [1280, 800, [2, 5, 8, 9, 10]],
      [852, 321, [2, 4, 6]],
      [852, 280, [2, 4, 6]],
      [734, 321, [2, 4]],
      [375, 550, [4]],
      [800, 600, [8, 9]],
      [1100, 700, [10]],
    ];
    const over: string[] = [];
    const cleared = new Set<string>();
    for (const [W, H, counts] of CASES) {
      for (const n of counts) {
        const game = played(inPlay(seats(n), lcg(n)));
        for (const you of new Set([0, 1, n - 1])) {
          const where = `${n} players at ${W}x${H}, seat ${you}`;
          const L = computeLayout(W, H, game, you, { stage: 'sort', fit: { ...NO_FITTINGS, chat: { x: 10, y: 10, w: 78, h: 32 }, knobs: { x: 12, y: H - 46, w: 36, h: 36 }, feedback: { x: W - 48, y: H - 46, w: 36, h: 36 } } });
          const plan = planFinale(L, game);
          const blocks = plan.piles.flatMap((p) => blockParts(p).map((r) => ({ seat: p.seat, r })));
          // Every card lying in the wash on the felt: a real oval, more than a line of cards and wider than two, and the
          // table not yet cleared.
          expect(plan.rx, where).toBeGreaterThanOrEqual(plan.w * 0.5);
          expect(plan.ry, where).toBeGreaterThanOrEqual(plan.h * 0.1);
          expect(clearedAt(plan, 'wash'), where).toBe(false);
          let moments: Record<string, number>;
          if (plan.clears) {
            // Cleared once washed: the piles are not on the table while the wash lies on the felt, only once it is drawn
            // in to the middle of the ring, which is clear of them all.
            cleared.add(`${W}x${H} ${n}`);
            expect(plan.clears.at, where).toBe(washedAt(game.tray.length));
            expect(plan.sortAt, where).toBe(sortAt(game.tray.length, true));
            moments = { 'drawn in': plan.sortAt - 1 };
            for (const [i, { r }] of blocks.entries()) {
              expect(r.x >= -0.01 && r.y >= -0.01 && r.x + r.w <= W + 0.01 && r.y + r.h <= H + 0.01, `${where}: a block off the window`).toBe(true);
              for (const o of blocks.slice(i + 1)) if (o.seat !== blocks[i]!.seat) expect(overlap(r, o.r), `${where}: two blocks overlap`).toBe(false);
              if (L.shape === 'wide') for (const b of [L.fit.chat!, L.fit.knobs!, L.fit.feedback!]) expect(overlap(r, b), `${where}: a block over a corner's button`).toBe(false);
            }
          } else {
            // Gathered on the felt, a wider window's: the wash keeps clear of the piles there.
            expect(L.shape, where).toBe('wide');
            moments = { 'on the felt': plan.sortAt - 1 };
          }
          for (const [when, t] of Object.entries(moments)) {
            for (const [mv, x, y, rot, size] of frameAt(plan, 'sort', t, 0).cards) {
              for (const { seat, r } of blocks) if (meets(x, y, rot, plan.w * size, plan.h * size, r)) over.push(`${where}: card ${mv.id} ${when}, over the pile of seat ${seat}`);
            }
          }
        }
      }
    }
    expect(over).toEqual([]);
    // A phone's table is cleared once washed, as is a small window's with no room on its felt; a desktop's with room is not.
    for (const c of ['393x852 2', '852x393 2', '852x280 6', '734x321 2', '375x550 4', '800x600 9']) expect(cleared, c).toContain(c);
    for (const c of ['1280x800 2', '1280x800 5']) expect(cleared, c).not.toContain(c);
  }, 60_000); // (laying out the felt for 8 or 9 at 800x600 takes seconds)

  // Regression: a drop was judged only by the centre of the grabbed card, so a card held by its corner and
  // pointed straight at a pile was refused.
  it('a release counts for the pile under the pointer, failing that for the pile under the card centre, and failing both for the pile that lies mostly under the card', () => {
    // Two piles side by side, a gap between them, and a hand-sized card.
    const a: Rect = { x: 300, y: 200, w: 50, h: 70 };
    const b: Rect = { x: 360, y: 200, w: 50, h: 70 };
    const hit = (r: Rect): Rect => ({ x: r.x - 3, y: r.y - 3, w: r.w + 6, h: r.h + 6 });
    const targets = [{ i: 7, hit: hit(a) }, { i: 8, hit: hit(b) }];
    const mid = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
    // Grabbed 5px inside its top-left corner and pointed well inside pile 7: the card's centre is most of a card away.
    const card = { w: 95, h: 133 };
    const about = (c: { x: number; y: number }): Rect => ({ x: c.x - card.w / 2, y: c.y - card.h / 2, ...card });
    const pointer = { x: a.x + a.w * 0.7, y: a.y + a.h * 0.7 };
    const held = { x: pointer.x - 5, y: pointer.y - 5, ...card };
    expect(inside(hit(a), mid(held).x, mid(held).y)).toBe(false); // the old rule: refused
    expect(dropTarget(targets, pointer, held)?.i).toBe(7);
    // Pointer over no pile: the card's centre decides.
    expect(dropTarget(targets, { x: a.x + a.w / 2, y: a.y - 40 }, about(mid(b)))?.i).toBe(8);
    // Regression: neither the pointer nor the card's centre is over a pile, but most of one lies under the card.
    const aside = { x: a.x - 55, y: a.y - 75, ...card }; // most of pile 7 under its lower right corner
    const by = { x: aside.x + 10, y: aside.y + 10 };
    expect(inside(hit(a), by.x, by.y) || inside(hit(a), mid(aside).x, mid(aside).y)).toBe(false);
    expect(dropTarget(targets, by, aside)?.i).toBe(7);
    // With less than half of the pile under it, the card has not been put down on it: it goes back.
    const touching = { x: a.x - 60, y: a.y - 100, ...card };
    expect(dropTarget(targets, { x: touching.x + 10, y: touching.y + 10 }, touching)).toBeUndefined();
    // Both in the gap between two slots, and most of each under the card: the pile it covers more.
    const gap = { x: (a.x + a.w + b.x) / 2, y: a.y + a.h / 2 };
    expect(dropTarget(targets, gap, about({ x: gap.x - 1, y: gap.y }))?.i).toBe(7);
    expect(dropTarget(targets, gap, about({ x: gap.x + 1, y: gap.y }))?.i).toBe(8);
    // A card no larger than the piles, between the two (or no card, as for a tap): on neither, the card goes back.
    expect(dropTarget(targets, gap, { x: gap.x - a.w / 2, y: a.y, w: a.w, h: a.h })).toBeUndefined();
    expect(dropTarget(targets, gap, null)).toBeUndefined();
    // Only the targets offered count: a pile that does not take the card is never chosen, wherever the pointer is.
    expect(dropTarget(targets.filter((t) => t.i !== 7), pointer, null)).toBeUndefined();
  });

  describe('long work piles', () => {
    /** Seat 0's work pile 1 becomes `down` face-down cards under a run of `up` face-up ones (faces do not matter to the layout). */
    function longPile(n: number, down: number, up: number): GameState {
      const g = aced(inPlay(seats(n), lcg(n)));
      return {
        ...g,
        players: g.players.map((p) => {
          if (p.seat !== 0) return p;
          const take = down + up - p.work[1]!.cards.length;
          return { ...p, work: p.work.map((w, i) => (i === 1 ? { cards: [...w.cards, ...p.stock.slice(0, take)], down } : w)), stock: p.stock.slice(take) };
        }),
      };
    }
    const strips = (L: ReturnType<typeof computeLayout>, game: GameState) => {
      const ys = game.players[0]!.work[1]!.cards.map((c) => L.cards.find((x) => x.card.id === c.id)!.y);
      return ys.slice(1).map((y, j) => y - ys[j]!);
    };

    it('fanOut: full fan while it fits, then an even squeeze down to a whole rank, then only the oldest cards give way', () => {
      const up = (n: number) => Array.from({ length: n }, () => ({ fan: 1, least: 1 }));
      const down = { fan: 0.5, least: 0.25 };
      const gaps = (at: number[]) => at.slice(1).map((y, j) => +(y - at[j]!).toFixed(3));
      expect(gaps(fanOut(up(4), 30, 20, 100))).toEqual([30, 30, 30]);
      expect(gaps(fanOut(up(5), 30, 20, 100))).toEqual([25, 25, 25, 25]);
      expect(gaps(fanOut(up(9), 30, 20, 100))).toEqual([8, 8, 8, 8, 8, 20, 20, 20]); // the newest stay readable, total still 100
      expect(gaps(fanOut([down, down, ...up(2)], 30, 20, 1000))).toEqual([15, 15, 30]); // face-down cards show half as much
      // Squeezed, the face-down cards give way alongside the face-up ones, down to an edge each as those reach their whole rank.
      expect(gaps(fanOut([down, down, ...up(3)], 30, 20, 70))).toEqual([10, 10, 25, 25]);
      expect(gaps(fanOut([down, down, ...up(3)], 30, 20, 50))).toEqual([5, 5, 20, 20]);
      expect(fanOut([], 30, 20, 100)).toEqual([0]);
      expect(fanOut(up(1), 30, 20, 100)).toEqual([0]);
      expect(gaps(fanOut(up(30), 30, 20, 100)).every((g) => g > 3)).toBe(true); // absurdly long: just squeezed evenly
      expect(gaps(fanOut(up(6), 30, 0, 100))).toEqual([20, 20, 20, 20, 20]); // no minimum (opponents): always even
    });

    // Regression: a pile of 2 face-down + 10 face-up cards got about 17px a card: half a rank, no suit.
    it('rises into what cloth there is between its column and the felt, never onto the felt, without moving anything else', () => {
      const [W, H] = [1440, 900];
      const short = computeLayout(W, H, aced(inPlay(seats(2), lcg(2))), 0);
      const game = longPile(2, 1, 7);
      const L = computeLayout(W, H, game, 0);
      const cardH = L.me!.nertz.h;
      const s = strips(L, game);
      // The newest cards show their whole rank; the face-down cards and the oldest give way first.
      for (const step of s.slice(-3)) expect(step).toBeGreaterThanOrEqual(cardH * 0.21 - 0.01);
      expect(s.every((step) => step > 4)).toBe(true);
      expect(L.slots).toEqual(short.slots);
      expect(L.tray).toEqual(short.tray);
      const first = L.cards.find((c) => c.card.id === game.players[0]!.work[1]!.cards[0]!.id)!;
      expect(first.y).toBeLessThan(L.me!.nertz.y); // it starts above the row...
      expect(first.y).toBeGreaterThan(L.middle.y + L.middle.h); // ...and stops short of the felt,
      for (const hit of L.slotHit) expect(overlap(hit!, L.me!.workHit[1]!)).toBe(false); // as do the drop areas
      expect(L.me!.work[1]!.y + cardH).toBeLessThanOrEqual(H); // the top card is whole
      expect(inside(L.me!.workHit[1]!, first.x + 5, first.y + 5)).toBe(true); // the whole column takes a drop
      // The other piles and the rest of the hand stay exactly where they were.
      expect([L.me!.nertz, L.me!.stock, L.me!.work[0], L.me!.work[2]]).toEqual([short.me!.nertz, short.me!.stock, short.me!.work[0], short.me!.work[2]]);
      // A pile of ordinary length is not lifted at all.
      const usual = longPile(2, 1, 3);
      expect(computeLayout(W, H, usual, 0).cards.find((c) => c.card.id === usual.players[0]!.work[1]!.cards[0]!.id)!.y).toBe(L.me!.nertz.y);
    });

    it('in a low window (1280x720), where there is hardly any felt to rise into, the newest cards keep their whole rank', () => {
      const game = longPile(2, 1, 7);
      const L = computeLayout(1280, 720, game, 0);
      const cardH = L.me!.nertz.h;
      const s = strips(L, game);
      expect(s.slice(-3).every((step) => step >= cardH * 0.21 - 0.01)).toBe(true); // it used to be 17px (0.13) for every card
      expect(s.every((step) => step > 4)).toBe(true);
      expect(L.me!.work[1]!.y + cardH).toBeLessThanOrEqual(720);
      // Four face-up cards on one face-down card are all still readable.
      const seven = longPile(2, 1, 4);
      expect(strips(computeLayout(1280, 720, seven, 0), seven).slice(1).every((step) => step >= cardH * 0.21 - 0.01)).toBe(true);
    });

    // Regression (SMI-307): a pile rose by all its full fan wanted, high over the cloth, before it squeezed at all.
    const rows = (L: ReturnType<typeof computeLayout>, game: GameState) => ({
      rise: L.me!.workAt[1]!.y - L.cards.find((c) => c.card.id === game.players[0]!.work[1]!.cards[0]!.id)!.y,
      s: strips(L, game),
      cardH: L.me!.nertz.h,
    });

    it('a pile that fits below the row at its whole ranks squeezes there and does not rise', () => {
      for (const [W, H, n, down, up] of [[1440, 900, 2, 0, 5], [393, 609, 4, 2, 4]] as const) {
        const game = longPile(n, down, up);
        const { rise, s, cardH } = rows(computeLayout(W, H, game, 0), game);
        expect(rise).toBe(0);
        expect(s.slice(down).some((step) => step < cardH * 0.3 - 0.01)).toBe(true); // squeezed from its full fan...
        expect(s.slice(down).every((step) => step >= cardH * 0.21 - 0.01)).toBe(true); // ...but every rank whole,
        // and the face-down cards squeezed with them, from their own fan towards an edge each that can still be counted.
        for (const step of s.slice(0, down)) expect(step).toBeLessThan(cardH * 0.3 * 0.45 - 0.01);
        for (const step of s.slice(0, down)) expect(step).toBeGreaterThanOrEqual(cardH * 0.21 * 0.25 - 0.01);
      }
    });

    it('a pile that does not fit even at its whole ranks rises only by what is left over', () => {
      for (const [W, H, n] of [[1440, 900, 2], [393, 609, 4]] as const) {
        const game = longPile(n, 1, 5);
        const { rise, s, cardH } = rows(computeLayout(W, H, game, 0), game);
        expect(rise).toBeGreaterThan(0);
        // Every card shows exactly its whole rank (a face-down card an edge): no more, as it would had it risen further.
        expect(s[0]).toBeCloseTo(cardH * 0.21 * 0.25, 1);
        for (const step of s.slice(1)) expect(step).toBeCloseTo(cardH * 0.21, 1);
        // A longer pile rises further: this one has not used all the cloth there is.
        const longer = longPile(n, 1, 9);
        expect(rows(computeLayout(W, H, longer, 0), longer).rise).toBeGreaterThan(rise);
      }
    });

    it('a pile looked at fans out in full above everything in the middle; its drop area, its top card and the rest of the hand stay put', () => {
      for (const [W, H] of [[1280, 720], [1920, 1080]] as const) {
        const game = longPile(6, 2, 10);
        const L = computeLayout(W, H, game, 0);
        const P = computeLayout(W, H, game, 0, { peek: 1 });
        const cardH = P.me!.nertz.h;
        expect(strips(L, game).some((step) => step < cardH * 0.21 - 0.01)).toBe(true); // squeezed...
        const full = strips(P, game);
        expect(full.slice(2).every((step) => step >= cardH * 0.29)).toBe(true); // ...and in full when looked at (after its two face-down cards)
        expect(full.slice(0, 2).every((step) => step >= cardH * 0.13)).toBe(true);
        const ids = new Set(game.players[0]!.work[1]!.cards.map((c) => c.id));
        const zs = P.cards.filter((c) => ids.has(c.card.id)).map((c) => c.z);
        expect(Math.min(...zs)).toBeGreaterThan(Math.max(...P.cards.filter((c) => !ids.has(c.card.id)).map((c) => c.z), 0)); // and above the rest of your hand
        expect(Math.min(...P.cards.filter((c) => ids.has(c.card.id)).map((c) => c.y))).toBeGreaterThanOrEqual(8);
        expect(P.me!.workHit).toEqual(L.me!.workHit);
        expect(P.me!.work).toEqual(L.me!.work);
        expect(P.cards.filter((c) => !ids.has(c.card.id))).toEqual(L.cards.filter((c) => !ids.has(c.card.id)));
      }
    });

    it('with no felt to spare (six players) keeps the newest cards readable and lets only the oldest give way', () => {
      const game = longPile(6, 1, 7);
      const L = computeLayout(1280, 720, game, 0);
      const cardH = L.me!.nertz.h;
      const s = strips(L, game);
      const readable = s.filter((step) => step >= cardH * 0.21 - 0.01).length;
      expect(readable).toBeGreaterThanOrEqual(3);
      expect(s.slice(-readable).every((step) => step >= cardH * 0.21 - 0.01)).toBe(true); // and they are the newest ones
      expect(s.every((step) => step > 2)).toBe(true); // every card can still be seen to be there
      expect(L.me!.work[1]!.y + cardH).toBeLessThanOrEqual(720);
      for (const hit of L.slotHit) expect(overlap(hit!, L.me!.workHit[1]!)).toBe(false);
      // The longest pile there can be (3 face-down under King to Ace) still fits, every card a visible strip.
      const most = longPile(6, 3, 13);
      const M = computeLayout(1280, 720, most, 0);
      expect(strips(M, most).every((step) => step > 2)).toBe(true);
      expect(M.me!.work[1]!.y + cardH).toBeLessThanOrEqual(720);
    });

    // Regression (SMI-728): at the round's end a risen pile rose further, then dropped into the row at the wash.
    it('rises only in play: from the first end stage of the round it lies in the row, the same at every stage after', () => {
      const game = longPile(5, 2, 12);
      for (const [W, H] of [[1924, 1019], [1280, 800], [852, 393], [393, 852]] as const) {
        const at = (stage: Stage) => rows(computeLayout(W, H, game, 0, { stage }), game).rise;
        if (W === 1924) expect(at('live')).toBeGreaterThan(0);
        for (const stage of ['ruffle', 'flip', 'spread', 'open', 'out', 'wash', 'sort', 'won', 'sheet'] as const) expect(at(stage)).toBe(0);
      }
    });
  });

  // Regression: the countdown was a 331px pill fixed in the top-right corner, over whoever sat there.
  it('puts the grace countdown where no opponent sits: the corner if it is free, otherwise the nearest clear place below', () => {
    for (const [W, H] of [...WINDOWS, [1280, 720]] as [number, number][]) {
      for (let n = 2; n <= 6; n++) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0);
        const pill: Rect = graceAt(L, W);
        for (const o of L.opponents) expect(overlap(pill, tagged(o))).toBe(false);
        expect(pill.y).toBe(12); // nobody is ever seated in the top-right corner: it is the countdown's
        expect(onFelt(L, pill)).toBe(false);
      }
    }
    expect(CARD_H / CARD_W).toBeCloseTo(1.4);
  });
});

describe("another player's card in the air", () => {
  /**
   * Seat `k` carries the top of their nertz pile in a straight line to the point `P` of the felt, on their own screen;
   * returns where seat 0's window draws it on the way. With `pile` there is a pile at `P` that takes the card: it
   * reports how far it has come. Without, it is an Ace over bare felt: it gets there, and is then held still.
   */
  function seen(n: number, k: number, W: number, H: number, P: { x: number; y: number }, pile: boolean) {
    const game = inPlay(seats(n), lcg(n));
    const [mine, theirs] = [computeLayout(W, H, game, 0), computeLayout(W, H, game, k)];
    // On their screen: their own hand at the bottom.
    const own = theirs.me!;
    const from = { x: own.nertz.x + own.nertz.w / 2, y: own.nertz.y + own.nertz.h / 2 };
    const to = toScreen(theirs.felt, P);
    // On mine: their hand where I see them sit.
    const hand = mine.opponents.find((o) => o.seat === k)!;
    const home = { x: hand.nertz.x + hand.nertz.w / 2, y: hand.nertz.y + hand.nertz.h / 2 };
    const at = (t: number) => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
    const off = (t: number) => offFelt(toTable(theirs.felt, at(t).x, at(t).y), n);
    // How much of that line is off the felt.
    let [edge, on] = [0, 1];
    for (let i = 0; i < 30; i++) {
      const mid = (edge + on) / 2;
      if (off(mid) > 0) edge = mid;
      else on = mid;
    }
    const far = Math.hypot(to.x - from.x, to.y - from.y);
    const report = (t: number) => {
      const c = at(t);
      const p = toTable(theirs.felt, c.x, c.y);
      // As the holder's window works it out (hand.ts): the share of the way from where it was taken to the felt's edge;
      // and with a pile to go to, on from there: how far it has come over the felt against how far it is short of the pile.
      const [over, left] = [(t - edge) * far, (1 - t) * far - theirs.fs * CARD_W * 0.35];
      const w = off(t) > 0 ? 1 - off(t) / off(0) : !pile ? 1 : left <= 0 ? 2 : 1 + over / (over + left);
      return { h: [(c.x - from.x) / own.nertz.w, (from.y - c.y) / own.nertz.w] as const, p: [p.x, p.y] as const, w };
    };
    const end = toScreen(mine.felt, P);
    const path = seats(41).map((i) => aloftPath(mine.felt, n, { home, hw: hand.nertz.w, hand, at: report(i / 40), pile: pile ? end : undefined, linger: 0 }));
    if (!pile) for (let i = 1; i <= 20; i++) path.push(aloftPath(mine.felt, n, { home, hw: hand.nertz.w, hand, at: report(1), pile: undefined, linger: i / 20 }));
    return { path, home, end, felt: mine.felt };
  }
  /** How much longer the path is than the straight line, and how far it ever backs away from where it ends (px). */
  function shape(path: { x: number; y: number }[]) {
    const end = path.at(-1)!;
    let [length, back, nearest] = [0, 0, Math.hypot(path[0]!.x - end.x, path[0]!.y - end.y)];
    for (let i = 1; i < path.length; i++) {
      length += Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y);
      const d = Math.hypot(path[i]!.x - end.x, path[i]!.y - end.y);
      back = Math.max(back, d - nearest);
      nearest = Math.min(nearest, d);
    }
    return { ratio: length / Math.max(1, Math.hypot(path[0]!.x - end.x, path[0]!.y - end.y)), back };
  }
  const PLACES = [{ x: 0, y: 0 }, { x: -1.9, y: -0.5 }, { x: 1.9, y: -0.5 }, { x: -1.9, y: 0.5 }, { x: 1.9, y: 0.5 }, { x: 0.4, y: -0.7 }, { x: -0.9, y: 0.7 }];

  it('travels from their hand, wherever this window seats them, to its true place on the felt: no looping, no doubling back, from every seat', () => {
    const worst = { ratio: 0, back: 0 };
    for (const [W, H] of [[1280, 720], [1440, 900]] as const) {
      for (let n = 2; n <= 6; n++) {
        for (let k = 1; k < n; k++) {
          for (const P of PLACES) {
            // A card with a pile to go to (it says how far it has come), and an Ace (nothing is known until it lingers).
            for (const pile of [true, false]) {
              const at = `${pile ? 'a card for a pile' : 'an Ace'}, ${n} players at ${W}x${H}, seat ${k}, to ${P.x},${P.y}`;
              const { path, home, end, felt } = seen(n, k, W, H, P, pile);
              // It starts on its pile in their hand as drawn here, and ends at the very point of the felt.
              expect(path[0], at).toEqual(home);
              expect(path.at(-1)!.x, at).toBeCloseTo(end.x, 6);
              expect(path.at(-1)!.y, at).toBeCloseTo(end.y, 6);
              const { ratio, back } = shape(path);
              worst.ratio = Math.max(worst.ratio, ratio);
              worst.back = Math.max(worst.back, back);
              expect(ratio, at).toBeLessThan(1.4); // not much longer than the straight line
              expect(back, at).toBeLessThan(24); // and never more than half a small card further from its place than it has been
              // On the way it is on screen; and an Ace, until it lingers, is lifted out of the hand towards the felt.
              for (const c of path) expect(c.x > 0 && c.x < W && c.y > 0 && c.y < H, at).toBe(true);
              if (!pile) expect(Math.hypot(path[20]!.x - felt.cx, path[20]!.y - felt.cy), at).toBeLessThan(Math.hypot(home.x - felt.cx, home.y - felt.cy));
            }
          }
        }
      }
    }
    // (Measured over all of these: at worst 1.22 times the straight line, and 6px back.)
    expect(worst.ratio).toBeGreaterThan(1); // (it is a path, not a jump)
  });

  it("a card its owner has brought to the felt's edge is drawn at the felt's edge, from every seat, on phones too", () => {
    for (const [W, H] of [[1280, 720], [1440, 900], [390, 780], [780, 390]] as const) {
      for (let n = 2; n <= 6; n++) {
        const game = inPlay(seats(n), lcg(n));
        const mine = computeLayout(W, H, game, 0);
        for (const hand of mine.opponents) {
          const home = { x: hand.nertz.x + hand.nertz.w / 2, y: hand.nertz.y + hand.nertz.h / 2 };
          for (const along of [0, 2]) {
            const c = aloftPath(mine.felt, n, { home, hw: hand.nertz.w, hand, at: { h: [along, 3], p: [0, 0], w: 1 }, pile: undefined, linger: 0 });
            expect(offFelt(toTable(mine.felt, c.x, c.y), n) * mine.felt.u, `${n} at ${W}x${H}, seat ${hand.seat}`).toBeCloseTo(0, 3);
          }
        }
      }
    }
  });

  it('a card going from pile to pile within a hand with the nertz pile on the right goes to that pile of it here too, from the nertz pile and from the waste', () => {
    const mid = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
    for (let n = 2; n <= 6; n++) {
      const game = inPlay(seats(n), lcg(n));
      for (let k = 1; k < n; k++) {
        const [mine, theirs] = [0, k].map((you) => computeLayout(1280, 720, game, you)) as [Layout, Layout];
        const own = theirs.me!;
        const hand = mine.opponents.find((o) => o.seat === k)!;
        for (const from of ['nertz', 'waste'] as const) {
          for (const i of [0, 1, 2, 3]) {
            const to = own.workAt[i]!;
            const p = toTable(theirs.felt, to.x + to.w / 2, to.y + to.h / 2);
            const home = mid(hand[from]);
            const drawn = aloftPath(mine.felt, n, { home, hw: hand.nertz.w, hand, at: { h: [(to.x - own[from].x) / to.w, 0], p: [p.x, p.y], w: 0 }, pile: undefined, linger: 0 });
            const pile = mid(hand.workAt[i]!);
            // (Not quite over it: the gaps in your own hand are a little wider than in another's.)
            expect(Math.hypot(drawn.x - pile.x, drawn.y - pile.y), `${n} players, seat ${k}, ${from} to ${i}`).toBeLessThan(hand.nertz.w * 0.5);
          }
        }
      }
    }
  });

  it("a bot's card moved along its row ends over the pile it is put on, wherever its nertz pile is", () => {
    const game = inPlay(seats(2), lcg(2));
    const card = game.players[1]!.nertz.at(-1)!.id;
    for (const left of [false, true]) {
      const bot = computeLayout(1280, 720, game, 0, { onLeft: left ? [1] : [] }).opponents[0]!;
      for (const i of [0, 1, 2, 3]) {
        const last = flightFrames(game, 1, { k: 'move', cardId: card, count: 1, to: { k: 'work', i } }, 1, left).at(-1)!;
        expect(last.h[0]).toBeCloseTo((bot.nertz.x - bot.workAt[i]!.x) / bot.nertz.w, 2); // (across the table: the other way round)
      }
    }
  });

  it('a card going from pile to pile within a hand is drawn in that hand as this window draws it, mirrored for a hand across the table', () => {
    for (let n = 2; n <= 6; n++) {
      const game = inPlay(seats(n), lcg(n));
      const mine = computeLayout(1280, 720, game, 0);
      for (let k = 1; k < n; k++) {
        const theirs = computeLayout(1280, 720, game, k);
        const own = theirs.me!;
        const hand = mine.opponents.find((o) => o.seat === k)!;
        // Their nertz card carried onto their third work pile, on their screen.
        const from = { x: own.nertz.x + own.nertz.w / 2, y: own.nertz.y + own.nertz.h / 2 };
        const to = { x: own.work[2]!.x + own.work[2]!.w / 2, y: from.y };
        const p = toTable(theirs.felt, to.x, to.y);
        const home = { x: hand.nertz.x + hand.nertz.w / 2, y: hand.nertz.y + hand.nertz.h / 2 };
        const drawn = aloftPath(mine.felt, n, { home, hw: hand.nertz.w, hand, at: { h: [(to.x - from.x) / own.nertz.w, 0], p: [p.x, p.y], w: 0 }, pile: undefined, linger: 0 });
        // It is over that hand's third work pile here, whichever way round (or turned) the hand is drawn.
        const pile = { x: hand.workAt[2]!.x + hand.workAt[2]!.w / 2, y: hand.workAt[2]!.y + hand.workAt[2]!.h / 2 };
        expect(Math.hypot(drawn.x - pile.x, drawn.y - pile.y)).toBeLessThan(hand.nertz.w * 0.35);
        if (hand.turn) expect(drawn.x).toBeCloseTo(home.x, 6);
        else expect(drawn.y).toBeCloseTo(home.y, 6);
      }
    }
  });
});

describe("the rules for another player's card in the air", () => {
  // Seat 1 holds the 2 of spades, which two piles in the middle would take (an Ace each side), and the 5 of hearts, which none would.
  const game = table([{}, { work: ['S2', 'H5', 'D9', 'C9'] }, {}], { slots: [{ cards: pile('SA', 0), x: -1, y: 0 }, { cards: pile('SA', 2), x: 1, y: 0 }, { cards: pile('HA', 0), x: 0, y: 0.5 }] });
  const L = computeLayout(1280, 800, game, 0);
  const home = L.cards.find((c) => c.card.id === '1:S2')!;
  const middle = (i: number) => ({ x: L.slots[i]!.x + L.slots[i]!.w / 2, y: L.slots[i]!.y + L.slots[i]!.h / 2 });
  const report = (w: number, p: readonly [number, number] = [0, 0], h: readonly [number, number] = [0, 0]) => ({ w, p, h });

  it('heads for the nearest pile in the middle that would take it, once it is past the felt\'s edge; a card none would take, or a run, heads for none', () => {
    expect(pileFor(L, game, 0, 1, '1:S2', report(1, [-0.9, 0]))).toBeUndefined(); // not yet past the edge
    expect(pileFor(L, game, 0, 1, '1:S2', report(1.5, [-0.9, 0]))).toEqual(middle(0));
    expect(pileFor(L, game, 0, 1, '1:S2', report(1.5, [0.9, 0]))).toEqual(middle(1));
    expect(pileFor(L, game, 0, 1, '1:S2', report(1.5, [-0.2, 0.5]))).toEqual(middle(0)); // (the hearts are nearer, and would not take it)
    expect(pileFor(L, game, 0, 1, '1:H5', report(1.5, [-0.2, 0.5]))).toBeUndefined();
    // On its path to that pile: a run goes by none, and straight to where it is.
    const at = report(1.5, [0.9, 0]);
    const hw = home.s * CARD_W;
    const path = { home: { x: home.x + hw / 2, y: home.y + (home.s * CARD_H) / 2 }, hw, hand: L.opponents.find((o) => o.seat === 1), at, linger: 0 };
    expect(aloftAt(L, game, 0, { seat: 1, ids: ['1:S2'], home, at, linger: 0 })).toMatchObject(aloftPath(L.felt, 3, { ...path, pile: middle(1) }));
    expect(aloftAt(L, game, 0, { seat: 1, ids: ['1:S2', '1:H5'], home, at, linger: 0 })).toMatchObject(aloftPath(L.felt, 3, { ...path, pile: undefined }));
  });

  it("grows from its size in its owner's hand to the middle's, half way by the felt's edge or as it lingers; and turns upright as it leaves the hand", () => {
    const turned = { ...home, rot: 90 };
    const at = (r: ReturnType<typeof report>, linger = 0) => aloftAt(L, game, 0, { seat: 1, ids: ['1:S2'], home: turned, at: r, linger });
    expect(at(report(0))).toMatchObject({ s: home.s, rot: 90 });
    expect(at(report(1)).s).toBeCloseTo((home.s + L.fs) / 2, 9);
    expect(at(report(2)).s).toBeCloseTo(L.fs, 9);
    expect(at(report(0), 1)).toMatchObject({ s: L.fs, rot: 0 });
    expect(at(report(0.5), 0.8).s).toBeCloseTo(home.s + (L.fs - home.s) * 0.8, 9); // whichever is further
    // Upright by the time it is a quarter of the way out, or has hopped 0.6 of a card within the hand.
    expect(at(report(0.125)).rot).toBeCloseTo(45, 9);
    expect(at(report(0.25)).rot).toBe(0);
    expect(at(report(0, [0, 0], [0, 0.3])).rot).toBeCloseTo(45, 9);
    expect(at(report(0, [0, 0], [0, 0.6])).rot).toBe(0);
  });
});

describe('the deal', () => {
  const LEAVING = NERTZ_SIZE + 1 + 2 + 3 + 4; // the nertz pile and the four work piles; the rest is the stock

  it('has every card down, with a beat to spare, before the server turns the faces over', () => {
    const waits = Array.from({ length: LEAVING }, (_, i) => dealWait(i, DEAL_MS)!);
    expect(waits.every((w, i) => w !== null && (i === 0 || w > waits[i - 1]!))).toBe(true); // one after another
    expect(DEAL.work / 10).toBeLessThan(DEAL.duration * 1000); // overlapping: the next has left before this one lands
    const landed = waits[LEAVING - 1]! + DEAL.duration * 1000;
    expect(landed).toBeCloseTo(DEAL_MS - DEAL.rest); // the last is down, then the rest before the tops turn
  });

  it('takes as long over a short deal as a full one: the work piles are spread over the same time, the nertz pile follows as before', () => {
    const at = (i: number, work: number) => dealWait(i, DEAL_MS, work)!;
    expect(at(10, 10)).toBe(DEAL.lead + DEAL.work + DEAL.pause); // a full table: the first nertz card
    expect(at(4, 4)).toBe(at(10, 10)); // four work cards: the nertz pile starts at the same moment
    expect(at(3, 4) - at(0, 4)).toBeCloseTo(DEAL.work * (3 / 4)); // evenly spread
    expect(at(13, 4) - at(4, 4)).toBe(at(19, 10) - at(10, 10)); // the nertz ribbon is the same
    expect(at(9, 10)).toBeCloseTo(DEAL.lead + DEAL.work * (9 / 10)); // one beat throughout, from one row to the next too
  });

  it('in a window that arrives late, leaves the cards already dealt in place and deals the rest on the same schedule', () => {
    const late = 900;
    const waits = Array.from({ length: LEAVING }, (_, i) => dealWait(i, DEAL_MS - late));
    const gone = waits.filter((w) => w === null).length;
    expect(gone).toBeGreaterThan(0);
    expect(gone).toBeLessThan(LEAVING);
    waits.forEach((w, i) => expect(w).toBe(i < gone ? null : dealWait(i, DEAL_MS)! - late));
    expect(Array.from({ length: LEAVING }, (_, i) => dealWait(i, 0)).every((w) => w === null)).toBe(true); // nothing left to deal
  });

  it("has the rest of the others' nertz piles wait for the first frame only while there is time before they are dealt", () => {
    const first = DEAL.lead + DEAL.work + DEAL.pause;
    expect(nertzCanWait(DEAL_MS)).toBe(true);
    expect(nertzCanWait(DEAL_MS - (first - 600))).toBe(true);
    for (const gone of [first - 400, first, first + 300, DEAL_MS]) expect(nertzCanWait(DEAL_MS - gone), `${gone} ms in`).toBe(false);
  });

  it('deals the work piles a row at a time, each pile bottom first, then the nertz pile', () => {
    const card = (id: string) => ({ id }) as AnyCard;
    const hand = (lens: number[], nertz = 2) => ({
      work: lens.map((n, w) => ({ cards: Array.from({ length: n }, (_, i) => card(`w${w + 1}c${i + 1}`)) })),
      nertz: Array.from({ length: nertz }, (_, i) => card(`n${i + 1}`)),
    }) as unknown as PlayerState;
    const ids = (p: PlayerState) => dealOrder(p).map((c) => c.id);
    expect(ids(hand([1, 2, 3, 4]))).toEqual(['w1c1', 'w2c1', 'w3c1', 'w4c1', 'w2c2', 'w3c2', 'w4c2', 'w3c3', 'w4c3', 'w4c4', 'n1', 'n2']);
    expect(ids(hand([2, 0, 1, 3], 0))).toEqual(['w1c1', 'w3c1', 'w4c1', 'w1c2', 'w4c2', 'w4c3']); // uneven, one empty
    expect(ids(hand([0, 0, 0, 0], 1))).toEqual(['n1']);
  });

  it("has every card of everyone's nertz pile there to be dealt, the lower ones out of sight under the two that stay", () => {
    const g: GameState = { ...inPlay(seats(10), lcg(7)), status: { at: 'dealing' } };
    for (const [W, H] of [[393, 852], [852, 393], [1280, 800]] as const) {
      const [L, after] = [computeLayout(W, H, g, 0, { dealt: true }), computeLayout(W, H, g, 0)];
      const there = new Map(L.cards.map((c) => [c.card.id, c]));
      for (const p of g.players) for (const c of dealOrder(p)) expect(there.has(c.id), `${W}x${H}, ${c.id}`).toBe(true);
      for (const o of L.opponents) {
        const [low, ...rest] = g.players[o.seat]!.nertz.slice(0, -1).reverse().map((c) => there.get(c.id)!);
        for (const c of rest) expect([c.x, c.y, c.rot, c.z < low!.z]).toEqual([low!.x, low!.y, low!.rot, true]);
      }
      // Dealt, the rest are gone, and nothing else is anywhere else.
      const stay = new Set(after.cards.map((c) => c.card.id));
      expect(L.cards.filter((c) => stay.has(c.card.id))).toEqual(after.cards);
      expect(L.cards).toHaveLength(after.cards.length + 9 * (NERTZ_SIZE - 2));
    }
  });

  it('lays the deck still to be dealt out as the top of the stock, seen just as a stock holding its cards is, and lower as each leaves', () => {
    const g: GameState = { ...inPlay(seats(4), lcg(7)), status: { at: 'dealing' } };
    for (const [W, H] of [[393, 852], [1280, 800]] as const) {
      const tops: number[] = [];
      for (let left = DEAL_MS; left >= 0; left -= 50) {
        const dealt = { ...g, players: g.players.map((p) => undealt(p, left)) };
        const L = computeLayout(W, H, dealt, 0);
        // As a stock with those cards on top would be: the same cards seen where they are seen, nothing more.
        const stock = computeLayout(W, H, { ...dealt, players: dealt.players.map(({ deck: _, ...p }) => p) }, 0);
        expect(L.cards.filter((c) => !c.hid), `${W}x${H}, ${left}ms left`).toEqual(stock.cards);
        if (left === DEAL_MS) expect(L.opponents.some((o) => o.turn !== 0)).toBe(W > H); // (a desktop seats hands down its sides, turned)
        // And every card of the deck is there, unseen in the stock, to be dealt from where it lies in it.
        for (const p of dealt.players) {
          const deck = p.stock.slice(p.stock.length - (p.deck ?? 0));
          expect(deck.every((c) => L.cards.some((l) => l.card.id === c.id && l.pile === 'stock'))).toBe(true);
          const all = [...p.stock, ...p.work.flatMap((w) => w.cards), ...p.nertz];
          expect(all).toHaveLength(g.players[p.seat]!.stock.length + LEAVING);
          expect(new Set(all.map((c) => c.id)).size).toBe(all.length); // each once: in the deck or in its pile, however far the deal has got
        }
        const mine = dealt.players[0]!;
        tops.push(L.cards.find((c) => c.card.id === mine.stock.at(-1)!.id)!.y);
        if (left === DEAL_MS) expect(tops[0]).toBeCloseTo(L.me!.stock.y, 9); // the whole deck on it: a full stock, level with the row
      }
      expect(tops.every((y, i) => i === 0 || y >= tops[i - 1]!)).toBe(true); // lower as the cards leave it
      expect(tops.at(-1)).toBeGreaterThan(tops[0]!);
    }
  });
});

describe('the stock and the waste', () => {
  it("stand on one foot in everyone's hand, the waste as much higher for each card as the stock is lower", () => {
    const g = inPlay(seats(5), lcg(7));
    for (const [W, H] of [[393, 852], [852, 393], [1280, 800]] as const) {
      const tops = [0, 3, 12, 27].map((drawn) => {
        const L = computeLayout(W, H, { ...g, players: g.players.map((p) => ({ ...p, stock: p.stock.slice(drawn), waste: p.stock.slice(0, drawn) })) }, 0);
        if (W === 1280) expect(L.opponents.some((o) => o.turn !== 0)).toBe(true);
        for (const o of [L.me!, ...L.opponents]) {
          // (A hand down a side of the window is turned: its foot is across.)
          const foot = (r: { x: number; y: number }) => (o.turn ? r.x : r.y);
          expect(foot(o.waste), `${W}x${H}`).toBeCloseTo(foot(o.stockPad), 9);
        }
        const top = (pile: string) => Math.min(L.me!.stockPad.y, ...L.cards.filter((c) => c.mine && c.pile === pile).map((c) => c.y));
        return { stock: top('stock'), waste: top('waste') };
      });
      for (const [i, t] of tops.entries()) {
        if (i === 0) continue;
        const was = tops[i - 1]!;
        expect(t.stock).toBeGreaterThan(was.stock);
        if (i === 1) expect(t.waste).toBe(was.waste); // (the first three lie on the foot itself)
        else expect(t.waste).toBeLessThan(was.waste);
        if (i > 1) expect(was.waste - t.waste).toBeCloseTo(t.stock - was.stock, 9);
      }
    }
  });
});

describe('a group dealt off the stock', () => {
  it('changes no edge of the waste it lands on: your cards that show one stay as they lie', () => {
    const g = inPlay(seats(5), lcg(7));
    const p = g.players[0]!;
    const edges = (drawn: number) =>
      computeLayout(1280, 800, { ...g, players: g.players.map((q) => (q === p ? { ...p, stock: p.stock.slice(drawn), waste: p.stock.slice(0, drawn) } : q)) }, 0).cards.filter((c) => c.mine && c.pile === 'waste' && !c.flush);
    for (const drawn of [3, 9, 15]) expect(edges(drawn + 3).slice(0, -1)).toEqual(edges(drawn));
  });

  /**
   * Seat 0's draw (one step, the whole group) as a window deals it out (glide.ts), `k` steps in: `k` cards off
   * the stock so far (1 to 3), or at the fourth step, the group down. The table laid out so, in a window `W` by `H`.
   */
  const flip = (W: number, H: number, g: GameState, k: number): Layout => {
    const r = applyIntent(g, 0, { k: 'draw' });
    if (!r.ok) throw new Error(r.reason);
    const me = r.state.players[0]!;
    const glides = new Map([[me.waste.at(-1)!.id, { seat: 0, at: k > me.draw!.n ? ('gliding' as const) : k, ran: 0 }]]);
    return computeLayout(W, H, r.state, 0, { hands: r.state.players.map((p) => dealt(p, glides)) });
  };
  const at = (L: Layout, id: string) => L.cards.find((c) => c.card.id === id);

  it('is counted off card by card into a fan held over the stock, face-down, and turns over onto the waste when complete', () => {
    const start = inPlay(seats(2), lcg(7));
    const three = start.players[0]!.stock.slice(-3).reverse().map((c) => c.id); // in the order dealt: the stock's top card first
    for (let k = 1; k <= 2; k++) {
      const L = flip(1280, 720, start, k);
      const group = three.map((id) => at(L, id)!);
      // Only the cards dealt so far have left the stock, each to its own place in the fan.
      const held = group.slice(0, k);
      expect(held.every((c) => c.pile === 'stock' && c.face !== 'up' && c.x > L.me!.stock.x && c.x < L.me!.waste.x && c.y < L.me!.stock.y)).toBe(true);
      expect(new Set(held.map((c) => `${c.x},${c.y}`)).size).toBe(k);
      expect(held.every((c, i) => i === 0 || c.z < held[i - 1]!.z)).toBe(true); // each comes up under the one before
      expect(group.slice(k).every((c) => !c || c.x === L.me!.stock.x)).toBe(true); // the rest still lie on the stock (drawn or not)
      expect(L.cards.some((c) => c.pile === 'waste')).toBe(false);
    }
    // The whole group is held a beat (the last step), all three off the stock, before it lands.
    const beat = flip(1280, 720, start, 3);
    const whole = three.map((id) => at(beat, id)!);
    expect(whole.every((c) => c.pile === 'stock' && c.face !== 'up' && c.y < beat.me!.stock.y)).toBe(true);
    expect(new Set(whole.map((c) => `${c.x},${c.y}`)).size).toBe(3);
    const L = flip(1280, 720, start, 4);
    const landed = three.map((id) => at(L, id)!);
    expect(landed.every((c) => c.pile === 'waste' && c.x === L.me!.waste.x && c.rot === 0)).toBe(true);
    expect(landed.every((c) => c.y === L.me!.waste.y)).toBe(true); // three cards lie as one, on the pile's foot,
    expect(landed.map((c) => c.flush)).toEqual([three[1], three[2], undefined]); // and only the top one shows an edge
    expect(landed[2]!.face).toBe('up');
    expect(landed[2]!.z).toBeGreaterThan(Math.max(landed[0]!.z, landed[1]!.z)); // the last card dealt covers the other two
  });

  it('lies over a pile of the middle that it reaches, as all of your own hand does; everyone else\'s hand lies under the middle', () => {
    const box = (c: Layout['cards'][number]): Rect => ({ x: c.x, y: c.y, w: c.s * CARD_W, h: c.s * CARD_H });
    let reached = false;
    for (const [W, H] of DESKTOPS) {
      const start = inPlay(seats(6), lcg(6));
      // A pile hard against your edge of the felt, straight above your stock: nearer than any place, so that the hand reaches it.
      const stock = computeLayout(W, H, start, 0).me!.stock;
      const spot = { x: toTable(computeLayout(W, H, start, 0).felt, stock.x + stock.w / 2, 0).x, y: 1 - cardSize(6).h / 2 - 0.01, r: 0 };
      const club = (rank: number): Card => ({ id: `club${rank}`, owner: 1, suit: 'C', rank });
      const g: GameState = { ...start, slots: start.slots.map((s, i) => (i === 0 ? { cards: [club(1), club(2)], at: spot } : s)) };
      for (let k = 1; k <= 3; k++) {
        // While it is counted off (the cards that come up under the ones held travel at the level they lie at), and held whole for its beat.
        const L = flip(W, H, g, k);
        const middle = L.cards.filter((c) => c.pile === 'slot');
        const held = L.cards.filter((c) => c.mine && c.pile === 'stock' && c.y < L.me!.stock.y);
        expect(middle.map((c) => c.card.id)).toEqual(['club1', 'club2']);
        expect(held).toHaveLength(k);
        if (k === 3) reached ||= held.some((c) => overlap(box(c), box(middle[1]!))); // the whole group reaches onto the felt, and that pile
        expect(Math.min(...L.cards.filter((c) => c.mine).map((c) => c.z))).toBeGreaterThan(Math.max(...middle.map((c) => c.z)));
        expect(Math.max(...L.cards.filter((c) => !c.mine && c.pile !== 'slot' && c.pile !== 'tray').map((c) => c.z))).toBeLessThan(Math.min(...middle.map((c) => c.z)));
      }
    }
    expect(reached).toBe(true); // (at one size at least: where the felt is smaller, the group stops short of it)
  });

  it('keeps the outline under the stock where its bottom card lies, the size of a card', () => {
    const g = inPlay(seats(2), lcg(7));
    const L = computeLayout(1280, 720, g, 0);
    const bottom = at(L, g.players[0]!.stock[0]!.id)!;
    expect(L.me!.stockPad).toMatchObject({ x: bottom.x, y: bottom.y, w: L.me!.stock.w, h: L.me!.stock.h });
  });
});

describe('a phone held upright', () => {
  const sizes = [
    [360, 640],
    [375, 667],
    [390, 844],
    [430, 932],
  ] as const;
  const apart = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

  it('is laid out its own way only when the window is narrow and tall', () => {
    expect(isTall(390, 844)).toBe(true);
    expect(isTall(844, 390)).toBe(false);
    expect(isTall(1280, 720)).toBe(false);
    expect(isTall(700, 1000)).toBe(false);
  });

  it('keeps every hand and the felt on the screen and clear of each other, for two to six players', () => {
    for (const [W, H] of sizes) {
      for (let n = 2; n <= 6; n++) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0);
        const at = `${W}x${H}, ${n} players`;
        expect(L.shape, at).toBe('tall');
        const me = L.me!;
        // Your hand: two rows, the work piles over the nertz pile and the stock, all of it on the screen.
        expect(me.workAt.every((r) => r.y < me.nertz.y && r.x >= 0 && r.x + r.w <= W), at).toBe(true);
        expect(me.stock.x < me.waste.x && me.waste.x + me.waste.w <= me.nertz.x && me.nertz.x + me.nertz.w <= W && me.nertz.y + me.nertz.h <= H, at).toBe(true); // (the stock at the left edge, the nertz pile at the right one)
        expect(me.work.every((r) => r.y + r.h <= me.nertz.y), at).toBe(true); // a dealt pile ends above the second row
        expect(me.nertz.w, at).toBeGreaterThanOrEqual(56); // cards a thumb can take hold of
        // The felt: on the screen, under the others and above your hand.
        expect(L.middle.x >= 0 && L.middle.x + L.middle.w <= W, at).toBe(true);
        expect(L.middle.y + L.middle.h <= me.box.y, at).toBe(true);
        for (const o of L.opponents) {
          const box = tagged(o);
          expect(box.x >= 0 && box.x + box.w <= W && box.y >= L.bar, at).toBe(true); // under the bar of buttons
          expect(box.y + box.h <= L.middle.y, at).toBe(true);
          expect(L.opponents.every((p) => p === o || apart(o.box, p.box)), at).toBe(true);
        }
        // Nothing of anyone's is drawn off the sides.
        expect(L.cards.filter((c) => c.pile !== 'tray').every((c) => c.x >= -1 && c.x + c.s * 90 <= W + 1), at).toBe(true);
      }
    }
  });
});

describe('drawnMini', () => {
  it('at rest, is just whether the card is drawn narrower than MINI_BELOW', () => {
    expect(drawnMini(MINI_BELOW - 0.1)).toBe(true);
    expect(drawnMini(MINI_BELOW)).toBe(false);
  });

  it('on its way, changes only once the card is MINI_SLACK past the line', () => {
    // Shrinking from its full drawing: still full just under the line, large print once well under.
    expect(drawnMini(MINI_BELOW - 1, false)).toBe(false);
    expect(drawnMini(MINI_BELOW - MINI_SLACK - 0.1, false)).toBe(true);
    // Growing from large print: still large print just over the line, full once well over.
    expect(drawnMini(MINI_BELOW + 1, true)).toBe(true);
    expect(drawnMini(MINI_BELOW + MINI_SLACK, true)).toBe(false);
  });

  it('a card that wobbles around the line keeps one drawing', () => {
    let mini = false;
    for (const w of [53, 51, 50, 52, 54, 51, 50]) mini = drawnMini(w, mini);
    expect(mini).toBe(false);
  });
});

describe('the eye of those watching', () => {
  it('on a phone on its side, where it stands top right on its own, has the right column start under it; with nobody watching the column is as high as ever', () => {
    const game = inPlay(seats(6), lcg(6));
    const watched = computeLayout(852, 393, game, 0, { fit: { ...NO_FITTINGS, eye: { x: 852 - 10 - 50, y: 10, w: 50, h: 32 } } });
    const not = computeLayout(852, 393, game, 0);
    const top = (L: Layout) => Math.min(...L.opponents.filter((o) => o.box.x > 852 / 2).map((o) => tagged(o).y));
    expect(top(not)).toBeLessThan(top(watched));
    expect(top(watched)).toBeGreaterThanOrEqual(10 + 32);
  });
});

describe('dropTarget, one chain for a mouse and a finger', () => {
  const near = { hit: { x: 0, y: 0, w: 20, h: 28 } };
  const under = { hit: { x: 60, y: 0, w: 20, h: 28 } };
  // A card whose middle is over neither: `under` lies wholly beneath its right side, `near` is closer to its middle.
  const card = { x: 22, y: -20, w: 60, h: 84 };
  const off = { x: -500, y: -500 };

  it('a pile mostly under the card is where it goes, with or without a finger\'s reach, before the nearest within reach', () => {
    expect(dropTarget([near, under], off, card)).toBe(under);
    expect(dropTarget([near, under], off, card, 40)).toBe(under);
  });

  it('with none mostly under it, only a reach finds the nearest', () => {
    const clear = { x: 22, y: 40, w: 30, h: 42 };
    expect(dropTarget([near, under], off, clear)).toBeUndefined();
    expect(dropTarget([near, under], off, clear, 40)).toBe(near);
  });
});
