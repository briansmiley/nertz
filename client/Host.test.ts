import { describe, expect, it } from 'vitest';
import { inPlay, lcg, roomOf } from '../shared/testkit';
import type { RoomView } from '../shared/types';
import { handsOn, heirs } from './Host';

describe('handing the table on', () => {
  const base = roomOf(inPlay([0, 1, 2, 3], lcg(7)), 0);
  /** You host at seat 0; 1 is a person, 2 a bot, 3 has stood up to watch. */
  const room: RoomView = {
    ...base,
    players: base.players.map((p) => (p.seat === 2 ? { ...p, bot: 'slow' as const } : p.seat === 3 ? { ...p, seat: null } : p)),
  };

  it('goes only to the other people seated: not you, not a bot, not someone watching', () => {
    expect(heirs(room).map((p) => p.name)).toEqual(['p1']);
    expect(handsOn(room)).toBe(true);
    expect(handsOn({ ...room, me: 1 })).toBe(false); // (theirs to hand on, not p1's)
  });

  it('has nobody to go to beside bots, and the mark then does nothing', () => {
    const alone = { ...room, players: room.players.filter((p) => p.seat !== 1) };
    expect(heirs(alone)).toEqual([]);
    expect(handsOn(alone)).toBe(false);
  });
});
