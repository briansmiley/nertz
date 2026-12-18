export { chromium } from '/root/tools/playwright/node_modules/playwright/index.mjs';
export const scratch = '/var/tmp/howto-hydrogen/';
// every card on the table: id, suit, rank, box, side, by React props
export const cards = (p) => p.evaluate(() => [...document.querySelectorAll('[data-id]')].map(e => {
  const k = Object.keys(e).find(k => k.startsWith('__reactFiber'));
  let f = e[k], props = null;
  for (let i = 0; f && i < 6; i++, f = f.return) if (f.memoizedProps && 'suit' in f.memoizedProps && 'id' in f.memoizedProps) { props = f.memoizedProps; break; }
  const r = e.getBoundingClientRect();
  return { id: e.getAttribute('data-id'), suit: props?.suit, rank: props?.rank, owner: props?.owner, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), side: e.querySelector('[data-side]')?.getAttribute('data-side'), z: +getComputedStyle(e).zIndex };
}));
export const show = (cs) => cs.filter(c => c.suit).map(c => `${c.rank}${c.suit} o${c.owner} @${c.x},${c.y} ${c.w}x${c.h} ${c.side}`).join('\n');
// a finger on a phone's screen: the table tells touch from mouse, so a card is carried as it is on a phone
export async function finger(p) {
  const cdp = await p.context().newCDPSession(p);
  const send = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
  let at = [0, 0];
  return {
    down: async (x, y) => { at = [x, y]; await send('touchStart', x, y); },
    move: async (x, y, steps = 12) => {
      const [ax, ay] = at;
      for (let i = 1; i <= steps; i++) { await send('touchMove', ax + (x - ax) * i / steps, ay + (y - ay) * i / steps); await p.waitForTimeout(16); }
      at = [x, y];
    },
    up: () => send('touchEnd'),
  };
}
