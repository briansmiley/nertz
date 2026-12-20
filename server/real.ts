// Games played with real cards, written down for the record (server/rounds.ts `saveReal`), by one's cookie. Only someone
// signed in, and a change only from our own pages. Every question may say whose window asks (`by`, an `Account.id`), and
// every change has to: where that is not who is signed in (someone else has, in another window), 401, and nothing is told or done.
//
// - `GET /real`: those one wrote down or is in (`RealLine[]`), one's unfinished one first, then the latest; `?at=&id=`, those
//   after the finished one begun then and of that id.
// - `GET /real/<id>`: one of them (`RealGame`; 404 for none). `GET /real/writing`: one's unfinished one, or null.
// - `POST /real`: keeps one as it is now written (`RealGameSent`), and is answered `{ game }`, as it is kept (null for an
//   unfinished one emptied, which goes). 409 for one made from another revision than the one kept, with `{ game }`, the
//   one kept (null for none). 400 for one that is none: with `{ player }`, the place on the sheet of the player it
//   cannot be kept for, where that is why (and `left`, if they took themselves off it), or `{ full }`, if one has as many as are kept.
// - `DELETE /real/<id>`: deletes it, for whoever wrote it down. `DELETE /real/<id>/me`: takes one off it, for anyone else in
//   it, for good. 404 for a game that is not so one's.
// - `/real/guests`: of a guest's `name` in the finished games one wrote down, and the `handle` of who they are. GET: the
//   games (`{ games }`, their ids) that have that guest and not that person. POST: makes them theirs in those `games`, and
//   no others; how many. 400 for someone one could not put in a game.
//
// Nobody is asked before they are put in one: only someone who follows its writer back is, and taking oneself off is their say.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { REAL_GUESTS_PATH, REAL_PATH, REAL_WRITING_PATH } from '../shared/paths';
import { cleanName, handleOf, isObj } from '../shared/protocol';
import { MAX_REAL_GAMES, MAX_REAL_PLAYERS, MAX_REAL_ROUNDS, MAX_REAL_SCORE, type Account } from '../shared/types';
import type { Accounts } from './accounts';
import { json, readJson, TOO_BIG } from './http';
import type { RealSheet, Rounds } from './rounds';

/** The fullest sheet there can be, or the ids of as many games as one can have, and room to spare. */
const MAX_BODY_BYTES = 48_000;

/** A sheet's draft, and a revision of it, as a browser draws one (a UUID). */
const DRAWN_RE = /^[0-9a-f-]{16,64}$/;
const drawn = (v: unknown): v is string => typeof v === 'string' && DRAWN_RE.test(v);

/**
 * What a browser sent as a real game written down by `me`, as one to keep: null for anything that is not one. Its
 * players, each under the name their column is written with: whoever is at a `seat` of the game it was made from; or
 * `me`, or one of `known` (who they follow and who follows them back), by their handle; or a guest. `{ player }`, the
 * place of the first whose handle is nobody's of those (it changed, or they do not both follow each other). Its rounds,
 * each with a whole score for every player or none for one who sat it out. Finished, two players or more and a score at least.
 */
export function realSheet(v: unknown, me: Account, known: { id: string; handle: string | null }[]): RealSheet | { player: number } | null {
  if (!isObj(v) || !drawn(v.draft) || !drawn(v.rev) || (v.was !== null && !drawn(v.was)) || typeof v.finished !== 'boolean') return null;
  const { draft, rev, was, finished } = v;
  if (!Array.isArray(v.players) || v.players.length < (finished ? 2 : 0) || v.players.length > MAX_REAL_PLAYERS) return null;
  if (!Array.isArray(v.rounds) || v.rounds.length > MAX_REAL_ROUNDS) return null;
  const players: RealSheet['players'] = [];
  for (const p of v.players as unknown[]) {
    const name = isObj(p) && typeof p.name === 'string' ? cleanName(p.name) : '';
    if (!isObj(p) || !name) return null;
    if (p.seat !== undefined) {
      if (!Number.isInteger(p.seat) || (p.seat as number) < 0 || (p.seat as number) >= MAX_REAL_PLAYERS) return null;
      players.push({ name, who: { seat: p.seat as number } });
    } else if (typeof p.handle === 'string') {
      const handle = handleOf(p.handle);
      const them = handle === me.handle ? me : known.find((k) => k.handle !== null && k.handle === handle);
      if (!them) return { player: players.length };
      players.push({ name, who: { account: them.id } });
    } else players.push({ name, who: null });
  }
  const score = (n: unknown): n is number | null => n === null || (Number.isInteger(n) && Math.abs(n as number) <= MAX_REAL_SCORE);
  const rounds = v.rounds as unknown[];
  if (!rounds.every((r): r is (number | null)[] => Array.isArray(r) && r.length === players.length && r.every(score))) return null;
  if (finished && !rounds.some((r) => r.some((n) => n !== null))) return null;
  return { draft, was: was as string | null, rev, players, rounds, finished };
}

/** What can be asked at each path under `/real`. */
const METHODS = { list: ['GET', 'POST'], writing: ['GET'], guests: ['GET', 'POST'], game: ['GET', 'DELETE'], me: ['DELETE'] };

/** Which of those `pathname` is, and the game it names: null for none. */
function placeOf(pathname: string): { at: keyof typeof METHODS; id: string } | null {
  if (pathname === REAL_PATH) return { at: 'list', id: '' };
  if (pathname === REAL_WRITING_PATH) return { at: 'writing', id: '' };
  if (pathname === REAL_GUESTS_PATH) return { at: 'guests', id: '' };
  const [id, me, ...rest] = pathname.slice(REAL_PATH.length + 1).split('/');
  return !id || rest.length || (me !== undefined && me !== 'me') ? null : { at: me ? 'me' : 'game', id };
}

export function realHandler({ accounts, rounds, home }: { accounts: Accounts; rounds: Rounds; home: string | undefined }) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost');
    const place = placeOf(pathname);
    if (!place) return json(res, 404, null);
    const { at, id } = place;
    if (!METHODS[at].includes(method)) return void res.writeHead(405, { allow: METHODS[at].join(', ') }).end();
    if (method !== 'GET' && (!home || req.headers.origin !== home)) return json(res, 403, null);
    // (Who it is first: nothing is read for nobody.)
    const me = await accounts.who(req.headers);
    if (!me) return json(res, 401, null);
    /** Who `me` may put in a game, beside themselves; and the one of them `handle` is. */
    const mutuals = () => accounts.people(me.id).filter((p) => p.following && p.follower);
    const mutual = (handle: unknown) => (typeof handle === 'string' ? mutuals().find((p) => p.handle !== null && p.handle === handleOf(handle)) : undefined);
    if (method === 'GET') {
      const by = searchParams.get('by');
      if (by !== null && by !== me.id) return json(res, 401, null);
      if (at === 'writing') return json(res, 200, rounds.realWriting(me.id));
      if (at === 'game') {
        const game = rounds.realGame(me.id, id);
        return json(res, game ? 200 : 404, game);
      }
      if (at === 'guests') {
        const [name, them] = [searchParams.get('name'), mutual(searchParams.get('handle'))];
        return name !== null && them ? json(res, 200, { games: rounds.realGuests(me.id, name, them.id) }) : json(res, 400, null);
      }
      const [after, past] = [Number(searchParams.get('at')), searchParams.get('id')];
      return json(res, 200, rounds.real(me.id, past !== null && Number.isSafeInteger(after) ? { at: after, id: past } : undefined));
    }
    const said = await readJson(req, MAX_BODY_BYTES);
    if (said === TOO_BIG) return void res.writeHead(413, { connection: 'close' }).end();
    if (!isObj(said)) return json(res, 400, null);
    if (said.by !== me.id) return json(res, 401, null);
    if (at === 'game') return json(res, rounds.dropReal(me.id, id) ? 200 : 404, null);
    if (at === 'me') return json(res, rounds.leaveReal(me.id, id) ? 200 : 404, null);
    if (at === 'guests') {
      const them = mutual(said.handle);
      const games = Array.isArray(said.games) && said.games.length <= MAX_REAL_GAMES ? said.games.filter((g) => typeof g === 'string') : null;
      return them && typeof said.name === 'string' && games ? json(res, 200, { games: rounds.linkReal(me.id, said.name, them.id, games) }) : json(res, 400, null);
    }
    const sheet = realSheet(said, me, mutuals());
    if (!sheet || 'player' in sheet) return json(res, 400, sheet);
    const saved = rounds.saveReal(me.id, sheet);
    if ('stale' in saved) return json(res, 409, { game: saved.stale });
    json(res, 'game' in saved ? 200 : 400, saved);
  };
}
