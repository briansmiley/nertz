// The browser's offer to install the game (client/install.ts), over a window of the test's own.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let page: EventTarget;
let mod: typeof import('./install');
beforeEach(async () => {
  page = new EventTarget();
  vi.stubGlobal('window', page);
  vi.resetModules();
  mod = await import('./install');
  mod.startInstall();
});
afterEach(() => vi.unstubAllGlobals());

const offered = (prompt = vi.fn(async () => {})) => (page.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt })), prompt);

it('leaves the browser its own popup', () => {
  const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: async () => {} });
  page.dispatchEvent(e);
  expect(e.defaultPrevented).toBe(false);
});

it('asks once for each offer', async () => {
  await mod.install(); // (none yet: nothing to ask)
  const first = offered();
  await mod.install();
  await mod.install();
  expect(first).toHaveBeenCalledTimes(1);
  const second = offered(vi.fn(async () => Promise.reject(new Error('NotAllowedError'))));
  await mod.install(); // (refused: nothing thrown)
  expect(second).toHaveBeenCalledTimes(1);
});

it('is over once the game is installed', async () => {
  const prompt = offered();
  page.dispatchEvent(new Event('appinstalled'));
  await mod.install();
  expect(prompt).not.toHaveBeenCalled();
});
