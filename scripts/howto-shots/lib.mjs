export { chromium } from '/root/tools/playwright/node_modules/playwright/index.mjs';
export const out = '/var/tmp/nertz-howto-scratch/';
// every card on the table: id, suit, rank, box, side, by React props
export const cards = (p) => p.evaluate(() => [...document.querySelectorAll('[data-id]')].map(e => {
  const k = Object.keys(e).find(k => k.startsWith('__reactFiber'));
  let f = e[k], props = null;
  for (let i = 0; f && i < 6; i++, f = f.return) if (f.memoizedProps && 'suit' in f.memoizedProps && 'id' in f.memoizedProps) { props = f.memoizedProps; break; }
  const r = e.getBoundingClientRect();
  return { id: e.getAttribute('data-id'), suit: props?.suit, rank: props?.rank, owner: props?.owner, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), side: e.querySelector('[data-side]')?.getAttribute('data-side'), z: +getComputedStyle(e).zIndex };
}));
export const show = (cs) => cs.filter(c => c.suit).map(c => `${c.rank}${c.suit} o${c.owner} @${c.x},${c.y} ${c.w}x${c.h} ${c.side}`).join('\n');
