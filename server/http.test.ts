import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientIp, failed, json, readBytes, readJson, readUpTo, route, TOO_BIG } from './http';

let server: ReturnType<typeof createServer> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  server?.closeAllConnections();
  await new Promise((done) => (server ? server.close(done) : done(null)));
  server = undefined;
});

/** A server that answers every request with `handle`: where to ask it. */
async function serve(handle: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  server = createServer(handle);
  await new Promise<void>((ready) => server!.listen(0, ready)); // (on every address, as the game's server listens: a port of its own among those)
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A body sent a piece at a time, with no size said. */
const pieces = (...parts: string[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const p of parts) controller.enqueue(new TextEncoder().encode(p));
      controller.close();
    },
  });
const chunked = (...parts: string[]): RequestInit => ({ method: 'POST', body: pieces(...parts), duplex: 'half' }) as RequestInit;

describe('an answer as JSON', () => {
  it('is the status, the body as JSON, and not for a browser to keep', async () => {
    const at = await serve((_req, res) => json(res, 401, { ways: ['email'] }));
    const res = await fetch(at);
    expect([res.status, res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual([401, 'application/json', 'no-store']);
    expect(await res.json()).toEqual({ ways: ['email'] });
  });

  it('says nothing as null, and whatever else it is told to in its headers', async () => {
    const at = await serve((_req, res) => json(res, 413, null, { connection: 'close' }));
    const res = await fetch(at);
    expect([res.status, res.headers.get('connection'), res.headers.get('cache-control'), await res.text()]).toEqual([413, 'close', 'no-store', 'null']);
  });
});

describe('what a request carries', () => {
  /** What `read` makes of each request sent to it, in turn. */
  async function reading(read: (req: IncomingMessage) => Promise<unknown>): Promise<{ at: string; got: unknown[] }> {
    const got: unknown[] = [];
    const at = await serve((req, res) => void read(req).then((v) => (got.push(v), res.end('ok'))));
    return { at, got };
  }

  it('readBytes: all of it, up to as much as is wanted', async () => {
    const { at, got } = await reading((req) => readBytes(req, 5));
    await fetch(at, { method: 'POST', body: 'hello' });
    await fetch(at, chunked('he', 'llo'));
    await fetch(at);
    expect(got.map(String)).toEqual(['hello', 'hello', '']);
  });

  it('readBytes: too big for more than that, said or sent', async () => {
    const { at, got } = await reading((req) => readBytes(req, 5));
    await fetch(at, { method: 'POST', body: 'hello!' }); // (said)
    await fetch(at, chunked('hel', 'lo!', ' and more')).catch(() => null); // (sent, with no size said: not read to its end)
    expect(got).toEqual([TOO_BIG, TOO_BIG]);
  });

  it('readJson: what it says; nothing for what does not read; too big for too much', async () => {
    const { at, got } = await reading((req) => readJson(req, 20));
    await fetch(at, { method: 'POST', body: '{"name":"Ada"}' });
    await fetch(at, { method: 'POST', body: 'null' });
    await fetch(at, { method: 'POST', body: '{"name":' });
    await fetch(at, { method: 'POST' });
    await fetch(at, { method: 'POST', body: JSON.stringify({ name: 'A'.repeat(30) }) });
    expect(got).toEqual([{ name: 'Ada' }, null, null, null, TOO_BIG]);
  });

  it('readUpTo: all of it, up to as much as is wanted', async () => {
    const { at, got } = await reading((req) => readUpTo(req, 5));
    await fetch(at, { method: 'POST', body: 'hello' });
    await fetch(at, chunked('he', 'llo'));
    expect(got.map(String)).toEqual(['hello', 'hello']);
  });

  it('readUpTo: too big for more than that, read to its end all the same, so that the sender hears the answer', async () => {
    const { at, got } = await reading((req) => readUpTo(req, 5));
    const res = await fetch(at, chunked('hel', 'lo!', ' and a good deal more'));
    expect([res.status, await res.text()]).toEqual([200, 'ok']);
    expect(got).toEqual([TOO_BIG]);
  });

  it('readUpTo: a body that does not all come in time is cut off, and the read fails', async () => {
    const { at, got } = await reading((req) => readUpTo(req, 100, 50).catch((e: Error) => e.message));
    const r = request(at, { method: 'POST', headers: { 'content-length': 10 } });
    const cut = new Promise((done) => r.once('error', done));
    r.write('hel'); // (and the rest never)
    await cut;
    await vi.waitFor(() => expect(got).toEqual(['the sender was too slow']));
  });
});

describe('whose request it is', () => {
  const req = (headers: Record<string, string>, remoteAddress?: string) => ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage;
  it("is Fly's word for it, where there is one", () => {
    expect(clientIp(req({ 'fly-client-ip': '203.0.113.7' }, '10.0.0.1'))).toBe('203.0.113.7');
  });
  it('is where the socket comes from, with none; and nobody, with neither', () => {
    expect(clientIp(req({}, '10.0.0.1'))).toBe('10.0.0.1');
    expect(clientIp(req({ 'x-forwarded-for': '203.0.113.7' }, '10.0.0.1'))).toBe('10.0.0.1'); // (anyone can say that)
    expect(clientIp(req({}))).toBe('');
  });
});

describe('a handler that may not be there, or may throw', () => {
  const ask = async (at: string): Promise<[number, string | null, string]> => {
    const res = await fetch(at);
    return [res.status, res.headers.get('content-type'), await res.text()];
  };

  it('answers what the handler does', async () => {
    const at = await serve((_req, res) => route(res, 'stats', async () => json(res, 200, { rounds: 3 })));
    expect(await ask(at)).toEqual([200, 'application/json', '{"rounds":3}']);
  });

  it('is a 404 where it is not set up on this server', async () => {
    const at = await serve((_req, res) => route(res, 'stats', null));
    const res = await fetch(at);
    expect([res.status, res.headers.get('cache-control'), await res.text()]).toEqual([404, 'no-store', 'null']);
  });

  it('is a 500, with its name and why in the log, where the handler throws: an answer, not a crash', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const why = new Error('the database is closed');
    const at = await serve((_req, res) => route(res, 'usage', async () => Promise.reject(why)));
    expect(await ask(at)).toEqual([500, 'application/json', 'null']);
    expect(log).toHaveBeenCalledWith('usage', why);
    expect(await ask(at)).toEqual([500, 'application/json', 'null']); // (and the server is still there)
  });

  it('ends an answer the handler had begun before it threw', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const at = await serve((_req, res) =>
      route(res, 'profile', async () => {
        res.writeHead(200, { 'content-type': 'text/plain' }).write('so far, ');
        throw new Error('then it went wrong');
      }),
    );
    expect(await ask(at)).toEqual([200, 'text/plain', 'so far, null']);
  });

  it('failed: a 500 saying what it is told to', async () => {
    const at = await serve((_req, res) => failed(res, { ok: false }));
    expect(await ask(at)).toEqual([500, 'application/json', '{"ok":false}']);
  });
});
