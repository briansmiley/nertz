// The table of a window that plays offline: the server's own room (server/room.ts) and its bots, run here, behind a
// line (client/line.ts) like the one to the game server. Nothing of the game is written again for it: what is sent is
// read and goes where the server sends it (server/seat.ts, with the one table there is here for all the tables), and
// what the room answers comes back as text. So the store (client/net.ts) plays an offline table as it
// plays any other. The table is this line's alone, and gone with it: nobody else can come to it, and nothing of it is
// kept but its rounds. Its one person is whoever was last signed in here (client/who.ts), by their name, and is whoever
// that is from the moment it changes, in whichever window: the round goes to the record of whoever holds the hand as it
// ends, or to the server as a guest's, once they are back (client/record.ts), unless the settings say not to (`Prefs.saveStats`, as each round ends).
import { Room, type Conn, type RoomOptions, type SignedAs } from '../server/room';
import { guard } from '../server/guard';
import { seatAt, type Tables } from '../server/seat';
import { CLOSE_OVER, HEAR_MS, randomRoomCode, type ServerMsg } from '../shared/protocol';
import type { Dial } from './line';
import { getPrefs } from './prefs';
import { keep } from './record';
import { onRemembered, remembered } from './who';

/** Who sits at it, signed in as: nobody's page is known offline, nor needed. */
const signedAs = (): SignedAs | null => {
  const you = remembered();
  return you && { ...you, handle: '', private: true };
};

/** A line to a table of this window's own: the one it opens. */
export const local: Dial = (heard) => {
  // (A browser's queueMicrotask is not to be called as the room's own.)
  const options: RoomOptions = {
    schedule: (flush) => queueMicrotask(flush),
    testing: () => import.meta.env.DEV,
    hearMs: HEAR_MS, // (a bot's call is heard here as any call is)
    record: (round) => {
      const yours = round.hands.find((h) => !h.bot); // (none: a round you did not play, which is not kept)
      if (yours && getPrefs().saveStats) void keep(round, yours.account);
    },
  };
  /** The one table there is here, once it is opened. */
  let table: Room | null = null;
  /** Until the window closes the line, or the room does. */
  let up = true;
  let open = false;
  /** Everything said to the window is said later, in the order it was said: never from inside its own `send`. */
  const later = (fn: () => void): void => queueMicrotask(() => up && fn());
  const send = (msg: ServerMsg): void => {
    const text = JSON.stringify(msg);
    later(() => heard.message(text));
  };
  const over = (reason: string): void => later(() => (down(), heard.close(CLOSE_OVER, reason)));
  const conn: Conn = { send, close: over, signed: signedAs };
  const tables: Tables = {
    find: (code) => (table?.code === code ? table : undefined),
    open: () => new Room(randomRoomCode(), options),
    taken: (room) => {
      if (room === table) return;
      table = room;
      // Just opened: nobody to talk to at it. (It has nobody but you: you seat the bots, as at any table.)
      room.handle(conn, { t: 'social', text: false, voice: false });
    },
    // Nobody else can come back to it: gone from it, it is gone.
    released: (room) => {
      room.close();
      if (table === room) table = null;
    },
  };
  const seat = seatAt(conn, tables);
  let holder = remembered();
  const stop = onRemembered(() => {
    if (holder !== (holder = remembered())) seat.resigned();
  });
  const down = (): void => {
    up = false;
    stop();
    seat.detach();
    table?.close();
    table = null;
  };

  later(() => ((open = true), heard.open()));
  return {
    get open() {
      return up && open;
    },
    send: (text) =>
      guard('a message', () => {
        if (up && open) seat.hear(text);
      }),
    close: down,
  };
};
