// The middle's piles a moment ago: what a card taken up now was racing for (engine.ts `snipedBy`). The window keeps
// them to say so (client/hand.ts), and the server to bound what it is told (server/room.ts `sniped`).
import type { GameState } from './types';

/**
 * How long (ms) before a card is taken up a card played on a pile still counts as beating it there: whoever reaches for
 * a card the moment it could go somewhere is sniped all the same if someone else's same card got there just before.
 */
export const PICKUP_GRACE = 333;

/** The card on top of every pile in the middle (its id; none for an empty place). */
export type Tops = (string | undefined)[];

/**
 * The tops of the middle's piles over the last moment: `saw` each game as it comes, `then` for the tops as they were
 * `ago` ms ago (the first ones seen, if that is all there is).
 */
export function pastTops(game: GameState, ago = PICKUP_GRACE): { saw(game: GameState): void; then(): Tops } {
  const topsOf = (game: GameState): Tops => game.slots.map((pile) => pile?.cards.at(-1)?.id);
  let kept = [{ at: performance.now(), tops: topsOf(game) }];
  return {
    saw(game) {
      const tops = topsOf(game);
      const last = kept.at(-1)!.tops;
      if (tops.length === last.length && tops.every((id, i) => id === last[i])) return;
      const now = performance.now();
      // Of those from before the window, only the last can still be asked for.
      kept = [...kept.slice(Math.max(0, kept.findLastIndex((k) => k.at <= now - ago))), { at: now, tops }];
    },
    then() {
      const by = performance.now() - ago;
      return (kept.findLast((k) => k.at <= by) ?? kept[0]!).tops;
    },
  };
}
