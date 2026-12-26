// Beacon: who is pinged when someone sits down, and when nobody is. The room's part by itself; the counting with a clock
// of the test's own; and the whole of it against a real server, with pings sent the test's way (none ever leaves here).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PLAYERS } from '../shared/protocol';
import type { Device } from '../shared/types';
import { generateVAPIDKeys, sendNotification, WebPushError } from 'web-push';
import { MAX_DEVICES } from './accounts';
import { byPush, openBeacon, PING_CHECK_MS, PING_EVERY_MS, PING_GONE_MS, PING_WAIT_MS, pushFromEnv, said, sent, type Calling, type Ping, type Push } from './beacon';
import { startServer, type NertzServer } from './index';
import { deviceIn } from './profile';
import type { Room } from './room';
import { ACCOUNTS, ADA, BOB, Browser, Client, FakeConn, fakeGoogle, roomWith, rows, send, signedAs, type Googler } from './testkit';

vi.mock('web-push', async (real) => ({ ...(await real<typeof import('web-push')>()), sendNotification: vi.fn() }));

const DEVICE: Device = { endpoint: 'https://fcm.googleapis.com/send/abc', p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') };

describe('a table, as a beacon sees it', () => {
  const table = (n = 1) => {
    const came = vi.fn<(room: Room, account: string) => void>();
    return { ...roomWith(n, { came }), came };
  };

  it('says who came signed in, once: not a guest, nor someone coming back', () => {
    const { room, came } = table();
    expect(came).not.toHaveBeenCalled(); // (P0 is a guest)
    const ada = new FakeConn();
    room.join(ada, 'Ada', 'tok-ada', false, signedAs('ada'));
    expect(came.mock.calls).toEqual([[room, 'ada']]);
    expect(room.calls('ada')).toBe('Ada');
    room.disconnect(ada);
    expect(room.calls('ada')).toBeNull(); // (away: there is nobody to find at it)
    room.join(new FakeConn(), 'Ada', 'tok-ada', false, signedAs('ada'));
    expect(came).toHaveBeenCalledTimes(1);
    expect(room.calls('nobody')).toBeNull();
  });

  // SMI-711: a window that came back as someone was taken for someone who had just sat down, and their followers pinged.
  it('is not told of someone here already who signs in, out, or in as someone else', () => {
    const { room, came } = table();
    for (const as of [signedAs('ada'), null, signedAs('bob')]) room.join(new FakeConn(), 'P0', 'tok-0000', false, as);
    expect(room.present('bob')).toBeDefined();
    expect(came).not.toHaveBeenCalled();
  });

  it('never calls anyone to a private table', () => {
    const { room, conns } = table();
    room.join(new FakeConn(), 'Ada', 'tok-ada', false, signedAs('ada'));
    send(room, conns[0]!, { t: 'unlisted', on: true });
    expect(room.calls('ada')).toBeNull();
    send(room, conns[0]!, { t: 'unlisted', on: false });
    expect(room.calls('ada')).toBe('Ada');
  });

  it('never calls anyone to whoever has a private page', () => {
    const { room } = table();
    room.join(new FakeConn(), 'Ada', 'tok-ada', false, { ...signedAs('ada'), private: true });
    expect(room.calls('ada')).toBeNull();
    expect(room.present('ada')).toBeDefined();
  });

  it('never calls anyone to a table with no seat free', () => {
    const { room, conns } = table();
    room.join(new FakeConn(), 'Ada', 'tok-ada', false, signedAs('ada'));
    for (let i = 0; i < MAX_PLAYERS; i++) send(room, conns[0]!, { t: 'seats', step: -1 }); // (two seats, both taken)
    expect(room.calls('ada')).toBeNull();
    send(room, conns[0]!, { t: 'seats', step: 1 });
    expect(room.calls('ada')).toBe('Ada');
  });
});

describe('pings, counted', () => {
  /** Nobody's page has a name: whoever sat down goes by theirs at the table. */
  const as = { current: () => null, takes: () => true };
  /** A table `accounts` are at, each going by their account's name with a capital, and nobody else. */
  const table = (code: string, ...accounts: string[]): Calling => ({ code, callers: accounts.map((account) => ({ account, name: account[0]!.toUpperCase() + account.slice(1) })), present: () => false });
  /** Long enough for those who wait for nothing to be pinged. */
  const told = (): Promise<void> => new Promise((done) => setTimeout(done, 5));

  // SMI-711: with the push service down as someone sat down, nobody could be told of them for an hour.
  it('counts one that reached none of a follower\'s browsers as none, and one that reached any of them', async () => {
    const OTHER: Device = { ...DEVICE, endpoint: 'https://fcm.googleapis.com/send/other' };
    let down = [DEVICE, OTHER];
    const push = vi.fn<Push>(async (device) => {
      if (down.includes(device)) throw new Error('down');
    });
    const beacon = openBeacon({ accounts: { ...as, pinged: () => [{ id: 'bob', devices: [DEVICE, OTHER] }], unsubscribe: () => {} }, push, tables: () => [table('ABCD', 'ada')], wait: 0 });
    const pings = async (): Promise<number> => {
      push.mockClear();
      beacon.ping('ada');
      await told();
      return push.mock.calls.length;
    };
    expect(await pings()).toBe(2);
    down = [OTHER];
    expect(await pings()).toBe(2);
    expect(await pings()).toBe(0);
  });

  it('sends a few at a time, however many follow them; by the name their page goes by', async () => {
    const devices = Array.from({ length: 25 }, (_, i) => ({ ...DEVICE, endpoint: `${DEVICE.endpoint}${i}` }));
    let [on, most] = [0, 0];
    const names = new Set<string>();
    const push: Push = async (_, ping) => {
      for (const name of ping.names) names.add(name);
      most = Math.max(most, ++on);
      await new Promise((turn) => setImmediate(turn));
      on--;
      done++;
    };
    let done = 0;
    openBeacon({ accounts: { takes: () => true, current: () => ({ name: 'Ada' }) as never, pinged: () => devices.map((d, i) => ({ id: `f${i}`, devices: [d] })), unsubscribe: () => {} }, push, tables: () => [{ ...table('ABCD', 'ada'), callers: [{ account: 'ada', name: 'not Bob' }] }], wait: 0 }).ping('ada');
    await vi.waitFor(() => expect(done).toBe(25));
    expect([most, [...names]]).toEqual([10, ['Ada']]);
  });

  // SMI-711: whoever signed out while a ping waited its turn was pinged all the same.
  it('asks again as each goes out: a browser that takes them no more by then is passed over', async () => {
    const devices = Array.from({ length: 11 }, (_, i) => ({ ...DEVICE, endpoint: `${DEVICE.endpoint}${i}` }));
    let go = (): void => {};
    const wait = new Promise<void>((ok) => (go = ok));
    const push = vi.fn<Push>(() => wait);
    let out = false;
    const beacon = openBeacon({ accounts: { ...as, takes: (id) => !(out && id === 'f10'), pinged: () => devices.map((d, i) => ({ id: `f${i}`, devices: [d] })), unsubscribe: () => {} }, push, tables: () => [table('ABCD', 'ada')], wait: 0 });
    beacon.ping('ada');
    await told();
    out = true;
    go();
    await told();
    expect(push).toHaveBeenCalledTimes(10);
  });

  it('is off, and says so as the server starts, for keys no ping could be signed with', () => {
    const [a, b] = [generateVAPIDKeys(), generateVAPIDKeys()];
    const env = (more: object) => pushFromEnv({ VAPID_PUBLIC_KEY: a.publicKey, VAPID_PRIVATE_KEY: a.privateKey, PUBLIC_URL: 'https://nertz.example', ...more });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(env({})).toEqual({ ...a, subject: 'https://nertz.example' });
      expect(warn).not.toHaveBeenCalled();
      const wrong = [{ VAPID_PUBLIC_KEY: 'nope' }, { VAPID_PRIVATE_KEY: 'nope' }, { VAPID_PUBLIC_KEY: b.publicKey }, { VAPID_SUBJECT: 'someone' }, { VAPID_PRIVATE_KEY: '' }];
      for (const [i, w] of wrong.entries()) {
        expect(env(w)).toBeNull();
        expect(warn).toHaveBeenCalledTimes(i + 1);
      }
      expect(warn.mock.calls.flat().join('\n')).not.toContain(a.privateKey);
    } finally {
      warn.mockRestore();
    }
  });

  it('pings each follower of someone once an hour, at every browser they take them on, and forgets a browser that is gone', async () => {
    let at = 0;
    let tables = [table('ABCD', 'ada')];
    const OTHER: Device = { ...DEVICE, endpoint: 'https://fcm.googleapis.com/send/other' };
    const pushed: { device: Device; ping: Ping }[] = [];
    const unsubscribe = vi.fn<(account: string, endpoint: string, auth?: string) => void>();
    const accounts = { ...as, pinged: () => [{ id: 'bob', devices: [DEVICE, OTHER] }], unsubscribe };
    const beacon = openBeacon({ accounts, push: async (device, ping) => (pushed.push({ device, ping }), device === OTHER ? 'gone' : undefined), tables: () => tables, wait: 0, now: () => at });
    const comes = async (account: string): Promise<void> => (beacon.ping(account), told());

    await comes('ada');
    tables = [table('WXYZ', 'ada')];
    await comes('ada'); // (left, and sat down somewhere else)
    expect(pushed).toEqual([DEVICE, OTHER].map((device) => ({ device, ping: { names: ['Ada'], codes: ['ABCD'], url: '/?room=ABCD' } })));
    await vi.waitFor(() => expect(unsubscribe.mock.calls).toEqual([['bob', OTHER.endpoint, OTHER.auth]])); // (as it was tried, and no other)

    at = PING_EVERY_MS - 1;
    await comes('ada');
    expect(pushed).toHaveLength(2);
    tables = [table('WXYZ', 'ada', 'cyd')];
    await comes('cyd'); // (someone else they follow is counted apart; and whoever is there still is told of with them)
    expect(pushed).toHaveLength(4);
    expect(pushed[3]!.ping).toEqual({ names: ['Ada', 'Cyd'], codes: ['WXYZ'], url: '/?room=WXYZ' });
    at = PING_EVERY_MS;
    await comes('ada');
    expect(pushed).toHaveLength(6);
  });

  it('says who is playing, however many, and where', () => {
    const of = (...names: string[]) => said({ names });
    expect([of('Ada'), of('Ada', 'Bob'), of('Ada', 'Bob', 'Cyd'), of('Ada', 'Bob', 'Cyd', 'Dee', 'Eve')]).toEqual(['Ada is playing', 'Ada and Bob are playing', 'Ada, Bob and Cyd are playing', 'Ada, Bob and 3 others are playing']);
    expect(sent({ names: ['Ada', 'Bob'], codes: ['ABCD'], url: '/?room=ABCD' })).toEqual({ title: 'Ada and Bob are playing', body: 'Table ABCD', url: '/?room=ABCD' });
    expect(sent({ names: ['Ada', 'Bob'], codes: ['ABCD', 'WXYZ'], url: '/u/cyd/following' })).toEqual({ title: 'Ada and Bob are playing', body: '2 tables', url: '/u/cyd/following' });
  });

  it('does not ping someone at the table already, nor count it as one', async () => {
    const push = vi.fn<Push>(async () => {});
    let tables: Calling[] = [{ ...table('ABCD', 'ada'), present: (id) => id === 'bob' }];
    const beacon = openBeacon({ accounts: { ...as, pinged: () => [{ id: 'bob', devices: [DEVICE] }], unsubscribe: () => {} }, push, tables: () => tables, wait: 0 });
    beacon.ping('ada');
    await told();
    expect(push).not.toHaveBeenCalled();
    tables = [table('WXYZ', 'ada')];
    beacon.ping('ada');
    await told();
    expect(push).toHaveBeenCalledTimes(1);
  });

  describe('a moment after', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const bob = { ...as, pinged: () => [{ id: 'bob', devices: [DEVICE] }], unsubscribe: () => {} };

    it('tells of those who sit down together in the one ping, and leads to the table they are all at', async () => {
      const push = vi.fn<Push>(async () => {});
      let tables: Calling[] = [table('ABCD', 'ada')];
      const beacon = openBeacon({ accounts: bob, push, tables: () => tables });
      beacon.ping('ada');
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS / 2);
      tables = [table('ABCD', 'ada', 'cyd', 'dee')];
      beacon.ping('cyd');
      beacon.ping('dee');
      expect(push).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS / 2);
      expect(push.mock.calls).toEqual([[DEVICE, { names: ['Ada', 'Cyd', 'Dee'], codes: ['ABCD'], url: '/?room=ABCD' }]]);
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS * 2);
      expect(push).toHaveBeenCalledTimes(1);
    });

    it('tells of everyone at any table, those who just came first, and leads to the list of who is where', async () => {
      const push = vi.fn<Push>(async () => {});
      const tables = [table('OLDR', 'eve'), table('ABCD', 'ada')];
      const current = (id: string) => (id === 'bob' ? { handle: 'bobs' } : null) as never;
      openBeacon({ accounts: { ...bob, current }, push, tables: () => tables }).ping('ada');
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS);
      expect(push.mock.calls).toEqual([[DEVICE, { names: ['Ada', 'Eve'], codes: ['ABCD', 'OLDR'], url: '/u/bobs/following' }]]);
    });

    it('sets right what a browser shows once things have stood otherwise a while: quietly, and for the last time that nobody is at a table', async () => {
      const push = vi.fn<Push>(async () => {});
      let tables: Calling[] = [table('ABCD', 'ada', 'cyd')];
      openBeacon({ accounts: bob, push, tables: () => tables }).ping('ada');
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS);
      expect(push).toHaveBeenCalledTimes(1);
      // A window that dropped and came back is nothing to say.
      tables = [];
      await vi.advanceTimersByTimeAsync(PING_GONE_MS - PING_CHECK_MS);
      tables = [table('ABCD', 'ada', 'cyd')];
      await vi.advanceTimersByTimeAsync(PING_GONE_MS * 2);
      expect(push).toHaveBeenCalledTimes(1);
      tables = [table('ABCD', 'cyd')];
      await vi.advanceTimersByTimeAsync(PING_GONE_MS + PING_CHECK_MS);
      expect(push.mock.calls[1]).toEqual([DEVICE, { names: ['Cyd'], codes: ['ABCD'], url: '/?room=ABCD', quiet: true }]);
      tables = [];
      await vi.advanceTimersByTimeAsync(PING_GONE_MS + PING_CHECK_MS);
      expect(push.mock.calls[2]).toEqual([DEVICE, { names: [], codes: [], url: '/', quiet: true }]);
      expect(sent(push.mock.calls[2]![1])).toEqual({ title: "No one's at a table now", body: '', url: '/', quiet: true, over: true });
      tables = [table('ABCD', 'cyd')]; // (and nothing more is said until someone comes whom they may be pinged of)
      await vi.advanceTimersByTimeAsync(PING_GONE_MS * 3);
      expect(push).toHaveBeenCalledTimes(3);
    });

    // SMI-741: someone pinged who went to that table was told, a few minutes into the game, that nobody was at one.
    it('never tells someone at a table themselves that nobody is at one: who is at the others, still', async () => {
      const push = vi.fn<Push>(async () => {});
      let [tables, seated]: [Calling[], boolean] = [[table('ABCD', 'ada', 'cyd')], false];
      openBeacon({ accounts: bob, push, tables: () => tables, here: (id) => id === 'bob' && seated }).ping('ada');
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS);
      expect(push).toHaveBeenCalledTimes(1);
      // Bob sits down with them, and the table is full by then: theirs is no table he may be called to, and Eve's is.
      [tables, seated] = [[table('WXYZ', 'eve')], true];
      await vi.advanceTimersByTimeAsync(PING_GONE_MS + PING_CHECK_MS);
      expect(push.mock.calls[1]).toEqual([DEVICE, { names: ['Eve'], codes: ['WXYZ'], url: '/?room=WXYZ', quiet: true }]);
      tables = []; // (there is none left he may be called to, yet he is at one)
      await vi.advanceTimersByTimeAsync(PING_GONE_MS * 3);
      expect(push).toHaveBeenCalledTimes(2);
      seated = false; // (and once he has left, nothing more until the next ping)
      await vi.advanceTimersByTimeAsync(PING_GONE_MS * 3);
      expect(push).toHaveBeenCalledTimes(2);
    });

    it('sends no two pings closer together than whoever gets them asked: the next waits until then, and says how things stand by then', async () => {
      const push = vi.fn<Push>(async () => {});
      let tables: Calling[] = [table('ABCD', 'ada')];
      const current = (id: string) => (id === 'bob' ? { handle: 'bobs', gap: 15 } : null) as never;
      const beacon = openBeacon({ accounts: { ...bob, current }, push, tables: () => tables, now: () => Date.now() });
      beacon.ping('ada');
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS);
      expect(push).toHaveBeenCalledTimes(1);
      tables = [table('ABCD', 'ada', 'cyd')];
      beacon.ping('cyd');
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      tables = [table('ABCD', 'ada', 'cyd', 'dee')];
      beacon.ping('dee');
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1000);
      expect(push.mock.calls.filter(([, ping]) => !ping.quiet)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(push.mock.calls.filter(([, ping]) => !ping.quiet).at(-1)).toEqual([DEVICE, { names: ['Ada', 'Cyd', 'Dee'], codes: ['ABCD'], url: '/?room=ABCD' }]);
      expect(push.mock.calls.filter(([, ping]) => !ping.quiet)).toHaveLength(2);
    });

    it('sets nothing right on an iPhone, which would sound for it', async () => {
      const push = vi.fn<Push>(async () => {});
      const [phone, laptop]: Device[] = [{ ...DEVICE, endpoint: 'https://web.push.apple.com/abc' }, DEVICE];
      let tables: Calling[] = [table('ABCD', 'ada', 'cyd')];
      openBeacon({ accounts: { ...bob, pinged: () => [{ id: 'bob', devices: [phone!, laptop!] }] }, push, tables: () => tables }).ping('ada');
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS);
      tables = [table('ABCD', 'cyd')];
      await vi.advanceTimersByTimeAsync(PING_GONE_MS + PING_CHECK_MS);
      expect(push.mock.calls.map(([device, ping]) => [device.endpoint, ping.quiet ?? false])).toEqual([[phone!.endpoint, false], [laptop!.endpoint, false], [laptop!.endpoint, true]]);
    });

    it('says nothing of what it only found out long after, having slept', async () => {
      const push = vi.fn<Push>(async () => {});
      let tables: Calling[] = [table('ABCD', 'ada')];
      let slept = 0;
      openBeacon({ accounts: bob, push, tables: () => tables, now: () => Date.now() + slept }).ping('ada');
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS);
      tables = [];
      await vi.advanceTimersByTimeAsync(PING_CHECK_MS);
      slept = 3 * 60 * 60_000; // (suspended with nobody connected, and woken hours on)
      await vi.advanceTimersByTimeAsync(PING_GONE_MS * 3);
      expect(push).toHaveBeenCalledTimes(1);
    });

    it('tells nobody of someone gone by then, nor counts it; and names only those whose Beacon reaches them', async () => {
      const push = vi.fn<Push>(async () => {});
      let tables: Calling[] = [table('ABCD', 'ada')];
      const beacon = openBeacon({ accounts: { ...bob, pinged: (account) => (account === 'off' ? [] : bob.pinged()) }, push, tables: () => tables });
      beacon.ping('ada');
      tables = [table('OLDR', 'eve')]; // (Ada left; Eve, there all along, is no news)
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS);
      expect(push).not.toHaveBeenCalled();
      tables = [table('ABCD', 'ada', 'off')];
      beacon.ping('ada');
      await vi.advanceTimersByTimeAsync(PING_WAIT_MS);
      expect(push.mock.calls).toEqual([[DEVICE, { names: ['Ada'], codes: ['ABCD'], url: '/?room=ABCD' }]]);
    });
  });

  it('forgets a browser its push service says is gone, and no other; and never logs where one is reached', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const unsubscribe = vi.fn<(endpoint: string) => void>();
    const push = byPush({ publicKey: 'p', privateKey: 'k', subject: 'mailto:a@example.com' });
    const refusal = (status: number) => new WebPushError('refused', status, {}, 'body', DEVICE.endpoint);
    for (const [i, err] of [refusal(410), refusal(404), refusal(403), Object.assign(new Error(DEVICE.endpoint), { code: 'ECONNRESET' })].entries()) {
      vi.mocked(sendNotification).mockRejectedValueOnce(err);
      openBeacon({ accounts: { ...as, pinged: () => [{ id: 'bob', devices: [DEVICE] }], unsubscribe }, push, tables: () => [table('ABCD', 'ada')], wait: 0 }).ping('ada');
      await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(i + 1));
    }
    expect(unsubscribe).toHaveBeenCalledTimes(2);
    const said = log.mock.calls.flat().join('\n');
    log.mockRestore();
    expect(said).toContain('answered 403');
    expect(said).toContain('ECONNRESET');
    expect(said).not.toContain('/send/');
  });

  it('takes a browser only as a push subscription gives it, reached at a push service', () => {
    expect(deviceIn({ endpoint: DEVICE.endpoint, expirationTime: null, keys: { p256dh: DEVICE.p256dh, auth: DEVICE.auth } })).toEqual(DEVICE);
    for (const endpoint of ['https://web.push.apple.com/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-by3p.notify.windows.com/w/?token=x']) expect(deviceIn({ endpoint, keys: DEVICE })).toMatchObject({ endpoint });
    for (const not of [null, {}, { endpoint: DEVICE.endpoint }, { endpoint: 'http://push.example/x', keys: DEVICE }, { endpoint: 'nowhere', keys: DEVICE }, ...['https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x', 'https://evilpush.apple.com/x'].map((endpoint) => ({ endpoint, keys: DEVICE })), ...[{ p256dh: '' }, { auth: '' }, { p256dh: 'p256dh-key' }, { auth: 'auth-key' }].map((keys) => ({ endpoint: DEVICE.endpoint, keys: { ...DEVICE, ...keys } }))]) expect(deviceIn(not)).toBeNull();
  });
});

describe('beacon, end to end', () => {
  const CYD: Googler = { sub: 'google-789', email: 'cyd@example.com', name: 'Cyd Pher' };
  const LIST_AFTER_MS = 120;
  let server: NertzServer;
  let dir: string;
  let pushed: { device: Device; ping: Ping }[];
  let clients: Client[];
  const signedIn = async (who: Googler): Promise<Browser> => {
    const browser = new Browser(server.port);
    await browser.signIn(who);
    return browser;
  };
  const put = async (browser: Browser, path: string, body?: object): Promise<number> => (await browser.ask(path, body, { method: 'PUT' })).status;
  /** A browser of `whose`, as it gives itself to be reached. */
  const deviceOf = (whose: string): Device => ({ ...DEVICE, endpoint: `https://fcm.googleapis.com/send/${whose}` });
  const subscription = ({ endpoint, p256dh, auth }: Device) => ({ endpoint, expirationTime: null, keys: { p256dh, auth } });
  /** `browser`, whose `whose` is, takes pings from now on. */
  const takes = async (browser: Browser, whose: string): Promise<void> => expect(await put(browser, '/profile/push', subscription(deviceOf(whose)))).toBe(204);
  /** `browser` opens a table as `name`, signed in or not: its code. */
  const opens = async (browser: Browser | null, name: string): Promise<Client> => {
    const client = await Client.open(server.port, null, name, undefined, true, browser?.cookie);
    clients.push(client);
    return client;
  };
  const start = async (options: { listAfterMs?: number; push?: boolean } = {}): Promise<void> => {
    server = await startServer({
      port: 0,
      dist: '/nonexistent',
      data: join(dir, 'nertz.db'),
      accounts: ACCOUNTS,
      listAfterMs: options.listAfterMs ?? 0,
      push: options.push === false ? null : { publicKey: 'the-public-key', privateKey: 'the-private-key', subject: 'mailto:nertz@example.com' },
      pingWaitMs: 0,
      ...(options.push !== false && { pings: async (device, ping) => void pushed.push({ device, ping }) }),
    });
  };

  beforeEach(() => {
    fakeGoogle([ADA, BOB, CYD]);
    dir = mkdtempSync(join(tmpdir(), 'nertz-beacon-'));
    [pushed, clients] = [[], []];
  });
  afterEach(async () => {
    for (const c of clients) c.ws.terminate();
    vi.unstubAllGlobals();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is off until turned on, and pings nobody who has not asked for pings', async () => {
    await start();
    const [ada, bob, cyd] = [await signedIn(ADA), await signedIn(BOB), await signedIn(CYD)];
    expect(await (await ada.ask('/profile')).json()).toMatchObject({ beacon: 'off' });
    for (const follower of [bob, cyd]) expect(await put(follower, '/profile/people/ada')).toBe(200);
    await takes(bob, 'bob');
    for (const not of [{ beacon: 'everyone' }, { beacon: true }]) expect(await put(ada, '/profile', not)).toBe(400);

    await opens(ada, 'Ada'); // (her Beacon is off)
    await opens(null, 'Ada'); // (a guest, whatever name they give)
    expect(await put(ada, '/profile', { beacon: 'followers' })).toBe(200);
    const table = await opens(ada, 'Ada');
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    // Only to Bob: Cyd follows her too, and takes no pings. By the name her page goes by, once, of each table she is at.
    expect(pushed).toEqual([{ device: deviceOf('bob'), ping: { names: ['Ada'], codes: expect.arrayContaining([table.code]), url: expect.stringMatching(/^\/u\/[^/]+\/following$/) } }]);
  });

  it('filters pings by each receiver’s bell within what the sender allows', async () => {
    await start();
    const [ada, bob, cyd] = [await signedIn(ADA), await signedIn(BOB), await signedIn(CYD)];
    const path = '/profile/people/ada';
    for (const [follower, whose] of [[bob, 'bob'], [cyd, 'cyd']] as const) {
      expect(await put(follower, path)).toBe(200);
      await takes(follower, whose);
    }
    expect(await (await bob.ask('/profile')).json()).toMatchObject({ bells: true });
    expect(await put(bob, path + '/bell', { bell: false })).toBe(200);
    expect(await put(cyd, '/profile/people/all/bells', { bell: false })).toBe(200);
    await put(ada, '/profile', { beacon: 'followers' });
    await opens(ada, 'Ada'); // Bob muted Ada and Cyd muted everyone.
    await put(ada, '/profile', { beacon: 'mutuals' });
    expect(await put(cyd, path + '/bell', { bell: true })).toBe(200);
    await opens(ada, 'Ada'); // Ada has not followed Cyd back.
    await put(ada, '/profile/people/cyd');
    const first = await opens(ada, 'Ada');
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]).toMatchObject({ device: deviceOf('cyd'), ping: { codes: expect.arrayContaining([first.code]) } });
    await put(ada, '/profile', { beacon: 'followers' });
    expect(await put(bob, path + '/bell', { bell: true })).toBe(200);
    const second = await opens(ada, 'Ada');
    await vi.waitFor(() => expect(pushed).toHaveLength(2));
    expect(pushed[1]).toMatchObject({ device: deviceOf('bob'), ping: { codes: expect.arrayContaining([second.code]) } });
  });

  it('keeps the choice private and on the follow only, even if the page goes private', async () => {
    await start();
    const [ada, bob] = [await signedIn(ADA), await signedIn(BOB)];
    const path = '/profile/people/ada';
    const list = async (browser: Browser) => (await (await browser.ask('/profile/people')).json()) as { bell?: boolean; unfollow?: string }[];
    expect(await put(bob, '/profile', { beaconAll: false })).toBe(400);
    expect(await put(bob, path + '/bell', { bell: true })).toBe(404);
    expect(await list(bob)).toEqual([]);
    await put(bob, path);
    for (const value of [{}, { bell: 'off' }, { bell: 0 }, { bell: null }]) expect(await put(bob, path + '/bell', value)).toBe(400);
    expect((await bob.ask(path + '/bell', { bell: true }, { method: 'PUT', origin: 'https://evil.example' })).status).toBe(403);
    expect(await put(bob, path + '/bell', { bell: true })).toBe(200); // even with Send and Receive off
    await put(bob, path);
    expect((await list(bob))[0]).toMatchObject({ bell: true });
    expect((await list(ada))[0]).not.toHaveProperty('bell');
    expect(rows(join(dir, 'nertz.db'), 'device')).toHaveLength(0);
    await put(ada, '/profile', { private: true });
    expect(await put(bob, path + '/bell', { bell: false })).toBe(404);
    const key = (await list(bob))[0]!.unfollow;
    expect(await put(bob, `/profile/people/private/${key}/bell`, { bell: false })).toBe(200);
    expect((await list(bob))[0]).toMatchObject({ handle: null, bell: false });
    await put(ada, '/profile', { private: false });
    await bob.ask(path, undefined, { method: 'DELETE' });
    expect(await put(bob, path + '/bell', { bell: false })).toBe(404);
    await put(bob, path);
    expect((await list(bob))[0]).toMatchObject({ bell: true });
  });

  it('changes only the current follows of the caller, including private pages, without subscribing a device', async () => {
    await start();
    const [ada, bob, cyd] = [await signedIn(ADA), await signedIn(BOB), await signedIn(CYD)];
    const all = '/profile/people/all/bells';
    const list = async (browser: Browser) => (await browser.ask('/profile/people')).json();
    expect(await put(bob, all, { bell: false })).toBe(200);
    await put(bob, '/profile/people/ada');
    await put(cyd, '/profile/people/ada');
    await put(ada, '/profile', { private: true });
    expect(await put(bob, all, { bell: null })).toBe(400);
    expect(await put(new Browser(server.port), all, { bell: false })).toBe(401);
    expect((await bob.ask(all, { bell: false }, { method: 'PUT', origin: 'https://evil.example' })).status).toBe(403);
    expect(await list(bob)).toMatchObject([{ handle: null, bell: true }]);
    const muted = await bob.ask(all, { bell: false }, { method: 'PUT' });
    expect(await muted.json()).toMatchObject([{ handle: null, following: true, bell: false }]);
    expect(await list(cyd)).toMatchObject([{ handle: null, bell: true }]);
    await put(bob, '/profile/people/cyd');
    expect(await list(bob)).toMatchObject([{ bell: false }, { handle: 'cyd', bell: true }]);
    await put(bob, all, { bell: true });
    expect(await list(bob)).toMatchObject([{ bell: true }, { bell: true }]);
    await put(bob, all, { bell: false });
    await put(bob, '/profile/people/cyd/bell', { bell: true });
    expect(await list(bob)).toMatchObject([{ bell: false }, { bell: true }]);
    expect(rows(join(dir, 'nertz.db'), 'device')).toEqual([]);
    await put(ada, '/profile', { private: false, beacon: 'followers' });
    await put(cyd, '/profile', { beacon: 'followers' });
    await takes(bob, 'bob');
    await opens(ada, 'Ada');
    const allowed = await opens(cyd, 'Cyd');
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]).toMatchObject({ device: deviceOf('bob'), ping: { codes: expect.arrayContaining([allowed.code]) } });
  });

  it('keeps how far apart the pings someone is sent are: one of a few, theirs alone to say', async () => {
    await start();
    const ada = await signedIn(ADA);
    expect(await (await ada.ask('/profile')).json()).toMatchObject({ gap: 0 });
    for (const not of [7, -15, '15', null, true]) expect(await put(ada, '/profile', { gap: not })).toBe(400);
    expect(await put(ada, '/profile', { gap: 60 })).toBe(200);
    expect(await (await ada.ask('/profile')).json()).toMatchObject({ gap: 60, beacon: 'off' });
    expect((await new Browser(server.port).ask('/profile', { gap: 15 }, { method: 'PUT' })).status).not.toBe(200);
  });

  it('set to mutuals pings only the followers they follow back; and nobody twice within the hour', async () => {
    await start();
    const [ada, bob, cyd] = [await signedIn(ADA), await signedIn(BOB), await signedIn(CYD)];
    for (const [follower, whose] of [[bob, 'bob'], [cyd, 'cyd']] as const) {
      expect(await put(follower, '/profile/people/ada')).toBe(200);
      await takes(follower, whose);
    }
    expect(await put(ada, '/profile/people/bob')).toBe(200);
    expect(await put(ada, '/profile', { beacon: 'mutuals' })).toBe(200);
    const first = await opens(ada, 'Ada');
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]).toMatchObject({ device: deviceOf('bob'), ping: { codes: expect.arrayContaining([first.code]) } });

    // To every follower: Cyd is pinged now, and Bob was within the hour.
    expect(await put(ada, '/profile', { beacon: 'followers' })).toBe(200);
    const second = await opens(ada, 'Ada');
    await vi.waitFor(() => expect(pushed).toHaveLength(2));
    expect(pushed[1]).toMatchObject({ device: deviceOf('cyd'), ping: { codes: expect.arrayContaining([second.code]) } });
  });

  // SMI-711: signed out offline, or with the word that it takes no more lost on the way, a browser went on being pinged.
  it('pings a browser only for as long as the signing in it was told of by stands', async () => {
    await start();
    const [ada, bob, phone] = [await signedIn(ADA), await signedIn(BOB), await signedIn(BOB)];
    expect(await put(bob, '/profile/people/ada')).toBe(200);
    expect(await put(ada, '/profile', { beacon: 'followers' })).toBe(200);
    await takes(bob, 'bob');
    await takes(phone, 'phone');
    expect((await bob.ask('/api/auth/sign-out', {})).status).toBe(200);
    await opens(ada, 'Ada');
    await vi.waitFor(() => expect(pushed.map((p) => p.device)).toEqual([deviceOf('phone')]));
    expect(rows(join(dir, 'nertz.db'), 'device').map((d) => d.endpoint)).toEqual([deviceOf('phone').endpoint]); // (and where it was reached is kept no longer)
  });

  // SMI-711: its service worker told the server of its new address as whoever was signed in by then.
  it('a browser its push service has moved goes on taking the pings it took, of whoever it did; and one that took none takes none', async () => {
    await start();
    const [bob, cyd] = [await signedIn(BOB), await signedIn(CYD)];
    await takes(bob, 'old');
    const device = () => rows(join(dir, 'nertz.db'), 'device').map((d) => [d.account, d.endpoint]);
    const [[whose]] = device() as [[string, string]];
    const moves = (was: string, now: string) => put(cyd, '/profile/push?moved', { ...subscription(deviceOf(now)), was: deviceOf(was).endpoint });
    expect(await moves('old', 'new')).toBe(204); // (Cyd signed in there by now: Bob's all the same)
    expect(device()).toEqual([[whose, deviceOf('new').endpoint]]);
    expect(await moves('old', 'newer')).toBe(404);
    expect((await bob.ask('/profile/session', undefined, { method: 'DELETE' })).status).toBe(204);
    expect(await moves('new', 'newer')).toBe(404);
    expect(device()).toEqual([]);
  });

  it('never pings for a table made private in its first moments', async () => {
    await start({ listAfterMs: LIST_AFTER_MS });
    const [ada, bob] = [await signedIn(ADA), await signedIn(BOB)];
    expect(await put(bob, '/profile/people/ada')).toBe(200);
    await takes(bob, 'bob');
    expect(await put(ada, '/profile', { beacon: 'followers' })).toBe(200);
    const hidden = await opens(ada, 'Ada');
    hidden.send({ t: 'unlisted', on: true });
    await vi.waitFor(() => expect(hidden.last.room.unlisted).toBe(true));
    await new Promise((done) => setTimeout(done, LIST_AFTER_MS * 2));
    expect(pushed).toEqual([]);
    // (And for one left public, once those moments are over.)
    const open = await opens(ada, 'Ada');
    expect(pushed).toEqual([]);
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]).toMatchObject({ device: deviceOf('bob'), ping: { codes: expect.arrayContaining([open.code]) } });
  });

  it('takes a browser only from whoever is signed in, from a page of ours, until it says no more; and has no key to give without one set', async () => {
    await start({ push: false });
    const without = await signedIn(ADA);
    expect(await (await without.ask('/profile')).json()).not.toHaveProperty('bells');
    expect(await put(without, '/profile/people/all/bells', { bell: true })).toBe(404);
    expect((await new Browser(server.port).ask('/profile/push')).status).toBe(404);
    await server.close();
    await start();
    const bob = await signedIn(BOB);
    expect(await (await new Browser(server.port).ask('/profile/push')).json()).toEqual({ key: 'the-public-key' });
    expect(await put(new Browser(server.port), '/profile/push', subscription(DEVICE))).toBe(401);
    expect(await put(bob, '/profile/push', { endpoint: 'http://push.example/x' })).toBe(400);
    expect((await bob.ask('/profile/push', subscription(DEVICE), { method: 'PUT', origin: 'https://evil.example' })).status).toBe(403);
    expect(await put(bob, '/profile/push', subscription(DEVICE))).toBe(204);
    expect(rows(join(dir, 'nertz.db'), 'device')).toMatchObject([DEVICE]);
    expect((await bob.ask('/profile/push', { endpoint: DEVICE.endpoint, of: 'someone' }, { method: 'DELETE' })).status).toBe(204);
    expect(rows(join(dir, 'nertz.db'), 'device')).toHaveLength(1); // (it takes none of theirs: Bob's are Bob's)
    const { id } = (await (await bob.ask('/profile')).json()) as { id: string };
    expect((await bob.ask('/profile/push', { endpoint: DEVICE.endpoint, of: id }, { method: 'DELETE' })).status).toBe(204);
    expect(rows(join(dir, 'nertz.db'), 'device')).toEqual([]);
  });

  it('is one account\'s at a time, goes with the account, and is one of a few', async () => {
    await start();
    const [ada, bob] = [await signedIn(ADA), await signedIn(BOB)];
    const kept = () => (rows(join(dir, 'nertz.db'), 'device') as { endpoint: string; account: string }[]);
    await takes(bob, 'shared');
    const bobs = kept()[0]!.account;
    await takes(ada, 'shared');
    expect(kept()).toHaveLength(1);
    expect(kept()[0]!.account).not.toBe(bobs);
    expect((await ada.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
    expect(kept()).toEqual([]);
    for (let i = 0; i <= MAX_DEVICES; i++) await takes(bob, `n${i}`);
    expect(kept().map((d) => d.endpoint).sort()).toEqual(Array.from({ length: MAX_DEVICES }, (_, i) => deviceOf(`n${i + 1}`).endpoint).sort()); // (all but the first)
  });
});
