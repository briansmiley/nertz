// How someone plays: a `Profile`, taken of the hands they played, each round played back from its log
// (server/roundlog.ts). All of the measuring is here and in server/notice.ts (how a hand notices its moves, which is
// one part of a profile): each measure is one small function over one hand's round (`Hand`), adding what it finds to
// what is `Taken` of every hand so far, and `Profile` is all of it in a few numbers. Kept nowhere: worked out from the
// logs when asked for (scripts/notice.ts prints one beside each bot level's). A bot can be given one to play from
// (server/bot.ts `botLike`), and reads nothing of this file but the `Profile` type.
import { isHidden, landed, landsAt } from '../shared/engine';
import type { Card, GameState, PlayerState } from '../shared/types';
import { candidates, fullness, type Candidate } from './bot';
import { noticedOf, pooled, spread, summary, type Notice, type Spread, type Summary } from './notice';
import { replay, type Entry, type RoundLog } from './roundlog';

/** How full the middle is, in thirds of its slots holding a pile (`fullness`: a share, so not how many are seated). */
export const FILLS = ['low', 'mid', 'high'] as const;
export type Fill = (typeof FILLS)[number];
const fillOf = (state: GameState): Fill => FILLS[Math.min(FILLS.length - 1, Math.floor(fullness(state.players.length, state.slots.filter((pile) => pile !== null).length) * FILLS.length))]!;

/** A nertz pile of this many cards or fewer is running low. */
export const NERTZ_LOW = 4;
/** A card that had lain on top of its pile this long (ms) when the card before it went out was waiting for it. */
export const READY_MS = 3000;

/** Where a card was taken up from, and where it was put down. */
export const SOURCES = ['nertz', 'waste', 'work'] as const;
export type Source = (typeof SOURCES)[number];
export const PLACES = ['middle', 'work'] as const;
export type Place = (typeof PLACES)[number];

/**
 * A pace, and how much was missed at it: the times between its actions (a card played, a draw, a finished pile carried
 * off), and of its `draws`, how many were made `past` a card of its own that could have gone out to the middle.
 */
export interface Pace {
  gap: Spread;
  draws: number;
  past: number;
}

/**
 * How someone plays, of all the `hands` it is taken of; every time in ms, as it was at their window (`clock`), and
 * each a spread (how many, the middle, the slow end), not one number.
 */
export interface Profile {
  hands: number;
  /**
   * How their moves are noticed, by kind of move (made, drawn past, played elsewhere, gone), the time between their
   * actions (`gap`), and before a draw made with nothing to play (`idle`): server/notice.ts.
   */
  notice: Summary;
  /** Their pace and their misses by how full the middle was as they acted (`Fill`), at tables of every size together. */
  full: Record<Fill, Pace>;
  /** The same by how many hands were dealt, however full the middle: fullness is a share, so every size of table goes through all of it. */
  seats: Record<number, Pace>;
  /** The same by whether their nertz pile was running low (`NERTZ_LOW`) or not yet. */
  nertz: Record<'high' | 'low', Pace>;
  /**
   * Hand speed: from taking a card up (`hold`) to putting it down (`move`), by where from and where to. Only moves
   * that had a `hold` before them, which every move a window makes has (dragged or tapped: for a tapped one this is
   * the time between the two taps); a bot's have none.
   */
  carry: Record<Source, Record<Place, Spread>>;
  /**
   * Drawing, from a group coming down: to the next draw, with nothing anywhere to play (`bare`: how fast they draw);
   * and to whatever they did next, the card it turned up having a play (`play`: how long they pause on it).
   */
  draws: { bare: Spread; play: Spread };
  /**
   * Following a run: a card went out to the middle and the next of its suit lay on top of a pile of theirs, with
   * nowhere to go till then. How long till they took that one up to play it: after someone else's card, apart by
   * whether theirs had lain there waiting for it (`ready`: `READY_MS` or more) or not (`unready`: it has to be
   * noticed); and after a card of their own (`then`: the next of the run).
   */
  follow: { ready: Spread; unready: Spread; then: Spread };
  /** Of the cards they took up (`taken`), how many they put back where they were (`back`). */
  held: { taken: number; back: number };
  /**
   * Of the moves to the middle they `tried`, how many were `refused` (someone got there first); and the races the
   * server judged (a `judged` with a snipe): `lost`, their card sniped, and `won`, theirs the snipe.
   */
  middle: { tried: number; refused: number; won: number; lost: number };
  /** How soon they say they are stuck: since the last card they played, or the round's opening. */
  stuck: Spread;
}

/** A `Pace` before it is one: every time. */
interface Tempo {
  gaps: number[];
  draws: number;
  past: number;
}

/** What has been taken of every hand so far: a `Profile` before it is one, every time kept. */
interface Taken {
  notices: Notice[];
  full: Record<Fill, Tempo>;
  seats: Record<number, Tempo>;
  nertz: Record<'high' | 'low', Tempo>;
  carry: Record<Source, Record<Place, number[]>>;
  draws: { bare: number[]; play: number[] };
  follow: { ready: number[]; unready: number[]; then: number[] };
  held: Profile['held'];
  middle: Profile['middle'];
  stuck: number[];
}

const tempo = (): Tempo => ({ gaps: [], draws: 0, past: 0 });
const places = (): Record<Place, number[]> => ({ middle: [], work: [] });
const fresh = (): Taken => ({
  notices: [],
  full: { low: tempo(), mid: tempo(), high: tempo() },
  seats: {},
  nertz: { high: tempo(), low: tempo() },
  carry: { nertz: places(), waste: places(), work: places() },
  draws: { bare: [], play: [] },
  follow: { ready: [], unready: [], then: [] },
  held: { taken: 0, back: 0 },
  middle: { tried: 0, refused: 0, won: 0, lost: 0 },
  stuck: [],
});

/**
 * One hand's round, to take a measure of: the log's entries; the round played back, `states[i]` as the cards lay
 * before `events[i]` and `states[i + 1]` after it; and `at[i + 1]`, when that entry happened as this hand's window had
 * it (`clock`).
 */
interface Hand {
  seat: number;
  events: readonly Entry[];
  states: readonly GameState[];
  at: readonly number[];
}

/**
 * When each state of a round played back came, as `seat`'s window had it. A log's times are when a thing reached the
 * server: half a round trip (its latest `lag`; before the first, that one) after `seat` did a thing of its own, and
 * half of one before it saw anyone else's. Never back in time: a thing it did before it could have seen another is
 * taken to be done as it saw it. With no lag told (a bot's hand), the log's own times.
 */
function clock(events: readonly Entry[], states: readonly GameState[], seat: number): number[] {
  let lag = 0;
  for (const [, s, what] of events) {
    if (s !== seat || what.k !== 'lag') continue;
    lag = what.ms;
    break;
  }
  const at = [0];
  events.forEach(([t, s, what], i) => {
    if (s === seat && what.k === 'lag') lag = what.ms;
    // (Someone else's that left the table as it was, their lag told, say, is seen by nobody: it puts nothing forward.)
    if (s !== seat && states[i + 1] === states[i]) at.push(at.at(-1)!);
    else at.push(Math.max(at.at(-1)!, t + (s === seat ? -lag : lag) / 2));
  });
  return at;
}

const handOf = (state: GameState, seat: number): PlayerState | undefined => state.players.find((p) => p.seat === seat);
/** The cards on top of its piles: the ones it could play. */
const tops = (p: PlayerState): Card[] => [p.nertz.at(-1), p.waste.at(-1), ...p.work.map((w) => w.cards.at(-1))].filter((c): c is Card => !!c && !isHidden(c));
/** The moves it could make out to the middle. */
const toMiddle = (state: GameState, seat: number): Candidate[] => candidates(state, seat).filter((m) => !m.to);
/** Entry `i` is something it did, and it was taken: one of `kinds`. */
const did = (h: Hand, i: number, kinds: readonly string[]): boolean => {
  const [, seat, what, refused] = h.events[i]!;
  return seat === h.seat && refused === undefined && kinds.includes(what.k);
};
/** Its actions: what its pace is counted in. */
const ACTIONS = ['move', 'draw', 'clear'];

/**
 * Its pace and its misses (`Tempo`), each action counted in every one of the `buckets` the table as it acted is in:
 * how full the middle was, how many were dealt in, how low its nertz pile was.
 */
function paced(h: Hand, buckets: (state: GameState) => Tempo[]): void {
  let last: number | null = null;
  h.events.forEach(([t, , what], i) => {
    if (!did(h, i, ACTIONS)) return;
    const now = h.at[i + 1]!;
    const past = what.k === 'draw' && toMiddle(landed(h.states[i]!, t), h.seat).length > 0;
    for (const bucket of buckets(h.states[i]!)) {
      if (last !== null) bucket.gaps.push(now - last);
      if (what.k === 'draw') bucket.draws++;
      if (past) bucket.past++;
    }
    last = now;
  });
}

/** Hand speed (`Profile.carry`), and the cards taken up and put back (`Profile.held`). */
function carried(h: Hand, into: Pick<Taken, 'carry' | 'held'>): void {
  let held: { card: string; at: number; from: Source } | null = null;
  h.events.forEach(([, seat, what, refused], i) => {
    if (seat !== h.seat) return;
    if (what.k === 'hold' && refused === undefined) {
      const p = handOf(h.states[i]!, h.seat)!;
      held = { card: what.cardId, at: h.at[i + 1]!, from: p.nertz.at(-1)?.id === what.cardId ? 'nertz' : p.waste.some((c) => c.id === what.cardId) ? 'waste' : 'work' };
      into.held.taken++;
    } else if (what.k === 'move') {
      if (held?.card === what.cardId && refused === undefined) into.carry[held.from][what.to.k === 'work' ? 'work' : 'middle'].push(h.at[i + 1]! - held.at);
      held = null;
    } else if (what.k === 'release') {
      if (held && refused === undefined) into.held.back++;
      held = null;
    } else if (what.k === 'away' || what.k === 'up') held = null; // (the `release` after it is the server's, for them)
  });
}

/** Its moves to the middle, tried and refused, and the races the server judged (`Profile.middle`). */
function raced(h: Hand, into: Taken['middle']): void {
  for (const [, seat, what, refused] of h.events) {
    if (what.k === 'move' && seat === h.seat && what.to.k !== 'work') {
      into.tried++;
      if (refused !== undefined) into.refused++;
    } else if (what.k === 'judged' && what.snipe) {
      if (seat === h.seat) into.lost++;
      else if (what.snipe.by === h.seat) into.won++;
    }
  }
}

/** Drawing (`Profile.draws`): from each group coming down to the next thing it did (a card taken up or played, a draw). */
function drawn(h: Hand, into: Taken['draws']): void {
  h.events.forEach((_, i) => {
    if (!did(h, i, ['draw'])) return;
    const group = handOf(h.states[i + 1]!, h.seat)?.draw;
    if (!group) return; // (the waste turned over: nothing came down)
    const down = h.at[i + 1]! + landsAt(group) - group.at;
    let next = i + 1;
    while (next < h.events.length && !did(h, next, ['move', 'draw', 'hold'])) next++;
    if (next === h.events.length) return;
    const state = landed(h.states[next]!, h.events[next]![0]);
    const p = handOf(state, h.seat)!;
    if (p.draw) return; // (called off: it took the card under the group)
    const moves = candidates(state, h.seat);
    const top = p.waste.at(-1)?.id;
    const waited = Math.max(0, h.at[next + 1]! - down);
    if (moves.some((m) => m.card.id === top)) into.play.push(waited);
    else if (moves.length === 0 && h.events[next]![2].k === 'draw') into.bare.push(waited);
  });
}

/** How soon it says it is stuck (`Profile.stuck`). */
function stuck(h: Hand, into: number[]): void {
  let since = 0;
  h.events.forEach(([, , what], i) => {
    if (!did(h, i, ['move', 'stuck'])) return;
    if (what.k === 'move') since = h.at[i + 1]!;
    else if (what.k === 'stuck' && what.on) into.push(h.at[i + 1]! - since);
  });
}

/** Following a run (`Profile.follow`): of each card that went out to the middle, anyone's, whether it had the next of the suit on top of a pile, and how long till it took that up to play it. */
function followed(h: Hand, into: Taken['follow']): void {
  h.events.forEach(([, seat, what, refused], i) => {
    if (what.k !== 'move' || refused !== undefined || what.to.k === 'work') return;
    const [before, after] = [h.states[i]!, h.states[i + 1]!];
    const slot = after.slots.findIndex((pile) => pile?.cards.at(-1)?.id === what.cardId);
    const p = handOf(after, h.seat);
    if (slot < 0 || !p) return;
    const pile = after.slots[slot]!.cards;
    const next = tops(p).find((c) => c.suit === pile[0].suit && c.rank === pile.length + 1);
    // (Only if this is what let it out: with another pile of the suit as high, it could have gone already.)
    if (!next || !toMiddle(after, h.seat).some((m) => m.card.id === next.id) || toMiddle(before, h.seat).some((m) => m.card.id === next.id)) return;
    const there = (state: GameState): boolean => tops(handOf(state, h.seat)!).some((c) => c.id === next.id);
    let since = i;
    while (since > 0 && there(h.states[since - 1]!)) since--;
    // (One turned up by a draw lay there from when its group came down.)
    const group = h.events[since - 1]?.[2].k === 'draw' ? handOf(h.states[since]!, h.seat)?.draw : null;
    const up = h.at[since]! + (group ? landsAt(group) - group.at : 0);
    const now = h.at[i + 1]!;
    const times = seat === h.seat ? into.then : now - up >= READY_MS ? into.ready : into.unready;
    let took: number | null = null;
    for (let k = i + 1; k < h.events.length; k++) {
      const [, , then] = h.events[k]!;
      if (did(h, k, ['hold']) && then.k === 'hold' && then.cardId === next.id) took = h.at[k + 1]!;
      else if (did(h, k, ['release'])) took = null;
      else if (did(h, k, ['move']) && then.k === 'move' && then.cardId === next.id) {
        if (then.to.k !== 'work') times.push(Math.max(0, (took ?? h.at[k + 1]!) - now));
        return;
      }
      // Gone before it was played: the pile took someone else's card, or its own draw buried it.
      const state = h.states[k + 1]!;
      if (state.slots[slot]?.cards.length !== pile.length || !there(state)) return;
    }
  });
}

/**
 * Takes a profile of hands, round by round: `saw` takes in the hands `seats` of a round, played back (it throws, with
 * nothing taken in, if the log is not this engine's: `replay`), and `profile` is how they played, all together.
 */
export function profiling(): { saw(log: Pick<RoundLog, 'dealt' | 'events'>, seats: readonly number[]): void; profile(): Profile } {
  const taken = fresh();
  return {
    saw(log, seats) {
      const states = replay(log).map((s) => s.state);
      const dealt = log.dealt.players.length;
      for (const seat of seats) {
        const h: Hand = { seat, events: log.events, states, at: clock(log.events, states, seat) };
        taken.notices.push(noticedOf(states, h.at, seat));
        const table = (taken.seats[dealt] ??= tempo());
        paced(h, (state) => [taken.full[fillOf(state)], table, taken.nertz[(handOf(state, seat)?.nertz.length ?? 0) > NERTZ_LOW ? 'high' : 'low']]);
        carried(h, taken);
        raced(h, taken.middle);
        drawn(h, taken.draws);
        stuck(h, taken.stuck);
        followed(h, taken.follow);
      }
    },
    profile() {
      const pace = (t: Tempo): Pace => ({ gap: spread(t.gaps), draws: t.draws, past: t.past });
      const put = (c: Record<Place, number[]>): Record<Place, Spread> => ({ middle: spread(c.middle), work: spread(c.work) });
      const { full, nertz, carry, draws, follow } = taken;
      return {
        hands: taken.notices.length,
        notice: summary(pooled(taken.notices)),
        full: { low: pace(full.low), mid: pace(full.mid), high: pace(full.high) },
        seats: Object.fromEntries(Object.entries(taken.seats).map(([n, t]) => [n, pace(t)])),
        nertz: { high: pace(nertz.high), low: pace(nertz.low) },
        carry: { nertz: put(carry.nertz), waste: put(carry.waste), work: put(carry.work) },
        draws: { bare: spread(draws.bare), play: spread(draws.play) },
        follow: { ready: spread(follow.ready), unready: spread(follow.unready), then: spread(follow.then) },
        held: { ...taken.held },
        middle: { ...taken.middle },
        stuck: spread(taken.stuck),
      };
    },
  };
}
