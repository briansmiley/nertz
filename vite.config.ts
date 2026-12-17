import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { BUILD_META, buildIn } from './shared/build';
import { SERVER_PATHS, WS_PATH } from './shared/paths';

/** A file's issue: a hash of its contents, put after its address (`?v=`) so that the same address is always the same file. */
const issue = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 12);

/** Each back picture's issue (public/cards/backs), for client/cards/Face.tsx to ask for it by. */
const BACKS = new URL('public/cards/backs/', import.meta.url);
const backIssues = Object.fromEntries(readdirSync(BACKS).map((f) => [f.replace(/\.png$/, ''), issue(fileURLToPath(new URL(f, BACKS)))]));

/**
 * Once everything is built, the build is given its id (shared/build.ts): a name made of all its files' contents, so that
 * any change at all is a new one. It is written into the page, and into the service worker (public/sw.js) with what
 * that is to keep: every file of the build by its address with its issue in it (the page as `/`; Vite's own, under
 * /assets/, have theirs in their names).
 */
function buildId(): Plugin {
  let out = '';
  return {
    name: 'nertz-build-id',
    apply: 'build',
    configResolved(config) {
      out = join(config.root, config.build.outDir);
    },
    transformIndexHtml: () => [{ tag: 'meta', attrs: { name: BUILD_META, content: '__BUILD__' }, injectTo: 'head' }],
    closeBundle() {
      const files = (readdirSync(out, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
        .filter((f) => f.isFile())
        .map((f) => join(f.parentPath, f.name))
        .filter((f) => relative(out, f) !== 'sw.js' && !f.endsWith('.map'))
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(relative(out, f)).update(readFileSync(f));
      const build = hash.digest('hex').slice(0, 16);
      const page = join(out, 'index.html');
      const html = readFileSync(page, 'utf8').replace('__BUILD__', build);
      // The server reads the id back out of the page (shared/build.ts): a page it cannot read it from would never be renewed, so the build fails instead.
      if (buildIn(html) !== build) throw new Error(`dist/index.html does not carry the build id ${build} where shared/build.ts reads it`);
      writeFileSync(page, html);
      const addresses = files.map((f) => {
        const path = `/${relative(out, f).split(sep).join('/')}`;
        return path.startsWith('/assets/') ? path : `${path === '/index.html' ? '/' : path}?v=${issue(f)}`;
      });
      const sw = join(out, 'sw.js');
      writeFileSync(sw, readFileSync(sw, 'utf8').replace("'__BUILD__'", JSON.stringify(build)).replace('__FILES__', JSON.stringify(addresses)));
    },
  };
}

// The game server (server/index.ts) listens on 8787; in dev Vite serves the
// client on 5173 and passes through to the server whatever is the server's
// (shared/paths.ts), so the client can always ask its own origin.
const game = `localhost:${Number(process.env.PORT) || 8787}`;

const TESTS = ['shared/**/*.test.ts', 'server/**/*.test.ts', 'client/**/*.test.ts'];
/** The tests against the real server over real sockets (and, in stop.test.ts, the real process): the slow ones. */
const INTEGRATION = ['hostile', 'over', 'tables', 'signal', 'wire', 'guard', 'stop'].map((name) => `server/${name}.test.ts`);

export default defineConfig({
  plugins: [react(), buildId()],
  define: { __BACK_ISSUES__: JSON.stringify(backIssues) },
  server: {
    port: Number(process.env.VITE_PORT) || 5173, // (VITE_PORT and PORT: a second checkout can run beside the first)
    strictPort: true,
    proxy: {
      ...Object.fromEntries(SERVER_PATHS.map((path) => [path, `http://${game}`])),
      [WS_PATH]: { target: `ws://${game}`, ws: true },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
  test: {
    environment: 'node',
    setupFiles: ['server/testsetup.ts'], // a throw the guard catches fails the test it happened in
    testTimeout: 30_000, // (a busy machine is slow, not wrong)
    // `npm test` runs `unit`; `npm run test:all` (and CI's `vitest run`) both.
    projects: [
      { extends: true, test: { name: 'unit', include: TESTS, exclude: [...configDefaults.exclude, ...INTEGRATION] } },
      { extends: true, test: { name: 'integration', include: INTEGRATION } },
    ],
  },
});
