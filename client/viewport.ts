import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Insets, Rect } from './layout';

/** The window the game is laid out in: its size, and what the screen keeps for itself at its edges. */
export interface Viewport {
  W: number;
  H: number;
  pad: Insets;
}

/** What of the window is seen (the visual viewport): where it is in the window, its size, and how far it is pinched in. */
export interface Seen {
  offsetLeft: number;
  offsetTop: number;
  width: number;
  height: number;
  scale: number;
}

/** How much shorter than the window what is seen must be for a keyboard to be up: more than a browser's bars come and go by, less than any phone's keyboard. */
export const KEYBOARD_MIN = 120;

/**
 * The window's width. iOS shrinks `innerWidth` to what is seen when the page is pinched in, which would move
 * everything placed from the window's right edge; so, as with the height, the larger of that and the page's own width.
 */
export const width = (): number => Math.max(window.innerWidth, document.documentElement.clientWidth);

/**
 * The window's height. A phone's keyboard does not shrink the window, only what is seen of it; but iOS shrinks
 * `innerHeight` with what is seen (for its keyboard, and for a pinch), so the larger of that and the page's own
 * height is taken. (The other way about, `innerHeight` is the larger while a phone's browser has put its bars away.)
 */
export const height = (): number => Math.max(window.innerHeight, document.documentElement.clientHeight);

/**
 * The part of the window a phone's keyboard leaves to be seen, or null while no keyboard is up. `H`: the window's
 * height. A phone's browser does not shrink the window for its keyboard; it shrinks what is seen, and may move that
 * down the window to show the field being typed in. A pinch shrinks what is seen too, but all of it in proportion.
 */
export function aboveKeyboard(H: number, seen: Seen): Rect | null {
  return H - seen.height * seen.scale >= KEYBOARD_MIN ? { x: seen.offsetLeft, y: seen.offsetTop, w: seen.width, h: seen.height } : null;
}

const sameRect = (a: Rect | null, b: Rect | null) => a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);

/** While `on`: the part of the window a phone's keyboard leaves (`aboveKeyboard`), followed as the keyboard comes and goes and as what is seen is moved. */
export function useAboveKeyboard(on: boolean): Rect | null {
  const [area, setArea] = useState<Rect | null>(null);
  useEffect(() => {
    const seen = window.visualViewport;
    if (!on || !seen) return;
    const read = () => {
      const next = aboveKeyboard(height(), seen);
      setArea((was) => (sameRect(was, next) ? was : next));
    };
    read();
    seen.addEventListener('resize', read);
    seen.addEventListener('scroll', read);
    return () => {
      seen.removeEventListener('resize', read);
      seen.removeEventListener('scroll', read);
      setArea(null);
    };
  }, [on]);
  return on ? area : null;
}

/** Short of the screen by less than this, Chrome's band is not over the notch (its bar is 68 wide, bar and band 127). */
const CHROME_BAR_MAX = 100;

/**
 * Of the insets the screen gives (`found`), those the page keeps, for a window `W` by `H` on a screen whose long side is
 * `long`. On its side the home bar's strip is not kept: the line is thin and a tap there still lands, and keeping it
 * left a gap under the menu's button and your cards on top of the table's own margin. Nor, on its side, are the sides
 * kept where the window and the notch's reach together fit in the screen: the browser has something of its own beside
 * the page (Chrome on an iPhone draws a band of its own over the notch, and its bar down the other side), so the notch is
 * not under the page, though the browser still says how far it reaches; keeping it too left a second gap as wide inside
 * the page. Safari and an installed app run the page the full width of the screen, under the notch, and keep the sides.
 * (Safari keeping a private window from being told apart says the screen is one of a few sizes, larger than it is: 896
 * for an 852 or an 874 one. That is more by less than the notch reaches, so the sides are still kept there.)
 * Chrome at times drops its band and runs the page under the notch, short of the screen by its bar alone (783 of 852):
 * then the notch is kept. Wherever a notch on one side is kept, it goes on the side `angle` (the screen's turn) puts it:
 * an iPhone, in Chrome and as an app on the home screen alike, goes on saying the side the notch was on when the page
 * loaded, however the phone has been turned since. (Insets on both sides are kept as they are; so is the top, which an
 * installed app upright has under a camera's cutout.)
 */
export function keptInsets(found: Insets, W: number, H: number, long: number, angle = 0): Insets {
  if (W <= H) return found;
  const reach = Math.max(found.l, found.r);
  if (reach === 0 || (W + reach <= long && long - W >= CHROME_BAR_MAX)) return { t: found.t, l: 0, r: 0, b: 0 };
  if (found.l > 0 && found.r > 0) return { t: found.t, l: found.l, r: found.r, b: 0 };
  const a = ((angle % 360) + 360) % 360;
  if (a === 90) return { t: found.t, l: reach, r: 0, b: 0 };
  if (a === 270) return { t: found.t, l: 0, r: reach, b: 0 };
  return { t: found.t, l: found.l, r: found.r, b: 0 };
}

/**
 * Whether a phone has left the page scrolled under the window. The page never scrolls (base.css: what scrolls is the
 * body), but an iPhone scrolls it all the same, to keep a field clear of its keyboard or as it is turned, and does not
 * always scroll it back: left scrolled, all that is fixed to the window (the table, the score sheet, the menu) is
 * pressed somewhere other than where it shows. `scrollX`, `scrollY`: how far the page is scrolled; `seen`: what is seen
 * of the window, where the browser says. Not while a field is `typing` or the page is pinched in: it is meant to be
 * scrolled then. (What is seen being off the window with the page itself at 0 is not counted: `scrollTo(0, 0)` does
 * nothing for a page already at 0.)
 */
export function moved(scrollX: number, scrollY: number, seen: Seen | null, typing: boolean): boolean {
  if (typing || (seen && Math.abs(seen.scale - 1) > 0.01)) return false;
  // (By more than a phone's part of a pixel.)
  return Math.abs(scrollX) > 1 || Math.abs(scrollY) > 1;
}

let probe: HTMLElement | null = null;
/**
 * What the screen keeps for itself at its edges, in px (`viewport-fit=cover`: the page runs under a phone's notch and
 * its bottom bar, and says here how far they reach), less what the page does not reach (`keptInsets`). Read off an unseen
 * element whose padding is those insets.
 */
function insets(): Insets {
  if (!probe) {
    probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
    document.body.appendChild(probe);
  }
  const c = getComputedStyle(probe);
  const px = (v: string) => Math.round(parseFloat(v) || 0);
  const found = { t: px(c.paddingTop), l: px(c.paddingLeft), r: px(c.paddingRight), b: px(c.paddingBottom) };
  const angle = screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0;
  return keptInsets(found, width(), height(), Math.max(screen.width, screen.height), angle);
}

/** The window as it is now: a keyboard coming up leaves it as it was, so nothing laid out in it moves for one. */
const read = (): Viewport => ({ W: width(), H: height(), pad: insets() });
const same = (a: Viewport, b: Viewport): boolean => a.W === b.W && a.H === b.H && a.pad.t === b.pad.t && a.pad.l === b.pad.l && a.pad.r === b.pad.r && a.pad.b === b.pad.b;

/** What the screen keeps at its edges, said to the stylesheet too (`--keep-t`, `--keep-l`, `--keep-r`, `--keep-b`): what it places from an edge stands clear of that. */
function said(v: Viewport): Viewport {
  for (const side of ['t', 'l', 'r', 'b'] as const) document.documentElement.style.setProperty(`--keep-${side}`, `${v.pad[side]}px`);
  return v;
}

/** The window as last looked at: the same object for as long as nothing of it changes. */
let now: Viewport | null = null;
const readers = new Set<() => void>();
/** The page put back under the window if a phone left it moved, and the window read again (told to every reader if it changed). */
function look(): void {
  const typing = !!document.activeElement?.matches('input:not([type=range]):not([type=checkbox]),textarea'); // (a slider or a checkbox brings no keyboard)
  if (moved(window.scrollX, window.scrollY, window.visualViewport ?? null, typing)) window.scrollTo(0, 0);
  const seen = read();
  if (now && same(now, seen)) return;
  now = said(seen);
  for (const r of readers) r();
}

let frame = 0;
let later: ReturnType<typeof setTimeout> | undefined;
/**
 * A phone that is turned can say so (`resize`, `orientationchange`, the visual viewport's own `resize`) before
 * `innerWidth`, `innerHeight` and the insets have their new values: so after each, the window is looked at again a
 * frame and a moment later. It is looked at as well whenever the page scrolls (`scroll`): that is when there is a page
 * to put back (`moved`).
 */
function soon(): void {
  look();
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(look);
  clearTimeout(later);
  later = setTimeout(look, 350);
}
const EVENTS = ['resize', 'orientationchange', 'scroll'] as const;
function subscribe(reader: () => void): () => void {
  if (!readers.size) {
    for (const e of EVENTS) window.addEventListener(e, soon);
    window.visualViewport?.addEventListener('resize', soon);
    look();
  }
  readers.add(reader);
  return () => {
    readers.delete(reader);
    if (readers.size) return;
    for (const e of EVENTS) window.removeEventListener(e, soon);
    window.visualViewport?.removeEventListener('resize', soon);
    cancelAnimationFrame(frame);
    clearTimeout(later);
  };
}

/** The window, kept up to date: one watcher for the page, however many read it. */
export function useWindow(): Viewport {
  return useSyncExternalStore(subscribe, () => (now ??= said(read())));
}
