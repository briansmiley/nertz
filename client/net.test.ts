import { describe, expect, it } from 'vitest';
import { FakeConn, roomWith, send as told, startRound } from '../server/testkit';
import { applyIntent, deal as dealRound, finishDeal, inGrace, isHidden, landsAt, startCountdown } from '../shared/engine';
import { STOCK_CARD_MS } from '../shared/protocol';
import { checkInvariants, card as c, felt, inPlay, lcg, move, onto, pile, roomOf, table, toPlay, upWork, wire, withPile, work } from '../shared/testkit';
import type { Card, Draw, GameState, Intent, RoomView, Sent } from '../shared/types';
import { asSent, dealOut, dealtBy, freshDealing, freshLink, freshSync, glideMs, hearsCall, hello, onSend, onSnapshot, predict, roundNow, type Sync } from './net';

/** How long a group that is down takes on screen to glide onto the waste (net.ts `glideMs`). */
const GLIDE = glideMs();

/** A tiny authoritative server for one player's messages. */
function server(game: GameState, you: number) {
  let rev = 0;
  let ack = -1;
  return {
    get game() {
      return game;
    },
    snapshot: () => ({ rev, ack, room: roomOf(game, you) }),
    /** Processes one intent from `seat`; from `you` it also advances ack. */
    apply(seat: number, intent: Sent, seq?: number) {
      const r = applyIntent(game, seat, intent);
      game = r.state; // as server/room.ts does
      if (seq !== undefined) ack = seq;
      rev++;
      return r.ok;
    },
  };
}

/** A deal in which both seats hold an ace on top of work pile 0 (found by trying seeds). */
function dealWithAces(): GameState {
  for (let seed = 1; seed < 20000; seed++) {
    const g = inPlay([0, 1], lcg(seed));
    if (g.players.every((p) => (p.work[0]!.cards[0] as Card).rank === 1)) return g;
  }
  throw new Error('no suitable deal');
}

/** `room` with seat `seat`'s draw as given. */
const withDraw = (room: RoomView, seat: number, draw: Draw | null): RoomView => ({ ...room, game: { ...room.game!, players: room.game!.players.map((p) => (p.seat === seat ? { ...p, draw } : p)) } });

const send = (sync: Sync, intent: Intent): Sync => onSend(sync, intent);

describe('prediction', () => {
  it('predicts nothing while the cards are being dealt, while the table waits and through the count, and plays on from the snapshot that opens the round', () => {
    const dealt = dealRound([0, 1], lcg(1));
    const s = server(dealt, 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    expect(predict(sync)).toBe(sync.server);
    expect(sync.server!.game!.players.flatMap((p) => [...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.stock]).every(isHidden)).toBe(true);
    // What `net.send` asks before sending anything: every intent is refused on the dealing view, so nothing goes out.
    const intents: Intent[] = [{ k: 'draw' }, { k: 'stuck', on: true }, { k: 'hold', cardId: dealt.players[0]!.nertz.at(-1)!.id }, { k: 'nertz' }];
    for (const intent of intents) expect(applyIntent(sync.server!.game!, 0, intent).ok).toBe(false);
    // Even an intent that did go out (a hostile or stale client) is refused by both sides: prediction stays the snapshot.
    sync = send(sync, { k: 'draw' });
    expect(predict(sync)).toBe(sync.server);
    expect(s.apply(0, { k: 'draw' }, sync.seq)).toBe(false);
    sync = onSnapshot(sync, s.snapshot());
    expect(sync.pending).toHaveLength(0);

    // Ready and "1, 2, 3": the work tops are showing, the nertz top is not, and still nothing is predicted or accepted.
    for (const waiting of [finishDeal(dealt), startCountdown(finishDeal(dealt))]) {
      const w = server(waiting, 0);
      sync = onSnapshot({ ...sync, rev: -1 }, w.snapshot());
      const me = sync.server!.game!.players[0]!;
      expect(me.nertz.every(isHidden)).toBe(true);
      expect(me.work.map((pile) => isHidden(pile.cards.at(-1)!))).toEqual([false, false, false, false]);
      const tries: Intent[] = [...intents, { k: 'hold', cardId: me.work[0]!.cards.at(-1)!.id }, { k: 'move', cardId: me.work[0]!.cards.at(-1)!.id, count: 1, to: { k: 'felt', x: 0, y: 0 } }];
      for (const intent of tries) {
        expect(applyIntent(sync.server!.game!, 0, intent).ok).toBe(false);
        sync = send(sync, intent);
        expect(predict(sync)).toBe(sync.server);
        expect(w.apply(0, intent, sync.seq)).toBe(false);
      }
      sync = onSnapshot(sync, w.snapshot());
      expect(sync.pending).toHaveLength(0);
    }

    const open = server(toPlay(dealt), 0);
    sync = onSnapshot({ ...sync, rev: -1 }, open.snapshot());
    expect(isHidden(sync.server!.game!.players[0]!.nertz.at(-1)!)).toBe(false);
    sync = send(sync, { k: 'draw' });
    expect(predict(sync)!.game!.players[0]!.waste).toHaveLength(3);
  });

  it('clear-first is predicted too: after my King nothing else of mine applies until the pile is in the tray; a King that lost its race holds nothing up', () => {
    // Seat 0's spades up to the Queen are a centre pile; its King of spades is the top of work pile 0.
    const g = withPile(inPlay([0, 1], lcg(4)), 0, 0, 'S', 12);
    const cards = g.players[0]!.nertz.concat(g.players[0]!.work.flatMap((w) => w.cards), g.players[0]!.stock) as Card[];
    const king = cards.find((c) => c.suit === 'S')!;
    const rest = cards.filter((c) => c !== king);
    const rigged: GameState = {
      ...g,
      players: g.players.map((p) => (p.seat === 0 ? { ...p, nertz: rest.slice(0, 3), work: upWork([[king], [], [], []]), stock: rest.slice(3), waste: [] } : p)),
    };
    expect(checkInvariants(rigged)).toBeNull();
    const ace = rigged.slots[0]!.cards[0].id;
    const kingMove = move(king.id, onto(ace));
    const s = server(rigged, 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    sync = send(sync, kingMove);
    const blocked = predict(sync)!.game!;
    expect(blocked.slots[0]!.cards).toHaveLength(13);
    // What `net.send` asks: everything but the clear is refused on the predicted table, before the server has said a word.
    const nertzTop = blocked.players[0]!.nertz.at(-1)!.id;
    for (const intent of [{ k: 'draw' }, { k: 'stuck', on: true }, { k: 'hold', cardId: nertzTop }] as Sent[]) expect(applyIntent(blocked, 0, intent).ok).toBe(false);
    expect(applyIntent(blocked, 0, { k: 'clear', ace }).ok).toBe(true);
    // King and clear in flight together; a flip sent between them (a stale client) is dropped by both sides.
    sync = send(send(sync, { k: 'draw' }), { k: 'clear', ace });
    expect(predict(sync)!.game!.slots[0]).toBeNull();
    expect(predict(sync)!.game!.tray.map((pile) => pile.length)).toEqual([13]);
    expect(predict(sync)!.game!.players[0]!.waste).toHaveLength(0);
    expect(sync.pending.map((p) => s.apply(0, p.intent, p.seq))).toEqual([true, false, true]);
    sync = onSnapshot(sync, s.snapshot());
    expect(predict(sync)).toBe(sync.server);
    sync = send(sync, { k: 'draw' });
    expect(predict(sync)!.game!.players[0]!.waste).toHaveLength(3);

    // The other way round: the server refuses my King (the pile is no longer there for it). I am not held up by a pile I never finished.
    const lost = server({ ...rigged, slots: rigged.slots.map(() => null) }, 0);
    sync = onSnapshot(freshSync, s2snap(rigged));
    sync = send(send(sync, kingMove), { k: 'draw' });
    expect(predict(sync)!.game!.players[0]!.waste).toHaveLength(0); // predicted: blocked behind my King
    expect(sync.pending.map((p) => lost.apply(0, p.intent, p.seq))).toEqual([false, true]);
    sync = onSnapshot(sync, lost.snapshot());
    expect(predict(sync)!.game!.players[0]!.waste).toHaveLength(3); // the truth: the King went home, the flip counted
    function s2snap(game: GameState) {
      return { rev: 0, ack: -1, room: roomOf(game, 0) };
    }
  });

  it('renders the snapshot untouched when nothing is pending', () => {
    const s = server(inPlay([0, 1], lcg(1)), 0);
    const sync = onSnapshot(freshSync, s.snapshot());
    expect(predict(sync)).toBe(sync.server);
  });

  it('predicts a draw: the whole group on the waste at once, face-down and in flight; the faces come in the server\'s one answer, and its top card plays when its time is up', () => {
    const s = server(inPlay([0, 1], lcg(2)), 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    const mine = () => predict(sync)!.game!.players[0]!;
    sync = send(sync, { k: 'draw' });
    expect([mine().waste.length, mine().draw?.n]).toEqual([3, 3]);
    expect(mine().waste.every(isHidden)).toBe(true);
    expect(applyIntent(predict(sync)!.game!, 0, { k: 'draw' }).ok).toBe(false); // in flight: nothing more to send
    s.apply(0, { k: 'draw' }, 1);
    sync = onSnapshot(sync, s.snapshot());
    expect(sync.pending).toHaveLength(0);
    expect([mine().waste.length, mine().draw?.n]).toEqual([3, 3]); // one snapshot, and the group is all there
    expect(mine().waste.some(isHidden)).toBe(false);
    expect(checkInvariants(predict(sync)!.game!)).toBeNull();
    const top = mine().waste.at(-1)!.id;
    const down = landsAt(mine().draw!);
    expect(down).toBe(mine().draw!.at + 3 * STOCK_CARD_MS);
    expect(applyIntent(predict(sync)!.game!, 0, { k: 'hold', cardId: top }, down - 1).ok).toBe(false);
    expect(applyIntent(predict(sync)!.game!, 0, { k: 'hold', cardId: top }, down).ok).toBe(true);
    // What is sent is replayed by the round's clock as it read when it was sent.
    expect(predict(onSend(sync, { k: 'hold', cardId: top }, down - 1))!.game!.players[0]!.holding).toBeNull();
    expect(predict(onSend(sync, { k: 'hold', cardId: top }, down))!.game!.players[0]).toMatchObject({ holding: top });
  });

  it('a group in flight is dealt out by the round\'s clock: a card off the stock every step, the rest on the stock yet, and the group down at its time', () => {
    const start = inPlay([0, 1], lcg(2));
    const AT = 1000;
    const r = applyIntent(start, 0, { k: 'draw' }, AT);
    if (!r.ok) throw new Error(r.reason);
    const p = r.state.players[0]!;
    const ids = (cards: readonly { id: string }[]) => cards.map((c) => c.id);
    const group = ids(p.waste.slice(-3)); // in the order dealt
    expect(p.draw).toEqual({ n: 3, at: AT });
    expect(dealtBy(start.players[0]!, AT, AT)).toBe(start.players[0]); // no draw: the hand as it is
    for (const k of [1, 2, 3]) {
      const seen = dealtBy(p, AT + (k - 1) * STOCK_CARD_MS, AT);
      expect(seen.draw).toEqual({ n: k, at: AT + (k - 1) * STOCK_CARD_MS }); // a draw of as many as are off, just now: in flight, whatever is asked of it
      expect(ids(seen.waste)).toEqual(group.slice(0, k));
      expect(ids(seen.stock)).toEqual([...ids(p.stock), ...group.slice(k).reverse()]); // the next to come off is on top
      expect([...seen.waste, ...seen.stock.slice(p.stock.length)].every(isHidden)).toBe(true);
    }
    expect(dealtBy(p, AT + STOCK_CARD_MS - 1, AT).draw!.n).toBe(1);
    expect(dealtBy(p, AT - 50, AT).draw!.n).toBe(1); // (the first card is off when the draw is seen)
    // The group is held whole a step, then down: the hand as it is, faces up, gliding onto the waste (the card under it
    // can still be taken), and once it is there, with no draw.
    expect(dealtBy(p, landsAt(p.draw!) - 1, AT).waste.every(isHidden)).toBe(true);
    expect(dealtBy(p, landsAt(p.draw!), AT)).toBe(p);
    expect(dealtBy(p, landsAt(p.draw!) + GLIDE - 1, AT)).toBe(p);
    expect(dealtBy(p, landsAt(p.draw!) + GLIDE, AT)).toEqual({ ...p, draw: null });
    // A window that has it late finds the cards due by then already off, and one long after, the group down.
    expect(dealtBy(p, AT + STOCK_CARD_MS + 5, AT).draw!.n).toBe(2);
    expect(dealtBy(p, AT + 60_000, AT).draw).toBeNull();
    // The cards leave from when the draw was first seen here; the group lands by the draw's own time (your own draw's is the server's, once it answers).
    const answered = { ...p, draw: { n: 3, at: AT + 80 } };
    expect(dealtBy(answered, AT + STOCK_CARD_MS, AT).draw!.n).toBe(2);
    expect(dealtBy(answered, AT + 3 * STOCK_CARD_MS, AT).waste.every(isHidden)).toBe(true);
    expect(dealtBy(answered, AT + 80 + 3 * STOCK_CARD_MS, AT)).toBe(answered);
    // Seen a little late, its cards still leave a step apart from then, and it is down a step after the last of them.
    expect(dealtBy(p, landsAt(p.draw!), AT + 100).waste.every(isHidden)).toBe(true);
    expect(dealtBy(p, AT + 100 + 3 * STOCK_CARD_MS, AT + 100)).toBe(p);
    // Your own draw before the server has answered: its faces are not here, so it does not turn up, however late.
    const mine = applyIntent(roomOf(start, 0).game!, 0, { k: 'draw' }, AT);
    if (!mine.ok) throw new Error(mine.reason);
    expect(mine.state.players[0]!.waste.every(isHidden)).toBe(true);
    expect(dealtBy(mine.state.players[0]!, AT + 60_000, AT).draw).toEqual({ n: 3, at: AT + 60_000 });
  });

  it('deals out a group in flight at this window\'s own pace, from when it first had the draw, whenever the snapshots come', () => {
    const start = inPlay([0, 1], lcg(2));
    const AT = 1000;
    const r = applyIntent(start, 1, { k: 'draw' }, AT); // seat 1 draws: the group comes to this window in one snapshot
    if (!r.ok) throw new Error(r.reason);
    // (This window's clock and the round's read alike, until a quicker snapshot puts the round's forward.)
    const snap = (rev: number, game: GameState, ms: number) => ({ rev, ack: -1, room: { ...roomOf(game, 0), clock: { ms, running: true } } });
    const theirs = (out: ReturnType<typeof dealOut>) => out.room!.game!.players[1]!;
    // On screen before the draw: nothing is due.
    let sync = onSnapshot(freshSync, snap(0, start, AT - 500), AT - 500);
    let out = dealOut(freshDealing, sync, AT - 500);
    expect([out.wait, out.dealing.looking, out.dealing.flights.size]).toEqual([null, true, 0]);
    // Their draw reaches this window 100 ms late: its first card leaves now, and the next a step on.
    const seen = AT + 100;
    sync = onSnapshot(sync, snap(1, r.state, seen), seen);
    out = dealOut(out.dealing, sync, seen);
    expect([theirs(out).draw, out.wait, out.dealing.flights.get(1)]).toEqual([{ n: 1, at: seen }, STOCK_CARD_MS, { card: r.state.players[1]!.waste.at(-1)!.id, at: seen }]);
    // Dealt on when its timer is up: a card a step, then held whole a step, then down.
    out = dealOut(out.dealing, sync, seen + STOCK_CARD_MS);
    expect([theirs(out).draw, out.wait]).toEqual([{ n: 2, at: seen + STOCK_CARD_MS }, STOCK_CARD_MS]);
    out = dealOut(out.dealing, sync, seen + 2 * STOCK_CARD_MS);
    expect([theirs(out).draw, out.wait]).toEqual([{ n: 3, at: seen + 2 * STOCK_CARD_MS }, STOCK_CARD_MS]);
    const held = out.dealing;
    // Another snapshot of the same draw does not start it over; one that came 60 ms quicker puts its cards forward with the clock.
    const quicker = onSnapshot(sync, snap(2, r.state, seen + 2 * STOCK_CARD_MS + 60), seen + 2 * STOCK_CARD_MS);
    expect(dealOut(held, quicker, seen + 2 * STOCK_CARD_MS).dealing.flights.get(1)!.at).toBe(seen + 60);
    out = dealOut(held, onSnapshot(sync, snap(2, r.state, seen + 2 * STOCK_CARD_MS), seen + 2 * STOCK_CARD_MS), seen + 2 * STOCK_CARD_MS + 1);
    expect(out.dealing.flights.get(1)!.at).toBe(seen);
    out = dealOut(held, sync, seen + 3 * STOCK_CARD_MS);
    expect([theirs(out).draw, out.wait]).toEqual([{ n: 3, at: AT }, GLIDE]); // down here, though the snapshot has it in flight yet, and gliding onto the waste
    out = dealOut(out.dealing, sync, seen + 3 * STOCK_CARD_MS + GLIDE);
    expect([theirs(out).draw, out.wait]).toEqual([null, null]);
    // A window that was not looking when the draw was made (it has just sat back down) goes by the draw's own time,
    // and finds the cards due by then already off.
    const back = dealOut({ ...held, looking: false, flights: new Map() }, onSnapshot(freshSync, snap(0, r.state, AT + 400), AT + 400), AT + 400);
    expect([back.dealing.flights.get(1)!.at, theirs(back).draw!.n]).toEqual([AT, 3]);
  });

  it('holds a group in flight where it lies once the round is not live, and starts afresh at no table', () => {
    const start = inPlay([0, 1], lcg(2));
    const r = applyIntent(start, 1, { k: 'draw' }, 1000);
    if (!r.ok) throw new Error(r.reason);
    const snap = (rev: number, game: GameState, ms: number) => ({ rev, ack: -1, room: { ...roomOf(game, 0), clock: { ms, running: true } } });
    let sync = onSnapshot(freshSync, snap(0, r.state, 1000), 1000);
    let out = dealOut(freshDealing, onSnapshot(freshSync, snap(0, start, 1000), 1000), 1000);
    out = dealOut(out.dealing, sync, 1000);
    expect(out.room!.game!.players[1]!.draw!.n).toBe(1);
    // Nertz is called: the group stays as it lies however long the window looks (until the round is over, and it is back on the stock).
    const called: GameState = { ...r.state, status: { at: 'grace', calledBy: 0, unheard: [1], clock: 1000 } };
    sync = onSnapshot(sync, snap(1, called, 1000 + 2 * STOCK_CARD_MS), 1000 + 2 * STOCK_CARD_MS);
    out = dealOut(out.dealing, sync, 60_000);
    expect([out.room!.game!.players[1]!.draw!.n, out.wait, out.dealing.at]).toEqual([1, null, 1000]);
    // No table: nothing in flight and nothing remembered, but that the window was looking.
    out = dealOut(out.dealing, freshSync, 60_000);
    expect([out.room, out.wait, out.dealing]).toEqual([null, null, { flights: new Map(), led: null, pace: 1, looking: true, at: null, queued: null }]);
  });

  it('a queued draw waits for its group to lie on the waste here, its faces and its glide and all, and goes once', () => {
    const s = server(inPlay([0, 1], lcg(2)), 0);
    const AT = 1000;
    const snap = (game: GameState, rev: number, ack: number, ms: number, extra: object = {}) => ({ rev, ack, room: { ...roomOf(game, 0), clock: { ms, running: true }, ...extra } });
    const sent = onSend(onSnapshot(freshSync, snap(s.game, 0, -1, AT), AT), { k: 'draw' }, AT);
    const out = dealOut({ ...freshDealing, looking: true }, sent, AT);
    const queued = { ...out.dealing, queued: sent.server!.game!.players[0]!.stock.at(-3)!.id }; // (the group's top card)
    const due = AT + 3 * STOCK_CARD_MS + GLIDE;
    // The server has not answered: the group is not down here, however late it is.
    expect(dealOut(queued, sent, due + 500)).toMatchObject({ next: false, wait: null, dealing: { queued: queued.queued } });
    const r = applyIntent(s.game, 0, { k: 'draw' }, AT);
    if (!r.ok) throw new Error(r.reason);
    const answered = onSnapshot(sent, snap(r.state, 1, 1, AT), AT);
    expect(dealOut(queued, answered, due - 1)).toMatchObject({ next: false, wait: 1, dealing: { queued: queued.queued } });
    const goes = dealOut(queued, answered, due);
    expect(goes).toMatchObject({ next: true, dealing: { queued: null } });
    expect(applyIntent(goes.room!.game!, 0, { k: 'draw' }).ok).toBe(true);
    expect(dealOut(goes.dealing, answered, due + 1).next).toBe(false);
    // Down at the server: it glides here all the same, and then the hand is the snapshot's own, not one made anew each time.
    const down = onSnapshot(answered, snap(r.state, 2, 1, due - GLIDE), due - GLIDE);
    const gliding = dealOut(queued, down, due - 1);
    expect([gliding.next, gliding.room!.game!.players[0]!.draw]).toEqual([false, { n: 3, at: AT }]);
    const lies = dealOut(gliding.dealing, down, due);
    expect([lies.next, lies.room, lies.dealing.flights.size]).toEqual([true, withDraw(down.server!, 0, null), 1]);
    // Nothing left to wait for: paused, or over.
    const paused = onSnapshot(answered, snap(r.state, 2, 1, AT, { paused: { by: 'player', id: 1 } }), AT);
    expect(dealOut(queued, paused, AT + 10).dealing.queued).toBeNull();
    const called = onSnapshot(answered, snap({ ...r.state, status: { at: 'grace', calledBy: 1, unheard: [0], clock: AT } }, 2, 1, AT), AT);
    expect(dealOut(queued, called, AT + 10).dealing.queued).toBeNull();
  });

  it('reckons the round\'s clock from the snapshot that came quickest: steadily, never backwards, and afresh when it has been stopped or the round is another', () => {
    const s = server(inPlay([0, 1], lcg(6)), 0);
    const snap = (ms: number, running = true, round = 1) => ({ ...s.snapshot(), room: { ...s.snapshot().room, round, clock: { ms, running } } });
    expect([freshSync.lead, roundNow(freshSync, 123)]).toEqual([null, 0]);
    let sync = onSnapshot(freshSync, snap(1000), 5000);
    expect(roundNow(sync, 5100)).toBe(1100);
    sync = onSnapshot(sync, snap(1200), 5250); // 50 ms slower on the way: the clock is not put back
    expect(roundNow(sync, 5250)).toBe(1250);
    sync = onSnapshot(sync, snap(1400), 5380); // 20 ms quicker: nearer the server's
    expect(roundNow(sync, 5380)).toBe(1400);
    sync = onSnapshot(sync, snap(1500, false), 6000); // paused: it reads what the server said
    expect([sync.lead, roundNow(sync, 9000)]).toEqual([null, 1500]);
    sync = onSnapshot(sync, snap(1500), 20_000);
    expect(roundNow(sync, 20_010)).toBe(1510);
    sync = onSnapshot(sync, snap(0, true, 2), 30_000); // the next round's clock
    expect(roundNow(sync, 30_040)).toBe(40);
    // An intent is sent with what the clock read.
    expect(onSend(sync, { k: 'draw' }, 77).pending.at(-1)).toMatchObject({ at: 77 });
  });

  it('reckons the round\'s clock at the pace its snapshot says (testing): slower at a slower one, still while frozen, and afresh at each change', () => {
    const s = server(inPlay([0, 1], lcg(6)), 0);
    const snap = (ms: number, pace?: number) => ({ ...s.snapshot(), room: { ...s.snapshot().room, clock: { ms, running: true, ...(pace !== undefined && { pace }) } } });
    let sync = onSnapshot(freshSync, snap(1000, 0.5), 5000);
    expect(roundNow(sync, 5200)).toBe(1100); // 200 ms here, 100 on the round's clock
    sync = onSnapshot(sync, snap(1100, 0.5), 5250); // 50 ms slower on the way: the clock is not put back
    expect(roundNow(sync, 5300)).toBe(1150);
    sync = onSnapshot(sync, snap(1200, 0), 5500); // frozen: it reads what the server said, however long the window looks
    expect([roundNow(sync, 5500), roundNow(sync, 65_000)]).toEqual([1200, 1200]);
    sync = onSnapshot(sync, snap(1200, 3), 70_000);
    expect(roundNow(sync, 70_100)).toBe(1500);
    sync = onSnapshot(sync, snap(1500), 70_200); // full speed again
    expect(roundNow(sync, 70_300)).toBe(1600);
  });

  it('deals a group in flight out at the clock\'s pace: at half speed a card a step takes twice as long here, and none leaves while the table is frozen', () => {
    const start = inPlay([0, 1], lcg(2));
    const AT = 1000;
    const r = applyIntent(start, 1, { k: 'draw' }, AT);
    if (!r.ok) throw new Error(r.reason);
    const snap = (rev: number, game: GameState, ms: number, pace: number) => ({ rev, ack: -1, room: { ...roomOf(game, 0), clock: { ms, running: true, pace } } });
    const off = (out: ReturnType<typeof dealOut>) => out.room!.game!.players[1]!.draw?.n;
    // On screen before the draw, at half speed; their draw comes 1000 ms later here, 500 on the round's clock.
    let sync = onSnapshot(freshSync, snap(0, start, AT - 500, 0.5), 4000);
    let out = dealOut(freshDealing, sync, 4000);
    sync = onSnapshot(sync, snap(1, r.state, AT, 0.5), 5000);
    out = dealOut(out.dealing, sync, 5000);
    expect([off(out), out.wait]).toEqual([1, 2 * STOCK_CARD_MS]);
    out = dealOut(out.dealing, sync, 5000 + STOCK_CARD_MS); // half a step of the round's clock: still its first card
    expect(off(out)).toBe(1);
    out = dealOut(out.dealing, sync, 5000 + 2 * STOCK_CARD_MS);
    expect([off(out), out.wait]).toEqual([2, 2 * STOCK_CARD_MS]);
    // Frozen: the group stays as it lies, however long the window looks, and nothing is due.
    sync = onSnapshot(sync, snap(2, r.state, AT + STOCK_CARD_MS, 0), 5000 + 2 * STOCK_CARD_MS);
    out = dealOut(out.dealing, sync, 5000 + 2 * STOCK_CARD_MS);
    expect([off(out), out.wait]).toEqual([2, null]);
    out = dealOut(out.dealing, sync, 600_000);
    expect([off(out), out.wait]).toEqual([2, null]);
  });

  it('turns up a buried work card at once for a move between your own piles, and only once confirmed for a move to the middle', () => {
    const start = table([{ work: [{ down: 'C9', up: 'H6' }, 'S7', { down: 'D4', up: 'SA' }, []] }, {}]);
    const s = server(start, 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    const pile = (i: number) => predict(sync)!.game!.players[0]!.work[i]!;
    // Onto your own pile: nobody can refuse it, and the C9 (sent ahead) shows at once.
    sync = send(sync, move('0:H6', work(1)));
    expect(pile(0).cards).toEqual([c('C9')]);
    // To the middle: it could lose a race, so the D4 lies face-up but unknown until the server says it landed...
    sync = send(sync, move('0:SA', felt(0, 0)));
    expect(pile(2)).toEqual({ cards: [{ id: '0:D4', owner: 0, hidden: true }], down: 0 });
    // ...and the snapshot that confirms it turns it up.
    s.apply(0, move('0:H6', work(1)), 1);
    s.apply(0, move('0:SA', felt(0, 0)), 2);
    sync = onSnapshot(sync, s.snapshot());
    expect(pile(2).cards).toEqual([c('D4')]);
  });

  it('turns up the next nertz card at once for a play onto your own pile, and only once confirmed for a play to the middle', () => {
    const start = table([{ nertz: 'D2 C9 H6 SA', work: ['S7', 'H10', [], []] }, {}]);
    const s = server(start, 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    const nertz = () => predict(sync)!.game!.players[0]!.nertz;
    // To the middle: the H6 (sent ahead) lies face-up but unknown until the server says the ace landed...
    sync = send(sync, move('0:SA', felt(0, 0)));
    expect(nertz().at(-1)).toEqual({ id: '0:H6', owner: 0, hidden: true });
    // ...and the snapshot that confirms it turns it up.
    s.apply(0, move('0:SA', felt(0, 0)), 1);
    sync = onSnapshot(sync, s.snapshot());
    expect(nertz().at(-1)).toEqual(c('H6'));
    // Onto your own pile: nobody can refuse it, and the C9 (sent ahead with that snapshot) shows at once.
    sync = send(sync, move('0:H6', work(0)));
    expect(nertz().at(-1)).toEqual(c('C9'));
  });

  it('keeps unacknowledged intents applied over a snapshot that does not include them yet', () => {
    const s = server(dealWithAces(), 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    const ace = s.game.players[0]!.work[0]!.cards[0]!;
    sync = send(sync, { k: 'move', cardId: ace.id, count: 1, to: { k: 'felt', x: 0, y: 0 } });
    sync = send(sync, { k: 'draw' });
    expect(sync.pending.map((p) => p.seq)).toEqual([1, 2]);

    // The opponent acts first; the snapshot reflects only that.
    s.apply(1, { k: 'draw' });
    sync = onSnapshot(sync, s.snapshot());
    expect(sync.pending).toHaveLength(2);
    let game = predict(sync)!.game!;
    expect(game.slots[0]!.cards.map((c) => c.id)).toEqual([ace.id]);
    expect(game.players[0]!.waste).toHaveLength(3);
    expect(game.players[1]!.waste).toHaveLength(3);

    // The server processes the first intent only.
    s.apply(0, sync.pending[0]!.intent, 1);
    sync = onSnapshot(sync, s.snapshot());
    expect(sync.pending.map((p) => p.seq)).toEqual([2]);
    game = predict(sync)!.game!;
    expect(game.slots.filter((pile) => pile !== null)).toHaveLength(1);
    expect(game.players[0]!.waste).toHaveLength(3);
    expect(checkInvariants(game)).toBeNull();
  });

  it('a lost race falls out of the replay: the card is simply back where the server says', () => {
    const base = dealWithAces();
    // Hand-build a race: one centre pile at its Ace, and both players hold that suit's 2 on a work pile.
    const suit = (base.players[0]!.work[0]!.cards[0] as Card).suit;
    const rig = (g: GameState): GameState => ({
      ...g,
      players: g.players.map((p) => {
        const all = [...p.nertz, ...p.stock, ...p.work.flatMap((w) => w.cards)] as Card[];
        const two = all.find((c) => c.suit === suit && c.rank === 2)!;
        const ace = all.find((c) => c.suit === suit && c.rank === 1)!;
        const rest = all.filter((c) => c !== two && c !== ace);
        return { ...p, nertz: rest.slice(0, 13), work: upWork([[ace], [two], [rest[13]!], [rest[14]!]]), stock: rest.slice(15), waste: [] };
      }),
    });
    const s = server(rig(base), 0);
    expect(checkInvariants(s.game)).toBeNull();
    const [mine, theirs] = s.game.players.map((p) => p.work[1]!.cards[0]!) as [Card, Card];
    const myAce = s.game.players[0]!.work[0]!.cards[0]!;
    s.apply(0, { k: 'move', cardId: myAce.id, count: 1, to: { k: 'felt', x: 0, y: 0 } });

    let sync = onSnapshot(freshSync, s.snapshot());
    const to = onto(myAce.id);
    sync = send(sync, { k: 'move', cardId: mine.id, count: 1, to });
    expect(predict(sync)!.game!.slots[0]!.cards.at(-1)!.id).toBe(mine.id);

    // The opponent's identical move reaches the server first.
    expect(s.apply(1, { k: 'move', cardId: theirs.id, count: 1, to })).toBe(true);
    sync = onSnapshot(sync, s.snapshot());
    // Still pending, but it no longer applies, so the replay skips it.
    expect(sync.pending).toHaveLength(1);
    let game = predict(sync)!.game!;
    expect(game.slots[0]!.cards.at(-1)!.id).toBe(theirs.id);
    expect(game.players[0]!.work[1]!.cards.map((c) => c.id)).toEqual([mine.id]);

    // The server rejects ours; ack still advances and pending empties.
    expect(s.apply(0, sync.pending[0]!.intent, 1)).toBe(false);
    sync = onSnapshot(sync, s.snapshot());
    expect(sync.pending).toHaveLength(0);
    game = predict(sync)!.game!;
    expect(game.players[0]!.work[1]!.cards.map((c) => c.id)).toEqual([mine.id]);
    expect(checkInvariants(game)).toBeNull();
  });

  it('a drag is two intents: hold is predicted at once, and release (or a move) puts the hand down again', () => {
    const s = server(dealWithAces(), 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    const ace = s.game.players[0]!.work[0]!.cards[0]!;
    const me = () => predict(sync)!.game!.players[0]!;

    sync = send(sync, { k: 'hold', cardId: ace.id });
    expect(me().holding).toBe(ace.id);
    // Somebody else's move arrives first: the hold is still pending and still shown.
    s.apply(1, { k: 'draw' });
    sync = onSnapshot(sync, s.snapshot());
    expect(me().holding).toBe(ace.id);

    // Dropped nowhere: release. Both are acknowledged and the server agrees nothing is held.
    sync = send(sync, { k: 'release' });
    expect(sync.pending.map((p) => p.intent.k)).toEqual(['hold', 'release']);
    expect(me().holding).toBeNull();
    for (const p of sync.pending) s.apply(0, p.intent, p.seq);
    sync = onSnapshot(sync, s.snapshot());
    expect(sync.pending).toHaveLength(0);
    expect(me().holding).toBeNull();

    // Picked up again and put down in the middle: the move itself clears the hold, no release is sent.
    sync = send(sync, { k: 'hold', cardId: ace.id });
    sync = send(sync, { k: 'move', cardId: ace.id, count: 1, to: { k: 'felt', x: 0, y: 0 } });
    expect(me().holding).toBeNull();
    expect(predict(sync)!.game!.slots[0]!.cards.map((c) => c.id)).toEqual([ace.id]);
    for (const p of sync.pending) expect(s.apply(0, p.intent, p.seq)).toBe(true);
    sync = onSnapshot(sync, s.snapshot());
    expect(s.game.players[0]!.holding).toBeNull();
    expect(checkInvariants(predict(sync)!.game!)).toBeNull();
  });

  it('a hold the server refuses (Nertz was called first) drops out of the prediction: the drag is cancelled', () => {
    const base = dealWithAces();
    // Seat 1 is about to go out.
    const s = server({ ...base, players: base.players.map((p) => (p.seat === 1 ? { ...p, stock: [...p.stock, ...p.nertz], nertz: [] } : p)) }, 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    const ace = s.game.players[0]!.work[0]!.cards[0]!;
    sync = send(sync, { k: 'hold', cardId: ace.id });
    expect(predict(sync)!.game!.players[0]!.holding).toBe(ace.id);

    expect(s.apply(1, { k: 'nertz' })).toBe(true); // reaches the server before our hold
    expect(s.apply(0, sync.pending[0]!.intent, sync.seq)).toBe(false);
    sync = onSnapshot(sync, s.snapshot());
    const game = predict(sync)!.game!;
    expect(game.players[0]!.holding).toBeNull();
    expect(inGrace(game)).toEqual([]);
  });

  it('a hold on its way as the call comes, and the call on its way to us: the drag goes on, and the window says it heard', () => {
    const base = dealWithAces();
    const s = server({ ...base, players: base.players.map((p) => (p.seat === 1 ? { ...p, stock: [...p.stock, ...p.nertz], nertz: [] } : p)) }, 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    const ace = s.game.players[0]!.work[0]!.cards[0]!;
    sync = send(sync, { k: 'hold', cardId: ace.id });
    expect(s.apply(1, { k: 'nertz', unheard: [0] })).toBe(true); // reaches the server before our hold, which is still on its way
    sync = onSnapshot(sync, s.snapshot());
    expect(hearsCall(sync.server)).toBe(true);
    expect(predict(sync)!.game!.players[0]!.holding).toBe(ace.id); // still in hand: the call had not reached us
    sync = send(sync, { k: 'heard' });
    const now = predict(sync)!;
    expect([hearsCall(now), inGrace(now.game!)]).toEqual([false, [0]]);
    const other = s.game.players[0]!.nertz.at(-1)!.id;
    expect(applyIntent(sync.server!.game!, 0, { k: 'hold', cardId: other }).ok).toBe(true); // a moment ago it could have been
    expect(applyIntent(now.game!, 0, { k: 'hold', cardId: other }).ok).toBe(false); // not now
    // The server sees it the same way, in the same order.
    expect(s.apply(0, sync.pending[0]!.intent, sync.pending[0]!.seq)).toBe(true);
    expect(s.apply(0, sync.pending[1]!.intent, sync.pending[1]!.seq)).toBe(true);
    sync = onSnapshot(sync, s.snapshot());
    expect(sync.pending).toEqual([]);
    expect(predict(sync)!.game).toEqual(now.game);
  });

  it('predicts through the grace window: the held card may still land, and only it', () => {
    const base = dealWithAces();
    const s = server({ ...base, players: base.players.map((p) => (p.seat === 1 ? { ...p, stock: [...p.stock, ...p.nertz], nertz: [] } : p)) }, 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    const ace = s.game.players[0]!.work[0]!.cards[0]!;
    sync = send(sync, { k: 'hold', cardId: ace.id });
    s.apply(0, sync.pending[0]!.intent, sync.seq);
    s.apply(1, { k: 'nertz' }); // we were holding a playable card: we are in grace
    sync = onSnapshot(sync, { ...s.snapshot(), room: { ...s.snapshot().room, timerMs: 4000 } });
    expect(inGrace(predict(sync)!.game!)).toEqual([0]);

    // A flip is refused locally-replayed too; the held card's move is predicted and empties grace.
    sync = send(sync, { k: 'draw' });
    expect(predict(sync)!.game!.players[0]!.waste).toHaveLength(0);
    sync = send(sync, { k: 'move', cardId: ace.id, count: 1, to: { k: 'felt', x: 0, y: 0 } });
    const game = predict(sync)!.game!;
    expect(game.slots[0]!.cards.map((c) => c.id)).toEqual([ace.id]);
    expect(inGrace(game)).toEqual([]);
    expect(game.players[0]!.holding).toBeNull();
    expect(checkInvariants(game)).toBeNull();
  });

  it('clearing a finished pile is predicted, and only for the player who placed the King', () => {
    // Seat 0's whole spade suit stands in slot 3.
    const base = withPile(inPlay([0, 1], lcg(7)), 3, 0, 'S', 13);
    const rigged: GameState = {
      ...base,
      players: base.players.map((p) => {
        if (p.seat !== 0) return p;
        const rest = [...p.nertz, ...p.work.flatMap((w) => w.cards), ...p.stock] as Card[];
        return { ...p, nertz: rest.slice(0, 13), work: upWork([[rest[13]!], [rest[14]!], [rest[15]!], [rest[16]!]]), stock: rest.slice(17) };
      }),
    };
    expect(checkInvariants(rigged)).toBeNull();

    const ace = rigged.slots[3]!.cards[0].id;
    const theirs = server(rigged, 1);
    let sync = onSnapshot(freshSync, theirs.snapshot());
    sync = send(sync, { k: 'clear', ace });
    expect(predict(sync)!.game!.tray).toHaveLength(0); // not theirs to clear: the replay skips it

    const mine = server(rigged, 0);
    sync = onSnapshot(freshSync, mine.snapshot());
    sync = send(sync, { k: 'clear', ace });
    const game = predict(sync)!.game!;
    expect(game.slots[3]).toBeNull();
    expect(game.tray.map((t) => t.at(-1)!.rank)).toEqual([13]);
    expect(checkInvariants(game)).toBeNull();
  });

  it('ignores a snapshot older than the last one seen, and accepts an equal rev with a newer ack', () => {
    const s = server(inPlay([0, 1], lcg(3)), 0);
    const old = s.snapshot();
    s.apply(1, { k: 'draw' });
    let sync = onSnapshot(freshSync, s.snapshot());
    expect(onSnapshot(sync, old)).toBe(sync);

    sync = send(sync, { k: 'draw' });
    const same = { ...s.snapshot(), ack: sync.seq };
    expect(onSnapshot(sync, same).pending).toHaveLength(0);
  });

  it('does not replay outside a round', () => {
    const s = server(inPlay([0, 1], lcg(4)), 0);
    let sync = onSnapshot(freshSync, s.snapshot());
    sync = send(sync, { k: 'draw' });
    const results = { rev: 9, ack: -1, room: { ...s.snapshot().room, phase: 'results' as const } };
    sync = onSnapshot(sync, results);
    expect(predict(sync)).toBe(sync.server);
  });

  it('says create until it knows the table code, then join', () => {
    expect(hello(null, 'Ada', 'tokentoken')).toEqual({ t: 'create', name: 'Ada', token: 'tokentoken' });
    expect(hello('ABCD', 'Ada', 'tokentoken')).toEqual({ t: 'join', room: 'ABCD', name: 'Ada', token: 'tokentoken' });
  });

  it('a fresh connection starts seq and rev again, with nothing to play on until its first snapshot; the table and its clock are the session\'s, and stay', () => {
    const s = server(inPlay([0, 1], lcg(5)), 0);
    const snap = (rev: number, ms: number) => ({ ...s.snapshot(), rev, room: { ...s.snapshot().room, clock: { ms, running: true } } });
    let sync = send(send(onSnapshot(freshSync, snap(7, 1000), 5000), { k: 'draw' }), { k: 'draw' });
    expect(sync).toMatchObject({ seq: 2, rev: 7, synced: true });
    const had = sync;
    sync = { ...sync, ...freshLink };
    expect(sync).toEqual({ rev: -1, pending: [], seq: 0, synced: false, server: had.server, lead: had.lead });
    expect(predict(sync)).toBe(had.server); // (what was sent and not answered died with the line)
    expect(roundNow(sync, 5100)).toBe(1100);
    sync = onSnapshot(sync, snap(0, 3000), 7050); // e.g. the server restarted: rev is low again. And the clock is reckoned afresh: it may have been stopped meanwhile.
    expect(sync).toMatchObject({ rev: 0, synced: true });
    expect(roundNow(sync, 7050)).toBe(3000);
    expect(send(sync, { k: 'draw' }).pending[0]!.seq).toBe(1);
  });
});

describe('a window behind the server', () => {
  const snap = (game: GameState, you: number, rev: number, ack: number, ms: number) => ({ rev, ack, room: { ...roomOf(game, you), clock: { ms, running: true } } });
  const taken = (r: ReturnType<typeof applyIntent>): GameState => {
    if (!r.ok) throw new Error(r.reason);
    return r.state;
  };

  it('plays on an Ace of its own before the server has said where its pile is: another Ace let go first does not send the card to the other pile', () => {
    for (const other of ['SA', 'HA']) {
      const s = server(table([{ work: [other] }, { work: ['HA', 'H2'] }]), 1);
      let sync = onSnapshot(freshSync, s.snapshot());
      sync = send(sync, move('1:HA', felt(0.5, 0)));
      sync = send(sync, move('1:H2', onto('1:HA')));
      expect(predict(sync)!.game!.slots[0]!.cards.map((x) => x.id)).toEqual(['1:HA', '1:H2']);
      s.apply(0, move(`0:${other}`, felt(-0.5, 0))); // there first, and has the slot
      expect(sync.pending.map((p) => s.apply(1, p.intent, p.seq))).toEqual([true, true]);
      expect(s.game.slots.slice(0, 2).map((p) => p!.cards.map((x) => x.id))).toEqual([[`0:${other}`], ['1:HA', '1:H2']]);
    }
  });

  it('can take the card under its own group for as long as it shows the group in flight, on a line slower than a draw: the server calls the draw off too', () => {
    const game = table([{ waste: 'D9', stock: 'C2 C3 C4 C5 C6 C7', work: ['S5'] }, {}]);
    // Its clock is 80 ms behind the server's (the way here), and the draw takes 80 ms more to get there.
    let sync = onSnapshot(freshSync, snap(game, 0, 0, -1, 1000), 80);
    let out = dealOut({ ...freshDealing, looking: true }, sync, 80);
    sync = onSend(sync, { k: 'draw' }, roundNow(sync, 100));
    const drawn = roundNow(sync, 100) + 160;
    const there = taken(applyIntent(game, 0, { k: 'draw' }, drawn));
    // 600 ms on and still unanswered, the group's faces are not here: it is held in flight, and the 9 can be taken.
    out = dealOut(out.dealing, sync, 100);
    out = dealOut(out.dealing, sync, 700);
    const me = out.room!.game!.players[0]!;
    expect([me.draw?.n, me.waste.slice(-3).every(isHidden)]).toEqual([3, true]);
    expect(applyIntent(out.room!.game!, 0, { k: 'hold', cardId: '0:D9' }, roundNow(sync, 700)).ok).toBe(true);
    // It gets there 600 ms after the draw did, the group down 90 ms.
    expect(applyIntent(there, 0, { k: 'hold', cardId: '0:D9' }, drawn + 600)).toMatchObject({ ok: true, state: { players: [{ holding: '0:D9', draw: null, waste: { length: 1 } }, {}] } });
  });

  it('reckons the clock afresh on a new line: a pause it missed does not turn a group up early, nor offer a draw the server would refuse', () => {
    const game = table([{ waste: 'C3', work: ['H4', 'S5'] }, {}]);
    const there = taken(applyIntent(game, 0, { k: 'draw' }, 1050));
    const before = onSnapshot(onSnapshot(freshSync, snap(game, 0, 1, 0, 1000), 1000), snap(there, 0, 2, 1, 1060), 1060);
    const screen = dealOut({ ...freshDealing, looking: true }, before, 1060);
    // The line drops; the round is paused at 1100 and goes on 2 s later; back at 1200 by its clock.
    const back = onSnapshot({ ...before, ...freshLink }, snap(there, 0, 0, 0, 1200), 3200);
    expect(roundNow(back, 3200)).toBe(1200);
    const seen = dealOut(screen.dealing, back, 3200);
    expect(seen.room!.game!.players[0]!.waste.slice(1).every(isHidden)).toBe(true);
    expect(applyIntent(seen.room!.game!, 0, { k: 'draw' }, 1200).ok).toBe(false);
    expect(seen.wait).not.toBeNull(); // and it is dealt on from where it was
  });

  it('calls Nertz as the room will have it, the others yet to hear: the round waits here too, and is not over and then going on again', () => {
    const game = table([{ nertz: [], work: ['S5'] }, { nertz: 'C3', work: ['H4'] }]);
    const drawn = taken(applyIntent(game, 1, { k: 'draw' }, 1000));
    let sync = onSnapshot(freshSync, snap(drawn, 0, 0, -1, 1000), 0);
    sync = onSend(sync, asSent(sync.server, { k: 'nertz' }), 1050);
    expect(predict(sync)!.game).toMatchObject({ status: { at: 'grace', calledBy: 0, unheard: [1] }, players: [{}, { draw: { n: 3 }, waste: { length: 3 } }] });
    sync = onSnapshot(sync, snap(taken(applyIntent(drawn, 0, { k: 'nertz', unheard: [1] }, 1080)), 0, 1, 1, 1080), 80);
    expect(predict(sync)!.game).toMatchObject({ status: { at: 'grace' }, players: [{}, { draw: { n: 3 }, waste: { length: 3 } }] });
  });

  it('a group down at the table before this window ever had it just lies there; one it was dealing out is down here too', () => {
    const game = table([{ stock: 'C2 C3 C4 C5' }, {}]);
    const there = taken(applyIntent(game, 0, { k: 'draw' }, 1000));
    const late = onSnapshot(freshSync, snap(there, 1, 0, -1, 1510), 0);
    const came = dealOut({ ...freshDealing, looking: true }, late, 0);
    expect([came.room!.game!.players[0]!.draw, came.wait]).toEqual([null, null]);
    const had = dealOut({ ...freshDealing, looking: true }, onSnapshot(freshSync, snap(there, 1, 0, -1, 1400), 0), 0);
    expect(had.room!.game!.players[0]!.draw?.n).toBe(1);
    const next = dealOut(had.dealing, onSnapshot(onSnapshot(freshSync, snap(there, 1, 0, -1, 1400), 0), snap(there, 1, 1, -1, 1520), 120), 120);
    expect([next.room!.game!.players[0]!.waste.some(isHidden), next.wait]).toEqual([false, GLIDE]);
  });
});

describe('a refused drop in the replay', () => {
  it('ends the hold, as it will on the server: the predicted hand is empty once the race is known to be lost', () => {
    const s = server(table([{ work: ['S2', 'D5', 'C9', 'H9'] }, { work: ['S2'] }], { slots: [pile('SA')] }), 0);
    const [mine, theirs] = s.game.players.map((p) => p.work[0]!.cards[0]!) as [Card, Card];
    const to = onto(s.game.slots[0]!.cards[0].id);
    let sync = onSnapshot(freshSync, s.snapshot());
    sync = send(sync, { k: 'hold', cardId: mine.id });
    sync = send(sync, { k: 'move', cardId: mine.id, count: 1, to });
    expect(predict(sync)!.game!.slots[0]!.cards.at(-1)!.id).toBe(mine.id);

    // The other Two lands first. Our hold has reached the server, our move has not been answered yet.
    s.apply(0, { k: 'hold', cardId: mine.id }, 1);
    s.apply(1, { k: 'move', cardId: theirs.id, count: 1, to });
    sync = onSnapshot(sync, s.snapshot());
    expect(sync.server!.game!.players[0]!.holding).toBe(mine.id); // the server still thinks we hold it...
    const game = predict(sync)!.game!;
    expect(game.players[0]!.holding).toBeNull(); // ...the replay already knows the drop will put it down
    expect(game.players[0]!.work[0]!.cards.map((c) => c.id)).toEqual([mine.id]);

    // And the server agrees when it gets there.
    expect(s.apply(0, { k: 'move', cardId: mine.id, count: 1, to }, 2)).toBe(false);
    sync = onSnapshot(sync, s.snapshot());
    expect(sync.pending).toHaveLength(0);
    expect(predict(sync)).toBe(sync.server);
    expect(sync.server!.game!.players[0]!.holding).toBeNull();
  });
});

describe('against the real Room', () => {
  it('what is predicted is what the Room then says, with a refused intent among mine and another player acting in between', () => {
    const { room, conns } = roomWith(2);
    const [me, them] = conns as [(typeof conns)[0], (typeof conns)[0]];
    startRound(room, me);
    room.flush();
    let sync = onSnapshot(freshSync, me.last);
    const seat = sync.server!.seat!;
    const sent = ([{ k: 'draw' }, { k: 'nertz' }, { k: 'stuck', on: true }, { k: 'draw' }] as Intent[]).map((intent) => {
      sync = send(sync, intent);
      return { t: 'intent', seq: sync.seq, intent };
    });
    const players = () => predict(sync)!.game!.players;
    const mine = () => players().find((p) => p.seat === seat)!;
    const predicted = mine().waste.map((c) => c.id);
    expect(predicted).toHaveLength(3); // (the second draw is refused: the first one's group is in flight)

    expect(told(room, them, { t: 'intent', seq: 1, intent: { k: 'draw' } })).toBe(true); // reaches the Room first
    for (const msg of sent.slice(0, 2)) told(room, me, msg);
    room.flush();
    sync = onSnapshot(sync, me.last);
    expect(sync.pending.map((p) => p.seq)).toEqual([3, 4]);
    expect(mine().waste.map((c) => c.id)).toEqual(predicted);
    expect(players().find((p) => p.seat !== seat)!.waste).toHaveLength(3);

    for (const msg of sent.slice(2)) told(room, me, msg);
    room.flush();
    sync = onSnapshot(sync, me.last);
    expect(sync.pending).toEqual([]);
    expect(predict(sync)).toBe(sync.server);
    expect(mine().waste.map((c) => c.id)).toEqual(predicted);
    expect(mine()).toMatchObject({ draw: { n: 3 }, stuck: true });
  });

  it("keeps the sitting's rounds as they come, a snapshot having only the new ones; and a new connection is sent them all again", () => {
    const { room, conns } = roomWith(2);
    const [me, them] = conns as [(typeof conns)[0], (typeof conns)[0]];
    let sync = freshSync;
    let heard = 0;
    /** Every snapshot sent since the last look, taken in. */
    const hear = (conn = me) => {
      room.flush();
      for (const msg of conn.states.slice(heard)) sync = onSnapshot(sync, msg);
      heard = conn.states.length;
    };
    const played = (seq: number) => {
      startRound(room, me);
      for (const conn of [me, them]) told(room, conn, { t: 'intent', seq, intent: { k: 'draw' } });
      hear();
      expect(sync.server!.rounds).toHaveLength(room.rounds.length); // in play: all it has been sent, though the snapshot has the latest alone
      for (const conn of [me, them]) told(room, conn, { t: 'intent', seq: seq + 1, intent: { k: 'end', on: true } });
      hear();
    };
    hear();
    for (let i = 0; i < 3; i++) played(2 * i);
    told(room, me, { t: 'addBot', level: 'slow' }); // a change while the sheet is up
    hear();
    expect(me.last.room.rounds.map((r) => r.round)).toEqual([3]);
    expect(sync.server!.rounds).toEqual(wire(room.rounds));
    expect(predict(sync)!.rounds.map((r) => r.round)).toEqual([1, 2, 3]);
    // The line drops and a round is played meanwhile: the next connection is sent them all, and what the window kept gives way to them.
    told(room, me, { t: 'host', id: 1 }); // (theirs to deal from here: nobody deals for a host who is away)
    room.disconnect(me);
    startRound(room, them);
    told(room, them, { t: 'intent', seq: 6, intent: { k: 'draw' } });
    told(room, them, { t: 'intent', seq: 7, intent: { k: 'end', on: true } });
    const back = new FakeConn();
    room.join(back, 'P0', 'tok-0000');
    sync = { ...sync, ...freshLink };
    heard = 0;
    hear(back);
    expect(sync.server!.rounds).toEqual(wire(room.rounds));
    expect(sync.server!.rounds.map((r) => r.round)).toEqual([1, 2, 3, 4]);
    // Started over: none.
    told(room, them, { t: 'reset' });
    hear(back);
    expect(sync.server!.rounds).toEqual([]);
    room.close();
  });
});
