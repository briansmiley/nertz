// The chat's lines as this window shows them (client/social.ts), fed by the server over a fake socket: the notice that
// a round is over waits until the table here has shown how it ended.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_RATE_COUNT, CHAT_RATE_MS, HOLD_MS, type ChatLine, type SocialSettings, type VoiceMember } from '../shared/chat';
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

/** The host's switches and who is in voice, as the server says it. */
const voices = (inVoice: VoiceMember[], held: VoiceMember[] = [], switches: Partial<SocialSettings> = {}) => ({ t: 'social', text: true, voice: true, watchText: true, watchVoice: true, ...switches, inVoice, held });

/** A window at a table, its chat empty: one that opened it, or (`again`) a page loaded again that was at it, its place in voice held for it or not (`held`). */
async function atTable(again = false, held: VoiceMember[] = []) {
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
  socket.deliver(voices([], held));
  socket.deliver(table('ABCD'));
  const state = () => social.currentSocial();
  /** Each line as the server passes it on: without the number the test knows it by, which is the one this window gives it. */
  const hear = (lines: Line[]) => lines.forEach(({ id: _, ...line }) => FakeSocket.last!.deliver({ t: 'chat', line }));
  return { ...net, ...social, state, hear, shown: () => state().lines.map((l) => l.id), passing: () => state().passing.map((p) => [p.line.id, p.at]) };
}

/** A snapshot of the table `code`, as seen from seat 0 (Ada). */
const table = (code: string) => ({ t: 'state', rev: 0, ack: -1, room: roomOf(inPlay([0, 1], lcg(8)), 0, { code }) });

/** The line drops, and a new one is open: the server has yet to say anything on it. Needs the fake timers. */
function reopen(): void {
  FakeSocket.last!.onclose?.({ code: 1006, reason: '' });
  vi.advanceTimersByTime(300);
  FakeSocket.last!.readyState = FakeSocket.OPEN;
  FakeSocket.last!.onopen?.();
}

/** The line drops and the window comes back to its table. */
function reconnect(): void {
  reopen();
  FakeSocket.last!.deliver(table('ABCD'));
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
  const now = (others: { id: number; away?: true; up?: 'left'; bot?: 'slow' }[], voice: number[], /* (a place in voice is kept for whoever is away: server/chat.ts) */ { code = 'ABCD', on = true, text = true, as = 0 } = {}) => {
    const socket = FakeSocket.last!;
    const base = table(code);
    const [me, other] = base.room.players;
    const [held, inVoice] = [true, false].map((gone) => voice.filter((id) => others.some((o) => o.id === id && o.away) === gone).map((id) => ({ id, muted: false })));
    const players = [me!, ...others.map(({ id, away, ...p }) => ({ ...other!, name: `P${id}`, id, connected: !away, ...p }))];
    socket.deliver(voices(inVoice!, held, { text, voice: on }));
    socket.deliver({ ...base, rev: ++rev, room: { ...base.room, me: as, players: as === 0 ? players : [{ ...me!, id: as }, ...players.slice(1)] } });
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
    reopen();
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

  it('has none for it either if this window\'s own line dropped before it was told, and text chat was on again by the time it was back', async () => {
    const t = await watched();
    now([P1], [], { text: false });
    now([P1], [1], { text: false });
    vi.advanceTimersByTime(t.GATHER_MS / 2);
    reopen();
    now([P1], [1]);
    expect(t.told()).toEqual([[], [true]]);
  });

  it('has none for yourself, come back as someone else (signed in, or sent away while the line was down)', async () => {
    const t = await watched();
    now([P1], [1]);
    t.told();
    reopen();
    now([P1, { id: 0, away: true }], [1, 0], { as: 5 });
    expect(t.told()).toEqual([[], []]);
    now([P1], [1], { as: 5 });
    expect(t.told()).toEqual([['Ada left table'], [false]].map((x, i) => (i ? x : ['P0 left table'])));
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
    const bo = [{ id: 1, muted: false }];
    const voice = (away: boolean) => FakeSocket.last!.deliver(away ? voices([], bo) : voices(bo));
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
  const told = () => FakeSocket.last!.sent.filter((m) => m.t === 'voice');
  /** You (0), and your place in voice as the server has it. */
  const you = (muted = false) => [{ id: 0, muted }];
  /** A browser with a microphone to give (and no audio context: voice goes on without one). */
  const withMic = () => {
    const track = { enabled: true, stop: () => {} };
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [track], getAudioTracks: () => [track] }) } });
    return track;
  };
  const settled = () => new Promise((done) => setTimeout(done));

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
    FakeSocket.last!.deliver(voices([{ id: 0, muted: false }, { id: 1, muted: false }]));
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
    await atTable(true);
    await settled();
    expect(told()).toEqual([]);
    await atTable(true);
    await settled();
    expect(told()).toEqual([]);
  });

  describe('and who may open the microphone', () => {
    interface Track {
      enabled: boolean;
      stopped: boolean;
      stop: () => void;
    }
    /** Every microphone track the page has been given, in order (each asked for anew). */
    let given: Track[];
    /** Set, the browser gives none until it is called. */
    let give: (() => void) | null;
    let late: boolean;
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      [given, give, late] = [[], null, false];
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: () => {
            const track: Track = { enabled: true, stopped: false, stop: () => void (track.stopped = true) };
            const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
            return new Promise((done) => {
              give = () => (given.push(track), done(stream));
              if (!late) give();
            });
          },
        },
      });
    });
    /** What the page does as it goes (`pagehide`), the last one loaded. */
    let going = () => {};
    beforeEach(() => vi.stubGlobal('addEventListener', (type: string, fn: () => void) => type === 'pagehide' && (going = fn)));
    const soon = () => vi.advanceTimersByTimeAsync(0);
    /** The tracks that can be heard now. */
    const heard = () => given.filter((t) => t.enabled && !t.stopped).length;
    const held = () => given.filter((t) => !t.stopped).length;
    /** A page at the table (loaded again, or not), the server holding `place` for it or nothing. */
    const page = async (again: boolean, place: VoiceMember[] = []) => {
      const t = await atTable(again, place);
      await soon();
      return { ...t, ...(await import('./voice')) };
    };
    /** This page is loaded again: it goes, its microphone with it, and the next is seated, the server holding `place`. */
    const reload = (place: VoiceMember[]) => {
      going();
      given = [];
      return page(true, place);
    };
    /** At the table and in voice by a press of Join, as the server has it too. */
    const inVoice = async (muted = false) => {
      const v = await page(false);
      await v.joinVoice();
      if (muted) v.setMuted(true);
      FakeSocket.last!.deliver(voices(you(muted)));
      return v;
    };
    const drop = () => FakeSocket.last!.onclose?.({ code: 1006, reason: '' });
    /** The reconnect (made by now) is seated at the table again, as `me`, the server holding `place`. */
    const back = async (place: VoiceMember[], me = 0, code = 'ABCD') => {
      const socket = FakeSocket.last!;
      socket.readyState = FakeSocket.OPEN;
      socket.onopen?.();
      socket.deliver(voices([], place));
      expect(told()).toEqual([]); // (not before it is seated: who it is there is not known yet)
      const { room, ...msg } = table(code);
      socket.deliver({ ...msg, rev: 1, room: { ...room, me, players: room.players.map((p) => (p.id === 0 ? { ...p, id: me } : p)) } });
      await soon();
    };
    const away = (ms: number) => vi.advanceTimersByTimeAsync(ms);

    it('is a press of Join', async () => {
      const v = await inVoice();
      expect(told()).toEqual([{ t: 'voice', on: true, muted: false }]);
      expect(heard()).toBe(1);
      v.leaveVoice();
      expect(told().at(-1)).toEqual({ t: 'voice', on: false, muted: false });
      expect(held()).toBe(0);
    });

    it('or the place the server holds still for a page loaded again, muted if either says so', async () => {
      for (const [was, place, muted] of [[false, you(), false], [true, you(true), true], [true, you(), true], [false, you(true), true]] as const) {
        given = [];
        await inVoice(was);
        await reload(place);
        expect(told()).toEqual([{ t: 'voice', on: true, muted }]);
        expect([held(), heard()]).toEqual([1, muted ? 0 : 1]);
      }
      await inVoice();
      await reload([]);
      expect(given).toEqual([]);
    });

    it('is handed on by a page loaded again twice over, before it was seated', async () => {
      await inVoice();
      going();
      vi.resetModules();
      await import('./voice');
      await reload(you());
      expect(heard()).toBe(1);
    });

    it('and no other window\'s: not another tab or device of the same player, a copy of this one, or a page back as someone else', async () => {
      await page(true, you());
      expect(given).toEqual([]);
      await inVoice(); // (its storage copied now, while it is in voice)
      given = [];
      const other = await page(true, you());
      expect([given.length, told().length, other.currentVoice().inVoice]).toEqual([0, 0, false]);
      await other.joinVoice();
      expect(told()).toEqual([{ t: 'voice', on: true, muted: false }]);
      await reload([{ id: 1, muted: false }]);
      expect(given).toEqual([]);
      sessionStorage.setItem(KEY, JSON.stringify({ room: 'ABCD', muted: false })); // (the build before's)
      await page(true, you());
      expect(given).toEqual([]);
    });

    it('is kept through a short drop, asking for nothing again', async () => {
      await inVoice(true);
      drop();
      await away(HOLD_MS - 1000);
      expect(held()).toBe(1);
      await back(you(true));
      await away(HOLD_MS);
      expect(given).toHaveLength(1);
      expect([held(), heard()]).toEqual([1, 0]);
      expect(told()).toEqual([{ t: 'voice', on: true, muted: true }]);
    });

    it('is let go after HOLD_MS, and taken again by a page that was in voice, muted as it is, whatever the server has kept (after a crash: nothing, or not the last of it)', async () => {
      for (const place of [you(), you(true), []]) {
        for (const muted of [false, true]) {
          vi.clearAllTimers(); // (the last page's: it is gone)
          given = [];
          const v = await inVoice(muted);
          drop();
          await away(HOLD_MS);
          expect(held()).toBe(0);
          await back(place);
          expect([held(), heard()]).toEqual([1, muted ? 0 : 1]);
          expect(v.currentVoice().inVoice).toBe(true);
          expect(told()).toEqual([{ t: 'voice', on: true, muted }]);
        }
      }
    });

    it('is muted once a minute has gone by without a word from the server, and as it was before that, however the page comes back', async () => {
      /** The laptop sleeps: the clock goes on, and no timer does. */
      const sleep = (ms: number) => void vi.setSystemTime(Date.now() + ms);
      const ways: [string, (ms: number, v: Awaited<ReturnType<typeof inVoice>>) => Promise<unknown>][] = [
        ['the line down', async (ms) => (drop(), await away(ms), drop(), await away(5000), back(you()))],
        ['asleep, the line gone unnoticed', async (ms) => (sleep(ms), drop(), await away(300), back([]))],
        ['down, then asleep while the microphone is held', async (ms) => (drop(), sleep(ms), await away(300), back(you()))],
        ['asleep, the line still up: the first word', async (ms) => (sleep(ms), FakeSocket.last!.deliver(voices(you())))],
        ['asleep, the line still up: before any word', async (ms) => (sleep(ms), away(120))],
        ['down, and loaded again', async (ms) => (drop(), await away(ms), reload(you()))],
        ['asleep, and loaded again', async (ms) => (sleep(ms), reload(you()))],
      ];
      for (const [how, go] of ways) {
        for (const [ms, muted] of [[50_000, false], [61_000, true], [3_600_000, true]] as const) {
          vi.clearAllTimers();
          given = [];
          const v = await inVoice();
          await go(ms, v);
          const now = await import('./voice');
          expect([held(), heard(), now.currentVoice().inVoice, now.currentVoice().muted], `${how}, ${ms}`).toEqual([1, muted ? 0 : 1, true, muted]);
          expect(told().at(-1), `${how}, ${ms}`).toEqual({ t: 'voice', on: true, muted });
          now.setMuted(false); // (the microphone, pressed)
          FakeSocket.last!.deliver(voices(you()));
          await away(240);
          expect(heard(), `${how}, ${ms}: pressed`).toBe(1);
        }
      }
    });

    it('is silent from the first moment awake, and a press then holds though the server has yet to say a word', async () => {
      const v = await inVoice();
      vi.setSystemTime(Date.now() + 3_600_000);
      await away(120);
      expect(heard()).toBe(0);
      v.setMuted(false);
      await away(240);
      expect(heard()).toBe(1);
      v.leaveVoice();
      vi.setSystemTime(Date.now() + 3_600_000);
      await v.joinVoice();
      FakeSocket.last!.deliver(voices(you()));
      expect(heard()).toBe(1);
    });

    it('is let go at once by a window back as someone else: sent away, or signed in, whatever place they have', async () => {
      for (const place of [[], [{ id: 2, muted: false }]]) {
        given = [];
        const v = await inVoice();
        drop();
        await away(300);
        await back(place, 2);
        expect([held(), given.length, v.currentVoice().inVoice]).toEqual([0, 1, false]);
        expect(told().filter((m) => (m as unknown as { on: boolean }).on)).toEqual([]);
      }
    });

    it('is let go by a window told as it comes back that the switches put it out meanwhile', async () => {
      const v = await inVoice();
      drop();
      await away(300);
      FakeSocket.last!.readyState = FakeSocket.OPEN;
      FakeSocket.last!.deliver({ t: 'outOfVoice' });
      await back([]);
      expect([held(), v.currentVoice().inVoice]).toEqual([0, false]);
      expect(told()).toEqual([]);
    });

    it('is muted, or not, as said with the line down, though the page is loaded again before the server has heard it', async () => {
      for (const again of [false, true]) {
        given = [];
        const v = await inVoice();
        drop();
        v.setMicLevel(0);
        await away(300);
        await (again ? reload(you()) : back(you()));
        expect([held(), heard()]).toEqual([1, 0]);
        expect(told()).toEqual([{ t: 'voice', on: true, muted: true }]);
      }
      given = [];
      const v = await inVoice(true);
      drop();
      v.setMuted(false);
      await away(300);
      await back(you(true));
      expect(heard()).toBe(1);
    });

    it('is not opened after Leave, heard by the server or not: the place is given up', async () => {
      for (const when of ['before the line went', 'with it down', 'with it down, and loaded again']) {
        given = [];
        const v = await inVoice();
        if (when === 'before the line went') v.leaveVoice(); // (sent, and lost with the line)
        drop();
        v.leaveVoice();
        await away(300);
        if (when.endsWith('again')) await reload(you());
        else await back(you());
        expect(held(), when).toBe(0);
        expect(told(), when).toMatchObject(when.endsWith('again') ? [] : [{ t: 'voice', on: false }]);
      }
    });

    it('is not opened after the table was left with the line down, by way of another table or not', async () => {
      for (const by of [[], ['WXYZ']]) {
        given = [];
        const v = await inVoice();
        drop();
        v.leave();
        expect(held()).toBe(0);
        for (const code of by) {
          v.join(code, 'Ada');
          await back([], 0, code);
        }
        v.join('ABCD', 'Ada');
        await back(you());
        expect([held(), v.currentVoice().inVoice]).toEqual([0, false]);
        expect(told()).toMatchObject([{ t: 'voice', on: false }]);
      }
    });

    it('is not carried to another table', async () => {
      const v = await inVoice();
      v.join('WXYZ', 'Ada');
      await back([], 0, 'WXYZ');
      expect([held(), v.currentVoice().inVoice]).toEqual([0, false]);
      expect(told()).toEqual([]);
    });

    it('is not asked for by a Join pressed while the line is down', async () => {
      const v = await page(false);
      drop();
      await v.joinVoice();
      expect([given.length, v.currentVoice().inVoice]).toEqual([0, false]);
    });

    it('is not waited for once the switches keep you out, though they let you in again before the browser gives it', async () => {
      for (const off of [{ voice: false }, { watchVoice: false }]) {
        [late, given] = [true, []];
        const v = await page(false);
        if (!('voice' in off)) FakeSocket.last!.deliver({ ...table('ABCD'), rev: 1, room: { ...table('ABCD').room, seat: null } });
        const joining = v.joinVoice();
        FakeSocket.last!.deliver(voices([], [], off));
        expect(v.currentVoice().inVoice).toBe(false);
        FakeSocket.last!.deliver(voices([]));
        give!();
        await joining;
        expect(held()).toBe(0);
        expect(told()).toEqual([]);
      }
    });

    it('is stopped at once by Leave, and silent at once if muted, while it is still being wired up', async () => {
      let loaded = () => {};
      const node = () => ({ gain: { setTargetAtTime() {} }, fftSize: 0, connect: (to: unknown) => to, disconnect() {}, getFloatTimeDomainData() {} });
      vi.stubGlobal(
        'AudioContext',
        class {
          state = 'running';
          audioWorklet = { addModule: () => new Promise<void>((done) => (loaded = done)) };
          createGain = node;
          createAnalyser = node;
          createMediaStreamSource = node;
          createMediaStreamDestination = () => ({ stream: { getTracks: () => [], getAudioTracks: () => [] } });
          addEventListener() {}
          removeEventListener() {}
          resume = () => Promise.resolve();
          close = () => Promise.resolve();
        },
      );
      const v = await page(false);
      vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} }); // (only now: the modules loaded above take a `document` for a whole page)
      v.setMuted(true);
      const joining = v.joinVoice();
      await soon();
      expect([held(), heard()]).toEqual([1, 0]);
      v.setMuted(false);
      expect(heard()).toBe(1);
      expect(told()).toEqual([]);
      v.leaveVoice();
      expect(held()).toBe(0);
      loaded();
      await joining;
      expect(v.currentVoice().status).toBe('off');
      expect(told()).toMatchObject([{ t: 'voice', on: false }]);
    });

    it('is let go by a window the server has in voice for another word of yours than the last', async () => {
      const v = await inVoice();
      FakeSocket.last!.deliver({ t: 'outOfVoice' });
      expect([held(), v.currentVoice().inVoice]).toEqual([0, false]);
      FakeSocket.last!.deliver(voices(you(true))); // (a mute of yours reached it just after, with voice on again)
      expect(told().at(-1)).toMatchObject({ on: false });
    });
  });
});
