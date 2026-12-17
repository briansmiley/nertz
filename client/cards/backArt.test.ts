import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BACK_GROUPS, CARD_BACKS } from '../../shared/protocol';
import { BACK_ART } from './backArt';

// That every back has its art at all is the type's business (`BACK_ART`). What no type sees is here.
describe('the backs', () => {
  it('every picture back has its file, and there is no file that is nobody\'s back', () => {
    const files = readdirSync('public/cards/backs').map((f) => f.replace(/\.png$/, '')).sort();
    const pictures = Object.entries(BACK_ART).flatMap(([back, art]) => (art.k === 'file' ? [back] : [])).sort();
    expect(pictures).toEqual(files);
  });

  it('every back is shown under one kind, once', () => {
    expect(BACK_GROUPS.flatMap((g) => g.backs).sort()).toEqual(Object.keys(CARD_BACKS).sort());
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
