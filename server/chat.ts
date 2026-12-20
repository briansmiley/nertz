// The social side of one table: text chat, the host's two switches, who is in
// voice, and the relay for WebRTC signalling. Like the room it does no IO, and
// none of it is part of the game: nothing here ever goes into a snapshot.
import { CHAT_RATE_COUNT, CHAT_RATE_MS, type ChatLine, type IceServer, type Scored, type SocialClientMsg, type SocialServerMsg } from '../shared/chat';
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

/** What of it is kept over a restart of the server (server/room.ts, `Kept`): the host's switches. Not what is said, which is passed on and kept nowhere (public/privacy.html), nor who is in voice: that goes with a connection. */
export type KeptSocial = Pick<Social, 'text' | 'voice' | 'watchText' | 'watchVoice'>;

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
  /** Who is in voice, and whether their microphone is muted. Belongs to a connection: a new socket starts outside. */
  private inVoice = new Map<Member, boolean>();

  kept(): KeptSocial {
    return { text: this.text, voice: this.voice, watchText: this.watchText, watchVoice: this.watchVoice };
  }

  restore(kept: KeptSocial): void {
    Object.assign(this, kept);
  }

  /** `member` has a new connection (first time or a reconnect): it is told the switches and who is in voice, once. */
  joined(member: Member, members: readonly Member[]): void {
    if (this.inVoice.delete(member)) this.announce(members);
    else member.conn?.send(this.state());
  }

  /** `member` left the table, or their connection is gone for now: out of voice. */
  away(member: Member, members: readonly Member[]): void {
    if (this.inVoice.delete(member)) this.announce(members);
  }

  /** `member` has given up their seat to watch: out of voice, if those watching are kept out of it. */
  unseated(member: Member, members: readonly Member[]): void {
    if (!this.inVoice.has(member) || this.mayVoice(member)) return;
    this.putOut(member);
    this.announce(members);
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
        for (const m of [...this.inVoice.keys()]) if (!this.mayVoice(m)) this.putOut(m);
        this.announce(members);
        return true;
      }
      case 'voice': {
        if (msg.on && !this.mayVoice(member)) return this.putOut(member);
        if (msg.on) this.inVoice.set(member, msg.muted);
        else if (!this.inVoice.delete(member)) return;
        return this.announce(members);
      }
      case 'signal': {
        // Only between two players of this table who have both joined voice.
        const to = members.find((m) => m.id === msg.to);
        if (!this.voice || !to || to === member || !this.inVoice.has(member) || !this.inVoice.has(to)) return;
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
    for (const m of members) m.conn?.send({ t: 'chat', line });
  }

  /** Whether the host's switches let `member` into voice. */
  private mayVoice(member: Member): boolean {
    return this.voice && (this.watchVoice || taking(member));
  }

  /** Put out of voice (or kept out of it) by the host's switches, and told so: a client that only saw the list without it would take that for a reconnect and ask again. */
  private putOut(member: Member): void {
    this.inVoice.delete(member);
    member.conn?.send({ t: 'outOfVoice' });
  }

  private state(): SocialServerMsg {
    return { t: 'social', text: this.text, voice: this.voice, watchText: this.watchText, watchVoice: this.watchVoice, inVoice: [...this.inVoice].map(([m, muted]) => ({ id: m.id, muted })), ...(ICE ? { ice: ICE } : {}) };
  }

  private announce(members: readonly Member[]): void {
    const msg = this.state();
    for (const m of members) m.conn?.send(msg);
  }
}
