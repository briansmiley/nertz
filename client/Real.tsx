// A game played with real cards, written down for the record (server/real.ts). On your page (client/Profile.tsx), the
// latest of yours (`RealGames`), all of them a page of their own (`RealHistory`), and the way to write one down: the
// pad turned to the sheet as it is being written (`RealSide`): its players across the top, each someone you follow
// and who follows you (or you), or a guest by a name; a line a round, a score each; the totals at the foot. Who plays
// is said in one way wherever a sheet is written on (`Writable`): the next on a line over it, and one taken out, or said
// to be someone else, by pressing their name. It is kept (client/realSheet.ts) as
// it is written, on the server (and in this browser, until the server has it), unfinished and seen by you alone until
// Finish, and from then on the record of everyone with an account in it. One kept (`RealKept`) is its sheet: whoever
// wrote it down can edit it (and say who is who in it) or delete it, and anyone else in it take themselves off. One
// changed here and elsewhere too is both its sheets, to keep one of (`Two`).
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { written } from '../shared/numbers';
import { MAX_NAME_LENGTH } from '../shared/protocol';
import { MAX_REAL_GAMES, MAX_REAL_PLAYERS, MAX_REAL_ROUNDS, MAX_REAL_SCORE, type Account, type RealGame, type RealLine, type RealRounds } from '../shared/types';
import { deleteReal, guestGames, leaveReal, linkGuests, realWriting, saveReal, usePeople, useReal, useRealGame } from './account';
import { showPage } from './address';
import { Combo, type Offer } from './Combo';
import { Asked, Back } from './Menu';
import { setPrefs, usePrefs } from './prefs';
import { useDismiss, useModalFocus } from './dismiss';
import { bestOf, called, comesTo, found, hasScore, latestFirst, offered, toAdd, type Known } from './realPlayers';
import { blank, changed, readSheet, saver, scored, sheetOf, writtenOf, type Player, type RealSheet, type Saver, type Saving, type Written } from './realSheet';

const draftKey = (account: string): string => `nertz.real.${account}`;

/** The game `account` was writing in this browser: a blank sheet, for nothing kept that reads as one. */
function keptSheet(account: string): RealSheet {
  try {
    return readSheet(JSON.parse(localStorage.getItem(draftKey(account)) ?? 'null')) ?? blank();
  } catch {
    return blank();
  }
}

function keepSheet(account: string, sheet: RealSheet | null): void {
  try {
    if (sheet) localStorage.setItem(draftKey(account), JSON.stringify(sheet));
    else localStorage.removeItem(draftKey(account));
  } catch {
    // storage unavailable: the server has what it has heard
  }
}

/** The sheet being written is up: sent as the page is left or hidden, and looked at afresh as it is back in front. */
function useOpen(saver: Saver): void {
  useEffect(() => {
    const close = saver.open();
    const seen = (): void => void (document.visibilityState === 'hidden' ? saver.save() : saver.refresh());
    document.addEventListener('visibilitychange', seen);
    return () => {
      document.removeEventListener('visibilitychange', seen);
      close();
    };
  }, [saver]);
}

/** A score as it is written: nothing, for none. */
const score = (n: number | null, places = 0): string => (n === null ? '' : written(n, places));

/** What a score field holds, as a score: none for nothing (or nothing that is one), and no further than a score goes. */
const typed = (s: string): number | null => {
  const n = Math.trunc(Number(s));
  return s.trim() === '' || !Number.isFinite(n) ? null : Math.max(-MAX_REAL_SCORE, Math.min(MAX_REAL_SCORE, n));
};

/** What is being taken out of the sheet: a player, or a round. */
type Dropping = { player: number } | { round: number };

/**
 * The sheet: a column a player, a line a round, and under a double rule what each comes to, the best of them ringed:
 * their total, or their average (the word in the margin says which, and pressed is the other). A name pressed is that
 * player's page; written on (`edit`), it says what can be done with them (`NameMenu`). Written on, each score is a field
 * and there is a line more than there are rounds; a player taken out goes at once unless they have a score (then asked
 * first, as a round is, taken out by its number). Guests' names are in pencil. A player the game was not taken for
 * (`off`) is in red. `leaves`: a page can be gone to from it, with nothing written lost. `beside`: another sheet of the
 * game, what is not the same on which is marked.
 */
function Sheet({ players, rounds, leaves = true, beside, edit }: { players: { name: string; handle?: string | null; you?: boolean; off?: boolean; guest?: boolean }[]; rounds: RealRounds; leaves?: boolean; beside?: Written; edit?: { score: (round: number, seat: number, n: number | null) => void; drop: (what: Dropping) => void; who: (seat: number) => Offer[]; as: (seat: number, who: Offer) => void } }) {
  const [dropping, setDropping] = useState<Dropping | null>(null);
  /** The column asked after. */
  const [asking, setAsking] = useState<number | null>(null);
  /** The column whose name was pressed, and the name on the page, for what can be done with them to be under it. */
  const [pressed, setPressed] = useState<{ seat: number; at: DOMRect } | null>(null);
  const { realAverage: average } = usePrefs();
  const feet = players.map((_, seat) => comesTo(rounds, seat, average));
  const best = bestOf(rounds, players.length, average);
  /** (Columns that are not the same ones have nothing to be told apart by, score by score.) */
  const other = beside && beside.players.length === players.length && beside.players.every((p, seat) => p.name === players[seat]!.name) ? beside.rounds : null;
  const marked = (round: number, seat: number): boolean => !!other && (other[round]?.[seat] ?? null) !== (rounds[round]?.[seat] ?? null);
  const lines: RealRounds = edit && rounds.length < MAX_REAL_ROUNDS ? [...rounds, players.map(() => null)] : rounds;
  const asked = dropping && ('player' in dropping ? players[dropping.player]?.name : `round ${dropping.round + 1}`);
  /** Who the column at `seat` can be said to be: nobody, if that is only who it is already. */
  const whoAt = (seat: number): Offer[] => {
    const who = edit?.who(seat) ?? [];
    return who.some((o) => !o.now) ? who : [];
  };
  const who = asking !== null && players[asking] ? whoAt(asking) : [];
  /** Out at once, but for one with a score, or a round: asked first. */
  const drop = (what: Dropping): void => ('player' in what && !hasScore(rounds, what.player) ? edit!.drop(what) : setDropping(what));
  return (
    <div className="real-sheet">
      {/* (Every column as wide as the next, and none narrower than a score: past the pad's width, the sheet scrolls sideways.) */}
      <table className="real-table" style={{ minWidth: `${1.7 + players.length * 3.5}rem` }}>
        <thead>
          <tr>
            <th className="n" />
            {players.map((p, seat) => (
              <th key={seat} scope="col" className={p.you ? 'yours' : undefined}>
                {edit || p.handle ? (
                  <button type="button" className={`nm${p.off ? ' off' : edit && p.guest ? ' guest' : ''}`} data-tip={p.name} onClick={(e) => (edit ? setPressed({ seat, at: e.currentTarget.getBoundingClientRect() }) : showPage(p.handle!))}>
                    {p.name}
                  </button>
                ) : (
                  <span className="nm">{p.name}</span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((r, i) => (
            <tr key={i}>
              <th scope="row" className="n">
                {edit && i < rounds.length ? (
                  <button type="button" aria-label={`Remove round ${i + 1}`} data-tip="Remove round" onClick={() => drop({ round: i })}>
                    {i + 1}
                  </button>
                ) : (
                  i + 1
                )}
              </th>
              {players.map((p, seat) => (
                <td key={seat} className={`${p.you ? 'yours' : ''}${marked(i, seat) ? ' marked' : ''}`}>
                  {edit ? (
                    // (A number field: a phone's keys for it have the minus a score may need.)
                    <input type="number" step={1} min={-MAX_REAL_SCORE} max={MAX_REAL_SCORE} aria-label={`${p.name}, round ${i + 1}`} value={r[seat] ?? ''} onChange={(e) => edit.score(i, seat, typed(e.target.value))} />
                  ) : (
                    score(r[seat] ?? null)
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot className={average ? 'average' : undefined}>
          <tr>
            <th scope="row" className="n">
              <button type="button" onClick={() => setPrefs({ realAverage: !average })}>
                {average ? 'avg' : 'sum'}
              </button>
            </th>
            {feet.map((n, seat) => (
              <td key={seat} className={`${players[seat]!.you ? 'yours' : ''}${n !== null && n === best && hasScore(rounds, seat) ? ' best' : ''}`}>
                <b>{rounds.length ? score(n, average ? 1 : 0) : ''}</b>
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
      {pressed && edit && players[pressed.seat] && (
        <NameMenu
          name={players[pressed.seat]!.name}
          at={pressed.at}
          page={leaves && players[pressed.seat]!.handle ? () => showPage(players[pressed.seat]!.handle!) : undefined}
          change={whoAt(pressed.seat).length ? () => setAsking(pressed.seat) : undefined}
          remove={() => drop({ player: pressed.seat })}
          close={() => setPressed(null)}
        />
      )}
      {dropping && edit && asked && <Asked question={`Remove ${asked}?`} label="Remove" danger yes={() => (edit.drop(dropping), setDropping(null))} no={() => setDropping(null)} />}
      {asking !== null && edit && who.length > 0 && (
        <Asked question={`Who is ${players[asking]!.name}?`} label="Who" no={() => setAsking(null)}>
          <Combo
            label={`Who is ${players[asking]!.name}?`}
            placeholder="Find someone"
            focus
            // (Who it can be is a person: typed for, a guest is none of them.)
            offers={(typed) => ({ offers: typed.trim() ? found(who.filter((o) => o.handle), typed) : who })}
            choose={(o) => (edit.as(asking, o), setAsking(null))}
          />
        </Asked>
      )}
    </div>
  );
}

/** What can be done with a player of a sheet being written, under their name (`at`): gone to their page, said to be someone else, taken out. Esc, or a press anywhere else, is none of them. */
function NameMenu({ name, at, page, change, remove, close }: { name: string; at: DOMRect; page?: () => void; change?: () => void; remove: () => void; close: () => void }) {
  const list = useRef<HTMLDivElement>(null);
  useDismiss(list, true, close);
  useModalFocus(list, true);
  const line = (word: string, then: () => void) => (
    <button type="button" role="menuitem" onClick={() => (close(), then())}>
      {word}
    </button>
  );
  return createPortal(
    // (In the middle under the name, and no nearer an edge of the window than lets all of it be seen.)
    <div ref={list} className="name-menu" role="menu" aria-label={name} style={{ top: `min(${at.bottom}px, 100dvh - 8.5rem)`, left: `clamp(4.5rem, ${at.left + at.width / 2}px, 100vw - 4.5rem)` }}>
      {page && line('Profile', page)}
      {change && line('Change', change)}
      {line('Remove', remove)}
    </div>,
    document.body,
  );
}

/** Who can be put in a game: you first, then those you follow and who follow you, those of your latest real games before the rest. */
function useKnown(account: Account): Known[] {
  const people = usePeople() ?? [];
  const games = useReal()?.games ?? [];
  const mutuals = people.flatMap((p) => (p.handle && p.following && p.follower ? [{ name: p.name ?? p.handle, handle: p.handle }] : []));
  return [{ name: account.name ?? account.handle, handle: account.handle }, ...latestFirst(mutuals, games)];
}

/** Another player for the sheet (`toAdd`). `focus`: the sheet is new, and this is where it starts. */
function AddPlayer({ free, add, focus }: { free: Offer[]; add: (p: Player) => void; focus: boolean }) {
  return <Combo label="Add a player" placeholder="Add a player" mark="+" focus={focus} maxLength={MAX_NAME_LENGTH} offers={(typed) => toAdd(free, typed)} choose={({ name, handle }) => add({ name, ...(handle && { handle }) })} />;
}

/** When a game was begun, as it is said: `6 Dec 2026`. */
const dated = (at: number): string => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * A sheet written on: another player over it (while there is room for one), and each score a field. A player the game
 * was not taken with (`off`) is in red. It can be said of each column who it is: a guest, or anyone who could be added,
 * or who was in the game it was made from. The column keeps its scores and the name it is written under. `finished`: it
 * is a kept game edited.
 */
function Writable({ account, sheet, write, finished }: { account: Account; sheet: RealSheet; write: (next: Written) => void; finished?: boolean }) {
  const { players, rounds } = sheet;
  const mutuals = useKnown(account);
  const kept = sheet.game ? writtenOf(sheet.game).players.filter((p): p is Player & Known => !!p.handle) : [];
  const known = offered([...mutuals, ...kept.filter((p) => !mutuals.some((k) => k.handle === p.handle)).map(({ name, handle }) => ({ name, handle }))], account.handle);
  const free = known.filter((k) => !players.some((p) => p.handle === k.handle));
  /** Who the column at `seat` can be: a guest, or the one it is now, or anyone not on the sheet. */
  const who = (seat: number): Offer[] => {
    const { name, handle } = players[seat]!;
    const them = known.find((k) => k.handle === handle);
    return [{ name, note: 'guest', now: !handle }, ...(them ? [{ ...them, now: true }] : []), ...free];
  };
  /** A player of this name who is whoever `handle` is (nobody's, a guest): one in the game already, by their place in it. */
  const player = (name: string, handle?: string): Player => {
    const seat = kept.find((p) => p.handle === handle)?.seat;
    return { name, ...(handle && { handle }), ...(handle && seat !== undefined && { seat }) };
  };
  return (
    <>
      {players.length < MAX_REAL_PLAYERS && <AddPlayer free={free} focus={!finished && !players.length} add={({ name, handle }) => write({ players: [...players, player(name, handle)], rounds: rounds.map((r) => [...r, null]) })} />}
      {players.length > 0 && (
        <Sheet
          players={players.map((p) => ({ name: p.name, handle: p.handle, you: p.handle === account.handle, off: !!p.off, guest: !p.handle }))}
          rounds={rounds}
          // (Off a kept game being edited, what is not saved yet would be lost; one being written is kept as it is.)
          leaves={!finished}
          edit={{
            // (On the line past the last round, it is the next round's first score.)
            score: (round, seat, n) => write({ players, rounds: [...rounds, ...(round === rounds.length ? [players.map((): number | null => null)] : [])].map((r, i) => (i === round ? r.map((was, s) => (s === seat ? n : was)) : r)) }),
            drop: (what) => write('player' in what ? { players: players.filter((_, s) => s !== what.player), rounds: rounds.map((r) => r.filter((_, s) => s !== what.player)) } : { players, rounds: rounds.filter((_, i) => i !== what.round) }),
            who,
            as: (seat, { handle }) => write({ players: players.map((p, s) => (s === seat ? player(p.name, handle) : p)), rounds }),
          }}
        />
      )}
    </>
  );
}

/** Who a sheet was not taken with, said: guests for now, their columns and scores as they were. */
const Off = ({ players }: { players: Player[] }) =>
  players.map((p, seat) => p.off && <p key={seat} className="error">{p.off === 'left' ? `${p.name} took themselves off.` : `Can’t find ${p.name}: a guest for now.`}</p>);

/** A sheet not kept for there being as many games as are. */
const Full = () => <p className="error">{MAX_REAL_GAMES} games is the most. Delete one first.</p>;

/**
 * A sheet changed here and elsewhere too, since the game it was made from: both of them to look at, a press from one to
 * the other, with the scores that are not the same marked, and the one looked at to keep. The game kept may have been
 * finished since, or (being written) be another; deleted, there is this one alone.
 */
function Two({ account, sheet, game, pick, back }: { account: Account; sheet: RealSheet; game: RealGame | null; pick: (mine: boolean) => void; back: () => void }) {
  const [mine, setMine] = useState(true);
  const here = { players: sheet.players, rounds: scored(sheet.rounds) };
  const there = game && writtenOf(game);
  const up = mine || !there ? here : there;
  const beside = there ? (mine ? there : here) : undefined;
  return (
    <>
      <header className="slip-head">
        <Back onClick={back} />
        <h3>{!game ? 'Deleted elsewhere' : game.yours?.draft === sheet.draft ? 'Changed elsewhere' : 'Two games'}</h3>
      </header>
      {there && (
        <span className="which" role="radiogroup" aria-label="Which one">
          {[true, false].map((here) => (
            <button key={String(here)} type="button" role="radio" aria-checked={mine === here} onClick={() => setMine(here)}>
              {here ? 'Here' : 'Elsewhere'}
            </button>
          ))}
        </span>
      )}
      <Sheet players={up.players.map((p) => ({ name: p.name, you: p.handle === account.handle }))} rounds={up.rounds} leaves={false} beside={beside} />
      <div className="real-foot">
        {/* (What is here cannot be a finished game's sheet before it could be one's own.) */}
        <button type="button" className="go" disabled={mine && !!game?.finished && !finishable(here)} onClick={() => pick(mine)}>
          Keep this one
        </button>
      </div>
    </>
  );
}

/** Whether a sheet can be a finished game: two players, and a score. */
const finishable = ({ players, rounds }: Written): boolean => players.length >= 2 && scored(rounds).length > 0;

/** A real game kept, as its sheet, and under it the way to take it off your record: the game itself if you wrote it down, else yourself from it (asked first). Yours, it is edited (`Editing`). */
export function RealKept({ account, game, back }: { account: Account; game: RealGame; back: () => void }) {
  const [asked, setAsked] = useState<'asked' | 'going' | null>(null);
  const [editing, setEditing] = useState(false);
  const [label, off] = game.yours ? (['Delete game', deleteReal] as const) : (['Take me off', leaveReal] as const);
  if (editing && game.yours) return <Editing account={account} game={game} done={() => setEditing(false)} />;
  return (
    <>
      <header className="slip-head">
        <Back onClick={back} />
        <h3>
          <time dateTime={new Date(game.at).toISOString()}>{dated(game.at)}</time>
        </h3>
      </header>
      <Sheet players={game.players} rounds={game.rounds} />
      <div className="real-foot">
        <button type="button" className="quiet" onClick={() => setAsked('asked')}>
          {label}
        </button>
        {game.yours && (
          <button type="button" className="quiet" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </div>
      {asked && <Asked label={label} danger busy={asked === 'going'} yes={() => (setAsked('going'), void off(account.id, game.id).then((gone) => (gone ? back() : setAsked(null))))} no={() => setAsked(null)} />}
    </>
  );
}

/**
 * A finished game of yours, written on again: Save keeps it so (on the record of everyone in it at once), the way back
 * leaves it as it was. Saved with a guest now someone, it is asked once whether the guest of that name in your other
 * games is them too, where there are any.
 */
function Editing({ account, game, done }: { account: Account; game: RealGame; done: () => void }) {
  const [{ state, write, save, pick }] = useState(() => saver(sheetOf(game), (sheet) => saveReal({ by: account.id, ...sheet })));
  const { sheet, standing, kept } = state.use();
  /** Who is in which other games as a guest still: asked about one at a time, the first first; `going`, they are being made theirs. */
  const [also, setAlso] = useState<(Known & { games: string[] })[]>([]);
  const [going, setGoing] = useState(false);
  const asking = also[0];
  const asked = (): void => (setGoing(false), also.length > 1 ? setAlso(also.slice(1)) : done());
  /** Once it is kept (under another id, if the one edited was deleted): those asked about are in it as someone, in a column that was a guest's, and the only one of its name: of two, nothing says which is the guest in the other games. */
  const ended = async (id: string): Promise<void> => {
    if (id !== game.id) return showPage(account.handle, 'real', id);
    const linked = sheet.players.filter((p): p is Player & Known => {
      const was = called(p.name, game.players);
      return !!p.handle && was.length === 1 && !was[0]!.handle && called(p.name, sheet.players).length === 1;
    });
    const others = (await Promise.all(linked.map(async ({ name, handle }) => ({ name, handle, games: await guestGames(account.id, name, handle) })))).filter((p) => p.games.length > 0);
    if (others.length) setAlso(others);
    else done();
  };
  useEffect(() => void (kept !== null && ended(kept)), [kept]);
  const busy = standing === 'saving' || kept !== null;
  if (typeof standing === 'object') return <Two account={account} sheet={sheet} game={standing.game} pick={pick} back={done} />;
  return (
    <>
      <header className="slip-head">
        <Back onClick={done} />
        <h3>
          <time dateTime={new Date(game.at).toISOString()}>{dated(game.at)}</time>
        </h3>
      </header>
      <Writable account={account} sheet={sheet} write={(next) => busy || write(next)} finished />
      <div className="real-foot">
        <Off players={sheet.players} />
        {standing === 'full' && <Full />}
        <button type="button" className="go" disabled={!finishable(sheet) || busy} onClick={() => void save(true)}>
          {standing === 'failed' ? 'Try again' : 'Save'}
        </button>
      </div>
      {asking && (
        <Asked
          question={`Also ${asking.name} in ${asking.games.length} other ${asking.games.length === 1 ? 'game' : 'games'}?`}
          label="Yes"
          not="No"
          busy={going}
          yes={() => (setGoing(true), void linkGuests(account.id, asking.name, asking.handle, asking.games).then((linked) => (linked ? asked() : setGoing(false))))}
          no={asked}
        />
      )}
    </>
  );
}

/** How many of your real games your page shows: the rest are all on a page of their own. */
const SHOWN = 5;

/** A real game, as a line of a list: when, who played, and what you came to; pressed, its sheet (or, unfinished, the one being written). */
function GameLine({ account, game }: { account: Account; game: RealLine }) {
  return (
    <li className={game.finished ? undefined : 'writing'}>
      <button type="button" data-tip={game.finished ? 'Score sheet' : 'Unfinished'} onClick={() => (game.finished ? showPage(account.handle, 'real', game.id) : showPage(account.handle, 'real'))}>
        <time dateTime={new Date(game.at).toISOString()}>{dated(game.at)}</time>
        <span className="who">{game.players.map((p) => p.name).join(', ') || '…'}</span>
        {game.total !== null && <b>{written(game.total)}</b>}
      </button>
    </li>
  );
}

/** The latest of your real games (your unfinished one first), and See all past them. Over them, the way to write one down. */
export function RealGames({ account, games }: { account: Account; games: RealLine[] }) {
  return (
    <div className="real-games">
      <div className="real-head">
        {games.length > 0 && <h3>Real games</h3>}
        <button type="button" className="quiet" onClick={() => showPage(account.handle, 'real')}>
          Log a real game
        </button>
      </div>
      <ul>
        {games.slice(0, SHOWN).map((g) => (
          <GameLine key={g.id} account={account} game={g} />
        ))}
      </ul>
      {games.length > SHOWN && (
        <button type="button" className="quiet all" onClick={() => showPage(account.handle, 'games')}>
          See all
        </button>
      )}
    </div>
  );
}

/** How far down all your real games were when one was gone to from there: where they are again, come back to. */
let left = 0;

/** All your real games, your unfinished one first, then the latest: as many as are listed at once, and More for as many again. */
export function RealHistory({ account, back }: { account: Account; back: () => void }) {
  const real = useReal();
  const [asking, setAsking] = useState(false);
  const known = !!real;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const pad = list.current?.closest('.pad');
    if (!known || !left || !pad) return;
    // (As far down as the pad lets it be yet: turned to this side, it grows to its size.)
    const grown = new ResizeObserver(() => {
      document.body.scrollTop = left;
      if (document.body.scrollTop < left - 1) return;
      left = 0;
      grown.disconnect();
    });
    grown.observe(pad);
    return () => grown.disconnect();
  }, [known]);
  return (
    <div className="profile real">
      <header className="slip-head">
        <Back onClick={back} />
        <h3>Real games</h3>
      </header>
      {real && (
        <div className="real-games" ref={list}>
          <ul className="all" onClick={() => (left = document.body.scrollTop)}>
            {real.games.map((g) => (
              <GameLine key={g.id} account={account} game={g} />
            ))}
          </ul>
          {!real.all && (
            <button type="button" className="quiet all" disabled={asking} onClick={() => (setAsking(true), void real.more().finally(() => setAsking(false)))}>
              More
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** The pad turned to a real game: kept, the one `game` names (nothing but the way back, for one not, or not yet, known); else the one being written. */
export function RealSide({ account, game, back }: { account: Account; game: string | null; back: () => void }) {
  return <div className="profile real">{game === null ? <Writing key={account.id} account={account} back={back} /> : <Kept account={account} id={game} back={back} />}</div>;
}

function Kept({ account, id, back }: { account: Account; id: string; back: () => void }) {
  const kept = useRealGame(id);
  return kept && kept !== 'none' ? (
    <RealKept account={account} game={kept} back={back} />
  ) : (
    <header className="slip-head">
      <Back onClick={back} />
    </header>
  );
}

/** Where the game being written stands with the server, said quietly by its name. */
const saidOf = ({ sheet, standing }: Saving): string => (standing === 'failed' || standing === 'full' ? 'Not saved' : standing === 'saving' || changed(sheet) ? 'Saving…' : 'Saved');

/** The game being written; once finished, as it was kept. */
function Writing({ account, back }: { account: Account; back: () => void }) {
  const [its] = useState(() =>
    saver(keptSheet(account.id), (sheet) => saveReal({ by: account.id, ...sheet }), { read: () => realWriting(account.id), keep: (sheet) => keepSheet(account.id, sheet) }),
  );
  useOpen(its);
  const saving = its.state.use();
  const { write, save, pick } = its;
  const { sheet, standing, kept } = saving;
  const [finishing, setFinishing] = useState(false);
  if (kept !== null) return <Kept account={account} id={kept} back={back} />;
  if (typeof standing === 'object') return <Two account={account} sheet={sheet} game={standing.game} pick={pick} back={back} />;
  const said = saidOf(saving);
  return (
    <>
      <header className="slip-head">
        <Back onClick={back} />
        <h3>Real game</h3>
        {sheet.players.length > 0 && <span className={`real-saving${said === 'Not saved' ? ' failed' : ''}`}>{said}</span>}
      </header>
      <Writable account={account} sheet={sheet} write={(next) => finishing || write(next)} />
      {sheet.players.length > 0 && (
        <div className="real-foot">
          <Off players={sheet.players} />
          {standing === 'full' && <Full />}
          <button type="button" className="go" disabled={!finishable(sheet) || finishing} onClick={() => (setFinishing(true), void save(true).finally(() => setFinishing(false)))}>
            Finish
          </button>
        </div>
      )}
    </>
  );
}
