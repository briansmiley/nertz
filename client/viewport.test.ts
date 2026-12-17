import { afterEach, describe, expect, it, vi } from 'vitest';
import { aboveKeyboard, KEYBOARD_MIN, keptInsets, moved, width, type Seen } from './viewport';

/** What is seen of a window, unmoved and not pinched in, unless said otherwise. */
const seen = (width: number, height: number, more: Partial<Seen> = {}): Seen => ({ offsetLeft: 0, offsetTop: 0, width, height, scale: 1, ...more });

describe('aboveKeyboard', () => {
  it('is nothing while all of the window is seen', () => {
    expect(aboveKeyboard(793, seen(393, 793))).toBeNull();
  });

  it("is nothing while a browser's bars are drawn in or out: more is seen than the page, or a little less", () => {
    expect(aboveKeyboard(793, seen(393, 852))).toBeNull();
    expect(aboveKeyboard(793, seen(393, 793 - KEYBOARD_MIN + 1))).toBeNull();
  });

  it('is what is seen above a keyboard on a phone held upright', () => {
    expect(aboveKeyboard(793, seen(393, 420))).toEqual({ x: 0, y: 0, w: 393, h: 420 });
  });

  it('is where what is seen was moved to, on a phone on its side: the field being typed in was lower than the keyboard leaves', () => {
    expect(aboveKeyboard(393, seen(852, 170, { offsetTop: 96 }))).toEqual({ x: 0, y: 96, w: 852, h: 170 });
  });

  it('is nothing for a pinch, which shrinks all that is seen in proportion', () => {
    expect(aboveKeyboard(793, seen(393 / 2, 793 / 2, { scale: 2, offsetLeft: 80, offsetTop: 200 }))).toBeNull();
  });

  it('is what is seen above a keyboard while pinched in too', () => {
    expect(aboveKeyboard(793, seen(393 / 2, 210, { scale: 2, offsetTop: 300 }))).toEqual({ x: 0, y: 300, w: 393 / 2, h: 210 });
  });
});

describe('moved', () => {
  it('is not, while the page lies under the window', () => {
    expect(moved(0, 0, seen(393, 793), false)).toBe(false);
    expect(moved(0, 0.6, seen(393, 793, { offsetTop: 0.4 }), false)).toBe(false); // (a phone's part of a pixel)
    expect(moved(0, 0, null, false)).toBe(false); // (a browser that does not say what is seen)
    expect(moved(0, 0, seen(393, 793, { offsetTop: 59 }), false)).toBe(false); // (only what is seen is off: `scrollTo(0, 0)` would do nothing)
  });

  it('is, once a turned phone has left the page scrolled', () => {
    expect(moved(0, 59, seen(393, 793), false)).toBe(true);
    expect(moved(0, -59, seen(393, 793), false)).toBe(true);
    expect(moved(47, 0, seen(852, 393, { offsetLeft: 47 }), false)).toBe(true);
    expect(moved(0, 59, null, false)).toBe(true);
  });

  it('is not, while a field is typed into: the keyboard moved the page to show it', () => {
    expect(moved(0, 214, seen(393, 420, { offsetTop: 214 }), true)).toBe(false);
  });

  it('is not, while the page is pinched in: what is seen is only a part of it', () => {
    expect(moved(80, 200, seen(393 / 2, 793 / 2, { scale: 2, offsetLeft: 80, offsetTop: 200 }), false)).toBe(false);
  });
});

describe('width', () => {
  /** A window `inner` wide as the browser says, on a page `client` wide. */
  const sized = (inner: number, client: number) => {
    vi.stubGlobal('window', { innerWidth: inner });
    vi.stubGlobal('document', { documentElement: { clientWidth: client } });
  };
  afterEach(() => vi.unstubAllGlobals());

  it("is the page's own while iOS pinches in, so what is placed from the right edge stays put", () => {
    sized(393 / 2, 393);
    expect(width()).toBe(393);
  });

  it('is the whole window beside a scrollbar', () => {
    sized(1280, 1265);
    expect(width()).toBe(1280);
  });
});

describe('keptInsets', () => {
  it("on its side, keeps each side as the browser says it, and not the home bar's strip", () => {
    expect(keptInsets({ t: 0, l: 59, r: 0, b: 21 }, 852, 393)).toEqual({ t: 0, l: 59, r: 0, b: 0 });
    expect(keptInsets({ t: 0, l: 0, r: 47, b: 21 }, 844, 390)).toEqual({ t: 0, l: 0, r: 47, b: 0 });
    expect(keptInsets({ t: 0, l: 59, r: 59, b: 21 }, 852, 361)).toEqual({ t: 0, l: 59, r: 59, b: 0 });
  });

  it('keeps the sides in a window narrower than the screen too: no browser is told from another', () => {
    expect(keptInsets({ t: 0, l: 59, r: 0, b: 21 }, 725, 331)).toEqual({ t: 0, l: 59, r: 0, b: 0 });
  });

  it('upright, keeps all it is given, the bottom bar too', () => {
    const upright = { t: 0, l: 0, r: 0, b: 34 };
    expect(keptInsets(upright, 393, 852)).toEqual(upright);
    expect(keptInsets(upright, 393, 700)).toEqual(upright);
  });

  it('with no insets (a desktop, an iPad), keeps none, however wide the window', () => {
    const none = { t: 0, l: 0, r: 0, b: 0 };
    expect(keptInsets(none, 1280, 800)).toEqual(none);
    expect(keptInsets(none, 1920, 1080)).toEqual(none);
  });
});
