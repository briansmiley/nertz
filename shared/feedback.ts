// A report from the bug button, as the browser sends it to `/feedback` (client/outbox.ts) and the server reads it
// (server/feedback.ts): its shape and its limits, the one set of them both hold it to.

/** The words, in characters. */
export const FEEDBACK_MAX_TEXT = 2000;
/** How many screenshots a report may carry. */
export const FEEDBACK_MAX_IMAGES = 4;
/** How large each screenshot may be, as a JPEG, in bytes. (The browser scales a picture down until it fits.) */
export const FEEDBACK_MAX_IMAGE_BYTES = 1536 << 10;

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
}

/** The bytes of the picture a data URL carries. */
export const dataUrlBytes = (url: string): number => Math.floor(((url.length - url.indexOf(',') - 1) * 3) / 4);
