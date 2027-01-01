// The home page's list of tables: what one room says of itself (`Room.summary`), and `GET /tables` over real HTTP,
// with real sockets sitting at the tables. And how many tables one connection, or one address, can have the server hold.
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { CLOSE_OVER, MAX_PLAYERS, parseClientMsg, PLAIN_LOOK } from '../shared/protocol';
import { wire } from '../shared/testkit';
import type { OpenTables } from '../shared/types';
import { startServer, type NertzServer } from './index';
import { IDLE_MS, Room, type Conn } from './room';
import { Client, FakeConn, roomWith, send, startRound } from './testkit';

const quiet = (): Conn => ({ send: () => {}, close: () => {} });

describe('Room.summary', () => {
  afterEach(() => void vi.useRealTimers());

  it('says who is at the table by name, how many watch, and which round is on; nothing that says who anyone is', () => {
    const room = new Room('ABCD', { schedule: () => {} });
    const [ann, bob, cy, dee] = [quiet(), quiet(), quiet(), quiet()];
    room.join(ann, 'Ann', 'tok-ann', true);
    room.join(bob, 'Bob', 'tok-bob');
    room.handle(bob, { t: 'sit', on: true });
    room.join(cy, 'Cy', 'tok-cy');
    room.handle(cy, { t: 'sit', on: false });
    expect(room.summary()).toEqual({ code: 'ABCD', names: ['Ann', 'Bob'], seats: MAX_PLAYERS, watching: 1, round: 0, playing: false, idle: false });

    room.join(dee, 'Dee', 'tok-dee');
    room.handle(ann, { t: 'addBot', level: 'slow' }); // (seated before Dee, and named after)
    room.handle(dee, { t: 'sit', on: true });
    room.handle(ann, { t: 'start' });
    expect(room.summary()).toMatchObject({ names: ['Ann', 'Bob', 'Dee', expect.stringMatching(/^🤖 /u)], watching: 1, round: 1, playing: true });
    const bot = room.summary().names[3];

    // Someone who left in the middle of a round holds the seat only for their cards: not at the table any more. Someone away still is.
    room.disconnect(bob, 'left');
    room.disconnect(dee);
    room.disconnect(cy); // (and is not watching, away)
    expect(room.summary()).toMatchObject({ names: ['Ann', 'Dee', bot], watching: 0, round: 1, playing: true });

    const text = JSON.stringify(room.summary());
    expect(text).not.toMatch(/tok-|"id"|"me"|"token"|"seat"/);
    room.close();
  });

  it('is idle once no person has done anything there for IDLE_MS, whatever the bots play and the windows send by themselves', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [ann, bob] = conns as [FakeConn, FakeConn];
    const wait = (ms: number) => vi.setSystemTime(Date.now() + ms); // (no timer runs)
    /** Whether the table, gone idle, is so still once `does` is done. */
    const idleAfter = (does: () => unknown): boolean => {
      wait(IDLE_MS);
      expect(room.summary().idle).toBe(true);
      does();
      return room.summary().idle;
    };
    wait(IDLE_MS - 1);
    expect(room.summary().idle).toBe(false);

    expect(idleAfter(() => send(room, ann, { t: 'chat', text: 'Anyone there?' }))).toBe(false);
    expect(idleAfter(() => send(room, ann, { t: 'addBot', level: 'slow' }))).toBe(false);
    startRound(room, ann);
    expect(idleAfter(() => send(room, bob, { t: 'intent', seq: 0, intent: { k: 'draw' } }))).toBe(false);

    const { rev } = room;
    expect(idleAfter(() => vi.advanceTimersByTime(20_000))).toBe(true);
    expect(room.rev).toBeGreaterThan(rev); // (the bot has played)

    const byThemselves = [
      { t: 'deck', look: PLAIN_LOOK },
      { t: 'intent', seq: 1, intent: { k: 'heard' } },
      { t: 'voice', on: true, muted: true },
      { t: 'signal', to: 0, data: '{}' },
      { t: 'drag', id: room.game!.players[1]!.nertz.at(-1)!.id, w: 0.5, h: [1, 1], p: [0, 0] },
      { t: 'watchBots', on: true },
    ];
    for (const msg of byThemselves) expect(idleAfter(() => expect(send(room, bob, msg)).toBe(true)), msg.t).toBe(true);

    // A line lost and made again is the window's doing; somebody coming to the table is not.
    room.disconnect(bob);
    expect(idleAfter(() => room.join(new FakeConn(), 'P1', 'tok-0001', false, null, true))).toBe(true);
    expect(idleAfter(() => room.join(new FakeConn(), 'Cy', 'tok-cy'))).toBe(false);
    room.close();
  });
});

describe('a private table', () => {
  it('is the host\'s to make, at any time, by a message of its own; everyone is told, and it stays private over a restart, as one kept before there were any stays public', () => {
    expect(parseClientMsg({ t: 'unlisted', on: true })).toEqual({ t: 'unlisted', on: true });
    expect(parseClientMsg({ t: 'unlisted', on: false })).toEqual({ t: 'unlisted', on: false });
    for (const on of ['true', 1, 0, null, undefined]) expect(parseClientMsg({ t: 'unlisted', on }), String(on)).toBeNull();

    const { room, conns } = roomWith(2);
    const [host, guest] = conns as [FakeConn, FakeConn];
    room.flush();
    expect(guest.room.unlisted).toBe(false); // (public, to begin with)
    room.handle(guest, { t: 'unlisted', on: true }); // not theirs
    expect(room.unlisted).toBe(false);
    const old = wire(room.kept()); // public, it is kept as every table was before there were private ones: with nothing said of it
    expect(old).not.toHaveProperty('unlisted');
    const still = Room.restored(old, { schedule: () => {} })!;
    expect(still.unlisted).toBe(false);
    still.close();
    room.handle(host, { t: 'start' }); // a round on: still the host's to change
    room.handle(host, { t: 'unlisted', on: true });
    room.flush();
    expect(guest.room.unlisted).toBe(true);

    const back = Room.restored(wire(room.kept()), { schedule: () => {} })!;
    room.close();
    expect(back.unlisted).toBe(true);
    back.close();
  });
});

describe('GET /tables', () => {
  let server: NertzServer | undefined;
  const sockets: WebSocket[] = [];
  afterEach(async () => {
    for (const ws of sockets.splice(0)) ws.terminate();
    await server?.close();
    server = undefined;
    vi.useRealTimers();
  });

  it('lists the tables someone is at, the latest opened first whatever happens at them, and nothing that could be used to take a seat', async () => {
    server = await startServer({ port: 0, listAfterMs: 0 });
    const port = server.port;
    const get = async (): Promise<OpenTables & { text: string }> => {
      const res = await fetch(`http://127.0.0.1:${port}/tables`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const text = await res.text();
      const body = JSON.parse(text) as OpenTables;
      expect(body.open).toBe(body.tables.length); // (fewer than twenty: every one is listed)
      return { text, ...body };
    };
    const open = async (room: string | null, name: string, sit = true) => {
      const s = await Client.open(port, room, name, undefined, sit);
      sockets.push(s.ws);
      return s;
    };

    expect((await get()).tables).toEqual([]);

    const ann = await open(null, 'Ann');
    const code = ann.code;
    const bob = await open(code, 'Bob');
    const cy = await open(code, 'Cy', false);
    cy.send({ t: 'sit', on: false });
    await vi.waitFor(async () => expect((await get()).tables).toEqual([{ code, names: ['Ann', 'Bob'], seats: MAX_PLAYERS, watching: 1, round: 0, playing: false, idle: false }]));

    // The latest opened comes first, and stays there when something happens at the other.
    const dee = await open(null, 'Dee');
    const other = dee.code;
    await vi.waitFor(async () => expect((await get()).tables.map((t) => t.code)).toEqual([other, code]));
    cy.ws.send(JSON.stringify({ t: 'sit', on: true }));
    await vi.waitFor(async () => expect((await get()).tables.find((t) => t.code === code)).toMatchObject({ names: ['Ann', 'Bob', 'Cy'] }));
    expect((await get()).tables.map((t) => t.code)).toEqual([other, code]);

    ann.ws.send(JSON.stringify({ t: 'start' }));
    await vi.waitFor(async () => expect((await get()).tables.find((t) => t.code === code)).toMatchObject({ names: ['Ann', 'Bob', 'Cy'], watching: 0, round: 1, playing: true }));

    const { text } = await get();
    for (const s of [ann, bob, cy, dee]) expect(text).not.toContain(s.token);
    expect(text).not.toMatch(/"id"|"me"|"token"|"seat"|"players"|"game"/);

    // A table nobody is at just now is kept (for whoever was there), but not listed.
    dee.ws.close();
    await vi.waitFor(() => expect(server!.rooms.get(other)?.connected).toBe(0));
    expect(server.rooms.has(other)).toBe(true);
    expect((await get()).tables.map((t) => t.code)).toEqual([code]);
    expect((await get()).open).toBe(1);

    expect((await fetch(`http://127.0.0.1:${port}/tables`, { method: 'POST', body: '{}' })).status).toBe(405);
    const head = await fetch(`http://127.0.0.1:${port}/tables`, { method: 'HEAD' });
    expect(head.status).toBe(200);
  });

  it('leaves a private table off the list and out of the count, and lists it again once it is public; a new table only after a few seconds', async () => {
    server = await startServer({ port: 0, listAfterMs: 1500 });
    const port = server.port;
    const get = async () => (await (await fetch(`http://127.0.0.1:${port}/tables`)).json()) as OpenTables;
    const ann = await Client.open(port, null, 'Ann');
    const bob = await Client.open(port, null, 'Bob');
    sockets.push(ann.ws, bob.ws);
    expect(await get()).toEqual({ open: 0, tables: [] }); // (just opened: not yet)
    ann.send({ t: 'unlisted', on: true });
    await vi.waitFor(() => expect(server!.rooms.get(ann.code)?.unlisted).toBe(true));
    await vi.waitFor(async () => expect((await get()).tables.map((t) => t.code)).toEqual([bob.code]), { timeout: 5000 });
    expect((await get()).open).toBe(1);

    ann.send({ t: 'unlisted', on: false });
    await vi.waitFor(async () => expect((await get()).tables.map((t) => t.code).sort()).toEqual([ann.code, bob.code].sort()));
    expect((await get()).open).toBe(2);

    // Its code still lets anyone in, private or not.
    ann.send({ t: 'unlisted', on: true });
    await vi.waitFor(() => expect(server!.rooms.get(ann.code)?.unlisted).toBe(true));
    const cy = await Client.open(port, ann.code, 'Cy');
    sockets.push(cy.ws);
    expect(cy.code).toBe(ann.code);
  });

  it('says whether one table is there to join, exactly as joining it would find, private or not, and nothing else of it', async () => {
    server = await startServer({ port: 0, listAfterMs: 0 });
    const port = server.port;
    const there = async (code: string, method = 'GET') => {
      const res = await fetch(`http://127.0.0.1:${port}/tables/${code}`, { method });
      return { status: res.status, text: await res.text() };
    };
    expect(await there('ZZZZ')).toEqual({ status: 404, text: 'null' });
    expect((await there('not-a-code')).status).toBe(404);

    const ann = await Client.open(port, null, 'Ann');
    sockets.push(ann.ws);
    expect(await there(ann.code)).toEqual({ status: 200, text: 'null' });
    expect((await there(ann.code.toLowerCase())).status).toBe(200); // (as a join takes it)

    // Private: off the list, but its invite link still lets anyone in, so it is there all the same.
    ann.send({ t: 'unlisted', on: true });
    await vi.waitFor(() => expect(server!.rooms.get(ann.code)?.unlisted).toBe(true));
    expect(await there(ann.code)).toEqual({ status: 200, text: 'null' });

    // Nobody at it just now, but kept for whoever was there: a join would find it, so it is there.
    ann.ws.close();
    await vi.waitFor(() => expect(server!.rooms.get(ann.code)?.connected).toBe(0));
    expect((await there(ann.code)).status).toBe(server.rooms.has(ann.code) ? 200 : 404);

    expect((await there(ann.code, 'POST')).status).toBe(405);
  });

  it('lists at most twenty, the idle ones after all the others, and counts them all', async () => {
    server = await startServer({ port: 0, listAfterMs: 0 });
    const port = server.port;
    const get = async () => (await (await fetch(`http://127.0.0.1:${port}/tables`)).json()) as OpenTables;
    const first = await Client.open(port, null, 'P0');
    sockets.push(first.ws);
    for (let i = 1; i < 22; i++) sockets.push((await Client.open(port, null, `P${i}`)).ws);
    const { tables, open } = await get();
    expect(server.rooms.size).toBe(22);
    expect(open).toBe(22);
    expect(tables).toHaveLength(20);
    const codes = tables.map((t) => t.code);
    expect(new Set(codes).size).toBe(20);
    expect(codes).not.toContain(first.code); // (opened before twenty others)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + IDLE_MS });
    first.send({ t: 'chat', text: 'Anyone there?' });
    await first.synced();
    const later = await get();
    expect(later.open).toBe(22);
    expect(later.tables.map((t) => t.code)).toEqual([first.code, ...codes.slice(0, 19)]);
    expect(later.tables.map((t) => t.idle)).toEqual([false, ...Array<boolean>(19).fill(true)]);
  });
});

describe('the tables held for one connection, and for one address', () => {
  let server: NertzServer | undefined;
  const sockets: WebSocket[] = [];
  afterEach(async () => {
    for (const ws of sockets.splice(0)) ws.terminate();
    await server?.close();
    server = undefined;
  });
  const open = async (...args: Parameters<typeof Client.open> extends [number, ...infer R] ? R : never) => {
    const c = await Client.open(server!.port, ...args);
    sockets.push(c.ws);
    return c;
  };

  // Regression (SMI-598): a table opened, given a bot and started was left behind by the next `create`, in a game and so
  // kept for ten minutes. One socket could fill all 2000 tables in under two minutes.
  it('forgets a table whose only person goes to another, whatever it is doing; with anyone else at it, it is kept', async () => {
    server = await startServer({ port: 0 });
    const spam = await open(null, 'Spam');
    const first = spam.code;
    for (let i = 0; i < 100; i++) for (const msg of [{ t: 'addBot', level: 'slow' }, { t: 'start' }, { t: 'create', name: 'Spam', token: spam.token }]) spam.send(msg);
    await spam.synced(); // (all of it handled)
    expect(server.rooms.size).toBe(1); // each create gave up the table before it, round and all
    expect(server.rooms.has(first)).toBe(false);
    await vi.waitFor(() => expect([...server!.rooms.keys()]).toEqual([spam.code])); // and the socket sits at the newest one
    expect(server.rooms.get(spam.code)!.phase).toBe('lobby');

    // A round with someone else in it is theirs too: its host's seat is kept, as for a line lost.
    const bob = await open(spam.code, 'Bob');
    const shared = spam.code;
    spam.send({ t: 'start' });
    await vi.waitFor(() => expect(bob.last.room.phase).toBe('playing'));
    spam.send({ t: 'create', name: 'Spam', token: spam.token });
    await vi.waitFor(() => expect(spam.code).not.toBe(shared));
    expect(server.rooms.size).toBe(2);
    expect(server.rooms.get(shared)!.summary().names).toEqual(['Spam', 'Bob']);

    // A table that is not there is looked for before anything is given up: the round its only person is in is kept.
    const solo = spam.code;
    spam.send({ t: 'addBot', level: 'slow' });
    spam.send({ t: 'start' });
    await vi.waitFor(() => expect(spam.last.room.phase).toBe('playing'));
    const refused = new Promise((ok) => spam.ws.once('close', ok));
    spam.send({ t: 'join', room: first, name: 'Spam', token: spam.token });
    await refused;
    expect(server.rooms.get(solo)?.phase).toBe('playing');
  });

  it('opens only so many tables for one address in a stretch of time, and refuses the next; a table already open can still be come to', async () => {
    server = await startServer({ port: 0, tablesPerAddress: 3 });
    // Each from a socket of its own, as someone new, and left behind in a game: what one socket cannot do any more.
    const left: string[] = [];
    for (let i = 0; i < 3; i++) {
      const c = await open(null, `P${i}`);
      left.push(c.code);
      c.send({ t: 'addBot', level: 'slow' });
      c.send({ t: 'start' });
      await vi.waitFor(() => expect(c.last.room.phase).toBe('playing'));
      await c.close();
    }
    expect([...server.rooms.keys()].sort()).toEqual([...left].sort());

    const refused = await open(null, 'Dee', undefined, false);
    const why = await new Promise<{ code: number; reason: string }>((ok) => refused.ws.once('close', (code, reason) => ok({ code, reason: reason.toString() })));
    expect(why).toEqual({ code: CLOSE_OVER, reason: 'That is a lot of tables. Try again in a few minutes.' });
    expect(server.rooms.size).toBe(3);

    const guest = await open(left[0]!, 'Guest', undefined, false);
    await vi.waitFor(() => expect(guest.last?.room.code).toBe(left[0]));
  });
});
