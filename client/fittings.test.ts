// The few places said from the measured rectangles (fittings.ts): the clock's, your own line's, the room of the pills.
// Nothing is measured here (there is no page): the buttons are fixed rectangles, about where the stylesheet puts them.
import { describe, expect, it } from 'vitest';
import { inPlay, lcg, seats } from '../shared/testkit';
import { clockAt, FIELD, LINE, linesAt, nameAt, pillsAt, rowEnd, UNDER } from './fittings';
import { computeLayout, grow, meets, NO_FITTINGS, tagged, shapeOf, type Fittings, type Layout } from './layout';

/** The buttons in the corners of a window, and the clock as large as it is drawn (where: nowhere yet). */
function corners(W: number, H: number): Fittings {
  const tall = shapeOf(W, H) === 'tall';
  return {
    ...NO_FITTINGS,
    chat: tall ? { x: 8, y: 7, w: 94, h: 36 } : { x: 10, y: 10, w: 78, h: 32 },
    knobs: tall ? { x: W - 44, y: 7, w: 36, h: 36 } : { x: 12, y: H - 46, w: 36, h: 36 },
    clock: { x: -999, y: 0, w: 58, h: 22 },
  };
}
const laid = (W: number, H: number, fit = corners(W, H), left = false): Layout => computeLayout(W, H, inPlay(seats(2), lcg(2)), 0, { fit, onLeft: left ? [0] : [] });
/** Your hand with the nertz pile on the left (the setting; everyone else starts with it on the right). */
const onLeft = (W: number, H: number, fit = corners(W, H)): Layout => laid(W, H, fit, true);

describe('the clock', () => {
  it('stands in line after the menu\'s button on a desktop', () => {
    const L = onLeft(1280, 800);
    const k = L.fit.knobs!;
    expect(clockAt(L)).toEqual({ x: k.x + k.w + 10, y: k.y + 7, small: false });
  });

  it('stands in the bar on a phone held upright, just left of the menu\'s button', () => {
    const L = onLeft(393, 852);
    expect(clockAt(L)).toEqual({ x: L.fit.knobs!.x - 10 - 58, y: 14, small: false });
  });

  it('stands after the chat\'s buttons, in small figures, where your hand reaches the corner', () => {
    const L = onLeft(820, 1180);
    expect(clockAt(L)).toEqual({ x: 10 + 78 + 8, y: 15, small: true });
  });

  it('has no place till it has been measured', () => {
    expect(clockAt(onLeft(1280, 800, { ...corners(1280, 800), clock: null }))).toBeNull();
  });
});

describe('your own line', () => {
  it('ends under the right edge of your nertz pile on a desktop, right of the menu\'s button', () => {
    const L = onLeft(1280, 800);
    const at = nameAt(L)!;
    const pile = L.me!.nertz;
    expect(at.from).toBe('end');
    expect(at.x + at.w).toBeCloseTo(pile.x + pile.w, 6);
    expect(at.x).toBe(rowEnd(L.fit, false) + 4);
    expect(at.y).toBeGreaterThanOrEqual(pile.y + pile.h);
  });

  it('starts after the menu\'s button, level with it, where your hand reaches the corner; and stops short of a pill in that row', () => {
    const fit = corners(820, 1180);
    const at = nameAt(onLeft(820, 1180))!;
    expect(at).toMatchObject({ from: 'start', x: 58, y: fit.knobs!.y + 18 });
    const stuck = { x: 300, y: fit.knobs!.y + 2, w: 124, h: 32 };
    expect(nameAt(onLeft(820, 1180, { ...fit, stuck }))).toMatchObject({ x: 58, w: 300 - 8 - 58 });
  });

  it('is written in the middle of the gap between your nertz pile and your stock on a phone held upright', () => {
    const L = onLeft(393, 852);
    const at = nameAt(L)!;
    expect(at.from).toBe('centre');
    expect(at.x).toBeGreaterThan(L.me!.nertz.x + L.me!.nertz.w);
    expect(at.x + at.w).toBeLessThan(L.me!.stock.x);
  });
});

describe('with your nertz pile on the right', () => {
  it('your line ends short of your work piles, beside the hand, and the clock leaves it its room there', () => {
    for (const [W, H] of [[1280, 800], [852, 393], [1210, 339]] as const) {
      const L = laid(W, H);
      const at = nameAt(L)!;
      expect(at.from).toBe('end');
      expect(at.x + at.w).toBeLessThan(L.me!.workAt[3]!.x);
      const clock = clockAt(L)!;
      expect(clock.y + 22 <= at.y || clock.x + 58 <= at.x + at.w - 120, `${W}x${H}`).toBe(true);
    }
  });

  it('your line as it is written keeps clear of the clock, wherever that stands; and where it does, the clock moves nothing', () => {
    const size = { w: 52, h: 22 }; // "10:00"
    const under: string[] = [];
    for (const [W, H] of [[900, 510], [1024, 600], [1100, 700], [1280, 800], [852, 393]] as const) {
      for (const n of [2, 10]) {
        for (const left of [false, true]) {
          for (const w of [60, 170]) {
            const at = (fit: Fittings) => computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, { fit, onLeft: left ? [0] : [] });
            const fit = { ...corners(W, H), name: { x: 0, y: 0, w, h: 20 }, clock: { x: -999, y: 0, ...size } };
            const placed = clockAt(at(fit));
            const clock = { ...(placed ?? fit.clock), ...size };
            const L = at({ ...fit, clock });
            const line = nameAt(L)!;
            const where = `${W}x${H}, ${n} players, ${left ? 'left' : 'right'}, a name ${w} wide`;
            const written = (l: typeof line) => ({ x: l.from === 'end' ? l.x + Math.max(0, l.w - w) : l.x, y: l.y, w: Math.min(w, l.w), h: 20 });
            expect(meets(written(line), clock), where).toBe(false);
            const without = nameAt(at({ ...fit, clock: { ...clock, x: -999 } }))!;
            // (In line after the menu's button it only shortens the line.)
            if (clock.y > fit.knobs!.y || !meets(written(without), clock)) expect([line.from, line.y], where).toEqual([without.from, without.y]);
            else if (line.from === 'end' && line.y > without.y) under.push(`${W}x${H}`);
          }
        }
      }
    }
    expect(under).toEqual(expect.arrayContaining(['1024x600', '1100x700']));
  });

  it('"I\'m stuck" and the vote may reach left only short of the count on it', () => {
    const L = laid(1280, 800);
    const room = pillsAt(L)!;
    expect(room.x).toBe(L.me!.stock.x);
    expect(room.x - room.reach).toBeGreaterThanOrEqual(L.me!.count.x + L.me!.count.d / 2);
  });

  it('held upright, your line and the pills are right of your waste, with as much room as they have usually', () => {
    const [L, usual] = [laid(393, 852), onLeft(393, 852)];
    const [room, name] = [pillsAt(L)!, nameAt(L)!];
    expect([room.x, room.w]).toEqual([name.x, name.w]);
    expect(room.x).toBeGreaterThan(L.me!.waste.x + L.me!.waste.w);
    expect(room.x + room.w).toBeLessThan(L.me!.nertz.x);
    expect(room.w).toBeCloseTo(pillsAt(usual)!.w, 0);
  });
});

describe('the room of "I\'m stuck" and the vote', () => {
  it('is the strip under your stock, short of the tray and of feedback\'s button', () => {
    const feedback = { x: 1280 - 48, y: 800 - 46, w: 36, h: 36 };
    const L = onLeft(1280, 800, { ...corners(1280, 800), feedback });
    const room = pillsAt(L)!;
    const stock = L.me!.stock;
    expect([room.x, room.y]).toEqual([stock.x, stock.y + stock.h]);
    expect(room.x + room.w).toBeLessThanOrEqual(Math.min(L.tray.x, feedback.x) - 8);
    expect(room.y + room.h).toBe(800 - 8);
  });

  it('is the gap in your second row on a phone held upright, under your line', () => {
    const L = onLeft(393, 852);
    const [room, name] = [pillsAt(L)!, nameAt(L)!];
    expect([room.x, room.w]).toEqual([name.x, name.w]);
    expect(room.y).toBeGreaterThan(name.y);
  });
});

describe('the chat\'s lines', () => {
  const sizes = [[393, 852], [360, 640], [320, 568], [852, 393], [667, 375], [932, 430], [1280, 800], [1024, 768], [820, 1180], [1920, 1080], [700, 500], [900, 600]] as const; // prettier-ignore
  const table = (W: number, H: number, n: number): Layout => computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, { fit: corners(W, H) });

  it('keep off the felt and everything of yours, at every size and with any number of players, with room for one at least', () => {
    for (const [W, H] of sizes) {
      for (let n = 2; n <= 10; n++) {
        const L = table(W, H, n);
        const at = linesAt(L)!;
        for (const room of [at.still, at.passing]) {
          const box = { x: L.fit.chat!.x + 2, y: L.fit.chat!.y + L.fit.chat!.h + UNDER, ...room };
          expect(meets(box, grow(L.middle, L.rim)), `${W}x${H}, ${n}: the felt`).toBe(false);
          expect(meets(box, L.me!.box), `${W}x${H}, ${n}: your cards`).toBe(false);
          expect(room.h, `${W}x${H}, ${n}`).toBeGreaterThanOrEqual(LINE.one);
          expect(room.w, `${W}x${H}, ${n}`).toBeGreaterThanOrEqual(90);
        }
        // As wide as is worth typing in, wherever the room above the felt is high enough for the field and a line.
        const above = grow(L.middle, L.rim).y - 4 - (L.fit.chat!.y + L.fit.chat!.h + UNDER);
        if (above >= FIELD + LINE.one) expect(at.still.w, `${W}x${H}, ${n}: the field`).toBeGreaterThanOrEqual(LINE.least);
        // The field to type in leaves a line its room under it, or is in the row of the buttons: clear of them, and of the felt.
        const chat = L.fit.chat!;
        if (!at.field) expect(at.still.h, `${W}x${H}, ${n}`).toBeGreaterThanOrEqual(FIELD + LINE.one);
        else {
          const row = { x: chat.x + 2 + at.field.left, y: chat.y, w: at.field.width, h: chat.h };
          expect(meets(row, chat), `${W}x${H}, ${n}: the buttons`).toBe(false);
          expect(meets(row, grow(L.middle, L.rim)), `${W}x${H}, ${n}: the felt`).toBe(false);
          expect(row.w).toBeGreaterThanOrEqual(LINE.least);
          expect(row.x + row.w).toBeLessThanOrEqual(W);
        }
      }
    }
  });

  it('keep off everyone else\'s cards too, on a desktop', () => {
    for (let n = 2; n <= 10; n++) {
      const L = table(1280, 800, n);
      const box = { x: L.fit.chat!.x + 2, y: L.fit.chat!.y + L.fit.chat!.h + UNDER, ...linesAt(L)!.passing };
      for (const o of L.opponents) expect(meets(box, tagged(o)), `${n} players`).toBe(false);
    }
  });
});
