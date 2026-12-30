// Hours played, by person. See lab/README.md for what counts. (`db`, `flag` and `has` are lab/stats/run's.)
const gap = Number(flag('gap', 10)) * 60_000;
const least = Number(flag('min', 1));
const since = has('since') ? Date.parse(flag('since')) : 0;
if (![gap, least, since].every(Number.isFinite)) throw new Error('--gap and --min take numbers, --since a date');

const people = new Map();
const hands = db.prepare(
  `select h.account, h.name, coalesce(nullif(p.name, ''), u.name) as known, r.created_at as ended, r.ms, r.offline
     from hand h join round r on r.id = h.round
     left join user u on u.id = h.account left join profile p on p.account = h.account
    where h.bot is null and r.created_at >= ? order by r.created_at`,
).all(since);
for (const h of hands) {
  const name = h.known || h.name || '(deleted)';
  const key = has('split') ? h.account ?? `guest ${name.toLowerCase()}` : name.toLowerCase();
  const p = people.get(key) ?? { name, account: false, rounds: 0, onlineRounds: 0, sessions: 0, session: 0, inRounds: 0, offline: 0, until: -Infinity };
  people.set(key, p);
  p.account ||= h.account !== null;
  p.rounds++;
  if (h.offline) {
    p.offline += h.ms;
    continue;
  }
  p.onlineRounds++;
  const began = h.ended - h.ms;
  // On from the last round if it is soon enough after it; else a session of its own.
  if (began - p.until > gap) {
    p.sessions++;
    p.session += h.ms;
  } else p.session += Math.max(0, h.ended - p.until);
  p.until = Math.max(p.until, h.ended);
  p.inRounds += h.ms;
}

const hours = (ms) => (ms / 3_600_000).toFixed(1);
const total = (p) => p.session + p.offline;
const listed = [...people.values()].filter((p) => total(p) >= least * 3_600_000).sort((a, b) => total(b) - total(a));
if (has('signal')) {
  listed.forEach((p, i) => console.log(`${['🥇', '🥈', '🥉'][i] ?? `${i + 1}.`} ${p.name} – ${hours(total(p))}`));
} else {
  console.table(
    listed.map((p) => ({
      name: p.account ? p.name : `${p.name} (guest)`,
      total: hours(total(p)),
      online: hours(p.session),
      'in rounds': hours(p.inRounds),
      'between %': p.session ? Math.round((1 - p.inRounds / p.session) * 100) : null,
      'avg gap s': p.onlineRounds > p.sessions ? Math.round((p.session - p.inRounds) / 1000 / (p.onlineRounds - p.sessions)) : null,
      offline: hours(p.offline),
      rounds: p.rounds,
      sessions: p.sessions,
    })),
  );
}
