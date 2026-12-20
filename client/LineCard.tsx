// The line to the server, down or just back: what there is to say of it (`useLine`), and the one card that says it (`Line`).
import { useEffect, useState } from 'react';
import type { RoomView } from '../shared/types';
import { openAction, press } from './actions';
import { Dots } from './Dots';
import { GlobeOff, Riffle, RobotBroken, RobotFixed } from './icons';
import { updating, UPDATE_MS, type Down, type NetState } from './net';

/** How long the card says the line is back. */
const BACK_MS = 3000;

/** What the card over the page says of the line: down for an update, lost, or just back. */
type Says = 'updating' | 'lost' | 'back';

/** What a line that is down is doing, in words; an ellipsis follows (`Dots`, on the card). With no table on screen there was no connection to lose: the one asked for cannot be reached. */
export const downWords = (says: Exclude<Says, 'back'>, atTable: boolean): string =>
  says === 'updating' ? 'Updating the game' : atTable ? 'Connection lost. Reconnecting' : 'Cannot reach the game server. Still trying';

/** What is said of a line that is down: nothing of one we are opening anew ourselves, which nobody lost. */
export const saysOf = (down: Down | null): Exclude<Says, 'back'> | null => (!down || down.why === 'anew' ? null : updating(down) ? 'updating' : 'lost');

/**
 * What there is to say of the line, from the one thing the store knows of it (client/net.ts `down`): `says` while it
 * is down, and for `BACK_MS` once a lost one is back (not at the first connect, nor after an update: that comes back
 * to the paused table's own card, or to the page loaded again). `shut`: its card is put away, until it has something
 * else to say.
 */
export function useLine({ down, status }: NetState): { says: Says | null; shut: boolean; setShut: (on: boolean) => void } {
  const now = saysOf(down);
  const [was, setWas] = useState(now);
  const [back, setBack] = useState(false);
  const [shut, setShut] = useState(false);
  const [, look] = useState(0);
  if (now !== was) {
    setWas(now);
    setBack(was === 'lost' && status === 'online');
    setShut(false);
  }
  // An update that takes too long is a lost line (`updating`): looked at again when it would be.
  useEffect(() => {
    if (now !== 'updating' || !down) return;
    const t = setTimeout(() => look((n) => n + 1), down.since + UPDATE_MS - Date.now());
    return () => clearTimeout(t);
  }, [now, down]);
  useEffect(() => {
    if (!back) return;
    const t = setTimeout(() => setBack(false), BACK_MS);
    return () => clearTimeout(t);
  }, [back]);
  return { says: now ?? (back ? 'back' : null), shut, setShut };
}

// The globe is shown only once the line is down, when fetching it is slowest: load and decode it now, so it comes up
// with its words and not a moment after them.
// (Kept for the page's life, so the decoded picture stays in memory.)
const globe = typeof Image === 'undefined' ? null : new Image();
if (globe) {
  globe.src = '/icons/offline.png';
  void globe.decode().catch(() => {});
}

/**
 * The line to the server, down or just back: one card at the top of the window, wherever the window is. Tipped while
 * the line is lost, it sets itself straight with the mended robot when it is back: both marks and both words are in it
 * at once, one of each shown, so it keeps its size. At a table, over the chat bar and the menu on a phone, so its × puts it away
 * (`onShut`): at a table that leaves the broken robot in the chat bar, which brings it back.
 * The one place a line that is down offers Play offline, where that is open (client/actions.ts: at no table).
 */
export function Line({ says, room, onShut }: { says: Says; room: RoomView | null; onShut: () => void }) {
  const down = says === 'back' ? 'lost' : says;
  return (
    <p className={`banner net ${says === 'back' ? 'mended' : says}`} role="status">
      <span className="stack">
        {down === 'updating' ? <Riffle /> : <RobotBroken />}
        <RobotFixed />
      </span>
      <span className="stack">
        <span>
          {downWords(down, !!room)}
          <Dots />
        </span>
        <span>Reconnected!</span>
      </span>
      {says !== 'back' && openAction(room, 'offline') && (
        <button type="button" className="offer" onClick={() => press('offline', room)}>
          <GlobeOff />
          Play offline
        </button>
      )}
      <button type="button" className="shut" aria-label="Dismiss" onClick={onShut}>
        ×
      </button>
    </p>
  );
}
