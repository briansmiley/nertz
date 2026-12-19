// Which manifest the page (index.html) gives a browser that installs the game: its icon carries the wrench anywhere but
// production, and nothing else about the installed app differs.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (file: string): string => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

/** The manifest the page links to once its inline script has run at `hostname`. */
function manifestAt(hostname: string): string {
  const html = read('index.html');
  const links: Record<string, { href: string }> = { manifest: { href: /id="manifest" href="([^"]+)"/.exec(html)![1]! } };
  const document = { getElementById: (id: string) => (links[id] ??= { href: '' }) };
  new Function('document', 'location', /<script>([\s\S]*?)<\/script>/.exec(html)![1]!)(document, { hostname });
  return links.manifest!.href;
}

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
