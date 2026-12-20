// A real game's sheet, kept through a server played here: two windows of one writer at once, answers lost, and what is
// written meanwhile. The server's half of it is tested in server/real.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealGame, RealGameSent, RealRounds } from '../shared/types';
import { blank, changed, owed, readSheet, RETRY_MS, SAVE_MS, saver, sheetOf, writtenOf, type Keeps, type Player, type RealSheet, type Said, type Saver } from './realSheet';

const ADA: Player = { id: 'a', name: 'Ada', who: 'ada' };
const BOB: Player = { id: 'b', name: 'Bob', who: 'bob' };
const CY: Player = { id: 'c', name: 'Cy', who: null };

/** The server, as far as one writer's games go (server/rounds.ts `saveReal`, in its order): `lost`, the next answer is not heard; `down`, nor is the next asking; `held`, none is before it is let go; `refuse`, who a game cannot be kept with, and the name they leave; `gone`, the drafts deleted. */
let gone: string[];
let games: RealGame[];
let lost: boolean, down: boolean;
let held: Promise<void> | null;
let refuse: Record<string, string>;
let sent: Omit<RealGameSent, 'by'>[];
const writing = (): RealGame | null => games.find((g) => !g.finished) ?? null;
async function post(sheet: Omit<RealGameSent, 'by'>): Promise<Said> {
  sent.push(sheet);
  if (down) return null;
  const said = ((): Said => {
    if (gone.includes(sheet.draft)) return { stale: null };
    const there = games.find((g) => g.yours!.draft === sheet.draft) ?? (sheet.finished ? null : writing());
    if (there?.yours!.rev === sheet.rev) return { game: there };
    if (there && (there.yours!.rev !== sheet.was || (there.finished && !sheet.finished))) return { stale: there };
    const off = sheet.players.filter((p) => p.who && refuse[p.who] && !there?.players.some((q) => q.who === p.who));
    if (off.length) return { off: Object.fromEntries(off.map((p) => [p.id, refuse[p.who!]!])) };
    games = games.filter((g) => g !== there);
    const players = sheet.players.map((p) => ({ id: p.id, name: there?.players.find((q) => q.id === p.id)?.name ?? p.name, you: p.who === 'ada', handle: p.who, who: p.who }));
    const game = { id: there?.yours!.draft === sheet.draft ? there.id : `id-${sheet.rev}`, at: 1, yours: { draft: sheet.draft, rev: sheet.rev }, finished: sheet.finished, players, rounds: sheet.rounds };
    games.push(game);
    return { game };
  })();
  await held;
  if (!lost) return said;
  lost = false;
  return null;
}
/** Holds every answer from now on: returns the way to let them go. */
const hold = (): (() => void) => {
  let go = (): void => {};
  held = new Promise((r) => (go = r));
  return () => ((held = null), go());
};
/** Someone else's change to a game kept. */
const elsewhere = (g: RealGame, change: (g: RealGame) => void): void => {
  g.yours = { ...g.yours!, rev: `${g.yours!.rev}+` };
  change(g);
};
/** A window of the writer's, with the sheet being written up in it; `left`, what its browser has of it: not saved, and as it last was. */
interface Window {
  it: Saver;
  left: { sheet: RealSheet | null; game?: RealGame | null };
  close: () => void;
}
const keepsIn = (left: Window['left']): Keeps => ({
  take: async () => readSheet(JSON.parse(JSON.stringify(left.sheet ?? (left.game ? sheetOf(left.game) : null)))),
  keep: (sheet: RealSheet | null) => void ([left.sheet, left.game] = [sheet && owed(sheet) ? sheet : null, sheet?.game?.finished ? null : (sheet?.game ?? null)]),
});
const open = async (left: Window['left'] = { sheet: null }): Promise<Window> => {
  const it = saver({ post, keeps: keepsIn(left), read: async () => (down ? undefined : writing()) });
  const close = it.open();
  await settle(0);
  return { it, left, close };
};
/** What the sheet there says, its players by name. */
const says = ({ it }: Pick<Window, 'it'>): [string[], RealRounds] => [it.state.get().sheet.players.map((p) => p.name), it.state.get().sheet.rounds];
const write = ({ it }: Pick<Window, 'it'>, players: Player[], rounds: RealRounds): void => it.write({ players, rounds });
/** Scores written on the sheet, its players as they are. */
const scores = (w: Pick<Window, 'it'>, rounds: RealRounds): void => write(w, w.it.state.get().sheet.players, rounds);
const settle = (ms = SAVE_MS): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const kept = (): [string[], RealRounds, boolean][] => games.map((g) => [g.players.map((p) => p.who ?? p.name), g.rounds, g.finished]);

beforeEach(() => {
  vi.useFakeTimers();
  [games, sent, lost, down, held, refuse, gone] = [[], [], false, false, null, {}, []];
});
afterEach(() => void vi.useRealTimers());

describe('a real game being written', () => {
  it('is kept once it has been still a moment, each save made from the one before, and taken up where it was left', async () => {
    const a = await open();
    expect(sent).toEqual([]);
    write(a, [ADA, CY], []);
    write(a, [ADA, CY, BOB], [[1, 2, 3], [null, null, null]]);
    await settle();
    expect(kept()).toEqual([[['ada', 'Cy', 'bob'], [[1, 2, 3]], false]]);
    scores(a, [[1, 2, 4]]);
    await settle();
    expect(sent.map((s) => s.was)).toEqual([null, sent[0]!.rev]);
    expect(sent[1]!.players).toEqual([ADA, CY, BOB]);
    expect(changed(a.it.state.get().sheet)).toBe(false);
    const b = await open();
    expect(says(b)).toEqual([['Ada', 'Cy', 'Bob'], [[1, 2, 4]]]);
  });

  it('saved, stays as it is on the screen: a round emptied, wherever it is, is there still to be written on, and only what is sent is without it', async () => {
    for (const how of ['answered', 'answer lost', 'kept the same elsewhere'] as const) {
      for (const [emptied, left] of [[[[null, null], [12, -4]], [[12, -4]]], [[[7, null], [null, null], [12, -4]], [[7, null], [12, -4]]], [[[7, null], [null, null], [null, null]], [[7, null]]]] as [RealRounds, RealRounds][]) {
        [games, sent] = [[], []];
        const a = await open();
        write(a, [ADA, BOB], emptied.map((r, i) => (r.every((n) => n === null) ? [7 + i, null] : r)));
        await settle();
        const { copy } = a.it.state.get();
        lost = how === 'answer lost';
        if (how === 'kept the same elsewhere') elsewhere(games[0]!, (g) => (g.rounds = left));
        scores(a, emptied);
        await settle();
        if (how === 'answer lost') await settle(RETRY_MS);
        expect([how, says(a)[1], a.it.state.get().standing, a.it.state.get().copy]).toEqual([how, emptied, 'still', copy]);
        expect(kept()[0]![1]).toEqual(left);
        const again = emptied.map((r, i) => (i === 0 ? [9, r[1]!] : r));
        scores(a, again);
        await settle();
        expect(says(a)[1]).toEqual(again);
        expect(kept()[0]![1]).toEqual([[9, null], ...left.filter((r) => r[0] !== 7)]);
      }
    }
  });

  it('is another copy, none of its fields the same, only as another\'s sheet takes its place: not as it is saved, nor for a revision that says the same', async () => {
    const [a, b] = [await open(), await open()];
    write(a, [ADA, BOB], [[1, 2], [3, 4]]);
    await settle();
    await b.it.refresh();
    const { copy } = b.it.state.get();
    scores(b, [[1, 2], [null, null], [5, 6]]);
    await settle();
    games = structuredClone(games);
    elsewhere(games[0]!, () => {});
    await b.it.refresh();
    expect([b.it.state.get().copy, says(b)[1], b.it.state.get().sheet.game]).toEqual([copy, [[1, 2], [null, null], [5, 6]], games[0]]);
    games = structuredClone(games);
    elsewhere(games[0]!, (g) => (g.rounds = [[5, 6]]));
    await b.it.refresh();
    expect(says(b)[1]).toEqual([[5, 6]]);
    expect(b.it.state.get().copy).not.toBe(copy);
  });

  it('finished, is that game, and the next sheet a blank one; emptied, is that one still', async () => {
    const a = await open();
    write(a, [ADA, BOB], [[1, 2]]);
    await a.it.save(true);
    expect(a.it.state.get().kept).toBe(games[0]!.id);
    expect(kept()).toEqual([[['ada', 'bob'], [[1, 2]], true]]);
    const b = await open(a.left);
    expect(says(b)).toEqual([[], []]);
    write(b, [CY], []);
    await settle();
    write(b, [], []);
    await settle();
    expect(kept()[1]).toEqual([[], [], false]);
    expect((await open()).it.state.get().sheet.draft).toBe(games[1]!.yours!.draft);
  });

  it('emptied, its answer lost, and written on again, it is the same one: nothing deleted it', async () => {
    const a = await open();
    write(a, [ADA], [[1]]);
    await settle();
    lost = true;
    write(a, [], []);
    await settle();
    write(a, [BOB], [[78]]);
    await settle(RETRY_MS);
    await settle();
    expect([a.it.state.get().standing, kept(), games[0]!.yours!.draft]).toEqual(['still', [[['bob'], [[78]], false]], sent[0]!.draft]);
  });

  it('emptied elsewhere, there is nothing to choose between: it is written on that, the same one or another', async () => {
    for (const same of [true, false]) {
      [games, sent] = [[], []];
      const [a, b] = [await open(), await open()];
      write(a, [ADA], [[1]]);
      await settle();
      if (same) await b.it.refresh();
      write(a, [], []);
      await settle();
      write(b, [BOB], [[2]]);
      await settle();
      await settle();
      expect([b.it.state.get().standing, kept(), gone]).toEqual(['still', [[['bob'], [[2]], false]], []]);
    }
  });

  it('never kept, and chosen over one that is finished or deleted by then, it is kept: it was not what went', async () => {
    for (const finished of [true, false]) {
      games = [];
      const [a, b] = [await open(), await open()];
      write(a, [ADA, BOB], [[1, 2]]);
      await settle();
      write(b, [ADA], [[77]]);
      await settle();
      expect(b.it.state.get().standing).toEqual({ game: games[0] });
      if (finished) await a.it.save(true);
      else gone.push(games.pop()!.yours!.draft);
      b.it.pick(b.it.state.get().sheet);
      expect(b.left.sheet?.rounds).toEqual([[77]]);
      await settle(0);
      expect(b.it.state.get().standing).toBe('still');
      expect(kept()).toEqual([...(finished ? [[['ada', 'bob'], [[1, 2]], true]] : []), [['ada'], [[77]], false]]);
    }
  });

  it('kept over the one elsewhere, it is kept as it was shown: with whoever was shown as a guest, a guest', async () => {
    const a = await open();
    write(a, [ADA, BOB], [[1, 2]]);
    await settle();
    const b = await open();
    scores(a, [[1, 3]]);
    await settle();
    scores(b, [[1, 4]]);
    await settle();
    b.it.pick({ players: [ADA, { ...BOB, who: null }], rounds: [[1, 4]] });
    await settle(0);
    expect(kept()).toEqual([[['ada', 'Bob'], [[1, 4]], false]]);
  });

  it('left open with nothing of its own, takes up what was written elsewhere as it is back in front', async () => {
    const [a, b] = [await open(), await open()];
    write(a, [ADA, BOB], [[1, 2]]);
    await settle();
    await b.it.refresh();
    expect(says(b)).toEqual([['Ada', 'Bob'], [[1, 2]]]);
    scores(a, [[1, 2], [3, 4]]);
    await a.it.save(true);
    await b.it.refresh();
    expect(says(b)).toEqual([[], []]);
  });

  it('written on where it is old, it leaves the game finished elsewhere as it is, and asks: that one, or this in its place', async () => {
    for (const mine of [false, true]) {
      games = [];
      const a = await open();
      write(a, [ADA, BOB], [[1, 2]]);
      await settle();
      const b = await open();
      scores(a, [[1, 2], [10, 20]]);
      await a.it.save(true);
      scores(b, [[8, 2]]);
      await settle();
      expect(kept()).toEqual([[['ada', 'bob'], [[1, 2], [10, 20]], true]]);
      expect(b.it.state.get().standing).toEqual({ game: games[0] });
      expect(says(b)[1]).toEqual([[8, 2]]);
      // (Nothing is sent while it is asked.)
      const before = sent.length;
      await b.it.save();
      expect(sent).toHaveLength(before);
      b.it.pick(mine ? b.it.state.get().sheet : null);
      await settle(0);
      expect(b.it.state.get()).toMatchObject({ standing: 'still', kept: games[0]!.id });
      expect(kept()).toEqual([[['ada', 'bob'], mine ? [[8, 2]] : [[1, 2], [10, 20]], true]]);
    }
  });

  it('with no answer which game is being written, nothing is written before it is asked again, or said to be a new one; and that takes no other\'s place unasked', async () => {
    const a = await open();
    write(a, [ADA, BOB], [[1, 2], [3, 4]]);
    await settle();
    down = true;
    const b = await open();
    expect(b.it.state.get().standing).toBe('unread');
    write(b, [CY], []);
    expect(says(b)).toEqual([[], []]);
    b.it.fresh();
    write(b, [CY], []);
    await settle();
    expect(b.it.state.get().standing).toBe('failed');
    b.close();
    await settle(0);
    down = false;
    const later = await open(b.left);
    expect(kept()).toEqual([[['ada', 'bob'], [[1, 2], [3, 4]], false]]);
    expect(later.it.state.get().standing).toEqual({ game: games[0] });
    expect(says(later)).toEqual([['Cy'], []]);
    later.it.pick(later.it.state.get().sheet);
    await settle(0);
    expect(kept()).toEqual([[['Cy'], [], false]]);
    // (And the other way about: that one is taken up.)
    scores(a, [[1, 2], [3, 5]]);
    await settle();
    a.it.pick(null);
    expect(says(a)).toEqual([['Cy'], []]);
    down = true;
    const c = await open();
    down = false;
    await c.it.refresh();
    expect(says(c)).toEqual([['Cy'], []]);
  });

  it('is there to write on whether or not the server answers, saved as it was: come back to, reloaded, or its tab killed; and what is written then is kept on it as the line is back', async () => {
    for (const how of ['back', 'reload', 'killed'] as const) {
      games = [];
      const a = await open();
      write(a, [ADA, BOB], [[1, 2], [3, 4], [5, 6]]);
      await settle();
      const draft = games[0]!.yours!.draft;
      if (how !== 'killed') a.close();
      down = true;
      const b = how === 'back' ? { ...a, close: a.it.open() } : await open(a.left);
      await settle(0);
      expect([how, b.it.state.get().standing, says(b)]).toEqual([how, 'still', [['Ada', 'Bob'], [[1, 2], [3, 4], [5, 6]]]]);
      scores(b, [[1, 2], [3, 4], [5, 6], [7, 8]]);
      await settle();
      scores(b, [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]]);
      await settle(RETRY_MS);
      expect(b.it.state.get().standing).toBe('failed');
      down = false;
      await settle(RETRY_MS);
      await settle();
      expect([b.it.state.get().standing, kept(), games[0]!.yours!.draft]).toEqual(['still', [[['ada', 'bob'], [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]], false]], draft]);
    }
  });

  it('opened with no answer where it is old, it is asked about like any other once there is one', async () => {
    const a = await open();
    write(a, [ADA, BOB], [[1, 2]]);
    await settle();
    const old = structuredClone(a.left);
    scores(a, [[1, 2], [3, 4]]);
    await settle();
    down = true;
    const b = await open(structuredClone(old));
    scores(b, [[1, 2], [5, 5]]);
    await settle();
    down = false;
    await settle(RETRY_MS);
    expect(b.it.state.get()).toMatchObject({ standing: { game: games[0] }, sheet: { rounds: [[1, 2], [5, 5]] } });
    // (And with nothing written on it, what the server has is taken up as it answers.)
    expect(says(await open(structuredClone(old)))[1]).toEqual([[1, 2], [3, 4]]);
  });

  it('of two answers to what the server has, the last asked for is heard', async () => {
    const a = await open();
    write(a, [ADA], [[1]]);
    await settle();
    const first = structuredClone(writing());
    scores(a, [[2]]);
    await settle();
    const answers: ((g: RealGame | null) => void)[] = [];
    const left = structuredClone(a.left);
    const it = saver({ post, keeps: keepsIn({ ...left, game: first }), read: () => new Promise((r) => answers.push(r)) });
    it.open()();
    it.open();
    await settle(0);
    void it.refresh();
    answers.at(0)!(first && { ...first, yours: { ...first.yours!, rev: 'older' } });
    answers.at(-1)!(writing());
    await settle(0);
    expect(says({ it })[1]).toEqual([[2]]);
  });

  it('Finish pressed while a save is out is gone on with through a reload', async () => {
    const left: Window['left'] = { sheet: null };
    const a = saver({ post: () => new Promise(() => {}), keeps: keepsIn(left), read: async () => null }); // (gone before it is answered)
    a.open();
    await settle(0);
    write({ it: a }, [ADA, BOB], [[1, 3]]);
    await settle();
    void a.save(true);
    const b = await open(JSON.parse(JSON.stringify(left)) as Window['left']);
    expect([kept(), b.it.state.get().kept, b.left.sheet]).toEqual([[[['ada', 'bob'], [[1, 3]], true]], games[0]!.id, null]);
  });

  it('deleted elsewhere and written on here, it is deleted: nothing more is sent or kept of it', async () => {
    const a = await open();
    write(a, [ADA, BOB], [[1, 2]]);
    await settle();
    gone = [games.pop()!.yours!.draft];
    scores(a, [[1, 3]]);
    await settle();
    expect([a.it.state.get().standing, a.left.sheet, games]).toEqual(['deleted', null, []]);
    scores(a, [[1, 4]]);
    await a.it.save(true);
    expect([sent.length, says(a)[1]]).toEqual([2, [[1, 3]]]);
  });

  it('is said to be kept only as it is kept: an answer lost, and it changed elsewhere before it is sent again, it asks, though it is written back as it was before', async () => {
    const a = await open();
    write(a, [ADA, BOB], [[1, 2]]);
    await settle();
    lost = true;
    scores(a, [[8, 2]]);
    await settle();
    elsewhere(games[0]!, (g) => (g.rounds = [[8, 9]]));
    scores(a, [[1, 2]]);
    await settle(RETRY_MS);
    expect(a.it.state.get()).toMatchObject({ standing: { game: { rounds: [[8, 9]] } }, sheet: { rounds: [[1, 2]] } });
    // (And through a reload.)
    const b = await open(a.left);
    expect(b.it.state.get()).toMatchObject({ standing: { game: { rounds: [[8, 9]] } }, sheet: { rounds: [[1, 2]] } });
    b.it.pick(b.it.state.get().sheet);
    await settle(0);
    expect([kept(), b.it.state.get().standing, b.left.sheet]).toEqual([[[['ada', 'bob'], [[1, 2]], false]], 'still', null]);
  });

  it('who was said here to be someone is not changed for who they are elsewhere: it asks, and Here is whole', async () => {
    const a = await open();
    lost = true;
    write(a, [ADA, CY], [[1, 19]]);
    await settle();
    write(a, [ADA, { ...CY, who: 'bob' }], [[1, 19]]);
    elsewhere(games[0]!, (g) => Object.assign(g, { finished: true, players: [g.players[0], { ...g.players[1], who: 'drew', handle: 'drew' }] }));
    await settle(RETRY_MS);
    expect(a.it.state.get()).toMatchObject({ standing: { game: games[0] }, sheet: { players: [ADA, { id: 'c', who: 'bob' }] } });
    a.it.pick(a.it.state.get().sheet);
    await settle(0);
    expect(kept()).toEqual([[['ada', 'bob'], [[1, 19]], true]]);
  });

  it('come back to after a first asking answered late, it has what was written since', async () => {
    const a = await open();
    write(a, [ADA], [[1]]);
    await settle();
    let go = (): void => {};
    const left = { sheet: null as RealSheet | null };
    const it = saver({ post, keeps: keepsIn(left), read: () => new Promise((r) => (go = () => r(structuredClone(writing())))) });
    it.open()();
    it.open();
    await settle(0);
    go();
    await settle(0);
    write({ it }, [ADA], [[7]]);
    go();
    await settle(0);
    expect([says({ it })[1], left.sheet?.rounds]).toEqual([[[7]], [[7]]]);
  });

  it('an answer lost is of no matter: the same is sent again, and what was written since after it, through a reload too', async () => {
    const a = await open();
    lost = true;
    write(a, [ADA, BOB], [[1, 2]]);
    await settle();
    expect(a.it.state.get().standing).toBe('failed');
    // (The columns change places meanwhile with someone taken out: each is still whose it was.)
    write(a, [BOB, CY], [[2, 9]]);
    const b = await open(a.left);
    await settle();
    expect(sent[1]).toEqual(sent[0]);
    expect(sent.at(-1)!.players).toEqual([BOB, CY]);
    expect(kept()).toEqual([[['bob', 'Cy'], [[2, 9]], false]]);
    expect(b.it.state.get().standing).toBe('still');
  });

  it('asked to be finished, it is as it was seen then: not written on before that is answered, through a reload too', async () => {
    const a = await open();
    write(a, [ADA, BOB], [[2, 3]]);
    down = true;
    await a.it.save(true);
    expect(a.it.state.get()).toMatchObject({ standing: 'failed', sheet: { finish: true } });
    scores(a, []);
    expect(says(a)[1]).toEqual([[2, 3]]);
    a.close();
    await settle(0);
    const b = await open(a.left);
    expect(b.it.state.get().sheet.finish).toBe(true);
    down = false;
    await settle(RETRY_MS);
    expect(b.it.state.get().kept).toBe(games[0]!.id);
    expect([kept(), b.left.sheet]).toEqual([[[['ada', 'bob'], [[2, 3]], true]], null]);
  });

  it('those it is refused for are guests, in every window, their scores as they were; and it is not finished unseen, asked for before that was heard or after', async () => {
    for (const first of [true, false]) {
      games = [];
      refuse = { bob: 'Bob' };
      const a = await open();
      const go = hold();
      write(a, [ADA, BOB], [[7, 19]]);
      if (!first) await settle(); // (the autosave is on its way)
      const done = a.it.save(true);
      go();
      await done;
      expect(a.it.state.get()).toMatchObject({ kept: null, standing: 'refused', sheet: { finish: false, players: [ADA, { id: 'b', name: 'Bob', who: null }] } });
      a.close();
      await settle(0);
      expect([kept(), a.left.sheet]).toEqual([[[['ada', 'Bob'], [[7, 19]], false]], null]);
      const b = await open();
      expect(says(b)).toEqual([['Ada', 'Bob'], [[7, 19]]]);
      expect(b.it.state.get().sheet.players[1]!.who).toBeNull();
      await b.it.save(true);
      expect(kept()[0]![2]).toBe(true);
    }
  });
});

describe('a finished real game edited', () => {
  const player = (p: Player) => ({ ...p, you: p.who === 'ada', handle: p.who });
  const game: RealGame = { id: 'g', at: 1, yours: { draft: 'd', rev: 'r' }, finished: true, players: [ADA, BOB, CY].map(player), rounds: [[1, 2, 3]] };
  const edit = () => {
    const it = saver({ post, start: sheetOf(game) });
    return { it, close: it.open() };
  };
  beforeEach(() => void (games = [structuredClone(game)]));

  it('is sent only as it is saved, and unchanged, not at all; left, it is as it was', async () => {
    const a = edit();
    scores(a, [[1, 2, 4]]);
    a.close();
    await settle(RETRY_MS);
    expect(sent).toEqual([]);
    const b = edit();
    expect(says(b)[1]).toEqual([[1, 2, 3]]);
    await b.it.save(true);
    expect([sent, b.it.state.get().kept]).toEqual([[], 'g']);
  });

  it('keeps what was written through a save refused or not heard, and is sent again only while it is up', async () => {
    const a = edit();
    refuse = { drew: 'Drew' };
    write(a, [ADA, BOB, CY, { id: 'd', name: 'Drew', who: 'drew' }], [[1, 2, 4, 5]]);
    await a.it.save(true);
    expect(a.it.state.get()).toMatchObject({ standing: 'refused', kept: null, sheet: { players: [ADA, BOB, CY, { name: 'Drew', who: null }], rounds: [[1, 2, 4, 5]] } });
    down = true;
    await a.it.save(true);
    expect(a.it.state.get()).toMatchObject({ standing: 'failed', sheet: { finish: true, rounds: [[1, 2, 4, 5]] } });
    a.close();
    const before = sent.length;
    await settle(RETRY_MS * 2);
    expect(sent).toHaveLength(before);
    down = false;
    a.it.open();
    await settle(0);
    expect([a.it.state.get().kept, kept()]).toEqual(['g', [[['ada', 'bob', 'Cy', 'Drew'], [[1, 2, 4, 5]], true]]]);
  });

  it('keeps a round emptied where it is, through a save refused or not heard', async () => {
    const a = edit();
    const rounds = [[null, null, null, null], [1, 2, 4, 5], [null, null, null, null], [null, null, null, null]];
    refuse = { drew: 'Drew' };
    write(a, [ADA, BOB, CY, { id: 'd', name: 'Drew', who: 'drew' }], rounds);
    await a.it.save(true);
    expect([a.it.state.get().standing, says(a)[1]]).toEqual(['refused', rounds]);
    down = true;
    await a.it.save(true);
    expect([a.it.state.get().standing, says(a)[1]]).toEqual(['failed', rounds]);
    down = false;
    await a.it.save();
    expect([a.it.state.get().kept, games[0]!.rounds]).toEqual(['g', [[1, 2, 4, 5]]]);
  });

  it('changed elsewhere since, asks which: this one is kept as it is here, or that one as it is there', async () => {
    for (const mine of [true, false]) {
      games = [structuredClone(game)];
      const a = edit();
      scores(a, [[1, 2, 8]]);
      // (Bob takes himself off it, and Cy is found to be someone.)
      elsewhere(games[0]!, (g) => (g.players = [player(ADA), player({ ...BOB, who: null }), player({ ...CY, who: 'cyrus' })]));
      await a.it.save(true);
      expect(a.it.state.get()).toMatchObject({ standing: { game: games[0] }, sheet: { players: [ADA, BOB, CY], rounds: [[1, 2, 8]] } });
      a.it.pick(mine ? a.it.state.get().sheet : null);
      await settle(0);
      expect(kept()).toEqual([mine ? [['ada', 'bob', 'Cy'], [[1, 2, 8]], true] : [['ada', 'Bob', 'cyrus'], [[1, 2, 3]], true]]);
      expect(a.it.state.get().kept).toBe('g');
    }
  });

  it('deleted elsewhere since, is deleted', async () => {
    const a = edit();
    scores(a, [[1, 2, 4]]);
    gone = [games.pop()!.yours!.draft];
    await a.it.save(true);
    await a.it.save(true);
    expect([games, sent.length, a.it.state.get().standing]).toEqual([[], 1, 'deleted']);
  });
});

describe('a sheet kept in a browser', () => {
  it('is read as it was; from before columns had ids, its players are guests, and what the server had then is the server\'s', () => {
    const sheet: RealSheet = { ...blank(), players: [ADA, CY], rounds: [[1, null]] };
    expect(readSheet(JSON.parse(JSON.stringify(sheet)))).toEqual(sheet);
    const old = { id: 'd', players: [{ name: 'Ada', handle: 'ada' }, { name: 'Cy' }], rounds: [[1, null]] };
    expect(readSheet({ ...old, saved: true })).toBeNull();
    expect(readSheet({ ...old, saved: false })).toEqual({ draft: 'd', game: null, players: [{ id: expect.any(String), name: 'Ada', who: null }, { id: expect.any(String), name: 'Cy', who: null }], rounds: [[1, null]], sent: null, finish: false });
    for (const not of [null, 7, {}, { ...sheet, rounds: [[1]] }, { ...sheet, players: [null] }, { ...sheet, players: [{ name: 'Ada' }, CY] }, { ...sheet, draft: undefined }, { ...sheet, game: { id: 'g' } }, { ...sheet, sent: {} }]) expect(readSheet(not)).toBeNull();
  });
  it('a game\'s sheet says no more than the game', () => {
    const game: RealGame = { id: 'g', at: 1, yours: { draft: 'd', rev: 'r' }, finished: false, players: [{ ...ADA, you: true, handle: 'ada' }], rounds: [[4]] };
    expect(changed(sheetOf(game))).toBe(false);
    expect(writtenOf(game)).toEqual({ players: [{ ...ADA, you: true, handle: 'ada' }], rounds: [[4]] });
  });
});
