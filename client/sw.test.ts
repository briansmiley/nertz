// The service worker (public/sw.js), run here with a network and caches of the test's own: what a new build's worker
// takes from the network as it is installed, and which answer a window gets for the page, for a file of the build, for
// a card back, and for what is the server's alone.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { SERVER_PATHS, WS_PATH } from '../shared/paths';
import { addressIn, cameIn, decksIn, goBack, moved, setRoom, showDecks, showPage, showWayIn } from './address';

const ORIGIN = 'https://nertz.example';
const FILES = ['/?v=page1', '/assets/index-Old1.js', '/cards/classic/AS.svg?v=as1'];
const BACKS = ['/cards/backs/plain.png?v=plain1', '/cards/backs/fox.png?v=fox1'];
type Answer = { status: number; body: string; type?: string };
const answer = (body: string, status = 200): Answer => ({ status, body });
/** An address as the caches here keep it: its path and query. */
const address = (url: string): string => {
  const u = new URL(url, ORIGIN);
  return u.pathname + u.search;
};

/**
 * The worker of build `test`, keeping `files` and, as each is shown, `backs`: `network` answers what it fetches (or
 * throws: no network), and `had` is what is in the caches as it starts, each address kept as `kept <address>` (to begin
 * with, its own, installed).
 */
function worker(network: (url: string) => Answer | Promise<Answer>, files = FILES, had: Record<string, string[]> = { 'nertz-test': files }, backs = BACKS) {
  const stores = new Map(Object.entries(had).map(([name, kept]) => [name, new Map(kept.map((f) => [f, answer(`kept ${f}`)]))]));
  const store = (name: string) => stores.get(name) ?? stores.set(name, new Map()).get(name)!;
  const handlers: Record<string, (e: never) => void> = {};
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8').replace("'__BUILD__'", "'test'").replace('__FILES__', JSON.stringify(files)).replace('__BACKS__', JSON.stringify(backs));
  const self = { location: { origin: ORIGIN }, addEventListener: (type: string, fn: (e: never) => void) => void (handlers[type] = fn), skipWaiting: async () => {}, clients: { claim: async () => {} } };
  const asked: string[] = [];
  let full = false;
  const fetch = async (request: { url: string }): Promise<Answer> => {
    asked.push(address(request.url));
    const got = await network(request.url);
    return Object.defineProperties({ ...got }, { ok: { value: got.status >= 200 && got.status < 300 }, clone: { value: () => got } });
  };
  const caches = {
    open: async (name: string) => {
      const kept = store(name);
      return {
        match: async (url: string, { ignoreSearch = false } = {}) => (ignoreSearch ? [...kept].find(([f]) => f.split('?')[0] === address(url).split('?')[0])?.[1] : kept.get(address(url))),
        put: async (url: string, a: Answer) => {
          if (full) throw new DOMException('No room left', 'QuotaExceededError');
          kept.set(address(url), a);
        },
        add: async (url: string) => {
          const got = await fetch({ url: new URL(url, ORIGIN).href });
          if (got.status !== 200) throw new TypeError('Cache.add: not ok');
          kept.set(address(url), got);
        },
      };
    },
    match: async (url: string) => [...stores.values()].map((kept) => kept.get(address(url))).find(Boolean),
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  new Function('self', 'caches', 'fetch', 'Response', source)(self, caches, fetch, { error: () => answer('', 0) });
  const run = async (type: 'install' | 'activate') => {
    let done: Promise<unknown> = Promise.resolve();
    handlers[type]!({ waitUntil: (p: Promise<unknown>) => void (done = p) } as never);
    await done;
  };
  /** What a window gets for `path`: the worker's answer, or `undefined` where it leaves the request to the network. */
  const get = async (path: string, mode = 'cors', method = 'GET'): Promise<Answer | undefined> => {
    let answered: Promise<Answer> | undefined;
    handlers.fetch!({ request: { url: new URL(path, ORIGIN).href, mode, method }, respondWith: (a: Promise<Answer>) => void (answered = Promise.resolve(a)) } as never);
    return answered;
  };
  /** What each cache holds: every address, and what it holds there. */
  const held = () => Object.fromEntries([...stores].map(([name, kept]) => [name, Object.fromEntries([...kept].map(([f, a]) => [f, a.body]))]));
  /** From now on, no room is left to keep anything. */
  const fill = () => void (full = true);
  return { get, asked, run, held, fill };
}
const down = (): never => {
  throw new TypeError('Failed to fetch');
};

describe('the page', () => {
  it("is the network's, however long that takes: a slow line after a deploy never gets the old build kept here", async () => {
    let arrive!: (a: Answer) => void;
    const w = worker(() => new Promise<Answer>((ok) => (arrive = ok)));
    const got = w.get('/', 'navigate');
    const first = await Promise.race([got, new Promise((ok) => setTimeout(() => ok('still waiting'), 3500))]);
    expect(first).toBe('still waiting'); // (it used to give up after three seconds, for the copy kept)
    arrive(answer('the new build'));
    expect(await got).toEqual(answer('the new build'));
  }, 10_000);

  it('is the copy kept here with no network at all, at home, at a table named in the address, on someone\'s page, or on the decks page', async () => {
    const w = worker(down);
    for (const path of ['/', '/?room=ABCD', '/u/0123456789abcdef', '/decks', '/Decks/']) expect(await w.get(path, 'navigate')).toEqual(answer('kept /?v=page1'));
  });

  it('is the copy kept here at every page the address knows (client/address.ts), and not at what is the server\'s (shared/paths.ts)', async () => {
    const w = worker(down);
    const pages = ['/u/0123456789abcdef', '/u/0123456789ABCDEF/', '/u/ada', '/u/0123456789abcdef/following', '/decks', '/DECKS/'];
    for (const path of pages) {
      expect(addressIn(path) !== null || decksIn(path)).toBe(true);
      expect(await w.get(path, 'navigate')).toEqual(answer('kept /?v=page1'));
    }
    for (const path of ['/decksx', '/deck', '/x/decks']) {
      expect(decksIn(path)).toBe(false);
      expect(await w.get(path, 'navigate')).toBeUndefined();
    }
    for (const path of [...SERVER_PATHS, WS_PATH]) expect(await w.get(path, 'navigate')).toBeUndefined();
  });

  it('is the copy kept here at every address the address is ever made (client/address.ts, the one place it is written)', async () => {
    const w = worker(down);
    let entry: { url: string; state: unknown } = { url: '/?deal=aces', state: null };
    const written: string[] = [];
    const write = (state: unknown, _title: string, url: string) => void ((entry = { url, state }), written.push(url));
    vi.stubGlobal('location', { get pathname() { return new URL(entry.url, ORIGIN).pathname; }, get search() { return new URL(entry.url, ORIGIN).search; } });
    vi.stubGlobal('history', { get state() { return entry.state; }, pushState: write, replaceState: write, back: () => {} });
    try {
      showPage('ada');
      showPage('ada', 'following');
      moved('ada', 'ada-lovelace');
      showDecks();
      entry.state = null; // (as if opened by a link: back is an address written)
      goBack('ada');
      goBack();
      showWayIn();
      cameIn('ada');
      setRoom('ABCD');
      setRoom(null);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(written).toEqual(['/u/ada', '/u/ada/following', '/u/ada-lovelace/following', '/decks', '/u/ada', '/', '/', '/u/ada', '/?room=ABCD', '/']);
    for (const url of written) expect(await w.get(url, 'navigate')).toEqual(answer('kept /?v=page1'));
  });

  it('is the copy kept here when the server has no answer of its own (a proxy with nothing behind it); what the server does say is what the window gets', async () => {
    expect(await worker(() => answer('Bad gateway', 502)).get('/', 'navigate')).toEqual(answer('kept /?v=page1'));
    expect(await worker(() => answer('Unavailable', 503)).get('/', 'navigate')).toEqual(answer('kept /?v=page1'));
    expect(await worker(() => answer('Not found', 404)).get('/', 'navigate')).toEqual(answer('Not found', 404));
  });
});

describe('everything else', () => {
  it("a file of the build is the copy kept here, never asked of the network; one not of this build is the network's", async () => {
    const w = worker(() => answer('from the network'));
    expect(await w.get('/assets/index-Old1.js')).toEqual(answer('kept /assets/index-Old1.js'));
    expect(await w.get('/cards/classic/AS.svg?v=3')).toEqual(answer('kept /cards/classic/AS.svg?v=as1'));
    expect(w.asked).toEqual([]);
    expect(await w.get('/assets/index-New2.js')).toBeUndefined();
  });

  it("a back is the network's the first time it is shown, and the copy kept at its exact address from then on, offline too", async () => {
    let online = true;
    const w = worker(() => (online ? answer('from the network') : down()));
    expect(await w.get('/cards/backs/fox.png?v=fox1')).toEqual(answer('from the network'));
    expect(w.asked).toEqual(['/cards/backs/fox.png?v=fox1']);
    expect(w.held()['nertz-test']!['/cards/backs/fox.png?v=fox1']).toBe('from the network');
    online = false;
    expect(await w.get('/cards/backs/fox.png?v=fox1')).toEqual(answer('from the network'));
    expect(w.asked).toEqual(['/cards/backs/fox.png?v=fox1']);
    await expect(w.get('/cards/backs/plain.png?v=plain1')).rejects.toThrow(); // (never shown: offline, it fails to load)
    await expect(w.get('/cards/backs/fox.png?v=fox0')).rejects.toThrow(); // (another picture by that name is not this one)
  });

  it('a back the network cannot give is not kept', async () => {
    const w = worker(() => answer('Not found', 404));
    expect(await w.get('/cards/backs/fox.png?v=fox1')).toEqual(answer('Not found', 404));
    expect(w.held()['nertz-test']!['/cards/backs/fox.png?v=fox1']).toBeUndefined();
  });

  it('a back is shown all the same when there is no room left to keep it', async () => {
    const w = worker(() => answer('from the network'));
    w.fill();
    expect(await w.get('/cards/backs/fox.png?v=fox1')).toEqual(answer('from the network'));
    expect(w.held()['nertz-test']!['/cards/backs/fox.png?v=fox1']).toBeUndefined();
  });

  it("what is the server's alone is never touched: who is signed in, the tables, feedback, signing in, and the page asked for to see whether it is new", async () => {
    const w = worker(down);
    for (const path of ['/profile', '/tables', '/stats/abc', '/pictures/0123456789abcdef.webp', '/healthz']) expect(await w.get(path)).toBeUndefined();
    expect(await w.get('/', 'cors')).toBeUndefined(); // (client/net.ts `renew`: the network's page, or none)
    expect(await w.get('/api/auth/callback/google', 'navigate')).toBeUndefined();
    expect(await w.get('/feedback', 'cors', 'POST')).toBeUndefined();
  });
});

describe('a new build', () => {
  const old = ['/?v=page1', '/assets/index-Old1.js', '/cards/classic/AS.svg?v=as1', '/cards/classic/KS.svg?v=ks1'];
  const files = ['/?v=page2', '/assets/index-New2.js', '/cards/classic/AS.svg?v=as1', '/cards/classic/KS.svg?v=ks2'];

  it("is installed with the last build's copy of every file that has not changed, and fetches only those that have", async () => {
    const w = worker(() => answer('from the network'), files, { 'nertz-old': old, 'nertz-fonts': ['https://fonts.gstatic.com/a.woff2'] });
    await w.run('install');
    expect(w.asked.sort()).toEqual(['/?v=page2', '/assets/index-New2.js', '/cards/classic/KS.svg?v=ks2']);
    expect(w.held()['nertz-test']).toEqual({
      '/?v=page2': 'from the network',
      '/assets/index-New2.js': 'from the network',
      '/cards/classic/AS.svg?v=as1': 'kept /cards/classic/AS.svg?v=as1',
      '/cards/classic/KS.svg?v=ks2': 'from the network',
    });
    expect(await w.get('/cards/classic/AS.svg?v=as1')).toEqual(answer('kept /cards/classic/AS.svg?v=as1'));

    await w.run('activate');
    expect(Object.keys(w.held()).sort()).toEqual(['nertz-fonts', 'nertz-test']); // (the last build's dropped; the fonts kept)
  });

  it("fetches no back, and keeps the last build's copy of each back already shown that has not changed", async () => {
    const shown = ['/cards/backs/plain.png?v=plain1', '/cards/backs/fox.png?v=fox1', '/cards/backs/gone.png?v=gone1'];
    const backs = ['/cards/backs/plain.png?v=plain1', '/cards/backs/fox.png?v=fox2', '/cards/backs/owl.png?v=owl1'];
    const w = worker(() => answer('from the network'), files, { 'nertz-old': [...old, ...shown] }, backs);
    await w.run('install');
    expect(w.asked.filter((a) => a.startsWith('/cards/backs/'))).toEqual([]);
    const kept = Object.keys(w.held()['nertz-test']!).filter((a) => a.startsWith('/cards/backs/'));
    expect(kept).toEqual(['/cards/backs/plain.png?v=plain1']); // (fox has changed, owl was never shown, gone is no more)

    await w.run('activate');
    expect(await w.get('/cards/backs/plain.png?v=plain1')).toEqual(answer('kept /cards/backs/plain.png?v=plain1'));
    expect(await w.get('/cards/backs/fox.png?v=fox2')).toEqual(answer('from the network'));
  });

  it('with nothing kept from before, fetches every file', async () => {
    const w = worker(() => answer('from the network'), files, {});
    await w.run('install');
    expect(w.asked.sort()).toEqual([...files].sort());
  });

  it('is not installed while a file it has to fetch cannot be had: the last build stays', async () => {
    const w = worker((url) => (url.includes('KS') ? answer('Not found', 404) : answer('from the network')), files, { 'nertz-old': old });
    await expect(w.run('install')).rejects.toThrow();
  });
});
