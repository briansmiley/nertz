// A game played with real cards, written down for the record (server/real.ts). On your page (client/Profile.tsx), the
// list of yours (`RealGames`) and the way to write one down: the pad turned to the sheet as it is being written
// (`RealSide`): its players across the top, each someone you follow or who follows you (or you), or a guest by a name; a
// line a round, a score each; the totals at the foot. It is kept in this browser until Finish sends it whole (as often
// as it takes: the sheet's `id` makes it one game), and from then it is on the record of everyone with an account in
// it. One kept (`RealKept`) is its sheet as it was written: whoever wrote it down can delete it, and anyone else in it
// take themselves off.
import { useState } from 'react';
import { uuid } from '../shared/ids';
import { cleanName, MAX_NAME_LENGTH } from '../shared/protocol';
import { MAX_REAL_PLAYERS, MAX_REAL_ROUNDS, MAX_REAL_SCORE, type Account, type RealGame, type RealRounds } from '../shared/types';
import { logReal, unreal, usePeople, useReal } from './account';
import { showPage } from './address';
import { Asked, Back } from './Menu';

/** A player of the game being written: someone with an account, by their handle, or a guest. */
interface Player {
  name: string;
  handle?: string;
}

/**
 * The game being written. `id` is drawn with the sheet and sent with it (`RealGameSent.draft`). A round is there once
 * it has a score: the sheet always has one more line, to write the next on.
 */
interface Draft {
  id: string;
  players: Player[];
  rounds: RealRounds;
}

const draftKey = (account: string): string => `nertz.real.${account}`;

const blank = (): Draft => ({ id: uuid(), players: [], rounds: [] });

/** The game `account` was writing in this browser: a blank sheet, for nothing kept that reads as one. */
function keptDraft(account: string): Draft {
  try {
    const v = (JSON.parse(localStorage.getItem(draftKey(account)) ?? 'null') ?? {}) as Partial<Draft>;
    const players = Array.isArray(v.players) ? v.players.filter((p) => typeof p?.name === 'string' && (p.handle === undefined || typeof p.handle === 'string')) : [];
    const rounds = Array.isArray(v.rounds) ? v.rounds.filter((r) => Array.isArray(r) && r.length === players.length && r.every((n) => n === null || Number.isInteger(n))) : [];
    return { id: typeof v.id === 'string' ? v.id : uuid(), players, rounds };
  } catch {
    return blank();
  }
}

/** The game being written, kept in this browser as it changes: by whoever is signed in, so that it is there after the page is. */
function useDraft(account: string): [Draft, (next: Draft) => void] {
  const [draft, setDraft] = useState(() => keptDraft(account));
  const set = (next: Draft): void => {
    // (A round with no score left in it, at the end, is the line still to write.)
    const rounds = [...next.rounds];
    while (rounds.length && rounds.at(-1)!.every((n) => n === null)) rounds.pop();
    const kept = { ...next, rounds };
    setDraft(kept);
    try {
      localStorage.setItem(draftKey(account), JSON.stringify(kept));
    } catch {
      // storage unavailable: the game lasts as long as the page
    }
  };
  return [draft, set];
}

/** A score as it is written: with a true minus. */
const written = (n: number | null): string => (n === null ? '' : n < 0 ? `−${-n}` : String(n));

/** What a score field holds, as a score: none for nothing (or nothing that is one), and no further than a score goes. */
const typed = (s: string): number | null => {
  const n = Math.trunc(Number(s));
  return s.trim() === '' || !Number.isFinite(n) ? null : Math.max(-MAX_REAL_SCORE, Math.min(MAX_REAL_SCORE, n));
};

/** What is being taken out of the sheet, asked once more: a player, or a round. */
type Dropping = { player: number } | { round: number };

/**
 * The sheet: a column a player, a line a round, the totals under a double rule, the best of them ringed. Written
 * on (`edit`), each score is a field, there is a line more than there are rounds, and a player's name or a round's
 * number, pressed, takes it out (asked first); a player the game was not taken for (`off`) is in red.
 */
function Sheet({ players, rounds, edit }: { players: { name: string; you?: boolean; off?: boolean }[]; rounds: RealRounds; edit?: { score: (round: number, seat: number, n: number | null) => void; drop: (what: Dropping) => void } }) {
  const [dropping, setDropping] = useState<Dropping | null>(null);
  const totals = players.map((_, seat) => rounds.reduce((sum, r) => sum + (r[seat] ?? 0), 0));
  /** The best total, once the totals differ. */
  const best = new Set(totals).size > 1 ? Math.max(...totals) : null;
  const lines: RealRounds = edit && rounds.length < MAX_REAL_ROUNDS ? [...rounds, players.map(() => null)] : rounds;
  const asked = dropping && ('player' in dropping ? players[dropping.player]?.name : `round ${dropping.round + 1}`);
  return (
    <div className="real-sheet">
      {/* (Every column as wide as the next, and none narrower than a score: past the pad's width, the sheet scrolls sideways.) */}
      <table className="real-table" style={{ minWidth: `${1.7 + players.length * 3.5}rem` }}>
        <thead>
          <tr>
            <th className="n" />
            {players.map((p, seat) => (
              <th key={seat} scope="col" className={p.you ? 'yours' : undefined}>
                {edit ? (
                  <button type="button" className={`nm${p.off ? ' off' : ''}`} data-tip={`Remove ${p.name}`} onClick={() => setDropping({ player: seat })}>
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
                  <button type="button" aria-label={`Remove round ${i + 1}`} data-tip="Remove round" onClick={() => setDropping({ round: i })}>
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
        <tfoot>
          <tr>
            <th scope="row" className="n" aria-label="Total" />
            {totals.map((total, seat) => (
              <td key={seat} className={`${players[seat]!.you ? 'yours' : ''}${total === best ? ' best' : ''}`}>
                <b>{rounds.length ? written(total) : ''}</b>
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
      {dropping && edit && asked && <Asked question={`Remove ${asked}?`} label="Remove" danger yes={() => (edit.drop(dropping), setDropping(null))} no={() => setDropping(null)} />}
    </div>
  );
}

/** The most of those you know that are offered at once: typing narrows them. */
const OFFERED = 8;

/**
 * Another player for the sheet: typed, a guest by that name (Enter, or the name pressed); or one of those you know,
 * you first, pressed. Typing narrows them to the names it is in. Nobody is offered twice. They are always offered, not
 * only while the field has the focus: a tap on a phone takes the focus from the field before it lands, and a list
 * shown only with it would be gone from under the finger. A name pressed leaves the focus where it was (on the field,
 * for the next; off it, no keyboard brought up on a phone).
 */
function AddPlayer({ account, players, add }: { account: Account; players: Player[]; add: (p: Player) => void }) {
  const people = usePeople();
  const [name, setName] = useState('');
  const guest = cleanName(name);
  const known: Player[] = [{ name: account.name ?? account.handle, handle: account.handle }, ...(people ?? []).flatMap((p) => (p.handle ? [{ name: p.name ?? p.handle, handle: p.handle }] : []))]
    .filter((k) => !players.some((p) => p.handle === k.handle) && k.name.toLowerCase().includes(guest.toLowerCase()))
    .slice(0, OFFERED);
  const added = (p: Player): void => (add(p), setName(''));
  return (
    <form className="real-add" onSubmit={(e) => (e.preventDefault(), guest && added({ name: guest }))}>
      <input aria-label="Add a player" placeholder="Add a player" value={name} maxLength={MAX_NAME_LENGTH} autoComplete="off" spellCheck={false} onChange={(e) => setName(e.target.value)} />
      <ul onMouseDown={(e) => e.preventDefault()}>
        {guest && (
          <li>
            <button type="submit">
              {guest} <small>guest</small>
            </button>
          </li>
        )}
        {known.map((k) => (
          <li key={k.handle}>
            <button type="button" onClick={() => added(k)}>
              {k.name}
              {k.handle === account.handle && <small> you</small>}
            </button>
          </li>
        ))}
      </ul>
    </form>
  );
}

/** When a game was written down, as it is said: `6 Dec 2026`. */
const dated = (at: number): string => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** A real game kept, as its sheet, and under it the way to take it off your record: the game itself if you wrote it down, else yourself from it (asked first). */
export function RealKept({ game, back }: { game: RealGame; back: () => void }) {
  const [asked, setAsked] = useState<'asked' | 'going' | null>(null);
  const label = game.mine ? 'Delete game' : 'Take me off';
  return (
    <>
      <header className="slip-head">
        <Back onClick={back} />
        <h3>
          <time dateTime={new Date(game.at).toISOString()}>{dated(game.at)}</time>
        </h3>
      </header>
      <Sheet players={game.players} rounds={game.rounds} />
      <button type="button" className="quiet" onClick={() => setAsked('asked')}>
        {label}
      </button>
      {asked && <Asked label={label} danger busy={asked === 'going'} yes={() => (setAsked('going'), void unreal(game.id).then((gone) => (gone ? back() : setAsked(null))))} no={() => setAsked(null)} />}
    </>
  );
}

/** Your real games, a line each, the latest first: when, who played, and what you came to; pressed, its sheet. Over them, the way to write one down. */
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
        {games.map((g) => {
          const you = g.players.findIndex((p) => p.you);
          return (
            <li key={g.id}>
              <button type="button" data-tip="Score sheet" onClick={() => showPage(account.handle, 'real', g.id)}>
                <time dateTime={new Date(g.at).toISOString()}>{dated(g.at)}</time>
                <span className="who">{g.players.map((p) => p.name).join(', ')}</span>
                {you >= 0 && <b>{written(g.rounds.reduce((sum, r) => sum + (r[you] ?? 0), 0))}</b>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The pad turned to a real game: kept, the one `game` names (nothing but the way back, for one not, or not yet, known); else the one being written. */
export function RealSide({ account, game, back }: { account: Account; game: string | null; back: () => void }) {
  const kept = useReal()?.find((g) => g.id === game);
  return (
    <div className="profile real">
      {game === null ? (
        <Writing account={account} back={back} />
      ) : kept ? (
        <RealKept game={kept} back={back} />
      ) : (
        <header className="slip-head">
          <Back onClick={back} />
        </header>
      )}
    </div>
  );
}

/** The game being written; once finished, as it was kept. */
function Writing({ account, back }: { account: Account; back: () => void }) {
  const [draft, setDraft] = useDraft(account.id);
  const { players, rounds } = draft;
  /** Finish: being sent; not taken (`player`: because of that one, who has to be taken out for it to be); or kept, under this id. */
  const [sent, setSent] = useState<'sending' | 'failed' | { id: string } | { player: number } | null>(null);
  const kept = useReal()?.find((g) => sent !== null && typeof sent === 'object' && 'id' in sent && g.id === sent.id);
  const off = sent !== null && typeof sent === 'object' && 'player' in sent ? sent.player : null;
  /** The sheet written on: not while it is being sent (what is sent is what is kept), and what was said of the last Finish is over. */
  const write = (next: Omit<Draft, 'id'>): void => {
    if (sent === 'sending') return;
    setSent(null);
    setDraft({ id: draft.id, ...next });
  };
  if (kept) return <RealKept game={kept} back={back} />;
  /** The rounds with a score in them: those there are to send. */
  const scored = rounds.filter((r) => r.some((n) => n !== null));
  const finish = async (): Promise<void> => {
    setSent('sending');
    const said = await logReal({ draft: draft.id, players: players.map((p) => (p.handle ? { handle: p.handle } : { name: p.name })), rounds: scored });
    if (typeof said === 'string') setDraft(blank());
    setSent(typeof said === 'string' ? { id: said } : (said ?? 'failed'));
  };
  return (
    <>
      <header className="slip-head">
        <Back onClick={back} />
        <h3>Real game</h3>
      </header>
      {players.length < MAX_REAL_PLAYERS && <AddPlayer account={account} players={players} add={(p) => write({ players: [...players, p], rounds: rounds.map((r) => [...r, null]) })} />}
      {players.length > 0 && (
        <Sheet
          players={players.map((p, seat) => ({ name: p.name, you: p.handle === account.handle, off: seat === off }))}
          rounds={rounds}
          edit={{
            // (On the line past the last round, it is the next round's first score.)
            score: (round, seat, n) => write({ players, rounds: [...rounds, ...(round === rounds.length ? [players.map((): number | null => null)] : [])].map((r, i) => (i === round ? r.map((was, s) => (s === seat ? n : was)) : r)) }),
            drop: (what) => write('player' in what ? { players: players.filter((_, s) => s !== what.player), rounds: rounds.map((r) => r.filter((_, s) => s !== what.player)) } : { players, rounds: rounds.filter((_, i) => i !== what.round) }),
          }}
        />
      )}
      {players.length > 0 && (
        <div className="real-foot">
          {/* (Someone whose handle is no longer theirs, or who you no longer follow each other with: added again, they are found by the one they have now.) */}
          {off !== null && players[off] && <p className="error">Can’t find {players[off].name}. Remove them and add them again.</p>}
          <button type="button" className="go" disabled={players.length < 2 || !scored.length || sent === 'sending'} onClick={() => void finish()}>
            {sent === 'failed' ? 'Try again' : 'Finish'}
          </button>
        </div>
      )}
    </>
  );
}
