// Games played with real cards, written down for the record (server/rounds.ts `saveReal`), by one's cookie: `GET /real`
// is those one wrote down or is in (`RealGame[]`), its unfinished one first, then the latest, `?skip=` past as many,
// and `GET /real/<id>` one of them (404 for none); `POST /real` keeps one as it is now written (`RealGameSent`), and is
// answered with its id (null for an unfinished one emptied, which goes), or 400 for one that is none: with
// `{ player }`, the place on the sheet of the player it cannot be kept for, where that is why (401, where `by` is not
// who is signed in); `DELETE /real/<id>` takes one off one's record: the game itself, for whoever wrote it down, and for
// anyone else in it, themselves (404 for a game that is neither). Nobody is asked before they are put in one: only someone who follows its writer back is, and
// taking oneself off is their say. `/real/guests` is of a guest's `name` in the finished games one wrote down, and the
// `handle` of who they are: how many (`{ games }`) have that guest and not that person (GET), and all of those made
// theirs (POST); 400 for someone one could not put in a game. Only someone signed in, and a change only from our own pages.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { REAL_GUESTS_PATH, REAL_PATH } from '../shared/paths';
import { cleanName, handleOf, isObj } from '../shared/protocol';
import { MAX_REAL_PLAYERS, MAX_REAL_ROUNDS, MAX_REAL_SCORE, type Account, type RealRounds } from '../shared/types';
import type { Accounts } from './accounts';
import { json, readJson, TOO_BIG } from './http';
import type { Rounds } from './rounds';

/** The fullest sheet there can be, and room to spare. */
const MAX_BODY_BYTES = 16_384;

/** A sheet's draft, as a browser draws one (a UUID). */
const DRAFT_RE = /^[0-9a-f-]{16,64}$/;

/**
 * What a browser sent as a real game written down by `me`, as one to keep: null for anything that is not one. Its
 * draft, as a browser draws one. Its players, each under the name their column is written with: `me`, or one of `known`
 * (who they follow and who follows them back, or who is in it already) by their handle, or a guest; nobody with an
 * account twice: `{ player }`, the place of the first whose handle is nobody's of those (it changed, or they do not
 * both follow each other) or someone's already on the sheet. Its rounds, each with a whole score for every player or none for one
 * who sat it out. Finished (sent so, or kept so), two players or more and a score at least.
 */
export function realGame(v: unknown, me: Account, known: { id: string; handle: string | null }[], kept: boolean): { draft: string; players: { name: string; account: string | null }[]; rounds: RealRounds; finished: boolean } | { player: number } | null {
  if (!isObj(v) || typeof v.draft !== 'string' || !DRAFT_RE.test(v.draft) || typeof v.finished !== 'boolean') return null;
  const finished = v.finished || kept;
  if (!Array.isArray(v.players) || v.players.length < (finished ? 2 : 0) || v.players.length > MAX_REAL_PLAYERS) return null;
  if (!Array.isArray(v.rounds) || v.rounds.length > MAX_REAL_ROUNDS) return null;
  const players: { name: string; account: string | null }[] = [];
  for (const p of v.players as unknown[]) {
    const name = isObj(p) && typeof p.name === 'string' ? cleanName(p.name) : '';
    if (!isObj(p) || !name) return null;
    if (typeof p.handle === 'string') {
      const handle = handleOf(p.handle);
      const them = handle === me.handle ? me : known.find((k) => k.handle !== null && k.handle === handle);
      if (!them || players.some((o) => o.account === them.id)) return { player: players.length };
      players.push({ name, account: them.id });
    } else players.push({ name, account: null });
  }
  const score = (n: unknown): n is number | null => n === null || (Number.isInteger(n) && Math.abs(n as number) <= MAX_REAL_SCORE);
  const rounds = v.rounds as unknown[];
  if (!rounds.every((r): r is (number | null)[] => Array.isArray(r) && r.length === players.length && r.every(score))) return null;
  if (finished && !rounds.some((r) => r.some((n) => n !== null))) return null;
  return { draft: v.draft, players, rounds, finished: v.finished };
}

export function realHandler({ accounts, rounds, home }: { accounts: Accounts; rounds: Rounds; home: string | undefined }) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost');
    const guests = pathname === REAL_GUESTS_PATH;
    const id = pathname === REAL_PATH || guests ? null : pathname.slice(REAL_PATH.length + 1);
    if (id === null ? method !== 'GET' && method !== 'POST' : method !== 'GET' && method !== 'DELETE') return void res.writeHead(405, { allow: id === null ? 'GET, POST' : 'GET, DELETE' }).end();
    if (method !== 'GET' && (!home || req.headers.origin !== home)) return json(res, 403, null);
    // (Who it is first: nothing is read for nobody.)
    const me = await accounts.who(req.headers);
    if (!me) return json(res, 401, null);
    if (method === 'GET' && id !== null) {
      const [game] = rounds.real(me.id, 0, id);
      return game ? json(res, 200, game) : json(res, 404, null);
    }
    /** Who `me` may put in a game, beside themselves. */
    const mutuals = () => accounts.people(me.id).filter((p) => p.following && p.follower);
    /** The guest of that name and who they are, for `/real/guests`: answered with what `games` comes to. */
    const guest = (name: unknown, handle: unknown, games: (me: string, name: string, them: string) => number): void => {
      const them = typeof handle === 'string' ? mutuals().find((p) => p.handle !== null && p.handle === handleOf(handle)) : undefined;
      return them && typeof name === 'string' ? json(res, 200, { games: games(me.id, name, them.id) }) : json(res, 400, null);
    };
    if (method === 'GET' && guests) return guest(searchParams.get('name'), searchParams.get('handle'), rounds.realGuests);
    if (method === 'GET') return json(res, 200, rounds.real(me.id, Math.max(0, Math.trunc(Number(searchParams.get('skip'))) || 0)));
    if (id !== null) return json(res, rounds.unreal(me.id, id) ? 200 : 404, null);
    const said = await readJson(req, MAX_BODY_BYTES);
    if (said === TOO_BIG) return void res.writeHead(413, { connection: 'close' }).end();
    if (guests) return isObj(said) ? guest(said.name, said.handle, rounds.linkReal) : json(res, 400, null);
    if (isObj(said) && said.by !== undefined && said.by !== me.id) return json(res, 401, null); // (from a window that has not heard someone else signed in since)
    const kept = isObj(said) && typeof said.draft === 'string' ? rounds.realDraft(me.id, said.draft) : null;
    const game = realGame(said, me, [...mutuals(), ...(kept?.accounts ?? [])], kept?.finished ?? false);
    if (!game || 'player' in game) return json(res, 400, game);
    json(res, 200, { id: rounds.saveReal(me.id, game.draft, game.players, game.rounds, game.finished) });
  };
}
