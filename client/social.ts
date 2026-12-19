// Chat and voice state for the table we are at: the chat lines, the host's four
// switches and who is in voice, fed by the server's chat messages (never by
// snapshots); and what is open under the chat bar. It is what drives voice.ts.
import { CHAT_HISTORY, CHAT_RATE_COUNT, CHAT_RATE_MS, type ChatLine, type SocialSettings, type VoiceMember } from '../shared/chat';
import type { Rect } from './layout';
import { hasSeat } from '../shared/protocol';
import { windowed } from '../server/limit';
import { current, onSocial, post, subscribe as onNet } from './net';
import { chatLine, voiceCame } from './sound';
import { store } from './store';
import { dropped as voiceDropped, leaveVoice, onSignal, rejoin, setIce, sync } from './voice';

/** What is open under the chat bar: the line to type in, the voice slip, the slip of those watching, or nothing. */
export type Open = 'chat' | 'voice' | 'watchers' | null;

export interface SocialState extends SocialSettings {
  /** The last `CHAT_HISTORY` lines, as many as the server keeps. */
  lines: readonly ChatLine[];
  inVoice: readonly VoiceMember[];
  /**
   * Those of `lines` from other people (their ids) that arrived while the chat was not open. Opening it keeps them, each with
   * a red mark among the lines, until it is closed again; lines that come while it is open are seen as they come. A
   * tap on a line passing over the table lets them go as well (`readPassing`).
   */
  unread: readonly number[];
  open: Open;
  /** The lines just said (not the history a newcomer is sent), each with when it came by this window's clock: shown over the table for a while. */
  passing: readonly { line: ChatLine; at: number }[];
  /** The notice that a round is over, kept out of `lines` and `passing` while the table here has yet to show how it ended (see `setUnrevealed`). */
  held: ChatLine | null;
  /** The felt, where the table in this window shows one: the lines under the chat stop short of it (Chat.tsx, `useLinesAbove`). */
  board: Rect | null;
}

/** How long a line just said stays over the table, and how many of them at most. */
export const PASSING_MS = 9000;
const PASSING_MOST = 5;

const fresh: SocialState = { lines: [], text: true, voice: true, watchText: true, watchVoice: true, inVoice: [], unread: [], open: null, passing: [], held: null, board: null };
const state = store(fresh);
/** The round whose result the table in this window has yet to show; null with no table. */
let unrevealed: number | null = null;
/**
 * The last line (by id) this window has had of the table's chat, and whether its line has gone down since: the history
 * sent as it comes back has what was said meanwhile, news like a line said live. The history sent as you sit down is not.
 */
let seen = 0;
let dropped = false;

const set = (next: Partial<SocialState>): void => state.set({ ...state.get(), ...next });

/** The chat's lines and which of them are unread, no more of either than is kept. */
function kept(all: readonly ChatLine[], unread: readonly number[]): Pick<SocialState, 'lines' | 'unread'> {
  const lines = all.slice(-CHAT_HISTORY);
  return { lines, unread: unread.filter((id) => lines.some((l) => l.id === id)) };
}

onSocial((msg) => {
  if (msg.t === 'chat') {
    // What is news: a line said live; or, in the history sent as the line comes back, those past the last one had before it went.
    const back = msg.history && dropped;
    const latest = !msg.history ? msg.lines : back ? msg.lines.filter((l) => l.id > seen) : [];
    seen = Math.max(msg.history && !back ? 0 : seen, ...msg.lines.map((l) => l.id));
    if (msg.history) dropped = false;
    // A round is told over the moment it is, which is before the table here has played out its end: it waits for that.
    const held = latest.find((l) => l.k === 'over' && l.round === unrevealed) ?? (msg.history ? (msg.lines.find((l) => l.id === state.get().held?.id) ?? null) : state.get().held);
    const lines = msg.lines.filter((l) => l.id !== held?.id);
    const come = latest.filter((l) => l.id !== held?.id);
    const news = come.filter((l) => l.k === 'said' && l.by.who !== current().room?.me).map((l) => l.id);
    const now = Date.now();
    const passing = msg.history && !back ? [] : [...state.get().passing.filter((p) => now - p.at < PASSING_MS), ...come.map((line) => ({ line, at: now }))].slice(-PASSING_MOST);
    set({ ...kept(msg.history ? lines : [...state.get().lines, ...lines], state.get().open === 'chat' ? state.get().unread : [...state.get().unread, ...news]), passing, held });
    if (news.length) chatLine(); // (not for your own lines, the table's notices, or the history sent as you sit down)
    // Someone else in or out of voice (as the line tells it: none while text chat is off, when there is no line).
    if (!msg.history) for (const l of lines) if (l.k === 'voice' && l.by.some((n) => n.who !== current().room?.me)) voiceCame(l.on);
  } else if (msg.t === 'social') {
    setIce(msg.ice);
    set({ text: msg.text, voice: msg.voice, watchText: msg.watchText, watchVoice: msg.watchVoice, inVoice: msg.inVoice });
    sync(msg.inVoice);
  } else if (msg.t === 'outOfVoice') {
    outOfVoice(); // the host's switches keep us out: the microphone is released at once
  } else {
    void onSignal(msg.from, msg.data);
  }
});

// The connection and the table come and go underneath us.
let wasOnline = false;
onNet(() => {
  const net = current();
  if (!net.room) {
    outOfVoice();
    state.set(fresh);
    dropped = false;
  } else {
    if (wasOnline && net.status !== 'online') {
      dropped = true;
      voiceDropped(); // the others are told we went; `sync` rejoins once the new socket is seated
      set({ inVoice: [] });
    }
    if (net.status === 'online') rejoin(net.room.code); // (the page loaded again, as for a new build: back in voice if it was)
    // (The last of those watching sat down: their slip has nothing to show, and must not keep the chat's lines hidden.)
    if (state.get().open === 'watchers' && net.room.players.every(hasSeat)) set({ open: null });
  }
  wasOnline = net.status === 'online';
});

/** Kept out of voice, or out of the table (see `leaveVoice`): its slip put away with it. Leave in the slip keeps it open. */
export function outOfVoice(): void {
  if (state.get().open === 'voice') set({ open: null });
  leaveVoice(false);
}

/**
 * The table here has shown the result of every round but `round` (`unrevealed` in stage.ts; null without a table). A
 * notice held back for another round is let through: in its place among the lines, and over the table from now.
 */
export function setUnrevealed(round: number | null): void {
  unrevealed = round;
  const { held, lines, unread } = state.get();
  if (!held || (held.k === 'over' && held.round === round)) return;
  const now = Date.now();
  set({
    held: null,
    ...kept([...lines.filter((l) => l.id < held.id), held, ...lines.filter((l) => l.id > held.id)], unread),
    passing: [...state.get().passing.filter((p) => now - p.at < PASSING_MS), { line: held, at: now }].slice(-PASSING_MOST),
  });
}

/** Your own lines in the last while, held to the server's limit (server/chat.ts, `say`): one more than it takes would be dropped there unread. */
const sent = windowed<'you'>(CHAT_RATE_COUNT, CHAT_RATE_MS);
/** Too many lines too fast: the next is not sent (`say`) until one of them is long enough ago. */
export const tooFast = (): boolean => sent.full('you');
/** Whether `text` was sent: not while the line is down, or too fast. */
export function say(text: string): boolean {
  if (tooFast() || !post({ t: 'chat', text })) return false;
  sent.count('you');
  return true;
}
export const setSocial = (change: Partial<SocialSettings>): void => void post({ t: 'social', ...change });
export const setOpen = (open: Open): void => set({ open, unread: state.get().open === 'chat' && open !== 'chat' ? [] : state.get().unread });
/** A line passing over the table is tapped: nothing is unread any more (whether or not it is still passing), and the lines over the table leave it at once. */
export const readPassing = (): void => set({ unread: [], passing: [] });

/** Where the table in this window has its felt (Table.tsx), or null: none shown. */
export function setBoard(board: Rect | null): void {
  const was = state.get().board;
  if (was === board || (was && board && was.x === board.x && was.y === board.y && was.w === board.w && was.h === board.h)) return;
  set({ board });
}

export const currentSocial = state.get;
export const useSocial = state.use;
