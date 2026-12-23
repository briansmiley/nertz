// The store (client/net.ts) over a fake socket: the connection, the retry, this window's session and how it ends, what
// a reload makes of it afterwards, and the page put up anew.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyIntent, isHidden } from '../shared/engine';
import { CLOSE_OVER, CLOSE_UPDATE, GRAB_MS, START_MS, STOCK_CARD_MS } from '../shared/protocol';
import { hold, inPlay, lcg, move, roomOf, table, work } from '../shared/testkit';
import type { Health, Intent, RoomView } from '../shared/types';
import { MOTION } from './layout';
import { fakeDocument } from './testkit';

/** Just enough of a browser WebSocket: the test plays the server. */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: { t: string; [k: string]: unknown }[] = [];
  /** The window closed it. */
  shut = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.shut = true;
  }
  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  deliver(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  /** The server closes the connection, or (with no code) the line drops. */
  closed(code = 1006, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

/** A snapshot of the table `code`, in play, as seat 0 sees it. */
const at = (code = 'ABCD', rev = 0) => ({ t: 'state', rev, ack: -1, room: roomOf(inPlay([0, 1], lcg(8)), 0, { code }) });

/** One browser window: its sessionStorage and its address outlive a reload; the page's script does not. */
let storage: Map<string, string>;
let page: { origin: string; search: string; reload: () => void };
/** Loads the page's script afresh, as a reload does, and runs what main.tsx runs first. */
async function reload(): Promise<typeof import('./net')> {
  vi.resetModules();
  const net = await import('./net');
  net.resume();
  return net;
}
const sockets = () => FakeSocket.all.length;
const last = () => FakeSocket.all.at(-1)!;
const address = () => page.search;
/** What the page has asked the server at no table (`peek`: its `/healthz`), each for the test to answer. */
let asked: { url: string; answer(health: Partial<Health>): Promise<void> }[];
const settled = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => {
  storage = new Map();
  page = { origin: 'http://localhost:5173', search: '', reload: vi.fn() };
  FakeSocket.all = [];
  asked = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', (url: string) => new Promise((ok) => asked.push({ url, answer: (health) => (ok({ json: async () => health }), settled()) })));
  vi.stubGlobal('location', page);
  vi.stubGlobal('history', { replaceState: (_s: unknown, _t: string, url: string) => void (page.search = new URL(url, page.origin).search) });
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A window that opened a table and was taken in: the server's first snapshot has come. */
async function seated(): Promise<typeof import('./net')> {
  const net = await reload();
  net.create('Ada');
  last().open();
  expect(last().sent[0]).toMatchObject({ t: 'create', name: 'Ada' });
  last().deliver(at('ABCD'));
  expect(net.current()).toMatchObject({ status: 'online', room: { code: 'ABCD' } });
  return net;
}

describe('the connection', () => {
  it("opens one socket to the page's own server, says hello once it is open, and keeps the code the server gave from the first snapshot", async () => {
    page.origin = 'https://nertz.example';
    const net = await reload();
    net.create('Ada');
    expect(sockets()).toBe(1);
    expect(last().url).toBe('wss://nertz.example/ws?packed');
    expect(net.current()).toEqual({ status: 'connecting', down: null, room: null, now: 0, glides: new Map(), error: null, offline: false });
    expect(last().sent).toEqual([]); // nothing goes before it is open

    last().open();
    expect(last().sent.map((m) => m.t)).toEqual(['create', 'deck']);
    last().deliver(at('ABCD'));
    expect(net.current()).toMatchObject({ status: 'online', room: { code: 'ABCD' }, error: null });
    expect(address()).toBe('?room=ABCD');
    expect(JSON.parse(storage.get('nertz.seat')!)).toEqual({ room: 'ABCD', name: 'Ada' });
    last().deliver(at('ABCD', 1));
    expect(last().sent).toHaveLength(2); // a snapshot is not answered
  });

  it('each message from the server goes to whoever it is for, and one it does not know goes to nobody', async () => {
    const net = await seated();
    const heard: string[] = [];
    net.onSnipe((m) => heard.push(`snipe ${m.by} ${m.of}`));
    net.onDrag((m) => heard.push(`drag ${m.seat}`));
    net.onSocial((m) => heard.push(m.t));
    const before = net.current();
    const msgs = [
      { t: 'snipe', by: 1, of: 0 },
      { t: 'drag', seat: 1, id: 'S1', w: 0.5, h: [1, 1], p: [0.1, 0.2] },
      { t: 'chat', line: { k: 'said', by: { who: 1, name: 'Bo' }, text: 'hi' } },
      { t: 'social', inVoice: [], text: true, voice: true },
      { t: 'signal', from: 1, data: '{}' },
      { t: 'later' },
      { t: 'toString' },
    ];
    for (const msg of msgs) last().deliver(msg);
    last().onmessage!({ data: 'not json' });
    expect(heard).toEqual(['snipe 1 0', 'drag 1', 'chat', 'social', 'signal']);
    expect(net.current()).toBe(before);
    last().deliver({ t: 'error', message: 'Malformed message' });
    expect(net.current()).toMatchObject({ status: 'online', room: { code: 'ABCD' }, error: 'Malformed message' });
  });

  it('a dropped line is not the end: the window reconnects to its table as the same person, and a complaint on the way is only a complaint', async () => {
    vi.useFakeTimers();
    const net = await seated();
    const token = last().sent[0]!.token;
    last().closed(); // 1006: the network
    expect(net.current()).toMatchObject({ status: 'reconnecting', room: { code: 'ABCD' }, error: null });
    vi.advanceTimersByTime(300);
    expect(sockets()).toBe(2);
    last().open();
    expect(last().sent[0]).toEqual({ t: 'join', room: 'ABCD', name: 'Ada', token, back: true });
    expect(last().sent.filter((m) => m.t === 'join')).toHaveLength(1);
    last().deliver({ t: 'error', message: 'Malformed message' }); // before this connection's first snapshot
    expect(net.current()).toMatchObject({ status: 'reconnecting', room: { code: 'ABCD' }, error: 'Malformed message' });
    last().deliver(at('ABCD'));
    expect(net.current()).toMatchObject({ status: 'online', error: null });
    expect(address()).toBe('?room=ABCD');

    last().closed(); // and dropped again: a reload in the meantime still sits back down
    await reload();
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'ABCD', name: 'Ada', token });
  });

  it('says since when the line is down and why, once, however many reconnects fail: lost, or for an update once the server has said so; and nothing of it once it is back', async () => {
    vi.useFakeTimers();
    const net = await seated();
    expect(net.current().down).toBeNull();
    const since = Date.now();
    last().closed();
    expect(net.current()).toMatchObject({ status: 'reconnecting', down: { since, why: 'lost' } });
    expect(net.updating(net.current().down)).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    last().closed(); // (no server yet)
    expect(net.current().down).toEqual({ since, why: 'lost' });
    await vi.advanceTimersByTimeAsync(600);
    last().open();
    last().closed(CLOSE_UPDATE); // (let in just as the server stops)
    expect(net.current().down).toEqual({ since, why: 'update' });
    expect(net.updating(net.current().down)).toBe(true);
    await vi.advanceTimersByTimeAsync(1100);
    last().closed(); // (a server that is not up yet does not say why: it is still the update)
    expect(net.current().down).toEqual({ since, why: 'update' });
    await vi.advanceTimersByTimeAsync(2100);
    last().open();
    last().deliver(at('ABCD'));
    expect(net.current()).toMatchObject({ status: 'online', down: null });

    const again = Date.now();
    last().closed();
    expect(net.current().down).toEqual({ since: again, why: 'lost' }); // (another time, and nothing of the last)
    net.leave();
    expect(net.current()).toMatchObject({ status: 'idle', down: null });
  });

  it('the table is the session\'s, whichever line brought it: a line that drops before its first snapshot takes nothing of it along, rounds and all', async () => {
    vi.useFakeTimers();
    const net = await seated();
    const round = (n: number) => ({ round: n, scores: [] });
    last().deliver({ ...at('ABCD', 1), room: { ...at().room, rounds: [round(1), round(2)] } });
    last().deliver({ ...at('ABCD', 2), room: { ...at().room, rounds: [round(2)] } }); // (only what is new)
    expect(net.current().room!.rounds.map((r) => r.round)).toEqual([1, 2]);
    last().closed();
    const shown = net.current().room!;
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(5000);
      last().open();
      last().closed(); // (let in, and gone before it has said anything)
      expect(net.current()).toMatchObject({ status: 'reconnecting', room: { code: 'ABCD' } });
      expect(net.current().room!.rounds).toBe(shown.rounds);
      expect(net.send({ k: 'draw' })).toBe(false);
    }
    await vi.advanceTimersByTimeAsync(5000);
    last().open();
    last().deliver({ ...at('ABCD', 0), room: { ...at().room, rounds: [round(1), round(2), round(3)] } }); // (a new line is sent them all again)
    expect(net.current().room!.rounds.map((r) => r.round)).toEqual([1, 2, 3]);
    expect(net.send({ k: 'draw' })).toBe(true);
  });

  it('retries a server it cannot reach ever more slowly, up to every five seconds, and from the start again once it is back', async () => {
    vi.useFakeTimers();
    const net = await reload();
    net.join('ABCD', 'Ada');
    last().closed(); // never opened
    expect(net.current()).toEqual({ status: 'reconnecting', down: { since: expect.any(Number), why: 'lost' }, room: null, now: 0, glides: new Map(), error: null, offline: false });
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const n = sockets();
      let waited = 0;
      while (sockets() === n && waited < 10_000) {
        vi.advanceTimersByTime(250);
        waited += 250;
      }
      waits.push(waited);
      if (i < 6) last().closed();
    }
    expect(waits).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000]);

    last().open();
    last().deliver(at('ABCD'));
    last().closed();
    const n = sockets();
    vi.advanceTimersByTime(250);
    expect(sockets()).toBe(n + 1);
  });

  // Regression: after a reconnect the socket is open before its first snapshot arrives. `send` judged the intent
  // against the old table, then rendered `predict` of a connection that had no snapshot: null, i.e. the home screen.
  it('sends and predicts nothing between a reconnect and its first snapshot, and keeps the table on screen', async () => {
    vi.useFakeTimers();
    const net = await reload();
    net.join('ABCD', 'Ada');
    const first = last();
    first.open();
    expect(first.sent).toMatchObject([{ t: 'join', room: 'ABCD', name: 'Ada' }, { t: 'deck' }]);
    expect(net.send({ k: 'draw' })).toBe(false); // nothing to play on yet
    first.deliver(at('ABCD'));
    expect(net.current()).toMatchObject({ status: 'online', room: { phase: 'playing' } });
    expect(net.send({ k: 'draw' })).toBe(true);
    expect(first.sent.at(-1)).toEqual({ t: 'intent', seq: 1, intent: { k: 'draw' } });

    first.closed();
    expect(net.current().status).toBe('reconnecting');
    vi.advanceTimersByTime(300);
    const second = last();
    second.open();
    expect(second.sent).toHaveLength(2); // the join, and which deck
    const shown = net.current().room;
    expect(shown?.game).toBeTruthy();
    expect(shown!.game!.players[0]!.waste).toHaveLength(0); // the flip that was never answered died with the line

    expect(net.send({ k: 'draw' })).toBe(false);
    expect(second.sent).toHaveLength(2); // nothing went out
    expect(net.current().room).toBe(shown); // and the table is still what is rendered

    second.deliver(at('ABCD'));
    expect(net.current().status).toBe('online');
    expect(net.send({ k: 'draw' })).toBe(true);
    expect(second.sent.at(-1)).toEqual({ t: 'intent', seq: 1, intent: { k: 'draw' } }); // seq starts over with the connection
    expect(net.current().room!.game!.players[0]!.waste).toHaveLength(3); // (the draw, its first card off the stock here)
    expect([...net.current().glides.values()].map((g) => g.at)).toEqual([1]);
  });

  it('a socket the window is done with is not listened to: its late snapshot, complaint or close changes nothing', async () => {
    vi.useFakeTimers();
    const net = await seated();
    const old = last();
    const shown = net.current().room;
    net.join('WXYZ', 'Ada'); // another table
    expect(old.shut).toBe(true);
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'WXYZ' });
    old.deliver(at('ABCD', 5));
    old.deliver({ t: 'error', message: 'Malformed message' });
    old.closed(1005);
    vi.advanceTimersByTime(10_000);
    expect(sockets()).toBe(2);
    expect(net.current().error).toBeNull();
    expect(net.current().room).toBe(shown); // (the table it left, on screen until the new one is there)
  });

  it('a socket that opens only after the window has moved on says nothing, on it or on the socket that took its place', async () => {
    const net = await reload();
    net.join('ABCD', 'Ada');
    const old = last();
    net.join('WXYZ', 'Ada');
    last().open();
    old.open();
    expect(old.sent).toEqual([]);
    expect(last().sent.map((m) => m.t)).toEqual(['join', 'deck']);
  });

  it('a page loaded with a screen in the address (`?screen=`) opens a new table into it where testing is on, and asks it once: not again on a reload', async () => {
    vi.stubGlobal('document', fakeDocument());
    const testingAt = (code: string) => ({ ...at(code), room: roomOf(inPlay([0, 1], lcg(8)), 0, { code, testing: true }) });
    const screens = () => last().sent.filter((m) => m.t === 'screen');
    page.search = '?screen=paused&seated=5&busy';
    await reload();
    await asked.at(-1)!.answer({ build: null, testing: false });
    expect(sockets()).toBe(0); // testing off: it stays at home

    await reload();
    await asked.at(-1)!.answer({ build: null, testing: true });
    expect(sockets()).toBe(1);
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'create', name: 'You' });
    last().deliver(testingAt('ABCD'));
    expect(screens()).toEqual([{ t: 'screen', screen: 'paused', seated: 5, busy: true }]);
    expect(address()).toBe('?screen=paused&seated=5&busy=&room=ABCD');

    await reload(); // sits back down at it
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'ABCD' });
    last().deliver(testingAt('ABCD'));
    expect(screens()).toEqual([]);
  });

  it('a page loaded with a set-up code in the address (`?setup=`) opens a new table and asks it to be laid out so, where testing is on', async () => {
    vi.stubGlobal('document', fakeDocument());
    page.search = '?setup=10_nA*';
    await reload();
    await asked.at(-1)!.answer({ build: null, testing: true });
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'create', name: 'You' });
    last().deliver({ ...at('ABCD'), room: roomOf(inPlay([0, 1], lcg(8)), 0, { code: 'ABCD', testing: true }) });
    expect(last().sent.filter((m) => m.t === 'setup')).toEqual([{ t: 'setup', code: '10_nA*' }]);
  });
});

describe('a Nertz call', () => {
  /** A snapshot in which seat 1 has called, and this window (seat 0) has yet to say it heard. */
  const called = (rev: number, code = 'ABCD') => ({ t: 'state', rev, ack: -1, room: roomOf(table([{ nertz: 'C3', work: ['S5', 'H4'] }, {}], { status: { at: 'grace', calledBy: 1, unheard: [0], clock: 0 } }), 0, { code }) });
  /** The intents sent on the last line. */
  const intents = () => last().sent.flatMap((m) => (m.t === 'intent' ? [m.intent] : []));
  const HEARD = { k: 'heard' };
  beforeEach(() => void vi.useFakeTimers());

  it('is heard GRAB_MS after it first shows, once, however many snapshots come', async () => {
    await seated();
    last().deliver(called(1));
    vi.advanceTimersByTime(GRAB_MS - 1);
    last().deliver(called(2));
    expect(intents()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(intents()).toEqual([HEARD]);
    last().deliver(called(3)); // (sent before the server had our word)
    vi.advanceTimersByTime(5 * GRAB_MS);
    expect(intents()).toEqual([HEARD]);
  });

  it('a card can be taken up until then, stays in hand as the call is heard, and none can be after', async () => {
    const net = await seated();
    last().deliver(called(1));
    expect(net.playable({ k: 'draw' })).toBe(false);
    expect(net.send(hold('0:H4'))).toBe(true);
    vi.advanceTimersByTime(GRAB_MS);
    expect(intents()).toEqual([hold('0:H4'), HEARD]);
    expect(net.current().room!.game!.players[0]!.holding).toBe('0:H4');
    expect(net.send(hold('0:C3'))).toBe(false);
    expect(net.send(move('0:H4', work(0)))).toBe(true);
  });

  it('is not said to be heard when a play has said so', async () => {
    const net = await seated();
    last().deliver(called(1));
    net.send(hold('0:H4'));
    net.send(move('0:H4', work(0)));
    vi.advanceTimersByTime(GRAB_MS);
    expect(intents()).toEqual([hold('0:H4'), move('0:H4', work(0))]);
  });

  it('is said to be heard at once, with no more time for a card, when the server refused that play and waits still', async () => {
    const net = await seated();
    last().deliver(called(1));
    net.send(hold('0:H4'));
    net.send(move('0:H4', work(0)));
    vi.advanceTimersByTime(GRAB_MS);
    last().deliver({ ...called(2), ack: 2 });
    expect(intents().slice(2)).toEqual([HEARD]);
  });

  it('is not said to be heard in a round that came after it, whose own call has the whole wait', async () => {
    await seated();
    last().deliver(called(1));
    last().deliver(at('ABCD', 2));
    vi.advanceTimersByTime(GRAB_MS);
    expect(intents()).toEqual([]);
    last().deliver(called(3));
    vi.advanceTimersByTime(GRAB_MS / 2);
    last().deliver(at('ABCD', 4));
    last().deliver(called(5));
    vi.advanceTimersByTime(GRAB_MS - 1);
    expect(intents()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(intents()).toEqual([HEARD]);
  });

  it('a line that drops meanwhile takes the wait with it: the next says it, GRAB_MS after it shows the call', async () => {
    await seated();
    last().deliver(called(1));
    last().closed();
    vi.advanceTimersByTime(300);
    expect(sockets()).toBe(2);
    last().open();
    last().deliver(called(0));
    vi.advanceTimersByTime(GRAB_MS - 1);
    expect(intents()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(intents()).toEqual([HEARD]);
  });

  it('another table joined meanwhile has the whole wait of its own', async () => {
    const net = await seated();
    last().deliver(called(1));
    vi.advanceTimersByTime(GRAB_MS / 2);
    net.join('WXYZ', 'Ada');
    last().open();
    last().deliver(called(0, 'WXYZ'));
    vi.advanceTimersByTime(GRAB_MS - 1);
    expect(intents()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(intents()).toEqual([HEARD]);
  });
});

describe('a press on the stock with a group in flight', () => {
  const FLIGHT = 3 * STOCK_CARD_MS;
  const glideMs = () => Math.max(MOTION.move, MOTION.flip) * 1000;
  /** From here to the group's landing, a press is kept: the third card is off the stock. */
  const LATE = 2 * STOCK_CARD_MS;
  const draws = () => last().sent.filter((m) => m.t === 'intent' && (m.intent as Intent).k === 'draw').length;
  /** A window at a table in play, its stock `stock` cards deep, and the server's side of it: `answer` takes what the window has sent since, and sends it the table. */
  async function drawing(stock?: string, waste = '') {
    vi.useFakeTimers();
    const net = await reload();
    net.create('Ada');
    last().open();
    let game = table([{ waste, work: ['H4', 'S5'], ...(stock && { stock, rest: 0 }) }, {}]);
    const started = performance.now();
    const now = () => Math.round(performance.now() - started);
    let [rev, seq] = [0, -1];
    const answer = (extra: Partial<RoomView> = {}) => {
      for (const m of last().sent) {
        if (m.t !== 'intent' || (m.seq as number) <= seq) continue;
        seq = m.seq as number;
        const r = applyIntent(game, 0, m.intent as Intent, now());
        game = r.state;
      }
      last().deliver({ t: 'state', rev: rev++, ack: seq, room: roomOf(game, 0, { clock: { ms: now(), running: !extra.paused }, ...extra }) });
    };
    answer();
    /** As the table does (client/Table.tsx). */
    const press = () => net.pressStock();
    /** Somebody else plays, and the server sends the table. */
    const others = () => {
      const r = applyIntent(game, 1, { k: 'stuck', on: true }, now());
      if (!r.ok) throw new Error(r.reason);
      game = r.state;
      answer();
    };
    return { net, press, answer, others, mine: () => game.players[0]! };
  }

  it('is one more draw, however many presses, sent once the group lies on the waste, its glide over, and not before; and the server takes it', async () => {
    const { press, answer, mine } = await drawing();
    press();
    answer();
    expect(draws()).toBe(1);
    vi.advanceTimersByTime(LATE);
    press();
    press();
    press();
    vi.advanceTimersByTime(STOCK_CARD_MS + glideMs() - 1);
    expect(draws()).toBe(1);
    vi.advanceTimersByTime(2);
    expect(draws()).toBe(2);
    answer();
    expect(mine()).toMatchObject({ draw: { n: 3 }, waste: { length: 6 } });
    vi.advanceTimersByTime(10 * FLIGHT);
    expect(draws()).toBe(2);
  });

  it('is not kept in the first two thirds of the draw: a double-click is one draw', async () => {
    const { press, answer } = await drawing();
    press();
    answer();
    vi.advanceTimersByTime(100);
    press();
    vi.advanceTimersByTime(LATE - 101);
    press(); // (just before the third card is off)
    vi.advanceTimersByTime(10 * FLIGHT);
    expect(draws()).toBe(1);
  });

  it('is kept while the group glides onto the waste, and goes once it lies there', async () => {
    const { press, answer } = await drawing();
    press();
    answer();
    vi.advanceTimersByTime(FLIGHT + 10);
    press();
    expect(draws()).toBe(1);
    vi.advanceTimersByTime(glideMs() - 11);
    expect(draws()).toBe(1);
    vi.advanceTimersByTime(2);
    expect(draws()).toBe(2);
  });

  it('waits out the glide though somebody else plays in it, and the server has the group down', async () => {
    const { net, press, answer, others, mine } = await drawing();
    press();
    answer();
    vi.advanceTimersByTime(LATE);
    press();
    vi.advanceTimersByTime(STOCK_CARD_MS + 20);
    others();
    expect(mine().draw).toMatchObject({ n: 3 });
    expect(net.current().room!.game!.players[0]!.waste.some(isHidden)).toBe(false); // (down here too, and gliding)
    press();
    expect(draws()).toBe(1);
    vi.advanceTimersByTime(glideMs() - 21);
    expect(draws()).toBe(1);
    vi.advanceTimersByTime(2);
    expect(draws()).toBe(2);
    answer();
    expect(mine()).toMatchObject({ draw: { n: 3 }, waste: { length: 6 } });
  });

  it('on the empty stock turns the waste over at once when the card just turned up was taken up and put back as it glided: it lies there', async () => {
    const { net, press, answer, mine } = await drawing('D2 S3 D4');
    press();
    answer();
    vi.advanceTimersByTime(FLIGHT + 100); // (gliding)
    expect(net.send(hold(mine().waste.at(-1)!.id))).toBe(true);
    answer();
    vi.advanceTimersByTime(10);
    expect(net.send({ k: 'release' })).toBe(true);
    answer();
    press();
    expect(draws()).toBe(2);
    answer();
    expect(mine()).toMatchObject({ stock: { length: 3 }, waste: [] });
  });

  it('stays asked for though a card of a work pile is taken up meanwhile: the next group is dealt with that card in hand', async () => {
    const { net, press, answer, mine } = await drawing();
    press();
    answer();
    vi.advanceTimersByTime(LATE);
    press();
    vi.advanceTimersByTime(50);
    expect(net.send(hold('0:S5'))).toBe(true);
    answer();
    vi.advanceTimersByTime(STOCK_CARD_MS + glideMs());
    expect(draws()).toBe(2);
    answer();
    expect(mine()).toMatchObject({ holding: '0:S5', waste: { length: 6 } });
  });

  it('is forgotten when you take up the card just turned up, before it has gone', async () => {
    const { net, press, answer, mine } = await drawing();
    press();
    answer();
    vi.advanceTimersByTime(LATE);
    press();
    vi.advanceTimersByTime(STOCK_CARD_MS + 20);
    const top = mine().waste.at(-1)!.id;
    expect(net.send(hold(top))).toBe(true);
    answer();
    vi.advanceTimersByTime(2 * FLIGHT);
    expect(draws()).toBe(1);
    expect(mine().holding).toBe(top);
  });

  it('is forgotten when the draw is called off, the round is paused, or the line drops', async () => {
    const { net, press, answer } = await drawing(undefined, 'C3');
    press();
    answer();
    vi.advanceTimersByTime(LATE);
    press();
    expect(net.send(hold('0:C3'))).toBe(true); // the card under the group: the draw is off
    answer();
    vi.advanceTimersByTime(2 * FLIGHT);
    expect(draws()).toBe(1);
    net.send({ k: 'release' });
    press();
    answer();
    vi.advanceTimersByTime(LATE);
    press();
    answer({ paused: { by: 'player', id: 1 } });
    answer();
    vi.advanceTimersByTime(2 * FLIGHT);
    expect(draws()).toBe(2);
    press();
    answer();
    vi.advanceTimersByTime(LATE);
    press();
    last().closed();
    vi.advanceTimersByTime(300);
    expect(sockets()).toBe(2);
    last().open();
    answer(); // the same group, in flight yet
    vi.advanceTimersByTime(2 * FLIGHT);
    expect(draws()).toBe(0);
  });

  it('with reduced motion, no glide to wait for, goes as the group comes down, and is one draw though you press again just before', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }));
    const { press, answer } = await drawing();
    press();
    answer();
    vi.advanceTimersByTime(LATE);
    press();
    vi.advanceTimersByTime(STOCK_CARD_MS); // (down here, and the queued draw due a moment later)
    expect(draws()).toBe(1);
    press();
    vi.advanceTimersByTime(1);
    expect(draws()).toBe(2);
    answer();
    vi.advanceTimersByTime(LATE);
    expect(draws()).toBe(2);
    press();
    vi.advanceTimersByTime(STOCK_CARD_MS + 1);
    expect(draws()).toBe(3);
  });

  it('is forgotten when you stand up, and not when you stand somebody else up', async () => {
    const { net, press, answer } = await drawing();
    press();
    answer();
    vi.advanceTimersByTime(LATE);
    press();
    net.sit(false);
    vi.advanceTimersByTime(2 * FLIGHT);
    expect(draws()).toBe(1);
    press();
    answer();
    vi.advanceTimersByTime(LATE);
    press();
    net.sit(false, 1);
    vi.advanceTimersByTime(2 * FLIGHT);
    expect(draws()).toBe(3);
  });

  it('is none when that group was the last of the stock: the waste is not turned over for it', async () => {
    const { press, answer } = await drawing('D2 S3 D4');
    press();
    answer();
    vi.advanceTimersByTime(LATE);
    press();
    vi.advanceTimersByTime(STOCK_CARD_MS);
    press(); // (nor while it glides)
    vi.advanceTimersByTime(2 * FLIGHT);
    expect(draws()).toBe(1);
    press();
    expect(draws()).toBe(2);
  });
});

describe('a line that dies without a word', () => {
  /** What the window listens for, on `window` and `document`, by event. */
  let on: Map<string, () => void>;
  beforeEach(() => {
    on = new Map();
    const listen = (event: string, fn: () => void) => void on.set(event, fn);
    vi.stubGlobal('window', { addEventListener: listen });
    vi.stubGlobal('document', fakeDocument({ addEventListener: listen }));
  });
  const pings = () => last().sent.filter((m) => m.t === 'ping').length;

  it('the window asks every few seconds, and a line that answers stays up however quiet the table is', async () => {
    vi.useFakeTimers();
    const net = await seated();
    const socket = last();
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(5_000);
      socket.deliver({ t: 'pong' });
    }
    expect(pings()).toBe(10);
    expect(sockets()).toBe(1);
    expect(net.current().status).toBe('online');
  });

  it('a line that is busy anyway is not asked: whatever comes down it says it is up', async () => {
    vi.useFakeTimers();
    const net = await seated();
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(1_000);
      last().deliver({ t: 'drag', seat: 1, id: 'S1', w: 0.5, h: [1, 1], p: [0.1, 0.2] });
    }
    expect(pings()).toBe(0);
    expect(sockets()).toBe(1);
    expect(net.current().status).toBe('online');
  });

  it('a line that has said nothing at all for a while is taken for dead: the window reconnects to its table and is let back in', async () => {
    vi.useFakeTimers();
    const net = await seated();
    const dead = last();
    vi.advanceTimersByTime(14_000);
    expect(net.current()).toMatchObject({ status: 'online' }); // (not yet)
    vi.advanceTimersByTime(2_000);
    expect(dead.shut).toBe(true);
    expect(net.current()).toMatchObject({ status: 'reconnecting', room: { code: 'ABCD' } });
    vi.advanceTimersByTime(300);
    expect(sockets()).toBe(2);
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'ABCD', name: 'Ada' });
    dead.closed(); // its close, at last, changes nothing
    expect(sockets()).toBe(2);
    last().deliver(at('ABCD'));
    expect(net.current().status).toBe('online');
  });

  it('back on the network, or in front: an open line has a moment to answer, and one that does not is dropped at once', async () => {
    vi.useFakeTimers();
    const net = await seated();
    on.get('online')!();
    expect(pings()).toBe(1);
    vi.advanceTimersByTime(1_000);
    last().deliver({ t: 'pong' });
    vi.advanceTimersByTime(3_000);
    expect(sockets()).toBe(1); // it answered

    on.get('visibilitychange')!();
    vi.advanceTimersByTime(3_000);
    expect(net.current().status).toBe('reconnecting'); // it did not
  });

  it('back on the network while waiting out a retry: it goes now', async () => {
    vi.useFakeTimers();
    await seated();
    for (let i = 0; i < 5; i++) {
      last().closed();
      vi.advanceTimersByTime(5_000);
    }
    const n = sockets();
    last().closed();
    on.get('online')!();
    expect(sockets()).toBe(n + 1);
  });

  it('with the ping shown, the window asks even a busy line, times each answer by the clock its ping carried, and forgets the time when the line drops', async () => {
    vi.useFakeTimers();
    const net = await seated();
    const { setPrefs } = await import('./prefs');
    const rtt = net.rttNow;
    setPrefs({ ping: true });
    expect(pings()).toBe(1); // at once, not at the next look
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(5_000);
      last().deliver({ t: 'drag', seat: 1, id: 'S1', w: 0.5, h: [1, 1], p: [0.1, 0.2] });
    }
    expect(pings()).toBe(4);
    const ping = last().sent.filter((m) => m.t === 'ping').at(-1)!;
    expect(typeof ping.at).toBe('number');
    last().deliver({ t: 'pong', at: (ping.at as number) - 30 });
    expect(rtt()).toBeGreaterThanOrEqual(30);
    expect(rtt()).toBeLessThan(40);
    last().deliver({ t: 'pong' }); // (an answer to a ping that carried no clock times nothing)
    expect(rtt()).toBeGreaterThanOrEqual(30);
    last().closed();
    expect(rtt()).toBeNull();
  });

  it('the time shown counts up while a ping is out longer than the last reading, and is the real time again once it is answered', async () => {
    vi.useFakeTimers();
    const net = await seated();
    expect(net.rttShown(null, 100, 500)).toBeNull();
    expect(net.rttShown(80, null, 500)).toEqual({ ms: 80, late: false });
    expect(net.rttShown(80, 450, 500)).toEqual({ ms: 80, late: false }); // (out 50: not yet longer than the last)
    expect(net.rttShown(80, 100, 500)).toEqual({ ms: 400, late: true });
    net.pingNow();
    vi.advanceTimersByTime(1000);
    net.pingNow();
    const [first, second] = last().sent.filter((m) => m.t === 'ping').map((m) => m.at as number);
    expect(net.unansweredNow()).toBe(first);
    last().deliver({ t: 'pong', at: first! });
    expect(net.unansweredNow()).toBe(second); // (the next still out counts on)
    last().deliver({ t: 'pong', at: second! });
    expect(net.unansweredNow()).toBeNull();
    net.pingNow();
    expect(net.unansweredNow()).not.toBeNull();
    last().closed();
    expect(net.unansweredNow()).toBeNull();
  });

  it('for a report: one ping when asked, the pings of the last minute, and each time the line went down, however many tries it took to get back', async () => {
    vi.useFakeTimers();
    const net = await seated();
    expect(net.lineNow()).toEqual({ reconnects: 0 }); // no recent pings
    net.pingNow();
    expect(pings()).toBe(1);
    const pong = (ms: number) => last().deliver({ t: 'pong', at: performance.now() - ms });
    pong(40);
    pong(100);
    pong(70);
    const now = performance.now();
    expect(net.lineNow(now)).toEqual({ ping: 70, pings: { min: 40, avg: 70, max: 100, n: 3 }, reconnects: 0 });

    // Down, two tries failing, and back: once. The pings outlive the line; the time now does not.
    last().closed();
    vi.advanceTimersByTime(300);
    last().closed();
    vi.advanceTimersByTime(600);
    last().open();
    last().deliver(at('ABCD'));
    expect(net.lineNow(now)).toEqual({ pings: { min: 40, avg: 70, max: 100, n: 3 }, reconnects: 1 });
    expect(net.lineNow(now + 60_000)).toEqual({ reconnects: 1 });
  });

  it('leaving stops the asking', async () => {
    vi.useFakeTimers();
    const net = await seated();
    net.leave();
    const sent = last().sent.length;
    vi.advanceTimersByTime(60_000);
    expect(last().sent).toHaveLength(sent);
    expect(sockets()).toBe(1);
  });
});

describe("this window's session", () => {
  it('a reload while at the table sits back down at it, under the same name, and says it is rejoining until it is seated (nothing of home meanwhile)', async () => {
    await seated();
    expect(address()).toBe('?room=ABCD');
    const before = sockets();
    const net = await reload();
    expect(sockets()).toBe(before + 1);
    expect(net.current()).toMatchObject({ status: 'rejoining' });
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'ABCD', name: 'Ada' });
    last().deliver(at('ABCD'));
    expect(net.current()).toMatchObject({ status: 'online' });
  });

  it('names the table in the address beside whatever else is there (a set-up deal), and takes only the table out when it goes', async () => {
    page.search = '?deal=aces';
    const net = await seated();
    expect(address()).toBe('?deal=aces&room=ABCD');
    net.leave();
    expect(address()).toBe('?deal=aces');
  });

  it.each([
    ['sent away by whoever deals', 'You were removed from the table by the host.'],
    ['the table joined in another window', 'Joined the table in another window.'],
  ])('%s: the window goes home, says why, does not come back by itself, and a reload stays at home', async (_, reason) => {
    vi.useFakeTimers();
    const net = await seated();
    last().closed(CLOSE_OVER, reason);
    expect(net.current()).toEqual({ status: 'idle', down: null, room: null, now: 0, glides: new Map(), error: reason, offline: false });
    expect(address()).toBe('');
    const before = sockets();
    vi.advanceTimersByTime(10_000);
    expect(sockets()).toBe(before);
    await reload();
    expect(sockets()).toBe(before); // nobody asked to sit down anywhere
  });

  it('sent away, the window may still sit down at that table again when its player asks to', async () => {
    const net = await seated();
    last().closed(CLOSE_OVER, 'You were removed from the table by the host.');
    net.join('ABCD', 'Ada');
    expect(net.current()).toEqual({ status: 'connecting', down: null, room: null, now: 0, glides: new Map(), error: null, offline: false });
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'ABCD', name: 'Ada' });
    last().deliver(at('ABCD'));
    expect(net.current()).toMatchObject({ status: 'online', room: { code: 'ABCD' } });
    expect(address()).toBe('?room=ABCD');
  });

  it('refused at the table an invite names: home, told why, and neither the window nor a reload tries again', async () => {
    vi.useFakeTimers();
    page.search = '?room=ZZZZ';
    let net = await reload();
    expect(sockets()).toBe(0); // an invite is not a seat: it is for the form on the home page
    expect(address()).toBe('?room=ZZZZ');
    net.join('ZZZZ', 'Ada');
    last().open();
    last().closed(CLOSE_OVER, 'Table ZZZZ not found.');
    expect(net.current()).toMatchObject({ status: 'idle', room: null, error: expect.stringMatching(/Table ZZZZ not found/) });
    vi.advanceTimersByTime(10_000);
    expect(sockets()).toBe(1);
    net = await reload();
    expect(sockets()).toBe(1);
    expect(net.current().status).toBe('idle');
  });

  it('leaving ends it as well, and says so to the table', async () => {
    const net = await seated();
    net.leave();
    expect(last().sent.at(-1)).toEqual({ t: 'leave' });
    expect(last().shut).toBe(true);
    expect(net.current()).toEqual({ status: 'idle', down: null, room: null, now: 0, glides: new Map(), error: null, offline: false });
    expect(address()).toBe('');
    const before = sockets();
    await reload();
    expect(sockets()).toBe(before);
  });

  it('leaving while reconnecting calls the retry off: the table sat down at next has the one socket', async () => {
    vi.useFakeTimers();
    const net = await seated();
    last().closed();
    expect(net.current().status).toBe('reconnecting');
    net.leave();
    expect(net.current()).toEqual({ status: 'idle', down: null, room: null, now: 0, glides: new Map(), error: null, offline: false });
    net.join('WXYZ', 'Ada');
    vi.advanceTimersByTime(10_000);
    expect(sockets()).toBe(2);
  });

  it('a seat is kept only from the first snapshot: a reload while still being let in, or with another table in the address, lands at home', async () => {
    page.search = '?room=WXYZ';
    const net = await reload();
    net.join('WXYZ', 'Ada');
    last().open();
    await reload(); // not taken in yet
    expect(sockets()).toBe(1);

    await seated();
    page.search = '?room=QRST'; // someone's link, opened in this window
    const before = sockets();
    await reload();
    expect(sockets()).toBe(before);
  });
});

describe('a window that plays offline', () => {
  /** A page whose settings say offline: its table is its own (client/local.ts), told of only later. */
  async function offline(): Promise<{ net: typeof import('./net'); prefs: typeof import('./prefs') }> {
    const net = await reload();
    const prefs = await import('./prefs');
    prefs.setPrefs({ offline: true });
    return { net, prefs };
  }
  const told = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };

  it('a page loaded with the settings saying offline asks the server nothing, not even its build', async () => {
    vi.stubGlobal('document', fakeDocument());
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ offline: true }), setItem: () => {} });
    const net = await reload();
    expect(net.current().offline).toBe(true);
    expect(sockets()).toBe(0);
    expect(asked).toEqual([]);
  });

  it('times no ping at a table of its own, the time shown or not: there is no line to the server', async () => {
    const { net, prefs } = await offline();
    prefs.setPrefs({ ping: true });
    net.create('Ada');
    await told();
    expect(net.current().status).toBe('online');
    expect(net.rttNow()).toBeNull();
  });

  it('is offline as its settings say while it is at no table', async () => {
    const { net, prefs } = await offline();
    expect(net.current()).toMatchObject({ status: 'idle', offline: true });
    prefs.setPrefs({ offline: false });
    expect(net.current().offline).toBe(false);
  });

  it('opens a table of its own with no socket: seated at once, nobody else at it, with nothing in the address and nothing kept for a reload', async () => {
    const { net } = await offline();
    net.create('Ada');
    await told();
    expect(sockets()).toBe(0);
    const { status, room, error } = net.current();
    expect({ status, error }).toEqual({ status: 'online', error: null });
    expect(room!.players.map((p) => p.bot ?? p.name)).toEqual(['Ada']);
    expect(address()).toBe('');
    expect(storage.has('nertz.seat')).toBe(false);
    // What it does at the table goes to the table: alone, there is no deal; a bot, and there is.
    net.start();
    await told();
    expect(net.current().room).toMatchObject({ phase: 'lobby' });
    net.addBot('fast');
    net.start();
    await told();
    expect(net.current().room).toMatchObject({ phase: 'playing', round: 1 });
    expect(net.current().room!.players.map((p) => p.bot ?? p.name)).toEqual(['Ada', 'fast']);
    net.leave();
  });

  it('a table is offline or not as it was opened, whatever the settings say since; leaving it, the window is as they say', async () => {
    const { net, prefs } = await offline();
    net.create('Ada');
    await told();
    prefs.setPrefs({ offline: false });
    expect(net.current()).toMatchObject({ status: 'online', offline: true });
    net.leave();
    expect(net.current()).toEqual({ status: 'idle', down: null, room: null, now: 0, glides: new Map(), error: null, offline: false });
    expect(sockets()).toBe(0);

    net.create('Ada');
    last().open();
    last().deliver(at('ABCD'));
    prefs.setPrefs({ offline: true });
    expect(net.current()).toMatchObject({ status: 'online', room: { code: 'ABCD' }, offline: false });
    net.leave();
    expect(net.current().offline).toBe(true);
  });

  it('Offline switched on while a new table cannot be reached: the window gives that table up, and is offline at once', async () => {
    vi.useFakeTimers();
    const net = await reload();
    const prefs = await import('./prefs');
    net.create('Ada');
    last().closed(); // no server to be had
    await vi.advanceTimersByTimeAsync(3000);
    expect(net.current()).toMatchObject({ status: 'reconnecting', down: { why: 'lost' }, room: null, error: null, offline: false });
    const tried = sockets();
    prefs.setPrefs({ offline: true });
    expect(net.current()).toEqual({ status: 'idle', down: null, room: null, now: 0, glides: new Map(), error: null, offline: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets()).toBe(tried); // (and it has stopped trying)
    net.create('Ada');
    await vi.advanceTimersByTimeAsync(0);
    expect(net.current()).toMatchObject({ status: 'online', offline: true, room: { phase: 'lobby' } });
    expect(sockets()).toBe(tried);
    net.leave();
  });

  it('only the switch itself gives a table up: some other setting changed while on the way to one changes nothing', async () => {
    const net = await reload();
    const prefs = await import('./prefs');
    net.join('WXYZ', 'Ada');
    prefs.setPrefs({ muted: true });
    expect(net.current()).toMatchObject({ status: 'connecting', offline: false });
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'WXYZ' });
  });

  it('a table that is there already is the server\'s, whatever the settings say: a reload sits back down at it, and one come to by its code is come to', async () => {
    const net = await seated();
    const prefs = await import('./prefs');
    prefs.setPrefs({ offline: true }); // (another window of this browser switched it on)
    expect(net.current()).toMatchObject({ status: 'online', room: { code: 'ABCD' }, offline: false });
    // The reload: the page's script anew, with the settings as they are kept.
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ offline: true }), setItem: () => {} });
    const before = sockets();
    const again = await reload();
    expect((await import('./prefs')).getPrefs().offline).toBe(true);
    expect(sockets()).toBe(before + 1);
    expect(again.current()).toMatchObject({ status: 'rejoining', offline: false });
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'ABCD', name: 'Ada' });
    last().deliver(at('ABCD'));
    expect(again.current()).toMatchObject({ status: 'online', room: { code: 'ABCD' }, offline: false, error: null });
    expect(address()).toBe('?room=ABCD');
    again.leave();
    expect(again.current().offline).toBe(true);
    // Come to by its code (a link someone sent), with Offline on: the server's table still.
    again.join('WXYZ', 'Ada');
    expect(sockets()).toBe(before + 2);
    expect(again.current()).toMatchObject({ status: 'connecting', offline: false });
  });

  it('a link to a table opened with the settings saying Offline: the address names it at home, nothing is asked of the server until Play online, and then its code is joined there', async () => {
    page.search = '?room=WXYZ';
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ offline: true }), setItem: () => {} });
    const net = await reload();
    const { roomInUrl } = await import('./address');
    expect(net.current()).toMatchObject({ status: 'idle', room: null, offline: true });
    expect(roomInUrl()).toBe('WXYZ'); // (what client/Home.tsx shows in the join field, Join waiting for Play online)
    expect(sockets()).toBe(0);
    (await import('./actions')).press('online', null); // (the globe beside Join, as the menu's Play online)
    expect((await import('./prefs')).getPrefs().offline).toBe(false);
    expect(net.current()).toMatchObject({ status: 'idle', room: null, offline: false });
    net.join(roomInUrl(), 'Ada');
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'WXYZ', name: 'Ada' });
    last().deliver(at('WXYZ'));
    expect(net.current()).toMatchObject({ status: 'online', room: { code: 'WXYZ' }, offline: false, error: null });
  });

  it('Offline pressed while the table a reload went back to cannot be reached, the settings saying offline already: the window gives the table up, and is offline', async () => {
    vi.useFakeTimers();
    // The page loads as a window that was at ABCD left it, with the settings as they are kept.
    storage.set('nertz.seat', JSON.stringify({ room: 'ABCD', name: 'Ada' }));
    page.search = '?room=ABCD';
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ offline: true }), setItem: () => {} });
    const net = await reload();
    expect(net.current()).toMatchObject({ status: 'rejoining', offline: false });
    const prefs = await import('./prefs');
    last().closed(); // no server to be had
    await vi.advanceTimersByTimeAsync(3000);
    expect(net.current()).toMatchObject({ status: 'reconnecting', room: null, offline: false });
    const tried = sockets();
    prefs.setPrefs({ offline: true }); // (what the settings said already: the window did not have it so)
    expect(net.current()).toEqual({ status: 'idle', down: null, room: null, now: 0, glides: new Map(), error: null, offline: true });
    expect(address()).toBe('');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets()).toBe(tried);
    net.create('Ada');
    await vi.advanceTimersByTimeAsync(0);
    expect(net.current()).toMatchObject({ status: 'online', offline: true, room: { phase: 'lobby' } });
    net.leave();
  });

  it('there is no standing up from a table of its own, to watch or for now; at one others can come to, there is', async () => {
    vi.useFakeTimers();
    const { net, prefs } = await offline();
    const actions = await import('./actions');
    net.create('Ada');
    await vi.advanceTimersByTimeAsync(0);
    net.addBot('medium');
    net.start();
    await vi.advanceTimersByTimeAsync(5000);
    net.go();
    await vi.advanceTimersByTimeAsync(5000);
    const room = net.current().room!;
    expect(room.game!.status.at).toBe('play');
    expect(net.reach().others).toBe(false);
    expect(actions.standing(room)).toBeNull();
    expect(actions.tableActions(room).map((a) => a.id)).toEqual(['pause', 'vote', 'redeal', 'leave']);
    // (And the lone human's vote is not counted out loud.)
    expect(actions.tableActions(room).find((a) => a.id === 'vote')).toEqual({ id: 'vote', label: 'End round', on: false });
    net.leave();
    prefs.setPrefs({ offline: false });
    expect(net.reach().others).toBe(true);
    expect(actions.tableActions(room).map((a) => a.id)).toContain('stand');
  });

  it("leaves someone's link in the address alone, and a reload lands at home", async () => {
    page.search = '?room=WXYZ';
    const { net } = await offline();
    net.create('Ada');
    await told();
    expect(address()).toBe('?room=WXYZ');
    net.leave();
    expect(address()).toBe('?room=WXYZ');
    await reload();
    expect(sockets()).toBe(0);
  });

  it('its line never drops: however long the window was frozen in the background, and whatever it is told of the network, the table is there', async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    const listen = (type: string, fn: () => void) => void listeners.set(type, fn);
    vi.stubGlobal('window', { addEventListener: listen });
    vi.stubGlobal('document', fakeDocument({ addEventListener: listen }));
    const { net } = await offline();
    net.create('Ada');
    await vi.advanceTimersByTimeAsync(0);
    const code = net.current().room!.code;
    const before = asked.length; // (the page asked the server's build as it loaded, before the settings said offline)
    vi.setSystemTime(Date.now() + 60 * 60_000); // (frozen: the clock went on, and no timer ran)
    await vi.advanceTimersByTimeAsync(60_000);
    listeners.get('online')!();
    listeners.get('visibilitychange')!();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(net.current()).toMatchObject({ status: 'online', error: null, room: { code } });
    expect(sockets()).toBe(0);
    expect(asked.length).toBe(before);
    net.leave();
  });

  it('a round at its table is paused when the window is left (another tab, the screen off), and waits to be resumed; a table others are at is not', async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    const listen = (type: string, fn: () => void) => void listeners.set(type, fn);
    const doc = fakeDocument({ addEventListener: listen });
    vi.stubGlobal('window', { addEventListener: listen });
    vi.stubGlobal('document', doc);
    const { net, prefs } = await offline();
    net.create('Ada');
    await vi.advanceTimersByTimeAsync(0);
    net.addBot('medium');
    net.start();
    await vi.advanceTimersByTimeAsync(5000);
    net.go();
    await vi.advanceTimersByTimeAsync(5000);
    expect(net.current().room).toMatchObject({ phase: 'playing', paused: null, game: { status: { at: 'play' } } });
    doc.visibilityState = 'hidden';
    listeners.get('visibilitychange')!();
    await vi.advanceTimersByTimeAsync(0);
    const me = net.current().room!.me;
    expect(net.current().room!.paused).toEqual({ by: 'player', id: me });
    const stood = JSON.stringify(net.current().room!.game);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    doc.visibilityState = 'visible';
    listeners.get('visibilitychange')!();
    await vi.advanceTimersByTimeAsync(1000);
    expect(JSON.stringify(net.current().room!.game)).toBe(stood); // (no bot played a card meanwhile)
    net.pause(false);
    await vi.advanceTimersByTimeAsync(START_MS); // (the count back in)
    expect(net.current().room!.paused).toBeNull();
    net.leave();

    // Left before the round is live (the cards dealt, "1, 2, 3" being said): paused as soon as it is.
    net.create('Ada');
    await vi.advanceTimersByTimeAsync(0);
    net.addBot('medium');
    net.start();
    await vi.advanceTimersByTimeAsync(5000);
    net.go();
    doc.visibilityState = 'hidden';
    listeners.get('visibilitychange')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(net.current().room).toMatchObject({ paused: null, game: { status: { at: 'countdown' } } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(net.current().room).toMatchObject({ paused: { by: 'player', id: net.current().room!.me }, game: { status: { at: 'play' } } });
    const lay = JSON.stringify(net.current().room!.game);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(JSON.stringify(net.current().room!.game)).toBe(lay);
    doc.visibilityState = 'visible';
    listeners.get('visibilitychange')!();
    net.leave();

    prefs.setPrefs({ offline: false });
    net.create('Ada');
    last().open();
    last().deliver(at('ABCD'));
    const before = last().sent.length;
    doc.visibilityState = 'hidden';
    listeners.get('visibilitychange')!();
    expect(last().sent.slice(before)).toEqual([]);
  });
});

describe('Play offline and Play online, in the menu', () => {
  const told = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const ids = (actions: typeof import('./actions'), net: typeof import('./net')) => actions.actionsAt(net.current().room).map((a) => a.id);

  it('at no table there is the one that is not so now, and it changes the settings', async () => {
    const net = await reload();
    const prefs = await import('./prefs');
    const actions = await import('./actions');
    expect(ids(actions, net)).toEqual(['offline']);
    actions.press('offline', null);
    expect(prefs.getPrefs().offline).toBe(true);
    expect(net.current()).toMatchObject({ status: 'idle', offline: true });
    expect(ids(actions, net)).toEqual(['online']);
    actions.press('online', null);
    expect(prefs.getPrefs().offline).toBe(false);
    expect(net.current()).toMatchObject({ status: 'idle', offline: false });
  });

  it('Play online is not open while the browser has no network: there, not to be pressed, and open again once it is back; Play offline always is', async () => {
    const heard = new Map<string, () => void>();
    const browser = { onLine: false };
    vi.stubGlobal('navigator', browser);
    const listen = (e: string, l: () => void) => void heard.set(e, l);
    vi.stubGlobal('window', { addEventListener: listen });
    vi.stubGlobal('document', fakeDocument({ addEventListener: listen }));
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ offline: true }), setItem: () => {} });
    const net = await reload();
    const prefs = await import('./prefs');
    const actions = await import('./actions');
    expect(net.connected()).toBe(false);
    expect(actions.actionsAt(null)).toEqual([{ id: 'online', label: 'Play online', coming: true, why: 'No connection' }]);
    expect(actions.openAction(null, 'online')).toBeUndefined();
    actions.press('online', null);
    expect(prefs.getPrefs().offline).toBe(true);
    expect(net.current()).toMatchObject({ status: 'idle', offline: true });

    // The same in the lobby of a table of the window's own.
    net.create('Ada');
    await told();
    expect(actions.actionsAt(net.current().room).find((a) => a.id === 'online')).toMatchObject({ coming: true });
    actions.press('online', net.current().room);
    expect(net.current()).toMatchObject({ offline: true, room: { phase: 'lobby' } });
    expect(sockets()).toBe(0);
    net.leave();

    // The network is back: the browser says so, and it is open.
    browser.onLine = true;
    heard.get('online')!();
    expect(net.connected()).toBe(true);
    expect(actions.actionsAt(null)).toEqual([{ id: 'online', label: 'Play online' }]);
    actions.press('online', null);
    expect(prefs.getPrefs().offline).toBe(false);

    // And gone again: Play offline is what a window online is offered, and is open whatever the network.
    browser.onLine = false;
    heard.get('offline')!();
    expect(net.connected()).toBe(false);
    expect(actions.actionsAt(null)).toEqual([{ id: 'offline', label: 'Play offline' }]);
    actions.press('offline', null);
    expect(prefs.getPrefs().offline).toBe(true);
  });

  it('Play offline where a new table cannot be reached gives that table up', async () => {
    vi.useFakeTimers();
    const net = await reload();
    net.create('Ada');
    expect(net.current().down).toBeNull(); // (still asking)
    last().closed();
    expect(net.current()).toMatchObject({ room: null, down: { why: 'lost' } });
    net.playOffline();
    expect(net.current()).toEqual({ status: 'idle', down: null, room: null, now: 0, glides: new Map(), error: null, offline: true });
  });

  it('Play online in the lobby of an offline table: that table is left, and the server asked for one with the same bots; once it has dealt there is neither', async () => {
    const net = await reload();
    const prefs = await import('./prefs');
    const actions = await import('./actions');
    prefs.setPrefs({ offline: true });
    net.create('Ada');
    await told();
    net.addBot('medium');
    net.addBot('medium');
    net.addBot('fast');
    await told();
    const bots = net.current().room!.players.filter((p) => p.bot);
    net.nameBot(bots[0]!.seat!, 'Bot Zed');
    net.botBack(bots[1]!.seat!, { k: 'own', back: 'plain' });
    await told();
    expect(ids(actions, net)).toEqual(['online', 'leave']);
    const company = net.current().room!.players.flatMap((p) => (p.bot ? [{ t: 'addBot', level: p.bot, name: p.name, backs: p.look.backs }] : []));
    expect(company.map((b) => b.level).sort()).toEqual(['fast', 'medium', 'medium']);
    expect(company.map((b) => b.name)).toContain('Bot Zed');

    const lobby = net.current().room;
    const shown: (string | null)[] = [];
    const unheard = net.subscribe(() => shown.push(net.current().room?.code ?? null));
    const was = net.current();
    actions.press('online', lobby);
    expect(prefs.getPrefs().offline).toBe(false);
    // Nothing of the switch shows until the server's table is there: the offline lobby as it was, never the home page.
    expect(net.current()).toBe(was);
    expect(sockets()).toBe(1);
    last().open();
    expect(last().sent.filter((m) => m.t !== 'deck')).toEqual([expect.objectContaining({ t: 'create', name: 'Ada' }), ...company]);
    last().deliver(at('ABCD'));
    expect(net.current()).toMatchObject({ status: 'online', offline: false, room: { code: 'ABCD' } });
    expect(shown).not.toContain(null);
    unheard();
    expect(address()).toBe('?room=ABCD'); // (kept for a reload from its first snapshot, as any table of the server's)
    // A line that drops and comes back sits down again: nobody is seated twice.
    last().closed();
    net.leave();

    // Dealt, an offline table has neither; nor on its score sheet.
    prefs.setPrefs({ offline: true });
    net.create('Ada');
    await told();
    net.addBot('medium');
    net.start();
    await told();
    expect(net.current().room).toMatchObject({ phase: 'playing' });
    expect(ids(actions, net)).not.toContain('online');
    expect(ids(actions, net)).not.toContain('offline');
    const before = sockets();
    net.playOnline();
    await told();
    expect(net.current()).toMatchObject({ offline: true, room: { phase: 'playing' } });
    expect(sockets()).toBe(before);
    expect(net.returnable({ ...net.current().room!, phase: 'results' })).toBe(false);
    net.leave();
  });

  it('Play online where the server cannot be reached: the offline table goes with the line, and the window is home, told so', async () => {
    const net = await reload();
    const prefs = await import('./prefs');
    prefs.setPrefs({ offline: true });
    net.create('Ada');
    await told();
    const was = net.current();
    net.playOnline();
    expect(net.current()).toBe(was);
    last().closed();
    expect(net.current()).toEqual({ status: 'reconnecting', down: { since: expect.any(Number), why: 'lost' }, room: null, now: 0, glides: new Map(), error: null, offline: false });
    net.playOffline();
    expect(net.current()).toEqual({ status: 'idle', down: null, room: null, now: 0, glides: new Map(), error: null, offline: true });
  });
});

describe("a table of the server's where nobody else is but bots", () => {
  it('stays the server\'s: its line lost, the window goes on trying the server, whatever the settings come to say, and Play offline is not offered at it', async () => {
    vi.useFakeTimers();
    const net = await reload();
    const prefs = await import('./prefs');
    const actions = await import('./actions');
    net.create('Ada');
    last().open();
    const room = roomOf(inPlay([0, 1, 2], lcg(8)), 0);
    last().deliver({ t: 'state', rev: 0, ack: -1, room: { ...room, players: room.players.map((p) => (p.id === 0 ? p : { ...p, bot: 'fast' as const })) } });
    expect(actions.tableActions(net.current().room!).map((a) => a.id)).toEqual(['pause', 'vote', 'redeal', 'stand', 'leave']);
    last().closed();
    expect(net.current()).toMatchObject({ status: 'reconnecting', down: { why: 'lost' }, offline: false, room: { code: 'ABCD' } });
    expect(actions.openAction(net.current().room, 'offline')).toBeUndefined();
    prefs.setPrefs({ offline: true }); // (Offline switched on in another window)
    await vi.advanceTimersByTimeAsync(10_000);
    expect(net.current()).toMatchObject({ status: 'reconnecting', offline: false, room: { code: 'ABCD' } });
    expect(last().sent).toEqual([]); // (still trying the server)
    net.leave();
  });
});

describe("a page that is not the server's build", () => {
  /** Two builds: the one this page is, and one the server has been put up with since (an icon alone may have changed). */
  const OLD = '0123456789abcdef';
  const NEW = 'fedcba9876543210';
  /** The build this window's page is, as the page itself says: what a reload gets it. */
  let built: string | null;
  /** The server tells this socket which build it serves, as it tells every socket first. */
  const welcome = (ws: FakeSocket, build: string | null) => ws.deliver({ t: 'welcome', build });
  /** The window comes back to the front. */
  let front: () => void;
  beforeEach(() => {
    built = OLD;
    const listeners: (() => void)[] = [];
    vi.stubGlobal('document', fakeDocument({ querySelector: () => built && { content: built }, addEventListener: (_: string, fn: () => void) => void listeners.push(fn) }));
    front = () => listeners.at(-1)!();
  });
  /** A page just loaded at home: it has asked the server its build, and been told `build`. With no socket: it only asked. */
  async function home(build: string | null = OLD): Promise<typeof import('./net')> {
    const before = { asked: asked.length, sockets: sockets() };
    const net = await reload();
    expect(asked.slice(before.asked).map((a) => a.url)).toEqual(['/healthz']);
    await asked.at(-1)!.answer({ build });
    expect(sockets()).toBe(before.sockets);
    return net;
  }
  /** A page just loaded that opens a table at once: the server says `build`, and takes it in. */
  async function table(build: string | null): Promise<typeof import('./net')> {
    const net = await reload();
    net.create('Ada');
    welcome(last(), build);
    last().open();
    last().deliver(at('ABCD'));
    return net;
  }

  it('at home is loaded as soon as the server says so: on its way in (the copy the service worker kept through a deploy), or when the window comes back to the front', async () => {
    await home(NEW);
    expect(page.reload).toHaveBeenCalledTimes(1);

    storage.clear(); // (another window)
    await home();
    expect(page.reload).toHaveBeenCalledTimes(1);
    front();
    await asked.at(-1)!.answer({ build: NEW });
    expect(page.reload).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['the server stopped for an update', CLOSE_UPDATE],
    ['the line died while the window was asleep through one', undefined],
  ])('at a table is loaded with the first snapshot of the line it comes back on, and the reload sits back down: %s', async (_, code) => {
    vi.useFakeTimers();
    const net = await table(OLD);
    last().closed(code);
    await vi.advanceTimersByTimeAsync(300);
    welcome(last(), NEW);
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'ABCD', name: 'Ada' });
    expect(page.reload).not.toHaveBeenCalled(); // (not before it is back at its table: the reload has that to come back to)
    last().deliver(at('ABCD'));
    expect(net.current()).toMatchObject({ status: 'online', room: { code: 'ABCD' } });
    expect(page.reload).toHaveBeenCalledTimes(1);
    last().deliver(at('ABCD', 1));
    expect(page.reload).toHaveBeenCalledTimes(1);

    built = NEW;
    await reload();
    welcome(last(), NEW);
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'ABCD', name: 'Ada' });
    last().deliver(at('ABCD'));
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('a page given the old build that sits down before it has heard is loaded with its first snapshot: a table it opens, or one it comes to', async () => {
    await table(NEW);
    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.get('nertz.seat')!)).toEqual({ room: 'ABCD', name: 'Ada' }); // (for the reload to sit back down at)

    storage.clear();
    const net = await home();
    front();
    net.join('WXYZ', 'Ada');
    await asked.at(-1)!.answer({ build: NEW }); // (the answer to what it asked at home does not cut short its way to the table)
    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(net.current().status).toBe('connecting');
    welcome(last(), NEW);
    last().open();
    last().deliver(at('WXYZ'));
    expect(page.reload).toHaveBeenCalledTimes(2);
  });

  it('is loaded once for each build of the server: a page that comes back the same is not loaded again, at home or at a table, until the server is another build yet', async () => {
    vi.useFakeTimers();
    await home(NEW);
    expect(page.reload).toHaveBeenCalledTimes(1);
    const net = await home(NEW); // (the reload got the same page)
    front();
    await asked.at(-1)!.answer({ build: NEW });
    net.create('Ada');
    welcome(last(), NEW);
    last().open();
    last().deliver(at('ABCD'));
    expect(page.reload).toHaveBeenCalledTimes(1);

    last().closed(CLOSE_UPDATE);
    await vi.advanceTimersByTimeAsync(300);
    welcome(last(), 'aaaaaaaaaaaaaaaa');
    last().open();
    last().deliver(at('ABCD'));
    expect(page.reload).toHaveBeenCalledTimes(2);
  });

  it('is not loaded while a feedback report is being written or sent: at home or at a table, it is loaded once that is let go', async () => {
    vi.useFakeTimers();
    const net = await home(OLD);
    const release = net.holdReload();
    front();
    await asked.at(-1)!.answer({ build: NEW });
    expect(page.reload).not.toHaveBeenCalled();
    release();
    expect(page.reload).toHaveBeenCalledTimes(1);
    release(); // (twice is once)
    expect(page.reload).toHaveBeenCalledTimes(1);

    storage.clear();
    const seated = await table(OLD);
    const again = seated.holdReload();
    last().closed(CLOSE_UPDATE);
    await vi.advanceTimersByTimeAsync(300);
    welcome(last(), NEW);
    last().open();
    last().deliver(at('ABCD'));
    expect(page.reload).toHaveBeenCalledTimes(1);
    again();
    expect(page.reload).toHaveBeenCalledTimes(2);
  });

  it('is loaded at home when its table is gone with the server it was at', async () => {
    vi.useFakeTimers();
    await table(OLD);
    last().closed();
    await vi.advanceTimersByTimeAsync(300);
    welcome(last(), NEW);
    last().open();
    last().closed(CLOSE_OVER, 'Table ABCD not found.');
    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(address()).toBe('');
  });

  it('is not loaded when the server is the same build: a line that dropped, the server started again, or a window back at home', async () => {
    vi.useFakeTimers();
    const net = await home();
    net.create('Ada');
    welcome(last(), OLD);
    last().open();
    last().deliver(at('ABCD'));
    for (const code of [undefined, CLOSE_UPDATE]) {
      last().closed(code);
      await vi.advanceTimersByTimeAsync(300);
      welcome(last(), OLD);
      last().open();
      last().deliver(at('ABCD'));
      expect(net.current().status).toBe('online');
    }
    net.leave();
    front();
    await asked.at(-1)!.answer({ build: OLD });
    expect(page.reload).not.toHaveBeenCalled();
  });

  it.each([
    ['a page that was not built (the dev server) is no build to be another than', null, NEW],
    ['a server with no client built has none to say', OLD, null],
  ])('is never loaded for want of a build: %s', async (_, mine, theirs) => {
    built = mine;
    const net = await home(theirs);
    net.create('Ada');
    welcome(last(), theirs);
    last().open();
    last().deliver(at('ABCD'));
    net.leave();
    expect(page.reload).not.toHaveBeenCalled();
  });

  it('is not loaded where sessionStorage cannot say it was done once', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('SecurityError');
      },
    });
    await home(NEW);
    await table(NEW);
    expect(page.reload).not.toHaveBeenCalled();
  });

  it('is down for an update for two minutes at most when the server does not come back, and is loaded anew if it comes back later', async () => {
    vi.useFakeTimers();
    const net = await table(OLD);
    const since = Date.now();
    last().closed(CLOSE_UPDATE);
    expect(net.current()).toMatchObject({ status: 'reconnecting', down: { since, why: 'update' }, room: { code: 'ABCD' }, error: null });
    const fail = async (ms: number) => {
      for (let t = 0; t < ms; t += 5_000) {
        await vi.advanceTimersByTimeAsync(5_000); // (a reconnect at least this often)
        last().closed(); // (no server there: a preview torn down, a deploy that failed)
      }
    };
    await fail(115_000);
    expect(net.updating(net.current().down)).toBe(true);
    await fail(5_000);
    expect(net.updating(net.current().down)).toBe(false);
    expect(net.current()).toMatchObject({ status: 'reconnecting', down: { since, why: 'update' }, room: { code: 'ABCD' }, error: null }); // (what is known of it is no other)
    await fail(60_000);
    await vi.advanceTimersByTimeAsync(5_000);
    welcome(last(), NEW);
    last().open();
    last().deliver(at('ABCD'));
    expect(net.current()).toMatchObject({ status: 'online', down: null, room: { code: 'ABCD' } });
    expect(page.reload).toHaveBeenCalledTimes(1);
  });
});

describe('who the line to the table is signed in as', () => {
  let cookie: string | null;
  const welcome = (as: string | null) => last().deliver({ t: 'welcome', build: null, as });
  /** A window at a table, signed in as Ada, who is whom its line is signed in as. */
  async function atTable() {
    const heard: Record<string, (() => void)[]> = {};
    vi.stubGlobal('window', { addEventListener: (type: string, l: () => void) => void (heard[type] ??= []).push(l) });
    vi.stubGlobal('document', fakeDocument({ querySelector: () => null, addEventListener: () => {} }));
    cookie = 'ada';
    vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(url !== '/profile' ? {} : cookie ? { id: cookie, handle: cookie, name: cookie, private: false } : { ways: ['email'] })));
    const net = await seated();
    const account = await import('./account');
    await account.enterCode('ada', '1');
    welcome('ada');
    expect(sockets()).toBe(1);
    /** Someone else signs in, or nobody is any more, as the server says it when this window asks. */
    const becomes = async (who: string | null) => {
      cookie = who;
      await account.enterCode('who', '1');
      await settled();
    };
    return { net, becomes };
  }

  it('someone else signed in: the line is opened anew, once, at the same table and the same seat, and goes on as them', async () => {
    const { net, becomes } = await atTable();
    await becomes('bob');
    expect(sockets()).toBe(2);
    expect(FakeSocket.all[0]!.shut).toBe(true);
    expect((await import('./LineCard')).saysOf(net.current().down)).toBeNull(); // (no line was lost: nothing is said of it, then or once it is open)
    last().open();
    expect(last().sent[0]).toMatchObject({ t: 'join', room: 'ABCD', back: true }); // (by what name is the table's to say)
    welcome('bob');
    last().deliver(at('ABCD', 1));
    expect(net.current()).toMatchObject({ status: 'online', room: { code: 'ABCD' } });
    await becomes('bob');
    expect(sockets()).toBe(2);
  });

  it('a line opened anew that does not get there is lost, like any other', async () => {
    const { net, becomes } = await atTable();
    await becomes('bob');
    last().closed();
    expect(net.current().down?.why).toBe('lost');
    expect((await import('./LineCard')).saysOf(net.current().down)).toBe('lost');
  });

  it('a line that says someone else still, opened anew, is left at that: it is not opened over and over', async () => {
    const { becomes } = await atTable();
    await becomes('bob');
    last().open();
    welcome('ada');
    await new Promise((done) => setTimeout(done, 30));
    expect(sockets()).toBe(2);
  });

  it('told by the line that nobody is signed in there any more, the window asks, and learns it', async () => {
    const { net } = await atTable();
    cookie = null;
    welcome(null);
    await new Promise((done) => setTimeout(done, 30));
    expect((await import('./who')).shown()).toBeNull();
    expect(sockets()).toBe(1);
    expect(net.current().status).toBe('online');
  });

  it('a server from before, which does not say, is left alone', async () => {
    const { becomes } = await atTable();
    last().deliver({ t: 'welcome', build: null });
    await becomes('bob');
    expect(sockets()).toBe(1);
  });
});
