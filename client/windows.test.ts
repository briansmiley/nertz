// Several windows of one browser, over the storage they share and a server of the test's own: who is signed in is known
// to every one of them (client/who.ts), and what each does is done to the account it shows or to none.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AS_HEADER, AUTH_PATH, PROFILE_PATH, PUSH_PATH, SESSION_PATH } from '../shared/paths';
import { PLAIN_LOOK, type DeckStyle } from '../shared/protocol';
import { fakeDocument, fakeLocks } from './testkit';

type Page = { account: typeof import('./account'); prefs: typeof import('./prefs') };
const own = (back: string): DeckStyle => ({ look: { ...PLAIN_LOOK, backs: { k: 'own', back } }, fourColour: false }) as DeckStyle;
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 30));

let storage: Map<string, string>;
/** What each window listens for of the browser, in the order they were opened; and the one whose script is being run just now. */
let windows: Map<string, ((e: object) => void)[]>[];
/** The server's: whose cookie the browser has, and everyone's profile. */
let cookie: string | null;
/** How many have signed in with a code: the last of them by the signing in of that number. */
let begun: number;
let profiles: Record<string, { name: string; deckStyle?: DeckStyle }>;
/** What it was asked, as `METHOD path`, with whose window asked (`-` for not said). */
let asked: string[];
/** While set, an answer waits for it before it is heard. */
let holding: ((ask: string) => Promise<void> | undefined) | null;
/** While set, a status answered in place of the server's own. */
let failing: ((ask: string) => number | undefined) | null;
/** Whether a change of what is kept is told at all: it never is to the window that made it, which for one alone is none. */
let telling: boolean;
/** No more than this is kept in all, in characters. */
let room: number;
/** And while this is, what is asked waits for it on its way to the server. */
let delaying: ((ask: string) => Promise<void> | undefined) | null;
let worker: object | undefined;

const session = (id: string | null) => `${id}-${begun}`;
const profile = (id: string) => ({ id, handle: id, picture: null, private: false, ...profiles[id] });
async function server(url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Response> {
  const method = init.method ?? 'GET';
  const as = init.headers?.[AS_HEADER];
  const ask = `${method} ${url}`;
  asked.push(`${ask} ${as ?? '-'}`);
  await delaying?.(ask);
  const answer = ((): Response => {
    const no = failing?.(ask);
    if (no) return new Response('null', { status: no });
    const [path, of] = url.split('?of=');
    if (path === SESSION_PATH) return cookie && as === cookie ? ((!of || of === session(cookie)) && (cookie = null), new Response(null, { status: 204 })) : new Response('null', { status: 401 });
    if (url === `${AUTH_PATH}/sign-in/email-otp`) return (begun++, (cookie = (JSON.parse(init.body!) as { email: string }).email), new Response('{}'));
    if (url === PUSH_PATH) return new Response(method === 'GET' ? JSON.stringify({ key: 'a2V5' }) : null, { status: method === 'GET' ? 200 : 204 });
    if (url !== PROFILE_PATH) return new Response('{}');
    if (!cookie || (as && as !== cookie)) return new Response(JSON.stringify({ ways: ['email'] }), { status: method === 'GET' && !as ? 200 : 401 });
    if (method === 'DELETE') return ((cookie = null), new Response(null, { status: 204 }));
    if (method === 'PUT') profiles[cookie] = { ...profiles[cookie]!, ...(JSON.parse(init.body!) as object) };
    return new Response(JSON.stringify({ ...profile(cookie), ...(method === 'GET' && { session: session(cookie) }) }));
  })();
  await holding?.(ask);
  return answer;
}

/** Another window of the browser: the page's script of its own. */
async function open(): Promise<Page> {
  vi.resetModules();
  const heard = new Map<string, ((e: object) => void)[]>();
  windows.push(heard);
  vi.stubGlobal('window', { addEventListener: (type: string, l: (e: object) => void) => void heard.set(type, [...(heard.get(type) ?? []), l]), PushManager: class {}, Notification: {} });
  return { prefs: await import('./prefs'), account: await import('./account') };
}
/** A window in which `email` has typed their code in. */
async function signedIn(id: string): Promise<Page> {
  const page = await open();
  await page.account.enterCode(id, '123456');
  await settled();
  return page;
}
const remembered = (): string | null => (JSON.parse(storage.get('nertz.account') ?? 'null') as { id: string } | null)?.id ?? null;
const styleOf = ({ prefs }: Page): DeckStyle => prefs.deckStyleOf(prefs.getPrefs());
const pick = ({ prefs }: Page, back: string): void => prefs.setPrefs({ back, random: null } as Parameters<typeof prefs.setPrefs>[0]);

beforeEach(() => {
  [storage, windows, cookie, asked, holding, delaying, worker, failing, room, telling, begun] = [new Map(), [], null, [], null, null, undefined, null, Infinity, true, 0];
  profiles = { ada: { name: 'Ada' }, bob: { name: 'Bob' } };
  vi.stubGlobal('fetch', server);
  // (Every window is told of each change, the one that made it too, which a browser would not: to hear of its own again changes nothing.)
  const tell = (key: string): void => void (telling && queueMicrotask(() => windows.forEach((w) => w.get('storage')?.forEach((l) => l({ key })))));
  const methods: Record<string, unknown> = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if ([...storage].reduce((n, [key, had]) => n + (key === k ? 0 : key.length + had.length), k.length + v.length) > room) throw new Error('QuotaExceededError');
      void (storage.get(k) !== v && (storage.set(k, v), tell(k)));
    },
    removeItem: (k: string) => void (storage.delete(k) && tell(k)),
  };
  vi.stubGlobal('localStorage', new Proxy(methods, { ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: (_, k) => ({ value: storage.get(String(k)), enumerable: true, configurable: true }) }));
  vi.stubGlobal('location', { pathname: '/', search: '', origin: 'http://localhost' });
  vi.stubGlobal('document', fakeDocument({ querySelector: () => null, addEventListener: () => {} }));
  vi.stubGlobal('Notification', { permission: 'granted' });
  vi.stubGlobal('navigator', {
    userAgent: 'Test',
    platform: 'Test',
    maxTouchPoints: 0,
    locks: fakeLocks(),
    get serviceWorker() {
      return worker ?? { getRegistration: async () => undefined };
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('several windows of one browser', () => {
  it('a change is asked for the account the window shows: with someone else signed in since, it is done to nobody', async () => {
    const page = await signedIn('ada');
    cookie = 'bob'; // (signed in since, in a window this one cannot hear)
    expect(await page.account.rename('Ada Two')).toBe(false);
    expect(asked).toContain('PUT /profile ada');
    expect(profiles.bob!.name).toBe('Bob');
    await settled();
    expect(remembered()).toBe('bob'); // (and it has learnt who it is)
  });

  it('signing out in one is heard by the others, which ask the server for themselves', async () => {
    const one = await signedIn('ada');
    const two = await signedIn('ada');
    asked.length = 0;
    await two.account.signOut();
    await settled();
    expect(asked.filter((a) => a === 'GET /profile -').length).toBeGreaterThanOrEqual(2);
    asked.length = 0;
    expect(await one.account.follow('jen', true)).toBe(false);
    expect(asked).toEqual([]); // (nobody signed in there either: nothing to ask)
  });

  it('a window yet to hear that someone else has signed in signs nobody out', async () => {
    const one = await signedIn('ada');
    cookie = 'bob';
    storage.set('nertz.account', JSON.stringify({ id: 'bob', name: 'Bob', picture: null }));
    await one.account.signOut();
    await settled();
    expect(cookie).toBe('bob');
  });

  it('an answer from before something was changed in another window is not taken: it is asked again', async () => {
    const one = await signedIn('ada');
    const two = await signedIn('ada');
    let go = (): void => {};
    let first = true;
    holding = (ask) => (ask === 'GET /profile' && first ? ((first = false), new Promise<void>((ok) => (go = ok))) : undefined);
    void one.account.enterCode('ada', '123456');
    await settled();
    expect(await two.account.rename('Ada Two')).toBe(true);
    go();
    await settled();
    expect((JSON.parse(storage.get('nertz.account')!) as { name: string }).name).toBe('Ada Two');
  });

  // SMI-711: the account each began as was checked, and then whoever the cookie was by then was signed out.
  it('someone else signed in as a sign-out is on its way is not signed out by it', async () => {
    const one = await signedIn('ada');
    const held: (() => void)[] = [];
    delaying = (ask) => (ask.startsWith('DELETE /profile/session') ? new Promise<void>((ok) => void held.push(ok)) : undefined);
    const out = one.account.signOut();
    await settled();
    [cookie, delaying] = ['bob', null];
    for (const go of held) go();
    await out;
    await settled();
    expect([cookie, remembered(), storage.has('nertz.signOut')]).toEqual(['bob', 'bob', false]);
  });

  it('signed in afresh as the same person before a sign-out got through, they stay so: it was of the signing in before', async () => {
    const one = await signedIn('ada');
    failing = () => 503;
    void one.account.signOut();
    await settled();
    expect(remembered()).toBeNull();
    [failing, begun] = [null, begun + 1]; // (by Google, which says nothing of it here)
    const back = await open();
    await back.account.signIn();
    await settled();
    expect([cookie, remembered(), storage.has('nertz.signOut')]).toEqual(['ada', 'ada', false]);
  });

  it('a sign-out kept before it named anyone ends nothing', async () => {
    storage.set('nertz.signOut', '1');
    cookie = 'bob';
    const page = await open();
    await page.account.signIn();
    expect([cookie, remembered()]).toEqual(['bob', 'bob']);
  });

  // What main's client (d004e57) and staging's (f43f4fb) leave as Sign out is pressed offline: the account's id as it is.
  it.each(['Xk2vQ9mPzR4tLw7cBn1sYd6fGh3jKa5e', 'seed-drake', '48213377'])('a sign-out kept by the build before, as the bare id %s, is told the server, and is nobody else\'s', async (id) => {
    profiles[id] = { name: 'Drake' };
    const sends = (): string[] => asked.filter((a) => a.startsWith('DELETE'));
    storage.set('nertz.signOut', id);
    cookie = id;
    const page = await open();
    await page.account.signIn();
    await settled();
    expect(sends()).toEqual([`DELETE /profile/session ${id}`]);
    expect([cookie, remembered(), storage.has('nertz.signOut')]).toEqual([null, null, false]);

    storage.set('nertz.signOut', id);
    cookie = 'bob'; // (signed in there since)
    const other = await open();
    await other.account.signIn();
    await settled();
    expect([cookie, remembered(), storage.has('nertz.signOut')]).toEqual(['bob', 'bob', false]);
  });

  it('a change answered after Sign out was pressed does not undo it', async () => {
    const one = await signedIn('ada');
    telling = false;
    let go = (): void => {};
    holding = (ask) => (ask === 'PUT /profile' ? new Promise<void>((ok) => (go = ok)) : undefined);
    const renamed = one.account.rename('Ada Two');
    await settled();
    const out = one.account.signOut();
    go();
    await Promise.all([renamed, out]);
    await settled();
    expect([cookie, remembered(), storage.has('nertz.signOut')]).toEqual([null, null, false]);
  });

  it('two changes of one thing answered the other way round: what is shown is what the server has; and one of another thing undoes neither', async () => {
    const one = await signedIn('ada');
    telling = false;
    const held: (() => void)[] = [];
    holding = (ask) => (ask === 'PUT /profile' ? new Promise<void>((ok) => void held.push(ok)) : undefined);
    const first = one.account.rename('One');
    const hidden = one.account.setPrivate(true);
    const second = one.account.rename('Two');
    await settled();
    for (const go of [held[2]!, held[1]!, held[0]!]) (go(), await settled());
    await Promise.all([first, hidden, second]);
    await settled();
    expect((JSON.parse(storage.get('nertz.account')!) as { name: string }).name).toBe('Two');
  });

  it('a change answered after another window made one of the same thing does not put the older back', async () => {
    const [one, two] = [await signedIn('ada'), await signedIn('ada')];
    telling = false; // (so that only what the first knows by itself can tell it)
    let go: (() => void) | undefined;
    holding = (ask) => (ask === 'PUT /profile' && !go ? new Promise<void>((ok) => (go = ok)) : undefined);
    const first = one.account.rename('One');
    await settled();
    await two.account.rename('Two');
    go!();
    await first;
    await settled();
    expect((JSON.parse(storage.get('nertz.account')!) as { name: string }).name).toBe('Two');
  });

  it('a change whose answer is lost is asked after: it may have been taken', async () => {
    const one = await signedIn('ada');
    telling = false;
    const ask = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: object) => {
      const res = await ask(url, init);
      if (url === PROFILE_PATH && (init as { method?: string }).method === 'PUT') throw new TypeError('Failed to fetch');
      return res;
    });
    expect(await one.account.rename('Ada Two')).toBe(false);
    await settled();
    expect((JSON.parse(storage.get('nertz.account')!) as { name: string }).name).toBe('Ada Two');
  });

  it('back in front, a window asks again who is signed in: no word of it may have come', async () => {
    const one = await signedIn('ada');
    cookie = 'bob';
    windows[0]!.get('focus')!.forEach((l) => l({}));
    await settled();
    expect(remembered()).toBe('bob');
    expect(await one.account.rename('Bob Two')).toBe(true);
  });

  it('a deck style changed in two of them at once: the last chosen is the one kept', async () => {
    const one = await signedIn('ada');
    const two = await signedIn('ada');
    let go = (): void => {};
    let first = true;
    delaying = (ask) => (ask === 'PUT /profile' && first ? ((first = false), new Promise<void>((ok) => (go = ok))) : undefined);
    pick(one, 'damask');
    await settled();
    pick(two, 'hilbert');
    await settled();
    go();
    await settled();
    expect(profiles.ada!.deckStyle).toEqual(own('hilbert'));
    expect([styleOf(one), styleOf(two)]).toEqual([own('hilbert'), own('hilbert')]);
  });
});

describe('what this browser keeps for an account', () => {
  it("someone with no deck style of their own is not left with the last one's", async () => {
    const page = await signedIn('ada');
    pick(page, 'damask');
    await settled();
    await page.account.enterCode('bob', '123456');
    await settled();
    expect(styleOf(page)).toEqual(own('plain'));
    expect(profiles.bob!.deckStyle).toBeUndefined();
    await page.account.enterCode('ada', '123456');
    await settled();
    expect(styleOf(page)).toEqual(own('damask'));
  });

  // SMI-711: a page from before, open still, had it taken for that account's again, over what they had chosen since.
  it('a word left by a page from before undoes no choice made since', async () => {
    let page = await signedIn('ada');
    failing = (ask) => (ask === 'PUT /profile' ? 503 : undefined);
    pick(page, 'damask');
    await settled();
    await page.account.enterCode('bob', '123456');
    await settled();
    storage.set('nertz.deckStyle', JSON.stringify({ of: 'ada', saved: false }));
    failing = null;
    page = await signedIn('ada');
    await settled();
    expect(profiles.ada!.deckStyle).toEqual(own('damask'));
    expect(storage.has('nertz.deckStyle')).toBe(false);
  });

  it('a deck style not saved yet, kept by a page from before, goes up to its account all the same, after someone else too', async () => {
    let page = await open();
    pick(page, 'damask');
    for (const k of [...storage.keys()]) if (k !== 'nertz.prefs') storage.delete(k);
    storage.set('nertz.deckStyle', JSON.stringify({ of: 'ada', saved: false }));
    page = await signedIn('bob');
    expect(profiles.bob!.deckStyle).toBeUndefined();
    await page.account.enterCode('ada', '123456');
    await settled();
    expect(profiles.ada!.deckStyle).toEqual(own('damask'));
    expect(storage.has('nertz.deckStyle')).toBe(false);
  });

  it('a deleted account is forgotten as the server says so, whether or not it can say more', async () => {
    const page = await signedIn('ada');
    failing = (ask) => (ask === 'GET /profile' ? 503 : undefined);
    expect(await page.account.deleteAccount()).toBe(true);
    await settled();
    expect([remembered(), page.account.displayed()]).toEqual([null, null]);
  });

  it('a deleted account leaves no word of itself, nor its cards dressed as it had them, for whoever is next', async () => {
    const page = await signedIn('ada');
    pick(page, 'damask');
    await settled();
    expect(storage.get('nertz.styleOf')).toBe('ada');
    expect(await page.account.deleteAccount()).toBe(true);
    await settled();
    expect([...storage].filter(([k, v]) => k.includes('ada') || v === 'ada')).toEqual([]);
    expect(styleOf(page)).toEqual(own('plain'));
    await page.account.enterCode('bob', '123456');
    await settled();
    expect(profiles.bob!.deckStyle).toBeUndefined();
  });

  it('goes with the account when that is deleted, and nobody else’s does', async () => {
    const page = await signedIn('ada');
    const round = (account: string) => ({ id: `r-${account}`, account, at: 0, round: { number: 1 } });
    storage.set('nertz.rounds', JSON.stringify([round('ada'), round('bob')]));
    for (const k of ['nertz.real.ada', 'nertz.real.bob']) storage.set(k, '{}');
    expect(await page.account.deleteAccount()).toBe(true);
    await settled();
    expect([...storage.keys()].filter((k) => k.startsWith('nertz.real'))).toEqual(['nertz.real.bob']);
    expect((JSON.parse(storage.get('nertz.rounds')!) as { account: string }[]).map((r) => r.account)).toEqual(['bob']);
    expect(remembered()).toBeNull();
  });
});

describe('signing out', () => {
  // SMI-711: with no room to write the debt down, they were signed in again once the page was loaded anew.
  it('offline, with no room left in the browser, is kept all the same: loaded again and back online, they are signed out', async () => {
    const page = await signedIn('ada');
    room = [...storage].reduce((n, [k, v]) => n + k.length + v.length, 0);
    failing = () => 503;
    void page.account.signOut();
    await settled();
    failing = null;
    const again = await open();
    await again.account.signIn();
    await settled();
    expect([cookie, remembered()]).toEqual([null, null]);
  });

  it('is not held up by the browser letting go of its notifications', async () => {
    const page = await signedIn('ada');
    worker = { getRegistration: () => new Promise(() => {}) };
    void page.account.signOut();
    await settled();
    expect(cookie).toBeNull();
    expect(remembered()).toBeNull();
  });

  it('ends the notifications of this browser, and the server is told', async () => {
    let sub: object | null = { endpoint: 'e1', toJSON: () => ({ endpoint: 'e1' }), unsubscribe: async () => ((sub = null), true) };
    worker = { getRegistration: async () => ({ pushManager: { getSubscription: async () => sub } }) };
    storage.set('nertz.pushOf', 'ada');
    const page = await signedIn('ada');
    expect(asked).toContain('PUT /profile/push ada'); // (told again, as the one signed in now)
    expect(sub).not.toBeNull();
    await page.account.signOut();
    await settled();
    expect(sub).toBeNull();
    expect(storage.has('nertz.pushOf')).toBe(false);
  });
});
