import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startServer, type NertzServer } from './index';
import { PERF_LOG_MAX_BYTES, type PerfLog } from '../shared/perf';
import { ACCOUNTS, ADA, BOB, Browser, fakeGoogle } from './testkit';

let server: NertzServer | undefined;
let dir: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  server = dir = undefined;
});

const KEY = 'a-key-to-read-the-logs';
const KEYED = { headers: { authorization: `Bearer ${KEY}` } };

const LOG: PerfLog = {
  host: 'nertz-pr-246.fly.dev',
  device: { ua: 'iPhone', dpr: 3, w: 390, h: 844, cores: 6 },
  at: 1795800000000,
  ms: 2000,
  frames: [0, 16.7, 33.4, 120.1],
  events: [
    { t: 0, k: 'conn', effectiveType: '4g', downlink: 10, rtt: 50 },
    { t: 5, k: 'msg', type: 'state', bytes: 4200, ms: 6.1 },
    { t: 7, k: 'status', at: 'play' },
    { t: 9, k: 'ping', ms: 62 },
    { t: 700, k: 'silent', ms: 6400 },
    { t: 900, k: 'drop', why: 'lost' },
    { t: 1900, k: 'back', ms: 1000 },
  ],
  summary: { fps: 58.2, low: 31, frames: 4, net: { ping: { min: 62, avg: 62, max: 62 }, reconnects: 1, silentMs: 6400 } },
};

describe('perf logs', () => {
  it('a data directory that cannot be written starts the game all the same, keeping nothing', async () => {
    dir = mkdtempSync(join(tmpdir(), 'nertz-perf-'));
    writeFileSync(join(dir, 'file'), 'a file where the data directory should be');
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    server = await startServer({ port: 0, dist: '/nonexistent', data: join(dir, 'file', 'nertz.db') });
    expect(server.kept).toBe(false);
    expect(said).toHaveBeenCalledWith('nothing is kept: the database could not be opened', expect.anything());
    expect(said).toHaveBeenCalledWith('frame-rate logs are off: their directory could not be made', expect.anything());
    expect((await fetch(`http://localhost:${server.port}/healthz`)).status).toBe(200);
    said.mockRestore();
  });

  it('a log posted is kept and read back, listed newest first by its summary; what is not a log is refused', async () => {
    vi.stubEnv('PERF_LOGS_KEY', KEY);
    dir = mkdtempSync(join(tmpdir(), 'nertz-perf-'));
    server = await startServer({ port: 0, data: join(dir, 'nertz.db') });
    const at = (p: string, init?: RequestInit) => fetch(`http://localhost:${server!.port}${p}`, { ...KEYED, ...init });
    const post = (body: unknown) => at('/perf-logs', { method: 'POST', body: JSON.stringify(body) });

    const first = (await (await post(LOG)).json()) as { ok: boolean; id: string };
    expect(first.ok).toBe(true);
    const second = (await (await post({ ...LOG, summary: { ...LOG.summary, fps: 40, low: 12 } })).json()) as { id: string };

    const list = (await (await at('/perf-logs')).json()) as { id: string; host: string; summary: PerfLog['summary'] }[];
    expect(list.map((l) => l.id)).toEqual([second.id, first.id]);
    expect(list[1]).toMatchObject({ host: 'nertz-pr-246.fly.dev', summary: LOG.summary, device: 'iPhone' });

    const back = (await (await at(`/perf-logs/${first.id}`)).json()) as PerfLog & { received: number };
    expect(back.frames).toEqual(LOG.frames);
    expect(back.events).toEqual(LOG.events);
    expect(typeof back.received).toBe('number');

    expect((await post({ frames: 'no' })).status).toBe(400);
    expect((await at('/perf-logs', { method: 'POST', body: 'not json' })).status).toBe(400);
    expect((await at('/perf-logs/../nertz.db')).status).toBe(404);
    expect((await at('/perf-logs/1795800000000-deadbeef')).status).toBe(404);
  });

  it('the list carries only what it shows, clipped; one too big is heard as such; a post counts toward the rate before it is read', async () => {
    vi.stubEnv('PERF_LOGS_KEY', KEY);
    dir = mkdtempSync(join(tmpdir(), 'nertz-perf-'));
    server = await startServer({ port: 0, data: join(dir, 'nertz.db') });
    const at = (p: string, init?: RequestInit) => fetch(`http://localhost:${server!.port}${p}`, { ...KEYED, ...init });
    const post = (body: string) => at('/perf-logs', { method: 'POST', body });
    const long = 'x'.repeat(5000);

    expect((await post(JSON.stringify({ ...LOG, host: long, device: { ...LOG.device, ua: long }, summary: { ...LOG.summary, more: long } }))).status).toBe(200);
    expect((await post(JSON.stringify({ ...LOG, device: { ua: { more: long } } }))).status).toBe(200);
    const list = (await (await at('/perf-logs')).json()) as unknown[];
    expect(list).toHaveLength(2);
    expect(list).toEqual(
      expect.arrayContaining([
        { id: expect.any(String), received: expect.any(Number), host: 'x'.repeat(300), ms: LOG.ms, summary: LOG.summary, device: 'x'.repeat(300) },
        { id: expect.any(String), received: expect.any(Number), host: LOG.host, ms: LOG.ms, summary: LOG.summary, device: '' },
      ]),
    );
    expect((await post(JSON.stringify({ ...LOG, summary: { fps: 60, low: 60 } }))).status).toBe(400);

    expect((await post('x'.repeat(PERF_LOG_MAX_BYTES + 1))).status).toBe(413);
    // (Twenty in ten minutes, whatever they were: what was refused counts as much as what was kept.)
    for (let i = 4; i < 20; i++) expect((await post('{}')).status).toBe(400);
    expect((await post(JSON.stringify(LOG))).status).toBe(429);
  });

  it('anyone may post one; only the key, or an admin signed in, reads them back: to anyone else there are none', async () => {
    fakeGoogle();
    vi.stubEnv('PERF_LOGS_KEY', KEY);
    dir = mkdtempSync(join(tmpdir(), 'nertz-perf-'));
    server = await startServer({ port: 0, data: join(dir, 'nertz.db'), accounts: { ...ACCOUNTS, admins: [ADA.email] } });
    const at = (p: string, init?: RequestInit) => fetch(`http://localhost:${server!.port}${p}`, init);
    const posted = await at('/perf-logs', { method: 'POST', body: JSON.stringify(LOG) });
    expect(posted.status).toBe(200);
    const { id } = (await posted.json()) as { id: string };
    const paths = ['/perf-logs', `/perf-logs/${id}`];

    for (const p of paths) {
      expect((await at(p)).status).toBe(404);
      expect((await at(p, { method: 'HEAD' })).status).toBe(404);
      expect((await at(p, { headers: { authorization: 'Bearer wrong' } })).status).toBe(404);
      expect((await at(p, { headers: { authorization: `Bearer ${KEY}x` } })).status).toBe(404);
      expect((await at(p, { headers: { authorization: KEY } })).status).toBe(404);
      expect((await at(p, KEYED)).status).toBe(200);
    }
    const [ada, bob] = [new Browser(server.port), new Browser(server.port)];
    await ada.signIn(ADA);
    await bob.signIn(BOB);
    for (const p of paths) {
      expect((await ada.ask(p)).status).toBe(200);
      expect((await bob.ask(p)).status).toBe(404);
    }
    expect(((await (await ada.ask('/perf-logs')).json()) as { id: string }[]).map((l) => l.id)).toEqual([id]);
  });

  it('with no key set, no key reads them', async () => {
    vi.stubEnv('PERF_LOGS_KEY', '');
    dir = mkdtempSync(join(tmpdir(), 'nertz-perf-'));
    server = await startServer({ port: 0, data: join(dir, 'nertz.db') });
    const at = (p: string, init?: RequestInit) => fetch(`http://localhost:${server!.port}${p}`, init);
    expect((await at('/perf-logs', { method: 'POST', body: JSON.stringify(LOG) })).status).toBe(200);
    expect((await at('/perf-logs', { headers: { authorization: 'Bearer ' } })).status).toBe(404);
    expect((await at('/perf-logs', { headers: { authorization: 'Bearer undefined' } })).status).toBe(404);
  });
});
