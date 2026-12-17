import { describe, expect, it } from 'vitest';
import { PLAIN_LOOK } from '../shared/protocol';
import type { PlayerView, RoomView, RoundLine } from '../shared/types';
import { playerColours, shownAt, type Sitter } from './colours';

const OWN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
/** Each one's colour, in the order given. */
const seen = (groups: Sitter[][], viewer: number | null) => groups.flat().map((p) => playerColours(groups, viewer).get(p.id));

describe('playerColours', () => {
  it('is each their seat\'s colour when nobody chose one', () => {
    expect(playerColours([], null).size).toBe(0);
    expect(seen([[{ id: 0, seat: 0 }, { id: 1, seat: 1 }, { id: 2, seat: 4 }]], 1)).toEqual([0, 1, 4]);
  });

  it('gives a player the colour they chose, and whoever sat in that colour the one they left', () => {
    // Seat 2 would be green (3): the bot in seat 3 takes seat 2's gold, and nobody else changes.
    expect(seen([[{ id: 0, seat: 0 }, { id: 1, seat: 1 }, { id: 2, seat: 2, colour: 3 }, { id: 3, seat: 3 }]], 0)).toEqual([0, 1, 3, 2]);
    // A colour no seated player has: nobody else changes.
    expect(seen([[{ id: 0, seat: 0, colour: 6 }, { id: 1, seat: 1 }]], 1)).toEqual([6, 1]);
  });

  it('gives a colour two chose to whoever came to the table first, and the other their own seat\'s', () => {
    expect(seen([[{ id: 5, seat: 0, colour: 4 }, { id: 2, seat: 1, colour: 4 }, { id: 0, seat: 2 }]], 0)).toEqual([0, 4, 2]);
  });

  it('gives the viewer the colour they chose, whoever else chose it first', () => {
    const both = [[{ id: 5, seat: 0, colour: 4 }, { id: 2, seat: 1, colour: 4 }, { id: 0, seat: 2 }]];
    expect(seen(both, 5)).toEqual([4, 1, 2]);
    expect(seen(both, 2)).toEqual([0, 4, 2]);
  });

  it('gives whoever loses their colour the next one free, when their own seat\'s is taken too: not an empty seat\'s', () => {
    // Both chose blue (1): the first has it, and the other, whose seat's it was, takes the colour of the first's seat.
    expect(seen([[{ id: 0, seat: 0, colour: 1 }, { id: 1, seat: 1, colour: 1 }]], null)).toEqual([1, 0]);
    expect(seen([[{ id: 0, seat: 3, colour: 4 }, { id: 1, seat: 4, colour: 4 }]], null)).toEqual([4, 3]);
    // A viewer who chose none is bumped like anyone: the other chose the viewer's red.
    expect(seen([[{ id: 0, seat: 0 }, { id: 1, seat: 1, colour: 0 }]], 0)).toEqual([1, 0]);
  });

  it('never gives two one colour', () => {
    const many = OWN.map((seat) => ({ id: 9 - seat, seat, colour: seat % 3 }));
    for (const viewer of [null, 0, 5, 9]) expect(seen([many], viewer).sort()).toEqual(OWN);
  });

  it('leaves an earlier group as it is, whoever comes after: the viewer too, and someone in a seat already had', () => {
    const round = [{ id: 0, seat: 0, colour: 4 }, { id: 1, seat: 1 }, { id: 2, seat: 2 }];
    const alone = seen([round], null);
    // Later: one who chose a colour of the round's, one who chose the colour of a seat of it, one in a seat of it.
    const later = [{ id: 3, seat: 3, colour: 4 }, { id: 4, seat: 4, colour: 1 }, { id: 5, seat: 2 }];
    for (const viewer of [null, 3, 4, 5]) {
      const all = seen([round, later], viewer);
      expect(all.slice(0, 3)).toEqual(alone);
      expect(new Set(all).size).toBe(6);
    }
  });
});

describe('shownAt', () => {
  const player = (id: number, seat: number | null, colour?: number): PlayerView => ({ id, seat, ...(seat !== null && { sat: id }), name: `P${id}`, connected: true, score: 0, rounds: 0, calls: 0, isHost: id === 0, look: { ...PLAIN_LOOK, ...(colour !== undefined && { colour }) } });
  const room = (me: number, players: PlayerView[]): RoomView => ({ me, players }) as RoomView;
  /** The line of a round just scored, of the player `id` who had `seat` in it and had chosen `colour`. */
  const line = (id: number, seat: number, colour?: number) => ({ id, seat, look: { ...PLAIN_LOOK, ...(colour !== undefined && { colour }) } }) as RoundLine;
  /** The finished table of a round with those lines, and who is in the room now. */
  const finished = (me: number, lines: RoundLine[], players: PlayerView[]): RoomView => ({ me, players, phase: 'results', rounds: [{ scores: lines }] }) as RoomView;

  it('is yours alone at no table: the colour you chose, or the first', () => {
    expect(shownAt(null, null)).toEqual({ players: {}, seats: OWN, yours: 0 });
    expect(shownAt(null, 7)).toEqual({ players: {}, seats: OWN, yours: 7 });
  });

  it('goes by what you chose here, not by what the table has heard of you', () => {
    const shown = shownAt(room(1, [player(0, 0, 4), player(1, 1, 2)]), 4);
    expect(shown.seats.slice(0, 2)).toEqual([0, 4]);
    expect(shown.players).toEqual({ 0: 0, 1: 4 });
    expect(shown.yours).toBe(4);
    expect(shownAt(room(1, [player(0, 0, 4), player(1, 1, 2)]), null).seats.slice(0, 2)).toEqual([4, 1]);
  });

  it('shows someone watching the colour they chose as theirs, and the seated as anyone sees them', () => {
    const shown = shownAt(room(2, [player(0, 0, 4), player(1, 1, 4), player(2, null)]), 4);
    expect(shown.seats.slice(0, 2)).toEqual([4, 1]);
    expect(shown.yours).toBe(4);
    expect([...shown.seats].sort()).toEqual(OWN);
  });

  it('keeps the finished table\'s cards in their players\' colours when one of them leaves, and when someone else takes the seat', () => {
    const lines = [line(0, 0), line(1, 1, 7), line(2, 2)];
    const all = shownAt(finished(0, lines, [player(0, 0), player(1, 1, 7), player(2, 2)]), null);
    expect(all.seats.slice(0, 3)).toEqual([0, 7, 2]);
    // P1 has left: the cards from seat 1 are theirs still.
    const left = shownAt(finished(0, lines, [player(0, 0), player(2, 2)]), null);
    expect(left).toEqual(all);
    // P3 sits down in the seat, having chosen green (3), then one who chose P1's purple: the cards do not change, and each newcomer has a colour of their own.
    for (const wish of [3, 7]) {
      const taken = shownAt(finished(0, lines, [player(0, 0), player(3, 1, wish), player(2, 2)]), null);
      expect(taken.seats.slice(0, 3)).toEqual([0, 7, 2]);
      expect(taken.players).toEqual({ ...all.players, 3: wish === 3 ? 3 : 1 });
      // On the newcomer's own screen too: the round was not theirs.
      expect(shownAt(finished(3, lines, [player(0, 0), player(3, 1, wish), player(2, 2)]), wish).seats.slice(0, 3)).toEqual([0, 7, 2]);
    }
    // Dealt again, the seat is whoever sits there.
    expect(shownAt(room(0, [player(0, 0), player(3, 1, 3), player(2, 2)]), null).seats.slice(0, 3)).toEqual([0, 3, 2]);
  });

  it('goes by what a player of the finished round has chosen since, while they are there', () => {
    const lines = [line(0, 0), line(1, 1, 7)];
    expect(shownAt(finished(0, lines, [player(0, 0), player(1, 1, 5)]), null).seats.slice(0, 2)).toEqual([0, 5]);
    // Stood up to watch, they are in the room still, and their cards are theirs.
    expect(shownAt(finished(0, lines, [player(0, 0), player(1, null, 5)]), null).seats.slice(0, 2)).toEqual([0, 5]);
  });
});
