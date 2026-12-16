// Retakes the pictures of client/howto/drafts/hydrogen/draft.md (client/howto/drafts/hydrogen/shot-list.md says what each must show):
//   npm run build && ~/.claude/scripts/localhost.sh env TESTING=1 DATA_DIR="$(mktemp -d)" npm start -- node scripts/howto-shots/hydrogen/shots.mjs [name]
// Five on a phone held upright (393x852, 2x, touch), the score sheet at a desktop window. OUT=<dir> writes elsewhere.
// Bots play on at once, so each table is shot within a couple of seconds, and the cards the picture is about are
// read off the page just before: a shot whose cards are not the ones named fails rather than being saved.
import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { chromium, cards, show, finger, scratch } from './lib.mjs';
const URL = process.env.URL;
const out = process.env.OUT ?? new globalThis.URL('../../../client/howto/drafts/hydrogen/shots/', import.meta.url).pathname;
const raw = scratch + 'raw-';
const b = await chromium.launch();
const DESK = { viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 };
const PHONE = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
const clip = (x, y, x2, y2) => ({ x, y, width: x2 - x, height: y2 - y });
const mid = (c) => [c.x + c.w / 2, c.y + c.h / 2];
const SUITS = { S: '♠', H: '♥', D: '♦', C: '♣' }, RANKS = { A: 1, T: 10, J: 11, Q: 12, K: 13 };
/** 'AS', 'TC', '7H' as the page has them. */
const card = (s) => ({ rank: RANKS[s[0]] ?? +s[0], suit: s[1] });
const is = (c, s) => c.rank === card(s).rank && c.suit === card(s).suit;
const boxOf = (p, sel) => p.locator(sel).first().boundingBox();
/** Your face-up cards, hand-sized. */
const mine = async (p) => (await cards(p)).filter(c => c.owner === 0 && c.w > 60 && c.side === 'front' && c.suit);
/** The top cards of the piles in the middle. */
const middle = async (p) => {
  const f = await boxOf(p, '.felt');
  const on = (await cards(p)).filter(c => c.w < 60 && c.side === 'front' && c.y >= f.y && c.y + c.h <= f.y + f.height);
  const piles = new Map();
  for (const c of on) { const k = `${c.owner}${c.suit}`; if (!piles.has(k) || piles.get(k).rank < c.rank) piles.set(k, c); }
  return [...piles.values()];
};
/** Fails unless each card named is among them, and nothing else if `exactly`. */
const need = (cs, names, what, exactly = false) => {
  const missing = names.filter(n => !cs.some(c => is(c, n)));
  if (missing.length || (exactly && cs.length !== names.length)) throw new Error(`${what}: wanted ${names.join(' ')}, found ${cs.map(c => `${c.rank}${c.suit}`).join(' ')}`);
};
const find = (cs, name) => cs.filter(c => is(c, name)).sort((a, b) => b.z - a.z)[0];
/** A table on the phone, in play, a moment after it opens. */
async function phone(q) {
  const ctx = await b.newContext(PHONE); const p = await ctx.newPage();
  p.on('console', m => { if (/setup|deal/i.test(m.text())) console.log('  console:', m.text().slice(0, 300)); });
  await p.goto(URL + '/' + q);
  await p.waitForSelector('[data-stock]');
  await p.waitForTimeout(1300);
  return [ctx, p];
}
/** Saves a PNG, with a palette if it is over the page's limit for a picture. */
async function save(name, buf) {
  if (buf.length > 560e3) buf = await sharp(buf).png({ palette: true, quality: 95, effort: 9 }).toBuffer();
  await writeFile(out + name, buf);
  console.log(`  ${name}: ${Math.round(buf.length / 1024)} kB`);
}
const only = process.argv[2];
let failed = false;
const run = async (name, f) => { if (!only || only === name) { try { await f(); console.log('ok', name); } catch (e) { failed = true; console.log('FAIL', name, String(e).slice(0, 400)); } } };

// Your cards, named. The phone's second row reaches the bottom of the screen, so the names of the nertz pile, stock
// and waste stand on a strip added under the screenshot; "You 0" and "I'm stuck" are hidden for this one picture.
await run('layout', async () => {
  const [ctx, p] = await phone('?setup=4_nAS.16D.27C.32C.44S.wJH_');
  need(await mine(p), ['AS', '6D', '7C', '2C', '4S', 'JH'], 'your cards', true);
  const top = 522, strip = 34, H = 852, W = 393;
  const m = await p.evaluate(() => {
    const stuck = [...document.querySelectorAll('button')].find(b => b.textContent.includes('stuck'));
    const font = getComputedStyle(stuck).fontFamily;
    stuck.style.visibility = 'hidden';
    document.querySelector('.who').style.visibility = 'hidden';
    const r = (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
    const slots = [...document.querySelectorAll('.slot')].map(r).filter(s => s.w > 60);
    return { font, slots, stock: r(document.querySelector('[data-stock]')) };
  });
  await p.waitForTimeout(150);
  need(await mine(p), ['AS', '6D', '7C', '2C', '4S', 'JH'], 'your cards', true);
  const shot = await p.screenshot({ clip: clip(0, top, W, H) });
  await p.screenshot({ path: raw + 'layout.png' });
  const cs = await mine(p);
  const work = ['6D', '7C', '2C', '4S'].map(n => find(cs, n));
  const nertz = find(cs, 'AS'), waste = find(cs, 'JH');
  // the strip carries on from the screen's last row of pixels, read where no card or shadow is
  const row = await sharp(shot).extract({ left: 0, top: (H - top) * 2 - 1, width: W * 2, height: 1 }).removeAlpha().raw().toBuffer();
  const edge = [1, 130, 200, 303, 391].map(x => `rgb(${[...row.subarray(x * 6, x * 6 + 3)].join(',')}) ${x}px`).join(', ');
  await p.evaluate(({ img, m, top, H, W, strip, work, nertz, waste, edge }) => {
    const lay = document.createElement('div');
    lay.style.cssText = `position:fixed;left:0;top:0;width:${W}px;height:${H}px;z-index:99999;background:linear-gradient(to right, ${edge});font:600 15px ${m.font};color:#f4eedc;letter-spacing:.02em`;
    const pic = document.createElement('img');
    pic.src = img; pic.style.cssText = `position:absolute;left:0;top:0;width:${W}px;height:${H - top}px`;
    lay.append(pic);
    const label = (text, x1, x2, y, bracket) => {
      if (bracket) { const l = document.createElement('div'); l.style.cssText = `position:absolute;left:${x1}px;width:${x2 - x1}px;top:${y - top}px;height:7px;border:1.5px solid #f4eedcaa;border-top:0;border-radius:0 0 5px 5px;box-sizing:border-box`; lay.append(l); y += 9; }
      const d = document.createElement('div');
      d.textContent = text;
      d.style.cssText = `position:absolute;left:${x1 - 20}px;width:${x2 - x1 + 40}px;top:${y - top}px;line-height:20px;text-align:center;white-space:nowrap`;
      lay.append(d);
    };
    const under = Math.max(...work.map(c => c.y + c.h)) + 6;
    label('Work piles', work[0].x, work[3].x + work[3].w, under, true);
    label('Nertz pile', nertz.x, nertz.x + nertz.w, H + 6);
    label('Stock', m.stock.x, m.stock.x + m.stock.w, H + 6);
    label('Waste', waste.x, waste.x + waste.w, H + 6);
    document.body.append(lay);
    return pic.decode();
  }, { img: 'data:image/png;base64,' + shot.toString('base64'), m, top, H, W, strip, work, nertz, waste, edge });
  await p.waitForTimeout(200);
  await save('layout.png', await p.screenshot({ clip: clip(0, 0, W, H - top + strip) }));
  await ctx.close();
});

// The 7♥ of the nertz pile held just short of the 8♠ of a pile fanned three deep.
await run('work', async () => {
  const [ctx, p] = await phone('?setup=4_n7H.1KS.28S9DTC.3QH.45C.wJH_');
  const cs = await mine(p);
  need(cs, ['7H', 'KS', '8S', '9D', 'TC', 'QH', '5C', 'JH'], 'your cards', true);
  const a = find(cs, '7H'), t = find(cs, '8S');
  const [ax, ay] = mid(a);
  const f = await finger(p);
  await f.down(ax, ay);
  await f.move(ax + 6, ay - 10, 3);
  // a card carried by a finger rides above it; the 7 comes to rest below and left of the 8's corner, which stays
  // readable with the 9 and 10 above it, and the 8 is outlined as where it would go
  await f.move(ax + (t.x - 35 - a.x), ay + (t.y + 105 - a.y), 14);
  await p.waitForTimeout(500);
  need(await mine(p), ['7H', 'KS', '8S', '9D', 'TC', 'QH', '5C', 'JH'], 'your cards', true);
  console.log('  outlines:', await p.evaluate(() => [...document.querySelectorAll('[class*=landing],.ring,[class*=held],[class*=aloft]')].map(e => e.className + '@' + [e.getBoundingClientRect().x, e.getBoundingClientRect().y].map(Math.round)).join(' | ')));
  await p.screenshot({ path: raw + 'work.png' });
  await save('work-pile.png', await p.screenshot({ clip: clip(0, 524, 393, 852) }));
  await f.up();
  await ctx.close();
});

// The A♠ of the nertz pile carried over the felt, beside four piles already there: the gold ring and tick say where it will land.
await run('ace', async () => {
  const [ctx, p] = await phone('?setup=4_nAS.17D.29C.3KH.45S.w2S.m4H_m2C_m6D_m3S');
  need(await mine(p), ['AS', '7D', '9C', 'KH', '5S', '2S'], 'your cards', true);
  need(await middle(p), ['4H', '2C', '6D', '3S'], 'the middle', true);
  const felt = await boxOf(p, '.felt');
  const a = find(await mine(p), 'AS');
  const [ax, ay] = mid(a);
  const f = await finger(p);
  await f.down(ax, ay);
  await f.move(ax + 6, ay - 10, 3);
  await f.move(318, felt.y + 150, 16);
  await p.waitForTimeout(500);
  need((await middle(p)).filter(c => !is(c, 'AS')), ['4H', '2C', '6D', '3S'], 'the middle', true);
  console.log('  outlines:', await p.evaluate(() => [...document.querySelectorAll('[class*=landing],.ring,[class*=held],[class*=aloft]')].map(e => e.className + '@' + [e.getBoundingClientRect().x, e.getBoundingClientRect().y].map(Math.round)).join(' | ')));
  await p.screenshot({ path: raw + 'ace.png' });
  await save('ace.png', await p.screenshot({ clip: clip(0, Math.round(felt.y) - 12, 393, 852) }));
  await f.up();
  await ctx.close();
});

// Your finished pile of spades carried from the felt toward the tray, which has slid out with three piles in it.
await run('finished', async () => {
  const [ctx, p] = await phone('?screen=finished&tray=3');
  const felt = await boxOf(p, '.felt');
  const on = await middle(p);
  need(on, ['KS'], 'the middle', true);
  const [kx, ky] = mid(on[0]);
  const tray = await boxOf(p, '.tray');
  const f = await finger(p);
  await f.down(kx, ky);
  await f.move(kx + 5, ky + 8, 3);
  await f.move(228, 468, 16); // short of the tray: over it, the tray glows brighter but the pile is lost among the three there
  await p.waitForTimeout(900);
  const all = await cards(p);
  const others = all.filter(c => c.owner !== 0 && c.y >= felt.y && c.y + c.h <= felt.y + felt.height);
  if (others.length) throw new Error('a bot has played to the middle');
  console.log('  tray:', await p.evaluate(() => [...document.querySelectorAll('.tray,.ring')].map(e => e.className + '@' + JSON.stringify(Object.values(e.getBoundingClientRect().toJSON()).slice(0, 4).map(Math.round))).join(' | ')), 'was', JSON.stringify(tray));
  await p.screenshot({ path: raw + 'finished.png' });
  await save('finished.png', await p.screenshot({ clip: clip(0, Math.round(felt.y) - 12, 393, Math.round(tray.y + tray.height) + 5) }));
  await f.up();
  await ctx.close();
});

// NERTZ! in the place of your empty nertz pile.
await run('nertz', async () => {
  const [ctx, p] = await phone('?setup=4_n-.17S.2TS.3QC.46C_');
  need(await mine(p), ['7S', 'TS', 'QC', '6C'], 'your cards', true);
  if (!await p.getByRole('button', { name: /NERTZ/i }).isVisible()) throw new Error('no NERTZ! button');
  await p.screenshot({ path: raw + 'nertz.png' });
  await save('nertz.png', await p.screenshot({ clip: clip(0, 524, 393, 852) }));
  await ctx.close();
});

// The score sheet after round 1, four players, at a desktop window (the pad alone).
await run('sheet', async () => {
  const ctx = await b.newContext(DESK); const p = await ctx.newPage();
  await p.goto(URL + '/?screen=sheet&seated=4');
  await p.waitForTimeout(13000);
  await p.screenshot({ path: raw + 'sheet.png' });
  await save('score-sheet.png', await p.screenshot({ clip: clip(246, 52, 854, 474) }));
  await ctx.close();
});
await b.close();
process.exit(failed ? 1 : 0);
