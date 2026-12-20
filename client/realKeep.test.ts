// What a window keeps of the real game being written (client/realKeep.ts): several windows of one browser,
// each a load of the page's script of its own, with one storage and one set of locks between them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sheetOf, type Keeps, type RealSheet } from './realSheet';

const sheet = (score: number): RealSheet => ({ draft: 'd', game: null, players: [{ id: 'a', name: 'Ada', who: 'ada' }], rounds: [[score]], sent: null, finish: false });
/** The same with a game the server has, written on since as `score`: none, as it was. */
const saved = (score?: number): RealSheet => {
  const its = sheetOf({ id: 'g', at: 1, finished: false, yours: { draft: 'd', rev: 'r' }, players: [{ id: 'a', name: 'Ada', who: 'ada', you: true, handle: 'ada' }], rounds: [[1]] });
  return score === undefined ? its : { ...its, rounds: [[score]] };
};

let kept: Map<string, string>;
let full: boolean;
/** Whose each lock is, by the window that holds it. */
let locks: Map<string, number>;
let waiting: ((() => void) | undefined)[];
let windows: number;
let asks: Set<unknown>;

/** Another window, at the sheet being written; `gone`, it is closed. */
async function open(account = 'u1'): Promise<Keeps & Pick<typeof import('./realKeep'), 'forgetSheets' | 'leftBy' | 'writingSaver'> & Pick<typeof import('./record'), 'heard'> & { gone: () => void }> {
  const me = ++windows;
  const request = async (name: string, a: unknown, b?: unknown): Promise<unknown> => {
    const [{ signal }, does] = typeof a === 'function' ? [{} as { signal?: AbortSignal }, a as () => unknown] : [a as { signal?: AbortSignal }, b as () => unknown];
    while (locks.has(name)) {
      await new Promise<void>((free, no) => {
        waiting.push(free);
        signal?.addEventListener('abort', () => no(new Error('waited long enough')));
      });
    }
    locks.set(name, me);
    const done = await does();
    locks.delete(name);
    return done;
  };
  const storage = new Proxy({}, {
    ownKeys: () => [...kept.keys()],
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
    get: (_, what) =>
      ({
        getItem: (k: string) => kept.get(k) ?? null,
        removeItem: (k: string) => void kept.delete(k),
        setItem: (k: string, v: string) => {
          if (full) throw new Error('full');
          kept.set(k, v);
        },
      })[what as string],
  });
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('navigator', { locks: { request } });
  vi.stubGlobal('addEventListener', (_: string, f: unknown) => asks.add(f));
  vi.stubGlobal('removeEventListener', (_: string, f: unknown) => asks.delete(f));
  vi.resetModules();
  const { keepsOf, forgetSheets, leftBy, writingSaver } = await import('./realKeep');
  const { heard } = await import('./record');
  return {
    ...keepsOf(account),
    forgetSheets,
    heard,
    leftBy,
    writingSaver,
    gone: () => {
      for (const [name, whose] of locks) if (whose === me) locks.delete(name);
      for (const free of waiting.splice(0)) free?.();
    },
  };
}

/** Who is remembered as signed in here: u1, unless said. */
const AS = 'nertz.account';
/** Every key there is but that. */
const keys = (): string[] => [...kept.keys()].filter((k) => k !== AS);
beforeEach(() => void ([kept, full, locks, waiting, windows, asks] = [new Map([[AS, '{"id":"u1"}']]), false, new Map(), [], 0, new Set()]));
afterEach(() => void vi.unstubAllGlobals());

describe('what a window has written on a real game that is not kept yet', () => {
  it('is its own: another window neither takes it, writes over it nor clears it while it is there, and one opened after it is gone has it', async () => {
    const a = await open();
    expect(await a.take()).toBeNull();
    a.keep(sheet(8));
    const b = await open();
    expect(await b.take()).toBeNull();
    b.keep(sheet(9));
    a.keep(null); // (its 8 was taken)
    b.gone();
    const c = await open();
    expect(await c.take()).toEqual(sheet(9));
    expect(keys().length).toBe(1);
    c.keep(null);
    expect(keys().length).toBe(0);
  });

  it('saved, it is there still, as the server last had it, for any window: but what one had not saved comes first; and it goes as the game does', async () => {
    const a = await open();
    a.keep(saved());
    const b = await open();
    expect(await b.take()).toEqual(saved());
    b.keep(saved(5));
    expect(await (await open()).take()).toEqual(saved()); // (5 is b's, which is there still)
    b.gone();
    const c = await open();
    expect(await c.take()).toEqual(saved(5));
    c.keep(null);
    expect(keys().length).toBe(0);
  });

  it('as the server last had it, is not put back as it was by a window that has not heard since', async () => {
    const [a, b] = [await open(), await open()];
    a.keep(saved());
    const old = (await b.take())!;
    const newer = sheetOf({ ...saved().game!, yours: { draft: 'd', rev: 's' }, rounds: [[2]] });
    a.keep(newer);
    b.keep({ ...old, rounds: [[7]] });
    b.keep(old);
    expect(await (await open()).take()).toEqual(newer);
  });

  it('is taken over as its window reloads, its lock let go of a moment late', async () => {
    const a = await open();
    await a.take();
    a.keep(sheet(1));
    setTimeout(a.gone, 50);
    expect(await (await open()).take()).toEqual(sheet(1));
  });

  it('is its writer\'s: nobody else signed in here has it, and it waits for them, sent as they are back', async () => {
    const a = await open();
    let back = false;
    const posted: unknown[] = [];
    const how = { read: async () => null, post: async (s: { rounds: unknown }) => (back && posted.push(s.rounds), null) };
    const its = a.writingSaver('u1', how);
    const close = its.open();
    await vi.waitFor(() => expect(its.state.get().standing).toBe('still'));
    its.write({ players: sheet(79).players, rounds: [[79]] });
    close(); // (signed out of: its page is gone)
    const other = await open('u2');
    expect([await other.take(), other.leftBy('u2'), other.leftBy('u1')]).toEqual([null, false, true]);
    a.gone();
    const b = await open();
    back = true;
    await b.writingSaver('u1', how).refresh();
    expect(posted).toEqual([[[79]]]);
  });

  it('goes with their account, from every window, and is not put back by one still writing', async () => {
    const [a, b, others] = [await open(), await open(), await open('u2')];
    others.keep(sheet(3));
    kept.set('nertz.real.u1', '{}');
    b.keep(saved());
    a.keep(sheet(8));
    b.forgetSheets('u1');
    a.keep(sheet(9));
    expect(keys()).toEqual([expect.stringMatching(/^nertz\.real\..+\.u2$/)]);
  });

  it('signed out of, is gone from the browser but for what the server has not taken, and is not put back by an answer heard after; signed in again, it is kept again', async () => {
    const u1 = { id: 'u1', name: 'Ada', picture: null };
    const [a, b] = [await open(), await open()];
    a.keep(saved());
    b.keep(saved(5));
    expect(keys()).toHaveLength(2);
    a.heard(undefined); // (not known is not signed out)
    expect(keys()).toHaveLength(2);
    a.heard(null);
    expect(keys()).toEqual([expect.stringMatching(/^nertz\.real\..+\.u1$/)]);
    b.keep(saved()); // (its 5, taken after)
    expect(keys()).toEqual([]);
    a.heard(u1);
    const how = { read: async () => saved().game, post: async () => null };
    const its = a.writingSaver('u1', how);
    its.open();
    await vi.waitFor(() => expect(its.state.get().standing).toBe('still'));
    expect(keys()).toEqual(['nertz.realGame.u1']);
    a.heard({ ...u1, id: 'u2' });
    expect(keys()).toEqual([]);
    a.heard(u1);
    const again = a.writingSaver('u1', how);
    expect(again).not.toBe(its);
    again.open();
    await vi.waitFor(() => expect(keys()).toEqual(['nertz.realGame.u1']));
  });

  it('has one saver in a window, gone back to, until the game is finished', async () => {
    const a = await open();
    const how = { read: async () => null, post: async () => null };
    const its = a.writingSaver('u1', how);
    expect(a.writingSaver('u1', how)).toBe(its);
    expect(a.writingSaver('u2', how)).not.toBe(its);
    its.state.set({ ...its.state.get(), kept: 'g' });
    expect(a.writingSaver('u1', how)).not.toBe(its);
  });

  it('with no room for it in the browser, the window asks before it goes, and nothing older is come back to', async () => {
    const a = await open();
    a.keep(sheet(1));
    full = true;
    a.keep(sheet(77));
    expect([keys().length, asks.size]).toEqual([0, 1]);
    full = false;
    a.keep(sheet(78));
    expect([keys().length, asks.size]).toEqual([1, 0]);
  });

  it('kept by staging before each window had its own, is read once, its players guests; and what the server had by then goes unread', async () => {
    kept.set('nertz.real.u1', JSON.stringify({ id: 'old', players: [{ name: 'Bob', handle: 'bob' }], rounds: [[3]], saved: false }));
    const a = await open();
    expect(await a.take()).toMatchObject({ draft: 'old', players: [{ name: 'Bob', who: null }], rounds: [[3]] });
    expect(keys()).toEqual([expect.stringMatching(/^nertz\.real\..+\.u1$/)]);
    a.keep(null);
    kept.set('nertz.real.u1', JSON.stringify({ id: 'old', players: [], rounds: [], saved: true }));
    expect(await a.take()).toBeNull();
    expect(keys().length).toBe(0);
  });
});
