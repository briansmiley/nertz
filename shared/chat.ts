// Text chat and voice chat: wire messages, limits and inbound validation.
// Kept apart from protocol.ts (which only adds these to its unions) because
// none of it touches the game: chat is never part of a snapshot.

/** Longest chat message, after cleaning. */
export const CHAT_MAX_LENGTH = 300;
/** A player may send CHAT_RATE_COUNT messages per CHAT_RATE_MS; the excess is dropped quietly. */
export const CHAT_RATE_COUNT = 5;
export const CHAT_RATE_MS = 5000;
/**
 * Longest `data` of one signalling message (an offer, an answer or an ICE
 * candidate, as JSON text), which the server forwards as it is. An audio offer
 * is a few KB. Escaped as badly as JSON can (every character doubled), it
 * still fits one websocket frame (MAX_MESSAGE_BYTES).
 */
export const SIGNAL_MAX_LENGTH = 8000;
/**
 * How long a dropped connection keeps its place in voice (server/chat.ts, `dropped`), counted from when it dropped, and
 * its window the microphone (client/voice.ts, `dropped`). Back sooner, nobody is told anything; back later, the others
 * have been told that they left, and a page loaded again presses Join (one that was running joins by itself).
 */
export const HOLD_MS = 10_000;
/** The same for whoever was in voice as the server stopped, counted from when the next one is up: long enough for a window's next try (5 seconds at most) and for loading the new build's page. */
export const RESTART_HOLD_MS = 30_000;

/** Is `v` a player's id (`PlayerView.id`), as far as its shape goes? */
export const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** Someone, as a line names them: their `PlayerView.id` (its colour is that of the seat they have now, if any), and their name when it was written, so the line stays right after they leave. */
export interface Named {
  who: number;
  name: string;
}

/** Someone and their points for a round, as the score sheet's Round column has them (`RoundScore.delta`). */
export type Scored = Named & { points: number };

/** A line of the chat: something someone said, or the table's one notice, of how a round went. */
export type ChatLine =
  | { k: 'said'; by: Named; text: string }
  /**
   * Round `round` is over: by a call, and `end` got Nertz (with their points; `RoundEnd.out`), or without a call
   * (`RoundResult.end`). `best` scored the most in it and so won it, all of them if it is a tie; those who got Nertz
   * are not always among them.
   */
  | { k: 'over'; round: number; end: Scored[] | 'jam' | 'vote'; best: Scored[] };

/** The host's four switches. All default to on. */
export interface SocialSettings {
  text: boolean;
  voice: boolean;
  /** May those watching a full table (no seat) take part in the text chat, and in voice? */
  watchText: boolean;
  watchVoice: boolean;
}

export interface VoiceMember {
  /** Their `PlayerView.id`. */
  id: number;
  muted: boolean;
}

/** A server that helps two players' voice connections find each other (STUN), or carries the sound between them when they cannot reach each other directly (TURN: with a name and a password). */
export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type SocialClientMsg =
  | { t: 'chat'; text: string }
  /** Host only: flip any of the four switches. */
  | { t: 'social'; text?: boolean; voice?: boolean; watchText?: boolean; watchVoice?: boolean }
  /** Join or leave the table's voice chat, and say whether the microphone is muted. */
  | { t: 'voice'; on: boolean; muted: boolean }
  /** WebRTC signalling for the player `to` (an id); the server forwards it as it is. */
  | { t: 'signal'; to: number; data: string };

export type SocialServerMsg =
  /** A line, as it is said: to everyone with a connection then, and kept nowhere but in their windows. */
  | { t: 'chat'; line: ChatLine; lines: [ChatLine & { id: number }]; history: false } // TODO: `lines` and `history` are for a page still on the build before SMI-653 (a report half written holds it there, client/net.ts `holdReload`), which reads nothing else: take them out after the release that has both, with `passed` in server/chat.ts
  /**
   * The switches, who is in voice (`inVoice`), and whose place in it is held for them (`held`: their connection dropped,
   * or is another one now, and there is nothing to connect to until they are back). Sent when a connection sits down,
   * before its first snapshot, and whenever any of it changes. A page loaded again that finds itself in `held` as
   * it is seated, and was in voice as it went, takes the place up by saying so (`voice`).
   */
  | ({ t: 'social'; inVoice: VoiceMember[]; held: VoiceMember[]; ice?: IceServer[] } & SocialSettings)
  /** To one connection: it is out of voice, for the host's switches keep it out (its `voice` on was refused, or it has just been put out) or somebody else is signed in there now (sent before the `social` without it). */
  | { t: 'outOfVoice' }
  /** To someone signed in, wherever they are at a table: someone has just begun to follow them. What their list of followers says of whoever it is and no more: no handle where the page is private. `following`: they follow them already. */
  | { t: 'followed'; name: string; handle: string | null; following: boolean }
  /** `from` (an id) is stamped by the server. */
  | { t: 'signal'; from: number; data: string };

/** Control characters become spaces; trimmed and capped. May return ''. */
export function cleanChat(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .trim()
    .slice(0, CHAT_MAX_LENGTH)
    .trim();
}

/** Returns a clean copy of a well-formed chat or voice message, or null. `v` is already-parsed JSON. Never throws. */
export function parseSocialMsg(v: Record<string, unknown>): SocialClientMsg | null {
  switch (v.t) {
    case 'chat': {
      if (typeof v.text !== 'string') return null;
      const text = cleanChat(v.text);
      return text ? { t: 'chat', text } : null;
    }
    case 'social': {
      const ok = (x: unknown) => x === undefined || typeof x === 'boolean';
      if (!ok(v.text) || !ok(v.voice) || !ok(v.watchText) || !ok(v.watchVoice) || (v.text === undefined && v.voice === undefined && v.watchText === undefined && v.watchVoice === undefined)) return null;
      return { t: 'social', ...(typeof v.text === 'boolean' && { text: v.text }), ...(typeof v.voice === 'boolean' && { voice: v.voice }), ...(typeof v.watchText === 'boolean' && { watchText: v.watchText }), ...(typeof v.watchVoice === 'boolean' && { watchVoice: v.watchVoice }) };
    }
    case 'voice':
      return typeof v.on === 'boolean' && typeof v.muted === 'boolean' ? { t: 'voice', on: v.on, muted: v.muted } : null;
    case 'signal': {
      const { to, data } = v;
      if (!isId(to)) return null;
      return typeof data === 'string' && data.length > 0 && data.length <= SIGNAL_MAX_LENGTH ? { t: 'signal', to, data } : null;
    }
    default:
      return null;
  }
}
