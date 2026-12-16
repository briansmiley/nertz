// A picture of How to Play that is played, not looked at: a piece of a phone's table with one move to make on it.
// Nothing of the game is written again for it. The cards are laid out as a set-up code says (shared/setups.ts, the
// `?setup=` of "Trying things out"), in a round of the engine's own; where they lie is the layout's (client/layout.ts,
// for a phone held upright as wide as the picture, your hand alone at the table), of which only the part with the
// move in it is shown; a press, a drag and a tap do what client/hand.ts decides; and what that sends is played by the
// engine (`applyIntent`), so a move the game refuses is refused here. Only the drawing of a card is this file's own:
// Table.tsx's is tied to its table (the line, the deal, everyone else's hands), and too much for a picture.
import { memo, useLayoutEffect, useReducer, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { applyIntent, completedBy, deal, finishDeal, landed, mustClear, openPlay, startCountdown } from '../../shared/engine';
import { shownBack, type Back, type Deck } from '../../shared/protocol';
import { parseSetup, setUpCoded } from '../../shared/setups';
import { TABLE, tiltRoom } from '../../shared/table';
import type { GameState, Intent, Suit } from '../../shared/types';
import { backOf, CARD_W, Face } from '../cards/Face';
import { useBackColour } from '../colours';
import { decide, drawnAt, EMPTY, sight, type Gesture, type Grasp, type Scene } from '../hand';
import { computeLayout, drawnMini, keepOut, NO_FITTINGS, type Layout, type Placed, type Rect } from '../layout';
import { lookOf, seenLook, usePrefs } from '../prefs';

/** One picture: what to do (`say`), the cards (`setup`, your hand's set-up code), whether the middle is in it, and when the move has been made. */
export interface Lesson {
  say: string;
  setup: string;
  middle: boolean;
  done: (you: GameState['players'][number], game: GameState) => boolean;
}

const YOU = 0;
/** No wider than a phone: the layout is a phone's. */
const WIDEST = 420;
/** The window the layout is made for is this many times as high as it is wide: just upright enough to be a phone's (layout.ts `isTall`). */
const UPRIGHT = 1.2;
/** What the window keeps of its height from a picture: the slip's edges, and the line that says what to do. */
const ROOM = 130;
/** Felt shown round the part of the table that is in the picture. */
const EDGE = 12;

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

interface CardProps {
  id: string;
  suit: Suit | undefined;
  rank: number | undefined;
  x: number;
  y: number;
  s: number;
  z: number;
  rot: number;
  up: boolean;
  held: boolean;
  cls: string;
  deck: Deck;
  night: boolean;
  four: boolean;
  back: Back | null;
  bare: boolean;
  colour: string;
}

/** A card as the table draws it (cards.css), moved by a transition, not by Table.tsx's motion values. */
const Card = memo(function Card(p: CardProps) {
  const mini = drawnMini(p.s * CARD_W);
  return (
    <div className={p.cls} data-id={p.id} style={{ transform: `translate(${p.x}px, ${p.y}px) scale(${p.s})`, zIndex: p.z, transition: p.held ? 'none' : undefined }}>
      <div className="flip" data-side={p.up ? 'front' : 'back'} style={{ transform: p.rot ? `rotate(${p.rot}deg)` : undefined }}>
        <div className="front">{p.suit && p.rank ? <Face suit={p.suit} rank={p.rank} mini={mini} deck={p.deck} night={p.night} four={p.four} /> : null}</div>
        <div {...backOf(p.colour, p.back, p.bare, mini)} />
      </div>
    </div>
  );
});

export function Demo({ say, setup, middle, done }: Lesson) {
  const prefs = usePrefs();
  const backColour = useBackColour();
  const frame = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(0);
  useLayoutEffect(() => {
    const el = frame.current!;
    // (No wider than leaves the whole picture in sight at once: on a phone on its side the slip is low.)
    const measure = () => setW(Math.floor(Math.min(WIDEST, el.clientWidth, (window.innerHeight - ROOM) / UPRIGHT)));
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  /** The round and the hand, as they are now: a gesture is decided on these, not on what was last drawn. */
  const now = useRef<{ game: GameState; grasp: Grasp }>(null);
  now.current ??= { game: laid(setup), grasp: EMPTY };
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const { game, grasp } = now.current;

  /** The table laid out for `game` (kept while neither it nor the picture's width changes), the tray slid out to meet a finished pile in hand. */
  const kept = useRef<{ game: GameState; W: number; open: boolean; L: Layout; byId: Map<string, Placed> }>(null);
  const tableOf = ({ game, grasp }: { game: GameState; grasp: Grasp }) => {
    const open = !!grasp.hand && grasp.hand.phase !== 'pressed' && grasp.hand.held.k === 'pile';
    const k = kept.current;
    if (k && k.game === game && k.W === W && k.open === open) return k;
    const L = computeLayout(W, Math.ceil(W * UPRIGHT), game, YOU, 'live', null, { l: 0, r: 0, b: 0 }, [], NO_FITTINGS, [game.players[YOU]!], open ? 'open' : 'rest');
    return (kept.current = { game, W, open, L, byId: new Map(L.cards.map((c) => [c.card.id, c])) });
  };
  const sceneOf = (at: { game: GameState; grasp: Grasp }): Scene => ({
    game: at.game,
    you: YOU,
    L: tableOf(at).L,
    byId: tableOf(at).byId,
    live: true,
    playingOut: false,
    frozen: false,
    tapToMove: true, // (in the game a setting, Tap to play; here the picture can be played either way)
    waiting: waitingPile(at.game),
    looking: false,
    plays: (intent) => applyIntent(at.game, YOU, intent).ok,
    topsThen: () => at.game.slots.map((pile) => pile?.cards.at(-1)?.id),
  });

  /** Carries out what hand.ts decides about a gesture: what it would send is played here, at once (a group off the stock is down at once too). */
  const act = (g: Gesture) => {
    const { effects, ...next } = decide(now.current!.grasp, g, sceneOf(now.current!));
    let game = now.current!.game;
    for (const fx of effects) {
      const intent: Intent | null = fx.k === 'send' ? fx.intent : fx.k === 'deal' ? { k: 'draw' } : null;
      const played = intent && applyIntent(game, YOU, intent);
      if (played?.ok) game = landed(played.state, Infinity);
    }
    now.current = { game, grasp: next };
    redraw();
    return next.hand;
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

  if (!W) return <figure className="lesson" ref={frame} />;
  const { L } = tableOf(now.current);
  const me = L.me!;
  const mine = game.players[YOU]!;
  const hand = grasp.hand && grasp.hand.phase !== 'pressed' ? grasp.hand : null;
  const see = hand?.phase === 'carried' ? sight(hand, sceneOf(now.current)) : null;
  const waiting = waitingPile(game);
  const finished = (slot: number) => completedBy(game.slots[slot]) !== null;
  const placing = hand?.held.k === 'card' && hand.held.ace;
  const landing = see?.pile ?? see?.felt?.rect;
  /** The part of the table in the picture: from the felt (or from your hand) down to the foot of your hand. */
  const top = (middle ? L.middle.y : me.box.y) - EDGE;
  const made = done(mine, game);
  const look = lookOf(prefs);
  const again = () => {
    now.current = { game: laid(setup), grasp: EMPTY };
    redraw();
  };

  return (
    <figure className={`lesson${made ? ' made' : ''}`} ref={frame}>
      <figcaption>
        <span>{say}</span>
        {made && (
          <button type="button" className="quiet" onClick={again}>
            Again
          </button>
        )}
      </figcaption>
      <div
        className={`demo${hand ? ' dragging' : ''}`}
        style={{ width: W, height: me.box.y + me.box.h + EDGE - top }}
        onPointerDown={onPointerDown}
        onPointerMove={(e) => void act({ k: 'move', pointer: e.pointerId, ...at(e) })}
        onPointerUp={(e) => void act({ k: 'up', pointer: e.pointerId, ...at(e), touch: e.pointerType !== 'mouse' })}
        onPointerCancel={(e) => void act({ k: 'cancel', pointer: e.pointerId })}
      >
        <div className="stage" ref={stage} style={{ top: -top, width: W }}>
          {middle && <div className={`felt${placing ? ' placing' : ''}`} style={{ left: L.middle.x, top: L.middle.y, width: L.middle.w, height: L.middle.h, '--corner': `${TABLE.corner * L.felt.u}px`, '--tilt-room': `${tiltRoom(game.players.length, game.roomy) * L.felt.u}px` } as CSSProperties} />}
          {L.slots.map((slot, i) => {
            if (!slot) return null;
            const yours = i === waiting && !(hand?.held.k === 'pile' && hand.held.slot === i);
            return (
              <div key={i} className={`slot centre${yours ? ' yours' : ''}`} style={box(slot)}>
                {yours && <em>Drag to tray</em>}
              </div>
            );
          })}
          <div className={`tray${hand?.held.k === 'pile' ? ' open' : waiting >= 0 ? ' wanted' : ''}${see?.tray ? ' hot' : ''}`} style={{ ...box(L.trayNow), '--rail-w': `${L.trayRail}px` } as CSSProperties} />
          <div className="slot" style={box(me.nertz)} />
          {me.workAt.map((w, i) => (
            <div key={i} className="slot" style={box(w)} />
          ))}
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
          {placing && L.slots.map((slot, i) => slot && <div key={i} className="keepout" style={box(keepOut(L, slot, game.players.length, game.roomy))} />)}
          {landing && <div className={`landing${see?.pile ? ' pile' : see?.felt?.ok ? '' : ' no'}`} style={{ ...box(landing), borderRadius: see?.pile ? landing.w / 15 : undefined }} />}
          {L.cards.map((c) => {
            const i = hand ? hand.ids.indexOf(c.card.id) : -1;
            const p = i >= 0 ? drawnAt(hand!, i) : c;
            const rank = 'rank' in c.card ? c.card.rank : undefined;
            const onTable = c.pile === 'slot' || c.pile === 'tray';
            let cls = 'card';
            if (c.pile === 'tray') cls += rank === 13 ? ' aside heap' : ' aside';
            else if (c.pile === 'slot' && finished(c.at)) cls += rank === 1 ? ' under' : c.at === waiting ? ' grab' : ' done';
            else if (c.mine && waiting < 0) cls += c.pile === 'stock' ? ' tap' : c.face === 'up' ? ' grab' : '';
            const seen = seenLook(prefs, look, onTable ? 'table' : 'yours');
            return (
              <Card
                key={c.card.id}
                id={c.card.id}
                suit={'suit' in c.card ? c.card.suit : undefined}
                rank={rank}
                x={p.x}
                y={p.y}
                s={i >= 0 && hand!.held.k === 'card' ? hand!.s : c.s}
                z={i >= 0 ? 9600 + i : c.z}
                rot={c.rot}
                up={c.face === 'up'}
                held={i >= 0}
                cls={cls}
                deck={seen.deck}
                night={seen.night}
                four={prefs.fourColour}
                back={shownBack(look.backs)}
                bare={look.bare}
                colour={backColour(c.card.owner)}
              />
            );
          })}
        </div>
      </div>
    </figure>
  );
}
