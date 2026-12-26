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
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { written } from '../shared/numbers';
import { MAX_NAME_LENGTH } from '../shared/protocol';
import { MAX_REAL_GAMES, MAX_REAL_PLAYERS, MAX_REAL_ROUNDS, type Account, type RealGame, type RealLine, type RealPerson, type RealRounds } from '../shared/types';
import { uuid } from '../shared/ids';
import type { Rect } from './layout';
import { deleteReal, guestGames, leaveReal, linkGuests, saveReal, useKnown, useKnownNow, useReal, useRealGame, writer } from './account';
import { holdPage, keptAs, showPage } from './address';
import { Combo, type Offer } from './Combo';
import { Asked, Back } from './Menu';
import { setPrefs, usePrefs } from './prefs';
import { useDismiss, useModalFocus } from './dismiss';
import { aboveKeyboard, height, useAboveKeyboard } from './viewport';
import { bestOf, called, comesTo, found, hasScore, latestFirst, offered, scoreOf, toAdd } from './realPlayers';
import { owed, saver, scored, sheetOf, writtenOf, type Player, type RealSheet, type Saver, type Saving, type Standing, type Written } from './realSheet';

/** Whose page a real game is on, as far as it needs to know. */
type Writer = Pick<Account, 'id' | 'handle'>;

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

/**
 * What is asked over something, or chosen of it, or looked up to ask: all of it is of that thing just as it was (`about`).
 * With that changed, or the page closed, the question is gone (`passed`, till the next), and nothing comes of what was
 * still on its way (`then`).
 */
function useQuestion<Q>(about: string): { asked: Q | null; passed: boolean; ask: (q: Q | null) => void; then: <T>(answer: Promise<T>, does: (said: T) => void) => void } {
  const [put, setPut] = useState<{ about: string; q: Q } | null>(null);
  const now = useRef<object | null>(null);
  useEffect(() => {
    now.current = {};
    return () => void (now.current = null);
  }, [about]);
  const up = put?.about === about;
  return {
    asked: up ? put.q : null,
    passed: !!put && !up,
    ask: (q) => setPut(q === null ? null : { about, q }),
    then: (answer, does) => {
      const was = now.current;
      void answer.then((said) => was && now.current === was && does(said));
    },
  };
}
/** What a sheet says, for a question about it. */
const says = ({ players, rounds }: { players: { id: string; name: string; who?: string | null }[]; rounds: RealRounds }): string => JSON.stringify([players.map((p) => [p.id, p.name, p.who]), rounds]);

/** A score as it is written: nothing, for none. */
const score = (n: number | null, places = 0): string => (n === null ? '' : written(n, places));

/**
 * A score to write (`label`: whose, and of which round). What is in its field is either the score there is, whole and
 * selected, so that anything typed takes its place, or what is being typed (`entry`), which any press ends, as do Enter
 * and Tab, on their way to the next score. An entry is `set` as it is typed; while it does not read as a score, the one
 * from before it (`was`) stands, and is shown again at its end. Only an empty field is no score.
 * (A number field: a phone's keys for it have the minus a score may need. It says it is empty of anything it can't read, `badInput`.)
 */
function Score({ label, n, set }: { label: string; n: number | null; set: (n: number | null) => void }) {
  const [entry, setEntry] = useState<{ text: string; was: number | null } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const type = (text: string, to: number | null | undefined): void => {
    const was = entry ? entry.was : n;
    setEntry({ text, was });
    if (to === undefined) to = was;
    if (to !== n) set(to);
  };
  const end = (): void => {
    if (field.current!.validity.badInput) field.current!.value = '';
    setEntry(null);
  };
  // What comes in one piece (pasted, dropped, off a keyboard's own clipboard) is read before the browser leaves out what
  // is no figure to it, the sheet's own minus too: a score, in place of all there is, or nothing.
  useEffect(() => {
    const piece = (e: InputEvent): void => {
      if (!e.data || e.data.length < 2 || e.isComposing) return;
      e.preventDefault();
      const to = scoreOf(e.data);
      if (to !== undefined) type(String(to), to);
    };
    const on = field.current!;
    on.addEventListener('beforeinput', piece);
    return () => on.removeEventListener('beforeinput', piece);
  });
  return (
    <input
      ref={field}
      type="number"
      enterKeyHint="next"
      aria-label={label}
      value={entry?.text ?? String(n ?? '')}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => (flushSync(end), e.currentTarget.select())}
      // (Not `onChange`: from a minus alone to nothing, the field is empty both times, and React says nothing of it.)
      onInput={({ currentTarget: { value, validity } }) => type(value, validity.badInput ? undefined : scoreOf(value))}
      onKeyDown={(e) => {
        // (The arrows of a number field would change the score.)
        if (!['Enter', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        if (e.key !== 'Enter') return;
        const all = [...e.currentTarget.closest('tbody')!.querySelectorAll('input')];
        e.currentTarget.blur();
        all[all.indexOf(e.currentTarget) + 1]?.focus();
      }}
      onBlur={end}
    />
  );
}

/**
 * The `paper` as its room changes: as many columns as go in its width with none shown in part (styles/real.css `--fit`),
 * and the score being written still in sight, with the window turned, or a phone's keyboard up. The keyboard only covers
 * the page: for as long as it does, the page has as much room again at its foot (`--keyboard`), the sheet is shorter by as
 * much (styles/real.css), and all of it, its names too, is brought clear of the keyboard, from one score to the next.
 */
function useRoom(paper: RefObject<HTMLDivElement | null>): void {
  useLayoutEffect(() => {
    /** As much as the keyboard covers given back at the page's foot, and what is scrolled to kept within `left`, what it leaves: as it was, for no keyboard. */
    const clear = (left: Rect | null): void => {
      document.documentElement.style.setProperty('--keyboard', left ? `${height() - left.h}px` : '');
      document.body.style.scrollPadding = left ? `${left.y}px 0 ${height() - left.y - left.h + BAR_PX}px` : '';
    };
    const keep = (e?: Event): void => {
      const seen = window.visualViewport;
      const at = document.activeElement;
      // (Pinched in, what is seen is for whoever pinched it to move.)
      const writing = !!at?.matches('input') && !!paper.current?.contains(at) && Math.abs((seen?.scale ?? 1) - 1) < 0.01;
      const left = seen && aboveKeyboard(height(), seen);
      // (Gone from the scores to something else on the page, it does not move under the press: the keyboard goes first.)
      if (writing || !left) clear(left);
      if (writing && left) paper.current!.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      // (With no keyboard, the browser itself shows what is gone to.)
      if (writing && (left || e?.type !== 'focusin')) at.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    // (And a moment later: an iPhone may still be moving what is seen, to show the field as it was before.)
    let later: ReturnType<typeof setTimeout> | undefined;
    const soon = (e: Event): void => {
      keep(e);
      clearTimeout(later);
      later = setTimeout(keep, 350, e);
    };
    const fit = (): void => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      paper.current?.style.setProperty('--fit', String(Math.max(1, Math.floor((paper.current.clientWidth / rem - MARGIN_REM) / COLUMN_REM))));
      keep();
    };
    fit();
    const seen = new ResizeObserver(fit);
    seen.observe(paper.current!);
    window.addEventListener('resize', soon);
    window.visualViewport?.addEventListener('resize', soon);
    document.addEventListener('focusin', soon);
    return () => {
      seen.disconnect();
      clearTimeout(later);
      window.removeEventListener('resize', soon);
      window.visualViewport?.removeEventListener('resize', soon);
      document.removeEventListener('focusin', soon);
      clear(null);
    };
  }, []);
}
/** What a score is kept clear of besides the keyboard: the bar an iPhone floats over it, which may lie on what is said to be seen. */
const BAR_PX = 60;
/** The margin a round's number is in, and the narrowest a column of scores is. */
const [MARGIN_REM, COLUMN_REM] = [1.7, 3.5];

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
 * columns that are not, or not the same people's (`unlike`). `copy` (`Saving.copy`): the fields of another sheet are
 * others, so that the one being written in is never found to be another's score.
 */
function Sheet({ players, rounds, guests = true, leaves = true, beside, copy, edit }: { players: { id: string; name: string; handle?: string | null; you?: boolean; who?: string | null }[]; rounds: RealRounds; guests?: boolean; leaves?: boolean; beside?: { other: Written | null; unlike: Set<string> }; copy?: number; edit?: { score: (round: number, seat: number, n: number | null) => void; drop: (what: Dropping) => void; who: (seat: number) => Offer[]; as: (seat: number, who: Offer) => void } }) {
  /** What is up over it: whether to take something out; who a column is; or what can be done with the one whose name was pressed, under that name (`by`). */
  const { asked, ask } = useQuestion<{ drop: Dropping } | { who: number } | { pressed: number; by: Element }>(says({ players, rounds }));
  const dropping = asked && 'drop' in asked ? asked.drop : null;
  const asking = asked && 'who' in asked ? asked.who : null;
  const pressed = asked && 'pressed' in asked ? { seat: asked.pressed, by: asked.by } : null;
  const { realAverage: average } = usePrefs();
  const feet = players.map((_, seat) => comesTo(rounds, seat, average));
  const best = bestOf(rounds, players.length, average);
  const marked = (round: number, seat: number): boolean => {
    if (!beside?.other) return false;
    const there = beside.other.players.findIndex((p) => p.id === players[seat]!.id);
    return there < 0 || (beside.other.rounds[round]?.[there] ?? null) !== (rounds[round]?.[seat] ?? null);
  };
  const paper = useRef<HTMLDivElement>(null);
  useRoom(paper);
  /** The round being written on: its number is the one Tab stops at, before its first score, so that from one round's last score it goes on to the next's first. */
  const [on, setOn] = useState<number | null>(null);
  const written = (r: RealRounds[number] | undefined): boolean => !!r?.some((n) => n !== null);
  // (Its last line is the one still to write the next round on: one with no score in it already, or one more.)
  const lines: RealRounds = edit && (!rounds.length || written(rounds.at(-1))) && rounds.length < MAX_REAL_ROUNDS ? [...rounds, players.map(() => null)] : rounds;
  const what = dropping && ('player' in dropping ? players[dropping.player]?.name : `round ${dropping.round + 1}`);
  /** Who the column at `seat` can be said to be: nobody, if that is only who it is already. */
  const whoAt = (seat: number): Offer[] => {
    const who = edit?.who(seat) ?? [];
    return who.some((o) => !o.now) ? who : [];
  };
  const who = asking !== null && players[asking] ? whoAt(asking) : [];
  /** Out at once, but for one with a score, or a round: asked first. */
  const drop = (what: Dropping): void => ('player' in what && !hasScore(rounds, what.player) ? edit!.drop(what) : ask({ drop: what }));
  return (
    <div ref={paper} className={`real-sheet${beside ? ' beside' : ''}`} style={{ '--players': players.length } as CSSProperties}>
      <table className="real-table">
        <thead>
          <tr>
            <th className="n" />
            {players.map((p, seat) => (
              <th key={p.id} scope="col" className={`${p.you ? 'yours' : ''}${guests && p.who === null ? ' guest' : ''}${beside?.unlike.has(p.id) ? ' marked' : ''}`}>
                {edit || (p.handle && leaves) ? (
                  <button type="button" className="nm" data-tip={p.name} onClick={(e) => (edit ? ask({ pressed: seat, by: e.currentTarget }) : showPage(p.handle!))}>
                    {p.name}
                  </button>
                ) : (
                  <span className="nm">{p.name}</span>
                )}
                {guests && p.who === null ? <small>guest</small> : beside && <small>{p.handle ?? '?'}</small>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody key={copy}>
          {lines.map((r, i) => (
            <tr key={i} onFocus={() => setOn(i)}>
              <th scope="row" className="n">
                {edit && (i < lines.length - 1 || written(r)) ? (
                  <button type="button" tabIndex={on === i ? 0 : -1} aria-label={`Remove round ${i + 1}`} data-tip="Remove round" onClick={() => drop({ round: i })}>
                    {i + 1}
                  </button>
                ) : (
                  i + 1
                )}
              </th>
              {players.map((p, seat) => (
                <td key={p.id} className={`${p.you ? 'yours' : ''}${marked(i, seat) ? ' marked' : ''}`}>
                  {edit ? <Score label={`${p.name}, round ${i + 1}`} n={r[seat] ?? null} set={(n) => edit.score(i, seat, n)} /> : score(r[seat] ?? null)}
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
                <b>{rounds.some(written) ? score(n, average ? 1 : 0) : ''}</b>
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
      {pressed && edit && players[pressed.seat] && (
        <NameMenu
          name={players[pressed.seat]!.name}
          by={pressed.by}
          page={leaves && players[pressed.seat]!.handle ? () => showPage(players[pressed.seat]!.handle!) : undefined}
          change={whoAt(pressed.seat).length ? () => ask({ who: pressed.seat }) : undefined}
          remove={() => drop({ player: pressed.seat })}
          close={() => ask(null)}
        />
      )}
      {dropping && edit && what && <Asked question={`Remove ${what}?`} label="Remove" danger yes={() => (ask(null), edit.drop(dropping))} no={() => ask(null)} />}
      {asking !== null && edit && who.length > 0 && (
        <Asked question={`Who is ${players[asking]!.name}?`} label="Who" no={() => ask(null)}>
          <Combo
            label={`Who is ${players[asking]!.name}?`}
            placeholder="Find someone"
            focus
            // (Who it can be is a person: typed for, a guest is none of them.)
            offers={(typed) => ({ offers: typed.trim() ? found(who.filter((o) => o.who), typed) : who })}
            choose={(o) => (ask(null), edit.as(asking, o))}
          />
        </Asked>
      )}
    </div>
  );
}

/** What can be done with a player of a sheet being written, under their name (`by`), wherever a keyboard going leaves that: gone to their page, said to be someone else, taken out. Esc, or a press anywhere else, is none of them. */
function NameMenu({ name, by, page, change, remove, close }: { name: string; by: Element; page?: () => void; change?: () => void; remove: () => void; close: () => void }) {
  const list = useRef<HTMLDivElement>(null);
  useAboveKeyboard(true);
  const at = by.getBoundingClientRect();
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
function Writable({ sheet, copy, write, finished }: { sheet: RealSheet; copy: number; write: (next: Written) => void; finished?: boolean }) {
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
          copy={copy}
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
 * it now, and is kept so: whoever here can be put in it no more is a guest, and one with somebody it has not told of yet
 * (`?`) cannot be kept. The game kept may have been finished since, or (being written) be another, which goes if it is
 * not the one kept: then neither is up before one is pressed, each says what there is in it, and the button what goes.
 */
function Two({ account, sheet, game, pick, back }: { account: Writer; sheet: RealSheet; game: RealGame; pick: Saver['pick']; back: () => void }) {
  const { asked, ask } = useQuestion<'Here' | 'Elsewhere'>(says(sheet) + says(game));
  const known = useKnownNow(account.id);
  const another = game.yours?.draft !== sheet.draft;
  const side = asked ?? (another ? null : 'Here');
  const mine = side === 'Here';
  const there = writtenOf(game);
  const here: Written = {
    rounds: scored(sheet.rounds),
    players: sheet.players.map((p) => {
      const now = p.who === null ? undefined : [...(known ?? []), ...there.players].find((k) => k.who === p.who);
      // (A column kept has the name it is kept with.)
      return { id: p.id, name: there.players.find((q) => q.id === p.id)?.name ?? p.name, who: known && !now ? null : p.who, you: now?.you ?? p.you, ...(now && { handle: now.handle }) };
    }),
  };
  const up = mine ? here : there;
  const whoIn = ({ players }: Written, id: string) => players.find((p) => p.id === id)?.who;
  const unlike = new Set(another ? [] : up.players.map((p) => p.id).filter((id) => whoIn(here, id) !== whoIn(there, id)));
  return (
    <>
      <Head back={back} is={another ? 'Two games' : game.finished && !sheet.game?.finished ? 'Finished elsewhere' : 'Changed elsewhere'} />
      <div className={`which${another ? ' two' : ''}`}>
        <span role="radiogroup" aria-label="Which one">
          {(['Here', 'Elsewhere'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={side === s} onClick={() => ask(s)}>
              <span>{s}</span>
              {another && <small>{inIt(s === 'Here' ? here : there)}</small>}
            </button>
          ))}
        </span>
        {/* (What is here cannot be a finished game's sheet before it could be one's own.) */}
        {side && (
          <button type="button" className="go" disabled={mine && ((game.finished && !finishable(here)) || here.players.some((p) => p.who !== null && !p.handle))} onClick={() => pick(mine ? here : null)}>
            {another && scored((mine ? there : here).rounds).length ? `Keep ${side}, delete ${inIt(mine ? there : here)}` : `Keep ${side}`}
          </button>
        )}
      </div>
      {side && <Sheet players={up.players} rounds={up.rounds} leaves={false} beside={{ other: another ? null : mine ? there : here, unlike }} />}
    </>
  );
}

/** What there is in a game: how many rounds, and with whom besides you. */
function inIt({ players, rounds }: Written): string {
  const [n, names] = [scored(rounds).length, players.filter((p) => !p.you).map((p) => p.name)];
  const named = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return `${n || 'no'} ${n === 1 ? 'round' : 'rounds'}${named.length ? ` with ${new Intl.ListFormat('en-GB').format(named)}` : ''}`;
}

/** Whether a sheet can be a finished game: two players, and a score. */
const finishable = ({ players, rounds }: Written): boolean => players.length >= 2 && scored(rounds).length > 0;

/** A real game kept, as its sheet, and under it the way to take it off your record: the game itself if you wrote it down, else yourself from it (asked first). Yours, it is edited (`edit`). */
function RealKept({ account, game, edit, back }: { account: Writer; game: RealGame; edit: () => void; back: () => void }) {
  const { asked, passed, ask, then } = useQuestion<'asked' | 'going'>(JSON.stringify(game));
  const { id, yours } = game;
  const label = yours ? 'Delete game' : 'Take me off';
  const off = (): void => {
    ask('going');
    then(yours ? deleteReal(account.id, id, yours.rev) : leaveReal(account.id, id), (gone) => (gone ? back() : ask(null)));
  };
  return (
    <>
      <Head back={back} is={<When at={game.at} />} />
      <Sheet players={game.players} rounds={game.rounds} guests={!!yours} />
      <div className="real-foot">
        {passed && <p className="error">Changed elsewhere.</p>}
        <button type="button" className="quiet" onClick={() => ask('asked')}>
          {label}
        </button>
        {yours && (
          <button type="button" className="quiet" onClick={edit}>
            Edit
          </button>
        )}
      </div>
      {asked && <Asked label={label} danger busy={asked === 'going'} yes={off} no={() => ask(null)} />}
    </>
  );
}

/**
 * A finished game of yours, written on again, as a form: Save keeps it so (on the record of everyone in it at once), the
 * way back leaves it as it was, asked first if anything would be lost. What is written is here and nowhere else until it
 * is saved. Saved with a guest now someone, it is asked whether the guest of that name in your other games is them too,
 * where there are any.
 */
function Editing({ account, game, done }: { account: Writer; game: RealGame; done: () => void }) {
  const [its] = useState(() => saver({ post: (sheet) => saveReal(account.id, sheet), start: sheetOf(game) }));
  useOpen(its);
  const { sheet, standing, kept, copy } = its.state.use();
  const unsaved = kept === null && standing !== 'deleted' && owed(sheet);
  const [leaving, setLeaving] = useState(false);
  const leave = (): void => (unsaved ? setLeaving(true) : done());
  useEffect(() => (unsaved ? holdPage(() => setLeaving(true)) : undefined), [unsaved]);
  /** Who may be in other games as a guest still, the first asked about, in `games`; `going`, they are being made theirs. */
  const { asked: also, ask: setAlso, then } = useQuestion<{ those: Player[]; games: Record<string, string>; going?: boolean }>(String(kept));
  const asking = also?.those[0];
  /** Asks about the first of them there are such games of, as they are now: of those said to be theirs, only what was changed meanwhile is left to ask about again. */
  const ask = (those: Player[]): void =>
    those.length ? then(guestGames(account.id, those[0]!.name, those[0]!.who!), (games) => (Object.keys(games).length ? setAlso({ those, games }) : ask(those.slice(1)))) : done();
  useEffect(() => {
    // (Those in it as someone, in a column that was a guest's, and the only one of its name: of two, nothing says which is the guest in the other games.)
    if (kept !== null) ask(sheet.players.filter(({ id, name, who }) => who !== null && game.players.some((p) => p.id === id && p.who === null) && called(name, game.players).length === 1 && called(name, sheet.players).length === 1));
  }, [kept]);
  const link = ({ those, games }: NonNullable<typeof also>): void => {
    setAlso({ those, games, going: true });
    then(linkGuests(account.id, those[0]!.name, those[0]!.who!, games), (done) => (done ? ask(those) : setAlso({ those, games })));
  };
  const busy = sheet.finish || kept !== null;
  const many = also ? Object.keys(also.games).length : 0;
  const form = (
    <>
      <Head back={leave} is={<When at={game.at} />} />
      {busy ? <Sheet players={sheet.players} rounds={sheet.rounds} leaves={false} /> : <Writable sheet={sheet} copy={copy} write={its.write} finished />}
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
      {standing === 'deleted' ? <Head back={done} is="Deleted elsewhere" /> : typeof standing === 'object' ? <Two account={account} sheet={sheet} game={standing.game} pick={its.pick} back={leave} /> : form}
      {leaving && unsaved && <Asked question="Leave without saving?" label="Leave" danger yes={done} no={() => setLeaving(false)} />}
      {also && asking && (
        <Asked question={`Also ${asking.name} (${asking.handle}) in ${many} other ${many === 1 ? 'game' : 'games'}?`} label="Yes" not="No" busy={!!also.going} yes={() => link(also)} no={() => ask(also.those.slice(1))} />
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
export function RealSide({ account, game, back }: { account: Writer; game: string | null; back: () => void }) {
  return <div className="profile real">{game === null ? <Writing account={account} back={back} /> : <Kept key={game} account={account} id={game} back={back} />}</div>;
}

/** The real game of that id, or, yours, an edit of it (which stays up whatever becomes of the game). */
function Kept({ account, id, back }: { account: Writer; id: string; back: () => void }) {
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
const saidOf = ({ sheet, standing }: Saving): string =>
  standing === 'failed' || standing === 'full' || standing === 'refused' ? 'Not saved' : sheet.finish ? 'Finishing…' : sheet.game?.finished ? '' : standing === 'saving' || owed(sheet) ? 'Saving…' : 'Saved';

/** The game being written; once finished, as it was kept. */
function Writing({ account, back }: { account: Writer; back: () => void }) {
  const [its] = useState(() => writer(account.id));
  useOpen(its);
  const saving = its.state.use();
  const { sheet, standing, kept, copy } = saving;
  useEffect(() => void (kept !== null && keptAs(kept)), [kept]);
  if (kept !== null) return <Kept account={account} id={kept} back={back} />;
  if (standing === 'deleted') return <Head back={back} is="Deleted elsewhere" />;
  if (typeof standing === 'object') return <Two account={account} sheet={sheet} game={standing.game} pick={its.pick} back={back} />;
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
      {known && (sheet.finish ? <Sheet players={sheet.players} rounds={sheet.rounds} leaves={false} /> : <Writable sheet={sheet} copy={copy} write={its.write} />)}
      {known && sheet.players.length > 0 && (
        <div className="real-foot">
          <Why standing={standing} />
          <button type="button" className="go" disabled={!finishable(sheet) || (sheet.finish && standing !== 'failed')} onClick={() => void its.save(true)}>
            {sheet.finish && standing === 'failed' ? 'Try again' : 'Finish'}
          </button>
        </div>
      )}
    </>
  );
}
