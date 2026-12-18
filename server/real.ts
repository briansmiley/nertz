// Games played with real cards, written down for the record (server/rounds.ts `logReal`), by one's cookie: `GET /real`
// is those one wrote down or is in (`RealGame[]`), the latest first; `POST /real` writes one down (`RealGameSent`),
// whole and finished, and is answered with its id (sent again, with the id it has), or 400 for one that is none: with
// `{ player }`, the place on the sheet of the player it cannot be kept for, where that is why; `DELETE /real/<id>` takes one off one's record: the game itself, for
// whoever wrote it down, and for anyone else in it, themselves (404 for a game that is neither). Nobody is asked
// before they are put in one: taking oneself off is their say. Only someone signed in, and a change only from our own pages.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { REAL_PATH } from '../shared/paths';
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
 * draft, as a browser draws one. Two players or more, each `me`, or one of `known` (who they follow, or who follows
 * them) by their handle, under the name they go by now, or a guest by a name; nobody with an account twice: `{ player }`,
 * the place of the first whose handle is nobody's of those (it changed, or they no longer follow each other) or
 * someone's already on the sheet. A round or more, each with a whole score for every player or none for one who sat
 * it out, and at least one score.
 */
export function realGame(v: unknown, me: Account, known: { id: string; name: string | null; handle: string | null }[]): { draft: string; players: { name: string; account: string | null }[]; rounds: RealRounds } | { player: number } | null {
  if (!isObj(v) || typeof v.draft !== 'string' || !DRAFT_RE.test(v.draft)) return null;
  if (!Array.isArray(v.players) || v.players.length < 2 || v.players.length > MAX_REAL_PLAYERS) return null;
  if (!Array.isArray(v.rounds) || v.rounds.length < 1 || v.rounds.length > MAX_REAL_ROUNDS) return null;
  const players: { name: string; account: string | null }[] = [];
  for (const p of v.players as unknown[]) {
    if (!isObj(p)) return null;
    if (typeof p.handle === 'string') {
      const handle = handleOf(p.handle);
      const them = handle === me.handle ? me : known.find((k) => k.handle !== null && k.handle === handle);
      if (!them || players.some((o) => o.account === them.id)) return { player: players.length };
      players.push({ name: them.name ?? them.handle ?? '', account: them.id });
    } else {
      const name = typeof p.name === 'string' ? cleanName(p.name) : '';
      if (!name) return null;
      players.push({ name, account: null });
    }
  }
  const score = (n: unknown): n is number | null => n === null || (Number.isInteger(n) && Math.abs(n as number) <= MAX_REAL_SCORE);
  const rounds = v.rounds as unknown[];
  if (!rounds.every((r): r is (number | null)[] => Array.isArray(r) && r.length === players.length && r.every(score) && r.some((n) => n !== null))) return null;
  return { draft: v.draft, players, rounds };
}

export function realHandler({ accounts, rounds, home }: { accounts: Accounts; rounds: Rounds; home: string | undefined }) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    const id = pathname === REAL_PATH ? null : pathname.slice(REAL_PATH.length + 1);
    if (id === null ? method !== 'GET' && method !== 'POST' : method !== 'DELETE') return void res.writeHead(405, { allow: id === null ? 'GET, POST' : 'DELETE' }).end();
    if (method !== 'GET' && (!home || req.headers.origin !== home)) return json(res, 403, null);
    // (Who it is first: nothing is read for nobody.)
    const me = await accounts.who(req.headers);
    if (!me) return json(res, 401, null);
    if (method === 'GET') return json(res, 200, rounds.real(me.id));
    if (id !== null) return json(res, rounds.unreal(me.id, id) ? 200 : 404, null);
    const said = await readJson(req, MAX_BODY_BYTES);
    if (said === TOO_BIG) return void res.writeHead(413, { connection: 'close' }).end();
    const game = realGame(said, me, accounts.people(me.id));
    if (!game || 'player' in game) return json(res, 400, game);
    json(res, 200, { id: rounds.logReal(me.id, game.draft, game.players, game.rounds) });
  };
}
