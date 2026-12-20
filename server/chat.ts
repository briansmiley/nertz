// The social side of one table: text chat, the host's four switches, who is in
// voice, and the relay for WebRTC signalling. Like the room it does no IO, and
// none of it is part of the game: nothing here ever goes into a snapshot.
import { CHAT_RATE_COUNT, CHAT_RATE_MS, HOLD_MS, RESTART_HOLD_MS, type ChatLine, type IceServer, type Scored, type SocialClientMsg, type SocialServerMsg, type SocialSettings, type VoiceMember } from '../shared/chat';
import { scoredMost } from '../shared/engine';
import { MAX_PLAYERS, MAX_WATCHERS, taking } from '../shared/protocol';
import type { RoundLine, RoundResult, Up } from '../shared/types';
import { bucket, windowed, type Bucket } from './limit';
import type { Conn } from './room';

/** As much of someone in the room as chat needs. One without a connection (away, or a bot) is simply never sent anything; one who takes no seat (`taking`) is watching. */
export interface Member {
  id: number;
  seat: number | null;
  /** Up from their cards for good: they hold their seat only for those, and are watching (or gone). */
  out?: Exclude<Up, 'now'>;
  name: string;
  conn: Conn | null;
}

/**
 * The servers voice connections are set up through, if this server was told of any (the environment's `ICE_SERVERS`:
 * a JSON list like `[{"urls":"turn:host:3478","username":"u","credential":"p"}]`). They are passed on to every
 * client, which uses them besides its own; without a TURN server among them, two players who are both behind strict
 * networks (many phone networks) cannot hear each other.
 */
function iceFromEnv(): IceServer[] | undefined {
  try {
    const v: unknown = JSON.parse((typeof process === 'undefined' ? null : process.env.ICE_SERVERS) ?? 'null'); // (no environment: a window playing offline, client/local.ts)
    return Array.isArray(v) && v.length ? (v as IceServer[]) : undefined;
  } catch {
    return undefined;
  }
}
const ICE = iceFromEnv();

/** The notice that round `round` is over, from its score sheet and with its numbers: whoever got Nertz, or scored most, named whatever became of them since. */
export function roundOver(round: number, result: Pick<RoundResult, 'end' | 'scores'>): Extract<ChatLine, { k: 'over' }> {
  const scored = (l: RoundLine): Scored => ({ who: l.id, name: l.name, points: l.delta });
  const { end } = result;
  // (Only among those with a line: a hand nobody touched is not scored, whatever lies on its nertz pile.)
  const out = end.by === 'nertz' ? end.out.flatMap((seat) => result.scores.filter((l) => l.seat === seat).map(scored)) : end.by;
  return { k: 'over', round, end: out, best: scoredMost(result.scores).map(scored) };
}

/**
 * What one sender may relay in signals: a whole table joining voice at once, and no more. To each of the other
 * (MAX_PLAYERS + MAX_WATCHERS - 1 = 29) an offer or answer of about 3.5 KB and up to 16 candidates of about
 * 0.4 KB each, so some 10 KB a pair and 12 KB with room for their escaping: 29 * 12 KB = 348 KB of burst. It is
 * refilled over 5 seconds, about 70 KB/s, which is what carries an ICE restart's new offer and candidates later on;
 * that is a fourteenth of the 1 MB/s or so one connection could send before (60 messages a second of 16 KB), and the
 * burst is well below the 1 MB a receiver may fall behind by (MAX_BUFFERED_BYTES in index.ts). A signal is charged
 * as it is relayed, escaped as JSON, since that is what lands in the receiver's buffer.
 */
export const SIGNAL_BURST_BYTES = (MAX_PLAYERS + MAX_WATCHERS - 1) * 12_000;
/** How long an empty budget takes to fill, in seconds. */
const SIGNAL_REFILL_S = 5;

/** What of it is kept over a restart of the server (server/room.ts, `Kept`): the host's switches, and the places in voice. Not what is said, which is passed on and kept nowhere (public/privacy.html). */
export interface KeptSocial extends SocialSettings {
  /** Only as the server stops, if there are any, with when each runs out if it was held already (`Place`). The server before this one leaves them out and reads the rest, so `KEPT` stands: it takes every name here for a field of its `Social`, so none may be one of those. */
  places?: (VoiceMember & { until?: number })[];
}

/** Someone's place in voice: a window of theirs is in it, or it is held for the next one, until `until` and no longer, whatever comes and goes meanwhile without taking it up. */
interface Place {
  muted: boolean;
  held: { until: number; timer: ReturnType<typeof setTimeout> } | null;
}

export class Social {
  /** The host's switches. To merge into a generic table-settings object, keep these four booleans there instead. */
  text = true;
  voice = true;
  /** And whether those watching (no seat) may take part in each. */
  watchText = true;
  watchVoice = true;

  /** When each player's recent messages were sent, for the rate limit. Keyed by player, so a reconnect does not reset it. */
  private recent = windowed<Member>(CHAT_RATE_COUNT, CHAT_RATE_MS);
  /** How many bytes of signals each player may still send. Keyed by player, so a reconnect does not reset it. */
  private signalBudget = new WeakMap<Member, Bucket>();
  /**
   * Everyone's place in voice: theirs from when their window says so until it says otherwise, they leave the table, the
   * switches put them out, or it has been held for as long as it is. It is the player's, not the window's: whoever
   * comes back as someone else has none. Changed in `place`, `hold` and `leave` alone.
   */
  private places = new Map<Member, Place>();
  /** Whoever the switches put out, or is somebody else now (`replaced`), until they join again: told so at each new connection, for the line may have been down, or dying, as it was said. */
  private out = new WeakSet<Member>();
  /** The number of the last line passed on, which only a page on an older build reads (shared/chat.ts, `lines`). From the clock, so that it rises over a restart too: such a page still has the lines from before it, and takes a number it knows for one of those. */
  private passed = Date.now();

  /** `stopping`: with the places in voice, for the next server to hold. Kept in case of a crash they would be as much as half a minute old, and open a microphone since muted. */
  kept(stopping = false): KeptSocial {
    const places = !stopping ? [] : [...this.places].map(([m, { muted, held }]) => ({ id: m.id, muted, ...(held && { until: held.until }) }));
    return { ...this.switches(), ...(places.length ? { places } : {}) };
  }

  /** As it was kept, `members` back at the table and nobody connected yet: whoever was in voice has their place held for them, from now; one held already, only for as long as it was. */
  restore({ places = [], ...switches }: KeptSocial, members: () => readonly Member[]): void {
    Object.assign(this, switches);
    for (const { id, muted, until = Date.now() + RESTART_HOLD_MS } of places) {
      const member = members().find((m) => m.id === id);
      if (!member || until <= Date.now()) continue;
      this.place(member, muted);
      this.hold(member, until, members);
    }
  }

  /** The table is being forgotten: no place is held any longer. */
  close(): void {
    for (const m of [...this.places.keys()]) this.leave(m);
  }

  /** `member` has a new connection (first time or a reconnect): it is told the switches and who is in voice, before its first snapshot. A place of theirs is held until it says it is in it. */
  joined(member: Member, members: () => readonly Member[]): void {
    if (this.out.has(member)) member.conn?.send({ t: 'outOfVoice' });
    if (this.talks(member)) this.dropped(member, members); // (a second socket as them: the first was in voice)
    else member.conn?.send(this.state());
  }

  /** `member`'s connection is gone for now: their place in voice is held for the next one. */
  dropped(member: Member, members: () => readonly Member[]): void {
    if (!this.talks(member)) return; // (none, or held already: it runs out when it was to)
    this.hold(member, Date.now() + HOLD_MS, members);
    this.announce(members());
  }

  /** `member` left the table: out of voice. */
  away(member: Member, members: readonly Member[]): void {
    if (this.leave(member)) this.announce(members);
  }

  /** A window of `member`'s is in voice, muted or not. */
  private place(member: Member, muted: boolean): void {
    clearTimeout(this.places.get(member)?.held?.timer);
    this.places.set(member, { muted, held: null });
    this.out.delete(member);
  }

  /** The place `member` is in is held for them until `until`; then they are out, and `members` are told. */
  private hold(member: Member, until: number, members: () => readonly Member[]): void {
    this.places.get(member)!.held = { until, timer: setTimeout(() => this.away(member, members()), until - Date.now()) };
  }

  /** `member`'s place in voice is gone: whether there was one. */
  private leave(member: Member): boolean {
    clearTimeout(this.places.get(member)?.held?.timer);
    return this.places.delete(member);
  }

  /** `member` has given up their seat to watch: out of voice, if those watching are kept out of it. */
  unseated(member: Member, members: readonly Member[]): void {
    if (this.putOut(member)) this.announce(members);
  }

  /** Returns true only when one of the switches kept with the table moved. */
  handle(member: Member, members: readonly Member[], isHost: boolean, msg: SocialClientMsg): true | void {
    switch (msg.t) {
      case 'chat':
        return this.say(member, members, msg.text);
      case 'social': {
        if (!isHost) return;
        let changed = false;
        for (const key of ['text', 'voice', 'watchText', 'watchVoice'] as const) {
          const to = msg[key];
          if (to === undefined || this[key] === to) continue;
          this[key] = to;
          changed = true;
        }
        if (!changed) return;
        // Voice switched off puts everyone out at once, and off for those watching puts them out; nobody is put back in when it returns.
        for (const m of members) this.putOut(m);
        this.announce(members);
        return true;
      }
      case 'voice': {
        if (msg.on && !this.mayVoice(member)) return this.refuse(member);
        if (msg.on) this.place(member, msg.muted);
        else if (!this.leave(member)) return;
        return this.announce(members);
      }
      case 'signal': {
        // Only between two players of this table whose windows are both in voice.
        const to = members.find((m) => m.id === msg.to);
        if (!this.voice || !to || to === member || !this.talks(member) || !this.talks(to)) return;
        if (!this.spendSignal(member, msg.data)) return;
        to.conn?.send({ t: 'signal', from: member.id, data: msg.data });
      }
    }
  }

  /** Whether `member` may relay `data` now; if so, it is taken from their budget. */
  private spendSignal(member: Member, data: string): boolean {
    const budget = this.signalBudget.get(member) ?? bucket(SIGNAL_BURST_BYTES, SIGNAL_BURST_BYTES / SIGNAL_REFILL_S);
    this.signalBudget.set(member, budget);
    return budget.take(new TextEncoder().encode(JSON.stringify(data)).length); // as relayed: a control character is sent as six bytes
  }

  private say(member: Member, members: readonly Member[], text: string): void {
    if (!this.text || (!this.watchText && !taking(member))) return; // switched off (or off for those watching): refused
    if (!this.recent.take(member)) return;
    this.pass(members, { k: 'said', by: { who: member.id, name: member.name }, text });
  }

  /** The table's own notice, of how a round went, for everyone to read where the chat is. While text chat is switched off there is nowhere to read it, and it is not sent. */
  tell(members: readonly Member[], over: Extract<ChatLine, { k: 'over' }>): void {
    if (this.text) this.pass(members, over);
  }

  private pass(members: readonly Member[], line: ChatLine): void {
    const id = ++this.passed;
    for (const m of members) m.conn?.send({ t: 'chat', line, lines: [{ ...line, id }], history: false });
  }

  /** Whether a window of `member`'s is in voice now: not for a place only held. */
  private talks(member: Member): boolean {
    return this.places.get(member)?.held === null;
  }

  /** Whether the host's switches let `member` into voice. */
  private mayVoice(member: Member): boolean {
    return this.voice && (this.watchVoice || taking(member));
  }

  /** Somebody else is there as `member` now, maybe in a window that takes itself to be in voice still, its place run out: it is told, whether they had one or not. */
  replaced(member: Member, members: readonly Member[]): void {
    const had = this.leave(member);
    this.refuse(member);
    if (had) this.announce(members);
  }

  /** `member` is out of voice if the host's switches keep them out: whether they had a place. One without a connection may be in voice still for all their window knows, though their place has run out. */
  private putOut(member: Member): boolean {
    if (this.mayVoice(member)) return false;
    const had = this.leave(member);
    if (had || !member.conn) this.refuse(member);
    return had;
  }

  /** Tells `member` that they are out of voice, not by their own word: a page that only saw the list without it would carry on. */
  private refuse(member: Member): void {
    this.out.add(member);
    member.conn?.send({ t: 'outOfVoice' });
  }

  private switches(): SocialSettings {
    return { text: this.text, voice: this.voice, watchText: this.watchText, watchVoice: this.watchVoice };
  }

  private state(): SocialServerMsg {
    const those = (held: boolean): VoiceMember[] => [...this.places].flatMap(([m, p]) => ((p.held !== null) === held ? [{ id: m.id, muted: p.muted }] : []));
    return { t: 'social', ...this.switches(), inVoice: those(false), held: those(true), ...(ICE ? { ice: ICE } : {}) };
  }

  private announce(members: readonly Member[]): void {
    const msg = this.state();
    for (const m of members) m.conn?.send(msg);
  }
}
