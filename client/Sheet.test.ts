import { describe, expect, it } from 'vitest';
import { PLAIN_LOOK } from '../shared/protocol';
import type { PlayerView, RoundLine } from '../shared/types';
import { comingIn, onwardSays, sheetOrder, whyUp } from './Sheet';
import { seatless } from './Seats';

/** A line of the sheet: whose, what they played and had left in the nertz pile, and what they have kept across rounds. */
const line = (name: string, played: number, nertzLeft: number, total: number, calls = 0): RoundLine => ({ seat: 0, id: 0, name, played, nertzLeft, delta: played - 2 * nertzLeft, total, rounds: 2, calls });
// Bo got Nertz and won the round (+14); Al and Di made the same of it (+3); Cy lost it (−2) and still leads the table.
const lines = [line('Di', 9, 3, 3), line('Cy', 6, 4, 40, 2), line('Al', 5, 1, 12), line('Bo', 14, 0, 20, 1)];
const names = (sorted: RoundLine[]) => sorted.map((l) => l.name).join(' ');

describe('the score sheet', () => {
  it("lists the round's best first, whoever leads the table: a tie on the round goes by the total", () => {
    expect(names(sheetOrder(lines, { by: 'round', reversed: false }))).toBe('Bo Al Di Cy');
  });

  it('sorts by any column, its best first: the most points or calls, the fewest cards left, the names from A', () => {
    expect(names(sheetOrder(lines, { by: 'total', reversed: false }))).toBe('Cy Bo Al Di');
    expect(names(sheetOrder(lines, { by: 'played', reversed: false }))).toBe('Bo Di Cy Al');
    expect(names(sheetOrder(lines, { by: 'nertz', reversed: false }))).toBe('Bo Al Di Cy');
    expect(names(sheetOrder(lines, { by: 'name', reversed: false }))).toBe('Al Bo Cy Di');
    // (Al and Di have called none, and made the same of the round: the total says which is first.)
    expect(names(sheetOrder(lines, { by: 'calls', reversed: false }))).toBe('Cy Bo Al Di');
  });

  it("sorts by the total's average per round, whoever has played the fewest rounds, and a line with none last", () => {
    const some = [{ ...line('Al', 5, 1, 12), rounds: 3 }, { ...line('Bo', 14, 0, 20), rounds: 2 }, line('Cy', 6, 4, 18), { ...line('Di', 9, 3, 0), rounds: 0 }];
    // Al 4, Bo 10, Cy 9, Di none.
    expect(names(sheetOrder(some, { by: 'average', reversed: false }))).toBe('Bo Cy Al Di');
  });

  it('turns over, ties and all, the other way round', () => {
    expect(names(sheetOrder(lines, { by: 'total', reversed: true }))).toBe('Di Al Bo Cy');
    expect(names(sheetOrder(lines, { by: 'calls', reversed: true }))).toBe('Di Al Bo Cy');
  });

  it('says of whoever is seated with no line of the round that they are in the next one, or sat this one out if they were dealt into it; of someone away, that they are away, as the server deals only to whoever is here', () => {
    const seated = (connected: boolean): PlayerView => ({ id: 1, seat: 1, name: 'Bo', connected, score: 0, rounds: 0, calls: 0, isHost: false, look: PLAIN_LOOK });
    expect(comingIn(seated(true), false)).toBe('In next round');
    expect(comingIn(seated(true), true)).toBe('Sat it out');
    expect(comingIn(seated(false), true)).toBe('Away');
  });

  it('says why whoever played the latest round would not be dealt the next: away, seat or no seat, or up from the table, or gone', () => {
    const player = (seat: number | null, connected: boolean): PlayerView => ({ id: 1, seat, name: 'Bo', connected, score: 0, rounds: 1, calls: 0, isHost: false, look: PLAIN_LOOK });
    const why = (p?: PlayerView) => whyUp({ players: p ? [p] : [], seats: { of: 4, taken: 2 } }, p);
    expect([why(player(1, true)), why(player(1, false)), why(player(null, false)), why(player(null, true)), why()]).toEqual([null, 'Away', 'Away', 'Spectating', 'Left']);
  });

  it('offers someone dealt into the next round to say they are ready, and anyone else only the way to it', () => {
    expect([false, true].map((brief) => onwardSays({ ready: true, go: () => {} }, brief))).toEqual(['Ready', 'Ready']);
    expect([false, true].map((brief) => onwardSays({ ready: false, go: () => {} }, brief))).toEqual(['Next round', 'Next']);
  });

  it('offers the queue when every seat is spoken for, skips anyone away when counting who is next, and offers no one away a place', () => {
    const waiting = (id: number): PlayerView => ({ id, seat: null, queued: true, name: 'Bo', connected: true, score: 0, rounds: 0, calls: 0, isHost: false, look: PLAIN_LOOK });
    const away = { ...waiting(0), connected: false };
    const [a, b, c, watching] = [waiting(1), waiting(2), waiting(3), { ...waiting(4), queued: false }] as const;
    const players = [away, a, b, c, watching];
    const table = { players, seats: { of: 4, taken: 3 } };
    expect(players.map((p) => seatless(table, p).status)).toEqual(['away', 'sitting', 'next', 'waiting', 'watching']);
    expect(players.map((p) => seatless(table, p).action)).toEqual([null, 'watch', 'watch', 'watch', 'queue']);
    expect(seatless({ ...table, players: [away, watching] }, watching).action).toBe('seat');
    expect(seatless({ players, seats: { of: 4, taken: 4 } }, a).status).toBe('next');
    const gone = { ...watching, connected: false };
    expect(seatless({ players: [gone], seats: { of: 4, taken: 4 } }, gone)).toEqual({ status: 'away', action: null });
  });
});
