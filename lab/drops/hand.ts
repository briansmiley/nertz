// The game's own client/hand.ts, with every card let go written down (lab/README.md, "Drops"). The lab's vite config
// gives the table this in its place; it decides nothing itself, and says what the real one decided.
import { canDrop } from '../../shared/engine';
import type { AnyCard, Card, GameState, PileRef } from '../../shared/types';
import { CARD_H, CARD_W } from '../../client/cards/Face';
import { decide as real, MOUSE_REACH, type Gesture, type Grasp, type Hand, type Scene, type Step } from '../../client/hand';
import type { Pt } from '../../shared/table';
import type { Rect } from '../../client/layout';

export * from '../../client/hand';

/** A pile a card could be aimed at, as it was when the card was let go. */
export interface PileThen {
  at: string;
  top: string | null;
  rect: Rect;
  hit: Rect;
  /** By rank and suit alone, the card goes on what lay on top. */
  fits: boolean;
  /** The game would have taken it there. */
  takes: boolean;
}
export interface Drop {
  k: 'drop' | 'not taken up';
  when: string;
  card: string;
  run: number;
  /** The gesture that ended it: a release (`up`), or something that took it out of the hand. */
  by: Gesture['k'];
  touch: boolean;
  window: { w: number; h: number; dpr: number; middleCard: number; reach: number };
  from: string;
  /** Where it was let go, where the last move before that was, and how long before (ms). */
  pointer?: Pt;
  lastMove?: Pt & { ago: number };
  /** The card as it was drawn. */
  drawn?: Rect;
  /** The end of the way there: ms before the release, x, y. */
  path: [number, number, number][];
  piles: PileThen[];
  /** What the window did: where it sent the card, or that it put it back. */
  sent: string;
  /** The middle's tops then, and after it; and where the card lay 1.5 s later. */
  tops: { after: number; tops: (string | null)[] }[];
  ended?: string;
}

const says = (c: AnyCard | undefined): string | null => (c ? ('rank' in c ? `${['A', 2, 3, 4, 5, 6, 7, 8, 9, 10, 'J', 'Q', 'K'][c.rank - 1]}${c.suit}` : '?') : null);
const red = (c: Card): boolean => c.suit === 'H' || c.suit === 'D';
const shown = (c: AnyCard | undefined): Card | undefined => (c && 'rank' in c ? (c as Card) : undefined);
const topsOf = (g: GameState): (string | null)[] => g.slots.map((p) => says(p?.cards.at(-1)));
const named = (to: PileRef, g: GameState): string =>
  to.k === 'work' ? `work ${to.i + 1}` : to.k === 'pile' ? `middle ${g.slots.findIndex((p) => p?.cards[0].id === to.ace) + 1}` : 'the felt';

/** Where a card of the table lies. */
function lies(g: GameState, you: number, id: string): string {
  const slot = g.slots.findIndex((p) => p?.cards.some((c) => c.id === id));
  if (slot >= 0) return `middle ${slot + 1}`;
  const me = g.players.find((p) => p.seat === you);
  const work = me?.work.findIndex((w) => w.cards.some((c) => c.id === id)) ?? -1;
  if (work >= 0) return `work ${work + 1}`;
  for (const k of ['waste', 'nertz', 'stock'] as const) if (me?.[k].some((c) => c.id === id)) return k;
  return 'nowhere';
}

function pilesThen(card: Card, run: number, { game, now, you, L }: Scene): PileThen[] {
  const me = game.players.find((p) => p.seat === you);
  const out: PileThen[] = [];
  L.slots.forEach((rect, i) => {
    const pile = game.slots[i];
    const top = shown(pile?.cards.at(-1));
    if (rect && pile && top) out.push({ at: `middle ${i + 1}`, top: says(top), rect, hit: L.slotHit[i]!, fits: run === 1 && top.suit === card.suit && top.rank + 1 === card.rank, takes: canDrop(game, you, card.id, { k: 'pile', ace: pile.cards[0].id }, now) });
  });
  L.me?.work.forEach((rect, i) => {
    const top = shown(me?.work[i]?.cards.at(-1));
    out.push({ at: `work ${i + 1}`, top: says(top), rect, hit: L.me!.workHit[i]!, fits: top ? red(top) !== red(card) && top.rank === card.rank + 1 : true, takes: canDrop(game, you, card.id, { k: 'work', i }, now) });
  });
  return out;
}

let latest: Scene | null = null;
let path: { t: number; x: number; y: number }[] = [];

function note(k: Drop['k'], d: Hand, g: Gesture, scene: Scene, step: Step): void {
  if (d.held.k !== 'card') return;
  const id = d.held.id;
  const card = shown(scene.byId.get(id)?.card);
  if (!card) return;
  const t = performance.now();
  const at = 'x' in g ? { x: g.x, y: g.y } : 'px' in d ? { x: d.px, y: d.py } : undefined;
  const last = path.at(-1);
  const move = step.effects.flatMap((e) => (e.k === 'send' && e.intent.k === 'move' ? [e.intent] : []))[0];
  const middleCard = scene.L.fs * CARD_W;
  const drop: Drop = {
    k,
    when: new Date().toISOString(),
    card: says(card)!,
    run: d.ids.length,
    by: g.k,
    touch: d.touch,
    window: { ...scene.L.window, dpr: devicePixelRatio, middleCard, reach: d.touch ? Math.max(26, middleCard) : middleCard * MOUSE_REACH }, // (as client/hand.ts `reachOf`)
    from: lies(scene.game, scene.you, id),
    pointer: at,
    lastMove: last && { x: last.x, y: last.y, ago: t - last.t },
    drawn: 'at' in d ? { x: d.at.x, y: d.at.y, w: d.s * CARD_W, h: d.s * CARD_H } : undefined,
    path: path.map((p) => [Math.round(p.t - t), p.x, p.y]),
    piles: pilesThen(card, d.ids.length, scene),
    sent: move ? named(move.to, scene.game) : 'put back',
    tops: [{ after: 0, tops: topsOf(scene.game) }],
  };
  for (const after of [150, 500, 1500])
    setTimeout(() => {
      const s = latest ?? scene;
      drop.tops.push({ after, tops: topsOf(s.game) });
      if (after < 1500) return;
      drop.ended = lies(s.game, s.you, id);
      void fetch('/__drops', { method: 'POST', body: JSON.stringify(drop), keepalive: true });
    }, after);
}

/** What client/hand.ts decides, noted when it lets a card go, or does not take one up that was dragged. */
export function decide(was: Grasp, g: Gesture, scene: Scene): Step {
  latest = scene;
  const step = real(was, g, scene);
  try {
    const d = was.hand;
    if (g.k === 'down') path = [];
    if (d && !step.hand && d.phase !== 'pressed' && !(d.phase === 'carried' && !d.moved)) note('drop', d, g, scene, step);
    else if (d?.phase === 'pressed' && !step.hand && g.k === 'move') note('not taken up', d, g, scene, step);
    if (g.k === 'move' && d) path = [...path.slice(-59), { t: performance.now(), x: g.x, y: g.y }];
  } catch (e) {
    console.error('drops:', e); // (the round goes on)
  }
  return step;
}
