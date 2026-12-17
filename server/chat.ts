// The social side of one table: text chat, the host's two switches, who is in
// voice, and the relay for WebRTC signalling. Like the room it does no IO, and
// none of it is part of the game: nothing here ever goes into a snapshot.
import { CHAT_HISTORY, CHAT_RATE_COUNT, CHAT_RATE_MS, VOICE_GATHER_MS, type ChatEvent, type ChatLine, type IceServer, type Named, type Scored, type SocialClientMsg, type SocialServerMsg } from '../shared/chat';
import { scoredMost } from '../shared/engine';
import { MAX_PLAYERS, MAX_WATCHERS, taking } from '../shared/protocol';
import type { RoundLine, RoundResult, Up } from '../shared/types';
import { guard } from './guard';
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
  /** The first line of the chat they are shown: the one said next when they first came to the table (`Social.joined`). Nothing said before it is theirs to read. */
  chatFrom?: number;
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
export function roundOver(round: number, result: Pick<RoundResult, 'end' | 'scores'>): Extract<ChatEvent, { k: 'over' }> {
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

/** What of a table's chat is kept over a restart of the server (server/room.ts, `Kept`): the host's switches, where its ids are up to, and who it said is in voice (`told`). Not what was said (`kept`), nor who is in voice: that goes with a connection. */
export type KeptSocial = Pick<Social, 'text' | 'voice' | 'watchText' | 'watchVoice'> & { lines: ChatLine[]; nextId: number; told: number[] };

export class Social {
  /** The host's switches. To merge into a generic table-settings object, keep these four booleans there instead. */
  text = true;
  voice = true;
  /** And whether those watching (no seat) may take part in each. */
  watchText = true;
  watchVoice = true;

  private lines: ChatLine[] = [];
  private nextId = 1;
  /** When each player's recent messages were sent, for the rate limit. Keyed by player, so a reconnect does not reset it. */
  private recent = windowed<Member>(CHAT_RATE_COUNT, CHAT_RATE_MS);
  /** And when the chat last said each joined or left voice (`voiced`), held to the same rate: in and out again and again is not a flood of lines and chimes. */
  private recentVoiced = windowed<Member>(CHAT_RATE_COUNT, CHAT_RATE_MS);
  /** How many bytes of signals each player may still send. Keyed by player, so a reconnect does not reset it. */
  private signalBudget = new WeakMap<Member, Bucket>();
  /** Who is in voice, and whether their microphone is muted. Belongs to a connection: a new socket starts outside. */
  private inVoice = new Map<Member, boolean>();
  /**
   * Who (by id) the chat has last said is in voice (`voiced`). Someone whose connection went (`away`, a new socket in
   * `joined`, the server restarted) is out of voice but stays here, so their window joining again as it reconnects
   * says nothing: a flaky connection does not fill the chat. Put out by the host's switches, they are taken off
   * without a word.
   */
  private told = new Set<number>();
  /**
   * Those the chat is about to say joined voice (`true`) or left it (`false`), in the order they came, gathered from the
   * first for VOICE_GATHER_MS (`voicedTimer`) and then said in a line each way (`sayVoiced`), to the table as it is by then
   * (`members`, as last given to `voiced`: the room's list, which is a new one only once someone is taken off it, and that
   * is said). In and out again before it is said is nothing to say.
   */
  private voicedSoon = new Map<Member, boolean>();
  private voicedTimer: ReturnType<typeof setTimeout> | null = null;
  private members: readonly Member[] = [];

  kept(): KeptSocial {
    // (Not one about to be said to have joined: should the server go down first, their window joining again says it.)
    const told = [...this.told].filter((id) => ![...this.voicedSoon].some(([m, on]) => on && m.id === id));
    // What is said is never written down (public/privacy.html): back after a restart, the table has no chat behind it.
    // Its ids go on from where they were, so that nobody's `chatFrom` is ahead of them.
    return { text: this.text, voice: this.voice, watchText: this.watchText, watchVoice: this.watchVoice, lines: [], nextId: this.nextId, told };
  }

  restore({ told, ...kept }: KeptSocial): void {
    Object.assign(this, kept);
    this.told = new Set(told);
  }

  /** The table is being forgotten: nothing more is said to it. */
  close(): void {
    if (this.voicedTimer) clearTimeout(this.voicedTimer);
    this.voicedTimer = null;
    this.voicedSoon.clear();
  }

  /** `member` has a new connection (first time or a reconnect): it gets the history since they first came (`chatFrom`) and the switches, once. */
  joined(member: Member, members: readonly Member[]): void {
    const wasIn = this.inVoice.delete(member);
    const from = (member.chatFrom ??= this.nextId);
    member.conn?.send({ t: 'chat', lines: this.lines.filter((l) => l.id >= from), history: true });
    if (wasIn) this.announce(members);
    else member.conn?.send(this.state());
  }

  /** `member`'s connection is gone, for now: out of voice, without a word in the chat (`told`). */
  away(member: Member, members: readonly Member[]): void {
    if (this.inVoice.delete(member)) this.announce(members);
  }

  /** `member` left the table. */
  left(member: Member, members: readonly Member[]): void {
    this.voiced(member, members, false);
    if (this.inVoice.delete(member)) this.announce(members);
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
        this.voiced(member, members, msg.on); // (on again is a mute or unmute: nothing to say)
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
    if (!this.text || (!this.watchText && !taking(member))) return; // switched off (or off for those watching): refused, and the history stays as it is
    if (!this.recent.take(member)) return;
    this.post(members, { k: 'said', by: { who: member.id, name: member.name }, text });
  }

  /**
   * The table's own notice (a snipe, a round dealt or over, the table started over, someone in or out of voice), for
   * everyone to read where the chat is. While text chat is switched off there is nowhere to read it: it is neither sent
   * nor kept.
   */
  tell(members: readonly Member[], event: Exclude<ChatEvent, { k: 'said' }>): void {
    if (this.text) this.post(members, event);
  }

  private post(members: readonly Member[], event: ChatEvent): void {
    const line: ChatLine = { ...event, id: this.nextId++, at: Date.now() };
    this.lines.push(line);
    if (this.lines.length > CHAT_HISTORY) this.lines.shift();
    for (const m of members) m.conn?.send({ t: 'chat', lines: [line], history: false });
  }

  /** The chat says `member` joined voice (`on`) or left it, once each way (`told`), and not over the rate limit: soon, with any others close by (`voicedSoon`). */
  private voiced(member: Member, members: readonly Member[], on: boolean): void {
    this.members = members;
    if (this.told.has(member.id) === on) return;
    if (on) this.told.add(member.id);
    else this.told.delete(member.id);
    if (!this.recentVoiced.take(member) || !this.text) return; // (text chat off: there is no line to say it in)
    if (this.voicedSoon.get(member) === !on) this.voicedSoon.delete(member);
    else this.voicedSoon.set(member, on);
    if (this.voicedTimer) return;
    this.voicedTimer = setTimeout(() => guard('saying who joined voice', () => this.sayVoiced()), VOICE_GATHER_MS);
    this.voicedTimer.unref?.();
  }

  /** The lines for those gathered in `voicedSoon`: who joined, then who left. */
  private sayVoiced(): void {
    this.voicedTimer = null;
    const soon = [...this.voicedSoon];
    this.voicedSoon.clear();
    for (const on of [true, false]) {
      const by = soon.flatMap(([m, o]): Named[] => (o === on ? [{ who: m.id, name: m.name }] : []));
      if (by.length) this.tell(this.members, { k: 'voice', by, on });
    }
  }

  /** Whether the host's switches let `member` into voice. */
  private mayVoice(member: Member): boolean {
    return this.voice && (this.watchVoice || taking(member));
  }

  /** Put out of voice (or kept out of it) by the host's switches, and told so: a client that only saw the list without it would take that for a reconnect and ask again. */
  private putOut(member: Member): void {
    this.inVoice.delete(member);
    this.told.delete(member.id);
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
