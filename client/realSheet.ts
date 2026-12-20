// A real game's sheet, written on and kept (client/Real.tsx): the one way it is saved, as it is being written and as a
// finished game is edited. A sheet has the game it was made from, as the server last said it is kept, and every save says
// which revision that was (shared/types.ts `RealGameSent`): kept at another by then, the server's is not touched, and
// where this one has changes of its own it is asked which of the two is kept (`pick`). A save with no answer may have been
// taken: it is sent again just as it was before anything later is, which the server knows for the same.
import { uuid } from '../shared/ids';
import type { RealGame, RealGameSent, RealRounds } from '../shared/types';
import { store, type Store } from './store';

/**
 * A player of a sheet, by the name their column is written under: someone with an account, by their handle, or a guest;
 * and which column of the game it was made from theirs is (`seat`), if it is one. `off`: someone the game was not taken
 * with, and so a guest again: not to be found (their handle changed, or you do not both follow each other), or they took themselves off it.
 */
export interface Player {
  name: string;
  handle?: string;
  seat?: number;
  off?: 'lost' | 'left';
}

/** What is written on a sheet: its players, and a round once it has a score (it always has one more line, to write the next on). */
export interface Written {
  players: Player[];
  rounds: RealRounds;
}

/** A sheet: its draft, the game it was made from (null for none), and what was sent of it that the server has not answered. */
export interface RealSheet extends Written {
  draft: string;
  game: RealGame | null;
  sent: (Written & { rev: string; finished: boolean }) | null;
}

/** How a sheet stands with the server: nothing under way, being sent, not heard or not taken, not taken for as many games as one can have; or, to be asked about, changed in both places, with the game as it is kept (null: deleted). */
export type Standing = 'still' | 'saving' | 'failed' | 'full' | { game: RealGame | null };

/** What the server made of a sheet sent (client/account.ts `saveReal`): the game as it is kept; made from another revision than this one, which is kept; not with that player; no room; a plain no; or null for no answer. */
export type Said = { game: RealGame | null } | { stale: RealGame | null } | { player: number; left?: true } | 'full' | 'no' | null;

/** The rounds with a score in them: those that are kept. */
export const scored = (rounds: RealRounds): RealRounds => rounds.filter((r) => r.some((n) => n !== null));

export const writtenOf = (g: RealGame): Written => ({ players: g.players.map((p, seat) => ({ name: p.name, ...(p.handle !== null && { handle: p.handle }), seat })), rounds: g.rounds });

export const blank = (): RealSheet => ({ draft: uuid(), game: null, players: [], rounds: [], sent: null });

/** A kept game of yours, to write on. */
export const sheetOf = (g: RealGame): RealSheet => ({ draft: g.yours?.draft ?? uuid(), game: g, ...writtenOf(g), sent: null });

const same = (a: Written, b: Written): boolean => {
  const said = (w: Written): string => JSON.stringify([w.players.map((p) => [p.name, p.handle ?? null]), scored(w.rounds)]);
  return said(a) === said(b);
};

/** Whether a sheet says anything else than the game it was made from. */
export const changed = (s: RealSheet): boolean => !same(s, s.game ? writtenOf(s.game) : { players: [], rounds: [] });

/** The column of `sent` that is this one, written on since or not: -1 for none. */
const columnIn = (sent: Written, p: Player): number => sent.players.findIndex((q) => (p.seat !== undefined ? q.seat === p.seat : p.handle !== undefined && q.seat === undefined && q.handle === p.handle));

/** The sheet, once what was sent of it is kept as `game`: as it is now, made from that. */
function heard(s: RealSheet, sent: Written, game: RealGame | null): RealSheet {
  const kept = game ? writtenOf(game).players : [];
  if (same(s, sent)) return { ...s, game, sent: null, players: kept.map((p, i) => ({ ...p, ...(s.players[i]?.off && { off: s.players[i].off }) })) };
  const players = s.players.map(({ seat: _, ...p }, i) => {
    const at = columnIn(sent, s.players[i]!);
    return at >= 0 && kept[at] ? { ...p, seat: at } : p;
  });
  return { ...s, game, sent: null, players };
}

/** The sheet, its player at `at` of what was sent a guest again: their column and its scores are not to be lost with them. */
function without(s: RealSheet, sent: Written, at: number, off: Player['off']): RealSheet {
  return { ...s, sent: null, players: s.players.map((p) => (columnIn(sent, p) === at ? { name: p.name, off } : p)) };
}

/**
 * The sheet, made from `game` in place of the one it was made from. Someone whose column it had and who is not in `game`
 * is a guest: they were taken off it, or have another handle now, and the one they had may be someone else's.
 */
export function onto(s: RealSheet, game: RealGame | null): RealSheet {
  const players = s.players.map(({ seat, ...p }): Player => {
    const at = p.handle === undefined ? -1 : (game?.players.findIndex((q) => q.handle === p.handle) ?? -1);
    if (at >= 0) return { ...p, seat: at };
    return game && seat !== undefined && p.handle !== undefined ? { name: p.name, off: 'lost' } : p;
  });
  return { ...s, game, players, sent: null };
}

/** A sheet as it was kept in a browser: null for what does not read as one. (One from before a sheet had its game, with an `id`: only if the server had not heard it all.) */
export function readSheet(v: unknown): RealSheet | null {
  const s = v as (Partial<RealSheet> & { id?: unknown; saved?: unknown }) | null;
  const written = (w: { players?: { name: string }[]; rounds?: RealRounds }): boolean =>
    Array.isArray(w.players) && w.players.every((p) => typeof p?.name === 'string') && Array.isArray(w.rounds) && w.rounds.every((r) => Array.isArray(r) && r.length === w.players!.length && r.every((n) => n === null || Number.isInteger(n)));
  if (!s || !written(s)) return null;
  const { players, rounds } = s as Written;
  if (typeof s.id === 'string') return s.saved === true ? null : { draft: s.id, game: null, players, rounds, sent: null };
  if (typeof s.draft !== 'string' || (s.game && (!written(s.game) || typeof s.game.yours?.rev !== 'string')) || (s.sent && (!written(s.sent) || typeof s.sent.rev !== 'string'))) return null;
  return { draft: s.draft, game: s.game ?? null, players: players.map(({ off: _, ...p }) => p), rounds, sent: s.sent ?? null };
}

/** How long a sheet is left still before it is sent: a score's few keys, typed. */
export const SAVE_MS = 700;
/** How long after no answer it is sent again. */
export const RETRY_MS = 5000;

export interface Saving {
  sheet: RealSheet;
  standing: Standing;
  /** The finished game it is now kept as, by its id: there is nothing more to write. */
  kept: string | null;
}

export interface Saver {
  state: Store<Saving>;
  write(next: Written): void;
  /** Sends what there is to send now, finished if so asked, once the last sending is over. */
  save(finish?: boolean): Promise<void>;
  /** Changed in both places: this one is kept (`mine`), in the place of the server's, or the server's is. */
  pick(mine: boolean): void;
  /** Back in front: what the server has is taken up, over a sheet with nothing it has not heard; else that is sent. */
  refresh(): Promise<void>;
  /** The sheet being written is up, until what this returns is called: then what is left is sent once, and nothing is tried again. */
  open(): () => void;
}

/**
 * Keeps the sheet `start` by `post`. One being written (`writing`) is sent whenever it has been still for SAVE_MS, tried
 * again, kept in this browser at each change (`keep`; null for none to keep), and taken up from the server (`read`;
 * undefined for no answer); any other is sent when asked.
 */
export function saver(start: RealSheet, post: (sheet: Omit<RealGameSent, 'by'>) => Promise<Said>, writing?: { read: () => Promise<RealGame | null | undefined>; keep: (sheet: RealSheet | null) => void }): Saver {
  const state = store<Saving>({ sheet: start, standing: 'still', kept: null });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Promise<void> = Promise.resolve();
  let up = false;

  const put = (sheet: RealSheet, standing: Standing = state.get().standing): void => {
    state.set({ sheet, standing, kept: null });
    writing?.keep(sheet);
  };
  const stand = (standing: Standing): void => state.set({ ...state.get(), standing });
  const later = (ms: number): void => {
    clearTimeout(timer);
    if (writing && up) timer = setTimeout(() => void save(), ms);
  };
  /** The server's game in the place of what is here: its sheet to write on, or finished, the game itself. */
  const takeUp = (game: RealGame | null): void => {
    if (!game?.finished) return put(game ? sheetOf(game) : blank(), 'still');
    state.set({ sheet: sheetOf(game), standing: 'still', kept: game.id });
    writing?.keep(null);
  };

  const sending = async (finish: boolean): Promise<void> => {
    for (;;) {
      const { sheet, standing, kept } = state.get();
      if (kept !== null || typeof standing === 'object') return;
      const again = sheet.sent !== null;
      if (!again && !changed(sheet) && (!finish || sheet.game?.finished)) return sheet.game?.finished ? takeUp(sheet.game) : stand('still');
      const sent = sheet.sent ?? { rev: uuid(), players: sheet.players, rounds: scored(sheet.rounds), finished: finish || !!sheet.game?.finished };
      put({ ...sheet, sent }, 'saving');
      const said = await post({
        draft: sheet.draft,
        was: sheet.game?.yours?.rev ?? null,
        rev: sent.rev,
        players: sent.players.map(({ name, handle, seat }) => ({ name, ...(seat !== undefined ? { seat } : handle !== undefined && { handle }) })),
        rounds: sent.rounds,
        finished: sent.finished,
      });
      if (said === null) {
        stand('failed');
        return later(RETRY_MS);
      }
      const now = { ...state.get().sheet, sent: null }; // (it may have been written on meanwhile)
      if (said === 'no' || said === 'full') return put(now, said === 'no' ? 'failed' : 'full');
      if ('player' in said) {
        put(without(now, sent, said.player, said.left ? 'left' : 'lost'), 'still');
        if (!writing) return;
        finish = false; // (they were to be in it: Finish is asked for again, seeing they are not)
      } else if ('stale' in said) {
        if (!changed(now) || (said.stale && same(now, writtenOf(said.stale)))) return takeUp(said.stale);
        if (said.stale || !writing) return put(now, { game: said.stale });
        put(onto(now, null), 'still'); // (deleted elsewhere, and written on here: a game still)
      } else {
        put(heard(now, sent, said.game), 'still');
        if (sent.finished) finish = false;
        if (changed(state.get().sheet) && !finish && !again) return later(SAVE_MS);
      }
    }
  };
  const save = (finish = false): Promise<void> => {
    clearTimeout(timer);
    return (last = last.then(() => sending(finish)));
  };
  const refresh = async (): Promise<void> => {
    const asked = state.get();
    if (asked.kept !== null || typeof asked.standing === 'object') return;
    if (asked.sheet.sent || changed(asked.sheet)) return save();
    const game = await writing?.read();
    if (game === undefined || !up || state.get() !== asked || game?.yours?.rev === asked.sheet.game?.yours?.rev) return;
    takeUp(game);
  };
  return {
    state,
    save,
    refresh,
    write: (next) => {
      // (A round with no score left in it, at the end, is the line still to write.)
      const rounds = [...next.rounds];
      while (rounds.length && rounds.at(-1)!.every((n) => n === null)) rounds.pop();
      put({ ...state.get().sheet, players: next.players, rounds }, 'still');
      later(SAVE_MS);
    },
    pick: (mine) => {
      const { sheet, standing } = state.get();
      if (typeof standing !== 'object') return;
      if (!mine) return takeUp(standing.game);
      put(onto(sheet, standing.game), 'still');
      void save(!writing);
    },
    open: () => {
      up = true;
      void refresh();
      return () => {
        up = false;
        void save();
      };
    },
  };
}
