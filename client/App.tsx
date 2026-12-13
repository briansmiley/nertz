// The app's shell: the home page or the table, and over either the corner, the chat and the line's card.
import { Activity } from 'react';
import { plays } from '../shared/engine';
import { freeSeats, hasSeat } from '../shared/protocol';
import { BACKS } from './cards/Face';
import { BotSight } from './BotSight';
import { YourBackPicker } from './BackPicker';
import { usePrefs } from './prefs';
import { Chat } from './Chat';
import { Sure } from './Menu';
import { reachOf, sit, useNet, useRtt } from './net';
import { Corner } from './Settings';
import { useSounds } from './sound';
import { Table } from './Table';
import { useView, type HomeView } from './view';
import { Home } from './Home';
import { Lobby, TableSheet } from './Lobby';
import { downWords, Line, useLine } from './LineCard';
import { Results } from './Sheet';

/** The time to the server and back, small in the corner, if you asked for it (Settings) and there is a line. */
function Ping() {
  const { ping } = usePrefs();
  const rtt = useRtt();
  if (!ping || rtt === null) return null;
  return (
    <span className="ping">
      {Math.round(rtt)} ms
    </span>
  );
}

/** The home page as it is put away under the decks page (your own deck style, a page of its own, kept here, so it needs no server): its form. */
const FORM: HomeView = { k: 'home', side: 'form' };

export function App() {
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
        {up.k === 'decks' && <YourBackPicker colour={BACKS[0]} />}
        <Corner />
        {card}
      </>
    );
  }
  const me = room.players.find((p) => p.id === room.me);
  // Without a seat: watching, whatever the table is doing: by choice, until they ask for one; or having asked, until there is one (the table is full, or a round is on). With one, but come in the middle of a round: watching until the next.
  const nextRound = 'Spectating - You can join next round';
  const free = freeSeats(room.seats);
  /** How many are before you in the queue for a seat (the list is in the order they will be seated). */
  const ahead = room.players.filter((p) => p.queued && p.connected).findIndex((p) => p.id === room.me);
  const spectating = !me
    ? null
    : hasSeat(me) && !plays(me)
      ? 'You are Spectating'
      : hasSeat(me)
      ? room.phase === 'playing' && !room.game?.players.some((p) => p.seat === me.seat)
        ? nextRound
        : null
      : !me.queued
        ? 'You are Spectating'
        : ahead < free
          ? 'Spectating - Sitting next round'
          : ahead === free
            ? 'Spectating - the table is full. You get the first seat that frees up'
            : 'Spectating - the table is full. You are in the queue for a seat';
  return (
    <>
      <Corner room={room} />
      {room.game && room.phase !== 'lobby' && <Table room={room} sheet={<Results room={room} />} seats={(close) => <TableSheet room={room} onClose={close} />} />}
      <BotSight room={room} />
      {room.phase === 'lobby' && <Lobby room={room} />}
      <Chat room={room} lost={line.shut && line.says && line.says !== 'back' ? { words: `${downWords(line.says, true)}…`, show: () => line.setShut(false) } : undefined} />
      <Sure room={room} />
      {reach.others && <Ping />}
      {card || (
        spectating && (
          <p className="banner low">
            {spectating}
            {/* A seat is had only by asking for it; and whoever asked can think again. */}
            {me && !hasSeat(me) && (
              <button type="button" onClick={() => sit(!me.queued)}>
                {me.queued ? 'Just watch' : free > 0 ? 'Take a seat' : 'Join the queue'}
              </button>
            )}
          </p>
        )
      )}
    </>
  );
}
