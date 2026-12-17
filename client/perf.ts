// The frame-rate readout and its log, for measuring a build on a real device: on only with `?fps` in the address
// (and then for the rest of the tab's life, so moving between pages keeps it). Off, nothing here runs.
//
// While on, every frame is noted (when it began), and so is what happened meanwhile (shared/perf.ts): each message
// from the server and what handling it took, the round's status, how many cards are on the table, long tasks, the
// page going out of sight, and the line to the server: each ping, each drop and how long it lasted, silences
// mid-round, and the network as the browser says it. The top of the screen shows the frame rate now, the average, and
// the lowest in any one second, then the ping and the line's drops (net.ts) when there are any. A tap on it sends the log so far to the server (server/perflog.ts) and starts a new one.
import { PERF_LOGS_PATH } from '../shared/paths';
import type { PerfEvent, PerfLog } from '../shared/perf';
import { PING_MS } from '../shared/protocol';
import { LAYERS } from './layers';

const KEY = 'nertz-fps';
/** At most this many frames in one log (about eleven minutes at 60 a second): past it, frames are no longer noted. */
const MOST_FRAMES = 40_000;
/**
 * A server quiet this long mid-round is noted (`silent`). With the readout on, the window pings every `PING_MS`, and
 * the answer is a message: a line that is sound is never quiet much longer than that, however quiet the table.
 */
const SILENCE_MS = PING_MS + 1_000;

function asked(): boolean {
  try {
    if (new URLSearchParams(location.search).has('fps')) sessionStorage.setItem(KEY, '1');
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Whether the readout is on in this tab: from the start with `?fps`, or since the corner's frame rate was tapped (`turnOnPerf`). */
export let perfOn = typeof window !== 'undefined' && asked();

/** The log being kept: from `t0` (performance clock) and `at` (wall clock). */
let t0 = 0;
let at = 0;
let frames: number[] = [];
let events: PerfEvent[] = [];
/** Frames while the page is in sight, for the rates: when the recent ones began (the oldest still within the last second at `lo`), and how many since it came into sight. */
let seen: number[] = [];
let lo = 0;
let seenN = 0;
/** When the page last came into sight (a second must pass before a "lowest second" can be had), the time in sight before that, and the frames in it. */
let since = 0;
let sightMs = 0;
let sightFrames = 0;
let low = Infinity;
let shown = true;
let lastCards = -1;
let lastStatus = '';
/** The round trip to the server now (null: no line), and how many times the line has dropped in this log. */
let ping: number | null = null;
let drops = 0;
/** A drop is noted and its `back` not yet: a line that was never up (its first try failed) is not back from anything. */
let out = false;

const now = (): number => Math.round((performance.now() - t0) * 10) / 10;
const note = (e: PerfEvent): void => void (events.length < MOST_FRAMES && events.push(e));

/** The network as the browser says it, where it does (not Safari). */
type Connection = EventTarget & { effectiveType?: string; downlink?: number; rtt?: number };
const connection = (): Connection | undefined => (typeof navigator !== 'undefined' ? (navigator as Navigator & { connection?: Connection }).connection : undefined);
function noteConnection(): void {
  const c = connection();
  if (c) note({ t: now(), k: 'conn', effectiveType: c.effectiveType ?? null, downlink: c.downlink ?? null, rtt: c.rtt ?? null });
}

function reset(): void {
  t0 = performance.now();
  at = Date.now();
  frames = [];
  events = [];
  seen = [];
  lo = 0;
  seenN = 0;
  since = 0;
  sightMs = 0;
  sightFrames = 0;
  low = Infinity;
  lastCards = -1;
  lastStatus = '';
  drops = 0;
  noteConnection();
}

/** A message from the server, `bytes` long, of type `type`, that took `ms` to handle (net.ts). */
export function perfMessage(type: string, bytes: number, ms: number): void {
  if (perfOn) note({ t: now(), k: 'msg', type, bytes, ms: Math.round(ms * 100) / 100 });
}

/** The round's status as a snapshot gives it (`lobby` at no round): noted when it changes. */
export function perfStatus(status: string): void {
  if (!perfOn || status === lastStatus) return;
  lastStatus = status;
  note({ t: now(), k: 'status', at: status });
}

/** The round trip to the server, in ms, as the readout shows it (null: no line): from net.ts. */
export function perfPing(ms: number | null): void {
  ping = ms;
  if (perfOn && ms !== null) note({ t: now(), k: 'ping', ms: Math.round(ms) });
}

/** The line to the server dropped (net.ts), `why`: counted in the readout until the log is sent. */
export function perfDrop(why: 'lost' | 'update'): void {
  drops++;
  if (perfOn) (note({ t: now(), k: 'drop', why }), (out = true));
}

/** The line is back after a drop (one noted: `perfDrop`), its table on screen again, after `ms` down (net.ts). */
export function perfBack(ms: number): void {
  if (out) note({ t: now(), k: 'back', ms: Math.round(ms) });
  out = false;
}

/** The server has spoken after `ms` of quiet, on a line that stayed up (net.ts): noted if it was long, and mid-round. */
export function perfQuiet(ms: number): void {
  if (perfOn && ms >= SILENCE_MS && lastStatus === 'play') note({ t: now(), k: 'silent', ms: Math.round(ms) });
}

const average = (): number => {
  const ms = sightMs + (shown ? now() - since : 0);
  const n = sightFrames + (shown ? seenN : 0);
  return ms > 0 ? (n * 1000) / ms : 0;
};
const current = (): number => seen.length - lo;

function frame(): void {
  const t = now();
  if (shown) {
    if (frames.length < MOST_FRAMES) frames.push(t);
    seen.push(t);
    seenN++;
    while (t - seen[lo]! >= 1000) lo++;
    if (lo > 600) (seen = seen.slice(lo)), (lo = 0);
    if (t - since >= 1000) low = Math.min(low, seen.length - lo);
  }
  requestAnimationFrame(frame);
}

function sight(): void {
  const visible = document.visibilityState === 'visible';
  if (visible === shown) return;
  const t = now();
  if (!visible) {
    sightMs += t - since;
    sightFrames += seenN;
  } else {
    since = t;
    seen = [];
    lo = 0;
    seenN = 0;
  }
  shown = visible;
  note({ t, k: visible ? 'shown' : 'hidden' });
}

/** The log so far (and, to a test, what it would send). */
export function log(): PerfLog {
  const pings = events.flatMap((e) => (e.k === 'ping' ? [e.ms] : []));
  const silences = events.flatMap((e) => (e.k === 'silent' ? [e.ms] : []));
  return {
    host: location.host,
    device: { ua: navigator.userAgent, dpr: devicePixelRatio, w: innerWidth, h: innerHeight, cores: navigator.hardwareConcurrency ?? null },
    at,
    ms: now(),
    frames,
    events,
    summary: {
      fps: Math.round(average() * 10) / 10,
      low: Number.isFinite(low) ? low : 0,
      frames: frames.length,
      net: {
        ping: pings.length ? { min: Math.min(...pings), avg: Math.round(pings.reduce((a, b) => a + b) / pings.length), max: Math.max(...pings) } : null,
        reconnects: drops,
        silentMs: Math.max(0, ...silences),
      },
    },
  };
}

/**
 * Frames a second, for a report (client/Feedback.tsx): with the readout on, its average; otherwise counted over the
 * next `ms`. Null if no frames come meanwhile (the page out of sight).
 */
export function sampleFps(ms = 1000): Promise<number | null> {
  if (perfOn) return Promise.resolve(Math.round(average()));
  return new Promise((done) => {
    let first = 0;
    let n = 0;
    const tick = (t: number): void => {
      if (!n++) first = t;
      if (t - first < ms) return void requestAnimationFrame(tick);
      done(Math.round(((n - 1) * 1000) / (t - first)));
    };
    requestAnimationFrame(tick);
    setTimeout(() => done(null), 2 * ms);
  });
}

/** Turns the readout on now, and for the rest of the tab's life, as `?fps` would have (the corner's frame rate, tapped: client/App.tsx). */
export function turnOnPerf(): void {
  if (perfOn) return;
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // (Then only until the page is loaded again.)
  }
  perfOn = true;
  startPerf();
}

/** Puts the readout in its corner and starts the log. Called once: at start if `perfOn`, or on `turnOnPerf`. */
export function startPerf(): void {
  if (!perfOn) return;
  reset();
  const box = document.createElement('button');
  box.type = 'button';
  box.title = 'Send this log'; // (frames a second now, on average, and in the worst second)
  box.style.cssText =
    // (Top middle: between the corner buttons, over nothing of the table's.)
    `position:fixed;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top) + 10px);z-index:${LAYERS.perf};white-space:nowrap;` +
    'font:600 10px/1.2 ui-monospace,Menlo,monospace;color:#fff;background:rgba(0,0,0,.55);border:0;border-radius:4px;padding:2px 5px;' +
    'font-variant-numeric:tabular-nums;pointer-events:auto;-webkit-tap-highlight-color:transparent';
  let said: string | null = null;
  const show = (): void => {
    box.textContent =
      said ??
      `${current()} · avg ${Math.round(average())} · low ${Number.isFinite(low) ? low : '–'}` +
        (ping !== null ? ` · ${Math.round(ping)} ms` : '') +
        (drops ? ` · ${drops} drop${drops > 1 ? 's' : ''}` : '');
  };
  box.addEventListener('click', () => {
    if (said) return;
    said = 'sending…';
    show();
    const body = JSON.stringify(log());
    fetch(PERF_LOGS_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
      .then((r) => (r.ok ? (r.json() as Promise<{ id: string }>) : Promise.reject(new Error(String(r.status)))))
      .then(({ id }) => {
        said = `sent ${id.slice(-4)}`;
        reset();
      })
      .catch(() => (said = 'not sent'))
      .finally(() => {
        show();
        setTimeout(() => ((said = null), show()), 2500);
      });
  });
  document.body.append(box);
  setInterval(show, 500);
  setInterval(() => {
    const n = document.getElementsByClassName('card').length;
    if (n !== lastCards) note({ t: now(), k: 'cards', n: (lastCards = n) });
  }, 250);
  document.addEventListener('visibilitychange', sight);
  connection()?.addEventListener('change', noteConnection);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) note({ t: Math.round((e.startTime - t0) * 10) / 10, k: 'long', ms: Math.round(e.duration) });
    }).observe({ type: 'longtask', buffered: false });
  } catch {
    // (Safari tells of no long tasks: the frames say it anyway.)
  }
  requestAnimationFrame(frame);
}
