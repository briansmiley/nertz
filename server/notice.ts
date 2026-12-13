// How a hand notices its moves, measured the way a bot is modelled (server/bot.ts): for every move it could make
// (`candidates`), how long the move was there before it was made, or before it went away unmade; and its tempo. Kept
// with a person's rounds (server/rounds.ts) for tuning the bots against people (scripts/notice.ts), and shown nowhere.
import { isLive, landed, landsAt, mustClear } from '../shared/engine';
import type { GameState, PlayerState } from '../shared/types';
import { candidates, MOVE_KINDS, type MoveKind } from './bot';

/**
 * A move left unmade this long (ms) is counted missed, whether it was made in the end or went away. A guess at where
 * "had not got to it yet" ends and "did not see it" begins; every time is kept as measured (`Notice`), so another cut
 * can be taken of the rounds already played.
 */
export const MISS_MS = 2000;

/**
 * How long a move it could make was there (ms), and how many other actions of its own it took meanwhile (`busy`): a
 * move that lay while it was busy with others was not necessarily missed.
 */
export type Waited = [ms: number, busy: number];

/**
 * One hand's round, every time in ms. Of each kind of move, each one it could make: until it took the card up to make
 * it (`made`), until its own draw buried the card (`drew`: passed up, however briefly it lay), until it played the card
 * by another kind of move (`elsewhere`: seen, and put somewhere else), or until it went away otherwise (`gone`: someone
 * else's card, a play of its own that covered where it would go, the round's end). `gaps` are the times between its
 * actions (a card played, a draw); `idle` those of them before a draw made with no move to make.
 */
export interface Notice {
  moves: Record<MoveKind, Record<Outcome, Waited[]>>;
  gaps: number[];
  idle: number[];
}

const OUTCOMES = ['made', 'drew', 'elsewhere', 'gone'] as const;
type Outcome = (typeof OUTCOMES)[number];

/** How many times, and the middle and the slow end of them (the 50th and 90th of a hundred); null with none. */
export interface Spread {
  n: number;
  p50: number | null;
  p90: number | null;
}

/**
 * A `Notice` in a few numbers. Of each kind of move: how many there were to make (`seen`), how quickly the ones made
 * were (`made`); those that lay over MISS_MS (made late, or gone), with how long they lay, apart by whether it did
 * nothing else meanwhile (`missed`) or was busy with other moves (`busy`); and those drawn past (`drew`) and played
 * somewhere else (`elsewhere`).
 */
export interface Summary {
  moves: Record<MoveKind, { seen: number; made: Spread; missed: Spread; busy: Spread; drew: Spread; elsewhere: Spread }>;
  gap: Spread;
  idle: Spread;
}

const fresh = (): Notice => ({ moves: Object.fromEntries(MOVE_KINDS.map((k) => [k, { made: [], drew: [], elsewhere: [], gone: [] }])) as unknown as Notice['moves'], gaps: [], idle: [] });

/** Several hands' rounds as one. */
export function pooled(all: readonly Notice[]): Notice {
  const sum = fresh();
  for (const n of all) {
    for (const k of MOVE_KINDS) for (const how of OUTCOMES) sum.moves[k][how].push(...n.moves[k][how]);
    sum.gaps.push(...n.gaps);
    sum.idle.push(...n.idle);
  }
  return sum;
}

function spread(ms: readonly number[]): Spread {
  const sorted = ms.toSorted((a, b) => a - b);
  const at = (share: number): number | null => sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? null;
  return { n: sorted.length, p50: at(0.5), p90: at(0.9) };
}

export function summary(n: Notice): Summary {
  const ms = (all: readonly Waited[]) => all.map(([t]) => t);
  const moves = MOVE_KINDS.map((k) => {
    const { made, drew, elsewhere, gone } = n.moves[k];
    const late = [...made, ...gone].filter(([t]) => t > MISS_MS);
    return [
      k,
      {
        seen: made.length + drew.length + elsewhere.length + gone.length,
        made: spread(ms(made)),
        missed: spread(ms(late.filter(([, busy]) => busy === 0))),
        busy: spread(ms(late.filter(([, busy]) => busy > 0))),
        drew: spread(ms(drew)),
        elsewhere: spread(ms(elsewhere)),
      },
    ];
  });
  return { moves: Object.fromEntries(moves) as Summary['moves'], gap: spread(n.gaps), idle: spread(n.idle) };
}

/** What is being watched of one hand. */
interface Watch {
  /** The moves it could make at the last look, each since when. One move is a kind and a card: it is the same move while that card has somewhere of that kind to go, whatever changes about where. */
  open: Map<string, { kind: MoveKind; card: string; work: boolean; since: number; busy: number }>;
  /** The card in its hand, and since when. */
  held: { card: string; at: number } | null;
  /** When it last acted. */
  acted: number | null;
  /** Since when it has had a finished pile to carry to the tray, while it has: it may make no other move till then (the engine's `mustClear`). */
  clearing: number | null;
  notice: Notice;
}

/** Where `id` lies in `p`'s hand: the work pile it is in, 'hand' for any other pile of theirs, 'middle' for none (a card only ever leaves a hand for the middle). */
function lies(p: PlayerState, id: string): number | 'hand' | 'middle' {
  const has = (pile: readonly { id: string }[]): boolean => pile.some((c) => c.id === id);
  const work = p.work.findIndex((w) => has(w.cards));
  return work >= 0 ? work : has(p.nertz) || has(p.waste) || has(p.stock) ? 'hand' : 'middle';
}

/**
 * Watches a round, the hands of the seats `watched` says (all, unless it says): `saw` each state of it as it comes,
 * with what the round's clock read (server/room.ts `playedMs`); `of` a seat is what was measured of its hand, by `now`
 * on that clock: none for a hand never seen in play. Only while the round is live: from a call, or its end, whatever
 * is still there to make has gone away. A group off the stock comes down by the clock alone, between two states: its
 * top is taken to have turned up when it did (`landsAt`), not when next seen.
 */
export function noticing(watched: (seat: number) => boolean = () => true): { saw(state: GameState, now: number): void; of(seat: number, now: number): Notice | undefined } {
  const hands = new Map<number, Watch>();
  /** The last state of play seen, and when play was seen to be over. */
  let last: GameState | null = null;
  let over: number | null = null;

  const look = (state: GameState, now: number): void => {
    const was = last;
    last = state;
    for (const seat of new Set([...hands.keys(), ...state.players.map((p) => p.seat).filter(watched)])) {
      const p = state.players.find((q) => q.seat === seat);
      const before = was?.players.find((q) => q.seat === seat);
      // (Nothing of its own has changed, nor the middle: nor then what it could do.)
      if (was && p === before && state.slots === was.slots) continue;
      const hand: Watch = hands.get(seat) ?? { open: new Map(), held: null, acted: null, clearing: null, notice: fresh() };
      hands.set(seat, hand);
      // What it did, going by where its cards lie: drew (a group off the stock, or the waste turned over), or played a
      // card. Not the whole table's stocks turned over for it (`resolveStuck`), nor a draw called off by a card taken up.
      const own = p && before && state.reshuffles === was!.reshuffles;
      const drew = !!own && (p.stock.length < before.stock.length || (before.stock.length === 0 && p.stock.length > 0 && p.waste.length === 0));
      const played = !!own && (p.nertz.length !== before.nertz.length || p.work.some((w, i) => w.cards.length !== before.work[i]!.cards.length) || (p.stock.length === before.stock.length && p.waste.length !== before.waste.length));
      if (drew || played) {
        if (hand.acted !== null) {
          hand.notice.gaps.push(now - hand.acted);
          if (drew && hand.open.size === 0) hand.notice.idle.push(now - hand.acted);
        }
        hand.acted = now;
      }
      const holding = p?.holding ?? null;
      // With a finished pile to carry to the tray it may make no other move, so the moves it has wait, their clocks
      // standing still, till it has carried it: none of that time is time it took to see them.
      if (p && mustClear(state, seat)) {
        hand.clearing ??= now;
        if (holding !== (hand.held?.card ?? null)) hand.held = holding === null ? null : { card: holding, at: now };
        continue;
      }
      if (hand.clearing !== null) {
        for (const o of hand.open.values()) o.since += now - hand.clearing;
        hand.clearing = null;
      }
      const moves = new Map((p ? candidates(state, seat) : []).map((m) => [`${m.kind}:${m.card.id}`, m]));
      for (const [id, o] of hand.open) {
        if (moves.has(id)) continue;
        hand.open.delete(id);
        const at = p ? lies(p, o.card) : 'hand';
        // Made: the card is where the move would put it, on a work pile it was not on or out in the middle. A card
        // that went out to the middle instead of onto a work pile was not missed on the way there.
        const made = o.work ? typeof at === 'number' && at !== (before && lies(before, o.card)) : at === 'middle';
        // Played by another kind of move: out to the middle instead of onto a work pile, or the other way about.
        const elsewhere = !made && (o.work ? at === 'middle' : typeof at === 'number' && at !== (before && lies(before, o.card)));
        // (Made when the card was taken up, if it was: carrying it over is not part of noticing, and a bot's flight is its own.)
        const taken = (made || elsewhere) && hand.held?.card === o.card ? hand.held.at : now;
        hand.notice.moves[o.kind][made ? 'made' : elsewhere ? 'elsewhere' : drew ? 'drew' : 'gone'].push([Math.max(0, taken - o.since), o.busy]);
      }
      // Each move still there waited through this action of its own; one new with it did not.
      if (drew || played) for (const o of hand.open.values()) o.busy++;
      for (const [id, m] of moves) if (!hand.open.has(id)) hand.open.set(id, { kind: m.kind, card: m.card.id, work: !!m.to, since: now, busy: 0 });
      if (holding !== (hand.held?.card ?? null)) hand.held = holding === null ? null : { card: holding, at: now };
    }
  };

  return {
    saw(state, now) {
      if (state === last || over !== null) return;
      if (!isLive(state)) {
        if (last) over = now;
        return;
      }
      const down = (last?.players ?? []).flatMap((p) => (p.draw && landsAt(p.draw) <= now ? [landsAt(p.draw)] : []));
      for (const at of [...new Set(down)].sort((a, b) => a - b)) look(landed(last!, at), at);
      look(state, now);
    },
    of(seat, now) {
      const hand = hands.get(seat);
      if (!hand) return undefined;
      const left = fresh();
      for (const o of hand.open.values()) left.moves[o.kind].gone.push([(over ?? now) - o.since, o.busy]);
      return pooled([hand.notice, left]);
    },
  };
}
