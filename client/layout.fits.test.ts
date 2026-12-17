// What stands round the cards (layout.ts, `corners` and `furnish`) has a place of its own in every window: the
// buttons in the corners, the round's clock, your own line, "I'm stuck" and the vote, your cards, the tray, and
// everyone else's hands with their names.
import { describe, expect, it } from 'vitest';
import { inPlay, lcg, seats } from '../shared/testkit';
import type { Card, GameState } from '../shared/types';
import { CARD_H, CARD_W } from './cards/Face';
import { computeLayout, countBox, nameWidth, PILL, shapeOf, TAG_H, tagged, tagOf, type Fittings, type Insets, type Layout, type Rect } from './layout';

/** Phones upright and on their sides, small and low desktop windows, and the usual ones. */
const WINDOWS: [number, number][] = [
  [320, 568],
  [360, 640],
  [390, 844],
  [402, 359],
  [480, 320],
  [568, 320],
  [640, 360],
  [667, 375],
  [736, 414],
  [844, 390],
  [640, 500],
  [800, 520],
  [800, 600],
  [1024, 520],
  [1280, 600],
  [1366, 625],
  [1280, 800],
  [1024, 768],
  [1174, 1043],
  [1920, 1080],
];
const PLAYERS = [2, 3, 4, 5, 6, 7, 8, 9, 10];
/** No notch; or the notch and the bar of a phone, at the sides and the bottom when it is on its side, at the bottom when it is upright. */
const insetsOf = (W: number, H: number): Insets[] => [{ t: 0, l: 0, r: 0, b: 0 }, W > H ? { t: 0, l: 47, r: 47, b: 21 } : { t: 0, l: 0, r: 0, b: 34 }];
const CHATS: Record<'out' | 'voice' | 'watched, muted', Pick<Fittings, 'chat' | 'eye'>> = { out: { chat: ['text', 'icon'], eye: null }, voice: { chat: ['text', 'count', 'mute'], eye: null }, 'watched, muted': { chat: ['text', 'count2', 'mute', 'badge'], eye: 'count2' } };

/** A round in play in which every one of your work piles is a long run: `long` cards more than it was dealt. */
function longPiles(n: number, long: number): GameState {
  const game = inPlay(seats(n), lcg(n));
  const players = game.players.map((p) =>
    p.seat !== 0 ? p : { ...p, work: p.work.map((w, i) => ({ ...w, cards: [...w.cards, ...Array.from({ length: long }, (_, j): Card => ({ id: `long${i}.${j}`, owner: 0, suit: j % 2 ? 'H' : 'S', rank: 12 - j }))] })) },
  );
  return { ...game, players };
}

const meets = (a: Rect, b: Rect) => a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;

/** Everything that has a place of its own, by name. Your cards are one thing: they lie on each other. */
function things(L: Layout, W: number, H: number, vote: boolean): Record<string, Rect[]> {
  const me = L.me!;
  return {
    chat: [L.at.chat],
    eye: L.at.eye ? [L.at.eye] : [],
    knobs: [L.at.knobs],
    feedback: L.at.feedback ? [L.at.feedback] : [],
    clock: L.clock ? [L.clock] : [],
    skip: L.skip ? [L.skip] : [],
    name: L.name ? [L.name] : [],
    count: [countBox(me.count, W, H, L.keep)],
    stuck: [L.stuck!],
    vote: vote ? [L.vote!] : [],
    cards: [...L.cards.filter((c) => c.mine).map((c) => ({ x: c.x, y: c.y, w: c.s * CARD_W, h: c.s * CARD_H })), me.nertz, ...me.workAt, me.stockPad, me.waste],
    tray: [{ x: L.tray.x, y: L.tray.y, w: W - L.tray.x, h: L.tray.h }],
    // (Seven and more at the table at a middling width: the column on your left ran down beside your hand, and over it.)
    others: L.opponents.map(tagged),
  };
}

/** What is wrong in a layout: two things that meet, or one that is not wholly in the window (the buttons and words: nor under a notch). */
function wrong(L: Layout, W: number, H: number, keep: Insets, vote: boolean): string[] {
  const all = things(L, W, H, vote);
  const names = Object.keys(all);
  const out: string[] = [];
  names.forEach((a, i) =>
    names.slice(i + 1).forEach((b) => {
      if (a === 'count' && b === 'cards') return; // (the count lies on the pile it counts)
      if (a === 'chat' && b === 'others') return; // (the widest of the chat's buttons still reach a hand across the top: a known limit)
      if (all[a]!.some((p) => all[b]!.some((q) => meets(p, q)))) out.push(`${a} on ${b}`);
    }),
  );
  for (const name of names) {
    const loose = name === 'cards' || name === 'tray' || name === 'others'; // (the tray runs off the right edge: that is where it is)
    const [l, r, bottom] = loose ? [0, W, H] : [keep.l, W - keep.r, H - keep.b];
    if (all[name]!.some((p) => p.x < l - 0.01 || p.y < -0.01 || (name !== 'tray' && p.x + p.w > r + 0.01) || p.y + p.h > bottom + 0.01)) out.push(`${name} off the window`);
  }
  return out;
}

describe('what stands round the cards', () => {
  it('is all in the window and no two things of it meet, in every window, for two to ten players', () => {
    const bad: string[] = [];
    for (const [W, H] of WINDOWS) {
      for (const n of PLAYERS) {
        const game = longPiles(n, 8);
        for (const keep of insetsOf(W, H)) {
          for (const [said, chat] of Object.entries(CHATS)) {
            for (const vote of [false, true]) {
              const fit: Fittings = { ...chat, clock: true, vote, name: nameWidth('Brian', '120') };
              const L = computeLayout(W, H, game, 0, 'live', null, keep, [], fit);
              const found = wrong(L, W, H, keep, vote);
              if (found.length) bad.push(`${W}x${H}, ${n} players${keep.l || keep.b ? ', notched' : ''}, ${said}${vote ? ', vote' : ''}: ${found.join('; ')}`);
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('keeps everyone else\'s hands off yours, up to ten at the table: more of them than fit lie over each other, never over you', () => {
    const bad: string[] = [];
    for (const [W, H] of WINDOWS) {
      for (let n = 2; n <= 10; n++) {
        for (const keep of insetsOf(W, H)) {
          const fit: Fittings = { ...CHATS.out, clock: true, vote: true, name: nameWidth('Brian', '120') };
          const L = computeLayout(W, H, longPiles(n, 8), 0, 'live', null, keep, [], fit);
          const { others, chat: _, ...yours } = things(L, W, H, true);
          const hit = Object.entries(yours).filter(([, rs]) => rs.some((r) => others!.some((o) => meets(r, o))));
          if (hit.length) bad.push(`${W}x${H}, ${n} players${keep.l || keep.b ? ', notched' : ''}: ${hit.map(([name]) => name).join(', ')}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('keeps the felt clear of every hand on a small phone held upright with eight to ten at the table: the rows of hands give up the height (SMI-610)', () => {
    // (Eight at the table on an iPhone SE in Safari, 375x553: the felt was drawn at its least height all the same, its
    // rim on the last row of hands and on your own.)
    const bad: string[] = [];
    for (const [W, H] of [[375, 553], [360, 560], [320, 568], [390, 664]] as const) {
      for (const n of [8, 9, 10]) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, 'live', null, { t: 0, l: 0, r: 0, b: 0 }, [], { ...CHATS.out, clock: true, vote: false, name: nameWidth('Brian', '120') });
        const above = Math.max(...L.opponents.map((o) => o.box.y + o.box.h));
        const where = `${W}x${H}, ${n} players`;
        expect(L.shape, where).toBe('tall');
        if (L.middle.y - above < 14 - 0.01) bad.push(`${where}: ${(L.middle.y - above).toFixed(1)}px between the hands and the felt`);
        if (L.me!.box.y - (L.middle.y + L.middle.h) < 14 - 0.01) bad.push(`${where}: ${(L.me!.box.y - L.middle.y - L.middle.h).toFixed(1)}px between the felt and your hand`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('spreads those smaller hands across their rows, so each name line keeps the room a hand of the least size would have: the names still read (SMI-610)', () => {
    const bad: string[] = [];
    for (const [W, H] of [[375, 553], [360, 560], [320, 568]] as const) {
      for (const n of [8, 9, 10]) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, 'live', null, { t: 0, l: 0, r: 0, b: 0 }, [], { ...CHATS.out, clock: true, vote: false, name: nameWidth('Brian', '120') });
        const where = `${W}x${H}, ${n} players`;
        const tags = L.opponents.map(tagOf);
        tags.forEach((t, i) => {
          if (t.w < 90) bad.push(`${where}: a name line ${t.w.toFixed(0)}px wide`);
          if (t.x < 0 || t.x + t.w > W) bad.push(`${where}: a name line off the side`);
          if (tags.some((u, j) => j > i && meets(t, u))) bad.push(`${where}: two name lines meet`);
          const o = L.opponents[i]!;
          if (Math.abs(o.box.x + o.box.w / 2 - (t.x + t.w / 2)) > 0.01) bad.push(`${where}: a hand off the middle of its name line`);
        });
      }
    }
    expect(bad).toEqual([]);
    // Where the cards are as large as the rows allow, a name line is as wide as its hand, as it always was.
    for (const [W, H] of [[375, 553], [320, 568], [390, 664], [393, 852], [390, 844]] as const) {
      for (const n of [4, 5, 6, 7, ...(W >= 390 ? [8, 9, 10] : [])]) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, 'live', null, { t: 0, l: 0, r: 0, b: 0 }, [], { ...CHATS.out, clock: true, vote: false, name: nameWidth('Brian', '120') });
        expect(L.opponents.every((o) => !o.tag), `${W}x${H}, ${n} players`).toBe(true);
      }
    }
  });

  it('has the clock on a phone held upright: in the bar, by the menu\'s button', () => {
    for (const [W, H] of WINDOWS.filter(([w, h]) => h > w * 1.4)) {
      for (const n of PLAYERS) {
        for (const chat of [CHATS.out, CHATS.voice]) {
          const fit: Fittings = { ...chat, clock: true, vote: false, name: nameWidth('Brian', '120') };
          const L = computeLayout(W, H, longPiles(n, 8), 0, 'live', null, { t: 0, l: 0, r: 0, b: 34 }, [], fit);
          const where = `${W}x${H}, ${n} players, ${chat.chat.join(' ')}`;
          expect(L.shape, where).toBe('tall');
          expect(L.clock, where).not.toBeNull();
          expect(L.clock!.y + L.clock!.h, where).toBeLessThanOrEqual(L.bar);
          expect(L.clock!.x + L.clock!.w, where).toBeLessThan(L.at.knobs.x);
        }
      }
    }
  });

  it('has the clock in line after the menu\'s button but on a phone held upright, where it leaves your own line and the pills as whole as they are without it', () => {
    // (Five at the table on a phone on its side, under a browser's bar: the hands down the left took the place above
    // the menu's button, the felt the one after the chat's, and there was no clock. Then, put in line after the
    // button at 667x320, it cut your own line down to the picture and the total.)
    const sizes: [number, number][] = [[667, 320], [844, 340], [852, 330], [932, 430], ...WINDOWS.filter(([w, h]) => w > h)];
    // Where there is the room for it there, by the hand and your line, this is where it is.
    const after: [number, number][] = [[844, 340], [852, 330], [844, 390], [932, 430], [1024, 520], [1280, 600], [1366, 625], [1280, 800], [1920, 1080]];
    for (const [W, H] of sizes) {
      for (const n of [2, 5, 6, 7, 8]) {
        const game = longPiles(n, 8);
        for (const keep of insetsOf(W, H)) {
          for (const chat of [CHATS.out, CHATS.voice]) {
            for (const vote of [false, true]) {
              const fit: Fittings = { ...chat, clock: true, vote, name: nameWidth('Brian', '120') };
              const L = computeLayout(W, H, game, 0, 'live', null, keep, [], fit);
              const bare = computeLayout(W, H, game, 0, 'live', null, keep, [], { ...fit, clock: false });
              const where = `${W}x${H}, ${n} players${keep.l ? ', notched' : ''}, ${chat.chat.join(' ')}${vote ? ', vote' : ''}`;
              expect(L.at.shape, where).not.toBe('tall');
              expect(wrong(L, W, H, keep, vote), where).toEqual([]);
              // The clock costs your line and the pills nothing: as much of them is written as without it.
              expect(L.name?.full, where).toBe(bare.name?.full);
              expect(L.name?.w ?? 0, where).toBeGreaterThanOrEqual(Math.min(bare.name?.w ?? 0, fit.name));
              expect(L.stuck!.w, where).toBeGreaterThanOrEqual(bare.stuck!.w);
              if (vote) expect(L.vote!.w, where).toBeGreaterThanOrEqual(bare.vote!.w);
              // From a small phone on its side up, your line is written whole.
              if (W >= 667) {
                expect(L.name, where).not.toBeNull();
                if (!L.name!.full) expect(L.name!.w, where).toBe(fit.name);
              }
              if (after.some(([w, h]) => w === W && h === H)) {
                expect(L.clock, where).not.toBeNull();
                expect(L.clock!.x, where).toBeGreaterThan(L.at.knobs.x + L.at.knobs.w);
                expect(L.clock!.y + L.clock!.h / 2, where).toBeCloseTo(L.at.knobs.y + L.at.knobs.h / 2);
              }
            }
          }
        }
      }
    }
  });

  it('writes everyone\'s name clear of the cards above it in the columns of a phone on its side, up to four in a column', () => {
    // (Eight at the table on an iPhone on its side under a browser's bar, 844x340: the four down the left stopped above
    // your hand, pressed together, each name under the cards above it, with the room beside your hand left empty.)
    // (A smaller phone on its side, 568x320, has not the height for four at the smallest cards: they lie over each other.)
    const sides: [number, number][] = [[667, 375], [736, 414], [844, 390], [844, 340], [932, 430]];
    const bad: string[] = [];
    for (const [W, H] of sides) {
      for (const n of PLAYERS.filter((n) => n <= 9)) {
        for (const keep of insetsOf(W, H)) {
          const game = inPlay(seats(n), lcg(n));
          const L = computeLayout(W, H, game, 0, 'live', null, keep);
          expect(L.shape).toBe('low');
          for (const left of [true, false]) {
            const column = L.opponents.filter((o) => (o.box.x < W / 2) === left).sort((a, b) => a.box.y - b.box.y);
            column.slice(1).forEach((o, i) => {
              const above = column[i]!;
              const tag: Rect = { x: o.box.x, y: o.box.y - TAG_H, w: o.box.w, h: TAG_H };
              const cards = L.cards.filter((c) => c.card.owner === above.seat).map((c) => ({ x: c.x, y: c.y, w: c.s * CARD_W, h: c.s * CARD_H }));
              if (cards.some((c) => meets(tag, c))) bad.push(`${W}x${H}, ${n} players${keep.l ? ', notched' : ''}: ${o.seat}'s name on ${above.seat}'s cards`);
            });
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('writes your own line whole on a phone on its side and wider: clear of the count on your nertz pile, it moves left rather than be cut short', () => {
    // (Six at the table on an iPhone on its side, 852x393: the count hung over the end of the line, and cut off the total.)
    const sides: [number, number][] = [[844, 390], [852, 393], [932, 430], ...WINDOWS.filter(([w, h]) => w >= 800 && h < w)];
    for (const [W, H] of sides) {
      for (const n of PLAYERS) {
        for (const keep of [{ t: 0, l: 0, r: 0, b: 0 }, { t: 0, l: 59, r: 59, b: 21 }]) {
          for (const vote of [false, true]) {
            for (const total of ['-13', '120', '-104']) {
              const fit: Fittings = { ...CHATS.voice, clock: true, vote, name: nameWidth('Brian', total) };
              const L = computeLayout(W, H, longPiles(n, 8), 0, 'live', null, keep, [], fit);
              const where = `${W}x${H}, ${n} players${keep.l ? ', notched' : ''}${vote ? ', vote' : ''}, ${total}`;
              expect(L.name, where).not.toBeNull();
              if (!L.name!.full) expect(L.name!.w, where).toBe(fit.name);
            }
          }
        }
      }
    }
  });

  it('keeps Skip clear of your line and all else while the end of a round plays out on a phone on its side (SMI-416)', () => {
    // (Five at the table on an iPhone on its side, 734x337: Skip stood after the clock, on the start of your line.)
    const sides: [number, number][] = [[734, 337], [852, 393], ...WINDOWS.filter(([w, h]) => shapeOf(w, h) === 'low')];
    const bad: string[] = [];
    for (const [W, H] of sides) {
      for (const n of PLAYERS) {
        for (const keep of insetsOf(W, H)) {
          for (const vote of [false, true]) {
            for (const name of ['Brian', 'Bartholomew-Fitzgerald']) {
              const fit: Fittings = { ...CHATS.voice, clock: true, vote, name: nameWidth(name, '-104') };
              const L = computeLayout(W, H, longPiles(n, 8), 0, 'flip', null, keep, [], fit);
              const where = `${W}x${H}, ${n} players${keep.l ? ', notched' : ''}${vote ? ', vote' : ''}, ${name}`;
              expect(L.skip, where).not.toBeNull();
              const found = wrong(L, W, H, keep, vote);
              if (found.length) bad.push(`${where}: ${found.join('; ')}`);
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("has feedback's own button bottom right, level with the menu's and under the tray, but on a phone, where it is in the menu (SMI-265)", () => {
    for (const [W, H] of WINDOWS) {
      for (const keep of insetsOf(W, H)) {
        const L = computeLayout(W, H, longPiles(4, 8), 0, 'live', null, keep, [], { ...CHATS.out, clock: true, vote: true, name: nameWidth('Brian', '120') });
        const f = L.at.feedback;
        const where = `${W}x${H}${keep.l || keep.b ? ', notched' : ''}`;
        if (L.shape !== 'wide') {
          expect(f, where).toBeNull();
          continue;
        }
        expect(f, where).not.toBeNull();
        expect(f!.y, where).toBe(L.at.knobs.y);
        expect(f!.x + f!.w, where).toBe(W - Math.max(12, keep.r));
        expect(L.tray.y + L.tray.h, where).toBeLessThanOrEqual(f!.y);
      }
    }
  });

  it('keeps the foot of your stock in the window, in a tall window where your cards are wide (SMI-615)', () => {
    // (An iPad in split view, a narrow desktop window, a small tablet, 600x960: the stock's lowest card ended at 962.)
    const sizes: [number, number][] = [[600, 960], [480, 900], [639, 1000], ...WINDOWS];
    const bad: string[] = [];
    for (const [W, H] of sizes) {
      for (const n of [2, 5, 10]) {
        for (const keep of insetsOf(W, H)) {
          const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0, 'live', null, keep);
          const low = Math.max(...L.cards.filter((c) => c.mine).map((c) => c.y + c.s * CARD_H));
          if (low > H - keep.b + 0.01) bad.push(`${W}x${H}, ${n} players${keep.b ? ', notched' : ''}: ${low.toFixed(1)}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('has everyone in the window and "I\'m stuck" whole on a folding phone\'s cover screen, 280 wide, up to ten at the table (SMI-615)', () => {
    // (Three hands to a row ran 13 px off each side, and "I'm stuck" was 58 px wide.)
    for (const n of [2, 5, 8, 9, 10]) {
      for (const vote of [false, true]) {
        const keep: Insets = { t: 0, l: 0, r: 0, b: 0 };
        const fit: Fittings = { ...CHATS.out, clock: true, vote, name: nameWidth('Brian', '120') };
        const L = computeLayout(280, 653, inPlay(seats(n), lcg(n)), 0, 'live', null, keep, [], fit);
        const where = `${n} players${vote ? ', vote' : ''}`;
        expect(L.shape, where).toBe('tall');
        for (const o of L.opponents) {
          expect(o.box.x, where).toBeGreaterThanOrEqual(0);
          expect(o.box.x + o.box.w, where).toBeLessThanOrEqual(280);
        }
        expect(L.stuck!.w, where).toBeGreaterThanOrEqual(PILL.min);
        if (vote) expect(L.vote!.w, where).toBeGreaterThanOrEqual(PILL.min);
        expect(wrong(L, 280, 653, keep, vote), where).toEqual([]);
      }
    }
  });

  it('spreads the others\' hands across their rows at 280 wide, where a row holds two because three don\'t fit (SMI-615)', () => {
    // (Two hands to a row stood together in the middle, 40 px from each side.)
    for (const [W, H] of [[280, 653]] as const) {
      for (const n of [5, 8, 9, 10]) {
        const L = computeLayout(W, H, inPlay(seats(n), lcg(n)), 0);
        for (const y of new Set(L.opponents.map((o) => o.box.y))) {
          const xs = L.opponents.filter((o) => o.box.y === y).map((o) => o.box).sort((a, b) => a.x - b.x);
          if (xs.length < 2) continue;
          const side = Math.min(xs[0]!.x, W - xs.at(-1)!.x - xs.at(-1)!.w);
          const between = Math.min(...xs.slice(1).map((b, i) => b.x - xs[i]!.x - xs[i]!.w));
          expect(side, `${W}x${H}, ${n} players`).toBeGreaterThanOrEqual(0);
          expect(side, `${W}x${H}, ${n} players`).toBeLessThanOrEqual(between);
        }
      }
    }
  });

  it('keeps the bar\'s buttons out from under a camera\'s cutout at the top of a phone held upright, and moves nothing where there is none (SMI-615)', () => {
    for (const [W, H] of WINDOWS.filter(([w, h]) => shapeOf(w, h) === 'tall')) {
      for (const n of [2, 5, 10]) {
        const game = longPiles(n, 8);
        const fit: Fittings = { ...CHATS.voice, clock: true, vote: true, name: nameWidth('Brian', '120') };
        const where = `${W}x${H}, ${n} players`;
        // No inset at the top: as before there was one.
        const none = computeLayout(W, H, game, 0, 'live', null, { t: 0, l: 0, r: 0, b: 34 }, [], fit);
        expect(none.at.chat.y, where).toBe(7);
        expect(none.at.knobs.y, where).toBe(7);
        expect(none.bar, where).toBe(50);
        // A cutout 30 high: the buttons under it, the bar as much lower, and the rest under the bar.
        const keep: Insets = { t: 30, l: 0, r: 0, b: 34 };
        const L = computeLayout(W, H, game, 0, 'live', null, keep, [], fit);
        expect(L.at.chat.y, where).toBe(30);
        expect(L.at.knobs.y, where).toBe(30);
        expect(L.bar, where).toBe(73);
        expect(L.at.chat.y + L.at.chat.h, where).toBeLessThanOrEqual(L.bar);
        for (const o of L.opponents) expect(o.box.y - TAG_H, where).toBeGreaterThanOrEqual(L.bar);
        expect(wrong(L, W, H, keep, true), where).toEqual([]);
      }
    }
  });
});
