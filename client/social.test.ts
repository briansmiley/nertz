// The chat's lines as this window shows them (client/social.ts), fed by the server over a fake socket: the notice that
// a round is over waits until the table here has shown how it ended.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_RATE_COUNT, CHAT_RATE_MS, HOLD_MS, type ChatLine } from '../shared/chat';
import { inPlay, lcg, roomOf } from '../shared/testkit';

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  sent: { t: string }[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as { t: string });
  }
  close(): void {}
  deliver(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

beforeEach(() => {
  const storage = new Map<string, string>();
  const page = { origin: 'http://localhost:5173', search: '', reload: () => {} };
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('location', page);
  vi.stubGlobal('history', { replaceState: (_s: unknown, _t: string, url: string) => void (page.search = new URL(url, page.origin).search) });
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A window at a table, its chat empty: one that opened it, or (`again`) a page loaded again that was at it. */
async function atTable(again = false) {
  vi.resetModules();
  const net = await import('./net');
  const social = await import('./social');
  if (again) {
    sessionStorage.setItem('nertz.seat', JSON.stringify({ room: 'ABCD', name: 'Ada' }));
    location.search = '?room=ABCD';
    net.resume();
  } else net.create('Ada');
  const socket = FakeSocket.last!;
  socket.readyState = FakeSocket.OPEN;
  socket.onopen?.();
  socket.deliver(table('ABCD'));
  const state = () => social.currentSocial();
  /** Each line as the server passes it on: without the number the test knows it by, which is the one this window gives it. */
  const hear = (lines: Line[]) => lines.forEach(({ id: _, ...line }) => FakeSocket.last!.deliver({ t: 'chat', line }));
  return { ...net, ...social, state, hear, shown: () => state().lines.map((l) => l.id), passing: () => state().passing.map((p) => [p.line.id, p.at]) };
}

/** A snapshot of the table `code`, as seen from seat 0 (Ada). */
const table = (code: string) => ({ t: 'state', rev: 0, ack: -1, room: roomOf(inPlay([0, 1], lcg(8)), 0, { code }) });

/** The line drops and the window comes back to its table. Needs the fake timers. */
function reconnect(): void {
  FakeSocket.last!.onclose?.({ code: 1006, reason: '' });
  vi.advanceTimersByTime(300);
  const socket = FakeSocket.last!;
  socket.readyState = FakeSocket.OPEN;
  socket.onopen?.();
  socket.deliver(table('ABCD'));
}

type Line = ChatLine & { id: number };
let id = 0;
beforeEach(() => void (id = 0)); // (a window numbers its lines from 1)
const line = (said: ChatLine): Line => ({ ...said, id: ++id });
const over = (round: number) => line({ k: 'over', round, end: 'vote', best: [{ who: 1, name: 'Bo', points: 7 }] });
const said = (text: string) => line({ k: 'said', by: { who: 1, name: 'Bo' }, text });

describe('the notice that a round is over', () => {
  it('waits while the table here has yet to show that round, and comes in its place among the lines, and over the table from then', async () => {
    const t = await atTable();
    t.setUnrevealed(3);
    vi.setSystemTime(1000);
    const a = said('close one');
    const end = over(3);
    t.hear([a]);
    t.hear([end]);
    expect(t.shown()).toEqual([a.id]);
    expect(t.passing()).toEqual([[a.id, 1000]]);
    // Said while the end plays out: at once.
    vi.setSystemTime(5000);
    const b = said('gg');
    t.hear([b]);
    expect(t.shown()).toEqual([a.id, b.id]);
    // (Still the end of round 3: nothing changes.)
    t.setUnrevealed(3);
    expect(t.state().held).toEqual(end);
    // The winner is marked: it is let through, and passes over the table for as long as any line does from now, not from when it came.
    vi.setSystemTime(20000);
    t.setUnrevealed(null);
    expect(t.shown()).toEqual([a.id, end.id, b.id]);
    expect(t.passing()).toEqual([[end.id, 20000]]);
    expect(t.state().held).toBeNull();
    // And it is not held again, though a later round has the same number (the table started over).
    t.setUnrevealed(3);
    expect(t.shown()).toEqual([a.id, end.id, b.id]);
  });

  it('is shown at once where there is no end of that round to wait for', async () => {
    const t = await atTable();
    // No table in this window (or one that has shown it already).
    t.setUnrevealed(null);
    const first = over(1);
    t.hear([first]);
    expect(t.shown()).toEqual([first.id]);
    // The table here is on another round.
    t.setUnrevealed(3);
    const old = over(2);
    t.hear([old]);
    expect(t.shown()).toEqual([first.id, old.id]);
  });

  it('is let through if the next round is dealt before the end is shown, or the table goes', async () => {
    const t = await atTable();
    t.setUnrevealed(3);
    const end = over(3);
    t.hear([end]);
    expect(t.shown()).toEqual([]);
    t.setUnrevealed(4);
    expect(t.shown()).toEqual([end.id]);

    id = 0;
    const u = await atTable();
    u.setUnrevealed(5);
    const five = over(5);
    u.hear([five]);
    u.setUnrevealed(null);
    expect(u.shown()).toEqual([five.id]);
  });

  it('leaves the unread count to what people say', async () => {
    const t = await atTable();
    t.setUnrevealed(3);
    t.hear([over(3)]);
    t.setUnrevealed(null);
    expect(t.state().unread).toEqual([]);
  });
});

describe('the lines unread', () => {
  it('are those others said while the chat was closed, kept marked while it is open and let go when it is closed again', async () => {
    const t = await atTable();
    const a = said('one');
    const mine = line({ k: 'said', by: { who: 0, name: 'Ada' }, text: 'mine' });
    const b = said('two');
    t.hear([a, mine]);
    t.setOpen('voice');
    t.hear([b, over(1)]);
    expect(t.state().unread).toEqual([a.id, b.id]);
    // Open: still the same two (they are marked among the lines); what comes now is seen as it comes.
    t.setOpen('chat');
    t.hear([said('three')]);
    expect(t.state().unread).toEqual([a.id, b.id]);
    t.setOpen(null);
    expect(t.state().unread).toEqual([]);
    // (Opening the chat again from the voice slip is no closing of it.)
    const c = said('four');
    t.hear([c]);
    t.setOpen('chat');
    t.setOpen('chat');
    expect(t.state().unread).toEqual([c.id]);
  });

  it('are read, with every line over the table, when one of those is tapped', async () => {
    const t = await atTable();
    const a = said('one');
    const b = said('two');
    t.hear([a]);
    t.hear([b, over(1)]);
    expect(t.state().unread).toEqual([a.id, b.id]);
    t.readPassing();
    expect(t.state().unread).toEqual([]);
    expect(t.passing()).toEqual([]);
    // (The lines themselves are kept, for when the chat is opened.)
    expect(t.shown()).toEqual([a.id, b.id, id]);
  });
});

describe('the lines kept', () => {
  it('are the last few, and none that has gone is unread', async () => {
    const t = await atTable();
    t.setUnrevealed(3);
    const end = over(3);
    t.hear([end]);
    const all = Array.from({ length: t.LINES_KEPT + 2 }, (_, i) => said(`line ${i}`));
    t.hear(all);
    const last = all.slice(2).map((l) => l.id);
    expect(t.shown()).toEqual(last);
    expect(t.state().unread).toEqual(last);
    // The notice held back, from before them all, is let in among them: still no more.
    t.setUnrevealed(null);
    expect(t.shown()).toEqual(last);
  });

  it('stay over a reconnect, unread as they were, and go with the table', async () => {
    vi.useFakeTimers();
    const t = await atTable();
    const a = said('before');
    t.hear([a]);
    reconnect();
    const b = said('after');
    t.hear([b]);
    expect(t.shown()).toEqual([a.id, b.id]);
    expect(t.state().unread).toEqual([a.id, b.id]);
    t.leave();
    expect(t.shown()).toEqual([]);
    expect(t.state().unread).toEqual([]);
  });
});

describe('who comes and goes', () => {
  /** The table as it is with `others` at it besides you (Ada, 0), and whoever of them is `voice` in voice. */
  const now = (others: { id: number; away?: true; up?: 'left'; bot?: 'slow' }[], voice: number[], /* (a place in voice is kept for whoever is away: server/chat.ts) */ { code = 'ABCD', on = true, text = true } = {}) => {
    const socket = FakeSocket.last!;
    const base = table(code);
    const [me, other] = base.room.players;
    const players = [me!, ...others.map(({ id, away, ...p }) => ({ ...other!, name: `P${id}`, id, connected: !away, ...p }))];
    socket.deliver({ t: 'social', text, voice: on, watchText: true, watchVoice: true, inVoice: voice.map((id) => ({ id, muted: false, ...(others.some((o) => o.id === id && o.away) && { away: true }) })) });
    socket.deliver({ ...base, rev: ++rev, room: { ...base.room, players } });
  };
  let rev = 0;
  const [P1, P2, P3] = [{ id: 1 }, { id: 2 }, { id: 3 }];
  async function watched() {
    vi.useFakeTimers();
    rev = 0;
    const t = await atTable();
    const came = vi.spyOn(await import('./sound'), 'voiceCame').mockImplementation(() => {});
    now([P1], []);
    let had = 0;
    /** The lines told since last asked, once the moment they are gathered over has gone by, and the boops. */
    const told = () => {
      vi.advanceTimersByTime(t.GATHER_MS);
      const lines = t.state().lines.slice(had).flatMap((l) => (l.k === 'coming' ? [`${l.by.map((n) => n.name).join(', ')} ${l.on ? 'joined' : 'left'} ${l.to}`] : []));
      had = t.state().lines.length;
      return [lines, came.mock.calls.splice(0).map(([on]) => on)];
    };
    told();
    return { ...t, told };
  }

  it('is told in a line, those close together in one, with a boop for voice; not of you, a bot, or who was there as you came', async () => {
    const t = await watched();
    expect(t.state().lines).toEqual([]);
    now([P1, P2], []);
    now([P1, P2, P3, { id: 4, bot: 'slow' }], [0]);
    expect(t.told()).toEqual([['P2, P3 joined table'], []]);
    now([P1, P2, P3], [0, 1]);
    now([P1, P2, P3], [0, 1, 2]);
    expect(t.told()).toEqual([['P1, P2 joined voice'], [true]]);
    now([P1, P2, P3], [2, 3]);
    expect(t.told()).toEqual([['P3 joined voice', 'P1 left voice'], [true, false]]);
    now([P1, P2, P3], [2, 3, 1]);
    now([P1, P2, P3], [2, 3]); // in and out again before it is told
    expect(t.told()).toEqual([[], []]);
    // Gone from the table (up from their cards for good, which lie there still), and so from voice: one line.
    now([P1, P2, { id: 3, up: 'left' }], [2]);
    expect(t.told()).toEqual([['P3 left table'], [false]]);
    now([P1, P2], [2]);
    expect(t.told()).toEqual([[], []]);
    expect(t.state().unread).toEqual([]);
  });

  it('is not told of someone whose line drops and comes back, at the table or in voice', async () => {
    const t = await watched();
    now([P1], [1]);
    t.told();
    now([{ id: 1, away: true }], [1]);
    expect(t.told()).toEqual([[], []]);
    now([P1], [1]);
    expect(t.told()).toEqual([[], []]);
    // Their place kept for them no longer: then they have left it.
    now([{ id: 1, away: true }], [1]);
    t.told();
    now([P1], []);
    expect(t.told()).toEqual([['P1 left voice'], [false]]);
  });

  it('is told once this window\'s own line is back, of who came and went meanwhile and nobody else', async () => {
    const t = await watched();
    now([P1, P2], [1, 2]);
    t.told();
    FakeSocket.last!.onclose?.({ code: 1006, reason: '' });
    vi.advanceTimersByTime(300);
    FakeSocket.last!.readyState = FakeSocket.OPEN;
    FakeSocket.last!.onopen?.();
    expect(t.told()).toEqual([[], []]);
    now([P1, P3], [1]);
    expect(t.told()).toEqual([['P3 joined table', 'P2 left table'], [false]]);
  });

  it('has no line for what happened while text chat was off, though it is switched on the moment after', async () => {
    const t = await watched();
    now([P1], [], { text: false });
    now([P1], [1], { text: false });
    vi.advanceTimersByTime(t.GATHER_MS / 2);
    now([P1], [1]);
    expect(t.told()).toEqual([[], [true]]);
  });

  it('has no line with text chat off, nor for voice switched off, and nothing at the next table of the last', async () => {
    const t = await watched();
    now([P1, P2], [1], { text: false });
    expect(t.told()).toEqual([[], [true]]);
    now([P1, P2], [1]);
    expect(t.told()).toEqual([[], []]);
    now([P1, P2], [], { on: false });
    expect(t.told()).toEqual([[], [false]]);
    t.leave();
    t.create('Ada');
    FakeSocket.last!.readyState = FakeSocket.OPEN;
    FakeSocket.last!.onopen?.();
    now([P3], [3], { code: 'WXYZ' });
    expect(t.told()).toEqual([[], []]);
  });
});

describe('a page loaded again with everyone else\'s, for a new build', () => {
  it('says nothing of those who come back to voice: their places were kept', async () => {
    vi.useFakeTimers();
    const t = await atTable(true);
    const came = vi.spyOn(await import('./sound'), 'voiceCame').mockImplementation(() => {});
    const voice = (away: boolean) => FakeSocket.last!.deliver({ t: 'social', text: true, voice: true, watchText: true, watchVoice: true, inVoice: [{ id: 1, muted: false, ...(away && { away: true }) }] });
    const at = (rev: number, connected: boolean) => {
      const base = table('ABCD');
      const [me, other] = base.room.players;
      FakeSocket.last!.deliver({ ...base, rev, room: { ...base.room, players: [me, { ...other, id: 1, name: 'Bo', connected }] } });
    };
    t.leave();
    t.join('ABCD', 'Ada');
    FakeSocket.last!.readyState = FakeSocket.OPEN;
    FakeSocket.last!.onopen?.();
    voice(true);
    at(1, false);
    vi.advanceTimersByTime(t.GATHER_MS);
    at(2, true);
    voice(false);
    vi.advanceTimersByTime(t.GATHER_MS);
    expect(t.state().lines).toEqual([]);
    expect(came).not.toHaveBeenCalled();
  });
});

describe('a line said', () => {
  it('is not sent past the server\'s limit, and stays to send again once the first of those is long enough ago', async () => {
    const t = await atTable();
    vi.setSystemTime(1000);
    const sent = () => FakeSocket.last!.sent.filter((m) => m.t === 'chat');
    for (let i = 0; i < CHAT_RATE_COUNT; i++) expect(t.say(`line ${i}`)).toBe(true);
    expect(t.tooFast()).toBe(true);
    expect(t.say('one too many')).toBe(false);
    expect(sent()).toHaveLength(CHAT_RATE_COUNT);
    vi.setSystemTime(1000 + CHAT_RATE_MS);
    expect(t.tooFast()).toBe(false);
    expect(t.say('one too many')).toBe(true);
    expect(sent()).toHaveLength(CHAT_RATE_COUNT + 1);
  });
});

describe('voice', () => {
  const KEY = 'nertz.voice';
  const kept = () => JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as unknown;
  const told = () => FakeSocket.last!.sent.filter((m) => m.t === 'voice');
  /** A browser with a microphone to give (and no audio context: voice goes on without one). */
  const withMic = () => {
    const track = { enabled: true, stop: () => {} };
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [track], getAudioTracks: () => [track] }) } });
    return track;
  };
  const settled = () => new Promise((done) => setTimeout(done));

  it('is come back to by a page loaded again at its table (as every page is for a new build), muted if it was', async () => {
    const track = withMic();
    sessionStorage.setItem(KEY, JSON.stringify({ room: 'ABCD', muted: true }));
    await atTable(true);
    const voice = await import('./voice');
    await settled();
    expect(told()).toEqual([{ t: 'voice', on: true, muted: true }]);
    expect(track.enabled).toBe(false);
    // In voice, the window says so for the next reload, and how; out of it, nothing.
    expect(kept()).toEqual({ room: 'ABCD', muted: true });
    voice.setMuted(false);
    expect(kept()).toEqual({ room: 'ABCD', muted: false });
    voice.leaveVoice();
    expect(kept()).toBeNull();
  });

  it('is still come back to after a page loaded again before its microphone was given (a stale copy, renewed at once)', async () => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise(() => {}) } });
    sessionStorage.setItem(KEY, JSON.stringify({ room: 'ABCD', muted: true }));
    await atTable(true);
    await settled();
    expect(kept()).toEqual({ room: 'ABCD', muted: true });
    withMic();
    await atTable(true);
    await settled();
    expect(told()).toEqual([{ t: 'voice', on: true, muted: true }]);
  });

  it('goes through its level and gate once an audio context that started suspended runs, and out as it is whenever that context has stopped', async () => {
    const track = withMic();
    const wired = { stop: () => {} };
    /** An audio context that is suspended until told otherwise (`to`), as one made with no click may be: asking it to run does nothing. */
    class Ctx {
      state = 'suspended';
      currentTime = 0;
      resumes = 0;
      wirings = 0;
      /** How many times the microphone's level has been set. */
      levels = 0;
      heard: (() => void) | null = null;
      constructor() {
        made.push(this);
      }
      to(state: string): void {
        this.state = state;
        this.heard?.();
      }
      addEventListener(_type: string, fn: () => void): void {
        this.heard = fn;
      }
      removeEventListener(): void {
        this.heard = null;
      }
      resume(): Promise<void> {
        this.resumes++;
        return Promise.resolve();
      }
      close(): Promise<void> {
        return Promise.resolve();
      }
      createGain() {
        return { gain: { setTargetAtTime: () => void this.levels++ }, connect: (to: unknown) => to };
      }
      createAnalyser() {
        return { fftSize: 0, getFloatTimeDomainData() {}, connect: (to: unknown) => to };
      }
      createMediaStreamSource() {
        return { connect: (to: unknown) => to, disconnect() {} };
      }
      createMediaStreamDestination() {
        this.wirings++;
        return { stream: { getTracks: () => [wired], getAudioTracks: () => [wired] } };
      }
    }
    const made: Ctx[] = [];
    /** What a connection sends: the track it was given, until it is given another. */
    class Sender {
      constructor(public track: unknown) {}
      replaceTrack(to: unknown): Promise<void> {
        this.track = to;
        return Promise.resolve();
      }
    }
    const senders: Sender[] = [];
    class Connection {
      localDescription = null;
      connectionState = 'new';
      addTrack(t: unknown): void {
        senders.push(new Sender(t));
      }
      getSenders(): Sender[] {
        return senders;
      }
      createOffer(): Promise<object> {
        return Promise.resolve({});
      }
      setLocalDescription(): Promise<void> {
        return Promise.resolve();
      }
      close(): void {}
    }
    vi.stubGlobal('AudioContext', Ctx);
    vi.stubGlobal('RTCPeerConnection', Connection);
    vi.stubGlobal(
      'Audio',
      class {
        srcObject = null;
        pause(): void {}
      },
    );
    await atTable();
    // (Only now: the modules loaded above take a `document` for a whole page.)
    const presses = new Map<string, () => void>();
    vi.stubGlobal('document', { addEventListener: (type: string, fn: () => void) => void presses.set(type, fn), removeEventListener: (type: string) => void presses.delete(type) });
    const voice = await import('./voice');
    await voice.joinVoice();
    const ctx = made[0]!;
    FakeSocket.last!.deliver({ t: 'social', text: true, voice: true, watchText: true, watchVoice: true, inVoice: [{ id: 0, muted: false }, { id: 1, muted: false }] });
    const going = () => senders.map((s) => s.track);

    // Suspended: the microphone goes out as it is, and every press asks the context to run again.
    expect(going()).toEqual([track]);
    expect(voice.micInput()).toBeNull();
    expect([...presses.keys()].sort()).toEqual(['keydown', 'pointerup', 'touchend']);
    const asked = ctx.resumes;
    presses.get('pointerup')!();
    expect(ctx.resumes).toBe(asked + 1);

    // It runs: the microphone is wired, at its level, and the connection already up is given the wired track.
    ctx.to('running');
    await settled();
    expect(going()).toEqual([wired]);
    expect(ctx.levels).toBe(1);
    expect(voice.micInput()).toBe(0);
    expect(presses.size).toBe(0);

    // The phone stops it: asked to run again at once and at a press, and meanwhile the microphone as it is (the wired track would be silence).
    ctx.to('interrupted');
    expect(ctx.resumes).toBe(asked + 2);
    expect(presses.size).toBe(3);
    expect(going()).toEqual([track]);
    expect(voice.micInput()).toBeNull();

    // Running again: the same wiring, sent again.
    ctx.to('running');
    await settled();
    expect(going()).toEqual([wired]);
    expect(ctx.wirings).toBe(1);

    // Out of voice, no press is listened for.
    ctx.to('suspended');
    expect(presses.size).toBe(3);
    voice.leaveVoice();
    expect(presses.size).toBe(0);

    // All of it, as a feedback report then carries it (the clock stood still).
    const { voiceHistory } = await import('./voiceLog');
    expect(voiceHistory()).toEqual([
      '-0s joined',
      '-0s audio suspended, sending raw mic',
      '-0s link to 1 opened',
      '-0s audio running, sending mic with level, no gate',
      '-0s audio interrupted, sending raw mic',
      '-0s audio running, sending mic with level, no gate',
      '-0s audio suspended, sending raw mic',
      '-0s link to 1 closed',
      '-0s left',
    ]);
  });

  it('is not joined by a page that was in it at another table, or in none', async () => {
    withMic();
    sessionStorage.setItem(KEY, JSON.stringify({ room: 'WXYZ', muted: false }));
    await atTable(true);
    await settled();
    expect(told()).toEqual([]);
    expect(kept()).toBeNull();
    await atTable(true);
    await settled();
    expect(told()).toEqual([]);
  });

  it('is not joined by a page that was in it at that very table, if it did not sit back down there but came by itself', async () => {
    withMic();
    sessionStorage.setItem(KEY, JSON.stringify({ room: 'ABCD', muted: false }));
    await atTable();
    await settled();
    expect(told()).toEqual([]);
    expect(kept()).toBeNull();
  });

  describe('through a dropped connection', () => {
    /** Every microphone track the page has been given, in order (each asked for anew). */
    let given: { enabled: boolean; stopped: boolean; stop: () => void }[];
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      given = [];
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: () => {
            const track = { enabled: true, stopped: false, stop: () => void (track.stopped = true) };
            given.push(track);
            return Promise.resolve({ getTracks: () => [track], getAudioTracks: () => [track] });
          },
        },
      });
    });
    /** At the table and in voice, muted unless said. */
    const inVoice = async (muted = true) => {
      const t = await atTable();
      const voice = await import('./voice');
      await voice.joinVoice();
      voice.setMuted(muted);
      return { ...t, ...voice };
    };
    const drop = () => FakeSocket.last!.onclose?.({ code: 1006, reason: '' });
    /** The reconnect (made by now) is seated at the table again. */
    const back = async () => {
      const socket = FakeSocket.last!;
      socket.readyState = FakeSocket.OPEN;
      socket.onopen?.();
      socket.deliver({ t: 'social', text: true, voice: true, watchText: true, watchVoice: true, inVoice: [] });
      socket.deliver({ t: 'state', rev: 1, ack: -1, room: roomOf(inPlay([0, 1], lcg(8)), 0, { code: 'ABCD' }) });
      await vi.advanceTimersByTimeAsync(0);
    };

    it('keeps the microphone through a short one, asking for nothing again', async () => {
      await inVoice();
      drop();
      await vi.advanceTimersByTimeAsync(HOLD_MS - 1000);
      expect(given[0]?.stopped).toBe(false);
      await back();
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      expect(given).toHaveLength(1);
      expect(given[0]?.stopped).toBe(false);
      expect(kept()).toEqual({ room: 'ABCD', muted: true });
    });

    it('lets it go after HOLD_MS, and takes it again once back at the table if it was unmuted', async () => {
      await inVoice(false);
      drop();
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      expect(given[0]?.stopped).toBe(true);
      expect(told()).toEqual([]); // (there is no server to hear it)
      await back();
      expect(given).toHaveLength(2);
      expect(given[1]).toMatchObject({ enabled: true, stopped: false });
      expect(told()).toEqual([{ t: 'voice', on: true, muted: false }]);
      expect(kept()).toEqual({ room: 'ABCD', muted: false });
    });

    it('lets it go after HOLD_MS and does not take it again if it was muted', async () => {
      await inVoice();
      drop();
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      expect(given[0]?.stopped).toBe(true);
      expect(kept()).toBeNull();
      await back();
      expect(given).toHaveLength(1);
    });

    it('is taken again muted, if muted after it was let go', async () => {
      const v = await inVoice(false);
      drop();
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      v.setMicLevel(0);
      await back();
      expect(given[1]).toMatchObject({ enabled: false, stopped: false });
      expect(told()).toEqual([{ t: 'voice', on: true, muted: true }]);
    });

    it('is not taken again if voice, or the table, was left after it was let go', async () => {
      for (const how of ['voice', 'table'] as const) {
        given = [];
        const v = await inVoice(false);
        drop();
        await vi.advanceTimersByTimeAsync(HOLD_MS);
        expect(kept()).toEqual({ room: 'ABCD', muted: false });
        if (how === 'voice') v.leaveVoice();
        else {
          v.leave();
          v.join('ABCD', 'Ada');
        }
        expect(kept()).toBeNull();
        await back();
        expect(given).toHaveLength(1);
        expect(told()).toEqual([]);
      }
    });

    it('is let go on time though the browser gave it only after the line went down', async () => {
      const v = await atTable();
      const voice = await import('./voice');
      const joining = voice.joinVoice();
      drop();
      await joining;
      expect(given[0]?.stopped).toBe(false);
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      expect(given[0]?.stopped).toBe(true);
      await back();
      expect(given).toHaveLength(2);
      expect(told()).toEqual([{ t: 'voice', on: true, muted: false }]);
      v.leave();
      expect(given[1]?.stopped).toBe(true);
    });

    it('is let go as it comes, if the browser gives it once that time is over, or after Leave', async () => {
      for (const how of ['late', 'left'] as const) {
        const track = { enabled: true, stopped: false, stop: () => void (track.stopped = true) };
        let give = () => {};
        vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise((done) => (give = () => done({ getTracks: () => [track], getAudioTracks: () => [track] }))) } });
        await atTable();
        const voice = await import('./voice');
        const joining = voice.joinVoice();
        drop();
        if (how === 'left') voice.leaveVoice();
        else await vi.advanceTimersByTimeAsync(HOLD_MS);
        give();
        await joining;
        expect(track.stopped).toBe(true);
      }
    });

    it('gives up the place the server kept, if voice was left with the line down', async () => {
      const v = await inVoice();
      drop();
      v.leaveVoice();
      await vi.advanceTimersByTimeAsync(300);
      const socket = FakeSocket.last!;
      socket.readyState = FakeSocket.OPEN;
      socket.onopen?.();
      socket.deliver({ t: 'social', text: true, voice: true, watchText: true, watchVoice: true, inVoice: [{ id: 0, muted: true, away: true }] });
      expect(told()).toEqual([{ t: 'voice', on: false, muted: true }]);
    });

    it('is not taken again if voice is left while it is held', async () => {
      const v = await inVoice();
      drop();
      await vi.advanceTimersByTimeAsync(1000);
      v.outOfVoice();
      expect(given[0]?.stopped).toBe(true);
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      await back();
      expect(given).toHaveLength(1);
      expect(kept()).toBeNull();
    });
  });
});
