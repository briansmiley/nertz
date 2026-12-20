// A draw on its way from the stock to the waste, as this window shows it.
//
// The engine has a draw as one step: its group is the top of the waste from the moment it is drawn, with the time it was
// drawn (shared/types.ts `Draw`), and that is never touched here. Beside it the window keeps one record of its own, a
// `Glide`, of how far it has got with showing it: begun, moved on and over in one place (net.ts `dealOut`). Whatever
// depends on what is on screen and not on the rules goes by the record: where the cards are drawn and what is heard
// (`dealt`), and whether the next draw has to wait (`onItsWay`).
import { isHidden, landsAt } from '../shared/engine';
import { STOCK_CARD_MS } from '../shared/protocol';
import type { AnyCard, Draw, PlayerState } from '../shared/types';
import { MOTION, type DrawnHand } from './layout';
import { calm } from './prefs';

export interface Glide {
  /** The draw it is of: its group's top card, which names it. */
  card: string;
  /**
   * When its cards began to leave the stock here, by the round's clock as it now reads: as this window first had the
   * draw, however late its snapshot came. So they leave a step apart by this window's own clock, whatever the network does.
   */
  from: number;
  /**
   * How far it has got: so many of its cards off the stock, face-down in a small stack above it; the whole group down,
   * `gliding` onto the waste and turning up; or over, the group lying there. Over it stays over, for as long as the draw is there.
   */
  at: number | 'gliding' | 'over';
}

/** By seat, the record of each hand's latest draw. */
export type Glides = ReadonlyMap<number, Glide>;

/** The record of `p`'s latest draw, while that is not over here: its group is on its way. */
export function onItsWay(glides: Glides, p: PlayerState | undefined): Glide | null {
  const glide = p && glides.get(p.seat);
  return glide && glide.at !== 'over' && p.draw && p.waste.at(-1)?.id === glide.card ? glide : null;
}

/** How long a group that is down takes here to glide onto the waste and turn up (client/Table.tsx: a card's move and its turn, together). With reduced motion, the least there is: browsers read their clocks to the millisecond, so this window may have the group down one before a server as near as its own (client/local.ts), which would refuse the next draw. */
export const glideMs = (): number => (calm() ? 1 : Math.max(MOTION.move, MOTION.flip) * 1000);

/** When a group whose cards began to leave the stock here at `from` is down here: at its own time (`landsAt`), and not before its last card has been off a step. */
const downAt = (draw: Draw, from: number): number => Math.max(landsAt(draw), from + draw.n * STOCK_CARD_MS);

/**
 * How far `p`'s latest draw has got here at `now`, its cards having begun to leave the stock here at `from`, and when
 * that next changes. They come off one at a time, STOCK_CARD_MS apart. The group is down when its time has come, its
 * cards have all been off a step, and its faces are here: those of your own draw come in the server's answer to it.
 */
export function reached(p: PlayerState, draw: Draw, now: number, from: number): { at: Glide['at']; next: number } {
  const down = downAt(draw, from);
  if (now < down || p.waste.slice(-draw.n).some(isHidden)) {
    const off = Math.min(draw.n, Math.max(1, Math.floor((now - from) / STOCK_CARD_MS) + 1));
    return { at: off, next: off < draw.n ? from + off * STOCK_CARD_MS : down };
  }
  const over = down + glideMs();
  return now < over ? { at: 'gliding', next: over } : { at: 'over', next: Infinity };
}

const unknown = (c: AnyCard): AnyCard => ({ id: c.id, owner: c.owner, hidden: true as const });

/** A hand as it is drawn: while its group is being counted off, the cards off so far are held above the stock, and the rest still lie on it, all face-down. */
export function dealt(p: PlayerState, glides: Glides): DrawnHand {
  const off = onItsWay(glides, p)?.at;
  if (typeof off !== 'number') return p;
  const group = p.waste.slice(-p.draw!.n).map(unknown);
  return { ...p, stock: [...p.stock, ...group.slice(off).reverse()], waste: p.waste.slice(0, -group.length), held: group.slice(0, off) };
}
