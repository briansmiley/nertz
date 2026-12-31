// What stands round the cards (layout.ts, `Fittings`): the chat's buttons, the menu's, the clock, your own line, "I'm
// stuck", the vote, Skip, the grace countdown. Each is drawn and sized by the stylesheet and measured here, off the
// page, by one observer; the table lays its cards out round the rectangles (`computeLayout`). The few places the
// stylesheet cannot say (they turn on where your hand and the others' are) are said here, from the same rectangles
// and the hand's own piles: never from a size written down twice. None of these places follows from how the cards
// fan round them, so measuring settles at once.
import { useSyncExternalStore } from 'react';
import { countBox, grow, meets, NO_FITTINGS, tagged, type Fittings, type Layout, type Rect } from './layout';

type Piece = keyof Fittings;
const drawn = new Map<Piece, HTMLElement>();
let fit: Fittings = NO_FITTINGS;
const readers = new Set<() => void>();

/** Every piece measured again where it is now, and said to every reader if any has moved (by more than a browser's rounding). */
export function measure(): void {
  const next: Fittings = { ...NO_FITTINGS };
  for (const [piece, el] of drawn) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) next[piece] = { x: r.left, y: r.top, w: r.width, h: r.height };
  }
  const moved = (Object.keys(next) as Piece[]).some((k) => {
    const [a, b] = [fit[k], next[k]];
    return !a || !b ? a !== b : Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h) > 0.5;
  });
  if (!moved) return;
  fit = next;
  for (const r of readers) r();
}

/** The one observer: a piece that changes size (a longer name, a count on a button, a font come in) is measured again, and the rest with it. */
const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
const refs = new Map<Piece, (el: HTMLElement | null) => void>();

/** `ref={fitting('knobs')}`: the element drawn is that piece, for as long as it is on the page. */
export function fitting(piece: Piece): (el: HTMLElement | null) => void {
  let ref = refs.get(piece);
  if (!ref) {
    ref = (el) => {
      const was = drawn.get(piece);
      if (was === el) return;
      if (was) watcher?.unobserve(was);
      if (el) {
        drawn.set(piece, el);
        watcher?.observe(el); // (which measures it, before it is painted)
      } else {
        drawn.delete(piece);
        queueMicrotask(measure);
      }
    };
    refs.set(piece, ref);
  }
  return ref;
}

function subscribe(reader: () => void): () => void {
  if (!readers.size) window.addEventListener('resize', measure);
  readers.add(reader);
  return () => {
    readers.delete(reader);
    if (!readers.size) window.removeEventListener('resize', measure);
  };
}

/** What stands round the cards, as last measured. The same object for as long as nothing of it moves. */
export function useFittings(): Fittings {
  return useSyncExternalStore(subscribe, () => fit);
}

// ---------------------------------------------------------------- the places the stylesheet cannot say

const right = (r: Rect): number => r.x + r.w;
/** `r` stands in the row of `of`: beside it, not above or below. */
const level = (r: Rect, of: Rect): boolean => r.y < of.y + of.h && r.y + r.h > of.y;

/** The end of what stands from the left in the row of the menu's button: the button, the clock where it is in line after it, and Skip after them (`skip`: on a phone, where it stands there). */
export function rowEnd(fit: Fittings, skip = true): number {
  const k = fit.knobs;
  if (!k) return 0;
  return Math.max(right(k), ...[fit.clock, skip ? fit.skip : null].flatMap((r) => (r && level(r, k) ? [right(r)] : [])));
}

/** Your own line is left this much room by the clock, wherever that has another place; and less than `least` of it is not worth writing. */
const NAME = { room: 120, least: 54 } as const;

/** Your line ends at `nameEnd` if that leaves it this much room; with less it runs on under your cards. A phone on its side has no height under them to give: any room worth writing in will do. */
const leastUnder = (L: Layout): number => (L.shape === 'low' ? NAME.least : NAME.room);

/** The count on your nertz pile, as it is drawn. */
const badgeOf = (L: Layout): Rect | null => (L.me ? countBox(L.me.count, L.window.w, L.window.h, { ...L.keep, b: 0 }) : null);

/** Upright: the gap in your second row between the count on your nertz pile and your stock (nertz pile on the right: between your waste and the count on your nertz pile), where your line and the two pills stand. */
function gapOf(L: Layout): { x: number; w: number } {
  const me = L.me!;
  if (me.left) {
    const x = Math.max(right(me.nertz) + 10, right(badgeOf(L)!) + 2);
    return { x, w: Math.max(0, me.stock.x - 10 - x) };
  }
  const x = right(me.waste) + 10;
  return { x, w: Math.max(0, Math.min(me.nertz.x - 10, badgeOf(L)!.x - 2) - x) };
}

/** Where your own line ends, under the row: on the left, at your nertz pile's right edge; on the right, short of your work piles, which fan down where it would be. */
const nameEnd = (me: NonNullable<Layout['me']>): number => (me.left ? right(me.nertz) : me.box.x - 8);

export interface NameAt {
  x: number;
  y: number;
  w: number;
  /** Which end of its place it is written from: the end (`nameEnd`), the start (level with the menu's button), or its middle (upright). */
  from: 'end' | 'start' | 'centre';
}

/**
 * The place of your own line: how wide it may be written, and from where.
 * - Upright: across the top of the gap in your second row (`gapOf`).
 * - Otherwise lower than your nertz pile and the count on it (and than the clock, where it would run into that), ending at
 *   `nameEnd`, while that leaves it room (`leastUnder`) right of the menu's button (and the clock or Skip in line after
 *   it) and above the foot of the window.
 * - Failing that, on a phone on its side: none, as your work piles fan down there. On anything larger, level with the
 *   menu's button, from just after it (or what is in line after it) as far as the first thing in that row: a pill, or
 *   the count on the pile. (Too little room for a name: none.)
 */
export function nameAt(L: Layout): NameAt | null {
  const { me, fit } = L;
  if (!me) return null;
  const h = fit.name?.h ?? 0;
  if (L.shape === 'tall') return { ...gapOf(L), y: me.nertz.y + 2, from: 'centre' };
  const base = me.nertz.y + me.nertz.h;
  const badge = badgeOf(L)!;
  const { name, clock } = fit;
  const foot = L.window.h - 4 - h;
  const end = rowEnd(fit, L.shape !== 'wide');
  // (A clock at the button's top, `clockAt`'s last place, has the line under it, from the same left edge, not after it.)
  const over = clock && fit.knobs && level(clock, fit.knobs) && clock.y < fit.knobs.y ? clock : null;
  const wall = over ? Math.max(over.x, rowEnd({ ...fit, clock: null }) + 4) : end + 4;
  const stopAt = nameEnd(me);
  const below = Math.max(badge.y > me.nertz.y ? badge.y + badge.h + 2 : 0, base + Math.max(4, Math.min(14, foot - base)));
  // The clock where it stands above the menu's button (in line after it, `wall` is past it): if the line as it is
  // written, back from its end and no further than the wall, would run into it, the line goes under it.
  const under = over ? Math.max(below, foot) : name && clock && meets({ ...name, x: Math.max(wall, stopAt - name.w), y: below }, clock) ? clock.y + clock.h + 2 : below;
  if (stopAt - wall >= leastUnder(L) && under <= foot) return { x: wall, y: under, w: stopAt - wall, from: 'end' };
  if (!fit.knobs || L.shape === 'low') return null;
  const x = end + 10;
  const row: Rect = { x, y: fit.knobs.y + (fit.knobs.h - h) / 2, w: L.window.w - x, h };
  const stop = Math.min(L.window.w - L.keep.r - 8, ...[fit.stuck, fit.vote, badge].flatMap((p) => (p && p.x > x && meets(row, p, 8) ? [p.x - 8] : [])));
  return stop - x >= NAME.least ? { x, y: row.y, w: stop - x, from: 'start' } : null;
}

/**
 * The room "I'm stuck" and the vote are given: the stylesheet arranges them in it (table.css, `.by-stock`), by how much
 * of it there is. Upright, the gap in your second row, under your line. Otherwise the strip under your stock, as far
 * right as the tray (or feedback's button, or what the screen keeps); `reach`: how much further left the two may
 * reach when that is too narrow for them, short of your work piles (nertz pile on the right: of the count on your nertz pile). `stock`: how wide your stock and waste are together.
 */
export function pillsAt(L: Layout): (Rect & { reach: number; stock: number }) | null {
  const { me, fit } = L;
  if (!me) return null;
  const H = L.window.h;
  if (L.shape === 'tall') {
    const y = me.nertz.y + 2 + (fit.name?.h ?? 0) + 2;
    return { ...gapOf(L), y, h: Math.max(0, H - 6 - y), reach: 0, stock: 0 };
  }
  const base = me.stock.y + me.stock.h;
  const limit = Math.min(L.tray.x, fit.feedback?.x ?? Infinity, L.window.w - L.keep.r) - 8;
  const before = me.left ? right(me.workAt.at(-1)!) + 6 : right(badgeOf(L)!) + 2;
  return { x: me.stock.x, y: base, w: Math.max(0, limit - me.stock.x), h: Math.max(0, H - 8 - base), reach: Math.max(0, me.stock.x - before), stock: right(me.box) - me.stock.x };
}

export interface ClockAt {
  x: number;
  y: number;
  /** In small figures. */
  small: boolean;
}

/**
 * Where the round's clock stands, once it has been measured (till then it is drawn out of sight): the first of its
 * places with nothing of the table there (the felt, someone's hand and name, your own cards). Upright, in the bar just
 * left of the menu's button, where that is clear of the chat's buttons. Otherwise in line after the menu's button, or
 * else above it, or else, in small figures, after the chat's buttons, or after the menu's button at the height of its
 * top, with your own line under it. In line after the button it must leave your own line its room (`nameEnd`): the
 * clock gives way, not your name. Null: nowhere.
 */
export function clockAt(L: Layout): ClockAt | null {
  const { knobs, chat, clock } = L.fit;
  if (!knobs || !clock) return null;
  const beside = (r: Rect): number => r.y + (r.h - clock.h) / 2;
  const after: ClockAt = { x: right(knobs) + 10, y: beside(knobs), small: false };
  const places: ClockAt[] =
    L.shape === 'tall'
      ? [{ x: knobs.x - 10 - clock.w, y: beside(knobs), small: false }]
      : [after, { x: knobs.x, y: knobs.y - 8 - clock.h, small: false }, ...(chat ? [{ x: right(chat) + 8, y: beside(chat), small: true }] : []), { x: after.x, y: knobs.y - 2, small: true }];
  const taken: Rect[] = [...L.opponents.map(tagged), L.middle];
  if (L.shape === 'tall' && chat) taken.push({ ...chat, w: chat.w + 4 });
  else if (L.me) taken.push({ x: L.me.box.x, y: L.me.box.y - 6, w: L.me.box.w, h: L.window.h });
  const end = L.me && L.shape !== 'tall' ? nameEnd(L.me) : null;
  const squeezes = (p: ClockAt): boolean => p === after && end !== null && end - right(knobs) - 4 >= leastUnder(L) && end - (p.x + clock.w) - 4 < NAME.room;
  return places.find((p) => !squeezes(p) && !taken.some((r) => meets(r, { ...p, w: clock.w, h: clock.h }, 4))) ?? null;
}

/**
 * Where Skip starts while the end of a round plays out, on a phone, level with the menu's button: upright, in the bar
 * after the chat's buttons; on its side, in the menu's row after the button (or the clock in line after it). Null on
 * a wider screen: it stands in the middle of the bottom edge (finale.css).
 */
export const skipAt = (L: Layout): number | null => (L.shape === 'wide' ? null : (L.shape === 'tall' ? (L.fit.chat ? right(L.fit.chat) : 0) : rowEnd(L.fit, false)) + 8);

/** The room under the chat's buttons for all of it, from their left edge down (chat.css, `.chat-under`). */
export interface LinesAt {
  /** With the chat open: over everyone else's cards if need be, the field to type in at the top of it. */
  still: Room;
  /** Where `still` is too low for the field and a line under it: the field is in the row of the buttons instead, after them, from `left` of the room's own edge. */
  field: { left: number; width: number } | null;
  /** For the lines that pass over the table: clear of everyone else's cards too, wherever there is room for one that is. */
  passing: Room;
}
type Room = Pick<Rect, 'w' | 'h'>;
/**
 * The most a line is wide (and the field it is typed in), and the least worth reading. How high a line of one row is,
 * and of two, as the stylesheet has them, with what is between it and the next. And the most the open chat takes:
 * the field, and the longest line there is, whole. In less than `beside` a line's button goes under its words, not after them.
 */
export const LINE = { most: 340, least: 160, one: 27, two: 46, still: 290, beside: 210 };
/** How high the field is, with what is between it and the lines. */
export const FIELD = 46;
/** How far under the buttons the lines begin. */
export const UNDER = 8;

/** Where the chat's lines may stand (`LinesAt`): never on the felt or on anything of yours, however long they are. Null till the buttons have been measured. */
export function linesAt(L: Layout): LinesAt | null {
  const { chat, name, clock, knobs, stuck, vote, skip } = L.fit;
  if (!chat) return null;
  const x = chat.x + 2;
  const y = chat.y + chat.h + UNDER;
  const felt = grow(L.middle, L.rim);
  /** The room `w` wide, down to the first of `things` under it. */
  const down = (w: number, things: (Rect | null)[]): Room => ({ w, h: Math.max(0, Math.min(L.window.h - 8, ...things.flatMap((r) => (r && r.x < x + w + 4 && right(r) > x && r.y + r.h > y ? [r.y - 4] : []))) - y) });
  const largest = (rooms: Room[]): Room | undefined => rooms.reduce<Room | undefined>((a, b) => (a && a.w * a.h >= b.w * b.h ? a : b), undefined);
  const yours = [felt, L.me?.box ?? null, name, clock, knobs, stuck, vote, skip];
  // Above the felt, as wide as they like; or beside it, as far down as your cards: if that is wide enough to type in, or above is too low for the field and a line.
  const above = down(Math.min(LINE.most, 0.78 * L.window.w), yours);
  const beside = down(Math.min(above.w, felt.x - 4 - x), yours);
  const capped = (r: Room): Room => ({ ...r, h: Math.min(r.h, LINE.still) });
  const still = largest([above, ...(beside.w >= (above.h < FIELD + LINE.one ? 90 : LINE.least) ? [beside] : [])].map(capped))!;
  const after = right(chat) + 8;
  const inRow = yours.flatMap((r) => (r && right(r) > after && r.y < y && r.y + r.h > chat.y ? [r.x - 4] : []));
  const field = still.h < FIELD + LINE.one ? { left: after - x, width: Math.min(LINE.most, Math.min(L.window.w - 8, ...inRow) - after) } : null;
  // Narrower, to pass by someone's hand, if it must be.
  const theirs = L.opponents.map(tagged);
  const widest = above.h >= LINE.one ? above : beside;
  const clear = [widest.w, ...theirs.map((o) => o.x - 6 - x)].filter((w) => w >= LINE.least && w <= widest.w).map((w) => down(w, [...yours, ...theirs]));
  const best = largest(clear.filter((r) => r.h >= LINE.two)) ?? largest(clear.filter((r) => r.h >= LINE.one));
  return { still, field, passing: best ?? { ...widest, h: Math.min(widest.h, 2 * LINE.two) } };
}
