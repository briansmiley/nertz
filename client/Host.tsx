import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { hasSeat } from '../shared/protocol';
import type { PlayerView, RoomView } from '../shared/types';
import { useDismiss } from './dismiss';
import { Chair, Door } from './icons';
import { Asked } from './Menu';
import { kick, passHost, sit, useReach } from './net';

/**
 * A name, as a span with `className`; if `host`, the host's mark by it.
 * Used wherever names are listed: the lobby's seats, the score sheet, the names over the hands.
 * `room`: where the mark hands the table on, pressed by whoever hosts it (the lobby and the score sheet).
 * `tip`: what the name says to a tap, a hold or a mouse (client/tip.ts), for a name that does nothing when pressed.
 */
export function Name({ host, room, className, tip, children }: { host: boolean | undefined; room?: RoomView; className?: string; tip?: string; children: ReactNode }) {
  return (
    <>
      <span className={className} data-tip={tip} data-tip-tap={tip && ''}>
        {children}
      </span>
      {host && (room && handsOn(room) ? <HandOn room={room} /> : <HostMark />)}
    </>
  );
}

/**
 * The host as a line that waits for them names them: by name, and as away if they are. (Away, the table is still
 * theirs and waits for them all the same; after a minute it is someone else's: server/room.ts `keepHost`.)
 */
export const hostNamed = (host: PlayerView | undefined): string => (host ? `${host.name}${host.connected ? '' : ' (away)'}` : 'the host');

/** Whom whoever hosts the table may hand it on to: the other people seated at it (not bots). */
export const heirs = (room: RoomView): PlayerView[] => room.players.filter((p) => hasSeat(p) && !p.bot && p.id !== room.me);

/** Whether you host `room` and have someone to hand it to: the mark by your name is then a button. */
export const handsOn = (room: RoomView): boolean => !!room.players.find((p) => p.id === room.me)?.isHost && heirs(room).length > 0;

/** Handing the table on: those it may go to, one press each, as names underlined (with their picture, if they have one); `then`, once it has gone. */
export function NewHost({ room, then }: { room: RoomView; then: () => void }) {
  return (
    <>
      <h3>New host</h3>
      <div className="heirs">
        {heirs(room).map((p) => (
          <button key={p.id} type="button" className="heir" onClick={() => (passHost(p.id), then())}>
            {p.picture && <img className="face" src={p.picture} alt="" />}
            <span>{p.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/**
 * The host's mark, by your own name while you may hand the table on: pressed, it does, and you stay where you are. (Gone,
 * with its slip, the moment there is nobody to hand it to.) The slip opens under the line, or above it where there is
 * less room below than it needs and more above (the last line of a sheet on a phone on its side).
 */
function HandOn({ room }: { room: RoomView }) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const slip = useRef<HTMLDivElement>(null);
  useDismiss(root, open, () => setOpen(false));
  useLayoutEffect(() => {
    const el = slip.current;
    if (!el) return setUp(false);
    const { top, bottom } = (el.offsetParent ?? root.current!).getBoundingClientRect();
    const below = innerHeight - bottom;
    setUp(below < el.offsetHeight + 16 && top > below);
  }, [open]);
  return (
    <span className="host-at" ref={root}>
      <button type="button" className="handover" aria-expanded={open} aria-label="Make someone else host" data-tip="Make someone else host" onClick={() => setOpen(!open)}>
        <HostMark />
      </button>
      {open && (
        <div ref={slip} className={`pop handon${up ? ' up' : ''}`} role="dialog" aria-label="Transfer host role">
          <NewHost room={room} then={() => setOpen(false)} />
        </div>
      )}
    </span>
  );
}

/** The host's mark: a white puck with an H, its edge showing under it. Not where nobody else can come: you are the only one who could host, and it says nothing. */
function HostMark() {
  if (!useReach().others) return null;
  return (
    <svg className="host" viewBox="0 0 16 17" role="img" aria-label="Host">
      <title>Host</title>
      <circle className="edge" cx="8" cy="9.4" r="7" />
      <circle cx="8" cy="8" r="7" />
      <text x="8" y="11.5" textAnchor="middle">
        H
      </text>
    </svg>
  );
}

/** Whoever deals, asked once more before `who` is sent away: wherever their name is (at the table, on the sheets, among those watching). `no`: what Cancel does, if not `done`. */
export function AskKick({ who, done, no = done }: { who: PlayerView; done: () => void; no?: () => void }) {
  return <Asked question={`Kick ${who.name}?`} label="Kick" icon={<Door />} yes={() => (kick(who.id), done())} no={no} />;
}

/** Whoever deals, asked once more before `who` is stood up to watch. `no`: what Cancel does, if not `done`. */
export function AskStandUp({ who, done, no = done }: { who: PlayerView; done: () => void; no?: () => void }) {
  return <Asked question={`Stand ${who.name} up?`} label="Stand up" icon={<Chair />} yes={() => (sit(false, who.id), done())} no={no} />;
}
