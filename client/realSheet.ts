// A real game's sheet, written on and kept (client/Real.tsx): the one way it is saved, as it is being written and as a
// finished game is edited. A sheet has the game it was made from, as the server last said it is kept, and every save says
// which revision that was (shared/types.ts `RealGameSent`). Kept at another by then, and not for an answer to this window
// that was lost, the server's is not touched, and its writer is asked which of the two is kept, whole (`pick`): nothing
// of one is ever put in the other. Deleted by then (by its writer: nothing else deletes one), it stays so. A save with no answer may have been taken: it is sent
// again just as it was before anything later is, which the server knows for the same.
//
// Its columns are told apart by their ids, and who is in them by the word the server gave for them, never by a name. The
// one being written is kept in this browser (`Keeps`, client/realKeep.ts), saved or not, so that it is there to write on
// whether or not the server answers; an edit of a finished game is its page's alone.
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

/** What is written on a sheet: its players, and its rounds as they are on the screen, one with no score in it (emptied, or not written yet) too: it stays where it is, and is only left out of what is sent (`scored`). */
export interface Written {
  players: Player[];
  rounds: RealRounds;
}

/** A sheet: its draft, the game it was made from (null for none), and what was sent of it and has not been settled: not answered, or kept otherwise since and its writer asked. `finish`: it is to be finished (or, finished, kept as it was edited) just as it is, and is not to be written on before the server has said: what it counts is what was seen. */
export interface RealSheet extends Written {
  draft: string;
  game: RealGame | null;
  sent: (Written & { rev: string; finished: boolean }) | null;
  finish: boolean;
}

/**
 * How a sheet stands with the server: with none in this browser, not yet known which game is being written (`opening`), or
 * no answer to that (`unread`); nothing under way, being sent, not heard or not taken; not taken for as many games as one can have; not
 * finished, for someone in it made a guest (`refused`); deleted; or, to be asked about, kept otherwise, as that game.
 */
export type Standing = 'opening' | 'unread' | 'still' | 'saving' | 'failed' | 'full' | 'refused' | 'deleted' | { game: RealGame };

/** What the server made of a sheet sent (client/account.ts `saveReal`): the game as it is kept; made from another revision than this one, which is kept (null: deleted); not with those people, by their columns, each a guest's by that name; no room; a plain no; or null for no answer. */
export type Said = { game: RealGame } | { stale: RealGame | null } | { off: Record<string, string> } | 'full' | 'no' | null;

/** The rounds with a score in them: those that are kept. */
export const scored = (rounds: RealRounds): RealRounds => rounds.filter((r) => r.some((n) => n !== null));

export const writtenOf = (g: RealGame): Written => ({ players: g.players.map(({ id, name, who, handle, you }) => ({ id, name, who, ...(handle !== null && { handle }), ...(you && { you }) })), rounds: g.rounds });

export const blank = (): RealSheet => ({ draft: uuid(), game: null, players: [], rounds: [], sent: null, finish: false });

/** A kept game of yours, to write on. */
export const sheetOf = (g: RealGame): RealSheet => ({ draft: g.yours?.draft ?? uuid(), game: g, ...writtenOf(g), sent: null, finish: false });

/** Whether two sheets are the same: the same columns, with the same names, people and scores. */
const same = (a: Written, b: Written): boolean => {
  const said = (w: Written): string => JSON.stringify([w.players.map((p) => [p.id, p.name, p.who]), scored(w.rounds)]);
  return said(a) === said(b);
};

/** Whether a sheet says anything else than the game it was made from. */
export const changed = (s: RealSheet): boolean => !same(s, s.game ? writtenOf(s.game) : { players: [], rounds: [] });

/** Whether there is anything of the sheet the server has not taken, or its writer not been asked about. */
export const owed = (s: RealSheet): boolean => changed(s) || s.sent !== null || s.finish;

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
  if (typeof s.id === 'string') return s.saved === true ? null : { draft: s.id, game: null, players: players.map(({ name }) => ({ id: uuid(), name, who: null })), rounds, sent: null, finish: false };
  if (!written(s) || typeof s.draft !== 'string' || (s.game && (!written(s.game as Written) || typeof s.game.yours?.rev !== 'string')) || (s.sent && (!written(s.sent) || typeof s.sent.rev !== 'string'))) return null;
  return { draft: s.draft, game: s.game ?? null, players, rounds, sent: s.sent ?? null, finish: s.finish === true };
}

/** How long a sheet is left still before it is sent: a score's few keys, typed. */
export const SAVE_MS = 700;
/** How long after no answer it is sent again. */
export const RETRY_MS = 5000;

/** Where the sheet being written is kept in this browser: `take`, what was left in it of one, not saved by a window since gone, or else as the server last had it; `keep`, what there is now, null for none. */
export interface Keeps {
  take(): Promise<RealSheet | null>;
  keep(sheet: RealSheet | null): void;
}

export interface Saving {
  sheet: RealSheet;
  standing: Standing;
  /** The finished game it is now kept as, by its id: there is nothing more to write. */
  kept: string | null;
  /** Another each time another's sheet has taken the place of what was written here: no field of the one is a field of the other, whatever its place. */
  copy: number;
}

export interface Saver {
  state: Store<Saving>;
  write(next: Written): void;
  /** Sends what there is to send now, finished if so asked. */
  save(finish?: boolean): Promise<void>;
  /** Kept otherwise than it is here: this one takes that one's place, as it was `shown`; or, for null, that one this one's. */
  pick(shown: Written | null): void;
  /** Back in front: what the server has is taken up, over a sheet with nothing it has not heard; else that is sent. */
  refresh(): Promise<void>;
  /** With none in this browser, and no answer which is being written: a new one is. */
  fresh(): void;
  /** The sheet is up, until what this returns is called: then what is left of one being written is sent once, and nothing is tried again. */
  open(): () => void;
}

/**
 * Keeps a sheet by `post`: one being written (`read`: which, undefined for no answer) whenever it has been still for
 * SAVE_MS, and in the browser (`keeps`); a finished one edited (`start`), when asked.
 */
export function saver({ post, ...its }: { post: (sheet: Omit<RealGameSent, 'by'>) => Promise<Said> } & ({ read: () => Promise<RealGame | null | undefined>; keeps: Keeps } | { start: RealSheet })): Saver {
  const writing = 'read' in its ? its : null;
  const state = store<Saving>({ sheet: 'start' in its ? its.start : blank(), standing: writing ? 'opening' : 'still', kept: null, copy: 0 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Promise<void> = Promise.resolve();
  let up = false;
  let busy = false;
  /** How often the server has been asked what it has: only the last answer is heard. */
  let asks = 0;

  const set = (next: Partial<Saving>): void => state.set({ ...state.get(), ...next });
  const put = (sheet: RealSheet, standing: Standing): void => {
    set({ sheet, standing });
    writing?.keeps.keep(standing === 'deleted' ? null : sheet);
  };
  const later = (ms: number): void => {
    clearTimeout(timer);
    if (up) timer = setTimeout(() => void save(), ms);
  };
  /** What is here is what is kept, as `game`: nothing written on it moves. It is there to write on (or to `finish` still), or finished, is that game. */
  const keptAs = (game: RealGame, finish = false): void => {
    put({ ...sheetOf(game), rounds: state.get().sheet.rounds, finish }, 'still');
    if (game.finished) set({ kept: game.id });
  };
  /** The server's game in the place of what is here, if that says anything else. */
  const takeUp = (game: RealGame | null): void => {
    if (game && same(state.get().sheet, writtenOf(game))) return keptAs(game);
    set({ copy: state.get().copy + 1 });
    put(game ? sheetOf(game) : blank(), 'still');
    if (game?.finished) set({ kept: game.id });
  };

  /** One thing sent after another until there is nothing to send, or the server or the writer has to be heard first. */
  const sending = async (): Promise<void> => {
    busy = true;
    try {
      for (;;) {
        const { sheet, standing, kept } = state.get();
        if (kept !== null || typeof standing === 'object' || standing === 'opening' || standing === 'unread' || standing === 'deleted') return;
        const done = !!sheet.game?.finished;
        if (!sheet.sent) {
          if (!sheet.finish && (done || !writing)) return;
          if (!changed(sheet) && (done || !sheet.finish)) return sheet.game && done ? keptAs(sheet.game) : put(sheet, 'still');
        }
        const sent = sheet.sent ?? { rev: uuid(), players: sheet.players, rounds: scored(sheet.rounds), finished: sheet.finish };
        put({ ...sheet, sent }, 'saving');
        const said = await post({ draft: sheet.draft, was: sheet.game?.yours?.rev ?? null, rev: sent.rev, players: sent.players.map(({ id, name, who }) => ({ id, name, who })), rounds: sent.rounds, finished: sent.finished });
        if (said === null) {
          set({ standing: 'failed' });
          return later(RETRY_MS);
        }
        const now = { ...state.get().sheet, sent: null }; // (it may have been written on meanwhile)
        /** What is kept is what was sent: anything written since is written on that. */
        const taken = (game: RealGame): void => (same(now, sent) ? keptAs(game, now.finish && !game.finished) : put({ ...now, game }, 'still'));
        if (typeof said === 'object' && 'game' in said) taken(said.game);
        else if (typeof said === 'object' && 'stale' in said) {
          const there = said.stale;
          if (!there) return put(now, 'deleted');
          if (same(now, writtenOf(there))) keptAs(there, now.finish && !there.finished);
          else if (!there.finished && same(sent, writtenOf(there))) taken(there);
          else if (!there.finished && !there.players.length) {
            // (Emptied elsewhere: nothing to choose between, and this is written on it.)
            put({ ...now, game: there }, 'still');
          } else return put({ ...now, sent, finish: false }, { game: there }); // (what was seen as Finish was pressed is not how it is: it is pressed again)
        } else {
          const asked = now.finish;
          now.finish = false;
          if (typeof said === 'string') return put(now, said === 'no' ? 'failed' : 'full');
          // (Guests, then, unless said to be someone else since: their columns and scores are not to be lost with them.)
          const players = now.players.map((p) => (said.off[p.id] !== undefined && sent.players.find((q) => q.id === p.id)?.who === p.who ? { id: p.id, name: said.off[p.id]!, who: null } : p));
          put({ ...now, players }, asked ? 'refused' : 'still');
          if (asked) return;
        }
        if (up && !state.get().sheet.finish && changed(state.get().sheet)) return later(SAVE_MS);
      }
    } finally {
      busy = false;
    }
  };
  const save = (asked = false): Promise<void> => {
    clearTimeout(timer);
    const { sheet, standing } = state.get();
    if (asked && !sheet.finish) put({ ...sheet, finish: true }, standing);
    return busy ? last : (last = sending());
  };
  const refresh = async (): Promise<void> => {
    const asked = state.get();
    const { sheet, standing, kept } = asked;
    if (kept !== null || typeof standing === 'object' || standing === 'deleted') return;
    if (standing === 'opening' || standing === 'unread') return begin();
    if (sheet.sent || (writing && owed(sheet))) return save();
    const n = ++asks;
    const game = await writing?.read();
    if (game === undefined || !up || n !== asks || state.get() !== asked || game?.yours?.rev === sheet.game?.yours?.rev) return;
    takeUp(game);
  };
  let beginning: Promise<void> | null = null;
  /** Which game is being written: what this browser has of one, there to write on while the server is asked; or else the server's. */
  const begin = (): Promise<void> =>
    (beginning ??= (async () => {
      set({ standing: 'opening' });
      const left = await writing?.keeps.take();
      const game = left ? null : await writing?.read();
      beginning = null;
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
      const { sheet, standing, kept } = state.get();
      if (sheet.finish || kept !== null || standing === 'opening' || standing === 'unread' || standing === 'deleted' || typeof standing === 'object') return;
      put({ ...sheet, players: next.players, rounds: next.rounds }, 'still');
      if (writing) later(SAVE_MS);
    },
    pick: (shown) => {
      const { sheet, standing } = state.get();
      if (typeof standing !== 'object') return;
      if (!shown) return takeUp(standing.game);
      put({ ...sheet, ...shown, game: standing.game, sent: null }, 'still');
      void save(!writing || standing.game.finished);
    },
    fresh: () => state.get().standing === 'unread' && takeUp(null),
    open: () => {
      up = true;
      void refresh();
      return () => {
        up = false;
        clearTimeout(timer);
        if (writing) void save();
      };
    },
  };
}
