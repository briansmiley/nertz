// Which cue fires for which change of the rendered table. The frames are
// produced the way the client really produces them: server snapshots with the
// player's unacknowledged intents replayed over them, and each group in flight
// its draws as far as this window has them (net.ts `dealOut`).
import { describe, expect, it } from 'vitest';
import { applyIntent, deal as dealRound, expireGrace, finishDeal, inGrace, isLive, named, resolveJam, resolveStuck, startCountdown, withHands } from '../shared/engine';
import { CALL_OFF_MS, DEAL_MS, START_BEAT_MS, START_MS, STOCK_CARD_MS } from '../shared/protocol';
import { felt, inPlay, lcg, move, rig, roomOf, slot, toPlay, upWork, withPile, work, workTop } from '../shared/testkit';
import type { Card, GameState, Sent, RoomView } from '../shared/types';
import { glideMs, onItsWay } from './glide';
import { allowed, asSent, dealOut, freshDealing, freshSync, onSend, onSnapshot, type Dealing, type Sync } from './net';
import { graceTicking, soundCues, startBeats, trayCue, type Cue, type Frame } from './soundEvents';

/** Two players whose work piles are single face-up cards: A-spades, 2-spades, A-hearts and a black 5 on which nothing fits yet; on the waste, a red 4 that fits on the 5. */
const rigged = (emptyNertz: number[] = []): GameState => rig(inPlay([0, 1], lcg(7)), { work: ['S1', 'S2', 'H1', 'C5'], waste: ['D4'], emptyNertz });

/** One client (seat 0) and the server it talks to. Every step returns the cues for the change in what is rendered. */
function session(start: GameState) {
  let game = start;
  let rev = 0;
  let ack = 0;
  /** The round's clock, the server's and this window's alike. */
  let now = 0;
  /** A snapshot as it arrives: heard at once, so the round's clock reads here what it reads on the server. */
  const snap = () => ({ rev, ack, room: roomOf(game, 0, { clock: { ms: now, running: isLive(game) } }) });
  let sync: Sync = onSnapshot(freshSync, snap(), now);
  let dealing: Dealing = freshDealing;
  /** What is on screen: the predicted room, and how far this window has got with each draw (net.ts `dealOut`). */
  const shown = (): Pick<Frame, 'room' | 'glides'> => {
    const out = dealOut(dealing, sync, now);
    dealing = out.dealing;
    return { room: out.room, glides: dealing.glides };
  };
  let frame: Frame = { ...shown(), online: true };
  const queue: { seq: number; intent: Sent }[] = [];
  const render = (online = true): Cue[] => {
    const next: Frame = { ...shown(), online };
    const cues = soundCues(frame, next);
    frame = next;
    return cues;
  };
  const apply = (seat: number, intent: Sent) => {
    const r = applyIntent(game, seat, intent, now);
    game = r.state;
  };
  const snapshot = () => (rev++, (sync = onSnapshot(sync, snap(), now)));
  return {
    get game() {
      return game;
    },
    get frame() {
      return frame;
    },
    /** I do something: it is predicted and rendered at once, and is on its way to the server. */
    me(taken: Sent): Cue[] {
      const intent = asSent(frame.room, named(frame.room!.game!, taken));
      if (!allowed(frame.room, now, intent)) return []; // (as net.ts `send` does)
      sync = onSend(sync, intent, now);
      queue.push({ seq: sync.seq, intent });
      return render();
    },
    /** The server gets round to everything I have sent, and its snapshot arrives. */
    confirm(): Cue[] {
      for (const { seq, intent } of queue.splice(0)) {
        apply(0, intent);
        ack = seq;
      }
      snapshot();
      return render();
    },
    /** The other player does something and the snapshot arrives (my sent intents still in flight). */
    them(intent: Sent): Cue[] {
      apply(1, intent);
      snapshot();
      return render();
    },
    /** The server does something of its own accord (a table that is stuck has its stocks turned over) and the snapshot arrives. */
    server(step: (g: GameState) => GameState): Cue[] {
      game = step(game);
      snapshot();
      return render();
    },
    /** The connection drops: what was in flight is lost, the table stays on screen. Then a new socket's first snapshot. */
    reconnect(meanwhile: () => void): Cue[][] {
      queue.splice(0);
      sync = { ...sync, pending: [] };
      const dropped = render(false);
      meanwhile();
      rev = 0;
      ack = -1;
      sync = onSnapshot(freshSync, snap(), now);
      dealing = { ...dealing, looking: false }; // (a new connection, as net.ts `connect`)
      return [dropped, render(true)];
    },
    /** How far my latest draw has got here (client/glide.ts); null once it is over, or with none. */
    get coming() {
      return onItsWay(frame.glides!, frame.room!.game!.players[0])?.at ?? null;
    },
    act: apply,
    /** Time passes (a step of a group in flight, unless said otherwise), and what is on screen is drawn again. */
    tick(ms = STOCK_CARD_MS): Cue[] {
      now += ms;
      return render();
    },
    /** Time passes with nothing drawn: the window was not looking (the next snapshot shows it all at once). */
    away(ms: number): void {
      now += ms;
    },
  };
}

describe('sound cues from rendered state', () => {
  it('my own move sounds when it is predicted, and not again when the server confirms it', () => {
    const s = session(rigged());
    const ace = workTop(s.game, 0, 0);
    expect(s.me({ k: 'hold', cardId: ace })).toEqual([{ k: 'pickup', who: 'me' }]);
    expect(s.me(move(ace, felt(0, 0)))).toEqual([{ k: 'centre', who: 'me' }]);
    expect(s.confirm()).toEqual([]);
    // The next card up the pile: the same firm sound.
    const two = workTop(s.game, 0, 1);
    s.me({ k: 'hold', cardId: two });
    expect(s.me(move(two, slot(0)))).toEqual([{ k: 'centre', who: 'me' }]);
    expect(s.confirm()).toEqual([]);
  });

  it('a predicted move the server refuses (we lost the race) gets its own disappointed sound when the card comes back, once', () => {
    const s = session(rigged());
    const mine = workTop(s.game, 0, 0);
    expect(s.them(move(workTop(s.game, 1, 0), felt(0, 0)))).toEqual([{ k: 'centre', who: 'other' }]);
    // Both go for the 2 of spades on that ace. Theirs arrives first; mine is already on its way.
    s.me({ k: 'hold', cardId: workTop(s.game, 0, 1) });
    const two = workTop(s.game, 0, 1);
    expect(s.me(move(two, slot(0)))).toEqual([{ k: 'centre', who: 'me' }]);
    // Their snapshot: the pile already holds their 2, so my prediction no longer applies and my card is back.
    const lost = s.them(move(workTop(s.game, 1, 1), slot(0)));
    expect(lost).toContainEqual({ k: 'lost' });
    expect(lost).toContainEqual({ k: 'centre', who: 'other' });
    expect(lost).toHaveLength(2);
    expect(s.confirm()).toEqual([]); // the refusal itself changes nothing more
    expect(s.game.players[0]!.work[1]!.cards.at(-1)!.id).toBe(two);
    expect(mine).toBe(workTop(s.game, 0, 0));
  });

  it('holding a card when someone else takes the pile it could have gone on makes no sound of its own', () => {
    const s = session(rigged());
    s.them(move(workTop(s.game, 1, 0), felt(0, 0))); // their ace in the middle
    s.me({ k: 'hold', cardId: workTop(s.game, 0, 1) });
    s.confirm();
    const sniped = s.them(move(workTop(s.game, 1, 1), slot(0)));
    expect(sniped).toEqual([{ k: 'centre', who: 'other' }]); // it may have somewhere else to go
  });

  it('a card picked up and put down nowhere gets the same quiet tap', () => {
    const s = session(rigged());
    expect(s.me({ k: 'hold', cardId: workTop(s.game, 0, 3) })).toEqual([{ k: 'pickup', who: 'me' }]);
    expect(s.me({ k: 'release' })).toEqual([{ k: 'home', who: 'me' }]);
    expect(s.confirm()).toEqual([]);
  });

  it('work-pile drops, one flick per card off the stock and the waste going back, for me and (marked as such) for the others', () => {
    const s = session(rigged());
    const four = s.game.players[0]!.waste.at(-1)!.id;
    s.me({ k: 'hold', cardId: four });
    expect(s.me(move(four, work(3)))).toEqual([{ k: 'work', who: 'me' }]);
    // One draw, three flicks: the first card as it is predicted (its confirmation is silent), the others as this
    // window deals them, a step apart. The group turning up makes no sound of its own.
    expect(s.me({ k: 'draw' })).toEqual([{ k: 'stock', who: 'me' }]);
    expect(s.confirm()).toEqual([]);
    expect(s.tick()).toEqual([{ k: 'stock', who: 'me' }]);
    expect(s.tick()).toEqual([{ k: 'stock', who: 'me' }]);
    expect(s.tick()).toEqual([]);
    expect([s.coming, s.frame.room!.game!.players[0]!.waste.length]).toEqual(['gliding', 3]);
    expect(s.tick(glideMs())).toEqual([]);
    expect([s.coming, s.frame.room!.game!.players[0]!.waste.length]).toEqual([null, 3]);

    expect(s.them({ k: 'hold', cardId: s.game.players[1]!.waste.at(-1)!.id })).toEqual([{ k: 'pickup', who: 'other' }]);
    expect(s.them(move(s.game.players[1]!.waste.at(-1)!.id, work(3)))).toEqual([{ k: 'work', who: 'other' }]);
    // Their draw is one snapshot: its first card is off as it comes, and the others are dealt here.
    expect(s.them({ k: 'draw' })).toEqual([{ k: 'stock', who: 'other' }]);
    expect(s.tick()).toEqual([{ k: 'stock', who: 'other' }]);
    expect(s.tick()).toEqual([{ k: 'stock', who: 'other' }]);
    expect(s.tick()).toEqual([]);
    // The snapshot of their draw came late: its cards leave from when it is seen here, a flick at a time.
    s.act(1, { k: 'draw' });
    s.away(2 * STOCK_CARD_MS);
    expect(s.server((g) => g)).toEqual([{ k: 'stock', who: 'other' }]);
    // Then the window draws nothing for a while (its timer held back): the cards due meanwhile, a flick each, at once.
    s.away(2 * STOCK_CARD_MS);
    expect(s.tick(0)).toEqual(Array<Cue>(2).fill({ k: 'stock', who: 'other' }));
    expect(s.frame.glides!.get(s.game.players[1]!.waste.at(-1)!.id)).toMatchObject({ at: 3 });
    // A run of two cards moved together is one drop, not two.
    const run = s.game.players[0]!.work[3]!.cards[0]!.id;
    s.me({ k: 'hold', cardId: run });
    expect(s.game.players[0]!.work[3]!.cards).toHaveLength(2);
    // Draw until the stock is gone, then once more: the waste goes back under.
    for (let i = 0; i < 60 && s.frame.room!.game!.players[0]!.stock.length > 0; i++) {
      expect(s.me({ k: 'draw' })).toEqual([{ k: 'stock', who: 'me' }]);
      s.confirm();
      while (s.coming !== null) s.tick();
    }
    expect(s.me({ k: 'draw' })).toEqual([{ k: 'recycle', who: 'me' }]);
  });

  it('a draw is called off from what is on screen: the card under the group is taken up, and the cards dealt so far slide back onto the stock', () => {
    const s = session(rigged());
    const mine = () => s.frame.room!.game!.players[0]!;
    // (The first group lies on the waste: the card under it is under it, client/layout.ts, and there is nothing of it to press on.)
    s.me({ k: 'draw' });
    s.confirm();
    for (let i = 0; i < 3; i++) s.tick();
    s.tick(glideMs());
    expect(s.coming).toBeNull();
    // The next draw, two of its three off the stock: the card they are dealt onto is taken.
    const [top, stock] = [mine().waste.at(-1)!.id, mine().stock.map((c) => c.id)];
    s.me({ k: 'draw' });
    s.confirm();
    s.tick();
    expect(s.coming).toBe(2);
    expect(applyIntent(s.frame.room!.game!, 0, { k: 'hold', cardId: top }).ok).toBe(true); // (what the window asks before it sends: net.ts `playable`)
    expect(s.me({ k: 'hold', cardId: top })).toEqual([{ k: 'recycle', who: 'me' }, { k: 'pickup', who: 'me' }]);
    expect(mine()).toMatchObject({ draw: null, holding: top, waste: { length: 4 } });
    expect(mine().stock.map((c) => c.id)).toEqual(stock);
    // The server says the same: nothing changes on screen.
    expect(s.confirm()).toEqual([]);
    expect(s.game.players[0]!.stock.map((c) => c.id)).toEqual(stock);
  });

  it('a draw called off in the last stretch on screen stays called off, though the group is down by the server\'s clock when the take gets there', () => {
    const s = session(rigged());
    const mine = () => s.frame.room!.game!.players[0]!;
    const [four, stock] = [mine().waste.at(-1)!.id, mine().stock.map((c) => c.id)];
    // The draw takes 150 ms to reach the server: its group is down there, and here, at 150 + 510.
    s.me({ k: 'draw' });
    s.tick(150);
    s.confirm();
    s.tick(600 - 150);
    expect(s.coming).toBe(3);
    // At 600 the card under the group is taken; the take reaches the server at 750, after its group is down there.
    expect(s.me({ k: 'hold', cardId: four })).toEqual([{ k: 'recycle', who: 'me' }, { k: 'pickup', who: 'me' }]);
    expect(s.tick(150)).toEqual([]);
    expect(s.confirm()).toEqual([]);
    expect(mine()).toMatchObject({ draw: null, holding: four, waste: { length: 1 } });
    expect(mine().stock.map((c) => c.id)).toEqual(stock);
    expect(s.game.players[0]!.stock.map((c) => c.id)).toEqual(stock);
  });

  it('while the group glides onto the waste the card under it can still be taken, calling the draw off, and the server agrees; the group\'s top is taken as after any draw', () => {
    const s = session(rigged());
    const mine = () => s.frame.room!.game!.players[0]!;
    const [four, stock] = [mine().waste.at(-1)!.id, mine().stock.map((c) => c.id)];
    // The draw takes 150 ms to reach the server, and its answer comes at once: the group is down at 660, here and there.
    s.me({ k: 'draw' });
    s.tick(150);
    s.confirm();
    s.tick(660 - 150);
    expect(s.coming).toBe('gliding'); // (turned up)
    const later = s.frame.room!; // (a moment on in the glide, for the group's top below)
    // Just before the glide is over the card under it is taken: predicted as the draw called off, which the server
    // agrees to when the take gets there 150 ms later, well inside CALL_OFF_MS.
    s.tick(glideMs() - 1);
    expect(s.coming).toBe('gliding');
    expect(s.me({ k: 'hold', cardId: four })).toEqual([{ k: 'recycle', who: 'me' }, { k: 'pickup', who: 'me' }]);
    s.tick(150);
    expect(glideMs() + 150).toBeLessThan(CALL_OFF_MS / 2); // (how long the group has been down at the server when the take gets there)
    expect(s.confirm()).toEqual([]);
    expect(mine()).toMatchObject({ draw: null, holding: four, waste: { length: 1 } });
    expect(s.game.players[0]).toMatchObject({ draw: null, holding: four });
    expect(s.game.players[0]!.stock.map((c) => c.id)).toEqual(stock);
    // In the glide, a press on the group's top takes it as it would once the group is down: no call-off.
    const top = later.game!.players[0]!.waste.at(-1)!.id;
    expect(applyIntent(later.game!, 0, { k: 'hold', cardId: top }, 660)).toMatchObject({ ok: true, state: { players: [{ holding: top, waste: { length: 4 } }, {}] } });
  });

  it('a table that is stuck has its stocks turned over to one sound, the table\'s own: not a slide for each waste that goes back', () => {
    const s = session(rigged());
    const everyone = (g: GameState) => resolveStuck(g, 0, [0, 1]);
    // Saying so is silent, and so is the server while it still waits for someone.
    expect(s.me({ k: 'stuck', on: true })).toEqual([]);
    expect(s.confirm()).toEqual([]);
    expect(s.server(everyone)).toEqual([]);
    expect(s.them({ k: 'stuck', on: true })).toEqual([]);
    // Both wastes (a card each) go back under their stocks in the one snapshot.
    expect(s.game.players.map((p) => p.waste.length)).toEqual([1, 1]);
    expect(s.server(everyone)).toEqual([{ k: 'reshuffle' }]);
    expect(s.game.players.map((p) => p.waste.length)).toEqual([0, 0]);
    expect(s.game.reshuffles).toBe(1);
    // Once: nothing more of it afterwards, and the stock deals as ever.
    expect(s.server(everyone)).toEqual([]);
    expect(s.me({ k: 'draw' })).toEqual([{ k: 'stock', who: 'me' }]);
  });

  it('a reshuffle sounds though nobody had a card on the waste to go back', () => {
    const s = session(rig(inPlay([0, 1], lcg(7)), { work: ['S1', 'S2', 'H1', 'C5'] }));
    s.me({ k: 'stuck', on: true });
    s.confirm();
    s.act(1, { k: 'stuck', on: true });
    expect(s.server((g) => resolveStuck(g, 0, [0, 1]))).toEqual([{ k: 'reshuffle' }]);
    expect(s.game.reshuffles).toBe(1);
  });

  it('a table that jammed sounds once, for the table, whether anyone said they were stuck or not', () => {
    const s = session(rigged());
    expect(s.server((g) => resolveJam(g, 0, []))).toEqual([{ k: 'jam' }]); // (no hand played: jammed)
    expect(s.server((g) => g)).toEqual([]);
    const voted = session(rigged());
    voted.me({ k: 'stuck', on: true });
    voted.confirm();
    voted.act(1, { k: 'stuck', on: true });
    expect(voted.server((g) => resolveStuck(g, 0, [0, 1], []))).toEqual([{ k: 'jam' }]);
  });

  it('a King gets the chime instead of a ding, and clearing the pile the slide', () => {
    // Seat 0's spades up to the Queen are already in slot 2, and its King lies on a work pile.
    const g = withPile(rigged(), 2, 0, 'S', 12);
    const kingCard = ([...g.players[0]!.nertz, ...g.players[0]!.stock, ...g.players[0]!.waste] as Card[]).find((c) => c.suit === 'S')!;
    const start: GameState = {
      ...g,
      players: g.players.map((p) => {
        if (p.seat !== 0) return p;
        const keep = (pile: readonly (typeof p.stock)[number][]) => pile.filter((c) => c.id !== kingCard.id);
        return { ...p, nertz: keep(p.nertz), stock: keep(p.stock), waste: keep(p.waste), work: [...upWork([[kingCard], []]), p.work[2]!, p.work[3]!] };
      }),
    };
    const s = session(start);
    s.me({ k: 'hold', cardId: kingCard.id });
    expect(s.me(move(kingCard.id, slot(2)))).toEqual([{ k: 'king', who: 'me' }]);
    expect(s.me({ k: 'clear', slot: 2 })).toEqual([{ k: 'clear', who: 'me' }]); // thirteen cards, one sound
    expect(s.confirm()).toEqual([]);
  });

  it('Nertz is announced once, to everyone, whoever called it', () => {
    const s = session(rigged([1]));
    expect(s.them({ k: 'nertz' })).toEqual([{ k: 'nertz' }]);
    expect(s.them({ k: 'draw' })).toEqual([]); // the table is frozen: nothing more
    const mine = session(rigged([0]));
    expect(mine.me({ k: 'nertz' })).toEqual([{ k: 'nertz' }]);
    expect(mine.confirm()).toEqual([]);
  });

  it('a card the Nertz call takes out of my hand goes home with a tap, alongside the call', () => {
    const s = session(rigged([1]));
    s.me({ k: 'hold', cardId: workTop(s.game, 0, 3) }); // the 5: nowhere to go, so no grace for it
    s.confirm();
    const cues = s.them({ k: 'nertz' });
    expect(cues).toContainEqual({ k: 'nertz' });
    expect(cues).toContainEqual({ k: 'home', who: 'me' });
  });

  it('nothing is replayed across a reconnect, however much happened meanwhile', () => {
    const s = session(rigged());
    const ace = workTop(s.game, 0, 0);
    s.me({ k: 'hold', cardId: ace });
    s.me(move(ace, felt(0, 0))); // predicted, never reaches the server
    const [dropped, back] = s.reconnect(() => {
      s.act(1, move(workTop(s.game, 1, 0), felt(0.5, 0)));
      s.act(1, { k: 'draw' });
      s.act(1, move(workTop(s.game, 1, 1), slot(0)));
    });
    expect(dropped).toEqual([]); // my lost prediction snapping back is not a refusal
    expect(back).toEqual([]);
    // And from there on the table is live again: their draw deals on.
    expect(s.tick()).toEqual([{ k: 'stock', who: 'other' }]);
  });

  it('a first render, a reload into a running round, and re-rendering the same state are silent', () => {
    const room = roomOf(rigged(), 0);
    expect(soundCues(null, { room, online: true })).toEqual([]);
    expect(soundCues({ room: null, online: true }, { room, online: true })).toEqual([]);
    expect(soundCues({ room, online: true }, { room, online: true })).toEqual([]);
    expect(soundCues({ room, online: true }, { room: { ...room }, online: true })).toEqual([]);
    expect(soundCues({ room, online: true }, { room: { ...room, code: 'WXYZ' }, online: true })).toEqual([]);
  });

  it('a new round is dealt: the deal cue, from the lobby and from the score sheet, and nothing else', () => {
    const game = rigged();
    const lobby = roomOf(game, 0, { phase: 'lobby', round: 0, game: null });
    const first = roomOf(game, 0);
    expect(soundCues({ room: lobby, online: true }, { room: first, online: true })).toEqual([{ k: 'deal', work: 4 }]); // (the rigged hand: four single cards)
    const sheet: RoomView = { ...first, phase: 'results' };
    const second = roomOf(inPlay([0, 1], lcg(8)), 0, { round: 2 });
    expect(soundCues({ room: sheet, online: true }, { room: second, online: true })).toEqual([{ k: 'deal', work: 4 }]); // two players: no face-down cards
    // The flicks follow the cards that really leave the deck: 4 to the work piles at two players, 7 at three, 10 from four up
    // (then the 13 of the nertz pile). Someone sitting the round out hears the first hand's.
    const small = roomOf(dealRound([0, 1, 2], lcg(9)), 0, { round: 3 });
    expect(soundCues({ room: sheet, online: true }, { room: small, online: true })).toEqual([{ k: 'deal', work: 7 }]);
    const four = roomOf(dealRound([0, 1, 2, 3], lcg(9)), 2, { round: 3 });
    expect(soundCues({ room: sheet, online: true }, { room: four, online: true })).toEqual([{ k: 'deal', work: 10 }]);
    expect(soundCues({ room: sheet, online: true }, { room: { ...small, me: 5, seat: 5 }, online: true })).toEqual([{ k: 'deal', work: 7 }]);
    // The round being scored is not a deal, and the scored table makes no card sounds.
    expect(soundCues({ room: first, online: true }, { room: sheet, online: true })).toEqual([]);
    expect(soundCues({ room: sheet, online: true }, { room: { ...sheet, players: [] }, online: true })).toEqual([]);
  });

  it('a deal come to late, from the end of the last round, is heard from where it has got to; one already dealt not at all, but for the count', () => {
    const sheet = { room: roomOf(rigged(), 0, { phase: 'results' }), online: true };
    const dealing = dealRound([0, 1, 2], lcg(9));
    const to = (game: GameState, timerMs: number | null) => soundCues(sheet, { room: roomOf(game, 0, { round: 2, timerMs }), online: true });
    expect(to(dealing, DEAL_MS)).toEqual([{ k: 'deal', work: 7 }]);
    expect(to(dealing, DEAL_MS - 1000)).toEqual([{ k: 'deal', work: 7, late: 1000 }]);
    const ready = finishDeal(dealing);
    expect(to(ready, null)).toEqual([]);
    expect(to(startCountdown(ready), START_MS)).toEqual([{ k: 'count', at: startBeats(START_MS) }]);
  });

  it('the same round dealt again (Restart round) gives the deal cue, once, and nothing else', () => {
    const play = roomOf(rigged(), 0);
    const again = roomOf(dealRound([0, 1], lcg(8)), 0);
    expect(again.game!.status.at).toBe('dealing');
    expect(soundCues({ room: play, online: true }, { room: again, online: true })).toEqual([{ k: 'deal', work: 4 }]);
    // Pressed during the deal itself: other cards, so again.
    const third = roomOf(dealRound([0, 1], lcg(9)), 0);
    expect(soundCues({ room: again, online: true }, { room: third, online: true })).toEqual([{ k: 'deal', work: 4 }]);
    // The same snapshot twice, a reconnect, another table: nothing.
    expect(soundCues({ room: again, online: true }, { room: roomOf(dealRound([0, 1], lcg(8)), 0), online: true })).toEqual([]);
    expect(soundCues({ room: play, online: false }, { room: again, online: true })).toEqual([]);
    expect(soundCues({ room: play, online: true }, { room: { ...again, code: 'WXYZ' }, online: true })).toEqual([]);
    // Someone sits down (or comes back) at seat 0 while the cards are dealt: their hand is dealt in, nobody's again.
    const two = dealRound([1, 2], lcg(8));
    const three = withHands(two, [...two.players, dealRound([0], lcg(9)).players[0]!]);
    expect(soundCues({ room: roomOf(two, 1), online: true }, { room: roomOf(three, 1), online: true })).not.toContainEqual(expect.objectContaining({ k: 'deal' }));
  });

  it('before play, cards reburied between your hand\'s stock and work piles are one whisper cue with their count; other hands\' are silent', () => {
    const ready = finishDeal(dealRound([0, 1], lcg(7)));
    const [two, one] = [ready.players[0]!.stock.slice(0, 2), ready.players[1]!.work[0]!.cards.slice(0, 1)];
    const reburied: GameState = {
      ...ready,
      players: ready.players.map((p) =>
        p.seat === 0
          ? { ...p, stock: p.stock.slice(2), work: p.work.map((w, i) => (i === 0 ? { ...w, cards: [...w.cards, ...two] } : w)) }
          : { ...p, work: p.work.map((w, i) => (i === 0 ? { ...w, cards: w.cards.slice(1) } : w)), stock: [...p.stock, ...one] },
      ),
    };
    const cues = soundCues({ room: roomOf(ready, 0), online: true }, { room: roomOf(reburied, 0), online: true });
    expect(cues).toEqual([{ k: 'rebury', n: 2 }]);
  });

  it('the opening: silence while the table waits, a tick per number when the dealer starts, one bright hit as play opens', () => {
    const dealt = dealRound([0, 1], lcg(7));
    const stages = { dealing: dealt, ready: finishDeal(dealt), countdown: startCountdown(finishDeal(dealt)), play: toPlay(dealt) };
    const frame = (stage: keyof typeof stages, extra: Partial<RoomView> = {}): Frame => ({ room: roomOf(stages[stage], 0, extra), online: true });
    const beat = START_BEAT_MS / 1000;
    expect(soundCues(frame('dealing', { timerMs: 5 }), frame('ready'))).toEqual([]);
    expect(soundCues(frame('ready'), frame('ready'))).toEqual([]);
    expect(soundCues(frame('ready'), frame('countdown', { timerMs: START_MS }))).toEqual([{ k: 'count', at: [0, beat, 2 * beat] }]);
    // More snapshots during the count (someone reconnected, a refused intent) do not start it again.
    expect(soundCues(frame('countdown', { timerMs: START_MS }), frame('countdown', { timerMs: START_MS - 900 }))).toEqual([]);
    expect(soundCues(frame('countdown', { timerMs: 300 }), frame('play'))).toEqual([{ k: 'open' }]);
    // A count called off (someone got up from the table, or a deploy) takes back its ticks still to come.
    expect(soundCues(frame('countdown', { timerMs: 2000 }), frame('ready'))).toEqual([{ k: 'uncount' }]);
    expect(soundCues(frame('play'), frame('play'))).toEqual([]);
    // The word at the start is its own cue: never the call that ends a round.
    expect(soundCues(frame('countdown'), frame('play')).some((c) => c.k === 'nertz')).toBe(false);
    // A window that arrives mid-count (reload, reconnect) has nothing to compare with: silent, as everywhere.
    expect(soundCues(null, frame('countdown', { timerMs: 1000 }))).toEqual([]);
    expect(soundCues({ ...frame('ready'), online: false }, frame('countdown', { timerMs: START_MS }))).toEqual([]);
    expect(soundCues({ ...frame('countdown'), online: false }, frame('play'))).toEqual([]);
    // Opening play moves no card: nothing but the hit, for a player and for someone watching.
    expect(soundCues({ room: roomOf(stages.countdown, 5), online: true }, { room: roomOf(stages.play, 5), online: true })).toEqual([{ k: 'open' }]);
  });

  it('unpaused: a light card set down per number of the count back in, taken back if it is paused again, and nothing as play goes on', () => {
    const play = toPlay(dealRound([0, 1], lcg(7)));
    const frame = (extra: Partial<RoomView> = {}): Frame => ({ room: roomOf(play, 0, extra), online: true });
    const beat = START_BEAT_MS / 1000;
    const paused = { by: 'player', id: 1 } as const;
    const resuming = { ...paused, resuming: true } as const;
    expect(soundCues(frame({ paused }), frame({ paused: resuming, timerMs: START_MS }))).toEqual([{ k: 'resume', at: [0, beat, 2 * beat] }]);
    expect(soundCues(frame({ paused: resuming, timerMs: START_MS }), frame({ paused: resuming, timerMs: 1000 }))).toEqual([]);
    expect(soundCues(frame({ paused: resuming, timerMs: 300 }), frame())).toEqual([]);
    expect(soundCues(frame({ paused: resuming, timerMs: 1000 }), frame({ paused }))).toEqual([{ k: 'uncount' }]);
    expect(soundCues(frame({ paused: resuming, timerMs: 1000 }), frame({ paused: { by: 'update', done: false } }))).toEqual([{ k: 'uncount' }]);
  });

  it('the ticks are scheduled from the duration the snapshot carried: late by a little still ticks, a number already said does not', () => {
    const beat = START_BEAT_MS / 1000;
    expect(startBeats(START_MS)).toEqual([0, beat, 2 * beat]);
    expect(startBeats(START_MS - 40)).toEqual([0, 0.66, 1.36]); // the snapshot took 40 ms: "1" now, the rest on time
    expect(startBeats(START_MS - 400)).toEqual([0.3, 1]); // "1" was said a while ago
    expect(startBeats(START_BEAT_MS)).toEqual([0]); // just in time for "3"
    expect(startBeats(100)).toEqual([]);
    expect(startBeats(0)).toEqual([]);
  });

  it('the grace countdown ticks only for a player still holding a card', () => {
    const g = rigged([1]);
    const held = workTop(g, 0, 0); // an ace: it has somewhere to go, so seat 0 is given grace
    let state = applyIntent(g, 0, { k: 'hold', cardId: held });
    if (!state.ok) throw new Error(state.reason);
    state = applyIntent(state.state, 1, { k: 'nertz' });
    if (!state.ok) throw new Error(state.reason);
    expect(inGrace(state.state)).toEqual([0]);
    expect(graceTicking(roomOf(state.state, 0))).toBe(true);
    expect(graceTicking(roomOf(state.state, 1))).toBe(false); // the caller just waits
    expect(graceTicking(roomOf(g, 0))).toBe(false);
    expect(graceTicking(roomOf(expireGrace(state.state), 0, { phase: 'results' }))).toBe(false);
    expect(graceTicking(null)).toBe(false);
  });
});

describe('an Ace on the felt', () => {
  it('an Ace put down on the felt sounds like any card to the middle, once', () => {
    const s = session(rigged());
    const ace = workTop(s.game, 0, 0);
    expect(s.me({ k: 'hold', cardId: ace })).toEqual([{ k: 'pickup', who: 'me' }]);
    expect(s.me(move(ace, felt(0.1, 0.3)))).toEqual([{ k: 'centre', who: 'me' }]);
    expect(s.confirm()).toEqual([]);
  });

  it('is silent when the server files my pile under another slot than I predicted: it has not moved', () => {
    const s = session(rigged());
    const mine = workTop(s.game, 0, 0);
    const theirs = workTop(s.game, 1, 2);
    // Their Ace reaches the server first and takes slot 0; mine, predicted into slot 0, ends up in slot 1 at the same place.
    s.act(1, move(theirs, felt(-0.5, -0.3)));
    expect(s.me(move(mine, felt(0.4, 0.3)))).toEqual([{ k: 'centre', who: 'me' }]);
    expect(s.frame.room!.game!.slots[0]!.cards.map((c) => c.id)).toEqual([mine]);
    const { at } = s.frame.room!.game!.slots[0]!;
    expect(s.confirm()).toEqual([{ k: 'centre', who: 'other' }]); // their card arriving, and nothing for mine
    expect(s.frame.room!.game!.slots.slice(0, 2).map((p) => p!.cards[0].id)).toEqual([theirs, mine]);
    expect(s.frame.room!.game!.slots[1]!.at).toEqual(at);
  });

  it('an Ace beaten to its place goes to the next one, with no more to be heard of it', () => {
    const s = session(rigged());
    const mine = workTop(s.game, 0, 0);
    s.act(1, move(workTop(s.game, 1, 2), felt(0.4, 0.3)));
    s.me({ k: 'hold', cardId: mine });
    expect(s.me(move(mine, felt(0.4, 0.3)))).toEqual([{ k: 'centre', who: 'me' }]);
    expect(s.confirm()).toEqual([{ k: 'centre', who: 'other' }]);
    expect(s.frame.room!.game!.slots[1]!.cards.map((c) => c.id)).toEqual([mine]);
  });
});

describe('the tray sliding out and back', () => {
  /** The cues for a run of renders, each `[out, live]`, as useTraySound hears them. */
  const heard = (renders: [out: boolean, live: boolean][]): Cue[] => {
    let was = renders[0]![0];
    return renders.slice(1).flatMap(([out, live]) => {
      const cue = trayCue(was, out, live);
      was = out;
      return cue ? [cue] : [];
    });
  };
  const open: Cue = { k: 'tray', out: true };
  const shut: Cue = { k: 'tray', out: false };

  it('rustles once as it slides out and once as it slides back, whatever slid it, and not on renders that change nothing', () => {
    expect(heard([[false, true], [true, true], [true, true], [true, true], [false, true], [false, true]])).toEqual([open, shut]);
    expect(trayCue(false, false, true)).toBeNull();
    expect(trayCue(true, true, true)).toBeNull();
  });

  it('stays out without a sound while a pile let go into it lands, and rustles shut once, when it has landed', () => {
    // Table.tsx's `tray`, open while a pile is carried or landing: on let-go the pile is no longer carried but landing, in the same render.
    const renders: [carrying: boolean, landing: boolean][] = [[false, false], [true, false], [true, false], [false, true], [false, true], [false, false]];
    const cues = renders.map(([carrying, landing]) => [carrying || landing, true] as [boolean, boolean]);
    expect(heard(cues)).toEqual([open, shut]);
    expect(heard(cues.slice(0, 5))).toEqual([open]); // (not shut while it lands)
  });

  it('is silent when the end of the round shuts it, or a pause does', () => {
    // Nertz is called with the tray out: the round stops being played, then the tray goes back.
    expect(heard([[false, true], [true, true], [true, false], [false, false]])).toEqual([open]);
    expect(trayCue(true, false, false)).toBeNull();
  });

  it("is silent at the round's end, when it slides out for its piles to come out and is put away", () => {
    expect(heard([[false, true], [false, false], [true, false], [true, false], [false, false]])).toEqual([]);
    expect(trayCue(false, true, false)).toBeNull();
  });
});
