// How people notice their moves, beside the bots: `npx tsx lab/noticesim.ts [rounds] [nertz.db] [who]`.
// The one measure (lab/notice.ts), taken of rounds played back from their logs (server/roundlog.ts): of people, the
// rounds the server kept the logs of (`nertz.db`: a copy of the database, only read; everyone's hands together,
// guests' too, and `who` alone, by handle or account id); and of each bot level, `rounds` rounds of four of that
// level simulated here (default 50; server/simulate.ts). For tuning `BOTS` (server/bot.ts) against people: a level
// plays like them where its line reads like theirs.
import { DatabaseSync } from 'node:sqlite';
import { MOVE_KINDS, type MoveKind } from '../server/bot';
import type { RoundLog } from '../server/roundlog';
import { round } from '../server/simulate';
import { LEVELS } from './botsim';
import { noticed, pooled, summary, type Notice, type Spread } from './notice';

const [rounds = '50', file, who] = process.argv.slice(2);

/**
 * People's hands in the rounds `file` has the logs of: everyone's, or only `of`'s. A hand its player did something
 * with and stayed at: not one they got up from for good, nobody being there to notice. A log this engine no longer
 * plays back as it went (the game's rules have changed since) is left out, and counted.
 */
function kept(of?: string): Notice[] {
  const db = new DatabaseSync(file!, { readOnly: true });
  const account = of === undefined ? null : ((db.prepare('select account from profile where handle = ?').get(of) as { account: string } | undefined)?.account ?? of);
  const rows = db.prepare('select header, events from round_log order by round').all() as { header: string; events: string }[];
  db.close();
  let stale = 0;
  const hands = rows.flatMap((row) => {
    const log: RoundLog = { ...JSON.parse(row.header), events: JSON.parse(row.events) };
    const played = (seat: number) => log.events.some(([, s, did, refused]) => s === seat && typeof refused !== 'string' && ['move', 'draw', 'clear', 'hold', 'release', 'nertz'].includes(did.k));
    const left = (seat: number) => log.events.some(([, s, did]) => s === seat && did.k === 'up' && did.how !== 'standing');
    const theirs = log.seats.filter((s) => s.bot === null && (account === null || s.account === account) && played(s.seat) && !left(s.seat));
    if (!theirs.length) return [];
    try {
      const all = noticed(log);
      return theirs.map((s) => all.get(s.seat)!);
    } catch {
      stale++;
      return [];
    }
  });
  if (stale && of === undefined) console.error(`${stale} of ${rows.length} logs no longer play back as they went, and are left out`);
  return hands;
}

/** Every hand of `n` rounds of four bots of `level`. */
function simulated(level: (typeof LEVELS)[number], n: number): Notice[] {
  return Array.from({ length: n }, (_, i) => [...noticed(round([level, level, level, level], 1000 + i).log).values()]).flat();
}

const lines: [string, Notice[]][] = [
  ...(file ? [['people', kept()] as [string, Notice[]]] : []),
  ...(file && who ? [[who, kept(who)] as [string, Notice[]]] : []),
  ...LEVELS.map((l): [string, Notice[]] => [l, simulated(l, Number(rounds))]),
];
const table = lines.map(([name, hands]) => ({ name: `${name} (${hands.length})`, ...summary(pooled(hands)) }));

const KINDS: Record<MoveKind, string> = {
  'nertz-middle': 'nertz card to the middle',
  'nertz-work': 'nertz card to a work pile',
  'top-middle': 'waste or work top to the middle',
  run: 'a run between work piles',
  'waste-work': 'waste to a work pile',
};
const wide = Math.max(...table.map((t) => t.name.length));
const s = (ms: number | null) => (ms === null ? '—' : `${(ms / 1000).toFixed(1)} s`).padStart(7);
const share = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : '—').padStart(5);
const times = ({ p50, p90 }: Spread) => `${s(p50)} ${s(p90)}`;

console.log(`How moves are noticed: each line is who, and (how many hands). Of the moves there were to make: the share made`);
console.log(`straight away (nothing else done first), and how long after it could be made the card was taken up (half within p50,`);
console.log(`nine in ten within p90); the share made after other moves first, and how long; the share gone unmade, and how long it lay;`);
console.log(`and the shares drawn past and played elsewhere (put somewhere else by another kind of move).`);
for (const kind of MOVE_KINDS) {
  console.log(`\n== ${KINDS[kind]}`);
  console.log(`${''.padEnd(wide)}  moves  made      p50     p90  after     p50     p90   gone     p50     p90  drawn  elsewhere`);
  for (const t of table) {
    const m = t.moves[kind];
    console.log(`${t.name.padEnd(wide)} ${String(m.seen).padStart(6)} ${share(m.made.n, m.seen)}  ${times(m.made)}  ${share(m.after.n, m.seen)} ${times(m.after)}  ${share(m.gone.n, m.seen)} ${times(m.gone)}  ${share(m.drew.n, m.seen)}      ${share(m.elsewhere.n, m.seen)}`);
  }
}
console.log(`\n== waiting, each card once: how long a card waited on a move, on average (per card), and how many were waiting at any`);
console.log(`moment, on average (at once: it grows with how quickly moves turn up, so a quicker hand is not lower). By what it waited`);
console.log(`for. Nertz: the nertz card had somewhere to go, which a hand always wants: the one to compare people and bots by.`);
console.log(`Middle: a waste or work card could go out to the middle: wanted, but a race, so a quicker table takes it away sooner.`);
console.log(`Optional: a move among its own piles, which a hand may leave on purpose: a choice, not a thing overlooked.`);
console.log(`${''.padEnd(wide)}  per card: nertz  middle optional   at once: nertz  middle optional`);
const avg = (n: number | null) => (n === null ? '—' : n.toFixed(2)).padStart(7);
for (const t of table) {
  const { perCard: c, atOnce: o } = t.waiting;
  console.log(`${t.name.padEnd(wide)}         ${s(c.nertz)} ${s(c.middle)}  ${s(c.optional)}          ${avg(o.nertz)} ${avg(o.middle)}  ${avg(o.optional)}`);
}
console.log(`\n== tempo: the time between one action (a card played, a draw) and the next, and before a draw made with no move to make`);
console.log(`${''.padEnd(wide)} actions     p50     p90   draws     p50     p90`);
for (const t of table) console.log(`${t.name.padEnd(wide)} ${String(t.gap.n).padStart(7)} ${times(t.gap)} ${String(t.idle.n).padStart(7)} ${times(t.idle)}`);
