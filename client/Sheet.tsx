// The score sheet: of the rounds at the table (`Results`), and of a sitting kept (`Sheet`, client/Usage.tsx).
import { useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { useModalFocus } from './dismiss';
import { hasSeat } from '../shared/protocol';
import type { PlayerView, RoomView, RoundLine, RoundResult } from '../shared/types';
import { useBackColour, useColourOf } from './colours';
import { setPrefs, usePrefs, type Column, type Sort } from './prefs';
import { signed, written } from '../shared/numbers';
import { GuestMark } from './Profile';
import { hostNamed, Name } from './Host';
import { start } from './net';
import { clockText } from './Clock';
import { Pad } from './Pad';
import { Crown } from './icons';
import { inRound, scoredMost } from '../shared/engine';
import type { Onward } from './stage';
import { Act, AddBot, AwayMark, BotName, enoughToDeal, Named, seatless, Short, StandUp, SEAT_STATUS, Unseat, Watching } from './Seats';

const timeOfDay = (at: number): string => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
/** When something ended, as it is written: `6 Dec, 21:04`. */
export const when = (at: number): string => `${new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${timeOfDay(at)}`;
/** When a round ended, as the tip over its time says: `Ended 21:04`, with the day if it was not today. */
const ended = (at: number): string => `Ended ${new Date(at).toDateString() === new Date().toDateString() ? timeOfDay(at) : when(at)}`;

/** On the score sheet, for someone seated with no line of the round: here and dealt into it, they sat it out (a hand nobody touched has no line); here and not, they sat down since, and come in at the next deal; not here to be dealt in, away. */
export const comingIn = (p: PlayerView, dealt: boolean): string => (p.connected ? (dealt ? 'Sat it out' : 'In next round') : 'Away');

/** On the latest round's sheet, which is also who will be dealt next: why whoever played a line of it (none: they left the room) would not be, away or without a seat; null if they would. */
export const whyUp = (room: Pick<RoomView, 'players' | 'seats'>, p: PlayerView | undefined): string | null =>
  !p ? 'Left' : hasSeat(p) && p.connected ? null : SEAT_STATUS[seatless(room, p).status];

/** The round's snipes, kept small: one line for the top sniper, and behind a button who did it to whom, the most first. */
function Snipes({ snipes, top, who }: { snipes: NonNullable<RoundResult['snipes']>; top: { by: number; n: number }; who: (seat: number) => string }) {
  const backColour = useBackColour();
  const [all, setAll] = useState(false);
  return (
    <section className="snipes" aria-label="Snipes">
      {/* The whole line is the button: a chevron right after it says there is more underneath. */}
      <button type="button" className="top" aria-expanded={all} data-tip={all ? 'Hide the snipes' : 'Show every snipe'} onClick={() => setAll(!all)}>
        <small>Top sniper</small>
        <i className="chip" style={{ background: backColour(top.by) }} />
        <b>{who(top.by)}</b>
        <span className="n">×{top.n}</span>
        <svg className="chev" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 5.5l6.5 6.5L9 18.5" />
        </svg>
      </button>
      {all && (
        <ul>
          {snipes.map((s) => (
            <li key={`${s.by}>${s.of}`} data-tip={`${who(s.by)} sniped ${who(s.of)}${s.n > 1 ? ` ${s.n} times` : ''}`}>
              <i className="chip" style={{ background: backColour(s.by) }} />
              {who(s.by)}
              <span className="to" aria-label="sniped">
                →
              </span>
              <i className="chip" style={{ background: backColour(s.of) }} />
              {who(s.of)}
              {s.n > 1 && <span className="n">×{s.n}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Points per round kept; none for a line with no rounds yet, which goes after every other. */
const average = (l: { total: number; rounds: number }) => (l.rounds > 0 ? l.total / l.rounds : -Infinity);

/** How each column puts its lines in order, the best first: the most points, the fewest cards left in the nertz pile (so whoever got Nertz), the names from A. */
const BEST_FIRST: Record<Column, (a: RoundLine, b: RoundLine) => number> = {
  name: (a, b) => a.name.localeCompare(b.name),
  played: (a, b) => b.played - a.played,
  nertz: (a, b) => a.nertzLeft - b.nertzLeft,
  round: (a, b) => b.delta - a.delta,
  calls: (a, b) => b.calls - a.calls,
  total: (a, b) => b.total - a.total,
  average: (a, b) => (average(a) === average(b) ? 0 : average(b) - average(a)),
};

/** The sheet's lines in that order. A tie goes by the round's points, then the total. */
export const sheetOrder = (lines: readonly RoundLine[], { by, reversed }: Sort): RoundLine[] =>
  [...lines].sort((a, b) => (reversed ? -1 : 1) * (BEST_FIRST[by](a, b) || BEST_FIRST.round(a, b) || BEST_FIRST.total(a, b)));

/** On the button from the end of a round to the next deal: for someone dealt in, that they are ready; else only the way there (`brief`: on a phone). */
export const onwardSays = (onward: Onward, brief: boolean): string => (onward.ready ? 'Ready' : brief ? 'Next' : 'Next round');

/**
 * The score sheet of the table's rounds. Between rounds, with what there is to do then: the deal, for whoever deals,
 * who is seated and who is not, the table's reset, leaving it; or, the next round dealt already, the way to it
 * (`onward`). Opened while a round is on (`onClose` puts it away, as Done and a press beside it do), it is only to read.
 */
export function Results({ room, onward, onClose, returnTo }: { room: RoomView; onward?: Onward | null; onClose?: () => void; returnTo?: RefObject<HTMLElement | null> }) {
  const colourOf = useColourOf();
  const me = room.players.find((p) => p.id === room.me);
  const host = room.players.find((p) => p.isHost);
  const between = !onClose;
  const root = useRef<HTMLElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  useModalFocus(root, !between, { initial: done, returnTo });
  const deals = between && !!me?.isHost;
  /** Whether they have a hand of the round on the table. */
  const dealt = (p: PlayerView) => !!room.game && inRound(room.game, p.seat);
  /** Whose line of the round this is, if they are still in the room: a line goes by who played it, not by who has its seat now. */
  const of = (s: { id: number }) => room.players.find((p) => p.id === s.id);
  const lines = room.rounds.at(-1)?.scores ?? [];
  /** Seated with no line of the latest round: each has one of their own after it (`more`). */
  const joining = room.players.filter(hasSeat).filter((p) => !lines.some((s) => s.id === p.id));
  return (
    <main ref={root} className="solo over" style={{ '--lines': lines.length + joining.length } as CSSProperties} role={onClose && 'dialog'} aria-modal={onClose && true} aria-label={onClose && 'Score sheet'} onClick={(e) => e.target === e.currentTarget && onClose?.()}>
      <Pad wide className="results">
        <Sheet
          rounds={room.rounds}
          on={room.round}
          me={room.me}
          line={(s, earlier) => {
            const p = of(s);
            /** Their line faint and their name not in the colour they played in; the name says why. An earlier round is a record, everyone in it as they played. */
            const up = earlier ? null : whyUp(room, p);
            /** Where their page is: as the room tells it while they are in it, and as their line kept it once they have left. */
            const handle = p ? p.handle : s.handle;
            return {
              up,
              who: (
                <>
                  {between && p && !p.bot && p.seat !== null && (p.id === room.me || deals) && <StandUp room={room} who={p} />}
                  <Name host={p?.isHost} room={between ? room : undefined} className="nm">
                    <span style={up ? undefined : { color: colourOf(s) }} data-tip={up && up !== 'Away' ? up : undefined}>
                      {deals && p?.bot && p.seat !== null ? <BotName name={p.name} seat={p.seat} /> : <Named handle={handle} name={s.name} />}
                    </span>
                  </Name>
                  {up === 'Away' && <AwayMark />}
                  {p && <GuestMark who={p} you={p.id === room.me} />}
                  {p && deals && p.id !== room.me && <Unseat who={p} />}
                </>
              ),
            };
          }}
          // Whoever is seated with no line of the round is shown under it (`comingIn`). Dealt into it: the round's table (`game`, kept until the next deal) has a hand in their seat and no line has it, so it was theirs, untouched; a line in it is someone else's, who has left that seat since.
          // (A round on, its table is `game`: whoever has a hand in it is playing, which wants no saying.)
          more={(rows, total) =>
            joining.map((p) => (
              <tr key={`new${p.id}`} className={`joining${p.connected ? '' : ' up'}${p.id === room.me ? ' you' : ''}`}>
                <th scope="row">
                  <span className="who">
                  {between && !p.bot && (p.id === room.me || deals) && <StandUp room={room} who={p} />}
                  <Name host={p.isHost} room={between ? room : undefined} className="nm">
                    <span style={p.connected ? { color: colourOf(p) } : undefined}>
                      {deals && p.bot && p.seat !== null ? <BotName name={p.name} seat={p.seat} /> : <Named handle={p.handle} name={p.name} />}
                    </span>
                  </Name>
                  {!p.connected && <AwayMark />}
                  <GuestMark who={p} you={p.id === room.me} />
                  {deals && p.id !== room.me && <Unseat who={p} />}
                  </span>
                </th>
                <td colSpan={3} className="note">
                  {p.connected && (between || !dealt(p)) && comingIn(p, between && dealt(p) && !rows.some((s) => s.seat === p.seat))}
                </td>
                {total(p.score, p.rounds, p.calls)}
              </tr>
            ))
          }
          under={between && <Watching room={room} />}
        />
        {onClose ? (
          <button type="button" className="go" ref={done} onClick={onClose}>
            Done
          </button>
        ) : onward ? (
          <button type="button" className="go" onClick={onward.go}>
            <span className="full">{onwardSays(onward, false)}</span>
            <span className="brief">{onwardSays(onward, true)}</span>
          </button>
        ) : deals ? (
          <button className="go" disabled={!enoughToDeal(room)} onClick={start} aria-label={enoughToDeal(room) ? 'Next round' : undefined}>
            {enoughToDeal(room) ? <><span className="full">Next round</span><span className="brief">Next</span></> : <Short />}
          </button>
        ) : (
          <p className="wait">Waiting for {hostNamed(host)} to deal the next round.</p>
        )}
        {between && (
          <div className="tools">
            {deals && <AddBot room={room} />}
            <Act id="reset" room={room} />
            <Act id="leave" room={room} />
          </div>
        )}
      </Pad>
    </main>
  );
}

/**
 * A sitting's score sheet, a round at a time, stepped back and forth through its rounds: at the table (`Results`, of
 * the room's rounds so far, `on` the round it is on), and of a sitting kept (client/Usage.tsx). `me` is whose line is
 * the viewer's own; `line` what stands in a line's name cell, and why its player is away or gone (`up`), if
 * they are (each line's name in its seat's colour, unless it says); `more`, under the latest round only, lines
 * after the round's own; `under`, what comes after the sheet, before the snipes.
 */
export function Sheet({ rounds, on, opens, me, line, more, under }: {
  rounds: RoundResult[];
  on?: number;
  /** The round it opens on, its place in `rounds`: the latest if not said (at the table); a sitting kept opens on its first. */
  opens?: number;
  me?: number;
  line?: (s: RoundLine, earlier: boolean) => { up: string | null; who: ReactNode };
  more?: (rows: RoundLine[], total: (score: number, rounds: number, calls: number) => ReactNode) => ReactNode;
  under?: ReactNode;
}) {
  const colourOf = useColourOf();
  /** The round this viewer has stepped back to (`to`, its place in `rounds`) while there were `of` of them: a round played since brings the sheet back to where it opens. */
  const [back, setBack] = useState<{ to: number; of: number } | null>(null);
  const latest = rounds.length - 1;
  const at = back?.of === rounds.length ? back.to : (opens ?? latest);
  const step = (to: number) => setBack({ to, of: rounds.length });
  const round = rounds[at];
  /** Its number: how many rounds the table had played by its end. */
  const nth = round?.round ?? on ?? 0;
  /** An earlier round: the sheet as it was then, without anyone who has sat down since. */
  const earlier = at < latest;
  /** What this viewer has the sheet sorted by: the round's points, the best first, until they press another heading (or the same one again, which turns it over). Kept in their preferences, so each round's sheet comes up so. */
  const { sheetSort: sort } = usePrefs();
  // The sheet goes by the round's own lines (name and total included), so it stays right when someone has left since.
  const rows = sheetOrder(round?.scores ?? [], sort);
  /** The round's best, each tied one too: a crown on their score for it, as in the finale. */
  const best = scoredMost(rows);
  /** A column's heading, which sorts the sheet by it. (Where it is drawn, or cut short, `tip` is the word for it.) */
  const heading = (by: Column, label: ReactNode, span?: { rowSpan: number }, tip?: string) => {
    // The names go up (A first); every other column's best is its largest figure (or, of cards left, its smallest), so down.
    const up = (by === 'name') !== sort.reversed;
    return (
      <th scope="col" {...span} aria-sort={sort.by === by ? (up ? 'ascending' : 'descending') : undefined}>
        <button type="button" className="sort" aria-label={tip} data-tip={tip} onClick={() => setPrefs({ sheetSort: { by, reversed: sort.by === by && !sort.reversed } })}>
          {label}
        </button>
      </th>
    );
  };
  const end = round?.end;
  /** The seats that got Nertz: each has the stamp in their line. */
  const out = end?.by === 'nertz' ? end.out : [];
  // Snipes: whoever beat others to a pile most often, and every pair of who did it to whom.
  const who = (seat: number) => {
    const l = round?.scores.find((s) => s.seat === seat);
    return l?.id === me ? 'You' : (l?.name ?? `Seat ${seat + 1}`);
  };
  const tally = new Map<number, number>();
  for (const s of round?.snipes ?? []) tally.set(s.by, (tally.get(s.by) ?? 0) + s.n);
  const top = [...tally].map(([by, n]) => ({ by, n })).sort((a, b) => b.n - a.n)[0];
  /** The totals, with, after the average, how many rounds they are the sum of: said only where that is fewer than the table has played (someone who came later, or was away). */
  const total = (score: number, rounds: number, calls: number) => (
    <>
    {/* Before it, the other thing kept across rounds: how many of them they ended by calling Nertz. */}
    <td className="total calls">{calls}</td>
    <td className="total">{score < 0 ? `−${-score}` : score}</td>
    <td className="total">
      {rounds > 0 ? written(score / rounds, 1) : '–'}
      {rounds > 0 && rounds < nth && <small data-tip={`over ${rounds} of the table's ${nth} rounds`}>({rounds})</small>}
    </td>
    </>
  );

  return (
    <>
        <h2>
          {/* Back and forward through the sitting's rounds: each inert at its end. */}
          <button type="button" className="step" aria-label="Round before" data-tip={at > 0 ? 'Round before' : undefined} disabled={at <= 0} onClick={() => step(at - 1)}>
            ‹
          </button>
          Round {nth}
          {round && <span className="took" data-tip={round.at && ended(round.at)}> · {clockText(round.ms)}</span>}
          <button type="button" className="step" aria-label="Round after" data-tip={earlier ? 'Round after' : undefined} disabled={!earlier} onClick={() => step(at + 1)}>
            ›
          </button>
        </h2>
        {/* Who got Nertz is said in their own lines of the sheet, with the stamp in the Nertz column; only a round that ended some other way gets a sentence. */}
        {!rows.some((s) => out.includes(s.seat)) && <p className="lead">{end?.by === 'jam' ? 'Stalemate.' : end?.by === 'vote' ? (end.voters > 1 ? 'Stalemate.' : 'Ended early.') : 'Round over.'}</p>}
        <table className="scores">
          <thead>
            <tr>
              {heading('name', 'Player', { rowSpan: 2 })}
              {heading(
                'played',
                // (Two cards, one played over the other.)
                <svg className="played" viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="3" y="4.5" width="11" height="15" rx="1.8" transform="rotate(-14 8.5 12)" />
                  <rect x="10" y="4" width="11" height="15" rx="1.8" transform="rotate(9 15.5 11.5)" />
                  <path className="pip" d="M15.5 8.6 17.6 11.5 15.5 14.4 13.4 11.5Z" transform="rotate(9 15.5 11.5)" />
                </svg>,
                { rowSpan: 2 },
                'Played',
              )}
              {/* The nertz pile's: an N, written as the stamp is. */}
              {heading('nertz', <span className="called">N</span>, { rowSpan: 2 }, 'Nertz')}
              {heading('round', 'Rnd', { rowSpan: 2 }, 'Round')}
              <th scope="colgroup" colSpan={3} className="over">Total</th>
            </tr>
            <tr>
              {heading('calls', <span className="called">N</span>, undefined, 'Nertz')}
              {heading('total', 'Pts', undefined, 'Points')}
              {heading('average', 'Avg')}
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => {
              const { up, who } = line?.(s, earlier) ?? {
                up: null,
                who: (
                  <Name host={false} className="nm">
                    <span style={{ color: colourOf(s) }}>{s.name}</span>
                  </Name>
                ),
              };
              return (
              <tr key={s.seat} className={`${s.id === me ? 'you' : ''}${up ? ' up' : ''}`}>
                <th scope="row">
                  <span className="who">{who}</span>
                </th>
                <td>{signed(s.played)}</td>
                {/* Whoever got Nertz has no cards left in that pile: their 0, written as the stamp that lay across their hand. */}
                <td>
                  {out.includes(s.seat) ? (
                    <span className="called" data-tip={`${s.id === me ? 'You' : s.name} got Nertz`}>
                      0
                    </span>
                  ) : (
                    signed(-2 * s.nertzLeft)
                  )}
                </td>
                <td className="round">
                  <span>
                    {signed(s.delta)}
                    {best.includes(s) && <Crown />}
                  </span>
                </td>
                {total(s.total, s.rounds, s.calls)}
              </tr>
              );
            })}
            {!earlier && more?.(rows, total)}
          </tbody>
        </table>
        {under}
        {round?.snipes && top && <Snipes snipes={round.snipes} top={top} who={who} />}
    </>
  );
}
