// Brings the rounds kept before a round's log named its cards by their faces and said where each move came from to how
// a round is kept now (server/roundlog.ts `asKeptNow`): `npx tsx scripts/fill-logs.ts <nertz.db>`. Run by hand, against
// the database file named (a copy, to try it): there is none unless one is named. For each round with a log, its cards
// are named by their faces, in the log and in its snipes, even if this engine no longer plays the log back; played
// back, each move is given `from`, and the round its reshuffles. A log that no longer plays back is left at that, and
// counted; so is a round with no log, whose reshuffles stay unknown (null). Run twice, the second time changes nothing.
import { existsSync } from 'node:fs';
import { openDb, transaction } from '../server/db';
import { asKeptNow, type Entry, type RoundLog } from '../server/roundlog';

const [file] = process.argv.slice(2);
if (!file || !existsSync(file)) {
  console.error('usage: npx tsx scripts/fill-logs.ts <nertz.db>: a database file there is');
  process.exit(1);
}

const db = openDb(file); // (brought up to date first: `round.reshuffles` is one of its migrations)
const kept = db.prepare('select l.round, l.header, l.events, r.reshuffles from round_log l join round r on r.id = l.round order by l.round');
const relog = db.prepare('update round_log set header = ?, events = ? where round = ?');
const reshuffled = db.prepare('update round set reshuffles = ? where id = ?');
const snipes = db.prepare('select of_seat as of, card from snipe where round = ?');
const renamed = db.prepare('update snipe set card = ? where round = ? and of_seat = ? and card = ?');
const counted = db.prepare('select count(*) as n from round where id not in (select round from round_log)');

let filled = 0;
let stale = 0;
// (Read in the same transaction it is written in: a header an account deleted meanwhile took itself out of is not put back.)
const { logs, unlogged } = transaction(db, () => {
  const logs = kept.all() as { round: number; header: string; events: string; reshuffles: number | null }[];
  for (const row of logs) {
    const header = JSON.parse(row.header) as Omit<RoundLog, 'events'>;
    const now = asKeptNow({ dealt: header.dealt, events: JSON.parse(row.events) as Entry[] });
    const [h, e] = [JSON.stringify({ ...header, dealt: now.dealt }), JSON.stringify(now.events)];
    let changed = h !== row.header || e !== row.events;
    if (changed) relog.run(h, e, row.round);
    for (const s of snipes.all(row.round) as { of: number; card: string }[]) {
      const name = now.names.get(s.card);
      if (name === undefined || name === s.card) continue;
      renamed.run(name, row.round, s.of, s.card);
      changed = true;
    }
    if (now.reshuffles === null) stale++;
    else if (row.reshuffles === null) {
      reshuffled.run(now.reshuffles, row.round);
      changed = true;
    }
    if (changed) filled++;
  }
  return { logs, unlogged: (counted.get() as { n: number }).n };
});
db.close();

console.log(`${logs.length} rounds with a log: ${filled} filled in, ${logs.length - filled} already as they are kept now.`);
console.log(`Left: ${stale} logs this engine no longer plays back (their cards named, their moves without \`from\`, their reshuffles unknown);`);
console.log(`${unlogged} rounds with no log (their reshuffles unknown).`);
