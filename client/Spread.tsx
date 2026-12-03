// The hand fanned out on the home page: six backs, one in each of the first six seat colours, and the ace of spades on
// top. A back pressed is turned over, and lands as another back of its colour, drawn by chance (never the one it was).
// The ace pressed twice turns them all, one after another from the red, like a spread of cards flipped down the table; a
// finger swiped (or the mouse dragged) across the fan turns each back as it passes onto it, a riffle that follows the hand.
import { useAnimate } from 'motion/react';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';
import { anotherBack, type Back } from '../shared/protocol';
import { backArt, backColour, backOf, Face } from './cards/Face';
import { calm, usePrefs } from './prefs';
import { deal } from './sound';

/** (Six, as the fan was drawn: the table seats ten now, the picture does not have to.) */
const CARDS = 6;
/** Each half of the turn: edge-on, then down again. The angle runs at an even rate (8deg a frame at 60 fps): eased in and
 *  out, it sped up into edge-on, where the card's width as seen changes fastest anyway, and seemed to snap through it. */
const HALF = 0.2;
/** How far ahead of edge-on the flick sounds (s): the sound's onset leads the eye a touch. */
const SNAP = 0.03;
/** How long after one card of the wave starts turning the next one does (ms). */
const STAGGER = 90;
/** Two presses of the ace this close together are a double press (ms): timed by hand, as a phone's double tap is not a dblclick. */
const DOUBLE = 350;
/** How long a wave runs, from the first card's start to the last one's landing (ms). */
const WAVE = (CARDS - 1) * STAGGER + 2 * HALF * 1000;

/** Once the picture of `back` is in (or has failed, or taken too long), so that a card turned over never lands blank. Called
 *  a turn ahead too, to send for it early: by the press the browser has it (or is already fetching it). */
function loaded(back: Back): Promise<unknown> {
  const art = backArt(back, true);
  if (!art) return Promise.resolve();
  const img = new Image();
  img.src = art.src;
  return Promise.race([img.decode().catch(() => {}), new Promise((done) => setTimeout(done, 600))]);
}

/** One back of the hand: what it shows, and its turn over when pressed, swept over or reached by a wave. One asked while
 *  it turns is let go. Two flat cards, one over the other: the one showing, and the back it will land as, drawn and painted
 *  beforehand but standing edge-on, so unseen. A turn takes the first to edge-on and brings the second down from it:
 *  nothing is painted mid-turn, which a phone would stall on, a frame or more. Once down, the other is given the next back,
 *  edge-on. */
/** The cards a pointer on the fan passes onto as it moves from one card to another (null: off the fan), in the order it
 *  passes them: a quick flick lands a move a card or two on, and the ones between were passed over too. */
export function passed(from: number | null, to: number | null): number[] {
  if (to === null) return [];
  if (from === null) return [to];
  const step = Math.sign(to - from);
  return Array.from({ length: Math.abs(to - from) }, (_, i) => from + step * (i + 1));
}

function Card({ seat, wave, turns }: { seat: number; wave: number; turns: RefObject<(() => void)[]> }) {
  const [sides, setSides] = useState<[Back, Back]>(['plain', 'plain']);
  const [scope, animate] = useAnimate<HTMLSpanElement>();
  const turning = useRef(false);
  const up = useRef(0); // which of the two is showing
  const latestSides = useRef(sides);
  latestSides.current = sides;
  useEffect(() => {
    const next = anotherBack('plain');
    void loaded(next);
    setSides(['plain', next]);
  }, []);

  const turn = async () => {
    if (turning.current || !scope.current) return;
    turning.current = true;
    const from = up.current;
    const next = latestSides.current[1 - from]!;
    const [away, toward] = [scope.current.children[from]!, scope.current.children[1 - from]!];
    const still = calm(); // reduced motion: the new back, without the turn
    try {
      await loaded(next);
      deal(still ? 0 : HALF - SNAP); // on the audio clock, so the flick lands just as the card comes edge-on
      await Promise.all([
        animate(away, { rotateY: [0, 90] }, { duration: still ? 0 : HALF, ease: 'linear' }),
        animate(toward, { rotateY: [-90, 0] }, { duration: still ? 0 : HALF, delay: still ? 0 : HALF, ease: 'linear' }),
      ]);
    } catch {
      // (a turn cut short, e.g. the page left mid-turn: the card still lands as its new back)
    }
    up.current = 1 - from;
    const ahead = anotherBack(next);
    void loaded(ahead);
    setSides((s) => (from === 0 ? [ahead, s[1]] : [s[0], ahead])); // onto the one now edge-on
    turning.current = false;
  };

  const latest = useRef(turn);
  latest.current = turn;
  turns.current[seat] = turn; // (the fan's pointer, which is the spread's, turns it)
  useEffect(() => {
    if (!wave) return;
    const t = setTimeout(() => latest.current(), calm() ? 0 : seat * STAGGER); // reduced motion: all at once, no wave
    return () => clearTimeout(t);
  }, [wave, seat]);

  return (
    <span className="mini" style={{ '--i': seat } as CSSProperties}>
      <span ref={scope} className="turns">
        {sides.map((back, i) => (
          <span key={i} className="turn">
            <span {...backOf(backColour(seat), back, true)} />
          </span>
        ))}
      </span>
    </span>
  );
}

export function Spread() {
  const { deck, night } = usePrefs(); // a card shown for its own sake is one of yours
  const [wave, setWave] = useState(0);
  const pressed = useRef(-Infinity);
  const waved = useRef(-Infinity);
  // A double press while a wave runs is let go, as a press on a turning card is: a second wave on top of the first would
  // put off the cards not yet reached and pass over the ones still turning, and leave a gap in the middle of the wave.
  const press = (e: PointerEvent) => {
    if (e.timeStamp - pressed.current >= DOUBLE) {
      pressed.current = e.timeStamp;
      return;
    }
    pressed.current = -Infinity;
    if (e.timeStamp - waved.current < (calm() ? 0 : WAVE)) return;
    waved.current = e.timeStamp;
    setWave((n) => n + 1);
  };

  // One pointer on the fan at a time, held by the spread (a finger is held by the card it pressed, so the others would never
  // hear of it): which card it pressed (0 to CARDS - 1 a back, CARDS the ace), which it is over now, and whether it has moved
  // off the one it pressed. A press let go where it was is a tap: a back turns, the ace counts a press. A sweep turns the back
  // it pressed as it leaves it, then each back it passes onto (or over, between two moves), either way, as often as it comes
  // back to one.
  const turns = useRef<(() => void)[]>([]);
  const pointer = useRef<{ id: number; pressed: number | null; over: number | null; swept: boolean } | null>(null);
  const under = (e: PointerEvent<HTMLDivElement>) => {
    const card = document.elementFromPoint(e.clientX, e.clientY)?.closest('.mini');
    const seat = card?.parentElement === e.currentTarget ? Array.from(e.currentTarget.children).indexOf(card) : -1;
    return seat < 0 ? null : seat;
  };
  const turnBack = (seat: number | null) => {
    if (seat !== null && seat < CARDS) turns.current[seat]?.();
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (pointer.current || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const seat = under(e);
    pointer.current = { id: e.pointerId, pressed: seat, over: seat, swept: false };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const p = pointer.current;
    if (!p || p.id !== e.pointerId) return;
    const seat = under(e);
    if (seat === p.over) return;
    if (!p.swept) turnBack(p.pressed);
    p.swept = true;
    passed(p.over, seat).forEach(turnBack);
    p.over = seat;
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const p = pointer.current;
    if (!p || p.id !== e.pointerId) return;
    pointer.current = null;
    if (p.swept || p.pressed === null) return;
    if (p.pressed === CARDS) press(e);
    else turnBack(p.pressed);
  };
  const cancel = (e: PointerEvent<HTMLDivElement>) => {
    if (pointer.current?.id === e.pointerId) pointer.current = null; // the page took it, to scroll
  };

  return (
    <div
      className="spread"
      aria-hidden="true"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
    >
      {Array.from({ length: CARDS }, (_, seat) => (
        <Card key={seat} seat={seat} wave={wave} turns={turns} />
      ))}
      <span className="mini" style={{ '--i': CARDS } as CSSProperties}>
        <span className="front">
          <Face suit="S" rank={1} mini={false} deck={deck} night={night} />
        </span>
      </span>
    </div>
  );
}
