// Snapshots as patches (shared/delta.ts): what a window puts back together is the snapshot the table had for it, card
// for card, for every seat and for someone watching, through a round, its end and the deal after; a patch that is
// missed, out of turn or does not fit changes nothing and is answered with the whole; and over real sockets, only a
// window that asked is sent any.
import { isDeepStrictEqual } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { diff, receiver, sender, type PatchMsg, type StateMsg } from '../shared/delta';
import { STOCK_CARD_MS, type ServerMsg } from '../shared/protocol';
import { FUZZ_MS, inPlay, lcg, MIXES, randomIntent, roomOf, seeded, wire } from '../shared/testkit';
import { startServer, type NertzServer } from './index';
import { FakeConn, roomWith, startRound } from './testkit';

const bytes = (msg: unknown): number => JSON.stringify(msg).length;
const at = (rev: number, room = roomOf(inPlay([0, 1], lcg(8)), 0)): StateMsg => ({ t: 'state', rev, ack: -1, room });

afterEach(() => void vi.useRealTimers());

describe('a table played through patches', () => {
  it('gives every seat and a watcher exactly the snapshots the table had for them, in a fraction of the bytes', () => {
    const { room, conns } = roomWith(3);
    const watcher = new FakeConn();
    room.join(watcher, 'Watcher', 'tok-watch');
    room.handle(watcher, { t: 'sit', on: false }); // (it was given the free seat: it gives it up, and watches)
    conns.push(watcher);
    // Each connection's wire: what the table sends goes through a sender, as text, into a receiver.
    const ends = conns.map(() => ({ send: sender(), receive: receiver(), seen: 0, whole: 0, patched: 0, n: 0 }));
    const relay = (): void =>
      conns.forEach((conn, i) => {
        const end = ends[i]!;
        for (const state of conn.states.slice(end.seen)) {
          const sent = end.send.state(state);
          if (sent.t === 'patch') (end.n++, (end.whole += bytes(state)), (end.patched += bytes(sent)));
          if (!isDeepStrictEqual(end.receive(wire(sent)), state)) expect.fail(`snapshot ${state.rev} came out another`); // (expect's own toEqual takes seconds over this many)
        }
        end.seen = conn.states.length;
      });
    room.flush();
    relay();
    vi.useFakeTimers();
    const rnd = seeded(529);
    const seqs = [0, 0, 0];
    for (let round = 0; round < 2; round++) {
      startRound(room, conns[0]!);
      room.flush();
      relay();
      for (let n = 0; n < 400 && room.phase === 'playing'; n++) {
        const seat = Math.floor(rnd() * 3);
        room.handle(conns[seat]!, { t: 'intent', seq: seqs[seat]!++, intent: randomIntent(conns[seat]!.room.game!, seat, rnd, MIXES.playing) });
        if (rnd() < 0.3) vi.advanceTimersByTime(STOCK_CARD_MS);
        if (rnd() < 0.5) (room.flush(), relay());
      }
      for (const seat of [0, 1, 2]) room.handle(conns[seat]!, { t: 'intent', seq: seqs[seat]!++, intent: { k: 'end', on: true } }); // (scored where it stands, if nobody went out)
      vi.runOnlyPendingTimers();
      expect(room.phase).toBe('results');
      room.flush();
      relay();
    }
    expect(room.round).toBe(2); // (the first round ended, and another was dealt)
    for (const end of ends) {
      expect(end.n).toBeGreaterThan(150);
      expect(end.patched).toBeLessThan(end.whole / 10);
    }
  }, FUZZ_MS);

  it('says a draw as the stock cut short and the waste longer, and nothing else of the table again', () => {
    const { room, conns } = roomWith(2);
    startRound(room, conns[0]!);
    room.flush();
    const before = conns.map((c) => c.last);
    room.handle(conns[0]!, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.flush();
    const [mine, theirs] = conns.map((c, i) => diff(before[i]!.room as never, c.last.room as never));
    expect(mine).toMatchObject({ o: { game: { o: { players: { a: { 0: { o: { stock: { n: expect.any(Number) }, waste: { p: expect.any(Array) } } } } } } } } });
    expect(Object.keys((mine as unknown as { o: { game: { o: { players: { a: object } } } } }).o.game.o.players.a)).toEqual(['0']);
    expect(bytes(mine)).toBeLessThan(600);
    expect(bytes(theirs)).toBeLessThan(600);
  });
});

describe('a patch that cannot be put on', () => {
  it('is refused, and changes nothing: missed, out of turn, before any snapshot, or not fitting', () => {
    const send = sender();
    const first = send.state(at(1));
    const second = send.state(at(2, { ...at(2).room, round: 7 })) as PatchMsg;
    const third = send.state(at(3, { ...at(3).room, round: 8 })) as PatchMsg;
    expect([first.t, second.t, third.t]).toEqual(['state', 'patch', 'patch']);
    expect(second.from).toBe(1);

    expect(receiver()(second)).toBeNull(); // (no snapshot yet)
    const receive = receiver();
    receive(first);
    expect(receive(third)).toBeNull(); // (the second was missed)
    expect(receive(second)!.room.round).toBe(7); // ...and nothing was changed by that: the second still fits
    expect(receive(second)).toBeNull(); // (twice)
    expect(receive(third)!.room.round).toBe(8);
    // A patch on the right snapshot that names what is not there.
    expect(receive({ t: 'patch', rev: 4, ack: -1, from: 3, room: { o: { players: { a: { 9: { o: {} } } } } } })).toBeNull();
    expect(receive({ t: 'patch', rev: 4, ack: -1, from: 3, room: { o: { code: { a: {}, n: 0 } } } })).toBeNull();
    expect(receive({ t: 'patch', rev: 4, ack: -1, from: 3, room: null })).toMatchObject({ rev: 4, room: { round: 8 } }); // (and it is still at the third)
  });

  it('is made good by the whole snapshot again, which the patches after it fit', () => {
    const send = sender();
    const receive = receiver();
    receive(send.state(at(1)));
    send.state(at(2)); // (lost)
    expect(receive(send.state(at(3)))).toBeNull();
    expect(receive(send.again()!)).toEqual(wire(at(3)));
    expect(receive(send.state(at(4, { ...at(4).room, round: 2 })))).toMatchObject({ rev: 4, room: { round: 2 } });
  });

  it('never comes for another table: its first snapshot is sent whole', () => {
    const send = sender();
    send.state(at(5));
    expect(send.state(at(0, roomOf(inPlay([0, 1], lcg(8)), 0, { code: 'WXYZ' }))).t).toBe('state');
  });

  it('is not made of what the table does with its snapshot after it was sent', () => {
    const send = sender();
    const receive = receiver();
    const one = at(1);
    receive(wire(send.state(one)));
    one.room.players[0]!.name = 'Changed since'; // (the table's own, changed in place)
    const two = at(2);
    two.room.players[0]!.name = 'Changed since';
    expect(receive(wire(send.state(two)))).toEqual(wire(two));
  });
});

describe('over the wire', () => {
  let server: NertzServer;
  beforeAll(async () => void (server = await startServer({ port: 0 })));
  afterAll(() => server.close());

  /** A window on a raw socket: what it is sent, by type. */
  async function open(path: string): Promise<{ ws: WebSocket; say: (msg: unknown) => void; of: <T extends ServerMsg['t']>(t: T) => Extract<ServerMsg, { t: T }>[] }> {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}${path}`);
    const msgs: ServerMsg[] = [];
    ws.on('message', (data) => msgs.push(JSON.parse(data.toString()) as ServerMsg));
    await new Promise((ok, fail) => ws.once('open', ok).once('error', fail));
    return { ws, say: (msg) => ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)), of: <T extends ServerMsg['t']>(t: T) => msgs.filter((m): m is Extract<ServerMsg, { t: T }> => m.t === t) };
  }

  it('sends patches only to a window that asked for them, the first snapshot whole, and the whole again when asked', async () => {
    const asked = await open('/ws?patches');
    asked.say({ t: 'create', name: 'Ada', token: 'tok-ada-0001' });
    await vi.waitFor(() => expect(asked.of('state')).toHaveLength(1));
    const receive = receiver();
    const first = asked.of('state')[0]!;
    receive(first);

    const plain = await open('/ws');
    plain.say({ t: 'join', room: first.room.code, name: 'Bob', token: 'tok-bob-0001' });
    await vi.waitFor(() => expect(plain.of('state').length).toBeGreaterThan(0));
    asked.say({ t: 'addBot', level: 'slow' });
    await vi.waitFor(() => expect(plain.of('state').at(-1)!.room.players).toHaveLength(3));
    expect(plain.of('patch')).toHaveLength(0);
    expect(plain.of('state').length).toBeGreaterThan(1);

    // The one who asked: one whole snapshot, the rest patches, which come to the table as the other window has it.
    await vi.waitFor(() => expect(asked.of('patch').at(-1)).toMatchObject({ rev: plain.of('state').at(-1)!.rev }));
    expect(asked.of('state')).toHaveLength(1);
    const last = asked
      .of('patch')
      .map((p) => receive(p))
      .at(-1)!;
    expect(last.room.players.map((p) => p.name)).toEqual(plain.of('state').at(-1)!.room.players.map((p) => p.name));
    expect(last.room.me).toBe(first.room.me);

    asked.say({ t: 'resync' });
    await vi.waitFor(() => expect(asked.of('state')).toHaveLength(2));
    expect(asked.of('state')[1]).toEqual(last);
    const had = plain.of('state').length;
    plain.say({ t: 'resync' }); // (from a window that is sent none: nothing, and no complaint)
    plain.say('?');
    await vi.waitFor(() => expect(plain.of('error')).toHaveLength(1));
    expect(plain.of('state')).toHaveLength(had);
    asked.ws.close();
    plain.ws.close();
  });
});
