import { useEffect, useState } from 'react';
import { speedText } from '../shared/protocol';
import type { RoomView } from '../shared/types';
import type { ClockAt } from './layout';

/** A round's time as m:ss. */
export function clockText(ms: number) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The round's clock, m:ss: counted on locally from what the last snapshot said while it runs (not while paused, nor once
 * the round is over), at the table's speed where testing has changed it, with that speed under it (⅛× to 3×, or ❚❚ frozen).
 * It stands where the table has room for it (layout.ts, `Layout.clock`).
 */
export function Clock({ clock, at }: { clock: NonNullable<RoomView['clock']>; at: ClockAt }) {
  const [ms, setMs] = useState(clock.ms);
  useEffect(() => {
    setMs(clock.ms);
    const rate = !clock.pace ? 1 : clock.pace.frozen ? 0 : clock.pace.speed;
    if (!clock.running || rate === 0) return;
    const since = performance.now(); // `clock.ms` was the time when the snapshot was sent
    const timer = setInterval(() => setMs(clock.ms + (performance.now() - since) * rate), 250);
    return () => clearInterval(timer);
  }, [clock]);
  const text = clockText(ms);
  return (
    <time className={`clock${at.small ? ' small' : ''}${clock.running ? '' : ' stopped'}`} style={{ left: at.x, top: at.y }} role="timer" aria-label={`Round time ${text}`}>
      {text}
      {clock.pace && <small className="pace">{clock.pace.frozen ? '❚❚' : speedText(clock.pace.speed)}</small>}
    </time>
  );
}
