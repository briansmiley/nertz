// A game played with real cards, written down for the record (server/real.ts). On your page (client/Profile.tsx), the
// latest of yours (`RealGames`), all of them a page of their own (`RealHistory`), and the way to write one down: the
// pad turned to the sheet as it is being written (`RealSide`): its players across the top, each someone you follow
// and who follows you (or you), or a guest by a name; a line a round, a score each; the totals at the foot. Who plays
// is said in one way wherever a sheet is written on (`Writable`): the next on a line over it, and one taken out, or said
// to be someone else, by pressing their name. It is kept (client/realSheet.ts) as it is written, on the server (and in
// this browser, until the server has it: client/realKeep.ts), unfinished and seen by you alone until Finish, and from
// then on the record of everyone with an account in it. One kept (`RealKept`) is its sheet: whoever
// wrote it down can edit it, as a form to save or leave (`Editing`), or delete it, and anyone else in it take themselves
// off. One changed here and elsewhere too is both its sheets, to keep one of (`Two`).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { written } from '../shared/numbers';
import { MAX_NAME_LENGTH } from '../shared/protocol';
import { MAX_REAL_GAMES, MAX_REAL_PLAYERS, MAX_REAL_ROUNDS, MAX_REAL_SCORE, type Account, type RealGame, type RealLine, type RealPerson, type RealRounds } from '../shared/types';
import { uuid } from '../shared/ids';
import { deleteReal, guestGames, leaveReal, linkGuests, realWriting, saveReal, useKnown, useReal, useRealGame } from './account';
import { holdPage, showPage } from './address';
import { Combo, type Offer } from './Combo';
import { Asked, Back } from './Menu';
import { setPrefs, usePrefs } from './prefs';
import { useDismiss, useModalFocus } from './dismiss';
import { askFirst, writingSaver } from './realKeep';
import { bestOf, called, comesTo, found, hasScore, latestFirst, offered, toAdd } from './realPlayers';
import { changed, owed, saver, scored, sheetOf, writtenOf, type Player, type RealSheet, type Saver, type Saving, type Standing, type Written } from './realSheet';

/** The sheet is up: one being written is sent as the page is left or hidden, and looked at afresh as it is back in front. */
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
 * first, as a round is, taken out by its number). `guests`: it is its writer's, who is told which of them are guests.
 * `leaves`: a page can be gone to from it, with nothing written lost. `beside`: another sheet of the game, to look at this
 * one by: who each player is is said under their name, and the scores that are not the same on it are marked, as are the
 * columns that are not, or not the same people's (`unlike`).
 */
function Sheet({ players, rounds, guests = true, leaves = true, beside, edit }: { players: { id: string; name: string; handle?: string | null; you?: boolean; who?: string | null }[]; rounds: RealRounds; guests?: boolean; leaves?: boolean; beside?: { other: Written | null; unlike: Set<string> }; edit?: { score: (round: number, seat: number, n: number | null) => void; drop: (what: Dropping) => void; who: (seat: number) => Offer[]; as: (seat: number, who: Offer) => void } }) {
  const [dropping, setDropping] = useState<Dropping | null>(null);
  /** The column asked after. */
  const [asking, setAsking] = useState<number | null>(null);
  /** The column whose name was pressed, and the name on the page, for what can be done with them to be under it. */
  const [pressed, setPressed] = useState<{ seat: number; at: DOMRect } | null>(null);
  const { realAverage: average } = usePrefs();
  const feet = players.map((_, seat) => comesTo(rounds, seat, average));
  const best = bestOf(rounds, players.length, average);
  const marked = (round: number, seat: number): boolean => {
    if (!beside?.other) return false;
    const there = beside.other.players.findIndex((p) => p.id === players[seat]!.id);
    return there < 0 || (beside.other.rounds[round]?.[there] ?? null) !== (rounds[round]?.[seat] ?? null);
  };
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
    <div className={`real-sheet${beside ? ' beside' : ''}`}>
      {/* (Every column as wide as the next, and none narrower than a score: past the pad's width, the sheet scrolls sideways.) */}
      <table className="real-table" style={{ minWidth: `${1.7 + players.length * 3.5}rem` }}>
        <thead>
          <tr>
            <th className="n" />
            {players.map((p, seat) => (
              <th key={p.id} scope="col" className={`${p.you ? 'yours' : ''}${guests && p.who === null ? ' guest' : ''}${beside?.unlike.has(p.id) ? ' marked' : ''}`}>
                {edit || (p.handle && leaves) ? (
                  <button type="button" className="nm" data-tip={p.name} onClick={(e) => (edit ? setPressed({ seat, at: e.currentTarget.getBoundingClientRect() }) : showPage(p.handle!))}>
                    {p.name}
                  </button>
                ) : (
                  <span className="nm">{p.name}</span>
                )}
                {guests && p.who === null ? <small>guest</small> : beside && <small>{p.handle}</small>}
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
            offers={(typed) => ({ offers: typed.trim() ? found(who.filter((o) => o.who), typed) : who })}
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

/** Another player for the sheet (`toAdd`). `focus`: the sheet is new, and this is where it starts. */
function AddPlayer({ free, add, focus }: { free: Offer[]; add: (o: Offer) => void; focus: boolean }) {
  return <Combo label="Add a player" placeholder="Add a player" mark="+" focus={focus} maxLength={MAX_NAME_LENGTH} offers={(typed) => toAdd(free, typed)} choose={add} />;
}

/** When a game was begun: `6 Dec 2026`. */
const When = ({ at }: { at: number }) => <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</time>;

/** The top of a page: the way back, what it is, and whatever else is said there. */
const Head = ({ back, is, children }: { back: () => void; is?: ReactNode; children?: ReactNode }) => (
  <header className="slip-head">
    <Back onClick={back} />
    {is && <h3>{is}</h3>}
    {children}
  </header>
);

/**
 * A sheet written on: another player over it (while there is room for one), and each score a field. It can be said of each
 * column who it is: a guest, or anyone who could be added (those of your latest games first), or who was in the game it
 * was made from. The column keeps its scores and the name it is written under. `finished`: it is a kept game edited.
 */
function Writable({ sheet, write, finished }: { sheet: RealSheet; write: (next: Written) => void; finished?: boolean }) {
  const { players, rounds, game } = sheet;
  const mutuals = latestFirst(useKnown(), useReal()?.games ?? []);
  const kept = (game?.players ?? []).flatMap(({ who, name, handle, you }): RealPerson[] => (who !== null && handle !== null && !mutuals.some((k) => k.who === who) ? [{ who, name, handle, you }] : []));
  const known = offered([...mutuals, ...kept]);
  const free = known.filter((k) => !players.some((p) => p.who === k.who));
  /** Who the column at `seat` can be: a guest, or the one it is now, or anyone not on the sheet. */
  const who = (seat: number): Offer[] => {
    const { name, who: is } = players[seat]!;
    const them = known.find((k) => k.who === is);
    return [{ name, note: 'guest', now: is === null }, ...(them ? [{ ...them, now: true }] : []), ...free];
  };
  /** The column `id` of this name, as whoever was chosen (nobody's, a guest's). */
  const column = (id: string, name: string, { who, handle }: Offer): Player => ({ id, name, who: who ?? null, ...(who && { handle, you: [...mutuals, ...kept].some((p) => p.you && p.who === who) }) });
  return (
    <>
      {players.length < MAX_REAL_PLAYERS && <AddPlayer free={free} focus={!finished && !players.length} add={(o) => write({ players: [...players, column(uuid(), o.name, o)], rounds: rounds.map((r) => [...r, null]) })} />}
      {players.length > 0 && (
        <Sheet
          players={players}
          rounds={rounds}
          // (Off a kept game being edited, what is not saved yet would be left behind; one being written is kept as it is.)
          leaves={!finished}
          edit={{
            // (On the line past the last round, it is the next round's first score.)
            score: (round, seat, n) => write({ players, rounds: [...rounds, ...(round === rounds.length ? [players.map((): number | null => null)] : [])].map((r, i) => (i === round ? r.map((was, s) => (s === seat ? n : was)) : r)) }),
            drop: (what) => write('player' in what ? { players: players.filter((_, s) => s !== what.player), rounds: rounds.map((r) => r.filter((_, s) => s !== what.player)) } : { players, rounds: rounds.filter((_, i) => i !== what.round) }),
            who,
            as: (seat, o) => write({ players: players.map((p, s) => (s === seat ? column(p.id, p.name, o) : p)), rounds }),
          }}
        />
      )}
    </>
  );
}

/** Why a sheet is not kept, or not finished, where there is something to be done about it. */
const Why = ({ standing }: { standing: Standing }) =>
  standing === 'full' ? <p className="error">{MAX_REAL_GAMES} games is the most. Delete one first.</p> : standing === 'refused' ? <p className="error">Someone couldn’t be added: a guest now.</p> : null;

/**
 * A sheet changed here and elsewhere too, since the game it was made from: both of them to look at, a press from one to
 * the other, with what is not the same marked, and the one looked at to keep, whole. Who is in each is as the server says
 * it now: whoever here can be put in it no more is a guest. The game kept may have been finished since, or (being
 * written) be another, which goes if it is not the one kept.
 */
function Two({ sheet, game, pick, back }: { sheet: RealSheet; game: RealGame; pick: (mine: boolean) => void; back: () => void }) {
  const [mine, setMine] = useState(true);
  const known = useKnown();
  const another = game.yours?.draft !== sheet.draft;
  const there = writtenOf(game);
  const here: Written = {
    rounds: scored(sheet.rounds),
    players: sheet.players.map((p) => {
      const now = [...known, ...there.players].find((k) => k.who === p.who);
      // (Not known: nobody is yet. And a column kept has the name it is kept with.)
      return { ...p, name: there.players.find((q) => q.id === p.id)?.name ?? p.name, who: known.length && !now ? null : p.who, handle: now?.handle };
    }),
  };
  const up = mine ? here : there;
  const whoIn = ({ players }: Written, id: string) => players.find((p) => p.id === id)?.who;
  const unlike = new Set(another ? [] : up.players.map((p) => p.id).filter((id) => whoIn(here, id) !== whoIn(there, id)));
  const [one, other] = mine ? ['Here', 'Elsewhere'] : ['Elsewhere', 'Here'];
  return (
    <>
      <Head back={back} is={another ? 'Two games' : game.finished && !sheet.game?.finished ? 'Finished elsewhere' : 'Changed elsewhere'} />
      <div className="which">
        <span role="radiogroup" aria-label="Which one">
          {[true, false].map((here) => (
            <button key={String(here)} type="button" role="radio" aria-checked={mine === here} onClick={() => setMine(here)}>
              {here ? 'Here' : 'Elsewhere'}
            </button>
          ))}
        </span>
        {/* (What is here cannot be a finished game's sheet before it could be one's own.) */}
        <button type="button" className="go" disabled={mine && game.finished && !finishable(here)} onClick={() => pick(mine)}>
          {another ? `Keep ${one}, delete ${other}` : `Keep ${one}`}
        </button>
      </div>
      <Sheet players={up.players} rounds={up.rounds} leaves={false} beside={{ other: another ? null : mine ? there : here, unlike }} />
    </>
  );
}

/** Whether a sheet can be a finished game: two players, and a score. */
const finishable = ({ players, rounds }: Written): boolean => players.length >= 2 && scored(rounds).length > 0;

/** A real game kept, as its sheet, and under it the way to take it off your record: the game itself if you wrote it down, else yourself from it (asked first). Yours, it is edited (`edit`). */
function RealKept({ account, game, edit, back }: { account: Account; game: RealGame; edit: () => void; back: () => void }) {
  /** Asked about, at the revision it was then on the page, which is all that goes; `going`, it is being done. */
  const [asked, setAsked] = useState<{ rev: string; going?: boolean } | null>(null);
  /** It was not as it was seen, and so was not deleted. */
  const [other, setOther] = useState(false);
  const { id, yours } = game;
  const label = yours ? 'Delete game' : 'Take me off';
  const off = async (rev: string): Promise<void> => {
    setAsked({ rev, going: true });
    const said = await (yours ? deleteReal(account.id, id, rev) : leaveReal(account.id, id));
    if (said === 'gone') return back();
    setAsked(null);
    setOther(said === 'changed');
  };
  return (
    <>
      <Head back={back} is={<When at={game.at} />} />
      <Sheet players={game.players} rounds={game.rounds} guests={!!yours} />
      <div className="real-foot">
        {other && <p className="error">Changed elsewhere.</p>}
        <button type="button" className="quiet" onClick={() => setAsked({ rev: yours?.rev ?? '' })}>
          {label}
        </button>
        {yours && (
          <button type="button" className="quiet" onClick={edit}>
            Edit
          </button>
        )}
      </div>
      {asked && <Asked label={label} danger busy={!!asked.going} yes={() => void off(asked.rev)} no={() => setAsked(null)} />}
    </>
  );
}

/**
 * A finished game of yours, written on again, as a form: Save keeps it so (on the record of everyone in it at once), the
 * way back leaves it as it was, asked first if anything would be lost. What is written is here and nowhere else until it
 * is saved. Saved with a guest now someone, it is asked whether the guest of that name in your other games is them too,
 * where there are any.
 */
function Editing({ account, game, done }: { account: Account; game: RealGame; done: () => void }) {
  const [its] = useState(() => saver({ post: (sheet) => saveReal({ by: account.id, ...sheet }), start: sheetOf(game) }));
  useOpen(its);
  const { sheet, standing, finishing, kept } = its.state.use();
  const unsaved = kept === null && standing !== 'deleted' && owed(sheet);
  const [leaving, setLeaving] = useState(false);
  const leave = (): void => (unsaved ? setLeaving(true) : done());
  useEffect(() => {
    if (!unsaved) return;
    addEventListener('beforeunload', askFirst);
    const free = holdPage(() => setLeaving(true));
    return () => (removeEventListener('beforeunload', askFirst), free());
  }, [unsaved]);
  /** Who may be in other games as a guest still, the first asked about, in `games`; `going`, they are being made theirs. */
  const [also, setAlso] = useState<{ those: Player[]; games: Record<string, string>; going?: boolean } | null>(null);
  const asking = also?.those[0];
  /** Asks about the first of them there are such games of, as they are now: of those said to be theirs, only what was changed meanwhile is left to ask about again. */
  const ask = async (those: Player[]): Promise<void> => {
    if (!those.length) return done();
    const games = await guestGames(account.id, those[0]!.name, those[0]!.who!);
    return Object.keys(games).length ? setAlso({ those, games }) : ask(those.slice(1));
  };
  useEffect(() => {
    // (Those in it as someone, in a column that was a guest's, and the only one of its name: of two, nothing says which is the guest in the other games.)
    if (kept !== null) void ask(sheet.players.filter(({ id, name, who }) => who !== null && game.players.some((p) => p.id === id && p.who === null) && called(name, game.players).length === 1 && called(name, sheet.players).length === 1));
  }, [kept]);
  const link = async ({ those, games }: NonNullable<typeof also>): Promise<void> => {
    setAlso({ those, games, going: true });
    if (await linkGuests(account.id, those[0]!.name, those[0]!.who!, games)) await ask(those);
    else setAlso({ those, games });
  };
  const busy = finishing || kept !== null;
  const many = also ? Object.keys(also.games).length : 0;
  const form = (
    <>
      <Head back={leave} is={<When at={game.at} />} />
      {busy ? <Sheet players={sheet.players} rounds={sheet.rounds} leaves={false} /> : <Writable sheet={sheet} write={its.write} finished />}
      <div className="real-foot">
        <Why standing={standing} />
        <button type="button" className="go" disabled={!finishable(sheet) || (busy && standing !== 'failed')} onClick={() => void its.save(true)}>
          {standing === 'failed' ? 'Try again' : 'Save'}
        </button>
      </div>
    </>
  );
  return (
    <>
      {standing === 'deleted' ? <Head back={done} is="Deleted elsewhere" /> : typeof standing === 'object' ? <Two sheet={sheet} game={standing.game} pick={its.pick} back={leave} /> : form}
      {leaving && unsaved && <Asked question="Leave without saving?" label="Leave" danger yes={done} no={() => setLeaving(false)} />}
      {also && asking && (
        <Asked question={`Also ${asking.name} (${asking.handle}) in ${many} other ${many === 1 ? 'game' : 'games'}?`} label="Yes" not="No" busy={!!also.going} yes={() => void link(also)} no={() => void ask(also.those.slice(1))} />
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
        <When at={game.at} />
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
      <Head back={back} is="Real games" />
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
  return <div className="profile real">{game === null ? <Writing key={account.id} account={account} back={back} /> : <Kept key={`${account.id} ${game}`} account={account} id={game} back={back} />}</div>;
}

/** The real game of that id, or, yours, an edit of it (which stays up whatever becomes of the game). */
function Kept({ account, id, back }: { account: Account; id: string; back: () => void }) {
  const kept = useRealGame(id);
  const [editing, setEditing] = useState<RealGame | null>(null);
  if (editing) return <Editing account={account} game={editing} done={() => setEditing(null)} />;
  return kept && kept !== 'none' ? (
    <RealKept account={account} game={kept} edit={() => setEditing(kept)} back={back} />
  ) : (
    <Head back={back} />
  );
}

/** Where the game being written stands with the server, said quietly by its name: nothing, for one kept elsewhere as finished, which waits for Finish. */
const saidOf = ({ sheet, standing, finishing }: Saving): string =>
  standing === 'failed' || standing === 'full' || standing === 'refused' ? 'Not saved' : finishing ? 'Finishing…' : sheet.game?.finished ? '' : standing === 'saving' || changed(sheet) ? 'Saving…' : 'Saved';

/** The game being written; once finished, as it was kept. */
function Writing({ account, back }: { account: Account; back: () => void }) {
  const [its] = useState(() => writingSaver(account.id, { post: (sheet) => saveReal({ by: account.id, ...sheet }), read: () => realWriting(account.id) }));
  useOpen(its);
  const saving = its.state.use();
  const { sheet, standing, finishing, kept } = saving;
  if (kept !== null) return <Kept account={account} id={kept} back={back} />;
  if (standing === 'deleted') return <Head back={back} is="Deleted elsewhere" />;
  if (typeof standing === 'object') return <Two sheet={sheet} game={standing.game} pick={its.pick} back={back} />;
  const said = saidOf(saving);
  const known = standing !== 'opening' && standing !== 'unread';
  return (
    <>
      <Head back={back} is="Real game">
        {known && sheet.players.length > 0 && <span className={`real-saving${said === 'Not saved' ? ' failed' : ''}`}>{said}</span>}
      </Head>
      {standing === 'unread' && (
        <div className="real-foot">
          <p className="error">Couldn’t load your game.</p>
          <button type="button" className="quiet" onClick={its.fresh}>
            New game
          </button>
          <button type="button" className="go" onClick={() => void its.refresh()}>
            Try again
          </button>
        </div>
      )}
      {known && (finishing ? <Sheet players={sheet.players} rounds={sheet.rounds} leaves={false} /> : <Writable sheet={sheet} write={its.write} />)}
      {known && sheet.players.length > 0 && (
        <div className="real-foot">
          <Why standing={standing} />
          <button type="button" className="go" disabled={!finishable(sheet) || (finishing && standing !== 'failed')} onClick={() => void its.save(true)}>
            {finishing && standing === 'failed' ? 'Try again' : 'Finish'}
          </button>
        </div>
      )}
    </>
  );
}
