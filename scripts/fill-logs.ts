// Brings the rounds kept before a round's log named its cards by their faces and said where each move came from to how
// a round is kept now (server/fill.ts does it, a round at a time; server/roundlog.ts `asKeptNow` says what "now" is).
// Run by hand, once, on the database file named: there is none unless one is named. Run twice, the second time changes
// nothing and counts the same.
//
// On production it is run ON THE MACHINE, against the file the server has open, while the server runs:
//
//   fly ssh console -a nertz -C 'sh -c "cd /app && exec setpriv --reuid=node --regid=node --init-groups node --import tsx scripts/fill-logs.ts /data/nertz.db"'
//
// (`-a nertz-staging` first, to see it go.) The image has this file for that (Dockerfile), so it is there once a deploy
// with it is out; that deploy's server has made `round.reshuffles` already. It runs as `node`, whose file it is, like
// the server. The machine has to be up: open the site first if nobody is playing. It holds the file for one round's
// rows at a time and waits its turn for it, so rounds ending meanwhile are kept as ever.
//
// NEVER by taking the file down, filling it here and putting it back: that would put the file back as it was when it
// was taken, and everything written in between (rounds, accounts, reports) would be gone. A copy taken down is for
// trying this on, and for nothing else.
import { existsSync } from 'node:fs';
import { openDb } from '../server/db';
import { fillLogs } from '../server/fill';

const [file] = process.argv.slice(2);
if (!file || !existsSync(file)) {
  console.error('usage: node --import tsx scripts/fill-logs.ts <nertz.db>: a database file there is');
  process.exit(1);
}

const db = openDb(file); // (brought up to date first: `round.reshuffles` is one of its migrations)
// (It is this that waits for the file, not the server: server/db.ts gives the server a quarter of a second.)
db.exec('PRAGMA busy_timeout = 10000');
const { whole, named, unlogged, unread } = fillLogs(db);
db.close();

console.log(`${whole.rounds + named.rounds} rounds with a log:`);
console.log(`  ${whole.rounds} as they are kept now: cards named, every move with \`from\`, reshuffles known (${whole.changed} changed by this run);`);
console.log(`  ${named.rounds} cards named only: this engine no longer plays the log back to the round that was kept, so their moves have no \`from\` and their reshuffles stay unknown (${named.changed} changed by this run).`);
console.log(`${unlogged.rounds} rounds with no log: nothing to do, their reshuffles as they were (${unlogged.unnamed} of them with snipes still under the cards' random ids).`);
if (unread.length) console.log(`${unread.length} rounds whose log could not be read (not JSON), left as they are: ${unread.join(', ')}.`);
