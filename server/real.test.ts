// Games played with real cards, written down: kept and counted by themselves, and the whole way round over the wire.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealGame, RealRounds, Stats } from '../shared/types';
import { openDb, type Db } from './db';
import { startServer, type NertzServer } from './index';
import { openRounds, type RoundRecord } from './rounds';
import { ACCOUNTS, ADA, BOB, Browser, fakeGoogle, rows, type Googler } from './testkit';

const NOUGHTS: Stats = { rounds: 0, won: 0, nertz: 0, points: 0, bestPoints: null, cards: 0, bestCards: null, nertzLeft: 0, ahead: null, snipes: 0, sniped: 0 };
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
    rounds.logReal('ada', 'd1', PLAYERS, ROUNDS);
    const adas = { ...NOUGHTS, rounds: 3, won: 2, points: 18, bestPoints: 10, ahead: 0.5 };
    expect(rounds.stats('ada', 'real')).toEqual(adas);
    expect(rounds.stats('bob', 'real')).toEqual({ ...NOUGHTS, rounds: 3, won: 2, points: 17, bestPoints: 8, ahead: (0.5 + 1 + 0.5) / 3 });
    for (const among of ['all', 'humans', 'mixed', 'bots'] as const) expect(rounds.stats('ada', among)).toEqual(NOUGHTS);
    const versus = rounds.versus('ada', 'bob', 'real');
    expect(versus).toMatchObject({ rounds: 3, ahead: 1, behind: 1, points: 18, theirs: 17, snipes: 0, sniped: 0 });
    expect(versus.edge).toBeCloseTo(-1 / 6);
    expect(rounds.versus('ada', 'bob')).toMatchObject({ rounds: 0 });
    // A round played here is no part of it, nor it of that round's.
    const hand = (seat: number, account: string, delta: number): RoundRecord['hands'][number] => ({ seat, player: seat + 1, name: account, account, bot: null, out: null, played: delta, nertzLeft: 0, delta });
    rounds.keep({ game: 'g1', code: 'TEST', number: 1, end: { by: 'jam' }, ms: 1000, hands: [hand(0, 'ada', 12), hand(1, 'bob', 5)], snipes: [], reshuffles: 0 });
    expect(rounds.stats('ada', 'real')).toEqual(adas);
    expect(rounds.stats('ada')).toMatchObject({ rounds: 1, points: 12, cards: 12 });
    expect(rounds.total()).toMatchObject({ games: 1, rounds: 1 });
    expect(rounds.logs(null)).toHaveLength(1);
  });

  it('one sent again is the game it was, kept once: a draft is one game of its writer\'s', () => {
    const rounds = openRounds(db);
    const id = rounds.logReal('ada', 'd1', PLAYERS, ROUNDS, 1);
    const adas = rounds.stats('ada', 'real');
    expect(rounds.logReal('ada', 'd1', PLAYERS, [[1, 2, 3]], 2)).toBe(id);
    expect(rounds.real('ada')).toMatchObject([{ id, at: 1, rounds: ROUNDS }]);
    expect(rounds.stats('ada', 'real')).toEqual(adas);
    expect([count('real_game'), count('real_player'), count('real_score')]).toEqual([1, 3, 8]);
    // (Another sheet of hers, and the same draft from someone else, are games of their own; and hers again once it is deleted.)
    expect(rounds.logReal('ada', 'd2', PLAYERS, ROUNDS)).not.toBe(id);
    expect(rounds.logReal('bob', 'd1', PLAYERS, ROUNDS)).not.toBe(id);
    expect(rounds.unreal('ada', id)).toBe(true);
    expect(rounds.logReal('ada', 'd1', PLAYERS, ROUNDS)).not.toBe(id);
    expect(count('real_game')).toBe(3);
  });

  it('are listed, the latest first, to whoever wrote one down and to everyone with an account in it', () => {
    const rounds = openRounds(db);
    const first = rounds.logReal('ada', 'd1', PLAYERS, ROUNDS, 1);
    const second = rounds.logReal('bob', 'd1', [{ name: 'Bob', account: 'bob' }, { name: 'Dee', account: null }], [[1, 2]], 2);
    const sheet = (id: string, at: number, mine: boolean, you: string): RealGame => ({ id, at, mine, players: PLAYERS.map((p) => ({ name: p.name, you: p.account === you })), rounds: ROUNDS });
    expect(rounds.real('ada')).toEqual([sheet(first, 1, true, 'ada')]);
    expect(rounds.real('bob')).toEqual([{ id: second, at: 2, mine: true, players: [{ name: 'Bob', you: true }, { name: 'Dee', you: false }], rounds: [[1, 2]] }, sheet(first, 1, false, 'bob')]);
    expect(rounds.real('eve')).toEqual([]);
  });

  it('someone in one takes themselves off it, their scores left as a guest\'s; whoever wrote it down deletes it; nobody else does either', () => {
    const rounds = openRounds(db);
    const id = rounds.logReal('ada', 'd1', PLAYERS, ROUNDS);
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

  it('an account gone leaves its scores nobody\'s and with no name, and a game it wrote down nobody\'s to delete', () => {
    const rounds = openRounds(db);
    const id = rounds.logReal('ada', 'd1', PLAYERS, ROUNDS);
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
  const record = async (browser: Browser, among: string): Promise<Stats> => (await (await browser.ask(`/stats?among=${among}`)).json()) as Stats;
  const drop = (browser: Browser, id: string, origin?: string): Promise<Response> => browser.ask(`/real/${id}`, undefined, { method: 'DELETE', ...(origin && { origin }) });
  /** Ada, Bob (whom she follows), Cyrus (who follows her) and a guest. */
  const SENT = { draft: '0f8fad5b-d9cb-469f-a165-70867728950e', players: [{ handle: 'ada' }, { handle: 'Bob' }, { handle: 'cyrus' }, { name: '  Dee  ' }], rounds: [[10, 4, -2, null], [3, 8, 0, 6]] };
  let ada: Browser, bob: Browser, cy: Browser, eve: Browser;

  beforeEach(async () => {
    fakeGoogle([ADA, BOB, CY, EVE]);
    dir = mkdtempSync(join(tmpdir(), 'nertz-real-'));
    server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), accounts: ACCOUNTS });
    [ada, bob, cy, eve] = [await signedIn(ADA), await signedIn(BOB), await signedIn(CY), await signedIn(EVE)];
    expect((await ada.ask('/profile/people/bob', undefined, { method: 'PUT' })).status).toBe(200);
    expect((await cy.ask('/profile/people/ada', undefined, { method: 'PUT' })).status).toBe(200);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('one written down is on the record of everyone with an account in it, at once and unasked, as real rounds and no others', async () => {
    const logged = await ada.ask('/real', SENT);
    expect(logged.status).toBe(200);
    const { id } = (await logged.json()) as { id: string };
    const players = (you: number) => ['Ada', 'Bob', 'Cyrus', 'Dee'].map((name, i) => ({ name, you: i === you }));
    expect(await games(ada)).toEqual([{ id, at: expect.any(Number), mine: true, players: players(0), rounds: SENT.rounds }]);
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

  it('one with a player it cannot be kept for says which: a handle that is no longer theirs, someone no longer followed, someone twice', async () => {
    const problem = async (sent: object): Promise<unknown> => {
      const res = await ada.ask('/real', sent);
      expect(res.status).toBe(400);
      return res.json();
    };
    expect(await problem({ ...SENT, players: [{ name: 'Dee' }, { handle: 'ada' }, { handle: 'ada' }], rounds: [[1, 2, 3]] })).toEqual({ player: 2 });
    expect((await bob.ask('/profile', { handle: 'robert' }, { method: 'PUT' })).status).toBe(200);
    expect(await problem(SENT)).toEqual({ player: 1 });
    expect((await ada.ask('/real', { ...SENT, players: [{ handle: 'ada' }, { handle: 'robert' }, { handle: 'cyrus' }, { name: 'Dee' }] })).status).toBe(200);
    expect((await cy.ask('/profile/people/ada', undefined, { method: 'DELETE' })).status).toBe(200);
    expect(await problem({ ...SENT, draft: SENT.draft.replace('0', '1') })).toEqual({ player: 1 });
    expect(await problem({ ...SENT, draft: SENT.draft.replace('0', '1'), players: [{ handle: 'ada' }, { handle: 'robert' }, { handle: 'cyrus' }, { name: 'Dee' }] })).toEqual({ player: 2 });
    expect(await problem({ ...SENT, rounds: [] })).toBeNull();
  });

  it('is taken only from someone signed in, on our own pages, of players they follow or who follow them, and scores that are scores', async () => {
    expect((await new Browser(server.port).ask('/real')).status).toBe(401);
    expect((await new Browser(server.port).ask('/real', SENT)).status).toBe(401);
    expect((await ada.ask('/real', SENT, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await ada.ask('/real', undefined, { method: 'PUT' })).status).toBe(405);
    const refused = [
      { ...SENT, players: [{ handle: 'ada' }, { handle: 'eve' }], rounds: [[1, 2]] }, // (neither follows the other)
      { ...SENT, players: [{ handle: 'ada' }, { handle: 'nobody' }], rounds: [[1, 2]] },
      { ...SENT, players: [{ handle: 'ada' }, { handle: 'ADA' }], rounds: [[1, 2]] },
      { ...SENT, players: [{ handle: 'ada' }], rounds: [[1]] },
      { ...SENT, players: [{ handle: 'ada' }, { name: ' ' }], rounds: [[1, 2]] },
      { ...SENT, rounds: [] },
      { ...SENT, rounds: [[1, 2, 3]] },
      { ...SENT, rounds: [[null, null, null, null]] },
      { ...SENT, rounds: [[1.5, 2, 3, 4]] },
      { ...SENT, rounds: [[100, 2, 3, 4]] },
      { ...SENT, rounds: [['1', 2, 3, 4]] },
      { players: SENT.players },
      { ...SENT, draft: undefined },
      { ...SENT, draft: 'x' },
      [],
    ];
    for (const sent of refused) expect((await ada.ask('/real', sent)).status, JSON.stringify(sent)).toBe(400);
    expect(await games(ada)).toEqual([]);
    // (Two guests may share a name; whoever wrote it down need not be in it.)
    expect((await ada.ask('/real', { draft: SENT.draft, players: [{ name: 'Dee' }, { name: 'Dee' }], rounds: [[1, -99]] })).status).toBe(200);
    expect(await games(ada)).toMatchObject([{ mine: true, players: [{ name: 'Dee', you: false }, { name: 'Dee', you: false }] }]);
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
