// How people play, beside the bots: `npx tsx lab/noticesim.ts [rounds] [nertz.db] [who]`.
// A `Profile` each (lab/playing.ts; how moves are noticed is lab/notice.ts), taken of rounds played back from
// their logs (server/roundlog.ts): of people, the rounds the server kept the logs of (`nertz.db`: a copy of the
// database, only read; everyone's hands together, guests' too, and `who` alone, by handle or account id); and of each
// bot level, `rounds` rounds of four of that level simulated here (default 50; server/simulate.ts); and, with a `who`,
// of four bots given their profile to play from (`botLike`). For tuning `BOTS` (server/bot.ts) against people: a
// level plays like them where its line reads like theirs.
import { DatabaseSync } from 'node:sqlite';
import { MOVE_KINDS, type BotPlay, type MoveKind } from '../server/bot';
import { botLike, FILLS, PLACES, profiling, SOURCES, type Pace, type Profile } from './playing';
import type { RoundLog } from '../server/roundlog';
import { round } from '../server/simulate';
import { LEVELS } from './botsim';
import type { Spread } from './notice';

const [rounds = '50', file, who] = process.argv.slice(2);

/**
 * People's hands in the rounds `file` has the logs of: everyone's, or only `of`'s. A hand its player did something
 * with and stayed at: not one they got up from for good, nobody being there to notice. A log this engine no longer
 * plays back as it went (the game's rules have changed since) is left out, and counted.
 */
function kept(of?: string): Profile {
  const db = new DatabaseSync(file!, { readOnly: true });
  const account = of === undefined ? null : ((db.prepare('select account from profile where handle = ?').get(of) as { account: string } | undefined)?.account ?? of);
  const rows = db.prepare('select header, events from round_log order by round').all() as { header: string; events: string }[];
  db.close();
  let stale = 0;
  const hands = profiling();
  for (const row of rows) {
    const log: RoundLog = { ...JSON.parse(row.header), events: JSON.parse(row.events) };
    const played = (seat: number) => log.events.some(([, s, did, refused]) => s === seat && typeof refused !== 'string' && ['move', 'draw', 'clear', 'hold', 'release', 'nertz'].includes(did.k));
    const left = (seat: number) => log.events.some(([, s, did]) => s === seat && did.k === 'up' && did.how !== 'standing');
    const theirs = log.seats.filter((s) => s.bot === null && (account === null || s.account === account) && played(s.seat) && !left(s.seat));
    if (!theirs.length) continue;
    try {
      hands.saw(log, theirs.map((s) => s.seat));
    } catch {
      stale++;
    }
  }
  if (stale && of === undefined) console.error(`${stale} of ${rows.length} logs no longer play back as they went, and are left out`);
  return hands.profile();
}

/** Every hand of `n` rounds of four bots of a level, or playing as `bot` says. */
function simulated(bot: (typeof LEVELS)[number] | BotPlay, n: number): Profile {
  const hands = profiling();
  for (let i = 0; i < n; i++) hands.saw(round([bot, bot, bot, bot], 1000 + i).log, [0, 1, 2, 3]);
  return hands.profile();
}

const theirs = file && who ? kept(who) : null;
const lines: [string, Profile][] = [
  ...(file ? [['people', kept()] as [string, Profile]] : []),
  ...(theirs ? [[who!, theirs] as [string, Profile], [`bots like ${who}`, simulated(botLike(theirs), Number(rounds))] as [string, Profile]] : []),
  ...LEVELS.map((l): [string, Profile] => [l, simulated(l, Number(rounds))]),
];
const table = lines.map(([name, p]) => ({ name: `${name} (${p.hands})`, ...p.notice, p }));

const KINDS: Record<MoveKind, string> = {
  'nertz-middle': 'nertz card to the middle',
  'nertz-work': 'nertz card to a work pile',
  'top-middle': 'waste or work top to the middle',
  run: 'a run between work piles',
  'waste-work': 'waste to a work pile',
  split: 'part of a run, for the middle',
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

// ---------------------------------------------------------------- the rest of a profile (server/playing.ts)

const count = (n: number) => String(n).padStart(6);
/** How many, and the middle and the slow end of them: 22 wide. */
const timed = (x: Spread) => `${count(x.n)} ${times(x)}`;
/** A pace: the times between actions, and the share of the draws made past a card that could have gone out: 28 wide. */
const pace = (x: Pace | undefined) => (x ? `${timed(x.gap)} ${share(x.past, x.draws)}` : '').padStart(28);
/** Over columns of either: each one's name, over how many there were. */
const timings = (names: readonly string[], more = '') => names.map((n) => `${n.padStart(6)}     p50     p90${more}`).join(' ');
const paces = (names: readonly string[]) => timings(names, '  past');
/** A share of a pace (1.00: as it is with the middle at its emptiest): 7 wide. */
const x = (n: number | null) => (n === null ? '—' : `×${n.toFixed(2)}`).padStart(7);
const each = (title: string, head: string, row: (p: Profile) => string) => {
  console.log(`\n== ${title}`);
  console.log(`${''.padEnd(wide)} ${head}`);
  for (const t of table) console.log(`${t.name.padEnd(wide)} ${row(t.p)}`);
};

const sizes = [...new Set(table.flatMap((t) => Object.keys(t.p.seats).map(Number)))].sort((a, b) => a - b);
/** Of the draws made with the middle that full, at tables of every size: the share made past a card that could have gone out. */
const past = (p: Profile, fill: (typeof FILLS)[number]) => {
  const at = Object.values(p.seats).map((t) => t.full[fill]);
  return share(at.reduce((n, a) => n + a.past, 0), at.reduce((n, a) => n + a.draws, 0));
};
each(
  `by how full the middle was (the share of its slots holding a pile, in thirds), the size of table taken out: each pause before an action\n(the time since the last, less a draw's coming down) as a share of the middle pause at tables of that size with the middle at its emptiest;\nand of the draws, the share made past a card that could have gone out to the middle`,
  paces(FILLS),
  (p) => FILLS.map((f) => `${count(p.full[f].n)} ${x(p.full[f].p50)} ${x(p.full[f].p90)} ${past(p, f)}`).join(' '),
);
each(`by how many hands were dealt: the time between actions, and the same share of the draws`, paces(sizes.map(String)), (p) => sizes.map((n) => pace(p.seats[n])).join(' '));
each(`by its nertz pile: the same, with more cards left on it (high), and with few (low)`, paces(['high', 'low']), (p) => `${pace(p.nertz.high)} ${pace(p.nertz.low)}`);
for (const from of SOURCES)
  each(
    `hand speed, a card off the ${from}${from === 'work' ? ' piles' : from === 'nertz' ? ' pile' : ''}: from taking it up to putting it down, by where (a bot's moves have no taking up)`,
    timings(PLACES),
    (p) => PLACES.map((to) => timed(p.carry[from][to])).join(' '),
  );
each(
  `drawing, from a group coming down: to the next draw with nothing to play (bare), and to the next thing done when its top card had a play (play)`,
  timings(['bare', 'play']),
  (p) => `${timed(p.draws.bare)} ${timed(p.draws.play)}`,
);
each(
  `following a run: a card went out and the next of its suit was on top of a pile of theirs: how long till that one was played out after it. After\nsomeone else's card, theirs having waited for it (ready) or not (not); and after a card of their own, the same (own, own/n)`,
  timings(['ready', 'not', 'own', 'own/n']),
  (p) => `${timed(p.follow.others.ready)} ${timed(p.follow.others.unready)} ${timed(p.follow.own.ready)} ${timed(p.follow.own.unready)}`,
);
each(
  `and: cards taken up, and the share put back; moves to the middle tried, and the share refused (for whatever reason); races the\nserver judged, won and lost (lost: someone got there first); and how soon stuck is said, since the last card played`,
  ` taken  back   tried refused    won   lost   stuck     p50     p90`,
  (p) => `${count(p.held.taken)} ${share(p.held.back, p.held.taken)}  ${count(p.middle.tried)}   ${share(p.middle.refused, p.middle.tried)} ${count(p.middle.won)} ${count(p.middle.lost)}  ${timed(p.stuck)}`,
);
