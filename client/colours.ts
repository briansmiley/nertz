// Whose colour is which, on this screen. A seat has a colour of its own (client/cards/Face.tsx `BACKS`, in order), and
// a player may have chosen one for their cards at every table (`Look.colour`, from `Prefs.colour`). You always see
// yourself in yours; everyone else in theirs unless two would have the same, and whoever chose none in their seat's
// unless someone has it. So two screens may show one player in two colours: nothing of the game goes by a colour.
import { createContext, useContext } from 'react';
import { hasSeat } from '../shared/protocol';
import type { RoomView } from '../shared/types';
import { BACKS } from './cards/Face';

/** Someone seated: where, when they sat down (`PlayerView.sat`), and the colour they chose, if any. */
export interface Sitter {
  seat: number;
  sat?: number | undefined;
  colour?: number | undefined;
}

/**
 * Every seat's colour (which of `n`, one to a seat), no two the same, on the screen of whoever sits in `viewer`
 * (null: nobody, a window that only watches). The colours chosen are given first: the viewer's own, then the others'
 * in the order they sat down, so of two who chose the same the earlier has it. Every other seat (nobody chose for it,
 * or its player's choice was taken) keeps its own colour if nobody has it, and those left take the colours still free,
 * in order. With nothing chosen that is each seat its own.
 */
export function seatColours(sitters: readonly Sitter[], viewer: number | null, n: number = BACKS.length): number[] {
  const of = new Array<number | undefined>(n).fill(undefined);
  const taken = new Set<number>();
  const give = (seat: number, colour: number): void => {
    of[seat] = colour;
    taken.add(colour);
  };
  const first = (p: Sitter): number => (p.seat === viewer ? 0 : 1);
  const choosers = sitters.filter((p) => p.colour !== undefined && p.colour < n && p.seat < n).sort((a, b) => first(a) - first(b) || (a.sat ?? 0) - (b.sat ?? 0) || a.seat - b.seat);
  for (const p of choosers) if (!taken.has(p.colour!)) give(p.seat, p.colour!);
  for (let seat = 0; seat < n; seat++) if (of[seat] === undefined && !taken.has(seat)) give(seat, seat);
  const free = of.map((_, colour) => colour).filter((colour) => !taken.has(colour));
  return of.map((colour) => colour ?? free.shift()!);
}

/** The colours on a screen: each seat's (`seatColours`), and yours: your seat's, or without a seat the one you chose (the first, with none chosen). */
export interface Shown {
  seats: readonly number[];
  yours: number;
}

/**
 * The colours on the screen of whoever is `room.me`, who chose `chosen` for themselves (`Prefs.colour`: gone by at
 * once, not when the table has heard of it). At no table (null) there is only yours.
 */
export function shownAt(room: RoomView | null, chosen: number | null): Shown {
  const players = room?.players ?? [];
  const me = players.find((p) => p.id === room?.me);
  const sitters = players.filter(hasSeat).map((p) => ({ seat: p.seat, sat: p.sat, colour: p === me ? (chosen ?? undefined) : p.look.colour }));
  const seats = seatColours(sitters, me?.seat ?? null);
  return { seats, yours: (me && hasSeat(me) ? seats[me.seat] : chosen) ?? 0 };
}

/** What everything drawn goes by (client/App.tsx `Coloured` says what it is). With nothing said, each seat its own colour. */
export const Colours = createContext<Shown>(shownAt(null, null));

/** A seat's colour on this screen: its player's cards' backs, and their name. */
export const useBackColour = (): ((seat: number) => string) => {
  const { seats } = useContext(Colours);
  return (seat) => BACKS[seats[seat] ?? 0]!;
};

/** Your own colour on this screen. */
export const useYourColour = (): string => BACKS[useContext(Colours).yours]!;
