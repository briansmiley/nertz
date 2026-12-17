import { useEffect, useState } from 'react';
import { speedText } from '../shared/protocol';
import type { RoomView } from '../shared/types';
import { fitting, type ClockAt } from './fittings';

/** A round's time as m:ss. */
export function clockText(ms: number) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** How fast the round's clock runs here, from the last snapshot: 0 while it is stopped (paused, or the round over) or frozen. */
const rateOf = (clock: NonNullable<RoomView['clock']>): number => (!clock.running ? 0 : !clock.pace ? 1 : clock.pace.frozen ? 0 : clock.pace.speed);

/**
 * Whether the round has been played `ms` (the round's clock, as `Clock` counts it on): from the last snapshot, and
 * once, when the time comes, not on every tick.
 */
export function usePlayedPast(clock: RoomView['clock'], ms: number): boolean {
  const past = !!clock && clock.ms >= ms;
  const [reached, setReached] = useState<RoomView['clock']>(null); // the snapshot whose clock has got there here
  useEffect(() => {
    if (!clock || past) return;
    const rate = rateOf(clock);
    if (rate === 0) return;
    const timer = setTimeout(() => setReached(clock), (ms - clock.ms) / rate);
    return () => clearTimeout(timer);
  }, [clock, ms, past]);
  return past || (!!clock && reached === clock);
}

/**
 * The round's clock, m:ss: counted on locally from what the last snapshot said while it runs (not while paused, nor once
 * the round is over), at the table's speed where testing has changed it, with that speed under it (⅛× to 3×, or ❚❚ frozen).
 * It stands where the table has room for it (fittings.ts, `clockAt`); with none (`at` null), and till it has been
 * measured, it is drawn out of sight (settings.css).
 */
export function Clock({ clock, at }: { clock: NonNullable<RoomView['clock']>; at: ClockAt | null }) {
  const [ms, setMs] = useState(clock.ms);
  useEffect(() => {
    setMs(clock.ms);
    const rate = rateOf(clock);
    if (rate === 0) return;
    const since = performance.now(); // `clock.ms` was the time when the snapshot was sent
    const timer = setInterval(() => setMs(clock.ms + (performance.now() - since) * rate), 250);
    return () => clearInterval(timer);
  }, [clock]);
  const text = clockText(ms);
  return (
    <time ref={fitting('clock')} className={`clock${at?.small ? ' small' : ''}${clock.running ? '' : ' stopped'}`} style={at ? { left: at.x, top: at.y } : { visibility: 'hidden' }} data-reads={text} role="timer" aria-label={`Round time ${text}`}>
      {text}
      {clock.pace && <small className="pace">{clock.pace.frozen ? '❚❚' : speedText(clock.pace.speed)}</small>}
    </time>
  );
}
