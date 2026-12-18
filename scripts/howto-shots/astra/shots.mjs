import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { chromium, cards, show } from './lib.mjs';
const URL = process.env.URL;
const out = new globalThis.URL('../../../client/howto/drafts/astra/shots/', import.meta.url).pathname;
const scratch = process.env.SCRATCH || '/var/tmp/howto-astra/';
mkdirSync(scratch, { recursive: true });
const raw = scratch + 'raw-';
const b = await chromium.launch();
const VP = { viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 };
const clip = (x, y, x2, y2) => ({ x, y, width: x2 - x, height: y2 - y });
const mine = async (p) => (await cards(p)).filter(c => c.owner === 0 && c.w > 70 && c.side === 'front' && c.suit);
const find = (cs, rank, suit) => cs.filter(c => c.rank === rank && c.suit === suit).sort((a, b) => b.z - a.z)[0];
const mid = (c) => [c.x + c.w / 2, c.y + c.h / 2];
async function fresh(q) {
  const ctx = await b.newContext(VP); const p = await ctx.newPage();
  await p.goto(URL + '/' + q);
  await p.waitForTimeout(5000);
  await p.getByRole('button', { name: 'Resume game' }).click();
  await p.waitForTimeout(600);
  return [ctx, p];
}
const only = process.argv[2];
const run = async (name, f) => { if (!only || only === name) { try { await f(); console.log('ok', name); } catch (e) { console.log('FAIL', name, String(e).slice(0, 300)); } } };

// The three pictures of client/howto/drafts/astra/shot-list.md: one table, laid out by its set-up link, the round live.
const SETUP = '?setup=4_n7H.18D.28S9D.35C.4AC.wJH4C3S_nKS7H7DASAC.m6H6D_nKS7H7DA_nKS7H7DA';
const PHONE = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const MAX = 600_000;
async function table(opts) {
  const ctx = await b.newContext(opts); const p = await ctx.newPage();
  p.on('console', (m) => { if (/setup/i.test(m.text())) console.log('console:', m.text().slice(0, 300)); });
  await p.goto(URL + '/' + SETUP);
  await p.waitForTimeout(3500);
  return [ctx, p];
}
// The cards the pictures are about, read off the page at the moment of the shot: throws if a bot has put a card on
// the felt or anything of yours is not where the link put it.
async function asLaidOut(p) {
  const cs = (await cards(p)).filter(c => c.suit && c.side === 'front');
  const felt = await p.locator('.felt').boundingBox();
  const on = (c) => c.x > felt.x && c.x < felt.x + felt.width && c.y > felt.y && c.y < felt.y + felt.height;
  const pool = cs.filter(c => c.owner !== 0 && on(c));
  const piles = [...new Set(pool.map(c => `${c.x},${c.y}`))];
  const tops = ['D', 'H'].map(s => find(pool, 6, s));
  if (piles.length !== 2 || pool.some(c => c.rank > 6) || tops.some(t => !t)) throw new Error('the middle has changed:\n' + show(pool));
  const yours = cs.filter(c => c.owner === 0);
  const got = yours.map(c => `${c.rank}${c.suit}`).sort().join(' ');
  if (got !== '11H 1C 3S 4C 5C 7H 8D 8S 9D') throw new Error('your cards have changed: ' + got);
  return { felt, sixD: tops[0], sixH: tops[1], yours };
}
// A crop saved under the limit: the PNG as taken if it is small enough, else the same picture in 256 colours.
async function save(p, name, box) {
  const path = out + name;
  const buf = await p.screenshot({ path, clip: box });
  if (buf.length > MAX) {
    const { default: sharp } = await import('sharp');
    writeFileSync(path, await sharp(buf).png({ palette: true, colours: 256, dither: 0.6, effort: 10 }).toBuffer());
  }
  const size = statSync(path).size;
  console.log(name, `${Math.round(box.width * 2)}x${Math.round(box.height * 2)}`, `${Math.round(size / 1024)} kB`, buf.length > MAX ? '(256 colours)' : '');
  if (size > MAX) throw new Error(name + ' is over 600 kB');
}
const around = (boxes, pad) => {
  const x = Math.min(...boxes.map(c => c.x)) - pad, y = Math.min(...boxes.map(c => c.y)) - pad;
  return clip(x, y, Math.max(...boxes.map(c => c.x + c.w)) + pad, Math.max(...boxes.map(c => c.y + c.h)) + pad);
};
// The 7 of hearts picked up off the nertz pile by its centre and held, the mouse still down, at [x, y].
async function hold(p, to) {
  const { yours } = await asLaidOut(p);
  const [x, y] = mid(find(yours, 7, 'H'));
  const [tx, ty] = to(await asLaidOut(p));
  await p.mouse.move(x, y); await p.mouse.down();
  await p.mouse.move(x + 6, y - 6, { steps: 4 });
  await p.mouse.move(tx, ty, { steps: 16 });
  await p.waitForTimeout(600);
  const now = await asLaidOut(p);
  return { ...now, held: find(now.yours, 7, 'H') };
}

await run('phone-layout', async () => {
  const [ctx, p] = await table(PHONE);
  const { felt, sixD, sixH, yours } = await asLaidOut(p);
  const s = await p.locator('[data-stock]').boundingBox();
  const nertz = find(yours, 7, 'H'), waste = find(yours, 11, 'H');
  const work = [[8, 'D'], [8, 'S'], [5, 'C'], [1, 'C']].map(([r, su]) => find(yours, r, su));
  console.log(show([sixD, sixH, ...yours]), '\nfelt', felt, 'stock', s);
  await p.evaluate(({ nertz, waste, work, s, sixD, sixH }) => {
    const font = getComputedStyle([...document.querySelectorAll('button')].find(b => b.textContent.includes('stuck'))).fontFamily;
    const lay = document.createElement('div');
    lay.style.cssText = `position:fixed;inset:0;z-index:99999;pointer-events:none;font:600 14px/16px ${font};color:#f4eedc;letter-spacing:.02em;white-space:nowrap`;
    const label = (text, cx, top) => {
      const d = document.createElement('div');
      d.textContent = text;
      d.style.cssText = `position:absolute;left:${cx}px;top:${top}px;transform:translateX(-50%)`;
      lay.append(d);
    };
    const cx = (c) => c.x + c.w / 2;
    label('Middle', (sixD.x + sixH.x + sixH.w) / 2, sixD.y - 28);
    const x1 = work[0].x, x2 = work[3].x + work[3].w, under = Math.max(...work.map(c => c.y + c.h)) + 5;
    const l = document.createElement('div');
    l.style.cssText = `position:absolute;left:${x1}px;width:${x2 - x1}px;top:${under}px;height:6px;border:1.5px solid #f4eedcb0;border-top:0;border-radius:0 0 4px 4px;box-sizing:border-box`;
    lay.append(l);
    label('Work piles', (x1 + x2) / 2, under + 8);
    const row = nertz.y - 19;
    label('Nertz pile', cx(nertz), row);
    label('Stock', s.x + s.width / 2, row);
    label('Waste', cx(waste), row);
    document.body.append(lay);
  }, { nertz, waste, work, s, sixD, sixH });
  await p.waitForTimeout(200);
  await asLaidOut(p);
  await p.screenshot({ path: raw + 'phone-layout.png' });
  await save(p, 'phone-layout.png', clip(0, Math.floor(felt.y) - 6, 393, 852));
  await ctx.close();
});

await run('seven-on-eight', async () => {
  const [ctx, p] = await table(VP);
  const { yours, held } = await hold(p, ({ yours }) => { const t = find(yours, 8, 'S'); return [t.x + t.w / 2 - 8, t.y + t.h * 0.85]; }); // a little left of the pile, so it reads as held
  await p.screenshot({ path: raw + 'seven-on-eight.png' });
  console.log(show(yours));
  const eightD = find(yours, 8, 'D'), eightS = find(yours, 8, 'S');
  // from the back behind the 9 (level with the 8 of diamonds' top) to under the held card; not the nertz pile, not the third pile
  await save(p, 'seven-on-eight.png', clip(eightD.x - 12, eightD.y - 10, eightS.x + eightS.w + 12, held.y + held.h + 10));
  await ctx.close();
});

await run('seven-on-six', async () => {
  const [ctx, p] = await table(VP);
  const { sixD, sixH, held } = await hold(p, ({ sixH }) => [sixH.x + sixH.w / 2 + 44, sixH.y + sixH.h / 2 + 44]); // as far off the 6 as still lights it
  await p.screenshot({ path: raw + 'seven-on-six.png' });
  console.log(show([sixD, sixH, held]));
  await save(p, 'seven-on-six.png', around([sixD, sixH, held], 22));
  await ctx.close();
});

await run('layout', async () => {
  const [ctx, p] = await fresh('?screen=paused&seated=4');
  const s = await p.locator('[data-stock]').boundingBox();
  await p.mouse.click(s.x + s.width / 2, s.y + s.height / 2);
  await p.mouse.move(600, 740);
  await p.waitForTimeout(1500);
  const cs = await mine(p);
  console.log(show(cs));
  await p.evaluate(({ s }) => {
    const font = getComputedStyle([...document.querySelectorAll('button')].find(b => b.textContent.includes('stuck'))).fontFamily;
    for (const b of document.querySelectorAll('button')) if (b.textContent.includes('stuck')) b.style.visibility = 'hidden';
    for (const e of document.querySelectorAll('.who, .name')) if (e.textContent.trim().startsWith('You')) e.style.visibility = 'hidden';
    const lay = document.createElement('div');
    lay.style.cssText = `position:fixed;inset:0;z-index:99999;pointer-events:none;font:600 17px ${font};color:#f4eedc;letter-spacing:.02em`;
    const label = (text, x1, x2, bracket) => {
      const d = document.createElement('div');
      d.textContent = text;
      d.style.cssText = `position:absolute;left:${x1}px;width:${x2 - x1}px;top:718px;text-align:center;`;
      lay.append(d);
      if (bracket) { const l = document.createElement('div'); l.style.cssText = `position:absolute;left:${x1}px;width:${x2 - x1}px;top:706px;height:6px;border:1.5px solid #f4eedc99;border-top:0;border-radius:0 0 4px 4px;box-sizing:border-box`; lay.append(l); }
    };
    label('Nertz pile', 164 - 20, 246 + 20);
    label('Work piles', 287, 665, true);
    label('Stock', s.x, s.x + s.width);
    label('Waste', s.x + 98, s.x + 98 + s.width);
    document.body.append(lay);
  }, { s });
  await p.waitForTimeout(200);
  await p.screenshot({ path: raw + 'layout.png' });
  await p.screenshot({ path: out + 'layout.png', clip: clip(130, 522, 910, 750) });
  await ctx.close();
});

await run('work', async () => {
  const [ctx, p] = await fresh('?screen=paused&seated=4');
  const cs = await mine(p);
  const a = find(cs, 6, 'D'), t = find(cs, 7, 'C');
  const [ax, ay] = mid(a), [tx, ty] = mid(t);
  await p.mouse.move(ax, ay); await p.mouse.down();
  await p.mouse.move(ax + 8, ay + 4, { steps: 4 });
  await p.mouse.move(tx - 34, ty + 52, { steps: 14 });
  await p.waitForTimeout(500);
  await p.screenshot({ path: raw + 'work.png' });
  await p.screenshot({ path: out + 'work-pile.png', clip: clip(262, 522, 690, 750) });
  await p.mouse.move(tx, ty + 20, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(700);
  // the Ace of the nertz pile carried over the felt
  const ace = find(await mine(p), 1, 'S');
  const [ex, ey] = mid(ace);
  await p.mouse.move(ex, ey); await p.mouse.down();
  await p.mouse.move(ex + 10, ey - 30, { steps: 5 });
  await p.mouse.move(430, 400, { steps: 16 });
  await p.waitForTimeout(700);
  await p.screenshot({ path: raw + 'ace.png' });
  await p.mouse.up();
  await p.waitForTimeout(900);
  await p.mouse.move(600, 740);
  await p.screenshot({ path: raw + 'ace-down.png' });
  await ctx.close();
});

await run('middle', async () => {
  const [ctx, p] = await fresh('?screen=paused&busy&seated=4');
  await p.screenshot({ path: raw + 'middle.png' });
  await p.screenshot({ path: out + 'middle.png', clip: clip(262, 160, 838, 498) });
  await ctx.close();
});

await run('sheet', async () => {
  const ctx = await b.newContext(VP); const p = await ctx.newPage();
  await p.goto(URL + '/?screen=sheet&seated=4');
  await p.waitForTimeout(13000);
  await p.screenshot({ path: raw + 'sheet.png' });
  await p.screenshot({ path: out + 'score-sheet.png', clip: clip(246, 52, 854, 474) });
  await ctx.close();
});

await run('nertz', async () => {
  const a = await b.newContext(VP); const p = await a.newPage();
  await p.goto(URL + '/?deal=out');
  await p.getByPlaceholder('Name').first().fill('You');
  await p.getByRole('button', { name: 'New Table' }).click();
  await p.waitForURL(/room=/);
  const code = new globalThis.URL(p.url()).searchParams.get('room');
  const c2 = await b.newContext(VP); const q = await c2.newPage();
  await q.goto(URL + '/?room=' + code);
  await q.getByPlaceholder('Name').first().fill('Sam');
  await q.getByRole('button', { name: /Join/ }).click();
  await p.waitForTimeout(1500);
  await p.getByRole('button', { name: /Deal/ }).click();
  await p.waitForTimeout(5000);
  await p.keyboard.press('Space'); await p.waitForTimeout(1200); await p.keyboard.press('Space');
  await p.waitForTimeout(4000);
  const spots = [[470, 330], [580, 330]];
  for (const [i, [rank, suit]] of [[1, 'D'], [1, 'C']].entries()) {
    const c = find(await mine(p), rank, suit);
    const [x, y] = mid(c);
    await p.mouse.move(x, y); await p.mouse.down();
    await p.mouse.move(x + 10, y - 30, { steps: 5 });
    await p.mouse.move(...spots[i], { steps: 14 });
    await p.waitForTimeout(300);
    await p.mouse.up();
    await p.waitForTimeout(900);
  }
  await p.mouse.move(600, 740);
  await p.waitForTimeout(800);
  console.log(await p.evaluate(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim() || b.getAttribute('aria-label')).join(' | ')));
  await p.screenshot({ path: raw + 'nertz-button.png' });
  await p.screenshot({ path: out + 'nertz.png', clip: clip(130, 522, 910, 750) });
  await p.getByRole('button', { name: /NERTZ/i }).click();
  await p.waitForTimeout(700);
  await p.screenshot({ path: raw + 'nertz-called.png' });
  await a.close(); await c2.close();
});
await b.close();
