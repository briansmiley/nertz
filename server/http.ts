// What every answer over HTTP has in common, written once: JSON out, a body in (no more of it than is wanted), whose
// request it is, what anything asked of one's own account must get past first (`preamble`), and a handler that may not
// be set up on this server, or may throw.
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { AS_HEADER, PEOPLE_PATH } from '../shared/paths';
import type { Account } from '../shared/types';
import type { Accounts } from './accounts';

/** Answers `status` with `body` as JSON, which no browser is to keep (and whatever else `headers` says). */
export const json = (res: ServerResponse, status: number, body: unknown, headers: OutgoingHttpHeaders = {}): void =>
  void res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }).end(JSON.stringify(body));

export const TOO_BIG = Symbol('too big');

/**
 * What a request carries: `TOO_BIG` for more than `max` bytes, said or sent. (A body may come with no size said: over
 * HTTP/2, or chunked, as Fly's proxy passes such a one on. It is read as far as `max`, like any other.)
 */
export async function readBytes(req: IncomingMessage, max: number): Promise<Buffer | typeof TOO_BIG> {
  if (Number(req.headers['content-length']) > max) return TOO_BIG;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) return TOO_BIG;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** The JSON a request carries (`readBytes`): null for none that reads, `TOO_BIG` for more than `max` bytes. */
export async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
  const bytes = await readBytes(req, max);
  return bytes === TOO_BIG ? TOO_BIG : jsonIn(bytes);
}

/** The JSON `bytes` are: null for none that reads. */
export function jsonIn(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

/** How long `readUpTo` waits for the whole of a body (Node's own limit is five minutes): a few sent slowly hold nothing up for long. */
export const READ_MS = 30_000;

/**
 * What a request carries, read as far as `max` bytes: past that, `TOO_BIG`, the rest let go as it comes and not kept.
 * (A body may come with no size said: over HTTP/2, or chunked, as Fly's proxy passes such a one on. Read to its end, not
 * cut off as `readBytes` cuts it, so that the sender hears the answer.) Not all come within `ms`: the request is cut off, and this fails.
 */
export const readUpTo = (req: IncomingMessage, max: number, ms = READ_MS): Promise<Buffer | typeof TOO_BIG> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const slow = setTimeout(() => req.destroy(new Error('the sender was too slow')), ms);
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= max) chunks.push(chunk);
      else chunks.length = 0;
    });
    req.once('end', () => (clearTimeout(slow), resolve(size > max ? TOO_BIG : Buffer.concat(chunks))));
    req.once('error', (err) => (clearTimeout(slow), reject(err)));
    req.once('close', () => (clearTimeout(slow), reject(new Error('the sender went away'))));
  });

/** Whose request it is, as far as a rate goes: Fly's word for it, which a client cannot forge; with none (not behind Fly), where the socket comes from. */
export const clientIp = (req: IncomingMessage): string => String(req.headers['fly-client-ip'] ?? req.socket.remoteAddress ?? '');

/**
 * FOR THIS RELEASE ONLY: the changes a window of the build before this (main's d004e57) asks for without saying whose it
 * is, which are then its cookie's, as they were there. (Deleting the account is none of them: such a window is to be loaded
 * again first.) With those windows gone this goes, and `named` with it.
 */
const unnamed = (method: string, path: string): boolean =>
  ['PUT /profile', 'PUT /profile/picture', 'DELETE /profile/picture', 'POST /stats'].includes(`${method} ${path}`) || (path.startsWith(`${PEOPLE_PATH}/`) && !path.startsWith(`${PEOPLE_PATH}/private/`));
/** Whether a request has said enough of whose window it is from: what is only read goes by the cookie alone. */
const named = (req: IncomingMessage): boolean =>
  req.headers[AS_HEADER] !== undefined || (req.method ?? 'GET') === 'GET' || unnamed(req.method!, new URL(req.url ?? '/', 'http://localhost').pathname);

/**
 * What anything asked of one's own account gets past before its handler does a thing, in this order: it is asked in a way
 * there is (405); a change comes from a page of ours (403: `home`, as Better Auth asks of its own); someone is signed in
 * (401, with the ways in); and that is whoever the window it comes from shows, as it says by `AS_HEADER` (401 too: that
 * window has not heard yet that someone else has signed in since, and asks who; a change that does not say whose it is
 * is nobody's). Then what it carries, no more than its handler wants (413), by when they may have signed out (401).
 */
export function preamble({ accounts, home }: { accounts: Pick<Accounts, 'session' | 'stands' | 'current' | 'ways'>; home: string | undefined }) {
  const nobody = (res: ServerResponse): null => (json(res, 401, { ways: accounts.ways }), null);
  /** Whether it is asked in one of the ways `allow` names, and if it is a change, from a page of ours: else it is answered. */
  function ours(req: IncomingMessage, res: ServerResponse, allow: readonly string[]): boolean {
    const method = req.method ?? 'GET';
    if (!allow.includes(method)) return (res.writeHead(405, { allow: allow.join(', ') }).end(), false);
    if (method !== 'GET' && (!home || req.headers.origin !== home)) return (json(res, 403, null), false);
    return true;
  }
  /** The signing in each request was let past by. */
  const by = new WeakMap<IncomingMessage, string>();
  /** `me`, who `req` was let past as, as they now are: null once the signing in it came by is over, or they are gone. Asked right before anything is written. */
  const still = (req: IncomingMessage, me: Account): Account | null => {
    const now = accounts.stands(by.get(req)) ? accounts.current(me.id) : null;
    return now && { ...me, ...now };
  };
  return {
    ours,
    still,
    /** The signing in `req` was let past by (`who`). */
    session: (req: IncomingMessage): string => by.get(req)!,
    /** Who asks, as their window has it too: null for a request that does not get this far, which is then answered. */
    async who(req: IncomingMessage, res: ServerResponse, allow: readonly string[]): Promise<Account | null> {
      if (!ours(req, res, allow)) return null;
      const as = await accounts.session(req.headers);
      const said = req.headers[AS_HEADER];
      if (!as || !named(req) || (said !== undefined && said !== as.account.id)) return nobody(res);
      by.set(req, as.session);
      return as.account;
    },
    /**
     * What a request carries, as `read` reads it (JSON, unless said), and `me` as they are once it has all come: null
     * for too much, or if they have signed out or are gone by then, which is then answered. What is done with it at once is done to an account there is.
     */
    async body<M extends Account | null, T = unknown>(req: IncomingMessage, res: ServerResponse, me: M, max: number, read?: (req: IncomingMessage, max: number) => Promise<T | typeof TOO_BIG>): Promise<{ said: T; me: M } | null> {
      const said = await (read ?? readJson)(req, max);
      if (said === TOO_BIG) return (json(res, 413, null), null); // (the rest of it let go as it comes: cut off, its sender would not hear this)
      const now = me && still(req, me);
      return me && !now ? nobody(res) : { said: said as T, me: now as M };
    },
    nobody,
  };
}

/** A handler threw: an answer (500, `body` as JSON), not a crash. One it had already begun is ended with that. */
export function failed(res: ServerResponse, body: unknown = null): void {
  if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * What `handler` answers. Not set up on this server (null): 404. If it throws (the database gone wrong, or closed
 * under us), `failed`, with `name` and why in the log.
 */
export function route(res: ServerResponse, name: string, handler: (() => Promise<void>) | null): void {
  if (!handler) return json(res, 404, null);
  handler().catch((err: unknown) => {
    console.error(name, err);
    failed(res);
  });
}
