import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_MAX_LENGTH, CHAT_RATE_COUNT, CHAT_RATE_MS, cleanChat, HOLD_MS, SIGNAL_MAX_LENGTH } from '../shared/chat';
import { MAX_MESSAGE_BYTES, parseClientMsg, type ClientMsg } from '../shared/protocol';
import type { RoundLine } from '../shared/types';
import { roundOver } from './chat';
import { Room } from './room';
import { FakeConn, roomWith, send } from './testkit';

afterEach(() => vi.useRealTimers());

describe('chat validation', () => {
  it('accepts a clean copy of well-formed messages', () => {
    expect(parseClientMsg({ t: 'chat', text: '  hi\tthere\n', extra: 1 })).toEqual({ t: 'chat', text: 'hi there' });
    expect(parseClientMsg({ t: 'social', text: false })).toEqual({ t: 'social', text: false });
    expect(parseClientMsg({ t: 'social', text: true, voice: false, x: 1 })).toEqual({ t: 'social', text: true, voice: false });
    expect(parseClientMsg({ t: 'voice', on: true, muted: false })).toEqual({ t: 'voice', on: true, muted: false });
    expect(parseClientMsg({ t: 'signal', to: 3, data: '.{}', from: 9 })).toEqual({ t: 'signal', to: 3, data: '.{}' });
  });

  it('rejects malformed ones', () => {
    const bad: unknown[] = [
      { t: 'chat' }, { t: 'chat', text: 7 }, { t: 'chat', text: '' }, { t: 'chat', text: ' \n\u0000 ' },
      { t: 'social' }, { t: 'social', text: 'no' }, { t: 'social', voice: 1 }, { t: 'social', text: true, voice: 'x' },
      { t: 'voice' }, { t: 'voice', on: true }, { t: 'voice', on: 1, muted: false },
      { t: 'signal' }, { t: 'signal', to: 1 }, { t: 'signal', to: -1, data: 'x' }, { t: 'signal', to: 1.5, data: 'x' }, { t: 'signal', to: '1', data: 'x' },
      { t: 'signal', to: 1, data: '' }, { t: 'signal', to: 1, data: { sdp: 'x' } }, { t: 'signal', to: 1, data: 'x'.repeat(SIGNAL_MAX_LENGTH + 1) },
    ]; // prettier-ignore
    for (const raw of bad) expect(parseClientMsg(raw), JSON.stringify(raw).slice(0, 60)).toBeNull();
  });

  it('caps the length and strips control characters', () => {
    const long = cleanChat('x'.repeat(CHAT_MAX_LENGTH + 50));
    expect(long).toHaveLength(CHAT_MAX_LENGTH);
    expect(cleanChat('a\u0000b\u001fc\u007fd\u2028e')).toBe('a b c d e');
    expect(cleanChat('<b>bold</b>')).toBe('<b>bold</b>'); // plain text: the client renders it as text
    expect((parseClientMsg({ t: 'chat', text: 'y'.repeat(1000) }) as Extract<ClientMsg, { t: 'chat' }>).text).toHaveLength(CHAT_MAX_LENGTH);
    // The biggest signalling message, escaped as badly as JSON can, still fits one frame.
    expect(JSON.stringify({ t: 'signal', to: 5, data: '"'.repeat(SIGNAL_MAX_LENGTH) }).length).toBeLessThan(MAX_MESSAGE_BYTES);
  });
});

describe('text chat', () => {
  it('stamps who said it, and reaches everyone at the table but nobody else', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const other = roomWith(2, { code: 'ELSE' });
    expect(send(room, b, { t: 'chat', text: 'hello', seat: 0, name: 'Mallory', id: 99 })).toBe(true);
    send(room, a, { t: 'chat', text: 'hi' });
    for (const conn of [a, b, c]) {
      expect(conn.lines).toEqual([
        { k: 'said', by: { who: 1, name: 'P1' }, text: 'hello' },
        { k: 'said', by: { who: 0, name: 'P0' }, text: 'hi' },
      ]);
    }
    expect(other.conns[0]!.lines).toEqual([]);
  });

  it('is sent so that a page on the build before, which reads a list of numbered lines, has it too', () => {
    const { room, conns } = roomWith(2);
    for (const text of ['one', 'two']) send(room, conns[0]!, { t: 'chat', text });
    expect(conns[1]!.of('chat').map((m) => [m.lines, m.history])).toEqual([
      [[{ k: 'said', by: { who: 0, name: 'P0' }, text: 'one', id: 1 }], false],
      [[{ k: 'said', by: { who: 0, name: 'P0' }, text: 'two', id: 2 }], false],
    ]);
  });

  it('is never part of a snapshot', () => {
    const { room, conns } = roomWith(2);
    room.flush();
    const [rev, states] = [room.rev, conns[0]!.states.length];
    send(room, conns[0]!, { t: 'chat', text: 'not in the snapshot' });
    room.flush();
    expect(room.rev).toBe(rev);
    expect(conns[0]!.states.length).toBe(states);
  });

  it('drops what one player sends beyond the rate limit, quietly, and lets them speak again later', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    for (let i = 0; i < CHAT_RATE_COUNT + 3; i++) send(room, a, { t: 'chat', text: `a${i}` });
    send(room, b, { t: 'chat', text: 'b is not held back by a' });
    expect(b.said).toEqual([...Array.from({ length: CHAT_RATE_COUNT }, (_, i) => `a${i}`), 'b is not held back by a']);
    // A reconnect does not reset it: the limit is per player.
    const a2 = new FakeConn();
    room.join(a2, 'P0', 'tok-0000', true);
    send(room, a2, { t: 'chat', text: 'still too fast' });
    expect(b.said.at(-1)).toBe('b is not held back by a');
    vi.advanceTimersByTime(CHAT_RATE_MS);
    send(room, a2, { t: 'chat', text: 'later' });
    expect(b.said.at(-1)).toBe('later');
  });

  it('is passed on and not kept: whoever comes, or comes back, is sent nothing said before', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    send(room, a, { t: 'chat', text: 'before' });
    room.disconnect(b);
    const [b2, c] = [new FakeConn(), new FakeConn()];
    room.join(b2, 'P1', 'tok-0001', true);
    room.join(c, 'P2', 'tok-0002', true);
    for (const conn of [b2, c]) expect(conn.lines).toEqual([]);
    expect(JSON.stringify(room.kept())).not.toContain('before');
    send(room, a, { t: 'chat', text: 'after' });
    for (const conn of [b2, c]) expect(conn.said).toEqual(['after']);
  });

  it('skips players without a connection', () => {
    const { room, conns } = roomWith(3);
    room.disconnect(conns[1]!);
    const before = conns[1]!.msgs.length;
    send(room, conns[0]!, { t: 'chat', text: 'anyone?' });
    expect(conns[1]!.msgs.length).toBe(before);
    expect(conns[2]!.said).toEqual(['anyone?']);
  });
});

describe('how a round went', () => {
  const line = (id: number, seat: number, delta: number): RoundLine => ({ id, seat, name: `P${id}`, played: delta, nertzLeft: 0, delta, total: delta, rounds: 1, calls: 0 });

  it('names who got Nertz, and who scored most in it: all of them on a tie', () => {
    expect(roundOver(4, { end: { by: 'nertz', seat: 1, out: [1] }, scores: [line(0, 0, 9), line(1, 1, 5), line(2, 2, 9), line(3, 3, 3)] })).toEqual({
      k: 'over',
      round: 4,
      end: [{ who: 1, name: 'P1', points: 5 }],
      best: [{ who: 0, name: 'P0', points: 9 }, { who: 2, name: 'P2', points: 9 }],
    }); // prettier-ignore
  });

  it('names everyone who got Nertz, not only the one who called', () => {
    expect(roundOver(5, { end: { by: 'nertz', seat: 2, out: [0, 2, 3] }, scores: [line(0, 0, 4), line(1, 1, -6), line(2, 2, 7), line(3, 3, 1)] }).end).toEqual([
      { who: 0, name: 'P0', points: 4 },
      { who: 2, name: 'P2', points: 7 },
      { who: 3, name: 'P3', points: 1 },
    ]);
  });

  it('says how it ended when nobody called', () => {
    expect(roundOver(2, { end: { by: 'jam' }, scores: [line(0, 0, -4), line(1, 1, -6)] })).toMatchObject({ end: 'jam', best: [{ who: 0, points: -4 }] });
    expect(roundOver(2, { end: { by: 'vote', voters: 1 }, scores: [line(0, 0, 1)] }).end).toBe('vote');
  });
});

describe('the host switches', () => {
  it('start on, are told to everyone who sits down, and only the host can flip them', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    expect(b.social).toEqual({ t: 'social', text: true, voice: true, watchText: true, watchVoice: true, inVoice: [] });
    send(room, b, { t: 'social', text: false, voice: false }); // not the host
    expect(room.social.text && room.social.voice).toBe(true);
    expect(a.of('social')).toHaveLength(1);
    send(room, a, { t: 'social', voice: false });
    for (const conn of [a, b]) expect(conn.social).toEqual({ t: 'social', text: true, voice: false, watchText: true, watchVoice: true, inVoice: [] });
    send(room, a, { t: 'social', text: false });
    for (const conn of [a, b]) expect(conn.social).toMatchObject({ text: false, voice: false });
    // They can be flipped mid-round too: they are not game rules.
    send(room, a, { t: 'social', voice: true });
    send(room, a, { t: 'start' });
    expect(room.phase).toBe('playing');
    send(room, a, { t: 'social', text: true });
    expect(b.social).toMatchObject({ text: true, voice: true });
    room.close();
  });

  it("are nobody else's while the host is away", () => {
    const { room, conns } = roomWith(2);
    room.disconnect(conns[0]!);
    send(room, conns[1]!, { t: 'social', text: false });
    expect(room.social.text).toBe(true);
    room.close();
  });

  it('text off refuses messages until it is on again', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    send(room, a, { t: 'social', text: false });
    send(room, b, { t: 'chat', text: 'while off' });
    send(room, a, { t: 'chat', text: 'not even the host' });
    expect(a.said).toEqual([]);
    send(room, a, { t: 'social', text: true });
    send(room, b, { t: 'chat', text: 'after' });
    expect(a.said).toEqual(['after']);
  });
});

describe('voice', () => {
  const join = (room: Room, ...conns: FakeConn[]) => conns.forEach((c) => send(room, c, { t: 'voice', on: true, muted: false }));

  it('tells everyone who is in voice and who is muted', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    join(room, b);
    send(room, c, { t: 'voice', on: true, muted: true });
    for (const conn of [a, b, c]) expect(conn.social.inVoice).toEqual([{ id: 1, muted: false }, { id: 2, muted: true }]); // prettier-ignore
    send(room, c, { t: 'voice', on: true, muted: false });
    send(room, b, { t: 'voice', on: false, muted: false });
    expect(a.social.inVoice).toEqual([{ id: 2, muted: false }]);
  });

  it('forwards signalling only inside the table, between players in voice, with the sender seat stamped by the server', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const other = roomWith(2, { code: 'ELSE' });
    join(other.room, ...other.conns);
    join(room, a, b);
    send(room, b, { t: 'signal', to: 0, data: '.offer', from: 2 }); // a forged sender is dropped by validation
    expect(a.of('signal')).toEqual([{ t: 'signal', from: 1, data: '.offer' }]);
    expect(b.of('signal')).toEqual([]);
    expect(c.of('signal')).toEqual([]);
    expect(other.conns.flatMap((x) => x.of('signal'))).toEqual([]);

    send(room, a, { t: 'signal', to: 2, data: '.x' }); // c has not joined voice
    send(room, c, { t: 'signal', to: 0, data: '.x' }); // nor may c signal anyone
    send(room, a, { t: 'signal', to: 0, data: '.x' }); // not to oneself
    send(room, a, { t: 'signal', to: 5, data: '.x' }); // nobody sits there
    expect(conns.flatMap((x) => x.of('signal'))).toHaveLength(1);
    // A room only ever looks at its own players, so there is no way to address another table.
    send(other.room, other.conns[0]!, { t: 'signal', to: 1, data: '.theirs' });
    expect(conns.flatMap((x) => x.of('signal'))).toHaveLength(1);
    expect(other.conns[1]!.of('signal')).toEqual([{ t: 'signal', from: 0, data: '.theirs' }]);
  });

  it('rejects oversize signalling', () => {
    const { room, conns } = roomWith(2);
    join(room, ...conns);
    expect(send(room, conns[0]!, { t: 'signal', to: 1, data: 'x'.repeat(SIGNAL_MAX_LENGTH + 1) })).toBe(false);
    expect(parseClientMsg(JSON.stringify({ t: 'signal', to: 1, data: 'x'.repeat(MAX_MESSAGE_BYTES) }))).toBeNull();
    expect(send(room, conns[0]!, { t: 'signal', to: 1, data: 'x'.repeat(SIGNAL_MAX_LENGTH) })).toBe(true);
    expect(conns[1]!.of('signal')).toHaveLength(1);
  });

  it('switching voice off puts everyone out at once, refuses joins and signalling, and nobody is put back when it returns', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    join(room, a, b);
    const was = b.msgs.length;
    send(room, a, { t: 'social', voice: false });
    for (const conn of [a, b]) expect(conn.social).toMatchObject({ voice: false, inVoice: [] });
    expect(b.msgs.slice(was).map((m) => m.t)).toEqual(['outOfVoice', 'social']); // told, then the list without them
    expect(a.of('outOfVoice')).toHaveLength(1);
    send(room, a, { t: 'signal', to: 1, data: '.x' });
    const socials = b.of('social').length;
    join(room, b);
    expect(b.msgs.at(-1)).toEqual({ t: 'outOfVoice' }); // a join refused is answered, and nobody else is told anything
    expect(b.of('social')).toHaveLength(socials);
    send(room, b, { t: 'voice', on: false, muted: false }); // (leaving, when not in it, is not)
    expect(b.of('outOfVoice')).toHaveLength(2);
    expect(b.of('signal')).toEqual([]);
    expect(b.social.inVoice).toEqual([]);
    send(room, a, { t: 'social', voice: true });
    expect(b.social).toMatchObject({ voice: true, inVoice: [] });
    send(room, a, { t: 'signal', to: 1, data: '.x' }); // still nobody in voice
    expect(b.of('signal')).toEqual([]);
    join(room, a, b);
    send(room, a, { t: 'signal', to: 1, data: '.x' });
    expect(b.of('signal')).toHaveLength(1);
  });

  it('keeps the place of a player who disconnects, or is replaced by a newer socket, for as long as their microphone is held; one who leaves is out', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    join(room, a, b, c);
    room.disconnect(b);
    const [here, away] = [(id: number) => ({ id, muted: false }), (id: number) => ({ id, muted: false, away: true })];
    expect(a.social.inVoice).toEqual([here(0), away(1), here(2)]);
    send(room, a, { t: 'signal', to: 1, data: '.x' }); // b is seated but away
    expect(b.of('signal')).toEqual([]);

    const c2 = new FakeConn(); // same token, second socket: in voice once it says so
    room.join(c2, 'P2', 'tok-0002', true);
    expect(c.closed).toBe(true);
    for (const conn of [a, c2]) expect(conn.social.inVoice).toEqual([here(0), away(1), away(2)]);
    send(room, a, { t: 'signal', to: 2, data: '.x' });
    expect(c2.of('signal')).toEqual([]);
    join(room, c2);
    expect(a.social.inVoice).toEqual([here(0), away(1), here(2)]);
    vi.advanceTimersByTime(HOLD_MS);
    expect(a.social.inVoice).toEqual([here(0), here(2)]);

    send(room, c2, { t: 'leave' });
    expect(a.social.inVoice.map((m) => m.id)).toEqual([0]);
    room.close();
  });

  it('keeps their places over a restart of the server, as over any drop', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    join(room, conns[1]!);
    send(room, conns[2]!, { t: 'voice', on: true, muted: true });
    const back = Room.restored(JSON.parse(JSON.stringify(room.kept())))!;
    room.close();
    const [a, c] = [new FakeConn(), new FakeConn()];
    back.join(a, 'P0', 'tok-0000', true);
    back.join(c, 'P2', 'tok-0002', true);
    expect(a.social.inVoice).toEqual([{ id: 1, muted: false, away: true }, { id: 2, muted: true, away: true }]); // prettier-ignore
    send(back, c, { t: 'voice', on: true, muted: true });
    vi.advanceTimersByTime(HOLD_MS);
    expect(a.social.inVoice).toEqual([{ id: 2, muted: true }]);
    back.close();
  });
});
