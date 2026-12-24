// The stylesheets stack things only by the named layers (layers.ts), and the list is in order.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cssName, LAYERS } from './layers';

const STYLES = new URL('./styles/', import.meta.url);
const sheets = readdirSync(STYLES)
  .filter((f) => f.endsWith('.css'))
  .map((f) => ({ f, css: readFileSync(new URL(f, STYLES), 'utf8') }));

/** A component's own parts among themselves, not layers: the numbers each stylesheet may use besides 0 and -1. */
const LOCAL: Record<string, number[]> = { 'controls.css': [1, 2, 3, 60], 'gallery.css': [5], 'lobby.css': [30], 'profile.css': [1], 'real.css': [1, 2], 'scores.css': [1], 'settings.css': [1, 50] };

describe('layers', () => {
  it('are listed bottom to top', () => {
    const zs = Object.values(LAYERS);
    expect(zs).toEqual([...zs].sort((a, b) => a - b));
  });

  it('are what every z-index in the stylesheets is, but for a few small local ones', () => {
    for (const { f, css } of sheets)
      for (const [, v] of css.matchAll(/z-index\s*:\s*([^;}]+)/g)) {
        const z = v!.trim();
        if (/^-?\d+$/.test(z)) expect([0, -1, ...(LOCAL[f] ?? [])], `${f}: z-index: ${z}`).toContain(Number(z));
        else expect(z, f).toMatch(/var\(--z-[a-z-]+\)/);
      }
  });

  it('are the only --z- names the stylesheets use', () => {
    const names = Object.keys(LAYERS).map(cssName);
    for (const { f, css } of sheets) for (const [name] of css.matchAll(/--z-[a-z-]+/g)) expect(names, `${f}: ${name}`).toContain(name);
  });
});
