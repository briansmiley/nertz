// A build of the client has one id, made of everything in it (vite.config.ts): its service worker's (public/sw.js), and
// written into its page, where the page reads which build it is (client/net.ts) and the server which one it serves
// (server/index.ts). A page that is not the server's build is loaded again.

/** The name of the page's `<meta>` whose content is the id. */
export const BUILD_META = 'build';

/** The id in the page `html`, or null where there is none: a page not built (the dev server's). */
export const buildIn = (html: string): string | null => new RegExp(`<meta name="${BUILD_META}" content="([0-9a-f]+)"`).exec(html)?.[1] ?? null;
