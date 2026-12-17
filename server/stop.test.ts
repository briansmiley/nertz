// The server as the image starts it (Dockerfile), stopped as a deploy stops it: one signal, to the one process started.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { CLOSE_UPDATE } from '../shared/protocol';
import { Client } from './testkit';

/** What the image runs, once it has dropped to `node` (the end of the Dockerfile's CMD). */
const START = ['node', '--import', 'tsx', 'server/index.ts'];
const root = new URL('..', import.meta.url);

let server: ChildProcess | undefined;
afterEach(() => void server?.kill('SIGKILL'));

/** A port nothing listens on (just now). */
async function freePort(): Promise<number> {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as { port: number };
  probe.close();
  await once(probe, 'close');
  return port;
}

it("the process the image starts is the server itself: the one signal a deploy sends is the server's to hear, however slow it is just then, and its windows are told it is an update", async () => {
  expect(readFileSync(new URL('Dockerfile', root), 'utf8')).toContain(`--init-groups ${START.join(' ')}"]`);
  // (`npm start` too, so the two cannot drift apart again; `exec`, or npm's shell stands between and dies of the signal.)
  expect(JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).scripts.start).toContain(`exec ${START.join(' ')}`);
  const port = await freePort();
  server = spawn(process.execPath, START.slice(1), { cwd: fileURLToPath(root), env: { ...process.env, NODE_ENV: 'production', PORT: String(port), DATA_DIR: '' }, stdio: ['ignore', 'ignore', 'inherit'] });
  await vi.waitFor(async () => expect((await fetch(`http://127.0.0.1:${port}/healthz`)).ok).toBe(true), { timeout: 30_000, interval: 100 });
  const a = await Client.open(port, null, 'Ann');
  // Whatever runs under the process started is held up for a moment as the signal comes. Were the server there (under
  // tsx's own command, which passes the signal on and kills a server that has not answered it within 30 ms), it would
  // die unheard, and its windows be told nothing.
  const under = (signal: string): void => void spawnSync('pkill', [`-${signal}`, '-P', String(server!.pid)]);
  under('STOP');
  server.kill('SIGINT');
  await new Promise((later) => setTimeout(later, 200));
  under('CONT');
  await vi.waitFor(() => expect(a.closeCode).toBe(CLOSE_UPDATE), { timeout: 5000 });
  await vi.waitFor(() => expect(server!.exitCode).toBe(0), { timeout: 5000 });
}, 60_000);
