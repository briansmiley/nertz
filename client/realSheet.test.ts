// A real game's sheet, kept through a server played here: two windows of one writer at once, answers lost, and what is
// written meanwhile. The server's half of it is tested in server/real.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealGame, RealGameSent, RealOff, RealRounds } from '../shared/types';
import { blank, changed, onto, readSheet, RETRY_MS, SAVE_MS, saver, sheetOf, writtenOf, type Player, type RealSheet, type Said, type Saver, type Written } from './realSheet';

const ADA: Player = { id: 'a', name: 'Ada', who: 'ada' };
const BOB: Player = { id: 'b', name: 'Bob', who: 'bob' };
const CY: Player = { id: 'c', name: 'Cy', who: null };

/** The server, as far as one writer's games go (server/rounds.ts `saveReal`, in its order): `lost`, the next answer is not heard; `down`, nor is the next asking; `held`, none is before it is let go; `refuse`, who a game cannot be kept with. */
let games: RealGame[];
let lost: boolean, down: boolean;
let held: Promise<void> | null;
let refuse: Record<string, RealOff>;
let sent: Omit<RealGameSent, 'by'>[];
const writing = (): RealGame | null => games.find((g) => !g.finished) ?? null;
async function post(sheet: Omit<RealGameSent, 'by'>): Promise<Said> {
  sent.push(sheet);
  if (down) return null;
  const said = ((): Said => {
    const there = games.find((g) => g.yours!.draft === sheet.draft) ?? (sheet.finished ? null : writing());
    if (there?.yours!.rev === sheet.rev) return { game: there };
    if ((there?.yours!.rev ?? null) !== sheet.was || (there?.finished && !sheet.finished)) return { stale: there };
    const off = sheet.players.filter((p) => p.who && refuse[p.who] && !there?.players.some((q) => q.who === p.who));
    if (off.length) return { off: Object.fromEntries(off.map((p) => [p.id, refuse[p.who!]!])) };
    games = games.filter((g) => g !== there);
    if (!sheet.players.length) return { game: null };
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
/** A window of the writer's, with the sheet being written up in it; `left`, what its browser has of it. */
interface Window {
  it: Saver;
  left: { sheet: RealSheet | null };
  close: () => void;
}
const keepsIn = (left: Window['left']) => ({ take: async () => readSheet(JSON.parse(JSON.stringify(left.sheet))), keep: (sheet: RealSheet | null) => void (left.sheet = sheet) });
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
  [games, sent, lost, down, held, refuse] = [[], [], false, false, null, {}];
});
afterEach(() => void vi.useRealTimers());

describe('a real game being written', () => {
  it('is kept once it has been still a moment, each save made from the one before, and taken up where it was left', async () => {
    const a = await open();
    await settle(0);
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
    await settle(0);
    expect(says(b)).toEqual([['Ada', 'Cy', 'Bob'], [[1, 2, 4]]]);
  });

  it('finished, is that game, and the next sheet a blank one; emptied, is none', async () => {
    const a = await open();
    write(a, [ADA, BOB], [[1, 2]]);
    await a.it.save(true);
    expect(a.it.state.get().kept).toBe(games[0]!.id);
    expect(kept()).toEqual([[['ada', 'bob'], [[1, 2]], true]]);
    const b = await open(a.left);
    await settle(0);
    expect(says(b)).toEqual([[], []]);
    write(b, [CY], []);
    await settle();
    write(b, [], []);
    await settle();
    expect(kept()).toHaveLength(1);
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
      await settle(0);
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
      b.it.pick(mine);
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
    later.it.pick(true);
    await settle(0);
    expect(kept()).toEqual([[['Cy'], [], false]]);
    // (And the other way about: that one is taken up.)
    scores(a, [[1, 2], [3, 5]]);
    await settle();
    a.it.pick(false);
    expect(says(a)).toEqual([['Cy'], []]);
    down = true;
    const c = await open();
    down = false;
    await c.it.refresh();
    expect(says(c)).toEqual([['Cy'], []]);
  });

  it('deleted elsewhere and written on here, it is a game still', async () => {
    const a = await open();
    write(a, [ADA, BOB], [[1, 2]]);
    await settle();
    games = [];
    scores(a, [[1, 3]]);
    await settle();
    expect(kept()).toEqual([[['ada', 'bob'], [[1, 3]], false]]);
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
    await settle(0);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]!.players).toEqual([BOB, CY]);
    expect(kept()).toEqual([[['bob', 'Cy'], [[2, 9]], false]]);
    expect(b.it.state.get().standing).toBe('still');
  });

  it('with no answer it is sent again until there is one, while it is up', async () => {
    const a = await open();
    down = true;
    write(a, [ADA], []);
    await settle();
    await settle(RETRY_MS);
    expect(sent).toHaveLength(2);
    a.close();
    await settle(0);
    const before = sent.length;
    await settle(RETRY_MS * 2);
    expect(sent).toHaveLength(before);
  });

  it('asked to be finished, it is as it was seen then: not written on before that is answered, through a reload too', async () => {
    const a = await open();
    write(a, [ADA, BOB], [[2, 3]]);
    down = true;
    await a.it.save(true);
    expect(a.it.state.get()).toMatchObject({ standing: 'failed', finishing: true });
    scores(a, []);
    expect(says(a)[1]).toEqual([[2, 3]]);
    a.close();
    await settle(0);
    const b = await open(a.left);
    expect(b.it.state.get().finishing).toBe(true);
    down = false;
    await settle(RETRY_MS);
    expect(b.it.state.get().kept).toBe(games[0]!.id);
    expect([kept(), b.left.sheet]).toEqual([[[['ada', 'bob'], [[2, 3]], true]], null]);
  });

  it('is kept without those it is refused for: guests for now, their scores as they were, and not finished unseen, asked for before that was heard or after', async () => {
    for (const first of [true, false]) {
      games = [];
      refuse = { bob: 'lost' };
      const a = await open();
      const go = hold();
      write(a, [ADA, BOB], [[7, 19]]);
      if (!first) await settle(); // (the autosave is on its way)
      const done = a.it.save(true);
      go();
      await done;
      await settle();
      expect(a.it.state.get()).toMatchObject({ kept: null, finishing: false, standing: 'still' });
      expect(a.it.state.get().sheet.players).toMatchObject([ADA, { id: 'b', name: 'Bob', who: null, off: 'lost' }]);
      expect(kept()).toEqual([[['ada', 'Bob'], [[7, 19]], false]]);
      // It is said through a reload, though the server has it all, until it is settled: they are a guest, or someone.
      const b = await open(a.left);
      expect(b.it.state.get().sheet.players[1]).toMatchObject({ who: null, off: 'lost' });
      refuse = {};
      write(b, [ADA, first ? { ...BOB, who: null } : BOB], [[7, 19]]);
      await settle();
      expect(b.left.sheet).toBeNull();
      expect(kept()[0]![0]).toEqual(['ada', first ? 'Bob' : 'bob']);
    }
  });

  it('a save taken, its answer lost, is no refusal, whoever in it can no longer be found', async () => {
    const a = await open();
    lost = true;
    write(a, [ADA, BOB], [[1, 2]]);
    await settle();
    refuse = { bob: 'lost' };
    await settle(RETRY_MS);
    expect(a.it.state.get()).toMatchObject({ standing: 'still', sheet: { players: [ADA, BOB] } });
    expect(kept()).toEqual([[['ada', 'bob'], [[1, 2]], false]]);
  });
});

describe('a finished real game edited', () => {
  const player = (p: Player) => ({ ...p, you: p.who === 'ada', handle: p.who });
  const game: RealGame = { id: 'g', at: 1, yours: { draft: 'd', rev: 'r' }, finished: true, players: [ADA, BOB, CY].map(player), rounds: [[1, 2, 3]] };
  const edit = (left: Window['left'] = { sheet: null }) => {
    const it = saver({ post, keeps: keepsIn(left), start: left.sheet ?? sheetOf(game) });
    return { it, left, close: it.open() };
  };
  beforeEach(() => void (games = [structuredClone(game)]));

  it('is sent only as it is saved, and unchanged, not at all; given up, nothing is left of it', async () => {
    const a = edit();
    scores(a, [[1, 2, 4]]);
    a.close();
    await settle(RETRY_MS);
    expect(sent).toEqual([]);
    // (Reloaded, it is there still.)
    const again = edit(a.left);
    expect(says(again)[1]).toEqual([[1, 2, 4]]);
    await again.it.save(true);
    expect([kept()[0]![1], again.it.state.get().kept, again.left.sheet]).toEqual([[[1, 2, 4]], 'g', null]);
    sent = [];
    games = [structuredClone(game)];
    const b = edit();
    await b.it.save(true);
    expect([sent, b.it.state.get().kept]).toEqual([[], 'g']);
    const c = edit();
    scores(c, [[5, 5, 5]]);
    const go = hold();
    down = true;
    void c.it.save(true);
    c.it.letGo();
    go();
    await settle(RETRY_MS);
    expect(c.left.sheet).toBeNull();
  });

  it('saved with no answer, it is sent again once it is come back to', async () => {
    const a = edit();
    down = true;
    scores(a, [[1, 2, 4]]);
    await a.it.save(true);
    a.close();
    down = false;
    const b = edit(a.left);
    await settle(0);
    expect([b.it.state.get().kept, kept()[0]![1]]).toEqual(['g', [[1, 2, 4]]]);
  });

  it('changed elsewhere since, asks, and again after a reload; kept all the same, who is who is as it is there, but where it was said here', async () => {
    const DREW: Player = { id: 'd', name: 'Drew', who: 'drew' };
    games[0]!.players.push(player(DREW));
    games[0]!.rounds = [[1, 2, 3, 4]];
    const a = edit({ sheet: sheetOf(structuredClone(games[0]!)) });
    scores(a, [[1, 2, 8, 4]]);
    // Bob takes himself off it, Drew's account goes, and Cy is found to be someone.
    elsewhere(games[0]!, (g) => {
      g.players = [player(ADA), player({ ...BOB, who: null }), player({ ...CY, who: 'cyrus' }), player({ id: 'd', name: '—', who: null })];
    });
    await a.it.save(true);
    expect(a.it.state.get().standing).toEqual({ game: games[0] });
    const b = edit(a.left);
    await b.it.save(true);
    expect(b.it.state.get().standing).toEqual({ game: games[0] });
    b.it.pick(true);
    await settle(0);
    expect(kept()).toEqual([[['ada', 'Bob', 'cyrus', '—'], [[1, 2, 8, 4]], true]]);
  });

  it('who was said here to be someone is, and is in no other column for being put in one elsewhere', () => {
    const s = { ...sheetOf(game), players: [ADA, BOB, { ...CY, who: 'cyrus' }] };
    const there = { ...game, players: [player({ ...ADA, who: 'cyrus' }), player({ ...BOB, name: 'Bo' }), player(CY)] };
    expect(onto(s, there).players.map((p) => [p.name, p.who])).toEqual([['Ada', null], ['Bo', 'bob'], ['Cy', 'cyrus']]);
  });

  it('deleted elsewhere since, is not made again before it is said to be kept; and someone gone by then leaves no name', async () => {
    const a = edit();
    scores(a, [[1, 2, 4]]);
    games = [];
    await a.it.save(true);
    expect([games, a.it.state.get().standing]).toEqual([[], { game: null }]);
    refuse = { bob: 'gone' };
    a.it.pick(true);
    await settle(0);
    expect(a.it.state.get().sheet.players[1]).toMatchObject({ name: '—', who: null, off: 'gone' });
    await a.it.save(true);
    expect(kept()).toEqual([[['ada', '—', 'Cy'], [[1, 2, 4]], true]]);
  });
});

describe('a sheet kept in a browser', () => {
  it('is read as it was; from before columns had ids, its players are guests to be found again, and what the server had then is the server\'s', () => {
    const written: Written = { players: [ADA, { ...CY, off: 'lost' }], rounds: [[1, null]] };
    const sheet: RealSheet = { ...blank(), ...written };
    expect(readSheet(JSON.parse(JSON.stringify(sheet)))).toEqual(sheet);
    const old = { id: 'd', players: [{ name: 'Ada', handle: 'ada' }, { name: 'Cy' }], rounds: [[1, null]] };
    expect(readSheet({ ...old, saved: true })).toBeNull();
    expect(readSheet({ ...old, saved: false })).toEqual({ draft: 'd', game: null, players: [{ id: expect.any(String), name: 'Ada', who: null, off: 'lost' }, { id: expect.any(String), name: 'Cy', who: null }], rounds: [[1, null]], sent: null });
    for (const not of [null, 7, {}, { ...sheet, rounds: [[1]] }, { ...sheet, players: [null] }, { ...sheet, players: [{ name: 'Ada' }, CY] }, { ...sheet, draft: undefined }, { ...sheet, game: { id: 'g' } }, { ...sheet, sent: {} }]) expect(readSheet(not)).toBeNull();
  });
  it('a game\'s sheet says no more than the game', () => {
    const game: RealGame = { id: 'g', at: 1, yours: { draft: 'd', rev: 'r' }, finished: false, players: [{ ...ADA, you: true, handle: 'ada' }], rounds: [[4]] };
    expect(changed(sheetOf(game))).toBe(false);
    expect(writtenOf(game)).toEqual({ players: [{ ...ADA, you: true, handle: 'ada' }], rounds: [[4]] });
  });
});
