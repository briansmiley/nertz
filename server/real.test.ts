// Games played with real cards, written down: kept and counted by themselves, and the whole way round over the wire.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_REAL_GAMES, REAL_LISTED, type RealGame, type RealLine, type RealPerson, type RealRounds, type Stats } from '../shared/types';
import { openDb, type Db } from './db';
import { startServer, type NertzServer } from './index';
import { openRounds, type Named, type RealSaved, type RoundRecord, type Rounds } from './rounds';
import { ACCOUNTS, ADA, BOB, Browser, fakeGoogle, rows, type Googler } from './testkit';

const NOUGHTS: Stats = { rounds: 0, contested: 0, won: 0, nertz: 0, points: 0, bestPoints: null, cards: 0, nertzLeft: 0, ahead: null, snipes: 0, sniped: 0, bots: [] };
/** Ada, Bob and a guest: Ada first, then Bob with the guest sitting out, then all level. */
const PLAYERS = [{ name: 'Ada', account: 'ada' }, { name: 'Bob', account: 'bob' }, { name: 'Cy', account: null }];
const ROUNDS: RealRounds = [[10, 4, -2], [3, 8, null], [5, 5, 5]];

/** Everyone can be put in a game, and is said by their account. */
const named: Named = (account) => ({ account });
/** Their columns: the same id for each of PLAYERS wherever they are. */
const columns = (players: typeof PLAYERS) => players.map((p, i) => ({ id: PLAYERS.some((q) => q.name === p.name) ? `c${PLAYERS.findIndex((q) => q.name === p.name)}` : `p${i}`, name: p.name, who: p.account }));
/** Sends `by`'s sheet of `draft`, made from the revision `was` (unless said, the one kept), as a revision of its own: what came of it. */
let revs = 0;
const send = (rounds: Rounds, by: string, draft: string, players: typeof PLAYERS, scores: RealRounds, finished: boolean, { at, was, rev = `r${++revs}` }: { at?: number; was?: string | null; rev?: string } = {}): RealSaved =>
  rounds.saveReal(by, { draft, rev, was: was === undefined ? revOf(rounds, by, draft) : was, players: columns(players), rounds: scores, finished }, named, at);
/** The revision kept of it: of the game of that draft, or else of the one being written. */
const revOf = (rounds: Rounds, by: string, draft: string): string | null =>
  rounds.real(by).map((g) => rounds.realGame(by, g.id)!.yours).find((y) => y?.draft === draft)?.rev ?? null;
/** Deletes it, as it is kept. */
const drop = (rounds: Rounds, by: string, id: string) => rounds.dropReal(by, id, rounds.realGame(by, id)?.yours?.rev);
/** The id it is kept under. */
const save = (...sent: Parameters<typeof send>): string => {
  const said = send(...sent);
  if (!('game' in said) || !said.game) throw new Error(`not kept: ${JSON.stringify(said)}`);
  return said.game.id;
};

describe('real games kept', () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(':memory:');
  });
  afterEach(() => db.close());
  const count = (table: string): number => (db.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;

  it('are a record of their own: points and places, with no cards, Nertz or snipes, and no part of any other', () => {
    const rounds = openRounds(db);
    save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true);
    const adas = { ...NOUGHTS, rounds: 3, contested: 3, won: 2, points: 18, bestPoints: 10, ahead: 0.5 };
    expect(rounds.stats('ada', 'real')).toEqual(adas);
    expect(rounds.stats('bob', 'real')).toEqual({ ...NOUGHTS, rounds: 3, contested: 3, won: 2, points: 17, bestPoints: 8, ahead: (0.5 + 1 + 0.5) / 3 });
    for (const among of ['all', 'humans', 'mixed', 'bots'] as const) expect(rounds.stats('ada', among)).toMatchObject({ ...NOUGHTS, bots: expect.any(Array) });
    const versus = rounds.record('bob', 'ada', 'real').versus;
    expect(versus).toMatchObject({ contested: 3, won: 1, tied: 1, points: 18, theirs: 17, snipes: 0, sniped: 0 });
    expect(versus!.edge).toBeCloseTo(-1 / 6);
    expect(rounds.record('bob', 'ada').versus).toMatchObject({ contested: 0 });
    // A round played here is no part of it, nor it of that round's.
    const hand = (seat: number, account: string, delta: number): RoundRecord['hands'][number] => ({ seat, player: seat + 1, name: account, account, bot: null, out: null, played: delta, nertzLeft: 0, delta });
    rounds.keep({ game: 'g1', code: 'TEST', number: 1, end: { by: 'jam' }, ms: 1000, hands: [hand(0, 'ada', 12), hand(1, 'bob', 5)], snipes: [], reshuffles: 0 });
    expect(rounds.stats('ada', 'real')).toEqual(adas);
    expect(rounds.stats('ada')).toMatchObject({ rounds: 1, points: 12, cards: 12 });
    expect(rounds.total()).toMatchObject({ games: 1, rounds: 1 });
    expect(rounds.logs(null)).toHaveLength(1);
  });

  it('go as far back as a record is asked to: games by the day, and rounds one by one, a game\'s last the latest', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = 100 * DAY;
    const rounds = openRounds(db);
    save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { at: now - DAY });
    save(rounds, 'ada', 'd2', PLAYERS, [[90, 1, 1], ...Array.from({ length: 8 }, () => [1, 2, 0])], true, { at: now - 20 * DAY }); // (kept later, played before)
    expect(rounds.stats('ada', 'real', 'all', now)).toMatchObject({ rounds: 12, points: 116 });
    expect(rounds.stats('ada', 'real', '7d', now)).toMatchObject({ rounds: 3, points: 18 });
    expect(rounds.stats('ada', 'real', '30d', now)).toMatchObject({ rounds: 12 });
    expect(rounds.record('bob', 'ada', 'real', '10r', now)).toMatchObject({ stats: { rounds: 10, points: 31 }, versus: { contested: 10, points: 25, theirs: 31 } });
    // Ten more without bob: ada's latest, and none of the latest ten the two were both in.
    save(rounds, 'ada', 'd3', [PLAYERS[0]!, PLAYERS[2]!], Array.from({ length: 10 }, () => [7, 0]), true, { at: now });
    expect(rounds.record('ada', 'bob', 'real', '10r', now)).toMatchObject({ stats: { rounds: 10, points: 70 }, versus: { contested: 10, points: 31, theirs: 25 } });
  });

  it('a score alone adds to points alone, and a tie below first is level only between those two', () => {
    const rounds = openRounds(db);
    save(rounds, 'ada', 'd1', PLAYERS, [[8, null, null], [3, 3, 4]], true);
    save(rounds, 'bob', 'd2', PLAYERS, [[2, 2, null]], true);
    expect(rounds.stats('ada', 'real')).toMatchObject({ rounds: 3, contested: 2, won: 1, points: 13, bestPoints: 8 });
    expect(rounds.record('ada', 'bob', 'real').versus).toMatchObject({ contested: 2, won: 0, tied: 2, edge: 0, points: 5, theirs: 5 });
  });

  it('one sent again is that game as it is sent now: an edit, counted as it now is; a draft is one game of its writer\'s', () => {
    const rounds = openRounds(db);
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { at: 1 });
    expect(save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { at: 2 })).toBe(id);
    expect([count('real_game'), count('real_player'), count('real_score')]).toEqual([1, 3, 8]);
    // Bob's 8 in the second round was 18: now he has the most, and Ada is behind him there.
    const edited: RealRounds = [[10, 4, -2], [3, 18, null], [5, 5, 5]];
    expect(save(rounds, 'ada', 'd1', PLAYERS, edited, true, { at: 3 })).toBe(id);
    expect(rounds.realGame('ada', id)).toMatchObject({ id, at: 1, finished: true, rounds: edited });
    expect(rounds.stats('bob', 'real')).toMatchObject({ points: 27, bestPoints: 18 });
    expect(rounds.record('bob', 'ada', 'real').versus).toMatchObject({ points: 18, theirs: 27 });
    // (A round taken out, and a player: the record follows.)
    expect(save(rounds, 'ada', 'd1', [PLAYERS[0]!, PLAYERS[2]!], [[10, -2], [null, null]], true)).toBe(id);
    expect(rounds.realGame('ada', id)).toMatchObject({ id, finished: true, players: [{ name: 'Ada' }, { name: 'Cy' }], rounds: [[10, -2]] });
    expect(rounds.stats('bob', 'real')).toEqual(NOUGHTS);
    expect(rounds.stats('ada', 'real')).toMatchObject({ rounds: 1, won: 1, points: 10 });
    expect([count('real_game'), count('real_player'), count('real_score')]).toEqual([1, 2, 2]);
    // (Another sheet of hers, and the same draft from someone else, are games of their own.)
    expect(save(rounds, 'ada', 'd2', PLAYERS, ROUNDS, true)).not.toBe(id);
    expect(save(rounds, 'bob', 'd1', PLAYERS, ROUNDS, true)).not.toBe(id);
    expect(count('real_game')).toBe(3);
  });

  it('one made from another revision than the one kept is not kept, whatever it says: the one kept is as it was, and is what is answered', () => {
    const rounds = openRounds(db);
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS.slice(0, 1), false, { rev: 'a' });
    // (Two windows have it at `a`. One writes a round more and finishes it.)
    save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { rev: 'b' });
    const kept = rounds.realGame('ada', id);
    expect(kept).toMatchObject({ finished: true, yours: { draft: 'd1', rev: 'b' }, rounds: ROUNDS });
    for (const finished of [true, false]) expect(send(rounds, 'ada', 'd1', PLAYERS, [[8, 4, -2]], finished, { was: 'a' })).toEqual({ stale: kept });
    // (Nor does one sent as still being written take a finished game's place, made from it or not; nor one made from none.)
    for (const was of ['b', null]) expect(send(rounds, 'ada', 'd1', PLAYERS, [[8, 4, -2]], false, { was })).toEqual({ stale: kept });
    expect(rounds.realGame('ada', id)).toEqual(kept);
    expect(rounds.stats('bob', 'real')).toMatchObject({ rounds: 3, points: 17 });
  });

  it('one deleted stays deleted, whatever is sent of it after: an edit, a first save whose answer was lost, or a sheet in the place of another being written', () => {
    const rounds = openRounds(db);
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { rev: 'a' });
    drop(rounds, 'ada', id);
    save(rounds, 'ada', 'd2', PLAYERS, ROUNDS, false, { rev: 'b' });
    for (const was of ['a', 'b', null]) for (const finished of [true, false]) expect(send(rounds, 'ada', 'd1', PLAYERS, ROUNDS, finished, { was })).toEqual({ stale: null });
    expect(rounds.real('ada')).toMatchObject([{ finished: false }]);
    expect(count('real_game')).toBe(1);
    // (It is hers alone that is gone; and nothing is kept of it once she is.)
    save(rounds, 'bob', 'd1', PLAYERS, ROUNDS, true);
    rounds.forget('ada');
    expect(count('real_gone')).toBe(0);
  });

  it('one sent again just as it was, its answer lost, is kept already', () => {
    const rounds = openRounds(db);
    const first = send(rounds, 'ada', 'd1', PLAYERS, ROUNDS, false, { was: null, rev: 'a' });
    expect(send(rounds, 'ada', 'd1', PLAYERS, ROUNDS, false, { was: null, rev: 'a' })).toEqual(first);
    const done = send(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { was: 'a', rev: 'b' });
    expect(send(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { was: 'a', rev: 'b' })).toEqual(done);
    // (Whoever in it can no longer be found.)
    expect(rounds.saveReal('ada', { draft: 'd1', was: 'a', rev: 'b', players: columns(PLAYERS), rounds: ROUNDS, finished: true }, () => 'lost')).toEqual(done);
    expect([count('real_game'), count('real_score')]).toEqual([1, 8]);
  });

  it('one being written counts for nobody and is its writer\'s alone to see, first of theirs, until it is finished', () => {
    const rounds = openRounds(db);
    const done = save(rounds, 'ada', 'd0', PLAYERS, ROUNDS, true, { at: 1 });
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS.slice(0, 1), false, { at: 2 });
    expect(rounds.real('ada')).toMatchObject([{ id, finished: false, total: 10 }, { id: done, finished: true, total: 18 }]);
    expect(rounds.realWriting('ada')).toMatchObject({ id, yours: { draft: 'd1' }, rounds: ROUNDS.slice(0, 1) });
    expect(rounds.realWriting('bob')).toBeNull();
    expect(rounds.real('bob')).toMatchObject([{ id: done, total: 17 }]);
    expect(rounds.realGame('bob', id)).toBeNull();
    expect(rounds.stats('bob', 'real')).toMatchObject({ rounds: 3 });
    // Round by round: the same game, as it now is.
    expect(save(rounds, 'ada', 'd1', PLAYERS, ROUNDS.slice(0, 2), false, { at: 3 })).toBe(id);
    expect(rounds.realGame('ada', id)).toMatchObject({ id, at: 2, rounds: ROUNDS.slice(0, 2) });
    // Finished, it is on everyone's record.
    expect(save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true)).toBe(id);
    expect(rounds.real('bob').map((g) => g.id)).toEqual([id, done]);
    expect(rounds.stats('bob', 'real')).toMatchObject({ rounds: 6 });
    // The one of an account gone is none.
    save(rounds, 'ada', 'd4', PLAYERS, ROUNDS, false);
    rounds.forget('ada');
    expect(count('real_game')).toBe(2);
  });

  it('one emptied of players is the one being written still, and not listed: sent again, its answer lost, it is as any other, and it is begun as it next has some', () => {
    const rounds = openRounds(db);
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, false, { was: null, rev: 'a', at: 1 });
    const empty = send(rounds, 'ada', 'd1', [], [], false, { was: 'a', rev: 'b', at: 2 });
    expect(empty).toMatchObject({ game: { id, at: 1, players: [], rounds: [] } });
    expect(send(rounds, 'ada', 'd1', [], [], false, { was: 'a', rev: 'b' })).toEqual(empty);
    expect([rounds.real('ada'), rounds.realWriting('ada')?.id, count('real_gone')]).toEqual([[], id, 0]);
    // (Its first save, come late, does not make it again.)
    expect(send(rounds, 'ada', 'd1', PLAYERS, ROUNDS, false, { was: null, rev: 'a' })).toMatchObject({ stale: { id, players: [] } });
    expect(save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, false, { was: 'b', rev: 'c', at: 3 })).toBe(id);
    expect(rounds.real('ada')).toMatchObject([{ id, at: 3, finished: false }]);
  });

  it('one never kept, made from one finished or deleted since, is kept, and that one is as it was', () => {
    for (const gone of [true, false]) {
      const rounds = openRounds(db);
      const other = save(rounds, 'ada', `there${gone}`, PLAYERS, ROUNDS, false, { was: null, rev: 'a' });
      if (gone) drop(rounds, 'ada', other);
      else save(rounds, 'ada', `there${gone}`, PLAYERS, ROUNDS, true, { was: 'a' });
      const id = save(rounds, 'ada', `here${gone}`, PLAYERS, [[7, 7, 7]], false, { was: 'a' });
      expect(rounds.realWriting('ada')).toMatchObject({ id, rounds: [[7, 7, 7]] });
      expect(rounds.realGame('ada', other)?.rounds).toEqual(gone ? undefined : ROUNDS);
      drop(rounds, 'ada', id);
    }
  });

  it('of those deleted, the latest are remembered, as many as one can have, each writer\'s by themselves', () => {
    const rounds = openRounds(db);
    drop(rounds, 'bob', save(rounds, 'bob', 'bobs', PLAYERS, ROUNDS, true));
    for (let i = 0; i < MAX_REAL_GAMES + 2; i++) drop(rounds, 'ada', save(rounds, 'ada', `d${i}`, PLAYERS.slice(0, 1), [], false, { was: null }));
    expect(count('real_gone')).toBe(MAX_REAL_GAMES + 1);
    for (const [by, draft] of [['bob', 'bobs'], ['ada', 'd2'], ['ada', `d${MAX_REAL_GAMES + 1}`]] as const) expect(send(rounds, by, draft, PLAYERS, ROUNDS, false, { was: null })).toEqual({ stale: null });
  });

  it('a writer has one being written at a time: another takes its place only if made from it, and a finished one takes nobody\'s', () => {
    const rounds = openRounds(db);
    const phone = save(rounds, 'ada', 'phone', PLAYERS, ROUNDS, false, { rev: 'p' });
    const kept = rounds.realGame('ada', phone);
    expect(send(rounds, 'ada', 'laptop', PLAYERS.slice(0, 1), [], false, { was: null })).toEqual({ stale: kept });
    expect(rounds.realWriting('ada')).toEqual(kept);
    const done = save(rounds, 'ada', 'other', PLAYERS, ROUNDS, true, { was: null });
    expect(rounds.real('ada').map((g) => g.id)).toEqual([phone, done]);
    const laptop = save(rounds, 'ada', 'laptop', PLAYERS.slice(0, 1), [], false, { was: 'p' });
    // (What is written on the one that went, in a window that has it up, asks in its turn: that one was not deleted.)
    expect(send(rounds, 'ada', 'phone', PLAYERS, ROUNDS, false, { was: 'p' })).toEqual({ stale: rounds.realGame('ada', laptop) });
    expect(count('real_gone')).toBe(0);
    expect(rounds.real('ada').map((g) => g.id)).toEqual([laptop, done]);
  });

  it('those kept before games had revisions, or columns an id, are given one each, and are edited from it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nertz-real-'));
    const file = join(dir, 'nertz.db');
    const old = openDb(file);
    const ids = [save(openRounds(old), 'ada', 'd1', PLAYERS, ROUNDS, true), save(openRounds(old), 'ada', 'd2', PLAYERS, [], false)];
    old.exec('alter table profile drop column ping_gap; alter table follow drop column bell; drop table real_left; drop table real_gone; drop index real_player_id; alter table real_player drop column id; alter table real_game drop column rev');
    old.exec(`pragma user_version = ${(old.prepare('pragma user_version').get() as { user_version: number }).user_version - 4}`);
    old.close();
    const now = openDb(file);
    const rounds = openRounds(now);
    const games = ids.map((id) => rounds.realGame('ada', id)!);
    const drawn = games.flatMap((g) => [g.yours!.rev, ...g.players.map((p) => p.id)]);
    for (const id of drawn) expect(id).toMatch(/^-?[0-9a-f]{32}$/);
    expect(new Set(drawn).size).toBe(8);
    // (Its guest may be someone who took themselves off it, for all anyone knows: not said to be anyone with others, but as that game is edited.)
    expect(rounds.realGuests('ada', 'Cy', 'cy')).toEqual({});
    expect(save(rounds, 'ada', 'd1', PLAYERS, [[1, 2, 3]], true, { was: games[0]!.yours!.rev })).toBe(ids[0]);
    now.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a column is the same one wherever it is on the sheet, and keeps the name it was first kept with; nobody has two', () => {
    const rounds = openRounds(db);
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { rev: 'a' });
    const sheet = { draft: 'd1', was: 'a', rev: 'b', rounds: [[1, 2, 3]], finished: true };
    const moved = [{ id: 'c1', name: 'Robert', who: 'bob' }, { id: 'c0', name: 'Ada', who: 'ada' }, { id: 'c2', name: 'Cy', who: null }];
    expect(rounds.saveReal('ada', { ...sheet, players: moved }, named)).toMatchObject({ game: { id, players: [{ id: 'c1', name: 'Bob', you: false }, { name: 'Ada', you: true }, { name: 'Cy', you: false }] } });
    expect(rounds.stats('bob', 'real')).toMatchObject({ rounds: 1, points: 1 });
    expect(rounds.saveReal('ada', { ...sheet, was: 'b', rev: 'c', players: [{ id: 'new', name: 'Bob', who: 'bob' }, ...moved.slice(0, 2)] }, named)).toEqual({ off: { c1: 'Bob' } });
    expect(rounds.realGame('ada', id)).toMatchObject({ yours: { rev: 'b' } });
  });

  it('is deleted only as it was seen: changed since, it is as it is', () => {
    const rounds = openRounds(db);
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS.slice(0, 1), true, { rev: 'a' });
    save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { rev: 'b' });
    for (const rev of ['a', undefined]) expect(rounds.dropReal('ada', id, rev)).toEqual({ stale: rounds.realGame('ada', id) });
    expect(rounds.realGame('ada', id)).toMatchObject({ rounds: ROUNDS });
    expect(rounds.dropReal('ada', id, 'b')).toEqual({ gone: true });
  });

  it('no more are kept of one writer than may be; those kept can still be edited', () => {
    const rounds = openRounds(db);
    const many = db.prepare("insert into real_game (id, created_at, logged_by, draft, finished_at, rev) values (?, 1, 'ada', ?, 1, '')");
    for (let i = 1; i < MAX_REAL_GAMES; i++) many.run(`g${i}`, `x${i}`);
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, false);
    expect(save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { was: rounds.realWriting('ada')!.yours!.rev })).toBe(id);
    expect(send(rounds, 'ada', 'd2', PLAYERS, ROUNDS, false, { was: null })).toEqual({ full: true });
    expect(send(rounds, 'ada', 'd2', PLAYERS, ROUNDS, true, { was: null })).toEqual({ full: true });
    save(rounds, 'bob', 'd2', PLAYERS, ROUNDS, true);
    rounds.dropReal('ada', 'g1', '');
    save(rounds, 'ada', 'd2', PLAYERS, ROUNDS, true, { was: null });
  });

  it('are listed, the latest first, to whoever wrote one down and to everyone with an account in it, those after another at a time', () => {
    const rounds = openRounds(db);
    const first = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { at: 1, rev: 'f' });
    const second = save(rounds, 'bob', 'd1', [{ name: 'Bob', account: 'bob' }, { name: 'Dee', account: null }], [[1, 2]], true, { at: 2 });
    const players = (you: string) => PLAYERS.map((p) => ({ name: p.name, you: p.account === you, handle: null }));
    const sheets = (you: string) => players(you).map((p, i) => ({ id: `c${i}`, ...p, who: you === 'ada' ? PLAYERS[i]!.account : null }));
    expect(rounds.real('ada')).toEqual([{ id: first, at: 1, finished: true, players: players('ada'), total: 18 }]);
    expect(rounds.real('bob')).toEqual([{ id: second, at: 2, finished: true, players: [{ name: 'Bob', you: true, handle: null }, { name: 'Dee', you: false, handle: null }], total: 1 }, { id: first, at: 1, finished: true, players: players('bob'), total: 17 }]);
    const sheet = (you: string): Omit<RealGame, 'yours'> => ({ id: first, at: 1, finished: true, players: sheets(you), rounds: ROUNDS });
    expect(rounds.realGame('ada', first)).toEqual({ ...sheet('ada'), yours: { draft: 'd1', rev: 'f' } });
    expect(rounds.realGame('bob', first)).toEqual({ ...sheet('bob'), yours: null });
    expect(rounds.real('eve')).toEqual([]);
    expect(rounds.realGame('eve', first)).toBeNull();
    // (Two begun at once among them; one listed and then deleted, and one begun since, neither repeat one nor leave one out.)
    const ids = Array.from({ length: REAL_LISTED + 4 }, (_, i) => save(rounds, 'ada', `x${i}`, PLAYERS, ROUNDS, true, { at: 10 + (i >> 1), was: null }));
    const listed = rounds.real('ada');
    expect(listed).toHaveLength(REAL_LISTED);
    drop(rounds, 'ada', listed[0]!.id);
    drop(rounds, 'ada', listed.at(-1)!.id);
    save(rounds, 'ada', 'new', PLAYERS, ROUNDS, true, { at: 1000 });
    const rest = rounds.real('ada', listed.at(-1));
    expect(rest.at(-1)!.id).toBe(first);
    expect([...listed, ...rest].map((g) => g.id).sort()).toEqual([...ids, first].sort());
  });

  it('whoever wrote one down deletes it; anyone else in it takes themselves off it, their scores left as a guest\'s; nobody else does either, nor one the other\'s', () => {
    const rounds = openRounds(db);
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true);
    const adas = rounds.stats('ada', 'real');
    for (const who of ['eve', 'bob']) expect(rounds.dropReal(who, id, revOf(rounds, 'ada', 'd1'))).toBeNull();
    for (const who of ['eve', 'ada']) expect(rounds.leaveReal(who, id)).toBe(false);
    expect(rounds.leaveReal('bob', 'no such game')).toBe(false);
    expect(rounds.leaveReal('bob', id)).toBe(true);
    expect(rounds.leaveReal('bob', id)).toBe(false);
    expect(rounds.real('bob')).toEqual([]);
    expect(rounds.stats('bob', 'real')).toEqual(NOUGHTS);
    expect(rounds.realGame('ada', id)).toMatchObject({ players: [{ name: 'Ada', you: true }, { name: 'Bob', you: false }, { name: 'Cy', you: false }], rounds: ROUNDS });
    expect(rounds.stats('ada', 'real')).toEqual(adas);
    expect(drop(rounds, 'ada', id)).toEqual({ gone: true });
    expect(rounds.real('ada')).toEqual([]);
    expect(rounds.stats('ada', 'real')).toEqual(NOUGHTS);
    expect(['real_game', 'real_player', 'real_score'].map(count)).toEqual([0, 0, 0]);
  });

  it('someone who took themselves off one is not put back on it, by an edit, by one made before they did, or as the guest of their name; on another, they can be (SMI-709)', () => {
    const rounds = openRounds(db);
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { rev: 'a' });
    rounds.leaveReal('bob', id);
    expect(send(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true, { was: 'a' })).toMatchObject({ stale: { id, players: [{ name: 'Ada' }, { name: 'Bob', handle: null }, { name: 'Cy' }] } });
    expect(send(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true)).toEqual({ off: { c1: 'Bob' } });
    expect(rounds.realGuests('ada', 'Bob', 'bob')).toEqual({});
    expect(rounds.linkReal('ada', 'Bob', 'bob', { [id]: revOf(rounds, 'ada', 'd1') })).toBe(0);
    expect(rounds.real('bob')).toEqual([]);
    // (As a guest he stays through an edit.)
    save(rounds, 'ada', 'd1', PLAYERS.map((p) => (p.account === 'bob' ? { ...p, account: null } : p)), ROUNDS, true);
    expect(send(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true)).toEqual({ off: { c1: 'Bob' } });
    const other = save(rounds, 'ada', 'd2', PLAYERS, ROUNDS, true);
    expect(rounds.real('bob')).toMatchObject([{ id: other }]);
    rounds.forget('bob');
    expect(count('real_left')).toBe(0);
  });

  it('a guest of a name, in any case, is made someone in every finished game its writer wrote down that they are not in, the name and scores left', () => {
    const rounds = openRounds(db);
    const game = (by: string, draft: string, names: (string | [string, string])[], finished = true): string =>
      save(rounds, by, draft, names.map((n) => (typeof n === 'string' ? { name: n, account: null } : { name: n[0], account: n[1] })) as typeof PLAYERS, [names.map((_, i) => i + 1)], finished);
    const cys = ['Cy', 'CY', ' cy '].map((name, i) => game('ada', `d${i}`, [['Ada', 'ada'], name]));
    const others = [
      game('ada', 'in', [['Cyrus', 'cy'], 'Cy']), // (already in it)
      game('ada', 'two', ['Cy', 'cy']), // (which of them is not known)
      game('ada', 'else', [['Ada', 'ada'], 'Cyd']),
      game('bob', 'bobs', [['Bob', 'bob'], 'Cy']),
      game('ada', 'writing', [['Ada', 'ada'], 'Cy'], false),
    ];
    const before = others.map((id) => [rounds.realGame('ada', id), rounds.realGame('bob', id)]);
    const asked = rounds.realGuests('ada', 'cy', 'cy');
    expect(asked).toEqual(Object.fromEntries(cys.map((id) => [id, rounds.realGame('ada', id)!.yours!.rev])));
    // Only in those asked about, and of those only where it still is so.
    const since = game('ada', 'since', [['Ada', 'ada'], 'Cy']);
    const was = rounds.realGame('ada', cys[0]!)!.yours!.rev;
    const changed = game('ada', 'changed', [['Ada', 'ada'], 'Cy']);
    const all = { ...asked, [others[1]!]: revOf(rounds, 'ada', 'two'), [others[3]!]: revOf(rounds, 'bob', 'bobs'), [changed]: revOf(rounds, 'ada', 'changed') };
    game('ada', 'changed', [['Ada', 'ada'], 'Cy']); // (another Cy by now, for all anyone knows)
    expect(rounds.linkReal('ada', 'cy', 'cy', all)).toBe(3);
    expect(Object.keys(rounds.realGuests('ada', 'cy', 'cy')).sort()).toEqual([since, changed].sort());
    // (Their sheets are others now: an edit made before is not written over them.)
    expect(rounds.realGame('ada', cys[0]!)!.yours!.rev).not.toBe(was);
    expect(cys.map((id) => rounds.realGame('cy', id)!.players[1])).toMatchObject([{ name: 'Cy', you: true }, { name: 'CY', you: true }, { name: ' cy ', you: true }]);
    expect(others.map((id) => [rounds.realGame('ada', id), rounds.realGame('bob', id)])).toEqual(before);
    expect(rounds.stats('cy', 'real')).toMatchObject({ rounds: 4, points: 7 });
  });

  it('an account gone leaves its scores nobody\'s and with no name, and a game it wrote down nobody\'s to delete', () => {
    const rounds = openRounds(db);
    const id = save(rounds, 'ada', 'd1', PLAYERS, ROUNDS, true);
    const bobs = rounds.stats('bob', 'real');
    rounds.forget('ada');
    expect(rounds.real('ada')).toEqual([]);
    expect(rounds.stats('ada', 'real')).toEqual(NOUGHTS);
    expect(rounds.realGame('bob', id)).toMatchObject({ id, yours: null, players: [{ name: '—', you: false }, { name: 'Bob', you: true }, { name: 'Cy', you: false }], rounds: ROUNDS });
    expect(rounds.stats('bob', 'real')).toEqual(bobs);
    expect(drop(rounds, 'ada', id)).toBeNull();
    expect(db.prepare('select logged_by from real_game').all()).toEqual([{ logged_by: null }]);
  });
});

describe('real games, over the wire', () => {
  const CY: Googler = { sub: 'google-789', email: 'cy@example.com', name: 'Cyrus Young' };
  const EVE: Googler = { sub: 'google-000', email: 'eve@example.com', name: 'Eve Stranger' };
  let server: NertzServer;
  let dir: string;
  const signedIn = async (who: Googler): Promise<Browser> => {
    const browser = new Browser(server.port);
    await browser.signIn(who);
    return browser;
  };
  const lines = async (browser: Browser): Promise<RealLine[]> => (await (await browser.ask('/real')).json()) as RealLine[];
  const games = async (browser: Browser): Promise<RealGame[]> => Promise.all((await lines(browser)).map(async ({ id }) => (await (await browser.ask(`/real/${id}`)).json()) as RealGame));
  /** Who is signed in there (an account's id). */
  const me = async (browser: Browser): Promise<string> => ((await (await browser.ask('/profile')).json()) as { id: string }).id;
  /** Who whoever is signed in there can put in a game. */
  const people = async (browser: Browser): Promise<RealPerson[]> => (await (await browser.ask('/real/people')).json()) as RealPerson[];
  /** Who the person whose page is there now is, to them. */
  const who = async (browser: Browser, handle: string): Promise<string> => (await people(browser)).find((p) => p.handle === handle)!.who;
  /** The id of the column at a place, the same each time. */
  const column = (seat: number): string => `00000000-0000-4000-8000-${String(seat).padStart(12, '0')}`;
  /** Sends a sheet as it is, from the window of whoever is signed in there (or `as`), made from the revision kept of it (unless it says). */
  const raw = async (browser: Browser, sheet: object, as?: string | null): Promise<Response> => {
    const { draft } = sheet as { draft?: string };
    const was = (await games(browser)).find((g) => g.yours?.draft === draft)?.yours?.rev ?? null;
    return browser.ask('/real', { was, rev: randomUUID(), ...sheet }, { as });
  };
  type Sent = { draft?: string; players?: ({ name?: string; handle?: string; kept?: boolean } | undefined)[]; [more: string]: unknown };
  /** Sends a sheet of players said by their handles as they are now, each in the column of their place: one `kept` is whoever is there, and one whose handle is nobody's one can put in it, nobody. */
  const post = async (browser: Browser, sheet: Sent, as?: string | null): Promise<Response> => {
    const known = await people(browser);
    const there = (await games(browser)).find((g) => g.yours?.draft === sheet.draft)?.players;
    return raw(browser, { ...sheet, players: sheet.players?.map(({ name, handle, kept } = {}, i) => ({ id: column(i), name, who: kept ? there![i]!.who : handle === undefined ? null : (known.find((p) => p.handle === handle.toLowerCase())?.who ?? 'nobody') })) }, as);
  };
  /** The id a sheet sent is kept under. */
  const kept = async (browser: Browser, sheet: Sent): Promise<string> => {
    const res = await post(browser, sheet);
    expect(res.status).toBe(200);
    return ((await res.json()) as { game: RealGame }).game.id;
  };
  const record = async (browser: Browser, among: string): Promise<Stats> => (await (await browser.ask(`/stats?among=${among}`)).json()) as Stats;
  const follow = async (browser: Browser, handle: string): Promise<void> => void expect((await browser.ask(`/profile/people/${handle}`, undefined, { method: 'PUT' })).status).toBe(200);
  const drop = async (browser: Browser, id: string, { as, origin, rev }: { as?: string; origin?: string; rev?: string } = {}): Promise<Response> =>
    browser.ask(`/real/${id}`, { rev: rev ?? (await games(browser).catch(() => [])).find((g) => g.id === id)?.yours?.rev }, { method: 'DELETE', as, ...(origin && { origin }) });
  const leave = (browser: Browser, id: string, said: Parameters<typeof drop>[2] = {}): Promise<Response> => drop(browser, `${id}/me`, said);
  /** Ada, Bob and Cyrus (each of whom she follows, and who follow her) and a guest. */
  const SENT = { draft: '0f8fad5b-d9cb-469f-a165-70867728950e', players: [{ name: 'Ada', handle: 'ada' }, { name: 'Bob', handle: 'Bob' }, { name: 'Cyrus', handle: 'cyrus' }, { name: '  Dee  ' }], rounds: [[10, 4, -2, null], [3, 8, 0, 6]], finished: true };
  let ada: Browser, bob: Browser, cy: Browser, eve: Browser;

  beforeEach(async () => {
    fakeGoogle([ADA, BOB, CY, EVE]);
    dir = mkdtempSync(join(tmpdir(), 'nertz-real-'));
    server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), accounts: ACCOUNTS });
    [ada, bob, cy, eve] = [await signedIn(ADA), await signedIn(BOB), await signedIn(CY), await signedIn(EVE)];
    for (const [who, whom] of [[ada, 'bob'], [bob, 'ada'], [ada, 'cyrus'], [cy, 'ada']] as const) await follow(who, whom);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('says a shared first is a win for each on their record, and a tie between the two', async () => {
    await kept(ada, { ...SENT, rounds: [[9, 9, null, null], [null, 11, null, null]] });
    expect(await (await bob.ask('/stats?among=real')).json()).toMatchObject({ rounds: 2, won: 1 });
    expect(await (await ada.ask('/stats/bob?among=real')).json()).toMatchObject({ stats: { rounds: 2, won: 1 }, versus: { contested: 1, won: 0, tied: 1 } });
    const stats = { rounds: 2, contested: 1, won: 1 };
    expect(await (await bob.ask('/stats?among=real')).json()).toMatchObject(stats);
    expect(await (await ada.ask('/stats/bob?among=real')).json()).toMatchObject({ stats, versus: { contested: 1, won: 0, tied: 1 } });
  });

  it('one written down is on the record of everyone with an account in it, at once and unasked, as real rounds and no others', async () => {
    const id = await kept(ada, SENT);
    const players = (you: number) => ['Ada', 'Bob', 'Cyrus', 'Dee'].map((name, i) => ({ name, you: i === you, handle: ['ada', 'bob', 'cyrus', null][i] }));
    const known = await people(ada);
    expect(known).toEqual([{ who: expect.stringMatching(/^[0-9a-f]{64}$/), name: 'Ada', handle: 'ada', you: true }, { who: expect.any(String), name: expect.any(String), handle: 'bob', you: false }, { who: expect.any(String), name: expect.any(String), handle: 'cyrus', you: false }]);
    const sheet = players(0).map((p, i) => ({ id: column(i), ...p, who: known[i]?.who ?? null }));
    expect(await games(ada)).toEqual([{ id, at: expect.any(Number), yours: { draft: SENT.draft, rev: expect.any(String) }, finished: true, players: sheet, rounds: SENT.rounds }]);
    expect(await games(bob)).toMatchObject([{ id, yours: null, players: players(1).map((p) => ({ ...p, who: null })) }]);
    // (The word one has for someone is one's own.)
    expect(await who(bob, 'ada')).not.toBe(known[0]!.who);
    expect(await games(cy)).toMatchObject([{ id, yours: null, players: players(2) }]);
    expect(await games(eve)).toEqual([]);
    expect(await lines(bob)).toEqual([{ id, at: expect.any(Number), finished: true, players: players(1), total: 12 }]);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 2, won: 1, points: 12, bestPoints: 8 });
    expect(await record(bob, 'all')).toMatchObject({ rounds: 0 });
    expect(((await (await ada.ask('/stats/bob?among=real')).json()) as { versus: { contested: number } }).versus).toMatchObject({ contested: 2, won: 1, tied: 0 });
    // Sent again (its answer never came), it is the same game, counted once; and by a window that has not heard of it, none of it is kept.
    const again = { ...SENT, was: null, rev: (await games(ada))[0]!.yours!.rev, rounds: [[1, 1, 1, 1]] };
    expect(await kept(ada, again)).toBe(id);
    const stale = await post(ada, { ...again, rev: randomUUID() });
    expect([stale.status, await stale.json()]).toEqual([409, { game: (await games(ada))[0] }]);
    expect(await games(bob)).toHaveLength(1);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 2, points: 12 });
  });

  it('one with players it cannot be kept with says which, and what each is left as a guest under: someone who no longer follows them, someone twice, and no name, for someone whose account is gone', async () => {
    const problem = async (sent: Parameters<typeof raw>[1]): Promise<unknown> => {
      const res = await raw(ada, sent);
      expect(res.status).toBe(400);
      return res.json();
    };
    const [adas, bobs, cys] = await Promise.all(['ada', 'bob', 'cyrus'].map((h) => who(ada, h)));
    const player = (seat: number, name: string, who: string | null = null) => ({ id: column(seat), name, who });
    const all = { ...SENT, players: [player(0, 'Ada', adas), player(1, 'Bob', bobs), player(2, 'Cyrus', cys), player(3, 'Dee')] };
    expect(await problem({ ...SENT, players: [player(0, 'Dee'), player(1, 'Ada', adas), player(2, 'Ada', adas)], rounds: [[1, 2, 3]] })).toEqual({ off: { [column(2)]: 'Ada' } });
    expect((await cy.ask('/profile/people/ada', undefined, { method: 'DELETE' })).status).toBe(200);
    expect((await bob.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
    expect(await problem(all)).toEqual({ off: { [column(1)]: '—', [column(2)]: 'Cyrus' } });
    expect(await problem({ ...SENT, players: all.players.slice(0, 1), rounds: [] })).toBeNull();
    expect(await games(ada)).toEqual([]);
  });

  it('whoever was chosen is who it is of, whoever has their handle by the time it is kept, or by the time other games are said to be theirs too', async () => {
    await follow(ada, 'eve');
    await follow(eve, 'ada');
    const chosen = { ...SENT, players: [{ id: column(0), name: 'Ada', who: await who(ada, 'ada') }, { id: column(1), name: 'Duncan', who: await who(ada, 'bob') }], rounds: [[1, 2]] };
    const swap = async (): Promise<void> => {
      expect((await bob.ask('/profile', { handle: 'robert' }, { method: 'PUT' })).status).toBe(200);
      expect((await eve.ask('/profile', { handle: 'bob' }, { method: 'PUT' })).status).toBe(200);
    };
    const guests = await kept(ada, { draft: SENT.draft.replace('0', '1'), players: [{ name: 'Ada', handle: 'ada' }, { name: 'Duncan' }], rounds: [[3, 4]], finished: true });
    const { games: asked } = (await (await ada.ask(`/real/guests?${new URLSearchParams({ name: 'Duncan', who: chosen.players[1]!.who })}`)).json()) as { games: Record<string, string> };
    await swap();
    expect((await raw(ada, chosen)).status).toBe(200);
    expect(await (await ada.ask('/real/guests', { name: 'Duncan', who: chosen.players[1]!.who, games: asked })).json()).toEqual({ games: 1 });
    expect((await games(bob)).map((g) => g.id)).toContain(guests);
    // (And through an edit, as whoever is in that column already.)
    expect((await post(ada, { ...SENT, players: [{ name: 'Ada', kept: true }, { name: 'Duncan', kept: true }], rounds: [[1, 3]] })).status).toBe(200);
    expect(await games(bob)).toHaveLength(2);
    expect(await games(eve)).toEqual([]);
  });

  it('deleted from a window that had not seen it as it is, it is not, and is told', async () => {
    const id = await kept(ada, SENT);
    const { rev } = (await games(ada))[0]!.yours!;
    await kept(ada, { ...SENT, players: SENT.players.map((p) => ({ ...p, kept: true })), rounds: [[11, 12, 13, 14]] });
    const res = await drop(ada, id, { rev });
    expect([res.status, await res.json()]).toEqual([409, { game: (await games(ada))[0] }]);
    expect((await drop(ada, id)).status).toBe(200);
  });

  it('one being written is kept round by round, seen by its writer alone and on nobody\'s record, until Finish', async () => {
    const writing = { ...SENT, rounds: SENT.rounds.slice(0, 1), finished: false };
    // (Before it has a round, and with a player alone: it is being written.)
    expect((await post(ada, { ...writing, players: [{ name: 'Ada', handle: 'ada' }], rounds: [] })).status).toBe(200);
    const id = await kept(ada, writing);
    expect(await games(ada)).toMatchObject([{ id, finished: false, yours: { draft: SENT.draft }, rounds: writing.rounds }]);
    expect(await games(bob)).toEqual([]);
    expect((await bob.ask(`/real/${id}`)).status).toBe(404);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 0 });
    // Taken up elsewhere (another browser of hers), where it was left.
    const elsewhere = await signedIn(ADA);
    expect(await (await bob.ask('/real/writing')).json()).toEqual({ game: null });
    expect(await (await elsewhere.ask('/real/writing')).json()).toMatchObject({ game: { id, finished: false, rounds: writing.rounds } });
    expect(await kept(ada, SENT)).toBe(id);
    expect(await games(bob)).toMatchObject([{ id, finished: true, yours: null }]);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 2 });
    expect(await (await ada.ask('/real/writing')).json()).toEqual({ game: null });
    expect((await post(ada, { ...SENT, finished: false, players: [], rounds: [] })).status).toBe(409);
  });

  it('one finished is its writer\'s to edit, and everyone\'s record follows: someone in it already stays, followed or not', async () => {
    const id = await kept(ada, SENT);
    expect((await cy.ask('/profile/people/ada', undefined, { method: 'DELETE' })).status).toBe(200);
    const edited = { ...SENT, players: SENT.players.map(({ name }) => ({ name, kept: true })), rounds: [[10, 4, -2, null], [3, 18, 0, 6]] };
    expect(await kept(ada, edited)).toBe(id);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 2, points: 22, bestPoints: 18 });
    expect(await (await bob.ask(`/real/${id}`)).json()).toMatchObject({ id, yours: null, rounds: edited.rounds });
    expect((await bob.ask(`/real/${id}`)).status).toBe(200);
    // (Someone not in it, and not known, is still not taken; Bob's sheet of that draft is his own, not hers.)
    expect(await (await post(ada, { ...edited, players: [...edited.players, { name: 'Eve', handle: 'eve' }], rounds: [[1, 2, 3, 4, 5]] })).json()).toEqual({ off: { [column(4)]: '—' } });
    const bobs = await kept(bob, { ...SENT, players: [{ name: 'Bob', handle: 'bob' }, { name: 'Dee' }], rounds: [[1, 2]] });
    expect(bobs).not.toBe(id);
    expect(await games(ada)).toMatchObject([{ id, rounds: edited.rounds }]);
  });

  it('tells a private page\'s handle to nobody in it but its writer, who can still edit it with them in it', async () => {
    expect((await post(ada, SENT)).status).toBe(200);
    expect((await cy.ask('/profile', { private: true }, { method: 'PUT' })).status).toBe(200);
    const handles = async (who: Browser) => (await games(who))[0]!.players.map((p) => p.handle);
    expect(await handles(bob)).toEqual(['ada', 'bob', null, null]);
    for (const who of [ada, cy]) expect(await handles(who)).toEqual(['ada', 'bob', 'cyrus', null]);
    expect((await post(ada, { ...SENT, players: SENT.players.map(({ name }) => ({ name, kept: true })) })).status).toBe(200);
    expect(await games(cy)).toHaveLength(1);
  });

  it('is kept for whoever wrote it alone: not for someone signed in since, in another window of that browser', async () => {
    const guests = { ...SENT, players: [{ name: 'Dee' }, { name: 'Eli' }], rounds: [[1, 2]], finished: false };
    expect((await post(bob, guests, await me(ada))).status).toBe(401);
    expect(await games(bob)).toEqual([]);
    expect((await post(ada, guests)).status).toBe(200);
    expect((await post(ada, guests, null)).status).toBe(401);
  });

  it('what a window asks or does as one, it does not as someone signed in since: no game of theirs is told, deleted, left or linked', async () => {
    const id = await kept(ada, SENT);
    const [adas, bobs] = [await me(ada), await me(bob)];
    // (Bob's window, at the game, with Ada signed in there since: his Take me off is not her Delete.)
    for (const gone of [drop, leave]) expect((await gone(ada, id, { as: bobs })).status).toBe(401);
    expect((await ada.ask(`/real/${id}`, {}, { method: 'DELETE', as: null })).status).toBe(401);
    expect((await ada.ask('/real/guests', { name: 'Dee', who: await who(ada, 'bob'), games: { [id]: '' } }, { as: bobs })).status).toBe(401);
    for (const path of ['/real', '/real/writing', '/real/people', `/real/${id}`]) {
      expect((await ada.ask(path, undefined, { as: bobs })).status).toBe(401);
      expect((await ada.ask(path, undefined, { as: adas })).status).toBe(200);
    }
    expect(await games(bob)).toHaveLength(1);
  });

  it('a list asked for past what is no place in it is the first of it', async () => {
    const id = await kept(ada, SENT);
    for (const past of ['?skip=1e30', '?at=1e30&id=x', '?at=Infinity&id=x', '?at=x', '?id=x&at=1.5']) expect(await (await ada.ask(`/real${past}`)).json(), past).toMatchObject([{ id }]);
  });

  it('is taken only from someone signed in, on our own pages, of players they follow and who follow them, and scores that are scores', async () => {
    expect((await new Browser(server.port).ask('/real')).status).toBe(401);
    expect((await new Browser(server.port).ask('/real', SENT)).status).toBe(401);
    expect((await ada.ask('/real', SENT, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await ada.ask('/real', undefined, { method: 'PUT' })).status).toBe(405);
    expect((await ada.ask('/real/abc', undefined, { method: 'PUT' })).status).toBe(405);
    const refused = [
      { ...SENT, players: [{ name: 'Ada', handle: 'ada' }, { name: 'Eve', handle: 'eve' }], rounds: [[1, 2]] }, // (neither follows the other)
      { ...SENT, players: [{ name: 'Ada', handle: 'ada' }, { name: 'Nobody', handle: 'nobody' }], rounds: [[1, 2]] },
      { ...SENT, players: [{ name: 'Ada', handle: 'ada' }, { name: 'Ada', handle: 'ADA' }], rounds: [[1, 2]] },
      { ...SENT, players: [{ name: 'Ada', handle: 'ada' }], rounds: [[1]] },
      { ...SENT, players: [{ name: 'Ada', handle: 'ada' }, { name: ' ' }], rounds: [[1, 2]] },
      { ...SENT, players: [{ name: 'Ada', handle: 'ada' }, { handle: 'bob' }], rounds: [[1, 2]] },
      { ...SENT, rounds: [] },
      { ...SENT, rounds: [[1, 2, 3]] },
      { ...SENT, rounds: [[null, null, null, null]] },
      { ...SENT, rounds: [[1.5, 2, 3, 4]] },
      { ...SENT, rounds: [[53, 2, 3, 4]] },
      { ...SENT, rounds: [[-27, 2, 3, 4]] },
      { ...SENT, rounds: [['1', 2, 3, 4]] },
      { players: SENT.players },
      { ...SENT, draft: undefined },
      { ...SENT, draft: 'x' },
      { ...SENT, finished: undefined },
      { ...SENT, rev: undefined },
      { ...SENT, was: 7 },
    ];
    expect((await ada.ask('/real', [])).status).toBe(400);
    const [one, two] = [{ id: column(0), name: 'Dee', who: null }, { id: column(1), name: 'Eli', who: null }];
    for (const players of [[one, { ...two, id: one.id }], [one, { ...two, id: 'x' }], [one, { ...two, who: undefined }], [one, { ...two, who: 7 }]]) expect((await raw(ada, { ...SENT, players, rounds: [[1, 2]] })).status, JSON.stringify(players)).toBe(400);
    for (const sent of refused) expect((await post(ada, sent)).status, JSON.stringify(sent)).toBe(400);
    expect(await games(ada)).toEqual([]);
    // (Two guests may share a name; whoever wrote it down need not be in it.)
    expect((await post(ada, { draft: SENT.draft, players: [{ name: 'Dee' }, { name: 'Dee' }], rounds: [[52, -26]], finished: true })).status).toBe(200);
    expect(await games(ada)).toMatchObject([{ yours: {}, players: [{ name: 'Dee', you: false, who: null }, { name: 'Dee', you: false, who: null }] }]);
  });

  it('takes for a player only someone who follows its writer back: not one they only follow, nor one who only follows them', async () => {
    const eves = async (by: Browser) => (await people(by)).map((p) => p.handle);
    await follow(ada, 'eve');
    expect(await eves(ada)).toEqual(['ada', 'bob', 'cyrus']);
    expect(await eves(eve)).toEqual(['eve']);
    await follow(eve, 'ada');
    expect(await eves(ada)).toEqual(['ada', 'bob', 'cyrus', 'eve']);
    const hers = await who(ada, 'eve');
    const sheet = { ...SENT, players: [{ id: column(0), name: 'Ada', who: await who(ada, 'ada') }, { id: column(1), name: 'Eve', who: hers }], rounds: [[1, 2]] };
    for (const [browser, handle] of [[ada, 'eve'], [eve, 'ada']] as const) {
      expect((await browser.ask(`/profile/people/${handle}`, undefined, { method: 'DELETE' })).status).toBe(200);
      expect(await (await raw(ada, sheet)).json()).toEqual({ off: { [column(1)]: 'Eve' } });
      await follow(browser, handle);
    }
    // (Ada's word for her is nobody to Bob.)
    expect(await (await raw(bob, { ...sheet, players: [{ ...sheet.players[0], who: null }, sheet.players[1]] })).json()).toEqual({ off: { [column(1)]: '—' } });
    expect((await raw(ada, sheet)).status).toBe(200);
    expect(await record(eve, 'real')).toMatchObject({ rounds: 1, points: 2 });
  });

  it('a guest made someone by an edit keeps their column, its scores and its name, and the record is theirs; later edits too', async () => {
    const guests = { ...SENT, players: [{ name: 'Ada', handle: 'ada' }, { name: 'Evie' }], rounds: [[10, 4], [3, 8]] };
    const id = await kept(ada, guests);
    const linked = { ...guests, players: [guests.players[0], { name: 'Evie', handle: 'eve' }] };
    expect(await (await post(ada, linked)).json()).toEqual({ off: { [column(1)]: '—' } });
    await follow(ada, 'eve');
    await follow(eve, 'ada');
    expect(await kept(ada, linked)).toBe(id);
    expect(await games(eve)).toMatchObject([{ id, yours: null, players: [{ name: 'Ada' }, { name: 'Evie', you: true, handle: 'eve' }], rounds: guests.rounds }]);
    expect(await record(eve, 'real')).toMatchObject({ rounds: 2, won: 1, points: 12 });
    // (As the sheet is sent: the name is the column's, whoever it is and whatever they go by.)
    const [{ players }] = (await games(ada)) as [RealGame];
    expect((await post(ada, { ...linked, players: players.map(({ name }) => ({ name, kept: true })), rounds: [[10, 5], [3, 8]] })).status).toBe(200);
    expect(await games(eve)).toMatchObject([{ players: [{ name: 'Ada' }, { name: 'Evie', handle: 'eve' }], rounds: [[10, 5], [3, 8]] }]);
    expect((await leave(eve, id)).status).toBe(200);
    expect(await games(ada)).toMatchObject([{ players: [{ name: 'Ada' }, { name: 'Evie', handle: null }], rounds: [[10, 5], [3, 8]] }]);
    // (Off it for good: she is not put back.)
    expect(await (await post(ada, linked)).json()).toEqual({ off: { [column(1)]: 'Evie' } });
    expect(await record(eve, 'real')).toMatchObject({ rounds: 0 });
  });

  it('whoever a column was said to be, an edit makes it a guest\'s or someone else\'s, its scores and name left, and the record moves: no longer followed or not', async () => {
    const id = await kept(ada, SENT);
    for (const who of [bob, cy]) expect((await who.ask('/profile/people/ada', undefined, { method: 'DELETE' })).status).toBe(200);
    await follow(ada, 'eve');
    await follow(eve, 'ada');
    // Cyrus is a guest after all; Bob was Eve; and Ada was the last of them, not the first.
    const players = [{ name: 'Ada' }, { name: 'Bob', handle: 'eve' }, { name: 'Cyrus' }, { name: 'Dee', handle: 'ada' }];
    expect(await kept(ada, { ...SENT, players })).toBe(id);
    expect(await games(ada)).toMatchObject([{ id, finished: true, players: [{ name: 'Ada', you: false, handle: null }, { name: 'Bob', handle: 'eve' }, { name: 'Cyrus', handle: null }, { name: 'Dee', you: true, handle: 'ada' }], rounds: SENT.rounds }]);
    for (const who of [bob, cy]) {
      expect(await games(who)).toEqual([]);
      expect(await record(who, 'real')).toMatchObject({ rounds: 0, points: 0 });
    }
    expect(await record(eve, 'real')).toMatchObject({ rounds: 2, points: 12, bestPoints: 8 });
    expect(await record(ada, 'real')).toMatchObject({ rounds: 1, points: 6 });
    // (Off it, and no longer following her, Bob is nobody she can put in it.)
    expect(await (await post(ada, { ...SENT, players: [players[0], { name: 'Bob', handle: 'bob' }, ...players.slice(2)] })).json()).toEqual({ off: { [column(1)]: '—' } });
  });

  it('the guest of a name is made someone in all their writer\'s other games at once: by that writer alone, and only someone who follows them back', async () => {
    const guests = (n: number) => ({ draft: SENT.draft.replace('0', String(n)), players: [{ name: 'Ada', handle: 'ada' }, { name: n % 2 ? 'evie' : 'Evie' }], rounds: [[n, 4]], finished: true });
    const ids = [await kept(ada, guests(1)), await kept(ada, guests(2)), await kept(ada, guests(3))];
    await follow(ada, 'eve');
    await follow(eve, 'ada');
    await follow(bob, 'eve');
    await follow(eve, 'bob');
    const [hers, bobs] = [await who(ada, 'eve'), await who(bob, 'eve')];
    const asked = (browser: Browser, who = hers): Promise<Response> => browser.ask(`/real/guests?${new URLSearchParams({ name: 'Evie', who })}`);
    const link = async (browser: Browser, games: Record<string, string>, who = hers): Promise<Response> => browser.ask('/real/guests', { name: 'Evie', who, games });
    const { games: said } = (await (await asked(ada)).json()) as { games: Record<string, string> };
    expect(Object.keys(said).sort()).toEqual([...ids].sort());
    // No longer following each other: neither said nor done.
    expect((await eve.ask('/profile/people/ada', undefined, { method: 'DELETE' })).status).toBe(200);
    expect((await asked(ada)).status).toBe(400);
    expect((await link(ada, said)).status).toBe(400);
    await follow(eve, 'ada');
    // Anyone else's asking is of their own games.
    expect(await (await link(bob, said, bobs)).json()).toEqual({ games: 0 });
    expect((await link(bob, said)).status).toBe(400);
    expect((await new Browser(server.port).ask('/real/guests', { name: 'Evie', who: hers, games: said })).status).toBe(401);
    expect((await ada.ask('/real/guests', { name: 'Evie', who: hers }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await ada.ask('/real/guests', { name: 'Evie', who: hers })).status).toBe(400);
    expect((await ada.ask('/real/guests', undefined, { method: 'DELETE' })).status).toBe(405);
    expect(await games(eve)).toEqual([]);
    // (One more finished since it was asked: not among them.)
    const since = await kept(ada, guests(4));
    expect(await (await link(ada, said)).json()).toEqual({ games: 3 });
    expect(await (await asked(ada)).json()).toEqual({ games: { [since]: expect.any(String) } });
    expect(await games(eve)).toHaveLength(3);
    expect(await record(eve, 'real')).toMatchObject({ rounds: 3, points: 12 });
  });

  it('whoever is in one takes themselves off it, and whoever wrote it down deletes it: nobody else, and only from our own pages', async () => {
    const id = await kept(ada, SENT);
    expect((await drop(new Browser(server.port), id, { as: await me(bob) })).status).toBe(401);
    for (const gone of [drop, leave]) {
      expect((await gone(bob, id, { origin: 'https://evil.example' })).status).toBe(403);
      expect((await gone(eve, id)).status).toBe(404);
    }
    expect((await drop(bob, id)).status).toBe(404);
    expect((await leave(ada, id)).status).toBe(404);
    expect((await leave(bob, id)).status).toBe(200);
    expect((await leave(bob, id)).status).toBe(404);
    expect(await games(bob)).toEqual([]);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 0 });
    expect(await games(ada)).toMatchObject([{ id, players: [{ name: 'Ada', you: true }, { name: 'Bob', you: false }, { name: 'Cyrus', you: false }, { name: 'Dee', you: false }], rounds: SENT.rounds }]);
    expect(await record(cy, 'real')).toMatchObject({ rounds: 2 });
    expect((await drop(ada, id)).status).toBe(200);
    expect(await games(ada)).toEqual([]);
    expect(await games(cy)).toEqual([]);
    expect(await record(cy, 'real')).toMatchObject({ rounds: 0 });
  });

  it('an account deleted leaves the games it was in to the others, its scores nobody\'s', async () => {
    const id = await kept(ada, SENT);
    expect((await ada.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
    expect(await games(bob)).toMatchObject([{ id, yours: null, players: [{ name: '—', you: false }, { name: 'Bob', you: true }, { name: 'Cyrus', you: false }, { name: 'Dee', you: false }] }]);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 2 });
    expect(rows(join(dir, 'nertz.db'), 'real_game')).toMatchObject([{ id, logged_by: null }]);
  });
});
