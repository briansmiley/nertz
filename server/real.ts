// Games played with real cards, written down for the record (server/rounds.ts `saveReal`), by one's cookie. Only someone
// signed in, and a change only from our own pages. Every question may say whose window asks (`by`, an `Account.id`), and
// every change has to: where that is not who is signed in (someone else has, in another window), 401, and nothing is told or done.
//
// - `GET /real`: those one wrote down or is in (`RealLine[]`), one's unfinished one first, then the latest; `?at=&id=`, those
//   after the finished one begun then and of that id.
// - `GET /real/<id>`: one of them (`RealGame`; 404 for none). `GET /real/writing`: one's unfinished one (`{ game }`), or null for it.
// - `GET /real/people`: who one can put in a game (`RealPerson[]`), oneself first. Whoever is meant is said by the word
//   given there (`who`), never by a name or a handle, which may be someone else's by the time it is heard.
// - `POST /real`: keeps one as it is now written (`RealGameSent`), and is answered `{ game }`, as it is kept (null for an
//   unfinished one emptied, which goes). 409 for one made from another revision than the one kept, with `{ game }`, the
//   one kept (null for none, or one deleted). 400 for one that is none: with `{ off }`, the columns, by id, of those it
//   cannot be kept with, and the name each is left as a guest's under, or `{ full }`, if one has as many as are kept.
// - `DELETE /real/<id>`: deletes it, for whoever wrote it down, as it was at the revision they saw (`rev`): 409 for another,
//   with `{ game }`, as it is. `DELETE /real/<id>/me`: takes one off it, for anyone else in it, for good. 404 for a game
//   that is not so one's.
// - `/real/guests`: of a guest's `name` in the finished games one wrote down, and `who` they are. GET: the games that have
//   that guest and not that person (`{ games }`, the revision of each by its id). POST: makes them theirs in those
//   `games` still at that revision, and no others; how many. 400 for someone one could not put in a game.
//
// Nobody is asked before they are put in one: only someone who follows its writer back is, and taking oneself off is their say.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { REAL_GUESTS_PATH, REAL_PATH, REAL_PEOPLE_PATH, REAL_WRITING_PATH } from '../shared/paths';
import { cleanName, isObj } from '../shared/protocol';
import { MAX_REAL_PLAYERS, MAX_REAL_ROUNDS, MAX_REAL_SCORE, type RealGame, type RealPerson } from '../shared/types';
import type { Accounts } from './accounts';
import { json, readJson, TOO_BIG } from './http';
import type { Named, RealSheet, Rounds } from './rounds';

/** The fullest sheet there can be, or the ids and revisions of as many games as one can have, and room to spare. */
const MAX_BODY_BYTES = 120_000;

/** What a browser draws: a sheet's draft, a revision of it, a column of it (a UUID, or as many digits of the server's own). */
const DRAWN_RE = /^[0-9a-f-]{16,64}$/;
const drawn = (v: unknown): v is string => typeof v === 'string' && DRAWN_RE.test(v);

/**
 * What a browser sent as a real game written down, as one to keep: null for anything that is not one. Its players, each a
 * column with an id of its own, under a name; its rounds, each with a whole score for every player or none for one who sat
 * it out. Finished, two players or more and a score at least. (Who its players are is asked as it is kept: `Named`.)
 */
export function realSheet(v: unknown): RealSheet | null {
  if (!isObj(v) || !drawn(v.draft) || !drawn(v.rev) || (v.was !== null && !drawn(v.was)) || typeof v.finished !== 'boolean') return null;
  const { draft, rev, was, finished } = v;
  if (!Array.isArray(v.players) || v.players.length < (finished ? 2 : 0) || v.players.length > MAX_REAL_PLAYERS) return null;
  if (!Array.isArray(v.rounds) || v.rounds.length > MAX_REAL_ROUNDS) return null;
  const players: RealSheet['players'] = [];
  for (const p of v.players as unknown[]) {
    const name = isObj(p) && typeof p.name === 'string' ? cleanName(p.name) : '';
    if (!isObj(p) || !name || !drawn(p.id) || players.some((q) => q.id === p.id) || (p.who !== null && typeof p.who !== 'string')) return null;
    players.push({ id: p.id, name, who: p.who as string | null });
  }
  const score = (n: unknown): n is number | null => n === null || (Number.isInteger(n) && Math.abs(n as number) <= MAX_REAL_SCORE);
  const rounds = v.rounds as unknown[];
  if (!rounds.every((r): r is (number | null)[] => Array.isArray(r) && r.length === players.length && r.every(score))) return null;
  if (finished && !rounds.some((r) => r.some((n) => n !== null))) return null;
  return { draft, was: was as string | null, rev, players, rounds, finished };
}

/** What can be asked at each path under `/real`. */
const METHODS = { list: ['GET', 'POST'], writing: ['GET'], people: ['GET'], guests: ['GET', 'POST'], game: ['GET', 'DELETE'], me: ['DELETE'] };

/** Which of those `pathname` is, and the game it names: null for none. */
function placeOf(pathname: string): { at: keyof typeof METHODS; id: string } | null {
  if (pathname === REAL_PATH) return { at: 'list', id: '' };
  if (pathname === REAL_WRITING_PATH) return { at: 'writing', id: '' };
  if (pathname === REAL_PEOPLE_PATH) return { at: 'people', id: '' };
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
    /** Who `me` can put in a game, themselves first; and whose a word of theirs for someone is (`Named`). */
    const people = (): (RealPerson & { id: string })[] => [
      { id: me.id, who: accounts.refer(me.id, me.id), name: me.name ?? me.handle, handle: me.handle, you: true },
      ...accounts.people(me.id).flatMap((p) => (p.following && p.follower && p.handle !== null ? [{ id: p.id, who: accounts.refer(me.id, p.id), name: p.name ?? p.handle, handle: p.handle, you: false }] : [])),
    ];
    const named: Named = (who, there) => {
      const account = there.find((id) => accounts.refer(me.id, id) === who) ?? people().find((p) => p.who === who)?.id;
      return account !== undefined ? { account } : accounts.isGone(me.id, who) ? 'gone' : 'lost';
    };
    /** Who it is that a guest is said to be: someone `me` can put in a game. */
    const guest = (who: unknown): string | undefined => people().find((p) => p.who === who)?.id;
    /** A game, as `me` is told it: who is in it by the words `me` has for them. */
    const told = (game: RealGame | null): RealGame | null => game && { ...game, players: game.players.map((p) => ({ ...p, who: p.who && accounts.refer(me.id, p.who) })) };
    if (method === 'GET') {
      const by = searchParams.get('by');
      if (by !== null && by !== me.id) return json(res, 401, null);
      if (at === 'writing') return json(res, 200, { game: told(rounds.realWriting(me.id)) });
      if (at === 'people') return json(res, 200, people().map(({ who, name, handle, you }): RealPerson => ({ who, name, handle, you })));
      if (at === 'game') {
        const game = told(rounds.realGame(me.id, id));
        return json(res, game ? 200 : 404, game);
      }
      if (at === 'guests') {
        const [name, them] = [searchParams.get('name'), guest(searchParams.get('who'))];
        return name !== null && them ? json(res, 200, { games: rounds.realGuests(me.id, name, them) }) : json(res, 400, null);
      }
      const [after, past] = [Number(searchParams.get('at')), searchParams.get('id')];
      return json(res, 200, rounds.real(me.id, past !== null && Number.isSafeInteger(after) ? { at: after, id: past } : undefined));
    }
    const said = await readJson(req, MAX_BODY_BYTES);
    if (said === TOO_BIG) return void res.writeHead(413, { connection: 'close' }).end();
    if (!isObj(said)) return json(res, 400, null);
    if (said.by !== me.id) return json(res, 401, null);
    if (at === 'game') {
      const gone = rounds.dropReal(me.id, id, said.rev);
      return gone && 'stale' in gone ? json(res, 409, { game: told(gone.stale) }) : json(res, gone ? 200 : 404, null);
    }
    if (at === 'me') return json(res, rounds.leaveReal(me.id, id) ? 200 : 404, null);
    if (at === 'guests') {
      const them = guest(said.who);
      return them && typeof said.name === 'string' && isObj(said.games) ? json(res, 200, { games: rounds.linkReal(me.id, said.name, them, said.games) }) : json(res, 400, null);
    }
    const sheet = realSheet(said);
    if (!sheet) return json(res, 400, null);
    const saved = rounds.saveReal(me.id, sheet, named);
    if ('stale' in saved) return json(res, 409, { game: told(saved.stale) });
    json(res, 'game' in saved ? 200 : 400, 'game' in saved ? { game: told(saved.game) } : saved);
  };
}
