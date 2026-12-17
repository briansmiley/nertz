// What the page is built from runs in a browser: everything client/main.tsx imports, and what that imports, the
// server's files among it (the room and all it needs, which a window that plays offline runs itself: client/local.ts).
// None of it may ask for anything of Node's own: no import from `node:`, and no `process` but on a line that first asks
// whether there is one (`typeof process`).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** A file as the build sees it: no comments, and no imports or exports of types alone (those are gone from what is built). */
const code = (file: string): string =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
    .replace(/^(?:import|export) type [^;]*;/gm, '');

/** What `text` imports, each as written: `from '…'`, `import '…'` and `import('…')`. */
const asked = (text: string): string[] => [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);

/** The file of ours that `from` means by `spec`; null for a package, or anything that is not code (a stylesheet, a picture). */
function fileOf(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = join(dirname(from), spec);
  return [base, `${base}.ts`, `${base}.tsx`].find((f) => /\.tsx?$/.test(f) && existsSync(f)) ?? null;
}

/** Every file of ours the page is built from, from `entry` on, with its code. */
function built(entry: string): Map<string, string> {
  const seen = new Map<string, string>();
  const go = (file: string): void => {
    if (seen.has(file)) return;
    const text = code(file);
    seen.set(file, text);
    for (const spec of asked(text)) {
      const next = fileOf(file, spec);
      if (next) go(next);
    }
  };
  go(entry);
  return seen;
}

describe('what the page is built from', () => {
  const files = built(join(ROOT, 'client/main.tsx'));
  const named = (file: string): string => relative(ROOT, file);

  it('has the room in it, and what the room needs: the walk follows the imports as far as the server\'s files', () => {
    expect([...files.keys()].map(named)).toEqual(expect.arrayContaining(['client/local.ts', 'server/room.ts', 'server/seat.ts', 'server/bot.ts', 'shared/engine.ts']));
  });

  it('imports nothing of Node\'s own, and uses no `process` without asking first whether there is one', () => {
    const wrong = [...files].flatMap(([file, text]) => [
      ...asked(text).filter((spec) => spec.startsWith('node:')).map((spec) => `${named(file)} imports ${spec}`),
      ...text.split('\n').filter((line) => /\bprocess\./.test(line) && !/\btypeof process\b/.test(line)).map((line) => `${named(file)}: ${line.trim()}`),
    ]);
    expect(wrong).toEqual([]);
  });
});
