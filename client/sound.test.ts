// The game's audio context, which lives as long as the page, brought back when voice is (voice.ts, `revive`): iOS can
// leave it interrupted by another app, dictation or a call, and then the microphone may send silence.
import { beforeEach, describe, expect, it, vi } from 'vitest';

class Node {
  connect<T>(n: T): T {
    return n;
  }
  disconnect() {}
}
class Context {
  static all: Context[] = [];
  state = 'running';
  currentTime = 0;
  destination = new Node();
  resumes = 0;
  closed = false;
  constructor() {
    Context.all.push(this);
  }
  resume = async () => void this.resumes++;
  close = async () => void (this.closed = true);
  createGain = () => Object.assign(new Node(), { gain: { value: 1, setTargetAtTime() {} } });
  createDynamicsCompressor = () => {
    const p = () => ({ value: 0 });
    return Object.assign(new Node(), { threshold: p(), knee: p(), ratio: p(), attack: p(), release: p() });
  };
}

let tap: () => void;
beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  Context.all = [];
  const listen = (type: string, fn: () => void) => {
    if (type === 'pointerdown') tap = fn;
  };
  vi.stubGlobal('window', { addEventListener: listen, AudioContext: Context });
  vi.stubGlobal('document', { addEventListener: listen, visibilityState: 'visible', documentElement: { classList: { toggle: () => {} }, style: { setProperty: () => {} } } });
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
});

async function made() {
  const sound = await import('./sound');
  tap(); // the first gesture makes it
  return { sound, first: Context.all[0]! };
}

describe('the game sound brought back with voice', () => {
  it('none made yet: none is made (the first gesture does that)', async () => {
    const sound = await import('./sound');
    sound.reviveSound(true);
    expect(Context.all).toHaveLength(0);
  });

  it('running: left be', async () => {
    const { sound } = await made();
    sound.reviveSound(true);
    expect(Context.all).toHaveLength(1);
  });

  it('interrupted, in a tap: closed and made again', async () => {
    const { sound, first } = await made();
    first.state = 'interrupted';
    sound.reviveSound(true);
    expect(Context.all).toHaveLength(2);
    expect(first.closed).toBe(true);
    expect(Context.all[1]!.resumes).toBe(1);
  });

  it('interrupted, out of a tap (coming into sight): only asked to resume', async () => {
    const { sound, first } = await made();
    first.state = 'interrupted';
    sound.reviveSound(false);
    expect(Context.all).toHaveLength(1);
    expect(first.resumes).toBeGreaterThan(0);
  });

  it('suspended: asked to resume; still not running at the next tap, made again', async () => {
    const { sound, first } = await made();
    first.state = 'suspended';
    sound.reviveSound(true);
    expect(Context.all).toHaveLength(1);
    sound.reviveSound(true);
    expect(Context.all).toHaveLength(2);
    expect(first.closed).toBe(true);
  });

  it('suspended, and running again by the next tap: never made again', async () => {
    const { sound, first } = await made();
    first.state = 'suspended';
    sound.reviveSound(true);
    first.state = 'running';
    sound.reviveSound(true);
    first.state = 'suspended';
    sound.reviveSound(true);
    expect(Context.all).toHaveLength(1);
  });
});
