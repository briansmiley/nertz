// Chat and voice state for the table we are at: the chat lines, the host's four
// switches and who is in voice, fed by the server's chat messages (never by
// snapshots); and what is open under the chat bar. It is what drives voice.ts.
import { CHAT_RATE_COUNT, CHAT_RATE_MS, type ChatLine, type Named, type SocialSettings, type VoiceMember } from '../shared/chat';
import { hasSeat } from '../shared/protocol';
import type { RoomView } from '../shared/types';
import { windowed } from '../server/limit';
import type { LinesAt } from './fittings';
import { current, onSignedOnLine, onSocial, post, subscribe as onNet } from './net';
import { chatLine, voiceCame } from './sound';
import { store } from './store';
import { dropped as voiceDropped, leaveVoice, onSignal, seated, setIce, sync } from './voice';

/** What is open under the chat bar: the line to type in, the voice slip, the slip of those watching, or nothing. */
export type Open = 'chat' | 'voice' | 'watchers' | null;

/** Some of the others came to the table or went from it, or joined its voice chat or left it: seen by this window itself (`look`), and never sent. */
export type Coming = { k: 'coming'; by: Named[]; to: 'table' | 'voice'; on: boolean };
/** Someone has begun to follow you: told to you alone (`SocialServerMsg`). `who`: which player at the table they are, if they are at it and their page is not private. */
export type Followed = { k: 'followed'; name: string; handle: string | null; following: boolean; who?: number };
/** A line as this window has it, numbered as it came. */
export type Heard = (ChatLine | Coming | Followed) & { id: number };

export interface SocialState extends SocialSettings {
  /** The last `LINES_KEPT` lines said while this window was at the table. They are kept here alone: a page loaded again has none. */
  lines: readonly Heard[];
  inVoice: readonly VoiceMember[];
  /** Those whose place in voice the server holds while their connection is away (shared/chat.ts, `held`). */
  voiceHeld: readonly VoiceMember[];
  /**
   * Those of `lines` from other people (their ids; a new follower's is one) that arrived while the chat was not open. Opening it keeps them, each with
   * a red mark among the lines, until it is closed again; lines that come while it is open are seen as they come. A
   * tap on a line passing over the table lets them go as well (`readPassing`).
   */
  unread: readonly number[];
  open: Open;
  /** The lines just said, each with when it came by this window's clock: shown over the table for a while. */
  passing: readonly { line: Heard; at: number }[];
  /** The notice that a round is over, kept out of `lines` and `passing` while the table here has yet to show how it ended (see `setUnrevealed`). */
  held: Heard | null;
  /** The room the lines under the chat have, where the table in this window shows one (fittings.ts, `linesAt`). */
  space: LinesAt | null;
}

/** How long a line just said stays over the table, and how many of them at most. */
export const PASSING_MS = 9000;
const PASSING_MOST = 5;
/** How many lines are kept: more than are ever shown. */
export const LINES_KEPT = 50;
/** Those who come or go within this long of the first are told in one line each way, and those in or out of voice heard in one boop. */
export const GATHER_MS = 500;

const fresh: SocialState = { lines: [], text: true, voice: true, watchText: true, watchVoice: true, inVoice: [], voiceHeld: [], unread: [], open: null, passing: [], held: null, space: null };
const state = store(fresh);
/** The round whose result the table in this window has yet to show; null with no table. */
let unrevealed: number | null = null;
/** The id of the last line heard. */
let heard = 0;

const set = (next: Partial<SocialState>): void => state.set({ ...state.get(), ...next });

/** The chat's lines and which of them are unread, no more of either than is kept. */
function kept(all: readonly Heard[], unread: readonly number[]): Pick<SocialState, 'lines' | 'unread'> {
  const lines = all.slice(-LINES_KEPT);
  return { lines, unread: unread.filter((id) => lines.some((l) => l.id === id)) };
}

/** Those passing over the table, with `line` among them from now. */
function passed(line: Heard): SocialState['passing'] {
  const now = Date.now();
  return [...state.get().passing.filter((p) => now - p.at < PASSING_MS), { line, at: now }].slice(-PASSING_MOST);
}

/** A new line: among the lines, and over the table from now. Unread, if it is `news` and the chat is not open. */
function add(line: Heard, news = false): void {
  const { lines, unread, open } = state.get();
  set({ ...kept([...lines, line], news && open !== 'chat' ? [...unread, line.id] : unread), passing: passed(line) });
}

/** The people at table `code` but you (`me`: who that is may change there, signed in or out), and those of them in voice: their names, by id. */
interface Here {
  code: string;
  me: number;
  table: ReadonlyMap<number, string>;
  voice: ReadonlyMap<number, string>;
}
/** Who was here as last told; null at no table. Kept while the line is down: what changed meanwhile is told once it is back. */
let here: Here | null = null;
/** And as it was last seen, which is told a moment later. */
let seen: Here | null = null;
let gathering: ReturnType<typeof setTimeout> | undefined;

/** Who is here now; null while that is not known (at no table, or the line is down). One whose own line is down is at the table still, and in voice for as long as the server keeps their place (`HOLD_MS`). */
function present(): Here | null {
  const { room, status } = current();
  if (!room || status !== 'online') return null;
  const others = room.players.filter((p) => !p.bot && p.id !== room.me && p.up !== 'left' && p.up !== 'kicked');
  const { inVoice, voiceHeld } = state.get();
  const talking = new Set([...inVoice, ...voiceHeld].map((m) => m.id));
  const names = (of: typeof others) => new Map(of.map((p) => [p.id, p.name]));
  return { code: room.code, me: room.me, table: names(others), voice: names(others.filter((p) => talking.has(p.id))) };
}

/** Those in `a` and not in `b`. */
const beyond = (a: ReadonlyMap<number, string>, b: ReadonlyMap<number, string>): Named[] => [...a].flatMap(([who, name]) => (b.has(who) ? [] : [{ who, name }]));

/** The lists `look` last went by. A card played here changes neither, and there is nothing to look at. */
let looked: { players: unknown; inVoice: unknown } | null = null;

/** Who is here may have changed: if so, it is told a moment from now (`tell`). Whoever is here as you come is no news. */
function look(): void {
  const [players, { inVoice }] = [current().room?.players, state.get()];
  if (looked?.players === players && looked?.inVoice === inVoice) return;
  const now = present();
  if (!now) return;
  looked = { players, inVoice };
  seen = now;
  const was = here;
  if (was?.code === now.code && was.me === now.me && [beyond(now.table, was.table), beyond(was.table, now.table), beyond(now.voice, was.voice), beyond(was.voice, now.voice)].some((d) => d.length)) {
    gathering ??= setTimeout(tell, GATHER_MS);
  } else here = now;
}

/** Tells who was seen to come and go since last told, the line up or down by now: a line each, where there is chat to read it in, and a boop for voice. */
function tell(): void {
  clearTimeout(gathering);
  gathering = undefined;
  const [was, now] = [here, seen];
  if (!was || !now) return;
  here = now;
  const line = (by: Named[], to: Coming['to'], on: boolean): void => {
    if (by.length && state.get().text) add({ k: 'coming', by, to, on, id: ++heard });
  };
  const [joined, left] = [beyond(now.voice, was.voice), beyond(was.voice, now.voice)];
  line(beyond(now.table, was.table), 'table', true);
  line(joined, 'voice', true);
  if (state.get().voice) line(left.filter((n) => now.table.has(n.who)), 'voice', false); // (the host switching voice off is nobody's leaving it; and one gone from the table is told gone from that)
  line(beyond(was.table, now.table), 'table', false);
  if (joined.length) voiceCame(true);
  if (left.length) voiceCame(false);
}

onSocial((msg) => {
  if (msg.t === 'chat') {
    const line: Heard = { ...msg.line, id: ++heard };
    // A round is told over the moment it is, which is before the table here has played out its end: it waits for that.
    if (line.k === 'over' && line.round === unrevealed) return set({ held: line });
    const news = line.k === 'said' && line.by.who !== current().room?.me;
    add(line, news);
    if (news) chatLine(); // (not for your own lines, nor for how a round went)
  } else if (msg.t === 'social') {
    setIce(msg.ice);
    if (msg.text !== state.get().text) tell(); // (who came and went before the switch is told, or not, as it was then)
    set({ text: msg.text, voice: msg.voice, watchText: msg.watchText, watchVoice: msg.watchVoice, inVoice: msg.inVoice, voiceHeld: msg.held ?? [] /* (none from the server before this one, if a deploy is taken back) */ });
    // (Sent before the first snapshot of a connection, it waits for that: only then does this window know who it is.)
    if (current().status === 'online') (barred(), sync(msg.inVoice), look());
  } else if (msg.t === 'outOfVoice') {
    outOfVoice(); // the host's switches keep us out, or somebody else is signed in here: the microphone is released at once
  } else if (msg.t === 'followed') {
    const { t: _, ...by } = msg;
    const who = by.handle === null ? undefined : current().room?.players.find((p) => p.handle === by.handle)?.id;
    // Unread till seen, so that it is found in the chat where no lines pass over the table (`Prefs.chatOver`). With text chat off there is nowhere to read it: their list of followers has it.
    if (state.get().text) add({ k: 'followed', ...by, ...(who !== undefined && { who }), id: ++heard }, true);
  } else {
    void onSignal(msg.from, msg.data);
  }
});

/** Who a new follower is told of to: whoever the line is signed in as. Nobody else in this window sees who follows them, nor follows them back as themselves. */
let told: string | null | undefined;
onSignedOnLine((as) => {
  if (as === told) return; // (the line back, signed in as before)
  told = as;
  const { lines, unread, passing } = state.get();
  set({ ...kept(lines.filter((l) => l.k !== 'followed'), unread), passing: passing.filter((p) => p.line.k !== 'followed') });
});

// The connection and the table come and go underneath us.
let wasOnline = false;
onNet(() => {
  const net = current();
  if (!net.room) {
    outOfVoice();
    state.set(fresh);
    here = seen = looked = null;
    clearTimeout(gathering);
    gathering = undefined;
  } else {
    if (wasOnline && net.status !== 'online') {
      voiceDropped();
      set({ inVoice: [], voiceHeld: [] });
    }
    if (net.status === 'online') {
      // (Another table, or another player at this one: sent away, or signed in or out. Voice was not theirs.)
      const other = here && (here.code !== net.room.code || here.me !== net.room.me);
      if (other) outOfVoice();
      if (other || !wasOnline) seated(state.get().voiceHeld);
      barred();
    }
    // (The last of those watching sat down: their slip has nothing to show, and must not keep the chat's lines hidden.)
    if (state.get().open === 'watchers' && net.room.players.every(hasSeat)) set({ open: null });
    look();
  }
  wasOnline = net.status === 'online';
});

/** Whether the host's switches let you into voice at `room`: those watching may be kept out. */
export const mayVoice = (room: RoomView, { voice, watchVoice }: SocialSettings): boolean => voice && (watchVoice || room.seat !== null);

/** Kept out by them, a microphone still being asked for is not waited for, nor for the server to refuse it. */
function barred(): void {
  const { room } = current();
  if (room && !mayVoice(room, state.get())) outOfVoice();
}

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
  set({ held: null, ...kept([...lines.filter((l) => l.id < held.id), held, ...lines.filter((l) => l.id > held.id)], unread), passing: passed(held) });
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
/** One line is seen, the rest left as they are: the button on it is pressed. */
export const readLine = (id: number): void => set({ unread: state.get().unread.filter((u) => u !== id) });

/** The room the table in this window leaves the chat's lines (Table.tsx), or null: none shown. */
export function setSpace(space: LinesAt | null): void {
  const was = state.get().space;
  const same = (a: LinesAt, b: LinesAt) => a.field?.left === b.field?.left && a.field?.width === b.field?.width && (['still', 'passing'] as const).every((k) => a[k].w === b[k].w && a[k].h === b[k].h);
  if (was === space || (was && space && same(was, space))) return;
  set({ space });
}

export const currentSocial = state.get;
export const useSocial = state.use;
