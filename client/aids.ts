// The window's side of the aids for trying things out (README, "Trying things out"; the server's: server/aids.ts):
// what the address asks for (`?deal=`, `?screen=`, `?setup=`), which the line asks of the table (client/net.ts), and what the
// window does itself at a table (`useAids`). Nothing of the line's or the table's own is here: they are handed in.
import { useEffect, useState } from 'react';
import { store } from './store';
import { DEAL_MS, SCREENS, SET_UPS, type ClientMsg, type ScreenAsked, type SetUp } from '../shared/protocol';
import { parseSetup } from '../shared/setups';
import type { RoomView } from '../shared/types';

/**
 * Whether this window has the aids for trying things out: wherever the server says it has its own on (`RoomView.testing`:
 * locally, on previews and on staging). Start then asks for the set-up the address names; `?screen=` opens a table into a
 * screen; Shift+D and Shift+N work.
 */
export const testing = (room: RoomView | null): boolean => !!room?.testing;

/** Whether this window is shown what the bots see (client/BotSight.tsx): Shift+B, or the menu's eye. */
const sight = store(false);
export const useSight = sight.use;
/** How many times this window has asked for the deal to be shown again: Shift+D, or the menu. */
const replays = store(0);

/**
 * The aids that are a press (the keys, and the menu's testing buttons, Menu.tsx): the table's time frozen or let go, or
 * made slower; a bot gone out now; what the bots see shown or not, and the deal shown again, in this window only.
 */
export type Aid = 'freeze' | 'slower' | 'sight' | 'botOut' | 'replay';
export function aid(which: Aid, post: (msg: ClientMsg) => unknown): void {
  if (which === 'freeze') post({ t: 'freeze' });
  else if (which === 'slower') post({ t: 'slower' });
  else if (which === 'botOut') post({ t: 'debugBotOut' });
  else if (which === 'sight') sight.set(!sight.get());
  else replays.set(replays.get() + 1);
}

/** Each aid's key, with Shift. */
const KEYS: Record<string, Aid> = { KeyF: 'freeze', KeyS: 'slower', KeyN: 'botOut', KeyB: 'sight', KeyD: 'replay' };

/** The set-up deal the address names (`?deal=aces`), which Start asks for where `testing` is on. */
export function setUpInUrl(): SetUp | undefined {
  if (typeof location === 'undefined') return undefined;
  const name = new URLSearchParams(location.search).get('deal');
  return SET_UPS.find((s) => s === name);
}

/**
 * The screen the address asks a new table to be opened into (`?screen=sheet&seated=5&long`; `&tray=3` for `finished`,
 * `&busy` for a round in play, `&watch` to watch it without a seat, `&away` for its host to be someone else, who is away), which this window asks of the table it has just opened, where `testing` is on. The
 * server builds it (server/aids.ts `screen`); the seats sheet and the corner's slips the window opens itself (`useAids`).
 */
export function screenInUrl(): ScreenAsked | undefined {
  if (typeof location === 'undefined') return undefined;
  const q = new URLSearchParams(location.search);
  const screen = SCREENS.find((s) => s === q.get('screen'));
  const count = (k: string): { n: number } | null => (Number.isInteger(Number(q.get(k) ?? '-')) ? { n: Number(q.get(k)) } : null);
  const seated = count('seated');
  const tray = count('tray');
  return screen && { screen, ...(seated && { seated: seated.n }), ...(tray && { tray: tray.n }), ...(q.has('long') && { long: true }), ...(q.has('busy') && { busy: true }), ...(q.has('watch') && { watch: true }), ...(q.has('away') && { away: true }) };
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
 * - a table opened into a screen (`?screen=`): `seats`, its seats sheet is open as it comes; or a slip of the corner's is, opened here (`openCorner`);
 * - Shift+F / Shift+S: the table's time is frozen or let go, or made slower, round 1, ½, ¼ (`post`; refused where `testing` is off);
 * - Shift+N: a bot goes out now, to see and hear it without playing a round through (`post`; the server refuses it where `testing` is off);
 * - Shift+B: what the bots see is shown, or no longer (client/BotSight.tsx);
 * - Shift+D: the deal animation is replayed in this window only (nothing is sent; the cards are not re-dealt): `replay` counts them, and `replaying` lasts as long as a deal does.
 */
export function useAids(room: RoomView, post: (msg: ClientMsg) => unknown, openCorner: (slip: 'feedback' | 'menu') => void): { seats: boolean; replay: number; replaying: boolean } {
  const aids = testing(room);
  const [screen] = useState(() => (aids ? screenInUrl()?.screen : undefined));
  useEffect(() => {
    if (screen === 'feedback' || screen === 'settings') openCorner(screen === 'feedback' ? 'feedback' : 'menu');
  }, []);
  const replay = replays.use();
  const [replaying, setReplaying] = useState(false);
  useEffect(() => {
    if (!aids) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !e.shiftKey || (e.target as Element).closest?.('input,textarea')) return;
      const which = KEYS[e.code];
      if (which) aid(which, post);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [aids]);
  useEffect(() => {
    if (replay === 0) return;
    setReplaying(true);
    const t = setTimeout(() => setReplaying(false), DEAL_MS);
    return () => clearTimeout(t);
  }, [replay]);
  return { seats: screen === 'seats', replay, replaying };
}
