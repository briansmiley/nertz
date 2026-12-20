import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AS_HEADER } from '../shared/paths';
import { asking, askJson, each, whole } from './ask';

/** The server, as the test plays it: every question asked of it, each to be answered when the test says. */
let asked: { url: string; init: RequestInit; answer: (status: number, body?: string) => Promise<void>; fail: () => Promise<void> }[];
/** What `heard` was told has had its turn. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  asked = [];
  vi.stubGlobal(
    'fetch',
    (url: string, init: RequestInit) =>
      new Promise((ok, failed) =>
        asked.push({
          url,
          init,
          answer: (status, body) => (ok({ status, json: async () => JSON.parse(body ?? 'not json') as unknown }), settled()),
          fail: () => (failed(new Error('no network')), settled()),
        }),
      ),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('asking the server', () => {
  it('asks as whoever is signed in here, afresh, and says what was answered', async () => {
    const answer = askJson('/stats?among=all');
    expect(asked[0]).toMatchObject({ url: '/stats?among=all', init: { method: 'GET', credentials: 'same-origin', cache: 'no-store' } });
    await asked[0]!.answer(200, '{"rounds":3}');
    expect(await answer).toEqual({ status: 200, body: { rounds: 3 } });
  });

  it('asks another way when told to', async () => {
    void askJson('/profile/people/ada', { method: 'PUT' });
    expect(asked[0]!.init.method).toBe('PUT');
  });

  it('has the status of an answer that says nothing that reads, and nothing for what it said', async () => {
    const answer = askJson('/stats');
    await asked[0]!.answer(502);
    expect(await answer).toEqual({ status: 502, body: null });
  });

  it('is status 0 for no answer at all', async () => {
    const answer = askJson('/stats');
    await asked[0]!.fail();
    expect(await answer).toEqual({ status: 0, body: null });
  });

  it('gives up on an answer not in after 5s: no answer, the ask cut off', async () => {
    vi.useFakeTimers();
    let answered: unknown;
    void askJson('/profile').then((a) => (answered = a));
    const { signal } = asked[0]!.init;
    await vi.advanceTimersByTimeAsync(4999);
    expect(answered).toBeUndefined();
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await asked[0]!.fail(); // (what a cut-off fetch does)
    expect(answered).toEqual({ status: 0, body: null });
  });

  it('waits out a change: a follow answered after 5s is still its answer', async () => {
    vi.useFakeTimers();
    const answer = askJson('/profile/people/bob', { method: 'PUT' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked[0]!.init.signal?.aborted).toBe(false);
    await asked[0]!.answer(200, '[]');
    expect(await answer).toEqual({ status: 200, body: [] });
  });

  it('is no answer for one whose body is cut off at 5s', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      Promise.resolve({ status: 200, json: () => new Promise((_, failed) => init.signal?.addEventListener('abort', () => failed(new Error('aborted')))) }),
    );
    const answer = askJson('/profile');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await answer).toEqual({ status: 0, body: null });
  });
});

describe('asking for as long as it is wanted', () => {
  const read = (status: number, body: unknown): string => `${status}:${JSON.stringify(body)}`;

  it('asks at once, and tells what its reader makes of the answer', async () => {
    const heard: string[] = [];
    asking('/tables', read, (v) => heard.push(v));
    expect(asked.map((a) => a.url)).toEqual(['/tables']);
    await asked[0]!.answer(200, '{"open":0}');
    expect(heard).toEqual(['200:{"open":0}']);
  });

  it('asks as whoever it is told to, each time, when nobody is known to be signed in here', async () => {
    vi.useFakeTimers();
    const stop = asking('/real/people', read, () => {}, 5000, 'u1');
    await vi.advanceTimersByTimeAsync(5000);
    stop();
    expect(asked.map((a) => (a.init.headers as Record<string, string>)[AS_HEADER])).toEqual(['u1', 'u1']);
  });

  it('tells what the reader makes of no answer, too', async () => {
    const heard: string[] = [];
    asking('/tables', read, (v) => heard.push(v));
    await asked[0]!.fail();
    expect(heard).toEqual(['0:null']);
  });

  it('never hears an answer that comes after it was stopped', async () => {
    const heard: string[] = [];
    const stop = asking('/stats/ada', read, (v) => heard.push(v));
    stop();
    await asked[0]!.answer(200, '{}');
    expect(heard).toEqual([]);
  });

  it('asks once only, unless told how often', async () => {
    vi.useFakeTimers();
    asking('/stats', read, () => {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(1);
  });

  it('asks again every while when told how often, until it is stopped', async () => {
    vi.useFakeTimers();
    const heard: string[] = [];
    const stop = asking('/tables', read, (v) => heard.push(v), 2000);
    await vi.advanceTimersByTimeAsync(4000);
    expect(asked).toHaveLength(3);
    await asked[2]!.answer(200, '2');
    await asked[0]!.answer(200, '0'); // (each answer is heard as it comes)
    expect(heard).toEqual(['200:2', '200:0']);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked).toHaveLength(3);
    await asked[1]!.answer(200, '1');
    expect(heard).toHaveLength(2);
  });
});

describe('reading what was answered', () => {
  it('a whole number is a number with nothing after the point', () => {
    expect([0, -3, 12].every(whole)).toBe(true);
    expect([1.5, NaN, Infinity, '3', null, undefined].some(whole)).toBe(false);
  });

  it('a list is every one of it as read, and nothing if it is no list or any of it does not read', () => {
    const even = (v: unknown): number | null => (whole(v) && v % 2 === 0 ? v : null);
    expect(each([2, 4], even)).toEqual([2, 4]);
    expect(each([], even)).toEqual([]);
    expect(each([2, 3], even)).toBeNull();
    expect(each({ length: 1, 0: 2 }, even)).toBeNull();
    expect(each(null, even)).toBeNull();
  });
});
