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

  it('leaves whoever sits in a colour in it when someone chooses it after: the chooser is in their own seat\'s, but on their own screen', () => {
    // P2 chose green (3) after P3 sat down in the green seat: to everyone else nothing changes.
    const table = [[{ id: 0, seat: 0, claim: 0 }, { id: 1, seat: 1, claim: 1 }, { id: 2, seat: 2, colour: 3, claim: 4 }, { id: 3, seat: 3, claim: 3 }]];
    for (const viewer of [null, 0, 3]) expect(seen(table, viewer)).toEqual([0, 1, 2, 3]);
    // P2 sees themselves in green, and P3 in the gold P2's seat has.
    expect(seen(table, 2)).toEqual([0, 1, 3, 2]);
    // Chosen before P3 sat down there, it is P2's to everyone but P3, who has chosen none and sees their seat's.
    const before = [[{ id: 0, seat: 0, claim: 0 }, { id: 1, seat: 1, claim: 1 }, { id: 2, seat: 2, colour: 3, claim: 2 }, { id: 3, seat: 3, claim: 3 }]];
    for (const viewer of [null, 0, 2]) expect(seen(before, viewer)).toEqual([0, 1, 3, 2]);
    expect(seen(before, 3)).toEqual([0, 1, 2, 3]);
    // A colour no seated player has: nobody else changes.
    expect(seen([[{ id: 0, seat: 0, colour: 6 }, { id: 1, seat: 1 }]], 1)).toEqual([6, 1]);
  });

  it('gives a colour two chose to whoever had it first, and the other their own seat\'s', () => {
    expect(seen([[{ id: 5, seat: 0, colour: 4 }, { id: 2, seat: 1, colour: 4 }, { id: 0, seat: 2 }]], 0)).toEqual([0, 4, 2]);
    // Not whoever came to the table first: P5 chose it before P2 did.
    expect(seen([[{ id: 5, seat: 0, colour: 4, claim: 3 }, { id: 2, seat: 1, colour: 4, claim: 6 }, { id: 0, seat: 2, claim: 0 }]], 0)).toEqual([4, 1, 2]);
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
    // A viewer who chose none keeps their seat's red, though the other chose it since; the other sees themselves in it.
    expect(seen([[{ id: 0, seat: 0 }, { id: 1, seat: 1, colour: 0 }]], 0)).toEqual([0, 1]);
    expect(seen([[{ id: 0, seat: 0 }, { id: 1, seat: 1, colour: 0 }]], 1)).toEqual([1, 0]);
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

  it('leaves you in your seat\'s colour when someone chooses it after you sat down, on every screen but theirs', () => {
    const at = (me: number) => room(me, [{ ...player(0, 0), claim: 0 }, { ...player(1, 4), claim: 1 }, { ...player(2, 2, 4), claim: 5 }]);
    for (const me of [0, 1]) expect(shownAt(at(me), null).players).toEqual({ 0: 0, 1: 4, 2: 2 });
    expect(shownAt(at(2), 4)).toMatchObject({ players: { 0: 0, 1: 2, 2: 4 }, yours: 4 });
  });

  it('shows you in the colour you chose on the finished table too, though the round was not yours and one of its players has it', () => {
    const lines = [line(0, 0, 8), line(1, 1)];
    const players = [{ ...player(0, 0, 8), claim: 0 }, { ...player(1, 1), claim: 1 }, { ...player(2, 5, 8), claim: 7 }];
    expect(shownAt(finished(2, lines, players), 8).yours).toBe(8);
    expect(shownAt(finished(1, lines, players), null).players).toEqual({ 0: 8, 1: 1, 2: 5 });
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
      // On the newcomer's own screen they are in the colour they chose, whoever of the round had it.
      const own = shownAt(finished(3, lines, [player(0, 0), player(3, 1, wish), player(2, 2)]), wish);
      expect(own.yours).toBe(wish);
      expect(own.seats.slice(0, 3)).toEqual(wish === 3 ? [0, 7, 2] : [0, 1, 2]);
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
