// One's own profile, by one's cookie (server/accounts.ts): GET it, PUT a new name to go by, a handle of one's own (where
// one's page is), whether one's page is private, who one's Beacon pings, or one's deck style (any of them, together or not), DELETE the account; and at
// PICTURE_PATH, PUT a picture of oneself (the image itself, as the body), GET its original or DELETE it; and at PEOPLE_PATH, GET who
// one follows and who follows one, or at PEOPLE_PATH/<handle> PUT to follow whoever's page that is or DELETE to unfollow them; and at
// PUSH_PATH, GET the key a browser subscribes to pings with, PUT this browser to take one's pings, or DELETE it; and at VOUCH_PATH, PUT what says it is oneself (`vouch`), before, at PASSWORD_PATH, PUT one's password, or at EMAIL_PATH, PUT what changes one's address, a step at a time (`email`); and at SESSION_PATH, DELETE the signing in. With the
// account goes everything kept as theirs, their picture and who they follow too (and who follows them); the rounds they played and the reports they sent stay, as nobody's.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { EMAIL_PATH, PASSWORD_PATH, PEOPLE_PATH, PICTURE_PATH, PUSH_PATH, SESSION_PATH, VOUCH_PATH } from '../shared/paths';
import { cleanName, handleOf, parseDeckStyle } from '../shared/protocol';
import { BEACONS, PING_GAPS, type Account, type Beacon, type Change, type Crop, type Device, type Person } from '../shared/types';
import type { Accounts, NotAsked, NotSet, NotTaken } from './accounts';
import { json, preamble, readUpTo, TOO_BIG } from './http';
import { MAX_SENT_BYTES, pictureAt, type Pictures } from './pictures';
import { transaction, type Db } from './db';
import type { Reports } from './reports';
import type { Rounds } from './rounds';

/** All of it that can be changed, and room to spare. */
const MAX_BODY_BYTES = 1024;

/** The square asked for, `?crop=x,y,side`: undefined for none said, null for what is not one. */
function cropOf(said: string | null): Crop | null | undefined {
  if (said === null) return undefined;
  const [x = NaN, y = NaN, side = NaN] = said.split(',').map(Number);
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(side) && side > 0 ? { x, y, side } : null;
}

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
  /** Tells `account`, at whatever table they are, that `by` has just begun to follow them. */
  followed: (account: string, by: string) => void;
  /** The listed table someone is at just now (server/index.ts), if any. */
  tableOf?: (account: string) => string | null;
  /** The key a browser subscribes to pings with (server/beacon.ts): null where none are sent to browsers. */
  pushKey: string | null;
}

/** The longest a browser's address at its push service, or a key of its, is taken to be. */
const MAX_ENDPOINT = 1000;
const MAX_DEVICE_BYTES = 4096;
/** What a browser's keys are: a point on P-256, whole, and a secret of so many bytes at least. With any others a ping cannot be written to it. */
const P256DH_BYTES = 65;
const AUTH_BYTES = 16;

/** The push services browsers are reached at (Chrome and most others, Firefox, Safari, Edge), each by its host or what that ends in: the server writes to no other address it is given. */
const PUSH_HOSTS = ['fcm.googleapis.com', 'jmt17.google.com', '.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];
const pushHost = (url: URL): boolean => url.protocol === 'https:' && url.port === '' && PUSH_HOSTS.some((h) => (h.startsWith('.') ? url.hostname.endsWith(h) : url.hostname === h));

/** The browser a `PushSubscription` (as its `toJSON` gives it) is, or null for anything else: reached at a push service, with both its keys. */
export function deviceIn(said: unknown): Device | null {
  const { endpoint, keys } = (said ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null };
  const { p256dh, auth } = keys ?? {};
  const short = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ENDPOINT;
  if (!short(endpoint) || !short(p256dh) || !short(auth) || Buffer.from(p256dh, 'base64url').length !== P256DH_BYTES || Buffer.from(auth, 'base64url').length < AUTH_BYTES || !URL.canParse(endpoint) || !pushHost(new URL(endpoint))) return null;
  return { endpoint, p256dh, auth };
}

export function profileHandler({ db, accounts, rounds, reports, pictures, home, gone, changed, followed, tableOf, pushKey }: ProfileKeeping) {
  const { ours, who, still, session, body, nobody } = preamble({ accounts, home });
  const profile = (account: Account): Account => pushKey ? { ...account, bells: true } : account;
  /** The accounts a picture is being read or drawn for. */
  const drawing = new Set<string>();
  return async (req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => {
    // Signed out: a signing in of whoever the window says it is, and nobody else's (someone else's cookie by now is 401:
    // whoever it was is signed in here no more). The one it says (`of`: they may have signed in afresh since, and stay
    // so), else the cookie's. The cookie is left, good for nothing: told to forget it, a browser would forget whatever
    // cookie it had by the time it heard.
    if (path === SESSION_PATH) {
      const me = await who(req, res, ['DELETE']);
      if (!me) return;
      accounts.end(me.id, new URL(req.url ?? '/', 'http://localhost').searchParams.get('of') ?? session(req));
      return void res.writeHead(204, { 'cache-control': 'no-store' }).end();
    }
    if (path === PICTURE_PATH) return picture(req, res);
    if (path === PUSH_PATH) return push(req, res);
    if (path === VOUCH_PATH) return vouch(req, res);
    if (path === PASSWORD_PATH) return password(req, res);
    if (path === EMAIL_PATH) return email(req, res);
    if (path === PEOPLE_PATH || path.startsWith(`${PEOPLE_PATH}/`)) return people(req, res, path);
    // (Who is signed in, asked by a window to know whose it is: anyone may. Nobody is an answer, not a refusal, so a
    // guest's every page load does not log an error: the ways in there are. And whoever it is was here just now: they stay signed in from now.)
    if ((req.method ?? 'GET') === 'GET') {
      const { as, cookies } = await accounts.comeBack(req.headers);
      if (cookies.length) res.setHeader('set-cookie', cookies);
      return json(res, 200, as ? { ...profile(as.account), session: as.session, email: as.email } : { ways: accounts.ways });
    }
    const asker = await who(req, res, ['GET', 'PUT', 'DELETE']);
    if (!asker) return;
    if (req.method === 'PUT') {
      const sent = await body(req, res, asker, MAX_BODY_BYTES);
      if (!sent) return;
      const { said, me } = sent;
      // What is said is changed, and nothing else: a name, cleaned and not empty; a handle, in any case (kept in lower);
      // whether the page is private, yes or no; who one's Beacon pings; how far apart the pings one is sent are; one's deck style. A handle that is someone else's, or the site's, is 409, and then
      // nothing is changed. The one it had is free from then on, and its old links lead nowhere.
      const { name: raw, handle: asked, private: hidden, beacon, gap: apart, deckStyle: chosen, id } = (said ?? {}) as { name?: unknown; handle?: unknown; private?: unknown; beacon?: unknown; gap?: unknown; deckStyle?: unknown; id?: unknown };
      if (id !== undefined && id !== me.id) return void nobody(res); // (a window from before AS_HEADER says whose deck style it is so)
      const name = raw === undefined ? undefined : typeof raw === 'string' ? cleanName(raw) : '';
      const handle = asked === undefined ? undefined : typeof asked === 'string' ? handleOf(asked) : null;
      const deckStyle = chosen === undefined ? undefined : parseDeckStyle(chosen);
      const lit = (v: unknown): v is Beacon | undefined => v === undefined || BEACONS.some((b) => b === v);
      const gap = apart === undefined ? undefined : (PING_GAPS.find((g) => g === apart) ?? null);
      const shown = name !== undefined || handle !== undefined || hidden !== undefined;
      if (name === '' || handle === null || (hidden !== undefined && typeof hidden !== 'boolean') || !lit(beacon) || gap === null || deckStyle === null || (!shown && beacon === undefined && gap === undefined && deckStyle === undefined)) return json(res, 400, null);
      // (A name taken first can move the page too: to the name's, where the handle was only the one made for it.)
      if (handle !== undefined && !accounts.rehandle(me.id, handle)) return json(res, 409, null);
      const now: Account = { ...me, ...(handle !== undefined && { handle }) };
      if (name !== undefined) Object.assign(now, { name, handle: accounts.rename(me.id, name) });
      if (hidden !== undefined) (accounts.setPrivate(me.id, hidden), (now.private = hidden));
      if (deckStyle !== undefined) (accounts.setDeckStyle(me.id, deckStyle), (now.deckStyle = deckStyle));
      if (beacon !== undefined) (accounts.setBeacon(me.id, beacon), (now.beacon = beacon));
      if (gap !== undefined) (accounts.setGap(me.id, gap), (now.gap = gap));
      if (shown) changed(now); // (the tables keep nothing of an account's Beacon or deck style: a window tells its own the look of its cards)
      return json(res, 200, profile(now));
    }
    // All of it at once, or none; then the tables. (With its sessions gone, a cookie of theirs is nobody's, in whatever browser.)
    const { id } = asker;
    const had = transaction(db, () => {
      rounds?.forget(id);
      reports?.forget(id);
      const had = accounts.repicture(id, null);
      accounts.forget(id);
      return had;
    });
    pictures?.remove(had); // (after: a file gone with its row kept would be worse than one kept with its row gone)
    gone(id);
    res.writeHead(204, { 'cache-control': 'no-store' }).end();
  };

  /**
   * GET for the people, ?versus for your record against each whose page you can see. PUT a public handle to follow, DELETE it to unfollow. For a private
   * page only the follower has a way to undo it. Unfollowing is answered alike whether there was a follow or not.
   */
  async function people(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? 'GET';
    const at = path === PEOPLE_PATH ? null : path.slice(PEOPLE_PATH.length + 1);
    const me = await who(req, res, at === null ? ['GET'] : ['PUT', 'DELETE']);
    if (!me) return;
    // Two segments keep a bulk change distinct from following a player named "all" or "bells".
    const all = at === 'all/bells';
    const settingBell = method === 'PUT' && (all || at?.endsWith('/bell'));
    const handle = at === null || settingBell ? null : handleOf(at);
    const them = handle === null ? null : accounts.whose(handle);
    if (method === 'PUT' && !settingBell) {
      if (!them || (them.private && them.id !== me.id)) return json(res, 404, null);
      if (them.id === me.id) return json(res, 400, null);
      if (accounts.follow(me.id, them.id, true)) followed(them.id, me.id);
    }
    if (method === 'DELETE' && them) accounts.follow(me.id, them.id, false);
    const undo = method === 'DELETE' && at?.startsWith('private/') ? at.slice('private/'.length) : undefined;
    // Read the body before resolving the follow, so an unfollow or sign-out while it arrives wins.
    let bell: boolean | undefined;
    if (settingBell) {
      if (!pushKey) return json(res, 404, null);
      const sent = await body(req, res, me, MAX_BODY_BYTES);
      if (!sent) return;
      const choice = (sent.said as { bell?: unknown } | null)?.bell;
      if (typeof choice !== 'boolean') return json(res, 400, null);
      if (all) accounts.setAllBells(me.id, choice);
      else bell = choice;
    }
    const list = accounts.people(me.id, undo);
    if (bell !== undefined && at) {
      const target = at.slice(0, -'/bell'.length);
      const publicHandle = handleOf(target);
      const person = list.find((p) => p.following && (p.handle ? p.handle === publicHandle : p.unfollow && `private/${p.unfollow}` === target));
      if (!person || !accounts.setBell(me.id, person.id, bell)) return json(res, 404, null);
      person.bell = bell;
    }
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    if (method === 'GET' && query.has('versus')) {
      const byId = rounds && list.some((p) => p.handle) ? rounds.comparisons(me.id) : null;
      const results = list.flatMap(({ id, handle }) => handle && byId ? [{ handle, ...(byId.get(id) ?? { contested: 0, won: 0, tied: 0 }) }] : []);
      return json(res, 200, results);
    }
    const known = list.map((person) => ({ ...person, bell: pushKey ? person.bell : undefined, table: (person.handle && tableOf?.(person.id)) || null }));
    const people: Person[] = known.map(({ id, ...person }) => person);
    json(res, 200, people);
  }

  /** What came of a step in changing how one signs in: done, 204; else why not, as `said`. */
  function answer(res: ServerResponse, said: NotAsked | NotTaken | NotSet | null): void {
    if (said) return json(res, { bad: 400, wrong: 400, spent: 403, lapsed: 403, enough: 429, unsent: 502 }[said], { said });
    res.writeHead(204, { 'cache-control': 'no-store' }).end();
  }

  /** What is PUT by whoever is signed in, and which signing in of theirs it is: null, and answered, for none. */
  async function put(req: IncomingMessage, res: ServerResponse): Promise<{ as: { account: Account; session: string }; said: Record<string, unknown> } | null> {
    const asker = await who(req, res, ['PUT']);
    const sent = asker && (await body(req, res, asker, MAX_BODY_BYTES));
    return sent && { as: { account: sent.me, session: session(req) }, said: (sent.said ?? {}) as Record<string, unknown> };
  }
  function text(v: unknown): v is string | undefined {
    return v === undefined || typeof v === 'string';
  }

  /** That it is them (server/accounts.ts `vouch`): `{ change, password }` says the one they have; `{ change }` has a code sent to their address, and `{ code }` says it. */
  async function vouch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sent = await put(req, res);
    if (!sent) return;
    const { as, said: { change: asked, password, code } } = sent;
    const { byPassword, send, byCode } = accounts.vouch;
    if (typeof code === 'string') return answer(res, await byCode(as, code));
    const change = (['email', 'password'] satisfies Change[]).find((c) => c === asked);
    if (!change || code !== undefined || !text(password)) return answer(res, 'bad');
    answer(res, await (password === undefined ? send(as, change) : byPassword(as, change, password)));
  }

  /** Another address to sign in with, once vouched for (server/accounts.ts `changeEmail`): `{ email }` has a code sent to it, and `{ email, code }` changes it. */
  async function email(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sent = await put(req, res);
    if (!sent) return;
    const { as, said: { email, code } } = sent;
    if (typeof email !== 'string' || !text(code)) return answer(res, 'bad');
    const { ask, take } = accounts.changeEmail;
    answer(res, await (code === undefined ? ask(as, req.headers, email) : take(as, req.headers, email, code)));
  }

  /** A password set (server/accounts.ts `setPassword`). */
  async function password(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sent = await put(req, res);
    if (!sent) return;
    const { as, said: { password } } = sent;
    answer(res, typeof password === 'string' ? await accounts.setPassword(as, password) : 'bad');
  }

  /**
   * GET the key a browser subscribes to pings with, for anyone (404 where none are sent to browsers). PUT a browser's
   * subscription, signed in: it takes your pings from now on, for as long as you are signed in there. DELETE one, by its
   * `endpoint` and whose pings it took (`of`): it takes no more of them (whoever asks: only the browser itself knows
   * where it is reached). PUT one with the address it had (`was`): the same browser, which its push service has moved; it
   * takes the pings it took, of whoever it did, and if it took none (or they have signed out), 404.
   */
  async function push(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    const ways = ['GET', 'PUT', 'DELETE'];
    if (pushKey === null) return json(res, 404, null);
    // (Moved by its service worker, which cannot know whose window is open, if any: it says only which browser it was.)
    const by = method === 'PUT' && !new URL(req.url ?? '/', 'http://localhost').searchParams.has('moved') ? await who(req, res, ways) : null;
    if (by === null && (res.headersSent || !ours(req, res, ways))) return;
    if (method === 'GET') return json(res, 200, { key: pushKey });
    const sent = await body(req, res, by, MAX_DEVICE_BYTES);
    if (!sent) return;
    const { endpoint, of, was } = (sent.said ?? {}) as { endpoint?: unknown; of?: unknown; was?: unknown };
    if (method === 'DELETE') {
      if (typeof endpoint !== 'string' || typeof of !== 'string') return json(res, 400, null);
      accounts.unsubscribe(of, endpoint);
      return void res.writeHead(204).end();
    }
    const device = deviceIn(sent.said);
    if (!device) return json(res, 400, null);
    if (sent.me) accounts.subscribe({ account: sent.me, session: session(req) }, device);
    else if (typeof was !== 'string' || !accounts.resubscribe(was, device)) return json(res, 404, null);
    res.writeHead(204).end();
  }

  /**
   * PUT a picture of yourself, with the square of it to show (`cropOf`), or with no body another square of the one you
   * have, or DELETE yours: answered with your profile as it now is. Which one another square is of is said (`?of=`, its
   * address): no longer the one you have (changed in another window), it is 409, and the one you have stays. GET: its
   * original, which nobody else is ever given. One picture of an account's is taken at a time, and so many of
   * everyone's (server/pictures.ts): past that it is to be sent again (429), and is not read.
   */
  async function picture(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    if (!pictures) return json(res, 404, null);
    // (Whose it is, before any of it is read: from nobody, none is. Too big by its own say, it is not read either.)
    const asker = await who(req, res, ['GET', 'PUT', 'DELETE']);
    if (!asker) return;
    if (method === 'GET') {
      // (The one it is asked of by its address, if that is said: not whatever picture the one signed in by now has.)
      const of = new URL(req.url ?? '/', 'http://localhost').searchParams.get('of');
      const had = asker.picture && (of === null || of === asker.picture) && pictureAt(asker.picture);
      return had ? pictures.serveOriginal(had, req, res) : json(res, 404, null);
    }
    if (method !== 'PUT') return repicture(req, res, asker);
    const leave = drawing.has(asker.id) ? null : pictures.place();
    if (!leave) return json(res, 429, null);
    drawing.add(asker.id);
    try {
      await repicture(req, res, asker);
    } finally {
      drawing.delete(asker.id);
      leave();
    }
  }

  /** Another picture for `asker`, or none, as they ask. */
  async function repicture(req: IncomingMessage, res: ServerResponse, asker: Account): Promise<void> {
    if (!pictures) return;
    const method = req.method;
    const read = async (): Promise<Buffer | null | typeof TOO_BIG> => (method !== 'PUT' ? null : Number(req.headers['content-length']) > MAX_SENT_BYTES ? TOO_BIG : readUpTo(req, MAX_SENT_BYTES));
    const came = await body(req, res, asker, MAX_SENT_BYTES, read);
    if (!came) return;
    const { said: sent, me } = came;
    const had = me.picture && pictureAt(me.picture);
    const asked = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const crop = cropOf(asked.get('crop'));
    const recut = sent?.length === 0;
    if (recut && asked.get('of') !== me.picture) return json(res, 409, null);
    const id = !sent || crop === null ? null : sent.length ? await pictures.put(sent, crop) : had && crop ? await pictures.recut(had, crop) : null;
    let unused = id; // the new one, until the account has it; then the one it had
    try {
      // (Asked again: they may have signed out, or the account gone, while the picture was drawn, or have another picture than the one cut.)
      const now = still(req, me);
      if (!now) return void nobody(res);
      if (recut && now.picture !== me.picture) return json(res, 409, null);
      if (method === 'PUT' && !id) return json(res, 400, null);
      unused = accounts.repicture(me.id, id);
    } finally {
      pictures.remove(unused);
    }
    const now: Account = { ...me, ...accounts.current(me.id) };
    changed(now);
    json(res, 200, profile(now));
  }
}
