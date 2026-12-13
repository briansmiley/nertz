// How people notice their moves, beside the bots: `npx tsx scripts/notice.ts [rounds] [nertz.db] [who]`.
// The one measure (server/notice.ts) taken two ways: of people, as the server kept it with their rounds (`nertz.db`: a
// copy of the database, only read; everyone's hands together, guests' too, and `who` alone, by handle or account id);
// and of each bot level, run here over `rounds` simulated rounds of four of that level (default 50; scripts/botsim.ts).
// For tuning `BOTS` (server/bot.ts) against people: a level plays like them where its line reads like theirs.
import { DatabaseSync } from 'node:sqlite';
import { MOVE_KINDS, type MoveKind } from '../server/bot';
import { noticing, pooled, summary, type Notice, type Spread } from '../server/notice';
import { LEVELS, round } from './botsim';

const [rounds = '50', file, who] = process.argv.slice(2);

/** What the server kept of people's hands in `file`: everyone's, or only `of`'s. */
function kept(of?: string): Notice[] {
  const db = new DatabaseSync(file!, { readOnly: true });
  const rows = db
    .prepare(
      `select n.times from notice n join hand h on h.round = n.round and h.seat = n.seat
        where $of is null or h.account = $of or h.account = (select account from profile where handle = $of)`,
    )
    .all({ $of: of ?? null }) as { times: string }[];
  db.close();
  return rows.map((r) => JSON.parse(r.times) as Notice);
}

/** Every hand of `n` rounds of four bots of `level`. */
function simulated(level: (typeof LEVELS)[number], n: number): Notice[] {
  return Array.from({ length: n }, (_, i) => {
    const watch = noticing();
    const { ms } = round([level, level, level, level], 1000 + i, watch.saw);
    return [0, 1, 2, 3].map((seat) => watch.of(seat, ms)!);
  }).flat();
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
