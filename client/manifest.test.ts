// Which manifest the page (index.html) gives a browser that installs the game: its icon carries the wrench anywhere but
// production, and nothing else about the installed app differs.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (file: string): string => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

/** The page's own elements, by id, once its inline script has run at `hostname`: the manifest it links to, and the name it goes by on an iPhone's home screen. */
function pageAt(hostname: string): Record<string, { href: string; content: string }> {
  const html = read('index.html');
  const said = { manifest: { href: /id="manifest" href="([^"]+)"/.exec(html)![1]!, content: '' }, 'app-title': { href: '', content: /id="app-title" content="([^"]+)"/.exec(html)![1]! } };
  const at: Record<string, { href: string; content: string }> = said;
  const document = { getElementById: (id: string) => (at[id] ??= { href: '', content: '' }) };
  new Function('document', 'location', /<script>([\s\S]*?)<\/script>/.exec(html)![1]!)(document, { hostname });
  return at;
}
const manifestAt = (hostname: string): string => pageAt(hostname).manifest!.href;

it('goes by where it is from on a home screen, anywhere but production', () => {
  const named = (host: string) => pageAt(host)['app-title']!.content;
  expect(['nertz.binarysmile.com', 'nertz.fly.dev', 'nertz-staging.fly.dev', 'nertz-staging.binarysmile.com', 'nertz-pr-583.fly.dev', 'localhost'].map(named)).toEqual(['Nertz', 'Nertz', 'Nertz staging', 'Nertz staging', 'Nertz 583', 'Nertz dev']);
});

it('is the one with the wrench anywhere but production', () => {
  for (const host of ['nertz.binarysmile.com', 'nertz.fly.dev']) expect(manifestAt(host)).toBe('/manifest.json');
  for (const host of ['nertz-staging.binarysmile.com', 'nertz-pr-1.fly.dev', 'localhost']) expect(manifestAt(host)).toBe('/manifest-dev.json');
});

it('differs from production’s in its icons alone', () => {
  const { icons, ...app } = JSON.parse(read('public/manifest.json'));
  const { icons: wrench, ...dev } = JSON.parse(read('public/manifest-dev.json'));
  expect(dev).toEqual(app);
  expect(wrench).toEqual(icons.map((i: { src: string }) => ({ ...i, src: i.src.replace('.png', '-dev.png') })));
});
