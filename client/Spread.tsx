// The hand fanned out on the home page: six backs, one in each of the first six seat colours, and the ace of spades on
// top. A back pressed is turned over, and lands as another back of its colour, drawn by chance (never the one it was).
// The ace pressed twice turns them all, one after another from the red, like a spread of cards flipped down the table.
import { useAnimate } from 'motion/react';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { anotherBack, type Back } from '../shared/protocol';
import { backArt, backColour, backOf, Face } from './cards/Face';
import { calm, usePrefs } from './prefs';
import { deal } from './sound';

/** (Six, as the fan was drawn: the table seats ten now, the picture does not have to.) */
const CARDS = 6;
/** Each half of the turn: edge-on, then down again. */
const HALF = 0.22;
/** How far ahead of edge-on the flick sounds (s): the sound's onset leads the eye a touch. */
const SNAP = 0.03;
/** How long after one card of the wave starts turning the next one does (ms). */
const STAGGER = 90;
/** Two presses of the ace this close together are a double press (ms): timed by hand, as a phone's double tap is not a dblclick. */
const DOUBLE = 350;
/** How long a wave runs, from the first card's start to the last one's landing (ms). */
const WAVE = () => (CARDS - 1) * STAGGER + 2 * half() * 1000;

// DEBUG (not to merge): `?tune` on the home page shows a bar to set the turn's length and pacing, kept on this device.
const TUNE = typeof location !== 'undefined' && new URLSearchParams(location.search).has('tune');
const tune = TUNE
  ? {
      half: Number(localStorage.getItem('tune-half')) || HALF,
      pace: localStorage.getItem('tune-pace') || 'width',
      k: Number(localStorage.getItem('tune-k')) || 2,
    }
  : { half: HALF, pace: 'width', k: 2 };
const half = () => tune.half;

/** The two halves' pacing, so that the card's width as seen (the cosine of its angle) narrows to nothing and widens again at
 *  an even rate: an angle eased in and out narrows slowly, then snaps through edge-on in a few frames. */
const toEdge = (p: number) => Math.acos(1 - p) / (Math.PI / 2);
const fromEdge = (p: number) => 1 - Math.acos(p) / (Math.PI / 2);

/** DEBUG: each pacing as its two halves' easings; the `^k` ones bend by the exponent k (1: the plain curve). */
const PACE: Record<string, (k: number) => [(p: number) => number, (p: number) => number]> = {
  width: () => [toEdge, fromEdge],
  angle: () => [(p) => cubic(0.42, 1, p), (p) => 1 - cubic(0.42, 1, 1 - p)],
  linear: () => [(p) => p, (p) => p],
  'angle^k': (k) => [(p) => p ** k, (p) => 1 - (1 - p) ** k],
  'width^k': (k) => [(p) => Math.acos(1 - p ** k) / (Math.PI / 2), (p) => 1 - Math.acos(1 - (1 - p) ** k) / (Math.PI / 2)],
};

/** DEBUG: motion's 'easeIn' (cubic-bezier(x1, 0, x2, 1)) as a function of p, so it can be drawn. */
function cubic(x1: number, x2: number, p: number): number {
  let [lo, hi] = [0, 1];
  for (let i = 0; i < 30; i++) {
    const t = (lo + hi) / 2;
    if (3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3 < p) lo = t;
    else hi = t;
  }
  const t = (lo + hi) / 2;
  return 3 * (1 - t) * t * t + t ** 3;
}

/** DEBUG: the turn's angle off flat (0 to 90 and back) at a share `p` of the whole turn. */
function angleAt(p: number): number {
  const [to, from] = (PACE[tune.pace] ?? PACE.width!)(tune.k);
  return p < 0.5 ? 90 * to(2 * p) : 90 * (1 - from(2 * p - 1));
}

/** Once the picture of `back` is in (or has failed, or taken too long), so that a card turned over never lands blank. Called
 *  a turn ahead too, to send for it early: by the press the browser has it (or is already fetching it). */
function loaded(back: Back): Promise<unknown> {
  const art = backArt(back, true);
  if (!art) return Promise.resolve();
  const img = new Image();
  img.src = art.src;
  return Promise.race([img.decode().catch(() => {}), new Promise((done) => setTimeout(done, 600))]);
}

/** One back of the hand: what it shows, and its turn over when pressed or when a wave reaches it. A press while it turns is
 *  let go. Two flat cards, one over the other: the one showing, and the back it will land as, drawn and painted beforehand
 *  but standing edge-on, so unseen. A turn takes the first to edge-on and brings the second down from it: nothing is
 *  painted mid-turn, which a phone would stall on, a frame or more. Once down, the other is given the next back, edge-on. */
function Card({ seat, wave }: { seat: number; wave: number }) {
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
      const [easeTo, easeFrom] = (PACE[tune.pace] ?? PACE.width!)(tune.k);
      deal(still ? 0 : half() - SNAP); // on the audio clock, so the flick lands just as the card comes edge-on
      await Promise.all([
        animate(away, { rotateY: [0, 90] }, { duration: still ? 0 : half(), ease: easeTo }),
        animate(
          toward,
          { rotateY: [-90, 0] },
          {
            duration: still ? 0 : half(),
            delay: still ? 0 : half(),
            ease: easeFrom,
          },
        ),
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
  useEffect(() => {
    if (!wave) return;
    const t = setTimeout(() => latest.current(), calm() ? 0 : seat * STAGGER); // reduced motion: all at once, no wave
    return () => clearTimeout(t);
  }, [wave, seat]);

  return (
    <span className="mini" style={{ '--i': seat } as CSSProperties} onClick={turn}>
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
    if (e.timeStamp - waved.current < (calm() ? 0 : WAVE())) return;
    waved.current = e.timeStamp;
    setWave((n) => n + 1);
  };
  return (
    <>
      {TUNE && <Tune wave={() => setWave((n) => n + 1)} />}
      <div className="spread" aria-hidden="true">
        {Array.from({ length: CARDS }, (_, seat) => (
          <Card key={seat} seat={seat} wave={wave} />
        ))}
        <span className="mini" style={{ '--i': CARDS } as CSSProperties} onPointerUp={press}>
          <span className="front">
            <Face suit="S" rank={1} mini={false} deck={deck} night={night} />
          </span>
        </span>
      </div>
    </>
  );
}

/** DEBUG (not to merge): the bar `?tune` shows, fixed along the foot of the screen. */
function Tune({ wave }: { wave: () => void }) {
  const [, redraw] = useState(0);
  const set = (key: 'half' | 'pace' | 'k', value: string) => {
    if (key === 'pace') tune.pace = value;
    else tune[key] = Number(value);
    localStorage.setItem(`tune-${key}`, value);
    redraw((n) => n + 1);
  };
  const box: CSSProperties = {
    position: 'fixed',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 1000,
    display: 'flex',
    flexWrap: 'wrap',
    gap: '0.6rem',
    alignItems: 'center',
    padding: '0.7rem 1rem calc(0.7rem + env(safe-area-inset-bottom))',
    background: 'rgba(0,0,0,0.85)',
    color: '#fff',
    font: '16px system-ui, sans-serif',
  };
  return (
    <div style={box}>
      <label
        style={{
          flex: '1 1 100%',
          display: 'flex',
          gap: '0.6rem',
          alignItems: 'center',
        }}
      >
        <span style={{ minWidth: '6.5em' }}>flip {(2 * tune.half).toFixed(2)} s</span>
        <input
          type="range"
          min={0.08}
          max={0.6}
          step={0.01}
          value={tune.half}
          onChange={(e) => set('half', e.target.value)}
          style={{ flex: 1 }}
        />
      </label>
      {tune.pace.endsWith('^k') && (
        <label style={{ flex: '1 1 100%', display: 'flex', gap: '0.6rem', alignItems: 'center' }}>
          <span style={{ minWidth: '6.5em' }}>k {tune.k.toFixed(2)}</span>
          <input
            type="range"
            min={0.3}
            max={8}
            step={0.05}
            value={tune.k}
            onChange={(e) => set('k', e.target.value)}
            style={{ flex: 1 }}
          />
        </label>
      )}
      <Graph />
      <select value={tune.pace} onChange={(e) => set('pace', e.target.value)} style={{ font: 'inherit' }}>
        <option value="width">even width (new)</option>
        <option value="angle">ease in/out angle (old)</option>
        <option value="linear">linear angle</option>
        <option value="angle^k">angle ^ k (k up: slow, then spike at edge-on)</option>
        <option value="width^k">width ^ k (k 1: even width)</option>
      </select>
      <button type="button" onClick={wave} style={{ font: 'inherit' }}>
        flip all
      </button>
      <button type="button" onClick={() => (set('k', '2'), set('half', String(HALF)))} style={{ font: 'inherit' }}>
        reset
      </button>
    </div>
  );
}

/** DEBUG: the chosen turn drawn: angle off flat (white) and the card's width as seen (yellow) across the whole turn, the
 *  dots one per frame at 60 fps. */
function Graph() {
  const [W, H] = [260, 70];
  const frames = Math.max(2, Math.round(2 * tune.half * 60));
  const at = (i: number, n: number) => angleAt(i / n);
  const line = (f: (a: number) => number) =>
    Array.from({ length: 101 }, (_, i) => `${((i / 100) * W).toFixed(1)},${(H - f(at(i, 100)) * H).toFixed(1)}`).join(' ');
  return (
    <svg width={W} height={H} style={{ flex: '1 1 100%', maxWidth: W, background: '#222', overflow: 'visible' }}>
      <polyline points={line((a) => a / 90)} fill="none" stroke="#fff" strokeWidth={1.5} />
      <polyline points={line((a) => Math.cos((a * Math.PI) / 180))} fill="none" stroke="#e8b923" strokeWidth={1.5} />
      {Array.from({ length: frames + 1 }, (_, i) => (
        <circle key={i} cx={(i / frames) * W} cy={H - (at(i, frames) / 90) * H} r={2} fill="#7cf" />
      ))}
    </svg>
  );
}
