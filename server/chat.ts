// The social side of one table: text chat, the host's four switches, who is in
// voice, and the relay for WebRTC signalling. Like the room it does no IO, and
// none of it is part of the game: nothing here ever goes into a snapshot.
import { CHAT_RATE_COUNT, CHAT_RATE_MS, HOLD_MS, type ChatLine, type IceServer, type Scored, type SocialClientMsg, type SocialServerMsg, type SocialSettings, type VoiceMember } from '../shared/chat';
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

/** What of it is kept over a restart of the server (server/room.ts, `Kept`): the host's switches, and who is in voice (only if anyone is; a table kept before that was has nobody). Not what is said, which is passed on and kept nowhere (public/privacy.html). */
export interface KeptSocial extends SocialSettings {
  inVoice?: Pick<VoiceMember, 'id' | 'muted'>[];
}

/** Someone's place in voice. With no connection of theirs in it, it is kept for them until `held` runs out (`HOLD_MS`). */
interface Place {
  muted: boolean;
  held: ReturnType<typeof setTimeout> | null;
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
  /** Who is in voice: everyone whose window has said so, until it says otherwise, they leave the table, the switches put them out, or their connection is gone for longer than `HOLD_MS`. */
  private inVoice = new Map<Member, Place>();
  /** The number of the last line passed on, which only a page on an older build reads (shared/chat.ts, `lines`). */
  private passed = 0;

  kept(): KeptSocial {
    const inVoice = [...this.inVoice].map(([m, { muted }]) => ({ id: m.id, muted }));
    return { ...this.switches(), ...(inVoice.length ? { inVoice } : {}) };
  }

  /** As it was kept, `members` back at the table and nobody connected yet: their places in voice are held for them, as after any drop. */
  restore({ inVoice = [], ...switches }: KeptSocial, members: () => readonly Member[]): void {
    Object.assign(this, switches);
    for (const { id, muted } of inVoice) {
      const member = members().find((m) => m.id === id);
      if (member) this.place(member, muted, members);
    }
  }

  /** The table is being forgotten: no place is held any longer. */
  close(): void {
    for (const m of [...this.inVoice.keys()]) this.leave(m);
  }

  /** `member` has a new connection (first time or a reconnect): it is told the switches and who is in voice, once. It takes their place in voice by saying so. */
  joined(member: Member, members: () => readonly Member[]): void {
    const place = this.inVoice.get(member);
    if (place && !place.held) this.dropped(member, members); // (a second socket as them: the first was in voice)
    else member.conn?.send(this.state());
  }

  /** `member`'s connection is gone for now: their place in voice is held for the next one. */
  dropped(member: Member, members: () => readonly Member[]): void {
    const place = this.inVoice.get(member);
    if (!place) return;
    this.place(member, place.muted, members);
    this.announce(members());
  }

  /** `member` left the table: out of voice. */
  away(member: Member, members: readonly Member[]): void {
    if (this.leave(member)) this.announce(members);
  }

  /** The one place where anyone is put in voice, or their place kept: for a connection that says so, or, with `held` (who is to be told once it is given up), for one that is gone. */
  private place(member: Member, muted: boolean, held?: () => readonly Member[]): void {
    clearTimeout(this.inVoice.get(member)?.held ?? undefined);
    this.inVoice.set(member, { muted, held: held ? setTimeout(() => this.away(member, held()), HOLD_MS) : null });
  }

  /** And the one place where anyone is taken out of it: whether they were in it. */
  private leave(member: Member): boolean {
    clearTimeout(this.inVoice.get(member)?.held ?? undefined);
    return this.inVoice.delete(member);
  }

  /** `member` has given up their seat to watch: out of voice, if those watching are kept out of it. */
  unseated(member: Member, members: readonly Member[]): void {
    if (!this.inVoice.has(member) || this.mayVoice(member)) return;
    this.putOut(member);
    this.announce(members);
  }

  handle(member: Member, members: readonly Member[], isHost: boolean, msg: SocialClientMsg): void {
    switch (msg.t) {
      case 'chat':
        return this.say(member, members, msg.text);
      case 'social': {
        if (!isHost) return;
        this.text = msg.text ?? this.text;
        this.voice = msg.voice ?? this.voice;
        this.watchText = msg.watchText ?? this.watchText;
        this.watchVoice = msg.watchVoice ?? this.watchVoice;
        // Voice switched off puts everyone out at once, and off for those watching puts them out; nobody is put back in when it returns.
        for (const m of [...this.inVoice.keys()]) if (!this.mayVoice(m)) this.putOut(m);
        return this.announce(members);
      }
      case 'voice': {
        if (msg.on && !this.mayVoice(member)) return this.putOut(member);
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
    return this.inVoice.get(member)?.held === null;
  }

  /** Whether the host's switches let `member` into voice. */
  private mayVoice(member: Member): boolean {
    return this.voice && (this.watchVoice || taking(member));
  }

  /** Put out of voice (or kept out of it) by the host's switches, and told so: a client that only saw the list without it would take that for a reconnect and ask again. */
  private putOut(member: Member): void {
    this.leave(member);
    member.conn?.send({ t: 'outOfVoice' });
  }

  private switches(): SocialSettings {
    return { text: this.text, voice: this.voice, watchText: this.watchText, watchVoice: this.watchVoice };
  }

  private state(): SocialServerMsg {
    const inVoice = [...this.inVoice].map(([m, { muted, held }]): VoiceMember => ({ id: m.id, muted, ...(held !== null && { away: true }) }));
    return { t: 'social', ...this.switches(), inVoice, ...(ICE ? { ice: ICE } : {}) };
  }

  private announce(members: readonly Member[]): void {
    const msg = this.state();
    for (const m of members) m.conn?.send(msg);
  }
}
