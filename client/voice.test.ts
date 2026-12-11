import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./net', () => ({ current: () => ({ room: { me: 1 } }), post: () => true }));

/** A microphone track as the browser gives one: the system can mute or end it, we only enable or disable it. */
class Track {
  kind = 'audio';
  enabled = true;
  muted = false;
  readyState: 'live' | 'ended' = 'live';
  onended: (() => void) | null = null;
  onunmute: (() => void) | null = null;
  stop() {
    this.readyState = 'ended';
  }
}
class Stream {
  constructor(readonly track: Track) {}
  getTracks = () => [this.track];
  getAudioTracks = () => [this.track];
}
/** A connection to another player: what it sends is its senders' tracks. */
class Peer {
  static all: Peer[] = [];
  senders: { track: Track | null; replaceTrack: (t: Track | null) => Promise<void> }[] = [];
  constructor() {
    Peer.all.push(this);
  }
  addTrack(t: Track) {
    const s = { track: t as Track | null, replaceTrack: async (n: Track | null) => void (s.track = n) };
    this.senders.push(s);
  }
  getSenders = () => this.senders;
  createOffer = async () => ({ type: 'offer', sdp: '' });
  setLocalDescription = async () => {};
  localDescription = null;
  close() {}
}

let listeners: Map<string, () => void>;
let doc: { visibilityState: string };
let tracks: Track[];
let refuse: boolean;
const flush = () => new Promise((r) => setTimeout(r, 0));

async function inVoice() {
  const voice = await import('./voice');
  await voice.joinVoice();
  voice.sync([
    { id: 1, muted: false },
    { id: 2, muted: false },
  ]);
  return voice;
}
const sending = () => Peer.all[0]!.senders[0]!.track;

beforeEach(() => {
  vi.resetModules();
  listeners = new Map();
  tracks = [];
  refuse = false;
  Peer.all = [];
  const listen = (type: string, fn: () => void) => void listeners.set(type, fn);
  doc = { visibilityState: 'visible' };
  vi.stubGlobal('document', Object.assign(doc, { addEventListener: listen, documentElement: { classList: { toggle: () => {} } } }));
  vi.stubGlobal('window', { addEventListener: listen });
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async () => {
        if (refuse) throw new Error('NotReadableError');
        const t = new Track();
        tracks.push(t);
        return new Stream(t);
      },
    },
  });
  vi.stubGlobal('RTCPeerConnection', Peer);
  vi.stubGlobal('Audio', class {});
});
afterEach(() => vi.unstubAllGlobals());

describe('voice: the microphone taken by something else', () => {
  it('ended while in sight: taken back at once and sent on the same connection, your mute kept', async () => {
    const voice = await inVoice();
    voice.setMuted(true);
    expect(sending()).toBe(tracks[0]);
    tracks[0]!.readyState = 'ended';
    tracks[0]!.onended!();
    await flush();
    expect(tracks).toHaveLength(2);
    expect(sending()).toBe(tracks[1]);
    expect(Peer.all).toHaveLength(1); // nothing negotiated again
    expect(tracks[1]!.enabled).toBe(false);
  });

  it('muted by the system (dictation, a call): left be until the page is looked at or tapped again', async () => {
    await inVoice();
    tracks[0]!.muted = true;
    await flush();
    expect(tracks).toHaveLength(1);
    listeners.get('pointerdown')!();
    await flush();
    expect(tracks).toHaveLength(2);
    expect(sending()).toBe(tracks[1]);
    expect(tracks[0]!.readyState).toBe('ended'); // the one it replaces is released
  });

  it('our own mute is no loss: nothing is asked for', async () => {
    const voice = await inVoice();
    voice.setMuted(true);
    listeners.get('focus')!();
    await flush();
    expect(tracks).toHaveLength(1);
  });

  it('not to be had: taps do not ask again, coming back to the page does', async () => {
    await inVoice();
    refuse = true;
    tracks[0]!.readyState = 'ended';
    doc.visibilityState = 'hidden';
    tracks[0]!.onended!();
    await flush();
    expect(tracks).toHaveLength(1); // out of sight: not yet
    doc.visibilityState = 'visible';
    listeners.get('visibilitychange')!();
    await flush(); // refused
    refuse = false;
    listeners.get('pointerdown')!();
    await flush();
    expect(tracks).toHaveLength(1); // a tap after a refusal does not ask
    listeners.get('focus')!();
    await flush();
    expect(tracks).toHaveLength(2);
    expect(sending()).toBe(tracks[1]);
  });
});
