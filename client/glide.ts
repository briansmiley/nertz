// A draw on its way from the stock to the waste, as this window shows it.
//
// The engine has a draw as one step: its group is the top of the waste from the moment it is drawn, with the time it was
// drawn (shared/types.ts `Draw`). What may be done goes by that and the round's clock, and by nothing here. Beside it the
// window keeps a record of its own, a `Glide`, of how far it has got with showing the draw, which goes by this window's
// time alone: begun and put forward in one place (net.ts `dealOut`), never back, and over once. Where the cards are
// drawn and what is heard goes by the record (`dealt`), and a press on the stock waits for it (net.ts `pressStock`).
import { isHidden } from '../shared/engine';
import { STOCK_CARD_MS } from '../shared/protocol';
import type { AnyCard, PlayerState } from '../shared/types';
import { MOTION, type DrawnHand } from './layout';
import { calm } from './prefs';

export interface Glide {
  /** Whose draw it is. */
  seat: number;
  /**
   * How far it has got: so many of its cards off the stock, face-down in a small stack above it; the whole group down,
   * `gliding` onto the waste and turning up; or over, the group lying there.
   */
  at: number | 'gliding' | 'over';
  /** How long that has been going on, ms at the round's pace: since its first card left the stock, or since the group came down. */
  ran: number;
}

/** The record of each draw shown here, by its group's top card. */
export type Glides = ReadonlyMap<string, Glide>;

/** The record of `p`'s latest draw, while that is not over here: its group is on its way. */
export function onItsWay(glides: Glides, p: PlayerState | undefined): Glide | null {
  const glide = p?.draw && glides.get(p.waste.at(-1)!.id);
  return glide && glide.at !== 'over' ? glide : null;
}

/** How long a group that is down takes here to glide onto the waste and turn up (client/Table.tsx: a card's move and its turn, together). With reduced motion, the least there is: browsers read their clocks to the millisecond, so this window may have the group down one before a server as near as its own (client/local.ts), which would refuse the next draw. */
export const glideMs = (): number => (calm() ? 1 : Math.max(MOTION.move, MOTION.flip) * 1000);

/**
 * The record `glide` of `p`'s latest draw, `ms` later; `landed`: how long ago the group was down by the rules (below 0:
 * it is in flight yet). Its cards come off the stock one at a time, STOCK_CARD_MS apart. The group comes down when they
 * have all been off a step, it is down by the rules, and its faces are here: those of your own draw come in the server's answer to it.
 */
export function onward(glide: Glide, { draw, waste }: PlayerState, ms: number, landed: number): Glide {
  if (glide.at === 'over') return glide;
  let { at, ran } = { ...glide, ran: glide.ran + ms };
  if (at !== 'gliding') {
    const { n } = draw!;
    at = Math.min(n, Math.max(1, Math.floor(ran / STOCK_CARD_MS) + 1));
    const down = Math.min(ran - n * STOCK_CARD_MS, landed);
    if (down >= 0 && !waste.slice(-n).some(isHidden)) [at, ran] = ['gliding', down];
  }
  return { ...glide, ran, at: at === 'gliding' && ran >= glideMs() ? 'over' : at };
}

/** How long until `glide` next changes by itself. Never, for one that is over, or whose cards are all off and have only the landing or their faces to wait for. */
export function changesIn({ at, ran }: Glide, n: number): number {
  const left = at === 'over' ? 0 : at === 'gliding' ? glideMs() - ran : Math.min(at, n) * STOCK_CARD_MS - ran;
  return left > 0 ? left : Infinity;
}

const unknown = (c: AnyCard): AnyCard => ({ id: c.id, owner: c.owner, hidden: true as const });

/** A hand as it is drawn: while its group is being counted off, the cards off so far are held above the stock, and the rest still lie on it, all face-down; down, they are the top of the waste, `landing` until they lie on it. */
export function dealt(p: PlayerState, glides: Glides): DrawnHand {
  const off = onItsWay(glides, p)?.at;
  if (off === 'gliding') return { ...p, landing: p.draw!.n };
  if (typeof off !== 'number') return p;
  const group = p.waste.slice(-p.draw!.n).map(unknown);
  return { ...p, stock: [...p.stock, ...group.slice(off).reverse()], waste: p.waste.slice(0, -group.length), held: group.slice(0, off) };
}
