// Rounds kept, one person's record of them, and how much the game is played: the table by itself, a room handing its
// rounds over, and the whole way round over the wire (signed in, a round played, the record asked for).
import { AS_HEADER } from '../shared/paths';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deal, type Rng } from '../shared/engine';
import { BOT_LEVELS } from '../shared/protocol';
import { rig } from '../shared/testkit';
import type { Account, BotLevel, BotMatchups, GameState, Page, RoundResult, Stats, Usage } from '../shared/types';
import { openDb, type Db } from './db';
import { startServer, type NertzServer } from './index';
import type { RoundLog } from './roundlog';
import { openReports } from './reports';
import { Room, type SignedAs } from './room';
import { openRounds, USAGE_DAYS, USAGE_LISTED, type RoundRecord } from './rounds';
import { offlineRound } from './stats';
import { ACCOUNTS, ADA, BOB, Browser, Client, fakeGoogle, FakeConn, roomWith, rows, signedAs, startOver, startRound } from './testkit';

/** A hand of a round, said shortly: who (an account, a bot, or with neither a guest), and what they scored. */
const hand = (seat: number, who: string | null, delta: number, bot: BotLevel | null = null): RoundRecord['hands'][number] => ({ seat, player: seat + 1, name: who ?? (bot ? 'Bot' : 'Guest'), account: who, bot, out: null, played: Math.max(delta, 0), nertzLeft: Math.max(-delta, 0) / 2, delta });
const round = (hands: RoundRecord['hands'], end: RoundRecord['end'] = { by: 'vote', voters: 1 }, number = 1, snipes: RoundRecord['snipes'] = []): RoundRecord => ({ game: 'g1', code: 'TEST', number, end, ms: 60_000, hands, snipes, reshuffles: 0 });

const against = (level: BotLevel, contested = 0, won = 0, tied = 0, edge = 0): BotMatchups => ({ level, contested, won, tied, edge });
const unmet = [against('slow'), against('medium'), against('fast'), against('faster')];

describe('rounds kept', () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(':memory:');
  });
  afterEach(() => db.close());

  it('someone who has played nothing has a record of noughts', () => {
    expect(openRounds(db).stats('ada')).toEqual({ rounds: 0, contested: 0, won: 0, nertz: 0, points: 0, bestPoints: null, cards: 0, nertzLeft: 0, ahead: null, snipes: 0, sniped: 0, bots: unmet } satisfies Stats);
  });

  it("adds up one person's rounds: how many, their points, cards played and nertz left, the most of each, and the ones they got Nertz in", () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 12), hand(1, 'bob', 5)], { by: 'nertz', seat: 0, out: [0] }));
    rounds.keep(round([hand(0, 'bob', 20), hand(1, 'ada', -4)], { by: 'nertz', seat: 0, out: [0, 1] }, 2)); // (ada went out too, without calling)
    rounds.keep(round([hand(0, 'ada', 7), hand(1, null, 3)], { by: 'jam' }, 3));
    expect(rounds.stats('ada')).toEqual({ rounds: 3, contested: 3, won: 2, nertz: 2, points: 15, bestPoints: 12, cards: 19, nertzLeft: 2, ahead: 2 / 3, snipes: 0, sniped: 0, bots: unmet });
    expect(rounds.stats('bob')).toEqual({ rounds: 2, contested: 2, won: 1, nertz: 1, points: 25, bestPoints: 20, cards: 25, nertzLeft: 0, ahead: 0.5, snipes: 0, sniped: 0, bots: unmet });
  });

  // SMI-711: the database refused the second hand, and the round of everyone at the table went with it.
  it('come with two hands of one account, a round is kept for everyone, the second hand as nobody\'s', () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 12), hand(1, 'ada', 5), hand(2, 'bob', 3), hand(3, null, 1), hand(4, null, 1)]));
    expect([rounds.stats('ada'), rounds.stats('bob')]).toMatchObject([{ rounds: 1, points: 12 }, { rounds: 1, points: 3 }]);
    expect(db.prepare('select account from hand order by seat').all().map((h) => h.account)).toEqual(['ada', null, 'bob', null, null]);
  });

  it('a first wins, shared or not (between those two it is a tie), and a hand alone has nobody to beat', () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 9), hand(1, 'bob', 9), hand(2, null, 2)]));
    rounds.keep(round([hand(0, 'ada', 4), hand(1, null, 6, 'slow')], undefined, 2));
    rounds.keep(round([hand(0, 'ada', 30)], undefined, 3));
    expect(rounds.stats('ada')).toMatchObject({ rounds: 3, contested: 2, won: 1 });
    expect(rounds.stats('bob')).toMatchObject({ rounds: 1, contested: 1, won: 1 });
    expect(rounds.stats('ada', 'bots')).toMatchObject({ contested: 1, won: 0 });
    expect(rounds.comparisons('ada').get('bob')).toEqual({ contested: 1, won: 0, tied: 1 });
  });

  it('says how far ahead someone finished, as the share of the others they beat, a tie counting half: the same at a table of any size', () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 9), hand(1, 'bob', 9), hand(2, null, 12)])); // ada: 0 of 2 beaten, 1 tied
    rounds.keep(round([hand(0, 'ada', 1), hand(1, null, 6), hand(2, null, 5)], undefined, 2)); // last of three
    rounds.keep(round([hand(0, 'ada', 30)], undefined, 3)); // (alone: nobody to be ahead of)
    expect(rounds.stats('ada')).toMatchObject({ rounds: 3, contested: 2, won: 0, ahead: (0.25 + 0) / 2 });
    expect(rounds.stats('bob')).toMatchObject({ ahead: 0.25 });
    // The middle of a table is a half whatever its size; first is 1 and last 0 at two as at six.
    const middle = openDb(':memory:');
    try {
      const kept = openRounds(middle);
      kept.keep(round([hand(0, 'cy', 5), hand(1, null, 9), hand(2, null, 1)]));
      kept.keep(round([hand(0, 'cy', 5), hand(1, null, 9), hand(2, null, 8), hand(3, null, 2), hand(4, null, 1)], undefined, 2));
      kept.keep(round([hand(0, 'cy', 2), hand(1, null, 1)], undefined, 3));
      kept.keep(round([hand(0, 'cy', 0), ...[1, 2, 3, 4, 5].map((s) => hand(s, null, s))], undefined, 4));
      expect(kept.stats('cy').ahead).toBeCloseTo((0.5 + 0.5 + 1 + 0) / 4);
    } finally {
      middle.close();
    }
  });

  it('goes as far back as it is asked: the last days, or the latest rounds of the kind asked for, by when they were played', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = 100 * DAY;
    const rounds = openRounds(db);
    const ago = (days: number, number: number, hands: RoundRecord['hands']): void => rounds.keep(round(hands, undefined, number, hands.length > 1 ? [{ by: 0, of: 1, card: '0:7H' }] : []), now - days * DAY);
    ago(1, 1, [hand(0, 'ada', 1), hand(1, null, 0, 'slow')]); // (kept first, and played last)
    ago(40, 2, [hand(0, 'ada', 2), hand(1, 'bob', 20)]);
    ago(7, 3, [hand(0, 'ada', 4), hand(1, 'bob', 3)]);
    ago(8, 4, [hand(0, 'ada', 8), hand(1, null, 0, 'slow')]);
    expect(rounds.stats('ada', 'all', 'all', now)).toMatchObject({ rounds: 4, points: 15 });
    expect(rounds.stats('ada', 'all', '7d', now)).toMatchObject({ rounds: 2, points: 5, snipes: 2 }); // (a week ago to the moment, the first of it)
    expect(rounds.stats('ada', 'all', '7d', now + 1)).toMatchObject({ rounds: 1, points: 1 });
    expect(rounds.stats('ada', 'all', '30d', now)).toMatchObject({ rounds: 3, points: 13 });
    expect(rounds.stats('ada', 'humans', '30d', now)).toMatchObject({ rounds: 1, points: 4 });
    expect(rounds.record('bob', 'ada', 'all', '30d', now)).toMatchObject({ stats: { rounds: 1, points: 3 }, versus: { contested: 1, won: 1, points: 4, theirs: 3, snipes: 1 } });
    expect(rounds.stats('ada', 'all', '7d', now + 30 * DAY)).toEqual(rounds.stats('nobody'));
    // Ten more against bots, all at one time, and a guest at the last: of rounds at one time, the last kept are the latest.
    for (let n = 5; n < 15; n++) ago(0, n, [hand(0, 'ada', n === 5 ? 100 : 10), hand(1, null, 0, 'slow')]);
    ago(0, 15, [hand(0, 'ada', 50), hand(1, null, 0)]);
    expect(rounds.stats('ada', 'all', '10r', now)).toMatchObject({ rounds: 10, points: 140, bestPoints: 50 });
    expect(rounds.stats('ada', 'bots', '10r', now)).toMatchObject({ rounds: 10, points: 190, bestPoints: 100 });
    expect(rounds.stats('ada', 'humans', '10r', now)).toMatchObject({ rounds: 3, points: 56 });
    expect(rounds.stats('ada', 'all', '100r', now)).toEqual(rounds.stats('ada', 'all', 'all', now));
    // Against someone, it is the latest ten both played, however long before the owner's own ten: none of ada's had bob in them.
    expect(rounds.record('ada', 'bob', 'all', '10r', now)).toMatchObject({ stats: { rounds: 10, points: 140 }, versus: { contested: 2, won: 1, points: 23, theirs: 6, snipes: 0, sniped: 2 } });
    expect(rounds.record('ada', 'bob', 'bots', '10r', now)).toMatchObject({ stats: { rounds: 10 }, versus: { contested: 0 } });
    expect(rounds.record('bob', 'ada', 'all', '10r', now)).toMatchObject({ stats: { rounds: 2 }, versus: { contested: 2, won: 1, points: 6, theirs: 23 } });
  });

  it('says how far ahead of another someone finished: the places between them over the table, the same at any size', () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 12), hand(1, 'bob', 5)])); // first to last at two: +1
    rounds.keep(round([hand(0, 'ada', 9), hand(1, 'bob', 8), ...[2, 3, 4, 5, 6, 7, 8, 9].map((s) => hand(s, null, s - 2))], undefined, 2)); // first to second at ten: +1/9
    rounds.keep(round([hand(0, 'ada', 1), hand(1, 'bob', 1), hand(2, null, 9)], undefined, 3)); // level: 0
    expect(rounds.record('bob', 'ada').versus!.edge).toBeCloseTo((1 + 1 / 9 + 0) / 3);
    expect(rounds.record('ada', 'bob').versus!.edge).toBeCloseTo(-(1 + 1 / 9 + 0) / 3);
  });

  it("says how one person has done against another, over the rounds they both played: who finished ahead, and each one's points", () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 12), hand(1, 'bob', 5)])); // ada ahead
    rounds.keep(round([hand(0, 'bob', 20), hand(1, 'ada', -4), hand(2, null, 1)], undefined, 2)); // bob ahead
    rounds.keep(round([hand(0, 'ada', 3), hand(1, 'bob', 3), hand(2, null, 9, 'slow')], undefined, 3)); // level, with a bot
    rounds.keep(round([hand(0, 'ada', 7), hand(1, null, 3)], undefined, 4)); // (without bob)
    expect(rounds.record('bob', 'ada').versus).toEqual({ contested: 3, won: 1, tied: 1, alone: { contested: 1, won: 1, tied: 0 }, edge: 0, points: 11, theirs: 28, snipes: 0, sniped: 0 });
    expect(rounds.record('ada', 'bob').versus).toEqual({ contested: 3, won: 1, tied: 1, alone: { contested: 1, won: 0, tied: 0 }, edge: 0, points: 28, theirs: 11, snipes: 0, sniped: 0 });
    expect(rounds.comparisons('ada')).toEqual(new Map([['bob', { contested: 3, won: 1, tied: 1 }]]));
    // Of one kind: no bots (the first two); two people and a bot (the third); one person and bots (none of theirs).
    expect(rounds.record('bob', 'ada', 'humans').versus).toEqual({ contested: 2, won: 1, tied: 0, alone: { contested: 1, won: 1, tied: 0 }, edge: 0, points: 8, theirs: 25, snipes: 0, sniped: 0 });
    expect(rounds.record('bob', 'ada', 'mixed').versus).toEqual({ contested: 1, won: 0, tied: 1, alone: { contested: 0, won: 0, tied: 0 }, edge: 0, points: 3, theirs: 3, snipes: 0, sniped: 0 });
    expect(rounds.record('bob', 'ada', 'bots').versus).toEqual({ contested: 0, won: 0, tied: 0, alone: { contested: 0, won: 0, tied: 0 }, edge: 0, points: 0, theirs: 0, snipes: 0, sniped: 0 });
    expect(rounds.record('cy', 'ada').versus).toEqual({ contested: 0, won: 0, tied: 0, alone: { contested: 0, won: 0, tied: 0 }, edge: 0, points: 0, theirs: 0, snipes: 0, sniped: 0 });
    // Gone, an account's rounds are nobody's: nobody has played them against it.
    rounds.forget('bob');
    expect(rounds.record('bob', 'ada').versus).toMatchObject({ contested: 0 });
  });

  it('compares you with each person once, across all the rounds you played together', () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 0), hand(1, 'bob', 0), hand(2, 'cy', -2), hand(3, null, 8)], undefined, 1, [{ by: 0, of: 1, card: '0:7H' }]));
    rounds.keep(round([hand(0, 'bob', 2), hand(1, 'ada', -2)], undefined, 2));
    expect(rounds.comparisons('ada')).toEqual(new Map([
      ['bob', { contested: 2, won: 0, tied: 1 }],
      ['cy', { contested: 1, won: 1, tied: 0 }],
    ]));
    rounds.forget('bob');
    expect(rounds.comparisons('ada').has('bob')).toBe(false);
  });

  it('counts every round, or one kind: no bots; someone else and bots; alone with bots', () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 1), hand(1, null, 2, 'slow')])); // ada and a bot: bots
    rounds.keep(round([hand(0, 'ada', 5), hand(1, null, 2, 'slow'), hand(2, null, 9, 'slow')], undefined, 2)); // ada and two bots: bots
    rounds.keep(round([hand(0, 'ada', 2), hand(1, null, 1), hand(2, null, 9, 'slow')], undefined, 3)); // ada, a guest, a bot: mixed
    rounds.keep(round([hand(0, 'ada', 4), hand(1, 'bob', 3)], undefined, 4)); // ada and bob: humans
    rounds.keep(round([hand(0, 'ada', 3)], undefined, 5)); // ada alone, no bot: humans, but nobody beaten or beating her
    expect(rounds.stats('ada', 'all')).toMatchObject({ rounds: 5, points: 15 });
    expect(rounds.stats('ada', 'bots')).toMatchObject({ rounds: 2, points: 6, won: 0, ahead: 0.25 });
    expect(rounds.stats('ada', 'mixed')).toMatchObject({ rounds: 1, points: 2, won: 0, ahead: 0.5 });
    expect(rounds.stats('ada', 'humans')).toMatchObject({ rounds: 2, points: 7, won: 1, ahead: 1 });
    expect(rounds.stats('bob', 'mixed')).toMatchObject({ rounds: 0 });
  });

  it('counts every bot in a round as a matchup of its own, against its level, whoever else was in it', () => {
    const rounds = openRounds(db);
    const DAY = 24 * 60 * 60 * 1000;
    const now = Date.parse('2026-12-20T12:00:00Z');
    const met = (...of: Parameters<typeof rounds.stats>) => rounds.stats(...of).bots;
    // Ahead of one medium bot, behind the other, level with the faster: second and a half of four.
    rounds.keep(round([hand(0, 'ada', 5), hand(1, null, 2, 'medium'), hand(2, null, 9, 'medium'), hand(3, null, 5, 'faster')]), now - 20 * DAY);
    const mixed = [against('slow'), against('medium', 2, 1, 0, 0), against('fast'), against('faster', 1, 0, 1)];
    expect(met('ada')).toEqual(mixed);
    // With someone else there, and an insane bot, which is said nothing of but has its place in the round.
    rounds.keep(round([hand(0, 'ada', 8), hand(1, 'bob', 1), hand(2, null, 2, 'slow'), hand(3, null, 4, 'insane')], undefined, 2), now - 2 * DAY);
    const both = [against('slow', 1, 1, 0, 2 / 3), ...mixed.slice(1)];
    for (const among of ['all', 'mixed', 'bots'] as const) expect(met('ada', among)).toEqual(both);
    for (const among of ['humans', 'real'] as const) expect(met('ada', among)).toEqual([]);
    expect(met('bob')).toEqual([against('slow', 1, 0, 0, -1 / 3), ...unmet.slice(1)]);
    expect(rounds.record('ada', 'bob').stats.bots).toEqual(both);
    // As far back as the record goes: days, or for each level the latest rounds with a bot of it in them.
    expect(met('ada', 'all', '7d', now)).toEqual([both[0], ...unmet.slice(1)]);
    for (let n = 3; n < 12; n++) rounds.keep(round([hand(0, 'ada', 3), hand(1, null, 1, 'fast')], undefined, n), now - DAY);
    for (let n = 12; n < 24; n++) rounds.keep(round([hand(0, 'ada', 3), hand(1, 'bob', 1)], undefined, n), now);
    // Levels not met in all that while still have their own latest ten.
    const fast = against('fast', 9, 9, 0, 1);
    expect(met('ada', 'all', '10r', now)).toEqual([both[0], mixed[1], fast, mixed[3]]);
    // Two bots of a level in a round are two matchups in one of the ten: nine such and the old one, then ten without it.
    const twoMediums = (n: number): void => rounds.keep(round([hand(0, 'ada', 3), hand(1, null, 1, 'medium'), hand(2, null, 1, 'medium')], undefined, n), now);
    for (let n = 24; n < 33; n++) twoMediums(n);
    expect(met('ada', 'all', '10r', now)).toEqual([both[0], against('medium', 20, 19, 0, 0.675), fast, mixed[3]]);
    twoMediums(33);
    expect(met('ada', 'all', '10r', now)).toEqual([both[0], against('medium', 20, 20, 0, 0.75), fast, mixed[3]]);
  });

  it('keeps the round and every hand of it, or none of it', () => {
    const rounds = openRounds(db);
    expect(() => rounds.keep(round([hand(0, 'ada', 1), hand(0, 'bob', 2)]))).toThrow(); // (two hands at one seat)
    expect(db.prepare('select count(*) as n from round').get()).toEqual({ n: 0 });
    rounds.keep(round([hand(0, 'ada', 1), hand(1, null, 2, 'slow')], { by: 'nertz', seat: 1, out: [1] }), 1234);
    expect(db.prepare('select created_at, code, number, ending, ms from round').all()).toEqual([{ created_at: 1234, code: 'TEST', number: 1, ending: 'nertz', ms: 60_000 }]);
    expect(db.prepare('select seat, account, bot, delta, nertz from hand order by seat').all()).toEqual([
      { seat: 0, account: 'ada', bot: null, delta: 1, nertz: 0 },
      { seat: 1, account: null, bot: 'slow', delta: 2, nertz: 1 },
    ]);
  });

  it('counts the snipes someone made and suffered (and between two people, who sniped whom), and keeps each hand under its name and each round in its sitting', () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 5), hand(1, 'bob', 3), hand(2, null, 1)], undefined, 1, [{ by: 0, of: 1, card: 'H3' }, { by: 0, of: 2, card: 'S7' }, { by: 1, of: 0, card: 'D2' }]));
    rounds.keep(round([hand(0, 'bob', 5), hand(1, 'ada', 3)], undefined, 2, [{ by: 1, of: 0, card: 'C9' }]));
    expect(rounds.stats('ada')).toMatchObject({ snipes: 3, sniped: 1 });
    expect(rounds.stats('bob')).toMatchObject({ snipes: 1, sniped: 2 });
    // Between two of them: only the snipes one made on the other (not ada's on the guest).
    expect(rounds.record('bob', 'ada').versus).toMatchObject({ snipes: 2, sniped: 1 });
    expect(rounds.record('ada', 'bob').versus).toMatchObject({ snipes: 1, sniped: 2 });
    expect(db.prepare('select name, account from hand order by round, seat').all()).toEqual([
      { name: 'ada', account: 'ada' },
      { name: 'bob', account: 'bob' },
      { name: 'Guest', account: null },
      { name: 'bob', account: 'bob' },
      { name: 'ada', account: 'ada' },
    ]);
    expect(db.prepare('select distinct game from round').all()).toEqual([{ game: 'g1' }]);
    // A snipe is between two hands of its round: one naming a seat nobody played keeps nothing of the round.
    expect(() => rounds.keep(round([hand(0, 'ada', 5), hand(1, 'bob', 3)], undefined, 3, [{ by: 0, of: 4, card: 'H3' }]))).toThrow();
    expect(db.prepare('select count(*) as n from round').get()).toEqual({ n: 2 });
  });

  it("keeps how many voted to end a round, so that a sitting's sheet still says it was by agreement; a round from before that was one", () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 1), hand(1, 'bob', 2)], { by: 'vote', voters: 2 }), 1000);
    db.exec(`insert into round (created_at, game, code, number, ending, ms) values (2, 'g1', 'TEST', 2, 'vote', 0)`);
    expect(rounds.sitting('g1').map((r) => r.end)).toEqual([{ by: 'vote', voters: 2 }, { by: 'vote', voters: 1 }]);
  });

  it('undoes only the transaction it began: one already open is left as it was', () => {
    db.exec('BEGIN');
    db.exec(`insert into round (created_at, game, code, number, ending, ms) values (1, 'g0', 'X', 1, 'vote', 0)`);
    expect(() => openRounds(db).keep(round([hand(0, 'ada', 1)]))).toThrow();
    expect(db.isTransaction).toBe(true);
    db.exec('COMMIT');
    expect(db.prepare('select count(*) as n from round').get()).toEqual({ n: 1 });
  });

  it('says how much the game is played: all told, day by day where the asker is, and the sittings of those days and who was at them', () => {
    const rounds = openRounds(db);
    const now = Date.parse('2026-11-22T15:00:00Z'); // (10am in New York, 300 minutes behind)
    // A sitting this morning: two rounds, Ada throughout, a guest and a bot in the first, Bob come for the second.
    rounds.keep(round([hand(0, 'ada', 4), hand(1, null, 2), hand(2, null, 6, 'slow')]), now - 60 * 60_000);
    rounds.keep(round([hand(0, 'ada', 3), { ...hand(1, 'bob', 5), player: 4 }], undefined, 2), now - 30 * 60_000);
    // Last night in New York (but already the 22nd by UTC): Bob and a guest.
    rounds.keep({ ...round([hand(0, 'bob', 1), hand(1, null, 7)]), game: 'g2', code: 'NITE' }, Date.parse('2026-11-22T03:00:00Z'));
    // A month ago: on the totals, but on none of the days, nor among the sittings.
    rounds.keep({ ...round([hand(0, 'ada', 9)]), game: 'g3', code: 'OLDE' }, now - 30 * 24 * 60 * 60_000);

    const usage = rounds.usage('America/New_York', undefined, now);
    expect(rounds.total()).toEqual({ games: 3, rounds: 4, players: 2, guests: 2, bots: 1 });
    expect(usage.days).toHaveLength(USAGE_DAYS);
    expect(usage.days[0]!.day).toBe('2026-11-09');
    expect(usage.days.slice(-2)).toEqual([
      { day: '2026-11-21', games: 1, rounds: 1, players: 1, guests: 1, bots: 0 },
      { day: '2026-11-22', games: 1, rounds: 2, players: 2, guests: 1, bots: 1 },
    ]);
    expect(usage.days.slice(0, -2).every((d) => d.games === 0 && d.rounds === 0)).toBe(true);
    // By UTC's days, last night's is this morning's.
    expect(rounds.usage('UTC', undefined, now).days.at(-1)).toMatchObject({ day: '2026-11-22', games: 2, rounds: 3 });
    expect(usage.earlier).toBe(true);
    expect(usage.games).toEqual([
      { game: 'g1', at: now - 30 * 60_000, code: 'TEST', rounds: 2, ms: 120_000, players: [{ name: 'ada', as: 'account' }, { name: 'Guest', as: 'guest' }, { name: 'Bot', as: 'bot' }, { name: 'bob', as: 'account' }] },
      { game: 'g2', at: Date.parse('2026-11-22T03:00:00Z'), code: 'NITE', rounds: 1, ms: 60_000, players: [{ name: 'bob', as: 'account' }, { name: 'Guest', as: 'guest' }] },
    ] satisfies Usage['games']);
    // An account gone leaves its hands as a guest's, and no name to list.
    rounds.forget('bob');
    expect(rounds.total()).toEqual({ games: 3, rounds: 4, players: 1, guests: 4, bots: 1 });
    expect(rounds.usage('America/New_York', undefined, now).games[1]!.players).toEqual([{ name: 'Guest', as: 'guest' }]);
  });

  it('pages back a window of days at a time: its days, and the sittings whose last round was in it', () => {
    const rounds = openRounds(db);
    const now = Date.parse('2026-11-22T15:00:00Z');
    const DAY = 24 * 60 * 60_000;
    rounds.keep({ ...round([hand(0, 'ada', 4)]), game: 'new', code: 'NEWS' }, now - DAY);
    // Begun on the window before's last day, ended on this one's first: in this window, whole.
    rounds.keep({ ...round([hand(0, 'ada', 4)]), game: 'edge', code: 'EDGE' }, Date.parse('2026-11-08T23:00:00Z'));
    rounds.keep({ ...round([hand(0, 'ada', 2)], undefined, 2), game: 'edge', code: 'EDGE' }, Date.parse('2026-11-09T01:00:00Z'));
    rounds.keep({ ...round([hand(0, 'bob', 3)]), game: 'old', code: 'OLDE' }, now - 20 * DAY);

    const latest = rounds.usage('UTC', undefined, now, 0);
    expect([latest.days[0]!.day, latest.days.at(-1)!.day, latest.earlier]).toEqual(['2026-11-09', '2026-11-22', true]);
    expect(latest.games.map((g) => [g.code, g.rounds])).toEqual([['NEWS', 1], ['EDGE', 2]]);
    expect(latest.days[0]).toMatchObject({ games: 1, rounds: 2 });
    const before = rounds.usage('UTC', undefined, now, 1);
    expect([before.days[0]!.day, before.days.at(-1)!.day, before.earlier]).toEqual(['2026-10-26', '2026-11-08', false]);
    expect(before.games.map((g) => g.code)).toEqual(['OLDE']);
    expect(before.days.at(-1)).toMatchObject({ games: 0, rounds: 0 });
    expect(before.days.find((d) => d.games)).toMatchObject({ day: '2026-11-02', games: 1, rounds: 1 });
    // Further back than anything played: nothing in it, and nothing before it.
    expect(rounds.usage('UTC', undefined, now, 2)).toMatchObject({ games: [], earlier: false });
  });

  it('puts a sitting on one day, its last round\'s, whole: in its bar as in the list, however late it went on', () => {
    const rounds = openRounds(db);
    const now = Date.parse('2026-11-22T15:00:00Z');
    // Begun at 11pm in New York on the 20th, over at half past midnight: the 21st's, with all three rounds.
    rounds.keep({ ...round([hand(0, 'ada', 4), hand(1, null, 2)]), game: 'late', code: 'LATE' }, Date.parse('2026-11-21T04:00:00Z'));
    rounds.keep({ ...round([hand(0, 'ada', 4), hand(1, null, 2)], undefined, 2), game: 'late', code: 'LATE' }, Date.parse('2026-11-21T04:45:00Z'));
    rounds.keep({ ...round([hand(0, 'ada', 4), { ...hand(1, 'bob', 2), player: 5 }], undefined, 3), game: 'late', code: 'LATE' }, Date.parse('2026-11-21T05:30:00Z'));
    rounds.keep({ ...round([hand(0, 'cy', 1)]), game: 'noon', code: 'NOON' }, Date.parse('2026-11-21T17:00:00Z'));

    const usage = rounds.usage('America/New_York', undefined, now);
    expect(usage.days.filter((d) => d.games)).toEqual([{ day: '2026-11-21', games: 2, rounds: 4, players: 3, guests: 2, bots: 0 }]);
    expect(usage.games.map((g) => [g.code, g.rounds, g.ms])).toEqual([['NOON', 1, 60_000], ['LATE', 3, 180_000]]);
  });

  it('takes the days where the asker is, the clocks changing in them: each midnight is that day\'s own', () => {
    const rounds = openRounds(db);
    const now = Date.parse('2026-11-10T15:00:00Z'); // (New York's clocks went back on 1 November: 4 hours behind before, 5 after)
    rounds.keep({ ...round([hand(0, 'ada', 1)]), game: 'a', code: 'AAAA' }, Date.parse('2026-10-31T04:30:00Z')); // 12:30am on the 31st
    rounds.keep({ ...round([hand(0, 'ada', 1)]), game: 'b', code: 'BBBB' }, Date.parse('2026-10-28T04:30:00Z')); // 12:30am on the 28th, the window's first
    rounds.keep({ ...round([hand(0, 'ada', 1)]), game: 'c', code: 'CCCC' }, Date.parse('2026-10-28T03:30:00Z')); // 11:30pm the day before
    const usage = rounds.usage('America/New_York', undefined, now);
    expect(usage.days[0]!.day).toBe('2026-10-28');
    expect(usage.days.filter((d) => d.games).map((d) => d.day)).toEqual(['2026-10-28', '2026-10-31']);
    expect([usage.games.map((g) => g.code), usage.earlier]).toEqual([['AAAA', 'BBBB'], true]);
  });

  it('lists the latest sittings, so many and no more: the days still count every one', () => {
    const rounds = openRounds(db);
    const now = Date.parse('2026-11-22T15:00:00Z');
    for (let i = 0; i < USAGE_LISTED + 5; i++) rounds.keep({ ...round([hand(0, 'ada', 1)]), game: `g${i}`, code: 'MANY' }, now - (i + 1) * 60_000);
    const usage = rounds.usage('UTC', undefined, now);
    expect(usage.games).toHaveLength(USAGE_LISTED);
    expect(usage.games[0]!.game).toBe('g0');
    expect(usage.days.at(-1)).toMatchObject({ games: USAGE_LISTED + 5, rounds: USAGE_LISTED + 5 });
  });

  it("gives a sitting's score sheet round by round, as at its table: each line's running total, rounds and Nertz calls, and the snipes", () => {
    const rounds = openRounds(db);
    rounds.keep(round([hand(0, 'ada', 5), hand(1, null, -4), hand(2, null, 1, 'slow')], { by: 'nertz', seat: 0, out: [0] }, 1, [{ by: 0, of: 1, card: 'H3' }, { by: 0, of: 1, card: 'S7' }, { by: 2, of: 0, card: 'D2' }]), 1000);
    // Round 2: the guest gone, Bob come in their seat.
    rounds.keep(round([hand(0, 'ada', 3), { ...hand(1, 'bob', 6), player: 9 }, hand(2, null, 2, 'slow')], { by: 'jam' }, 2), 2000);
    rounds.keep({ ...round([hand(0, 'cy', 1)]), game: 'g2' }, 3000);

    expect(rounds.sitting('g1')).toEqual([
      {
        round: 1,
        ms: 60_000,
        at: 1000,
        end: { by: 'nertz', seat: 0, out: [0] },
        scores: [
          { seat: 0, id: 1, name: 'ada', played: 5, nertzLeft: 0, delta: 5, total: 5, rounds: 1, calls: 1 },
          { seat: 1, id: 2, name: 'Guest', played: 0, nertzLeft: 2, delta: -4, total: -4, rounds: 1, calls: 0 },
          { seat: 2, id: 3, name: 'Bot', played: 1, nertzLeft: 0, delta: 1, total: 1, rounds: 1, calls: 0 },
        ],
        snipes: [
          { by: 0, of: 1, n: 2 },
          { by: 2, of: 0, n: 1 },
        ],
      },
      {
        round: 2,
        ms: 60_000,
        at: 2000,
        end: { by: 'jam' },
        scores: [
          { seat: 0, id: 1, name: 'ada', played: 3, nertzLeft: 0, delta: 3, total: 8, rounds: 2, calls: 1 },
          { seat: 1, id: 9, name: 'bob', played: 6, nertzLeft: 0, delta: 6, total: 6, rounds: 1, calls: 0 },
          { seat: 2, id: 3, name: 'Bot', played: 2, nertzLeft: 0, delta: 2, total: 3, rounds: 2, calls: 0 },
        ],
      },
    ] satisfies RoundResult[]);
    expect(rounds.sitting('none')).toEqual([]);
  });

  it('one kind of game at a time, by who held hands in each round: no bots; two people or more and bots; one person or none and bots', () => {
    const rounds = openRounds(db);
    const now = Date.parse('2026-11-22T15:00:00Z');
    const at = (code: string, hands: RoundRecord['hands'], minutes: number, number = 1) => rounds.keep({ ...round(hands, undefined, number), game: code, code }, now - minutes * 60_000);
    at('HOME', [hand(0, 'ada', 4), hand(1, 'bob', 2)], 60); // no bots: humans
    at('HOME', [hand(0, 'ada', 4), hand(1, 'bob', 2), hand(2, null, 1, 'slow')], 50, 2); // two people and a bot: mixed (the same sitting)
    at('SOLO', [hand(0, 'ada', 4), hand(1, null, 2, 'slow'), hand(2, null, 1, 'slow')], 40); // one person and bots: bots
    at('GEST', [hand(0, null, 4), hand(1, null, 2, 'slow')], 30); // a guest is a person: bots
    at('BOTS', [hand(0, null, 4, 'slow'), hand(1, null, 2, 'slow')], 20); // nobody: bots
    at('PALS', [hand(0, 'ada', 4), hand(1, null, 2)], 10); // a guest and Ada: humans

    expect(rounds.total()).toEqual({ games: 5, rounds: 6, players: 2, guests: 2, bots: 6 });
    // A sitting is of a kind if any of its rounds is, and counts whole: every round of it, the bots and all.
    const humans = rounds.usage('UTC', 'humans', now);
    const mixed = rounds.usage('UTC', 'mixed', now);
    const bots = rounds.usage('UTC', 'bots', now);
    expect([rounds.total('humans'), rounds.total('mixed'), rounds.total('bots')]).toEqual([
      { games: 2, rounds: 3, players: 2, guests: 1, bots: 1 },
      { games: 1, rounds: 2, players: 2, guests: 0, bots: 1 },
      { games: 3, rounds: 3, players: 1, guests: 1, bots: 5 },
    ]);
    expect(mixed.days.at(-1)).toEqual({ day: '2026-11-22', ...rounds.total('mixed') });
    expect(humans.days.at(-1)).toEqual({ day: '2026-11-22', ...rounds.total('humans') });
    // A sitting that changed kind is under each, whole, as its score sheet is.
    expect(humans.games.map((g) => [g.code, g.rounds, g.players.map((p) => p.name)])).toEqual([
      ['PALS', 1, ['ada', 'Guest']],
      ['HOME', 2, ['ada', 'bob', 'Bot']],
    ]);
    expect(mixed.games).toEqual([{ game: 'HOME', at: now - 50 * 60_000, code: 'HOME', rounds: 2, ms: 120_000, players: [{ name: 'ada', as: 'account' }, { name: 'bob', as: 'account' }, { name: 'Bot', as: 'bot' }] }] satisfies Usage['games']);
    expect(bots.games.map((g) => g.code)).toEqual(['BOTS', 'GEST', 'SOLO']);
    expect([rounds.sitting('HOME', 'humans').length, rounds.sitting('HOME', 'mixed').length, rounds.sitting('HOME').length]).toEqual([2, 2, 2]);
    expect([rounds.sitting('HOME', 'bots'), rounds.sitting('SOLO', 'humans')]).toEqual([[], []]);
    expect(rounds.sitting('SOLO', 'bots')).toHaveLength(1);
  });

  it("keeps a round's log, to play back: who played it and its cards as play opened, and all that was done; an account deleted is taken out of it, and the log stays", () => {
    const rounds = openRounds(db);
    const log: RoundRecord['log'] = { size: 2, seats: [{ seat: 0, account: 'ada', bot: null }, { seat: 1, account: null, bot: 'slow' }], dealt: deal([0, 1], () => 0.5), events: [[700, 0, { k: 'draw' }], [900, 1, { k: 'nertz' }, 'Your nertz pile is not empty']] };
    rounds.keep({ ...round([hand(0, 'ada', 4), hand(1, null, 2, 'slow')]), log });
    rounds.keep(round([hand(0, 'ada', 1), hand(1, 'bob', 2)], undefined, 2)); // (one with none: played offline)
    const kept = () => (db.prepare('select header, events from round_log').all() as { header: string; events: string }[]).map((k) => ({ ...JSON.parse(k.header), events: JSON.parse(k.events) }));
    expect(kept()).toEqual([{ engine: null, ...log }]);
    rounds.forget('ada');
    expect(kept()).toEqual([{ engine: null, ...log, seats: [{ seat: 0, account: null, bot: null }, log.seats[1]] }]);
  });

  it('keeps so much of logs and no more: past it the oldest kept go, each a log alone, its round and hands as they were (SMI-623)', () => {
    const log = (draws: number): RoundRecord['log'] => ({ size: 2, seats: [{ seat: 0, account: 'ada', bot: null }, { seat: 1, account: null, bot: 'slow' }], dealt: deal([0, 1], () => 0.5), events: Array.from({ length: draws }, (_, i): [number, number, { k: 'draw' }] => [1000 + i, 0, { k: 'draw' }]) });
    const played = (number: number, draws = 0): RoundRecord => ({ ...round([hand(0, 'ada', 4), hand(1, null, 2, 'slow')], undefined, number), ...(draws ? { log: log(draws) } : {}) });
    const logs = () => db.prepare('select round, length(cast(header as blob)) + length(cast(events as blob)) as bytes from round_log order by round').all() as { round: number; bytes: number }[];
    const kept = () => logs().map((l) => l.round);
    openRounds(db).keep(played(1, 100));
    const one = logs()[0]!.bytes;
    // Room for three like it, the one kept already among them.
    const rounds = openRounds(db, 3 * one);
    rounds.keep(played(2, 100));
    rounds.keep(played(3, 100));
    expect(kept()).toEqual([1, 2, 3]);
    rounds.keep(played(4, 100));
    expect(kept()).toEqual([2, 3, 4]);
    rounds.keep(played(5)); // (one with no log: nothing goes for it)
    expect(kept()).toEqual([2, 3, 4]);
    rounds.keep(played(6, 150)); // a longer one: two go for it
    expect(kept()).toEqual([4, 6]);
    expect(logs().reduce((sum, l) => sum + l.bytes, 0)).toBeLessThanOrEqual(3 * one);
    // Every round is there still, as it was scored: the first without its log.
    expect(rounds.stats('ada').rounds).toBe(6);
    expect(rounds.sitting('g1')).toHaveLength(6);
    expect(JSON.parse(rounds.logged(1, 'all')!)).toMatchObject({ round: 1, hands: [{ seat: 0, delta: 4 }, { seat: 1, delta: 2 }], log: null });
  });

  it('keeps a sitting played offline under an id drawn for it, the same for each of its rounds and nobody else\'s; with the account, which sitting was whose is forgotten (SMI-630)', async () => {
    const rounds = openRounds(db);
    const sent = { game: 'abc', code: 'TEST', number: 1, ms: 1000, end: { by: 'jam' }, snipes: [], hands: [{ seat: 0, player: 0, name: 'Ada', bot: null, out: null, played: 3, nertzLeft: 1, delta: 1 }, { seat: 1, player: 1, name: 'Bot', bot: 'slow', out: null, played: 2, nertzLeft: 0, delta: 2 }] };
    const played = async (account: string, number: number) => (await offlineRound({ ...sent, number }, account, (game) => rounds.offline(account, game)))!;
    for (const [n, [account, number]] of ([['ada', 1], ['ada', 2], ['bob', 1]] as const).entries()) rounds.keep(await played(account, number), 1, n.toString(16).padStart(24, '0'));
    const games = () => (db.prepare('select game from round order by id').all() as { game: string }[]).map((r) => r.game);
    const [adas, again, bobs] = games();
    expect(adas).toMatch(/^[0-9a-f]{32}$/);
    expect(again).toBe(adas);
    expect(bobs).not.toBe(adas);
    expect(rounds.sitting(adas!)).toHaveLength(2);
    rounds.forget('ada');
    expect(games()).toEqual([adas, adas, bobs]); // (its rounds stay a sitting, whole)
    expect(db.prepare('select account from offline_sitting').all()).toEqual([{ account: 'bob' }]);
    expect(rounds.offline('bob', 'abc')).toBe(bobs);
  });

  it('lets go, once, of what accounts deleted before were kept by, and gives the sittings played offline before ids drawn for them (SMI-630)', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nertz-rounds-')), 'nertz.db');
    const old = openDb(file);
    const rounds = openRounds(old);
    for (const account of ['ada', 'gone']) old.prepare("insert into profile (account, name, handle) values (?, '', ?)").run(account, account);
    const log = (account: string): RoundRecord['log'] => ({ size: 2, seats: [{ seat: 0, account, bot: null }, { seat: 1, account: null, bot: 'slow' }], dealt: deal([0, 1], () => 0.5), events: [[700, 0, { k: 'draw' }]] });
    const alone = (account: string, number = 1) => round([hand(0, account, 1), hand(1, null, 2, 'slow')], undefined, number);
    // As offline sittings were kept: under their account's id.
    rounds.keep({ ...alone('ada'), game: 'ada/abc', log: log('ada') });
    rounds.keep({ ...alone('ada', 2), game: 'ada/abc' });
    rounds.keep({ ...alone('gone'), game: 'gone/abc', log: log('gone') });
    rounds.keep(round([hand(0, 'ada', 1), hand(1, 'gone', 2)]));
    await openReports(old, { dir: null }).add('0123456789ab', 1, { text: 'hi', name: 'Gone' }, { id: 'gone', admin: true });
    // As the database was before: an account deleted leaving all that, and none of what this makes.
    old.exec("delete from profile where account = 'gone'; alter table profile drop column ping_gap; alter table follow drop column bell; drop index follow_followed; drop view real_hand; drop table real_left; drop table real_gone; drop table real_score; drop table real_player; drop table real_game; drop table device; alter table profile drop column beacon; drop table offline_sitting; alter table profile drop column deck_style");
    old.exec(`pragma user_version = ${(old.prepare('pragma user_version').get() as { user_version: number }).user_version - 13}`);
    old.close();

    const db = openDb(file);
    const games = (db.prepare('select game from round order by id').all() as { game: string }[]).map((r) => r.game);
    expect(games).toEqual([games[0], games[0], expect.stringMatching(/^[0-9a-f]{32}$/), 'g1']);
    expect(games[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(games[2]).not.toBe(games[0]);
    // Ada's sitting goes on under the id it was given; the one deleted is nobody's.
    expect(openRounds(db).offline('ada', 'abc')).toBe(games[0]);
    expect(db.prepare('select account, game from offline_sitting').all()).toEqual([{ account: 'ada', game: 'abc' }]);
    expect(db.prepare("select account, name from hand where bot is null order by round, seat").all()).toEqual([{ account: 'ada', name: 'ada' }, { account: 'ada', name: 'ada' }, { account: null, name: '' }, { account: 'ada', name: 'ada' }, { account: null, name: '' }]);
    expect(db.prepare('select name, account, admin from report').all()).toEqual([{ name: null, account: null, admin: 0 }]);
    // The logs are as they were, the seat of the one deleted nobody's.
    expect((db.prepare('select header from round_log order by round').all() as { header: string }[]).map((k) => JSON.parse(k.header))).toEqual([
      { engine: null, ...log('ada'), events: undefined },
      { engine: null, ...log('gone'), events: undefined, seats: [{ seat: 0, account: null, bot: null }, { seat: 1, account: null, bot: 'slow' }] },
    ]);
    db.close();
    rmSync(dirname(file), { recursive: true, force: true });
  });

  it("gives a round back as a line to look over: how it came out and its log, whose hands they are said only of whoever is shown", () => {
    const rounds = openRounds(db);
    const log: RoundRecord['log'] = { size: 2, seats: [{ seat: 0, account: 'ada', bot: null }, { seat: 1, account: 'bob', bot: null }], dealt: deal([0, 1], () => 0.5), events: [[700, 0, { k: 'draw' }]] };
    rounds.keep({ ...round([hand(0, 'ada', 4), hand(1, 'bob', 2)], { by: 'nertz', seat: 0, out: [0] }, 1, [{ by: 0, of: 1, card: 'p1:AS' }]), log }, 5000);
    rounds.keep(round([hand(0, 'bob', 1), hand(1, null, 2, 'slow')], undefined, 2)); // (one with no log: played offline)
    expect([rounds.logs('ada'), rounds.logs('bob'), rounds.logs(null), rounds.logs('cy')]).toEqual([[1], [1, 2], [1, 2], []]);
    const line = (id: number, shown: string) => JSON.parse(rounds.logged(id, shown)!);
    expect(line(1, 'all')).toEqual({
      round: 1,
      at: 5000,
      game: 'g1',
      code: 'TEST',
      number: 1,
      ending: 'nertz',
      ms: 60_000,
      reshuffles: 0,
      hands: [
        { seat: 0, name: 'ada', account: 'ada', bot: null, out: null, played: 4, nertzLeft: 0, delta: 4, nertz: true },
        { seat: 1, name: 'bob', account: 'bob', bot: null, out: null, played: 2, nertzLeft: 0, delta: 2, nertz: false },
      ],
      snipes: [{ by: 0, of: 1, sniperCard: 'p1:AS' }],
      log: { engine: null, ...log },
    });
    const adas = line(1, 'ada');
    expect(adas.hands.map((h: { account: string | null }) => h.account)).toEqual(['ada', null]);
    expect(adas.log.seats).toEqual([log.seats[0], { seat: 1, account: null, bot: null }]);
    expect(line(2, 'bob')).toMatchObject({ round: 2, log: null });
    expect(rounds.logged(3, 'all')).toBeNull();
    rounds.keep(round([hand(0, 'ada', 1), hand(1, 'bob', 2)], undefined, 3), 1000); // (played before the others, kept after: offline)
    expect([rounds.logs(null), rounds.logs('ada')]).toEqual([[3, 1, 2], [3, 1]]);
  });

  it('keeps a round with a bot of any speed there is, its snipes and its hands as they were', () => {
    const rounds = openRounds(db);
    BOT_LEVELS.forEach((level, i) => rounds.keep({ ...round([hand(0, 'ada', 5), { ...hand(1, null, 3), name: 'Bot', bot: level }], undefined, i + 1, [{ by: 1, of: 0, card: 'c' }]) }));
    expect(rounds.stats('ada', 'bots').rounds).toBe(BOT_LEVELS.length);
    expect((db.prepare('select bot from hand where bot is not null order by round').all() as { bot: string }[]).map((h) => h.bot)).toEqual([...BOT_LEVELS]);
    expect(db.prepare('select count(*) as n from snipe').get()).toEqual({ n: BOT_LEVELS.length });
  });

  it('the tables are made once: a database opened again has what it had', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nertz-rounds-'));
    try {
      const first = openDb(join(dir, 'nertz.db'));
      openRounds(first).keep(round([hand(0, null, 3), hand(1, null, 4)]));
      first.close();
      const again = openDb(join(dir, 'nertz.db'));
      expect(again.prepare('select count(*) as n from hand').get()).toEqual({ n: 2 });
      again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a room hands its rounds over', () => {
  /** Seat 0 is dealt an empty nertz pile: they have only to call. */
  const rigged = (seats: readonly number[], rng: Rng): GameState => rig(deal(seats, rng), { work: ['S1', 'S2', 'H1', 'D5'], emptyNertz: [0] });

  it('a seat dealt in that never played is nobody\'s in the log once its account is deleted (SMI-630)', () => {
    vi.useFakeTimers();
    const db = openDb(':memory:');
    const rounds = openRounds(db);
    // (Nobody's nertz pile is empty: nobody can call.)
    const { room } = roomWith(0, { deal: (seats, rng) => rig(deal(seats, rng), { work: ['S1', 'S2', 'H1', 'D5'] }), record: (r) => rounds.keep(r) });
    const [a, b] = [new FakeConn(), new FakeConn()];
    room.join(a, 'Ada', 'tok-000a', true, signedAs('ada'));
    room.join(b, 'Bob', 'tok-000b', true, signedAs('bob'));
    startRound(room, a);
    room.handle(b, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.handle(a, { t: 'intent', seq: 0, intent: { k: 'end', on: true } });
    room.handle(b, { t: 'intent', seq: 1, intent: { k: 'end', on: true } });
    expect(db.prepare('select account from hand').all()).toEqual([{ account: 'bob' }]); // (Ada has no hand: she never played)
    expect(rounds.logged(1, 'all')).toContain('"account":"ada"');
    rounds.forget('ada');
    const header = JSON.parse((db.prepare('select header from round_log').get() as { header: string }).header) as Omit<RoundLog, 'events'>;
    expect(header.seats.map((s) => s.account).sort()).toEqual(['bob', null]);
    expect(rounds.logged(1, 'all')).not.toContain('"account":"ada"');
    room.close();
    db.close();
    vi.useRealTimers();
  });

  it('as each is scored: every hand played, and whose it was if they were signed in', () => {
    vi.useFakeTimers();
    const kept: RoundRecord[] = [];
    const { room } = roomWith(0, { deal: rigged, record: (r) => kept.push(r) });
    const [a, b] = [new FakeConn(), new FakeConn()];
    room.join(a, 'Ada', 'tok-000a', true, signedAs('ada'));
    room.join(b, 'Guest', 'tok-000b', true);
    room.handle(a, { t: 'addBot', level: 'slow' });
    startRound(room, a);
    room.handle(b, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    // The bot plays too, and has no card in hand when Ada calls.
    const bot = () => room.game!.players.find((p) => p.seat === 2)!;
    const dealt = JSON.stringify(bot());
    for (let i = 0; i < 2000 && (JSON.stringify(bot()) === dealt || bot().holding !== null); i++) vi.advanceTimersByTime(50);
    expect(JSON.stringify(bot())).not.toBe(dealt);
    vi.useRealTimers();
    expect(kept).toEqual([]);
    room.handle(a, { t: 'intent', seq: 0, intent: { k: 'nertz' } });
    expect(room.phase).toBe('results');
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ code: 'TEST', number: 1, end: { by: 'nertz', seat: 0 } });
    expect(kept[0]!.hands.map((h) => [h.seat, h.account, h.bot])).toEqual([
      [0, 'ada', null],
      [1, null, null],
      [2, null, 'slow'],
    ]);
    expect(kept[0]!.hands.map((h) => h.delta)).toEqual(room.lastRound!.scores.map((s) => s.delta));
    expect(kept[0]!.hands.map((h) => h.name)).toEqual(room.lastRound!.scores.map((s) => s.name));
    expect(kept[0]!.hands[1]!.name).toBe('Guest');
    expect(new Set(kept[0]!.hands.map((h) => h.player)).size).toBe(3);

    // The next round is of the same sitting; once the table is started over, its rounds are of another. (Ada's hand alone is played.)
    startRound(room, a);
    room.handle(a, { t: 'intent', seq: 1, intent: { k: 'nertz' } });
    expect(kept[1]!.game).toBe(kept[0]!.game);
    room.handle(a, { t: 'reset' });
    startRound(room, a);
    room.handle(a, { t: 'intent', seq: 2, intent: { k: 'nertz' } });
    expect(kept).toHaveLength(3);
    expect(kept[2]!.game).not.toBe(kept[0]!.game);
  });

  it('an account is one player: signed in from another window or device, it takes its seat and the old window closes', () => {
    const kept: RoundRecord[] = [];
    const { room } = roomWith(0, { record: (r) => kept.push(r) });
    const [phone, b] = [new FakeConn(), new FakeConn()];
    room.join(phone, 'Ada', 'tok-000a', true, signedAs('ada'));
    room.join(b, 'Bob', 'tok-000b', true, signedAs('bob'));
    startRound(room, phone);
    room.handle(phone, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.handle(b, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.flush();
    const seat = phone.last.room.seat;
    // The phone goes away mid-round; the computer, a token of its own, opens the table signed in as Ada.
    room.disconnect(phone);
    const computer = new FakeConn();
    room.join(computer, 'Ada', 'tok-001a', false, signedAs('ada'));
    room.flush();
    expect(computer.last.room.seat).toBe(seat);
    expect(computer.last.room.players).toHaveLength(2);
    // And back on the phone, in a new tab: the seat moves again, and the computer's window is closed.
    const tab = new FakeConn();
    room.join(tab, 'Ada', 'tok-002a', false, signedAs('ada'));
    room.flush();
    expect(computer.closed).toBe(true);
    expect(tab.last.room.seat).toBe(seat);
    room.handle(tab, { t: 'intent', seq: 0, intent: { k: 'end', on: true } });
    room.handle(b, { t: 'intent', seq: 1, intent: { k: 'end', on: true } });
    expect(kept[0]!.hands.map((h) => h.account)).toEqual(['ada', 'bob']);
  });

  it('a window that was only watching, then signs in as someone seated, becomes them: there is one of them', () => {
    const { room } = roomWith(0);
    const [a, b] = [new FakeConn(), new FakeConn()];
    room.join(a, 'Ada', 'tok-000a', true, signedAs('ada'));
    room.join(b, 'Bob', 'tok-000b', true);
    startRound(room, a);
    const watching = new FakeConn();
    room.join(watching, 'Ada', 'tok-001a'); // not signed in yet: someone new, watching
    room.flush();
    expect(watching.last.room.players).toHaveLength(3);
    const signedIn = new FakeConn();
    room.join(signedIn, 'Ada', 'tok-001a', false, signedAs('ada'));
    room.flush();
    expect(signedIn.last.room.seat).toBe(0);
    expect(signedIn.last.room.players).toHaveLength(2);
  });

  it('a hand whose player left before the round was over is still theirs, and says they left', () => {
    const kept: RoundRecord[] = [];
    const { room } = roomWith(0, { deal: rigged, record: (r) => kept.push(r) });
    const [a, b, c] = [new FakeConn(), new FakeConn(), new FakeConn()];
    room.join(a, 'Ada', 'tok-000a', true, signedAs('ada'));
    room.join(b, 'Bob', 'tok-000b', true, signedAs('bob'));
    room.join(c, 'Cy', 'tok-000c', true);
    startRound(room, a);
    room.handle(b, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.handle(c, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.disconnect(b, 'left'); // (having played: their hand is theirs, and says they left)
    room.handle(a, { t: 'intent', seq: 0, intent: { k: 'nertz' } });
    expect(kept[0]!.hands.map((h) => [h.name, h.account, h.out])).toEqual([
      ['Ada', 'ada', null],
      ['Bob', 'bob', 'left'],
      ['Cy', null, null],
    ]);
  });

  // SMI-403: a hand nobody played (its player idle, or gone without the server knowing) was a free win for everyone else.
  it("leaves out a hand nobody played, a bot's too, at the table as in the record; and a round nobody played is not recorded at all", () => {
    const kept: RoundRecord[] = [];
    const { room } = roomWith(0, { deal: rigged, record: (r) => kept.push(r) });
    const [a, b, c] = [new FakeConn(), new FakeConn(), new FakeConn()];
    room.join(a, 'Ada', 'tok-000a', true, signedAs('ada'));
    room.join(b, 'Bob', 'tok-000b', true, signedAs('bob'));
    room.join(c, 'Cy', 'tok-000c', true);
    room.handle(a, { t: 'addBot', level: 'slow' }); // (with no time going by, it never moves)
    startRound(room, a);
    room.handle(b, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.handle(b, { t: 'sit', on: false }); // played, then stood up: still theirs
    room.handle(c, { t: 'intent', seq: 0, intent: { k: 'end', on: true } }); // a vote is not playing
    room.handle(a, { t: 'intent', seq: 0, intent: { k: 'nertz' } });
    expect(room.lastRound!.scores.map((s) => s.name)).toEqual(['Ada', 'Bob']); // (SMI-405: nor on the score sheet)
    expect(kept).toHaveLength(1);
    expect(kept[0]!.hands.map((h) => [h.name, h.account])).toEqual([
      ['Ada', 'ada'],
      ['Bob', 'bob'],
    ]);

    // Nobody plays a card: the round is over with nobody's line on the sheet, and told with no hand, which is kept nowhere.
    startRound(room, a);
    room.handle(a, { t: 'intent', seq: 1, intent: { k: 'end', on: true } });
    room.handle(c, { t: 'intent', seq: 1, intent: { k: 'end', on: true } });
    expect(room.phase).toBe('results');
    expect(room.lastRound).toMatchObject({ end: { by: 'vote' }, scores: [] });
    expect(kept).toHaveLength(2);
    expect(kept[1]!.hands).toEqual([]);
    const db = openDb(':memory:');
    try {
      const rounds = openRounds(db);
      for (const r of kept) rounds.keep(r);
      expect((db.prepare('select count(*) as n from round').get() as { n: number }).n).toBe(1);
      expect(rounds.stats('ada')).toMatchObject({ rounds: 1 });
    } finally {
      db.close();
    }
  });

  it('who someone is signed in as is what their connection last said: signed out and back, the hand is nobody\'s', () => {
    const kept: RoundRecord[] = [];
    const { room } = roomWith(0, { record: (r) => kept.push(r) });
    const [a, b] = [new FakeConn(), new FakeConn()];
    room.join(a, 'Ada', 'tok-000a', true, signedAs('ada'));
    room.join(b, 'Bob', 'tok-000b', true, signedAs('bob'));
    const again = new FakeConn();
    room.join(again, 'Ada', 'tok-000a', true, null); // the same window, come back signed out
    startRound(room, again);
    room.handle(again, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.handle(b, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.handle(again, { t: 'intent', seq: 1, intent: { k: 'end', on: true } });
    room.handle(b, { t: 'intent', seq: 1, intent: { k: 'end', on: true } });
    expect(kept[0]!.hands.map((h) => h.account)).toEqual([null, 'bob']);
  });

  // SMI-711: signed out in another window, a table went on counting the rounds on the account, saying Guest by the name.
  it('signed out elsewhere, a hand under way is nobody\'s, and its own window is told so too', () => {
    const kept: RoundRecord[] = [];
    let flush = (): void => {};
    const over = new Set<string | undefined>();
    const { room } = roomWith(0, { record: (r) => kept.push(r), schedule: (f) => void (flush = f), stands: (session) => !over.has(session) });
    const [a, b] = [new FakeConn(), new FakeConn()];
    room.join(a, 'Ada', 'tok-000a', true, { ...signedAs('ada'), session: 'ada-1' });
    room.join(b, 'Bob', 'tok-000b', true, signedAs('bob'));
    startRound(room, a);
    for (const conn of [a, b]) room.handle(conn, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    const guests = () => (flush(), [a, b].map((c) => c.room.players.map((p) => !!p.guest)));
    expect(guests()).toEqual([[false, false], [false, false]]);
    over.add('ada-1');
    room.lapse();
    expect(guests()).toEqual([[true, false], [true, false]]);
    for (const conn of [a, b]) room.handle(conn, { t: 'intent', seq: 1, intent: { k: 'end', on: true } });
    expect(kept[0]!.hands.map((h) => h.account)).toEqual([null, 'bob']);
  });

  // SMI-711: signed out, or run out, with its player away, a hand still counted for them.
  it('a hand is held by a signing in: over while its player is away, or with nothing said of it, it is nobody\'s', () => {
    const kept: RoundRecord[] = [];
    const over = new Set<string | undefined>();
    const { room } = roomWith(0, { record: (r) => kept.push(r), stands: (session) => !over.has(session) });
    const [a, b] = [new FakeConn(), new FakeConn()];
    room.join(a, 'Ada', 'tok-000a', true, { ...signedAs('ada'), session: 'ada-1' });
    room.join(b, 'Bob', 'tok-000b', true, { ...signedAs('bob'), session: 'bob-1' });
    startRound(room, a);
    for (const conn of [a, b]) room.handle(conn, { t: 'intent', seq: 0, intent: { k: 'draw' } });
    room.handle(a, { t: 'intent', seq: 1, intent: { k: 'end', on: true } });
    room.disconnect(a);
    over.add('ada-1').add('bob-2'); // (another of Bob's is his own)
    room.handle(b, { t: 'intent', seq: 1, intent: { k: 'end', on: true } });
    expect(kept[0]!.hands.map((h) => h.account)).toEqual([null, 'bob']);
  });

  // SMI-711: a window whose account changed to one playing at the table from elsewhere threw that one out, and left its own hand.
  it('a window back as someone seated here already keeps its own seat, a guest\'s; a deliberate join takes theirs over', () => {
    const { room } = roomWith(0);
    const [main, rosie] = [new FakeConn(), new FakeConn()];
    room.join(main, 'Main', 'tok-000a', true, signedAs('main'));
    room.join(rosie, 'Rosie', 'tok-000b', true, signedAs('rosie'));
    startRound(room, main);
    const seats = (conn: FakeConn) => (room.flush(), conn.last.room.players.map((p) => [p.seat, p.name, !!p.guest, p.connected]));
    for (let i = 0; i < 2; i++) {
      room.disconnect(i ? rosie : main); // (whichever goes, the other is untouched)
      const back = new FakeConn();
      expect(room.join(back, 'Rosie', 'tok-000a', false, { ...signedAs('rosie'), name: 'Rosie' }, true)).toBeNull();
      expect(back.closed).toBe(false);
      if (!i) expect([rosie.closed, seats(back)]).toEqual([false, [[0, 'Main', true, true], [1, 'Rosie', false, true]]]);
      else expect(seats(back)).toEqual([[0, 'Main', true, true], [1, 'Rosie', false, false]]);
    }
    const again = new FakeConn();
    room.join(again, 'Rosie', 'tok-000b', false, { ...signedAs('rosie'), name: 'Rosie' }, true);
    expect(again.last?.room.seat ?? (room.flush(), again.last.room.seat)).toBe(1);
    const other = new FakeConn();
    room.join(other, 'Rosie', 'tok-000a', false, signedAs('rosie')); // (come to it, from the window that had the other seat)
    room.flush();
    expect([again.closed, other.last.room.seat]).toEqual([true, 1]);
    // The seat left is nobody's to come back to: no two ever share a token.
    const one = new FakeConn();
    room.join(one, 'Rosie', 'tok-000a', false, null, true);
    room.flush();
    expect(one.last.room.seat).toBe(1);
  });

  // SMI-711: the hand of someone who had left was not seen, and with two hands of one account the round was kept for nobody.
  describe('someone has left with a hand of theirs in the round, and another window that has one too becomes them', () => {
    const doors: Record<string, (room: Room, ada: FakeConn, bob: FakeConn, as: SignedAs) => void> = {
      'back as them, after they left': (room, ada, bob, as) => {
        room.disconnect(bob, 'left');
        room.disconnect(ada);
        room.join(new FakeConn(), 'Ada', 'tok-000a', false, as, true);
      },
      'back as them, after they were sent away': (room, ada, _, as) => {
        room.handle(ada, { t: 'kick', id: 1 });
        room.disconnect(ada);
        room.join(new FakeConn(), 'Ada', 'tok-000a', false, as, true);
      },
      'a guest beside them, loaded again after they left': (room, ada, bob, as) => {
        room.disconnect(ada);
        const guest = new FakeConn();
        room.join(guest, 'Ada', 'tok-000a', false, as, true);
        room.disconnect(bob, 'left');
        room.disconnect(guest);
        room.join(new FakeConn(), 'Ada', 'tok-000a', false, as, true);
      },
      'come as them, by a page of the build before': (room, _, bob, as) => {
        room.disconnect(bob, 'left');
        room.join(new FakeConn(), 'Ada', 'tok-000a', false, as);
      },
      'signed in as them where it is, as at an offline table': (room, ada, bob, as) => {
        room.disconnect(bob, 'left');
        room.resigned(ada, as);
      },
    };
    it.each(Object.keys(doors))('%s: the hand they left is theirs, this one a guest\'s, and the round everyone\'s', (door) => {
      const kept: RoundRecord[] = [];
      const { room } = roomWith(0, { record: (r) => kept.push(r) });
      const people = ['ada', 'bob', 'cy'].map((id) => ({ conn: new FakeConn(), id }));
      for (const { conn, id } of people) room.join(conn, id, `tok-000${id[0]}`, true, signedAs(id));
      startRound(room, people[0]!.conn);
      for (const { conn } of people) room.handle(conn, { t: 'intent', seq: 0, intent: { k: 'draw' } });
      doors[door]!(room, people[0]!.conn, people[1]!.conn, signedAs('bob'));
      const ada = [...(room as unknown as { conns: Map<FakeConn, { token: string }> }).conns].find(([, p]) => p.token === 'tok-000a')![0];
      ada.signed = () => signedAs('bob');
      for (const conn of [ada, people[2]!.conn]) room.handle(conn, { t: 'intent', seq: 1, intent: { k: 'end', on: true } });
      expect(kept[0]!.hands.map((h) => h.account)).toEqual([null, 'bob', 'cy']);
      // That round scored, the place they left is no more: this window is theirs from now on.
      room.flush();
      expect(ada.last.room.players.map((p) => !!p.guest)).toEqual([false, false]);
    });
  });

  it('a window back to a place its player has since taken up in another is told so, and does not take it back', () => {
    const { room } = roomWith(0);
    const [laptop, phone, late] = [new FakeConn(), new FakeConn(), new FakeConn()];
    room.join(laptop, 'Ada', 'tok-000a', true, signedAs('ada'));
    room.disconnect(laptop);
    room.join(phone, 'Ada', 'tok-000b', true, signedAs('ada'));
    expect(room.join(late, 'Ada', 'tok-000a', false, signedAs('ada'), true)).toBe('Joined the table in another window.');
    expect(phone.closed).toBe(false);
  });

  it('goes by the name of whoever it counts for', () => {
    const { room } = roomWith(0);
    const a = new FakeConn();
    const name = () => (room.flush(), a.last.room.players[0]!.name);
    room.join(a, 'Main', 'tok-000a', true, { ...signedAs('rosie'), name: 'Rosie' });
    expect(name()).toBe('Rosie');
    room.reaccount({ ...signedAs('rosie'), name: 'Rose' });
    expect(name()).toBe('Rose');
    room.resigned(a, { ...signedAs('ada'), name: 'Ada' });
    expect(name()).toBe('Ada');
    room.resigned(a, null);
    expect([name(), a.last.room.players[0]!.guest]).toEqual(['Ada', true]);
  });

  it('shows everyone the picture an account put up, and none once it is nobody there', () => {
    let flush = (): void => {};
    const { room } = roomWith(0, { schedule: (f) => void (flush = f) });
    const [a, b] = [new FakeConn(), new FakeConn()];
    room.join(a, 'Ada', 'tok-000a', true, signedAs('ada', '/pictures/0123456789abcdef.webp'));
    room.join(b, 'Guest', 'tok-000b', true);
    flush();
    expect(b.last.room.players.map((p) => p.picture)).toEqual(['/pictures/0123456789abcdef.webp', undefined]);
    room.forgetAccount('ada');
    room.join(b, 'Guest', 'tok-000b', true); // (a fresh snapshot)
    flush();
    expect(b.last.room.players.map((p) => p.picture)).toEqual([undefined, undefined]);
  });
});

/**
 * An ordinary round played offline, as the browser plays one (client/local.ts: the room's own, and nobody in it signed
 * in) and keeps it to send: you and five bots of middling speed, some minutes, you drawing every second or so and
 * saying you are stuck. Played once.
 */
let offline: RoundRecord | undefined;
function playedOffline(): RoundRecord {
  if (offline) return offline;
  vi.useFakeTimers();
  const kept: RoundRecord[] = [];
  const { room } = roomWith(0, { record: (r) => kept.push(r) });
  const you = new FakeConn();
  room.join(you, 'Ada', 'tok-000a', true);
  for (let i = 0; i < 5; i++) room.handle(you, { t: 'addBot', level: 'medium' });
  startRound(room, you);
  let seq = 0;
  for (let i = 0; i < 100_000 && room.phase === 'playing'; i++) {
    vi.advanceTimersToNextTimer();
    if (i % 5 === 0 && room.phase === 'playing') for (const intent of [{ k: 'draw' }, { k: 'stuck', on: true }] as const) room.handle(you, { t: 'intent', seq: seq++, intent });
  }
  vi.useRealTimers();
  room.close();
  expect(kept[0]!.log).toBeDefined();
  return (offline = JSON.parse(JSON.stringify(kept[0])) as RoundRecord);
}

describe('over the wire', () => {
  let server: NertzServer;
  let dir: string;
  beforeEach(async () => {
    fakeGoogle();
    dir = mkdtempSync(join(tmpdir(), 'nertz-rounds-'));
    server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'nertz.db'), accounts: ACCOUNTS });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a round played signed in is on your record, and on nobody else\'s; a guest has none', async () => {
    const [ada, bob, guest] = [new Browser(server.port), new Browser(server.port), new Browser(server.port)];
    await ada.signIn(ADA);
    await bob.signIn(BOB);
    expect(await (await ada.ask('/stats')).json()).toEqual({ rounds: 0, contested: 0, won: 0, nertz: 0, points: 0, bestPoints: null, cards: 0, nertzLeft: 0, ahead: null, snipes: 0, sniped: 0, bots: unmet });
    expect(await (await ada.ask('/stats?among=humans')).json()).toMatchObject({ rounds: 0 });
    expect((await ada.ask('/stats?among=no-bots')).status).toBe(400); // (as it once was said)
    expect((await ada.ask('/stats?among=robots')).status).toBe(400);
    for (const span of ['7d', '30d', '10r', '100r']) expect(await (await ada.ask(`/stats?span=${span}`)).json()).toMatchObject({ rounds: 0 });
    for (const span of ['', '5r', 'toString']) expect((await ada.ask(`/stats?span=${span}`)).status).toBe(400);
    expect((await guest.ask('/stats')).status).toBe(401);

    const a = await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie);
    const g = await Client.open(server.port, a.last.room.code, 'Guest');
    const room = server.rooms.get(a.last.room.code)!;
    await startOver(room, a, [a, g]);
    await a.did({ k: 'draw' }); // (a hand nobody played is not recorded)
    await g.did({ k: 'draw' });
    await a.did({ k: 'end', on: true });
    await g.did({ k: 'end', on: true });
    await vi.waitFor(() => expect(room.phase).toBe('results'));

    const mine = (await (await ada.ask('/stats')).json()) as Stats;
    const line = room.lastRound!.scores.find((s) => s.id === a.last.room.me)!;
    expect(mine).toMatchObject({ rounds: 1, nertz: 0, points: line.delta, bestPoints: line.delta, cards: line.played, nertzLeft: line.nertzLeft });
    expect(await (await bob.ask('/stats')).json()).toMatchObject({ rounds: 0 });
    // And theirs to look over as it was played (`/logs`): a round a line, with its log; to nobody else.
    const logs = (await (await ada.ask('/logs')).text()).split('\n');
    expect(logs).toHaveLength(2); // (the round's line, ended)
    const played = JSON.parse(logs[0]!) as { hands: { account: string | null }[]; log: { events: [number, number | null, { k: string }][] } };
    expect(played.hands.filter((h) => h.account !== null)).toHaveLength(1);
    expect(played.log.events.filter(([, , did]) => did.k === 'draw')).toHaveLength(2);
    expect(await (await bob.ask('/logs')).text()).toBe('');
    expect((await bob.ask('/logs/everyone')).status).toBe(404);
    expect((await guest.ask('/logs')).status).toBe(401);
    a.ws.terminate();
    g.ws.terminate();
  });

  it('a table hears of it when whoever is at it signs out, in that window or another: that signing in, and no other', async () => {
    const [ada, phone] = [new Browser(server.port), new Browser(server.port)];
    await ada.signIn(ADA);
    await phone.signIn(ADA);
    const me = ((await (await ada.ask('/profile')).json()) as Account).id;
    const a = await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie);
    const other = await Client.open(server.port, null, 'Ada', undefined, true, phone.cookie);
    const stale = ada.cookie;
    const welcomes = (c: Client) => c.raw.map((m) => JSON.parse(m) as { t: string; as?: string | null }).flatMap((m) => (m.t === 'welcome' ? [m.as] : []));
    const guest = (c: Client) => !!c.last.room.players[0]!.guest;
    expect([welcomes(a), guest(a)]).toEqual([[me], false]);
    expect((await ada.ask('/api/auth/sign-out', {})).status).toBe(200);
    await vi.waitFor(() => expect(guest(a)).toBe(true));
    expect(welcomes(a)).toEqual([me, null]);
    await other.synced();
    expect([welcomes(other), guest(other)]).toEqual([[me], false]);
    // (Nor does a copy of its cookie sign anyone in again.)
    const late = await Client.open(server.port, null, 'Ada', undefined, true, stale);
    expect([welcomes(late), guest(late)]).toEqual([[null], true]);
    for (const c of [a, other, late]) await c.close();
  });

  it('what goes wrong at one table, as an account ends, changes or is looked at again, is that table\'s alone', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const [bad, good] = [await Client.open(server.port, null, 'Cy'), await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie)];
    const broken = server.rooms.get(bad.code)!;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const does of ['lapse', 'forgetAccount', 'reaccount'] as const)
        vi.spyOn(broken, does).mockImplementation(() => {
          throw new Error(`no ${does}`);
        });
      expect((await ada.ask('/profile', { name: 'Countess' }, { method: 'PUT' })).status).toBe(200);
      await vi.waitFor(() => expect(good.last.room.players[0]!.name).toBe('Countess'));
      expect((await ada.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
      await vi.waitFor(() => expect(good.last.room.players[0]!.guest).toBe(true));
      await good.close();
      await vi.waitFor(() => expect(server.rooms.get(good.code)!.connected).toBe(0));
      server.sweep(Date.now() + 24 * 60 * 60 * 1000);
      expect([...server.rooms.keys()]).toEqual([bad.code]);
      expect(errors.mock.calls.map(([what]) => what as string).every((what) => what === `error in table ${bad.code}`)).toBe(true);
    } finally {
      errors.mockRestore();
    }
    await bad.close();
  });

  it('a round played offline is added to your record once, as yours against bots, whoever the browser says played it', async () => {
    const [ada, guest] = [new Browser(server.port), new Browser(server.port)];
    await ada.signIn(ADA);
    const me = ((await (await ada.ask('/profile')).json()) as Account).id;
    // (The browser says the person's hand is someone else's: it is the signed-in account's all the same.)
    const played: RoundRecord = { game: 'sitting', code: 'ABCD', number: 1, end: { by: 'nertz', seat: 0, out: [0] }, ms: 60_000, hands: [{ ...hand(0, 'someone-else', 12), name: 'Ada' }, hand(1, null, -4, 'slow')], snipes: [{ by: 1, of: 0, card: '0:5H' }], reshuffles: 2 };
    const offline = { id: 'ab'.repeat(12), account: me, at: Date.now() - 60_000, round: played };
    expect((await guest.ask('/stats', offline)).status).toBe(401);
    expect((await ada.ask('/stats', offline, { method: 'POST', origin: 'https://evil.example' })).status).toBe(403);
    expect((await ada.ask('/stats', { ...offline, account: 'someone-else' })).status).toBe(409); // (kept in the browser for whoever that is)
    expect(await (await ada.ask('/stats')).json()).toMatchObject({ rounds: 0 });
    // Sent twice (the answer to the first lost on the way, say), it is kept once: and taken both times, so the browser lets it go.
    for (let i = 0; i < 2; i++) expect(await (await ada.ask('/stats', offline)).json()).toEqual({ ok: true });
    expect(await (await ada.ask('/stats')).json()).toMatchObject({ rounds: 1, won: 1, nertz: 1, points: 12, sniped: 1 });
    expect(await (await ada.ask('/stats?among=bots')).json()).toMatchObject({ rounds: 1 });
    expect(await (await ada.ask('/stats?among=humans')).json()).toMatchObject({ rounds: 0 });
    expect(await (await ada.ask('/stats?among=mixed')).json()).toMatchObject({ rounds: 0 });
    // How many reshuffles it had is kept with it; from a browser from before it said, it is not known.
    expect((await ada.ask('/stats', { ...offline, id: 'ef'.repeat(12), round: { ...played, number: 2, reshuffles: undefined } })).status).toBe(200);
    expect(rows(join(dir, 'nertz.db'), 'round').map((r) => r.reshuffles)).toEqual([2, null]);
  });

  it('a round played offline is of a sitting of its account\'s own, whatever sitting it names: one of the server\'s, sat at or not, gets none of it', async () => {
    const [ada, bob] = [new Browser(server.port), new Browser(server.port)];
    await ada.signIn(ADA);
    await bob.signIn(BOB);
    const id = async (b: Browser): Promise<string> => ((await (await b.ask('/profile')).json()) as Account).id;
    const [adas, bobs] = [await id(ada), await id(bob)];
    const a = await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie);
    const g = await Client.open(server.port, a.last.room.code, 'Guest');
    const room = server.rooms.get(a.last.room.code)!;
    await startOver(room, a, [a, g]);
    await a.did({ k: 'draw' });
    await g.did({ k: 'draw' });
    await a.did({ k: 'end', on: true });
    await g.did({ k: 'end', on: true });
    await vi.waitFor(() => expect(room.phase).toBe('results'));
    const sitting = room.kept().sitting;

    const played: RoundRecord = { game: sitting, code: room.code, number: 2, end: { by: 'jam' }, ms: 60_000, hands: [hand(0, null, 12), hand(1, null, -4, 'slow')], snipes: [], reshuffles: 0 };
    expect((await ada.ask('/stats', { id: 'ab'.repeat(12), account: adas, at: Date.now(), round: played })).status).toBe(200);
    expect((await bob.ask('/stats', { id: 'cd'.repeat(12), account: bobs, at: Date.now(), round: played })).status).toBe(200);
    expect((await ada.ask('/stats', { id: 'ef'.repeat(12), account: null, at: Date.now(), round: played }, { as: null })).status).toBe(200); // (a guest's)
    const games = rows(join(dir, 'nertz.db'), 'round').map((r) => r.game);
    expect(games[0]).toBe(sitting);
    // (Each kept apart, under an id drawn for it: it says nothing of whose it is.)
    for (const game of games.slice(1)) expect(game).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set(games).size).toBe(4);
    a.ws.terminate();
    g.ws.terminate();
  });

  it('anything sent as a round played offline that is not one of you and bots, holding together, is refused', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const me = ((await (await ada.ask('/profile')).json()) as Account).id;
    const [you, bot] = [hand(0, null, 12), hand(1, null, -4, 'slow')];
    const played: RoundRecord = { game: 'sitting', code: 'ABCD', number: 1, end: { by: 'jam' }, ms: 60_000, hands: [you, bot], snipes: [], reshuffles: 0 };
    const refused: unknown[] = [
      null,
      { ...played, hands: [you] }, // alone: no bot
      { ...played, hands: [you, { ...bot, bot: null }] }, // someone else, a person
      { ...played, hands: [{ ...you, bot: 'slow' }, bot] }, // nobody but bots
      { ...played, hands: [you, { ...bot, bot: 'genius' }] },
      { ...played, hands: [you, { ...bot, delta: 30 }] }, // a score that does not add up
      { ...played, hands: [you, { ...bot, played: 99, delta: 99 }] }, // more cards than a deck
      { ...played, hands: [you, { ...bot, seat: 0 }] }, // one seat twice
      { ...played, hands: [you, { ...bot, player: you.player }] }, // one player twice
      { ...played, hands: [you, { ...bot, name: ' ' }] },
      { ...played, end: { by: 'nertz', seat: 5, out: [5] } }, // called from no seat at the table
      { ...played, end: { by: 'resign' } },
      { ...played, snipes: [{ by: 0, of: 0, card: '0:H5' }] },
      { ...played, snipes: [{ by: 0, of: 1, card: '1:H5' }, { by: 0, of: 1, card: '1:H5' }] },
      { ...played, ms: -1 },
      { ...played, number: 0 },
      { ...played, code: 'nope!' },
      { ...played, game: '' },
    ];
    for (const [i, round] of refused.entries()) expect((await ada.ask('/stats', { id: i.toString(16).padStart(24, '0'), account: me, at: Date.now(), round })).status, JSON.stringify(round)).toBe(400);
    expect((await ada.ask('/stats', { id: 'not-an-id', account: me, at: Date.now(), round: played })).status).toBe(400);
    expect((await ada.ask('/stats', { id: 'cd'.repeat(12), account: me, at: 'yesterday', round: played })).status).toBe(400);
    expect(await (await ada.ask('/stats')).json()).toMatchObject({ rounds: 0 });
    // And as it was, it is taken.
    expect((await ada.ask('/stats', { id: 'cd'.repeat(12), account: me, at: Date.now(), round: played })).status).toBe(200);
    expect(await (await ada.ask('/stats')).json()).toMatchObject({ rounds: 1 });
  });

  it('a round played offline keeps its log, the person\'s seat the account\'s; an ordinary one is more than the 64 KB once taken (SMI-560)', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const me = ((await (await ada.ask('/profile')).json()) as Account).id;
    const played = playedOffline();
    const offline = { id: 'ab'.repeat(12), account: me, at: Date.now(), round: played };
    // (Over what POST /stats once took: it answered 413, and the browser dropped the round.)
    expect(JSON.stringify(offline).length).toBeGreaterThan(64 * 1024);
    expect((await ada.ask('/stats', offline)).status).toBe(200);
    expect(await (await ada.ask('/stats')).json()).toMatchObject({ rounds: 1 });
    const [log, ...more] = rows(join(dir, 'nertz.db'), 'round_log');
    expect(more).toEqual([]);
    const header = JSON.parse(log!.header as string) as RoundLog;
    expect(header).toMatchObject({ size: 6, seats: [{ seat: 0, account: me, bot: null }, ...[1, 2, 3, 4, 5].map((seat) => ({ seat, account: null, bot: 'medium' }))] });
    expect(header.dealt).toEqual(played.log!.dealt);
    expect(JSON.parse(log!.events as string)).toEqual(played.log!.events);
  });

  it("a round a guest played offline is kept once, as a guest's, whoever is signed in where it is sent from: with its time, name, bots and log, in the history and the usage", async () => {
    const admins = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'admins.db'), accounts: { ...ACCOUNTS, admins: [ADA.email] } });
    try {
      const [ada, guest] = [new Browser(admins.port), new Browser(admins.port)];
      await ada.signIn(ADA);
      const me = ((await (await ada.ask('/profile')).json()) as Account).id;
      const played = playedOffline();
      const at = Date.now() - 60_000;
      // (The browser says the person's hand is an account's: it is a guest's all the same.)
      const sent = (n: number) => ({ id: n.toString(16).padStart(24, '0'), account: null, at: at + n, round: { ...played, number: n, hands: played.hands.map((h) => (h.bot ? h : { ...h, account: me })), log: { ...played.log, seats: played.log!.seats.map((s) => (s.bot ? s : { ...s, account: me })) } } });
      // Signed in since, and then again by nobody (the answer lost on the way, say); and at an address of the game's that nobody can sign in at.
      expect((await ada.ask('/stats', sent(1), { as: null })).status).toBe(200);
      expect(await (await guest.ask('/stats', sent(1))).json()).toEqual({ ok: true });
      expect((await guest.ask('/stats', sent(2), { origin: 'https://nertz.fly.dev' })).status).toBe(200);
      expect(await (await ada.ask('/stats')).json()).toMatchObject({ rounds: 0 });
      expect(await (await ada.ask('/logs')).text()).toBe('');

      type Line = { at: number; number: number; game: string; hands: RoundRecord['hands']; log: RoundLog };
      const lines = (await (await ada.ask('/logs/everyone')).text()).trim().split('\n').map((l) => JSON.parse(l) as Line);
      expect(lines.map((l) => [l.at, l.number])).toEqual([[at + 1, 1], [at + 2, 2]]);
      expect(lines[0]!.game).toMatch(/^[0-9a-f]{32}$/);
      expect(lines[1]!.game).toBe(lines[0]!.game);
      const inOrder = [...played.hands].sort((a, b) => a.seat - b.seat);
      expect(inOrder.find((h) => !h.bot)).toMatchObject({ name: 'Ada' });
      for (const { hands, log } of lines) {
        expect(hands.map((h) => [h.name, h.account, h.bot, h.delta])).toEqual(inOrder.map((h) => [h.name, null, h.bot, h.delta]));
        expect(log.seats).toEqual([{ seat: 0, account: null, bot: null }, ...[1, 2, 3, 4, 5].map((seat) => ({ seat, account: null, bot: 'medium' }))]);
        expect(log.events).toEqual(played.log!.events);
      }
      const usage = (await (await ada.ask('/usage?total')).json()) as Usage;
      expect(usage.total).toMatchObject({ games: 1, rounds: 2, players: 0, guests: 2 });
      expect(usage.games).toHaveLength(1);
      expect(usage.games[0]).toMatchObject({ game: lines[0]!.game, rounds: 2 });
      expect(usage.games[0]!.players.filter((p) => p.as !== 'bot')).toEqual([{ name: 'Ada', as: 'guest' }]);
    } finally {
      await admins.close();
    }
  });

  it("a guest's round is refused where it is not said to be one, is not JSON, or holds together no better than anyone's; and one address sends so many in a minute", async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const me = ((await (await ada.ask('/profile')).json()) as Account).id;
    const played: RoundRecord = { game: 'sitting', code: 'ABCD', number: 1, end: { by: 'jam' }, ms: 60_000, hands: [hand(0, null, 12), hand(1, null, -4, 'slow')], snipes: [], reshuffles: 0 };
    const round = (n: number, more = {}): object => ({ id: n.toString(16).padStart(24, '0'), account: null, at: Date.now(), round: { ...played, number: n + 1 }, ...more });
    const send = async (from: string, body: object, type = 'application/json'): Promise<number> =>
      (await fetch(`http://localhost:${server.port}/stats`, { method: 'POST', headers: { 'fly-client-ip': from, 'content-type': type }, body: JSON.stringify(body) })).status;
    expect(await send('192.0.2.1', round(0), 'text/plain')).toBe(415);
    expect((await ada.ask('/stats', round(0, { account: me }), { as: null })).status).toBe(401);
    expect((await ada.ask('/stats', round(0))).status).toBe(400); // (said to be ada's, and nobody's)
    expect(await send('192.0.2.1', round(0, { round: { ...played, hands: [hand(0, null, 12), hand(1, null, -4)] } }))).toBe(400);
    expect(rows(join(dir, 'nertz.db'), 'round')).toEqual([]);
    const now = vi.spyOn(Date, 'now');
    const at = Date.now();
    now.mockReturnValue(at);
    try {
      for (let n = 0; n < 60; n++) expect(await send('192.0.2.2', round(n))).toBe(200);
      expect(await send('192.0.2.2', round(60))).toBe(429);
      expect(await send('192.0.2.3', round(61))).toBe(200);
      expect((await ada.ask('/stats', round(62, { account: me }))).status).toBe(200);
      now.mockReturnValue(at + 60_000);
      expect(await send('192.0.2.2', round(60))).toBe(200);
    } finally {
      now.mockRestore();
    }
  });

  it('a round queued in a browser from before cards were named is kept without its log', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const me = ((await (await ada.ask('/profile')).json()) as Account).id;
    const played = playedOffline();
    // (As that browser had it: each card by a random id, no move saying its pile; and with its cards named, still no move's pile.)
    const random = JSON.parse(JSON.stringify(played).replace(/"(\d+:(?:A|[2-9]|10|[JQK])[SHDC])"/g, (_, id: string) => `"x${Buffer.from(id).toString('hex')}"`)) as RoundRecord;
    const unfilled = (r: RoundRecord): RoundRecord => ({ ...r, log: { ...r.log!, events: r.log!.events.map((e) => e.slice(0, e[3] ? 4 : 3) as typeof e) } });
    for (const [i, old] of [random, unfilled(random), unfilled(played)].entries()) expect((await ada.ask('/stats', { id: i.toString(16).padStart(24, '0'), account: me, at: Date.now(), round: old })).status).toBe(200);
    expect(await (await ada.ask('/stats')).json()).toMatchObject({ rounds: 3 });
    expect(rows(join(dir, 'nertz.db'), 'round_log')).toEqual([]);
  });

  it('a round played offline whose log does not play back to it here is kept without the log (SMI-560)', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const me = ((await (await ada.ask('/profile')).json()) as Account).id;
    const played = playedOffline();
    const log = played.log!;
    const move = log.events.findIndex(([, , did, refused]) => did.k === 'move' && refused === undefined);
    const [you, ...bots] = played.hands;
    const unlike: RoundRecord[] = [
      { ...played, log: 'a log' as never },
      { ...played, log: { ...log, events: [[0, 0, null as never]] } },
      { ...played, log: { ...log, events: log.events.toSpliced(move, 0, log.events[move]!) } }, // a card played twice: not this engine's
      { ...played, log: { ...log, events: log.events.slice(0, -1) } }, // short of the end
      { ...played, log: { ...log, dealt: { ...log.dealt, status: { at: 'over', end: played.end } }, events: [] } }, // over before it was played
      { ...played, hands: [{ ...you!, played: you!.played + 1, delta: you!.delta + 1 }, ...bots] }, // a score not as it was played
      { ...played, end: { by: 'jam' } }, // an end not as it was played
    ];
    for (const [i, round] of unlike.entries()) expect((await ada.ask('/stats', { id: i.toString(16).padStart(24, '0'), account: me, at: Date.now(), round })).status).toBe(200);
    expect(await (await ada.ask('/stats')).json()).toMatchObject({ rounds: unlike.length });
    expect(rows(join(dir, 'nertz.db'), 'round_log')).toEqual([]);
  });

  it('a log sent that is no log a room wrote is not played back, nor kept: the round goes without it (SMI-568)', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const me = ((await (await ada.ask('/profile')).json()) as Account).id;
    const played = playedOffline();
    const log = played.log!;
    const [first, ...others] = log.dealt.players;
    const hand = (as: Partial<typeof first>) => ({ ...log, dealt: { ...log.dealt, players: [{ ...first!, ...as }, ...others] } });
    const unlike: unknown[] = [
      { ...log, dealt: { ...log.dealt, reshuffles: 'none' } },
      { ...log, dealt: { ...log.dealt, reshuffles: 1 } },
      { ...log, dealt: { ...log.dealt, players: Array.from({ length: 11 }, (_, seat) => ({ ...first!, seat })) } }, // more hands than a table has
      { ...log, dealt: { ...log.dealt, players: [first!, first!, ...others.slice(1)] } }, // one hand twice
      hand({ stock: [...first!.stock.slice(1), first!.nertz[0]!] }), // a card twice, and one short
      hand({ stock: [...first!.stock, ...first!.stock.map((c) => ({ ...c, id: `${c.id}'` }))] }), // more cards than a deck
      hand({ nertz: [...first!.nertz, first!.stock[0]!], stock: first!.stock.slice(1) }), // not where a deal puts them
      hand({ waste: [first!.stock[0]!], stock: first!.stock.slice(1) }), // a card played already
      hand({ holding: first!.nertz.at(-1)!.id }),
      { ...log, events: [[0, 0, { k: 'chatter', of: 'x'.repeat(1000) }], ...log.events] }, // nothing a room writes
      { ...log, events: [[0, 9, { k: 'draw' }], ...log.events] }, // of a seat with no hand
      { ...log, events: [[0, 0, { k: 'draw' }, { why: 'x' }], ...log.events] },
      { ...log, events: [[0, 0, { k: 'draw' }, 'x'.repeat(81)], ...log.events] }, // a refusal longer than any the engine says
      // Longer than a room lets a log be (server/room.ts `LOG_BYTES`), of refusals as long as they may be.
      { ...log, events: [...Array.from({ length: 25_000 }, () => [0, 0, { k: 'draw' }, 'x'.repeat(80)]), ...log.events] },
    ];
    for (const [i, log] of unlike.entries()) expect((await ada.ask('/stats', { id: i.toString(16).padStart(24, '0'), account: me, at: Date.now(), round: { ...played, log } })).status, JSON.stringify(log).slice(0, 200)).toBe(200);
    // (Reshuffles that are no count, from a browser that says none of its own: once an insert that failed, a 500 its browser sent again for ever.)
    expect((await ada.ask('/stats', { id: 'ef'.repeat(12), account: me, at: Date.now(), round: { ...played, reshuffles: undefined, log: unlike[0] } })).status).toBe(200);
    // More entries than any round has (`MOST_ENTRIES`), however short each: not played back (SMI-601).
    const padded = { ...log, events: [...Array.from({ length: 40_001 }, () => [0, 0, { k: 'lag', ms: 1 }]), ...log.events] };
    expect((await ada.ask('/stats', { id: 'fe'.repeat(12), account: me, at: Date.now(), round: { ...played, log: padded } })).status).toBe(200);
    expect(await (await ada.ask('/stats')).json()).toMatchObject({ rounds: unlike.length + 2 });
    expect(rows(join(dir, 'nertz.db'), 'round_log')).toEqual([]);
  });

  it('of a log sent, only what a log is made of is kept: nothing else its cards, hands or entries carry (SMI-568)', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const me = ((await (await ada.ask('/profile')).json()) as Account).id;
    const played = playedOffline();
    const log = played.log!;
    const more = 'x'.repeat(1000);
    const stuffed = {
      ...log,
      more,
      dealt: { ...log.dealt, more, status: { at: 'play', more }, players: log.dealt.players.map((p) => ({ ...p, more, nertz: p.nertz.map((c) => ({ ...c, more })), work: p.work.map((w) => ({ ...w, more })) })) },
      events: log.events.map(([t, seat, did, ...rest]) => [t, seat, { ...did, more, ...('to' in did ? { to: { ...did.to, more } } : {}) }, ...rest]),
    };
    expect((await ada.ask('/stats', { id: 'ab'.repeat(12), account: me, at: Date.now(), round: { ...played, log: stuffed } })).status).toBe(200);
    const [kept] = rows(join(dir, 'nertz.db'), 'round_log');
    expect(`${kept!.header as string}${kept!.events as string}`).not.toContain('more');
    expect((JSON.parse(kept!.header as string) as RoundLog).dealt).toEqual(log.dealt);
    expect(JSON.parse(kept!.events as string)).toEqual(log.events);
  });

  it('a round played offline is not read for nobody; and one account sends so much in a minute, by its size, then is told to wait (SMI-568)', async () => {
    const [ada, bob, guest] = [new Browser(server.port), new Browser(server.port), new Browser(server.port)];
    await ada.signIn(ADA);
    await bob.signIn(BOB);
    const id = async (b: Browser): Promise<string> => ((await (await b.ask('/profile')).json()) as Account).id;
    const [adas, bobs] = [await id(ada), await id(bob)];
    // (More than is ever read: nobody signed in is told so, not that it was too big.)
    expect((await guest.ask('/stats', { pad: 'x'.repeat(4_100_000) }, { as: adas })).status).toBe(401);
    expect((await ada.ask('/stats', { pad: 'x'.repeat(4_100_000) })).status).toBe(413);
    const played: RoundRecord = { game: 'sitting', code: 'ABCD', number: 1, end: { by: 'jam' }, ms: 60_000, hands: [hand(0, null, 12), hand(1, null, -4, 'slow')], snipes: [], reshuffles: 0 };
    const send = (b: Browser, account: string, n: number, more = {}): Promise<Response> => b.ask('/stats', { id: n.toString(16).padStart(24, '0'), account, at: Date.now(), round: { ...played, number: n + 1 }, ...more });
    const now = vi.spyOn(Date, 'now');
    const at = Date.now();
    now.mockReturnValue(at);
    try {
      // Rounds as they are played, sixty one after another: a browser's backlog, a minute's worth of it.
      for (let n = 0; n < 60; n++) expect((await send(bob, bobs, n)).status).toBe(200);
      expect((await send(bob, bobs, 60)).status).toBe(429);
      // One a megabyte long counts as eleven, on top of the 40 above (too big to read): another does not fit in what is
      // left, and is not read; smaller ones do, to sixty.
      expect((await send(ada, adas, 0, { pad: 'x'.repeat(1_000_000) })).status).toBe(200);
      expect((await send(ada, adas, 1, { pad: 'x'.repeat(1_000_000) })).status).toBe(429);
      for (let n = 1; n < 10; n++) expect((await send(ada, adas, n)).status).toBe(200);
      expect((await send(ada, adas, 10)).status).toBe(429);
      // A minute after it was told to wait, when its browser tries again (client/record.ts), there is room for as much again.
      now.mockReturnValue(at + 59_999);
      expect((await send(bob, bobs, 60)).status).toBe(429);
      now.mockReturnValue(at + 60_000);
      for (let n = 60; n < 120; n++) expect((await send(bob, bobs, n)).status).toBe(200);
      expect((await send(ada, adas, 10)).status).toBe(200);
    } finally {
      now.mockRestore();
    }
    expect(await (await bob.ask('/stats')).json()).toMatchObject({ rounds: 120 });
  });

  it('a round played offline is charged before it is read, by the size it says it is; and an account sends one at a time (SMI-601)', async () => {
    const [ada, bob] = [new Browser(server.port), new Browser(server.port)];
    await ada.signIn(ADA);
    await bob.signIn(BOB);
    const id = async (b: Browser): Promise<string> => ((await (await b.ask('/profile')).json()) as Account).id;
    const [adas, bobs] = [await id(ada), await id(bob)];
    const played: RoundRecord = { game: 'sitting', code: 'ABCD', number: 1, end: { by: 'jam' }, ms: 60_000, hands: [hand(0, null, 12), hand(1, null, -4, 'slow')], snipes: [], reshuffles: 0 };
    // (Each its own id: one sent twice, by anyone, is kept once.)
    const round = (account: string, n: number, more = {}): string => JSON.stringify({ id: n.toString(16).padStart(24, '0'), account, at: Date.now(), round: { ...played, number: n + 1 }, ...more });
    /** A POST /stats from `b`, said to be `length` bytes long (or nothing said: sent in chunks), its body not sent until `end`. */
    const sending = (b: Browser, length?: number) => {
      const req = request({ port: server.port, path: '/stats', method: 'POST', headers: { cookie: b.cookie, origin: ACCOUNTS.url, [AS_HEADER]: b === ada ? adas : bobs, 'content-type': 'application/json', ...(length === undefined ? {} : { 'content-length': length }) } });
      const answer = new Promise<number>((done, fail) => {
        req.on('response', (res) => {
          res.resume();
          done(res.statusCode!);
        });
        req.on('error', fail);
      });
      req.flushHeaders();
      return { answer, end: (body: string) => void req.end(body), drop: () => void req.destroy() };
    };

    // While one is being read, another of the same account's is told to wait (and anyone else's is not); once it is in, the next is taken.
    const first = round(adas, 0);
    const slow = sending(ada, Buffer.byteLength(first));
    await new Promise((next) => setTimeout(next, 100)); // (for it to come before any other)
    await vi.waitFor(async () => expect((await ada.ask('/stats', {})).status).toBe(429)); // (once the first is being read)
    expect((await bob.ask('/stats', JSON.parse(round(bobs, 10)) as object)).status).toBe(200);
    slow.end(first);
    expect(await slow.answer).toBe(200);
    expect((await ada.ask('/stats', JSON.parse(round(adas, 1)) as object)).status).toBe(200);

    // With no size said, it is charged the most it could be until it is read; then all but what it was is given back.
    const chunked = sending(bob);
    chunked.end(round(bobs, 11));
    expect(await chunked.answer).toBe(200);
    expect((await bob.ask('/stats', JSON.parse(round(bobs, 12, { pad: 'x'.repeat(2_500_000) })) as object)).status).toBe(200); // (28 counted)
    // Said to be more than is left of its share: told to wait as it comes, nothing of it read.
    const big = sending(bob, 3_500_000);
    expect(await big.answer).toBe(429);
    big.drop();
    const unsaid = sending(bob);
    expect(await unsaid.answer).toBe(429);
    unsaid.drop();
    // What was refused counted nothing.
    expect((await bob.ask('/stats', JSON.parse(round(bobs, 13)) as object)).status).toBe(200);
    expect(await (await bob.ask('/stats')).json()).toMatchObject({ rounds: 4 });
  });

  it("someone's page is where their handle says: their record, and the asker's against them; for someone signed in alone", async () => {
    const [ada, bob, guest] = [new Browser(server.port), new Browser(server.port), new Browser(server.port)];
    await ada.signIn(ADA);
    await bob.signIn(BOB);
    const handleOf = async (b: Browser): Promise<string> => ((await (await b.ask('/profile')).json()) as Account).handle;
    const [adas, bobs] = [await handleOf(ada), await handleOf(bob)];

    const a = await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie);
    const b = await Client.open(server.port, a.last.room.code, 'Bob', undefined, true, bob.cookie);
    const g = await Client.open(server.port, a.last.room.code, 'Guest');
    const room = server.rooms.get(a.last.room.code)!;
    await startOver(room, a, [a, b, g]);
    for (const c of [a, b, g]) await c.did({ k: 'draw' });
    for (const c of [a, b, g]) await c.did({ k: 'end', on: true });
    await vi.waitFor(() => expect(room.phase).toBe('results'));

    // At the table, whoever is signed in is told where the page of everyone else signed in is, and a guest is told nobody's.
    const handles = (c: Client) => c.last.room.players.map((p) => [p.name, p.handle]);
    expect(handles(a)).toEqual([['Ada', undefined], ['Bob', bobs], ['Guest', undefined]]);
    expect(handles(b)).toEqual([['Ada', adas], ['Bob', undefined], ['Guest', undefined]]);
    expect(handles(g)).toEqual([['Ada', undefined], ['Bob', undefined], ['Guest', undefined]]);
    // Who they are signed in as goes to nobody but themselves, as their socket opens.
    const ids = rows(join(dir, 'nertz.db'), 'user').map((u) => u.id as string);
    expect([a, b, g].map((c) => ids.filter((id) => c.raw[0]!.includes(id)).length)).toEqual([1, 1, 0]);
    expect((JSON.parse(a.raw[0]!) as { as: string }).as).toBe(((await (await ada.ask('/profile')).json()) as Account).id);
    for (const c of [a, b, g]) expect(ids.filter((id) => c.raw.slice(1).some((m) => m.includes(id)))).toEqual([]);
    // Whoever is not signed in is a guest, to everyone, themselves too; nobody signed in is.
    for (const c of [a, b, g]) expect(c.last.room.players.map((p) => [p.name, p.guest])).toEqual([['Ada', undefined], ['Bob', undefined], ['Guest', true]]);

    const line = (c: Client) => room.lastRound!.scores.find((s) => s.id === c.last.room.me)!.delta;
    const page = (await (await ada.ask(`/stats/${bobs}`)).json()) as Page;
    expect(page).toEqual({
      name: 'Bob',
      picture: null, // (none put up: Google's is never shown to anyone else)
      stats: await (await bob.ask('/stats')).json(),
      versus: { contested: 1, won: Number(line(a) > line(b)), tied: Number(line(a) === line(b)), alone: { contested: 0, won: 0, tied: 0 }, edge: expect.any(Number), points: line(a), theirs: line(b), snipes: 0, sniped: 0 },
    });
    expect(await (await bob.ask(`/stats/${adas}?among=humans`)).json()).toMatchObject({ versus: { contested: 1, points: line(b), theirs: line(a), snipes: 0, sniped: 0 } });
    // One's own: one's record, and nobody to be against.
    expect(await (await ada.ask(`/stats/${adas}`)).json()).toEqual({ name: 'Ada', picture: null, stats: await (await ada.ask('/stats')).json(), versus: null });

    // Nobody signed in is told nothing, not even whether there is such a page; a page that is nobody's is not there.
    expect((await guest.ask(`/stats/${bobs}`)).status).toBe(401);
    expect((await guest.ask('/stats/0000000000000000')).status).toBe(401);
    expect((await ada.ask('/stats/0000000000000000')).status).toBe(404);
    expect((await ada.ask(`/stats/${bobs.toUpperCase()}`)).status).toBe(200); // (an address in any case)
    expect((await ada.ask('/stats/a--b')).status).toBe(404);
    expect((await ada.ask(`/stats/${bobs}/more`)).status).toBe(404);
    expect((await ada.ask(`/stats/${bobs}?among=robots`)).status).toBe(400);
    expect((await ada.ask(`/stats/${bobs}?span=5r`)).status).toBe(400);
    expect((await ada.ask(`/stats/${bobs}`, {})).status).toBe(405);
    // An account gone takes its page with it.
    expect((await bob.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
    expect((await ada.ask(`/stats/${bobs}`)).status).toBe(404);
    await vi.waitFor(() => expect(handles(a)).toEqual([['Ada', undefined], ['Bob', undefined], ['Guest', undefined]]));
    // Their socket, still open, is nobody's from then on: joining again on it brings nothing of the account back.
    b.send({ t: 'join', room: a.last.room.code, name: 'Rob', token: b.token });
    await vi.waitFor(() => expect(handles(a)).toEqual([['Ada', undefined], ['Rob', undefined], ['Guest', undefined]]));
    for (const c of [a, b, g]) c.ws.terminate();
  });

  it('a private page is its own alone: to anyone else it is not there, and nobody at a table is told where it is', async () => {
    const [ada, bob] = [new Browser(server.port), new Browser(server.port)];
    await ada.signIn(ADA);
    await bob.signIn(BOB);
    const handleOf = async (b: Browser): Promise<string> => ((await (await b.ask('/profile')).json()) as Account).handle;
    const [adas, bobs] = [await handleOf(ada), await handleOf(bob)];
    const a = await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie);
    const b = await Client.open(server.port, a.last.room.code, 'Bob', undefined, true, bob.cookie);
    const handles = (c: Client) => c.last.room.players.map((p) => [p.name, p.handle]);
    await vi.waitFor(() => expect(handles(a)).toEqual([['Ada', undefined], ['Bob', bobs]]));

    // Made private while sitting at the table: at once, the others there are no longer told where it is.
    expect((await bob.ask('/profile', { private: true }, { method: 'PUT' })).status).toBe(200);
    await vi.waitFor(() => expect(handles(a)).toEqual([['Ada', undefined], ['Bob', undefined]]));
    expect(handles(b)).toEqual([['Ada', adas], ['Bob', undefined]]); // (theirs is still where it was to them)
    expect(a.last.room.players.find((p) => p.name === 'Bob')!.guest).toBeUndefined(); // (no page to be told of, but no guest)
    // Nor when they join again on the same socket, or sit down at a table anew.
    b.send({ t: 'join', room: a.last.room.code, name: 'Bob', token: b.token });
    const b2 = await Client.open(server.port, null, 'Bob', undefined, true, bob.cookie);
    const a2 = await Client.open(server.port, b2.last.room.code, 'Ada', undefined, true, ada.cookie);
    await vi.waitFor(() => expect(handles(a2)).toEqual([['Bob', undefined], ['Ada', undefined]]));
    expect(a2.raw.some((m) => m.includes(bobs))).toBe(false);
    expect(handles(a)).toEqual([['Ada', undefined], ['Bob', undefined]]);

    // To anyone else, the page is as if it were nobody's; to them, theirs as ever.
    expect((await ada.ask(`/stats/${bobs}`)).status).toBe(404);
    expect((await new Browser(server.port).ask(`/stats/${bobs}`)).status).toBe(401); // (nobody signed in is still told nothing)
    expect(await (await bob.ask(`/stats/${bobs}`)).json()).toMatchObject({ name: 'Bob', versus: null });
    expect((await bob.ask(`/stats/${adas}`)).status).toBe(200); // (and they still see everyone else's)

    // Made anyone's again: the page is there, and the table says where it is.
    expect((await bob.ask('/profile', { private: false }, { method: 'PUT' })).status).toBe(200);
    expect((await ada.ask(`/stats/${bobs}`)).status).toBe(200);
    await vi.waitFor(() => expect(handles(a2)).toEqual([['Bob', bobs], ['Ada', undefined]]));
    for (const c of [a, b, a2, b2]) c.ws.terminate();
  });

  it('an account deleted while it sits at a table plays on there as nobody: the round it finishes is kept as nobody\'s', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const elsewhere = new Browser(server.port);
    await elsewhere.signIn(ADA); // (the same person, on another device)
    const a = await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie);
    const g = await Client.open(server.port, a.last.room.code, 'Guest');
    const room = server.rooms.get(a.last.room.code)!;
    await startOver(room, a, [a, g]);
    expect((await elsewhere.ask('/profile', undefined, { method: 'DELETE' })).status).toBe(204);
    a.send({ t: 'join', room: a.last.room.code, name: 'Ada', token: a.token }); // (their socket, opened signed in, joining again: still nobody)
    await a.did({ k: 'draw' });
    await g.did({ k: 'draw' });
    await a.did({ k: 'end', on: true });
    await g.did({ k: 'end', on: true });
    await vi.waitFor(() => expect(room.phase).toBe('results'));
    await vi.waitFor(() => expect(rows(join(dir, 'nertz.db'), 'hand')).toHaveLength(2));
    expect(rows(join(dir, 'nertz.db'), 'hand').map((h) => h.account)).toEqual([null, null]);
    a.ws.terminate();
    g.ws.terminate();
  });

  // SMI-711: a signing in that ran out was gone by every page, and went on counting at the table.
  // SMI-711: the row was made to last longer each day, and the cookie ran out a week after signing in all the same.
  it('a signing in lasts ninety days from when its window last asked who is signed in, its cookie and its row alike; one that is over is not begun again', async () => {
    const [ada, day, file] = [new Browser(server.port), 86_400_000, join(dir, 'nertz.db')];
    await ada.signIn(ADA);
    const ends = (days: number): void => {
      const db = new DatabaseSync(file);
      db.prepare('update session set expiresAt = ?').run(new Date(Date.now() + days * day).toISOString());
      db.close();
    };
    const left = () => Math.round((Date.parse(String(rows(file, 'session')[0]?.expiresAt)) - Date.now()) / day);
    const told = async (path: string) => (await ada.ask(path)).headers.getSetCookie().map((line) => [line.split('=')[0], /max-age=(\d+)/i.exec(line)?.[1]]);
    expect(left()).toBe(90);
    expect(await told('/profile')).toEqual([]); // (counted already today)
    ends(3); // (as one begun by the build before, four days ago)
    expect([await told('/stats'), left()]).toEqual([[], 3]); // (asked in passing, neither is)
    expect([await told('/profile'), left()]).toEqual([[['__Secure-better-auth.session_token', String(90 * 86_400)]], 90]);
    expect((await (await ada.ask('/profile')).json()) as object).toHaveProperty('handle');
    ends(-1);
    expect([await told('/profile'), await (await ada.ask('/profile')).json()]).toEqual([[], { ways: ['google', 'email', 'password'] }]);
  });

  it('a signing in that runs out while its hand is played leaves the round nobody\'s', async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const a = await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie);
    const g = await Client.open(server.port, a.last.room.code, 'Guest');
    const room = server.rooms.get(a.last.room.code)!;
    await startOver(room, a, [a, g]);
    await a.did({ k: 'draw' });
    await g.did({ k: 'draw' });
    const db = new DatabaseSync(join(dir, 'nertz.db'));
    db.prepare('update session set expiresAt = ?').run(new Date(Date.now() - 1000).toISOString());
    db.close();
    await a.did({ k: 'end', on: true });
    await g.did({ k: 'end', on: true });
    await vi.waitFor(() => expect(rows(join(dir, 'nertz.db'), 'hand')).toHaveLength(2));
    expect(rows(join(dir, 'nertz.db'), 'hand').map((h) => h.account)).toEqual([null, null]);
    for (const c of [a, g]) c.ws.terminate();
  });

  it("a socket opened from some other site's page, in a browser signed in here, is a guest's: its round is on nobody's record", async () => {
    const ada = new Browser(server.port);
    await ada.signIn(ADA);
    const a = await Client.open(server.port, null, 'Ada', undefined, true, ada.cookie, 'https://elsewhere.example');
    const g = await Client.open(server.port, a.last.room.code, 'Guest');
    const room = server.rooms.get(a.last.room.code)!;
    await startOver(room, a, [a, g]);
    await a.did({ k: 'draw' });
    await g.did({ k: 'draw' });
    await a.did({ k: 'end', on: true });
    await g.did({ k: 'end', on: true });
    await vi.waitFor(() => expect(room.phase).toBe('results'));
    expect(await (await ada.ask('/stats')).json()).toMatchObject({ rounds: 0 });
    a.ws.terminate();
    g.ws.terminate();
  });

  it('how much the game is played is for an admin alone: anyone else signed in is told there is no such thing', async () => {
    const admins = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'admins.db'), accounts: { ...ACCOUNTS, admins: [ADA.email] } });
    try {
      const [ada, bob, guest] = [new Browser(admins.port), new Browser(admins.port), new Browser(admins.port)];
      await ada.signIn(ADA);
      await bob.signIn(BOB);
      expect(await (await ada.ask('/profile')).json()).toMatchObject({ admin: true });
      expect(await (await bob.ask('/profile')).json()).not.toHaveProperty('admin');
      const usage = (await (await ada.ask('/usage?zone=America%2FNew_York&total')).json()) as Usage;
      expect(usage.total).toEqual({ games: 0, rounds: 0, players: 0, guests: 0, bots: 0 });
      expect(await (await ada.ask('/usage')).json()).not.toHaveProperty('total'); // (asked for only with another kind of game)
      expect([usage.days.length, usage.games, usage.earlier]).toEqual([USAGE_DAYS, [], false]);
      expect((await ada.ask('/usage?back=3')).status).toBe(200);
      expect((await ada.ask('/usage?back=-1')).status).toBe(400);
      // A sitting's score sheet: none kept by that id, so not there; to anyone but an admin, not there either.
      expect((await ada.ask('/usage/g1')).status).toBe(404);
      expect((await bob.ask('/usage/g1')).status).toBe(404);
      expect((await guest.ask('/usage/g1')).status).toBe(401);
      // One played offline is kept under an id drawn for it: that id opens its sheet all the same.
      const me = ((await (await ada.ask('/profile')).json()) as Account).id;
      const played: RoundRecord = { game: 'sitting', code: 'ABCD', number: 1, end: { by: 'jam' }, ms: 60_000, hands: [{ ...hand(0, me, 5), name: 'Ada' }, hand(1, null, 2, 'slow')], snipes: [], reshuffles: 0 };
      expect((await ada.ask('/stats', { id: 'ab'.repeat(12), account: me, at: Date.now() - 60_000, round: played })).status).toBe(200);
      const [kept] = ((await (await ada.ask('/usage')).json()) as Usage).games;
      expect(kept!.game).toMatch(/^[0-9a-f]{32}$/);
      expect(((await (await ada.ask(`/usage/${encodeURIComponent(kept!.game)}`)).json()) as RoundResult[]).map((r) => r.scores.map((s) => s.delta))).toEqual([[5, 2]]);
      // Its sheet is there under the kind of game that lists it, and not under another.
      expect((await ada.ask(`/usage/${encodeURIComponent(kept!.game)}?among=bots`)).status).toBe(200);
      expect((await ada.ask(`/usage/${encodeURIComponent(kept!.game)}?among=humans`)).status).toBe(404);
      expect((await ada.ask(`/usage/${encodeURIComponent(kept!.game)}?among=people`)).status).toBe(400);
      expect((await ada.ask('/usage')).status).toBe(200);
      expect((await ada.ask('/usage?zone=Asia%2FKolkata&among=mixed')).status).toBe(200);
      expect((await ada.ask('/usage?among=people')).status).toBe(400);
      expect((await ada.ask('/usage?zone=Mars%2FOlympus')).status).toBe(400);
      expect((await bob.ask('/usage')).status).toBe(404);
      expect((await guest.ask('/usage')).status).toBe(401);
      // Nobody is an admin unless the server is told who.
      const there = new Browser(server.port);
      await there.signIn(ADA);
      expect((await there.ask('/usage')).status).toBe(404);
    } finally {
      await admins.close();
    }
  });

  it('where the database could not be opened, a round played offline is put off, for its browser to send again (SMI-568)', async () => {
    // (No database: a folder, where the file should be.)
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = await startServer({ port: 0, dist: '/nonexistent', data: dir, accounts: ACCOUNTS });
    try {
      expect(failed).toHaveBeenCalled();
      expect([broken.kept, broken.accounts]).toEqual([false, false]);
      expect((await fetch(`http://localhost:${broken.port}/stats`, { method: 'POST', headers: { origin: ACCOUNTS.url }, body: '{}' })).status).toBe(503);
    } finally {
      failed.mockRestore();
      await broken.close();
    }
  });

  it('with nothing kept, or nobody able to sign in, there are no records to ask for', async () => {
    const bare = await startServer({ port: 0, dist: '/nonexistent' });
    const kept = await startServer({ port: 0, dist: '/nonexistent', data: ':memory:' });
    try {
      expect([bare.kept, kept.kept, kept.accounts]).toEqual([false, true, false]);
      expect((await fetch(`http://localhost:${bare.port}/stats`)).status).toBe(404);
      expect((await fetch(`http://localhost:${kept.port}/stats`)).status).toBe(404);
      expect((await fetch(`http://localhost:${kept.port}/usage`)).status).toBe(404);
      // A round played offline sent there is put off, not refused: its browser keeps it, and sends it again (SMI-568).
      for (const { port } of [bare, kept]) expect((await fetch(`http://localhost:${port}/stats`, { method: 'POST', body: '{}' })).status).toBe(503);
    } finally {
      await bare.close();
      await kept.close();
    }
  });
});
