// The table: every card on one absolutely-positioned layer (see layout.ts),
// plus the hand. All game logic is in shared/engine, and what a press, a move,
// a release or a tap does is decided in hand.ts; this file listens to the
// pointer, sends the intents and moves the card elements.
//
// Other players' cards move here too, while they are still in their hands:
// each dragging client reports where its card is (`drag` messages, about 18 a
// second), and `tick` below glides the very same card element after those
// reports until the snapshot that ends the hold lets it land or go home.
import { animate, m, useMotionValue, useMotionValueEvent, type MotionValue } from 'motion/react';
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { beforeStart, calledBy, completedBy, DEAL, DEAL_MS, GRACE_MS, grab, hasSay, inGrace, isHidden, isLive, plays, reburiedSince, reshuffledSince, wentOut, whereabouts } from '../shared/engine';
import { PLAIN_LOOK, shownBack, type Back, type Deck, type DragAt, type Look } from '../shared/protocol';
import { offFelt, TABLE, type Pt } from '../shared/table';
import type { GameState, PlayerView, RoomView, Suit } from '../shared/types';
import { backOf, nameColour, CARD_H, CARD_W, Face, warm } from './cards/Face';
import { useBackColour } from './colours';
import { clearedAt, FAST, Finale, finaleSteps, gatherTurns, planFinale, sortings, turnsOf } from './Finale';
import { aloftAt, computeLayout, countBox, inside, countdownTop, dealOrder, dealWait, drawnMini, MOTION, nertzCanWait, onCanvas, SLIDE, TAG_H, TAG_SIDE_W, tagOf, trayOf, undealt, type Placed, type Rect, type Seat, type Showing, type Stage, type Tray } from './layout';
import { clockAt, fitting, linesAt, measure, nameAt, pillsAt, skipAt, useFittings } from './fittings';
import { useWindow } from './viewport';
import { nag, send, useClearFirst } from './clearFirst';
import { decide, drawnAt, EMPTY, reporter, sight, TAKE_MS, type Gesture, type Grasp, type Hand, type Held, type InHand, type Scene } from './hand';
import { inHand, levelOf, mover, moving, whoseOf, IN_PILE, type Doing, type Whose } from './level';
import { Opening, Resuming } from './Opening';
import { dealt, onItsWay } from './glide';
import { ending, handsAt, leftAt, type Onward, seatedAt, stageOf, stepAtMount, unrevealed } from './stage';
import { setSpace, setUnrevealed } from './social';
import { useFeed, useSlide } from './feed';
import { useAids } from './aids';
import { BotWait } from './BotSight';
import { onDrag, onSnipe, pause, playable, post, pressStock, useNet, useReach } from './net';
import { openCorner, sheetUp, useCorner } from './Menu';
import { Clock, usePlayedPast } from './Clock';
import { Chair, FastForward } from './icons';
import { ballot, canResume, pauseKeyAction, perform, standing } from './actions';
import { useDismiss } from './dismiss';
import { usePicture } from './picture';
import { AskKick, AskStandUp, Name } from './Host';
import { Follow, YouGuest } from './Profile';
import { onwardSays } from './Sheet';
import { usePeople } from './account';
import { useHotkey } from './hotkey';
import { calm, lookOf, seenLook, setPrefs, usePrefs, type Prefs } from './prefs';
import { beaten, hush, sniped as snipeSound, stage as stageSound, useTraySound } from './sound';
import { clamp, smoothstep, written } from '../shared/numbers';
import { pastTops } from '../shared/tops';

// Durations are asked for at the moment of use: reduced motion (`calm`, see prefs.ts) can be switched while playing.
const MOVE = () => ({ duration: calm() ? 0 : MOTION.move, ease: 'easeOut' }) as const;
const FLIP = () => ({ duration: calm() ? 0 : MOTION.flip, ease: 'easeInOut' }) as const;
/** A finished pile turning over into the tray: slow enough to be seen as a stack turned over. The tray waits for it (`opened`). */
const TURN_OVER = () => ({ duration: calm() ? 0 : 0.45, ease: 'easeInOut' }) as const;
/** Turning the middle face-down at the end of a round is slower: it is a moment, not a move. Both it and `RUFFLED` go `pace` times as fast (Finale.tsx `FAST`). */
const TURN = (pace: number) => ({ duration: calm() ? 0 : 0.42 / pace, ease: 'easeInOut' }) as const;
/**
 * The middle's piles loosening at the end of a round ('ruffle'): a beat after the call, then unhurried, the cards
 * easing out from under one another. The stage gives a beat more before they turn over (Finale.tsx `TIMING.ruffle`).
 */
const RUFFLE = { delay: 0.25, duration: 0.75 };
const RUFFLED = (pace: number) => ({ duration: calm() ? 0 : RUFFLE.duration / pace, delay: calm() ? 0 : RUFFLE.delay / pace, ease: 'easeInOut' }) as const;
/** The tray sliding out or back, and its piles with it (`SLIDE`). */
const SLID = () => ({ duration: calm() ? 0 : SLIDE.duration, ease: SLIDE.ease });
/**
 * A card turned up by your own move before its face has come (`unseen`): a soft spring draws it towards EDGE (degrees;
 * 180 is face-down, 90 edge-on), ever slower, its back still showing. When the face comes a stiff spring carries it on
 * from there, at the speed it had; if the move is refused it settles back down.
 */
const EDGE = 100;
const UNSEEN = () => (calm() ? { duration: 0 } : ({ type: 'spring', stiffness: 120, damping: 30 } as const));
const FINISH = () => (calm() ? { duration: 0 } : ({ type: 'spring', stiffness: 500, damping: 45 } as const));
const turnedTo = (face: Showing): number => (face === 'up' ? 0 : face === 'unseen' && !calm() ? EDGE : 180);
/** How a card turns from showing `was` to showing `face`: the one place that is decided. */
const turnOf = (was: Showing, face: Showing, slow: boolean, pace: number, tray: boolean) => (slow ? TURN(pace) : face === 'unseen' ? UNSEEN() : was === 'unseen' && face === 'up' ? FINISH() : tray && face === 'down' ? TURN_OVER() : FLIP());
/**
 * A card reburied before play (`reburiedSince`) does not cross between the stock and a work pile. It goes from where it
 * lay (`Ghost`) and comes into its new place, each at the level it lies at, so never over the face-up cards: at a work
 * pile sliding `slide` card heights out from behind the pile or in from there, fading as it goes; at the stock, only
 * fading. With reduced motion it only fades.
 */
const REBURY = { slide: 0.2, out: 0.14, in: 0.2 } as const;
const REBURY_OUT = () => ({ duration: REBURY.out, ease: 'easeIn' }) as const;
const REBURY_IN = () => ({ duration: REBURY.in, ease: 'easeOut' }) as const;
/** How long someone else's card takes to cross `far` px of the table. */
const crossing = (far: number) => ({ duration: Math.min(0.45, 0.16 + far / 2400), ease: 'easeInOut' }) as const;
/** How long the mouse has to rest on one of your work piles before it fans out in full: sweeping across them does nothing. */
const PEEK_MS = 380;
/**
 * Which way a reburied card slides at the place `c` (`REBURY`): at a work pile, out from behind it, along the way it
 * fans and away from its face-up cards (from its top card to `c`); at the stock not at all.
 */
function behind(c: Placed, game: GameState, byId: ReadonlyMap<string, Placed>): Pt {
  const top = c.pile === 'work' ? byId.get(game.players.find((p) => p.seat === c.card.owner)?.work[c.at]?.cards.at(-1)?.id ?? '') : undefined;
  if (!top || calm()) return { x: 0, y: 0 };
  const d = REBURY.slide * CARD_H * c.s;
  const len = Math.hypot(c.x - top.x, c.y - top.y);
  return len < 0.5 ? { x: 0, y: -d } : { x: ((c.x - top.x) / len) * d, y: ((c.y - top.y) / len) * d };
}

/** Someone else's card in the air: see-through, so it never hides a pile it passes over. */
const ALOFT = 0.58;
/** Your own card while it is over the felt: the pile underneath shows through. */
const OVER_FELT = 0.74;
/**
 * Someone else's card over the felt is first drawn on its way from their hand, as this window seats them, to the pile
 * it is going to; after this long over the felt (ms; sooner for an Ace, which has no pile to go by) it moves over to
 * where it really is, taking `fade` ms, and stays there while it is over the felt.
 */
const REAL_AFTER = { card: 600, ace: 150, fade: 800 } as const;
/** How quickly another player's card closes on the last place it was reported at (ms to cover about two thirds of the way). */
const GLIDE_MS = 80;
/** A report older than this is not where the card is any more: it stays put until a fresh one comes. */
const STALE_MS = 600;
/** "A", "A and B", "A, B and C". */
const andList = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// ---------------------------------------------------------------- one card

interface Handle {
  x: MotionValue<number>;
  y: MotionValue<number>;
  s: MotionValue<number>;
  /** Opacity. */
  o: MotionValue<number>;
  /** Tilt, degrees. */
  r: MotionValue<number>;
  /** Into a hand, yours ('held') or someone else's ('carried'), as the `i`th card in it: from here on whoever has it says where it is, not the layout. (`from`: where it lay, to be seen coming from there.) */
  take(k: 'held' | 'carried', i: number, from?: Pt): void;
  /** Out of the hand: animate to wherever the layout currently wants this card. */
  settle(): void;
}

/** A card tilted `rot` degrees and turned `turn` degrees about its own upright, as a flat transform (no third dimension: see `CardView`). */
const flat = (rot: number, turn: number): string => {
  const w = Math.abs(Math.cos((turn * Math.PI) / 180));
  return `${rot ? `rotate(${rot}deg) ` : ''}${w > 0.9995 ? '' : `scaleX(${w < 0.001 ? 0.001 : w})`}` || 'none';
};

/**
 * A card that lies on the stock when the deal is first seen: where it lies, how many cards under it are dealt after it,
 * when it is dealt (null: it stays, the stock's own), and when it is seen (it shows no edge till the card over it has
 * gone; 0: from the start), on the performance clock.
 */
interface Dealt {
  x: number;
  y: number;
  under: number;
  leaves: number | null;
  seen: number;
}

/** Lets the drag code move card elements directly, without re-rendering React on every pointer event. */
type Handles = Map<string, Handle>;

interface CardProps {
  id: string;
  owner: number;
  suit: Suit | undefined;
  rank: number | undefined;
  x: number;
  y: number;
  s: number;
  /** What its size is times to pick its drawing by (`Placed.as`): 1 but for a tray's pile that has come out. */
  as: number;
  z: number;
  /** Tilt, degrees. */
  rot: number;
  /** Whose the place it lies in is: one of your own piles, someone else's, or the table's. */
  whose: Whose;
  face: Showing;
  /** The faces of the deck this card came from, and whether they are dark: its owner's choice (`Look`). */
  deck: Deck;
  night: boolean;
  /** In four colours, as you see every card (prefs.ts `fourColour`). */
  four: boolean;
  /** And its backs: null for a back by lot not drawn yet. */
  back: Back | null;
  bare: boolean;
  slow: boolean;
  /** The pace the round's end plays at (Finale.tsx `FAST`): `slow` and `ruffle` go by it. */
  pace: number;
  /** A centre card loosening at the round's end ('ruffle'): it goes at that pace (`RUFFLED`). */
  ruffle: boolean;
  /** A card of a pile in the tray, until it comes out at the round's end: it moves with the tray as it slides (`SLIDE`). */
  slide: boolean;
  /** The pile it lies in. */
  pile: string;
  cls: string;
  handles: Handles;
  /** Whether and when it is dealt is read once, when the card first appears: later snapshots, reconnects and re-renders never deal it again. */
  deal: Dealt | undefined;
  /** Reburied into the place it now lies in (`REBURY`): where it comes in from, off that place, and how far its hand has moved to another place round the table meanwhile (px). */
  rebury: { off: Pt; far: number } | undefined;
  /** Where it is first drawn, if not where it lies (`Placed.from`): it moves from there to its place as it appears. */
  from: { x: number; y: number; rot: number } | undefined;
}

/** A card's props for how it looks, each a value of its own: a snapshot brings new looks, and a card is drawn again only if its own has changed. */
const drawn = (look: Look): Pick<CardProps, 'deck' | 'night' | 'back' | 'bare'> => ({ deck: look.deck, night: look.night, back: shownBack(look.backs), bare: look.bare });

const CardView = memo(function CardView(p: CardProps) {
  const backColour = useBackColour();
  const dealt = useRef(p.deal).current;
  /** What it is doing: in the deck until it is dealt, if it was in one when it first appeared (it is dealt once). */
  const doing = useRef<Doing>(dealt && dealt.leaves !== null ? { k: 'deck', under: dealt.under, by: p.whose } : IN_PILE);
  const start = dealt ? null : p.from;
  const x = useMotionValue(dealt?.x ?? start?.x ?? p.x);
  const y = useMotionValue(dealt?.y ?? start?.y ?? p.y);
  const s = useMotionValue(p.s);
  const z = useMotionValue(levelOf(p.z, doing.current));
  const r = useMotionValue(start?.rot ?? p.rot);
  const o = useMotionValue(dealt?.seen ? 0 : 1);
  const goal = useRef(start ? { ...start, s: p.s, z: p.z } : { x: p.x, y: p.y, s: p.s, z: p.z, rot: p.rot });
  const whose = useRef(p.whose);
  const pile = useRef(p.pile);
  const flight = useRef(0);
  const faceWas = useRef(p.face);
  /**
   * Drawn in large print: by the size it is drawn at right now (`s`), not the size the layout gives it or whose hand it
   * is in (`drawnMini`). React hears of it only when that changes, not on every frame.
   */
  const [mini, setMini] = useState(() => drawnMini(p.s * p.as * CARD_W));
  useMotionValueEvent(s, 'change', (v) => setMini((was) => drawnMini(v * p.as * CARD_W, was)));
  const el = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  /**
   * How far it is turned over, degrees (0 face-up, 180 face-down). With no perspective on the table a card turned
   * about its own upright is just that card drawn narrower, so it is drawn flat: one side at a time, as wide as the
   * turn leaves it (`flat`). Written to the element directly; React does not hear of it.
   */
  const turn = useMotionValue(turnedTo(p.face));
  const flipEl = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const write = () => {
      const f = flipEl.current;
      if (!f) return;
      const t = turn.get();
      f.style.transform = flat(r.get(), t);
      const side = t > 90 ? 'back' : 'front';
      if (f.dataset.side !== side) f.dataset.side = side;
    };
    write();
    const offs = [r.on('change', write), turn.on('change', write)];
    return () => offs.forEach((off) => off());
  }, [r, turn]);
  // A turn starts when the face changes and runs to the end: `slow` only picks its pace at the start, so a change of
  // `slow` alone neither restarts nor stops a turn that is under way.
  const turnedWas = useRef(p.face);
  const slow = useRef(p.slow);
  slow.current = p.slow;
  const pace = useRef(p.pace);
  pace.current = p.pace;
  const slide = useRef(p.slide);
  slide.current = p.slide;
  useEffect(() => {
    if (turnedWas.current === p.face) return;
    const was = turnedWas.current;
    turnedWas.current = p.face;
    const move = animate(turn, turnedTo(p.face), turnOf(was, p.face, slow.current, pace.current, slide.current));
    return () => move.stop();
  }, [p.face, turn]);
  const leaves = dealt?.leaves ?? 0;
  const seen = dealt?.seen ?? 0;

  /** The card takes up something else, or the layout has it lie at another level: the one place its level is set. */
  const be = useCallback((d: Doing) => {
    doing.current = d;
    z.set(levelOf(goal.current.z, d));
  }, [z]);

  /**
   * A finished pile turned over on its way into the tray, read as one stack: its cards stay in the order they were in,
   * the King on top (`turning`, see `levelOf`), until they are past edge-on, and then lie in the order they will lie in,
   * the Ace's back on top (`then`). Each card goes by its own turn, and the King and the Ace under it set out together
   * (layout.ts draws both), so they change places on the same frame.
   */
  const overturn = useCallback((by: Whose, then: Doing) => {
    if (calm() || turn.get() > 90) return be(then);
    const n = flight.current;
    be({ k: 'turning', by });
    let done = false;
    const off = turn.on('change', (t) => {
      if (done || t <= 90) return;
      done = true;
      queueMicrotask(off); // (not while the turn is telling its listeners: the next one would be missed, motion's `notify`)
      if (flight.current === n && doing.current.k === 'turning') be(then);
    });
  }, [be, turn]);

  /** Moves it to where the layout wants it, and has it lie in its pile once it is there. */
  const fly = useCallback((move: { duration: number; delay?: number } = p.ruffle ? RUFFLED(p.pace) : p.slow ? TURN(p.pace) : MOVE(), veiled = false, passing = false) => {
    const g = goal.current;
    const n = ++flight.current;
    if (veiled) o.set(ALOFT);
    // Somebody else's card crossing the table is not in the pointer's way either (styles/cards.css `.card[data-passing]`).
    if (passing) el.current?.setAttribute('data-passing', '');
    else el.current?.removeAttribute('data-passing');
    animate(x, g.x, move);
    animate(y, g.y, move);
    animate(s, g.s, move);
    // Someone else's card crossing the table comes upright as it leaves their hand, not as it lands: a hand at the
    // side of the table is turned to face it, and a card on its way to the middle is read by whoever is watching.
    animate(r, g.rot, passing ? { ...move, duration: move.duration * 0.3 } : move);
    setTimeout(() => {
      if (flight.current !== n) return;
      be(IN_PILE);
      setMini(drawnMini(s.get() * p.as * CARD_W)); // at rest, just what its size says
      o.set(1); // landed: solid again, whatever it was in the air
      el.current?.removeAttribute('data-passing');
    }, ((move.delay ?? 0) + move.duration) * 1000 + 30);
  }, [x, y, s, r, o, be, p.slow, p.ruffle, p.pace, p.as]);

  /**
   * To wherever the layout wants it. Your own cards snap to it. Anyone else's card that has some way to go (a
   * bot's, a click, a lost report, or one let go before it was drawn where it really was) crosses the table at a
   * pace the eye can follow, see-through while it is in the air.
   */
  const go = useCallback((own: boolean) => {
    const g = goal.current;
    const far = Math.hypot(x.get() - g.x, y.get() - g.y);
    if (own || p.slow || calm() || far < 4) fly();
    else fly(crossing(far), far > 2.5 * CARD_W * g.s, true);
  }, [fly, x, y, p.slow]);

  useEffect(() => {
    const was = goal.current;
    const by = mover(whose.current, p.whose);
    const from = pile.current;
    const arrived = first.current;
    first.current = false;
    goal.current = { x: p.x, y: p.y, s: p.s, z: p.z, rot: p.rot };
    whose.current = p.whose;
    pile.current = p.pile;
    if (inHand(doing.current)) return; // settles when it is let go
    if (doing.current.k === 'deck') {
      // If the window was resized it stays with the deck, and is dealt to its new place in its turn.
      if (p.deal) [x, y, s].forEach((v, i) => v.set([p.deal!.x, p.deal!.y, p.s][i]!));
      setMini(drawnMini(s.get() * p.as * CARD_W));
      return;
    }
    if (p.rebury && (arrived || from !== p.pile)) {
      // Reburied: into its new place from just behind it, lying in it all the while (it left the old one as a `Ghost`).
      // If its hand is moving to another place round the table, once the hand is there.
      const { off, far } = p.rebury;
      const wait = far < 4 ? 0 : by === 'yours' || calm() ? MOVE().duration : crossing(far).duration;
      flight.current++;
      be(IN_PILE);
      x.set(p.x + off.x);
      y.set(p.y + off.y);
      s.set(p.s);
      r.set(p.rot);
      o.set(0);
      el.current?.removeAttribute('data-passing');
      for (const [v, to] of [[x, p.x], [y, p.y], [o, 1]] as const) animate(v, to, { ...REBURY_IN(), delay: wait });
      return;
    }
    if (was.x === p.x && was.y === p.y && was.s === p.s && was.rot === p.rot) return be(doing.current); // (the level it lies at may be another)
    const on = moving(from, p.pile, by, doing.current);
    // A pile in the tray moves with the tray, on its clock: it is not crossing the table.
    if (p.slide && from === p.pile) fly(SLID());
    else go(by === 'yours');
    // Turning face-up on the way (a group off the stock going over onto the waste): see `levelOf`.
    if (faceWas.current === 'down' && p.face !== 'down' && !calm()) {
      const n = flight.current;
      be({ k: 'turning', by });
      setTimeout(() => flight.current === n && be(on), FLIP().duration * 500);
    } else if (p.slide && p.face === 'down' && (from !== p.pile ? faceWas.current !== 'down' : doing.current.k === 'turning')) {
      // A finished pile turned over into the tray, or still turning over as the tray slides back under it.
      overturn(by, on);
    } else be(on);
  }, [p.x, p.y, p.s, p.z, p.rot, p.whose, p.pile, p.slow, p.slide, p.deal?.x, p.deal?.y, go, fly, be, overturn, x, y, s]);

  useEffect(() => {
    faceWas.current = p.face; // (after the effect above, which asks what it was)
  }, [p.face]);

  // Its turn to be dealt: out of the deck, to its place in the layout.
  useEffect(() => {
    const show = setTimeout(() => o.set(1), seen - performance.now()); // (the card over it has gone)
    const inDeck = doing.current;
    if (inDeck.k !== 'deck') return () => clearTimeout(show);
    const turn = setTimeout(() => {
      be({ k: 'dealt', under: inDeck.under, by: whose.current });
      fly(DEAL);
    }, leaves - performance.now());
    return () => (clearTimeout(show), clearTimeout(turn));
  }, [fly, be, leaves, seen, o]);

  useEffect(() => {
    const take = (k: 'held' | 'carried', i: number, from?: Pt) => {
      flight.current++; // whatever flight it was on is over
      be({ k, i });
      // (Drawn on its way, and only drawn: it is where the hand has it at once, and is aimed from there.)
      if (from && !calm()) el.current?.animate([{ translate: `${from.x - x.get()}px ${from.y - y.get()}px` }, { translate: '0 0' }], { duration: TAKE_MS, easing: 'ease-out' });
    };
    const settle = () => {
      // Out of your hand or someone else's: that hand's, on its way to its place.
      const from: Whose = doing.current.k === 'held' ? 'yours' : doing.current.k === 'carried' ? 'theirs' : whose.current;
      be({ k: 'travelling', by: mover(from, whose.current) });
      go(whose.current === 'yours');
    };
    p.handles.set(p.id, { x, y, s, o, r, take, settle });
    return () => void p.handles.delete(p.id);
  }, [p.id, p.handles, x, y, s, o, r, go, be]);

  return (
    <m.div ref={el} className={p.cls} data-id={p.id} style={{ x, y, scale: s, zIndex: z, '--o': o } as unknown as CSSProperties}>
      <div className="flip" ref={flipEl} data-side={turn.get() > 90 ? 'back' : 'front'} style={{ transform: flat(r.get(), turn.get()) }}>
        <div className="front">{p.suit && p.rank ? <Face suit={p.suit} rank={p.rank} mini={mini} deck={p.deck} night={p.night} four={p.four} /> : null}</div>
        <div {...backOf(backColour(p.owner), p.back, p.bare, mini)} />
      </div>
    </m.div>
  );
});

/** Where a reburied card left from (`REBURY`): its back, fading as it slides `off` out from behind its place. Gone when it has. */
const Ghost = memo(function Ghost({ c, off, look, gone }: { c: Placed; off: Pt; look: Look; gone: () => void }) {
  const backColour = useBackColour();
  const mini = drawnMini(c.s * CARD_W);
  return (
    <m.div
      className="card ghost"
      style={{ scale: c.s, zIndex: c.z }}
      initial={{ x: c.x, y: c.y, opacity: 1 }}
      animate={{ x: c.x + off.x, y: c.y + off.y, opacity: 0 }}
      transition={REBURY_OUT()}
      onAnimationComplete={gone}
    >
      <div className="flip" data-side="back" style={{ transform: flat(c.rot, 180) }}>
        <div className="front" />
        <div {...backOf(backColour(c.card.owner), shownBack(look.backs), look.bare, mini)} />
      </div>
    </m.div>
  );
});

interface CardsProps {
  cards: readonly Placed[];
  game: GameState;
  byId: ReadonlyMap<string, Placed>;
  /** The table as it was drawn before this game came, for the cards reburied since (`REBURY`). */
  before: { game: GameState; byId: ReadonlyMap<string, Placed> } | null;
  reburied: ReadonlyMap<string, number>;
  deck: ReadonlyMap<string, Dealt>;
  /** Each seat's faces and backs (Table's `dress`). */
  looks: ReadonlyMap<number, Look>;
  prefs: Prefs;
  replay: number;
  replaying: boolean;
  results: boolean;
  pace: number;
  stage: Stage;
  tray: Tray;
  cardClass: (c: Placed) => string;
  handles: Handles;
}

/**
 * Every card on the table, a layer of its own: whatever else the table is drawn again for (the voice, the chat's
 * buttons, a setting) does not go through every card, only a change to something the cards go by.
 */
const Cards = memo(function Cards({ cards, game, byId, before, reburied, deck, looks, prefs, replay, replaying, results, pace, stage, tray, cardClass, handles }: CardsProps) {
  /** How far the hand at `seat` has moved round the table since `before` (px): by its nertz pile, which nothing reburies. */
  const handMoved = (seat: number): number => {
    const id = game.players.find((p) => p.seat === seat)?.nertz.at(-1)?.id ?? '';
    const [a, b] = [before?.byId.get(id), byId.get(id)];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  /**
   * How a seat's cards are drawn where they lie (`seenLook`): worked out once for each seat and place, not for every
   * card. Its props are passed one by one: spread among the others, they make every card's props slower to build and compare.
   */
  const seen = new Map<string, ReturnType<typeof drawn>>();
  const lookAt = (owner: number, whose: Whose) => {
    const key = `${owner} ${whose}`;
    let d = seen.get(key);
    if (!d) seen.set(key, (d = drawn(seenLook(prefs, looks.get(owner) ?? PLAIN_LOOK, whose))));
    return d;
  };
  return cards.map((c) => {
    const known = isHidden(c.card) ? null : c.card;
    const whose = whoseOf(c);
    const look = lookAt(c.card.owner, whose);
    return (
      <CardView
        key={replay ? `${c.card.id}:${replay}` : c.card.id}
        id={c.card.id}
        owner={c.card.owner}
        suit={known?.suit}
        rank={known?.rank}
        x={c.x}
        y={c.y}
        s={c.s}
        as={(c.as ?? c.s) / c.s}
        z={c.z}
        rot={c.rot}
        whose={whose}
        face={replaying ? 'down' : c.face}
        deck={look.deck}
        night={look.night}
        back={look.back}
        bare={look.bare}
        four={prefs.fourColour}
        slow={results && (c.pile === 'slot' || c.pile === 'tray')}
        pace={pace}
        ruffle={stage === 'ruffle' && c.pile === 'slot'}
        slide={c.pile === 'tray' && tray !== 'out'}
        pile={`${c.pile} ${c.at}`}
        cls={cardClass(c)}
        handles={handles}
        deal={deck.get(c.card.id)}
        rebury={reburied.has(c.card.id) ? { off: behind(c, game, byId), far: handMoved(c.card.owner) } : undefined}
        from={c.from}
      />
    );
  });
});

// ---------------------------------------------------------------- end of round

/** How long a round is played before the hands nobody has touched yet fade (`idle`): long enough that nobody starts out faded. */
const IDLE_MS = 10_000;

/** How long a table that jammed stands dimming, to its low sound (sound.ts `jam`), before its end is shown (the banner, then the sequence). */
const JAM_MS = 1100;

/**
 * Whether the round, scored as `jammed` (over by a jam), is still dimming: for `JAM_MS` from when this window saw it
 * jam. A window that comes to the table once it is over did not watch it end and has nothing to dim (`stepAtMount`).
 */
function useDimming(jammed: boolean, round: number): boolean {
  const [dimmed, setDimmed] = useState(() => (jammed ? round : null)); // the round whose jam has been felt here
  const dimming = jammed && dimmed !== round;
  useEffect(() => {
    if (!dimming) return;
    const timer = setTimeout(() => setDimmed(round), JAM_MS);
    return () => clearTimeout(timer);
  }, [dimming, round]);
  return dimming;
}

/**
 * Walks the table through the end-of-round sequence once the round is scored (see `stageOf`), `pace` times as fast as
 * it is timed (Finale.tsx `FAST`). `skip` jumps to the sheet.
 */
function useStage(results: boolean, round: number, trayPiles: number, turns: number, clear: boolean, pace: number): [Stage, () => void] {
  const [step, setStep] = useState(() => stepAtMount(results, round));
  const stage = stageOf(results, round, step, calm());
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stop = () => timers.current.splice(0).forEach(clearTimeout);
  useEffect(() => {
    if (!results || step?.round === round) return;
    setStep({ round, stage }); // the first step, as it was drawn: reduced motion switched on now does not cut it short
    if (stage === 'sheet') return;
    timers.current = finaleSteps(trayPiles, turns, clear, pace).map(([next, at]) => setTimeout(() => setStep({ round, stage: next }), at));
    return stop;
  }, [results, round]); // the tray cannot change once the round is scored, so `trayPiles` is not a dependency
  return [
    stage,
    () => {
      stop();
      setStep({ round, stage: 'sheet' });
    },
  ];
}

/** A ring that drains over the held-card grace window, and the seconds left in it: in the corner for you, on the tag of anyone else in it. */
function GraceRing({ ms, label }: { ms: number; label: string }) {
  const [left, setLeft] = useState(ms);
  useEffect(() => {
    const end = performance.now() + ms; // `ms` was what remained when the snapshot was sent
    setLeft(ms);
    const tick = setInterval(() => setLeft(Math.max(0, end - performance.now())), 50);
    return () => clearInterval(tick);
  }, [ms]);
  const round = 2 * Math.PI * 17;
  return (
    <i className="dial" role="timer" aria-label={label}>
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle cx="22" cy="22" r="17" />
        <circle cx="22" cy="22" r="17" strokeDasharray={round} strokeDashoffset={round * (1 - left / GRACE_MS)} />
      </svg>
      <b>{Math.ceil(left / 1000)}</b>
    </i>
  );
}

// ---------------------------------------------------------------- the table

/** Another player's card on its way, as this window draws it: the lifted cards, and where the lifted one is now. */
interface Flight {
  id: string;
  ids: string[];
  x: number;
  y: number;
  s: number;
  /** How long it has been over the felt, ms: after a while (`REAL_AFTER`) it is drawn where it really is. */
  over: number;
  ace: boolean;
}

/** What is said across the middle of the felt while a round is played: a snipe you were in, or the table's stocks turned over because everyone was stuck. */
type Said = { k: 'snipe'; by: number; of: number } | { k: 'reshuffle' };

/** A plain place: just where and how large. */
const box0 = (r: Rect): CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h });
/** No place at all: what has not been measured yet is kept clear of nowhere. */
const NOWHERE: Rect = { x: 0, y: 0, w: 0, h: 0 };
const box = (r: Rect & { rot?: number }): CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h, borderRadius: Math.min(r.w, r.h) * 0.08, rotate: r.rot ? `${r.rot}deg` : undefined });

/** Beside a name: the picture they put up, ringed in their colour; or, for none (or one that will not load), their colour's chip. */
function PictureBy({ picture, seat }: { picture: string | undefined; seat: number }) {
  const backColour = useBackColour();
  const shown = usePicture(picture);
  if (shown.src) return <img className="face" src={shown.src} alt="" style={{ borderColor: backColour(seat) }} onError={shown.onError} />;
  return <i className="chip" style={{ background: backColour(seat) }} />;
}

/**
 * Someone else's name at the table, in the middle of a round too, when there is something to do about them: pressed,
 * what there is, in a row just under it (beside it, the name would have no room left on a phone). Following them
 * (`Follow`), for you signed in and their page anyone's. And for whoever deals (`hosts`), the eye and the ×, as on the
 * score sheet, each asked once more. The eye stands them up (their cards lie there for the round, and they watch): not
 * someone already up from them for good, for whom there is only the ×, which sends them away.
 */
function Deeds({ who, hosts, children }: { who: PlayerView; hosts: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  /** Which of the two is being asked about. */
  const [asking, setAsking] = useState<'up' | 'away' | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const shut = () => (setOpen(false), setAsking(null));
  useDismiss(root, open, shut);
  return (
    <span className="deeds" ref={root} onPointerDown={(e) => e.stopPropagation()}>
      <button type="button" className="who" aria-expanded={open} onClick={() => (open ? shut() : setOpen(true))}>
        {children}
      </button>
      {open && (
        <span className="acts">
          {who.handle && <Follow handle={who.handle} name={who.name} small />}
          {hosts && plays(who) && (
            <button type="button" className="standup" aria-label={`Stand ${who.name} up`} data-tip={`Stand ${who.name} up`} onClick={() => setAsking('up')}>
              <Chair />
            </button>
          )}
          {hosts && (
            <button type="button" className="unseat" aria-label={`Kick ${who.name}`} data-tip={`Kick ${who.name}`} onClick={() => setAsking('away')}>
              ×
            </button>
          )}
        </span>
      )}
      {asking === 'up' && <AskStandUp who={who} done={shut} no={() => setAsking(null)} />}
      {asking === 'away' && <AskKick who={who} done={shut} no={() => setAsking(null)} />}
    </span>
  );
}

/**
 * `sheet` (the scores) is laid over the table when the end-of-round sequence has played out. `seats` (the lobby's
 * sheet) is whoever deals', laid over it from the names under Start until they press it: the cards are dealt, nothing
 * is played, and the table can still be seated as in the lobby. `onward`: the next round is dealt already, and this is
 * the way to it from the end of this one.
 */
export function Table({ room, sheet, onward, seats }: { room: RoomView; sheet: ReactNode; onward: Onward | null; seats: (close: () => void) => ReactNode }) {
  const backColour = useBackColour();
  const game = room.game!;
  const { status, now: clock, glides } = useNet();
  // The aids for trying things out: a table opened into a screen has its seats sheet open as it comes; Shift+D replays the deal.
  const { seats: screened, replay, replaying } = useAids(room, post, openCorner);
  const [seating, setSeating] = useState(screened);
  const unseat = useCallback(() => setSeating(false), []);
  const unplayed = beforeStart(game);
  const dealer = room.players.find((p) => p.id === room.me)?.isHost === true;
  const seatsOpen = seating && unplayed && dealer;
  /** The score sheet of the rounds so far lies over the round (Settings.tsx `Corner`): no key plays under it. */
  const reading = useCorner() === 'scores';
  useEffect(() => {
    if (!unplayed || !dealer) setSeating(false);
  }, [unplayed, dealer]);
  /** Your seat; or, watching without one, a seat that nobody has. */
  const you = room.seat ?? -1;
  const results = room.phase === 'results';
  /** Who you follow: null unless you are signed in (and it is known), when nobody's name offers it. */
  const following = usePeople();
  const { W, H, pad } = useWindow();
  const prefs = usePrefs();
  // Whatever decks are at the table, in hand and in the middle as you see them, are fetched before their cards are turned up.
  const decks = room.players.flatMap((p) => [p.look.deck, seenLook(prefs, p.look, 'table').deck]);
  useEffect(() => decks.forEach((d) => warm(d)), [decks.join()]);
  const info = (seat: number) => room.players.find((p) => p.seat === seat);
  /** My own faces and backs: my choice, shown at once; or, if my backs are by lot, the one the table drew for me (it comes with the deal). */
  const chosen = lookOf(prefs);
  const myLook: Look = chosen.backs.k === 'lot' ? { ...chosen, backs: info(you)?.look.backs ?? chosen.backs } : chosen;
  /** This seat's line of the round just scored. The finished table goes by it: whoever played the round may have left since. */
  const lastRound = room.rounds.at(-1);
  const line = (seat: number) => (results ? lastRound?.scores.find((s) => s.seat === seat) : undefined);
  /**
   * Whose faces and backs the cards from `seat` have: yours, if it is yours (and the round's cards there are: not a leaver's whose seat you took); the player's who sits there, as they have them now; but on the
   * finished table, if whoever played the round has left (the seat is empty, or someone else's by now), as they were
   * when the round ended.
   */
  const dress = (seat: number): Look => {
    const l = line(seat);
    const p = info(seat);
    return (seat === you && (!l || l.id === room.me) ? myLook : (p && (!l || p.id === l.id) ? p.look : l?.look)) ?? PLAIN_LOOK;
  };
  // What stands round the cards (the buttons in the corners, the clock, your name, "I'm stuck" and the vote) is drawn
  // by the stylesheet and measured off the page (fittings.ts): the cards are laid out round it as it was measured.
  const fit = useFittings();
  /**
   * The round's end, planned once when the round is scored (`planFinale`), from the table as it is laid out for the
   * sorting: where the wash lies and each pile is gathered, and whether the table is cleared for them (`Plan.clears`).
   * (The game cannot change once the round is scored: the round is the dependency, not each snapshot of it.)
   */
  const plan = useMemo(() => (results ? planFinale(computeLayout(W, H, game, you, { stage: 'sort', keep: pad, fit }), game) : null), [results, room.round, W, H, you, pad, fit]);
  const clears = !!plan?.clears;
  /** The table jammed a moment ago: it stands as it was, its hands dimming, before its end is shown (on every window's own clock, from the same snapshot). */
  const dimming = useDimming(results && game.status.at === 'over' && game.status.end.by === 'jam', room.round);
  /** The pace the round's end plays at here (`FAST`), as it was asked for when the round was scored: one pace from its start to its end. */
  const finalePace = useMemo(() => (prefs.fastFinale ? FAST : 1), [results, room.round]);
  const [stage, skip] = useStage(results && !dimming, room.round, game.tray.length, turnsOf(gatherTurns(game, room.rounds.at(-1)?.scores ?? [])), clears, finalePace);
  const covered = stage === 'sheet' || seatsOpen;
  useEffect(() => {
    sheetUp.set(covered);
    return () => sheetUp.set(false);
  }, [covered]);
  const cleared = clearedAt(plan, stage);
  // A click meant for a card must not throw the end of the round away: only Escape skips it, and only on your own screen.
  const playingOut = ending(stage);
  useEffect(() => {
    if (!playingOut) return;
    // Escape that shuts an open slip (the menu, say) is not meant for the round's end. Whether one was open is noted as
    // the key comes in, as the slip may have shut on it by the time it gets here; and one the chat keeps never does.
    let slipped = false;
    const note = () => (slipped = document.documentElement.hasAttribute('data-slipped'));
    const onKey = (e: KeyboardEvent) => e.code === 'Escape' && !slipped && skip();
    window.addEventListener('keydown', note, true);
    window.addEventListener('keydown', onKey);
    return () => (window.removeEventListener('keydown', note, true), window.removeEventListener('keydown', onKey));
  }, [playingOut]);
  // The chat holds the notice of a round's end back until it is shown here; before the browser paints, so the two come together.
  const yetToShow = unrevealed(stage, room.round);
  useLayoutEffect(() => {
    setUnrevealed(yetToShow);
    return () => setUnrevealed(null);
  }, [yetToShow]);
  const stageWas = useRef(stage);
  useEffect(() => {
    // The riffle of the wash and each player's cards arriving, on the canvas's schedule; the flourish of the score sheet.
    stageSound(stageWas.current, stage, sortings(game, room.rounds.at(-1)?.scores ?? [], clears, finalePace));
    stageWas.current = stage;
  }, [stage]);
  useEffect(() => hush, []); // (a table left mid-wash, back to the lobby or sent away, takes its sound with it)
  /** Your work pile that is being looked at (fanned out in full): the mouse rested on it, or it was tapped. */
  const [peek, setPeek] = useState<number | null>(null);
  const peekWait = useRef<{ i: number; t: number } | null>(null);
  useEffect(() => () => void (peekWait.current && clearTimeout(peekWait.current.t)), []);
  // (Everyone at the table has a place round it: whoever is not in the round, an empty one while it is played.)
  const seated = seatedAt(room).join();
  const sitting = useMemo(() => (seated ? seated.split(',').map(Number) : []), [seated]);
  /** The seats whose hands, and empty places, have the nertz pile on the left (`Look.nertzLeft`). */
  const lefts = leftAt(room, dress).join();
  const onLeft = useMemo(() => (lefts ? lefts.split(',').map(Number) : []), [lefts]);
  // The round's hands at the table: once the score sheet is up, only of those still sitting where they played them.
  const kept = handsAt(stage, room).join();
  const hands = useMemo(() => game.players.filter((g) => kept.split(',').includes(`${g.seat}`)).map((g) => dealt(g, glides)), [game, glides, kept]);
  const [held, setHeld] = useState<Held | null>(null);
  /** A finished pile in hand: the tray slides out to meet it. */
  const carrying = held?.k === 'pile';
  /**
   * Why the tray stands slid out with no finished pile in hand. `landing`: one was just let go into it, and it stands
   * while the pile lands and turns over (`TURN_OVER`), and only then slides back with it. `looking`: it was tapped (or
   * clicked) to see what is in it (hand.ts, 'look'), until the next press.
   */
  const [opened, setOpened] = useState<'landing' | 'looking' | null>(null);
  useEffect(() => {
    if (opened !== 'landing') return;
    const t = setTimeout(() => setOpened(null), TURN_OVER().duration * 1000);
    return () => clearTimeout(t);
  }, [opened]);
  const dealing = game.status.at === 'dealing' || replaying;
  /** Dealt one card after another, as it is but with reduced motion. */
  const stream = dealing && !calm();
  /** How much of the deal is left, as the window was last told. */
  const dealMs = replaying ? DEAL_MS : room.timerMs;
  /** Where the tray is (`trayOf`). */
  const tray = trayOf(stage, carrying || opened !== null);
  /**
   * Those cards of the others' nertz piles that are there only to be dealt (layout.ts `LayoutOptions.dealt`): put on the
   * table just after the rest, in their own time (React's, a little of them at a time), so that the deal's first frame
   * does not wait for them. They are the last to leave the deck, and lie in it unseen. Once they are about to be dealt, or
   * some are (`nertzCanWait`), they are there with the rest.
   */
  const after = useDeferredValue(stream, false);
  const all = stream && (after || dealMs === null || !nertzCanWait(dealMs));
  const outScale = plan && !plan.clears ? plan.scale : 1;
  const L = useMemo(() => computeLayout(W, H, game, you, { stage, peek, keep: pad, sitting, fit, hands, tray, onLeft, dealt: all, outScale }), [W, H, game, you, stage, peek, pad, sitting, fit, hands, tray, onLeft, all, outScale]);
  // What stands round the cards is measured again once it is drawn: a piece that has moved without changing size (its
  // place follows your hand) tells nobody. Before the browser paints, so the cards are never seen round the old places.
  useLayoutEffect(measure);
  // The chat's lines keep to what the table leaves them (none once a phone's is cleared for the sorted piles).
  useLayoutEffect(() => setSpace(cleared ? null : linesAt(L)), [cleared, L]);
  useEffect(() => () => setSpace(null), []);
  const byId = useMemo(() => new Map(L.cards.map((c) => [c.card.id, c])), [L]);
  // The table as it was drawn before this game came (the last layout of the game before it), for the cards reburied since (`REBURY`).
  const drawnAs = useRef({ game, byId, before: null as { game: GameState; byId: ReadonlyMap<string, Placed> } | null });
  if (drawnAs.current.game !== game) drawnAs.current = { game, byId, before: { game: drawnAs.current.game, byId: drawnAs.current.byId } };
  else drawnAs.current.byId = byId;
  const before = drawnAs.current.before;
  /** The middle's piles over the last moment, for what a card taken up now was racing for (shared/tops.ts `PICKUP_GRACE`). */
  const past = useState(() => pastTops(game))[0];
  useLayoutEffect(() => past.saw(game), [past, game]);
  const reburied = useMemo(() => (before ? reburiedSince(before.game, game) : new Map<string, number>()), [game]);
  /** Where the cards reburied since lay, each going from there as a `Ghost`. (Not in the deal: a card still in the deck went from nowhere anyone sees.) */
  const [ghosts, setGhosts] = useState<{ key: string; c: Placed; off: Pt }[]>([]);
  const ghostN = useRef(0);
  useEffect(() => {
    if (!before || reburied.size === 0 || before.game.status.at === 'dealing') return;
    const gone = [...reburied.keys()].flatMap((id) => {
      const c = before.byId.get(id);
      if (!c) return [];
      // At the level of the bottom of the pile it left, not its own: the face-ups close up over it as it goes, and a
      // card that lay high in the pile (the second of two face-downs) would otherwise go over the one that comes down.
      const pile = before.game.players.flatMap((q) => q.work).find((w) => w.cards.some((x) => x.id === id))?.cards ?? [];
      const z = Math.min(c.z, ...pile.map((x) => before.byId.get(x.id)?.z ?? c.z));
      return [{ key: `${id}:${++ghostN.current}`, c: { ...c, z }, off: behind(c, before.game, before.byId) }];
    });
    if (gone.length) setGhosts((g) => [...g, ...gone]);
  }, [reburied]);
  const ghostGone = useCallback((key: string) => setGhosts((g) => g.filter((x) => x.key !== key)), []);
  const handles = useRef<Handles>(new Map()).current;
  /** What the pointer has hold of: hand.ts decides, `act` below carries it out. */
  const grasp = useRef<Grasp>(EMPTY);
  /** The finished pile in hand is over the tray. */
  const [hot, setHot] = useState(false);
  /** What the table says, as it stacks on the felt while it lasts (feed.ts). Across the middle: the snipes you were in, and the reshuffle. Small along its lower edge: the snipes between others. */
  const [said, tell, saidDone] = useFeed<Said>(room.round);
  const [asides, addAside, asideDone] = useFeed<{ by: number; of: number }>(room.round);
  const saidBox = useSlide(said.map((s) => s.id).join());
  const asideBox = useSlide(asides.map((a) => a.id).join());
  useEffect(
    () =>
      onSnipe(({ by, of }) => {
        if (by === you) snipeSound('me');
        else if (of === you) beaten();
        else snipeSound('other');
        if (by === you || of === you) tell({ k: 'snipe', by, of });
        else addAside({ by, of });
      }),
    [you, tell, addAside],
  );
  // Everyone was stuck and the stocks were turned over, in this round and while this window was looking: the table says so.
  const seen = useRef({ round: room.round, game });
  useEffect(() => {
    const was = seen.current;
    seen.current = { round: room.round, game };
    if (was.round === room.round && reshuffledSince(was.game, game)) tell({ k: 'reshuffle' });
  }, [room.round, game, tell]);
  /** The outline of where the Ace in hand would start its pile. Moved by hand, not by React. */
  const preview = useRef<HTMLDivElement>(null);

  // ---- other players' cards in the air
  /** The cards other players are holding, runs included: see-through, and never in the pointer's way. */
  const aloft = useMemo(() => {
    const ids = new Set<string>();
    for (const p of game.players) if (p.seat !== you && p.holding !== null) for (const c of grab(game, p.seat, p.holding, clock)?.cards ?? []) ids.add(c.id);
    return ids;
  }, [game, clock, you]);
  const now = useRef({ game, clock, L, byId, you, stage });
  now.current = { game, clock, L, byId, you, stage };
  /** The last report from each seat, and when it came. */
  const reports = useRef(new Map<number, DragAt & { at: number }>()).current;
  const flights = useRef(new Map<number, Flight>()).current;
  const loop = useRef({ frame: 0, last: 0 }).current;
  /**
   * One animation frame of everybody else's held cards. A card is drawn on its
   * way from its owner's hand, as this window seats them, to its place on the
   * felt (`aloftAt` in layout.ts): as far along the path out to the felt's
   * edge and on to its pile as its report says (`w`). One with no pile (an Ace
   * on its way to bare felt) stops at the edge, and any card comes over to
   * where it really is while it lingers over the felt. Either way it closes on its
   * place smoothly, so 18 reports a second (or fewer, if some are lost) look
   * like one movement. When the hold ends the card is released from wherever
   * it has got to and the ordinary animation takes it to its pile or home.
   */
  const tick = useRef((time: number) => {
    const { game, clock, L, byId, you, stage } = now.current;
    const dt = Math.min(100, time - loop.last);
    const k = calm() ? 1 : 1 - Math.exp(-dt / GLIDE_MS);
    loop.last = time;
    let waiting = false;
    for (const [seat, f] of flights) {
      if (stage === 'live' && game.players.find((p) => p.seat === seat)?.holding === f.id) continue;
      flights.delete(seat);
      if (reports.get(seat)?.id === f.id) reports.delete(seat);
      for (const id of f.ids) handles.get(id)?.settle();
    }
    for (const p of stage === 'live' ? game.players : []) {
      if (p.seat === you || p.holding === null) continue;
      waiting = true;
      const at = reports.get(p.seat);
      const home = byId.get(p.holding);
      if (!at || at.id !== p.holding || !home) continue;
      let f = flights.get(p.seat);
      if (!f) {
        if (time - at.at > STALE_MS) continue;
        const got = grab(game, p.seat, p.holding, clock)?.cards;
        f = { id: p.holding, ids: got?.map((c) => c.id) ?? [p.holding], x: home.x, y: home.y, s: home.s, over: 0, ace: got?.length === 1 && got[0]!.rank === 1 };
        flights.set(p.seat, f);
      }
      const onFelt = offFelt({ x: at.p[0], y: at.p[1] }, game.players.length) <= 0;
      // Off the felt it runs down rather than starting again: a card held on the felt's edge does not jump back to its line.
      // It counts no further than the fade's end, so taken back off the felt it is on its line again at once (a third of the fade).
      const after = f.ace ? REAL_AFTER.ace : REAL_AFTER.card;
      f.over = onFelt ? Math.min(f.over + dt, after + REAL_AFTER.fade) : Math.max(0, f.over - 3 * dt);
      const t = clamp((f.over - after) / REAL_AFTER.fade, 0, 1);
      const linger = calm() ? 1 : smoothstep(t);
      const a = aloftAt(L, game, clock, { seat: p.seat, ids: f.ids, home, at, linger });
      f.x += (a.x - (a.s * CARD_W) / 2 - f.x) * k;
      f.y += (a.y - (a.s * CARD_H) / 2 - f.y) * k;
      f.s += (a.s - f.s) * k;
      f.ids.forEach((id, i) => {
        const c = byId.get(id);
        const h = handles.get(id);
        if (!c || !h) return;
        h.x.set(f.x + ((c.x - home.x) * f.s) / home.s);
        h.y.set(f.y + ((c.y - home.y) * f.s) / home.s);
        h.s.set(f.s);
        h.take('carried', i);
        h.o.set(ALOFT);
        h.r.set(a.rot);
      });
    }
    loop.frame = waiting || flights.size > 0 ? requestAnimationFrame(tick) : 0;
  }).current;
  const watch = () => {
    if (!loop.frame) loop.frame = requestAnimationFrame(tick);
  };
  useEffect(() => {
    const stop = onDrag((m) => {
      reports.set(m.seat, { ...m, at: performance.now() });
      watch();
    });
    return () => {
      stop();
      cancelAnimationFrame(loop.frame);
      loop.frame = 0;
    };
  }, []);
  useEffect(() => {
    if (aloft.size > 0 || flights.size > 0) watch(); // a snapshot can start a hold, or end one
  });

  const mine = hands.find((p) => p.seat === you);
  /** Nertz has been called: the round is in grace, or over by the call. */
  const called = calledBy(game) !== null;
  /** The round ended without a call: everyone voted to end it (more than one of them: one alone agreed with nobody), or the table jammed. */
  const end = game.status.at === 'over' ? game.status.end : null;
  const ended = end && end.by !== 'nertz' && !(end.by === 'vote' && end.voters <= 1) ? end.by : null;
  /** Those who got Nertz: the caller, and anyone else whose nertz pile is empty. */
  const out = wentOut(game);
  /** The round is paused (the card over the table says by whom), and the table is not on its score sheet. */
  const paused = !!room.paused && !results;
  /** The line to the table is up: until it is, the card over a paused table offers nothing (an update: the table is on its way back). */
  const online = status === 'online';
  const { others } = useReach();
  /** Nothing can be started: the round is not live (the cards are still being dealt, play has not opened, Nertz has been called, or it is over), or it is paused. (A card already in hand may still land during grace, and one be taken up until the call is heard here: hand.ts, 'down'.) */
  const frozen = replaying || !isLive(game) || paused;
  /**
   * The seats of everyone else whose player has done nothing with their cards yet (`PlayerView.acted`), once the round
   * has been played `IDLE_MS`: so far the round is not theirs (rule 3), and their hand fades. Only while it is played.
   * Their tag fades with it, but not the tag of anyone up from their cards, which has a look of its own (the flag and
   * the faint name).
   */
  const playedAWhile = usePlayedPast(room.clock, IDLE_MS);
  const idle = useMemo(() => new Set(playedAWhile && stage === 'live' && !frozen ? room.players.flatMap((p) => (p.seat !== null && p.seat !== you && !p.acted ? [p.seat] : [])) : []), [playedAWhile, stage, frozen, room.players, you]);
  // The tray rustles as it slides out and back, whatever slid it; not at the end of the round.
  useTraySound(tray !== 'rest', stage === 'live' && !frozen);
  // Nothing stays fanned out, or about to (a pile under the mouse), once the round stops being played, and no timer
  // outlives the table.
  useEffect(() => {
    if (stage !== 'live' || frozen) {
      if (peekWait.current) clearTimeout(peekWait.current.t);
      peekWait.current = null;
      setPeek(null);
      setOpened((why) => (why === 'looking' ? null : why));
    }
  }, [stage, frozen]);
  /** Clear-first: with a finished pile of yours waiting, anything but carrying it to the tray is answered with a shake, and the pile then says what it wants (clearFirst.tsx). */
  const must = useClearFirst(room);

  // The deal. Every player's cards start as one deck lying on their stock as more of it, laid out with it
  // (layout.ts `undealt`), and the work piles (a row at a time) and then the nertz pile are dealt off it one card after another, everyone's
  // at once, each card on its own clock; a card that shows no edge is seen once the one over it has gone, so the stock
  // lowers as it would. `timerMs` says how far along the server is: in a window that arrives late (a reload) the cards
  // already dealt are simply in place and the rest follow on time.
  /** When the window was told so: every card of the deal goes by this one moment, whenever it is put on the table. */
  const told = useMemo(() => performance.now(), [replaying ? replay : room]);
  const deck = useMemo(() => {
    const plan = new Map<string, Dealt>();
    if (!stream || dealMs === null) return plan;
    const laid = computeLayout(W, H, game, you, { stage, peek, keep: pad, sitting, fit, hands: hands.map((p) => undealt(p, dealMs)), onLeft });
    const on = new Map(laid.cards.map((c) => [c.card.id, c]));
    for (const p of hands) {
      const out = dealOrder(p);
      const work = out.length - p.nertz.length;
      const leaves = (i: number): number | null => {
        const wait = dealWait(i, dealMs, work);
        return wait === null ? null : told + wait;
      };
      out.forEach((c, i) => {
        const goes = leaves(i);
        const at = on.get(c.id);
        if (goes === null || !at) return;
        plan.set(c.id, { x: at.x, y: at.y, under: out.length - i, leaves: goes, seen: at.hid ? (leaves(i - 1) ?? 0) : 0 });
      });
      // The stock's own top lies under the deck until the deck's last card has gone.
      const top = byId.get(p.stock.at(-1)?.id ?? '');
      const last = leaves(out.length - 1);
      if (top && last !== null && !on.get(top.card.id)) plan.set(top.card.id, { x: top.x, y: top.y, under: 0, leaves: null, seen: last });
    }
    return plan;
  }, [stream, dealMs, told, W, H, game, you, stage, peek, pad, sitting, fit, hands, onLeft, byId]);
  const grace = inGrace(game);
  /** Who paused the round, if it is paused (`Pause`). */
  const pausedBy = room.paused;
  /** Each seat's look (`dress`), worked out once, not for each of its cards. */
  const looks = useMemo(() => new Map(game.players.map((p) => [p.seat, dress(p.seat)])), [room, prefs]);
  /** The line the place at `seat` goes by: its hand's, while that is at the table (`hands`); else none, and the place is whoever sits there. */
  const placed = (seat: number) => (hands.some((g) => g.seat === seat) ? line(seat) : undefined);
  const name = (seat: number) => placed(seat)?.name ?? info(seat)?.name ?? `Seat ${seat + 1}`;
  /** The score beside a name: their average over the rounds they played or, pressed (any of them, for all), their total. The round just played is not in it until the score sheet is up: the wash and the sort reveal it. */
  const scoreBy = (seat: number) => {
    const l = placed(seat);
    const p = info(seat);
    const unseen = l && stage !== 'sheet';
    const total = l ? l.total - (unseen ? l.delta : 0) : (p?.score ?? 0);
    const rounds = l ? l.rounds - (unseen ? 1 : 0) : (p?.rounds ?? 0);
    const says = prefs.tableTotal ? written(total) : rounds > 0 ? written(total / rounds, 1) : '–';
    const kind = prefs.tableTotal ? 'Total' : 'Average';
    return (
      <button type="button" className="pts" data-tip={kind} aria-label={`${name(seat)}, ${kind.toLowerCase()}: ${says}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => setPrefs({ tableTotal: !prefs.tableTotal })}>
        {says}
      </button>
    );
  };
  /** The finished pile waiting for you to carry it to the tray. */
  const toClear = (slot: number) => slot === must.slot;
  const finished = (slot: number) => completedBy(game.slots[slot]) !== null;

  /** Your setting for moving a card without dragging it: tap (or click) it, then where it goes. */
  const tapToMove = prefs.tapToMove;
  const scene: Scene = { game, now: clock, you, L, byId, live: stage === 'live', playingOut, frozen, tapToMove, waiting: must.slot, looking: opened === 'looking', dealing: !!onItsWay(glides, game.players.find((p) => p.seat === you)), plays: playable, topsThen: past.then };

  /** At most DRAG_HZ a second, and never once the hand is open or the table gone. */
  const telling = useMemo(() => reporter((at) => post({ t: 'drag', ...at })), []);
  useEffect(() => telling.stop, [telling]);

  /** After every movement of the hand, and whenever the table changes under it: whether the card lets the middle show through, the report to the others, the tray's outline for a pile, and the outline of the pile the card would go on, or where an Ace would start one. */
  const aim = (d: InHand) => {
    const see = sight(d, scene);
    for (const id of d.ids) handles.get(id)?.o.set(see.over ? OVER_FELT : 1);
    if (see.report) telling.tell(see.report);
    setHot(see.tray);
    const el = preview.current;
    if (el) {
      const r = see.pile ?? see.felt;
      el.hidden = !r;
      if (r) Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`, rotate: r.rot ? `${r.rot}deg` : '', borderRadius: see.pile ? `${r.w / 15}px` : '' }); // (a card's corner: 6 of its 90, Face.tsx)
      el.classList.toggle('pile', !!see.pile);
    }
  };

  /** The hand opens: whatever was in it goes to wherever the layout now wants it (its new pile, or back home). */
  const letGo = (d: Hand) => {
    telling.stop();
    for (const id of d.ids) handles.get(id)?.settle();
    if (preview.current) preview.current.hidden = true;
    setHeld(null);
    setHot(false);
  };

  /** Carries out what hand.ts decides about a gesture: what is sent, and the cards taken up, moved with the hand, or let go. */
  const act = (g: Gesture): Hand | null => {
    const was = grasp.current.hand;
    const { effects, ...next } = decide(grasp.current, g, scene);
    grasp.current = next;
    for (const fx of effects) {
      if (fx.k === 'send') {
        // A pile let go into the open tray keeps it open while it lands.
        if (send(fx.intent) && fx.intent.k === 'clear' && carrying && !calm()) setOpened('landing');
      }
      else if (fx.k === 'tried') post({ t: 'tried', card: fx.card, seen: fx.seen });
      else if (fx.k === 'deal') pressStock();
      else if (fx.k === 'nag') nag();
      else if (fx.k === 'look') setOpened(fx.out ? 'looking' : null);
      else {
        // On a touch screen a tap on one of your work piles fans it out in full, and another tap (anywhere) closes it.
        const i = columnAt(fx.x, fx.y);
        setPeek(i === peek ? null : i);
      }
    }
    const d = next.hand;
    if (d === was) return d;
    if (d && d.phase !== 'pressed') {
      const anew = !was || was.phase === 'pressed';
      if (anew) {
        stopPeek();
        setHeld(d.held);
      }
      d.ids.forEach((id, i) => {
        const h = handles.get(id);
        const at = drawnAt(d, i);
        const from = anew && d.phase === 'carried' && d.low && h ? { x: h.x.get(), y: h.y.get() } : undefined;
        h?.x.set(at.x);
        h?.y.set(at.y);
        h?.take('held', i, from);
        if (d.held.k === 'card') h?.s.set(d.s);
      });
      if (d.phase === 'carried') aim(d);
    } else if (was && was.phase !== 'pressed') letGo(was);
    return d;
  };

  // The pause key, like Space, does nothing under the score sheet.
  const pausing = reading ? null : pauseKeyAction(room);
  useHotkey(prefs.pauseKey, pausing ? () => (perform(pausing, room), pausing === 'pause' ? 'Paused' : 'Resumed') : null);

  // Space draws like a click on the stock, and puts back a card that stands tapped (hand.ts, 'draw'). A control the
  // keyboard has reached keeps Space to press or tick itself (one clicked with the mouse blurs, so Space still draws).
  useEffect(() => {
    if (frozen || reading) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const control = e.target instanceof Element ? e.target.closest('input,textarea,select,button,[role=button],a[href]') : null;
      if (control?.matches(':focus-visible')) return;
      e.preventDefault();
      act({ k: 'draw', mouse: mouseAt.current });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  // The server can take a card out of your hand (hand.ts, 'table'): then the drag is over and the card goes home.
  useEffect(() => void act({ k: 'table' }));
  // Your hand laid out the other way round (the settings are in reach with a card tapped): the card goes back to its pile, where that is now.
  useEffect(() => void act({ k: 'escape' }), [L.me?.left]);
  useEffect(() => {
    if (!held) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') act({ k: 'escape' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [held]);
  // The table can change under a hand that is holding still: someone starts a pile right where your Ace was about
  // to go. What the outline says is worked out again there and then, not only when the hand next moves.
  useEffect(() => {
    const d = grasp.current.hand;
    if (d && d.phase !== 'pressed') aim(d);
  }, [game, L]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = (e.target as Element).closest('[data-id],[data-stock]');
    const id = el?.getAttribute('data-id');
    const d = act({ k: 'down', pointer: e.pointerId, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', main: e.button === 0, on: !el ? null : id ? { card: id } : 'stock' });
    if (d && d.phase !== 'tapped' && d.pointer === e.pointerId) e.currentTarget.setPointerCapture(e.pointerId);
  };

  /** Which of your work piles is at (x, y): its column, and while it is fanned out in full, all of it. */
  const columnAt = (x: number, y: number): number | null => {
    const hits = L.me?.workHit ?? [];
    for (const [i, r] of hits.entries()) {
      let area = r;
      if (i === peek) {
        const top = Math.min(r.y, ...L.cards.filter((c) => c.mine && c.pile === 'work' && c.x >= r.x && c.x <= r.x + r.w).map((c) => c.y));
        area = { ...r, y: top, h: r.y + r.h - top };
      }
      if (inside(area, x, y)) return i;
    }
    return null;
  };
  const stopPeek = () => {
    if (peekWait.current) clearTimeout(peekWait.current.t);
    peekWait.current = null;
    setPeek(null);
  };
  /** Where the mouse rests on the table, for Space with a card tapped (hand.ts, 'draw'); none once it has left the table. */
  const mouseAt = useRef<{ x: number; y: number } | null>(null);
  /** The mouse moved with nothing held: a pile it rests on fans out after a moment; off it, it closes at once. */
  const hover = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || frozen || stage !== 'live') return;
    const i = columnAt(e.clientX, e.clientY);
    if (i === peek) {
      if (peekWait.current) clearTimeout(peekWait.current.t);
      peekWait.current = null;
      return;
    }
    if (peek !== null) setPeek(null);
    if (i === null) return void (peekWait.current && (clearTimeout(peekWait.current.t), (peekWait.current = null)));
    if (peekWait.current?.i === i) return;
    if (peekWait.current) clearTimeout(peekWait.current.t);
    peekWait.current = { i, t: window.setTimeout(() => ((peekWait.current = null), setPeek(i)), PEEK_MS) };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse') mouseAt.current = { x: e.clientX, y: e.clientY };
    const d = grasp.current.hand;
    if (!d || d.phase === 'pressed') hover(e);
    act({ k: 'move', pointer: e.pointerId, x: e.clientX, y: e.clientY });
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => void act({ k: 'up', pointer: e.pointerId, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse' });
  const onPointerCancel = (e: PointerEvent<HTMLDivElement>) => void act({ k: 'cancel', pointer: e.pointerId });

  const cardClass = useCallback((c: Placed): string => {
    let cls = dealing && calm() ? 'card dealt' : 'card';
    // Of a finished pile only its King and its Ace are drawn while the round is played (layout.ts): the King stands for
    // the cards between them (cards.css `.card.heap`), and in the middle the Ace under the pile for none (`.card.under`).
    const rank = 'rank' in c.card ? c.card.rank : 0;
    if (c.pile === 'tray') cls += stage === 'live' && rank === 13 ? ' aside heap' : ' aside';
    else if (c.pile !== 'slot') cls += ended === 'jam' && stage !== 'sheet' ? ' hand jammed' : idle.has(c.card.owner) ? ' hand idle' : ' hand';
    else if (stage === 'live' && rank === 1 && finished(c.at)) cls += ' under';
    if (c.pile === 'slot' && finished(c.at)) cls += toClear(c.at) ? ` grab${must.cls}` : stage === 'live' ? ' done' : '';
    if (aloft.has(c.card.id)) cls += ' aloft';
    if (c.mine && !frozen && !must.blocked) {
      if (c.pile === 'stock') cls += ' tap';
      else if (c.face === 'up') cls += ' grab';
    }
    return cls;
  }, [dealing, stage, ended, idle, game, must.slot, must.cls, must.blocked, aloft, frozen]);

  const me = L.me;
  const say = new Set(room.players.filter(hasSay).map((p) => p.seat));
  const active = game.players.filter((p) => say.has(p.seat));
  const waitingOn = active.filter((p) => !p.stuck).length;
  /** The vote to end the round: stands at the table once the round drags on, or once anyone has voted (the same vote as in the table's menu). */
  const vote = ballot(room);
  /** You have stood up from your cards for now (actions.ts `standing`): as good as away, until you sit back down. */
  const up = !!standing(room);
  /** Your own line, where the layout has room for it. (Cut short, your name gives way, never your score.) */
  const mineAt = nameAt(L);
  const mineLine = mineAt && (
    <div className={`mine ${mineAt.from}`} style={{ left: mineAt.x, top: mineAt.y, width: mineAt.w }}>
      <span className="who" ref={fitting('name')}>
        <PictureBy picture={info(you)?.picture} seat={you} />
        <span className="name">{name(you)}</span>
        <YouGuest who={info(you)} />
        {scoreBy(you)}
      </span>
    </div>
  );
  /** The room "I'm stuck" and the vote have by your stock: the stylesheet arranges them in it. */
  const pills = pillsAt(L);
  /** Skip, on a phone: where it starts, in the row of the buttons. */
  const skipX = skipAt(L);
  // The NERTZ! stamp comes down on the place each nertz pile that went out stood (now empty), not across the whole hand:
  // large enough to read at any seat, and kept inside the window.
  const stamps = out.flatMap((seat) => {
    const pile = seat === you ? me?.nertz : L.opponents.find((o) => o.seat === seat)?.nertz;
    if (!pile || !hands.some((g) => g.seat === seat)) return []; // (not on a place whose hand has gone from the table)
    const size = clamp(pile.w * 0.78, 22, 60);
    return [{ seat, size, x: clamp(pile.x + pile.w / 2 - size * 2, 4, Math.max(4, W - size * 4 - 4)), y: pile.y, w: size * 4, h: pile.h }];
  });
  const finale = onCanvas(stage, 'slot');
  const trayBox = box(L.trayNow);

  /** How many cards a hand's nertz pile has, on the pile (`Seat.count`), kept inside the window. */
  const count = (s: Seat, theirs: boolean) => {
    const at = countBox(s.count, W, H, pad); // (as the layout kept clear of it)
    return (
      <b className={`count${theirs ? ' theirs' : ''}`} style={{ left: at.x + at.w / 2, top: at.y + at.h / 2, '--d': `${s.count.d}px` } as CSSProperties}>
        {s.nertzCount}
      </b>
    );
  };

  return (
    <>
    <div
      className={`table${L.shape === 'tall' ? ' tall' : L.shape === 'low' ? ' short' : ''}${cleared ? ' cleared' : ''}${held ? ' dragging' : ''}${frozen ? ' frozen' : ''}${paused ? ' paused' : ''}`}
      style={finalePace === 1 ? undefined : ({ '--finale-time': 1 / finalePace } as CSSProperties)}
      aria-hidden={paused || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerLeave={(e) => { if (e.pointerType !== 'mouse') return; mouseAt.current = null; if (!grasp.current.hand) stopPeek(); }}
    >
      <div className="felt" style={{ left: L.middle.x, top: L.middle.y, width: L.middle.w, height: L.middle.h, '--corner': `${TABLE.corner * L.felt.u}px`, '--rim': `${L.rim}px` } as CSSProperties} />
      {L.slots.map((slot, i) => {
        if (!slot) return null;
        const full = finished(i) && stage === 'live' && !(held?.k === 'pile' && held.slot === i);
        return (
          <div key={i} className={`slot centre${full ? (toClear(i) ? ' yours' : ' done') : ''}`} style={box(slot)}>
            {full && toClear(i) && must.told && <em>Drag to tray</em>}
          </div>
        );
      })}
      {/* It slides on the clock its piles keep (`SLID`), moved on the same frames as their cards: so they go together. */}
      {/* (Put away once the wash has its piles; with none in it, as soon as the wash begins.) */}
      <m.div className={`tray${tray !== 'rest' ? ' open' : must.blocked ? ' wanted' : ''}${hot ? ' hot' : ''}${onCanvas(stage, 'tray') || (finale && game.tray.length === 0) ? ' gone' : ''}${must.cls}`} style={{ borderRadius: trayBox.borderRadius, '--rail-w': `${L.trayRail}px` } as CSSProperties} initial={false} animate={{ left: trayBox.left, top: trayBox.top, width: trayBox.width, height: trayBox.height }} transition={SLID()} />

      {L.opponents.map((o) => {
        const p = info(o.seat);
        const tag = tagOf(o);
        const st = hands.find((g) => g.seat === o.seat);
        const where = p && whereabouts(p);
        const hosts = dealer && !!p && !p.bot && where !== 'left' && where !== 'kicked' && !results;
        /** Not on the finished table under the name of someone who has left since, whose seat this is now. */
        const follows = !!following && !!p?.handle && (placed(o.seat)?.id ?? p.id) === p.id;
        return (
          <div key={o.seat} className={!st ? 'vacant' : idle.has(o.seat) && !where ? 'idle' : undefined}>
            <div
              className={`tag${where ? ' away' : ''}${o.turn === -90 || (!o.turn && tag.x > L.window.w / 2) ? ' east' : ''}`}
              style={o.turn ? { left: o.turn === 90 ? o.box.x : undefined, right: o.turn === -90 ? L.window.w - o.box.x - o.box.w : undefined, top: o.box.y - TAG_H, maxWidth: TAG_SIDE_W } : { left: tag.x, top: tag.y, width: tag.w, justifyContent: o.tag ? 'center' : undefined }}
            >
              <PictureBy picture={p?.picture} seat={o.seat} />
              {p && (hosts || follows) ? (
                <Deeds key={p.id} who={p} hosts={hosts}>
                  <Name host={p.isHost} className="name">
                    {name(o.seat)}
                  </Name>
                </Deeds>
              ) : (
                <Name host={p?.isHost} className="name">
                  {name(o.seat)}
                </Name>
              )}
              {scoreBy(o.seat)}
              {grace.includes(o.seat) && room.timerMs !== null && <GraceRing ms={room.timerMs} label={`Waiting for ${name(o.seat)} to put a card down`} />}
              {p?.bot && !((L.shape === 'tall' || L.cols) && o.box.w < 150) && (
                <em className="bot" data-tip={p.bot} data-tip-tap="">
                  bot
                </em>
              )}
              {p?.bot && st && <BotWait room={room} seat={o.seat} />}
              {where ? <em className="flag">{where}</em> : !st ? <em className="flag">next round</em> : st.stuck && !frozen ? <em className="flag hot">stuck</em> : null}
            </div>
            {[o.nertz, ...o.workAt, o.stockPad, o.waste].map((r, i) => (
              <div key={i} className="slot" style={box(r)} />
            ))}
            {!dealing && st && count(o, true)}
          </div>
        );
      })}

      {/* Sitting this round out (you came in the middle of it, or were away at the deal): your own place, with nothing in it yet. */}
      {me && !mine && (
        <div className="vacant">
          {[me.nertz, ...me.workAt, me.stockPad, me.waste].map((r, i) => (
            <div key={i} className="slot" style={box(r)} />
          ))}
          {mineLine}
        </div>
      )}

      {me && mine && (
        <>
          <div className="slot" style={box(me.nertz)} />
          {me.workAt.map((w, i) => (
            <div key={i} className="slot" style={box(w)} />
          ))}
          <div className={`slot stock${mine.stock.length === 0 && (mine.waste.length > 0 || mine.held) ? ' turn' : ''}`} data-stock="" style={box(me.stockPad)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 12a7 7 0 0 1 12-5l2-2v6h-6l2.3-2.3A4.6 4.6 0 0 0 7.4 12ZM19 12a7 7 0 0 1-12 5l-2 2v-6h6l-2.3 2.3A4.6 4.6 0 0 0 16.6 12Z" />
            </svg>
          </div>
          <div className="slot" style={box(me.waste)} />
          {/* Your pile wears its count as everyone else's does. (None left: the call stands there instead.) */}
          {!dealing && me.nertzCount > 0 && count(me, false)}

          {mineLine}

          {/* Saying you are stuck, and beside it, once the round drags on, voting to end it: in the room they have by
              your stock, arranged by how much of it there is (table.css, `.by-stock`). */}
          {/* Standing up for now (from the menu): in the place of "I'm stuck", the one thing to say is that you are coming back. */}
          {!frozen && pills && (
          <div className="by-stock" style={{ ...box0(pills), '--reach': `${pills.reach}px`, '--stock': `${pills.stock}px` } as CSSProperties}>
          <div className="pair">
          {up && (
            <button
              type="button"
              ref={fitting('stuck')}
              className="stuck on"
              onClick={(e) => {
                perform('stand', room);
                e.currentTarget.blur();
              }}
            >
              Sit back down
            </button>
          )}
          {!up && (
            <button
              type="button"
              ref={fitting('stuck')}
              className={`stuck${mine.stuck ? ' on' : ''}`}
              aria-pressed={mine.stuck}
              onClick={(e) => {
                send({ k: 'stuck', on: !mine.stuck });
                e.currentTarget.blur(); // keep Space for dealing
              }}
            >
              {mine.stuck ? (
                <>
                  Stuck <small>{waitingOn > 0 ? `${active.length - waitingOn}/${active.length}` : 'reshuffling'}</small>
                </>
              ) : (
                <>
                  I'm stuck {active.length > waitingOn && <small>{active.length - waitingOn}/{active.length}</small>}
                </>
              )}
            </button>
          )}
          {vote?.pressing && (
            <button
              type="button"
              ref={fitting('vote')}
              className={`stuck vote${vote.mine ? ' on' : ''}`}
              aria-pressed={vote.mine}
              onClick={(e) => {
                perform('vote', room);
                e.currentTarget.blur();
              }}
            >
              End round {vote.voted > 0 && vote.voters > 1 && <small>{vote.voted}/{vote.voters}</small>}
            </button>
          )}
          </div>
          </div>
          )}

          {/* Going out is a call, made from the very place the nertz pile stood. */}
          {!frozen && me.nertzCount === 0 && (
            <button type="button" className="nertz" style={{ ...box(me.nertz), fontSize: me.nertz.w * 0.215 }} onClick={() => send({ k: 'nertz' })}>
              Nertz!
            </button>
          )}
        </>
      )}

      {/* Where a card in hand may go is for the player to see for themselves: no pile is outlined for it until it is
          near enough one to go there if let go (`.landing.pile`). The tray is, for a finished pile: that says nothing. */}
      {carrying && <div className={`ring${hot ? ' hot' : ''}`} style={box(L.trayOpen)} />}
      <div ref={preview} className="landing" hidden />

      {ghosts.map((g) => (
        <Ghost key={g.key} c={g.c} off={g.off} look={looks.get(g.c.card.owner) ?? PLAIN_LOOK} gone={() => ghostGone(g.key)} />
      ))}
      <Cards cards={L.cards} game={game} byId={byId} before={before} reburied={reburied} deck={deck} looks={looks} prefs={prefs} replay={replay} replaying={replaying} results={results} pace={finalePace} stage={stage} tray={tray} cardClass={cardClass} handles={handles} />

      {/* (Not while the pile is in hand, on its way: that is what the notice asks for.) */}
      <Opening room={room} at={{ x: L.felt.cx, y: L.felt.cy }} chat={L.fit.chat ?? NOWHERE} onSeats={seatsOpen || reading ? undefined : () => setSeating(true)} />

      {/* And for everyone, across the middle of the table: who it was, or that the round was ended by agreement or the table jammed. It comes, stands a moment, and is gone before the piles are washed. */}
      {(called || ended) && stage !== 'sheet' && !dimming && (
        <div key={`got${room.round}`} className="gotnertz" style={{ left: L.middle.x, top: L.middle.y, width: L.middle.w, height: L.middle.h, fontSize: clamp(L.middle.w * 0.075, 22, 76) }}>
          <span>{ended === 'vote' ? 'Round ended by agreement' : ended === 'jam' ? 'The table jammed!' : `${andList(out.map((seat) => (seat === you ? 'You' : name(seat))))} got Nertz!`}</span>
        </div>
      )}
      {/* Snipes you were in (who by, or whom) and the reshuffle of a table that was stuck: across the middle, each there and gone in a second or so; more at once stack as a feed does, the newest in the middle and those before it moving up. */}
      {said.length > 0 && !called && !ended && (
        <div ref={saidBox} className="gotnertz sniped" style={{ left: L.middle.x, top: L.middle.y, width: L.middle.w, height: `calc(${L.middle.h / 2}px + 0.55em)`, fontSize: clamp(L.middle.w * 0.06, 20, 60) }}>
          {said.map((s) =>
            s.k === 'reshuffle' ? (
              <span key={s.id} className="reshuffle" onAnimationEnd={(e) => e.target === e.currentTarget && saidDone(s.id)}>
                Reshuffle!
              </span>
            ) : (
              <span key={s.id} style={{ color: backColour(s.by === you ? s.of : s.by) }} onAnimationEnd={(e) => e.target === e.currentTarget && saidDone(s.id)}>
                {s.by === you ? `You sniped ${name(s.of)}!` : `Sniped by ${name(s.by)}!`}
              </span>
            ),
          )}
        </div>
      )}
      {/* Somebody beat somebody else to a pile: the same, small, along the lower edge of the felt, where no pile lies; more at once stack upward. */}
      {asides.length > 0 && !called && !ended && (
        <div ref={asideBox} className="gotnertz sniped aside" style={{ left: L.middle.x, top: L.middle.y + L.middle.h - clamp(L.middle.w * 0.026, 13, 24) * 0.9, width: L.middle.w, height: clamp(L.middle.w * 0.026, 13, 24) * 1.8, fontSize: clamp(L.middle.w * 0.026, 13, 24) }}>
          {asides.map((a) => (
            <span key={a.id} onAnimationEnd={(e) => e.target === e.currentTarget && asideDone(a.id)}>
              <b style={{ color: nameColour(backColour(a.by)) }}>{name(a.by)}</b> sniped <b style={{ color: nameColour(backColour(a.of)) }}>{name(a.of)}</b>
            </span>
          ))}
        </div>
      )}
      {stamps.map((s) => (
        <div key={`shout${s.seat}`} className="shout" style={{ left: s.x, top: s.y, width: s.w, height: s.h, fontSize: s.size }}>
          <span>Nertz!</span>
        </div>
      ))}

      {/* Top right while your own card in hand may still land. */}
      {grace.includes(you) && room.timerMs !== null && (
        <div className="grace" ref={fitting('countdown')} style={{ top: countdownTop(L) }}>
          <span>Play it!</span>
          <GraceRing ms={room.timerMs} label="Put your card down" />
        </div>
      )}

      {finale && lastRound && plan && <Finale plan={plan} cleared={cleared} game={game} scores={lastRound.scores} name={(seat) => line(seat)?.name ?? name(seat)} stage={stage} looks={dress} pace={finalePace} />}
      {/* A button of its own (a tap meant for a card must not throw the end of the round away), in the bar on a phone. */}
      {playingOut && (
        // Level with the menu's button, on every screen (so clear of what the screen keeps at its bottom, as that is). On
        // a phone the middle of the bottom edge is for your own pile: it stands where the layout gives it a place (`skipAt`).
        <button
          type="button"
          ref={fitting('skip')}
          className={`skip${skipX !== null ? ' aside' : ''}`}
          style={{ top: fit.knobs ? fit.knobs.y + fit.knobs.h / 2 : undefined, left: skipX ?? undefined }}
          aria-label="Skip to the scores"
          data-tip="Skip to the scores"
          onClick={skip}
        >
          <FastForward />
          <small>Esc</small>
        </button>
      )}
      {/* Beside it, once the next round is dealt: the way there. (Upright, at the other end of the bar, in the stopped clock's place: finale.css.) */}
      {playingOut && onward && (
        <button type="button" className={`go onward${skipX !== null ? ' aside' : ''}`} style={{ top: fit.knobs ? fit.knobs.y + fit.knobs.h / 2 : undefined, ...(L.shape === 'tall' ? { right: W - (fit.knobs?.x ?? W) + 10 } : { left: skipX ?? undefined }) }} onClick={onward.go}>
          {onwardSays(onward, skipX !== null)}
        </button>
      )}
    </div>
    {paused && pausedBy?.resuming && <Resuming ms={room.timerMs} />}
    {paused && pausedBy && !pausedBy.resuming && (
      <div className="paper-card" role="dialog" aria-label="Paused">
        <h2>Paused</h2>
        {pausedBy.by === 'update' ? (
          // (Paused by the server stopping for an update; `done` once a server is back with the table, and play can go on. What the line is doing meanwhile is not this card's to say: LineCard.tsx `Line`.)
          <>
            <p>Game paused while the server updates.</p>
            {pausedBy.done && <p className="done">Update complete. Ready to resume.</p>}
          </>
        ) : (
          // (Where nobody else can come, who paused it is no news: only you could have, or the window did when you left it.)
          others && <p>{pausedBy.id === room.me ? 'You paused the round.' : `${room.players.find((p) => p.id === pausedBy.id)?.name ?? 'Someone'} paused the round.`}</p>
        )}
        {canResume(room) && online && (
          <button type="button" className="go" autoFocus={!reading} onClick={() => pause(false)}>
            Resume game
          </button>
        )}
      </div>
    )}
    {stage === 'sheet' && sheet}
    {seatsOpen && seats(unseat)}
    {/* The round's clock, where the table has a free place for it. (Under the score sheet, which covers it.) */}
    {room.clock && <Clock clock={room.clock} at={clockAt(L)} />}
    </>
  );
}
