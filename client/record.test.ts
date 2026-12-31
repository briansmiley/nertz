// Rounds played offline on their way to a record (client/record.ts): kept for whoever was last signed in, sent once the
// server says they are signed in again, and each sent once; a guest's sent as a guest's, whoever is signed in.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entry } from '../server/roundlog';
import type { RoundRecord } from '../server/rounds';
import { AS_HEADER } from '../shared/paths';
import type { Waiting } from './record';
import { fakeLocks } from './testkit';

let storage: Map<string, string>;
/** What the server was sent, and what it answers each with (the last of them, again and again): a status, or no network to send on. */
let sent: Waiting[];
/** Whose each was said to be, as it was sent: undefined for nobody's. */
let named: (string | undefined)[];
let answers: (number | 'down')[];
let online: (() => void) | undefined;

/** A window of the browser: the page's script of its own. */
async function load() {
  vi.resetModules();
  const [record, who] = [await import('./record'), await import('./who')];
  // (A hand is whoever's is remembered as its round ends: client/local.ts.)
  return { ...record, ...who, keepFor: record.keep, keep: (round: RoundRecord, at?: number) => record.keep(round, who.remembered()?.id ?? null, at) };
}
/** A round, told apart by its number. */
const round = (number: number): RoundRecord => ({ game: 'g', code: 'ABCD', number, end: { by: 'jam' }, ms: 1000, hands: [], snipes: [], reshuffles: 0 });
const keptNow = (): Waiting[] => JSON.parse(storage.get('nertz.rounds') ?? '[]') as Waiting[];
/** The rounds kept, as whose and which. */
const kept = (): [string | null, number][] => keptNow().map((r) => [r.account, r.round.number]);
/** Someone signed in, as the server says. */
const who = (id: string) => ({ id, name: id, picture: null });
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 60));

beforeEach(() => {
  storage = new Map();
  sent = [];
  named = [];
  answers = [200];
  online = undefined;
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
  vi.stubGlobal('window', { addEventListener: (type: string, fn: () => void) => type === 'online' && (online = fn) });
  vi.stubGlobal('fetch', async (_url: string, init: { body: string; headers: Record<string, string> }) => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    await new Promise((r) => setTimeout(r, 1)); // (the network takes a moment: long enough for another window to be at it too)
    if (answer === 'down') throw new TypeError('Failed to fetch');
    sent.push(JSON.parse(init.body) as Waiting);
    named.push(init.headers[AS_HEADER]);
    return { ok: answer === 200, status: answer };
  });
  vi.stubGlobal('navigator', { locks: fakeLocks() });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('rounds played offline', () => {
  it('are kept for whoever was last signed in, until the server says nobody is; with nobody, as a guest\'s', async () => {
    const record = await load();
    answers = ['down'];
    await record.keep(round(1));
    expect(kept()).toEqual([[null, 1]]);
    record.heard(who('ada'));
    record.heard(undefined); // (offline: who it was is not known, and is still remembered)
    await record.keep(round(2), 5);
    expect(keptNow().slice(1)).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{24}$/), account: 'ada', at: 5, round: round(2) }]);
    record.heard(null); // (back, and the sign-in is over)
    await record.keep(round(3));
    expect(kept()).toEqual([[null, 1], ['ada', 2], [null, 3]]);
  });

  it("a guest's are kept through a reload, and go as a guest's as the page next loads with a network, or when that is back, nobody signed in", async () => {
    let record = await load();
    answers = ['down'];
    await record.keep(round(1), 5);
    await record.keep(round(2), 6);
    await settled();
    record = await load();
    record.startRecord();
    await settled();
    expect(kept()).toEqual([[null, 1], [null, 2]]);
    answers = [200];
    online!();
    await settled();
    expect(sent).toEqual([5, 6].map((at, i) => ({ id: expect.stringMatching(/^[0-9a-f]{24}$/), account: null, at, round: round(i + 1) })));
    expect(named).toEqual([undefined, undefined]);
    expect(storage.has('nertz.rounds')).toBe(false);
    answers = ['down'];
    await record.keep(round(3));
    await settled();
    answers = [200];
    record = await load();
    record.startRecord();
    await settled();
    expect(sent.map((r) => r.round.number)).toEqual([1, 2, 3]);
    expect(storage.has('nertz.rounds')).toBe(false);
  });

  it("a guest's round is a guest's still when someone signs in before it goes", async () => {
    const record = await load();
    answers = ['down'];
    await record.keep(round(1));
    await settled();
    answers = [200];
    record.heard(who('ada'));
    await settled();
    expect(sent.map((r) => [r.account, r.round.number])).toEqual([[null, 1]]);
    expect(named).toEqual([undefined]);
    expect(storage.has('nertz.rounds')).toBe(false);
  });

  it("one waiting for its account holds up no guest's, kept before it or after, or while it was being sent", async () => {
    storage.set('nertz.rounds', JSON.stringify(['ada', null, 'ada', null].map((account, i) => ({ id: `r${i}`, account, at: 0, round: round(i + 1) }))));
    const record = await load();
    answers = ['down'];
    record.heard(who('ada'));
    record.heard(undefined);
    await settled();
    answers = [200, 200, 401];
    void record.flush();
    await settled();
    expect(sent.map((r) => [r.account, r.round.number])).toEqual([[null, 2], [null, 4], ['ada', 1]]);
    expect(named).toEqual([undefined, undefined, 'ada']);
    expect(kept()).toEqual([['ada', 1], ['ada', 3]]);
    answers = [409, 200, 409];
    void record.flush();
    await record.keepFor(round(5), null);
    await settled();
    expect(sent.slice(3).map((r) => [r.account, r.round.number])).toEqual([['ada', 1], [null, 5], ['ada', 1]]);
    expect(kept()).toEqual([['ada', 1], ['ada', 3]]);
  });

  it("a guest's put off by the server (429: their address has sent its share) holds up no account's, and goes a minute later", async () => {
    vi.useFakeTimers();
    storage.set('nertz.rounds', JSON.stringify([null, null, 'ada', 'ada'].map((account, i) => ({ id: `r${i}`, account, at: 0, round: round(i + 1) }))));
    const record = await load();
    answers = [429, 200];
    record.heard(who('ada'));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(sent.map((r) => [r.account, r.round.number])).toEqual([[null, 1], ['ada', 3], ['ada', 4]]);
    expect(kept()).toEqual([[null, 1], [null, 2]]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(storage.has('nertz.rounds')).toBe(false);
  });

  it('remember who was signed in, name and picture, across a reload: who you are offline', async () => {
    let record = await load();
    answers = ['down'];
    record.heard({ id: 'ada', name: 'Ada', picture: '/pictures/0123456789abcdef.webp' });
    record = await load();
    record.heard(undefined);
    expect(record.remembered()).toEqual({ id: 'ada', name: 'Ada', picture: '/pictures/0123456789abcdef.webp' });
    expect(record.remembered()).toBe(record.remembered()); // (the same, read twice: React's to compare)
  });

  it("signed out offline, what is played next is a guest's and those kept wait for their account; the server is owed that account's sign-out, even after a reload, until it takes it", async () => {
    let record = await load();
    answers = ['down'];
    record.heard(who('ada'));
    record.heard(undefined);
    await record.keep(round(1));
    expect(record.owing()).toBeNull();
    record.forget();
    expect(record.remembered()).toBeNull();
    await record.keep(round(2));
    expect(kept()).toEqual([['ada', 1], [null, 2]]);
    record = await load();
    expect(record.owing()?.id).toBe('ada');
    record.paid({ id: 'bob' }); // (not theirs)
    expect(record.owing()?.id).toBe('ada');
    record.paid({ id: 'ada' });
    expect(record.owing()).toBeNull();
    expect(kept()).toEqual([['ada', 1], [null, 2]]);
  });

  it('go once the server says their account is signed in, the oldest first, and are taken out; others wait for theirs', async () => {
    const record = await load();
    answers = ['down'];
    record.heard(who('ada'));
    await settled();
    record.heard(undefined);
    await record.keep(round(1));
    record.heard(who('bob'));
    record.heard(undefined);
    await record.keep(round(2));
    record.heard(who('ada'));
    record.heard(undefined);
    await record.keep(round(3));
    expect(kept()).toEqual([['ada', 1], ['bob', 2], ['ada', 3]]);
    await settled();
    answers = [200];
    record.heard(who('ada'));
    await settled();
    expect(sent.map((r) => r.round.number)).toEqual([1, 3]);
    expect(kept()).toEqual([['bob', 2]]);
    // Not known (offline), it is ada who is remembered: nothing of bob's goes; then it does when it is bob.
    record.heard(undefined);
    void record.flush();
    await settled();
    expect(sent).toHaveLength(2);
    record.heard(who('bob'));
    await settled();
    expect(sent.map((r) => [r.account, r.round.number])).toEqual([['ada', 1], ['ada', 3], ['bob', 2]]);
    expect(storage.has('nertz.rounds')).toBe(false);
  });

  it('a window still playing offline sends what it keeps as soon as there is a network, for whoever is remembered: nobody need go back online', async () => {
    const record = await load();
    record.heard(who('ada'));
    await settled();
    record.heard(undefined); // (playing offline: the server is not asked who is signed in)
    answers = ['down'];
    await record.keep(round(1));
    await settled();
    expect(kept()).toEqual([['ada', 1]]);
    answers = [200];
    record.startRecord();
    online!(); // the network is back, the window offline as it was
    await settled();
    expect(sent.map((r) => [r.account, r.round.number])).toEqual([['ada', 1]]);
    await record.keep(round(2)); // (and with a network all along, each goes as it is kept)
    await settled();
    expect(sent.map((r) => r.round.number)).toEqual([1, 2]);
    expect(storage.has('nertz.rounds')).toBe(false);
  });

  it('one the server refuses for good is dropped; signed in as someone else there (or nobody), it waits; with no network it goes when that is back', async () => {
    const record = await load();
    record.heard(who('ada'));
    record.heard(undefined);
    answers = ['down'];
    for (const n of [1, 2, 3]) await record.keep(round(n));
    await settled();
    answers = [400, 409];
    record.heard(who('ada'));
    await settled();
    expect(kept()).toEqual([['ada', 2], ['ada', 3]]);
    answers = [401];
    void record.flush();
    await settled();
    expect(kept()).toEqual([['ada', 2], ['ada', 3]]);
    answers = ['down'];
    void record.flush();
    await settled();
    expect(kept()).toHaveLength(2);
    answers = [200];
    record.startRecord();
    online!();
    await settled();
    expect(storage.has('nertz.rounds')).toBe(false);
  });

  it('what the server put off is tried again a minute later', async () => {
    vi.useFakeTimers();
    const record = await load();
    record.heard(who('ada'));
    answers = ['down'];
    record.heard(undefined);
    await record.keep(round(1));
    await vi.advanceTimersByTimeAsync(10);
    answers = [503];
    record.heard(who('ada'));
    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toHaveLength(1);
    answers = [200];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(2);
    expect(storage.has('nertz.rounds')).toBe(false);
  });

  it('told to wait part of the way through what is kept (429: an account sends so much in a minute), the rest go a minute later, none dropped (SMI-568)', async () => {
    vi.useFakeTimers();
    const record = await load();
    record.heard(who('ada'));
    record.heard(undefined);
    answers = ['down'];
    for (const n of [1, 2, 3, 4]) await record.keep(round(n));
    await vi.advanceTimersByTimeAsync(10);
    answers = [200, 200, 429];
    record.heard(who('ada'));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(kept()).toEqual([['ada', 3], ['ada', 4]]);
    answers = [200];
    await vi.advanceTimersByTimeAsync(1_100);
    expect(storage.has('nertz.rounds')).toBe(false);
    expect(sent.map((r) => r.round.number)).toEqual([1, 2, 3, 3, 4]);
  });

  // SMI-711: what someone else's turn came for while a round was on its way was left until something else asked.
  it('someone else signed in while one is on its way: theirs go as soon as it is answered', async () => {
    const record = await load();
    answers = ['down'];
    record.heard(who('ada'));
    for (const id of ['ada', 'bob']) (record.heard(who(id)), await record.keep(round(id === 'ada' ? 1 : 2)));
    await settled();
    answers = [409, 200];
    record.heard(who('ada'));
    record.heard(who('bob'));
    await settled();
    expect(kept()).toEqual([['ada', 1]]);
  });

  it('with several windows open, each round goes once', async () => {
    storage.set('nertz.rounds', JSON.stringify([1, 2, 3, 4].map((n) => ({ id: `r${n}`, account: 'ada', at: 0, round: round(n) }))));
    const windows = [await load(), await load(), await load()];
    for (const w of windows) w.heard(who('ada'));
    await settled();
    expect(sent.map((r) => r.round.number)).toEqual([1, 2, 3, 4]);
    expect(storage.has('nertz.rounds')).toBe(false);
  });

  it('with no room for every log, the oldest logs give way: every round is kept (SMI-560)', async () => {
    const full = localStorage.setItem;
    vi.stubGlobal('localStorage', {
      ...localStorage,
      setItem: (k: string, v: string) => {
        if (v.length > 25_000) throw new Error('QuotaExceededError');
        full(k, v);
      },
    });
    const record = await load();
    answers = ['down'];
    record.heard(who('ada'));
    record.heard(undefined);
    // (Some 10 KB of log each: room for two.)
    const events = Array.from({ length: 500 }, (_, t): Entry => [t, 0, { k: 'draw' }]);
    for (const n of [1, 2, 3, 4]) await record.keep({ ...round(n), log: { size: 2, seats: [], dealt: {} as never, events: [...events] } });
    expect(keptNow().map((r) => [r.round.number, r.round.log !== undefined])).toEqual([[1, false], [2, false], [3, true], [4, true]]);
  });
});
