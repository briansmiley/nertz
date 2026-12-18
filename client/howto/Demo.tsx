// A picture of How to Play that is played, not looked at: a piece of a phone's table with a move or two to make on it.
// Nothing of the game is written again for it. The cards are laid out as a set-up code says (shared/setups.ts, the
// `?setup=` of "Trying things out"), in a round of the engine's own; where they lie is the layout's (client/layout.ts,
// for a phone held upright as wide as the picture, your hand alone at the table), of which only the part with the
// move in it is shown; a press, a drag and a tap do what client/hand.ts decides; what that sends is played by the
// engine (`applyIntent`), so a move the game refuses is refused here; and the cards are the table's own (Table.tsx
// `Cards`): they move, turn up off the stock and turn over into the tray as they do there. A group off the stock is
// dealt out on this picture's own clock, as a window deals one (client/net.ts `dealtBy`). It sounds as the table does:
// what is drawn is heard by the same ear (client/sound.ts `useSounds`, `useTraySound`), as a room of its own. And the
// cards are the reader's: their faces and backs as chosen (at a table, the back drawn for them there) in their colour.
import { motion } from 'motion/react';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { applyIntent, completedBy, deal, finishDeal, landed, mustClear, openPlay, startCountdown } from '../../shared/engine';
import type { Look } from '../../shared/protocol';
import { parseSetup, setUpCoded } from '../../shared/setups';
import { TABLE, tiltRoom } from '../../shared/table';
import type { GameState, Intent, PlayerState, RoomView } from '../../shared/types';
import { BACKS } from '../cards/Face';
import { Colours, type Shown } from '../colours';
import { decide, drawnAt, EMPTY, sight, type Gesture, type Grasp, type Scene } from '../hand';
import { Rewind } from '../icons';
import { computeLayout, keepOut, NO_FITTINGS, SLIDE, type Layout, type Placed, type Rect, type Tray } from '../layout';
import { dealtBy, useNet } from '../net';
import { calm, lookOf, usePrefs } from '../prefs';
import { audible, useSounds, useTraySound } from '../sound';
import { Cards, OVER_FELT, TURN_OVER, type Handles } from '../Table';

/** When a step of a picture has been done. */
export type Done = (you: PlayerState, game: GameState) => boolean;
/** One picture (client/howto/lessons.ts): the cards (`setup`, your hand's set-up code), how much of the table is in it (from the middle down, from your work piles down, or only the row of your nertz pile and stock), and when each of its steps is done, in order. */
export interface Lesson {
  setup: string;
  from: 'middle' | 'work' | 'nertz';
  done: Done[];
}

const YOU = 0;
/** No wider than a phone: the layout is a phone's. */
const WIDEST = 420;
/** The window the layout is made for is this many times as high as it is wide: where a phone's hand is as large as its width lets it be (layout.ts TALL `share`), so the piles are as close as they are in a game. */
const UPRIGHT = 1.82;
/** How high a picture with the middle in it comes out, for its width: `TALLEST.w` of it, and `TALLEST.more`. So that one fits a low window (a phone on its side). */
const TALLEST = { w: 1.14, more: 60, room: 120, least: 240 };
/** Table shown round the part that is in the picture. */
const EDGE = 10;
/** The felt lies this far above your hand: nearer than on a phone, where everyone else's hands want the room. */
const NEAR = 22;

const NOBODY = new Map<string, never>();

/** A round just opened with your hand laid as `setup` says. (The same deal every time; the other hand is never seen.) */
function laid(setup: string): GameState {
  const coded = parseSetup(setup);
  if ('error' in coded) throw new Error(coded.error);
  let seed = 7;
  const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return setUpCoded(openPlay(startCountdown(finishDeal(deal([YOU, 1], rng)))), { ...coded, hands: [coded.hands[0] ?? {}, {}] });
}

/** Your finished pile that is waiting to go to the tray: its slot, or -1 (as clearFirst.tsx `waitingPile`, with no room to ask). */
const waitingPile = (game: GameState): number => (mustClear(game, YOU) ? game.slots.findIndex((pile) => completedBy(pile) === YOU) : -1);

const box = (r: Rect & { rot?: number }): CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h, borderRadius: Math.min(r.w, r.h) * 0.08, rotate: r.rot ? `${r.rot}deg` : undefined });
const down = <T extends { y: number }>(r: T, dy: number): T => ({ ...r, y: r.y + dy });

/** `L` with the middle and everything on it `dy` further down the screen. */
const nearer = (L: Layout, dy: number): Layout => ({
  ...L,
  felt: { ...L.felt, cy: L.felt.cy + dy },
  middle: down(L.middle, dy),
  slots: L.slots.map((r) => r && down(r, dy)),
  slotHit: L.slotHit.map((r) => r && down(r, dy)),
  cards: L.cards.map((c) => (c.pile === 'slot' ? down(c, dy) : c)),
});

/** The round as it is played, the hand, and how many of the picture's steps are done. */
interface Now {
  game: GameState;
  grasp: Grasp;
  step: number;
  /** When the round's clock read 0 (performance clock). */
  since: number;
}
/** The table as it is drawn: the round with a group off the stock dealt out as far as its time has come, and its layout. */
interface Drawn {
  of: GameState;
  dealt: string;
  W: number;
  tray: Tray;
  game: GameState;
  L: Layout;
  byId: Map<string, Placed>;
}

/**
 * `value`, but not before it can be heard: with nothing pressed on the page yet the audio clock is not running, and it
 * starts only as the first press is let go, a moment after what that press did is drawn. So what is heard of a change
 * waits that moment (a second at most), and the first move made on a page opened straight at a picture sounds.
 */
function useHeld<T>(value: T): T {
  const held = useRef(value);
  const tries = useRef(0);
  const [, again] = useReducer((n: number) => n + 1, 0);
  const wait = value !== held.current && !audible() && tries.current < 25;
  useEffect(() => {
    if (!wait) return;
    const t = setTimeout(() => (tries.current++, again()), 40);
    return () => clearTimeout(t);
  });
  if (!wait) {
    held.current = value;
    tries.current = 0;
  }
  return held.current;
}

/** A picture, and over it what to do (`steps`, a line for each of the lesson's `done`: client/howto/HowTo.tsx). */
export function Demo({ setup, from, done, steps }: Lesson & { steps: string[] }) {
  const prefs = usePrefs();
  const frame = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const handles = useRef<Handles>(new Map()).current;
  const [W, setW] = useState(0);
  useLayoutEffect(() => {
    const el = frame.current!;
    // (No wider than leaves the whole picture in sight at once: on a phone on its side the slip is low.)
    const measure = () => setW(Math.floor(Math.min(WIDEST, el.clientWidth, Math.max(TALLEST.least, (window.innerHeight - TALLEST.room - TALLEST.more) / TALLEST.w))));
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  const fresh = (): Now => ({ game: laid(setup), grasp: EMPTY, step: 0, since: performance.now() });
  /** As it is now: a gesture is decided on this, not on what was last drawn. */
  const now = useRef<Now>(null);
  now.current ??= fresh();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  /** The tray stands slid out while a pile let go into it lands and turns over (as Table.tsx's `opened`, 'landing'). */
  const [landing, setLanding] = useState(false);
  useEffect(() => {
    if (!landing) return;
    const t = setTimeout(() => setLanding(false), TURN_OVER().duration * 1000);
    return () => clearTimeout(t);
  }, [landing]);

  const clock = () => performance.now() - now.current!.since;
  /** The steps done, the round being `game`: each in its turn, and none undone by what is played after. */
  const stepAt = (step: number, game: GameState): number => {
    while (step < done.length && done[step]!(game.players[YOU]!, game)) step++;
    return step;
  };

  const kept = useRef<Drawn>(null);
  /** The table to draw and to aim at (kept while nothing of it changes). */
  const table = (): Drawn => {
    const { game: of, grasp } = now.current!;
    const mine = of.players[YOU]!;
    const seen = mine.draw ? dealtBy(mine, clock(), mine.draw.at) : mine;
    const dealt = JSON.stringify(seen.draw ?? null);
    const tray: Tray = landing || (!!grasp.hand && grasp.hand.phase !== 'pressed' && grasp.hand.held.k === 'pile') ? 'open' : 'rest';
    const k = kept.current;
    if (k && k.of === of && k.dealt === dealt && k.W === W && k.tray === tray) return k;
    const game = seen === mine ? of : { ...of, players: of.players.map((p) => (p === mine ? seen : p)) };
    const made = computeLayout(W, Math.ceil(W * UPRIGHT), game, YOU, 'live', null, { t: 0, l: 0, r: 0, b: 0 }, [], NO_FITTINGS, [seen], tray);
    const L = nearer(made, made.me!.box.y - NEAR - made.rim - (made.middle.y + made.middle.h));
    return (kept.current = { of, dealt, W, tray, game, L, byId: new Map(L.cards.map((c) => [c.card.id, c])) });
  };
  const sceneOf = (): Scene => {
    const { game, L, byId } = table();
    return {
      game,
      you: YOU,
      L,
      byId,
      live: true,
      playingOut: false,
      frozen: false,
      tapToMove: true, // (in the game a setting, Tap to play; here the picture can be played either way)
      waiting: waitingPile(game),
      looking: false,
      plays: (intent) => applyIntent(now.current!.game, YOU, intent, clock()).ok,
      topsThen: () => game.slots.map((pile) => pile?.cards.at(-1)?.id),
    };
  };

  // A group off the stock: its cards come off one by one and it lands, on the picture's clock.
  const drawing = !!now.current.game.players[YOU]!.draw;
  useEffect(() => {
    if (!drawing) return;
    const id = setInterval(() => {
      const at = now.current!;
      const mine = at.game.players[YOU]!;
      if (mine.draw && !dealtBy(mine, clock(), mine.draw.at).draw) {
        const game = landed(at.game, clock());
        now.current = { ...at, game, step: stepAt(at.step, game) };
      }
      const before = kept.current;
      if (table() !== before || now.current !== at) redraw();
    }, 30);
    return () => clearInterval(id);
  }, [drawing]);

  /** Carries out what hand.ts decides about a gesture, as Table.tsx's `act` does: what it would send is played here, and the cards are taken up, moved with the hand, or let go. */
  const act = (g: Gesture) => {
    const at = now.current!;
    const was = at.grasp.hand;
    const scene = sceneOf();
    const { effects, ...next } = decide(at.grasp, g, scene);
    let game = at.game;
    for (const fx of effects) {
      const intent: Intent | null = fx.k === 'send' ? fx.intent : fx.k === 'deal' ? { k: 'draw' } : null;
      const played = intent && applyIntent(game, YOU, intent, clock());
      if (!played?.ok) continue;
      game = played.state;
      if (intent!.k === 'clear' && was?.phase === 'carried' && !calm()) setLanding(true);
    }
    now.current = { ...at, game, grasp: next, step: game.players[YOU]!.draw ? at.step : stepAt(at.step, game) };
    const d = next.hand;
    if (d && d.phase !== 'pressed') {
      d.ids.forEach((id, i) => {
        const h = handles.get(id);
        const p = drawnAt(d, i);
        h?.x.set(p.x);
        h?.y.set(p.y);
        if (d !== was) h?.take('held', i);
        if (d.held.k === 'card') h?.s.set(d.s);
      });
      const over = d.phase === 'carried' && sight(d, scene).over;
      for (const id of d.ids) handles.get(id)?.o.set(over ? OVER_FELT : 1);
    } else if (was && was.phase !== 'pressed') for (const id of was.ids) handles.get(id)?.settle();
    redraw();
    return d;
  };
  /** A pointer's place on the table the layout made. */
  const at = (e: PointerEvent) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = (e.target as Element).closest('[data-id],[data-stock]');
    const id = el?.getAttribute('data-id');
    const d = act({ k: 'down', pointer: e.pointerId, ...at(e), touch: e.pointerType !== 'mouse', main: e.button === 0, on: !el ? null : id ? { card: id } : 'stock' });
    if (d?.phase === 'pressed' && d.pointer === e.pointerId) e.currentTarget.setPointerCapture(e.pointerId);
  };

  // Your cards as you chose them, as at a table (Table.tsx `myLook`): a back by lot is the one drawn for you at the table you are at.
  const room = useNet().room;
  const drew = room?.players.find((p) => p.id === room.me)?.look.backs;
  const looks = useMemo(() => {
    const chosen = lookOf(prefs);
    return new Map<number, Look>([[YOU, chosen.backs.k === 'lot' ? { ...chosen, backs: drew ?? chosen.backs } : chosen]]);
  }, [prefs, drew]);
  // In your colour on this screen (at a table, yours there), and the other hand's deck in another.
  const { yours } = useContext(Colours);
  const colours = useMemo<Shown>(() => ({ players: {}, seats: BACKS.map((_, i) => (i === YOU ? yours : i <= yours ? i - 1 : i)), yours }), [yours]);
  const drawn = W ? table() : null;
  // Heard as a table is: the round as it is drawn, a room of its own (a new one after a rewind, so that going back is not heard as moves).
  const since = now.current.since;
  const shown = drawn?.game;
  // (Said of it: only what the sounds go by, soundEvents.ts: its code, round, phase, game, seat, timer and players.)
  const heard = useMemo(() => (shown ? ({ code: `howto ${since}`, round: 1, phase: 'playing', game: shown, seat: YOU, timerMs: null, players: [] } as Pick<RoomView, 'code' | 'round' | 'phase' | 'game' | 'seat' | 'timerMs' | 'players'> as RoomView) : null), [shown, since]);
  useSounds(useHeld(heard), true);
  useTraySound(!!drawn && drawn.tray !== 'rest', true);
  const waiting = drawn ? waitingPile(drawn.game) : -1;
  const slots = drawn?.game.slots;
  const cardClass = useCallback(
    (c: Placed): string => {
      const rank = 'rank' in c.card ? c.card.rank : 0;
      const finished = c.pile === 'slot' && completedBy(slots?.[c.at]) !== null;
      if (c.pile === 'tray') return rank === 13 ? 'card aside heap' : 'card aside';
      if (finished) return rank === 1 ? 'card under' : c.at === waiting ? 'card grab' : 'card done';
      if (c.pile === 'slot' || !c.mine || waiting >= 0) return c.pile === 'slot' ? 'card' : 'card hand';
      return c.pile === 'stock' ? 'card hand tap' : c.face === 'up' ? 'card hand grab' : 'card hand';
    },
    [slots, waiting],
  );

  const { step, grasp } = now.current;
  /** What to do, each thing said once the one before it is done; and, once anything is, the way back to the start. */
  const said = (
    <figcaption>
      <ol>
        {steps.slice(0, step + 1).map((s, i) => (
          <li key={i} className={i < step ? 'done' : undefined}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path pathLength={1} d="M4.5 13c1.9 1.5 3.4 3.1 4.7 5C12 12.8 15.3 8.7 19.5 5.5" />
            </svg>
            {s}
          </li>
        ))}
      </ol>
      <button
        type="button"
        className="icon rewind"
        aria-label="Start again"
        data-tip="Start again"
        disabled={step === 0}
        onClick={() => {
          now.current = fresh();
          setLanding(false);
          redraw();
        }}
      >
        <Rewind />
      </button>
    </figcaption>
  );
  if (!drawn) return <figure className="lesson" ref={frame}>{said}</figure>;

  const { game, L, byId, tray } = drawn;
  const me = L.me!;
  const mine = game.players[YOU]!;
  const hand = grasp.hand && grasp.hand.phase !== 'pressed' ? grasp.hand : null;
  const see = hand?.phase === 'carried' ? sight(hand, sceneOf()) : null;
  const carrying = hand?.held.k === 'pile';
  const placing = hand?.held.k === 'card' && hand.held.ace;
  const aimed = see?.pile ?? see?.felt?.rect;
  /** The part of the table in the picture: from the felt and its rim, from your work piles, or from the row of your nertz pile, down to the foot of your hand. */
  const top = (from === 'middle' ? L.middle.y - L.rim : from === 'work' ? me.box.y : me.nertz.y) - EDGE;
  const upper = from !== 'nertz';

  return (
    <figure className="lesson" ref={frame}>
      {said}
      <div
        className={`demo${hand ? ' dragging' : ''}`}
        style={{ width: W, height: me.box.y + me.box.h + EDGE - top }}
        onPointerDown={onPointerDown}
        onPointerMove={(e) => void act({ k: 'move', pointer: e.pointerId, ...at(e) })}
        onPointerUp={(e) => void act({ k: 'up', pointer: e.pointerId, ...at(e), touch: e.pointerType !== 'mouse' })}
        onPointerCancel={(e) => void act({ k: 'cancel', pointer: e.pointerId })}
      >
        <div className="stage" ref={stage} style={{ top: -top, width: W }}>
          {from === 'middle' && <div className={`felt${placing ? ' placing' : ''}`} style={{ left: L.middle.x, top: L.middle.y, width: L.middle.w, height: L.middle.h, '--corner': `${TABLE.corner * L.felt.u}px`, '--rim': `${L.rim}px`, '--tilt-room': `${tiltRoom(game.players.length, game.roomy) * L.felt.u}px` } as CSSProperties} />}
          {L.slots.map((slot, i) => {
            if (!slot) return null;
            const yours = i === waiting && !(carrying && hand!.held.k === 'pile' && hand!.held.slot === i);
            return (
              <div key={i} className={`slot centre${yours ? ' yours' : ''}`} style={box(slot)}>
                {yours && <em>Drag to tray</em>}
              </div>
            );
          })}
          {upper && (
            <motion.div
              className={`tray${tray !== 'rest' ? ' open' : waiting >= 0 ? ' wanted' : ''}${see?.tray ? ' hot' : ''}`}
              style={{ borderRadius: box(L.trayNow).borderRadius, '--rail-w': `${L.trayRail}px` } as CSSProperties}
              initial={false}
              animate={{ left: L.trayNow.x, top: L.trayNow.y, width: L.trayNow.w, height: L.trayNow.h }}
              transition={calm() ? { duration: 0 } : SLIDE}
            />
          )}
          <div className="slot" style={box(me.nertz)} />
          {upper && me.workAt.map((w, i) => <div key={i} className="slot" style={box(w)} />)}
          <div className={`slot stock${mine.stock.length === 0 && mine.waste.length > 0 ? ' turn' : ''}`} data-stock="" style={box(me.stockPad)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 12a7 7 0 0 1 12-5l2-2v6h-6l2.3-2.3A4.6 4.6 0 0 0 7.4 12ZM19 12a7 7 0 0 1-12 5l-2 2v-6h6l-2.3 2.3A4.6 4.6 0 0 0 16.6 12Z" />
            </svg>
          </div>
          <div className="slot" style={box(me.waste)} />
          {me.nertzCount > 0 && (
            <b className="count" style={{ left: me.count.x, top: me.count.y, '--d': `${me.count.d}px` } as CSSProperties}>
              {me.nertzCount}
            </b>
          )}
          {carrying && <div className={`ring${see?.tray ? ' hot' : ''}`} style={box(L.trayOpen)} />}
          {placing && L.slots.map((slot, i) => slot && <div key={i} className="keepout" style={box(keepOut(L, slot, game.players.length, game.roomy))} />)}
          {aimed && <div className={`landing${see?.pile ? ' pile' : see?.felt?.ok ? '' : ' no'}`} style={{ ...box(aimed), borderRadius: see?.pile ? aimed.w / 15 : undefined }} />}
          <Colours value={colours}>
            <Cards cards={L.cards} game={game} byId={byId} before={null} reburied={NOBODY} deck={NOBODY} looks={looks} prefs={prefs} replay={0} replaying={false} results={false} stage="live" tray={tray} cardClass={cardClass} handles={handles} />
          </Colours>
        </div>
      </div>
    </figure>
  );
}
