// Records, for someone signed in (server/rounds.ts): `GET /stats` is theirs, by their cookie; `GET /stats/<handle>`
// the page of whoever `handle` is (`Page`): their record, and the asker's against them. Either over the rounds
// `?among=` says (every one, unless it says). Only someone signed in sees anyone's: nobody else is told whose a handle is.
// A page made private is its own alone: to anyone else it is as if it were nobody's.
// `POST /stats` adds to one's own record a round played offline (client/record.ts): sent by the browser it was played
// in, once that browser is back, by the account it was played signed in as. It is taken only as a round of one person
// and bots, and the person is whoever the cookie says; a round sent twice (by the id its browser gave it) is kept once.
// Its log is kept with it only if it plays back here to the round sent (`playedBack`): otherwise the round goes without.
// `GET /usage` is how much the game is played (`Usage`), for an admin alone (server/accounts.ts): to anyone else signed
// in it is not there. `?zone=` is the asker's time zone, as their browser names it (UTC unless said); `?among=` picks
// the sittings of one kind, as for a record; `?back=` is how many windows of days before the latest one (0 unless said);
// `?total` asks for the figures all told too. `GET /usage/<game>` is the score sheet of a sitting it listed
// (`RoundResult[]`), to an admin alone: not there for one `?among=` does not pick.
// `GET /logs` is every round the asker played, as it was played, to look over (or hand to something that will): one
// round a line, each a JSON object (`Rounds.logged`: how it came out, and its log to play back, server/roundlog.ts),
// oldest first. `GET /logs/<handle>` is that person's rounds, for themselves or an admin; `GET /logs/everyone` every
// round kept, for an admin alone: to anyone else signed in neither is there. Whose a hand is, is said to an admin of
// every hand, and to anyone else of their own alone. `GET /logs/readme.md` says what is in them (server/logs.md), to anyone.
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { NERTZ_SIZE } from '../shared/engine';
import { LOGS_PATH, STATS_PATH, USAGE_PATH } from '../shared/paths';
import { BOT_LEVELS, cleanName, handleOf, isObj, isRoomCode, MAX_PLAYERS } from '../shared/protocol';
import { AMONG, type Page, type RoundEnd } from '../shared/types';
import type { Accounts } from './accounts';
import { json, readBytes, TOO_BIG } from './http';
import { windowed } from './limit';
import { LOG_BYTES } from './room';
import { asKeptNowSoon, logOf } from './roundlog';
import { isZone, type RoundRecord, type Rounds } from './rounds';

/**
 * A round played offline, as its browser sends it: its log as long as a room lets one be, and plenty besides for ten
 * hands, the cards they were dealt and every snipe there could be in a round. (A room counts its log entry by entry,
 * without the commas between them: a log of the shortest entries comes to some 5% past LOG_BYTES as it is sent.)
 */
const MAX_OFFLINE_BYTES = 2 * LOG_BYTES;
/**
 * The most entries the log of a round played offline is played back with (one with more is kept without it): far more
 * than any round has (an ordinary one has a thousand or so, some 50 KB), and as many as a log as long as a room lets
 * one be has of entries that size.
 */
const MOST_ENTRIES = 40_000;
/**
 * How much of rounds played offline one account may send in OFFLINE_MS, taken or not: so many shares of OFFLINE_SHARE
 * bytes, a round counting one for each it comes to or begins (an ordinary one, one; the longest a room would log, 21;
 * the most that is read at all, 40). By its size, since that is what it costs to play back: a log as long as a room
 * lets one be takes the game a second or so, a few milliseconds at a time, and of those there are then three a minute
 * at most, while rounds as they are played go up sixty a minute. Taken as the request comes, by the size it says it is
 * (the most it could be, if it says none), before anything is read; what it was said to be over its size is given back
 * once it is read. A browser sends what it has kept one after another (client/record.ts: 500 at most) and, told to
 * wait (429), tries again a minute later, when all it sent has been counted for that long: so a backlog goes up a
 * minute's worth at a time, and nothing of it is lost.
 */
const OFFLINE_SHARES = 60;
const OFFLINE_SHARE = 100_000;
const OFFLINE_MS = 60_000;
/** The most a round can have of anything: cards one hand plays, snipes in it, how long it is played (ms), its number at the table. */
const MOST_PLAYED = 52;
const MOST_SNIPES = 52 * MAX_PLAYERS;
const MOST_MS = 24 * 60 * 60 * 1000;
const MOST_ROUNDS = 100_000;
/** The most times a round's stocks could be turned over: one a second, all day. */
const MOST_RESHUFFLES = MOST_MS / 1000;
/** The furthest back usage is asked for, in windows of USAGE_DAYS: about five years. */
const MOST_BACK = 130;

/** The shares a round of `bytes` counts (one at least). */
const sharesOf = (bytes: number): number => Math.max(1, Math.ceil(Math.min(bytes, MAX_OFFLINE_BYTES) / OFFLINE_SHARE));

const whole = (n: unknown, least: number, most: number): n is number => Number.isInteger(n) && (n as number) >= least && (n as number) <= most;
const text = (v: unknown, most: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= most;

/**
 * What a browser sent as a round played offline by `account`, as a round to keep: null for anything that is not one.
 * One hand is a person's, `account`'s whatever the browser says, and every other hand (one at least) a bot's; seats,
 * players and scores hold together; the sitting it was played in is kept apart from everyone else's, unless it is one
 * `account` sat at already (`sat`: a table carried offline mid-sitting is one sitting still).
 */
export async function offlineRound(v: unknown, account: string, sat: (game: string) => boolean): Promise<RoundRecord | null> {
  const r = v as Partial<Record<keyof RoundRecord, unknown>> | null;
  if (!r || typeof r !== 'object' || !text(r.game, 64) || typeof r.code !== 'string' || !isRoomCode(r.code) || !whole(r.number, 1, MOST_ROUNDS)) return null;
  if (typeof r.ms !== 'number' || !(r.ms >= 0 && r.ms <= MOST_MS)) return null;
  if (!Array.isArray(r.hands) || r.hands.length < 2 || r.hands.length > MAX_PLAYERS || !Array.isArray(r.snipes) || r.snipes.length > MOST_SNIPES) return null;
  const hands: RoundRecord['hands'] = [];
  for (const raw of r.hands as unknown[]) {
    const h = raw as Partial<Record<keyof RoundRecord['hands'][number], unknown>> | null;
    if (!h || typeof h !== 'object' || !whole(h.seat, 0, MAX_PLAYERS - 1) || !whole(h.player, 0, Number.MAX_SAFE_INTEGER) || typeof h.name !== 'string') return null;
    const name = cleanName(h.name);
    const bot = h.bot === null ? null : BOT_LEVELS.find((l) => l === h.bot);
    const out = h.out === null ? null : (['stood', 'left', 'kicked'] as const).find((o) => o === h.out);
    if (!name || bot === undefined || out === undefined || !whole(h.played, 0, MOST_PLAYED) || !whole(h.nertzLeft, 0, NERTZ_SIZE) || h.delta !== h.played - 2 * h.nertzLeft) return null;
    hands.push({ seat: h.seat, player: h.player, name, account: bot ? null : account, bot, out, played: h.played, nertzLeft: h.nertzLeft, delta: h.played - 2 * h.nertzLeft });
  }
  const seats = new Set(hands.map((h) => h.seat));
  if (seats.size !== hands.length || new Set(hands.map((h) => h.player)).size !== hands.length || hands.filter((h) => !h.bot).length !== 1) return null;
  const end = (r.end ?? {}) as { by?: unknown; seat?: unknown; out?: unknown; voters?: unknown };
  let ended: RoundEnd;
  if (end.by === 'jam') ended = { by: 'jam' };
  else if (end.by === 'vote' && whole(end.voters, 0, MAX_PLAYERS)) ended = { by: 'vote', voters: end.voters };
  else if (end.by === 'nertz' && seats.has(end.seat as number) && Array.isArray(end.out) && end.out.length <= hands.length && end.out.every((s) => seats.has(s as number))) ended = { by: 'nertz', seat: end.seat as number, out: [...new Set(end.out as number[])] };
  else return null;
  const snipes: RoundRecord['snipes'] = [];
  for (const raw of r.snipes as unknown[]) {
    const s = raw as { by?: unknown; of?: unknown; card?: unknown } | null;
    if (!s || !seats.has(s.by as number) || !seats.has(s.of as number) || s.by === s.of || !text(s.card, 16)) return null;
    if (snipes.some((o) => o.of === s.of && o.card === s.card)) return null;
    snipes.push({ by: s.by as number, of: s.of as number, card: s.card });
  }
  // (A sitting's id is the browser's to make: one not the account's own already goes under the account's, so it can be no sitting of anyone else's.)
  // (How many reshuffles it had is not known from a browser from before it said: nor kept, for anything that is not a count.)
  const reshuffles = whole(r.reshuffles, 0, MOST_RESHUFFLES) ? r.reshuffles : null;
  const round: RoundRecord = { game: sat(r.game) ? r.game : `${account}/${r.game}`, code: r.code, number: r.number, end: ended, ms: r.ms, hands, snipes, reshuffles };
  const kept = await playedBack(r.log, round);
  // (Its snipes named as its log names its cards: a browser from before cards were named sends the round's random ids.)
  return kept ? { ...round, snipes: snipes.map((s) => ({ ...s, card: kept.names.get(s.card) ?? s.card })), reshuffles: kept.reshuffles, log: kept.log } : round;
}

/**
 * The log a browser sent with `round` (server/roundlog.ts), as it is kept: only if it is a log (`logOf`: a real deal,
 * entries a room writes, no longer than a room lets one be) and plays back on this engine from play opening to the end
 * the round says, each hand scored as the round says. Whose each seat is goes by the round's hands (the person's is the
 * account's), not by what the browser says. Null for any other: the round is kept without it.
 * (Played back once, a slice at a time, the game having its turn in between: `asKeptNowSoon`.)
 */
async function playedBack(v: unknown, round: RoundRecord): Promise<{ log: NonNullable<RoundRecord['log']>; names: Map<string, string>; reshuffles: number } | null> {
  if (!isObj(v) || !Array.isArray(v.seats) || (Array.isArray(v.events) && v.events.length > MOST_ENTRIES)) return null;
  const sent = logOf(v.dealt, v.events, LOG_BYTES);
  if (!sent) return null;
  // As a log is kept now (cards named, each move's `from`): one queued in a browser from before 15 Dec is brought up to
  // it. Bringing it up can go after early January, once no such round waits in a browser (client/record.ts); playing back stays.
  const { dealt, events, names, reshuffles, end } = await asKeptNowSoon(sent, { ending: round.end.by, reshuffles: round.reshuffles, hands: round.hands });
  if (reshuffles === null || !isDeepStrictEqual(end, round.end)) return null; // (not of this engine's rules, or not the round sent)
  // A seat with no hand in the round is a bot's that never played: of the level the browser says, if it is one.
  const said = v.seats as unknown[];
  const seats = dealt.players.map(({ seat }) => {
    const h = round.hands.find((o) => o.seat === seat);
    return { seat, account: h ? h.account : null, bot: h ? h.bot : (BOT_LEVELS.find((l) => l === (said.find((s) => isObj(s) && s.seat === seat) as { bot?: unknown } | undefined)?.bot) ?? null) };
  });
  return { log: { size: dealt.players.length, seats, dealt, events }, names, reshuffles };
}

export function statsHandler({ accounts, rounds, home }: { accounts: Accounts; rounds: Rounds; home: string | undefined }) {
  const sent = windowed<string>(OFFLINE_SHARES, OFFLINE_MS);
  /** The accounts a round played offline is being read or played back for now: one at a time each. */
  const sending = new Set<string>();
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method === 'POST' && new URL(req.url ?? '/', 'http://localhost').pathname === STATS_PATH) return offline(req, res);
    if (req.method !== 'GET') return json(res, 405, null);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const among = AMONG.find((a) => a === (url.searchParams.get('among') ?? 'all'));
    if (!among) return json(res, 400, null);
    /** Whose page is asked for (in any case): none, for one's own record. */
    const handle = url.pathname === STATS_PATH ? null : handleOf(url.pathname.slice(STATS_PATH.length + 1));
    if (handle === null && url.pathname !== STATS_PATH) return json(res, 404, null);
    const me = await accounts.who(req.headers);
    if (!me) return json(res, 401, null);
    if (handle === null) return json(res, 200, rounds.stats(me.id, among));
    const them = accounts.whose(handle);
    if (!them || (them.private && them.id !== me.id)) return json(res, 404, null);
    const page: Page = { name: them.name, picture: them.picture, stats: rounds.stats(them.id, among), versus: them.id === me.id ? null : rounds.versus(me.id, them.id, among) };
    json(res, 200, page);
  };

  /**
   * A round played offline (`{ id, account, at, round }`), for one's own record: kept, or already kept, is 200; 401 for
   * nobody signed in, and 409 for someone signed in who is not `account`, whose it is (the browser keeps it for them);
   * 400 for anything that is no such round (the browser drops it); 429 for more than an account may send in a while
   * (`OFFLINE_SHARES`: the browser tries again), or while another of theirs is still being read or played back. It
   * counts as played at `at`, or now if that is later.
   */
  async function offline(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!home || req.headers.origin !== home) return json(res, 403, null);
    // (Who it is first: nothing is read, or played back, for nobody, or for someone who has sent their share.)
    const me = await accounts.who(req.headers);
    if (!me) return json(res, 401, null);
    const now = Date.now();
    const length = Number(req.headers['content-length']);
    const charged = sharesOf(Number.isSafeInteger(length) && length >= 0 ? length : MAX_OFFLINE_BYTES);
    if (sending.has(me.id) || !sent.take(me.id, now, charged)) return json(res, 429, null);
    sending.add(me.id);
    try {
      const bytes = await readBytes(req, MAX_OFFLINE_BYTES);
      sent.give(me.id, charged - sharesOf(bytes === TOO_BIG ? MAX_OFFLINE_BYTES : bytes.length));
      if (bytes === TOO_BIG) return json(res, 413, null);
      let body: unknown = null;
      try {
        body = JSON.parse(bytes.toString('utf8'));
      } catch {
        // (nothing that reads: no round)
      }
      const said = body as { id?: unknown; account?: unknown; at?: unknown; round?: unknown } | null;
      if (!said || typeof said !== 'object' || typeof said.account !== 'string') return json(res, 400, null);
      if (said.account !== me.id) return json(res, 409, null);
      const round = await offlineRound(said.round, me.id, (game) => rounds.sat(me.id, game));
      const { id, at } = said;
      if (!round || typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id) || !whole(at, 1, Number.MAX_SAFE_INTEGER)) return json(res, 400, null);
      rounds.keep(round, Math.min(at, now), id);
      json(res, 200, { ok: true });
    } finally {
      sending.delete(me.id);
    }
  }
}

export function usageHandler({ accounts, rounds }: { accounts: Accounts; rounds: Rounds }) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'GET') return json(res, 405, null);
    const me = await accounts.who(req.headers);
    if (!me) return json(res, 401, null);
    if (!me.admin) return json(res, 404, null);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const asked = url.searchParams;
    const among = AMONG.find((a) => a === (asked.get('among') ?? 'all'));
    if (url.pathname !== USAGE_PATH) {
      // A sitting's score sheet, by its id as the browser escaped it (one played offline is under its account's, `account/game`, `offlineRound`).
      let game = '';
      try {
        game = decodeURIComponent(url.pathname.slice(USAGE_PATH.length + 1));
      } catch {
        // (no id at all: no sitting's)
      }
      if (!among) return json(res, 400, null);
      const sheet = game ? rounds.sitting(game, among) : [];
      return sheet.length ? json(res, 200, sheet) : json(res, 404, null);
    }
    const zone = asked.get('zone') ?? 'UTC';
    const back = Number(asked.get('back') ?? 0);
    if (!isZone(zone) || !among || !whole(back, 0, MOST_BACK)) return json(res, 400, null);
    json(res, 200, { ...rounds.usage(zone, among, Date.now(), back), ...(asked.has('total') ? { total: rounds.total(among) } : {}) });
  };
}

/** `/logs/<this>`: every round kept. (No handle of anyone's: server/accounts.ts keeps the word.) */
const EVERYONE = 'everyone';
/** What a log is made of, for whoever reads one: under a name that is no handle's. */
const README_PATH = `${LOGS_PATH}/readme.md`;

export function logsHandler({ accounts, rounds }: { accounts: Accounts; rounds: Rounds }) {
  const readme = readFileSync(new URL('./logs.md', import.meta.url));
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'GET') return json(res, 405, null);
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname === README_PATH) return void res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' }).end(readme);
    const handle = pathname === LOGS_PATH ? null : handleOf(pathname.slice(LOGS_PATH.length + 1));
    if (handle === null && pathname !== LOGS_PATH) return json(res, 404, null);
    const me = await accounts.who(req.headers);
    if (!me) return json(res, 401, null);
    /** Whose rounds: the asker's own, someone's by their handle, or (null) everyone's. */
    const whose = handle === null ? me.id : handle === EVERYONE ? null : accounts.whose(handle)?.id;
    if (whose === undefined || (whose !== me.id && !me.admin)) return json(res, 404, null);
    // (Listed before anything is said: if that fails, it is an answer that failed, and says so.)
    const ids = rounds.logs(whose);
    // (Named, so that a browser saves it as a file of rounds and not as `logs`.)
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'content-disposition': 'attachment; filename="nertz-rounds.ndjson"' });
    /** Until `res` has room for more, or is closed: whichever comes, nothing is left listening for the other. */
    const room = (): Promise<void> =>
      new Promise((next) => {
        const done = (): void => {
          res.off('drain', done);
          res.off('close', done);
          next();
        };
        res.once('drain', done);
        res.once('close', done);
      });
    // A round at a time, each as the one before has gone out and the game has had its turn: however many there are, they
    // are neither all held at once nor in the way of anyone playing. Each is its own: one that cannot be read has a line
    // saying so (`{ round, error }`), and the rest come all the same.
    for (const id of ids) {
      if (res.destroyed) return;
      let line: string | null;
      try {
        line = rounds.logged(id, me.admin ? 'all' : me.id);
      } catch (err) {
        console.error('logs', id, err);
        line = JSON.stringify({ round: id, error: 'this round could not be read' });
      }
      if (line === null) continue;
      if (res.write(`${line}\n`)) await new Promise<void>((next) => setImmediate(next));
      else await room();
    }
    res.end();
  };
}
