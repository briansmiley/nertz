// A card to drag about one pile, to see where letting go of it counts (lab/README.md, "Drops"). The game's own
// `dropTarget` says whether it lands; the two borders are what that comes to under a mouse.
import type { Pt } from '../../shared/table';
import { clamp } from '../../shared/numbers';
import { CARD_H, CARD_W } from '../../client/cards/Face';
import { MOUSE_REACH } from '../../client/hand';
import { dropTarget, grow, middle, type Rect } from '../../client/layout';

/** A card of the middle, and one in hand, as wide as they were in the window the drops below were made in. */
const W = 108;
const HAND = 117;
const tall = (w: number): number => (w * CARD_H) / CARD_W;
const PILE: Rect = { x: -W / 2, y: -tall(W) / 2, w: W, h: tall(W) };
/** (As client/layout.ts `slotHit`.) */
const HIT = grow(PILE, W * 0.05);

/** Real drops (22 December 2026): the cards, where the pointer was from the pile's middle, and where in the card, as shares of it, it had been grabbed. */
const DROPS: Record<string, { pile: string; card: string; at: Pt; grab: Pt }> = {
  'A miss': { pile: '5♣', card: '6♣', at: { x: 154, y: -1 }, grab: { x: 0.875, y: 0.366 } },
  'A sloppy one that landed': { pile: '4♦', card: '5♦', at: { x: -54, y: 44 }, grab: { x: 0.43, y: 0.431 } },
};
/** Where in the card the pointer holds it; null, wherever it was grabbed. */
const HOLDS: Record<string, Pt | null> = {
  'where it was grabbed': null,
  'by its middle': { x: 0.5, y: 0.5 },
  'a quarter of the way up': { x: 0.5, y: 0.75 },
};

const $ = <T extends Element>(of: string): T => document.querySelector<T>(of)!;
const svg = $<SVGSVGElement>('svg');
const [drop, hold] = [$<HTMLSelectElement>('[name=drop]'), $<HTMLSelectElement>('[name=hold]')];
const reach = $<HTMLInputElement>('[name=reach]');
reach.value = String(MOUSE_REACH);
for (const k of Object.keys(DROPS)) drop.add(new Option(k));
for (const k of Object.keys(HOLDS)) hold.add(new Option(k));

let { at, grab } = DROPS[drop.value]!;
const held = (): Pt => HOLDS[hold.value] ?? grab;
const cardAt = (): Rect => ({ x: at.x - held().x * HAND, y: at.y - held().y * tall(HAND), w: HAND, h: tall(HAND) });

const box = (r: Rect, more: string): string => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" ${more}/>`;
const dot = (p: Pt, fill: string): string => `<circle cx="${p.x}" cy="${p.y}" r="7" fill="${fill}" stroke="#fff" stroke-width="2"/>`;
const ink = (card: string): string => (/[♦♥]/.test(card) ? '#c22' : '#111');
const beyond = (r: Rect, p: Pt): number => Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));
const where = (by: number, border: string): string => (by <= 0 ? `inside the ${border} border` : `${Math.ceil(by)}px outside the ${border} border`);

function draw(): void {
  const { pile, card } = DROPS[drop.value]!;
  const [c, r] = [cardAt(), Number(reach.value) * W];
  const lands = !!dropTarget([{ hit: HIT }], at, c, r);
  svg.innerHTML =
    box(PILE, 'rx="7" fill="#fff"') +
    `<text x="${PILE.x + 9}" y="${PILE.y + 27}" font-size="24" font-weight="700" fill="${ink(pile)}">${pile}</text>` +
    `<g class="held">${box(c, 'rx="8" fill="#fff" fill-opacity="0.55" stroke="#111" stroke-width="1.5"')}` +
    `<text x="${c.x + c.w - 9}" y="${c.y + c.h - 11}" text-anchor="end" font-size="24" font-weight="700" fill="${ink(card)}">${card}</text></g>` +
    `<g pointer-events="none" font-weight="700">${box(grow(HIT, r), `rx="${r}" fill="none" stroke="#e0342a" stroke-width="3"`)}${box(HIT, 'fill="none" stroke="#1479e0" stroke-width="3"')}` +
    dot(middle(c), '#e0342a') +
    dot(at, '#1479e0') +
    `${box({ x: 208, y: -258, w: 100, h: 34 }, `rx="17" fill="${lands ? '#17a34a' : '#d92d20'}"`)}<text x="258" y="-235" text-anchor="middle" font-size="17" fill="#fff">${lands ? 'Lands' : 'Misses'}</text></g>`;
  $('output').textContent = `${Math.round(Number(reach.value) * 100)}% of a card's width past the blue one`;
  $('#says').innerHTML = `<span class="pointer">Pointer</span> ${where(beyond(HIT, at), 'blue')}. <span class="middle">Card's middle</span> ${where(beyond(HIT, middle(c)) - r, 'red')}.`;
}

/** The pointer at `p`, or as near it as keeps the whole card in view. */
function carry(p: Pt): void {
  const { x, y, width, height } = svg.viewBox.baseVal;
  const h = held();
  at = { x: clamp(p.x, x + h.x * HAND, x + width - (1 - h.x) * HAND), y: clamp(p.y, y + h.y * tall(HAND), y + height - (1 - h.y) * tall(HAND)) };
  draw();
}
const point = (e: PointerEvent): Pt => {
  const [b, v] = [svg.getBoundingClientRect(), svg.viewBox.baseVal];
  return { x: e.clientX - b.left + v.x, y: e.clientY - b.top + v.y };
};

svg.addEventListener('pointerdown', (e) => {
  if (!(e.target as Element).closest('.held')) return;
  e.preventDefault();
  const [p, c] = [point(e), cardAt()];
  grab = { x: (p.x - c.x) / c.w, y: (p.y - c.y) / c.h };
  svg.setPointerCapture(e.pointerId);
  svg.classList.add('drag');
  carry(p);
});
svg.addEventListener('pointermove', (e) => svg.hasPointerCapture(e.pointerId) && carry(point(e)));
svg.addEventListener('lostpointercapture', () => svg.classList.remove('drag'));
drop.addEventListener('change', () => {
  ({ at, grab } = DROPS[drop.value]!);
  draw();
});
hold.addEventListener('change', () => carry(at)); // (held otherwise, it may stick out)
reach.addEventListener('input', draw);
draw();
