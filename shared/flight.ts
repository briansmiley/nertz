// A bot's card in the air. People's held cards reach everyone else as drag
// reports (DragAt in protocol.ts) sent by their own window; a bot has no
// window, so the server makes the reports up: a short, eased path from the
// card's pile to where the bot is putting it, in the same two frames a
// person's window would use. Pure: room.ts sends the frames on a timer.
import type { DragAt } from './protocol';
import type { GameState, Intent, PileRef } from './types';
import { pileOf, slotOf, WORK_PILES } from './engine';
import { round3, smoothstep } from './numbers';

/**
 * Gaps in an opponent's hand, in card widths: between work piles (`gap`), and
 * between the nertz pile, the work piles and the stock (`wide`). client/layout.ts
 * draws other players' hands with these, so a bot's card moving along its row
 * lands where the window draws the pile.
 */
export const OPP = { gap: 0.14, wide: 0.42 } as const;

/** How long a bot's card is in the air, ms: a move along its own row, and one out to the middle. */
export const FLIGHT_MS = { row: 300, centre: 650 } as const;
/** How much of a bot's way to the middle is the hop out of its hand to the felt's edge; the rest is the felt. */
const OUT = 0.25;
/** How often the made-up reports go out (a dragging window reports at DRAG_HZ, 18 a second). */
export const FLIGHT_STEP_MS = 55;

/** How wide a hand's cards are and the gaps between its piles (as in `OPP`), all in one measure: card widths here, pixels on a screen. */
export interface RowSize {
  w: number;
  gap: number;
  wide: number;
}

/** The four work piles: how `wide` they are together, and where each starts (`at`, the first first) from the left end of the four: first to fourth with the nertz pile on the `left` of them, fourth to first with it on the right. */
export const workRow = ({ w, gap }: Pick<RowSize, 'w' | 'gap'>, left: boolean): { at: number[]; wide: number } => ({
  at: Array.from({ length: WORK_PILES }, (_, i) => (left ? i : WORK_PILES - 1 - i) * (w + gap)),
  wide: WORK_PILES * w + (WORK_PILES - 1) * gap,
});

/**
 * A hand's row, as its owner sees it: where each pile starts, from the row's left end, and how `wide` the row is. The
 * stock and the waste are at the right; the nertz pile is at the far `left` (`Look.nertzLeft`), or else beside the
 * stock, always next to the first work pile. The one place that says so: every hand is drawn by it (client/layout.ts),
 * and a bot's card goes along it.
 */
export function handRow(size: RowSize, left: boolean): { nertz: number; work: number[]; stock: number; waste: number; wide: number } {
  const { w, gap, wide } = size;
  const four = workRow(size, left);
  const stock = w + wide + four.wide + wide;
  const waste = stock + w + gap;
  return { nertz: left ? 0 : four.wide + wide, work: four.at.map((x) => (left ? w + wide + x : x)), stock, waste, wide: waste + w };
}
/** The row of a hand that is not your own, in card widths. */
const ROWS = { left: handRow({ w: 1, ...OPP }, true), right: handRow({ w: 1, ...OPP }, false) };

/** The point of the felt a move to the middle is going to, in table space; null for a move along the row. */
function target(state: GameState, to: PileRef): { x: number; y: number } | null {
  if (to.k === 'felt') return { x: to.x, y: to.y };
  if (to.k === 'pile') return state.slots[slotOf(state.slots, to.ace)]?.at ?? null;
  return null;
}

/**
 * The reports for a bot moving a card, one per FLIGHT_STEP_MS, the last over
 * the place it lands. Empty when there is nothing to show (not a move, or a
 * card it does not have). Read by the window as it reads a person's:
 * - out to the middle: `p` is the place all along (so the window picks that
 *   pile), `w` goes 0 to 2 (out to the felt's edge, and on to the place) and
 *   the card lifts a little out of the hand (`h`) as it goes;
 * - along its own row (to a work pile): `h` slides it the width of piles
 *   between, with a small hop, and `p` is off the felt so it never lingers there.
 * `hand`: how long this bot's hand takes over it, as a share of FLIGHT_MS (server/bot.ts `BotLevelOf`). `left`: its nertz pile is on the left (otherwise on the right).
 */
export function flightFrames(state: GameState, seat: number, intent: Intent, hand = 1, left = false): DragAt[] {
  if (intent.k !== 'move') return [];
  const pile = pileOf(state, seat, intent.cardId);
  if (pile === null) return [];
  const row = left ? ROWS.left : ROWS.right;
  const from = pile.k === 'work' ? row.work[pile.i]! : row[pile.k];
  const there = target(state, intent.to);
  const ms = (there ? FLIGHT_MS.centre : FLIGHT_MS.row) * hand;
  const n = Math.max(2, Math.round(ms / FLIGHT_STEP_MS));
  const frames: DragAt[] = [];
  for (let k = 1; k <= n; k++) {
    const e = smoothstep(k / n);
    if (there) {
      frames.push({ id: intent.cardId, w: round3(e < OUT ? e / OUT : 1 + (e - OUT) / (1 - OUT)), h: [0, round3(0.5 * e)], p: [round3(there.x), round3(there.y)] });
    } else {
      const to = intent.to.k === 'work' ? row.work[intent.to.i]! : from;
      frames.push({ id: intent.cardId, w: 0, h: [round3((to - from) * e), round3(0.35 * Math.sin(Math.PI * e))], p: [0, 50] });
    }
  }
  return frames;
}
