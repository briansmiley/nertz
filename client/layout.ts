// Table geometry. A pure function from (viewport, game) to where every
// visible card sits. Every card is absolutely positioned on one layer and
// keyed by its id, so a card moving between piles - yours or anyone's - is
// just the same element animating to new coordinates.
import { handRow, OPP, workRow } from '../shared/flight';
import { canDrop, completedBy, DEAL, DEAL_MS, hasOpened, isHidden, WORK_PILES } from '../shared/engine';
import { cardSize, feltHw, offFelt, roundedEdge, TABLE, type Pt } from '../shared/table';
import type { AnyCard, GameState, PlayerState } from '../shared/types';
import { CARD_H, CARD_W } from './cards/Face';
import { clamp } from '../shared/numbers';
import { IN_HAND, LAYERS } from './layers';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type PileKind = 'nertz' | 'work' | 'stock' | 'waste' | 'slot' | 'tray';

/**
 * Where the table is in its life. 'live' is a round in play. The others are the end-of-round sequence: the centre piles
 * loosen where they lie, each card slid a little off the last ('ruffle'), then turn face-down ('flip'); they are spread out over the felt ('spread': from here on they are drawn on the
 * finale's canvas); the tray slides out with its finished piles ('open': not with none in it); they come out of it onto
 * the spread cards, as loose, tilted stacks ('out'); those are spread out too ('wash'); everything is sorted into a pile
 * per player ('sort'), until every pile is gathered and the winner is marked ('won'); the scores ('sheet').
 */
export type Stage = 'live' | 'ruffle' | 'flip' | 'spread' | 'open' | 'out' | 'wash' | 'sort' | 'won' | 'sheet';
const STAGES: readonly Stage[] = ['live', 'ruffle', 'flip', 'spread', 'open', 'out', 'wash', 'sort', 'won', 'sheet'];
/** The table has come to `first`, or is past it. */
export const reached = (stage: Stage, first: Stage): boolean => STAGES.indexOf(stage) >= STAGES.indexOf(first);
/** The end of a round is playing out. */
export const ending = (stage: Stage): boolean => stage !== 'live' && stage !== 'sheet';
/** Every player's score for the round is out, and who won it. */
export const revealed = (stage: Stage): boolean => reached(stage, 'won');

/**
 * Whether the middle's cards are the finale's canvas's to draw at `stage`, and no longer this layer's: the centre
 * piles from when they are spread out, the finished piles of the tray a step later, when they are. Both layers ask
 * here and nowhere else (not a clock of their own), so at every stage a card is drawn by exactly one of the two.
 */
export const onCanvas = (stage: Stage, pile: 'slot' | 'tray'): boolean => reached(stage, pile === 'slot' ? 'spread' : 'wash');

/**
 * Where the tray is. `rest`: beside your hand, half of it off the window, its piles cascading down it. `open`: slid out
 * over your hand, its piles scattered across it. `out`: slid out still, its piles out on the table (the round's end).
 */
export type Tray = 'rest' | 'open' | 'out';
/**
 * The one place that says where the tray is. In play it is open while it is `wanted`: a finished pile is in hand or
 * landing in it, or it was tapped to be looked at. At the round's end the schedule says (Finale.tsx `finaleSteps`): it
 * slides out with its piles ('open'), they come out of it ('out'), and it is put away when the wash has them.
 */
export const trayOf = (stage: Stage, wanted: boolean): Tray => (stage === 'live' ? (wanted ? 'open' : 'rest') : stage === 'open' ? 'open' : stage === 'out' ? 'out' : 'rest');

/**
 * Which side of a card shows. Where it lies says face-up or face-down; a card that lies face-up but whose face this
 * view does not know yet (just turned up by a move of yours the server has not answered) is `unseen`: it is drawn
 * part way over, back still showing, until the face comes.
 */
export type Showing = 'up' | 'down' | 'unseen';

export interface Placed {
  card: AnyCard;
  x: number;
  y: number;
  /** Scale relative to the CARD_W x CARD_H drawing size. */
  s: number;
  /** The scale its drawing is picked by (`drawnMini`), if not `s`: a tray's pile come out smaller at the round's end keeps a felt card's, as the finale's canvas draws it. */
  as?: number;
  z: number;
  /** Which side shows: see `Showing`. */
  face: Showing;
  pile: PileKind;
  /** In one of the viewing player's own piles. */
  mine: boolean;
  /** Which pile of its kind: which slot, which tray pile, which work pile of the hand. */
  at: number;
  /** Tilt in degrees: a pile in the middle is never quite square. */
  rot: number;
  /** Where it is first drawn, if not where it lies: it moves from there to its place as soon as it appears. */
  from?: { x: number; y: number; rot: number };
  /** A card of the deck being dealt that lies in the stock under an edge: there to be dealt, but not seen till it is the top (client/Table.tsx). */
  hid?: true;
  /** The card squarely on top of it in the waste, by id: under that one it casts no shadow, since no edge of it shows. */
  flush?: string;
}

/** A centre pile's place on this screen: where its card lies, and its tilt in degrees. */
interface SlotRect extends Rect {
  rot: number;
}

/**
 * The middle of the table as this window draws it: where the centre of the
 * felt (shared/table.ts) is, and how many pixels one unit of table space is.
 * The felt is the same way up in every window, so that is all there is to it.
 */
export interface Felt {
  cx: number;
  cy: number;
  u: number;
}

/** Where a point of the table is on this screen. Linear, so `toTable` undoes it exactly, on the felt and off it. */
export const toScreen = (f: Felt, p: Pt): Pt => ({ x: f.cx + p.x * f.u, y: f.cy + p.y * f.u });

/** The point of the table that is drawn at (x, y) on this screen. */
export const toTable = (f: Felt, x: number, y: number): Pt => ({ x: (x - f.cx) / f.u, y: (y - f.cy) / f.u });

/**
 * Where the `k`th player round the table from you (clockwise, so 1 is on your
 * left) sits as you see it, `n` playing: a unit vector from the middle of the
 * table, (0, 1) being straight down, your own chair.
 */
export function seatDir(k: number, n: number): Pt {
  const a = (2 * Math.PI * k) / Math.max(1, n);
  return { x: -Math.sin(a), y: Math.cos(a) };
}

/** A card's place: x, y, w, h as if upright (its middle is the middle of the rect), turned `rot` degrees about its middle. */
export interface CardRect extends Rect {
  rot?: number;
}

export interface Seat {
  seat: number;
  s: number;
  /** Where the top card of each pile sits (or would sit, for an empty pile). */
  nertz: CardRect;
  work: CardRect[];
  /** Where the first card of each work pile sits: the row. */
  workAt: CardRect[];
  /** Drop area of each work pile: its whole column. Neighbours never touch. */
  workHit: Rect[];
  stock: CardRect;
  /** Where the stock's bottom card lies (the stack stands a little below the row, its top level with it when full): the outline under it. The `waste` is where its own does, on the same foot. */
  stockPad: CardRect;
  waste: CardRect;
  /** Bounding box of the whole hand. */
  box: Rect;
  /** Someone else's name line, where it is wider than their hand (`tagOf`). */
  tag?: Rect;
  /** Laid out the other way round, its owner's left on your right: how the hand of someone sitting across the table looks from here. */
  flip: boolean;
  /** With its nertz pile on the left of its work piles, as its owner has it (`Look.nertzLeft`); otherwise on the right, beside the stock. */
  left: boolean;
  /** A neighbour's hand runs down the side of the window, turned to face the felt: 90 on your left, -90 on your right. */
  turn: 0 | 90 | -90;
  nertzCount: number;
  /**
   * The badge that says so: a disc `d` across, centred here. It sits just out from the bottom right corner of the
   * pile's top card as the card lies in its hand (never so far that it would reach the pile beside it), turned with
   * the hand if that is turned, and is larger on a larger card.
   */
  count: Pt & { d: number };
}

export interface Layout {
  cards: Placed[];
  me: Seat | null;
  opponents: Seat[];
  /** The middle of the table: where table space is on this screen. */
  felt: Felt;
  /** One per centre slot, in slot order; null for a slot with no pile in it. */
  slots: (SlotRect | null)[];
  /** Drop area of each slot: the slot plus a margin smaller than half the gap, so neighbours never touch. */
  slotHit: (Rect | null)[];
  /** The side area for completed piles, beside your hand. It runs off the right edge of the window: half of it is beyond the edge. */
  tray: Rect;
  /** The tray slid out (to meet a finished pile in hand, to be looked at, or for its piles to come out at the round's end): two cards further in over your hand and a card taller, over whatever is there. */
  trayOpen: Rect;
  /** Where the tray stands now (`Tray`): at rest, or slid out. */
  trayNow: Rect;
  /** Where a finished pile may be let go to land in the tray: the slid-out tray and a little short of it, and all the way past the edge. */
  trayHit: Rect;
  /** How far in from the tray's edge its piles lie, at rest or slid out: its rail, then TRAY_GAP of clear felt. */
  trayPad: number;
  /** The width of the tray's rail (table.css draws its border this wide). */
  trayRail: number;
  /** Where each tray pile stands once it has come out onto the table at the end of a round, as a card of the felt: it is drawn there `outScale` as large (`outAt`). */
  out: Rect[];
  /** The box around the felt. */
  middle: Rect;
  /** The width of the walnut rim round the felt, outside `middle` (table.css draws it this wide); 0: none (`RIM`). */
  rim: number;
  /** The window this was laid out for. */
  window: { w: number; h: number };
  /** Scale of cards in the middle. */
  fs: number;
  /**
   * Which way the window is laid out (`shapeOf`). `tall`: a narrow upright screen (a phone held upright), laid out its
   * own way: a bar across the top for the buttons (`bar` high), everyone else in rows under it, the felt, and your own
   * hand in two rows at the bottom. `low`: a phone on its side (see LOW): everyone else in a column at each side, the
   * felt as high as the room above your hand. Either is a phone (not `wide`): at the end of a round its table is
   * cleared for the sorted piles (Finale.tsx `clearedAt`).
   */
  shape: Shape;
  bar: number;
  /** Those at the sides stand in columns of upright hands, not each where their chair is round the table: a phone on its side, or a U (see `seating`). */
  cols: boolean;
  /** What the screen keeps for itself at its sides (a notch). */
  keep: Insets;
  /** What stands round the cards, as it was measured on the page: the cards are laid out round it. */
  fit: Fittings;
}

const RATIO = CARD_H / CARD_W;
/** `r`, wider by `m` on every side. */
export const grow = (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });
export const inside = (r: Rect, x: number, y: number): boolean => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

/** The middle of `r`. */
export const middle = (r: Rect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
/** How much of `a` and `b` lies over the other, in px². */
export const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/**
 * The one drop area a release counts for: the area under the pointer, and only if the pointer is over none, the area
 * under the centre of the grabbed card (`card`, where it is drawn). A card picked up by its corner is aimed with the
 * pointer; one flung with the pointer trailing off the pile still lands by where it lies. Failing both, it goes to the
 * area that lies mostly under the card: more than half of it, or of the card if that is the smaller. (So a card of
 * your hand let go with a far smaller pile of the middle under it lands there, on the one it covers more if there are
 * two; one that only touches an area has not been put down on it, and between two piles as large as itself it goes
 * back.) Last, the nearest area within `reach`. One chain for every hand, and always one
 * specific pile.
 */
export function dropTarget<T extends { hit: Rect }>(targets: readonly T[], pointer: Pt, card: Rect | null, reach = 0): T | undefined {
  const centre = card && middle(card);
  const over = targets.find((t) => inside(t.hit, pointer.x, pointer.y)) ?? (centre ? targets.find((t) => inside(t.hit, centre.x, centre.y)) : undefined);
  if (over) return over;
  // Neither is over an area: the one that lies mostly under the card (more than half of the area, or of the card if
  // that is the smaller: a card that only touches an area is not over it).
  let best: T | undefined;
  let most = 0;
  for (const t of card ? targets : []) {
    const covered = overlap(card!, t.hit);
    if (covered > most && 2 * covered > Math.min(card!.w * card!.h, t.hit.w * t.hit.h)) [best, most] = [t, covered];
  }
  if (best) return best;
  // Nothing is aimed to the pixel, least of all under a finger: failing all of that, the nearest area within `reach` of
  // where it points. (Only areas that would take the card are ever asked about, so nothing is misplaced.)
  const at = centre ?? pointer;
  let least = reach;
  for (const t of reach > 0 ? targets : []) {
    const d = Math.hypot(Math.max(t.hit.x - at.x, 0, at.x - t.hit.x - t.hit.w), Math.max(t.hit.y - at.y, 0, at.y - t.hit.y - t.hit.h));
    if (d <= least) [best, least] = [t, d];
  }
  return best;
}

/**
 * Where card `j` of finished pile `k` lies when the pile comes out of the tray at the end of a round: the stack leans
 * up and to the left as it rises, and no card sits quite square on the one below. The same for every frame and for
 * the wash that starts from it. `w` is the card's width on screen; `rot` is in degrees.
 */
function stackOffset(k: number, j: number, w: number, loose = 1): { x: number; y: number; rot: number } {
  const wobble = (salt: number) => {
    const v = Math.sin((k * 31 + j) * 12.9898 + salt * 78.233) * 43758.5453;
    return (v - Math.floor(v)) * 2 - 1;
  };
  // (`loose`: how much further off the one below each card lies, and with it how much more it is turned.)
  return { x: -j * w * 0.012 + wobble(1) * w * 0.035 * loose, y: -j * w * 0.018 + wobble(2) * w * 0.03 * loose, rot: wobble(3) * 4 * Math.sqrt(loose) };
}

/** A centre pile loosened at the end of a round, before it turns over (seeded apart from the tray's piles). */
/**
 * (Sloppier than a pile from the tray: cards from every deck went onto it in a hurry, and with each a little further
 * off the last the backs underneath show at its edges, in their owners' colours.)
 */
const SLOT_LOOSE = 5;
export const slotStack = (i: number, j: number, w: number) => stackOffset(100 + i, j, w, SLOT_LOOSE);

/**
 * A finished pile set down on the table out of the tray: a loose stack, and the whole of it a little askew (each pile
 * its own way), as a pile put down in passing is.
 */
const TRAY_LOOSE = 2.4;
export function trayStack(k: number, j: number, w: number): { x: number; y: number; rot: number } {
  const o = stackOffset(k, j, w, TRAY_LOOSE);
  return { ...o, rot: o.rot + Math.sin(k * 7.13 + 1.7) * 11 };
}

/**
 * A finished pile lies in the tray turned over, as a real stack put aside would: the Ace on top, the King at the bottom.
 * (The game keeps each pile in the order it was played, Ace first.) Every reader of the tray's piles goes through this.
 */
export const turnedOver = <T>(pile: readonly T[]): T[] => [...pile].reverse();

/** A tray pile come out at the round's end (`Layout.out`), drawn `k` times as large about the same middle. */
export const outAt = (r: Rect, k: number): Rect => ({ x: r.x + (r.w * (1 - k)) / 2, y: r.y + (r.h * (1 - k)) / 2, w: r.w * k, h: r.h * k });

/** Height of the name line above an opponent's hand. */
export const TAG_H = 26;
/** The name line above someone else's hand: as wide as the hand, unless the layout gave it more. */
export const tagOf = (o: Seat): Rect => o.tag ?? { x: o.box.x, y: o.box.y - TAG_H, w: o.box.w, h: TAG_H };
/** Someone else's hand with its name line above it. */
export function tagged(o: Seat): Rect {
  const t = tagOf(o);
  const x = Math.min(t.x, o.box.x);
  return { x, y: t.y, w: Math.max(t.x + t.w, o.box.x + o.box.w) - x, h: o.box.y + o.box.h - t.y };
}
/**
 * How wide the name line of a neighbour whose hand runs down the side may be. It is wider than the turned hand under
 * it, so the line is only as long as what is on it, from the hand's outer edge: nothing on it stands off by itself.
 */
export const TAG_SIDE_W = 210;

/**
 * Where the grace countdown goes, as it is drawn (`Fittings.countdown`: its place across the window and its size are
 * the stylesheet's): the top-right corner, or if an opponent sits there, the first place down the right edge that is
 * clear of every opponent's hand and name (beside a shorter second row, or just under them).
 */
export function countdownTop(L: Layout): number {
  const { countdown: box, eye } = L.fit;
  const from = L.shape === 'tall' ? L.bar + 4 : eye ? eye.y + eye.h + 6 : 12; // upright, the corner belongs to the buttons in the bar; on its side, to the eye where it is there
  if (!box) return from;
  const hands = L.opponents.map(tagged); // with the name above it
  const clear = (y: number) => !hands.some((r) => r.x + r.w > box.x && r.y < y + box.h && y < r.y + r.h);
  return [from, ...hands.flatMap((r) => [r.y, r.y + r.h + 6]).filter((y) => y > from)].sort((a, b) => a - b).find(clear) ?? from;
}

/** Faces narrower than this on screen use the large-print rendition. */
export const MINI_BELOW = 52;
/** How far past `MINI_BELOW` a card that is growing or shrinking has to go before its drawing changes, so one near it does not flicker. */
export const MINI_SLACK = 3;

/**
 * Whether a card drawn `w` pixels wide on screen shows the large-print rendition. This follows the size it is
 * drawn at, whatever it is doing and whoever holds it. One on its way (`was`: what it showed) changes only once it
 * is `MINI_SLACK` past the line. One at rest (no `was`) is just what its width says.
 */
export function drawnMini(w: number, was?: boolean): boolean {
  return w < (was === undefined ? MINI_BELOW : was ? MINI_BELOW + MINI_SLACK : MINI_BELOW - MINI_SLACK);
}

/** A pile that shows its thickness (the nertz pile, the stock, the waste): each card lies this far below the one on it, for a card drawn full size. */
const LEAN = 0.55;
/** The stock and the waste show one edge for every this many cards in them: as one gets thin the other gets thick. */
const STOCK_PER_EDGE = 3;
/** A stock this many edges high (or higher: the deck being dealt), or a waste, has its top card level with the other piles. */
const STOCK_FULL_EDGES = 10;
const WASTE_SHOWN = 4;
/** Where a group is held while it is counted off the stock, in card widths / heights from the stock's place. */
const HELD = { x: 0.12, y: 0.16 };
/** The held group is a nearly square stack: each card a touch off the one under it (card widths, card heights, degrees). */
const HELD_OFF = [
  { x: 0, y: 0, rot: -2.5 },
  { x: 0.045, y: -0.03, rot: 1.5 },
  { x: 0.02, y: -0.065, rot: -0.5 },
] as const;
/**
 * How much of a work pile's card shows, as a share of what a face-up card shows: fanned out (`fan`), and squeezed as
 * far as it goes while there is room (`least`). A face-up card keeps its whole rank; a face-down one has none to show,
 * only an edge, just enough to count the pile by.
 */
interface Strip {
  fan: number;
  least: number;
}
const UP: Strip = { fan: 1, least: 1 };
const DOWN: Strip = { fan: 0.45, least: 0.25 }; // (an edge a little deeper than a back's white border: each shows a band of its colour)
/**
 * Past their least, the oldest cards give way down to this share of a face-up card's whole rank. A face-down card's
 * edge is already less: it keeps that.
 */
const SLIVER = 0.4;

interface HandSpec {
  x: number;
  y: number;
  w: number; // card width
  gap: number; // between neighbouring piles
  wide: number; // between the groups (nertz | work | stock+waste)
  fan: number; // room kept free to the right of the waste
  workFan: number; // preferred vertical offset in a work pile
  workRoom: number; // height available to a work pile below its first card
  /** That height pile by pile, where it is not the same for all four: each of your own fans down as far as the first thing under it (`roomRound`). */
  rooms?: readonly number[];
  /** The count on the nertz pile stands at its top right corner, not its bottom right (`roomRound`: the bottom one is taken). */
  countUp?: boolean;
  /** How far above the row each pile, too long for its room, may start instead: as far up as the cloth over it is clear of the felt and of everyone else's hands. */
  workRise: readonly number[];
  /** The lower edge of the felt, where a work pile's drop area stops: your own, which may rise to it. */
  felt?: number;
  minStrip: number; // the least a face-up card may show while there is room: its whole rank. 0 = squeeze all alike
  z: number;
  mine: boolean;
  /** Lay the piles out from right to left. */
  flip?: boolean;
  /** As its owner has it (not `left`, `Look.nertzLeft`): the work piles from the fourth to the first, then the nertz pile beside the stock. Upright, in two rows, the second row is the mirror of the usual one, except that the stock still comes before the waste: stock, waste, then the nertz pile at the far edge. */
  left?: boolean;
  /** A work pile being looked at (hovered, or tapped on a touch screen): fanned out in full, rising as far as it needs to over the felt. */
  peek?: number | null;
  /** Whether the tops lie face-up yet: a work pile's once the deal is done, the nertz pile's once play opens. */
  open: Open;
  /** Its cards are being dealt (`LayoutOptions.dealt`). */
  dealt: boolean;
  /**
   * A hand in two rows (a narrow upright screen): the work piles start at (x, y), and the nertz pile and the stock
   * and waste lie on a second row under them, at `y`: the nertz pile at `nertzX`, the stock at `stockX` (both already where `left` has them). `box` is
   * what the whole hand covers.
   */
  rows?: { y: number; nertzX: number; stockX: number; box: Rect };
}

/**
 * How far below a fanned pile's first card each card sits, for the share of a face-up card's strip each shows
 * (`show`). Every card shows its whole fan (`fan`) if that fits in `room`. If not, all are squeezed alike towards
 * their least (a face-up card's is `min`: its whole rank). Past that only the oldest cards give way, down to slivers,
 * and the newest keep their least: they are the ones in play.
 */
export function fanOut(show: readonly Strip[], fan: number, min: number, room: number): number[] {
  const covered = show.slice(0, -1); // the top card lies open
  const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
  const full = covered.map((c) => c.fan * fan);
  const least = covered.map((c) => c.least * min);
  const sliver = covered.map((c) => Math.min(c.least, SLIVER) * min);
  let steps = full;
  if (room < sum(full) && room >= sum(least)) {
    const t = (room - sum(least)) / (sum(full) - sum(least));
    steps = least.map((l, j) => l + t * (full[j]! - l));
  } else if (room < sum(least) && room > sum(sliver)) {
    let spare = room - sum(sliver);
    steps = [...sliver];
    for (let j = steps.length - 1; j >= 0 && spare > 0; j--) {
      const more = Math.min(spare, least[j]! - sliver[j]!);
      steps[j]! += more;
      spare -= more;
    }
  } else if (room < sum(least)) steps = sliver.map((s) => (s * room) / sum(sliver)); // absurdly long: squeezed evenly
  let y = 0;
  return [0, ...steps.map((s) => (y += s))];
}

/** The count of a nertz pile is centred this share of its own width out from the corner of the card, both ways: most of it is off the card. */
const COUNT_OUT = 0.2;
/** How wide the count on a nertz pile of cards `w` wide is: larger on a larger card, never as wide as a small one. */
const countD = (w: number): number => Math.round(clamp(Math.min(13 + 0.27 * w, 0.9 * w), 15, 36));

/**
 * The count on a hand's nertz pile, whose top card lies at (`nx`, `ny`) as the hand is drawn: just out from the card's
 * bottom right corner, or its top right one (`up`: where the bottom one would be on the menu's button). Seen from across
 * the table that is the pile's outer corner, with nothing beside it (on the left only: otherwise the stock is); otherwise the first work pile
 * is, or the stock, and the count keeps short of it. (In two rows the pile stands at the foot of the window, with no room under
 * it: the count goes further out sideways instead, and on the right, to the pile's left corner: the pile is at the window's right edge.)
 */
function countOn(h: Pick<HandSpec, 'w' | 'wide' | 'rows' | 'flip' | 'left' | 'countUp'>, nx: number, ny: number): Pt & { d: number } {
  const d = countD(h.w);
  const out = h.rows ? 2 * COUNT_OUT * d : h.flip && h.left ? COUNT_OUT * d : Math.min(COUNT_OUT * d, h.wide - d / 2 - 2);
  return { x: h.rows && !h.left ? nx - out : nx + h.w + out, y: h.countUp ? ny - COUNT_OUT * d : ny + h.w * RATIO + COUNT_OUT * d, d };
}

/** The count as it is drawn (Table.tsx): kept inside the window and clear of what the screen keeps at its edges (`keep`), with a little room round it. */
export function countBox(c: Pt & { d: number }, W: number, H: number, keep: Insets = NO_INSETS): Rect {
  const r = c.d / 2 + 2;
  const x = clamp(c.x, keep.l + r, W - keep.r - r);
  const y = clamp(c.y, r, H - keep.b - r);
  return { x: x - r, y: y - r, w: 2 * r, h: 2 * r };
}

/** Where the piles of a hand start (before it is mirrored; `workXs`: each work pile, the first first), the row its nertz pile, stock and waste lie on, and how `wide` it all is. */
function pilesOf(h: Pick<HandSpec, 'x' | 'y' | 'w' | 'gap' | 'wide' | 'rows' | 'left'>) {
  if (h.rows) return { nertzX: h.rows.nertzX, rowY: h.rows.y, workXs: workRow(h, !!h.left).at.map((x) => h.x + x), stockX: h.rows.stockX, wasteX: h.rows.stockX + h.w + h.gap, wide: h.rows.box.w };
  const row = handRow(h, !!h.left);
  return { nertzX: h.x + row.nertz, rowY: h.y, workXs: row.work.map((x) => h.x + x), stockX: h.x + row.stock, wasteX: h.x + row.waste, wide: row.wide };
}

/** How far below the row the bottom card of the stock lies, and of the waste beside it, for cards `w` wide (a full one's top card is level with the row). */
const stockDrop = (w: number): number => STOCK_FULL_EDGES * 2 * LEAN * (w / CARD_W);

interface Open {
  work: boolean;
  nertz: boolean;
}

/**
 * A hand as it is drawn. While the round is dealt, the top `deck` cards of its stock are the deck still to be dealt
 * (`undealt`). While a draw is counted off, `held` are the cards of it off the stock so far, in the order dealt (glide.ts `dealt`).
 */
export type DrawnHand = PlayerState & { deck?: number; held?: readonly AnyCard[] };

function placeHand(p: DrawnHand, h: HandSpec, out: Placed[]): Seat {
  const s = h.w / CARD_W;
  const ch = h.w * RATIO;
  // Everything is worked out left to right; a hand seen from across the table is then mirrored within its own width.
  const { nertzX: nx, rowY: ny, workXs, stockX, wasteX, wide } = pilesOf(h); // (`ny`: the row the nertz pile and a full stock are level with)
  const span = wide + 2 * h.fan;
  const mx = (x: number, w = h.w): number => (h.flip ? 2 * h.x + span - x - w : x);
  const rect = (x: number, y: number): Rect => ({ x: mx(x), y, w: h.w, h: ch });
  const put = (card: AnyCard, x: number, y: number, z: number, pile: PileKind, up: boolean, at = 0) =>
    out.push({ card, x: mx(x), y, s, z: h.z + z, face: !up ? 'down' : isHidden(card) ? 'unseen' : 'up', pile, mine: h.mine, at, rot: 0 });

  // Nertz pile: lower cards peek out underneath so the pile shows its thickness.
  const lean = LEAN * s;
  // Someone else's pile is drawn small, and its count says how high it is: only its top two cards are drawn (the top,
  // and the one that comes up when it goes). The rest are not on the table at all, so there are fewer cards to draw.
  // While it is dealt they are, each to be seen on its way there, and lie out of sight under those two.
  p.nertz.forEach((c, i) => {
    const under = p.nertz.length - 1 - i;
    if (h.mine || h.dealt || under < 2) put(c, nx, ny + (h.mine ? under : Math.min(under, 1)) * lean, i, 'nertz', h.open.nertz && under === 0);
  });

  // Work piles fan downwards; the face-down cards at the bottom of the pile take a narrower strip each.
  const margin = h.gap * 0.4;
  const workHit: Rect[] = [];
  const workAt = p.work.map((_, i) => rect(workXs[i]!, h.y));
  const work = p.work.map(({ cards: pile, down }, i) => {
    const x = workXs[i]!;
    const room = h.rooms?.[i] ?? h.workRoom;
    const show = pile.map((_, j) => (j < down ? DOWN : UP));
    // A pile too long for the room below the row squeezes first, its face-up cards down to their whole ranks and its
    // face-down ones to an edge each; only what still does not fit then starts higher up, as far as the felt above it is free.
    const covered = show.slice(0, -1);
    const wanted = covered.reduce((a, c) => a + c.fan, 0) * h.workFan;
    const rise = clamp(covered.reduce((a, c) => a + c.least, 0) * h.minStrip - room, 0, h.workRise[i] ?? 0);
    const at = fanOut(show, h.workFan, h.minStrip, room + rise);
    if (i === h.peek) {
      // Looked at: every card shows its whole strip, the pile reaching up over whatever is above it (and above the
      // middle's cards) as far as the top of the window. Its drop area and its top card stay where they were.
      const up = clamp(wanted - room, 0, h.y - 8);
      const full = fanOut(show, h.workFan, h.minStrip, room + up);
      pile.forEach((c, j) => put(c, x, h.y - up + full[j]!, IN_HAND.peek + j, 'work', h.open.work && j >= down, i));
    } else pile.forEach((c, j) => put(c, x, h.y - rise + at[j]!, 40 + i * 20 + j, 'work', h.open.work && j >= down, i));
    const top = Math.max(h.y - rise - margin, h.felt ?? -Infinity); // (over the felt's edge a drop is the middle's)
    workHit.push({ x: mx(x - margin, h.w + 2 * margin), y: top, w: h.w + 2 * margin, h: h.y + ch + room + margin - top });
    return rect(x, h.y - rise + (at.at(-1) ?? 0));
  });

  // Every third card shows an edge (every twelfth in someone else's, which is drawn small: fewer cards to draw), and so
  // does the top one. A card's height in the stack depends only on how many cards lie under it, so taking cards off
  // the top never moves the ones that stay: the stack just gets lower. The top is always drawn, so each card of a
  // draw is on the table, on top, before it lifts off.
  //
  // A group in flight (this window deals its cards one at a time, face-down: `held`) is counted off the stock into the
  // hand, as with real cards: each card, as it is dealt, lifts off by itself onto a small face-down stack held just
  // above the stock, not quite square, so three separate cards are seen to be pulled. The complete group is held
  // there a beat (the last step), then lands on the waste, every card turning over as it goes, the last on top.
  const { held = [] } = p;
  //
  // While the round is dealt, the deck still to be dealt lies on the stock as more of it (`undealt`), and its cards are
  // dealt off it one by one. Those that show no edge lie in it unseen (`hid`), each seen once it is the top.
  // (Over a full stock the cards are level with its top, and lie under it: the top is the one that shows.)
  const top = p.stock.length - 1;
  const deck = p.stock.length - (p.deck ?? 0);
  const foot = ny + stockDrop(h.w); // where the bottom card of the stock lies, and of the waste
  const shows = h.mine ? STOCK_PER_EDGE : 4 * STOCK_PER_EDGE;
  /** Where card `j` from the bottom of either lies: higher by an edge for every so many under it. */
  const stacked = (j: number): number => Math.max(ny, foot - (j / STOCK_PER_EDGE) * lean * 2);
  p.stock.forEach((c, j) => {
    const y = stacked(j);
    const edge = j === top || (j % shows === 0 && y > ny);
    if (edge || j >= deck) put(c, stockX, y, 20 + j, 'stock', false);
    if (!edge && j >= deck) out.at(-1)!.hid = true;
  });

  const n = p.waste.length;
  // In the order dealt, each UNDER the one before, as cards counted off into a hand are: the first stays on top, and
  // turning the stack over is what leaves the last one showing. (Still cards of the stock, they come up at the level
  // they are held at: each under the ones already held. See level.ts.)
  held.forEach((c, k) => {
    const o = HELD_OFF[k % HELD_OFF.length]!;
    put(c, stockX + h.w * (HELD.x + o.x), ny - ch * (HELD.y - o.y), 20 + Math.max(p.stock.length, n) + IN_HAND.counting + (held.length - 1 - k), 'stock', false); // well above the stock and the waste
    out.at(-1)!.rot = (h.flip ? -1 : 1) * o.rot;
  });
  // The waste is one squared-up pile on the stock's own foot, and grows as the stock shrinks, showing the same edges.
  // Every three cards of it lie as one, and only the top one of them shows an edge: the others lie `flush` under it, or
  // their shadows would all fall in one place. (The few under the top are drawn too, so there is something there when it leaves.)
  p.waste.forEach((c, i) => {
    const nth = i % STOCK_PER_EDGE;
    if (i < n - WASTE_SHOWN && i % shows !== STOCK_PER_EDGE - 1) return;
    put(c, wasteX, stacked(i - nth), 20 + i, 'waste', true);
    if (nth < STOCK_PER_EDGE - 1 && i < n - 1) out.at(-1)!.flush = p.waste[i + 1]!.id;
  });

  return {
    seat: p.seat,
    s,
    nertz: rect(nx, ny),
    work,
    workAt,
    workHit,
    stock: rect(stockX, ny),
    stockPad: rect(stockX, foot),
    waste: rect(wasteX, foot),
    box: h.rows ? h.rows.box : { x: h.x, y: h.y, w: span, h: ch + h.workRoom },
    flip: !!h.flip,
    left: !!h.left,
    turn: 0,
    nertzCount: p.nertz.length,
    count: countOn(h, mx(nx), ny),
  };
}

/**
 * Turns a hand laid out at (0, 0) a quarter turn about its middle so it runs down the side of the window, and puts the
 * top-left corner of what it then covers at (ox, oy). 90: clockwise, its owner's left at the top and their side of
 * the hand at the left edge (a neighbour on your left); -90: the other way (on your right).
 */
function turnHand(seat: Seat, cards: Placed[], turn: 90 | -90, ox: number, oy: number): Seat {
  const { w: span, h: deep } = seat.box;
  // Clockwise: (x, y) -> (-y, x), so the box goes to x in [-deep, 0], y in [0, span]. Anticlockwise: (x, y) -> (y, -x).
  const at = (x: number, y: number): Pt => (turn === 90 ? { x: ox + deep - y, y: oy + x } : { x: ox + y, y: oy + span - x });
  const card = (r: CardRect): CardRect => {
    const c = at(r.x + r.w / 2, r.y + r.h / 2);
    return { x: c.x - r.w / 2, y: c.y - r.h / 2, w: r.w, h: r.h, rot: turn };
  };
  const area = (r: Rect): Rect => {
    const c = at(r.x + r.w / 2, r.y + r.h / 2);
    return { x: c.x - r.h / 2, y: c.y - r.w / 2, w: r.h, h: r.w };
  };
  for (const c of cards) {
    const w = c.s * CARD_W;
    const r = card({ x: c.x, y: c.y, w, h: w * RATIO });
    [c.x, c.y, c.rot] = [r.x, r.y, c.rot + turn];
  }
  return {
    ...seat,
    nertz: card(seat.nertz),
    work: seat.work.map(card),
    workAt: seat.workAt.map(card),
    workHit: seat.workHit.map(area),
    stock: card(seat.stock),
    stockPad: card(seat.stockPad),
    waste: card(seat.waste),
    box: { x: ox, y: oy, w: deep, h: span },
    turn,
    count: { ...seat.count, ...at(seat.count.x, seat.count.y) },
  };
}

/** Your own card is this share of the window's height wide (if the width allows), and never wider than OWN_MAX. */
const OWN_K = 0.108;
const OWN_MAX = 150;
/** The widest an opponent's card is drawn, on however large a screen. */
const OPP_MAX = 96;
/** The narrowest an opponent's card is drawn in a row or column of hands (a phone, or more than six at the table). */
const OPP_LEAST = 11;
/** The widest a card in the middle is drawn, in widths of your own. */
const CENTRE_MAX = 1.2;
/** Width of a hand in card widths, for the gaps used below. */
const OWN = { gap: 0.2, wide: 0.5, fan: 0.3 };
const OWN_UNITS = handRow({ w: 1, ...OWN }, false).wide + 2 * OWN.fan;
const OPP_UNITS = handRow({ w: 1, ...OPP }, false).wide;
/**
 * The tray runs off the right edge of the table beside your hand, half of it
 * beyond the edge. A pile in it shows TRAY_SHOW of its width (the Ace's back
 * and then some), inside the tray's padding (its rail, then TRAY_GAP).
 */
const TRAY_SHOW = 0.62;
/** The tray's rail is at most TRAY_RAIL px wide (less on a small pile), and the piles lie TRAY_GAP px of felt in from it. */
const TRAY_RAIL = 6;
const TRAY_GAP = 6;
/** Piles are not squared up: each sits a little further in or out than the one before. */
const TRAY_JOG = [0, 0.08, 0.03];
/** Slid out, each pile lies where this says (by pile, repeating): how far across the room it has, how far up from its place down the tray (of a card's height), and its tilt in degrees. */
const TRAY_SCATTER = [
  { across: 0, up: 0, rot: -3 },
  { across: 0.8, up: 0.1, rot: 2.5 },
  { across: 0.25, up: 0.04, rot: -1.5 },
  { across: 1, up: 0.14, rot: 3.5 },
  { across: 0.5, up: 0.02, rot: -3.5 },
  { across: 0.1, up: 0.12, rot: 1 },
  { across: 0.65, up: 0.07, rot: -2 },
];
/** Slid out (for a finished pile in hand, or to be looked at), the tray comes `in` card widths further in and rises `up` of a card's height. */
const TRAY_OUT = { in: 2, up: 1 };
/** This much of the top of the window at each side is kept clear of hands: the chat's buttons stand on the left, the grace countdown on the right. */
const CORNER = 190;
/** Clear cloth kept between the felt and every hand. */
const CLEAR = 14;
/** The felt is never drawn less than twice this high (its `u`). */
const FELT_LEAST = 40;
/**
 * The felt has a walnut rim round it, like a card table's, in the cloth kept clear round it: `full` wide on a felt
 * drawn `from` px wide or more, half that on a smaller one, where there is less of that room (a phone's, upright or on
 * its side, is ~6px from the window's edge). By the felt's own width, whatever the window: players seated at its
 * sides can leave a wide window a smaller felt than a narrow one.
 */
const RIM = { full: 8, from: 670 } as const;
/**
 * A phone held upright. Narrower than TALL.below and clearly taller than wide, the table is laid out its own way:
 * - a bar `bar` high across the top is kept for the buttons (chat, sound, settings);
 * - everyone else sits in rows under it, up to `cols` hands to a row, as large as the room allows;
 * - the felt runs the width of the screen;
 * - your own hand is in two rows: the four work piles (`gap` apart, with `room` of a card's height to fan into) and
 *   beside them the tray (`tray` of a card's width is kept for it), and under them the nertz pile at the left and
 *   the stock and waste at the right, where a thumb is. The hand may take `share` of the screen's height.
 */
const TALL = { below: 640, ratio: 1.2, bar: 50, edge: 10, cols: 3, gap: 0.14, tray: 0.56, room: 0.8, between: 0.12, share: 0.42, oppShare: 0.62 } as const;
export const isTall = (W: number, H: number): boolean => W < TALL.below && H >= W * TALL.ratio;

/**
 * A phone on its side: wide, and too low for a row of hands above the felt. Everyone else sits in two columns, one at
 * each side of the felt (small upright hands, clockwise from the bottom of the left column), so the felt has the whole
 * height above your own hand. Each column is kept at least `col` wide (a hand whose cards are about 14 px), the left
 * one starts `top` down (under the chat button) and ends `knobs` above the bottom (over the sound and settings buttons);
 * the right one starts `top` down too while the eye of those watching is over it (`Corners.eye`).
 */
export const LOW = { below: 500, col: 118, top: 50, knobs: 52 } as const;
const isLow = (W: number, H: number): boolean => !isTall(W, H) && H < LOW.below;

/**
 * How many of the others sit at your left, across from you and at your right. In that order they go round the felt,
 * clockwise from your left: up the left side, across the top from left to right, down the right side.
 * - A phone held upright has them all above the felt (in rows).
 * - A phone on its side is too low for anyone above the felt: half of them in a column at each side.
 * - Any other window: up to five sit each where their chair stands round the table (`seatDir`), which is one at each
 *   side from three on and the rest across the top. More sit in a U, a column at each side and a row across the top
 *   between them: a third of them at each side, as near as it comes (of six 2, 2 and 2; of seven 2, 3 and 2; of eight
 *   3, 2 and 3; of nine 3, 3 and 3), so that no column holds more than three and no row more than three. (A U has
 *   two or more at a side. One at a side is laid out as at a table of six, turned, with the row spread by its chairs.)
 */
export function seating(others: number, W: number, H: number): { left: number; top: number; right: number } {
  const shape = shapeOf(W, H);
  if (shape === 'tall') return { left: 0, top: others, right: 0 };
  if (shape === 'low') return { left: Math.ceil(others / 2), top: 0, right: Math.floor(others / 2) };
  const side = others > 5 ? Math.round(others / 3) : others > 2 ? 1 : 0;
  return { left: side, top: others - 2 * side, right: side };
}
/**
 * The columns of a U start `top` down, under the chat's buttons and the grace countdown (the row across the top is
 * between them, not over them), and end above your hand. A hand in one is no wider than `share` of the window: the
 * felt has the middle of it.
 */
const U = { top: 60, share: 0.17 } as const;
/**
 * Whoever watches without a seat has no hand of their own along the bottom edge: the line that says they are watching
 * stands there instead (App.tsx, `.spectating` in base.css: one line 40 high, in the middle, 12 above the bottom). `h` is
 * kept for it over those 12 (the line, and 10 clear above it), and the table is laid out over that: the hand they watch
 * from behind, the felt, the right-hand column of a crowded table. (The left-hand column comes down beside the line as
 * it does beside a hand, as far as the menu's button: LOW.)
 */
export const WATCH = { h: 50 } as const;

/** What the screen keeps for itself at its edges (a notch at the side of a phone on its side, the bar at the bottom, a camera's cutout at the top of an installed app upright): nothing is put there. */
export interface Insets {
  t: number;
  l: number;
  r: number;
  b: number;
}
const NO_INSETS: Insets = { t: 0, l: 0, r: 0, b: 0 };
/** How high the bar across the top of an upright phone is: lower by as much as its buttons are, under a camera's cutout (`--keep-t`: chat.css, settings.css). */
const barOf = (keep: Insets): number => TALL.bar + Math.max(0, keep.t - 7);

/**
 * Upright, the widest your own cards may be and leave "I'm stuck" `STUCK_LEAST` wide between the count on your nertz
 * pile and your stock (fittings.ts `pillsAt`): the width less its two edges, the 10 kept before the stock and the 4
 * after the count, over the nertz pile, the stock and the waste, the gap between those two, and how far the count
 * reaches past the pile (0.9 of its own width, which is 13 and 0.27 of a card's, rounded: `countD`). Only a window
 * narrower than most phones (a folding phone's cover screen, an old 320) has it smaller than the rest of the hand does.
 */
const STUCK_LEAST = 84;
const ownBeside = (W: number): number => (W - 2 * TALL.edge - 14 - 0.9 * 13.5 - STUCK_LEAST) / (3 + TALL.gap + 0.9 * 0.27);

/** How wide your own cards are in a window (`tall`: laid out for a phone held upright), as far as the window alone decides it. */
const ownWidth = (W: number, H: number, tall: boolean): number =>
  tall
    ? clamp(Math.min((W - 2 * TALL.edge) / (workRow({ w: 1, gap: TALL.gap }, false).wide + TALL.tray), (H * TALL.share) / (RATIO * (2 + TALL.room + TALL.between)), ownBeside(W)), 30, OWN_MAX)
    : clamp(Math.min((W - 2 * 16) / (OWN_UNITS + 0.4), H * OWN_K), 34, OWN_MAX);

// ---------------------------------------------------------------- what stands round the cards
//
// The buttons in the corners, the round's clock, your own name, "I'm stuck" and the vote beside it are drawn and
// placed by the page (the stylesheet, and fittings.ts for the few places it cannot say), and measured there: nothing
// here says how large any of them is. Your cards are laid out round them as they were measured (`roomRound`).

/**
 * What stands round the cards, as it is on the page: the rectangle of each piece, measured (fittings.ts). Null: not
 * there. The chat's row of buttons; the eye of those watching where it stands on its own (top right, a phone on its
 * side); the menu's button; feedback's own; the round's clock; your own line; "I'm stuck"; the vote; Skip; the grace
 * countdown.
 */
export interface Fittings {
  chat: Rect | null;
  eye: Rect | null;
  knobs: Rect | null;
  feedback: Rect | null;
  clock: Rect | null;
  name: Rect | null;
  stuck: Rect | null;
  vote: Rect | null;
  skip: Rect | null;
  countdown: Rect | null;
}
export const NO_FITTINGS: Fittings = { chat: null, eye: null, knobs: null, feedback: null, clock: null, name: null, stuck: null, vote: null, skip: null, countdown: null };

export type Shape = 'tall' | 'low' | 'wide';
/** Which way a window is laid out: a phone held upright (TALL), one on its side (LOW), or the usual. */
export const shapeOf = (W: number, H: number): Shape => (isTall(W, H) ? 'tall' : isLow(W, H) ? 'low' : 'wide');

/** `a` and `b` are within `m` of each other. */
export const meets = (a: Rect, b: Rect, m = 0): boolean => a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;

/**
 * What your own hand (`h`) gives way to, of what stands round it (`fit`). How far below the row each work pile may
 * fan: down to the first thing under it, and no further (undefined: as far as any hand's). And whether the count on
 * your nertz pile stands at its top right corner: where its place under the pile's corner is the menu's button, or the
 * clock or Skip beside that.
 */
function roomRound(W: number, H: number, keep: Insets, fit: Fittings, h: HandSpec): { rooms: number[] | undefined; countUp: boolean } {
  const { nertzX, rowY, workXs } = pilesOf(h);
  const corner = [fit.knobs, fit.clock, fit.skip].filter((r) => r !== null);
  const hung = countBox(countOn(h, nertzX, rowY), W, H, { ...keep, b: 0 }); // (`H` already stops short of the bottom the screen keeps)
  const countUp = !h.rows && corner.some((r) => meets(hung, r));
  if (h.rows) return { rooms: undefined, countUp };
  const base = rowY + h.w * RATIO; // the bottom of the row
  const things = [...corner, fit.name, fit.stuck, fit.vote].filter((r) => r !== null && r.y + r.h > base) as Rect[];
  /** The top of the first thing under the cards between `x0` and `x1` (4 clear of it). */
  const floor = (x0: number, x1: number): number => Math.min(H - 8, ...things.filter((r) => r.x < x1 + 4 && r.x + r.w > x0 - 4).map((r) => r.y - 4));
  const rooms = workXs.map((x) => Math.max(0, floor(x, x + h.w) - base));
  return { rooms, countUp };
}

/** An opponent's card is this share of the window's height wide, by how many opponents there are. */
const OPP_SIZE = [0, 0.062, 0.056, 0.046, 0.04, 0.035];

/** What `computeLayout` goes by beyond the window and the game. Each left out is as a round in play has it, with nothing round the cards. */
export interface LayoutOptions {
  stage?: Stage;
  /** Your work pile that is being looked at (`HandSpec.peek`). */
  peek?: number | null;
  keep?: Insets;
  /** The seats of everyone who sits at the table, in the round or not. */
  sitting?: readonly number[];
  fit?: Fittings;
  /** The round's hands that are at the table, as they are drawn: all of them, if not said. */
  hands?: DrawnHand[];
  tray?: Tray;
  /** The seats with their nertz pile on the left (`HandSpec.left`); the others have it on the right. */
  onLeft?: readonly number[];
  /** The cards are being dealt, one after another, and every one is seen to be: every card of everyone's nertz pile is there. */
  dealt?: boolean;
  /** How large the tray's piles come out at the round's end, of a card of the felt: a sorted pile's (`Plan.scale`) where the piles are gathered on the felt, so they keep their size into the wash. */
  outScale?: number;
}

/**
 * Where everything is. The felt in the middle is the same for everybody
 * (shared/table.ts); the seating round it is yours: your own hand large along
 * the bottom edge, everyone else in seat order clockwise from your left as a
 * compact hand, along the top edge for the seats across from you and at the
 * left and right edges for your neighbours. The felt is as large as fits
 * between all the hands.
 */
export function computeLayout(W: number, fullH: number, game: GameState, you: number, { stage = 'live', peek = null, keep = NO_INSETS, sitting = [], fit = NO_FITTINGS, hands = game.players, tray: trayIs = trayOf(stage, false), onLeft = [], dealt = false, outScale = 1 }: LayoutOptions = {}): Layout {
  const H = fullH - keep.b; // the strip at the bottom that the screen keeps is simply not used
  const cards: Placed[] = [];
  const n = game.players.length; // (the felt and its cards are sized for those in the round)
  // The round's hands that are at the table (`hands`: all of them, but on the score sheet, see stage.ts `handsAt`) each
  // have a place round it. While the round is played, whoever sits at the table without one of them (`sitting`: they
  // came in the middle of the round, or were away at the deal) has a place all the same, in seat order with the rest: a
  // hand with no cards in it. Once it is over nobody does: whoever is not of the round (the queue sits down as it ends,
  // anyone may at the score sheet) has a place once the next deal puts them in it. (A newcomer who is you watches until
  // then, as anyone does who has no place.)
  const empty = stage === 'live' ? sitting.filter((seat) => !hands.some((p) => p.seat === seat)) : [];
  const ring: DrawnHand[] = empty.length
    ? [...hands, ...empty.map((seat): PlayerState => ({ seat, nertz: [], work: Array.from({ length: WORK_PILES }, () => ({ cards: [], down: 0 })), stock: [], waste: [], draw: null, stuck: false, holding: null }))].sort((a, b) => a.seat - b.seat)
    : hands;
  const mine = ring.find((p) => p.seat === you);
  const open: Open = { work: game.status.at !== 'dealing', nertz: hasOpened(game) };
  // Someone who has no seat at the table at all watches from the first player's chair.
  const view = Math.max(0, ring.indexOf(mine!));
  // Opponents in seat order starting after you: clockwise round the table, from your left.
  const others = mine ? [...ring.slice(view + 1), ...ring.slice(0, view)] : ring;
  const shape = shapeOf(W, H);
  const tall = shape === 'tall';
  const low = shape === 'low';
  const edge = tall ? TALL.edge : 16;

  // Your hand: bottom, as large as the window allows. (Upright: in two rows, see TALL.)
  const ow = mine ? ownWidth(W, H, tall) : 0;
  const oh = ow * RATIO;
  /** Upright: the second row, where the nertz pile, the stock and the waste lie. */
  const rowY = H - Math.max(10, stockDrop(ow) + 2) - oh; // (the foot of the stock, which lies below the row, in the window too)
  // Room below the row for work piles to fan into is kept short: a long pile squeezes, or rises into the cloth above.
  // (Watching without a seat: where the table ends, above the line that says so.)
  const ownTop = !mine ? H - 12 - WATCH.h : tall ? rowY - oh * (TALL.between + TALL.room + 1) : H - 12 - oh * 1.85;
  const handX = tall ? edge : (W - OWN_UNITS * ow) / 2;

  // Everyone else, by the side of the felt they sit at (`seating`) and the direction their seat lies in as seen from
  // yours: (0, 1) is straight down, towards you. (Whoever watches without a seat does so from behind the first player,
  // whose hand is then at the bottom; on a phone it is in the rows or the columns with the rest.)
  const behind = mine || tall || low ? 0 : Math.min(1, others.length);
  const size = cardSize(n);
  const hw = feltHw(n);
  // In rows, the felt runs the width of the screen, and how high that makes it is known before anything else is placed.
  const feltRoom = W - 2 * (tall ? 6 : edge);
  // On its side: the felt is sized first (it has the height above your hand, and the width the two columns leave),
  // then the hands of the others, as large as their columns and the number in each allow.
  const sideL = Math.max(8, keep.l);
  const sideR = Math.max(8, keep.r);
  const col = { u: 0, w: 0, topL: LOW.top, botL: H - LOW.knobs, topR: fit.eye ? LOW.top : 6, botR: ownTop - 6 };
  /**
   * Where the tray begins, when the middle's cards are `fh` high: beside your hand; watching, as high as its piles need.
   * (On a phone on its side, a pile and a little of the next: the right-hand column of hands stops above the tray, and
   * a cascade as tall would leave its hands lying over each other where the left-hand column's do not, SMI-588.)
   */
  const trayTopAt = (fh: number) => (mine ? ownTop : H - 12 - (low ? Math.max(fh * 1.4, fh + 2 * (TRAY_RAIL + TRAY_GAP)) : fh * 2.6));
  // Where a column that stops above your hand ends: above the count on your nertz pile too, which may stand at the
  // pile's top corner.
  const ends = Math.min(H - LOW.knobs, col.botR - (mine ? (0.5 + COUNT_OUT) * countD(ow) + 2 : 0));
  /** How wide the cards of `k` hands sharing `room` of a column's height may be. */
  const each = (room: number, k: number) => (k ? (room / k - TAG_H - 6) / (RATIO * 1.85) : Infinity);
  /** How wide the others' cards are, seated round the felt as `r` has them (in a window that is no phone's). */
  const around = (r: { left: number; top: number; right: number }): number => {
    const cols = r.left > 1;
    const sides = !cols && r.left > 0;
    return clamp(
      Math.min(
        H * OPP_SIZE[Math.min(5, others.length)]!,
        mine ? ow * 0.62 : OPP_MAX,
        (W - 2 * CORNER - (r.top - 1) * 18) / (Math.max(1, r.top) * OPP_UNITS), // the top row fits between the corners
        sides ? (W * 0.16 - edge) / (1.85 * RATIO) : OPP_MAX, // two side hands, turned, leave most of the width to the felt
        sides ? (H * 0.62) / OPP_UNITS : OPP_MAX, // and run down no more than most of its height
        // A U: a column's hands are no wider than its share of the window, the row fits between the two columns, and
        // each column holds its hands above your own.
        cols ? Math.min(W * U.share, (W - sideL - sideR - (r.top + 1) * 18) / (r.top + 2)) / OPP_UNITS : OPP_MAX,
        cols ? Math.min(each(ends - U.top, r.left), each(ends - U.top, r.right)) : OPP_MAX,
      ),
      cols ? OPP_LEAST : 16,
      OPP_MAX,
    );
  };
  // Rows: the others under the buttons at the top, the felt the full width of the window under them, and as few hands
  // to a row as leaves the cards largest in the height that leaves (one to a row is twice the size of two, while the
  // rows fit). A phone held upright always seats them so. Any other window with a hand of your own does where that
  // leaves their cards larger than round the felt (`seating`): an upright tablet, whose felt is held by its width.
  const bar = tall ? barOf(keep) : U.top;
  /** Does a row of `cols` hands fit across the window at the smallest cards? (More to a row than that: fewer.) */
  const holds = (cols: number) => cols === 1 || W - (cols - 1) * 14 >= cols * OPP_UNITS * OPP_LEAST;
  const grid = { cols: 1, w: -Infinity, most: Infinity }; // (however small the cards come out, the most to a row that leaves them largest)
  if (tall || (shape === 'wide' && mine)) {
    const above = ownTop - CLEAR - 4 - Math.min(feltRoom / hw, (ow * CENTRE_MAX * 2) / size.w || Infinity) - CLEAR - bar;
    for (let cols = Math.min(tall ? TALL.cols : Infinity, Math.max(1, others.length)); cols >= 1; cols--) {
      if (!holds(cols)) continue;
      const rows = Math.ceil(others.length / cols);
      const w = Math.min((W - 2 * edge - (cols - 1) * 14) / (cols * OPP_UNITS), (above / rows - TAG_H - 10) / (RATIO * 1.85), mine ? ow * TALL.oppShare : OPP_MAX);
      if (w > grid.w + 0.5) Object.assign(grid, { cols, w });
    }
    if (tall) {
      // The felt keeps its least height and its clearance above and below: where the rows of hands would leave it less,
      // their cards are smaller (down to half OPP_LEAST: in a window lower still, the felt gives way too), never the felt
      // nor your own hand.
      const rows = Math.max(1, Math.ceil(others.length / grid.cols));
      const high = ownTop - CLEAR - 4 - 2 * FELT_LEAST - CLEAR - bar - TAG_H - (rows - 1) * (TAG_H + 10); // (for the rows' cards)
      grid.most = Math.max(OPP_LEAST / 2, high / (rows * RATIO * 1.85));
    }
  }
  const seated = seating(others.length - behind, W, H);
  const inRows = tall || (shape === 'wide' && grid.w > around(seated) + 0.5);
  const round = inRows ? { left: 0, top: others.length, right: 0 } : seated;
  // More than one at a side: they stand upright in a column, and those across the top are spread evenly between the
  // two columns. Otherwise each is where their chair stands, and the one at a side lies turned to face the felt.
  const cols = low || round.left > 1;
  const seats = others.map((p, i) => {
    const dir = seatDir((ring.indexOf(p) - view + ring.length) % ring.length, ring.length);
    const nth = i - behind; // which of those round the three sides, clockwise
    const where = nth < 0 ? ('bottom' as const) : nth < round.left ? ('left' as const) : nth < round.left + round.top ? ('top' as const) : ('right' as const);
    // (How far across the top one of the row is, in the row's own measure: -1 is its left end and 1 its right.)
    const x = where !== 'top' ? 0 : cols ? (2 * (nth - round.left) + 1) / round.top - 1 : dir.x;
    return { p, dir, nth, where, x };
  });
  if (low) {
    const most = W - sideL - sideR - 2 * (LOW.col + CLEAR);
    col.u = Math.max(40, Math.min(most / (2 * hw), (ownTop - CLEAR - 4 - 6) / 2, (mine ? ow * CENTRE_MAX : 90) / size.w));
    col.botR = Math.min(col.botR, trayTopAt(size.w * col.u * RATIO) - 6); // (the right one stops above the tray)
    const wide = (W - 2 * hw * col.u) / 2 - CLEAR - Math.max(sideL, sideR);
    const width = (botL: number) => Math.min(wide / OPP_UNITS, each(botL - col.topL, round.left), each(col.botR - col.topR, round.right), mine ? ow * 0.62 : OPP_MAX);
    // The left column runs down to the menu's button only beside your hand, clear of it (a phone's hand is narrow and
    // leaves it the room); otherwise it stops above your hand, as the right one does. Whichever has its hands larger as
    // they are drawn, which is never smaller than OPP_LEAST: where neither has the room for hands that small, the longer
    // column, whose hands then lie over each other the less.
    const byHand = handX - CLEAR - sideL; // the width beside your hand
    const drawn = (w: number) => clamp(w, OPP_LEAST, OPP_MAX);
    const beside = drawn(Math.min(width(H - LOW.knobs), byHand / OPP_UNITS));
    const above = drawn(width(ends));
    if (beside >= above && beside <= byHand / OPP_UNITS) col.w = beside;
    else Object.assign(col, { w: above, botL: ends });
  } else if (cols) Object.assign(col, { topL: U.top, topR: U.top, botL: ends, botR: ends }); // a U: both stop above your hand
  const tops = seats.filter((s) => s.where === 'top');
  const sides = !cols && round.left > 0; // a hand at each side, turned
  const mw = inRows ? Math.min(clamp(grid.w, OPP_LEAST, OPP_MAX), grid.most) : low ? col.w /* (as drawn already: see `beside` and `above`) */ : around(round);
  const mh = mw * RATIO;
  const handW = OPP_UNITS * mw;
  const handH = mh * 1.85;
  const topY = (inRows ? bar : 10) + TAG_H;
  const rowStep = handH + TAG_H + 10; // upright: from one row of hands to the next
  const rows = inRows ? Math.ceil(seats.length / grid.cols) : 1;
  // The band of the window the felt may use: under the top row, above your hand.
  const bandTop = inRows ? topY + (rows - 1) * rowStep + handH + CLEAR : low ? 6 : tops.length ? topY + handH + CLEAR : 30;
  const bandBottom = (!mine && seats.some((s) => s.where === 'bottom') ? ownTop - handH - TAG_H : ownTop) - CLEAR - 4;
  const cy = (bandTop + bandBottom) / 2;
  // The top row is spread out when there is room (three across the top sit shoulder to shoulder), and stays out of the corners.
  const xs = tops.map((s) => s.x).sort((a, b) => a - b);
  const closest = Math.min(Infinity, ...xs.slice(1).map((x, i) => x - xs[i]!));
  const widest = Math.max(0.001, ...xs.map(Math.abs));
  // (In a U the row has what is between the two columns, and the corners, from end to end.)
  const between = W / 2 - Math.max(CORNER, Math.max(sideL, sideR) + handW + 18);
  const spread = Math.max(Number.isFinite(closest) ? (handW + 18) / closest : 0, cols ? between : Math.min(W * 0.3, (W / 2 - CORNER - handW / 2) / widest));

  // The felt: centred in the band, as large as fits in it and between the hands at the sides, but no larger than
  // makes its cards the size of your own.
  const room = inRows ? feltRoom : W - 2 * (cols ? Math.max(sideL, sideR) + handW + CLEAR : sides ? edge + handH + CLEAR : edge);
  const band = bandBottom - bandTop;
  const fits = (across: number, high: number) => Math.max(FELT_LEAST, Math.min(across / (2 * hw), high / 2, (mine ? ow * CENTRE_MAX : 90) / size.w));
  // A hand at each side keeps its name line off the felt (SMI-552), where that costs the felt least: beside it (the
  // felt keeps clear of the line's width), or above it (the felt keeps a line's height clear over it, and the hand
  // comes up beside its top).
  const nameBeside = fits(W - 2 * (edge + Math.max(handH + CLEAR, TAG_SIDE_W + RIM.full + 4)), band);
  const nameOver = fits(room, band - 2 * (TAG_H + RIM.full + 1));
  const over = sides && nameOver > nameBeside;
  const u = low ? col.u : sides ? Math.max(nameBeside, nameOver) : fits(room, band);
  const felt: Felt = { cx: W / 2, cy, u };
  const fw = size.w * u;
  const fh = fw * RATIO;
  const fs = fw / CARD_W;
  const middle: Rect = { x: felt.cx - hw * u, y: cy - u, w: 2 * hw * u, h: 2 * u };
  const rim = middle.w >= RIM.from ? RIM.full : RIM.full / 2;
  const slots = game.slots.map((pile): SlotRect | null => {
    if (!pile) return null;
    const c = toScreen(felt, pile.at);
    return { x: c.x - fw / 2, y: c.y - fh / 2, w: fw, h: fh, rot: pile.at.r };
  });

  // The tray lies beside your hand, off the right edge: piles cascade down it, face-down, a strip of each showing
  // while there is room for that. (A window too narrow for it: the tray gives way, not your hand.)
  // Its piles are drawn a little larger than in the middle when the middle's cards are small: they lie next to your own.
  // (Watching, with no hand: at the foot of the right edge all the same, and the hands at the right stop above it.)
  const tw = Math.max(fw, ow * 0.6);
  const th = tw * RATIO;
  const rail = Math.min(TRAY_RAIL, tw * 0.07);
  const pad = rail + TRAY_GAP;
  const gapT = ow * TALL.gap;
  const trayIn = tall ? clamp(W - (handX + workRow({ w: ow, gap: gapT }, false).wide) - 8, tw * 0.3, tw * TRAY_SHOW + pad) : clamp(W - (handX + OWN_UNITS * ow) - 18, tw * 0.3, tw * TRAY_SHOW + pad);
  const trayTop = trayTopAt(fh);
  // (Upright: beside the work piles, and no lower: the stock and the waste are under it. Otherwise down to the
  // bottom, or to the way to feedback where that stands under it.)
  const tray: Rect = { x: W - trayIn, y: trayTop, w: 2 * trayIn, h: (tall && mine ? rowY - 8 : fit.feedback ? fit.feedback.y - 8 : H - 10) - trayTop };
  // Slid out (`Tray`) the tray comes out over your hand and up a card, and the piles already in it spread over the
  // room it gains; then it slides back.
  const outIn = Math.min(trayIn + tw * TRAY_OUT.in, W * 0.45);
  const outTop = Math.max(4, tray.y - th * TRAY_OUT.up);
  const trayOpen: Rect = { x: W - outIn, y: outTop, w: outIn + trayIn, h: tray.y + tray.h - outTop };
  // Dropping a finished pile is not a precision job: anywhere from a little short of the slid-out tray to past the edge of
  // the screen. (Upright, not below it: the stock and the waste are there.)
  const trayHit: Rect = { x: trayOpen.x - fw * 0.4, y: trayOpen.y - fh * 0.3, w: fw * 0.4 + trayOpen.w + W, h: trayOpen.h + fh * 0.3 + (tall && mine ? 0 : H) };
  const slid = trayIs !== 'rest';
  const trayNow = slid ? trayOpen : tray;
  const trays = game.tray.length;
  // Slid out, the piles lie scattered across the room instead, tilted. Every corner of a tilted pile stays `pad` in
  // from the rail (top, left and foot) and from the window's right edge, so all of each shows: where room is short the
  // scatter closes up, not the padding. (`tilt`: how far a pile's corners reach past its square box, turned `rot`.)
  const tilt = (rot: number) => {
    const a = (Math.abs(rot) * Math.PI) / 180;
    return { x: (tw * Math.cos(a) + th * Math.sin(a) - tw) / 2, y: (tw * Math.sin(a) + th * Math.cos(a) - th) / 2 };
  };
  const reach = slid ? Math.max(0, ...game.tray.map((_, k) => tilt(TRAY_SCATTER[k % TRAY_SCATTER.length]!.rot).y)) : 0;
  const trayTopY = trayNow.y + pad + reach;
  const trayStep = trays > 1 ? Math.max(0, Math.min(th * (slid ? 0.6 : 0.36), (trayNow.h - 2 * (pad + reach) - th) / (trays - 1))) : 0;
  // End of round: the tray piles walk out to a row across the middle of the table.
  const outStep = trays > 1 ? Math.min(fw * 1.15, (middle.w * 0.8 - fw) / (trays - 1)) : 0;
  const out = game.tray.map((_, k): Rect => ({ x: W / 2 - (outStep * (trays - 1) + fw) / 2 + k * outStep, y: middle.y + (middle.h - fh) / 2, w: fw, h: fh }));

  const span = OPP_UNITS * mw; // a side hand, turned, runs this far down the window
  const opponents = seats.map(({ p, nth, where, x }, i) => {
    const spec: HandSpec = {
      x: 0,
      y: 0,
      w: mw,
      gap: mw * OPP.gap,
      wide: mw * OPP.wide,
      fan: 0,
      workFan: mh * 0.4,
      workRoom: mh * 0.85,
      workRise: [],
      minStrip: 0,
      z: LAYERS.hands + i * 200,
      mine: false,
      // Across the table a hand is seen from the other side: its owner's left is your right.
      flip: where === 'top',
      left: onLeft.includes(p.seat),
      open,
      dealt,
    };
    if (sides && (where === 'left' || where === 'right')) {
      // A neighbour sits beside the felt, their hand turned to face it, level with its middle (SMI-552); or, with their
      // name over the felt, no lower than keeps the name above its rim. Clear of the chat button above and your hand
      // below (and on the right, of the tray).
      const y = clamp(over ? Math.min(cy - span / 2, middle.y - RIM.full - 1) : cy - span / 2, Math.max(bandTop, 48) + TAG_H, (where === 'right' ? Math.min(ownTop, tray.y) : ownTop) - 8 - span);
      const local: Placed[] = [];
      const seat = placeHand(p, spec, local);
      const turned = turnHand(seat, local, where === 'left' ? 90 : -90, where === 'left' ? edge : W - edge - handH, y);
      cards.push(...local);
      return turned;
    }
    if (where === 'left' || where === 'right') {
      // Clockwise from your left: up the left column, then down the right one. Each has an equal share of its column.
      const left = where === 'left';
      const count = left ? round.left : round.right;
      const k = left ? round.left - 1 - nth : nth - round.left - round.top; // from the top
      const [top, bottom] = left ? [col.topL, col.botL] : [col.topR, Math.min(col.botR, tray.y - 6)]; // (the right one above the tray too)
      // (More of them than the column holds at the smallest cards: they lie over each other a little, and stay in it.)
      const share = (bottom - top) / count;
      const tight = share < TAG_H + handH && count > 1;
      const y = tight ? top + TAG_H + (k * (bottom - top - TAG_H - handH)) / (count - 1) : top + k * share + TAG_H + Math.max(0, (share - TAG_H - handH) / 2);
      // (On the right the hand is mirrored: either way the stock is nearest the felt.)
      return placeHand(p, { ...spec, flip: !left, x: left ? sideL : W - sideR - handW, y }, cards);
    }
    if (inRows) {
      // In seat order, left to right and row by row: whoever is on your left comes first. A short last row is centred.
      // Where the felt has made the cards smaller than the row has room for, or the row has a hand fewer than it would
      // because the window can't hold another at the smallest cards, each hand is spread out to the middle of its share
      // of the row, and its name line has all of that share, so the name still reads.
      const row = Math.floor(i / grid.cols);
      const inRow = Math.min(grid.cols, seats.length - row * grid.cols);
      const fewer = tall && grid.cols < Math.min(TALL.cols, seats.length) && !holds(grid.cols + 1);
      const share = mw < clamp(grid.w, OPP_LEAST, OPP_MAX) || fewer ? Math.max(handW, (W - 2 * edge - (grid.cols - 1) * 14) / grid.cols) : handW;
      const x = W / 2 - (inRow * share + (inRow - 1) * 14) / 2 + (i - row * grid.cols) * (share + 14);
      const y = topY + row * rowStep;
      const seat = placeHand(p, { ...spec, x: x + (share - handW) / 2, y }, cards);
      return share > handW ? { ...seat, tag: { x, y: y - TAG_H, w: share, h: TAG_H } } : seat;
    }
    return placeHand(p, { ...spec, x: W / 2 + (where === 'top' ? x * spread : 0) - handW / 2, y: where === 'top' ? topY : ownTop - handH }, cards);
  });

  // Your hand is placed last: a long work pile may rise into what cloth there is between the row and the felt.
  const left = !!mine && onLeft.includes(mine.seat);
  const own: HandSpec = {
    x: handX,
    y: ownTop,
    w: ow,
    gap: tall ? gapT : ow * OWN.gap,
    wide: ow * OWN.wide,
    fan: ow * (ow < MINI_BELOW ? 0.55 : OWN.fan),
    workFan: oh * 0.3,
    workRoom: tall ? oh * TALL.room : H - 8 - ownTop - oh,
    // (Upright, nertz pile on the right: the stock and the waste at the left edge, the nertz pile at the right one.)
    rows: tall ? { y: rowY, nertzX: left ? edge : W - edge - ow, stockX: left ? W - edge - 2 * ow - gapT : edge, box: { x: edge, y: ownTop, w: W - 2 * edge, h: H - 10 - ownTop } } : undefined,
    workRise: [],
    felt: cy + u,
    minStrip: oh * 0.21,
    z: LAYERS.own,
    mine: true,
    left,
    open,
    dealt,
    peek,
  };
  // A pile rises as far as the cloth over it is clear: up to the felt, or to the bottom of a hand above it (a column
  // of hands that stops above yours). Only in play: once the round ends each pile settles straight into the row, in one
  // move, and stays there (the labels of the sorted piles are placed clear of the hand's box).
  own.workRise = pilesOf(own).workXs.map((x) => {
    const over = opponents.filter((o) => o.box.x < x + ow && x < o.box.x + o.box.w).map((o) => o.box.y + o.box.h);
    return stage !== 'live' ? 0 : Math.max(0, ownTop - 6 - Math.max(cy + u, ...over));
  });
  // What stands by it is on the page already (`fit`): the work piles fan down as far as that leaves them room.
  const me = mine ? placeHand(mine, { ...own, ...roomRound(W, H, keep, fit, own) }, cards) : null;

  // The middle's cards. In play only the top two of a pile are drawn: the one underneath stays visible while the next
  // flies in. (Under a finished pile its Ace too: it goes to the tray with the King, and is what shows there.) When the
  // round ends every card is drawn: each comes out from under the top card where the pile lay and slides a little off
  // the last, still face-up ('ruffle'), and then the loose stack turns over where it is ('flip'), so each pile is a
  // stack you can see the size of. Once the wash starts they are drawn on the finale's canvas instead.
  // The centre piles are drawn here until they are spread out; the tray's until they are, a step later.
  if (!onCanvas(stage, 'slot')) {
    game.slots.forEach((pile, i) => {
      const r = slots[i];
      if (!pile || !r) return;
      if (stage === 'live') {
        const shown = [...(completedBy(pile) === null ? [] : [pile.cards[0]]), ...pile.cards.slice(-2)];
        shown.forEach((card, k) => cards.push({ card, x: r.x, y: r.y, s: r.w / CARD_W, z: LAYERS.middle + i * 4 + k, face: 'up', pile: 'slot', mine: false, at: i, rot: r.rot }));
        return;
      }
      pile.cards.forEach((card, j) => {
        const o = slotStack(i, j, r.w);
        cards.push({ card, x: r.x + o.x, y: r.y + o.y, s: r.w / CARD_W, z: LAYERS.middle + i * 14 + j, face: stage === 'ruffle' ? 'up' : 'down', pile: 'slot', mine: false, at: i, rot: r.rot + o.rot, from: { x: r.x, y: r.y, rot: r.rot } });
      });
    });
  }
  if (!onCanvas(stage, 'tray')) {
    game.tray.forEach((pile, k) => {
      const sc = TRAY_SCATTER[k % TRAY_SCATTER.length]!;
      const left = trayNow.x + pad + tilt(sc.rot).x;
      const home: Rect = slid
        ? { x: left + sc.across * Math.max(0, W - pad - tilt(sc.rot).x - tw - left), y: trayTopY + k * trayStep - Math.min(sc.up * th, k * trayStep), w: tw, h: th }
        : { x: trayNow.x + pad + TRAY_JOG[k % TRAY_JOG.length]! * tw, y: trayTopY + k * trayStep, w: tw, h: th };
      // A finished pile is turned over as it is put aside (`turnedOver`), the Ace's back on top: it is out of the game,
      // and solid like any other card. It lies squared up in the tray, so in play only two of its cards are drawn: the
      // Ace, whose back is all that shows, and the King, which was seen flying in. From the round's end every card is,
      // so that when the pile comes out on the table it is a stack you can see the size of: each card a little off the last.
      const r = trayIs === 'out' ? outAt(out[k]!, outScale) : home;
      turnedOver(pile).forEach((card, j, all) => {
        if (stage === 'live' && j > 0 && j < all.length - 1) return;
        const o = trayIs === 'out' ? trayStack(k, j, r.w) : { x: 0, y: 0, rot: slid ? sc.rot : 0 };
        // (Out on the table they lie on the spread cards, which are on the finale's canvas: above it.)
        cards.push({ card, x: r.x + o.x, y: r.y + o.y, s: r.w / CARD_W, ...(trayIs === 'out' && { as: fw / CARD_W }), z: (trayIs === 'out' ? LAYERS.washTray : slid ? LAYERS.trayOut : LAYERS.tray) + k * 20 + j, face: 'down', pile: 'tray', mine: false, at: k, rot: o.rot });
      });
    });
  }

  // Piles are at least 0.14 of a card apart in every direction (shared/table.ts), so a margin of 0.05 keeps their drop areas from touching each other.
  return { cards, me, opponents, felt, slots, slotHit: slots.map((r) => r && grow(r, fw * 0.05)), tray, trayOpen, trayNow, trayHit, trayPad: pad, trayRail: rail, out, middle, rim, window: { w: W, h: H }, fs, shape, bar: tall ? barOf(keep) : 0, cols, keep, fit };
}

// ---------------------------------------------------------------- an Ace in hand

/** The outline of the pile an Ace would start with its centre at `centre` (a point of this screen): exactly the card that would lie there. */
export const landingAt = (L: Pick<Layout, 'fs'>, centre: Pt): Rect => {
  const [w, h] = [L.fs * CARD_W, L.fs * CARD_H];
  return { x: centre.x - w / 2, y: centre.y - h / 2, w, h };
};

// ---------------------------------------------------------------- other players' cards in the air

/** Someone else's card that has left their hand for the felt is drawn lifted this many of its own widths out of the hand, until it is known where it is going. */
const LIFT = 1.2;

/** The way from `p` (on screen, off the felt) to the nearest point of the felt's edge. */
function nearestEdge(felt: Felt, n: number, p: Pt): Pt {
  const t = toTable(felt, p.x, p.y);
  const q = roundedEdge(t, feltHw(n), 1, TABLE.corner);
  return { x: (q.x - t.x) * felt.u, y: (q.y - t.y) * felt.u };
}

/** What a window is told of a card another player is carrying (protocol.ts `DragAt`): how far along its path, and where it is. */
type Report = { h: readonly [number, number]; p: readonly [number, number]; w: number };

/** Another player's card in the air as this window draws it: its middle on screen, its scale, and its tilt in degrees. */
export interface Aloft {
  x: number;
  y: number;
  s: number;
  rot: number;
}

/**
 * How another player's carried card is drawn this frame: the cards `ids` (the one reported first, a run under it),
 * whose place in their hand as drawn here is `home`, by their latest report `at`; `linger` (0 to 1) is how far it has
 * come over to where it really is while it lingers over the felt. It goes along its path (`aloftPath`) to the pile it
 * is heading for (`pileFor`). It grows from its size in their hand to the middle's (`fs`) as it goes out, half way by
 * the felt's edge, or as it lingers, whichever is further: this window cannot know its owner's screen, so not by how
 * your own grows (hand.ts `feltScale`). (`now`: `NetState.now`.) And it turns upright for whoever is watching as it leaves the hand (a
 * neighbour's hand is turned to face the felt).
 */
export function aloftAt(L: Pick<Layout, 'felt' | 'fs' | 'slots' | 'opponents'>, game: GameState, now: number, carried: { seat: number; ids: readonly string[]; home: Placed; at: Report; linger: number }): Aloft {
  const { seat, ids, home, at, linger } = carried;
  const hw = home.s * CARD_W;
  const middle = { x: home.x + hw / 2, y: home.y + (home.s * CARD_H) / 2 };
  const pile = ids.length === 1 ? pileFor(L, game, now, seat, ids[0]!, at) : undefined;
  const c = aloftPath(L.felt, game.players.length, { home: middle, hw, hand: L.opponents.find((o) => o.seat === seat), at, pile, linger });
  return { ...c, s: home.s + (L.fs - home.s) * Math.max(at.w / 2, linger), rot: home.rot * (1 - clamp(Math.max(at.h[1] / 0.6, at.w * 4, linger), 0, 1)) };
}

/**
 * The pile in the middle another player's card `id` is heading for, on this screen (its middle): of those that would
 * take it, the nearest to where it is. None until it is past the felt's edge (`at.w` over 1), nor if none would.
 */
export function pileFor(L: Pick<Layout, 'felt' | 'slots'>, game: GameState, now: number, seat: number, id: string, at: Report): Pt | undefined {
  if (at.w <= 1) return undefined;
  const there = toScreen(L.felt, { x: at.p[0], y: at.p[1] });
  const off = (q: Pt) => Math.hypot(q.x - there.x, q.y - there.y);
  let pile: Pt | undefined;
  L.slots.forEach((r, i) => {
    const lies = game.slots[i];
    if (!r || !lies || !canDrop(game, seat, id, { k: 'pile', ace: lies.cards[0].id }, now)) return;
    const q = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    if (!pile || off(q) < off(pile)) pile = q;
  });
  return pile;
}

/**
 * The path of a card that another player is carrying: where its middle is drawn in this
 * window. The felt is the same on every screen and the hands are not: its
 * owner carries the card up from the bottom of their screen, and here it has
 * to come from wherever this window seats them. So it is not simply drawn
 * where it is: it is drawn on one path, as far along it as its owner says
 * (`at.w`). From 0 to 1 it goes out about its owner's hand, in cards of their
 * hand as drawn here (`hw` wide, the card's home at `home`): as far along the
 * row as they have it (`at.h[0]`), and that share of the way out from the hand
 * to the felt's edge (never less than its hop within the hand, `at.h[1]`). Its
 * sideways place gives way as it goes, and is gone at the edge: which way is
 * sideways on its owner's screen says nothing about where on the felt it is
 * going from here. From 1 to 2 it goes straight on from the felt's edge to the
 * pile it is going to (`pile`: the middle of that pile on this screen; where
 * it really is, if there is none). And any card comes over to where it really
 * is (`at.p`, its point of the felt) as it lingers over the felt (`linger`, 0
 * to 1).
 */
export function aloftPath(
  felt: Felt,
  n: number,
  { home, hw, hand, at, pile, linger }: { home: Pt; hw: number; hand: Pick<Seat, 'box' | 'flip' | 'turn'> | undefined; at: Report; pile: Pt | undefined; linger: number },
): Pt {
  const there = toScreen(felt, { x: at.p[0], y: at.p[1] });
  // "Towards the middle" is up the screen for whoever is dragging; for their hand as drawn here it is wherever the felt lies.
  // (Straight at the nearest point of the felt's edge from its place in the hand.)
  const to = hand ? nearestEdge(felt, n, home) : { x: 0, y: -1 };
  const len = Math.hypot(to.x, to.y) || 1;
  const f = Math.min(at.w, 1);
  // Which way the row runs here: across, the other way round for a hand across the table, down or up for a turned one.
  const row = hand?.turn === 90 ? { x: 0, y: 1 } : hand?.turn === -90 ? { x: 0, y: -1 } : { x: hand?.flip ? -1 : 1, y: 0 };
  // Its sideways place counts for less the nearer the felt it is.
  const along = at.h[0] * (1 - f) * (1 - f);
  // Out towards the felt: pulled back away from it, as far the other way.
  const lift = Math.min(at.h[1], LIFT);
  const out = f > 0 ? Math.max(lift, (f * offFelt(toTable(felt, home.x, home.y), n) * felt.u) / hw) : lift;
  let x = home.x + (along * row.x + (out * to.x) / len) * hw;
  let y = home.y + (along * row.y + (out * to.y) / len) * hw;
  // On from the felt's edge.
  const end = pile ?? there;
  [x, y] = [x + (end.x - x) * (at.w - f), y + (end.y - y) * (at.w - f)];
  return { x: x + (there.x - x) * linger, y: y + (there.y - y) * linger };
}

// ---------------------------------------------------------------- the deal

/** How long a card takes to glide to its place (`move`) and to turn over (`flip`), in s; reduced motion has none (client/Table.tsx). */
export const MOTION = { move: 0.15, flip: 0.16 } as const;
/**
 * The tray slides out and back on this one clock, and every card of its piles with it, so a pile keeps its place on
 * the tray throughout (one that changes place in it goes straight there in the same time). Both are moved by
 * motion on the same frames (Table.tsx `SLID`), not the tray by CSS: a CSS transition starts on a clock of its own.
 * The curve is CSS's ease-out.
 */
export const SLIDE = { duration: 0.16, ease: [0, 0, 0.58, 1] } as const;

/** A hand's cards in the order they leave its deck: the work piles a row at a time (each pile's bottom card first), then the nertz pile. */
export function dealOrder(p: Pick<PlayerState, 'work' | 'nertz'>): AnyCard[] {
  const rows = Math.max(0, ...p.work.map((w) => w.cards.length));
  const work = Array.from({ length: rows }, (_, r) => p.work.flatMap((w) => w.cards[r] ?? []));
  return [...work.flat(), ...p.nertz];
}

/**
 * How long until the `i`th card to leave a deck does so (the `work` work-pile
 * cards first, then the nertz pile), in a window that was told `dealMs` of the
 * deal remain. Null if it has left already (a window that arrived late): that
 * card is simply in its place.
 */
export function dealWait(i: number, dealMs: number, work = 10): number | null {
  const at = i < work ? (i * DEAL.work) / work : DEAL.work + DEAL.pause + (i - work) * DEAL.stream;
  const wait = DEAL.lead + at - (DEAL_MS - dealMs);
  return wait >= 0 ? wait : null;
}

/** How long before the first nertz card leaves its deck there is still time to put more cards on the table for it, in ms: many times what it takes a slow phone. */
const IN_TIME = 500;
/** Whether the nertz piles are still far enough off, `dealMs` of the deal left, for those cards of them that are there only to be dealt to come after the rest (`LayoutOptions.dealt`). */
export const nertzCanWait = (dealMs: number): boolean => (dealWait(10, dealMs) ?? 0) > IN_TIME;

/**
 * A hand as it is drawn while the round is dealt, `dealMs` of the deal left: the cards yet to leave its deck (`dealWait`)
 * lie on its stock as more of it, the next to leave on top, and are not yet in the piles they are dealt to.
 */
export function undealt(p: PlayerState, dealMs: number): DrawnHand {
  const work = p.work.reduce((n, w) => n + w.cards.length, 0);
  const out = dealOrder(p);
  const gone = out.findIndex((_, i) => dealWait(i, dealMs, work) !== null);
  if (gone < 0) return p;
  const dealt = new Set(out.slice(0, gone).map((c) => c.id));
  const kept = (cards: AnyCard[]) => cards.filter((c) => dealt.has(c.id));
  const deck = out.slice(gone).reverse();
  return { ...p, work: p.work.map((w) => ({ ...w, cards: kept(w.cards) })), nertz: kept(p.nertz), stock: [...p.stock, ...deck], deck: deck.length };
}

/** When each card of a full deal lands and flicks (work-pile cards first, then the nertz pile), in seconds from now. */
export function dealTimes(work = 10, nertz = 13): number[] {
  return Array.from({ length: work + nertz }, (_, i) => ((dealWait(i, DEAL_MS, work) ?? 0) + DEAL.duration * 700) / 1000);
}
