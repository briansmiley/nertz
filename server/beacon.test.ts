// Beacon: who is pinged when someone sits down, and when nobody is. The room's part by itself; the counting with a clock
// of the test's own; and the whole of it against a real server, with pings sent the test's way (none ever leaves here).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PLAYERS } from '../shared/protocol';
import type { Device } from '../shared/types';
import { accountsFromEnv } from './accounts';
import { openBeacon, PING_EVERY_MS, said, type Ping, type Ways } from './beacon';
import { startServer, type NertzServer } from './index';
import { deviceIn } from './profile';
import type { Room } from './room';
import { ACCOUNTS, ADA, BOB, Browser, Client, FakeConn, fakeGoogle, roomWith, rows, send, signedAs, type Googler } from './testkit';

const DEVICE: Device = { endpoint: 'https://push.example/send/abc', p256dh: 'p256dh-key', auth: 'auth-key' };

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

  it('never calls anyone to a private table', () => {
    const { room, conns } = table();
    room.join(new FakeConn(), 'Ada', 'tok-ada', false, signedAs('ada'));
    send(room, conns[0]!, { t: 'unlisted', on: true });
    expect(room.calls('ada')).toBeNull();
    send(room, conns[0]!, { t: 'unlisted', on: false });
    expect(room.calls('ada')).toBe('Ada');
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
  it('pings each follower of someone once an hour, each way they take them, and forgets a browser that is gone', async () => {
    let at = 0;
    const mailed: { to: string; ping: Ping }[] = [];
    const pushed: Device[] = [];
    const written: string[] = [];
    const unsubscribe = vi.fn<(endpoint: string) => void>();
    const delivered = vi.fn<(account: string, went: boolean) => void>();
    const accounts = { pinged: () => [{ id: 'bob', email: 'bob@example.com', discord: '4242', devices: [DEVICE] }], unsubscribe, delivered };
    const ways: Ways = { email: async (to, ping) => void mailed.push({ to, ping }), push: async (device) => (pushed.push(device), 'gone'), discord: async (user) => (written.push(user), 'failed') };
    const beacon = openBeacon({ accounts, url: 'https://nertz.example', ways, now: () => at });

    beacon.ping('ada', 'Ada', 'ABCD');
    beacon.ping('ada', 'Ada', 'WXYZ'); // (left, and sat down somewhere else)
    expect(mailed).toEqual([{ to: 'bob@example.com', ping: { name: 'Ada', code: 'ABCD', url: 'https://nertz.example/?room=ABCD' } }]);
    expect(said(mailed[0]!.ping)).toBe('Ada is at a table');
    expect(pushed).toEqual([DEVICE]);
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledWith(DEVICE.endpoint));
    // By Discord too, to who they are there: and a DM that could not be delivered is said of them.
    expect(written).toEqual(['4242']);
    await vi.waitFor(() => expect(delivered.mock.calls).toEqual([['bob', false]]));

    at = PING_EVERY_MS - 1;
    beacon.ping('ada', 'Ada', 'WXYZ');
    expect(mailed).toHaveLength(1);
    beacon.ping('cyd', 'Cyd', 'WXYZ'); // (someone else they follow is counted apart)
    expect(mailed).toHaveLength(2);
    at = PING_EVERY_MS;
    beacon.ping('ada', 'Ada', 'WXYZ');
    expect(mailed.map((m) => m.ping.code)).toEqual(['ABCD', 'WXYZ', 'WXYZ']);
  });

  it('sends nothing a way the server is not set up for', () => {
    const accounts = { pinged: () => [{ id: 'bob', email: 'bob@example.com', discord: '4242', devices: [DEVICE] }], unsubscribe: () => {}, delivered: () => {} };
    expect(() => openBeacon({ accounts, url: 'https://nertz.example', ways: {} }).ping('ada', 'Ada', 'ABCD')).not.toThrow();
  });

  it('takes a browser only as a push subscription gives it, reached over https', () => {
    expect(deviceIn({ endpoint: DEVICE.endpoint, expirationTime: null, keys: { p256dh: DEVICE.p256dh, auth: DEVICE.auth } })).toEqual(DEVICE);
    for (const not of [null, {}, { endpoint: DEVICE.endpoint }, { endpoint: 'http://push.example/x', keys: DEVICE }, { endpoint: 'nowhere', keys: DEVICE }, { endpoint: DEVICE.endpoint, keys: { p256dh: '', auth: 'a' } }]) expect(deviceIn(not)).toBeNull();
  });

  it('the environment sets Discord up with all four of what it takes, or not at all', () => {
    const base = { NODE_ENV: 'production', PUBLIC_URL: 'https://nertz.example', AUTH_SECRET: 's', RESEND_API_KEY: 're' };
    const all = { ...base, DISCORD_CLIENT_ID: 'id', DISCORD_CLIENT_SECRET: 'x', DISCORD_BOT_TOKEN: 'bot', DISCORD_INVITE_URL: 'https://discord.gg/nertz' };
    expect(accountsFromEnv(all)).toMatchObject({ discord: { id: 'id', secret: 'x', bot: 'bot', invite: 'https://discord.gg/nertz' } });
    expect(accountsFromEnv(base)).not.toHaveProperty('discord');
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(accountsFromEnv({ ...all, DISCORD_BOT_TOKEN: undefined })).not.toHaveProperty('discord');
    expect(warned).toHaveBeenCalledWith('pings by Discord are off: DISCORD_BOT_TOKEN not set');
    warned.mockRestore();
  });
});

describe('beacon, end to end', () => {
  const CYD: Googler = { sub: 'google-789', email: 'cyd@example.com', name: 'Cyd Pher' };
  const LIST_AFTER_MS = 120;
  let server: NertzServer;
  let dir: string;
  let mailed: { to: string; ping: Ping }[];
  let pushed: { device: Device; ping: Ping }[];
  let written: { user: string; ping: Ping }[];
  const DISCORD = { id: 'discord-id', secret: 'discord-secret', bot: 'bot-token', invite: 'https://discord.gg/nertz' };
  let clients: Client[];
  const signedIn = async (who: Googler): Promise<Browser> => {
    const browser = new Browser(server.port);
    await browser.signIn(who);
    return browser;
  };
  const put = async (browser: Browser, path: string, body?: object): Promise<number> => (await browser.ask(path, body, { method: 'PUT' })).status;
  /** `browser` opens a table as `name`, signed in or not: its code. */
  const opens = async (browser: Browser | null, name: string): Promise<Client> => {
    const client = await Client.open(server.port, null, name, undefined, true, browser?.cookie);
    clients.push(client);
    return client;
  };
  const start = async (options: { listAfterMs?: number; push?: boolean; discord?: boolean } = {}): Promise<void> => {
    server = await startServer({
      port: 0,
      dist: '/nonexistent',
      data: join(dir, 'nertz.db'),
      accounts: options.discord ? { ...ACCOUNTS, discord: DISCORD } : ACCOUNTS,
      listAfterMs: options.listAfterMs ?? 0,
      push: options.push ? { publicKey: 'the-public-key', privateKey: 'the-private-key', subject: 'mailto:nertz@example.com' } : null,
      pings: { email: async (to, ping) => void mailed.push({ to, ping }), push: async (device, ping) => void pushed.push({ device, ping }), discord: async (user, ping) => (written.push({ user, ping }), 'failed') },
    });
  };

  beforeEach(() => {
    fakeGoogle([ADA, BOB, CYD]);
    dir = mkdtempSync(join(tmpdir(), 'nertz-beacon-'));
    [mailed, pushed, written, clients] = [[], [], [], []];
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
    expect(await (await ada.ask('/profile')).json()).toMatchObject({ beacon: 'off', pingEmail: false });
    for (const follower of [bob, cyd]) expect(await put(follower, '/profile/following/ada')).toBe(200);
    expect(await put(bob, '/profile', { pingEmail: true })).toBe(200);
    for (const not of [{ beacon: 'everyone' }, { beacon: true }, { pingEmail: 'yes' }]) expect(await put(ada, '/profile', not)).toBe(400);

    await opens(ada, 'Ada'); // (her Beacon is off)
    await opens(null, 'Ada'); // (a guest, whatever name they give)
    expect(await put(ada, '/profile', { beacon: 'followers' })).toBe(200);
    const table = await opens(ada, 'Ada');
    await vi.waitFor(() => expect(mailed).toHaveLength(1));
    // Only that table, and only to Bob: Cyd follows her too, and takes no pings.
    expect(mailed).toEqual([{ to: BOB.email, ping: { name: 'Ada', code: table.code, url: `${ACCOUNTS.url}/?room=${table.code}` } }]);
  });

  it('set to mutuals pings only the followers they follow back; and nobody twice within the hour', async () => {
    await start();
    const [ada, bob, cyd] = [await signedIn(ADA), await signedIn(BOB), await signedIn(CYD)];
    for (const follower of [bob, cyd]) {
      expect(await put(follower, '/profile/following/ada')).toBe(200);
      expect(await put(follower, '/profile', { pingEmail: true })).toBe(200);
    }
    expect(await put(ada, '/profile/following/bob')).toBe(200);
    expect(await put(ada, '/profile', { beacon: 'mutuals' })).toBe(200);
    const first = await opens(ada, 'Ada');
    await vi.waitFor(() => expect(mailed).toHaveLength(1));
    expect(mailed[0]).toMatchObject({ to: BOB.email, ping: { code: first.code } });

    // To every follower: Cyd is pinged now, and Bob was within the hour.
    expect(await put(ada, '/profile', { beacon: 'followers' })).toBe(200);
    const second = await opens(ada, 'Ada');
    await vi.waitFor(() => expect(mailed).toHaveLength(2));
    expect(mailed[1]).toMatchObject({ to: CYD.email, ping: { code: second.code } });
  });

  it('never pings for a table made private in its first moments', async () => {
    await start({ listAfterMs: LIST_AFTER_MS });
    const [ada, bob] = [await signedIn(ADA), await signedIn(BOB)];
    expect(await put(bob, '/profile/following/ada')).toBe(200);
    expect(await put(bob, '/profile', { pingEmail: true })).toBe(200);
    expect(await put(ada, '/profile', { beacon: 'followers' })).toBe(200);
    const hidden = await opens(ada, 'Ada');
    hidden.send({ t: 'unlisted', on: true });
    await vi.waitFor(() => expect(hidden.last.room.unlisted).toBe(true));
    await new Promise((done) => setTimeout(done, LIST_AFTER_MS * 2));
    expect(mailed).toEqual([]);
    // (And for one left public, once those moments are over.)
    const open = await opens(ada, 'Ada');
    expect(mailed).toEqual([]);
    await vi.waitFor(() => expect(mailed).toHaveLength(1));
    expect(mailed[0]).toMatchObject({ to: BOB.email, ping: { code: open.code } });
  });

  it('pings a browser that asked for them, until it says no more; and has no key to give without one set', async () => {
    await start();
    expect((await new Browser(server.port).ask('/profile/push')).status).toBe(404);
    await server.close();
    await start({ push: true });
    const [ada, bob] = [await signedIn(ADA), await signedIn(BOB)];
    const subscription = { endpoint: DEVICE.endpoint, expirationTime: null, keys: { p256dh: DEVICE.p256dh, auth: DEVICE.auth } };
    expect(await (await new Browser(server.port).ask('/profile/push')).json()).toEqual({ key: 'the-public-key' });
    expect(await put(new Browser(server.port), '/profile/push', subscription)).toBe(401);
    expect(await put(bob, '/profile/push', { endpoint: 'http://push.example/x' })).toBe(400);
    expect((await bob.ask('/profile/push', subscription, { method: 'PUT', origin: 'https://evil.example' })).status).toBe(403);
    expect(await put(bob, '/profile/push', subscription)).toBe(204);
    expect(rows(join(dir, 'nertz.db'), 'device')).toMatchObject([DEVICE]);
    expect(await put(bob, '/profile/following/ada')).toBe(200);
    expect(await put(ada, '/profile', { beacon: 'followers' })).toBe(200);
    const table = await opens(ada, 'Ada');
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]).toEqual({ device: DEVICE, ping: { name: 'Ada', code: table.code, url: `${ACCOUNTS.url}/?room=${table.code}` } });
    expect(mailed).toEqual([]);

    expect((await bob.ask('/profile/push', { endpoint: DEVICE.endpoint }, { method: 'DELETE' })).status).toBe(204);
    expect(rows(join(dir, 'nertz.db'), 'device')).toEqual([]);
  });

  it('links a Discord to the account of whoever is signed in, never a way in, and writes to them there once they ask', async () => {
    // Discord, played as Google is: whoever comes back from it is user 4242 there.
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith('https://discord.com/api/oauth2/token')) return Response.json({ access_token: 'at', token_type: 'Bearer', expires_in: 3600, scope: 'identify' });
      // (Asked who that is: at `/users/@me`, however the `@` is written.)
      if (url.startsWith('https://discord.com/api/users/')) return Response.json({ id: '4242', username: 'bob', global_name: 'Bob', discriminator: '0', avatar: null });
      return real(input, init);
    }) as typeof fetch);
    await start({ discord: true });
    const [ada, bob] = [await signedIn(ADA), await signedIn(BOB)];
    const discord = async (): Promise<unknown> => ((await (await bob.ask('/profile')).json()) as { discord: unknown }).discord;
    expect(await discord()).toEqual({ linked: false, pings: 'off', invite: DISCORD.invite });
    expect(await put(bob, '/profile', { pingDiscord: true })).toBe(400); // (nobody there to write to yet)
    expect((await new Browser(server.port).ask('/api/auth/sign-in/social', { provider: 'discord', callbackURL: '/' })).status).toBe(403);
    expect((await bob.ask('/api/auth/link-social', { provider: 'google', callbackURL: '/' })).status).toBe(403);

    const { url } = (await (await bob.ask('/api/auth/link-social', { provider: 'discord', callbackURL: '/' })).json()) as { url: string };
    const there = new URL(url);
    expect(there.origin + there.pathname).toBe('https://discord.com/api/oauth2/authorize');
    expect(there.searchParams.get('scope')).toBe('identify'); // (who they are there, and nothing else)
    await bob.ask(`/api/auth/callback/discord?code=a-code&state=${encodeURIComponent(there.searchParams.get('state')!)}`);
    expect(await discord()).toEqual({ linked: true, pings: 'off', invite: DISCORD.invite });
    expect(rows(join(dir, 'nertz.db'), 'account').filter((a) => a.providerId === 'discord')).toMatchObject([{ accountId: '4242', accessToken: null, refreshToken: null }]);

    expect(await put(bob, '/profile', { pingDiscord: true })).toBe(200);
    expect(await put(bob, '/profile/following/ada')).toBe(200);
    expect(await put(ada, '/profile', { beacon: 'followers' })).toBe(200);
    const table = await opens(ada, 'Ada');
    await vi.waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toMatchObject({ user: '4242', ping: { name: 'Ada', code: table.code } });
    // (The DM could not be delivered: his switch says so, until one is.)
    await vi.waitFor(async () => expect(await discord()).toMatchObject({ pings: 'failed' }));
    expect(await put(bob, '/profile', { pingDiscord: false })).toBe(200);
    expect(await discord()).toMatchObject({ linked: true, pings: 'off' });
  });
});
