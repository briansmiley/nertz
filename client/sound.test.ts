// Which audio context the game sounds through (client/sound.ts `wake`) as the page goes out of sight and comes back,
// over audio contexts of the test's own.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let page: EventTarget;
let doc: EventTarget & { visibilityState: string };
let sound: typeof import('./sound');
/** Lets the samples asked for arrive. */
let arrive: () => void;
/** Every context made, in order. */
let made: Ctx[];
/** Whether a context asked to run does: not before the press is one the browser takes for a press. */
let allowed: boolean;
/** Whether the browser will not make another context. */
let refused: boolean;

const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
const node = () => ({ gain: param(), frequency: param(), playbackRate: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), connect: (to: unknown) => to, disconnect() {} });

class Ctx {
  state = 'suspended';
  currentTime = 0;
  sampleRate = 48_000;
  /** How many sources have been started on it. */
  shots = 0;
  constructor() {
    if (refused) throw new Error('NotSupportedError');
    made.push(this);
  }
  resume = async (): Promise<void> => {
    if (allowed) this.state = 'running';
  };
  close = async (): Promise<void> => {
    this.state = 'closed';
  };
  createDynamicsCompressor = node;
  createGain = node;
  createBiquadFilter = node;
  private source = () => ({ ...node(), start: () => void this.shots++, stop() {} });
  createOscillator = this.source;
  createBufferSource = this.source;
}

beforeEach(async () => {
  made = [];
  allowed = true;
  refused = false;
  page = new EventTarget();
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { classList: { toggle() {} } } });
  const arrived = new Promise<void>((done) => (arrive = done));
  vi.stubGlobal('window', Object.assign(page, { AudioContext: Ctx }));
  vi.stubGlobal('document', doc);
  vi.stubGlobal('fetch', () => arrived.then(() => ({ arrayBuffer: async () => new ArrayBuffer(8) })));
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      decodeAudioData = async () => ({ duration: 0.1, sampleRate: 48_000, getChannelData: () => new Float32Array([1]) });
    },
  );
  vi.resetModules();
  sound = await import('./sound');
});
afterEach(() => vi.unstubAllGlobals());

const press = (type = 'pointerdown') => page.dispatchEvent(new Event(type));
const turn = (visibilityState: 'hidden' | 'visible') => {
  doc.visibilityState = visibilityState;
  doc.dispatchEvent(new Event('visibilitychange'));
};
const away = () => (turn('hidden'), turn('visible'));
/** How many sources a tick starts on `ctx`. */
const heardOn = (ctx: Ctx): number => {
  const before = ctx.shots;
  sound.tick();
  return ctx.shots - before;
};

it('sounds from the first press on, through one context', () => {
  press();
  press('touchend');
  press();
  expect(made).toHaveLength(1);
  expect(heardOn(made[0]!)).toBeGreaterThan(0);
});

it('goes on through the same context when its clock runs on after a return, with no press needed', () => {
  press();
  away();
  expect(heardOn(made[0]!)).toBeGreaterThan(0);
  made[0]!.currentTime += 0.5;
  press();
  expect(made).toHaveLength(1);
  expect(heardOn(made[0]!)).toBeGreaterThan(0);
});

it('has a new context at the first press after a return when the old one says it runs but its clock stands still', () => {
  press();
  for (let i = 0; i < 30; i++) sound.tick(); // (as many as may sound at once, on the clock that is stopped)
  away();
  press();
  expect(made).toHaveLength(2);
  expect(made[0]!.state).toBe('closed');
  expect(heardOn(made[1]!)).toBeGreaterThan(0);
});

it('has a new context at the first press after a return when the old one was interrupted and never resumes', () => {
  press();
  turn('hidden');
  Object.assign(made[0]!, { state: 'interrupted', resume: () => new Promise(() => {}), close: () => Promise.reject(new Error('InvalidStateError')) });
  turn('visible');
  press();
  expect(made).toHaveLength(2);
  expect(heardOn(made[1]!)).toBeGreaterThan(0);
});

it('keeps the context made as a finger went down for when it lifts, if only that may start it', () => {
  press();
  away();
  allowed = false;
  press('pointerdown');
  expect(heardOn(made[1]!)).toBe(0);
  allowed = true;
  press('touchend');
  expect(made).toHaveLength(2);
  expect(heardOn(made[1]!)).toBeGreaterThan(0);
});

it('tries again at the next press when the browser would not make the new context', () => {
  press();
  away();
  refused = true;
  press();
  expect(made).toHaveLength(1);
  refused = false;
  press('touchend');
  expect(made).toHaveLength(2);
  expect(heardOn(made[1]!)).toBeGreaterThan(0);
});

it('plays the recordings through the new context, though they were still on their way when it was made', async () => {
  press();
  away();
  press();
  arrive();
  await vi.waitFor(() => {
    sound.pickup();
    expect(made[1]!.shots).toBeGreaterThan(0);
  });
});
