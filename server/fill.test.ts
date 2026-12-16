// Rounds kept before a log named its cards and said where each move came from, brought to how they are kept now
// (server/fill.ts, which scripts/fill-logs.ts runs): a round at a time, on a database the server may be writing to.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { round as simulated } from '../scripts/botsim';
import { scoreRound } from '../shared/engine';
import { openDb, type Db } from './db';
import { fillLogs } from './fill';
import { faces, renamed, replay, type Entry, type RoundLog } from './roundlog';
import { openRounds, type RoundRecord, type Rounds } from './rounds';

describe('filling in the logs kept before', () => {
  let db: Db;
  let rounds: Rounds;
  beforeEach(() => {
    db = openDb(':memory:');
    rounds = openRounds(db);
  });
  afterEach(() => db.close());

  /**
   * A round of two played (bots simulated; seed 8 has its stocks turned over twice), kept as one was before: Ada's
   * hand and Bob's, the cards under their random ids, no `from`, a snipe told in the old words, its reshuffles unknown.
   * `events` says what its log has, of the round's own.
   */
  const keepOld = (number: number, events: (whole: Entry[]) => Entry[] = (whole) => whole) => {
    const { log, ms } = simulated(['faster', 'faster'], 8);
    const { state } = replay(log).at(-1)!;
    if (state.status.at !== 'over') throw new Error('the round simulated is not over');
    const [held, sniper] = [log.dealt.players[1]!.work[0]!.cards.at(-1)!.id, log.dealt.players[0]!.work[0]!.cards.at(-1)!.id];
    const judged = [ms, 1, { k: 'judged', card: held, took: [null], snipe: { by: 0, card: sniper } }] as unknown as Entry;
    const old = [...events(log.events), judged].map(([t, seat, did, refused]): Entry => (typeof refused === 'string' ? [t, seat, did, refused] : [t, seat, did]));
    const hands = scoreRound(state).map((s, i) => ({ ...s, player: i + 1, name: ['Ada', 'Bob'][i]!, account: ['ada', 'bob'][i]!, bot: null, out: null }));
    const seats = hands.map(({ seat, account }) => ({ seat, account, bot: null }));
    const record: RoundRecord = { game: 'g1', code: 'TEST', number, end: state.status.end, ms, hands, snipes: [{ by: 0, of: 1, card: sniper }], reshuffles: null, log: { size: 2, seats, dealt: log.dealt, events: old } };
    rounds.keep(record);
    const names = faces(log.dealt);
    return { names, held: names.get(held)!, sniper: names.get(sniper)!, whole: [...renamed(log.events, names), [ms, 1, { k: 'judged', held: names.get(held)!, took: [null], snipe: { by: 0, sniperCard: names.get(sniper)! } }] as Entry], old: renamed(old, names) };
  };
  const round = (id: number) => db.prepare('select reshuffles from round where id = ?').get(id) as { reshuffles: number | null };
  const logOf = (id: number) => {
    const row = db.prepare('select header, events from round_log where round = ?').get(id) as { header: string; events: string };
    return { header: JSON.parse(row.header) as Omit<RoundLog, 'events'>, events: JSON.parse(row.events) as Entry[] };
  };
  const snipes = (id: number) => db.prepare('select card from snipe where round = ?').all(id).map((s) => s.card);
  const all = () => JSON.stringify(['round', 'hand', 'snipe', 'round_log'].map((t) => db.prepare(`select * from ${t}`).all()));

  it('a round is filled: cards named in its log and its snipes, every move given `from`, the steps in the words of now, its reshuffles; and a second run changes nothing and counts the same', () => {
    const { names, sniper, whole } = keepOld(1);
    const first = fillLogs(db);
    expect(first).toEqual({ whole: { rounds: 1, changed: 1 }, named: { rounds: 0, changed: 0 }, unlogged: { rounds: 0, unnamed: 0 }, unread: [] });
    const { header, events } = logOf(1);
    expect(events).toEqual(whole);
    expect(events.filter(([, , d]) => d.k === 'move').every((e) => e.length === 5)).toBe(true);
    expect([...faces(header.dealt).keys()].sort()).toEqual([...names.values()].sort());
    expect(header.seats).toEqual([{ seat: 0, account: 'ada', bot: null }, { seat: 1, account: 'bob', bot: null }]);
    expect(snipes(1)).toEqual([sniper]);
    expect(round(1).reshuffles).toBe(2);

    const was = all();
    expect(fillLogs(db)).toEqual({ ...first, whole: { rounds: 1, changed: 0 } });
    expect(all()).toBe(was);
  });

  it('a log that no longer plays back, and one that plays back to other scores than were kept, have their cards named and nothing else', () => {
    // (Round 1: a move said twice, which this engine refuses the second time. Round 2: played back whole, but a hand was kept with another score.)
    const refused = keepOld(1, (whole) => whole.toSpliced(whole.findIndex(([, , d]) => d.k === 'move'), 0, whole.find(([, , d]) => d.k === 'move')!));
    const other = keepOld(2);
    db.exec('update hand set played = played + 1, delta = delta + 1 where round = 2 and seat = 0');
    const first = fillLogs(db);
    expect(first).toEqual({ whole: { rounds: 0, changed: 0 }, named: { rounds: 2, changed: 2 }, unlogged: { rounds: 0, unnamed: 0 }, unread: [] });
    for (const [id, kept] of [[1, refused], [2, other]] as const) {
      const moves = logOf(id).events.filter(([, , d]) => d.k === 'move');
      expect(moves.every((e) => e.length < 5)).toBe(true);
      expect(moves).toEqual(kept.old.filter(([, , d]) => d.k === 'move'));
      expect(logOf(id).events.at(-1)![2]).toEqual({ k: 'judged', held: kept.held, took: [null], snipe: { by: 0, sniperCard: kept.sniper } }); // (said in the words of now all the same: that needs no playing back)
      expect(snipes(id)).toEqual([kept.sniper]);
      expect(round(id).reshuffles).toBeNull();
    }
    const was = all();
    expect(fillLogs(db)).toEqual({ ...first, named: { rounds: 2, changed: 0 } });
    expect(all()).toBe(was);
  });

  it('a round whose log, as it is kept, is not JSON is left as it is and said, on every run: the rest are filled all the same (SMI-568)', () => {
    keepOld(1);
    keepOld(2);
    keepOld(3);
    db.exec(`update round_log set header = '{"dealt":' where round = 1; update round_log set events = 'not a log' where round = 2`);
    const was = db.prepare('select header, events from round_log where round in (1, 2) order by round').all();
    expect(fillLogs(db)).toMatchObject({ whole: { rounds: 1, changed: 1 }, named: { rounds: 0 }, unread: [1, 2] });
    expect(fillLogs(db)).toMatchObject({ whole: { rounds: 1, changed: 0 }, named: { rounds: 0 }, unread: [1, 2] });
    expect(db.prepare('select header, events from round_log where round in (1, 2) order by round').all()).toEqual(was);
    expect(round(3).reshuffles).toBe(2);
  });

  it('reshuffles are set only where they are not known: a round kept with others than its log comes to is left with them', () => {
    keepOld(1);
    keepOld(2);
    db.exec('update round set reshuffles = 2 where id = 1; update round set reshuffles = 5 where id = 2');
    expect(fillLogs(db)).toMatchObject({ whole: { rounds: 1, changed: 1 }, named: { rounds: 1, changed: 1 } });
    expect([round(1).reshuffles, round(2).reshuffles]).toEqual([2, 5]);
    expect(logOf(2).events.filter(([, , d]) => d.k === 'move').every((e) => e.length < 5)).toBe(true);
  });

  it('an account deleted between a round being read and being written is not put back in its header', () => {
    keepOld(1);
    // (The moment between: the log is read and played back, and the file not yet held.)
    const exec = db.exec.bind(db);
    let forgot = 0;
    vi.spyOn(db, 'exec').mockImplementation((sql) => {
      if (sql === 'BEGIN IMMEDIATE' && !forgot++) rounds.forget('ada');
      return exec(sql);
    });
    expect(fillLogs(db).whole).toEqual({ rounds: 1, changed: 1 });
    vi.restoreAllMocks();
    expect(forgot).toBe(1);
    const { header, events } = logOf(1);
    expect(header.seats).toEqual([{ seat: 0, account: null, bot: null }, { seat: 1, account: 'bob', bot: null }]);
    expect(events.filter(([, , d]) => d.k === 'move').every((e) => e.length === 5)).toBe(true);
    expect(db.prepare('select account from hand where round = 1 order by seat').all()).toEqual([{ account: null }, { account: 'bob' }]);
  });

  it('rounds with no log are left, and counted: those with a snipe still under a random id apart', () => {
    const hands: RoundRecord['hands'] = [0, 1].map((seat) => ({ seat, player: seat + 1, name: 'x', account: null, bot: null, out: null, played: 3, nertzLeft: 0, delta: 3 }));
    const offline = (number: number, card?: string): RoundRecord => ({ game: 'g2', code: 'TEST', number, end: { by: 'jam' }, ms: 1000, hands, snipes: card ? [{ by: 0, of: 1, card }] : [], reshuffles: null });
    rounds.keep(offline(1));
    rounds.keep(offline(2, 'k3Jx9QpZ'));
    rounds.keep(offline(3, '0:10H'));
    const was = all();
    expect(fillLogs(db)).toEqual({ whole: { rounds: 0, changed: 0 }, named: { rounds: 0, changed: 0 }, unlogged: { rounds: 3, unnamed: 1 }, unread: [] });
    expect(all()).toBe(was);
  });
});
