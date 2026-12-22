// Prints the drops written down (lab/README.md, "Drops"): npx tsx lab/drops/show.ts [card, as 3C] [how many]
import { existsSync, readFileSync } from 'node:fs';
import type { Rect } from '../../client/layout';
import type { Drop } from './hand';
import { FILE } from './file';

const [which = 'all', many = '10'] = process.argv.slice(2);
const drops = existsSync(FILE) ? readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Drop) : [];
const gap = (r: Rect, p: { x: number; y: number }): number => Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));
const px = (n: number): string => `${Math.round(n)}px`;

for (const d of drops.filter((d) => which === 'all' || (which === 'back' ? d.sent === 'put back' : d.card === which.toUpperCase())).slice(-Number(many))) {
  console.log(`\n${new Date(d.when).toLocaleTimeString()}  ${d.card}${d.run > 1 ? ` (and ${d.run - 1} on it)` : ''} from ${d.from}, ${d.k}, by ${d.by}, ${d.touch ? 'touch' : 'mouse'}: ${d.sent}; lay in ${d.ended} after`);
  const w = d.window;
  console.log(`  window ${w.w}×${w.h}, a card of the middle ${px(w.middleCard)} wide, reach ${px(w.reach)}`);
  if (d.lastMove && d.pointer) console.log(`  let go ${px(Math.hypot(d.pointer.x - d.lastMove.x, d.pointer.y - d.lastMove.y))} from the last move, ${Math.round(d.lastMove.ago)} ms after it`);
  const centre = d.drawn && { x: d.drawn.x + d.drawn.w / 2, y: d.drawn.y + d.drawn.h / 2 };
  const off = (p: Drop['piles'][number]) => ({ p, pointer: d.pointer ? gap(p.hit, d.pointer) : Infinity, card: centre ? gap(p.hit, centre) : Infinity });
  const near = d.piles.map(off).sort((a, b) => Math.min(a.pointer, a.card) - Math.min(b.pointer, b.card));
  for (const { p, pointer, card } of near.filter((n, i) => i < 3 || n.p.fits)) console.log(`  ${p.at} (${p.top ?? 'empty'}): pointer ${px(pointer)} off, card's middle ${px(card)} off${p.fits ? ', fits' : ''}${p.takes ? ', would take it' : ''}`);
  for (const { after, tops } of d.tops.slice(1)) {
    const changed = tops.flatMap((t, i) => (t !== d.tops[0]!.tops[i] ? [`middle ${i + 1} ${d.tops[0]!.tops[i] ?? 'empty'} → ${t ?? 'empty'}`] : []));
    if (changed.length) console.log(`  ${after} ms later: ${changed.join(', ')}`);
  }
}
console.log(`\n${drops.length} written down, ${drops.filter((d) => d.sent === 'put back').length} put back.`);
