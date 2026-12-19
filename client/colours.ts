// Whose colour is which, on this screen. A seat has a colour of its own (client/cards/Face.tsx `BACKS`, in order), and
// a player may have chosen one for their cards at every table (`Look.colour`, from `Prefs.colour`); whoever chose none
// would have their seat's. You always see yourself in yours, whatever anyone else has. Everyone else you see in theirs
// unless someone had it before them (`PlayerView.claim`): then, on the others' screens only, they are in one still free.
// Nobody's choice is ever changed. So two screens may show one player in two colours: nothing of the game goes by a colour.
import { createContext, useContext } from 'react';
import { hasSeat } from '../shared/protocol';
import type { PlayerView, RoomView } from '../shared/types';
import { BACKS } from './cards/Face';

/** Someone with a colour: who (`PlayerView.id`), the seat whose cards are theirs, the colour they chose, if any, and when they came by the one they would have (`PlayerView.claim`: lower is earlier). */
export interface Sitter {
  id: number;
  seat: number;
  colour?: number | undefined;
  claim?: number | undefined;
}

/**
 * Everyone's colour (which of `n`), no two the same, on the screen of `viewer` (who, or null: nobody of these). It goes
 * by the person, never by who has a seat now. Each would have the colour they chose, or their seat's (with none chosen,
 * or where theirs is had), and has it unless someone before them does: the viewer first of all, then by who came by theirs first (`claim`; with
 * none, by who came to the table first, `id`). So choosing a colour never takes it from whoever has it, but on your own
 * screen. Whoever is left without takes a colour still free, in order: first those of seats whose players have
 * another, so that an empty seat's is left for whoever sits in it. Each of `groups` is given its colours in turn, and
 * nothing that comes later changes them. With nothing chosen that is each their seat's.
 */
export function playerColours(groups: readonly (readonly Sitter[])[], viewer: number | null, n: number = BACKS.length): Map<number, number> {
  const of = new Map<number, number>();
  const taken = new Set<number>();
  const sat = new Set<number>();
  const give = (p: Sitter, colour: number): void => {
    of.set(p.id, colour);
    taken.add(colour);
  };
  const first = (p: Sitter): number => (p.id === viewer ? 0 : 1);
  for (const group of groups) {
    const order = [...group].sort((a, b) => first(a) - first(b) || (a.claim ?? a.id) - (b.claim ?? b.id) || a.id - b.id);
    for (const p of order) sat.add(p.seat);
    for (const p of order) {
      const theirs = [p.colour, p.seat].find((colour) => colour !== undefined && colour < n && !taken.has(colour));
      if (theirs !== undefined) give(p, theirs);
    }
    for (const p of order) {
      if (of.has(p.id)) continue;
      const free = Array.from({ length: n }, (_, colour) => colour).filter((colour) => !taken.has(colour));
      give(p, free.find((colour) => sat.has(colour)) ?? free[0] ?? p.seat % n); // (more people than colours: only then do two share one)
    }
  }
  return of;
}

/**
 * The colours on a screen: each person's (`players`, by `PlayerView.id`: `playerColours`), the cards' from each seat
 * (`seats`: their player's), and yours: your own there, or with none the one you chose (the first, with none chosen).
 */
export interface Shown {
  players: Readonly<Record<number, number>>;
  seats: readonly number[];
  yours: number;
}

/**
 * The colours on the screen of whoever is `room.me`, who chose `chosen` for themselves (`Prefs.colour`: gone by at
 * once, not when the table has heard of it). At no table (null) there is only yours.
 *
 * The cards on the table are their players': whoever sits at them while a round is played (someone who left it keeps
 * their seat until it is over), and on the finished table whoever played it, by its lines (`RoundLine.id`, and its
 * `look` for someone gone since), as the faces and backs go (client/Table.tsx `dress`). Someone gone had theirs before
 * anyone here, and whoever sat down or chose since came by theirs after the round's players: so the round's cards stay
 * as they are for as long as it is on the screen, whoever leaves, sits down or takes a seat left, but on the screen of
 * someone who chose one of their colours, who sees themselves in it all the same.
 */
export function shownAt(room: RoomView | null, chosen: number | null): Shown {
  const players = room?.players ?? [];
  const me = players.find((p) => p.id === room?.me);
  const wish = (p: PlayerView): number | undefined => (p === me ? (chosen ?? undefined) : p.look.colour);
  const lines = room?.phase === 'results' ? (room.rounds.at(-1)?.scores ?? []) : [];
  const cast: Sitter[] = lines.map((l) => {
    const p = players.find((q) => q.id === l.id);
    return { id: l.id, seat: l.seat, colour: p ? wish(p) : l.look?.colour, claim: p ? p.claim : -1 };
  });
  const rest: Sitter[] = players.filter(hasSeat).filter((p) => !cast.some((c) => c.id === p.id)).map((p) => ({ id: p.id, seat: p.seat, colour: wish(p), claim: p.claim }));
  /** Whose cards a seat's are: the round's player, else whoever sits there; else nobody's (an id no player has), and it has a colour all the same. */
  const holder = BACKS.map((_, seat) => (cast.find((p) => p.seat === seat) ?? rest.find((p) => p.seat === seat))?.id ?? -1 - seat);
  const empty: Sitter[] = holder.flatMap((id, seat) => (id < 0 ? [{ id, seat }] : []));
  const of = playerColours([[...cast, ...rest], empty], me?.id ?? null);
  return {
    players: Object.fromEntries([...cast, ...rest].map((p) => [p.id, of.get(p.id)!])),
    seats: holder.map((id) => of.get(id)!),
    yours: (me && of.get(me.id)) ?? chosen ?? 0,
  };
}

/** What everything drawn goes by (client/App.tsx `Coloured` says what it is). With nothing said, each seat its own colour. */
export const Colours = createContext<Shown>(shownAt(null, null));

/** The colour, on this screen, of the cards from a seat: their backs, and their player's name beside them. */
export const useBackColour = (): ((seat: number) => string) => {
  const { seats } = useContext(Colours);
  return (seat) => BACKS[seats[seat] ?? 0]!;
};

/**
 * A person's colour on this screen, where they are named apart from their cards (a line of the sheet, the chat):
 * theirs, at the table or of the round on it; for someone who is neither (a line of an earlier round, a sitting kept),
 * that of the seat they had.
 */
export const useColourOf = (): ((who: { id: number; seat: number | null }) => string) => {
  const { players, seats } = useContext(Colours);
  return (who) => BACKS[players[who.id] ?? seats[who.seat ?? 0] ?? 0]!;
};

/** Your own colour on this screen. */
export const useYourColour = (): string => BACKS[useContext(Colours).yours]!;
