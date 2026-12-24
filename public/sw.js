// The service worker: what lets the game load, and be played offline (client/local.ts), with no network at all.
//
// It keeps a copy of the whole built app (`FILES`: the page, its scripts and styles, the cards, the sounds, the icons),
// taken when it is installed, and of the fonts the page asks Google for. The build writes `BUILD` and `FILES` in
// (vite.config.ts), each file by an address with its issue in it; this file is not run from the dev server.
//
// - The page itself is the network's, always, so a window online has the newest however slow its line: the copy kept
//   here only when the network gives no answer at all, or the server none of its own (a 5xx: it is down, or a proxy
//   stands there with nothing behind it). Never for being slow: after a deploy the copy kept is the old build (a
//   window given that finds out from the server, and loads the page again: client/net.ts `renew`).
// - A file of the app is the copy kept here (those of one build never change) while it is whole, else the network's,
//   kept in its place if that one is.
// - Anything else of the server's (who is signed in, records, pictures, the tables, feedback, the game's socket) is
//   never touched: it is the network's to answer or not.
// It also shows the pings of those one follows (server/beacon.ts), sent to this browser if it was asked to take them
// (client/push.ts): each says who is at a table, and tapped, opens that table.
// A new build is a new worker with a cache of its own, which takes over at once and drops the old one's. Into it go the
// old one's whole copies of the files at the same address (the same contents), and only the rest from the network.
// Nothing is kept that is not whole: a load cut off part way must not leave a broken copy for good.
const BUILD = '__BUILD__';
const FILES = __FILES__;
const PATHS = FILES.map((f) => f.split('?')[0]);
const CACHE = `nertz-${BUILD}`;
const FONTS = 'nertz-fonts';
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

/** The fonts the page asks for: its stylesheet at Google, and every file that names. As many as can be had; none is needed to play. */
async function keepFonts(page) {
  const sheet = /href="(https:\/\/fonts\.googleapis\.com\/[^"]+)"/.exec(await page.text())?.[1]?.replaceAll('&amp;', '&');
  if (!sheet) return;
  const fonts = await caches.open(FONTS);
  const css = await fetch(sheet);
  if (!css.ok) return;
  const files = [...(await css.clone().text()).matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)].map((m) => m[1]);
  await fonts.put(sheet, css);
  await Promise.allSettled(files.map(async (url) => (await fonts.match(url)) || fonts.add(url)));
}

self.addEventListener('install', (e) =>
  e.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(FILES.map(async (f) => {
        const had = await caches.match(f);
        const got = (await whole(had, f)) ? had : await fetch(f, { cache: 'reload' });
        if (!(await whole(got, f))) throw new TypeError(`${f} is not had whole`);
        await cache.put(f, got);
      }));
      await keepFonts(await kept('/')).catch(() => {});
      await self.skipWaiting();
    })(),
  ),
);

self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith('nertz-') && name !== CACHE && name !== FONTS) await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);

/** Whether `answer` is build file `f` whole: ok, and with the contents its address's issue names (`?v=`: vite.config.ts). */
async function whole(answer, f) {
  if (!answer?.ok) return false;
  const issue = /\?v=([0-9a-f]{12})$/.exec(f)?.[1];
  if (!issue) return true;
  try {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await answer.clone().arrayBuffer()));
    return [...digest.slice(0, 6)].map((b) => b.toString(16).padStart(2, '0')).join('') === issue;
  } catch {
    return false; // a body that cannot be read to its end
  }
}

const kept = async (path) => (await caches.open(CACHE)).match(path, { ignoreSearch: true });

/** The page: the network's; with no answer from it, or none of the server's own (a 5xx), the one kept here. */
async function page(request) {
  let answer;
  try {
    answer = await fetch(request);
    if (answer.status < 500) return answer;
  } catch {
    // no network
  }
  return (await kept('/')) ?? answer ?? Response.error();
}

/**
 * Build file `f`: the copy kept while it is whole, else the network's, kept in its place if it is. Fetched past the
 * browser's own cache, which may hold the same broken copy; the window has it even if it cannot be kept.
 */
async function file(request, f) {
  const had = await kept(f);
  if (await whole(had, f)) return had;
  const got = await fetch(request.url, { cache: 'reload' });
  if (await whole(got, f)) await (await caches.open(CACHE)).put(f, got.clone()).catch(() => {});
  return got;
}

/** A font: the one kept, else the network's (kept from then on). */
async function font(request) {
  const fonts = await caches.open(FONTS);
  const had = await fonts.match(request.url, { ignoreVary: true });
  if (had) return had;
  const got = await fetch(request);
  if (got.ok || got.type === 'opaque') void fonts.put(request.url, got.clone());
  return got;
}

self.addEventListener('fetch', (e) => {
  const request = e.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (FONT_HOSTS.includes(url.hostname)) return e.respondWith(font(request));
  if (url.origin !== self.location.origin) return;
  // The app's own pages: home (with or without a table's code), someone's page and the decks page: every address client/address.ts makes (client/sw.test.ts holds this to it). Not a file, nor anything the server answers itself (signing in comes back through `/api/auth`).
  if (request.mode === 'navigate' && (url.pathname === '/' || /^\/decks\/?$/i.test(url.pathname) || url.pathname.startsWith('/u/'))) return e.respondWith(page(request));
  if (url.pathname !== '/' && PATHS.includes(url.pathname)) return e.respondWith(file(request, FILES[PATHS.indexOf(url.pathname)]));
});

/** The game's icon as this site wears it: plain in production, and with a wrench anywhere else (index.html says the same of the page's; client/sw.test.ts holds the two to one list). */
const ICON = ['nertz.binarysmile.com', 'nertz.fly.dev'].includes(self.location.hostname) ? '/icon-512.png' : '/icon-512-dev.png';

// A ping: `{ title, body, url, quiet?, over? }` (server/beacon.ts `sent`), `url` a path of this site's: who of those this
// browser's own follows is playing just now. There is the one notification of it: whatever is showing is closed first,
// and the new one shown under the same tag. (Closed by hand because an iPhone shows a second of a tag beside the first.)
// A `quiet` one is no news, only the last one set right: it makes no sound, and where none is showing any more (seen,
// or put away) none is left showing. It is shown all the same, and then closed: a push has to show something. One that
// says it is `over` (nobody is at a table now) leaves none showing either way: it takes the place of the one there, so
// that nothing new pops up, and goes. (Chrome allows a site a few such pushes a day, by how much it is used, and past
// that puts up a notice of its own.)
const PING = 'playing';
self.addEventListener('push', (e) => {
  const ping = e.data?.json();
  if (typeof ping?.title !== 'string') return;
  e.waitUntil(
    (async () => {
      const showing = () => self.registration.getNotifications().catch(() => []);
      const was = await showing();
      if (!ping.over) for (const one of was) one.close();
      await self.registration.showNotification(ping.title, { body: ping.body, icon: ICON, tag: PING, data: ping.url, silent: ping.quiet === true });
      if (ping.over || (ping.quiet === true && was.length === 0)) for (const one of await showing()) one.close();
    })(),
  );
});

// The push service has given this browser another address, or taken the one it had: the server is told which it was and
// which it is, with no window open, and it takes the pings it took, of whoever it did. Whose that is is the server's to
// know: nobody is signed up for any here. If it took none, the new address is no use, and goes; not heard, or the old one
// not said, it is left for the game to tell of as it is next opened (client/push.ts, under the same lock).
self.addEventListener('pushsubscriptionchange', (e) =>
  e.waitUntil(
    self.navigator.locks.request('nertz.pushOf', async () => {
      const was = e.oldSubscription;
      const now = e.newSubscription ?? (was?.options && (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: was.options.applicationServerKey })));
      if (!was || !now) return;
      const told = await fetch('/profile/push?moved', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...now.toJSON(), was: was.endpoint }) }).catch(() => null);
      if (told?.status === 404) await now.unsubscribe();
    }),
  ),
);

// Tapped: where it leads (the table, or the list of who is where), in the window that is at that table if there is one, else a new one. Never another window of the
// game's: a round may be on in it (one played offline has no table in its address to tell by).
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data;
  if (typeof url !== 'string' || new URL(url, self.location.origin).origin !== self.location.origin) return;
  const table = (at) => new URL(at, self.location.origin).searchParams.get('room');
  e.waitUntil(
    (async () => {
      const there = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => table(url) && table(c.url) === table(url));
      await (there ? there.focus() : self.clients.openWindow(url));
    })(),
  );
});
