// One's own profile, by one's cookie (server/accounts.ts): GET it, PUT a new name to go by, a handle of one's own (where
// one's page is), or whether one's page is private (any of them, together or not), DELETE the account; and at
// PICTURE_PATH, PUT a picture of oneself (the image itself, as the body) or DELETE it; and at PEOPLE_PATH, GET who
// one follows and who follows one, or at PEOPLE_PATH/<handle> PUT to follow whoever's page that is or DELETE to unfollow them; and at
// PUSH_PATH, GET the key a browser subscribes to pings with, PUT this browser to take one's pings, or DELETE it. With the
// account goes everything kept as theirs, their picture and who they follow too (and who follows them); the rounds they played and the reports they sent stay, as nobody's.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PEOPLE_PATH, PICTURE_PATH, PUSH_PATH } from '../shared/paths';
import { cleanName, handleOf } from '../shared/protocol';
import { BEACONS, type Account, type Beacon, type Device, type Person } from '../shared/types';
import type { Accounts } from './accounts';
import { json, readJson, readUpTo, TOO_BIG } from './http';
import { MAX_SENT_BYTES, type Pictures } from './pictures';
import { transaction, type Db } from './db';
import type { Reports } from './reports';
import type { Rounds } from './rounds';

/** A name, and room to spare. */
const MAX_BODY_BYTES = 1024;

export interface ProfileKeeping {
  db: Db;
  accounts: Accounts;
  rounds: Rounds | null;
  reports: Reports | null;
  /** Where pictures of people are kept. Without it (a database in memory), nobody can put one up. */
  pictures: Pictures | null;
  /** Where a page of ours is served from: a change is taken only from there (as Better Auth asks of its own). */
  home: string;
  /** Tells every table that an account is gone: anyone at one signed in as it plays on as nobody's. */
  gone: (account: string) => void;
  /** Tells every table what an account now is: its page made private or not, its picture put up or taken down. */
  changed: (account: Account) => void;
  /** The listed table someone is at just now (server/index.ts), if any. */
  tableOf?: (account: string) => string | null;
  /** The key a browser subscribes to pings with (server/beacon.ts): null where none are sent to browsers. */
  pushKey: string | null;
}

/** The longest a browser's address at its push service, or a key of its, is taken to be. */
const MAX_ENDPOINT = 1000;
const MAX_DEVICE_BYTES = 4096;

/** The browser a `PushSubscription` (as its `toJSON` gives it) is, or null for anything else: reached over https, with both its keys. */
export function deviceIn(said: unknown): Device | null {
  const { endpoint, keys } = (said ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null };
  const { p256dh, auth } = keys ?? {};
  const short = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ENDPOINT;
  if (!short(endpoint) || !short(p256dh) || !short(auth) || !URL.canParse(endpoint) || new URL(endpoint).protocol !== 'https:') return null;
  return { endpoint, p256dh, auth };
}

export function profileHandler({ db, accounts, rounds, reports, pictures, home, gone, changed, tableOf, pushKey }: ProfileKeeping) {
  return async (req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => {
    const method = req.method ?? 'GET';
    if (path === PICTURE_PATH) return picture(req, res);
    if (path === PUSH_PATH) return push(req, res);
    if (path === PEOPLE_PATH || path.startsWith(`${PEOPLE_PATH}/`)) return people(req, res, path);
    if (method !== 'GET' && method !== 'PUT' && method !== 'DELETE') return void res.writeHead(405, { allow: 'GET, PUT, DELETE' }).end();
    if (method !== 'GET' && req.headers.origin !== home) return json(res, 403, null);
    const said = method === 'PUT' ? await readJson(req, MAX_BODY_BYTES) : null;
    if (said === TOO_BIG) return void res.writeHead(413, { connection: 'close' }).end();
    const me = await accounts.who(req.headers);
    // (Nobody: and the ways in there are. Asked who is signed in, that is an answer, not a refusal, so a guest's every
    // page load does not log an error; anything else asked of nobody is refused.)
    if (!me) return json(res, method === 'GET' ? 200 : 401, { ways: accounts.ways });
    if (method === 'GET') return json(res, 200, me);
    if (method === 'PUT') {
      // What is said is changed, and nothing else: a name, cleaned and not empty; a handle, in any case (kept in lower);
      // whether the page is private, yes or no; who their Beacon pings; whether pings come to their address (only where
      // the server sends any), or by Discord DM (only once they have linked their Discord). A handle that is someone else's, or the site's, is 409, and then
      // nothing is changed. The one it had is free from then on, and its old links lead nowhere.
      const { name: raw, handle: asked, private: hidden, beacon, pingEmail, pingDiscord } = (said ?? {}) as { name?: unknown; handle?: unknown; private?: unknown; beacon?: unknown; pingEmail?: unknown; pingDiscord?: unknown };
      const name = raw === undefined ? undefined : typeof raw === 'string' ? cleanName(raw) : '';
      const handle = asked === undefined ? undefined : typeof asked === 'string' ? handleOf(asked) : null;
      const lit = (v: unknown): v is Beacon | undefined => v === undefined || BEACONS.some((b) => b === v);
      const mailed = (v: unknown): v is boolean | undefined => v === undefined || (typeof v === 'boolean' && me.pingEmail !== null);
      const written = (v: unknown): v is boolean | undefined => v === undefined || (typeof v === 'boolean' && !!me.discord?.linked);
      if (name === '' || handle === null || (hidden !== undefined && typeof hidden !== 'boolean') || !lit(beacon) || !mailed(pingEmail) || !written(pingDiscord)) return json(res, 400, null);
      if (name === undefined && handle === undefined && hidden === undefined && beacon === undefined && pingEmail === undefined && pingDiscord === undefined) return json(res, 400, null);
      // (A name taken first can move the page too: to the name's, where the handle was only the one made for it.)
      if (handle !== undefined && !accounts.rehandle(me.id, handle)) return json(res, 409, null);
      const now: Account = { ...me, ...(handle !== undefined && { handle }) };
      if (name !== undefined) Object.assign(now, { name, handle: accounts.rename(me.id, name) });
      if (hidden !== undefined) (accounts.setPrivate(me.id, hidden), (now.private = hidden));
      if (beacon !== undefined) (accounts.setBeacon(me.id, beacon), (now.beacon = beacon));
      if (pingEmail !== undefined) (accounts.setPingEmail(me.id, pingEmail), (now.pingEmail = pingEmail));
      if (pingDiscord !== undefined && now.discord) (accounts.setPingDiscord(me.id, pingDiscord), (now.discord = { ...now.discord, pings: pingDiscord ? 'on' : 'off' }));
      changed(now);
      return json(res, 200, now);
    }
    // All of it at once, or none; then the tables, and the cookies that forget them in this browser. (With the profile
    // gone their cookie is nobody's already: signing out only tidies it away.)
    const had = transaction(db, () => {
      rounds?.forget(me.id);
      reports?.forget(me.id);
      const had = accounts.repicture(me.id, null);
      accounts.forget(me.id);
      return had;
    });
    pictures?.remove(had); // (after: a file gone with its row kept would be worse than one kept with its row gone)
    gone(me.id);
    const forgotten = await accounts.signOut(req.headers).catch((err: unknown) => (console.error('profile: signing out a deleted account', err), []));
    res.writeHead(204, { 'cache-control': 'no-store', 'set-cookie': forgotten }).end();
  };

  /**
   * GET who you follow and who follows you (with you against each one, for a page that is not theirs alone); PUT
   * someone's handle (in any case) to follow them, DELETE it to unfollow them: answered with them all as they now are. Only someone whose page you can see is anyone to follow: a handle that is nobody's, or a
   * private page's, is 404, as at `/stats/<handle>`; your own, 400. Unfollowing is answered alike whoever the handle is.
   */
  async function people(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? 'GET';
    const at = path === PEOPLE_PATH ? null : path.slice(PEOPLE_PATH.length + 1);
    if (at === null ? method !== 'GET' : method !== 'PUT' && method !== 'DELETE') return void res.writeHead(405, { allow: at === null ? 'GET' : 'PUT, DELETE' }).end();
    if (method !== 'GET' && req.headers.origin !== home) return json(res, 403, null);
    const me = await accounts.who(req.headers);
    if (!me) return json(res, 401, { ways: accounts.ways });
    const handle = at === null ? null : handleOf(at);
    const them = handle === null ? null : accounts.whose(handle);
    if (method === 'PUT') {
      if (!them || (them.private && them.id !== me.id)) return json(res, 404, null);
      if (them.id === me.id) return json(res, 400, null);
      accounts.follow(me.id, them.id, true);
    }
    if (method === 'DELETE' && them) accounts.follow(me.id, them.id, false);
    const known: Person[] = accounts.people(me.id).map(({ id, name, handle, picture, following, follower }) => ({ name, handle, picture, versus: handle && rounds ? rounds.versus(me.id, id) : null, table: (handle && tableOf?.(id)) || null, following, follower }));
    json(res, 200, known);
  }

  /**
   * GET the key a browser subscribes to pings with, for anyone (404 where none are sent to browsers). PUT a browser's
   * subscription, signed in: it takes your pings from now on. DELETE one, by its `endpoint`: it takes no more (whoever
   * asks: only the browser itself knows where it is reached).
   */
  async function push(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'PUT' && method !== 'DELETE') return void res.writeHead(405, { allow: 'GET, PUT, DELETE' }).end();
    if (pushKey === null) return json(res, 404, null);
    if (method === 'GET') return json(res, 200, { key: pushKey });
    if (req.headers.origin !== home) return json(res, 403, null);
    const said = await readJson(req, MAX_DEVICE_BYTES);
    if (said === TOO_BIG) return void res.writeHead(413, { connection: 'close' }).end();
    if (method === 'DELETE') {
      const endpoint = (said as { endpoint?: unknown } | null)?.endpoint;
      if (typeof endpoint !== 'string') return json(res, 400, null);
      accounts.unsubscribe(endpoint);
      return void res.writeHead(204).end();
    }
    const device = deviceIn(said);
    if (!device) return json(res, 400, null);
    const me = await accounts.who(req.headers);
    if (!me) return json(res, 401, { ways: accounts.ways });
    accounts.subscribe(me.id, device);
    res.writeHead(204).end();
  }

  /** PUT a picture of yourself, or DELETE yours: answered with your profile as it now is. */
  async function picture(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    if (method !== 'PUT' && method !== 'DELETE') return void res.writeHead(405, { allow: 'PUT, DELETE' }).end();
    if (req.headers.origin !== home) return json(res, 403, null);
    if (!pictures) return json(res, 404, null);
    // (Whose it is, before any of it is read: from nobody, none is. Too big by its own say, it is not read either.)
    const me = await accounts.who(req.headers);
    if (!me) return json(res, 401, { ways: accounts.ways });
    const said = Number(req.headers['content-length']) > MAX_SENT_BYTES;
    const sent = method !== 'PUT' ? null : said ? TOO_BIG : await readUpTo(req, MAX_SENT_BYTES);
    if (sent === TOO_BIG) return void res.writeHead(413, { connection: 'close' }).end();
    const id = sent ? await pictures.put(sent) : null;
    if (method === 'PUT' && !id) return json(res, 400, null);
    // (Asked again: the account may have gone while the picture was drawn. Then it is not kept.)
    if (!(await accounts.who(req.headers))) return (pictures.remove(id), json(res, 401, { ways: accounts.ways }));
    pictures.remove(accounts.repicture(me.id, id));
    const now = await accounts.who(req.headers);
    if (now) changed(now);
    json(res, 200, now);
  }
}
