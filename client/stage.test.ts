import { describe, expect, it } from 'vitest';
import { deal, finishDeal, startCountdown } from '../shared/engine';
import { PLAIN_LOOK } from '../shared/protocol';
import { inPlay, lcg, roomOf, seats } from '../shared/testkit';
import type { PlayerView } from '../shared/types';
import { CLEAR_MS, FAST, finaleSteps, sortAt, sortMs, TIMING, washedAt } from './Finale';
import { computeLayout } from './layout';
import { ending, handsAt, leftAt, lingering, seatedAt, stageOf, stepAtMount, unrevealed, withTableOf } from './stage';

describe('the stage of the table', () => {
  it('is live the moment the next round is dealt, whatever step the last one had got to', () => {
    expect(stageOf(false, 4, { round: 3, stage: 'sheet' }, false)).toBe('live');
    expect(stageOf(false, 4, { round: 3, stage: 'wash' }, false)).toBe('live');
    expect(stageOf(false, 4, null, true)).toBe('live');
  });

  it('starts the end of a round at its first step as soon as it is scored, before any step of it is kept', () => {
    expect(stageOf(true, 4, null, false)).toBe('ruffle');
    expect(stageOf(true, 4, { round: 3, stage: 'sheet' }, false)).toBe('ruffle');
    // Reduced motion: straight to the sheet.
    expect(stageOf(true, 4, { round: 3, stage: 'sheet' }, true)).toBe('sheet');
  });

  it("goes by the step kept for this round, and only this round's", () => {
    expect(stageOf(true, 4, { round: 4, stage: 'wash' }, false)).toBe('wash');
    expect(stageOf(true, 4, { round: 4, stage: 'flip' }, true)).toBe('flip');
    expect(stageOf(true, 5, { round: 4, stage: 'wash' }, false)).toBe('ruffle');
  });

  it('puts a window that did not watch the round end straight at the sheet, and plays the next one out', () => {
    const step = stepAtMount(true, 4);
    expect(stageOf(true, 4, step, false)).toBe('sheet');
    expect(stageOf(false, 5, step, false)).toBe('live');
    expect(stageOf(true, 5, step, false)).toBe('ruffle');
    expect(stepAtMount(false, 4)).toBeNull();
  });

  it('is playing out between live and the sheet', () => {
    expect(ending('live')).toBe(false);
    expect((['ruffle', 'flip', 'spread', 'out', 'wash', 'sort', 'won'] as const).every(ending)).toBe(true);
    expect(ending('sheet')).toBe(false);
  });

  it("has the round's result still to show while it is played and while its end plays out, until its winner is marked", () => {
    expect((['live', 'flip', 'spread', 'out', 'wash', 'sort'] as const).map((s) => unrevealed(s, 4))).toEqual([4, 4, 4, 4, 4, 4]);
    expect(unrevealed('won', 4)).toBeNull();
    expect(unrevealed('sheet', 4)).toBeNull();
    // Reduced motion, a skip, or a window that did not watch the round end: at the sheet, nothing is still to show.
    expect(unrevealed(stageOf(true, 4, null, true), 4)).toBeNull();
    expect(unrevealed(stageOf(true, 4, stepAtMount(true, 4), false), 4)).toBeNull();
  });

  it('the end of a round is one schedule: its steps in order, the sorting when the canvas has washed, the sheet a hold after the winner', () => {
    for (const [tray, turns, clear] of [[3, 4, false], [0, 2, false], [5, 10, true], [0, 3, true]] as const) {
      const steps = finaleSteps(tray, turns, clear);
      const at = Object.fromEntries(steps) as Record<string, number>;
      // (With nothing in the tray it does not slide out.)
      expect(steps.map(([stage]) => stage)).toEqual(['flip', 'spread', ...(tray ? ['open'] : []), 'out', 'wash', 'sort', 'won', 'sheet']);
      expect(steps.map(([, ms]) => ms)).toEqual([...steps.map(([, ms]) => ms)].sort((a, b) => a - b)); // never backwards
      // The canvas counts from 'spread': it has washed, and sorted everyone's cards, when these say so.
      expect(at.sort! - at.spread!).toBe(washedAt(tray));
      expect(at.won! - at.spread!).toBe(sortAt(tray, clear) + sortMs(turns));
      expect(at.out! - at.spread!).toBe(TIMING.spread + TIMING.open);
      if (tray) expect(at.out! - at.open!).toBe(TIMING.open);
      expect(at.wash! - at.out!).toBe(tray ? TIMING.out : 0); // (nothing in the tray: nothing to come out of it)
      expect(at.sheet! - at.won!).toBe(TIMING.hold);
      // The piles loosen first, then turn over, then are spread.
      expect([at.flip, at.spread! - at.flip!]).toEqual([TIMING.ruffle, TIMING.flip]);
      expect(sortAt(tray, true) - sortAt(tray)).toBe(CLEAR_MS);
    }
  });

  it('played fast, comes step by step that many times as soon, the sheet with it', () => {
    for (const [tray, turns, clear] of [[3, 4, false], [0, 3, true]] as const) {
      expect(finaleSteps(tray, turns, clear, FAST)).toEqual(finaleSteps(tray, turns, clear).map(([stage, ms]) => [stage, ms / FAST]));
    }
  });
});

describe('the round this window is at', () => {
  // Seat 0 hosts; this window is seat 1's, and saw round 3 scored.
  const scored = roomOf(inPlay(seats(3), lcg(7)), 1, { phase: 'results', round: 3 });
  const dealing = deal(seats(3), lcg(8));
  const dealt = roomOf(dealing, 1, { round: 4, timerMs: 3000 });

  it('is the scored one until the next is dealt, and still then, until it is gone on from', () => {
    expect(lingering(scored, null)).toBe(scored);
    expect(lingering(dealt, scored)).toBe(scored);
    expect(lingering(roomOf(finishDeal(dealing), 1, { round: 4 }), scored)).toBe(scored);
    expect(lingering(dealt, null)).toBeNull(); // (gone on, or a reload: it is at the deal)
    // Dealt over while it lingers: still there.
    expect(lingering(roomOf(deal(seats(3), lcg(9)), 1, { round: 4 }), scored)).toBe(scored);
  });

  it('is the deal at once for whoever deals, or has come to', () => {
    expect(lingering(roomOf(dealing, 0, { round: 4 }), { ...scored, me: 0, seat: 0 })).toBeNull();
    expect(lingering({ ...dealt, players: dealt.players.map((p) => ({ ...p, isHost: p.id === 1 })) }, scored)).toBeNull();
  });

  it('is the live one for everyone once the dealer has said Start', () => {
    expect(lingering(roomOf(startCountdown(finishDeal(dealing)), 1, { round: 4 }), scored)).toBeNull();
    expect(lingering(roomOf(inPlay(seats(3), lcg(8)), 1, { round: 4 }), scored)).toBeNull();
  });

  it('is not one the table has left: reset to its lobby, rounds on, another table, or none', () => {
    expect(lingering({ ...dealt, phase: 'lobby', round: 0, game: null }, scored)).toBeNull();
    expect(lingering({ ...dealt, round: 5 }, scored)).toBeNull();
    expect(lingering({ ...dealt, code: 'WXYZ' }, scored)).toBeNull();
    expect(lingering(null, scored)).toBeNull();
  });

  it('shows the finished table with who is here as it is now', () => {
    const players = dealt.players.filter((p) => p.id !== 2);
    const line = { seat: 2, id: 2, name: 'Bo', played: 1, nertzLeft: 0, delta: 1, total: 1, rounds: 1, calls: 0 };
    const round = { round: 3, ms: 1000, end: { by: 'vote' as const, voters: 3 } };
    const end = { ...scored, rounds: [{ ...round, scores: [{ ...line, handle: 'bo' }] }] };
    const rounds = [{ ...round, scores: [line] }]; // Bo left and made the page private while we lingered.
    const shown = withTableOf(end, { ...dealt, players, rounds });
    expect(shown.rounds).toBe(rounds);
    expect([shown.phase, shown.round, shown.timerMs]).toEqual(['results', 3, null]);
    expect(shown.game).toBe(scored.game);
    expect(shown.players).toBe(players);
  });
});

it('someone at the table with no hand in the round has their empty place as they have their hand: the nertz pile on the left, if it is there', () => {
  const was = roomOf(inPlay(seats(3), lcg(7)), 0);
  const left = { ...PLAIN_LOOK, nertzLeft: true };
  // Seat 2 was away at the deal, or went before Start: in the room, and not in the round.
  const room = { ...was, players: was.players.map((p) => (p.seat === 2 ? { ...p, look: left } : p)), game: { ...was.game!, players: was.game!.players.filter((g) => g.seat !== 2) } };
  const onLeft = leftAt(room, (seat) => room.players.find((p) => p.seat === seat)!.look);
  expect(onLeft).toEqual([2]);
  for (const you of [0, 2]) {
    const L = computeLayout(1280, 800, room.game, you, { sitting: seatedAt(room), onLeft });
    const place = you === 2 ? L.me! : L.opponents.find((o) => o.seat === 2)!;
    const far = [place.nertz, ...place.workAt].map((r) => Math.abs(r.x - place.stock.x));
    expect([place.left, far[0]], `seen by ${you}`).toEqual([true, Math.max(...far)]);
  }
});

describe('who is at the table between rounds', () => {
  // Four played the round. Since: whoever deals sent seat 1 away, took the bot off seat 2 and put another bot there,
  // stood seat 3 up to watch, and added a bot, which sat at seat 4.
  const game = inPlay(seats(4), lcg(7));
  const was = roomOf(game, 0);
  const rounds = [{ round: 1, ms: 0, end: { by: 'vote' as const, voters: 4 }, scores: seats(4).map((seat) => ({ seat, id: seat, name: `p${seat}`, played: 0, nertzLeft: 0, delta: 0, total: 0, rounds: 1, calls: 0 })) }];
  const players: PlayerView[] = [
    was.players[0]!,
    { ...was.players[0]!, id: 8, seat: 2, name: 'Bot Bix', isHost: false, bot: 'medium' },
    { ...was.players[3]!, seat: null },
    { ...was.players[0]!, id: 9, seat: 4, name: 'Bot Cleo', isHost: false, bot: 'medium' },
  ];
  const room = roomOf(game, 0, { phase: 'results', rounds, players });
  const sitting = players.flatMap((p) => (p.seat === null ? [] : [p.seat]));

  it('keeps every hand of the round while it is played and while its end plays out: the cards of whoever has gone since lie where they left them', () => {
    for (const stage of ['live', 'flip', 'wash', 'sort', 'won'] as const) expect(handsAt(stage, room)).toEqual([0, 1, 2, 3]);
  });

  it('once the score sheet is up, keeps only the hands of those still sitting where they played them', () => {
    expect(handsAt('sheet', room)).toEqual([0]);
    expect(handsAt('sheet', roomOf(game, 0, { phase: 'results', rounds }))).toEqual([0, 1, 2, 3]); // (nobody gone: everyone's)
  });

  it('lays out a place for each hand of the round still at the table then, and none for anyone gone or anyone who sat down since: they have one at the next deal', () => {
    const view = room.game!;
    const hands = view.players.filter((g) => handsAt('sheet', room).includes(g.seat));
    const L = computeLayout(1440, 900, view, 0, { stage: 'sheet', sitting, hands });
    expect(L.opponents.map((o) => o.seat)).toEqual([]); // (seat 2 someone else's now, seat 4 new: neither is of the round)
    expect(L.cards.filter((c) => c.pile !== 'slot' && c.pile !== 'tray').every((c) => c.card.owner === 0)).toBe(true);
    // The one who sat down since, looking on: no place of their own, they watch the table as anyone without one does.
    const theirs = computeLayout(1440, 900, view, 4, { stage: 'sheet', sitting, hands });
    expect([theirs.me, theirs.opponents.map((o) => o.seat)]).toEqual([null, [0]]);
    // While the round's end plays out, it is the table as the round left it: every hand of it, and nobody who sat down as it ended.
    expect(computeLayout(1440, 900, view, 0, { stage: 'wash', sitting }).opponents.map((o) => o.seat)).toEqual([1, 2, 3]);
    // Only while a round is played does whoever sits at the table without a hand of it have a place: an empty one.
    expect(computeLayout(1440, 900, view, 0, { sitting }).opponents.map((o) => o.seat)).toEqual([1, 2, 3, 4]);
  });

  it('lays the table out for one alone at it (everyone else gone since: the one bot taken off), whatever the shape of the window', () => {
    const view = room.game!;
    for (const [W, H] of [[1440, 900], [390, 844], [844, 390]] as const) {
      const L = computeLayout(W, H, view, 0, { stage: 'sheet', sitting: [0], hands: view.players.filter((g) => g.seat === 0) });
      expect(L.opponents).toEqual([]);
      const box = L.me!.box;
      expect([L.felt.cx, L.felt.cy, L.fs, box.x, box.y, box.w, box.h, ...L.cards.flatMap((c) => [c.x, c.y, c.s])].every(Number.isFinite)).toBe(true);
      expect(L.felt.u).toBeGreaterThan(0);
    }
  });
});
