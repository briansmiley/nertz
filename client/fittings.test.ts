// The few places said from the measured rectangles (fittings.ts): the clock's, your own line's, the room of the pills.
// Nothing is measured here (there is no page): the buttons are fixed rectangles, about where the stylesheet puts them.
import { describe, expect, it } from 'vitest';
import { inPlay, lcg, seats } from '../shared/testkit';
import { clockAt, nameAt, pillsAt, rowEnd } from './fittings';
import { computeLayout, NO_FITTINGS, shapeOf, type Fittings, type Layout } from './layout';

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

  it('your line starts below the clock where that stands above the menu\'s button, however wide its figures', () => {
    const [W, H] = [900, 510];
    const fit = { ...corners(W, H), name: { x: 0, y: 0, w: 300, h: 18 }, clock: { x: -999, y: 0, w: 52, h: 22 } };
    const clock = { ...clockAt(laid(W, H, fit))!, w: 52, h: 22 };
    expect(clock.y + clock.h).toBeLessThan(fit.knobs!.y); // above the button
    const at = nameAt(laid(W, H, { ...fit, clock }))!;
    expect(at.x).toBeLessThan(clock.x + clock.w); // (a full line reaches over it)
    expect(at.y).toBeGreaterThanOrEqual(clock.y + clock.h);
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
