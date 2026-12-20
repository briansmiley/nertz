// What a window keeps of the real game being written (client/realKeep.ts): several windows of one browser,
// each a load of the page's script of its own, with one storage and one set of locks between them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Keeps, RealSheet } from './realSheet';

const sheet = (score: number): RealSheet => ({ draft: 'd', game: null, players: [{ id: 'a', name: 'Ada', who: 'ada' }], rounds: [[score]], sent: null });

let kept: Map<string, string>;
let full: boolean;
/** Whose each lock is, by the window that holds it. */
let locks: Map<string, number>;
let waiting: ((() => void) | undefined)[];
let windows: number;
let asks: Set<unknown>;

/** Every window's ear for what another says. */
let ears: { heard: (data: unknown) => void; of: unknown }[];

/** Another window, at the sheet being written; `gone`, it is closed. */
async function open(account = 'u1'): Promise<Keeps & Pick<typeof import('./realKeep'), 'forgetSheets' | 'writingSaver'> & { gone: () => void }> {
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
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      set onmessage(f: (e: { data: unknown }) => void) {
        ears.push({ heard: (data) => f({ data }), of: this });
      }
      postMessage = (data: unknown): void => ears.filter((e) => e.of !== this).forEach((e) => e.heard(data));
    },
  );
  vi.resetModules();
  const { keepsOf, forgetSheets, writingSaver } = await import('./realKeep');
  return {
    ...keepsOf(account),
    forgetSheets,
    writingSaver,
    gone: () => {
      for (const [name, whose] of locks) if (whose === me) locks.delete(name);
      for (const free of waiting.splice(0)) free?.();
    },
  };
}

beforeEach(() => void ([kept, full, locks, waiting, windows, asks, ears] = [new Map(), false, new Map(), [], 0, new Set(), []]));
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
    expect(kept.size).toBe(1);
    c.keep(null);
    expect(kept.size).toBe(0);
  });

  it('is taken over as its window reloads, its lock let go of a moment late', async () => {
    const a = await open();
    await a.take();
    a.keep(sheet(1));
    setTimeout(a.gone, 50);
    expect(await (await open()).take()).toEqual(sheet(1));
  });

  it('is its writer\'s: nobody else signed in here has it; and their account deleted, or signed out of, none of it is left, in any window, though one was still to hear from the server', async () => {
    const [a, b, others] = [await open(), await open(), await open('u2')];
    others.keep(sheet(3));
    kept.set('nertz.real.u1', '{}');
    let answer = (): void => {};
    const its = a.writingSaver('u1', { read: async () => null, post: () => new Promise((r) => (answer = () => r(null))) });
    its.open();
    await vi.waitFor(() => expect(its.state.get().standing).toBe('still'));
    its.write({ players: sheet(8).players, rounds: [[8]] });
    void its.save();
    expect(kept.size).toBe(2);
    b.forgetSheets('u1');
    answer();
    await Promise.resolve();
    its.write({ players: sheet(8).players, rounds: [[9]] });
    expect([...kept.keys()]).toEqual([expect.stringMatching(/^nertz\.real\.u2\//)]);
    expect(its.state.get().sheet.rounds).toEqual([]);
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
    expect([kept.size, asks.size]).toEqual([0, 1]);
    full = false;
    a.keep(sheet(78));
    expect([kept.size, asks.size]).toEqual([1, 0]);
  });

  it('kept by staging before each window had its own, is read once, its players guests; and what the server had by then goes unread', async () => {
    kept.set('nertz.real.u1', JSON.stringify({ id: 'old', players: [{ name: 'Bob', handle: 'bob' }], rounds: [[3]], saved: false }));
    const a = await open();
    expect(await a.take()).toMatchObject({ draft: 'old', players: [{ name: 'Bob', who: null }], rounds: [[3]] });
    expect([...kept.keys()]).toEqual([expect.stringMatching(/^nertz\.real\.u1\//)]);
    a.keep(null);
    kept.set('nertz.real.u1', JSON.stringify({ id: 'old', players: [], rounds: [], saved: true }));
    expect(await a.take()).toBeNull();
    expect(kept.size).toBe(0);
  });
});
