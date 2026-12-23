// The hand: the card (with any run on top of it) or the finished pile a player has hold of, and what each thing they
// do with a pointer does to it. Pure: `decide` is given the hand, the gesture, and the table as it is laid out and
// played, and says what the hand is next and what is to be done about it. Table.tsx listens to the pointer and carries
// that out (it sends the intents and moves the card elements); it decides nothing.
//
// Placement is exact. A card lands only if it is put down on one specific pile (the one under the pointer, else the
// one under the card's centre, else the one that lies mostly under the card) and fits there; nothing is rerouted. The
// pile it was taken from is aimed at the same way: let go there, it is put back. Only an Ace let go over the felt
// starts a pile at the nearest free place, however far that is.
import { canDrop, grab, piled, yetToHear } from '../shared/engine';
import { DRAG_HZ, type DragAt } from '../shared/protocol';
import { cardSize, offFelt, placeNear, TABLE, type Pt } from '../shared/table';
import type { GameState, Intent, PileRef } from '../shared/types';
import { CARD_H, CARD_W } from './cards/Face';
import { dropTarget, inside, landingAt, middle, toScreen, toTable, type CardRect, type Layout, type Placed, type Rect } from './layout';
import { clamp, round3 } from '../shared/numbers';
import type { Tops } from '../shared/tops';

const DRAG_SLOP = 6; // px of travel before a press becomes a carry
/** A finger may wander this far (px) and still tap: a tap that slips a little takes the card up (Tap to play) or fans its work pile out, not the card off. */
const TAP_SLOP = 12;
/** A card under a finger rises clear of it over this much travel, and ends this far above the fingertip. */
const TOUCH_RISE_PX = 44;
const TOUCH_CLEAR_PX = 10;
/** On a phone a card carried over the felt is drawn this wide (px): bigger than the piles there, easier to aim with a finger. */
const TOUCH_CARD_PX = 48;
/** A card carried out of your hand comes to its size over the felt (`feltScale`) over the last few px before it. */
const SHRINK_PX = 14;
/** How far off a pile's drop area the middle of a card under a mouse may be let go and still go there, in widths of a card of the middle. */
export const MOUSE_REACH = 0.3;
/**
 * A mouse takes a card up as it is pressed, and has it by the middle of its width this far down it (0 its upper edge,
 * 1 its lower), wherever it was grabbed: low, as it is mostly carried up the table. Null: by where it was grabbed, and
 * not until it is dragged.
 */
const HELD_AT: number | null = 0.75;
/** How long the card is seen coming to where the mouse has it, ms (0: it is there at once). Only seen: it is aimed from there from the start. */
export const TAKE_MS = 120;
/** A card taken up by a tap stands this much of its height above where it lay. */
const STAND = 0.16;

// ---------------------------------------------------------------- the hand

/**
 * What is in hand: one of your cards (with any run on top of it), or a finished centre pile on its way to the tray.
 * `ace`: it is an Ace, which starts a pile wherever it is let go over the felt.
 */
export type Held = { k: 'card'; id: string; ace: boolean } | { k: 'pile'; slot: number };

/** What was taken hold of and how: the same from the press until it is put down. */
interface Grip {
  held: Held;
  /** The elements that move, and the one that was grabbed. */
  ids: string[];
  lead: string;
  /** Where the pointer went down, and where each of the cards lay then. */
  sx: number;
  sy: number;
  base: Pt[];
  /** Where on the grabbed card the pointer has it, from its corner, at the scale it lay at. */
  grip: Pt;
  /** It is a card under a mouse, held where the mouse holds every card (`HELD_AT`), not where it was grabbed. */
  low: boolean;
  /** The scale the grabbed card lay at: what is in hand is drawn about it at `s / home` of how it lay. */
  home: number;
  /** A finger, not a mouse: the card is carried above it, where it can be seen, and is aimed by its own middle. */
  touch: boolean;
  /** The card on top of every pile in the middle a moment (`PICKUP_GRACE`) before this one was picked up: what has been played since is what there was a race for. (None for a pile begun since, all of it played in that moment.) */
  tops: Tops;
}
/** Where the grabbed card is drawn while it is in hand (its corner), and at what scale. */
interface Drawn {
  at: Pt;
  s: number;
}

/**
 * The hand, from the press to the putting down. `pressed`: the pointer is down on it and has not moved; it still lies
 * in its pile. `carried`: it goes where the pointer goes (`moved`: and has gone somewhere; let go before that, it was
 * only clicked, and is put back). A mouse carries a card from the press on, unless a click has a meaning of its own
 * (`Scene.tapToMove`). `tapped`: it was tapped (or clicked) and stands lifted where
 * it was, in your hand all the same, until the next tap says where it goes; no pointer has it.
 */
export type Hand =
  | (Grip & { phase: 'pressed'; pointer: number })
  | (Grip & Drawn & { phase: 'carried'; pointer: number; px: number; py: number; moved: boolean })
  | (Grip & Drawn & { phase: 'tapped' });
type Pressed = Extract<Hand, { phase: 'pressed' }>;
type Carried = Extract<Hand, { phase: 'carried' }>;
export type InHand = Exclude<Hand, Pressed>;

/** Between one gesture and the next: the hand, and whether the tap that is down has had its say (it put down what stood tapped: lifting the finger does nothing more). */
export interface Grasp {
  hand: Hand | null;
  spent: boolean;
}
export const EMPTY: Grasp = { hand: null, spent: false };

/** The table as the player has it before them at the moment of a gesture. */
export interface Scene {
  game: GameState;
  /** What the round's clock read as the game was put on screen (client/net.ts `NetState.now`): what can be taken goes by it. */
  now: number;
  you: number;
  L: Layout;
  /** Every card of the layout, by id. */
  byId: ReadonlyMap<string, Placed>;
  /** The round is on the table as it is played (not the end of a round). */
  live: boolean;
  /** The end of a round is playing out: no press is answered. */
  playingOut: boolean;
  /** Nothing can be started, but for a card taken up while a Nertz call has yet to be heard here (`yetToHear`). (One already in hand may still land.) */
  frozen: boolean;
  /** Your setting (prefs.ts) for moving a card without dragging it: tap (or click) it, then where it goes. */
  tapToMove: boolean;
  /** The slot of your finished pile that is waiting to be carried to the tray, or -1 (clearFirst.tsx `waitingPile`). */
  waiting: number;
  /** The tray stands slid out because it was tapped (or clicked), to see what is in it. */
  looking: boolean;
  /** A group of yours is on its way to the waste here (client/glide.ts `onItsWay`): the card it is dealt onto still shows. */
  dealing: boolean;
  /** Would the window play this intent right now? Asked of the game as it is, not as it was last drawn (client/net.ts `playable`). */
  plays(intent: Intent): boolean;
  /** The top of every pile in the middle as it was `PICKUP_GRACE` ago (`pastTops`). */
  topsThen(): Tops;
}

/** What the browser reports. `on`: the card of the table the pointer went down on, or the stock's place, or neither. */
export type Gesture =
  | { k: 'down'; pointer: number; x: number; y: number; touch: boolean; main: boolean; on: { card: string } | 'stock' | null }
  | { k: 'move'; pointer: number; x: number; y: number }
  | { k: 'up'; pointer: number; x: number; y: number; touch: boolean }
  | { k: 'cancel'; pointer: number }
  | { k: 'escape' }
  /** Space: a group off the stock. */
  | { k: 'draw'; mouse?: Pt | null }
  /** Not the player's doing: the table changed under the hand (a snapshot came). */
  | { k: 'table' };

/** What is to be done about a gesture, in order. */
export type Effect =
  | { k: 'send'; intent: Intent }
  /** One card put back, wherever it was let go: the server says whether it was sniped while in hand (`seen`: the piles' tops a moment before it was taken up). */
  | { k: 'tried'; card: string; seen: (string | null)[] }
  /** A group off the stock (or the waste turned back over). */
  | { k: 'deal' }
  /** Clear-first: something other than the waiting pile was tried. */
  | { k: 'nag' }
  /** A tap on a touch screen that took nothing up: the work pile under it fans out in full, or the one that is closes. */
  | { k: 'fan'; x: number; y: number }
  /** A tap on the tray that took nothing up slides it out to be looked at; the next press anywhere slides it back. Nothing is sent. */
  | { k: 'look'; out: boolean };

export interface Step extends Grasp {
  effects: Effect[];
}

// ---------------------------------------------------------------- where it is, and what it is over

const gripOf = ({ held, ids, lead, sx, sy, base, grip, low, home, touch, tops }: Grip): Grip => ({ held, ids, lead, sx, sy, base, grip, low, home, touch, tops });
/** Has the pointer, now at `p`, gone far enough from where it went down to be carrying something off? */
const strayed = (d: Grip, p: Pt): boolean => Math.hypot(p.x - d.sx, p.y - d.sy) >= (d.touch ? TAP_SLOP : DRAG_SLOP);
const leadBase = (d: Grip): Pt => d.base[d.ids.indexOf(d.lead)]!;
/** The grabbed card, where it is drawn. */
const cardOf = (d: InHand): Rect => ({ x: d.at.x, y: d.at.y, w: d.s * CARD_W, h: d.s * CARD_H });
/** The middle of the grabbed card, where it is drawn. */
const centreOf = (d: InHand): Pt => middle(cardOf(d));
/** Where card `i` of what is in hand is drawn (its corner): the grabbed one where the hand has it, the others as they lay about it, at its scale. */
export const drawnAt = (d: InHand, i: number): Pt => {
  const k = d.s / d.home;
  return { x: d.at.x + (d.base[i]!.x - leadBase(d).x) * k, y: d.at.y + (d.base[i]!.y - leadBase(d).y) * k };
};

/**
 * The scale what is in hand is drawn at over the felt. An Ace, which starts a pile there: the
 * size of a pile in the middle, exactly what would lie there. Any other card on a phone: TOUCH_CARD_PX. Otherwise as
 * it lay.
 */
const feltScale = (held: Held, home: number, L: Layout): number =>
  held.k === 'card' && held.ace ? L.fs : held.k === 'card' && L.shape !== 'wide' ? TOUCH_CARD_PX / CARD_W : home;

/** The hand with the pointer at `p`: the card goes with it. */
function carry(d: Pressed | Carried, p: Pt, { L, game }: Scene): Carried {
  const { home, grip } = d;
  // Under a finger the card comes up as it is carried off, until its lower edge is just above the fingertip: you
  // see the whole of it and what it is over. (Not a pile on its way to the tray: that is not a precision job.)
  const up = d.touch && d.held.k === 'card' ? clamp(Math.hypot(p.x - d.sx, p.y - d.sy) / TOUCH_RISE_PX, 0, 1) : 0;
  const at = { x: p.x - grip.x, y: p.y - up * Math.max(0, home * CARD_H + TOUCH_CLEAR_PX - grip.y) - grip.y };
  // It is drawn as it lay while it is over your hand, and comes to its size over the felt as it reaches it. It changes
  // size about the point it is aimed by (the pointer, or under a finger its own middle), which stays where it is.
  const aim = d.touch ? { x: at.x + (home * CARD_W) / 2, y: at.y + (home * CARD_H) / 2 } : p;
  const near = clamp(1 - (offFelt(toTable(L.felt, aim.x, aim.y), game.players.length) * L.felt.u) / SHRINK_PX, 0, 1);
  const k = 1 + (feltScale(d.held, home, L) / home - 1) * near;
  return { ...gripOf(d), phase: 'carried', pointer: d.pointer, px: p.x, py: p.y, moved: (d.phase === 'carried' && d.moved) || strayed(d, p), at: { x: aim.x + (at.x - aim.x) * k, y: aim.y + (at.y - aim.y) * k }, s: home * k };
}

/** Somewhere the card in hand may be put down. `hit` is where it has to be let go. */
interface Target {
  to: PileRef;
  rect: CardRect;
  hit: Rect;
}
/** Exactly the piles that would take the card in hand right now. */
function pilesFor(id: string, { game, now, you, L }: Scene): Target[] {
  const out: Target[] = [];
  L.me?.work.forEach((rect, i) => {
    if (canDrop(game, you, id, { k: 'work', i }, now)) out.push({ to: { k: 'work', i }, rect, hit: L.me!.workHit[i]! });
  });
  L.slots.forEach((rect, i) => {
    const pile = game.slots[i];
    const to = pile && ({ k: 'pile', ace: pile.cards[0].id } as const);
    if (rect && to && canDrop(game, you, id, to, now)) out.push({ to, rect, hit: L.slotHit[i]! });
  });
  return out;
}

/**
 * Where what is in hand was taken from, as one more place to aim at, last: let go over it, or nearer it than any pile
 * that takes the card, it is put back, not put on a pile beside it. (`hit`: a work pile's whole column; the waste or
 * the nertz pile, the card where it lies. `lay`: the card where it lies.) It has no pile to go on, and no outline. None
 * for an Ace over the felt: that is where it is let go, though its middle is still over its own column.
 */
interface Home {
  hit: Rect;
  lay: Rect;
  to?: undefined;
  rect?: undefined;
}
function homeOf(d: Grip, { byId, L }: Scene, felt: boolean): Home | undefined {
  const c = byId.get(d.lead);
  if (felt || !c) return undefined;
  const lay = { x: c.x, y: c.y, w: c.s * CARD_W, h: c.s * CARD_H };
  const hit = c.pile === 'work' ? L.me?.workHit[c.at] : lay;
  return hit && { hit, lay };
}

/** Where the hand points to put down: the pointer, and the card it carried there, where it is drawn (none for one that stood tapped: it goes where the tap is). */
interface Aim {
  pointer: Pt;
  card: Rect | null;
}
/** What the hand points with: the pointer, or under a finger (which hides what is beneath it) the middle of the card it carries. */
const pointOf = (d: Grip, at: Aim): Pt => (d.touch && at.card ? middle(at.card) : at.pointer);
/** How far from a pile a card may be let go and still be taken to mean it: under a finger about a card of the middle, and never less than a fingertip; under a mouse `MOUSE_REACH` of one. */
const reachOf = (d: Grip, L: Layout): number => (d.touch ? Math.max(26, L.fs * CARD_W) : L.fs * CARD_W * MOUSE_REACH);
/**
 * The one pile the hand is over: the drop area under the pointer; only if the pointer is over none, the one under the
 * centre of the grabbed card; failing both, the one that lies mostly under the card; and last, the nearest within
 * `reach` (none for an Ace over the felt: that is where it is let go). (A card is aimed
 * with the pointer first, not with a centre that is well above it.) Drop areas never overlap, and a card that only touches one is not over it.
 *
 * `home`, where it was taken from, comes last, with one more say: a pile picked only for the room around its top card
 * (its drop area's margin, the room below it to fan into, its reach), with what it points with not over that top card,
 * loses to the spot the card was taken from if the pointer (the finger) is back on that spot, or if that spot is nearer.
 * On a phone the waste and the nertz pile lie just below a work pile's column, its empty room to fan into running down
 * to them, and a card risen above a finger on them is already up in that room: let go there, it is put back, and only
 * one let go over the top card goes on it.
 */
const pileUnder = <T extends { hit: Rect; rect?: Rect }>(d: Grip, at: Aim, piles: readonly T[], reach: number, home?: Home): T | Home | undefined => {
  const p = pointOf(d, at);
  const t = dropTarget<T | Home>(home ? [...piles, home] : piles, p, at.card, reach);
  if (!home || !t?.rect || inside(t.rect, p.x, p.y)) return t;
  return inside(home.lay, at.pointer.x, at.pointer.y) || gap(home.lay, p) < gap(t.rect, p) ? home : t;
};
/** How far `p` is from `r` (0 inside it). */
const gap = (r: Rect, p: Pt): number => Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));
/**
 * An Ace that is over no pile of yours and any of it over the felt aims at the felt under `centre`: at the free place
 * nearest there, however far, where its pile will lie (`rect`). None if it may not start one. What is sent (`to`) is the
 * point itself: beaten to that place, the pile still goes to the next nearest where it was let go.
 */
function feltUnder(d: Grip, centre: Pt, { game, now, you, L }: Scene): { to: PileRef; rect: CardRect } | undefined {
  if (d.held.k !== 'card' || !d.held.ace) return undefined;
  const n = game.players.length;
  const at = toTable(L.felt, centre.x, centre.y);
  if (offFelt(at, n) > cardSize(n).h / 2) return undefined;
  const to = { k: 'felt', x: round3(clamp(at.x, -TABLE.hw, TABLE.hw)), y: round3(clamp(at.y, -1, 1)) } as const; // (no further out than a message may name)
  const place = placeNear(to, piled(game.slots), n);
  return place && canDrop(game, you, d.held.id, to, now) ? { to, rect: { ...landingAt(L, toScreen(L.felt, place)), rot: place.r } } : undefined;
}

/**
 * Where the card in hand is, for the others: its centre as a distance from its pile (along your row, and towards the
 * middle) in cards of your hand, and as a point of the table, with how far along its way it is: 0 to 1 out to the
 * felt's edge, and from there to 2 on to a pile in the middle that would take it (`piles`; no further than 1 if there
 * is none).
 */
function whereabouts(d: InHand, piles: readonly Target[], { L, byId, game }: Scene): DragAt | null {
  const c = byId.get(d.lead);
  if (d.held.k !== 'card' || !c) return null;
  const centre = centreOf(d);
  const hw = c.s * CARD_W;
  const home = { x: d.base[0]!.x + hw / 2, y: d.base[0]!.y + (c.s * CARD_H) / 2 };
  const at = toTable(L.felt, centre.x, centre.y);
  // How far out to the felt, by the pointer: not the card, which a finger carries risen above it from the start.
  const n = game.players.length;
  const start = offFelt(toTable(L.felt, d.sx, d.sy), n);
  const now = d.phase === 'carried' ? offFelt(toTable(L.felt, d.px, d.py), n) : start;
  const out = start > 0 ? clamp(1 - now / start, 0, 1) : 1;
  // And on to the pile, by the card: under a finger it is over the felt, and on a pile at the near edge, before the
  // finger is. How far it has come over the felt (as much of the line back to where it lay as lies on it) against how
  // far it is still short of the pile.
  let [lo, hi] = [0, 1];
  if (offFelt(at, n) < 0)
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (offFelt(toTable(L.felt, centre.x + (home.x - centre.x) * mid, centre.y + (home.y - centre.y) * mid), n) < 0) lo = mid;
      else hi = mid;
    }
  const over = lo * Math.hypot(home.x - centre.x, home.y - centre.y);
  // Within a third of a card of the pile's middle it has arrived.
  const there = L.fs * CARD_W * 0.35;
  let on = 0;
  for (const t of piles) {
    const left = Math.hypot(t.rect.x + t.rect.w / 2 - centre.x, t.rect.y + t.rect.h / 2 - centre.y) - there;
    on = Math.max(on, left <= 0 ? 1 : over / (over + left));
  }
  return {
    id: d.held.id,
    w: round3(out + on * (2 - out)),
    h: [round3(clamp((centre.x - home.x) / hw, -60, 60)), round3(clamp((home.y - centre.y) / hw, -60, 60))],
    p: [round3(clamp(at.x, -8, 8)), round3(clamp(at.y, -8, 8))],
  };
}

/** What there is to show of a hand, where it is now. */
export interface Sight {
  /** The card is over the felt: the pile underneath shows through it. */
  over: boolean;
  /** A finished pile is carried over the tray. */
  tray: boolean;
  /** Where the Ace carried over the felt would start a pile. */
  felt: CardRect | undefined;
  /** The pile the card would be put on if let go now: the very one a release picks. */
  pile: CardRect | undefined;
  /** Where it is, for the others. */
  report: DragAt | null;
}

/** After every movement of the hand, and whenever the table changes under it. (A release asks the very same of the piles: what is shown is what will be done.) */
export function sight(d: InHand, scene: Scene): Sight {
  const centre = centreOf(d);
  const over = offFelt(toTable(scene.L.felt, centre.x, centre.y), scene.game.players.length) < 0;
  const at: Aim | null = d.phase === 'carried' && d.moved ? { pointer: { x: d.px, y: d.py }, card: cardOf(d) } : null;
  if (d.held.k === 'pile') return { over, tray: !!at && !!pileUnder(d, at, [{ hit: scene.L.trayHit }], 0), felt: undefined, pile: undefined, report: null };
  const piles = pilesFor(d.held.id, scene);
  const room = at ? feltUnder(d, centre, scene) : undefined;
  const pile = at ? pileUnder(d, at, piles, room ? 0 : reachOf(d, scene.L), homeOf(d, scene, !!room)) : undefined;
  const felt = pile ? undefined : room?.rect;
  return { over, tray: false, felt, pile: pile?.rect, report: whereabouts(d, piles.filter((t) => t.to.k === 'pile'), scene) };
}

// ---------------------------------------------------------------- taking up and putting down

const send = (intent: Intent): Effect => ({ k: 'send', intent });

/** Does the card lie in your waste under another? */
const buried = (held: Pressed['held'], { game, you }: Scene): boolean => !!game.players.find((p) => p.seat === you)?.waste.slice(0, -1).some((c) => held.k === 'card' && c.id === held.id);

/**
 * Takes up what was pressed: carried off by the pointer (now at `p`), or tapped and standing lifted where it was. The
 * server is told of a card either way: who holds what decides the grace window. (A finished pile is not held: nobody
 * else can move it.) Null if the card may not be held, or a group has come to lie on it since it was pressed: nothing
 * of it shows to take.
 */
function take(d: Pressed, phase: 'carried' | 'tapped', p: Pt, scene: Scene): { hand: InHand; effects: Effect[] } | null {
  const hold: Intent | null = d.held.k === 'card' ? { k: 'hold', cardId: d.held.id } : null;
  if (hold && (!scene.plays(hold) || (!scene.dealing && buried(d.held, scene)))) return null;
  const s = scene.byId.get(d.lead)?.s ?? 1;
  const hand: InHand = phase === 'carried' ? carry(d, p, scene) : { ...gripOf(d), phase, at: { x: leadBase(d).x, y: leadBase(d).y - s * CARD_H * STAND }, s };
  return { hand, effects: hold ? [send(hold)] : [] };
}

/**
 * Puts down what is in hand. Only the pile `at` points to counts: one that takes the card (failing the pointer and
 * the card's centre, the one that lies mostly under it; the nearest, if it is a little off, unless the pile it came
 * from is nearer: `homeOf`), or for an Ace the place `feltUnder` shows; for a finished pile, the tray. A
 * tap (no card in `at`) shows no outline, so it has no reach: it means exactly what is under the finger. Anywhere
 * else, over the pile it came from, and with no `at`, it is put back. If the move is refused by the server a moment
 * later (someone got there first) the card goes home just the same, and the server takes it out of the hand by itself.
 */
function put(d: InHand, at: Aim | null, scene: Scene): Effect[] {
  if (d.phase === 'carried' && !d.moved) return [send({ k: 'release' })]; // only clicked: it was not tried anywhere
  const { L } = scene;
  if (d.held.k === 'pile') {
    const ace = scene.game.slots[d.held.slot]?.cards[0].id;
    return ace && at && pileUnder(d, at, [{ hit: L.trayHit }], 0) ? [send({ k: 'clear', ace })] : [];
  }
  // One card put back, wherever: perhaps someone else's same card reached a pile in the middle while it was in hand.
  const back: Effect[] = [...(d.ids.length === 1 ? [{ k: 'tried' as const, card: d.held.id, seen: d.tops.map((top) => top ?? null) }] : []), send({ k: 'release' })];
  if (!at) return back;
  const felt = feltUnder(d, at.card ? middle(at.card) : at.pointer, scene);
  const aimed = pileUnder(d, at, pilesFor(d.held.id, scene), felt || !at.card ? 0 : reachOf(d, L), homeOf(d, scene, !!felt));
  const to = aimed ? aimed.to : felt?.to;
  const move: Intent | undefined = to && { k: 'move', cardId: d.held.id, count: d.ids.length, to };
  return move && scene.plays(move) ? [send(move)] : back;
}

/** What a press on `on` takes hold of: a finished pile of yours that is waiting, or a card of yours with whatever lies on it. */
function gripAt(g: Extract<Gesture, { k: 'down' }>, id: string, { game, now, you, L, byId, waiting, topsThen }: Scene): Grip | null {
  const placed = byId.get(id);
  let pick: Pick<Grip, 'held' | 'ids' | 'lead'> | null = null;
  if (placed?.pile === 'slot' && placed.at === waiting) {
    const ids = L.cards.filter((c) => c.pile === 'slot' && c.at === placed.at).map((c) => c.card.id);
    pick = { held: { k: 'pile', slot: placed.at }, ids, lead: ids[ids.length - 1]! };
  } else if (placed?.mine) {
    const got = grab(game, you, id, now);
    if (got) pick = { held: { k: 'card', id, ace: got.cards.length === 1 && got.cards[0]!.rank === 1 }, ids: got.cards.map((c) => c.id), lead: id };
  }
  if (!pick) return null;
  const { x, y, s } = byId.get(pick.lead)!;
  const low = HELD_AT !== null && pick.held.k === 'card' && !g.touch;
  const grip = low ? { x: (s * CARD_W) / 2, y: s * CARD_H * HELD_AT } : { x: g.x - x, y: g.y - y };
  return { ...pick, sx: g.x, sy: g.y, grip, low, base: pick.ids.map((i) => ({ x: byId.get(i)!.x, y: byId.get(i)!.y })), home: s, touch: g.touch, tops: topsThen().map((top, i) => (game.slots[i]?.cards.some((c) => c.id === top) ? top : undefined)) };
}

// ---------------------------------------------------------------- the decisions

/** What a gesture does, the hand being `was.hand` and the table `scene`: the hand after it, and what is to be done. */
export function decide(was: Grasp, g: Gesture, scene: Scene): Step {
  const d = was.hand;
  const stay: Step = { ...was, effects: [] };
  switch (g.k) {
    case 'down': {
      if (scene.playingOut) return stay; // the end of a round plays out; only Escape skips it
      // What was tapped (or clicked) is in your hand, and this tap says where it goes. A tap anywhere else puts it
      // back and does nothing more, exactly as letting go of it there would: it does not deal from the stock, nor
      // take up another card.
      if (d?.phase === 'tapped' && g.main) return { hand: null, spent: true, effects: put(d, { pointer: g, card: null }, scene) };
      // The tray slid out to be looked at: the next press slides it back, and goes on to do what it does, wherever it
      // is. (One on the tray itself that takes nothing up is the tap that shuts it: lifting the finger does not slide
      // it out again.)
      if (scene.looking && g.main && !d) {
        const then = decide(was, g, { ...scene, looking: false });
        return { ...then, spent: then.spent || (!then.hand && inside(scene.L.tray, g.x, g.y)), effects: [{ k: 'look', out: false }, ...then.effects] };
      }
      // Nertz has been called, and has yet to be heard here: a card can still be taken up, and nothing else done.
      const late = yetToHear(scene.game).includes(scene.you);
      if ((scene.frozen && !late) || d || !g.main || !g.on) return stay;
      const placed = g.on === 'stock' ? undefined : scene.byId.get(g.on.card);
      if (scene.waiting >= 0 && (g.on === 'stock' || placed?.mine)) return { ...was, effects: [{ k: 'nag' }] };
      // The stock: a click deals a group off it, or (empty) turns the waste back over. So does one on its place that finds a
      // card of the waste there: that is a group only now gliding off it.
      const gliding = placed?.mine && placed.pile === 'waste' && !!scene.L.me && inside(scene.L.me.stock, g.x, g.y);
      if (g.on === 'stock' || (placed?.mine && placed.pile === 'stock') || gliding) return late ? stay : { ...was, effects: [{ k: 'deal' }] };
      const grip = gripAt(g, g.on.card, scene);
      if (!grip) return stay;
      const pressed: Pressed = { ...grip, phase: 'pressed', pointer: g.pointer };
      const taken = grip.low && !scene.tapToMove ? take(pressed, 'carried', g, scene) : null;
      return { ...was, ...(taken ?? { hand: pressed, effects: [] }) };
    }
    case 'move': {
      if (!d || d.phase === 'tapped' || g.pointer !== d.pointer) return stay;
      if (d.phase === 'carried') return { ...was, hand: carry(d, g, scene), effects: [] };
      if (!strayed(d, g)) return stay;
      return { spent: was.spent, ...(take(d, 'carried', g, scene) ?? { hand: null, effects: [] }) };
    }
    case 'up': {
      // Where the table allows it, a tap or a click on a card of yours (or a run of them, or a pile you finished)
      // takes it up without carrying it, and the next tap or click puts it down (see 'down').
      const taken = d?.phase === 'pressed' && g.pointer === d.pointer && scene.live && scene.tapToMove && !was.spent ? take(d, 'tapped', g, scene) : null;
      if (taken) return { spent: false, ...taken };
      const fan: Effect[] = g.touch && (!d || d.phase === 'pressed') && scene.live && !scene.frozen && !was.spent ? [{ k: 'fan', x: g.x, y: g.y }] : [];
      // A tap or a click on the tray where it took nothing up slides it out, to see what is in it.
      const look: Effect[] = !d && scene.live && !scene.frozen && !scene.looking && !was.spent && inside(scene.L.tray, g.x, g.y) ? [{ k: 'look', out: true }] : [];
      if (!d || d.phase === 'tapped' || g.pointer !== d.pointer) return { hand: d, spent: false, effects: [...fan, ...look] };
      if (d.phase === 'pressed') return { hand: null, spent: false, effects: fan };
      return { hand: null, spent: false, effects: put(d, { pointer: g, card: cardOf(d) }, scene) };
    }
    case 'cancel':
      if (!d || d.phase === 'tapped' || g.pointer !== d.pointer) return stay;
      return { ...was, hand: null, effects: d.phase === 'carried' ? put(d, null, scene) : [] };
    case 'escape':
      // Escape puts what was tapped (or clicked) back, as a tap anywhere else would.
      return d?.phase === 'tapped' ? { ...was, hand: null, effects: put(d, null, scene) } : stay;
    case 'draw':
    {
      // Looking at the next cards ends what is in hand first, so a card can't be held on a spot while the stock is
      // cycled. It is put down where the hand points, as a release or a tap there would (played if that pile takes it,
      // else back): a carried card where it is drawn, and the button still down does nothing more; one that stands
      // tapped where the mouse rests on the table (`mouse`), and with the mouse off the table it goes back.
      const done =
        d?.phase === 'carried'
          ? put(d, { pointer: { x: d.px, y: d.py }, card: cardOf(d) }, scene)
          : d?.phase === 'tapped'
            ? put(d, g.mouse ? { pointer: g.mouse, card: null } : null, scene)
            : null;
      return { ...was, hand: done ? null : d, effects: [...(done ?? []), { k: 'deal' }] };
    }
    case 'table': {
      // The server can take a card out of your hand: Nertz was called and it has nowhere to go, the grace window
      // closed, or the card was buried. Then it is in hand no more, and goes home.
      if (!d || d.phase === 'pressed') return stay;
      const gone = d.held.k === 'card' ? scene.game.players.find((p) => p.seat === scene.you)?.holding !== d.held.id : scene.waiting !== d.held.slot;
      return gone ? { ...was, hand: null, effects: [] } : stay;
    }
  }
}

// ---------------------------------------------------------------- telling the others

/**
 * Tells the others where the card in hand is, at most DRAG_HZ a second: the first report of a hand goes at once, and
 * the last always goes out, late if need be. `stop` when the hand opens or the table is gone: nothing more is sent.
 */
export function reporter(post: (at: DragAt) => void): { tell(at: DragAt): void; stop(): void } {
  let last: DragAt | null = null;
  let sent = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const go = () => {
    timer = undefined;
    sent = performance.now();
    if (last) post(last);
  };
  return {
    tell(at) {
      last = at;
      const wait = sent + 1000 / DRAG_HZ - performance.now();
      if (wait <= 0) go();
      else timer ??= setTimeout(go, wait);
    },
    stop() {
      clearTimeout(timer);
      timer = undefined;
      last = null;
      sent = -Infinity;
    },
  };
}
