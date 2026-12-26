// The service worker (public/sw.js), run here with a network and caches of the test's own: what a new build's worker
// takes from the network as it is installed, and which answer a window gets for the page, for a file of the build, and
// for what is the server's alone.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { SERVER_PATHS, WS_PATH } from '../shared/paths';
import { fakeLocks } from './testkit';
import { addressIn, cameIn, decksIn, goBack, moved, setRoom, showDecks, showPage, showWayIn } from './address';

const ORIGIN = 'https://nertz.example';
const FILES = ['/?v=page1', '/assets/index-Old1.js', '/cards/backs/plain.png?v=plain1'];
/** What the network or a cache answers: as much of a Response as the worker reads. */
class Answer {
  status: number;
  body: string;
  constructor(body: string, status: number) {
    this.status = status;
    this.body = body;
  }
  get ok() {
    return this.status >= 200 && this.status < 300;
  }
  clone() {
    return this;
  }
  async arrayBuffer() {
    return new TextEncoder().encode(this.body).buffer;
  }
}
const answer = (body: string, status = 200): Answer => new Answer(body, status);
/** The address of a file at `path` holding `body`, its issue in it as the build writes it (vite.config.ts). */
const issued = (path: string, body: string): string => `${path}?v=${createHash('sha256').update(body).digest('hex').slice(0, 12)}`;
/** An address as the caches here keep it: its path and query. */
const address = (url: string): string => {
  const u = new URL(url, ORIGIN);
  return u.pathname + u.search;
};

/**
 * The worker of build `test`, keeping `files`: `network` answers what it fetches (or throws: no network), told whether
 * it was asked past the browser's own cache, and `had` is what is in the caches as it starts, each address kept as
 * `kept <address>` or as given (to begin with, its own, installed).
 */
function worker(network: (url: string, reload: boolean) => Answer | Promise<Answer>, files = FILES, had: Record<string, string[] | Record<string, Answer>> = { 'nertz-test': files }, hostname = new URL(ORIGIN).hostname) {
  const stores = new Map(Object.entries(had).map(([name, kept]) => [name, new Map(Array.isArray(kept) ? kept.map((f): [string, Answer] => [f, answer(`kept ${f}`)]) : Object.entries(kept))]));
  const store = (name: string) => stores.get(name) ?? stores.set(name, new Map()).get(name)!;
  const handlers: Record<string, (e: never) => void> = {};
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8').replace("'__BUILD__'", "'test'").replace('__FILES__', JSON.stringify(files));
  /** The game's windows, by address; the ones brought to the front, or opened; and the notifications shown. */
  const windows: string[] = [];
  const [focused, opened, shown]: [string[], string[], unknown[][]] = [[], [], []];
  const clients = {
    claim: async () => {},
    matchAll: async () => windows.map((path) => ({ url: ORIGIN + path, focus: async () => void focused.push(path) })),
    openWindow: async (url: string) => void opened.push(url),
  };
  /** What this browser's push service gives a worker that asks to be reached. */
  const given = { endpoint: 'new', unsubscribed: false, toJSON: () => ({ endpoint: 'new' }), unsubscribe: async () => void (given.unsubscribed = true) };
  /** The notifications showing still, by their tags: each as it was last shown. */
  const showing = new Map<string, { tag: string; title: string; body: string; close: () => void }>();
  const registration = {
    showNotification: async (title: string, said: { tag: string; body: string }) => void (shown.push([title, said]), showing.set(said.tag, { tag: said.tag, title, body: said.body, close: () => void showing.delete(said.tag) })),
    getNotifications: async () => [...showing.values()],
    pushManager: { subscribe: async () => given },
  };
  const self = { registration, navigator: { locks: fakeLocks() }, location: { origin: ORIGIN, hostname }, addEventListener: (type: string, fn: (e: never) => void) => void (handlers[type] = fn), skipWaiting: async () => {}, clients };
  const asked: string[] = [];
  let full = false;
  /** What was sent to the server, as `METHOD` and what it said. */
  const told: [string, unknown][] = [];
  const fetch = async (request: string | { url: string }, init?: { cache?: string; method?: string; body?: string }): Promise<Answer> => {
    const url = typeof request === 'string' ? new URL(request, ORIGIN).href : request.url;
    asked.push(address(url));
    if (init?.method) told.push([init.method, JSON.parse(init.body!)]);
    return network(url, init?.cache === 'reload');
  };
  const caches = {
    open: async (name: string) => {
      const kept = store(name);
      return {
        match: async (url: string, { ignoreSearch = false } = {}) => (ignoreSearch ? [...kept].find(([f]) => f.split('?')[0] === address(url).split('?')[0])?.[1] : kept.get(address(url))),
        put: async (url: string, a: Answer) => {
          if (full) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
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
  /** From now on, nothing more can be kept. */
  const fill = () => void (full = true);
  /** What the notifications showing say, in the order they came to. */
  const says = () => [...showing.values()].map((n) => n.title);
  /** A ping comes in holding `data`, or the notification of one holding `data` is tapped. */
  const ping = async (type: 'push' | 'notificationclick', data: unknown) => {
    let done: Promise<unknown> = Promise.resolve();
    handlers[type]!({ data: { json: () => data }, notification: { data, close: () => {} }, waitUntil: (p: Promise<unknown>) => void (done = p) } as never);
    await done;
  };
  /** The push service gives up the address this browser had, `old`. */
  const moved = async (old: object) => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.pushsubscriptionchange!({ oldSubscription: old, waitUntil: (p: Promise<unknown>) => void (done = p) } as never);
    await done;
  };
  return { get, asked, run, held, fill, ping, moved, told, given, windows, focused, opened, shown, says, registration };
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
    const pages = ['/u/0123456789abcdef', '/u/0123456789ABCDEF/', '/u/ada', '/u/0123456789abcdef/following', '/u/ada/real', '/u/ada/real/0a1b2c', '/u/ada/games', '/decks', '/DECKS/'];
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
      showPage('ada', 'real', '0a1b2c');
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
    expect(written).toEqual(['/u/ada', '/u/ada/following', '/u/ada/real/0a1b2c', '/u/ada-lovelace/real/0a1b2c', '/decks', '/u/ada', '/', '/', '/u/ada', '/?room=ABCD', '/']);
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
    expect(await w.get('/cards/backs/plain.png?v=3')).toEqual(answer('kept /cards/backs/plain.png?v=plain1'));
    expect(w.asked).toEqual([]);
    expect(await w.get('/assets/index-New2.js')).toBeUndefined();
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
  const old = ['/?v=page1', '/assets/index-Old1.js', '/cards/backs/plain.png?v=plain1', '/cards/backs/fox.png?v=fox1'];
  const files = ['/?v=page2', '/assets/index-New2.js', '/cards/backs/plain.png?v=plain1', '/cards/backs/fox.png?v=fox2'];

  it("is installed with the last build's copy of every file that has not changed, and fetches only those that have", async () => {
    const w = worker(() => answer('from the network'), files, { 'nertz-old': old, 'nertz-fonts': ['https://fonts.gstatic.com/a.woff2'] });
    await w.run('install');
    expect(w.asked.sort()).toEqual(['/?v=page2', '/assets/index-New2.js', '/cards/backs/fox.png?v=fox2']);
    expect(w.held()['nertz-test']).toEqual({
      '/?v=page2': 'from the network',
      '/assets/index-New2.js': 'from the network',
      '/cards/backs/plain.png?v=plain1': 'kept /cards/backs/plain.png?v=plain1',
      '/cards/backs/fox.png?v=fox2': 'from the network',
    });
    expect(await w.get('/cards/backs/plain.png?v=plain1')).toEqual(answer('kept /cards/backs/plain.png?v=plain1'));

    await w.run('activate');
    expect(Object.keys(w.held()).sort()).toEqual(['nertz-fonts', 'nertz-test']); // (the last build's dropped; the fonts kept)
  });

  it('with nothing kept from before, fetches every file', async () => {
    const w = worker(() => answer('from the network'), files, {});
    await w.run('install');
    expect(w.asked.sort()).toEqual([...files].sort());
  });

  it('is not installed while a file it has to fetch cannot be had: the last build stays', async () => {
    const w = worker((url) => (url.includes('fox') ? answer('Not found', 404) : answer('from the network')), files, { 'nertz-old': old });
    await expect(w.run('install')).rejects.toThrow();
  });
});

describe('a load cut off part way', () => {
  const contents: Record<string, string> = {
    '/assets/index-New2.js': 'the script',
    [issued('/icons/chat.png', 'a chat bubble')]: 'a chat bubble',
    [issued('/icons/menu.png', 'three lines')]: 'three lines',
    [issued('/icons/gear.png', 'a gear')]: 'a gear',
  };
  const files = Object.keys(contents);
  const [, chat, menu, gear] = files as [string, string, string, string];
  const served = (url: string) => answer(contents[address(url)]!);

  it('keeps nothing broken: the network back, the window gets every file whole', async () => {
    let cut = true;
    const w = worker((url) => {
      if (!cut) return served(url);
      if (address(url) === chat) return answer('a chat'); // (a body cut off, said to be all)
      if (address(url) === menu) return down();
      return served(url);
    }, files, {});
    await expect(w.run('install')).rejects.toThrow();
    expect(w.held()['nertz-test']?.[chat]).toBeUndefined();

    cut = false;
    await w.run('install');
    expect(w.held()['nertz-test']).toEqual(contents);
    for (const f of files) expect(await w.get(f)).toEqual(answer(contents[f]!));
  });

  it('a copy kept broken is fetched again when the window asks for it, and the whole one kept in its place', async () => {
    const w = worker(served, files, { 'nertz-test': { [chat]: answer('a chat'), [gear]: answer('Not found', 404), [menu]: answer('three lines') } });
    expect(await w.get(chat)).toEqual(answer('a chat bubble'));
    expect(await w.get(gear)).toEqual(answer('a gear'));
    expect(await w.get(menu)).toEqual(answer('three lines'));
    expect(w.asked.sort()).toEqual([chat, gear].sort());
    expect(w.held()['nertz-test']).toMatchObject({ [chat]: 'a chat bubble', [gear]: 'a gear', [menu]: 'three lines' });
  });

  it("is fetched past the browser's own cache, which may hold the same broken copy", async () => {
    const w = worker((url, reload) => (reload ? served(url) : answer('a chat')), files, {});
    await w.run('install');
    expect(w.held()['nertz-test']).toEqual(contents);
    const v = worker((url, reload) => (reload ? served(url) : answer('a chat')), files, { 'nertz-test': { [chat]: answer('a chat') } });
    expect(await v.get(chat)).toEqual(answer('a chat bubble'));
  });

  it('a whole copy from the network reaches the window even when it cannot be kept', async () => {
    const w = worker(served, files, { 'nertz-test': { [chat]: answer('a chat') } });
    w.fill();
    expect(await w.get(chat)).toEqual(answer('a chat bubble'));
    expect(w.held()['nertz-test']?.[chat]).toBe('a chat');
  });

  it("a copy broken in the last build's cache is not carried into the next: the next install fetches it", async () => {
    const w = worker(served, files, { 'nertz-old': { [chat]: answer('a chat'), [menu]: answer('three lines') } });
    await w.run('install');
    expect(w.asked.sort()).toEqual(files.filter((f) => f !== menu).sort());
    expect(w.held()['nertz-test']).toEqual(contents);
  });
});

describe('a ping', () => {
  const url = `${ORIGIN}/?room=ABCD`;
  it('is shown, saying who is at a table', async () => {
    const w = worker(down);
    await w.ping('push', { title: 'Ada is playing', body: 'Table ABCD', url });
    expect(w.shown).toEqual([['Ada is playing', expect.objectContaining({ body: 'Table ABCD', data: url })]]);
  });

  it('is the one notification, written over by the next; and whatever else was showing goes', async () => {
    const w = worker(down);
    await w.registration.showNotification('Notifications are on', { tag: 'on', body: '' });
    await w.ping('push', { title: 'Ada is playing', body: 'Table ABCD', url: '/?room=ABCD' });
    expect(w.says()).toEqual(['Ada is playing']);
    await w.ping('push', { title: 'Cyd, Ada and Bob are playing', body: '2 tables', url: '/u/main/following' });
    expect(w.says()).toEqual(['Cyd, Ada and Bob are playing']);
    for (const not of [{}, { pings: [] }, { body: 'Table ABCD' }, null]) await w.ping('push', not);
    expect(w.shown).toHaveLength(3);
  });

  it('is written over quietly by one that only sets it right; and with none showing any more, none is left showing', async () => {
    const w = worker(down);
    await w.ping('push', { title: 'Ada and Bob are playing', body: 'Table ABCD', url: '/?room=ABCD' });
    await w.ping('push', { title: 'Bob is playing', body: 'Table ABCD', url: '/?room=ABCD', quiet: true });
    expect(w.says()).toEqual(['Bob is playing']);
    expect(w.shown.map(([, said]) => (said as { silent: boolean }).silent)).toEqual([false, true]);
    // Put away, or seen: one that sets it right is shown (a push has to show something), and closed at once.
    for (const one of await w.registration.getNotifications()) one.close();
    await w.ping('push', { title: 'Cyd is playing', body: 'Table ABCD', url: '/?room=ABCD', quiet: true });
    expect([w.says(), w.shown.length]).toEqual([[], 3]);
  });

  it('goes once nobody is at a table, by one that takes its place and is closed', async () => {
    const w = worker(down);
    await w.ping('push', { title: 'Ada is playing', body: 'Table ABCD', url: '/?room=ABCD' });
    await w.ping('push', { title: "No one's at a table now", body: '', url: '/', quiet: true, over: true });
    expect([w.says(), w.shown.length]).toEqual([[], 2]);
    await w.ping('push', { title: 'Bob is playing', body: 'Table ABCD', url: '/?room=ABCD' });
    expect(w.says()).toEqual(['Bob is playing']);
  });

  it('tapped with those playing at more than one table, opens the list of who is where', async () => {
    const w = worker(down);
    w.windows.push('/', '/?room=WXYZ');
    await w.ping('notificationclick', '/u/main/following');
    expect([w.opened, w.focused]).toEqual([['/u/main/following'], []]);
  });

  it("wears the site's own icon: with its wrench anywhere but production, by the same list as the page's", async () => {
    const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const production = JSON.parse(/if \(!(\[[^\]]+\])\.includes\(location\.hostname\)\)/.exec(page)![1]!.replaceAll("'", '"')) as string[];
    for (const host of [...production, 'nertz-staging.fly.dev', 'localhost']) {
      const w = worker(down, undefined, undefined, host);
      await w.ping('push', { title: 'Ada is playing', body: 'Table ABCD', url: '/?room=ABCD' });
      expect([host, w.shown[0]![1]]).toEqual([host, expect.objectContaining({ icon: production.includes(host) ? '/icon-512.png' : '/icon-512-dev.png' })]);
    }
  });

  it('goes on reaching a browser whose push service has given it another address, if it was being reached: the server is told which, and by nobody', async () => {
    const old = { endpoint: 'old', options: { applicationServerKey: 'key' } };
    const w = worker(() => answer('', 204));
    await w.moved(old);
    expect([w.told, w.given.unsubscribed]).toEqual([[['PUT', { endpoint: 'new', was: 'old' }]], false]);
    const unheard = worker(down);
    await unheard.moved(old);
    expect(unheard.given.unsubscribed).toBe(false); // (the game tells of it as it is next opened)
    const nobody = worker(() => answer('', 404));
    await nobody.moved(old);
    expect(nobody.given.unsubscribed).toBe(true);
  });

  it('tapped, brings the window at that table to the front, or opens a new one: never another, where a game may be on', async () => {
    const w = worker(down);
    w.windows.push('/', '/?room=WXYZ', '/u/ada');
    await w.ping('notificationclick', url);
    expect([w.focused, w.opened]).toEqual([[], [url]]);
    w.windows.push('/?setup=2&room=ABCD');
    await w.ping('notificationclick', url);
    expect([w.focused, w.opened]).toEqual([['/?setup=2&room=ABCD'], [url]]);
    await w.ping('notificationclick', '/?room=ABCD'); // (as it is sent: a path)
    expect(w.focused).toHaveLength(2);
    for (const not of [undefined, 'https://evil.example/?room=ABCD']) await w.ping('notificationclick', not);
    expect(w.opened).toEqual([url]);
  });
});
