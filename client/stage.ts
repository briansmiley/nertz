// Which round this window is at (`useRoundHere`), and where the table is in its life (see `Stage`): worked out while
// rendering from the room and what this window keeps of its own: the finished round it is still at, and how far it has
// got through the end of it.
import { useMemo, useRef, useState } from 'react';
import { beforeStart, inRound, plays } from '../shared/engine';
import type { Look } from '../shared/protocol';
import type { RoomView } from '../shared/types';
import { revealed, type Stage } from './layout';
export { ending } from './layout';

/**
 * The scored room whose round this window is at, given the one it was at (`was`): the room itself while it is scored,
 * and still that one once the next round is dealt, so a deal takes nobody from the end of a round. Null: it is at the
 * table as it is. Whoever deals goes with their deal, and everyone with the dealer's Start: nobody misses play.
 */
export function lingering(room: RoomView | null, was: RoomView | null): RoomView | null {
  if (room?.phase === 'results') return room;
  if (!room?.game || !was || was.code !== room.code || was.round + 1 !== room.round || !beforeStart(room.game)) return null;
  return room.players.find((p) => p.id === room.me)?.isHost ? null : was;
}

/** The room with the finished table of `end` still on it: who is here, and all else of the room, is as it is now. */
export const withTableOf = (end: RoomView, room: RoomView): RoomView => {
  const { phase, round, rounds, game, seat, clock, timerMs, paused } = end;
  return { ...room, phase, round, rounds, game, seat, clock, timerMs, paused };
};

/** The way from a finished round to the deal that is waiting: `ready`, it also says you are ready for it (you were dealt in). */
export interface Onward {
  ready: boolean;
  go: () => void;
}

/**
 * The room as this window is at it, for everything on screen, and while it lingers at a finished round (`lingering`)
 * the way on. `say` tells the table you are ready.
 */
export function useRoundHere(room: RoomView | null, say: () => void): { room: RoomView | null; onward: Onward | null } {
  const [was, setWas] = useState<RoomView | null>(null);
  const end = lingering(room, was);
  if (end !== was) setWas(end);
  const came = useRef({ room, at: 0 });
  if (came.current.room !== room) came.current = { room, at: performance.now() };
  /** The room this window went on to, its timer run down by how long it had been here unseen: the deal is joined where it has got to. */
  const [joined, setJoined] = useState<{ of: RoomView; room: RoomView } | null>(null);
  return useMemo(() => {
    if (!room || !end || end === room) return { room: joined && joined.of === room ? joined.room : room, onward: null };
    const me = room.players.find((p) => p.id === room.me);
    const ready = !!me && plays(me) && !!room.game && inRound(room.game, me.seat);
    const go = () => {
      const since = performance.now() - came.current.at;
      setJoined({ of: room, room: { ...room, timerMs: room.timerMs === null ? null : Math.max(0, room.timerMs - since) } });
      setWas(null);
      if (ready) say();
    };
    return { room: withTableOf(end, room), onward: { ready, go } };
  }, [room, end, joined, say]);
}

/** The step of the end of round this window is at, and the round it is of: a step of any other round means nothing. */
export interface Step {
  round: number;
  stage: Stage;
}

/** A window that comes to the table once the round is scored (a reload, a latecomer) did not watch it end: it starts at the sheet. */
export const stepAtMount = (results: boolean, round: number): Step | null => (results ? { round, stage: 'sheet' } : null);

/**
 * Live while the round is not scored. Once it is: the step this window has got to of that round's end or, before it
 * has taken one, the first (the sheet straight away, for anyone who prefers reduced motion).
 */
export function stageOf(results: boolean, round: number, step: Step | null, calm: boolean): Stage {
  if (!results) return 'live';
  if (step?.round === round) return step.stage;
  return calm ? 'sheet' : 'ruffle';
}

/** The round whose result this window has yet to show: the one being played, or the one whose end is playing out until its winner is marked. */
export const unrevealed = (stage: Stage, round: number): number | null => (revealed(stage) ? null : round);

/** The seats of everyone who sits at the table, in the round or not. (Those watching have no place at it.) */
export const seatedAt = (room: Pick<RoomView, 'players'>): number[] => room.players.flatMap((p) => (p.seat === null ? [] : [p.seat]));

/** The seats with the nertz pile on the left (`Look.nertzLeft`), by each seat's look (`dress`): the round's hands, and the empty places of whoever sits at the table without one. */
export const leftAt = (room: Pick<RoomView, 'players' | 'game'>, dress: (seat: number) => Look): number[] =>
  [...new Set([...(room.game?.players.map((g) => g.seat) ?? []), ...seatedAt(room)])].filter((seat) => dress(seat).nertzLeft);

/**
 * The seats whose hands of the round are at the table at `stage`: every one while it is played and while its end plays
 * out (whoever has gone since left their cards where they lie). Once the score sheet is up, the table is who of the
 * round is at it still: a hand is there only while whoever played it still sits where they did. (Their seat, empty or
 * someone else's by now, is no longer theirs.)
 */
export function handsAt(stage: Stage, room: RoomView): number[] {
  const seats = room.game?.players.map((g) => g.seat) ?? [];
  if (stage !== 'sheet') return seats;
  const played = (seat: number) => room.rounds.at(-1)?.scores.find((s) => s.seat === seat)?.id;
  return seats.filter((seat) => room.players.some((p) => p.seat === seat && p.id === played(seat)));
}
