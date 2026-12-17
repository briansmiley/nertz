import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_HISTORY, CHAT_MAX_LENGTH, CHAT_RATE_COUNT, CHAT_RATE_MS, cleanChat, SIGNAL_MAX_LENGTH, VOICE_GATHER_MS, type ChatLine } from '../shared/chat';
import { MAX_MESSAGE_BYTES, parseClientMsg, type ClientMsg } from '../shared/protocol';
import type { RoundLine } from '../shared/types';
import { roundOver } from './chat';
import { Room, type Kept } from './room';
import { FakeConn, roomWith, send, startRound } from './testkit';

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
  it('stamps seat, name and a rising id, and reaches everyone at the table but nobody else', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    const other = roomWith(2, { code: 'ELSE' });
    expect(send(room, b, { t: 'chat', text: 'hello', seat: 0, name: 'Mallory', id: 99 })).toBe(true);
    send(room, a, { t: 'chat', text: 'hi' });
    for (const conn of [a, b, c]) {
      expect(conn.lines.map(({ at: _, ...l }) => l)).toEqual([
        { id: 1, k: 'said', by: { who: 1, name: 'P1' }, text: 'hello' },
        { id: 2, k: 'said', by: { who: 0, name: 'P0' }, text: 'hi' },
      ]);
    }
    expect(other.conns[0]!.lines).toEqual([]);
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

  it('keeps the last CHAT_HISTORY lines and hands them to a player who reconnects, once', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    expect(a.of('chat')).toEqual([{ t: 'chat', lines: [], history: true }]);
    for (let i = 0; i < CHAT_HISTORY + 10; i++) {
      send(room, i % 2 ? a : b, { t: 'chat', text: `m${i}` });
      vi.advanceTimersByTime(CHAT_RATE_MS);
    }
    const kept = Array.from({ length: CHAT_HISTORY }, (_, i) => `m${i + 10}`);

    room.disconnect(b); // a reconnect
    const b2 = new FakeConn();
    room.join(b2, 'P1', 'tok-0001', true);
    expect(b2.of('chat')).toHaveLength(1);
    expect(b2.of('chat')[0]!.history).toBe(true);
    expect(b2.said).toEqual(kept);
    expect(b2.lines[0]!.id).toBe(11);
    room.flush();
    send(room, a, { t: 'chat', text: 'after' });
    expect(b2.of('chat')).toHaveLength(2); // only the new line, not the history again
    expect(b2.of('chat')[1]).toMatchObject({ history: false, lines: [{ text: 'after' }] });
  });

  it('shows whoever comes to the table only what is said (and told) from then on, over their reconnects and a restart of the server', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    send(room, a, { t: 'chat', text: 'before you came' });

    const c = new FakeConn(); // a newcomer
    room.join(c, 'P2', 'tok-0002', true);
    expect(c.of('chat')).toEqual([{ t: 'chat', lines: [], history: true }]);
    send(room, b, { t: 'chat', text: 'hi P2' });
    startRound(room, a);
    expect(c.lines.map((l) => (l.k === 'said' ? l.text : l.k))).toEqual(['hi P2', 'started']);

    room.disconnect(c); // their reconnect: what they saw, and nothing from before
    const c2 = new FakeConn();
    room.join(c2, 'P2', 'tok-0002', true);
    expect(c2.lines).toEqual(c.lines);

    // A restart of the server keeps where each one's chat begins.
    const back = Room.restored(JSON.parse(JSON.stringify(room.kept())) as Kept, { schedule: () => {} })!;
    room.close();
    const [a3, c3] = [new FakeConn(), new FakeConn()];
    back.join(a3, 'P0', 'tok-0000');
    back.join(c3, 'P2', 'tok-0002');
    expect(a3.said).toEqual(['before you came', 'hi P2']);
    expect(c3.lines).toEqual(c.lines);

    // Gone and back, they are someone new: a new join, from now.
    back.handle(c3, { t: 'leave' });
    const c4 = new FakeConn();
    back.join(c4, 'P2', 'tok-0002');
    expect(c4.lines).toEqual([]);
    back.close();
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

  it('text off refuses new messages but keeps the history, which is still handed out; on resumes with it intact', () => {
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    send(room, b, { t: 'chat', text: 'before' });
    send(room, a, { t: 'social', text: false });
    send(room, b, { t: 'chat', text: 'while off' });
    send(room, a, { t: 'chat', text: 'not even the host' });
    expect(a.said).toEqual(['before']);

    room.disconnect(b);
    const b2 = new FakeConn();
    room.join(b2, 'P1', 'tok-0001', true);
    expect(b2.said).toEqual(['before']);
    expect(b2.social).toMatchObject({ text: false });

    send(room, a, { t: 'social', text: true });
    send(room, b2, { t: 'chat', text: 'after' });
    expect(b2.lines.map((l) => [l.id, l.k === 'said' && l.text])).toEqual([[1, 'before'], [2, 'after']]); // prettier-ignore
  });
});

describe('voice', () => {
  const join = (room: Room, ...conns: FakeConn[]) => conns.forEach((c) => send(room, c, { t: 'voice', on: true, muted: false }));
  /** The voice lines `conn` has been sent, as "P0, P1 in". */
  const voiced = (conn: FakeConn) => conn.lines.flatMap((l) => (l.k === 'voice' ? [`${l.by.map((n) => n.name).join(', ')} ${l.on ? 'in' : 'out'}`] : []));
  /** The moment those joining or leaving are gathered over, gone by: their lines are said. */
  const gather = () => vi.advanceTimersByTime(VOICE_GATHER_MS);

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

  it('says in the chat who joins voice and who leaves it: not for a mute, a reconnect, or the host putting them out', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    join(room, b);
    send(room, b, { t: 'voice', on: true, muted: true }); // muting
    send(room, b, { t: 'voice', on: true, muted: false });
    gather();
    send(room, b, { t: 'voice', on: false, muted: false });
    send(room, b, { t: 'voice', on: false, muted: false }); // (not in it)
    gather();
    for (const conn of [a, b, c]) expect(voiced(conn)).toEqual(['P1 in', 'P1 out']);
    expect(a.lines.find((l) => l.k === 'voice')).toMatchObject({ k: 'voice', by: [{ who: 1, name: 'P1' }], on: true });

    // A dropped connection, and a newer socket taking over: out of voice and back in by the client, without a word.
    join(room, c);
    room.disconnect(c);
    const c2 = new FakeConn();
    room.join(c2, 'P2', 'tok-0002', true);
    join(room, c2);
    const c3 = new FakeConn();
    room.join(c3, 'P2', 'tok-0002', true);
    join(room, c3);
    gather();
    expect(a.social.inVoice.map((m) => m.id)).toEqual([2]);
    expect(voiced(a)).toEqual(['P1 in', 'P1 out', 'P2 in']);

    // Nor over a restart of the server.
    const back = Room.restored(JSON.parse(JSON.stringify(room.kept())) as Kept, { schedule: () => {} })!;
    room.close();
    const [a4, c4] = [new FakeConn(), new FakeConn()];
    back.join(a4, 'P0', 'tok-0000');
    back.join(c4, 'P2', 'tok-0002');
    join(back, c4);
    gather();
    expect(voiced(a4)).toEqual(['P1 in', 'P1 out', 'P2 in']);
    // Leaving the table while in voice is leaving it.
    back.handle(c4, { t: 'leave' });
    gather();
    expect(voiced(a4)).toEqual(['P1 in', 'P1 out', 'P2 in', 'P2 out']);
    back.close();
  });

  it('says nothing when the host puts people out, nor while text chat is off', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    join(room, a, b);
    send(room, a, { t: 'social', voice: false });
    send(room, a, { t: 'social', voice: true });
    gather();
    expect(voiced(b)).toEqual(['P0, P1 in']);
    join(room, a); // in again, after being put out: said again
    gather();
    send(room, a, { t: 'social', text: false });
    join(room, b);
    gather();
    expect(b.social.inVoice.map((m) => m.id)).toEqual([0, 1]);
    expect(voiced(b)).toEqual(['P0, P1 in', 'P0 in']);
    send(room, b, { t: 'voice', on: false, muted: false });
    send(room, a, { t: 'social', text: true }); // (back on before it would have been said: still nothing)
    gather();
    expect(voiced(b)).toEqual(['P0, P1 in', 'P0 in']);
  });

  it('gathers those joining voice close together into one line, said a moment after the first', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(6);
    join(room, ...conns.slice(0, 3));
    send(room, conns[2]!, { t: 'voice', on: true, muted: true }); // (a mute in among them changes nothing)
    vi.advanceTimersByTime(VOICE_GATHER_MS - 100);
    join(room, ...conns.slice(3)); // (later ones do not put it off)
    vi.advanceTimersByTime(99);
    expect(voiced(conns[0]!)).toEqual([]);
    vi.advanceTimersByTime(1);
    for (const conn of conns) expect(voiced(conn)).toEqual(['P0, P1, P2, P3, P4, P5 in']);
    // One alone, later, is one line naming one, as ever.
    send(room, conns[3]!, { t: 'voice', on: false, muted: false });
    expect(voiced(conns[0]!)).toHaveLength(1);
    gather();
    expect(voiced(conns[0]!)).toEqual(['P0, P1, P2, P3, P4, P5 in', 'P3 out']);
    expect(conns[0]!.lines.at(-1)).toMatchObject({ k: 'voice', by: [{ who: 3, name: 'P3' }], on: false });
  });

  it('says who joined and who left close together in two lines, those joining first', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(4);
    const [a, b, c, d] = conns as [FakeConn, FakeConn, FakeConn, FakeConn];
    join(room, a, b);
    gather();
    send(room, a, { t: 'voice', on: false, muted: false });
    join(room, c);
    send(room, b, { t: 'voice', on: false, muted: false });
    join(room, d);
    gather();
    expect(voiced(a)).toEqual(['P0, P1 in', 'P2, P3 in', 'P0, P1 out']);
  });

  it('says nothing of one out and in again (or in and out) before it is said', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(4);
    const [a, b, c, d] = conns as [FakeConn, FakeConn, FakeConn, FakeConn];
    join(room, a, b);
    gather();
    send(room, a, { t: 'voice', on: false, muted: false });
    join(room, c, a, d);
    send(room, d, { t: 'voice', on: false, muted: false });
    gather();
    expect(voiced(b)).toEqual(['P0, P1 in', 'P2 in']);
  });

  it('says one joining just before the server goes down once their window joins again', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    join(room, conns[1]!);
    const back = Room.restored(JSON.parse(JSON.stringify(room.kept())) as Kept, { schedule: () => {} })!;
    room.close();
    const [a, b] = [new FakeConn(), new FakeConn()];
    back.join(a, 'P0', 'tok-0000');
    back.join(b, 'P1', 'tok-0001');
    join(back, b);
    gather();
    expect(voiced(a)).toEqual(['P1 in']);
    back.close();
  });

  it('brings back a table kept before voice lines were gathered, each of its voice lines naming one', () => {
    const { room } = roomWith(2);
    const kept = { ...(JSON.parse(JSON.stringify(room.kept())) as Kept), v: 9 };
    const old = { k: 'voice', by: { who: 1, name: 'P1' }, on: true, id: 7, at: 0 } as unknown as ChatLine;
    kept.social = { ...kept.social, lines: [...kept.social.lines, old], nextId: 8 };
    room.close();
    const back = Room.restored(kept, { schedule: () => {} })!;
    const a = new FakeConn();
    back.join(a, 'P0', 'tok-0000');
    expect(a.lines.filter((l) => l.k === 'voice')).toEqual([{ k: 'voice', by: [{ who: 1, name: 'P1' }], on: true, id: 7, at: 0 }]);
    expect(voiced(a)).toEqual(['P1 in']);
    back.close();
  });

  it('says no more of one player joining and leaving voice than the rate limit lets them say, and does not count it against what they say', () => {
    vi.useFakeTimers();
    const { room, conns } = roomWith(2);
    const [a, b] = conns as [FakeConn, FakeConn];
    for (let i = 0; i < CHAT_RATE_COUNT + 3; i++) {
      send(room, a, { t: 'voice', on: i % 2 === 0, muted: false });
      gather(); // (each said on its own: well within the rate limit's window all the same)
    }
    expect(b.lines.filter((l) => l.k === 'voice')).toHaveLength(CHAT_RATE_COUNT);
    for (let i = 0; i < CHAT_RATE_COUNT; i++) send(room, a, { t: 'chat', text: `a${i}` });
    expect(b.said).toHaveLength(CHAT_RATE_COUNT);
  });

  it('a player who disconnects, is replaced by a newer socket, or leaves is out of voice', () => {
    const { room, conns } = roomWith(3);
    const [a, b, c] = conns as [FakeConn, FakeConn, FakeConn];
    join(room, a, b, c);
    room.disconnect(b);
    expect(a.social.inVoice.map((m) => m.id)).toEqual([0, 2]);
    send(room, a, { t: 'signal', to: 1, data: '.x' }); // b is seated but away
    expect(b.of('signal')).toEqual([]);

    const c2 = new FakeConn(); // same token, second socket: it starts outside voice
    room.join(c2, 'P2', 'tok-0002', true);
    expect(c.closed).toBe(true);
    expect(a.social.inVoice.map((m) => m.id)).toEqual([0]);
    expect(c2.social.inVoice.map((m) => m.id)).toEqual([0]);
    join(room, c2);
    expect(a.social.inVoice.map((m) => m.id)).toEqual([0, 2]);

    send(room, c2, { t: 'leave' });
    expect(a.social.inVoice.map((m) => m.id)).toEqual([0]);
  });
});
