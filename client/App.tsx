// The app's shell: the home page or the table, and over either the corner, the chat and the line's card.
import { Activity, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { plays } from '../shared/engine';
import { freeSeats, hasSeat } from '../shared/protocol';
import type { RoomView } from '../shared/types';
import { BotSight } from './BotSight';
import { YourBackPicker } from './BackPicker';
import { Colours, shownAt, type Shown } from './colours';
import { usePrefs } from './prefs';
import { Chat } from './Chat';
import { Sure } from './Menu';
import { reachOf, sit, useNet, useRtt } from './net';
import { Corner } from './Settings';
import { useCorners } from './fittings';
import { useWindow } from './viewport';
import { useSounds } from './sound';
import { Table } from './Table';
import { useView, type HomeView } from './view';
import { Home } from './Home';
import { Lobby, TableSheet } from './Lobby';
import { downWords, Line, useLine } from './LineCard';
import { Results } from './Sheet';
import { Eye, Hourglass, Sit } from './icons';
import { perfOn, turnOnPerf } from './perf';

/**
 * Frames a second, counted over each second while `on` (none counted while off). A gap of over a second between two
 * frames (the page out of sight) starts the count again rather than showing it.
 */
function useFps(on: boolean): number | null {
  const [fps, setFps] = useState<number | null>(null);
  useEffect(() => {
    if (!on) return;
    let first = 0;
    let last = 0;
    let n = 0;
    let id = requestAnimationFrame(function tick(t) {
      if (t - last > 1000) {
        first = t;
        n = 0;
      } else if (++n && t - first >= 1000) {
        setFps(Math.round((n * 1000) / (t - first)));
        first = t;
        n = 0;
      }
      last = t;
      id = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(id);
      setFps(null);
    };
  }, [on]);
  return fps;
}

/**
 * A press on the corner's frame rate over a card (your waste pile, on a phone held upright, comes under it) is the
 * card's: handed on to it, so it can be dragged from there as from anywhere else, and the frame rate takes no tap.
 */
function passToCard(e: React.PointerEvent<HTMLButtonElement>) {
  const card = document.elementsFromPoint(e.clientX, e.clientY).find((el) => !e.currentTarget.contains(el) && el.closest('.card'));
  if (!card) return;
  e.preventDefault();
  card.dispatchEvent(new PointerEvent('pointerdown', e.nativeEvent));
}

/**
 * Small in the corner, if you asked for them (Settings): the frames a second, and the time to the server and back if
 * there is a line. A tap on the frames a second turns on the full readout and its log (client/perf.ts), which then
 * shows them instead. Where the menu's button is bottom left, they stand level with it, just left of feedback's
 * button. With none (a phone), they stand low in the corner as far in as its rounding needs: upright `PING_UP` (or the
 * window's inset), on its side the inset up to `PING_IN`.
 */
/** Upright on a phone the corner readout stands this far in from the right and 8 up: clear of the screen's rounded corner (some 30 in at that height), which a browser reports no inset for. */
const PING_UP = 30;
/** On a phone on its side the corner readout stands this far in from the right: clear of the rounded corner (which needs some 20 at that height) and of the tray's rim beside it, and no further (the notch's whole allowance is 59). */
const PING_IN = 44;
function Ping({ room, others }: { room: RoomView; others: boolean }) {
  const prefs = usePrefs();
  const rtt = useRtt();
  const [full, setFull] = useState(perfOn);
  const fps = useFps(prefs.fps && !full);
  const { W, H, pad } = useWindow();
  const at = useCorners(room);
  const ms = prefs.ping && others && rtt !== null;
  if (fps === null && !ms) return null;
  const row: CSSProperties = at.feedback
    ? { right: W - at.feedback.x + 8, bottom: H - at.knobs.y - at.knobs.h / 2, translate: '0 50%' }
    : { right: at.shape === 'tall' ? Math.max(PING_UP, pad.r) : Math.max(12, Math.min(pad.r, PING_IN)), bottom: 8 + pad.b };
  return (
    <span className="ping" style={row}>
      {fps !== null && (
        <button type="button" data-tip="Frame-rate log" onPointerDown={passToCard} onClick={() => (turnOnPerf(), setFull(true))}>
          {fps} fps
        </button>
      )}
      {fps !== null && ms && ' · '}
      {ms && `${Math.round(rtt)} ms`}
    </span>
  );
}

/** The home page as it is put away under the decks page (your own deck style, a page of its own, kept here, so it needs no server): its form. */
const FORM: HomeView = { k: 'home', side: 'form' };

/**
 * Whose colour is which on this screen (client/colours.ts), said to everything drawn on it: by who is at the table, if
 * this window is at one, and the colour you chose. Said anew only when it has changed: every card is drawn by it.
 */
function Coloured({ children }: { children: ReactNode }) {
  const said = JSON.stringify(shownAt(useNet().room, usePrefs().colour));
  return <Colours value={useMemo(() => JSON.parse(said) as Shown, [said])}>{children}</Colours>;
}

export function App() {
  return (
    <Coloured>
      <Screen />
    </Coloured>
  );
}

function Screen() {
  const net = useNet();
  const room = net.room;
  const reach = reachOf(net);
  const up = useView();
  useSounds(room, net.status === 'online');
  const line = useLine(net);
  const card = line.says && !line.shut && <Line says={line.says} room={room} onShut={() => line.setShut(true)} />;
  if (up.k === 'wait') return null;
  if (!room) {
    return (
      <>
        {/* (Put away, not gone, under the decks page: what was written in its form is still there on coming back.) */}
        <Activity mode={up.k === 'decks' ? 'hidden' : 'visible'}>
          <Home key={net.offline ? 'offline' : 'online'} error={net.error} busy={net.status !== 'idle'} at={up.k === 'home' ? up : FORM} reach={reach} />
        </Activity>
        {up.k === 'decks' && <YourBackPicker />}
        <Corner />
        {card}
      </>
    );
  }
  const me = room.players.find((p) => p.id === room.me);
  // Without a seat: watching, whatever the table is doing: by choice, until they ask for one; or having asked, until there is one (the table is full, or a round is on). With one, but come in the middle of a round: watching until the next.
  const free = freeSeats(room.seats);
  /** How many are before you in the queue for a seat (the list is in the order they will be seated). */
  const ahead = room.players.filter((p) => p.queued && p.connected).findIndex((p) => p.id === room.me);
  /** What you are (`said`: watching, waiting in the queue, or sitting down when the next round is dealt, the chair), and why (`note`: the table full). */
  type Watch = { said: string; sitting?: true; note?: string };
  const next: Watch = { said: 'Sitting next round', sitting: true };
  const watching = (note?: string): Watch => ({ said: 'Spectating', note });
  // (In the lobby your own line on its pad says the same, and offers the same, beside your name.)
  const spectating: Watch | null = !me || room.phase === 'lobby'
    ? null
    : hasSeat(me)
      ? !plays(me)
        ? watching()
        : room.phase === 'playing' && !room.game?.players.some((p) => p.seat === me.seat)
          ? next
          : null
      : !me.queued
        ? watching(free > 0 ? undefined : 'Table full')
        : ahead < free
          ? next
          : { said: ahead === free ? 'Next in line' : 'In the queue', note: 'Table full' };
  return (
    <>
      <Corner room={room} />
      {room.game && room.phase !== 'lobby' && <Table room={room} sheet={<Results room={room} />} seats={(close) => <TableSheet room={room} onClose={close} />} />}
      <BotSight room={room} />
      {room.phase === 'lobby' && <Lobby room={room} />}
      <Chat room={room} lost={line.shut && line.says && line.says !== 'back' ? { words: `${downWords(line.says, true)}…`, show: () => line.setShut(false) } : undefined} />
      <Sure room={room} />
      <Ping room={room} others={reach.others} />
      {card || (
        spectating && (
          <p className="spectating">
            {spectating.sitting ? <Sit /> : <Eye />}
            <b>{spectating.said}</b>
            {spectating.note && <span className="note">{spectating.note}</span>}
            {/* A seat is had only by asking for it; and whoever asked can think again. */}
            {me && !hasSeat(me) && (
              <button type="button" onClick={() => sit(!me.queued)}>
                {me.queued ? (
                  'Just watch'
                ) : free > 0 ? (
                  <>
                    <Sit />
                    Take a seat
                  </>
                ) : (
                  <>
                    <Hourglass />
                    Join the queue
                  </>
                )}
              </button>
            )}
          </p>
        )
      )}
    </>
  );
}
