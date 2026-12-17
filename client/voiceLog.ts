// What voice chat did lately (client/voice.ts notes it), for a feedback report to carry: voice trouble is hard to tell
// from a description alone. Kept for the page's life, through leaving voice and joining again; empty until voice is
// first joined, and then a report says nothing of voice.
import { FEEDBACK_MAX_VOICE, FEEDBACK_MAX_VOICE_LINE } from '../shared/feedback';

const events: { at: number; what: string }[] = [];

/** Voice did `what` (words, numbers and `,.()-` alone: the server keeps nothing else of it). */
export function note(what: string, at = Date.now()): void {
  events.push({ at, what });
  if (events.length > FEEDBACK_MAX_VOICE) events.shift();
}

/** How long before, as a report says it: `-42s`, `-3m05s`, `-1h02m`. */
function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const two = (n: number): string => String(n).padStart(2, '0');
  if (s < 60) return `-${s}s`;
  if (s < 3600) return `-${Math.floor(s / 60)}m${two(s % 60)}s`;
  return `-${Math.floor(s / 3600)}h${two(Math.floor(s / 60) % 60)}m`;
}

/** The events, oldest first, each with how long before `now` it was: `-42s link to 3 connected`. */
export const voiceHistory = (now = Date.now()): string[] => events.map(({ at, what }) => `${ago(now - at)} ${what}`.slice(0, FEEDBACK_MAX_VOICE_LINE));
