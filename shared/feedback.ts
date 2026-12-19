// A report from the bug button, as the browser sends it to `/feedback` (client/outbox.ts) and the server reads it
// (server/feedback.ts): its shape and its limits, the one set of them both hold it to.

/** The words, in characters. */
export const FEEDBACK_MAX_TEXT = 2000;
/** How many screenshots a report may carry. */
export const FEEDBACK_MAX_IMAGES = 4;
/** How large each screenshot may be, as a JPEG, in bytes. (The browser scales a picture down until it fits.) */
export const FEEDBACK_MAX_IMAGE_BYTES = 1536 << 10;
/**
 * How slowly a report may go up, at the slowest, in bytes a millisecond (about 0.8 Mbit/s): the browser waits for an
 * answer, and the server for the whole of the report, as long again as it takes at that.
 */
export const FEEDBACK_UPLOAD_BYTES_PER_MS = 100;

/** The sender's settings, as JSON, in characters. */
export const FEEDBACK_MAX_SETTINGS = 2000;
/** How many of voice chat's last events a report carries (client/voiceLog.ts), and how long each may be, in characters. */
export const FEEDBACK_MAX_VOICE = 20;
export const FEEDBACK_MAX_VOICE_LINE = 80;

/** What the sender had set, and how their line and their screen were going, as they sent it: what the server cannot take of it is left out. */
export interface FeedbackSetup {
  /** All of their settings (client/prefs.ts `Prefs`): `FEEDBACK_MAX_SETTINGS` characters at most, as JSON. */
  settings?: Record<string, unknown>;
  /** The time the last ping took to the server and back, in ms: none while there is no line. */
  ping?: number;
  /** The pings answered in the last minute: the quickest, the average and the slowest, in ms, and how many. None: no recent pings. */
  pings?: { min: number; avg: number; max: number; n: number };
  /** How many times the line has gone down since the page was loaded. */
  reconnects?: number;
  /** The network as the browser says (Chrome alone, `navigator.connection`): its kind where it says one, and how quick, as `wifi 4g`. */
  network?: string;
  /** Frames a second (client/Feedback.tsx `sampleFps`). */
  fps?: number;
  /**
   * What voice chat did, oldest first, each said with how long before sending it was: `-42s link to 3 connected`. None
   * if voice was never on in this page. `FEEDBACK_MAX_VOICE` of them at most, each `FEEDBACK_MAX_VOICE_LINE` characters.
   */
  voice?: string[];
}

/** A report on the wire. */
export interface FeedbackReport {
  /** The browser's own id for it (client/queue.ts `newId`): one sent twice is kept once. */
  id: string;
  text: string;
  name?: string;
  room?: string;
  /** Where they were and on what: the screen, how many at the table, the window's size, the browser. */
  context: string;
  /** Its screenshots, as JPEG data URLs: none to `FEEDBACK_MAX_IMAGES`. */
  images: string[];
  /** (None from a browser before there was one.) */
  setup?: FeedbackSetup;
  /**
   * Who was signed in as it was written: their account's id, or null for nobody. It may be sent later, with whoever is
   * signed in then (client/outbox.ts): it is theirs only if they are who wrote it. (None from a browser before there was one.)
   */
  as?: string | null;
}

/** The bytes of the picture a data URL carries. */
export const dataUrlBytes = (url: string): number => Math.floor(((url.length - url.indexOf(',') - 1) * 3) / 4);
