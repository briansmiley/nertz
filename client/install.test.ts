// The browser's offer to install the game, and closing it once installed (client/install.ts), over a window of the test's own.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// (The hook, read outside a component: just what it says now.)
vi.mock('react', async (real) => ({ ...(await real<typeof import('react')>()), useSyncExternalStore: (_: unknown, get: () => unknown) => get() }));

let page: EventTarget;
let shown = false; // whether the page is in a window of its own, as the installed game is
let mod: typeof import('./install');
beforeEach(async () => {
  page = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: shown }) });
  vi.stubGlobal('navigator', { userAgent: '', vendor: '', platform: '', maxTouchPoints: 0 });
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

it('asks once for each offer, and says when there was none to ask', async () => {
  expect(await mod.install()).toBe(false);
  const first = offered();
  expect(await Promise.all([mod.install(), mod.install()])).toEqual([true, false]);
  expect(first).toHaveBeenCalledTimes(1);
  const second = offered(vi.fn(async () => Promise.reject(new Error('NotAllowedError'))));
  expect(await mod.install()).toBe(false); // (it no longer stood: so the menu says how)
  expect(second).toHaveBeenCalledTimes(1);
});

it('is there to press until the game is installed', async () => {
  expect(mod.useInstallable()).toBe(true);
  const prompt = offered();
  expect(mod.useInstallable()).toBe(true);
  page.dispatchEvent(new Event('appinstalled'));
  expect(mod.useInstallable()).toBe(false);
  expect(await mod.install()).toBe(false);
  expect(prompt).not.toHaveBeenCalled();
});

it('is not there in the installed game', () => {
  shown = true;
  mod.startInstall();
  shown = false;
  expect(mod.useInstallable()).toBe(false);
});

it('is to be closed from its menu on the first page of the installed game on Android alone: not in a tab, even one just installed from, nor on another page, nor on Windows or an iPhone', () => {
  const on = (userAgent: string, pathname = '/') => (vi.stubGlobal('navigator', { userAgent }), vi.stubGlobal('location', { pathname }));
  const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';
  on(ANDROID);
  expect(mod.closable()).toBe(false);
  page.dispatchEvent(new Event('appinstalled'));
  expect(mod.closable()).toBe(false);
  shown = true;
  mod.startInstall();
  shown = false;
  expect(mod.closable()).toBe(true);
  on(ANDROID, '/decks');
  expect(mod.closable()).toBe(false);
  on('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36');
  expect(mod.closable()).toBe(false);
  on('Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1');
  expect(mod.closable()).toBe(false);
});

it('asked to close, says it stayed only if the browser would not have it', () => {
  const window = Object.assign(page, { closed: false, close: vi.fn() });
  mod.closeGame();
  expect(window.close).toHaveBeenCalledTimes(1);
  expect(mod.stayed.get()).toBe(true);
  window.close.mockImplementation(() => void (window.closed = true));
  mod.closeGame();
  expect(mod.stayed.get()).toBe(false);
});

it('says how, by the system: an iPad is not the Mac it says it is, and a desktop browser that cannot install is sent to one that can', () => {
  const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
  const told = (userAgent: string, vendor = '', platform = '', maxTouchPoints = 0) => (vi.stubGlobal('navigator', { userAgent, vendor, platform, maxTouchPoints }), mod.howTo());
  expect(told(IOS, 'Apple Computer, Inc.', 'iPhone', 5)).toBe('Share → Add to Home Screen');
  expect(told(MAC, 'Apple Computer, Inc.', 'MacIntel', 5)).toBe('Share → Add to Home Screen');
  expect(told(MAC, 'Apple Computer, Inc.', 'MacIntel')).toBe('File → Add to Dock');
  expect(told('Mozilla/5.0 (Android 16; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0')).toMatch(/Add to Home screen.*Chrome/);
  expect(told('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36', 'Google Inc.', 'MacIntel')).toMatch(/^Browser menu → Install/);
  expect(told('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0', '', 'MacIntel')).toBe('To install, open this page in Chrome or Safari.');
  expect(told('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0', '', 'Win32')).toBe('To install, open this page in Chrome or Edge.');
});
