// A real game's sheet, kept through a server played here: two windows of one writer at once, answers lost, and what is
// written meanwhile. The server's half of it is tested in server/real.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealGame, RealGameSent, RealRounds } from '../shared/types';
import { blank, changed, readSheet, RETRY_MS, SAVE_MS, saver, sheetOf, writtenOf, type Player, type RealSheet, type Said, type Saver, type Written } from './realSheet';

const ADA = { name: 'Ada', handle: 'ada' };
const BOB = { name: 'Bob', handle: 'bob' };
const CY = { name: 'Cy' };

/** The server, as far as one writer's games go (server/rounds.ts `saveReal`): `lost`, the next answer is not heard; `down`, nor is the next asking. */
let games: RealGame[];
let lost: boolean, down: boolean;
let refuse: string | null;
let sent: Omit<RealGameSent, 'by'>[];
const writing = (): RealGame | null => games.find((g) => !g.finished) ?? null;
async function post(sheet: Omit<RealGameSent, 'by'>): Promise<Said> {
  sent.push(sheet);
  if (down) return null;
  const said = ((): Said => {
    const there = games.find((g) => g.yours!.draft === sheet.draft) ?? (sheet.finished ? null : writing());
    if (there?.yours!.rev === sheet.rev) return { game: there };
    if ((there?.yours!.rev ?? null) !== sheet.was || (there?.finished && !sheet.finished)) return { stale: there };
    const player = sheet.players.findIndex((p) => p.handle === refuse && p.handle);
    if (player >= 0) return { player };
    games = games.filter((g) => g !== there);
    if (!sheet.players.length) return { game: null };
    const players = sheet.players.map((p) => ({ name: p.name, you: false, handle: p.handle ?? (p.seat !== undefined ? there!.players[p.seat]!.handle : null) }));
    const game = { id: there?.yours!.draft === sheet.draft ? there.id : `id-${sheet.rev}`, at: 1, yours: { draft: sheet.draft, rev: sheet.rev }, finished: sheet.finished, players, rounds: sheet.rounds };
    games.push(game);
    return { game };
  })();
  if (!lost) return said;
  lost = false;
  return null;
}
/** A window of the writer's, with the sheet being written up in it; `keeps`, what its browser has. */
interface Window {
  it: Saver;
  keeps: { sheet: RealSheet | null };
  close: () => void;
}
const open = (keeps: Window['keeps'] = { sheet: null }): Window => {
  const it = saver(readSheet(JSON.parse(JSON.stringify(keeps.sheet))) ?? blank(), post, { read: async () => (down ? undefined : writing()), keep: (sheet) => void (keeps.sheet = sheet) });
  return { it, keeps, close: it.open() };
};
/** What the sheet there says, its players by name. */
const says = ({ it }: Window): [string[], RealRounds] => [it.state.get().sheet.players.map((p) => p.name), it.state.get().sheet.rounds];
const write = ({ it }: Window, players: Player[], rounds: RealRounds): void => it.write({ players, rounds });
/** Scores written on the sheet, its players as they are. */
const scores = (w: Window, rounds: RealRounds): void => write(w, w.it.state.get().sheet.players, rounds);
const settle = (ms = SAVE_MS): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const kept = (): [string[], RealRounds, boolean][] => games.map((g) => [g.players.map((p) => p.handle ?? p.name), g.rounds, g.finished]);

beforeEach(() => {
  vi.useFakeTimers();
  [games, sent, lost, down, refuse] = [[], [], false, false, null];
});
afterEach(() => void vi.useRealTimers());

describe('a real game being written', () => {
  it('is kept once it has been still a moment, each save made from the one before, and taken up where it was left', async () => {
    const a = open();
    await settle(0);
    expect(sent).toEqual([]);
    write(a, [ADA, CY], []);
    write(a, [ADA, CY, BOB], [[1, 2, 3], [null, null, null]]);
    await settle();
    expect(kept()).toEqual([[['ada', 'Cy', 'bob'], [[1, 2, 3]], false]]);
    scores(a, [[1, 2, 4]]);
    await settle();
    expect(sent.map((s) => s.was)).toEqual([null, sent[0]!.rev]);
    expect(sent[1]!.players).toEqual([{ name: 'Ada', seat: 0 }, { name: 'Cy', seat: 1 }, { name: 'Bob', seat: 2 }]);
    expect(changed(a.it.state.get().sheet)).toBe(false);
    const b = open();
    await settle(0);
    expect(says(b)).toEqual([['Ada', 'Cy', 'Bob'], [[1, 2, 4]]]);
  });

  it('finished, is that game, and the next sheet a blank one; emptied, is none', async () => {
    const a = open();
    write(a, [ADA, BOB], [[1, 2]]);
    await a.it.save(true);
    expect(a.it.state.get().kept).toBe(games[0]!.id);
    expect(kept()).toEqual([[['ada', 'bob'], [[1, 2]], true]]);
    const b = open(a.keeps);
    await settle(0);
    expect(says(b)).toEqual([[], []]);
    write(b, [CY], []);
    await settle();
    write(b, [], []);
    await settle();
    expect(kept()).toHaveLength(1);
  });

  it('left open with nothing of its own, takes up what was written elsewhere as it is back in front', async () => {
    const [a, b] = [open(), open()];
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
      const a = open();
      write(a, [ADA, BOB], [[1, 2]]);
      await settle();
      const b = open();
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

  it('begun before the one being written is heard of, or never sent and come back to later, it does not take that one\'s place unasked', async () => {
    const a = open();
    write(a, [ADA, BOB], [[1, 2], [3, 4]]);
    await settle();
    down = true;
    const b = open();
    write(b, [CY], []);
    await settle();
    expect(b.it.state.get().standing).toBe('failed');
    b.close();
    await settle(0);
    down = false;
    const later = open(b.keeps);
    await settle(0);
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
  });

  it('deleted elsewhere and written on here, it is a game still', async () => {
    const a = open();
    write(a, [ADA, BOB], [[1, 2]]);
    await settle();
    games = [];
    scores(a, [[1, 3]]);
    await settle();
    expect(kept()).toEqual([[['ada', 'bob'], [[1, 3]], false]]);
  });

  it('an answer lost is of no matter: the same is sent again, and what was written since after it, through a reload too', async () => {
    const a = open();
    lost = true;
    write(a, [ADA, BOB], [[1, 2]]);
    await settle();
    expect(a.it.state.get().standing).toBe('failed');
    // (The columns change places meanwhile with someone taken out: each is still whose it was.)
    write(a, [a.it.state.get().sheet.players[1]!, CY], [[2, 9]]);
    const b = open(a.keeps);
    await settle(0);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]!.players).toEqual([{ name: 'Bob', seat: 1 }, { name: 'Cy' }]);
    expect(kept()).toEqual([[['bob', 'Cy'], [[2, 9]], false]]);
    expect(b.it.state.get().standing).toBe('still');
  });

  it('with no answer it is sent again until there is one, Finish too, while it is up', async () => {
    const a = open();
    down = true;
    write(a, [ADA, BOB], [[1, 2]]);
    await a.it.save(true);
    await settle(RETRY_MS);
    expect(sent).toHaveLength(2);
    down = false;
    await settle(RETRY_MS);
    expect(a.it.state.get().kept).toBe(games[0]!.id);
    const b = open();
    down = true;
    write(b, [ADA], []);
    await settle();
    b.close();
    await settle(0);
    const before = sent.length;
    await settle(RETRY_MS * 2);
    expect(sent).toHaveLength(before);
  });

  it('is kept without a player it is refused for: a guest for now, their scores as they were, and not finished unseen', async () => {
    const a = open();
    refuse = 'bob';
    write(a, [ADA, BOB], [[1, 2]]);
    await a.it.save(true);
    expect(a.it.state.get().sheet.players).toMatchObject([{ name: 'Ada', handle: 'ada' }, { name: 'Bob', off: 'lost' }]);
    expect(a.it.state.get().kept).toBeNull();
    await settle();
    expect(kept()).toEqual([[['ada', 'Bob'], [[1, 2]], false]]);
    expect(a.it.state.get().sheet.players[1]).toMatchObject({ off: 'lost' }); // (said still, once it is kept)
  });
});

describe('a finished real game edited', () => {
  const game: RealGame = { id: 'g', at: 1, yours: { draft: 'd', rev: 'r' }, finished: true, players: [{ name: 'Ada', you: true, handle: 'ada' }, { name: 'Bob', you: false, handle: 'bob' }, { name: 'Cy', you: false, handle: null }], rounds: [[1, 2, 3]] };
  const edit = (): Saver => saver(sheetOf(game), post);
  const on = (s: Saver, rounds: RealRounds): void => s.write({ players: s.state.get().sheet.players, rounds });
  beforeEach(() => void (games = [structuredClone(game)]));

  it('is sent only as it is saved, and unchanged, not at all', async () => {
    const a = edit();
    on(a, [[1, 2, 4]]);
    await settle(RETRY_MS);
    expect(sent).toEqual([]);
    await a.save(true);
    expect([kept()[0]![1], a.state.get().kept]).toEqual([[[1, 2, 4]], 'g']);
    sent = [];
    games = [structuredClone(game)];
    const b = edit();
    await b.save(true);
    expect([sent, b.state.get().kept]).toEqual([[], 'g']);
  });

  it('changed elsewhere since, asks; kept all the same, whoever was taken off it meanwhile is a guest', async () => {
    const a = edit();
    on(a, [[1, 2, 4]]);
    games[0]!.yours!.rev = 'r2';
    games[0]!.players[1]!.handle = null;
    await a.save(true);
    expect(a.state.get().standing).toEqual({ game: games[0] });
    a.pick(true);
    await settle(0);
    expect(kept()).toEqual([[['ada', 'Bob', 'Cy'], [[1, 2, 4]], true]]);
  });

  it('deleted elsewhere since, is not made again before it is said to be kept', async () => {
    const a = edit();
    on(a, [[1, 2, 4]]);
    games = [];
    await a.save(true);
    expect([games, a.state.get().standing]).toEqual([[], { game: null }]);
    a.pick(true);
    await settle(0);
    expect(kept()).toEqual([[['ada', 'bob', 'Cy'], [[1, 2, 4]], true]]);
  });
});

describe('a sheet kept in a browser', () => {
  it('is read as it was, and from before it had its game: what the server had then is the server\'s, and the rest is here', () => {
    const written: Written = { players: [ADA, CY], rounds: [[1, null]] };
    const sheet: RealSheet = { ...blank(), ...written };
    expect(readSheet(JSON.parse(JSON.stringify(sheet)))).toEqual(sheet);
    expect(readSheet({ id: 'd', ...written, saved: true })).toBeNull();
    expect(readSheet({ id: 'd', ...written, saved: false })).toEqual({ draft: 'd', game: null, ...written, sent: null });
    for (const not of [null, 7, {}, { ...sheet, rounds: [[1]] }, { ...sheet, players: [null] }, { ...sheet, draft: undefined }, { ...sheet, game: { id: 'g' } }, { ...sheet, sent: {} }]) expect(readSheet(not)).toBeNull();
  });
  it('a game\'s sheet says no more than the game', () => {
    const game: RealGame = { id: 'g', at: 1, yours: { draft: 'd', rev: 'r' }, finished: false, players: [{ name: 'Ada', you: true, handle: 'ada' }], rounds: [[4]] };
    expect(changed(sheetOf(game))).toBe(false);
    expect(writtenOf(game)).toEqual({ players: [{ ...ADA, seat: 0 }], rounds: [[4]] });
  });
});
