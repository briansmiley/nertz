// Games played with real cards, written down: kept and counted by themselves, and the whole way round over the wire.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REAL_LISTED, type RealGame, type RealRounds, type Stats } from '../shared/types';
import { openDb, type Db } from './db';
import { startServer, type NertzServer } from './index';
import { openRounds, type RoundRecord } from './rounds';
import { ACCOUNTS, ADA, BOB, Browser, fakeGoogle, rows, type Googler } from './testkit';

const NOUGHTS: Stats = { rounds: 0, contested: 0, won: 0, tied: 0, nertz: 0, points: 0, bestPoints: null, cards: 0, bestCards: null, nertzLeft: 0, ahead: null, snipes: 0, sniped: 0 };
/** Ada, Bob and a guest: Ada first, then Bob with the guest sitting out, then all level. */
const PLAYERS = [{ name: 'Ada', account: 'ada' }, { name: 'Bob', account: 'bob' }, { name: 'Cy', account: null }];
const ROUNDS: RealRounds = [[10, 4, -2], [3, 8, null], [5, 5, 5]];

describe('real games kept', () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(':memory:');
  });
  afterEach(() => db.close());
  const count = (table: string): number => (db.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;

  it('are a record of their own: points and places, with no cards, Nertz or snipes, and no part of any other', () => {
    const rounds = openRounds(db);
    rounds.saveReal('ada', 'd1', PLAYERS, ROUNDS, true);
    const adas = { ...NOUGHTS, rounds: 3, contested: 3, won: 1, tied: 1, points: 18, bestPoints: 10, ahead: 0.5 };
    expect(rounds.stats('ada', 'real')).toEqual(adas);
    expect(rounds.stats('bob', 'real')).toEqual({ ...NOUGHTS, rounds: 3, contested: 3, won: 1, tied: 1, points: 17, bestPoints: 8, ahead: (0.5 + 1 + 0.5) / 3 });
    for (const among of ['all', 'humans', 'mixed', 'bots'] as const) expect(rounds.stats('ada', among)).toEqual(NOUGHTS);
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

  it('a score alone adds to points alone, and a tie below first is level only between those two', () => {
    const rounds = openRounds(db);
    rounds.saveReal('ada', 'd1', PLAYERS, [[8, null, null], [3, 3, 4]], true);
    rounds.saveReal('bob', 'd2', PLAYERS, [[2, 2, null]], true);
    expect(rounds.stats('ada', 'real')).toMatchObject({ rounds: 3, contested: 2, won: 0, tied: 1, points: 13, bestPoints: 8 });
    expect(rounds.record('ada', 'bob', 'real').versus).toMatchObject({ contested: 2, won: 0, tied: 2, edge: 0, points: 5, theirs: 5 });
  });

  it('one sent again is that game as it is sent now: an edit, counted as it now is; a draft is one game of its writer\'s', () => {
    const rounds = openRounds(db);
    const id = rounds.saveReal('ada', 'd1', PLAYERS, ROUNDS, true, 1)!;
    expect(rounds.saveReal('ada', 'd1', PLAYERS, ROUNDS, true, 2)).toBe(id);
    expect([count('real_game'), count('real_player'), count('real_score')]).toEqual([1, 3, 8]);
    // Bob's 8 in the second round was 18: now he has the most, and Ada is behind him there.
    const edited: RealRounds = [[10, 4, -2], [3, 18, null], [5, 5, 5]];
    expect(rounds.saveReal('ada', 'd1', PLAYERS, edited, true, 3)).toBe(id);
    expect(rounds.real('ada')).toMatchObject([{ id, at: 1, finished: true, rounds: edited }]);
    expect(rounds.stats('bob', 'real')).toMatchObject({ points: 27, bestPoints: 18 });
    expect(rounds.record('bob', 'ada', 'real').versus).toMatchObject({ points: 18, theirs: 27 });
    // (A round taken out, and a player: the record follows. Sent unfinished, a finished game stays finished.)
    expect(rounds.saveReal('ada', 'd1', [PLAYERS[0]!, PLAYERS[2]!], [[10, -2], [null, null]], false)).toBe(id);
    expect(rounds.real('ada')).toMatchObject([{ id, finished: true, players: [{ name: 'Ada' }, { name: 'Cy' }], rounds: [[10, -2]] }]);
    expect(rounds.stats('bob', 'real')).toEqual(NOUGHTS);
    expect(rounds.stats('ada', 'real')).toMatchObject({ rounds: 1, won: 1, points: 10 });
    expect([count('real_game'), count('real_player'), count('real_score')]).toEqual([1, 2, 2]);
    // (Another sheet of hers, and the same draft from someone else, are games of their own; and hers again once it is deleted.)
    expect(rounds.saveReal('ada', 'd2', PLAYERS, ROUNDS, true)).not.toBe(id);
    expect(rounds.saveReal('bob', 'd1', PLAYERS, ROUNDS, true)).not.toBe(id);
    expect(rounds.unreal('ada', id)).toBe(true);
    expect(rounds.saveReal('ada', 'd1', PLAYERS, ROUNDS, true)).not.toBe(id);
    expect(count('real_game')).toBe(3);
  });

  it('one being written counts for nobody and is its writer\'s alone to see, first of theirs, until it is finished; a writer has one at a time', () => {
    const rounds = openRounds(db);
    const done = rounds.saveReal('ada', 'd0', PLAYERS, ROUNDS, true, 1)!;
    const id = rounds.saveReal('ada', 'd1', PLAYERS, ROUNDS.slice(0, 1), false, 2)!;
    expect(rounds.real('ada')).toMatchObject([{ id, finished: false, draft: 'd1', rounds: ROUNDS.slice(0, 1) }, { id: done, finished: true, draft: 'd0' }]);
    expect(rounds.real('bob')).toMatchObject([{ id: done }]);
    expect(rounds.real('bob', 0, id)).toEqual([]);
    expect(rounds.stats('bob', 'real')).toMatchObject({ rounds: 3 });
    // Round by round: the same game, as it now is.
    expect(rounds.saveReal('ada', 'd1', PLAYERS, ROUNDS.slice(0, 2), false, 3)).toBe(id);
    expect(rounds.real('ada', 0, id)).toMatchObject([{ id, at: 2, rounds: ROUNDS.slice(0, 2) }]);
    // A new one takes its place.
    const next = rounds.saveReal('ada', 'd2', PLAYERS, [], false)!;
    expect(rounds.real('ada').map((g) => g.id)).toEqual([next, done]);
    // Finished, it is on everyone's record; sent again finished, the same.
    expect(rounds.saveReal('ada', 'd2', PLAYERS, ROUNDS, true)).toBe(next);
    expect(rounds.saveReal('ada', 'd2', PLAYERS, ROUNDS, true)).toBe(next);
    expect(rounds.real('bob').map((g) => g.id)).toEqual([next, done]);
    expect(rounds.stats('bob', 'real')).toMatchObject({ rounds: 6 });
    // One emptied of players before it was finished is none; and so is the one of an account gone.
    const empty = rounds.saveReal('ada', 'd3', PLAYERS, [], false)!;
    // (The finished one, sent late as it was being written, leaves the one begun since.)
    expect(rounds.saveReal('ada', 'd2', PLAYERS, ROUNDS, false)).toBe(next);
    expect(rounds.real('ada').map((g) => g.id)).toEqual([empty, next, done]);
    expect(rounds.saveReal('ada', 'd3', [], [], false)).toBeNull();
    expect(rounds.real('ada', 0, empty)).toEqual([]);
    rounds.saveReal('ada', 'd4', PLAYERS, ROUNDS, false);
    rounds.forget('ada');
    expect(count('real_game')).toBe(2);
  });

  it('are listed, the latest first, to whoever wrote one down and to everyone with an account in it, a page at a time', () => {
    const rounds = openRounds(db);
    const first = rounds.saveReal('ada', 'd1', PLAYERS, ROUNDS, true, 1)!;
    const second = rounds.saveReal('bob', 'd1', [{ name: 'Bob', account: 'bob' }, { name: 'Dee', account: null }], [[1, 2]], true, 2)!;
    const sheet = (id: string, at: number, mine: boolean, you: string): RealGame => ({ id, at, mine, ...(mine && { draft: 'd1' }), finished: true, players: PLAYERS.map((p) => ({ name: p.name, you: p.account === you, handle: null })), rounds: ROUNDS });
    expect(rounds.real('ada')).toEqual([sheet(first, 1, true, 'ada')]);
    expect(rounds.real('bob')).toEqual([{ id: second, at: 2, mine: true, draft: 'd1', finished: true, players: [{ name: 'Bob', you: true, handle: null }, { name: 'Dee', you: false, handle: null }], rounds: [[1, 2]] }, sheet(first, 1, false, 'bob')]);
    expect(rounds.real('bob', 1)).toEqual([sheet(first, 1, false, 'bob')]);
    expect(rounds.real('bob', 0, first)).toEqual([sheet(first, 1, false, 'bob')]);
    expect(rounds.real('eve')).toEqual([]);
    expect(rounds.real('eve', 0, first)).toEqual([]);
    for (let i = 0; i < REAL_LISTED; i++) rounds.saveReal('ada', `x${i}`, PLAYERS, ROUNDS, true, 10 + i);
    expect(rounds.real('ada')).toHaveLength(REAL_LISTED);
    expect(rounds.real('ada', REAL_LISTED).map((g) => g.id)).toEqual([first]);
  });

  it('someone in one takes themselves off it, their scores left as a guest\'s; whoever wrote it down deletes it; nobody else does either', () => {
    const rounds = openRounds(db);
    const id = rounds.saveReal('ada', 'd1', PLAYERS, ROUNDS, true)!;
    const adas = rounds.stats('ada', 'real');
    expect(rounds.unreal('eve', id)).toBe(false);
    expect(rounds.unreal('bob', 'no such game')).toBe(false);
    expect(rounds.unreal('bob', id)).toBe(true);
    expect(rounds.unreal('bob', id)).toBe(false);
    expect(rounds.real('bob')).toEqual([]);
    expect(rounds.stats('bob', 'real')).toEqual(NOUGHTS);
    expect(rounds.real('ada')).toMatchObject([{ players: [{ name: 'Ada', you: true }, { name: 'Bob', you: false }, { name: 'Cy', you: false }], rounds: ROUNDS }]);
    expect(rounds.stats('ada', 'real')).toEqual(adas);
    expect(rounds.unreal('ada', id)).toBe(true);
    expect(rounds.real('ada')).toEqual([]);
    expect(rounds.stats('ada', 'real')).toEqual(NOUGHTS);
    expect([count('real_game'), count('real_player'), count('real_score')]).toEqual([0, 0, 0]);
  });

  it('a guest of a name, in any case, is made someone in every finished game its writer wrote down that they are not in, the name and scores left', () => {
    const rounds = openRounds(db);
    const game = (by: string, draft: string, names: (string | [string, string])[], finished = true): string =>
      rounds.saveReal(by, draft, names.map((n) => (typeof n === 'string' ? { name: n, account: null } : { name: n[0], account: n[1] })), [names.map((_, i) => i + 1)], finished)!;
    const cys = ['Cy', 'CY', ' cy '].map((name, i) => game('ada', `d${i}`, [['Ada', 'ada'], name]));
    const others = [
      game('ada', 'in', [['Cyrus', 'cy'], 'Cy']), // (already in it)
      game('ada', 'two', ['Cy', 'cy']), // (which of them is not known)
      game('ada', 'else', [['Ada', 'ada'], 'Cyd']),
      game('bob', 'bobs', [['Bob', 'bob'], 'Cy']),
      game('ada', 'writing', [['Ada', 'ada'], 'Cy'], false),
    ];
    const before = others.map((id) => [...rounds.real('ada', 0, id), ...rounds.real('bob', 0, id)]);
    expect(rounds.realGuests('ada', 'cy', 'cy')).toBe(3);
    expect(rounds.linkReal('ada', 'cy', 'cy')).toBe(3);
    expect(rounds.realGuests('ada', 'cy', 'cy')).toBe(0);
    expect(cys.map((id) => rounds.real('cy', 0, id)[0]!.players[1])).toMatchObject([{ name: 'Cy', you: true }, { name: 'CY', you: true }, { name: ' cy ', you: true }]);
    expect(others.map((id) => [...rounds.real('ada', 0, id), ...rounds.real('bob', 0, id)])).toEqual(before);
    expect(rounds.stats('cy', 'real')).toMatchObject({ rounds: 4, points: 7 });
  });

  it('an account gone leaves its scores nobody\'s and with no name, and a game it wrote down nobody\'s to delete', () => {
    const rounds = openRounds(db);
    const id = rounds.saveReal('ada', 'd1', PLAYERS, ROUNDS, true)!;
    const bobs = rounds.stats('bob', 'real');
    rounds.forget('ada');
    expect(rounds.real('ada')).toEqual([]);
    expect(rounds.stats('ada', 'real')).toEqual(NOUGHTS);
    expect(rounds.real('bob')).toMatchObject([{ id, mine: false, players: [{ name: '—', you: false }, { name: 'Bob', you: true }, { name: 'Cy', you: false }], rounds: ROUNDS }]);
    expect(rounds.stats('bob', 'real')).toEqual(bobs);
    expect(rounds.unreal('ada', id)).toBe(false);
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
  const games = async (browser: Browser): Promise<RealGame[]> => (await (await browser.ask('/real')).json()) as RealGame[];
  const record = async (browser: Browser, among: string): Promise<Stats> => (await (await browser.ask(`/stats?among=${among}&results`)).json()) as Stats;
  const follow = async (browser: Browser, handle: string): Promise<void> => void expect((await browser.ask(`/profile/people/${handle}`, undefined, { method: 'PUT' })).status).toBe(200);
  const drop = (browser: Browser, id: string, origin?: string): Promise<Response> => browser.ask(`/real/${id}`, undefined, { method: 'DELETE', ...(origin && { origin }) });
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

  it('says a shared first is a tie, and still a win to a window that counts only wins and losses', async () => {
    expect((await ada.ask('/real', { ...SENT, rounds: [[9, 9, null, null], [null, 11, null, null]] })).status).toBe(200);
    expect(await (await bob.ask('/stats?among=real')).json()).toMatchObject({ rounds: 2, won: 1 });
    expect(await (await ada.ask('/stats/bob?among=real')).json()).toMatchObject({ stats: { rounds: 2, won: 1 }, versus: { rounds: 1, ahead: 0, behind: 0 } });
    const stats = { rounds: 2, contested: 1, won: 0, tied: 1 };
    expect(await (await bob.ask('/stats?among=real&results')).json()).toMatchObject(stats);
    expect(await (await ada.ask('/stats/bob?among=real&results')).json()).toMatchObject({ stats, versus: { contested: 1, won: 0, tied: 1 } });
  });

  it('one written down is on the record of everyone with an account in it, at once and unasked, as real rounds and no others', async () => {
    const logged = await ada.ask('/real', SENT);
    expect(logged.status).toBe(200);
    const { id } = (await logged.json()) as { id: string };
    const players = (you: number) => ['Ada', 'Bob', 'Cyrus', 'Dee'].map((name, i) => ({ name, you: i === you, handle: ['ada', 'bob', 'cyrus', null][i] }));
    expect(await games(ada)).toEqual([{ id, at: expect.any(Number), mine: true, draft: SENT.draft, finished: true, players: players(0), rounds: SENT.rounds }]);
    expect(await games(bob)).toMatchObject([{ id, mine: false, players: players(1) }]);
    expect(await games(cy)).toMatchObject([{ id, mine: false, players: players(2) }]);
    expect(await games(eve)).toEqual([]);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 2, won: 1, points: 12, bestPoints: 8 });
    expect(await record(bob, 'all')).toMatchObject({ rounds: 0 });
    expect(((await (await ada.ask('/stats/bob?among=real')).json()) as { versus: { rounds: number } }).versus).toMatchObject({ rounds: 2, ahead: 1, behind: 1 });
    // Sent again (its answer never came), it is the same game, counted once.
    expect(await (await ada.ask('/real', SENT)).json()).toEqual({ id });
    expect(await games(bob)).toHaveLength(1);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 2, points: 12 });
  });

  it('one with a player it cannot be kept for says which: a handle that is no longer theirs, someone who no longer follows them, someone twice', async () => {
    const problem = async (sent: object): Promise<unknown> => {
      const res = await ada.ask('/real', sent);
      expect(res.status).toBe(400);
      return res.json();
    };
    expect(await problem({ ...SENT, players: [{ name: 'Dee' }, { name: 'Ada', handle: 'ada' }, { name: 'Ada', handle: 'ada' }], rounds: [[1, 2, 3]] })).toEqual({ player: 2 });
    expect((await bob.ask('/profile', { name: 'Bob', handle: 'robert' }, { method: 'PUT' })).status).toBe(200);
    expect(await problem(SENT)).toEqual({ player: 1 });
    expect((await ada.ask('/real', { ...SENT, players: [{ name: 'Ada', handle: 'ada' }, { name: 'Bob', handle: 'robert' }, { name: 'Cyrus', handle: 'cyrus' }, { name: 'Dee' }] })).status).toBe(200);
    expect((await cy.ask('/profile/people/ada', undefined, { method: 'DELETE' })).status).toBe(200);
    expect(await problem({ ...SENT, draft: SENT.draft.replace('0', '1') })).toEqual({ player: 1 });
    expect(await problem({ ...SENT, draft: SENT.draft.replace('0', '1'), players: [{ name: 'Ada', handle: 'ada' }, { name: 'Bob', handle: 'robert' }, { name: 'Cyrus', handle: 'cyrus' }, { name: 'Dee' }] })).toEqual({ player: 2 });
    expect(await problem({ ...SENT, players: [{ name: 'Ada', handle: 'ada' }, { name: 'Bob', handle: 'robert' }], rounds: [] })).toBeNull();
  });

  it('one being written is kept round by round, seen by its writer alone and on nobody\'s record, until Finish', async () => {
    const writing = { ...SENT, rounds: SENT.rounds.slice(0, 1), finished: false };
    // (Before it has a round, and with a player alone: it is being written.)
    expect((await ada.ask('/real', { ...writing, players: [{ name: 'Ada', handle: 'ada' }], rounds: [] })).status).toBe(200);
    const { id } = (await (await ada.ask('/real', writing)).json()) as { id: string };
    expect(await games(ada)).toMatchObject([{ id, finished: false, draft: SENT.draft, rounds: writing.rounds }]);
    expect(await games(bob)).toEqual([]);
    expect((await bob.ask(`/real/${id}`)).status).toBe(404);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 0 });
    // Taken up elsewhere (another browser of hers), where it was left.
    const elsewhere = await signedIn(ADA);
    expect(await (await elsewhere.ask(`/real/${id}`)).json()).toMatchObject({ id, finished: false, rounds: writing.rounds });
    expect(await (await ada.ask('/real', SENT)).json()).toEqual({ id });
    expect(await games(bob)).toMatchObject([{ id, finished: true, mine: false }]);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 2 });
    expect((await ada.ask('/real', { ...SENT, finished: false, players: [], rounds: [] })).status).toBe(400);
  });

  it('one finished is its writer\'s to edit, and everyone\'s record follows: someone in it already stays, followed or not', async () => {
    const { id } = (await (await ada.ask('/real', SENT)).json()) as { id: string };
    expect((await cy.ask('/profile/people/ada', undefined, { method: 'DELETE' })).status).toBe(200);
    const edited = { ...SENT, rounds: [[10, 4, -2, null], [3, 18, 0, 6]] };
    expect(await (await ada.ask('/real', edited)).json()).toEqual({ id });
    expect(await record(bob, 'real')).toMatchObject({ rounds: 2, points: 22, bestPoints: 18 });
    expect(await (await bob.ask(`/real/${id}`)).json()).toMatchObject({ id, mine: false, rounds: edited.rounds });
    expect((await bob.ask(`/real/${id}`)).status).toBe(200);
    // (Someone not in it, and not known, is still not taken; Bob's sheet of that draft is his own, not hers.)
    expect(await (await ada.ask('/real', { ...edited, players: [...edited.players, { name: 'Eve', handle: 'eve' }], rounds: [[1, 2, 3, 4, 5]] })).json()).toEqual({ player: 4 });
    const bobs = (await (await bob.ask('/real', { ...SENT, players: [{ name: 'Bob', handle: 'bob' }, { name: 'Dee' }], rounds: [[1, 2]] })).json()) as { id: string };
    expect(bobs.id).not.toBe(id);
    expect(await games(ada)).toMatchObject([{ id, rounds: edited.rounds }]);
  });

  it('tells a private page\'s handle to nobody in it but its writer, who can still edit it with them in it', async () => {
    expect((await ada.ask('/real', SENT)).status).toBe(200);
    expect((await cy.ask('/profile', { private: true }, { method: 'PUT' })).status).toBe(200);
    const handles = async (who: Browser) => (await games(who))[0]!.players.map((p) => p.handle);
    expect(await handles(bob)).toEqual(['ada', 'bob', null, null]);
    for (const who of [ada, cy]) expect(await handles(who)).toEqual(['ada', 'bob', 'cyrus', null]);
    expect((await ada.ask('/real', SENT)).status).toBe(200);
    expect(await games(cy)).toHaveLength(1);
  });

  it('is kept for whoever wrote it alone: not for someone signed in since, in another window of that browser', async () => {
    const { id } = (await (await ada.ask('/profile')).json()) as { id: string };
    const guests = { ...SENT, by: id, players: [{ name: 'Dee' }, { name: 'Eli' }], rounds: [[1, 2]], finished: false };
    expect((await bob.ask('/real', guests)).status).toBe(401);
    expect(await games(bob)).toEqual([]);
    expect((await ada.ask('/real', guests)).status).toBe(200);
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
      { ...SENT, rounds: [[100, 2, 3, 4]] },
      { ...SENT, rounds: [['1', 2, 3, 4]] },
      { players: SENT.players },
      { ...SENT, draft: undefined },
      { ...SENT, draft: 'x' },
      { ...SENT, finished: undefined },
      [],
    ];
    for (const sent of refused) expect((await ada.ask('/real', sent)).status, JSON.stringify(sent)).toBe(400);
    expect(await games(ada)).toEqual([]);
    // (Two guests may share a name; whoever wrote it down need not be in it.)
    expect((await ada.ask('/real', { draft: SENT.draft, players: [{ name: 'Dee' }, { name: 'Dee' }], rounds: [[1, -99]], finished: true })).status).toBe(200);
    expect(await games(ada)).toMatchObject([{ mine: true, players: [{ name: 'Dee', you: false, handle: null }, { name: 'Dee', you: false, handle: null }] }]);
  });

  it('takes for a player only someone who follows its writer back: not one they only follow, nor one who only follows them', async () => {
    const eves = { ...SENT, players: [{ name: 'Ada', handle: 'ada' }, { name: 'Eve', handle: 'eve' }], rounds: [[1, 2]] };
    await follow(ada, 'eve');
    expect(await (await ada.ask('/real', eves)).json()).toEqual({ player: 1 });
    expect(await (await eve.ask('/real', eves)).json()).toEqual({ player: 0 });
    await follow(eve, 'ada');
    expect((await ada.ask('/real', eves)).status).toBe(200);
    expect(await record(eve, 'real')).toMatchObject({ rounds: 1, points: 2 });
  });

  it('a guest made someone by an edit keeps their column, its scores and its name, and the record is theirs; later edits too', async () => {
    const guests = { ...SENT, players: [{ name: 'Ada', handle: 'ada' }, { name: 'Evie' }], rounds: [[10, 4], [3, 8]] };
    const { id } = (await (await ada.ask('/real', guests)).json()) as { id: string };
    const linked = { ...guests, players: [guests.players[0], { name: 'Evie', handle: 'eve' }] };
    expect(await (await ada.ask('/real', linked)).json()).toEqual({ player: 1 });
    await follow(ada, 'eve');
    await follow(eve, 'ada');
    expect(await (await ada.ask('/real', linked)).json()).toEqual({ id });
    expect(await games(eve)).toMatchObject([{ id, mine: false, players: [{ name: 'Ada' }, { name: 'Evie', you: true, handle: 'eve' }], rounds: guests.rounds }]);
    expect(await record(eve, 'real')).toMatchObject({ rounds: 2, won: 1, points: 12 });
    // (As the sheet is sent: the name is the column's, whoever it is and whatever they go by.)
    const [{ players }] = (await games(ada)) as [RealGame];
    expect((await ada.ask('/real', { ...linked, players: players.map(({ name, handle }) => ({ name, ...(handle && { handle }) })), rounds: [[10, 5], [3, 8]] })).status).toBe(200);
    expect(await games(eve)).toMatchObject([{ players: [{ name: 'Ada' }, { name: 'Evie', handle: 'eve' }], rounds: [[10, 5], [3, 8]] }]);
    expect((await drop(eve, id)).status).toBe(200);
    expect(await games(ada)).toMatchObject([{ players: [{ name: 'Ada' }, { name: 'Evie', handle: null }], rounds: [[10, 5], [3, 8]] }]);
    expect(await record(eve, 'real')).toMatchObject({ rounds: 0 });
  });

  it('whoever a column was said to be, an edit makes it a guest\'s or someone else\'s, its scores and name left, and the record moves: no longer followed or not', async () => {
    const { id } = (await (await ada.ask('/real', SENT)).json()) as { id: string };
    for (const who of [bob, cy]) expect((await who.ask('/profile/people/ada', undefined, { method: 'DELETE' })).status).toBe(200);
    await follow(ada, 'eve');
    await follow(eve, 'ada');
    // Cyrus is a guest after all; Bob was Eve; and Ada was the last of them, not the first.
    const players = [{ name: 'Ada' }, { name: 'Bob', handle: 'eve' }, { name: 'Cyrus' }, { name: 'Dee', handle: 'ada' }];
    expect(await (await ada.ask('/real', { ...SENT, players })).json()).toEqual({ id });
    expect(await games(ada)).toMatchObject([{ id, finished: true, players: [{ name: 'Ada', you: false, handle: null }, { name: 'Bob', handle: 'eve' }, { name: 'Cyrus', handle: null }, { name: 'Dee', you: true, handle: 'ada' }], rounds: SENT.rounds }]);
    for (const who of [bob, cy]) {
      expect(await games(who)).toEqual([]);
      expect(await record(who, 'real')).toMatchObject({ rounds: 0, points: 0 });
    }
    expect(await record(eve, 'real')).toMatchObject({ rounds: 2, points: 12, bestPoints: 8 });
    expect(await record(ada, 'real')).toMatchObject({ rounds: 1, points: 6 });
    // (Off it, and no longer following her, Bob is nobody she can put in it.)
    expect(await (await ada.ask('/real', { ...SENT, players: [players[0], { name: 'Bob', handle: 'bob' }, ...players.slice(2)] })).json()).toEqual({ player: 1 });
  });

  it('the guest of a name is made someone in all their writer\'s other games at once: by that writer alone, and only someone who follows them back', async () => {
    const guests = (n: number) => ({ draft: SENT.draft.replace('0', String(n)), players: [{ name: 'Ada', handle: 'ada' }, { name: n % 2 ? 'evie' : 'Evie' }], rounds: [[n, 4]], finished: true });
    for (const n of [1, 2, 3]) expect((await ada.ask('/real', guests(n))).status).toBe(200);
    const who = { name: 'Evie', handle: 'eve' };
    const asked = (browser: Browser, { name, handle } = who): Promise<Response> => browser.ask(`/real/guests?${new URLSearchParams({ name, handle })}`);
    // Not yet following each other: neither said nor done.
    await follow(ada, 'eve');
    expect((await asked(ada)).status).toBe(400);
    expect((await ada.ask('/real/guests', who)).status).toBe(400);
    await follow(eve, 'ada');
    expect(await (await asked(ada)).json()).toEqual({ games: 3 });
    // Anyone else's asking is of their own games.
    await follow(bob, 'eve');
    await follow(eve, 'bob');
    expect(await (await bob.ask('/real/guests', who)).json()).toEqual({ games: 0 });
    expect((await new Browser(server.port).ask('/real/guests', who)).status).toBe(401);
    expect((await ada.ask('/real/guests', who, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await ada.ask('/real/guests', { name: 'Evie' })).status).toBe(400);
    expect((await ada.ask('/real/guests', undefined, { method: 'DELETE' })).status).toBe(405);
    expect(await games(eve)).toEqual([]);
    expect(await (await ada.ask('/real/guests', who)).json()).toEqual({ games: 3 });
    expect(await (await asked(ada)).json()).toEqual({ games: 0 });
    expect(await games(eve)).toHaveLength(3);
    expect(await record(eve, 'real')).toMatchObject({ rounds: 3, points: 12 });
  });

  it('whoever is in one takes themselves off it, and whoever wrote it down deletes it: nobody else, and only from our own pages', async () => {
    const { id } = (await (await ada.ask('/real', SENT)).json()) as { id: string };
    expect((await drop(new Browser(server.port), id)).status).toBe(401);
    expect((await drop(bob, id, 'https://evil.example')).status).toBe(403);
    expect((await drop(eve, id)).status).toBe(404);
    expect((await drop(bob, id)).status).toBe(200);
    expect((await drop(bob, id)).status).toBe(404);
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
    const { id } = (await (await ada.ask('/real', SENT)).json()) as { id: string };
    expect((await ada.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
    expect(await games(bob)).toMatchObject([{ id, mine: false, players: [{ name: '—', you: false }, { name: 'Bob', you: true }, { name: 'Cyrus', you: false }, { name: 'Dee', you: false }] }]);
    expect(await record(bob, 'real')).toMatchObject({ rounds: 2 });
    expect(rows(join(dir, 'nertz.db'), 'real_game')).toMatchObject([{ id, logged_by: null }]);
  });
});
