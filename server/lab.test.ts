// The game never imports from lab/ (lab/README.md): nothing under server/, client/ or shared/ names a file there, in
// an import, an `import()` or an `export … from`. So deleting lab/ can never break the game.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LAB = join(ROOT, 'lab');
/** What each `from '…'`, `import '…'` and `import('…')` names. */
const SPECIFIER = /\b(?:from|import)\s*\(?\s*['"]([^'"\n]+)['"]/g;

describe('the lab', () => {
  it('is imported by nothing in the game', () => {
    const files = ['server', 'client', 'shared'].flatMap((dir) =>
      readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.tsx?$/.test(f))
        .map((f) => join(ROOT, dir, f)),
    );
    expect(files.length).toBeGreaterThan(50);
    const into = files.flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(SPECIFIER)]
        .map((m) => m[1]!)
        .filter((spec) => spec.startsWith('.') && `${resolve(dirname(file), spec)}${sep}`.startsWith(`${LAB}${sep}`))
        .map((spec) => `${relative(ROOT, file)}: ${spec}`),
    );
    expect(into).toEqual([]);
  });
});
