import { useAnimate } from 'motion/react';
import { useEffect, useRef, type ReactNode } from 'react';
import { calm } from './prefs';
import { turnWay, type Side } from './view';

/** Each half of the pad's turn over: edge-on, then down again on its other side. */
const PAD_HALF = 0.2;
/** Held through the turn (from nothing it would swell the pad toward the viewer). */
const PAD_PERSPECTIVE = [1400, 1400];

/** Holds the pad at a size (px), clipping what does not fit it; with none, lets go: it sizes by what it holds. */
const hold = (pad: HTMLElement, width?: number, height?: number): void => {
  pad.style.width = width === undefined ? '' : `${width}px`;
  pad.style.height = height === undefined ? '' : `${height}px`;
  pad.style.overflow = width === undefined ? '' : 'clip';
};

/**
 * The score pad. Given a `side`, it is a slip with sides: a new side comes up by the pad turning over like a card,
 * showing what it had until it is edge-on and the new side from there: going deeper, its right edge lifted and over to
 * the left, and back out, the other way (client/view.ts `turnWay`). As it comes down, it eases from the size of the side
 * it turned away from to the new side's. A side as deep as the one up: the new side, easing so, without the turn. Reduced
 * motion (`calm`): the new side, without either.
 * `up`: the side up now, whoever gave `side` keeping it: behind `side` while the pad turns away from it, and asked to be `side` (`onUp`) once it is edge-on.
 */
export function Pad({ children, wide, side, up = side, onUp, className }: { children: ReactNode; wide?: boolean; side?: Side; up?: Side; onUp?: (side: Side) => void; className?: string }) {
  const [scope, animate] = useAnimate<HTMLElement>();
  const turn = (): void => void (side && onUp?.(side));
  /** What the side up showed last, kept on it while it turns away. */
  const shown = useRef(children);
  if (up === side) shown.current = children;
  const turned = useRef(false);
  useEffect(() => {
    const pad = scope.current;
    if (up === side) {
      // Settled (or turned back before edge-on): down flat, from wherever the turn had got to, a frame on (the page laid
      // out for the side by then); and, held at a size since edge-on, easing from it to the side's own, as that is at
      // each step (what comes in meanwhile, eased to as well). Flat, it drops its transform and the size: the held
      // perspective would leave the pad a containing block, trapping a fixed overlay (the delete confirm) inside it on
      // phones; and let go, the pad sizes by what it holds again, so what comes in later just grows it.
      if (!turned.current) return;
      let off = false;
      let resize: ReturnType<typeof animate> | undefined;
      const frame = requestAnimationFrame(() => {
        const ease = { duration: calm() ? 0 : PAD_HALF, ease: 'easeOut' } as const;
        const from = pad.style.height ? ([pad.offsetWidth, pad.offsetHeight] as const) : null;
        const down = animate(pad, { rotateY: 0, transformPerspective: PAD_PERSPECTIVE }, ease);
        resize = from ? animate(0, 1, { ...ease, onUpdate: (t) => (hold(pad), hold(pad, from[0] + (pad.offsetWidth - from[0]) * t, from[1] + (pad.offsetHeight - from[1]) * t)) }) : undefined;
        void Promise.all([down.finished, resize?.finished]).then(() => {
          if (!off) (hold(pad), (pad.style.transform = ''));
        });
      });
      return () => {
        off = true;
        cancelAnimationFrame(frame);
        resize?.stop();
      };
    }
    if (calm()) return turn();
    turned.current = true;
    const way = side && up ? turnWay(up, side) * 90 : 0;
    // As deep (one list to the other): no turn, but held at the size of the side going, for the new side to ease from.
    if (!way) return (hold(pad, pad.offsetWidth, pad.offsetHeight), turn());
    let off = false;
    void animate(pad, { rotateY: way, transformPerspective: PAD_PERSPECTIVE }, { duration: PAD_HALF, ease: 'easeIn' }).then(() => {
      if (off) return;
      // Edge-on: held at the size of the side going, for the new side to ease from.
      hold(pad, pad.offsetWidth, pad.offsetHeight);
      void animate(pad, { rotateY: -way }, { duration: 0 });
      turn();
    });
    return () => {
      off = true;
    };
  }, [up, side, animate, scope]);
  return (
    <section ref={scope} className={`pad${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`}>
      {up === side ? children : shown.current}
    </section>
  );
}
