// A real game's sheet, written on and kept (client/Real.tsx): the one way it is saved, as it is being written and as a
// finished game is edited. A sheet has the game it was made from, as the server last said it is kept, and every save says
// which revision that was (shared/types.ts `RealGameSent`): kept at another by then, the server's is not touched, and
// where this one has changes of its own it is asked which of the two is kept (`pick`). A save with no answer may have been
// taken: it is sent again just as it was before anything later is, which the server knows for the same.
//
// Its columns are told apart by their ids, and who is in them by the word the server gave for them, never by a name. What
// the server has not taken yet is kept in this browser (`Keeps`, client/realKeep.ts) until it has, or the writer lets it go.
import { uuid } from '../shared/ids';
import type { RealGame, RealGameSent, RealOff, RealRounds } from '../shared/types';
import { store, type Store } from './store';

/**
 * A column of a sheet: its id, the name it is written under, and who it is (shared/types.ts `RealPerson.who`), null for a
 * guest; and to show, where their page is, and whether they are you. `off`: a guest for being someone the game was not
 * taken with, and why, until the writer says who it is or lets it be.
 */
export interface Player {
  id: string;
  name: string;
  who: string | null;
  handle?: string;
  you?: boolean;
  off?: RealOff;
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

/**
 * How a sheet stands with the server: not yet known which game is being written (`opening`), or no answer to that
 * (`unread`); nothing under way, being sent, not heard or not taken, not taken for as many games as one can have; or, to
 * be asked about, changed in both places, with the game as it is kept (null: deleted).
 */
export type Standing = 'opening' | 'unread' | 'still' | 'saving' | 'failed' | 'full' | { game: RealGame | null };

/** What the server made of a sheet sent (client/account.ts `saveReal`): the game as it is kept; made from another revision than this one, which is kept; not with those people, by their columns; no room; a plain no; or null for no answer. */
export type Said = { game: RealGame | null } | { stale: RealGame | null } | { off: Record<string, RealOff> } | 'full' | 'no' | null;

/** What a name nobody has any more is written as. */
const NOBODY = '—';

/** The rounds with a score in them: those that are kept. */
export const scored = (rounds: RealRounds): RealRounds => rounds.filter((r) => r.some((n) => n !== null));

export const writtenOf = (g: RealGame): Written => ({ players: g.players.map(({ id, name, who, handle, you }) => ({ id, name, who, ...(handle !== null && { handle }), ...(you && { you }) })), rounds: g.rounds });

export const blank = (): RealSheet => ({ draft: uuid(), game: null, players: [], rounds: [], sent: null });

/** A kept game of yours, to write on. */
export const sheetOf = (g: RealGame): RealSheet => ({ draft: g.yours?.draft ?? uuid(), game: g, ...writtenOf(g), sent: null });

/** Whether two sheets say the same: the same names, people and scores, whichever columns were drawn for them. */
const same = (a: Written, b: Written): boolean => {
  const said = (w: Written): string => JSON.stringify([w.players.map((p) => [p.name, p.who]), scored(w.rounds)]);
  return said(a) === said(b);
};

/** Whether a sheet says anything else than the game it was made from. */
export const changed = (s: RealSheet): boolean => !same(s, s.game ? writtenOf(s.game) : { players: [], rounds: [] });

/** Whether there is anything of the sheet the server has not taken, or its writer not been heard on. */
export const owed = (s: RealSheet): boolean => changed(s) || s.sent !== null || s.players.some((p) => p.off);

/** `players`, with whoever was found to be off it said so still, where their column is a guest's. */
const stillOff = (players: Player[], before: Player[]): Player[] =>
  players.map((p) => {
    const off = before.find((q) => q.id === p.id)?.off;
    return off && p.who === null ? { ...p, off } : p;
  });

/**
 * The sheet, made from `game` in place of `was`, the players of the one it was made from: a column of both is whoever
 * `game` has in it (someone may have taken themselves off it, or been found a guest), unless it was said here to be
 * someone else. Nobody is in it twice: they are where they were said to be here.
 */
export function onto(s: RealSheet, game: RealGame | null, was: Pick<Player, 'id' | 'who'>[] = s.game?.players ?? []): RealSheet {
  const theirs = game ? writtenOf(game).players : [];
  const taken = new Set<string>();
  const players = s.players.map((p): Player => {
    const [kept, before] = [theirs.find((q) => q.id === p.id), was.find((q) => q.id === p.id)];
    if (!kept) return p;
    if (before && before.who !== p.who) return { ...p, name: kept.name };
    taken.add(p.id);
    return kept;
  });
  const once = players.map((p): Player => (p.who !== null && taken.has(p.id) && players.some((q) => q !== p && q.who === p.who) ? { id: p.id, name: p.name, who: null } : p));
  return { ...s, game, players: stillOff(once, s.players), sent: null };
}

/** The sheet, those it was not taken with guests again, unless said to be someone else since: their columns and scores are not to be lost with them. (An account gone takes its name with it.) */
const without = (s: RealSheet, sent: Written, off: Record<string, RealOff>): RealSheet => ({
  ...s,
  sent: null,
  players: s.players.map((p) => (off[p.id] && sent.players.find((q) => q.id === p.id)?.who === p.who ? { id: p.id, name: off[p.id] === 'gone' ? NOBODY : p.name, who: null, off: off[p.id] } : p)),
});

/**
 * A sheet as it was kept in a browser: null for what does not read as one. One from before columns had ids (staging's
 * alone, with its draft as `id`) says who was meant only by a handle: they are guests, to be found again.
 */
export function readSheet(v: unknown): RealSheet | null {
  const s = v as (Partial<RealSheet> & { id?: unknown; saved?: unknown }) | null;
  const lines = (w: { players?: { name: string }[]; rounds?: RealRounds }): boolean =>
    Array.isArray(w.players) && w.players.every((p) => typeof p?.name === 'string') && Array.isArray(w.rounds) && w.rounds.every((r) => Array.isArray(r) && r.length === w.players!.length && r.every((n) => n === null || Number.isInteger(n)));
  const written = (w: { players?: Player[]; rounds?: RealRounds }): boolean => lines(w) && w.players!.every((p) => typeof p.id === 'string' && (p.who === null || typeof p.who === 'string'));
  if (!s || !lines(s)) return null;
  const { players, rounds } = s as Written;
  if (typeof s.id === 'string') return s.saved === true ? null : { draft: s.id, game: null, players: players.map(({ name, handle }) => ({ id: uuid(), name, who: null, ...(handle !== undefined && { off: 'lost' as const }) })), rounds, sent: null };
  if (!written(s) || typeof s.draft !== 'string' || (s.game && (!written(s.game as Written) || typeof s.game.yours?.rev !== 'string')) || (s.sent && (!written(s.sent) || typeof s.sent.rev !== 'string'))) return null;
  return { draft: s.draft, game: s.game ?? null, players, rounds, sent: s.sent ?? null };
}

/** How long a sheet is left still before it is sent: a score's few keys, typed. */
export const SAVE_MS = 700;
/** How long after no answer it is sent again. */
export const RETRY_MS = 5000;

/** Where what the server has not taken of a sheet is kept, for this window alone to change: `take`, what was left of one by a window since gone; `keep`, what there is now, null for nothing. */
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
  /** Changed in both places: this one is kept (`mine`), in the place of the server's, or the server's is. */
  pick(mine: boolean): void;
  /** Back in front: what the server has is taken up, over a sheet with nothing it has not heard; else that is sent. */
  refresh(): Promise<void>;
  /** With no answer which game is being written: a new one is. */
  fresh(): void;
  /** What is not kept of it is given up. */
  letGo(): void;
  /** The sheet is up, until what this returns is called: then what is left of one being written is sent once, and nothing is tried again. */
  open(): () => void;
}

/**
 * Keeps a sheet by `post`, and by `keeps` until that has it. One being written (`read`: which, undefined for no answer) is
 * sent whenever it has been still for SAVE_MS; a finished one edited (`start`), when asked.
 */
export function saver({ post, keeps, read, start }: { post: (sheet: Omit<RealGameSent, 'by'>) => Promise<Said>; keeps: Keeps; read?: () => Promise<RealGame | null | undefined>; start?: RealSheet }): Saver {
  const state = store<Saving>({ sheet: start ?? blank(), standing: start ? 'still' : 'opening', finishing: !!start?.sent?.finished, kept: null });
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
  const put = (sheet: RealSheet, standing: Standing = state.get().standing): void => {
    set({ sheet, standing });
    if (!over) keeps.keep(owed(sheet) ? sheet : null);
  };
  const later = (ms: number): void => {
    clearTimeout(timer);
    if (up) timer = setTimeout(() => void save(), ms);
  };
  /** The server's game in the place of what is here: its sheet to write on, or finished, the game itself. */
  const takeUp = (game: RealGame | null): void => {
    if (!game) return put(blank(), 'still');
    const sheet = sheetOf(game);
    if (!game.finished) return put({ ...sheet, players: stillOff(sheet.players, state.get().sheet.players) }, 'still');
    put(sheet, 'still');
    set({ kept: game.id });
  };

  /** One thing sent after another until there is nothing to send, or the server or the writer has to be heard first. */
  const sending = async (): Promise<void> => {
    busy = true;
    try {
      await sendAll();
    } finally {
      busy = false;
    }
  };
  const sendAll = async (): Promise<void> => {
    for (;;) {
      const { sheet, standing, kept } = state.get();
      if (over || kept !== null || typeof standing === 'object' || standing === 'opening' || standing === 'unread') return;
      const done = !!sheet.game?.finished;
      const again = sheet.sent !== null;
      if (!again) {
        if (!finish && (done || !read)) return;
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
      if (typeof said === 'object' && 'game' in said) {
        if (sent.finished) return takeUp(said.game);
        put(onto(now, said.game, sent.players), 'still');
        if (!finish && !again && changed(state.get().sheet)) return later(SAVE_MS);
        continue;
      }
      finish = false; // (what was seen as it was asked for is not how it is: it is asked for again)
      if (said === 'no' || said === 'full') return put(now, said === 'no' ? 'failed' : 'full');
      if ('off' in said) put(without(now, sent, said.off), 'still');
      else if (!changed(now) || (said.stale && same(onto(now, said.stale), writtenOf(said.stale)))) return takeUp(said.stale);
      else if (said.stale || !read) return put(now, { game: said.stale });
      else put(onto(now, null), 'still'); // (deleted elsewhere, and written on here: a game still)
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
    if (kept !== null || typeof standing === 'object') return;
    if (standing === 'opening' || standing === 'unread') return begin();
    if (sheet.sent || (read && changed(sheet))) return save();
    const game = await read?.();
    if (game === undefined || !up || state.get() !== asked || game?.yours?.rev === sheet.game?.yours?.rev) return;
    takeUp(game);
  };
  let beginning: Promise<void> | null = null;
  /** Which game is being written: what was left here of one that the server has not taken, or else the server's. */
  const begin = (): Promise<void> =>
    (beginning ??= (async () => {
      set({ standing: 'opening' });
      const left = await keeps.take();
      if (left) put(left, 'still');
      else {
        const game = await read?.();
        if (game === undefined) set({ standing: 'unread' });
        else takeUp(game);
      }
      beginning = null;
      if (left) await refresh();
    })());
  return {
    state,
    save,
    refresh,
    write: (next) => {
      const { sheet, standing, finishing, kept } = state.get();
      if (finishing || kept !== null || standing === 'opening' || standing === 'unread' || typeof standing === 'object') return;
      // (A round with no score left in it, at the end, is the line still to write.)
      const rounds = [...next.rounds];
      while (rounds.length && rounds.at(-1)!.every((n) => n === null)) rounds.pop();
      put({ ...sheet, players: next.players, rounds }, 'still');
      if (read) later(SAVE_MS);
    },
    pick: (mine) => {
      const { sheet, standing } = state.get();
      if (typeof standing !== 'object') return;
      if (!mine) return takeUp(standing.game);
      put(onto(sheet, standing.game), 'still');
      void save(!read || !!standing.game?.finished);
    },
    fresh: () => state.get().standing === 'unread' && put(blank(), 'still'),
    letGo: () => {
      clearTimeout(timer);
      over = true;
      keeps.keep(null);
    },
    open: () => {
      up = true;
      void refresh();
      return () => {
        up = false;
        clearTimeout(timer);
        if (read) void save();
      };
    },
  };
}
