// The whole backend: one Node process, every room in memory. HTTP serves the
// built client (when dist/ exists), /healthz, the home page's list of /tables (and whether one table is there, /tables/<code>), signing in (/api/auth: server/accounts.ts), one's own profile and who one follows (/profile: server/profile.ts), records (/stats: server/stats.ts), real games written down (/real: server/real.ts), the rounds one played as they were played (/logs, the same), and for an admin how much the game is played (/usage, the same);
// websockets on /ws carry the game. What outlives the process is in one database (server/db.ts), if there is one: the game runs without.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import { buildIn } from '../shared/build';
import { AUTH_PATH, DEV_AS_PATH, EMAIL_PATH, FEEDBACK_PATH, HEALTHZ_PATH, LOGS_PATH, PASSWORD_PATH, PEOPLE_PATH, PICTURE_PATH, PICTURES_PATH, PROFILE_PATH, PUSH_PATH, REAL_PATH, SESSION_PATH, STATS_PATH, TABLES_PATH, USAGE_PATH, VOUCH_PATH, WS_PATH } from '../shared/paths';
import { CLOSE_OVER, CLOSE_UPDATE, handleOf, HEAR_MS, isRoomCode, MAX_MESSAGE_BYTES, PACKED, randomRoomCode, RECORD_LEVELS, toWire, type ServerMsg } from '../shared/protocol';
import { RECORD_AMONG, type Account, type Health, type OpenTables } from '../shared/types';
import { accountsFromEnv, currentProfiles, openAccounts, type AccountsOptions, type SignIn } from './accounts';
import { profileHandler } from './profile';
import { realHandler } from './real';
import { byPush, openBeacon, pushFromEnv, type Calling, type Push, type PushOptions } from './beacon';
import { openPictures } from './pictures';
import { givePasswords, isSeeded, seed, writeReal } from './seed';
import { dataFromEnv, openDb, transaction } from './db';
import { sweepAccounts } from './forget';
import { openReports } from './reports';
import { openRounds } from './rounds';
import { logsHandler, statsHandler, usageHandler } from './stats';
import { addressKey, feedbackHandler, type FeedbackOptions } from './feedback';
import { guard } from './guard';
import { clientIp, failed, json, route } from './http';
import { bucket, windowed } from './limit';
import { testing } from './aids';
import { KEPT, Room, type Conn, type Kept, type RoomOptions } from './room';
import { seatAt, type Tables } from './seat';

const ROOM_TTL_MS = 10 * 60_000; // a room with no connections lives this long
const LOBBY_TTL_MS = 60_000; // ...unless it never dealt a round: an abandoned lobby holds nothing worth keeping
const SWEEP_MS = 60_000;
const KEEP_MS = 30_000; // a changed table is kept this often (see `keep`)
const UPDATE_MS = 500; // stopping for an update, the server stays this long after closing its sockets, for the windows to hear why
const HEARTBEAT_MS = 30_000;
const MAX_ROOMS = 2000;
const TABLES_PER_ADDRESS = 30; // tables one address may open in any ROOM_TTL_MS: so, about as many as it can have left behind at once
const MAX_LISTED = 20; // tables on the home page's list: those opened last
const LIST_AFTER_MS = 8000; // a new table is listed only once it has been open this long: its host's time to make it private first
const MAX_BUFFERED_BYTES = 1 << 20; // a client this far behind on snapshots is dropped
const RATE_PER_SECOND = 60; // sustained messages per connection; far above what a hand can do
// The burst has to hold a whole table joining voice at once: to each of five others an offer and a
// dozen or two candidates, on top of the reports of a card being carried. (At 3 seconds of 40 a table of six could
// run a connection out of allowance in the middle of setting voice up: it was closed, and a pair was left deaf.)
const RATE_BURST_SECONDS = 10;
/** The most a request about signing in may carry. */
const MAX_AUTH_BODY_BYTES = 16 << 10;
/** Close code (policy violation) for a connection that floods the server. */
export const CLOSE_FLOOD = 1008;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

export interface NertzServer {
  port: number;
  /** Whether rounds are kept: a database was asked for, and opened. */
  kept: boolean;
  /** Whether anyone can sign in: accounts were asked for, and opened. */
  accounts: boolean;
  rooms: Map<string, Room>;
  /** Deletes rooms that have had no connections for their TTL (shorter for a table that never dealt). Runs on a timer; exposed for tests. */
  sweep(now?: number): void;
  /** Keeps every table that has changed since it was last kept, as it is now. Runs on a timer; exposed for tests. */
  keep(): void;
  /**
   * Before `close`, when the server is to be started anew (a deploy): every round stands still (`Room.halt`), every
   * window is shown that and told why as its socket is closed (`CLOSE_UPDATE`), and every table is kept, for the
   * server that starts next on the same database to bring back.
   */
  update(): void;
  close(): Promise<void>;
}

export interface ServerOptions {
  /** 0 picks a free port. */
  port?: number;
  /** Directory holding the built client. */
  dist?: string;
  /** Messages per second one connection may sustain before it is closed. */
  rate?: number;
  /** The longest a Nertz call waits to reach the others' windows (see `RoomOptions.hearMs`). Defaults to HEAR_MS. */
  hearMs?: number;
  /** What a player may change a table by (see `RoomOptions.changes`): a test that floods on purpose raises it. */
  changes?: RoomOptions['changes'];
  /** How every table deals a round (see `RoomOptions.deal`): the engine's, unless a test rigs the hands. */
  deal?: RoomOptions['deal'];
  /** Where bug reports are passed on to (server/feedback.ts): defaults to what the environment says. They are kept in the database, if there is one. */
  feedback?: FeedbackOptions;
  /** The database's file (server/db.ts), or ':memory:': what outlives the process is kept there. Without one, nothing is kept. */
  data?: string | null;
  /** How people sign in (server/accounts.ts). Without it, or without a database, nobody can. */
  accounts?: AccountsOptions | null;
  /** How long a new table stays off the home page's list (ms). Defaults to LIST_AFTER_MS. */
  listAfterMs?: number;
  /** The keys pings to browsers are signed with (server/beacon.ts). Without them, or without accounts, none are sent. */
  push?: PushOptions | null;
  /** How a ping goes to a browser (server/beacon.ts): signed with `push`'s keys, unless a test sends them its own way. */
  pings?: Push;
  /** How long whoever is to be pinged waits to be (server/beacon.ts `PING_WAIT_MS`, unless said): a test waits for nothing. */
  pingWaitMs?: number;
  /** Tables one address may open in any ten minutes before it is refused another. Defaults to TABLES_PER_ADDRESS; with testing on, no limit. */
  tablesPerAddress?: number;
}

/**
 * This server is deployed for trying things out: staging or a pull request's preview, both deployed with `TESTING=1`
 * (.github/workflows/deploy.yml, preview.yml), as production never is. Not local development, whose .env may say so too.
 */
export const deployedForTesting = (env: NodeJS.ProcessEnv = process.env): boolean => env.TESTING === '1' && env.NODE_ENV === 'production';

/** Where `/dev/as/<handle>?to=<path>` goes once signed in: `to`, a path on this site (never another's), else home. */
export function landing(req: IncomingMessage): string {
  const to = new URL(req.url ?? '/', 'http://localhost').searchParams.get('to') ?? '';
  return /^\/(?![/\\])/.test(to) && !/[\\\s]/.test(to) ? to : '/';
}

/**
 * The page `/dev/as/<handle>?among=<which>&level=<level>` answers with, which keeps those as the rounds a record is over in this browser
 * (client/Profile.tsx `useOver`) and goes on to `to`: null where neither is asked for. Anything that is no such choice is not kept.
 */
function choosing(req: IncomingMessage, to: string): string | null {
  const asked = new URL(req.url ?? '/', 'http://localhost').searchParams;
  const kept = [
    ['nertz.among', RECORD_AMONG.find((a) => a === asked.get('among'))],
    ['nertz.level', RECORD_LEVELS.find((l) => l === asked.get('level'))],
  ].filter(([, v]) => v);
  if (!kept.length) return null;
  const said = (v: unknown): string => JSON.stringify(v).replaceAll('<', '\\u003c');
  return `<!doctype html><script>try { for (const [k, v] of ${said(kept)}) localStorage.setItem(k, v) } finally { location.replace(${said(to)}) }</script>`;
}

/** A request to a server in local development (any NODE_ENV but production), addressed to this machine by name: never one deployed. */
export const localDev = (req: IncomingMessage, env: NodeJS.ProcessEnv = process.env): boolean =>
  env.NODE_ENV !== 'production' && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host ?? '');

export async function startServer(options: ServerOptions = {}): Promise<NertzServer> {
  const dist = resolve(options.dist ?? fileURLToPath(new URL('../dist', import.meta.url)));
  const rate = options.rate ?? RATE_PER_SECOND;
  const hearMs = options.hearMs ?? HEAR_MS;
  const listAfterMs = options.listAfterMs ?? LIST_AFTER_MS;
  /** The build of the client this server serves (shared/build.ts), as its page says: none with no client built. */
  const build = pageBuild(dist);
  const rooms = new Map<string, Room>();
  const newer = new Set<string>(); // codes held by tables from a newer server, left on the volume for it
  const idleSince = new Map<Room, number>();
  const forget = (room: Room): void => {
    if (rooms.get(room.code) === room) rooms.delete(room.code);
    idleSince.delete(room);
    room.close(); // its deal or grace timer must not outlive it
    unkeep(room.code);
  };

  /** Call when a connection has gone from `room`: forget it at once if nobody is seated, else start its idle clock. */
  const released = (room: Room): void => {
    if (room.connected > 0) return;
    if (room.empty) {
      forget(room);
    } else if (!idleSince.has(room)) {
      idleSince.set(room, Date.now());
    }
  };

  /** A table code nobody holds. Only the server hands out codes, so two tables can never share one. */
  const freshCode = (): string => {
    for (;;) {
      const code = randomRoomCode();
      if (!rooms.has(code) && !newer.has(code)) return code;
    }
  };

  /** Does `what` to each of `these`: what goes wrong at one table is said in the log, and is that table's alone. */
  const atEach = (these: Iterable<Room>, what: (room: Room) => void): void => {
    for (const room of these) guard(`table ${room.code}`, () => what(room));
  };

  const sweep = (now = Date.now()): void => {
    // (A signing in that runs out says nothing as it does: looked for here.)
    lapse();
    accounts?.tidy();
    const idle = [...idleSince].filter(([room, since]) => now - since >= (room.phase === 'lobby' ? LOBBY_TTL_MS : ROOM_TTL_MS));
    atEach(idle.map(([room]) => room), forget);
  };

  // ---------------------------------------------------------------- http

  /** Screenshots and pictures are files beside the database (nowhere, for a database in memory). */
  const file = options.data;
  const dir = file && file !== ':memory:' ? dirname(file) : null;
  // The game needs none of what is kept: whatever goes wrong opening it (a volume that cannot be written, a file that
  // is no database) is said in the log, and the game runs without.
  const db = await attempt('nothing is kept: the database could not be opened', () => (file ? openDb(file) : null));
  const pictures = dir ? openPictures(join(dir, 'pictures')) : null;
  // Before anyone can sign in or put up a picture. A newer build may keep accounts or pictures elsewhere.
  if (db && !db.newer) {
    guard('forgetting deleted accounts', () => sweepAccounts(db));
    if (pictures) {
      guard('tidying pictures', () => {
        const kept = db.prepare('select picture from profile where picture is not null').all() as { picture: string }[];
        pictures.tidy(new Set(kept.map((p) => p.picture)));
      });
    }
  }
  const rounds = db && openRounds(db);
  /** Where a page of ours is served from: only a socket opened from there is signed in as anyone (a page of some other site's, in a browser of someone signed in here, opens one as a guest). */
  const home = options.accounts?.url;
  const reports = db && openReports(db, { dir: dir ? join(dir, 'reports') : null });
  // (Pictures of reports passed on before they were let go, or given up on: let go at boot, out of the game's way.)
  void reports?.tidy();
  const accounts = await attempt('accounts are off: they could not be opened', () => (db && options.accounts ? openAccounts(db, options.accounts, pictures) : null));
  const signIn = accounts ? 'open' : options.accounts && file ? 'failed' : 'off';
  // Staging's made-up accounts (server/seed.ts), beside everyone real: made afresh at each boot (`SEED=1`, which only
  // staging is deployed with: .github/workflows/deploy.yml). Every preview starts from a copy of them. The game runs without them.
  if (process.env.SEED === '1' && db && accounts && pictures) {
    await seed(db, pictures).then(
      (main) => console.log(`seeded: sign in as Main at ${DEV_AS_PATH}/${main}`),
      (err: unknown) => console.error('the seed failed', err),
    );
  } else if (deployedForTesting() && db && accounts) {
    // A preview's are its copy of staging's, every password taken out: theirs given back, as on staging.
    await givePasswords(db).catch((err: unknown) => console.error('the made-up accounts have no password', err));
  }
  const feedback = feedbackHandler(options.feedback, { reports, who: accounts?.who, build });
  const stats = accounts && rounds && statsHandler({ accounts, rounds, home });
  const usage = accounts && rounds && usageHandler({ accounts, rounds });
  const logs = accounts && rounds && logsHandler({ accounts, rounds });
  const real = accounts && rounds && realHandler({ accounts, rounds, home });
  /**
   * Who each open socket is signed in as: what its cookie said as it opened, until that signing in is over (signed out, run
   * out, or the account gone), and then nobody. `over` tells the socket that it is.
   */
  const signed = new Map<WebSocket, SignIn & { over: () => void }>();
  /** Whether a signing in still stands. With accounts off just now, nobody can ask, nor sign out: a table brought back keeps whose hands are whose. */
  const stands = (session: string | undefined): boolean => !accounts || accounts.stands(session);
  /** An account is gone: its sockets are nobody's from now on, and so is whoever sits at a table as it. */
  const gone = (account: string): void => {
    lapse();
    atEach(rooms.values(), (room) => room.forgetAccount(account));
  };
  /** Some signing in may be over: every socket and every seat (whoever has it here or away) of one that is, is nobody's from now on. */
  const lapse = (): void => {
    for (const [ws, as] of signed) if (!stands(as.session)) (signed.delete(ws), guard('a signing out', as.over));
    atEach(rooms.values(), (room) => room.lapse());
  };
  accounts?.onEnded(lapse);
  /** An account has changed (its page made private, its picture): its sockets are it as it now is, and so is whoever sits at a table as it. */
  const changed = (account: Account): void => {
    for (const as of signed.values()) if (as.account.id === account.id) as.account = account;
    atEach(rooms.values(), (room) => room.reaccount(account));
  };
  /** A table anyone may see listed (`/tables`): someone at it just now, not private, and not just opened (its host may be about to make it private). */
  const listed = (room: Room, now = Date.now()): boolean => room.connected > 0 && !room.unlisted && now - room.openedAt >= listAfterMs;
  /** The listed table someone is at just now, if they are at one: whoever follows them, or they follow, may go to it. */
  const tableOf = (account: string): string | null => [...rooms.values()].find((room) => listed(room) && room.hasHere(account))?.code ?? null;
  const pushKey = options.push?.publicKey ?? null;
  const profile = db && accounts && home ? profileHandler({ db, accounts, rounds, reports, pictures, home, gone, changed, tableOf, pushKey }) : null;
  // (Nowhere to send a ping without the keys: then there is no Beacon, and nothing of it is shown.)
  const pings = options.pings ?? (options.push ? byPush(options.push) : null);
  /** The tables followers may be called to just now (server/beacon.ts): on the home page's list, each with whoever they may be called by. */
  const calling = (): Calling[] => [...rooms.values()].flatMap((room) => (listed(room) ? [{ code: room.code, callers: room.callers(), present: (id: string) => !!room.present(id) }] : []));
  /** Whether someone is at any table just now (server/beacon.ts sets nothing right for them). */
  const here = (account: string): boolean => [...rooms.values()].some((room) => !!room.present(account));
  const beacon = accounts && home && pings ? openBeacon({ accounts, push: pings, tables: calling, here, wait: options.pingWaitMs }) : null;
  /**
   * Someone signed in has come to a table: their followers are pinged if they may be called to it (`Room.calls`), and
   * for a table just opened only once it would be on the home page's list, its host's time to make it private first.
   */
  const came: RoomOptions['came'] = beacon
    ? (room, account) => {
        const call = (): void => {
          if (rooms.get(room.code) === room && room.calls(account) !== null) beacon.ping(account);
        };
        setTimeout(() => guard('a beacon', call), Math.max(0, room.openedAt + listAfterMs - Date.now())).unref();
      }
    : undefined;
  // A changed table is kept every KEEP_MS, between rounds too, until forgotten. A change of visibility or of an
  // account at it cannot wait, nor can a round just scored: first the record, then the sheet.
  const kept = db && { put: db.prepare('insert or replace into room (code, kept) values (?, ?)'), drop: db.prepare('delete from room where code = ?') };
  /** Stopping for an update (`update`): no socket is taken any more, so a window that tries again at once waits for the server that starts next. And the tables are kept with who is in voice (`Room.kept`). */
  let updating = false;
  /** The `rev` each table was last kept at. */
  const keptAt = new WeakMap<Room, number>();
  // A failed write can cost a round even if the next one works. Say so until the next boot. Nothing about
  // keeping a game, including finding out that we can't, should take the game down with it.
  let database: Health['database'] = db ? 'open' : file ? 'failed' : 'off';
  const writing = (what: string, write: () => void): void => {
    if (!guard(what, write)) database = 'lost';
  };
  const unkeep = (code: string): void => writing('forgetting a kept table', () => void kept?.drop.run(code));
  /** Writes `these`, or every changed table, together. Only a write that went through counts. */
  const keep = (these: Iterable<Room> = rooms.values()): void => {
    if (!db || !kept) return;
    writing('keeping the tables', () => {
      const written: Room[] = [];
      transaction(db, () => {
        for (const room of these) {
          if (!updating && keptAt.get(room) === room.rev) continue; // (who is in voice, kept as it stops, is no part of `rev`)
          writing(`table ${room.code}`, () => {
            kept.put.run(room.code, JSON.stringify(room.kept(updating)));
            written.push(room);
          });
        }
      });
      for (const room of written) keptAt.set(room, room.rev);
    });
  };
  /** What every table is told to do with a round that has ended. */
  const record: RoomOptions['record'] = (round) => {
    if (!rounds) return;
    writing('keeping a round', () => rounds.keep(round));
  };
  const tableOptions: RoomOptions = { stands, hearMs, deal: options.deal, record, keep: (room) => keep([room]), came, ...(options.changes && { changes: options.changes }) };
  // The tables the server before this one kept are back, with nobody at them yet: each is forgotten like any table
  // nobody comes back to. An older one with no upgrade goes. A newer one stays untouched, its code taken too.
  // Each account at one is as it is now, and they are kept again so, at once: an account
  // gone or made private after its table was last kept (by a server that then died) is not kept as it was.
  const current = accounts?.current ?? (db ? currentProfiles(db) : undefined);
  for (const { code, kept: was } of (db?.prepare('select code, kept from room').all() ?? []) as { code: string; kept: string }[]) {
    const room = await attempt(`table ${code} could not be brought back`, () => {
      const table = JSON.parse(was) as Kept;
      if (Number.isInteger(table.v) && table.v > KEPT) {
        newer.add(code);
        return null;
      }
      return Room.restored(table, tableOptions, current);
    });
    if (!room) {
      if (!newer.has(code)) unkeep(code);
      continue;
    }
    room.lapse(); // (signed out, or run out, since it was kept)
    rooms.set(code, room);
    idleSince.set(room, Date.now());
  }
  if (newer.size) console.warn(`${newer.size} table${newer.size === 1 ? '' : 's'} from a newer server left alone`);
  keep(rooms.values());
  const http = createServer((req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (path === HEALTHZ_PATH) {
        const games = [...rooms.values()].filter((room) => room.connected > 0 && room.phase !== 'lobby').length;
        // Fly routes by the status: a non-200 cuts off the only machine, including anyone sitting back down.
        // The deploy reads the body instead. An open SQLite connection can still write to a file that is gone.
        if (database === 'open' && (db?.isOpen === false || (file && dir && !existsSync(file)))) database = 'lost';
        const ok = (database === 'open' || database === 'off') && signIn !== 'failed';
        const health: Health = { ok, database, accounts: signIn, rooms: rooms.size, connections: wss.clients.size, games, kept: KEPT, testing: testing(), build };
        json(res, 200, health);
      } else if (path === TABLES_PATH) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', allow: 'GET, HEAD' });
          return void res.end('Method not allowed');
        }
        // Only tables someone is at just now: one left behind is kept for a while for whoever was there, not for anyone else.
        // Nor a private one, nor one just opened (its host may be about to make it private).
        const now = Date.now();
        const open = [...rooms.values()].filter((room) => listed(room, now));
        const body: OpenTables = {
          open: open.length,
          tables: open
            .sort((a, b) => b.openedAt - a.openedAt) // (never by what happens at them: the list would change its order as it is read)
            .slice(0, MAX_LISTED)
            .map((room) => room.summary()),
        };
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
      } else if (path.startsWith(`${TABLES_PATH}/`)) {
        // Whether table <code> is there to join, as an invite link to it arrives: exactly what joining it would find, and
        // nothing more. A private one is there too: its link lets anyone in, so a join under any name says as much.
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', allow: 'GET, HEAD' });
          return void res.end('Method not allowed');
        }
        const code = path.slice(TABLES_PATH.length + 1).toUpperCase();
        json(res, isRoomCode(code) && tables.find(code) ? 200 : 404, null);
      } else if (path === STATS_PATH || path.startsWith(`${STATS_PATH}/`)) {
        // A round played offline, sent where none can be kept just now (the database did not open, say): not refused, which
        // its browser would take as for good and drop it (client/record.ts), but put off, for the browser to send again.
        if (!stats && req.method === 'POST' && path === STATS_PATH) return json(res, 503, null);
        route(res, 'stats', stats ? () => stats(req, res) : null);
      } else if (path === USAGE_PATH || path.startsWith(`${USAGE_PATH}/`)) {
        route(res, 'usage', usage ? () => usage(req, res) : null);
      } else if (path === LOGS_PATH || path.startsWith(`${LOGS_PATH}/`)) {
        route(res, 'logs', logs ? () => logs(req, res) : null);
      } else if (path === REAL_PATH || path.startsWith(`${REAL_PATH}/`)) {
        route(res, 'real', real ? () => real(req, res) : null);
      } else if (path.startsWith(`${PICTURES_PATH}/`)) {
        if (!pictures) return void res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
        pictures.serve(path, req, res);
      } else if (path === PROFILE_PATH || path === PICTURE_PATH || path === PUSH_PATH || path === VOUCH_PATH || path === PASSWORD_PATH || path === EMAIL_PATH || path === SESSION_PATH || path === PEOPLE_PATH || path.startsWith(`${PEOPLE_PATH}/`)) {
        route(res, 'profile', profile ? () => profile(req, res, path) : null);
      } else if (path === FEEDBACK_PATH) {
        feedback.handle(req, res).catch(() => failed(res, { ok: false }));
      } else if (path.startsWith(`${DEV_AS_PATH}/`)) {
        // Signing in as someone, for trying things out with the accounts server/seed.ts makes: in local development (never
        // with NODE_ENV production, which every deploy has: Dockerfile), asked for on this machine, as anyone; on staging or
        // a preview, whose address anyone may have, only as one of those made-up accounts, never anyone real. Never on production.
        const handle = handleOf(path.slice(DEV_AS_PATH.length + 1));
        const allowed = localDev(req) || (deployedForTesting() && !!handle && isSeeded(accounts?.whose(handle)?.id ?? ''));
        if (!accounts || !handle || !allowed) return json(res, 404, null);
        const as = accounts.whose(handle);
        if (rounds && as) writeReal(rounds, as, Number(new URL(req.url ?? '/', 'http://localhost').searchParams.get('real')));
        accounts
          .signInAs(handle)
          .then((cookies) => {
            if (!cookies) return json(res, 404, null);
            const to = landing(req);
            const page = choosing(req, to);
            const headers = { 'set-cookie': cookies, 'cache-control': 'no-store' };
            if (page) res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' }).end(page);
            else res.writeHead(302, { ...headers, location: to }).end();
          })
          .catch(() => failed(res));
      } else if (path.startsWith(`${AUTH_PATH}/`)) {
        // With no accounts set up there is nothing here: the client takes the 404 to mean nobody can sign in.
        if (!accounts) return json(res, 404, null);
        // What is said here is a few hundred bytes. Better Auth would read a body of any size: one too big, or of no stated size, is not read at all.
        const stated = req.headers['content-length'];
        const body = req.method !== 'GET' && req.method !== 'HEAD';
        if (body && (stated === undefined ? req.headers['transfer-encoding'] !== undefined : !(Number(stated) <= MAX_AUTH_BODY_BYTES))) {
          return void res.writeHead(413, { 'content-type': 'application/json', connection: 'close' }).end('null');
        }
        accounts.handle(req, res).catch(() => failed(res));
      } else {
        serveStatic(dist, path, req, res);
      }
    } catch {
      if (!res.headersSent) res.writeHead(400, { 'content-type': 'text/plain' });
      res.end('Bad request');
    }
  });

  // ---------------------------------------------------------------- websockets

  // Snapshots are compressed on the line (permessage-deflate, which every browser asks for), each against the ones
  // before it: all but what changed since the last is a few bytes. What that costs is memory, per socket at a table:
  // about 130 KB for the window of 16 KB (a ten-seat snapshot, packed, is about 12) and the tables over it, and nothing
  // kept for what a window says (each of its messages on its own).
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: { serverMaxWindowBits: 14, clientNoContextTakeover: true, zlibDeflateOptions: { memLevel: 7 } } });
  const alive = new WeakSet<WebSocket>();
  /** When the heartbeat's ping went out to each socket that has not answered it yet (ms, this process's clock). */
  const pinged = new WeakMap<WebSocket, number>();

  http.on('upgrade', (req, socket, head) => {
    if (updating || req.url?.split('?')[0] !== WS_PATH) return socket.destroy();
    const packed = new URLSearchParams(req.url.split('?')[1]).has(PACKED);
    const from = addressKey(clientIp(req));
    const open = (as: SignIn | null): void => wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, as, packed, from));
    // Who a socket is signed in as is what its cookie says as it opens, until that signing in is over (`signed`).
    if (!accounts || !req.headers.cookie || req.headers.origin !== home) return open(null);
    const gone = (): void => void socket.destroy(); // (a socket that fails while we ask must not be an error nobody listens for)
    socket.on('error', gone);
    void accounts.session(req.headers).then((as) => {
      socket.off('error', gone);
      open(as);
    });
  });

  /** The tables, as a connection comes to them (server/seat.ts). */
  const tables: Tables = {
    find: (code) => rooms.get(code),
    open: () => (rooms.size >= MAX_ROOMS ? 'The server is full. Try again later.' : new Room(freshCode(), tableOptions)),
    taken: (room) => {
      rooms.set(room.code, room);
      idleSince.delete(room);
    },
    released,
  };
  // A socket that opens a table, starts a round and closes leaves it behind for whoever was there, each time as someone
  // new: so an address opens only so many in the time one is kept (an IPv6 address by its /64), and is refused the next.
  // (Not with testing on, where every `?screen=` link opens a table.)
  const opened = windowed<string>(options.tablesPerAddress ?? (testing() ? Infinity : TABLES_PER_ADDRESS), ROOM_TTL_MS);
  /** The tables, as a connection from the address `from` comes to them. (One the server is too full to open is not counted.) */
  const tablesFor = (from: string): Tables => ({
    ...tables,
    open: () => {
      if (opened.full(from)) return 'That is a lot of tables. Try again in a few minutes.';
      const room = tables.open();
      if (typeof room !== 'string') opened.count(from);
      return room;
    },
  });

  wss.on('connection', (ws: WebSocket, as: SignIn | null, packed: boolean, from: string) => {
    alive.add(ws);
    // A few seconds of burst, then `rate` messages per second. One that floods is closed, and nothing more it says is heard.
    const allowance = bucket(rate * RATE_BURST_SECONDS, rate);
    let flooded = false;

    const send = (msg: ServerMsg): void => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) return ws.terminate();
      ws.send(toWire(msg, packed));
    };
    /** ws.close throws on a reason over 123 bytes, so the reason is cut to fit (whole characters only). */
    const over = (reason: string): void => {
      let fit = reason;
      while (Buffer.byteLength(fit) > 123) fit = [...fit].slice(0, -1).join('');
      ws.close(CLOSE_OVER, fit);
    };
    const conn: Conn = {
      send,
      close: over,
      signed: () => {
        const as = signed.get(ws);
        return as && stands(as.session) ? { ...as.account, session: as.session } : null;
      },
    };
    /** Where it sits, and where what it says goes. The socket closed: the seat is kept for a reconnect (`detach`). */
    const seat = seatAt(conn, tablesFor(from));
    /** Which build the server serves, and who this socket is signed in as: said as it opens, and again once that is over. */
    const welcome = (): void => send({ t: 'welcome', build, as: signed.get(ws)?.account.id ?? null });
    if (as) signed.set(ws, { ...as, over: welcome });
    welcome();

    ws.on('pong', () => {
      alive.add(ws);
      // (The round trip of the heartbeat's ping, for the log of a round they are playing: server/roundlog.ts `lag`.)
      const at = pinged.get(ws);
      pinged.delete(ws);
      if (at !== undefined) guard('a pong', () => seat.room?.lagged(conn, Math.round(performance.now() - at)));
    });
    ws.on('error', () => {}); // e.g. an oversized frame; 'close' follows and does the cleanup
    ws.on('close', () => (signed.delete(ws), guard("a socket's close", seat.detach)));
    ws.on('message', (data, isBinary) => {
      if ((flooded ||= !allowance.take())) return ws.close(CLOSE_FLOOD, 'Too many messages'); // the client reconnects and resumes its seat
      alive.add(ws); // (anything it sends says it is there, as a pong does)
      guard('a message', () => {
        if (updating) return; // (the tables are kept as they stood: nothing said after that moves them)
        seat.hear(isBinary ? null : data.toString());
      });
    });
  });

  // Browsers answer pings automatically; a socket that missed a whole interval is dead (laptop lid, lost wifi).
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      guard('the heartbeat', () => {
        if (!alive.has(ws)) return ws.terminate();
        alive.delete(ws);
        pinged.set(ws, performance.now());
        ws.ping();
      });
    }
  }, HEARTBEAT_MS);
  const sweeper = setInterval(() => guard('the sweep', sweep), SWEEP_MS);
  const keeper = setInterval(() => keep(), KEEP_MS);
  heartbeat.unref();
  sweeper.unref();
  keeper.unref();

  const update = (): void => {
    updating = true;
    clearInterval(keeper); // (kept below for the last time, with everyone still here)
    atEach(rooms.values(), (room) => (room.halt(), room.flush()));
    keep(rooms.values());
    for (const ws of wss.clients) ws.close(CLOSE_UPDATE);
  };

  const close = (): Promise<void> =>
    new Promise((done) => {
      clearInterval(heartbeat);
      clearInterval(sweeper);
      clearInterval(keeper);
      const delivered = feedback.close();
      for (const ws of wss.clients) ws.terminate();
      for (const room of rooms.values()) room.close();
      wss.close();
      http.close(() => void delivered.then(() => (db?.close(), done())));
      http.closeAllConnections();
    });

  return new Promise((ready, failed) => {
    http.once('error', failed);
    http.listen(options.port ?? 8787, () => {
      const address = http.address();
      ready({ port: typeof address === 'object' && address ? address.port : 0, kept: !!rounds, accounts: !!accounts, rooms, sweep, keep: () => keep(), update, close });
    });
  });
}

/** What `open` gives; or, if it fails, null, with `what` and the error in the log. */
async function attempt<T>(what: string, open: () => T | Promise<T>): Promise<T | null> {
  try {
    return await open();
  } catch (err) {
    console.error(what, err);
    return null;
  }
}

/** What the environment asks to be kept, how people are to sign in, and the keys for pings to their browsers: said in the log where it asks for half of it. */
function fromEnv(): Pick<ServerOptions, 'data' | 'accounts' | 'push'> {
  const data = dataFromEnv();
  const accounts = accountsFromEnv();
  if (!('missing' in accounts)) {
    if (!data) console.warn('accounts are off: DATA_DIR not set');
    return { data, accounts, push: pushFromEnv() };
  }
  // Some of it set and some not: somebody meant to. (None of it: nobody did, and there is nothing to say.)
  if (accounts.asked) console.warn(`accounts are off: ${accounts.missing.join(', ')} not set`);
  return { data, accounts: null };
}

/** The build whose page is in `dist` (as the server starts: a build is not changed under one that runs), or null with no page there. */
function pageBuild(dist: string): string | null {
  try {
    return buildIn(readFileSync(join(dist, 'index.html'), 'utf8'));
  } catch {
    return null;
  }
}

/** Serves the built client, falling back to index.html for app routes (anything without a file extension). */
function serveStatic(dist: string, path: string, req: IncomingMessage, res: ServerResponse): void {
  const text = (status: number, body: string): void => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(body);
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') return text(405, 'Method not allowed');
  const isFile = (f: string): boolean => {
    try {
      return statSync(f).isFile();
    } catch {
      return false; // missing, or a path fs refuses (e.g. a NUL byte)
    }
  };
  let file = join(dist, path); // join normalises any '..'; the prefix check below is the actual guard
  if (!file.startsWith(dist + sep) || !isFile(file)) {
    if (extname(path)) return text(404, 'Not found');
    file = join(dist, 'index.html');
    if (!isFile(file)) return text(404, 'Client not built. Run `npm run build`, or use `npm run dev` and open http://localhost:5173.');
  }
  // Vite fingerprints everything under assets/, and the back pictures are asked for by their issue (`?v=`, in
  // client/cards/Face.tsx): those keep. index.html must always be fresh.
  const keeps = ['assets', join('cards', 'backs')].some((dir) => file.startsWith(join(dist, dir) + sep));
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'cache-control': keeps ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') return void res.end();
  createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res);
}

// Run when executed directly (`tsx server/index.ts`), not when imported by tests.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await startServer({ port: Number(process.env.PORT) || 8787, ...fromEnv() });
  const hasClient = existsSync(fileURLToPath(new URL('../dist/index.html', import.meta.url)));
  console.log(`nertz server on http://localhost:${server.port}${hasClient ? '' : ' (websocket only: no dist/ build)'}${server.kept ? `, keeping rounds${server.accounts ? ' and accounts' : ''}` : ''}`);
  // Stopped to be started anew (a deploy): the tables are kept, and the windows have a moment to be told before their sockets are cut.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => (guard('stopping for an update', server.update), void setTimeout(() => void server.close().then(() => process.exit(0)), UPDATE_MS)));
}
