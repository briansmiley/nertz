// What a window keeps of the real games' sheets it has written on (client/realKeep.ts): several windows of one browser,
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

/** Another window, at that sheet; `gone`, it is closed. */
async function open(of = 'writing'): Promise<Keeps & { gone: () => void }> {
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
  const { keepsOf } = await import('./realKeep');
  return {
    ...keepsOf('u1', of),
    gone: () => {
      for (const [name, whose] of locks) if (whose === me) locks.delete(name);
      for (const free of waiting.splice(0)) free?.();
    },
  };
}

beforeEach(() => void ([kept, full, locks, waiting, windows, asks] = [new Map(), false, new Map(), [], 0, new Set()]));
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

  it('is taken over as its window reloads, its lock let go of a moment late; the latest first, of more', async () => {
    const [a, b] = [await open(), await open()];
    await a.take();
    await b.take();
    vi.spyOn(Date, 'now').mockReturnValueOnce(2).mockReturnValueOnce(1);
    a.keep(sheet(1));
    b.keep(sheet(2));
    b.gone();
    setTimeout(a.gone, 50);
    const c = await open();
    expect(await c.take()).toEqual(sheet(1));
    c.gone();
    vi.restoreAllMocks();
  });

  it('is of one sheet: an edit of a finished game is no part of the one being written', async () => {
    const a = await open('d');
    a.keep(sheet(5));
    const b = await open();
    expect(await b.take()).toBeNull();
    const c = await open('d');
    expect(await c.take()).toEqual(sheet(5));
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

  it('kept by staging before each window had its own, is read once, its players to be found again', async () => {
    kept.set('nertz.real.u1', JSON.stringify({ id: 'old', players: [{ name: 'Bob', handle: 'bob' }], rounds: [[3]], saved: false }));
    const a = await open();
    expect(await a.take()).toMatchObject({ draft: 'old', players: [{ name: 'Bob', who: null, off: 'lost' }], rounds: [[3]] });
    expect([...kept.keys()]).toEqual([expect.stringMatching(/^nertz\.real\.u1\/writing\//)]);
  });
});
