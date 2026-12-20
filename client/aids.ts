// The window's side of the aids for trying things out (README, "Trying things out"; the server's: server/aids.ts):
// what the address asks for (`?screen=`, `?setup=`), which the line asks of the table (client/net.ts), and what the
// window does itself at a table (`useAids`). Nothing of the line's or the table's own is here: they are handed in.
import { useEffect, useRef, useState } from 'react';
import { store } from './store';
import { setPrefs } from './prefs';
import { DEAL_MS, SCREENS, type ClientMsg, type ScreenAsked, type Speed } from '../shared/protocol';
import { parseSetup } from '../shared/setups';
import type { RoomView } from '../shared/types';

/**
 * Whether this window has the aids for trying things out: wherever the server says it has its own on (`RoomView.testing`:
 * locally, on previews and on staging). `?screen=` opens a table into a screen and `?setup=` lays one out; the keys work.
 */
export const testing = (room: RoomView | null): boolean => !!room?.testing;

/** Whether this window is shown what the bots see (client/BotSight.tsx): Shift+B, or the menu's eye. */
const sight = store(false);
export const useSight = sight.use;
/** How many times this window has asked for the deal to be shown again: Shift+D, or the menu. */
const replays = store(0);

/** What Shift+S steps through, slower and slower and round again (the menu's slider has every speed, protocol.ts SPEEDS). */
const SLOWER: readonly Speed[] = [1, 0.5, 0.25, 0.125];
/** The speed the table's time ran at before this window froze it, which letting it go puts back: 1 if it did not. */
let thawed: Speed = 1;
/** How fast the table's time runs, frozen or not (the menu's slider stands there): what the clock says, or, frozen, what letting it go puts back. */
export const speedOf = (room: RoomView): Speed => {
  const pace = room.clock?.pace ?? 1;
  return pace === 0 ? thawed : (pace as Speed);
};

/**
 * The aids that are a press (the keys, and the menu's testing buttons, Menu.tsx): the table's time frozen or let go, or
 * made slower, each by saying its pace (`pace`: 0, frozen); a bot gone out now; what the bots see shown or not, and the
 * deal shown again, in this window only.
 */
export type Aid = 'freeze' | 'slower' | 'sight' | 'botOut' | 'replay';
export function aid(which: Aid, room: RoomView, post: (msg: ClientMsg) => unknown): void {
  const speed = speedOf(room);
  if ((which === 'freeze' || which === 'slower') && !room.clock) return; // (no round yet: nothing says the pace back, so nothing to let go)
  if (which === 'freeze') {
    const frozen = room.clock?.pace === 0;
    if (!frozen) thawed = speed;
    post({ t: 'pace', speed: frozen ? speed : 0 });
  } else if (which === 'slower') post({ t: 'pace', speed: SLOWER[(SLOWER.indexOf(speed) + 1) % SLOWER.length]! });
  else if (which === 'botOut') post({ t: 'debugBotOut' });
  else if (which === 'sight') sight.set(!sight.get());
  else replays.set(replays.get() + 1);
}

/** Each aid's key, with Shift. */
const KEYS: Record<string, Aid> = { KeyF: 'freeze', KeyS: 'slower', KeyN: 'botOut', KeyB: 'sight', KeyD: 'replay' };

/**
 * The screen the address asks a new table to be opened into (`?screen=sheet&seated=5&long`; `&busy` for a round in
 * play, `&watch` to watch it without a seat, `&away` for its host to be someone else, who is away), which this window
 * asks of the table it has just opened, where `testing` is on. The
 * server builds it (server/aids.ts `screen`); the seats sheet and the corner's slips the window opens itself (`useAids`).
 */
export function screenInUrl(): ScreenAsked | undefined {
  if (typeof location === 'undefined') return undefined;
  const q = new URLSearchParams(location.search);
  const screen = SCREENS.find((s) => s === q.get('screen'));
  const count = (k: string): { n: number } | null => (Number.isInteger(Number(q.get(k) ?? '-')) ? { n: Number(q.get(k)) } : null);
  const seated = count('seated');
  return screen && { screen, ...(seated && { seated: seated.n }), ...(q.has('long') && { long: true }), ...(q.has('busy') && { busy: true }), ...(q.has('watch') && { watch: true }), ...(q.has('away') && { away: true }) };
}

/** The set-up code the address lays a new table out by (`?setup=10_nA`; shared/setups.ts `parseSetup`), which this window asks of the table it has just opened, where `testing` is on. */
export function setupInUrl(): string | undefined {
  if (typeof location === 'undefined') return undefined;
  return new URLSearchParams(location.search).get('setup') ?? undefined;
}

/** The table just opened is asked to be laid out by `code` (`setupInUrl`). A bad one is said why on screen: the server deals the table as usual. */
export function askSetup(code: string, post: (msg: ClientMsg) => unknown): void {
  const table = parseSetup(code);
  if ('error' in table) alert(`?setup=${code}: ${table.error}. The table is dealt as usual.`);
  post({ t: 'setup', code });
}

/**
 * The aids of a table as it is drawn (client/Table.tsx), where `testing` is on:
 * - a table opened with `&nertzleft` in the address: your setting for it is on (prefs.ts), as if you had ticked it;
 * - a table opened into a screen (`?screen=`): `seats`, its seats sheet is open as it comes; or a slip of the corner's is, opened here (`openCorner`);
 * - Shift+F / Shift+S: the table's time is frozen or let go, or made slower, round 1, ½, ¼, ⅛ (`aid`: each posts the `pace`; refused where `testing` is off);
 * - Shift+N: a bot goes out now, to see and hear it without playing a round through (`post`; the server refuses it where `testing` is off);
 * - Shift+B: what the bots see is shown, or no longer (client/BotSight.tsx);
 * - Shift+D: the deal animation is replayed in this window only (nothing is sent; the cards are not re-dealt): `replay` counts them, and `replaying` lasts as long as a deal does.
 */
export function useAids(room: RoomView, post: (msg: ClientMsg) => unknown, openCorner: (slip: 'feedback' | 'menu' | 'scores') => void): { seats: boolean; replay: number; replaying: boolean } {
  const aids = testing(room);
  const [screen] = useState(() => (aids ? screenInUrl()?.screen : undefined));
  useEffect(() => {
    if (screen === 'feedback' || screen === 'scores') openCorner(screen);
    else if (screen === 'settings') openCorner('menu');
    if (aids && new URLSearchParams(location.search).has('nertzleft')) setPrefs({ nertzLeft: true });
  }, []);
  const replay = replays.use();
  /** The last replay to have run its time: one asked for since is being shown, from the same drawing that puts its cards back in the deck. */
  const [shown, setShown] = useState(replay);
  const replaying = replay !== shown;
  const now = useRef(room);
  now.current = room;
  useEffect(() => {
    if (!aids) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !e.shiftKey || (e.target as Element).closest?.('input,textarea')) return;
      const which = KEYS[e.code];
      if (which) aid(which, now.current, post);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [aids]);
  useEffect(() => {
    if (!replaying) return;
    const t = setTimeout(() => setShown(replay), DEAL_MS);
    return () => clearTimeout(t);
  }, [replay]);
  return { seats: screen === 'seats', replay, replaying };
}
