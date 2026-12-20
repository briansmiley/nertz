// A game played with real cards, written down for the record (server/real.ts). On your page (client/Profile.tsx), the
// latest of yours (`RealGames`), all of them a page of their own (`RealHistory`), and the way to write one down: the
// pad turned to the sheet as it is being written (`RealSide`): its players across the top, each someone you follow
// and who follows you (or you), or a guest by a name; a line a round, a score each; the totals at the foot. Who plays
// is said in one way wherever a sheet is written on (`Writable`): the next on a line over it, and one taken out, or said
// to be someone else, by pressing their name. It is kept as
// it is written, on the server (and in this browser, until the server has it), unfinished and seen by you alone until
// Finish, and from then on the record of everyone with an account in it. One kept (`RealKept`) is its sheet: whoever
// wrote it down can edit it (and say who is who in it) or delete it, and anyone else in it take themselves off.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { uuid } from '../shared/ids';
import { MAX_NAME_LENGTH } from '../shared/protocol';
import { MAX_REAL_PLAYERS, MAX_REAL_ROUNDS, MAX_REAL_SCORE, REAL_LISTED, type Account, type RealGame, type RealRounds } from '../shared/types';
import { guestGames, linkGuests, moreReal, saveReal, unreal, usePeople, useReal, useRealGame } from './account';
import { showPage } from './address';
import { Combo, type Offer } from './Combo';
import { Asked, Back } from './Menu';
import { setPrefs, usePrefs } from './prefs';
import { useDismiss, useModalFocus } from './dismiss';
import { called, comesTo, hasScore, latestFirst, named, toAdd, type Known } from './realPlayers';

/** A player of a game being written, by the name their column is written under: someone with an account, by their handle, or a guest. */
interface Player {
  name: string;
  handle?: string;
}

/** A sheet being written on: its players, and a round once it has a score (the sheet always has one more line, to write the next on). */
interface Written {
  players: Player[];
  rounds: RealRounds;
}

/** The game being written. `id` is drawn with the sheet and sent with it (`RealGameSent.draft`); `saved`, the server has it as it is. */
interface Draft extends Written {
  id: string;
  saved: boolean;
}

const draftKey = (account: string): string => `nertz.real.${account}`;

const blank = (): Draft => ({ id: uuid(), players: [], rounds: [], saved: true });

/** The game `account` was writing in this browser: a blank sheet, for nothing kept that reads as one. */
function keptDraft(account: string): Draft {
  try {
    const v = (JSON.parse(localStorage.getItem(draftKey(account)) ?? 'null') ?? {}) as Partial<Draft>;
    const players = Array.isArray(v.players) ? v.players.filter((p) => typeof p?.name === 'string' && (p.handle === undefined || typeof p.handle === 'string')) : [];
    const rounds = Array.isArray(v.rounds) ? v.rounds.filter((r) => Array.isArray(r) && r.length === players.length && r.every((n) => n === null || Number.isInteger(n))) : [];
    return typeof v.id === 'string' ? { id: v.id, players, rounds, saved: v.saved === true } : blank();
  } catch {
    return blank();
  }
}

/** A kept game's sheet, to write on. */
const writtenOf = (g: RealGame): Written => ({ players: g.players.map((p) => ({ name: p.name, ...(p.handle !== null && { handle: p.handle }) })), rounds: g.rounds });

/** How the game being written stands with the server: kept as it is, being sent, not heard (tried again), or not taken because of that player. */
type Saving = 'saved' | 'saving' | 'failed' | { player: number };

/** How long the sheet is left still before it is sent: a score's few keys, typed. */
const SAVE_MS = 700;
/** How long after no answer it is sent again. */
const RETRY_MS = 5000;

/**
 * The game being written, kept as it changes: in this browser at once, and on the server once it has been still for
 * SAVE_MS (and as the page is left or hidden), one sending at a time. Opened, the server's is taken up, unless this
 * browser has changes the server has not heard: then those are sent, in its place.
 */
function useWriting(account: string): { draft: Draft; saving: Saving; write: (next: Written) => void; finish: () => Promise<string | null> } {
  const [draft, setDraft] = useState(() => keptDraft(account));
  const [saving, setSaving] = useState<Saving>('saved');
  const now = useRef(draft);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  /** Whether the sheet is up: once it is not, nothing is tried again (what the server has not heard is sent when it is next up). */
  const open = useRef(true);
  const put = (d: Draft): void => {
    // (A round with no score left in it, at the end, is the line still to write.)
    const rounds = [...d.rounds];
    while (rounds.length && rounds.at(-1)!.every((n) => n === null)) rounds.pop();
    now.current = { ...d, rounds };
    setDraft(now.current);
    try {
      localStorage.setItem(draftKey(account), JSON.stringify(now.current));
    } catch {
      // storage unavailable: the server has what it has heard
    }
  };
  /** Sends the sheet as it is once the last sending is over, unless the server has it already (finished, whatever): its id, or null for none. */
  const send = (finished = false): Promise<string | null> => {
    clearTimeout(timer.current);
    const going = chain.current.then(async (): Promise<string | null> => {
      const d = now.current;
      if (d.saved && !finished) return null;
      setSaving('saving');
      const said = await saveReal({ by: account, draft: d.id, players: d.players, rounds: d.rounds, finished });
      if (said === null) {
        setSaving('failed');
        if (!finished && open.current) timer.current = setTimeout(() => void send(), RETRY_MS);
        return null;
      }
      if ('player' in said) return setSaving(said), null;
      if (now.current === d) put({ ...d, saved: true });
      setSaving(now.current.saved ? 'saved' : 'saving'); // (else a later change is on its way)
      return said.id;
    });
    chain.current = going;
    return going;
  };
  useEffect(() => {
    open.current = true;
    if (!now.current.saved) void send();
    // (Taken up only over a sheet unchanged since it was asked for, that the server had then.)
    const asked = now.current;
    void moreReal(0).then((games) => {
      if (!open.current || !games || now.current !== asked || !asked.saved) return;
      const there = games.find((g) => g.mine && !g.finished);
      // (None there, for one this browser had sent: it was finished, or deleted, elsewhere.)
      put(there?.draft ? { id: there.draft, ...writtenOf(there), saved: true } : now.current.players.length ? blank() : now.current);
    });
    const hidden = (): void => void (document.visibilityState === 'hidden' && send());
    document.addEventListener('visibilitychange', hidden);
    return () => {
      open.current = false;
      document.removeEventListener('visibilitychange', hidden);
      void send();
    };
  }, [account]);
  return {
    draft,
    saving,
    write: (next) => {
      put({ ...now.current, ...next, saved: false });
      setSaving('saving');
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void send(), SAVE_MS);
    },
    finish: async () => {
      const id = await send(true);
      if (id) put(blank());
      return id;
    },
  };
}

/** A score as it is written: with a true minus. */
const written = (n: number | null, places = 0): string => (n === null ? '' : `${Number(n.toFixed(places)) < 0 ? '−' : ''}${Math.abs(n).toFixed(places)}`);

/** What a score field holds, as a score: none for nothing (or nothing that is one), and no further than a score goes. */
const typed = (s: string): number | null => {
  const n = Math.trunc(Number(s));
  return s.trim() === '' || !Number.isFinite(n) ? null : Math.max(-MAX_REAL_SCORE, Math.min(MAX_REAL_SCORE, n));
};

/** What is being taken out of the sheet: a player, or a round. */
type Dropping = { player: number } | { round: number };

/**
 * The sheet: a column a player, a line a round, and under a double rule what each comes to, the best of them ringed:
 * their total, or their average (the letter in the margin says which, and pressed is the other). A name pressed is that
 * player's page; written on (`edit`), it says what can be done with them (`NameMenu`). Written on, each score is a field
 * and there is a line more than there are rounds; a player taken out goes at once unless they have a score (then asked
 * first, as a round is, taken out by its number). Guests' names are in pencil. A player the game was not taken for
 * (`off`) is in red. `leaves`: a page can be gone to from it, with nothing written lost.
 */
function Sheet({ players, rounds, leaves = true, edit }: { players: { name: string; handle?: string | null; you?: boolean; off?: boolean; guest?: boolean }[]; rounds: RealRounds; leaves?: boolean; edit?: { score: (round: number, seat: number, n: number | null) => void; drop: (what: Dropping) => void; who: (seat: number) => Offer[]; as: (seat: number, who: Offer) => void } }) {
  const [dropping, setDropping] = useState<Dropping | null>(null);
  /** The column asked after. */
  const [asking, setAsking] = useState<number | null>(null);
  /** The column whose name was pressed, and the name on the page, for what can be done with them to be under it. */
  const [pressed, setPressed] = useState<{ seat: number; at: DOMRect } | null>(null);
  const { realAverage: average } = usePrefs();
  const feet = players.map((_, seat) => comesTo(rounds, seat, average));
  const reached = feet.filter((n) => n !== null);
  /** The best of them, once they differ. */
  const best = new Set(reached).size > 1 ? Math.max(...reached) : null;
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
                <td key={seat} className={p.you ? 'yours' : undefined}>
                  {edit ? (
                    // (A number field: a phone's keys for it have the minus a score may need.)
                    <input type="number" step={1} min={-MAX_REAL_SCORE} max={MAX_REAL_SCORE} aria-label={`${p.name}, round ${i + 1}`} value={r[seat] ?? ''} onChange={(e) => edit.score(i, seat, typed(e.target.value))} />
                  ) : (
                    written(r[seat] ?? null)
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot className={average ? 'average' : undefined}>
          <tr>
            <th scope="row" className="n">
              <button type="button" aria-label={average ? 'Average' : 'Total'} data-tip={average ? 'Average' : 'Total'} onClick={() => setPrefs({ realAverage: !average })}>
                {average ? 'A' : 'T'}
              </button>
            </th>
            {feet.map((n, seat) => (
              <td key={seat} className={`${players[seat]!.you ? 'yours' : ''}${n !== null && n === best ? ' best' : ''}`}>
                <b>{rounds.length ? written(n, average ? 1 : 0) : ''}</b>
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
            offers={(typed) => who.filter((o) => !typed.trim() || (o.handle && named(o.name, typed)))}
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
  const games = useReal() ?? [];
  const mutuals = people.flatMap((p) => (p.handle && p.following && p.follower ? [{ name: p.name ?? p.handle, handle: p.handle }] : []));
  return [{ name: account.name ?? account.handle, handle: account.handle }, ...latestFirst(mutuals, games)];
}

/** Another player for the sheet (`toAdd`). `focus`: the sheet is new, and this is where it starts. */
function AddPlayer({ free, add, focus }: { free: Offer[]; add: (p: Player) => void; focus: boolean }) {
  return <Combo label="Add a player" placeholder="Add a player" mark="+" focus={focus} maxLength={MAX_NAME_LENGTH} offers={(typed) => toAdd(free, typed).offers} more={(typed) => toAdd(free, typed).more} choose={({ name, handle }) => add({ name, ...(handle && { handle }) })} />;
}

/** When a game was begun, as it is said: `6 Dec 2026`. */
const dated = (at: number): string => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * A sheet written on: another player over it (while there is room for one), and each score a field. A player the game
 * was not taken for (`off`) is in red. It can be said of each column who it is: a guest, or anyone who could be added,
 * or (on a game kept, with these in it: `kept`) who was in the game already. The column keeps its scores and the name
 * it is written under.
 */
function Writable({ account, sheet, write, off, kept }: { account: Account; sheet: Written; write: (next: Written) => void; off: number | null; kept?: Player[] }) {
  const { players, rounds } = sheet;
  const mutuals = useKnown(account);
  const known = [...mutuals, ...(kept ?? []).filter((p): p is Known => !!p.handle && !mutuals.some((k) => k.handle === p.handle))];
  /** One of them as offered: you said to be you, and one of a name another has too told apart by their handle. */
  const offered = (k: Known): Offer => (k.handle === account.handle ? { ...k, note: 'you' } : called(k.name, known).length > 1 ? { ...k, note: k.handle } : k);
  const free = known.filter((k) => !players.some((p) => p.handle === k.handle)).map(offered);
  /** Who the column at `seat` can be: a guest, or the one it is now, or anyone not on the sheet. */
  const who = (seat: number): Offer[] => {
    const { name, handle } = players[seat]!;
    const them = known.find((k) => k.handle === handle);
    return [{ name, note: 'guest', now: !handle }, ...(them ? [{ ...offered(them), now: true }] : []), ...free];
  };
  return (
    <>
      {players.length < MAX_REAL_PLAYERS && <AddPlayer free={free} focus={!kept && !players.length} add={(p) => write({ players: [...players, p], rounds: rounds.map((r) => [...r, null]) })} />}
      {players.length > 0 && (
        <Sheet
          players={players.map((p, seat) => ({ name: p.name, handle: p.handle, you: p.handle === account.handle, off: seat === off, guest: !p.handle }))}
          rounds={rounds}
          // (Off a kept game being edited, what is not saved yet would be lost; one being written is kept as it is.)
          leaves={!kept}
          edit={{
            // (On the line past the last round, it is the next round's first score.)
            score: (round, seat, n) => write({ players, rounds: [...rounds, ...(round === rounds.length ? [players.map((): number | null => null)] : [])].map((r, i) => (i === round ? r.map((was, s) => (s === seat ? n : was)) : r)) }),
            drop: (what) => write('player' in what ? { players: players.filter((_, s) => s !== what.player), rounds: rounds.map((r) => r.filter((_, s) => s !== what.player)) } : { players, rounds: rounds.filter((_, i) => i !== what.round) }),
            who,
            as: (seat, { handle }) => write({ players: players.map((p, s) => (s === seat ? { name: p.name, ...(handle && { handle }) } : p)), rounds }),
          }}
        />
      )}
    </>
  );
}

/** Why a sheet was not taken, said: a player who is not who they were written as (their handle is no longer theirs, or you do not both follow each other). Added again, they are found by the one they have now; a guest again (`Editing`), they can be left one. */
const Off = ({ players, off }: { players: Player[]; off: number | null }) => (off !== null && players[off] ? <p className="error">Can’t find {players[off].name}.{players[off].handle && ' Remove them and add them again.'}</p> : null);

/** A real game kept, as its sheet, and under it the way to take it off your record: the game itself if you wrote it down, else yourself from it (asked first). Yours, it is edited (`Editing`). */
export function RealKept({ account, game, back }: { account: Account; game: RealGame; back: () => void }) {
  const [asked, setAsked] = useState<'asked' | 'going' | null>(null);
  const [editing, setEditing] = useState(false);
  const label = game.mine ? 'Delete game' : 'Take me off';
  if (editing && game.draft) return <Editing account={account} game={game} draft={game.draft} done={() => setEditing(false)} />;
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
        {game.mine && (
          <button type="button" className="quiet" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </div>
      {asked && <Asked label={label} danger busy={asked === 'going'} yes={() => (setAsked('going'), void unreal(game.id).then((gone) => (gone ? back() : setAsked(null))))} no={() => setAsked(null)} />}
    </>
  );
}

/**
 * A finished game of yours, written on again: Save keeps it so (on the record of everyone in it at once), the way back
 * leaves it as it was. Saved with a guest now someone, it is asked once whether the guest of that name in your other
 * games is them too, where there are any.
 */
function Editing({ account, game, draft, done }: { account: Account; game: RealGame; draft: string; done: () => void }) {
  const [sheet, setSheet] = useState(() => writtenOf(game));
  const [said, setSaid] = useState<'saving' | 'failed' | { player: number } | null>(null);
  /** Who is in other games as a guest still, and in how many: asked about one at a time, the first first; `going`, they are being made theirs. */
  const [also, setAlso] = useState<(Known & { games: number })[]>([]);
  const [going, setGoing] = useState(false);
  const asking = also[0];
  const asked = (): void => (setGoing(false), also.length > 1 ? setAlso(also.slice(1)) : done());
  const scored = sheet.rounds.filter((r) => r.some((n) => n !== null));
  const save = async (): Promise<void> => {
    setSaid('saving');
    const joined = sheet.players.filter((p): p is Known => !!p.handle && !game.players.some((was) => was.handle === p.handle));
    // (A column that was a guest's, and the only one of its name: of two, nothing says which is the guest in the other games.)
    const linked = sheet.players.filter((p): p is Known => {
      const was = called(p.name, game.players);
      return !!p.handle && was.length === 1 && !was[0]!.handle && called(p.name, sheet.players).length === 1;
    });
    const answer = await saveReal({ by: account.id, draft, players: sheet.players, rounds: scored, finished: true });
    if (!answer || 'player' in answer) {
      // (Someone not in the game before is a guest again: their column and its scores are not to be lost with them.)
      if (answer) setSheet({ ...sheet, players: sheet.players.map((p, s) => (s === answer.player && joined.some((j) => j.handle === p.handle) ? { name: p.name } : p)) });
      return setSaid(answer ?? 'failed');
    }
    const others = (await Promise.all(linked.map(async (p) => ({ ...p, games: await guestGames(p.name, p.handle) })))).filter((p) => p.games > 0);
    if (others.length) setAlso(others);
    else done();
  };
  return (
    <>
      <header className="slip-head">
        <Back onClick={done} />
        <h3>
          <time dateTime={new Date(game.at).toISOString()}>{dated(game.at)}</time>
        </h3>
      </header>
      <Writable account={account} sheet={sheet} write={(next) => (said !== 'saving' && (setSaid(null), setSheet(next)))} off={said !== null && typeof said === 'object' ? said.player : null} kept={writtenOf(game).players} />
      <div className="real-foot">
        <Off players={sheet.players} off={said !== null && typeof said === 'object' ? said.player : null} />
        <button type="button" className="go" disabled={sheet.players.length < 2 || !scored.length || said === 'saving'} onClick={() => void save()}>
          {said === 'failed' ? 'Try again' : 'Save'}
        </button>
      </div>
      {asking && (
        <Asked
          question={`Also ${asking.name} in ${asking.games} other ${asking.games === 1 ? 'game' : 'games'}?`}
          label="Yes"
          not="No"
          busy={going}
          yes={() => (setGoing(true), void linkGuests(asking.name, asking.handle).then((linked) => (linked ? asked() : setGoing(false))))}
          no={asked}
        />
      )}
    </>
  );
}

/** How many of your real games your page shows: the rest are all on a page of their own. */
const SHOWN = 5;

/** A real game, as a line of a list: when, who played, and what you came to; pressed, its sheet (or, unfinished, the one being written). */
function GameLine({ account, game }: { account: Account; game: RealGame }) {
  const you = game.players.findIndex((p) => p.you);
  return (
    <li className={game.finished ? undefined : 'writing'}>
      <button type="button" data-tip={game.finished ? 'Score sheet' : 'Unfinished'} onClick={() => (game.finished ? showPage(account.handle, 'real', game.id) : showPage(account.handle, 'real'))}>
        <time dateTime={new Date(game.at).toISOString()}>{dated(game.at)}</time>
        <span className="who">{game.players.map((p) => p.name).join(', ') || '…'}</span>
        {you >= 0 && <b>{written(game.rounds.reduce((sum, r) => sum + (r[you] ?? 0), 0))}</b>}
      </button>
    </li>
  );
}

/** The latest of your real games (your unfinished one first), and See all past them. Over them, the way to write one down. */
export function RealGames({ account, games }: { account: Account; games: RealGame[] }) {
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

/** All your real games, your unfinished one first, then the latest: as many as are listed at once, and More for as many again. */
export function RealHistory({ account, back }: { account: Account; back: () => void }) {
  const first = useReal();
  const [more, setMore] = useState<RealGame[]>([]);
  /** Asking for more; or none came of the last asking, or fewer than a list's worth: there are no more. */
  const [asked, setAsked] = useState<'asking' | 'all' | null>(null);
  const games = first && [...first, ...more];
  const ask = async (): Promise<void> => {
    setAsked('asking');
    const got = await moreReal(games!.length);
    if (got) setMore([...more, ...got]);
    setAsked(got && got.length < REAL_LISTED ? 'all' : null);
  };
  return (
    <div className="profile real">
      <header className="slip-head">
        <Back onClick={back} />
        <h3>Real games</h3>
      </header>
      {games && (
        <div className="real-games">
          <ul className="all">
            {games.map((g) => (
              <GameLine key={g.id} account={account} game={g} />
            ))}
          </ul>
          {first!.length >= REAL_LISTED && asked !== 'all' && (
            <button type="button" className="quiet all" disabled={asked === 'asking'} onClick={() => void ask()}>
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
  return <div className="profile real">{game === null ? <Writing account={account} back={back} /> : <Kept account={account} id={game} back={back} />}</div>;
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

/** What the game being written stands at with the server, said quietly by its name. */
const SAVING: Record<'saved' | 'saving' | 'failed', string> = { saved: 'Saved', saving: 'Saving…', failed: 'Not saved' };

/** The game being written; once finished, as it was kept. */
function Writing({ account, back }: { account: Account; back: () => void }) {
  const { draft, saving, write, finish } = useWriting(account.id);
  const { players, rounds } = draft;
  /** Finish: being sent, or kept under this id. */
  const [finished, setFinished] = useState<'finishing' | string | null>(null);
  if (finished !== null && finished !== 'finishing') return <Kept account={account} id={finished} back={back} />;
  const off = typeof saving === 'object' ? saving.player : null;
  const scored = rounds.filter((r) => r.some((n) => n !== null));
  const done = async (): Promise<void> => {
    setFinished('finishing');
    setFinished(await finish());
  };
  return (
    <>
      <header className="slip-head">
        <Back onClick={back} />
        <h3>Real game</h3>
        {players.length > 0 && typeof saving === 'string' && <span className={`real-saving ${saving}`}>{SAVING[saving]}</span>}
      </header>
      <Writable account={account} sheet={draft} write={(next) => finished === null && write(next)} off={off} />
      {players.length > 0 && (
        <div className="real-foot">
          <Off players={players} off={off} />
          <button type="button" className="go" disabled={players.length < 2 || !scored.length || finished !== null} onClick={() => void done()}>
            Finish
          </button>
        </div>
      )}
    </>
  );
}
