import { describe, expect, it } from 'vitest';
import { PLAIN_LOOK } from '../shared/protocol';
import type { PlayerView, RoomView } from '../shared/types';
import { seatColours, shownAt } from './colours';

const OWN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

describe('seatColours', () => {
  it('is each seat its own colour when nobody chose one', () => {
    expect(seatColours([], null)).toEqual(OWN);
    expect(seatColours([{ seat: 0, sat: 0 }, { seat: 1, sat: 1 }, { seat: 4, sat: 2 }], 1)).toEqual(OWN);
  });

  it('gives a player the colour they chose, and whoever sat in that colour the one they left', () => {
    // Seat 2 would be green (3): the bot in seat 3 takes seat 2's gold, and nobody else changes.
    expect(seatColours([{ seat: 0, sat: 0 }, { seat: 1, sat: 1 }, { seat: 2, sat: 2, colour: 3 }, { seat: 3, sat: 3 }], 0)).toEqual([0, 1, 3, 2, 4, 5, 6, 7, 8, 9]);
    // A colour no seated player has: only the empty seat it was changes.
    expect(seatColours([{ seat: 0, sat: 0, colour: 6 }, { seat: 1, sat: 1 }], 1).slice(0, 2)).toEqual([6, 1]);
  });

  it('gives a colour two chose to whoever sat down first, and the other their own seat\'s', () => {
    const both = [{ seat: 0, sat: 5, colour: 4 }, { seat: 1, sat: 2, colour: 4 }, { seat: 2, sat: 0 }];
    const seen = seatColours(both, 2);
    expect(seen.slice(0, 3)).toEqual([0, 4, 2]);
    expect(new Set(seen).size).toBe(10);
  });

  it('gives the viewer the colour they chose, whoever else chose it first', () => {
    const both = [{ seat: 0, sat: 5, colour: 4 }, { seat: 1, sat: 2, colour: 4 }, { seat: 2, sat: 0 }];
    expect(seatColours(both, 0).slice(0, 3)).toEqual([4, 1, 2]);
    expect(seatColours(both, 1).slice(0, 3)).toEqual([0, 4, 2]);
  });

  it('gives whoever loses their colour the next one free, when their own seat\'s is taken too', () => {
    // Seats 0 and 1 both chose blue (1): seat 0 sat first and has it, and seat 1, whose own it was, takes the first left.
    expect(seatColours([{ seat: 0, sat: 0, colour: 1 }, { seat: 1, sat: 1, colour: 1 }], null).slice(0, 2)).toEqual([1, 0]);
    // A viewer who chose none is bumped like anyone: seat 1 chose the viewer's red.
    expect(seatColours([{ seat: 0, sat: 0 }, { seat: 1, sat: 1, colour: 0 }], 0).slice(0, 2)).toEqual([1, 0]);
  });

  it('never gives two seats one colour', () => {
    const many = OWN.map((seat) => ({ seat, sat: 9 - seat, colour: seat % 3 }));
    for (const viewer of [null, 0, 5, 9]) expect([...seatColours(many, viewer)].sort()).toEqual(OWN);
  });
});

describe('shownAt', () => {
  const player = (id: number, seat: number | null, colour?: number): PlayerView => ({ id, seat, ...(seat !== null && { sat: id }), name: `P${id}`, connected: true, score: 0, rounds: 0, calls: 0, isHost: id === 0, look: { ...PLAIN_LOOK, ...(colour !== undefined && { colour }) } });
  const room = (me: number, players: PlayerView[]): RoomView => ({ me, players }) as RoomView;

  it('is yours alone at no table: the colour you chose, or the first', () => {
    expect(shownAt(null, null)).toEqual({ seats: OWN, yours: 0 });
    expect(shownAt(null, 7)).toEqual({ seats: OWN, yours: 7 });
  });

  it('goes by what you chose here, not by what the table has heard of you', () => {
    const shown = shownAt(room(1, [player(0, 0, 4), player(1, 1, 2)]), 4);
    expect(shown.seats.slice(0, 2)).toEqual([0, 4]);
    expect(shown.yours).toBe(4);
    expect(shownAt(room(1, [player(0, 0, 4), player(1, 1, 2)]), null).seats.slice(0, 2)).toEqual([4, 1]);
  });

  it('shows someone watching the colour they chose as theirs, and the seated as anyone sees them', () => {
    const shown = shownAt(room(2, [player(0, 0, 4), player(1, 1, 4), player(2, null)]), 4);
    expect(shown.seats.slice(0, 2)).toEqual([4, 1]);
    expect(shown.yours).toBe(4);
  });
});
