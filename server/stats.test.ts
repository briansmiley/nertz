import type { IncomingMessage, ServerResponse } from 'node:http';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { Accounts } from './accounts';
import type { Rounds } from './rounds';
import { logsHandler, usageHandler } from './stats';

/** `/usage`, asked by an admin of a handler whose rounds hold one sitting, `ada/g1`: the status it answers and the sittings and windows asked of the rounds. */
async function ask(url: string): Promise<{ status: number; sittings: string[]; backs: number[] }> {
  const sittings: string[] = [];
  const backs: number[] = [];
  const accounts = { session: async () => ({ session: 's', account: { id: 'ada', admin: true } }) } as unknown as Accounts;
  const rounds = {
    sitting: (game: string) => (sittings.push(game), game === 'ada/g1' ? [{}] : []),
    usage: (_tz: number, _among: string, _now: number, back: number) => (backs.push(back), {}),
  } as unknown as Rounds;
  let status = 0;
  const res = { writeHead: (s: number) => ((status = s), res), end: () => res } as unknown as ServerResponse;
  await usageHandler({ accounts, rounds })({ method: 'GET', url, headers: {} } as IncomingMessage, res);
  return { status, sittings, backs };
}

describe('usage', () => {
  it("a sitting's score sheet is by its id as the browser escaped it; one escaped wrong is nobody's, not a failure", async () => {
    expect(await ask('/usage/ada%2Fg1')).toMatchObject({ status: 200, sittings: ['ada/g1'] });
    expect(await ask('/usage/g2')).toMatchObject({ status: 404, sittings: ['g2'] });
    expect(await ask('/usage/%zz')).toEqual({ status: 404, sittings: [], backs: [] });
    expect(await ask('/usage/%zz?back=nope')).toEqual({ status: 404, sittings: [], backs: [] });
  });

  it('goes back some years of windows, and no further', async () => {
    expect(await ask('/usage?back=130')).toMatchObject({ status: 200, backs: [130] });
    expect(await ask('/usage?back=131')).toEqual({ status: 400, sittings: [], backs: [] });
    expect(await ask('/usage?back=99999')).toMatchObject({ status: 400 });
  });
});

/**
 * `/logs`, asked by `me` of a handler whose rounds are 1 (ada's and bob's), 2 (bob's) and 3 (nobody's signed in): the
 * status, what was sent, how it ended, and how many were left listening on the answer. `full`: the answer has no room
 * after any write, and makes some a moment later. Round 9 cannot be read.
 */
async function logs(url: string, me: { id: string; admin?: true } | null, { full = false, of = (account: string | null): number[] => (account === null ? [1, 2, 3] : account === 'ada' ? [1] : [1, 2]) } = {}): Promise<{ status: number; sent: string; type?: unknown; ended: string; listening: number }> {
  const accounts = { session: async () => me && { session: 's', account: me }, whose: (handle: string) => (['ada', 'bob'].includes(handle) ? { id: handle } : null) } as unknown as Accounts;
  const rounds = {
    logs: of,
    logged: (id: number, shown: string) => {
      if (id === 9) throw new Error('unreadable');
      return id === 8 ? null : `{"round":${id},"shown":"${shown}"}`;
    },
  } as unknown as Rounds;
  let status = 0;
  let type: unknown;
  let sent = '';
  let ended = 'open';
  const heard = new EventEmitter();
  const res = Object.assign(heard, {
    destroyed: false,
    writeHead: (s: number, headers: Record<string, unknown>) => ((status = s), (type = headers['content-type']), res),
    write: (chunk: string) => {
      sent += chunk;
      if (full) setImmediate(() => heard.emit('drain'));
      return !full;
    },
    end: (chunk?: string) => ((sent += chunk ?? ''), (ended = 'ended'), res),
  }) as unknown as ServerResponse;
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  await logsHandler({ accounts, rounds })({ method: 'GET', url, headers: {} } as IncomingMessage, res);
  said.mockRestore();
  return { status, sent, type, ended, listening: heard.listenerCount('close') + heard.listenerCount('drain') };
}

describe('logs', () => {
  it("one's own rounds, a round a line, to whoever is signed in: by no handle, or by their own", async () => {
    expect(await logs('/logs', { id: 'ada' })).toEqual({ status: 200, sent: '{"round":1,"shown":"ada"}\n', type: 'application/x-ndjson', ended: 'ended', listening: 0 });
    expect(await logs('/logs/Bob', { id: 'bob' })).toMatchObject({ status: 200, sent: '{"round":1,"shown":"bob"}\n{"round":2,"shown":"bob"}\n' });
    expect(await logs('/logs', null)).toMatchObject({ status: 401, sent: '{}' });
  });

  it('what is in them is told to anyone, signed in or not, and names every kind of thing a log holds', async () => {
    const { status, sent, type } = await logs('/logs/readme.md', null);
    expect([status, type]).toEqual([200, 'text/markdown; charset=utf-8']);
    for (const k of ['move', 'draw', 'stuck', 'end', 'nertz', 'heard', 'clear', 'hold', 'release', 'settled', 'expired', 'unheard', 'paused', 'resumed', 'back', 'away', 'here', 'up', 'tried', 'judged', 'lag']) expect(sent).toContain(`\`${k}\``);
  });

  it("someone else's, or everyone's, only to an admin, who is shown whose every hand is", async () => {
    expect(await logs('/logs/ada', { id: 'bob' })).toMatchObject({ status: 404 });
    expect(await logs('/logs/everyone', { id: 'bob' })).toMatchObject({ status: 404 });
    expect(await logs('/logs/ada', { id: 'bob', admin: true })).toMatchObject({ status: 200, sent: '{"round":1,"shown":"all"}\n' });
    expect(await logs('/logs/everyone', { id: 'cy', admin: true })).toMatchObject({ status: 200, sent: '{"round":1,"shown":"all"}\n{"round":2,"shown":"all"}\n{"round":3,"shown":"all"}\n' });
    expect(await logs('/logs/nobody-here', { id: 'cy', admin: true })).toMatchObject({ status: 404 });
    expect(await logs('/logs/not a handle', { id: 'cy', admin: true })).toMatchObject({ status: 404 });
  });

  it('waits for room on a slow line, leaving nothing listening; passes over a round gone since it was listed; and says so of one that cannot be read, the rest coming all the same', async () => {
    const many = (): number[] => Array.from({ length: 30 }, () => 1);
    expect(await logs('/logs', { id: 'ada' }, { full: true, of: many })).toMatchObject({ status: 200, ended: 'ended', listening: 0, sent: '{"round":1,"shown":"ada"}\n'.repeat(30) });
    expect(await logs('/logs', { id: 'ada' }, { of: () => [1, 8, 2] })).toMatchObject({ ended: 'ended', sent: '{"round":1,"shown":"ada"}\n{"round":2,"shown":"ada"}\n' });
    expect(await logs('/logs', { id: 'ada' }, { of: () => [1, 9, 2] })).toMatchObject({ status: 200, ended: 'ended', sent: '{"round":1,"shown":"ada"}\n{"round":9,"error":"this round could not be read"}\n{"round":2,"shown":"ada"}\n' });
  });
});
