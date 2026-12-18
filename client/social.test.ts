// The chat's lines as this window shows them (client/social.ts), fed by the server over a fake socket: the notice that
// a round is over waits until the table here has shown how it ended.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_RATE_COUNT, CHAT_RATE_MS, type ChatEvent, type ChatLine } from '../shared/chat';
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

/** A window at a table, its chat empty. */
async function atTable() {
  vi.resetModules();
  const net = await import('./net');
  const social = await import('./social');
  net.create('Ada');
  const socket = FakeSocket.last!;
  socket.readyState = FakeSocket.OPEN;
  socket.onopen?.();
  socket.deliver(table('ABCD'));
  const state = () => social.currentSocial();
  const hear = (lines: ChatLine[], history = false) => FakeSocket.last!.deliver({ t: 'chat', lines, history });
  return { ...net, ...social, state, hear, shown: () => state().lines.map((l) => l.id), passing: () => state().passing.map((p) => [p.line.id, p.at]) };
}

/** A snapshot of the table `code`, as seen from seat 0 (Ada). */
const table = (code: string) => ({ t: 'state', rev: 0, ack: -1, room: roomOf(inPlay([0, 1], lcg(8)), 0, { code }) });

/** The line drops and the window comes back to its table (`code`), sent first the history since it first came there (`lines`). Needs the fake timers. */
function reconnect(lines: ChatLine[], code = 'ABCD'): void {
  FakeSocket.last!.onclose?.({ code: 1006, reason: '' });
  vi.advanceTimersByTime(300);
  const socket = FakeSocket.last!;
  socket.readyState = FakeSocket.OPEN;
  socket.onopen?.();
  socket.deliver({ t: 'chat', lines, history: true });
  socket.deliver(table(code));
}

let id = 0;
const line = (event: ChatEvent): ChatLine => ({ ...event, id: ++id, at: 0 });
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
    // Said while the end plays out, and a snipe in the last instant: at once.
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
    // What the room remembers, sent to a window as it sits down.
    const end = over(3);
    t.hear([first, old, end], true);
    expect(t.shown()).toEqual([first.id, old.id, end.id]);
  });

  it('is let through if the next round is dealt before the end is shown, or the table goes', async () => {
    const t = await atTable();
    t.setUnrevealed(3);
    const end = over(3);
    t.hear([end]);
    expect(t.shown()).toEqual([]);
    t.setUnrevealed(4);
    expect(t.shown()).toEqual([end.id]);

    const u = await atTable();
    u.setUnrevealed(5);
    const five = over(5);
    u.hear([five]);
    u.setUnrevealed(null);
    expect(u.shown()).toEqual([five.id]);
  });

  it('stays held through the history sent again on a reconnect, while the table is still showing that end', async () => {
    const t = await atTable();
    t.setUnrevealed(3);
    const a = said('hi');
    const end = over(3);
    t.hear([a]);
    t.hear([end]);
    t.hear([a, end], true);
    expect(t.shown()).toEqual([a.id]);
    t.setUnrevealed(null);
    expect(t.shown()).toEqual([a.id, end.id]);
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

describe('what was said while the line was down', () => {
  it('is news as the window comes back: unread, and over the table, past the last line it had', async () => {
    vi.useFakeTimers();
    const t = await atTable();
    t.hear([], true); // (sat down: nothing said since)
    const a = said('before');
    t.hear([a]);
    t.readPassing();
    vi.setSystemTime(20_000);
    const b = said('meanwhile');
    const dealt = line({ k: 'started', round: 2 });
    reconnect([a, b, dealt]);
    expect(t.shown()).toEqual([a.id, b.id, dealt.id]);
    expect(t.state().unread).toEqual([b.id]);
    expect(t.passing()).toEqual([
      [b.id, 20_300],
      [dealt.id, 20_300],
    ]); // (as it is back, after the 300ms the reconnect waits)
    // Back again with nothing said meanwhile: nothing new.
    t.readPassing();
    reconnect([a, b, dealt]);
    expect(t.state().unread).toEqual([]);
    expect(t.passing()).toEqual([]);
  });

  it('is not the history sent as you sit down (a page loaded again), nor at the table you go to next', async () => {
    vi.useFakeTimers();
    const t = await atTable();
    t.hear([said('one'), said('two'), said('three')], true);
    expect(t.state().unread).toEqual([]);
    expect(t.passing()).toEqual([]);
    // Another table, whose lines count from 1 again: the last line had at the one before is nothing to it.
    t.leave();
    t.create('Ada');
    FakeSocket.last!.readyState = FakeSocket.OPEN;
    FakeSocket.last!.onopen?.();
    const there = (n: number): ChatLine => ({ k: 'said', by: { who: 1, name: 'Bo' }, text: `there ${n}`, id: n, at: 0 });
    t.hear([there(1)], true);
    FakeSocket.last!.deliver(table('WXYZ'));
    expect(t.state().unread).toEqual([]);
    reconnect([there(1), there(2)], 'WXYZ');
    expect(t.state().unread).toEqual([2]);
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
    await atTable();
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
    await atTable();
    await settled();
    expect(kept()).toEqual({ room: 'ABCD', muted: true });
    withMic();
    await atTable();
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

  it("plays the others' voices at the Voice level: through the audio context while it runs, the element muted; by the element while it does not, silent at 0", async () => {
    withMic();
    /** The gains that go to the speakers, and what the streams' sources feed. */
    const played: { gain: { value: number } }[] = [];
    const fed: unknown[] = [];
    class Ctx {
      state = 'suspended';
      currentTime = 0;
      destination = {};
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
      resume = () => Promise.resolve();
      close = () => Promise.resolve();
      createGain() {
        const g = {
          gain: { value: 1, setTargetAtTime() {} },
          connect: (to: unknown): unknown => {
            if (to === this.destination) played.push(g);
            return to;
          },
        };
        return g;
      }
      createAnalyser() {
        return { fftSize: 0, getFloatTimeDomainData() {}, connect: (to: unknown) => to };
      }
      createMediaStreamSource() {
        return {
          connect: (to: unknown): unknown => {
            fed.push(to);
            return to;
          },
          disconnect() {},
        };
      }
      createMediaStreamDestination() {
        return { stream: { getTracks: () => [], getAudioTracks: () => [] } };
      }
    }
    const made: Ctx[] = [];
    const connections: { ontrack: ((e: { streams: object[] }) => void) | null }[] = [];
    vi.stubGlobal('AudioContext', Ctx);
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        localDescription = null;
        ontrack = null;
        constructor() {
          connections.push(this);
        }
        addTrack(): void {}
        getSenders = () => [];
        createOffer = () => Promise.resolve({});
        setLocalDescription = () => Promise.resolve();
        close(): void {}
      },
    );
    const elements: { volume: number; muted: boolean }[] = [];
    vi.stubGlobal(
      'Audio',
      class {
        srcObject = null;
        volume = 1;
        muted = false;
        constructor() {
          elements.push(this);
        }
        play = () => Promise.resolve();
        pause(): void {}
      },
    );
    await atTable();
    vi.stubGlobal('document', { documentElement: { classList: { toggle() {} } }, addEventListener() {}, removeEventListener() {} });
    const voice = await import('./voice');
    const { setLevel } = await import('./prefs');
    await voice.joinVoice();
    const ctx = made[0]!;
    FakeSocket.last!.deliver({ t: 'social', text: true, voice: true, watchText: true, watchVoice: true, inVoice: [{ id: 0, muted: false }, { id: 1, muted: false }] });
    connections[0]!.ontrack!({ streams: [{}] });
    const [element] = elements;
    const [gain] = played;
    const heard = () => ({ gain: gain!.gain.value, volume: element!.volume, muted: element!.muted });
    expect(played).toHaveLength(1); // (their voice only: never your own microphone)
    expect(fed).toContain(gain);

    // The context is not running: the element plays, at the level, and at 0 it is muted (all an iPhone heeds).
    setLevel('voice', 0.5);
    expect(heard()).toEqual({ gain: 0, volume: 0.25, muted: false });
    setLevel('voice', 0);
    expect(heard()).toEqual({ gain: 0, volume: 0, muted: true });

    // It runs: the gain plays it, at the level, and the element is muted.
    setLevel('voice', 0.5);
    ctx.to('running');
    await settled();
    expect(heard()).toEqual({ gain: 0.25, volume: 0.25, muted: true });
    setLevel('voice', 1);
    expect(heard()).toEqual({ gain: 1, volume: 1, muted: true });

    // Stopped again (the phone was locked): the element again, the gain shut.
    ctx.to('interrupted');
    expect(heard()).toEqual({ gain: 0, volume: 1, muted: false });
    voice.leaveVoice();
  });

  it('is not joined by a page that was in it at another table, or in none', async () => {
    withMic();
    sessionStorage.setItem(KEY, JSON.stringify({ room: 'WXYZ', muted: false }));
    await atTable();
    await settled();
    expect(told()).toEqual([]);
    expect(kept()).toBeNull();
    await atTable();
    await settled();
    expect(told()).toEqual([]);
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
      const v = await inVoice();
      drop();
      await vi.advanceTimersByTimeAsync(v.HOLD_MS - 1000);
      expect(given[0]?.stopped).toBe(false);
      await back();
      await vi.advanceTimersByTimeAsync(v.HOLD_MS);
      expect(given).toHaveLength(1);
      expect(given[0]?.stopped).toBe(false);
      expect(kept()).toEqual({ room: 'ABCD', muted: true });
    });

    it('lets it go after HOLD_MS, and takes it again once back at the table if it was unmuted', async () => {
      const v = await inVoice(false);
      drop();
      await vi.advanceTimersByTimeAsync(v.HOLD_MS);
      expect(given[0]?.stopped).toBe(true);
      expect(told()).toEqual([]); // (there is no server to hear it)
      await back();
      expect(given).toHaveLength(2);
      expect(given[1]).toMatchObject({ enabled: true, stopped: false });
      expect(told()).toEqual([{ t: 'voice', on: true, muted: false }]);
      expect(kept()).toEqual({ room: 'ABCD', muted: false });
    });

    it('lets it go after HOLD_MS and does not take it again if it was muted', async () => {
      const v = await inVoice();
      drop();
      await vi.advanceTimersByTimeAsync(v.HOLD_MS);
      expect(given[0]?.stopped).toBe(true);
      expect(kept()).toBeNull();
      await back();
      expect(given).toHaveLength(1);
    });

    it('is not taken again if voice is left while it is held', async () => {
      const v = await inVoice();
      drop();
      await vi.advanceTimersByTimeAsync(1000);
      v.outOfVoice();
      expect(given[0]?.stopped).toBe(true);
      await vi.advanceTimersByTimeAsync(v.HOLD_MS);
      await back();
      expect(given).toHaveLength(1);
      expect(kept()).toBeNull();
    });
  });
});
