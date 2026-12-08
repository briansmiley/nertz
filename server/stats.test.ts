import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import type { Accounts } from './accounts';
import type { Rounds } from './rounds';
import { usageHandler } from './stats';

/** `/usage`, asked by an admin of a handler whose rounds hold one sitting, `ada/g1`: the status it answers and the sittings and windows asked of the rounds. */
async function ask(url: string): Promise<{ status: number; sittings: string[]; backs: number[] }> {
  const sittings: string[] = [];
  const backs: number[] = [];
  const accounts = { who: async () => ({ id: 'ada', admin: true }) } as unknown as Accounts;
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
