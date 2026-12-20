// Several windows of one browser, over the storage they share and a server of the test's own: who is signed in is known
// to every one of them (client/who.ts), and what each does is done to the account it shows or to none.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AS_HEADER, AUTH_PATH, PROFILE_PATH, PUSH_PATH } from '../shared/paths';
import { PLAIN_LOOK, type DeckStyle } from '../shared/protocol';
import { fakeDocument } from './testkit';

type Page = { account: typeof import('./account'); prefs: typeof import('./prefs') };
const own = (back: string): DeckStyle => ({ look: { ...PLAIN_LOOK, backs: { k: 'own', back } }, fourColour: false }) as DeckStyle;
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 30));

let storage: Map<string, string>;
/** What each window listens for of the browser, in the order they were opened; and the one whose script is being run just now. */
let windows: Map<string, ((e: object) => void)[]>[];
/** The server's: whose cookie the browser has, and everyone's profile. */
let cookie: string | null;
let profiles: Record<string, { name: string; deckStyle?: DeckStyle }>;
/** What it was asked, as `METHOD path`, with whose window asked (`-` for not said). */
let asked: string[];
/** While set, an answer waits for it before it is heard. */
let holding: ((ask: string) => Promise<void> | undefined) | null;
/** And while this is, what is asked waits for it on its way to the server. */
let delaying: ((ask: string) => Promise<void> | undefined) | null;
let worker: object | undefined;

const profile = (id: string) => ({ id, handle: id, picture: null, private: false, ...profiles[id] });
async function server(url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Response> {
  const method = init.method ?? 'GET';
  const as = init.headers?.[AS_HEADER];
  const ask = `${method} ${url}`;
  asked.push(`${ask} ${as ?? '-'}`);
  await delaying?.(ask);
  const answer = ((): Response => {
    if (url === `${AUTH_PATH}/sign-out`) return ((cookie = null), new Response('{}'));
    if (url === `${AUTH_PATH}/sign-in/email-otp`) return ((cookie = (JSON.parse(init.body!) as { email: string }).email), new Response('{}'));
    if (url === PUSH_PATH) return new Response(method === 'GET' ? JSON.stringify({ key: 'a2V5' }) : null, { status: method === 'GET' ? 200 : 204 });
    if (url !== PROFILE_PATH) return new Response('{}');
    if (!cookie || (as && as !== cookie)) return new Response(JSON.stringify({ ways: ['email'] }), { status: method === 'GET' && !as ? 200 : 401 });
    if (method === 'DELETE') return ((cookie = null), new Response(null, { status: 204 }));
    if (method === 'PUT') profiles[cookie] = { ...profiles[cookie]!, ...(JSON.parse(init.body!) as object) };
    return new Response(JSON.stringify(profile(cookie)));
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
  [storage, windows, cookie, asked, holding, delaying, worker] = [new Map(), [], null, [], null, null, undefined];
  profiles = { ada: { name: 'Ada' }, bob: { name: 'Bob' } };
  vi.stubGlobal('fetch', server);
  // (Every window is told of each change, the one that made it too, which a browser would not: to hear of its own again changes nothing.)
  const tell = (key: string): void => queueMicrotask(() => windows.forEach((w) => w.get('storage')?.forEach((l) => l({ key }))));
  const methods: Record<string, unknown> = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void (storage.get(k) !== v && (storage.set(k, v), tell(k))),
    removeItem: (k: string) => void (storage.delete(k) && tell(k)),
  };
  vi.stubGlobal('localStorage', new Proxy(methods, { ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: (_, k) => ({ value: storage.get(String(k)), enumerable: true, configurable: true }) }));
  vi.stubGlobal('location', { pathname: '/', search: '', origin: 'http://localhost' });
  vi.stubGlobal('document', fakeDocument({ querySelector: () => null, addEventListener: () => {} }));
  vi.stubGlobal('Notification', { permission: 'granted' });
  let held: Promise<unknown> = Promise.resolve();
  vi.stubGlobal('navigator', {
    userAgent: 'Test',
    platform: 'Test',
    maxTouchPoints: 0,
    locks: { request: (_: string, fn: () => Promise<void>) => (held = held.then(fn, fn)) },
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
