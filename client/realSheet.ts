// A real game's sheet, written on and kept (client/Real.tsx): the one way it is saved, as it is being written and as a
// finished game is edited. A sheet has the game it was made from, as the server last said it is kept, and every save says
// which revision that was (shared/types.ts `RealGameSent`). Kept at another by then, and not for an answer to this window
// that was lost, the server's is not touched, and its writer is asked which of the two is kept, whole (`pick`): nothing
// of one is ever put in the other. Deleted by then, it stays so. A save with no answer may have been taken: it is sent
// again just as it was before anything later is, which the server knows for the same.
//
// Its columns are told apart by their ids, and who is in them by the word the server gave for them, never by a name. What
// the server has not taken yet of one being written is kept in this browser (`Keeps`, client/realKeep.ts); an edit of a
// finished game is its page's alone.
import { uuid } from '../shared/ids';
import type { RealGame, RealGameSent, RealRounds } from '../shared/types';
import { store, type Store } from './store';

/** A column of a sheet: its id, the name it is written under, and who it is (shared/types.ts `RealPerson.who`), null for a guest; and to show, where their page is, and whether they are you. */
export interface Player {
  id: string;
  name: string;
  who: string | null;
  handle?: string;
  you?: boolean;
}

/** What is written on a sheet: its players, and a round once it has a score (it always has one more line, to write the next on). */
export interface Written {
  players: Player[];
  rounds: RealRounds;
}

/** A sheet: its draft, the game it was made from (null for none), and what was sent of it and has not been settled: not answered, or kept otherwise since and its writer asked. */
export interface RealSheet extends Written {
  draft: string;
  game: RealGame | null;
  sent: (Written & { rev: string; finished: boolean }) | null;
}

/**
 * How a sheet stands with the server: not yet known which game is being written (`opening`), or no answer to that
 * (`unread`); nothing under way, being sent, not heard or not taken; not taken for as many games as one can have; not
 * finished, for someone in it made a guest (`refused`); deleted; or, to be asked about, kept otherwise, as that game.
 */
export type Standing = 'opening' | 'unread' | 'still' | 'saving' | 'failed' | 'full' | 'refused' | 'deleted' | { game: RealGame };

/** What the server made of a sheet sent (client/account.ts `saveReal`): the game as it is kept; made from another revision than this one, which is kept (null: deleted); not with those people, by their columns, each a guest's by that name; no room; a plain no; or null for no answer. */
export type Said = { game: RealGame | null } | { stale: RealGame | null } | { off: Record<string, string> } | 'full' | 'no' | null;

/** The rounds with a score in them: those that are kept. */
export const scored = (rounds: RealRounds): RealRounds => rounds.filter((r) => r.some((n) => n !== null));

export const writtenOf = (g: RealGame): Written => ({ players: g.players.map(({ id, name, who, handle, you }) => ({ id, name, who, ...(handle !== null && { handle }), ...(you && { you }) })), rounds: g.rounds });

export const blank = (): RealSheet => ({ draft: uuid(), game: null, players: [], rounds: [], sent: null });

/** A kept game of yours, to write on. */
export const sheetOf = (g: RealGame): RealSheet => ({ draft: g.yours?.draft ?? uuid(), game: g, ...writtenOf(g), sent: null });

/** Whether two sheets are the same: the same columns, with the same names, people and scores. */
const same = (a: Written, b: Written): boolean => {
  const said = (w: Written): string => JSON.stringify([w.players.map((p) => [p.id, p.name, p.who]), scored(w.rounds)]);
  return said(a) === said(b);
};

/** Whether a sheet says anything else than the game it was made from. */
export const changed = (s: RealSheet): boolean => !same(s, s.game ? writtenOf(s.game) : { players: [], rounds: [] });

/** Whether there is anything of the sheet the server has not taken, or its writer not been asked about. */
export const owed = (s: RealSheet): boolean => changed(s) || s.sent !== null;

/**
 * A sheet as it was kept in a browser: null for what does not read as one. One from before columns had ids (staging's
 * alone, with its draft as `id`) says who was meant only by a handle, which may be another's by now: they are guests.
 */
export function readSheet(v: unknown): RealSheet | null {
  const s = v as (Partial<RealSheet> & { id?: unknown; saved?: unknown }) | null;
  const lines = (w: { players?: { name: string }[]; rounds?: RealRounds }): boolean =>
    Array.isArray(w.players) && w.players.every((p) => typeof p?.name === 'string') && Array.isArray(w.rounds) && w.rounds.every((r) => Array.isArray(r) && r.length === w.players!.length && r.every((n) => n === null || Number.isInteger(n)));
  const written = (w: { players?: Player[]; rounds?: RealRounds }): boolean => lines(w) && w.players!.every((p) => typeof p.id === 'string' && (p.who === null || typeof p.who === 'string'));
  if (!s || !lines(s)) return null;
  const { players, rounds } = s as Written;
  if (typeof s.id === 'string') return s.saved === true ? null : { draft: s.id, game: null, players: players.map(({ name }) => ({ id: uuid(), name, who: null })), rounds, sent: null };
  if (!written(s) || typeof s.draft !== 'string' || (s.game && (!written(s.game as Written) || typeof s.game.yours?.rev !== 'string')) || (s.sent && (!written(s.sent) || typeof s.sent.rev !== 'string'))) return null;
  return { draft: s.draft, game: s.game ?? null, players, rounds, sent: s.sent ?? null };
}

/** How long a sheet is left still before it is sent: a score's few keys, typed. */
export const SAVE_MS = 700;
/** How long after no answer it is sent again. */
export const RETRY_MS = 5000;

/** Where what the server has not taken of the sheet being written is kept, for this window alone to change: `take`, what was left of one by a window since gone; `keep`, what there is now, null for nothing. */
export interface Keeps {
  take(): Promise<RealSheet | null>;
  keep(sheet: RealSheet | null): void;
}

export interface Saving {
  sheet: RealSheet;
  standing: Standing;
  /** It is to be finished (or, finished, kept as it was edited) just as it is, and is not to be written on before the server has said: what it counts is what was seen. */
  finishing: boolean;
  /** The finished game it is now kept as, by its id: there is nothing more to write. */
  kept: string | null;
}

export interface Saver {
  state: Store<Saving>;
  write(next: Written): void;
  /** Sends what there is to send now, finished if so asked. */
  save(finish?: boolean): Promise<void>;
  /** Kept otherwise than it is here: this one takes that one's place (`mine`), or that one this one's. */
  pick(mine: boolean): void;
  /** Back in front: what the server has is taken up, over a sheet with nothing it has not heard; else that is sent. */
  refresh(): Promise<void>;
  /** With no answer which game is being written: a new one is. */
  fresh(): void;
  /** Its writer is gone from this browser: nothing of it is kept or sent any more. */
  retire(): void;
  /** The sheet is up, until what this returns is called: then what is left of one being written is sent once, and nothing is tried again. */
  open(): () => void;
}

/**
 * Keeps a sheet by `post`: one being written (`read`: which, undefined for no answer) whenever it has been still for
 * SAVE_MS, and in the browser until then (`keeps`); a finished one edited (`start`), when asked.
 */
export function saver({ post, ...its }: { post: (sheet: Omit<RealGameSent, 'by'>) => Promise<Said> } & ({ read: () => Promise<RealGame | null | undefined>; keeps: Keeps } | { start: RealSheet })): Saver {
  const writing = 'read' in its ? its : null;
  const state = store<Saving>({ sheet: 'start' in its ? its.start : blank(), standing: writing ? 'opening' : 'still', finishing: false, kept: null });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Promise<void> = Promise.resolve();
  let up = false;
  let busy = false;
  /** Finish was asked for, and is still to be sent. */
  let finish = false;
  let over = false;

  const set = (next: Partial<Saving>): void => {
    const now = { ...state.get(), ...next };
    state.set({ ...now, finishing: finish || !!now.sheet.sent?.finished });
  };
  const put = (sheet: RealSheet, standing: Standing): void => {
    set({ sheet, standing });
    writing?.keeps.keep(standing !== 'deleted' && owed(sheet) ? sheet : null);
  };
  const later = (ms: number): void => {
    clearTimeout(timer);
    if (up) timer = setTimeout(() => void save(), ms);
  };
  /** The server's game in the place of what is here: its sheet to write on, or finished, the game itself. */
  const takeUp = (game: RealGame | null): void => {
    put(game ? sheetOf(game) : blank(), 'still');
    if (game?.finished) set({ kept: game.id });
  };

  /** One thing sent after another until there is nothing to send, or the server or the writer has to be heard first. */
  const sending = async (): Promise<void> => {
    busy = true;
    try {
      for (;;) {
        const { sheet, standing, kept } = state.get();
        if (over || kept !== null || typeof standing === 'object' || standing === 'opening' || standing === 'unread' || standing === 'deleted') return;
        const done = !!sheet.game?.finished;
        if (!sheet.sent) {
          if (!finish && (done || !writing)) return;
          if (!changed(sheet) && (done || !finish)) {
            finish = false;
            return done ? takeUp(sheet.game) : put(sheet, 'still');
          }
        }
        const sent = sheet.sent ?? { rev: uuid(), players: sheet.players, rounds: scored(sheet.rounds), finished: finish };
        if (sent.finished) finish = false;
        put({ ...sheet, sent }, 'saving');
        const said = await post({ draft: sheet.draft, was: sheet.game?.yours?.rev ?? null, rev: sent.rev, players: sent.players.map(({ id, name, who }) => ({ id, name, who })), rounds: sent.rounds, finished: sent.finished });
        if (over) return;
        if (said === null) {
          set({ standing: 'failed' });
          return later(RETRY_MS);
        }
        const now = { ...state.get().sheet, sent: null }; // (it may have been written on meanwhile)
        /** What is kept is what was sent: anything written since is written on that. */
        const taken = (game: RealGame | null): void => (same(now, sent) ? takeUp(game) : put({ ...now, game }, 'still'));
        if (typeof said === 'object' && 'game' in said) taken(said.game);
        else if (typeof said === 'object' && 'stale' in said) {
          const there = said.stale;
          const asked = finish || sent.finished;
          finish = false; // (what was seen as it was asked for is not how it is: it is asked for again)
          if (!there) return put(now, 'deleted');
          if (same(now, writtenOf(there))) {
            finish = asked && !there.finished;
            takeUp(there);
          } else if (!there.finished && same(sent, writtenOf(there))) {
            finish = asked;
            taken(there);
          } else return put({ ...now, sent }, { game: there });
        } else {
          const asked = finish || sent.finished;
          finish = false;
          if (typeof said === 'string') return put(now, said === 'no' ? 'failed' : 'full');
          // (Guests, then, unless said to be someone else since: their columns and scores are not to be lost with them.)
          const players = now.players.map((p) => (said.off[p.id] !== undefined && sent.players.find((q) => q.id === p.id)?.who === p.who ? { id: p.id, name: said.off[p.id]!, who: null } : p));
          put({ ...now, players }, asked ? 'refused' : 'still');
          if (asked) return;
        }
        if (up && !finish && changed(state.get().sheet)) return later(SAVE_MS);
      }
    } finally {
      busy = false;
    }
  };
  const save = (asked = false): Promise<void> => {
    clearTimeout(timer);
    if (asked && !finish) {
      finish = true;
      set({});
    }
    return busy ? last : (last = sending());
  };
  const refresh = async (): Promise<void> => {
    const asked = state.get();
    const { sheet, standing, kept } = asked;
    if (kept !== null || typeof standing === 'object' || standing === 'deleted') return;
    if (standing === 'opening' || standing === 'unread') return begin();
    if (sheet.sent || (writing && changed(sheet))) return save();
    const game = await writing?.read();
    if (over || game === undefined || !up || state.get() !== asked || game?.yours?.rev === sheet.game?.yours?.rev) return;
    takeUp(game);
  };
  let beginning: Promise<void> | null = null;
  /** Which game is being written: what was left here of one that the server has not taken, or else the server's. */
  const begin = (): Promise<void> =>
    (beginning ??= (async () => {
      set({ standing: 'opening' });
      const left = await writing?.keeps.take();
      const game = left ? null : await writing?.read();
      beginning = null;
      if (over) return set({ standing: 'unread' });
      if (left) {
        put(left, 'still');
        return refresh();
      }
      if (game === undefined) set({ standing: 'unread' });
      else takeUp(game);
    })());
  return {
    state,
    save,
    refresh,
    write: (next) => {
      const { sheet, standing, finishing, kept } = state.get();
      if (finishing || kept !== null || standing === 'opening' || standing === 'unread' || standing === 'deleted' || typeof standing === 'object') return;
      // (A round with no score left in it, at the end, is the line still to write.)
      const rounds = [...next.rounds];
      while (rounds.length && rounds.at(-1)!.every((n) => n === null)) rounds.pop();
      put({ ...sheet, players: next.players, rounds }, 'still');
      if (writing) later(SAVE_MS);
    },
    pick: (mine) => {
      const { sheet, standing } = state.get();
      if (typeof standing !== 'object') return;
      if (!mine) return takeUp(standing.game);
      put({ ...sheet, game: standing.game, sent: null }, 'still');
      void save(!writing || standing.game.finished);
    },
    fresh: () => !over && state.get().standing === 'unread' && takeUp(null),
    retire: () => {
      clearTimeout(timer);
      over = true;
      finish = false;
      writing?.keeps.keep(null);
      set({ sheet: blank(), standing: 'unread' });
    },
    open: () => {
      up = true;
      const { sheet, standing, kept } = state.get();
      // (Come back to with nothing of its own: what is kept now is asked before it is said to be.)
      void (writing && kept === null && standing !== 'deleted' && typeof standing !== 'object' && !owed(sheet) ? begin() : refresh());
      return () => {
        up = false;
        clearTimeout(timer);
        if (writing) void save();
      };
    },
  };
}
