// Whether this browser takes pings (client/push.ts), and whose: over a push service, a server and a storage of the test's own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetPush, pushesFor, settlePush, turnOn } from './push';

const bytes = (key: string) => new TextEncoder().encode(key).buffer;
const keyOf = (name: string) => btoa(name).replace(/=+$/, '');
const [KEY, OTHER] = [keyOf('the key'), keyOf('another')];

describe('pings to this browser', () => {
  /** The subscription the browser has, by the name of the key it was made with; what the server was told; and what was shown. */
  let sub: { made: string; endpoint: string } | null;
  let told: string[];
  let shown: string[];
  let server: boolean;
  let leave: NotificationPermission;
  let n: number;
  /** Whether the browser gives up its subscription when asked. */
  let lets: boolean;
  /** Whether it has room to keep anything more. */
  let room: boolean;
  beforeEach(() => {
    [sub, told, shown, server, leave, n, lets, room] = [null, [], [], true, 'granted', 0, true, true];
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { if (!room) throw new Error('QuotaExceededError'); kept.set(k, v); }, removeItem: (k: string) => void kept.delete(k) });
    const given = () =>
      sub && { endpoint: sub.endpoint, options: { applicationServerKey: bytes(atob(sub.made)) }, toJSON: () => ({ endpoint: sub!.endpoint }), unsubscribe: async () => (lets ? ((sub = null), true) : false) };
    const pushManager = { getSubscription: async () => given(), subscribe: async ({ applicationServerKey }: { applicationServerKey: string }) => ((sub = { made: applicationServerKey, endpoint: `e${++n}` }), given()) };
    vi.stubGlobal('navigator', { userAgent: 'Test', platform: 'Test', maxTouchPoints: 0, serviceWorker: { getRegistration: async () => ({ pushManager, showNotification: async (t: string) => void shown.push(t) }) } });
    vi.stubGlobal('window', { PushManager: class {}, Notification: {} });
    vi.stubGlobal('Notification', { get permission() { return leave; }, requestPermission: async () => leave });
    vi.stubGlobal('fetch', async (_: string, { method, body }: { method: string; body?: string }) => (method === 'GET' ? new Response(JSON.stringify({ key: KEY })) : (told.push(`${method} ${(JSON.parse(body!) as { endpoint: string }).endpoint}`), new Response(null, { status: server ? 204 : 503 }))));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('are off until turned on, which shows one at once; and on from then, for that account alone', async () => {
    expect(await pushesFor('ada', KEY)).toBe('off');
    expect(await turnOn('ada', KEY)).toBe('on');
    expect([told, shown]).toEqual([['PUT e1'], ['Notifications are on']]);
    expect(await pushesFor('ada', KEY)).toBe('on');
    expect(await pushesFor('bob', KEY)).toBe('off');
    await settlePush('ada');
    expect(sub).not.toBeNull();
  });

  it('stay off if the bell was switched back before permission came through', async () => {
    let wanted = true;
    const pending = turnOn('ada', KEY, () => wanted);
    wanted = false;
    expect(await pending).toBe('off');
    expect([sub, told, shown]).toEqual([null, [], []]);
  });

  it('stop once someone else is signed in, or nobody', async () => {
    for (const who of ['bob', null]) {
      await turnOn('ada', KEY);
      const { endpoint } = sub!;
      await settlePush(who);
      expect(sub).toBeNull();
      expect(told.at(-1)).toBe(`DELETE ${endpoint}`);
      expect(await pushesFor('ada', KEY)).toBe('off');
    }
  });

  it('are told of to the server again as the one who takes them is said to be signed in, by whichever signing in that is; and taken again if the browser has lost them', async () => {
    await turnOn('ada', KEY);
    told = [];
    await settlePush('ada');
    await settlePush('ada');
    expect(told).toEqual(['PUT e1', 'PUT e1']);
    sub = null; // (its push service gave them up)
    await settlePush('ada');
    expect(sub).toEqual({ made: KEY, endpoint: 'e2' });
    expect(told).toEqual(['PUT e1', 'PUT e1', 'PUT e2']);
  });

  it('that the server cannot be told of are said to have failed, not to be on', async () => {
    await turnOn('ada', KEY);
    server = false;
    expect(await pushesFor('ada', KEY)).toBe('failed');
  });

  it('stop when turned off', async () => {
    await turnOn('ada', KEY);
    await forgetPush();
    expect([sub, told.at(-1), await pushesFor('ada', KEY)]).toEqual([null, 'DELETE e1', 'off']);
  });

  // SMI-711: said to be off with neither end knowing it, and pinged still.
  it('turned off with neither end hearing of it are said to be on still, and ended as soon as one does', async () => {
    await turnOn('ada', KEY);
    [lets, server] = [false, false];
    expect(await forgetPush()).toBe(false);
    expect(await pushesFor('ada', KEY)).toBe('stuck');
    server = true;
    told = [];
    await settlePush('ada');
    expect(told).toEqual(['DELETE e1']); // (and never told of as on again)
    expect(await pushesFor('ada', KEY)).toBe('off');
  });

  // SMI-711: a window yet to hear that someone else had signed in took their notifications from them.
  // SMI-711: on for as long as the window was open; loaded again it said off, and the pings went on coming.
  it('are not turned on in a browser with no room to keep whose they are, and neither end is left with any', async () => {
    room = false;
    expect(await turnOn('ada', KEY)).toBe('failed');
    expect([sub, told, shown]).toEqual([null, ['PUT e1', 'DELETE e1'], []]);
    expect(await pushesFor('ada', KEY)).toBe('off');
  });

  it('that the server will not take for the window that asks leave what the browser had', async () => {
    await turnOn('bob', KEY);
    server = false;
    expect(await turnOn('ada', KEY)).toBe('failed');
    expect(sub).toEqual({ made: KEY, endpoint: 'e1' });
    server = true;
    expect(await pushesFor('bob', KEY)).toBe('on');
  });

  it('taken with a key the server has no more are taken again with the one it has', async () => {
    await turnOn('ada', OTHER);
    expect(await pushesFor('ada', KEY)).toBe('on');
    expect(sub).toEqual({ made: KEY, endpoint: 'e2' });
    expect(told).toEqual(['PUT e1', 'DELETE e1', 'PUT e2']);
  });

  it('are said to have failed if the server does not take them, with nothing left behind; and to be blocked where they are', async () => {
    server = false;
    expect(await turnOn('ada', KEY)).toBe('failed');
    expect([sub, shown]).toEqual([null, []]);
    leave = 'denied';
    expect([await turnOn('ada', KEY), await pushesFor('ada', KEY)]).toEqual(['blocked', 'blocked']);
    leave = 'default';
    expect(await turnOn('ada', KEY)).toBe('off');
  });
});
