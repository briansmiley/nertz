// Chat and voice state for the table we are at: the chat lines, the host's four
// switches and who is in voice, fed by the server's chat messages (never by
// snapshots); and what is open under the chat bar. It is what drives voice.ts.
import type { ChatLine, SocialSettings, VoiceMember } from '../shared/chat';
import type { Rect } from './layout';
import { hasSeat } from '../shared/protocol';
import { current, onSocial, post, subscribe as onNet } from './net';
import { chatLine, voiceCame } from './sound';
import { store } from './store';
import { dropped, leaveVoice, onSignal, rejoin, setIce, sync } from './voice';

/** What is open under the chat bar: the line to type in, the voice slip, the slip of those watching, or nothing. */
export type Open = 'chat' | 'voice' | 'watchers' | null;

export interface SocialState extends SocialSettings {
  lines: readonly ChatLine[];
  inVoice: readonly VoiceMember[];
  /**
   * The lines from other people (their ids) that arrived while the chat was not open. Opening it keeps them, each with
   * a red mark among the lines, until it is closed again; lines that come while it is open are seen as they come. A
   * tap on a line passing over the table lets them go as well (`readPassing`).
   */
  unread: readonly number[];
  open: Open;
  /** The lines just said (not the history a newcomer is sent), each with when it came by this window's clock: shown over the table for a while. */
  passing: readonly { line: ChatLine; at: number }[];
  /** The notice that a round is over, kept out of `lines` and `passing` while the table here has yet to show how it ended (see `setUnrevealed`). */
  held: ChatLine | null;
  /** The felt, where the table in this window shows one: the lines under the chat stop short of it (layout.ts, `chatLines`). */
  board: Rect | null;
}

/** How long a line just said stays over the table, and how many of them at most. */
export const PASSING_MS = 9000;
const PASSING_MOST = 5;

const fresh: SocialState = { lines: [], text: true, voice: true, watchText: true, watchVoice: true, inVoice: [], unread: [], open: null, passing: [], held: null, board: null };
const state = store(fresh);
/** The round whose result the table in this window has yet to show; null with no table. */
let unrevealed: number | null = null;

const set = (next: Partial<SocialState>): void => state.set({ ...state.get(), ...next });

onSocial((msg) => {
  if (msg.t === 'chat') {
    // A round is told over the moment it is, which is before the table here has played out its end: it waits for that.
    const held = msg.history ? (msg.lines.find((l) => l.id === state.get().held?.id) ?? null) : (msg.lines.find((l) => l.k === 'over' && l.round === unrevealed) ?? state.get().held);
    const lines = msg.lines.filter((l) => l.id !== held?.id);
    const news = msg.history ? [] : lines.filter((l) => l.k === 'said' && l.by.who !== current().room?.me).map((l) => l.id);
    const now = Date.now();
    const passing = msg.history ? [] : [...state.get().passing.filter((p) => now - p.at < PASSING_MS), ...lines.map((line) => ({ line, at: now }))].slice(-PASSING_MOST);
    set({ lines: msg.history ? lines : [...state.get().lines, ...lines], unread: state.get().open === 'chat' ? state.get().unread : [...state.get().unread, ...news], passing, held });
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
  } else {
    if (wasOnline && net.status !== 'online') {
      dropped(); // the others are told we went; `sync` rejoins once the new socket is seated (the microphone is let go if that takes long)
      set({ inVoice: [] });
    }
    // (The page loaded again, as for a new build, or a long drop let the microphone go: back in voice if it was, and the
    // host's switches, said before the table is, still let us in.)
    const s = state.get();
    if (net.status === 'online') rejoin(net.room.code, s.voice && (net.room.seat !== null || s.watchVoice));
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
  const { held } = state.get();
  if (!held || (held.k === 'over' && held.round === round)) return;
  const now = Date.now();
  set({
    held: null,
    lines: [...state.get().lines, held].sort((a, b) => a.id - b.id),
    passing: [...state.get().passing.filter((p) => now - p.at < PASSING_MS), { line: held, at: now }].slice(-PASSING_MOST),
  });
}

export const say = (text: string): boolean => post({ t: 'chat', text });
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
