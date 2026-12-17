import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BACKS, type Credit } from '../../shared/backs';
import { BACK_ART, DRAW } from './backArt';

// That every drawn back has its drawing, and no drawing is nobody's, is first the type's business (`DRAW`). What no
// type sees is here: that shared/backs.ts, the picture files, the drawings and CREDITS.md agree.
describe('the backs', () => {
  it('no two backs have the same key', () => {
    expect(new Set(BACKS.map((b) => b.key)).size).toBe(BACKS.length);
  });

  it('every picture back has its file, and there is no file that is nobody\'s back', () => {
    const files = readdirSync('public/cards/backs').sort();
    const pictures = BACKS.flatMap((b) => (b.made === 'picture' ? [`${b.key}.png`] : [])).sort();
    expect(pictures).toEqual(files);
  });

  it('every drawn back has its drawing, and there is no drawing that is nobody\'s back', () => {
    const drawn = BACKS.flatMap((b) => (b.made === 'drawn' ? [b.key] : [])).sort();
    expect(Object.keys(DRAW).sort()).toEqual(drawn);
  });

  it('CREDITS.md says every credit: each from Commons as a row of its table, each other in a note on its back', () => {
    const md = readFileSync('client/cards/CREDITS.md', 'utf8');
    const section = md.slice(md.indexOf('## Card backs'));
    const credits = BACKS.flatMap((b): [string, Credit][] => ('credit' in b ? [[b.key, b.credit]] : []));
    const rows = section.split('\n').filter((l) => l.startsWith('| `'));
    const commons = credits.flatMap(([key, c]) => (typeof c === 'string' ? [] : [`| \`${key}\` | ${c.file} | ${c.by} | ${c.licence} |`]));
    expect(rows.sort()).toEqual(commons.sort());
    const notes = section.split('\n- ').map((note) => note.replace(/\s+/g, ' '));
    const unsaid = credits.filter(([key, c]) => typeof c === 'string' && !notes.some((note) => note.includes(`\`${key}\``) && note.includes(c)));
    expect(unsaid).toEqual([]);
  });

  it('no back is drawn with a mask, which Safari would draw blurred', () => {
    for (const [back, art] of Object.entries(BACK_ART)) {
      if (art.k === 'drawn') for (const small of [false, true]) expect(art.draw(small), back).not.toContain('<mask');
    }
  });

  it("Paisley's rims of dots bend without corners, and come round with a whole number of dots", () => {
    const art = BACK_ART.paisley;
    if (art.k !== 'drawn') throw new Error('Paisley is drawn');
    const [, d, apart] = art.draw(false).match(/<path d="([^"]*)" stroke-width="0\.9" stroke-dasharray="0 ([\d.]+)"/)!;
    for (const rim of d!.split('M').filter(Boolean)) {
      const p = rim.replace('Z', '').split('L').map((xy) => xy.split(' ').map(Number) as [number, number]);
      let [round, sharpest] = [0, 0];
      p.forEach(([x, y], i) => {
        const [[px, py], [nx, ny]] = [p.at(i - 1)!, p[(i + 1) % p.length]!];
        round += Math.hypot(x - px, y - py);
        const turn = Math.atan2(ny - y, nx - x) - Math.atan2(y - py, x - px);
        sharpest = Math.max(sharpest, Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))));
      });
      expect((sharpest * 180) / Math.PI).toBeLessThan(20);
      const dots = round / Number(apart);
      expect(Math.abs(dots - Math.round(dots))).toBeLessThan(0.05);
    }
  });
});
