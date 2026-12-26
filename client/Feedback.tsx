// Feedback, from the corner's menu: a slip with a text box, Send, and up to four screenshots (files, dropped, or pasted), sent
// to the server's /feedback (server/feedback.ts), which keeps it and passes it on. Bug report or feature request: the same slip
// (the server tells which). Where it cannot be sent just now it is kept and sent later (client/outbox.ts), and the slip says Saved.
// What is written and not sent is there when the slip is opened again (client/draft.ts).
// On a phone, while its keyboard is up, the slip is laid across what of the screen the keyboard leaves: the words, and Send.
import { useEffect, useRef, useState, type ClipboardEvent, type CSSProperties, type DragEvent, type FormEvent } from 'react';
import { dataUrlBytes, FEEDBACK_MAX_IMAGE_BYTES, FEEDBACK_MAX_IMAGES, FEEDBACK_MAX_TEXT, type FeedbackSetup } from '../shared/feedback';
import type { RoomView } from '../shared/types';
import { Back } from './Menu';
import { thisDevice, thisNetwork } from './device';
import { displayed } from './account';
import { draft, onItsWay, sendDraft, writeDraft, type Draft } from './draft';
import { rememberedName } from './name';
import { holdReload, lineNow, pingNow, useReach } from './net';
import { post, type Posted } from './outbox';
import { calm, getPrefs, touchOnly } from './prefs';
import { useView } from './view';
import { useAboveKeyboard } from './viewport';
import { voiceHistory } from './voiceLog';

/** "Sending…" is said at least this long, however quick the server: a report that goes off at once reads as nothing done. */
const SENDING_MS = 600;
/** How long "Sent" stays, folded down and green, before it goes. */
const SENT_MS = 1200;
/** How deep Send's edge is (its shadow, controls.css `.go`): the slip, folded onto Send, ends with it. */
const EDGE = 4;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Frames a second, for the report: counted over the next `ms`. Null if no frames come meanwhile (the page out of sight). */
function sampleFps(ms = 1000): Promise<number | null> {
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

/**
 * Sent: Send says so where it stands, then the slip zips up onto it, draws in to its own width, and turns green; after
 * a moment it goes. Its anchored corner stays put throughout, by the menu's button.
 */
async function foldAway(f: HTMLFormElement): Promise<void> {
  const go = f.querySelector<HTMLElement>('.go');
  if (!go) return;
  const still = calm();
  const run = (el: Element, frames: Keyframe[], ms: number, more: KeyframeAnimationOptions = {}) =>
    el.animate(frames, { duration: still ? 0 : ms, easing: 'cubic-bezier(.5, 0, .2, 1)', fill: 'forwards', ...more }).finished;
  const [w, h] = [f.offsetWidth, f.offsetHeight];
  go.style.width = 'max-content';
  const [gw, gh] = [Math.ceil(go.getBoundingClientRect().width), go.offsetHeight];
  go.style.width = '';
  const rest = [...f.children].filter((c): c is HTMLElement => c !== go && c instanceof HTMLElement);

  // Says "Sent" where it stands for a moment first.
  await wait(still ? 0 : 500);
  // Zips up: the paper closes down onto Send, all else fading out of it. Send keeps to the paper's foot throughout: what
  // lies under it (the screenshots) is lifted out of the rows where it stands, the paper's padding taking its place, and
  // the screenshot's box at its side draws in to nothing.
  const foot = h - go.offsetTop - go.offsetHeight;
  const below = rest.filter((c) => c.offsetTop >= go.offsetTop + go.offsetHeight).map((c) => [c, c.offsetTop, c.offsetLeft, c.offsetWidth] as const);
  for (const [c, top, left, width] of below) Object.assign(c.style, { position: 'absolute', gridColumn: 'auto', top: `${top}px`, left: `${left}px`, width: `${width}px`, margin: '0' });
  for (const c of rest) void run(c, [{ opacity: 1 }, { opacity: 0 }], 200);
  void run(f, [{ opacity: 1 }, { opacity: 0 }], 200, { pseudoElement: '::before' });
  const beside = f.querySelector(':scope > .attach');
  if (beside) void run(beside, [{ width: '0px', marginLeft: '0px', borderWidth: '0px' }], 420);
  // The paper ends as Send and its edge, no more: its own edges (the lines in its shadow) close up too, leaving the shadow
  // it casts. (Each side's padding by name: iOS gives no value for the shorthand.)
  const p = getComputedStyle(f);
  const [pt, pr, pl, shadow] = [p.paddingTop, p.paddingRight, p.paddingLeft, p.boxShadow];
  const layers = shadow.split(/,(?![^(]*\))/);
  const cast = [...layers.slice(0, -1).map(() => '0 0 transparent'), layers.at(-1)].join(', ');
  const onto = { paddingTop: '0px', paddingRight: '0px', paddingBottom: `${EDGE}px`, paddingLeft: '0px' };
  await run(f, [{ height: `${h}px`, paddingTop: pt, paddingRight: pr, paddingBottom: `${foot}px`, paddingLeft: pl, borderRadius: '3px', boxShadow: shadow }, { height: `${gh + EDGE}px`, ...onto, borderRadius: '8px', boxShadow: cast }], 420);
  // Draws in to Send's own width. (What the zip hid is gone now.)
  for (const c of rest) c.style.display = 'none';
  await wait(still ? 0 : 80);
  await run(f, [{ width: `${w}px` }, { width: `${gw}px` }], 360);
  await wait(still ? 0 : 80);
  // Turns green: the paper gone from behind it.
  const was = getComputedStyle(go);
  void run(f, [{ backgroundColor: getComputedStyle(f).backgroundColor, boxShadow: getComputedStyle(f).boxShadow }, { backgroundColor: 'transparent', boxShadow: 'none' }], 280);
  await run(go, [{ backgroundColor: was.backgroundColor, color: was.color, boxShadow: was.boxShadow }, { backgroundColor: '#2f8f5b', color: '#fffdf7', boxShadow: '0 4px 0 #1f6440' }], 280);
  await wait(still ? 600 : SENT_MS);
  await run(f, [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 6px' }], 400, { easing: 'ease-in' });
}

/** A screenshot is scaled down to fit this (the longer side) and sent as a JPEG. */
const MAX_SIDE = 1600;
/** The JPEG's quality: the first that comes to no more than `FEEDBACK_MAX_IMAGE_BYTES`. */
const QUALITIES = [0.82, 0.6, 0.4];

/** The picture as a JPEG data URL, no larger than MAX_SIDE on its longer side nor than the server takes. */
async function shrink(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of QUALITIES) {
    const url = canvas.toDataURL('image/jpeg', quality);
    if (dataUrlBytes(url) <= FEEDBACK_MAX_IMAGE_BYTES) return url;
  }
  throw new Error('too large a picture');
}

/** The slip, as the corner opens it (Settings.tsx `Corner`): from the menu (`back`: to it), or from its own button. `close`: put it away. */
export function FeedbackSlip({ room, back, close }: { room?: RoomView | null; back?: () => void; close: () => void }) {
  const unsentDraft = draft.use();
  /** What this slip's report took: shown as the slip folds away, the draft gone. */
  const gone = useRef<Draft>(null);
  const { text, images } = gone.current ?? unsentDraft;
  /** A report is on its way: this slip's, or one closed before the answer. */
  const sending = onItsWay.use();
  /** What came of this slip's report (`Posted`: sent, kept to send later, or not taken), once there is an answer. */
  const [state, setState] = useState<{ k: 'idle' } | Posted>({ k: 'idle' });
  /** Sent, or kept to be: either way the slip is done with. */
  const done = state.k === 'sent' || state.k === 'kept';
  /** The report is on its way or done with: nothing in it can be changed. */
  const locked = sending || done;
  /** Pictures picked and still being read: Send waits for them, so that none is left behind. */
  const [reading, setReading] = useState(0);
  /** At a table of this window's own, or at none with nobody to ask: said in the report. */
  const offline = !useReach().server;
  const up = useView();
  const form = useRef<HTMLFormElement>(null);
  /** The frame rate, and a ping, taken as the slip opens: by the time it is sent, both are in. */
  const fps = useRef<Promise<number | null>>(null);
  useEffect(() => {
    fps.current = sampleFps();
    pingNow();
  }, []);
  // Done: the slip folds away to Send, saying so, and then puts itself away. (Closed before then, it is simply gone.)
  useEffect(() => {
    if (!done || !form.current) return;
    let here = true;
    void foldAway(form.current).catch(() => {}).then(() => here && close()); // (folded or not, it goes)
    return () => void (here = false);
  }, [done]);
  // A page loaded anew for a new build would close the slip being written on, and may lose its pictures (client/draft.ts).
  const unsent = !done && (!!text.trim() || images.length > 0);
  useEffect(() => (unsent ? holdReload() : undefined), [unsent]);
  /** The words have the focus. */
  const [focused, setFocused] = useState(false);
  /** Writing with a phone's keyboard up: the slip is laid over what of the screen the keyboard leaves. */
  const pad = useAboveKeyboard(focused);

  /** Adds the pictures of `files`, as many as there is room for. */
  const attach = async (files: FileList | null | undefined) => {
    if (locked) return;
    const pictures = [...(files ?? [])].filter((f) => f.type.startsWith('image/')).slice(0, FEEDBACK_MAX_IMAGES - images.length);
    // (One that cannot be read does not cost the others.)
    setReading((n) => n + 1);
    const shrunk = await Promise.allSettled(pictures.map(shrink));
    setReading((n) => n - 1);
    const read = shrunk.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
    writeDraft((had) => ({ images: [...had.images, ...read].slice(0, FEEDBACK_MAX_IMAGES) }));
    if (read.length < shrunk.length) setState({ k: 'error', message: 'That picture could not be read.' });
  };
  /** Pictures dragged from elsewhere and let go anywhere on the slip. */
  const onDrop = (e: DragEvent) => {
    e.preventDefault(); // (whatever it was: the browser must not open it in place of the game)
    void attach(e.dataTransfer.files);
  };
  const onPaste = (e: ClipboardEvent) => {
    if ([...e.clipboardData.files].some((f) => f.type.startsWith('image/'))) (e.preventDefault(), void attach(e.clipboardData.files));
  };
  /** Where another is picked: beside Send while there is none, after the last while there is room. */
  const add = (
    <label className="attach" data-tip="Screenshot: click, drag, or paste">
      <input type="file" accept="image/*" multiple disabled={locked} aria-label="Add a screenshot" onChange={(e) => (void attach(e.target.files), (e.target.value = ''))} />
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <circle cx="8.5" cy="10" r="1.6" />
        <path d="M4 17.5l5-5 3.5 3.5 2.5-2.5 5 4.5" />
      </svg>
    </label>
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || sending || reading) return;
    setState({ k: 'idle' });
    // (Nor is the page loaded anew before the answer, the slip closed or not: the report may have been taken, and its draft be there to send again.)
    const release = holdReload();
    const as = displayed(); // (who is writing: whoever may be signed in by the time it goes)
    const name = rememberedName() || undefined;
    const me = room?.players.find((p) => p.id === room.me);
    const stage = room ? (room.phase === 'playing' ? `round ${room.round}, ${room.game?.status.at ?? 'playing'}` : room.phase === 'results' ? `score sheet, round ${room.round}` : 'lobby') : up.k === 'decks' ? 'decks page' : 'first page';
    try {
      const posted = await sendDraft(async ({ text, images }) => {
        const context = `${offline ? 'offline · ' : ''}${stage} · ${room?.players.length ?? 0} at the table · ${window.innerWidth}×${window.innerHeight} · ${await thisDevice()}`;
        const [rate, network, voice] = [await fps.current, thisNetwork(), voiceHistory()];
        const setup: FeedbackSetup = { settings: { ...getPrefs() }, ...lineNow(), ...(network && { network }), ...(rate != null && { fps: rate }), ...(voice.length > 0 && { voice }) };
        // (An offline table's code is nobody's to look up.)
        const [posted] = await Promise.all([post({ text, as, name: me?.name ?? name, room: offline ? undefined : room?.code, context, images, setup }), wait(SENDING_MS)]);
        if (posted.k !== 'error') gone.current = draft.get();
        return posted;
      });
      if (posted.k !== 'error' && form.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur(); // (on a phone the keyboard goes, and the slip back to its own place, to say it)
      setState(posted);
    } catch {
      setState({ k: 'error', message: 'That did not go through. Try again in a moment.' });
    } finally {
      release();
    }
  };

  return (
    // (Keys typed here are not the game's: Space deals, M mutes. Escape is the slip's: back to the menu it came from, or away.)
    <form ref={form} className={`slip feedback${pad ? ' writing' : ''}${done ? ' sent' : ''}`} style={pad ? ({ left: pad.x, top: pad.y, width: pad.w, '--under': `${Math.max(0, document.documentElement.clientHeight - pad.y - pad.h)}px` } as CSSProperties) : undefined} aria-label="Feedback" onSubmit={submit} onPaste={onPaste} onDragOver={(e) => e.preventDefault()} onDrop={onDrop} onKeyDown={(e) => (e.stopPropagation(), e.key === 'Escape' && (back ?? close)())}>
      <header className="slip-head">
        {back && <Back onClick={back} />}
        <h3>Feedback</h3>
      </header>
      {/* (On a phone the keyboard comes up when the words are pressed, not with the slip: Send, and the screenshot, are seen first.) */}
      <textarea
        autoFocus={!touchOnly()}
        rows={5}
        maxLength={FEEDBACK_MAX_TEXT}
        value={text}
        readOnly={locked} // (not disabled: a phone's keyboard stays up, and the slip where it is)
        onChange={(e) => writeDraft(() => ({ text: e.target.value }))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder="Something wrong? An idea?"
        aria-label="Your report"
      />
      {state.k === 'error' && (
        <p className="error" role="alert">
          {state.message}
        </p>
      )}
      {/* (Pressed while writing on a phone, it leaves the focus in the words: the keyboard stays up, and the slip where it is, until they are sent.) */}
      <button type="submit" className="go" disabled={!text.trim() || locked || reading > 0} onMouseDown={pad ? (e) => e.preventDefault() : undefined}>
        {state.k === 'sent' ? 'Sent ✓' : state.k === 'kept' ? 'Saved ✓' : sending ? 'Sending…' : 'Send'}
      </button>
      {/* (After Send: at its side while there is none, under it once there are. Tab from the words goes to Send. Screenshots can as well be dragged or pasted anywhere on the slip.) */}
      {images.length ? (
        <div className="shots">
          {images.map((src, i) => (
            <div className="shot" key={i}>
              <img src={src} alt={`Screenshot ${i + 1}`} />
              <button type="button" className="trash" aria-label={`Remove screenshot ${i + 1}`} data-tip="Remove the screenshot" disabled={locked} onClick={() => writeDraft((had) => ({ images: had.images.filter((_, j) => j !== i) }))}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 7h14M10 7V4.8h4V7M7 7l.8 12.2h8.4L17 7M10.3 10.5v5.5M13.7 10.5v5.5" />
                </svg>
              </button>
            </div>
          ))}
          {images.length < FEEDBACK_MAX_IMAGES && add}
        </div>
      ) : (
        add
      )}
    </form>
  );
}
