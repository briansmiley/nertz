import { describe, expect, it } from 'vitest';
import { Room } from '../server/room';
import type { OpenTables } from '../shared/types';
import { readTables } from './tables';

describe('the open tables the server lists', () => {
  const table = { code: 'ABCD', names: ['Ada', 'Bot Bix'], seats: 6, watching: 1, round: 2, playing: true, idle: false };
  const tables: OpenTables = { open: 1, tables: [table] };

  it('are what it says, and nothing else it may have sent along', () => {
    expect(readTables(200, tables)).toEqual(tables);
    expect(readTables(200, { open: 0, tables: [] })).toEqual({ open: 0, tables: [] });
    expect(readTables(200, { open: 1, tables: [{ ...table, token: 'x' }], extra: 1 })).toEqual(tables);
  });

  it('are what a table really says of itself (server/room.ts `summary`), as it comes over the wire', () => {
    const room = new Room('WXYZ', { schedule: () => {} });
    const quiet = { send: () => {}, close: () => {} };
    room.join(quiet, 'Ann', 'tok-ann', true);
    room.handle(quiet, { t: 'addBot', level: 'slow' });
    room.handle(quiet, { t: 'start' });
    const said: OpenTables = { open: 1, tables: [room.summary()] };
    expect(said.tables[0]).toMatchObject({ names: ['Ann', expect.any(String)], round: 1, playing: true });
    expect(readTables(200, JSON.parse(JSON.stringify(said)))).toEqual(said);
    room.close();
  });

  it('are none for anything but a good answer', () => {
    expect(readTables(404, tables)).toBeNull();
    expect(readTables(0, null)).toBeNull(); // (no answer at all)
    expect(readTables(200, null)).toBeNull();
    expect(readTables(200, { tables: [table] })).toBeNull();
    expect(readTables(200, { open: 1 })).toBeNull();
    expect(readTables(200, { open: '1', tables: [table] })).toBeNull();
  });

  it('are none if any table of them is not one', () => {
    expect(readTables(200, { open: 2, tables: [table, null] })).toBeNull();
    expect(readTables(200, { open: 1, tables: [{ ...table, code: 7 }] })).toBeNull();
    expect(readTables(200, { open: 1, tables: [{ ...table, names: ['Ada', 3] }] })).toBeNull();
    expect(readTables(200, { open: 1, tables: [{ ...table, names: 'Ada' }] })).toBeNull();
    expect(readTables(200, { open: 1, tables: [{ ...table, seats: 2.5 }] })).toBeNull();
    expect(readTables(200, { open: 1, tables: [{ ...table, playing: 1 }] })).toBeNull();
    expect(readTables(200, { open: 1, tables: [{ ...table, idle: undefined }] })).toBeNull();
    expect(readTables(200, { open: 1, tables: [{ ...table, round: undefined }] })).toBeNull();
  });
});
