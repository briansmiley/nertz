// The window's side of the aids for trying things out (README, "Trying things out"; the server's: server/aids.ts):
// what the address asks for (`?deal=`, `?screen=`), which the line asks of the table (client/net.ts), and what the
// window does itself at a table (`useAids`). Nothing of the line's or the table's own is here: they are handed in.
import { useEffect, useState } from 'react';
import { DEAL_MS, SCREENS, SET_UPS, type ClientMsg, type ScreenAsked, type SetUp } from '../shared/protocol';
import type { RoomView } from '../shared/types';

/**
 * Whether this window has the aids for trying things out: wherever the server says it has its own on (`RoomView.testing`:
 * locally, on previews and on staging). Start then asks for the set-up the address names; `?screen=` opens a table into a
 * screen; Shift+D and Shift+N work.
 */
export const testing = (room: RoomView | null): boolean => !!room?.testing;

/** The set-up deal the address names (`?deal=aces`), which Start asks for where `testing` is on. */
export function setUpInUrl(): SetUp | undefined {
  if (typeof location === 'undefined') return undefined;
  const name = new URLSearchParams(location.search).get('deal');
  return SET_UPS.find((s) => s === name);
}

/**
 * The screen the address asks a new table to be opened into (`?screen=sheet&seated=5&long`; `&tray=3` for `finished`,
 * `&busy` for a round in play), which this window asks of the table it has just opened, where `testing` is on. The
 * server builds it (server/aids.ts `screen`); the seats sheet and the corner's slips the window opens itself (`useAids`).
 */
export function screenInUrl(): ScreenAsked | undefined {
  if (typeof location === 'undefined') return undefined;
  const q = new URLSearchParams(location.search);
  const screen = SCREENS.find((s) => s === q.get('screen'));
  const count = (k: string): { n: number } | null => (Number.isInteger(Number(q.get(k) ?? '-')) ? { n: Number(q.get(k)) } : null);
  const seated = count('seated');
  const tray = count('tray');
  return screen && { screen, ...(seated && { seated: seated.n }), ...(tray && { tray: tray.n }), ...(q.has('long') && { long: true }), ...(q.has('busy') && { busy: true }) };
}

/**
 * The aids of a table as it is drawn (client/Table.tsx), where `testing` is on:
 * - a table opened into a screen (`?screen=`): `seats`, its seats sheet is open as it comes; or a slip of the corner's is, opened here (`openCorner`);
 * - Shift+F / Shift+S: the table's time is frozen or let go, or made slower, round 1, ½, ¼ (`post`; refused where `testing` is off);
 * - Shift+N: a bot goes out now, to see and hear it without playing a round through (`post`; the server refuses it where `testing` is off);
 * - Shift+D: the deal animation is replayed in this window only (nothing is sent; the cards are not re-dealt): `replay` counts them, and `replaying` lasts as long as a deal does.
 */
export function useAids(room: RoomView, post: (msg: ClientMsg) => unknown, openCorner: (slip: 'feedback' | 'menu') => void): { seats: boolean; replay: number; replaying: boolean } {
  const aids = testing(room);
  const [screen] = useState(() => (aids ? screenInUrl()?.screen : undefined));
  useEffect(() => {
    if (screen === 'feedback' || screen === 'settings') openCorner(screen === 'feedback' ? 'feedback' : 'menu');
  }, []);
  const [replay, setReplay] = useState(0);
  const [replaying, setReplaying] = useState(false);
  useEffect(() => {
    if (!aids) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !e.shiftKey || (e.target as Element).closest?.('input,textarea')) return;
      if (e.code === 'KeyN') return void post({ t: 'debugBotOut' });
      if (e.code === 'KeyF') return void post({ t: 'freeze' });
      if (e.code === 'KeyS') return void post({ t: 'slower' });
      if (e.code !== 'KeyD') return;
      setReplay((n) => n + 1);
      setReplaying(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [aids]);
  useEffect(() => {
    if (!replaying) return;
    const t = setTimeout(() => setReplaying(false), DEAL_MS);
    return () => clearTimeout(t);
  }, [replay, replaying]);
  return { seats: screen === 'seats', replay, replaying };
}
