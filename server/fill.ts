// Brings the rounds kept before a round's log named its cards by their faces and said where each move came from to how
// a round is kept now (server/roundlog.ts `asKeptNow`). Run by hand, by scripts/fill-logs.ts, on the file the server has
// open and is keeping rounds in: so it never holds the file for longer than one round's rows take to write. (The
// server waits a quarter of a second for the file, server/db.ts, and a round that cannot be kept in that is lost.)
import { transaction, type Db } from './db';
import { asKeptNow, type Ended, type Entry, type RoundLog } from './roundlog';

/** What a run found, and did: the same again on a second run, but for `changed`, which is then nothing. */
export interface Filled {
  /**
   * Rounds whose log plays back to the round that was kept: their cards named, their moves with `from`, their
   * reshuffles known. `changed`: how many of them this run had anything to write for.
   */
  whole: { rounds: number; changed: number };
  /**
   * Rounds whose log this engine no longer plays back, or plays back to another end or other scores: their cards named
   * and nothing else, their moves as they were, their reshuffles as they were (unknown, for one from before them).
   */
  named: { rounds: number; changed: number };
  /** Rounds with no log: nothing to do for them, their reshuffles as they were. `unnamed`: those of them with a snipe whose card is still the random id it had in play, which nothing is left to name. */
  unlogged: { rounds: number; unnamed: number };
  /** Rounds (by id) whose log, as it is kept, is not JSON: left as they are, and said, every run. */
  unread: number[];
}

interface Row {
  header: string;
  events: string;
  ending: Ended['ending'];
  reshuffles: number | null;
  /** (As JSON: each hand's seat, played and nertz_left.) */
  hands: string;
}

/** A card named by its face (server/roundlog.ts `faces`), as SQL's `glob` has it. */
const FACE = ['[0-9]:[A2-9JQK][SHDC]', '[0-9]:10[SHDC]', '[0-9][0-9]:[A2-9JQK][SHDC]', '[0-9][0-9]:10[SHDC]'];

export function fillLogs(db: Db): Filled {
  // (The ids alone first, then a round at a time: all the logs at once would be more than the machine has.)
  // (And whether each reads at all: one that is not JSON is that round's alone, not the end of the run, this time and every time after.)
  const logged = db.prepare('select round, json_valid(header) and json_valid(events) as reads from round_log order by round');
  const row = db.prepare(
    `select l.header, l.events, r.ending, r.reshuffles,
            (select json_group_array(json_array(h.seat, h.played, h.nertz_left)) from (select * from hand where round = r.id order by seat) h) as hands
       from round_log l join round r on r.id = l.round where l.round = ?`,
  );
  const relog = db.prepare('update round_log set header = ?, events = ? where round = ?');
  const reshuffled = db.prepare('update round set reshuffles = ? where id = ?');
  const snipes = db.prepare('select of_seat as of, card from snipe where round = ?');
  const renamed = db.prepare('update snipe set card = ? where round = ? and of_seat = ? and card = ?');
  const unlogged = db.prepare(
    `select count(*) as rounds,
            coalesce(sum(exists (select 1 from snipe s where s.round = r.id and not (${FACE.map((f) => `s.card glob '${f}'`).join(' or ')}))), 0) as unnamed
       from round r where r.id not in (select round from round_log)`,
  );

  const read = (round: number) => row.get(round) as unknown as Row | undefined;
  const now = (r: Row) => {
    const header = JSON.parse(r.header) as Omit<RoundLog, 'events'>;
    const hands = (JSON.parse(r.hands) as [number, number, number][]).map(([seat, played, nertzLeft]) => ({ seat, played, nertzLeft }));
    return asKeptNow({ dealt: header.dealt, events: JSON.parse(r.events) as Entry[] }, { ending: r.ending, reshuffles: r.reshuffles, hands });
  };
  const same = (a: Row, b: Row) => a.header === b.header && a.events === b.events && a.ending === b.ending && a.reshuffles === b.reshuffles && a.hands === b.hands;

  const filled: Filled = { whole: { rounds: 0, changed: 0 }, named: { rounds: 0, changed: 0 }, unlogged: { rounds: 0, unnamed: 0 }, unread: [] };
  for (const { round, reads } of logged.all() as { round: number; reads: number }[]) {
    if (!reads) {
      filled.unread.push(round);
      continue;
    }
    // Played back before the file is held, which is most of the work. Then, holding it, the round is read again and
    // only written if it is as it was played back from: a header an account deleted meanwhile took itself out of
    // (server/rounds.ts `forget`) is never put back.
    const before = read(round);
    const ahead = before && now(before);
    const done = transaction(
      db,
      () => {
        const r = read(round);
        if (!r) return null; // (gone meanwhile)
        const kept = before && ahead && same(r, before) ? ahead : now(r);
        const [h, e] = [JSON.stringify({ ...(JSON.parse(r.header) as Omit<RoundLog, 'events'>), dealt: kept.dealt }), JSON.stringify(kept.events)];
        let changed = h !== r.header || e !== r.events;
        if (changed) relog.run(h, e, round);
        for (const s of snipes.all(round) as { of: number; card: string }[]) {
          const name = kept.names.get(s.card);
          if (name === undefined || name === s.card) continue;
          renamed.run(name, round, s.of, s.card);
          changed = true;
        }
        if (kept.reshuffles !== null && r.reshuffles === null) {
          reshuffled.run(kept.reshuffles, round);
          changed = true;
        }
        return { whole: kept.reshuffles !== null, changed };
      },
      true,
    );
    if (!done) continue;
    const of = done.whole ? filled.whole : filled.named;
    of.rounds++;
    if (done.changed) of.changed++;
  }
  filled.unlogged = unlogged.get() as unknown as Filled['unlogged'];
  return filled;
}
