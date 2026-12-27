import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../server/db';
import { openRounds, type RoundRecord } from '../server/rounds';
import { AS_HEADER, PICTURE_PATH, PROFILE_PATH, SESSION_PATH } from '../shared/paths';
import { PLAIN_LOOK, type DeckStyle } from '../shared/protocol';
import { claimedBy, read, readPeople, readGame, readKnown, readPage, readReal, readSaid, readSitting, readStats, readUsage, repicture, signedIn, sitter, waysIn } from './account';
import { heard } from './who';

describe('who the server says is signed in', () => {
  it('is no signing in at all where the server keeps no accounts, or answers with no profile', () => {
    expect(read(404, null)).toBe('off');
    expect(read(200, null)).toBe('off');
    expect(read(200, {})).toBe('off');
  });

  it('is not known yet for no answer: none at all, the server gone wrong or restarting, too many asks', () => {
    expect(read(0, null)).toBe('unknown');
    expect(read(502, null)).toBe('unknown'); // the dev proxy, with the server not up yet; a deploy's restart
    expect(read(500, { id: 'u1', name: 'Ada' })).toBe('unknown');
    expect(read(429, null)).toBe('unknown');
  });

  it('is nobody signed in for only the ways in, with the ways it names; or for a 401, as a server from before says it', () => {
    expect(read(200, { ways: ['google', 'email', 'password'] })).toEqual({ ways: ['google', 'email', 'password'] });
    expect(read(200, { ways: ['email', 'carrier pigeon'] })).toEqual({ ways: ['email'] });
    expect(read(200, { ways: [] })).toBe('off'); // (no way in named: nothing to offer)
    expect(read(401, { ways: ['google', 'email'] })).toEqual({ ways: ['google', 'email'] });
    expect(read(401, { ways: ['email', 'carrier pigeon'] })).toEqual({ ways: ['email'] });
    expect(read(401, null)).toBe('off'); // (no way in named: nothing to offer)
  });

  it('tells who is signed in from the ways in', () => {
    const ada = { id: 'u1', name: 'Ada', picture: null, handle: '0123456789abcdef', private: false, beacon: 'off' as const, gap: 0 as const };
    expect(signedIn(ada)).toBe(ada);
    expect(waysIn(ada)).toBeNull();
    expect(signedIn({ ways: ['email'] })).toBeNull();
    expect(waysIn({ ways: ['email'] })).toEqual(['email']);
    expect(signedIn('off')).toBeNull();
    expect(waysIn('unknown')).toBeNull();
  });

  it('is whoever the profile is', () => {
    const handle = '0123456789abcdef';
    expect(read(200, { id: 'u1', name: 'Ada', handle, private: false, extra: 'x' })).toEqual({ id: 'u1', name: 'Ada', picture: null, handle, private: false, beacon: 'off', gap: 0 });
    expect(read(200, { id: 'u1', name: 'Ada', handle, private: true })).toMatchObject({ private: true });
    expect(read(200, { id: 'u1', name: 'Ada', handle, private: 'yes' })).toMatchObject({ private: false }); // (only a yes that is one)
    expect(read(200, { id: 'u1', name: 'Ada', picture: '/pictures/0123456789abcdef.webp', handle })).toMatchObject({ picture: '/pictures/0123456789abcdef.webp' });
    expect(read(200, { id: 'u1', name: 'Ada', picture: 'https://evil.example/me.webp', handle })).toMatchObject({ picture: null }); // (only ever one of ours)
    expect(read(200, { id: 'u1', name: 'Ada', handle })).toEqual({ id: 'u1', name: 'Ada', picture: null, handle, private: false, beacon: 'off', gap: 0 });
    expect(read(200, { id: 'u1', name: 'Ada', handle, password: true })).toMatchObject({ password: true });
    expect(read(200, { id: 'u1', name: 'Ada', handle, password: 'hunter2' })).not.toHaveProperty('password');
    expect(read(200, { id: 'u1', name: null, handle })).toEqual({ id: 'u1', name: null, picture: null, handle, private: false, beacon: 'off', gap: 0 });
    expect(read(200, { id: 'u1', name: 'Ada', image: null })).toBe('off'); // (no page: not a profile)
    expect(read(200, { id: 'u1', name: 'Ada', handle, admin: true })).toMatchObject({ admin: true });
    expect(read(200, { id: 'u1', name: 'Ada', handle, admin: 'yes' })).not.toHaveProperty('admin'); // (only a yes that is one)
    const deckStyle = { look: { ...PLAIN_LOOK, deck: 'pixel', bare: true, colour: 4 }, fourColour: true };
    expect(read(200, { id: 'u1', name: 'Ada', handle, deckStyle })).toMatchObject({ deckStyle });
    for (const bad of [null, 'damask', { ...deckStyle, look: { ...deckStyle.look, backs: { k: 'own', back: 'from a newer build' } } }]) expect(read(200, { id: 'u1', name: 'Ada', handle, deckStyle: bad })).not.toHaveProperty('deckStyle');
  });
});

describe('asking who is signed in, of a server that does not answer', () => {
  const ada = { id: 'u1', name: 'Ada', picture: null, handle: '0123456789abcdef', private: false };
  /** What `/profile` answers, in turn (the last again and again): a status, or no answer at all. */
  let answers: (number | 'down')[];
  /** When each `/profile` was asked, in ms of the fake clock. */
  let asked: number[];

  /** A page with nobody remembered, signed in with a code that is taken: who it ends up taking to be signed in (client/who.ts). */
  async function signIn(): Promise<{ who: () => string | null }> {
    vi.useFakeTimers();
    vi.resetModules();
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
    vi.stubGlobal('fetch', async (url: string) => {
      if (url !== PROFILE_PATH) return new Response('{}');
      asked.push(Date.now());
      const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (answer === 'down') throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify(answer === 200 ? ada : null), { status: answer });
    });
    const account = await import('./account');
    const browser = await import('./who');
    expect(await account.enterCode('ada@example.com', '123456')).toBe('in');
    return { who: () => browser.remembered()?.id ?? null };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a 502 is asked again a moment later, and then it is whoever signed in', async () => {
    answers = [502, 200];
    asked = [];
    const { who } = await signIn();
    expect(who()).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toHaveLength(2);
    expect(who()).toBe('u1');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(2); // (answered: asked no more)
  });

  it('is asked again later each time, then every 30s, one try at a time; a 404 is no accounts, and asked no more', async () => {
    answers = ['down', 503, 502, 'down', 'down', 404];
    asked = [];
    const { who } = await signIn();
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 5000 + 30_000 + 30_000);
    expect(asked.map((at, i) => at - asked[i - 1]!).slice(1)).toEqual([1000, 2000, 5000, 30_000, 30_000]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(asked).toHaveLength(6);
    expect(who()).toBeNull();
  });
});

describe('signed out here while offline, and back online', () => {
  const ada = { id: 'u1', name: 'Ada', picture: null, handle: '0123456789abcdef', private: false };
  /** What the sign-out is answered with, in turn (the last again and again): a status, or no answer at all. */
  let signOuts: (number | 'down')[];
  /** What `/profile` answers while the sign-out has not been taken: a status and who is signed in. */
  let profile: [number, object];
  let posted: number;

  /** Ada signed out offline (client/who.ts), then who is signed in is asked. */
  async function backOnline() {
    vi.useFakeTimers();
    vi.resetModules();
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
    vi.stubGlobal('location', { pathname: '/', search: '' });
    let taken = false;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === SESSION_PATH) {
        posted++;
        const answer = signOuts.length > 1 ? signOuts.shift()! : signOuts[0]!;
        if (answer === 'down') throw new TypeError('Failed to fetch');
        taken ||= answer === 204;
        return new Response(null, { status: answer });
      }
      if (url === PROFILE_PATH) return taken ? new Response(JSON.stringify({ ways: ['email'] })) : new Response(JSON.stringify(profile[1]), { status: profile[0] });
      return new Response(null, { status: 503 });
    });
    const account = await import('./account');
    const browser = await import('./who');
    browser.heard(ada);
    browser.forget();
    await account.signIn(); // (with no way to Google, who is signed in is asked)
    return { owes: () => browser.owing()?.id === 'u1', who: () => browser.remembered()?.id ?? null };
  }

  beforeEach(() => {
    posted = 0;
    profile = [200, ada];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('stays signed out while the server does not take the sign-out (an error, or no answer), and tries it again until it does', async () => {
    signOuts = [503, 'down', 204];
    const { owes, who } = await backOnline();
    expect(posted).toBe(1);
    expect(owes()).toBe(true);
    expect(who()).toBeNull(); // (not Ada again, though the server still says so)
    await vi.advanceTimersByTimeAsync(1000);
    expect(posted).toBe(2);
    expect(owes()).toBe(true);
    expect(who()).toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(posted).toBe(3);
    expect(owes()).toBe(false);
    expect(who()).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(posted).toBe(3); // (taken: tried no more)
  });

  it('is signed out at once where the server takes it', async () => {
    signOuts = [204];
    const { owes, who } = await backOnline();
    expect(posted).toBe(1);
    expect(owes()).toBe(false);
    expect(who()).toBeNull();
  });

  it('owes nothing once the server will not take it as theirs: someone else is signed in, or nobody', async () => {
    signOuts = [401];
    profile = [200, { ...ada, id: 'u2' }];
    let { owes, who } = await backOnline();
    expect(posted).toBe(1);
    expect(owes()).toBe(false);
    expect(who()).toBe('u2');
    profile = [401, { ways: ['email'] }];
    ({ owes, who } = await backOnline());
    expect(posted).toBe(2);
    expect(owes()).toBe(false);
    expect(who()).toBeNull();
  });

  it('still owes it while the server keeps no accounts (a 404): they may be back, with Ada signed in', async () => {
    signOuts = [404];
    profile = [404, {}];
    const { owes } = await backOnline();
    expect(posted).toBe(1);
    expect(owes()).toBe(true);
  });
});

describe('the record the server says is theirs', () => {
  const record = { rounds: 42, contested: 41, won: 17, nertz: 9, points: 261, bestPoints: 23, cards: 1010, nertzLeft: 210, ahead: 0.62, snipes: 31, sniped: 12, bots: [{ level: 'slow', contested: 3, won: 1, tied: 1, edge: -0.25 }] };
  const none = { rounds: 0, contested: 0, won: 0, nertz: 0, points: 0, bestPoints: null, cards: 0, nertzLeft: 0, ahead: null, snipes: 0, sniped: 0, bots: [] };

  it('is what it says, and nothing else it may have sent along', () => {
    expect(readStats(200, { ...record, extra: 'x' })).toEqual(record);
    expect(readStats(200, none)).toEqual(none);
    const { contested, bots, ...old } = record;
    expect(readStats(200, old)).toEqual({ ...old, contested: old.rounds, bots: [] });
    expect(readStats(200, { ...record, bots: [{ ...bots[0], level: 'insane' }] })).toBeNull();
    expect(readStats(200, { ...record, bots: [{ ...bots[0], edge: 2 }] })).toBeNull();
    expect(readStats(200, { ...record, bots: [null] })).toBeNull();
    expect(readStats(200, { ...record, won: contested + 1 })).toBeNull();
    expect(readStats(200, { ...record, contested: 43 })).toBeNull();
    expect(readStats(200, { ...record, won: -1 })).toBeNull();
  });

  it('is none for nobody signed in, nothing kept, or an answer that is not a record', () => {
    expect(readStats(401, null)).toBeNull();
    expect(readStats(404, null)).toBeNull();
    expect(readStats(200, null)).toBeNull();
    expect(readStats(200, { ...record, points: '261' })).toBeNull();
    expect(readStats(200, { ...record, bestPoints: undefined })).toBeNull();
    expect(readStats(200, { ...record, cards: 10.5 })).toBeNull();
    expect(readStats(200, { ...record, ahead: 1.2 })).toBeNull();
    expect(readStats(200, { ...record, place: 1.8, ahead: undefined })).toBeNull(); // (the record as it was)
  });
});

describe("someone's page, as the server says it", () => {
  const stats = { rounds: 3, contested: 3, won: 2, nertz: 0, points: 12, bestPoints: 9, cards: 30, nertzLeft: 6, ahead: 0.5, snipes: 1, sniped: 2, bots: [] };
  const versus = { contested: 2, won: 1, tied: 1, alone: { contested: 1, won: 1, tied: 0 }, edge: 0.5, points: 10, theirs: 4, snipes: 0, sniped: 0 };

  it('is their name, their record and yours against them; on your own, nobody to be against', () => {
    const picture = '/pictures/0123456789abcdef.webp';
    const old = { rounds: 2, ahead: 1, behind: 0, edge: 0.5, points: 10, theirs: 4, snipes: 0, sniped: 0 };
    expect(readPage(200, { name: 'Bob', picture, stats, versus: old })).toEqual({ name: 'Bob', picture, stats, versus: { ...versus, alone: { contested: 0, won: 0, tied: 0 } } });
    expect(readPage(200, { name: 'Bob', picture, stats, versus, extra: 'x' })).toEqual({ name: 'Bob', picture, stats, versus });
    expect(readPage(200, { name: 'Ada', picture: null, stats, versus: null })).toEqual({ name: 'Ada', picture: null, stats, versus: null });
    expect(readPage(200, { name: null, stats, versus })).toEqual({ name: null, picture: null, stats, versus });
    expect(readPage(200, { name: 'Bob', picture: 'https://evil.example/me.webp', stats, versus })).toMatchObject({ picture: null }); // (only ever one of ours)
  });

  it('is nobody to show it to for a 401, and no page for anything else that is not one', () => {
    expect(readPage(401, null)).toBe('nobody');
    expect(readPage(404, null)).toBe('none');
    expect(readPage(200, null)).toBe('none');
    expect(readPage(200, { name: 'Bob', stats: { ...stats, won: '1' }, versus })).toBe('none');
    expect(readPage(200, { name: 'Bob', stats, versus: { ...versus, won: 0.5 } })).toBe('none');
    expect(readPage(200, { name: 'Bob', stats, versus: { ...versus, alone: { contested: 1, won: 2, tied: 0 } } })).toBe('none');
    expect(readPage(200, { name: 'Bob', stats })).toBe('none');
    expect(readPage(200, { name: 7, stats, versus })).toBe('none');
  });

  it('could not be had for no answer at all, or the server failing: worth asking again, and not "no page"', () => {
    expect(readPage(0, null)).toBe('failed');
    expect(readPage(500, null)).toBe('failed');
    expect(readPage(502, { name: 'Bob', stats, versus })).toBe('failed');
    expect(readPage(503, null)).toBe('failed');
    expect(readPage(429, null)).toBe('none');
  });
});

describe('a signing in that has ended (signed out in another window, or the cookie run out)', () => {
  const you = { id: 'u1', name: 'Ada', handle: 'ada', picture: null, private: false };
  /** What was asked of the server, as `METHOD path`; and whether the cookie is still good there (else everything is a 401). */
  let asked: string[];
  let good: boolean;
  beforeEach(() => {
    asked = [];
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
      const method = init?.method ?? 'GET';
      asked.push(`${method} ${url}`);
      return new Response(JSON.stringify(good ? you : { ways: ['email'] }), { status: good ? 200 : 401 });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Until what was answered last has been read, and what it says taken in. */
  const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 20));

  /** This window, signed in as Ada (by a code taken), and then signed out of elsewhere, with nothing asked since. */
  async function signedInHere(): Promise<typeof import('./account')> {
    vi.resetModules();
    const account = await import('./account');
    good = true;
    expect(await account.enterCode('ada', '123456')).toBe('in');
    await settled();
    good = false;
    asked.length = 0;
    return account;
  }

  it('saves Send to in tap order so a delayed All followers cannot overwrite Off', async () => {
    const account = await signedInHere();
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let saved = 'off';
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const { beacon } = JSON.parse(String(init.body));
      asked.push(beacon);
      if (beacon === 'followers') await held;
      saved = beacon;
      return new Response(JSON.stringify({ ...you, beacon }));
    });
    const first = account.setBeacon('followers');
    await vi.waitFor(() => expect(asked).toEqual(['followers']));
    const last = account.setBeacon('off');
    await settled();
    const beforeRelease = [...asked];
    release();
    expect(await Promise.all([first, last])).toEqual([true, true]);
    expect(beforeRelease).toEqual(['followers']);
    expect(asked).toEqual(['followers', 'off']);
    expect(saved).toBe('off');
  });

  it('drops a queued Send to change if someone else signed in while it waited', async () => {
    const account = await signedInHere();
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url === PROFILE_PATH && init.method === 'PUT') {
        asked.push(JSON.parse(String(init.body)).beacon);
        await held;
        return new Response(JSON.stringify({ ...you, beacon: 'off', gap: 0 }));
      }
      return new Response(JSON.stringify({ ...you, id: 'u2', handle: 'bob' }));
    });
    const first = account.setBeacon('off');
    await vi.waitFor(() => expect(asked).toEqual(['off']));
    const queued = account.setBeacon('followers');
    await account.enterCode('bob', '654321');
    release();
    expect(await Promise.all([first, queued])).toEqual([true, false]);
    expect(asked).toEqual(['off']);
  });

  it('queues individual and bulk bells behind a new follow in tap order', async () => {
    const account = await signedInHere();
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push(`${init.method} ${url} ${init.body ?? ''}`.trim());
      return new Response('[]');
    });
    expect(await Promise.all([account.follow('bob', true), account.setBell(null, false), account.setBell('bob', true)])).toEqual([true, true, true]);
    expect(asked).toEqual(['PUT /profile/people/bob', 'PUT /profile/people/all/bells {"bell":false}', 'PUT /profile/people/bob/bell {"bell":true}']);
  });

  it('waits for one follow to be taken before asking for the next, even for someone else', async () => {
    const account = await signedInHere();
    let done!: () => void;
    const first = new Promise<void>((resolve) => (done = resolve));
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      if (asked.length === 1) await first;
      return new Response('[]');
    });
    const both = Promise.all([account.follow('bob', true), account.follow('jen', true)]);
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0));
    expect(asked).toEqual(['/profile/people/bob']);
    done();
    expect(await both).toEqual([true, true]);
    expect(asked).toEqual(['/profile/people/bob', '/profile/people/jen']);
  });

  it('asks what came of a change whose answer was cut short', async () => {
    const account = await signedInHere();
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent.push(`${init.method} ${url}`);
      return new Response(init.method === 'DELETE' ? '[{"name":"Bo' : '[]');
    });
    expect(await account.follow('bob', false)).toBe(false);
    await vi.waitFor(() => expect(sent).toEqual(['DELETE /profile/people/bob', 'GET /profile/people']));
  });

  it('gives up on an unanswered change so the next follow can go, and asks what came of it', async () => {
    const account = await signedInHere();
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        sent.push(`${init.method} ${url}`);
        if (init.method === 'DELETE') await new Promise((_, fail) => init.signal!.addEventListener('abort', () => fail(new Error('aborted'))));
        return new Response('[]');
      });
      const answered = vi.fn();
      void Promise.all([account.follow('bob', false), account.follow('jen', true)]).then(answered);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(answered).toHaveBeenCalledWith([false, true]);
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual(['DELETE /profile/people/bob', 'PUT /profile/people/jen', 'GET /profile/people']); // (and then what came of it)
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks who is signed in again when a follow comes back 401, and learns it is nobody', async () => {
    const account = await signedInHere();
    expect(await account.follow('jen', true)).toBe(false);
    await vi.waitFor(() => expect(asked).toEqual(['PUT /profile/people/jen', 'GET /profile']));
    await settled();
    expect(await account.follow('jen', true)).toBe(false); // (nobody signed in now: not even asked)
    expect(asked).toEqual(['PUT /profile/people/jen', 'GET /profile']);
  });

  it('asks again when a change to the profile comes back 401, but not when nobody is signed in to begin with', async () => {
    const account = await signedInHere();
    expect(await account.setPrivate(true)).toBe(false);
    await vi.waitFor(() => expect(asked).toEqual(['PUT /profile', 'GET /profile']));
    await settled();
    asked.length = 0;
    expect(await account.setPrivate(true)).toBe(false);
    await settled();
    expect(asked).toEqual([]); // (there is nobody to change it for)
  });
});

describe('your deck style, kept with your account', () => {
  const own = (back: string): DeckStyle => ({ look: { ...PLAIN_LOOK, backs: { k: 'own', back } }, fourColour: false }) as DeckStyle;
  /** What the server has: who is signed in (null: nobody), and their deck style. */
  let who: string | null;
  let kept: DeckStyle | undefined;
  /** The deck styles sent up to it, in order; whether it can be reached; and, while `held`, what lets each answer through. */
  let sent: DeckStyle[];
  let up: boolean;
  let held: (() => void)[] | null;
  let storage: Map<string, string>;

  beforeEach(() => {
    [who, kept, sent, up, held, storage] = ['u1', undefined, [], true, null, new Map()];
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
      if (url !== PROFILE_PATH) return new Response('{}');
      const said = init?.method === 'PUT' ? { ...(JSON.parse(init.body!) as { deckStyle: DeckStyle }), id: init.headers?.[AS_HEADER] } : null;
      if (said) sent.push(said.deckStyle);
      const answer = ((): Response => {
        if (!up) return new Response(null, { status: 503 });
        if (!who || (said && said.id !== who)) return new Response(JSON.stringify({ ways: ['email'] }), { status: said ? 401 : 200 });
        if (said) kept = said.deckStyle;
        return new Response(JSON.stringify({ id: who, name: 'Ada', handle: 'ada', picture: null, private: false, deckStyle: kept }));
      })();
      if (held) await new Promise<void>((go) => held!.push(go));
      return answer;
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 20));
  /** The page loaded (what the browser keeps is kept): `hear` asks the server who is signed in, and hears. */
  async function load() {
    vi.resetModules();
    const prefs = await import('./prefs');
    const account = await import('./account');
    return { pick: (back: string) => prefs.setPrefs({ back, random: null } as Parameters<typeof prefs.setPrefs>[0]), left: (nertzLeft: boolean) => prefs.setPrefs({ nertzLeft }), isLeft: () => prefs.getPrefs().nertzLeft, has: () => prefs.deckStyleOf(prefs.getPrefs()), hear: async () => (await account.enterCode('ada@example.com', '123456'), await settled()) };
  }

  it('is the account\'s wherever you sign in, over the browser\'s, and is not sent back', async () => {
    kept = { look: { deck: 'pixel', night: true, backs: { k: 'own', back: 'damask' }, bare: true, colour: 4 }, fourColour: true };
    const page = await load();
    who = null;
    await page.hear();
    page.pick('hilbert'); // (a guest's is the browser's alone)
    expect(page.has()).toEqual(own('hilbert'));
    who = 'u1';
    await page.hear();
    expect(page.has()).toEqual(kept);
    expect(sent).toEqual([]);
  });

  it('goes up from the browser to an account that has none, but not if none was ever chosen; signing out leaves it', async () => {
    let page = await load();
    await page.hear();
    expect(page.has()).toEqual(own('plain'));
    expect(sent).toEqual([]);
    who = null;
    await page.hear();
    page.pick('damask');
    who = 'u1';
    page = await load();
    await page.hear();
    expect(sent).toEqual([own('damask')]);
    expect(kept).toEqual(own('damask'));
    who = null;
    await page.hear();
    expect(page.has()).toEqual(own('damask'));
  });

  it('is saved as you change it, one save at a time, the last chosen last', async () => {
    const page = await load();
    await page.hear();
    held = [];
    for (const back of ['damask', 'hilbert', 'plain', 'hilbert', 'damask', 'plain']) page.pick(back);
    await settled();
    expect(sent).toEqual([own('damask')]); // (the rest wait for it)
    held.shift()!();
    await settled();
    expect(sent).toEqual([own('damask'), own('plain')]);
    expect(page.has()).toEqual(own('plain')); // (the answer to the first does not undo what was chosen since)
    held.shift()!();
    await settled();
    expect(sent).toHaveLength(2);
    expect(kept).toEqual(own('plain'));
  });

  it('has your nertz pile on the left with it: up as you tick it, down on another browser, and off again over one that has it on', async () => {
    const left = { ...own('plain'), look: { ...PLAIN_LOOK, nertzLeft: true } };
    let page = await load();
    await page.hear();
    page.left(true);
    await settled();
    expect(sent).toEqual([left]);
    expect(kept).toEqual(left);
    // Another browser, with nothing of its own: it comes down, and is not sent back.
    storage.clear();
    page = await load();
    expect(page.isLeft()).toBe(false);
    await page.hear();
    expect(page.isLeft()).toBe(true);
    expect(sent).toHaveLength(1);
    // Unticked elsewhere, the account's look has no word of it: that is off, over this browser's on.
    kept = own('plain');
    await page.hear();
    expect(page.isLeft()).toBe(false);
    expect(sent).toHaveLength(1);
    // Unticked here, that goes up too.
    page.left(true);
    await settled();
    page.left(false);
    await settled();
    expect(kept).toEqual(own('plain'));
  });

  it('ticked by a guest, Nertz on left goes up to an account that has no style, and gives way to the one an account has', async () => {
    who = null;
    let page = await load();
    await page.hear();
    page.left(true);
    expect(sent).toEqual([]);
    who = 'u1';
    await page.hear();
    expect(kept?.look.nertzLeft).toBe(true);
    [who, kept, sent] = [null, own('damask'), []];
    storage.clear();
    page = await load();
    await page.hear();
    page.left(true);
    who = 'u1';
    await page.hear();
    expect(page.isLeft()).toBe(false);
    expect(sent).toEqual([]);
  });

  it('chosen before the server has said who is signed in is not undone by the account\'s: it goes up', async () => {
    kept = own('hilbert');
    const page = await load();
    page.pick('damask');
    await page.hear();
    expect(page.has()).toEqual(own('damask'));
    expect(kept).toEqual(own('damask'));
  });

  it('chosen while the server cannot be reached stays, and goes up the next time it says you are signed in, after a reload too', async () => {
    kept = own('hilbert');
    let page = await load();
    await page.hear();
    up = false;
    page.pick('damask');
    await settled();
    expect(page.has()).toEqual(own('damask'));
    up = true;
    page = await load();
    await page.hear();
    expect(page.has()).toEqual(own('damask'));
    expect(kept).toEqual(own('damask'));
    // And once up, another device's choice is taken as ever.
    kept = own('plain');
    await page.hear();
    expect(page.has()).toEqual(own('plain'));
  });

  it('not yet saved is never given to someone else who signs in here', async () => {
    const page = await load();
    await page.hear();
    up = false;
    page.pick('damask');
    await settled();
    [up, who, kept] = [true, 'u2', own('hilbert')];
    sent.length = 0;
    await page.hear();
    expect(page.has()).toEqual(own('hilbert'));
    expect(sent).toEqual([]);
  });

  it('not yet saved is not given to someone else who has none either, and waits for whose it is through a signing out', async () => {
    const page = await load();
    await page.hear();
    up = false;
    page.pick('damask');
    await settled();
    sent.length = 0;
    for (const next of [null, 'u2', 'u2']) {
      [up, who] = [true, next];
      await page.hear();
    }
    expect(sent).toEqual([]);
    who = 'u1';
    await page.hear();
    expect(kept).toEqual(own('damask'));
  });

  it('changed again while it is being saved is not saved to someone else who has signed in by then: it waits for whose it is', async () => {
    const page = await load();
    await page.hear();
    const late: (() => void)[] = (held = []);
    page.pick('damask');
    page.pick('hilbert');
    await settled();
    [held, who, kept] = [null, 'u2', undefined];
    await page.hear();
    late[0]!();
    await settled();
    expect(sent).toEqual([own('damask')]);
    expect(kept).toBeUndefined();
    [who, kept] = ['u1', own('damask')];
    await page.hear();
    expect(kept).toEqual(own('hilbert'));
  });

  it('is not saved to someone else who has signed in since in another window: this one learns who it is', async () => {
    const page = await load();
    await page.hear();
    [who, kept] = ['u2', own('hilbert')];
    page.pick('damask');
    await settled();
    expect(kept).toEqual(own('hilbert'));
    expect(page.has()).toEqual(own('hilbert'));
  });

  it('goes up by itself a while after a save that got no answer', async () => {
    const page = await load();
    await page.hear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    up = false;
    page.pick('damask');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    up = true;
    await vi.waitFor(() => (vi.advanceTimersByTime(10_000), expect(kept).toEqual(own('damask'))));
  });

  it('saved with the answer late: it signs nobody in again who has signed out since', async () => {
    const page = await load();
    await page.hear();
    expect(storage.has('nertz.account')).toBe(true);
    const late: (() => void)[] = (held = []);
    page.pick('damask');
    await settled();
    [held, who] = [null, null];
    await page.hear();
    late[0]!();
    await settled();
    expect(storage.has('nertz.account')).toBe(false);
  });

  it('is not undone by an answer from before it was saved', async () => {
    kept = own('hilbert');
    const page = await load();
    await page.hear();
    const late: (() => void)[] = (held = []);
    const hearing = page.hear();
    await settled();
    held = null;
    page.pick('damask');
    await settled();
    late[0]!();
    await hearing;
    expect(page.has()).toEqual(own('damask'));
    expect(kept).toEqual(own('damask'));
  });
});

describe('who you follow and who follows you, as the server says it', () => {
  const versus = { rounds: 3, ahead: 2, behind: 1, edge: -0.25, points: 40, theirs: 31, snipes: 0, sniped: 0 };
  it('reads both bell states and ignores malformed choices', () => {
    const bob = { name: 'Bob', handle: 'bob', picture: null, table: null, following: true, follower: false };
    for (const bell of [true, false]) expect(readPeople(200, [{ ...bob, bell }])).toEqual([{ ...bob, bell }]);
    expect(readPeople(200, [{ ...bob, bell: 'yes' }, bob])).toEqual([bob, bob]);
    expect(read(200, { id: 'a', handle: 'ada', bells: true })).toMatchObject({ bells: true });
  });

  it('are each a name, and where their page is and their picture, but for a private page', () => {
    expect(
      readPeople(200, [
        { name: 'Bob', handle: 'bob', picture: '/pictures/0123456789abcdef.webp', versus, table: 'HQLC', following: true, follower: true, extra: 'x' },
        { name: 'Cy', handle: null, picture: null, versus: null, following: false, follower: true },
        { name: null, handle: 'k3f9x2', picture: 'https://elsewhere.example/x.png', versus: null, table: '../x', following: true, follower: false },
      ]),
    ).toEqual([
      { name: 'Bob', handle: 'bob', picture: '/pictures/0123456789abcdef.webp', table: 'HQLC', following: true, follower: true },
      { name: 'Cy', handle: null, picture: null, table: null, following: false, follower: true },
      { name: null, handle: 'k3f9x2', picture: null, table: null, following: true, follower: false }, // (a picture not ours, or a table that is no code, is none)
    ]);
    expect(readPeople(200, [])).toEqual([]);
    const hidden = { name: 'Bob', handle: null, picture: null, table: null, following: true, follower: false };
    const unfollow = 'a'.repeat(64);
    expect(readPeople(200, [{ ...hidden, unfollow }])).toEqual([{ ...hidden, unfollow }]);
    expect(readPeople(200, [{ ...hidden, unfollow: '../bob' }])).toEqual([hidden]);
  });

  it('are none to show for nobody signed in, or an answer that is not a list of them', () => {
    expect(readPeople(401, { ways: ['google'] })).toBeNull();
    expect(readPeople(200, null)).toBeNull();
    const way = { following: true, follower: false };
    expect(readPeople(200, [{ name: 'Bob', handle: '../stats', picture: null, ...way }])).toBeNull(); // (only ever a handle)
    expect(readPeople(200, [{ name: 7, handle: 'bob', picture: null, ...way }])).toBeNull();
    expect(readPeople(200, [{ name: 'Bob', ...way }])).toBeNull();
    expect(readPeople(200, [{ name: 'Bob', handle: 'bob', picture: null }])).toBeNull(); // (which way, always said)
  });
});

describe('your real games, as the server says them', () => {
  const players = [{ name: 'Ada', you: true, handle: 'ada' }, { name: 'Dee', you: false, handle: null }];
  const line = { id: 'ab12', at: 5, finished: false, players, total: 4 };
  const columns = [{ id: 'c1', who: 'w1', ...players[0]! }, { id: 'c2', who: null, ...players[1]! }];
  const game = { id: 'ab12', at: 5, yours: { draft: 'd1', rev: 'r1' }, finished: false, players: columns, rounds: [[3, null], [1, 2]] };
  it('are each a line: who was in it, and what you came to, if you were', () => {
    expect(readReal(200, [line, { ...line, total: null, finished: true }])).toEqual([line, { ...line, total: null, finished: true }]);
    expect(readReal(401, null)).toBeNull();
  });

  it('are none for anything that is not one: a handle that is not one, no word of finished or of what you came to', () => {
    expect(readReal(200, [{ ...line, players: [{ name: 'Ada', you: true, handle: '../stats' }, players[1]] }])).toBeNull();
    expect(readReal(200, [{ ...line, finished: undefined }])).toBeNull();
    expect(readReal(200, [game])).toBeNull();
  });

  it('one is its sheet, yours to edit by its draft and revision; none, for a round the wrong width, or no word of whose', () => {
    expect(readGame(game)).toEqual(game);
    expect(readGame({ ...game, yours: null })).toEqual({ ...game, yours: null });
    for (const not of [null, { ...game, rounds: [[1]] }, { ...game, players }, { ...game, yours: undefined }, { ...game, yours: { draft: 'd1' } }]) expect(readGame(not)).toBeNull();
  });

  it('what came of one sent: kept, or another is; who it is not kept with, or no room; a no; and no answer, for the server gone wrong or an answer that does not read', () => {
    expect(readSaid(200, { game })).toEqual({ game });
    expect(readSaid(200, { game: null })).toBeNull();
    expect(readSaid(409, { game })).toEqual({ stale: game });
    expect(readSaid(409, { game: null })).toEqual({ stale: null });
    expect(readSaid(400, { off: { c1: 'Bob', c2: '—' } })).toEqual({ off: { c1: 'Bob', c2: '—' } });
    expect(readSaid(400, { off: { c1: 7 } })).toBe('no');
    expect(readSaid(400, { full: true })).toBe('full');
    for (const status of [400, 403, 413]) expect(readSaid(status, null)).toBe('no');
    for (const status of [0, 401, 429, 502]) expect(readSaid(status, null)).toBeNull();
    expect(readSaid(200, null)).toBeNull();
  });
});

describe('who you can put in a real game, as the server says them', () => {
  it('are each a word for them, and what they go by: none without it, or for nobody signed in', () => {
    const ada = { who: 'w1', name: 'Ada', handle: 'ada', you: true };
    expect(readKnown(200, [ada])).toEqual([ada]);
    expect(readKnown(200, [{ ...ada, who: undefined }])).toBeNull();
    expect(readKnown(200, [{ ...ada, handle: null }])).toBeNull();
    expect(readKnown(401, null)).toBeNull();
  });
});

describe('how much the game is played, as the server says it', () => {
  const none = { games: 0, rounds: 0, players: 0, guests: 0, bots: 0 };
  const day = { day: '2026-11-22', games: 1, rounds: 2, players: 2, guests: 1, bots: 1 };
  const game = { game: 'g1', at: 1_795_000_000_000, code: 'TEST', rounds: 2, ms: 120_000, players: [{ name: 'Ada', as: 'account' }, { name: 'Guest', as: 'guest' }, { name: 'Bot Bix', as: 'bot' }] };
  const usage = { days: [day], earlier: true, games: [game] };

  it('is its days, its sittings and whether there were any before; all told too, when that was asked for', () => {
    expect(readUsage(200, usage)).toEqual(usage);
    expect(readUsage(200, { ...usage, total: none, extra: 'x' })).toEqual({ ...usage, total: none });
    expect(readUsage(200, { days: [{ ...day, extra: 1 }], earlier: false, games: [] })).toEqual({ days: [day], earlier: false, games: [] });
  });

  it('is none to show for anyone but an admin, or an answer that is not that', () => {
    expect(readUsage(401, null)).toBeNull();
    expect(readUsage(404, null)).toBeNull();
    expect(readUsage(0, null)).toBeNull(); // (no answer at all)
    expect(readUsage(200, null)).toBeNull();
    expect(readUsage(200, {})).toBeNull();
    expect(readUsage(200, { ...usage, days: 'many' })).toBeNull();
    expect(readUsage(200, { ...usage, days: [{ ...day, day: 22 }] })).toBeNull();
    expect(readUsage(200, { ...usage, days: [{ ...day, games: '1' }] })).toBeNull();
    expect(readUsage(200, { ...usage, earlier: 1 })).toBeNull();
    expect(readUsage(200, { ...usage, games: [{ ...game, at: 'then' }] })).toBeNull();
    expect(readUsage(200, { ...usage, games: [{ ...game, players: [{ name: 'Ada', as: 'admin' }] }] })).toBeNull();
    expect(readUsage(200, { ...usage, games: [null] })).toBeNull();
    expect(readUsage(200, { ...usage, total: { ...none, bots: null } })).toBeNull();
  });
});

describe("a sitting's score sheet, as the server says it", () => {
  const line = { seat: 0, id: 1, name: 'Ada', played: 5, nertzLeft: 0, delta: 5, total: 5, rounds: 1, calls: 1 };
  const round = { round: 1, ms: 60_000, end: { by: 'nertz', seat: 0, out: [0] }, scores: [line, { ...line, seat: 1, id: 2, name: 'Bot Bix', played: 0, nertzLeft: 2, delta: -4, total: -4, calls: 0 }] };

  it('is its rounds, each with how it ended, its lines and its snipes if there were any', () => {
    expect(readSitting(200, [round])).toEqual([round]);
    expect(readSitting(200, [{ ...round, end: { by: 'jam' } }, { ...round, round: 2, end: { by: 'vote', voters: 1 }, snipes: [{ by: 0, of: 1, n: 2 }] }])).toEqual([
      { ...round, end: { by: 'jam' } },
      { ...round, round: 2, end: { by: 'vote', voters: 1 }, snipes: [{ by: 0, of: 1, n: 2 }] },
    ]);
    expect(readSitting(200, [{ ...round, at: 1_700_000_000_000 }])).toEqual([{ ...round, at: 1_700_000_000_000 }]); // (when it ended, if said)
    expect(readSitting(200, [{ ...round, at: 'then' }])).toBeNull();
    expect(readSitting(200, [{ ...round, extra: 'x', scores: [{ ...line, account: 'u1' }] }])).toEqual([{ ...round, scores: [line] }]);
  });

  it('is none to show for no such sitting, or an answer that is not rounds', () => {
    expect(readSitting(404, null)).toBeNull();
    expect(readSitting(0, null)).toBeNull(); // (no answer at all)
    expect(readSitting(200, [])).toBeNull();
    expect(readSitting(200, { rounds: [round] })).toBeNull();
    expect(readSitting(200, [{}])).toBeNull();
    expect(readSitting(200, [{ ...round, ms: '60000' }])).toBeNull();
    expect(readSitting(200, [{ ...round, end: { by: 'nertz', seat: 0 } }])).toBeNull();
    expect(readSitting(200, [{ ...round, end: { by: 'vote' } }])).toBeNull();
    expect(readSitting(200, [{ ...round, end: { by: 'luck' } }])).toBeNull();
    expect(readSitting(200, [{ ...round, scores: [{ ...line, total: null }] }])).toBeNull();
    expect(readSitting(200, [{ ...round, scores: [{ ...line, name: undefined }] }])).toBeNull();
    expect(readSitting(200, [{ ...round, snipes: [{ by: 0, of: 1 }] }])).toBeNull();
    expect(readSitting(200, [round, null])).toBeNull();
  });
});

describe('what the server really answers (server/rounds.ts), as it comes over the wire', () => {
  const hand = (seat: number, account: string | null, delta: number, bot: 'slow' | null = null): RoundRecord['hands'][number] => ({ seat, player: seat + 1, name: account ?? (bot ? 'Bot' : 'Guest'), account, bot, out: null, played: Math.max(delta, 0), nertzLeft: Math.max(-delta, 0) / 2, delta });
  const wire = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

  it('reads whole: how much the game is played, with and without the figures all told, and a score sheet however its rounds ended', () => {
    const db = openDb(':memory:');
    try {
      const rounds = openRounds(db);
      const now = Date.parse('2026-11-22T15:00:00Z');
      rounds.keep({ game: 'g1', code: 'TEST', number: 1, end: { by: 'nertz', seat: 0, out: [0, 2] }, ms: 60_000, hands: [hand(0, 'ada', 5), hand(1, null, -4), hand(2, null, 1, 'slow')], snipes: [{ by: 0, of: 1, card: 'H3' }], reshuffles: 0 }, now - 3000);
      rounds.keep({ game: 'g1', code: 'TEST', number: 2, end: { by: 'jam' }, ms: 61_500, hands: [hand(0, 'ada', 3), hand(2, null, 2, 'slow')], snipes: [], reshuffles: 0 }, now - 2000);
      rounds.keep({ game: 'g1', code: 'TEST', number: 3, end: { by: 'vote', voters: 2 }, ms: 62_000, hands: [hand(0, 'ada', -2), hand(2, null, 6, 'slow')], snipes: [], reshuffles: 0 }, now - 1000);
      rounds.forget('ada'); // (an account gone leaves its hands with no name)
      rounds.keep({ game: 'g2', code: 'NEXT', number: 1, end: { by: 'jam' }, ms: 1000, hands: [hand(0, 'bob', 1)], snipes: [], reshuffles: 0 }, now);

      const usage = rounds.usage('UTC', 'all', now);
      expect(usage.games).toHaveLength(2);
      expect(readUsage(200, wire(usage))).toEqual(usage);
      const all = { ...usage, total: rounds.total('all') };
      expect(readUsage(200, wire(all))).toEqual(all);
      expect(readUsage(200, wire(rounds.usage('UTC', 'humans', now, 3)))).toMatchObject({ games: [], earlier: false });

      const sheet = rounds.sitting('g1');
      expect(sheet.map((r) => r.end.by)).toEqual(['nertz', 'jam', 'vote']);
      expect(readSitting(200, wire(sheet))).toEqual(sheet);
    } finally {
      db.close();
    }
  });
});

describe('who sits down, on the first page', () => {
  const ways = { ways: ['google', 'email'] } as const;
  const named = { id: 'u', name: 'Ada', picture: null, handle: '0123456789abcdef', private: false, beacon: 'off' as const, gap: 0 as const };
  it('signed in with a name: you; signed in without one: a name to write', () => {
    expect(sitter(named, false)).toBe('you');
    expect(sitter({ ...named, name: null }, false)).toBe('name');
  });
  it('signed out where there are accounts: a guest, whether or not they have sat down before', () => {
    expect(sitter({ ways: [...ways.ways] }, false)).toBe('guest');
    expect(sitter({ ways: [...ways.ways] }, true)).toBe('guest');
  });
  it('no accounts kept: only a name to write; not known yet: a guest from before is one still, anyone else waits', () => {
    expect(sitter('off', false)).toBe('name');
    expect(sitter('off', true)).toBe('name');
    expect(sitter('unknown', true)).toBe('guest');
    expect(sitter('unknown', false)).toBe('wait');
  });
});

describe('what came of claiming a handle', () => {
  it('is yours on a yes, taken on a 409, and failed on anything else: no answer, a bad one, the server gone wrong', () => {
    expect(claimedBy(true)).toBe('yours');
    expect(claimedBy(409)).toBe('taken');
    for (const no of [0, 400, 401, 403, 500, 502]) expect(claimedBy(no)).toBe('failed');
  });
});

describe('a picture put up', () => {
  /** What was asked of the server. */
  const sent = vi.fn();
  beforeEach(() => (sent.mockReset(), vi.stubGlobal('fetch', sent), heard({ id: 'u1', name: 'Ada', picture: null })));
  afterEach(() => vi.unstubAllGlobals());

  it('is unread, and nothing sent, for a file that cannot be read as a picture', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new DOMException('cannot decode', 'InvalidStateError')));
    expect(await repicture(new Blob(['not a picture'], { type: 'image/png' }), { x: 0, y: 0, side: 1 })).toBe('unread');
    expect(sent).not.toHaveBeenCalled();
  });

  it('is sent whole, shrunk, with the square to show of it', async () => {
    const small = new Blob(['small'], { type: 'image/jpeg' });
    const bitmap = { width: 4000, height: 3000, close: () => {} };
    const drawImage = vi.fn();
    const canvas = { width: 0, height: 0, getContext: () => ({ fillRect: () => {}, drawImage }), toBlob: (done: (b: Blob) => void) => done(small) };
    vi.stubGlobal('createImageBitmap', async () => bitmap);
    vi.stubGlobal('document', { createElement: () => canvas });
    sent.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'u1', name: 'Ada', handle: 'ada' })));
    expect(await repicture(new Blob(['a photo']), { x: 0.25, y: 0, side: 0.5 })).toBe(true);
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1024, 768);
    expect(sent.mock.calls).toEqual([[`${PICTURE_PATH}?crop=0.25,0,0.5`, expect.objectContaining({ method: 'PUT', body: small })]]);
    sent.mockResolvedValueOnce(new Response('null', { status: 429 }));
    expect(await repicture(new Blob(['a photo']), { x: 0, y: 0, side: 1 })).toBe('busy'); // (to be sent again, as it is cut)
  });

  it('is only the square asked for, and no picture, when it is the one you have cut again', async () => {
    sent.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'u1', name: 'Ada', handle: 'ada' })));
    expect(await repicture('/pictures/0123456789abcdef.webp', { x: 0, y: 0.1, side: 0.6 })).toBe(true);
    expect(sent.mock.calls).toEqual([[`${PICTURE_PATH}?of=/pictures/0123456789abcdef.webp&crop=0,0.1,0.6`, expect.objectContaining({ method: 'PUT', headers: { [AS_HEADER]: 'u1' } })]]);
  });

  it('did not go when there is no answer', async () => {
    sent.mockRejectedValue(new TypeError('offline'));
    expect(await repicture(null)).toBe(false);
    expect(sent.mock.calls.map(([url]) => url)).toEqual([PICTURE_PATH, PROFILE_PATH]); // (it may have been taken: how it came out is asked)
  });
});
