// How much the game is played, for an admin (server/stats.ts `GET /usage`), from the corner's menu: all told; a window
// of days, the latest unless stepped back from it, a bar of games each (what else was played that day its tooltip)
// over a notch and its date; and the latest sittings that ended in it, who was at them, each opening its score sheet.
// Over every sitting, or those of one kind (`Among`), chosen as for a record.
import { useState } from 'react';
import { AMONG, type Among, type Played, type Usage } from '../shared/types';
import { useSitting, useUsage } from './account';
import { Sheet } from './Sheet';
import { Back } from './Menu';
import { Which } from './Profile';

/** What a count is said as, after its figure. */
const COUNTS: { key: keyof Played; one: string; many: string }[] = [
  { key: 'games', one: 'game', many: 'games' },
  { key: 'rounds', one: 'round', many: 'rounds' },
  { key: 'players', one: 'player', many: 'players' },
  { key: 'guests', one: 'guest hand', many: 'guest hands' },
  { key: 'bots', one: 'bot hand', many: 'bot hands' },
];
const said = (n: number, { one, many }: { one: string; many: string }): string => `${n} ${n === 1 ? one : many}`;

/** A day (`2026-11-21`, a date here) as it is written: `Sat 21 Nov`. */
const dayWritten = (day: string): string => new Date(`${day}T12:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

/** A sitting the slip lists. */
type Game = Usage['games'][number];

/** When a sitting ended, as it is written: `6 Dec, 21:04`. */
const when = (at: number): string => { const d = new Date(at); return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`; };

export function UsageSlip({ back }: { back: () => void }) {
  const [among, choose] = useState<Among>('all');
  /** How many windows of days before the latest one the slip shows. */
  const [windows, page] = useState(0);
  /** The sitting whose score sheet is open, over the list. */
  const [open, setOpen] = useState<Game | null>(null);
  const usage = useUsage(among, windows);
  if (open) return <Sitting game={open} among={among} back={() => setOpen(null)} />;
  return (
    <section className="slip usage" aria-label="Played">
      <header className="slip-head">
        <Back onClick={back} />
        <h3>Played</h3>
        <Which among={among} choose={choose} options={AMONG} />
      </header>
      {usage === null ? <p className="none">—</p> : usage && <Figures usage={usage} page={page} open={setOpen} />}
    </section>
  );
}

/** A sitting's score sheet, round by round, as its table had it. */
function Sitting({ game, among, back }: { game: Game; among: Among; back: () => void }) {
  const rounds = useSitting(game.game, among);
  return (
    <section className="slip usage" aria-label={`Game at ${game.code}`}>
      <header className="slip-head">
        <Back onClick={back} />
        <h3>
          <span className="code">{game.code}</span> <time dateTime={new Date(game.at).toISOString()}>{when(game.at)}</time>
        </h3>
      </header>
      {rounds === null ? (
        <p className="none">—</p>
      ) : (
        rounds && (
          <div className="results">
            <Sheet rounds={rounds} opens={0} />
          </div>
        )
      )}
    </section>
  );
}

function Figures({ usage, page, open }: { usage: Usage & { total: Played; back: number }; page: (windows: number) => void; open: (game: Game) => void }) {
  /** How many windows before the latest these days are: a step goes from them, so pressing again before the next window has come is no further step. */
  const windows = usage.back;
  const most = Math.max(1, ...usage.days.map((d) => d.games));
  /** The sittings of these days the list leaves out, the earliest. */
  const more = usage.days.reduce((n, d) => n + d.games, 0) - usage.games.length;
  const first = new Date(`${usage.days[0]!.day}T12:00`);
  const last = new Date(`${usage.days.at(-1)!.day}T12:00`);
  /** A day of the window as it is written: `23 Nov`, and with its year where that is not this one. */
  const dated = (date: Date): string => date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: last.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  return (
    <>
      <dl className="totals">
        {COUNTS.map((c) => (
          <div key={c.key}>
            <dd>{usage.total[c.key].toLocaleString()}</dd>
            <dt>{usage.total[c.key] === 1 ? c.one : c.many}</dt>
          </div>
        ))}
      </dl>
      {/* Which days the bars are of, stepped a window at a time: back no further than anything played, forward no further than today. */}
      <p className="window">
        <button type="button" className="step" aria-label="Days before" data-tip={usage.earlier ? 'Days before' : undefined} disabled={!usage.earlier} onClick={() => page(windows + 1)}>
          ‹
        </button>
        <span>
          {dated(first)} – {dated(last)}
        </span>
        <button type="button" className="step" aria-label="Days after" data-tip={windows > 0 ? 'Days after' : undefined} disabled={windows === 0} onClick={() => page(windows - 1)}>
          ›
        </button>
      </p>
      <ol className={`days${windows === 0 ? ' today' : ''}`} aria-label="Games a day">
        {usage.days.map((d) => (
          <li key={d.day} data-tip={`${dayWritten(d.day)}: ${COUNTS.map((c) => said(d[c.key], c)).join(', ')}`}>
            <span style={{ height: `${(d.games / most) * 100}%` }}>{d.games > 0 && <b>{d.games}</b>}</span>
          </li>
        ))}
      </ol>
      {/* A notch for each day, its date under it, and the month under the first and under a 1st. */}
      <ol className={`dates${windows === 0 ? ' today' : ''}`} aria-hidden="true">
        {usage.days.map((d, i) => {
          const date = new Date(`${d.day}T12:00`);
          return (
            <li key={d.day}>
              {date.getDate()}
              {(i === 0 || date.getDate() === 1) && <small>{date.toLocaleDateString(undefined, { month: 'short' })}</small>}
            </li>
          );
        })}
      </ol>
      <ul className="games" aria-label="Games">
        {usage.games.map((g) => (
          <li key={g.game}>
            <button type="button" data-tip="Score sheet" onClick={() => open(g)}>
              <time dateTime={new Date(g.at).toISOString()}>{when(g.at)}</time>
              <span className="code">{g.code}</span>
              <span className="long">
                {said(g.rounds, { one: 'round', many: 'rounds' })} · {Math.max(1, Math.round(g.ms / 60_000))}m
              </span>
              <span className="who">
                {g.players.map((p, i) => (
                  <span key={i} className={p.as}>
                    {p.name}
                  </span>
                ))}
              </span>
            </button>
          </li>
        ))}
        {more > 0 && <li className="more">{said(more, { one: 'more game', many: 'more games' })}</li>}
      </ul>
    </>
  );
}
