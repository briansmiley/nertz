// The one-shots (sound.ts) still to sound, waiting on the page's clock. Every
// picture on the table runs on the page's clock (performance.now), and its
// sound must keep to it; but the audio has a clock of its own, which the
// browser stops whenever it stops the audio (a phone, while you are in another
// app) as the page's goes on. A shot put on the audio clock seconds ahead (the
// wash's whisper for each card, the deal's flicks) would then sound late by
// however long the page was away, out of step with the cards it is the sound
// of. So a shot waits here and is handed to the audio clock only just before
// its moment; one whose moment is gone is never heard.
//
// The audio clock can also get ahead of the page's (`Lead`): then what it is
// given is heard late however near its moment it was handed over.

/** A shot is handed to the audio clock this long before its moment (ms): a timer that fires a little late is still in time. */
export const AHEAD_MS = 200;
/** A shot that could only be handed over this long after its moment (ms) is not heard at all: what it was the sound of has been and gone. */
export const LATE_MS = 100;

export type Stop = () => void;
/** Puts a shot on the audio clock to sound `delay` seconds from now; returns how to cut it short. */
export type Start = (delay: number) => Stop;

interface Shot {
  /** Its moment, ms on the page's clock. */
  due: number;
  start: Start;
  /** Once handed over: how to cut it short. */
  cut: Stop | null;
}

export class Pending {
  /** Earliest first. */
  private shots: Shot[] = [];

  /**
   * A shot whose moment is `due` (ms on the page's clock; it is `now`). One that near is handed over at once. Returns
   * how to stop it: still waiting, it is never heard; handed over, it is cut short.
   */
  add(now: number, due: number, start: Start): Stop {
    if (due - now <= AHEAD_MS) return start(Math.max(0, due - now) / 1000);
    const shot: Shot = { due, start, cut: null };
    let i = this.shots.length;
    while (i > 0 && this.shots[i - 1]!.due > due) i--;
    this.shots.splice(i, 0, shot);
    return () => {
      if (shot.cut) return shot.cut();
      const k = this.shots.indexOf(shot);
      if (k >= 0) this.shots.splice(k, 1);
    };
  }

  /** At `now`: hands over every shot whose moment is near, and drops every one whose moment is gone. */
  run(now: number): void {
    while (this.shots.length && this.shots[0]!.due - now <= AHEAD_MS) {
      const shot = this.shots.shift()!;
      if (now - shot.due > LATE_MS) continue;
      shot.cut = shot.start(Math.max(0, shot.due - now) / 1000);
    }
  }

  /** When to `run` next (ms on the page's clock): when the earliest shot is to be handed over. Null: nothing waits. */
  get next(): number | null {
    const first = this.shots[0];
    return first ? first.due - AHEAD_MS : null;
  }
}

/** An audio clock that has gained this much on the page's (ms) is not to be given a shot. (Less may be only how coarsely it is read: it goes on a buffer at a time, and a phone's buffer can be a tenth of a second.) */
export const GAINED_MS = 200;
/** How long after the audio starts its clock is left alone (ms): it runs ahead as the speakers' buffer is first filled. */
const SETTLE_MS = 1000;
/** How much two clocks that keep the same time may still part by, each ms: no two crystals agree. */
const DRIFT = 0.001;

/**
 * How far an audio clock has got ahead of the page's. While the audio runs its clock keeps the page's time, and while
 * the browser has it stopped it stands still: so against the page's clock it can only fall back. One that has gained on
 * it has counted off sound the speakers have not played yet: a phone that could not get the sound out in time (the page
 * busy laying out a pile of cards) plays that stretch silent and keeps what it was given for after, and from then on
 * everything on that clock is heard late by as much, for as long as the audio context lives.
 */
export class Lead {
  /** The least the audio clock has been ahead of the page's (ms), let up by `DRIFT`. */
  private least = Infinity;
  /** When it was last looked at (ms on the page's clock). */
  private seen: number;

  /** `since`: when the audio started (ms on the page's clock). */
  constructor(private readonly since: number) {
    this.seen = since;
  }

  /** With the page's clock at `page` and the audio's at `audio` (ms both): how much the audio clock has gained since it was least ahead (ms). */
  at(page: number, audio: number): number {
    if (page - this.since < SETTLE_MS) return 0;
    const ahead = audio - page;
    this.least = Math.min(ahead, this.least + (page - this.seen) * DRIFT);
    this.seen = page;
    return ahead - this.least;
  }
}
