import { chromium, cards, show } from './lib.mjs';
const URL = process.env.URL;
const out = new globalThis.URL('../../client/howto/shots/', import.meta.url).pathname;
const raw = '/var/tmp/nertz-howto-scratch/raw-';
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
