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

/** An iPhone's insets with the notch on the left, on its side. */
const NOTCH_LEFT = { t: 0, l: 59, r: 0, b: 21 };

describe('keptInsets', () => {
  it('on its side, in Chrome on an iPhone (the window narrower than the screen): no sides, since the browser is beside the page', () => {
    expect(keptInsets(NOTCH_LEFT, 725, 331, 852)).toEqual({ t: 0, l: 0, r: 0, b: 0 });
  });

  it('on its side, in Safari or an installed app (the window the width of the screen): the sides, under the notch', () => {
    expect(keptInsets(NOTCH_LEFT, 852, 393, 852)).toEqual({ t: 0, l: 59, r: 0, b: 0 });
    expect(keptInsets({ t: 0, l: 59, r: 59, b: 21 }, 852, 361, 852)).toEqual({ t: 0, l: 59, r: 59, b: 0 });
  });

  it('as an app on the home screen, puts a notch on one side where the turn says, not where the phone said at load', () => {
    expect(keptInsets(NOTCH_LEFT, 852, 393, 852, 270)).toEqual({ t: 0, l: 0, r: 59, b: 0 });
    expect(keptInsets({ t: 0, l: 0, r: 59, b: 21 }, 852, 393, 852, 90)).toEqual({ t: 0, l: 59, r: 0, b: 0 });
    expect(keptInsets({ t: 0, l: 59, r: 59, b: 21 }, 852, 361, 852, 270)).toEqual({ t: 0, l: 59, r: 59, b: 0 });
  });

  it('keeps the sides in a window a rounding short of the screen', () => {
    expect(keptInsets(NOTCH_LEFT, 851, 393, 852)).toEqual({ t: 0, l: 59, r: 0, b: 0 });
  });

  it('keeps the sides in Safari saying the screen is larger than it is (a private window: 896 for an 852 or an 874 one)', () => {
    expect(keptInsets({ t: 0, l: 59, r: 59, b: 21 }, 852, 393, 896)).toEqual({ t: 0, l: 59, r: 59, b: 0 });
    expect(keptInsets({ t: 0, l: 62, r: 62, b: 21 }, 874, 402, 896)).toEqual({ t: 0, l: 62, r: 62, b: 0 });
  });

  it('keeps no sides in Chrome however large the screen is said to be', () => {
    expect(keptInsets(NOTCH_LEFT, 725, 331, 896)).toEqual({ t: 0, l: 0, r: 0, b: 0 });
  });

  it('in Chrome with the page under the notch (short of the screen by its bar alone), keeps the notch where the turn puts it', () => {
    expect(keptInsets(NOTCH_LEFT, 783, 331, 852, 90)).toEqual({ t: 0, l: 59, r: 0, b: 0 });
    expect(keptInsets(NOTCH_LEFT, 783, 331, 852, 270)).toEqual({ t: 0, l: 0, r: 59, b: 0 }); // Chrome still says left, from load
    expect(keptInsets(NOTCH_LEFT, 783, 331, 852, -90)).toEqual({ t: 0, l: 0, r: 59, b: 0 });
  });

  it('in Chrome with its band over the notch, keeps no sides whichever way it is turned', () => {
    expect(keptInsets(NOTCH_LEFT, 725, 331, 852, 90)).toEqual({ t: 0, l: 0, r: 0, b: 0 });
    expect(keptInsets({ t: 0, l: 0, r: 59, b: 20 }, 725, 331, 852, 270)).toEqual({ t: 0, l: 0, r: 0, b: 0 });
  });

  it('upright, keeps all it is given, the bottom bar too', () => {
    const upright = { t: 0, l: 0, r: 0, b: 34 };
    expect(keptInsets(upright, 393, 852, 852)).toEqual(upright);
    expect(keptInsets(upright, 393, 700, 852)).toEqual(upright);
  });

  it('with no insets (a desktop, an iPad), keeps none, however wide the window', () => {
    const none = { t: 0, l: 0, r: 0, b: 0 };
    expect(keptInsets(none, 1280, 800, 1920)).toEqual(none);
    expect(keptInsets(none, 1920, 1080, 1920)).toEqual(none);
  });
});
