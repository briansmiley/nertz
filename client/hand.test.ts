// What a press, a move, a release and a tap do (hand.ts), played at a table laid out as the window lays it out
// (testkit.ts `seatAt`): by mouse, by tapping, and by finger.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { legalDrops } from '../shared/engine';
import { DRAG_HZ, type DragAt } from '../shared/protocol';
import { cardSize, offFelt, pileGap, roomNear, type Pt } from '../shared/table';
import { hold, move, pile, slot, table, work } from '../shared/testkit';
import type { GameState, Intent } from '../shared/types';
import { CARD_H, CARD_W } from './cards/Face';
import { PICKUP_GRACE } from '../shared/tops';
import { reporter } from './hand';
import { drawnMini, inside, toScreen, toTable, type Rect } from './layout';
import { seatAt, type Seated } from './testkit';

/**
 * Seat 0 with a Four for its Five, a Queen (on the nertz pile) for its King, a Two (on the waste) for the pile in the
 * middle and an Ace for the felt; seat 1, who may call Nertz at any moment, with the same Two, and their Ace of spades
 * in the middle.
 */
const game = (): GameState => table([{ nertz: 'C3 DQ', work: ['S5', 'H4', 'DA', 'CK'], waste: 'S2' }, { waste: 'S2' }], { slots: [pile('S1', 1)] });
/** Seat 0 has put a King on its pile in the middle, and has not carried it to the tray yet. */
const finished = (): GameState => table([{ nertz: 'C3 DQ', work: ['C5', 'H4', 'DA', 'CK'] }, {}], { slots: [pile('S13', 0)] });
const phone = { W: 390, H: 844, touch: true };
const release: Intent = { k: 'release' };
/** What the server is asked when the one card `card` is put back: was it sniped while in hand? (With every pile's top as it was a moment before it was taken up.) */
const tried = (card: string, of: GameState = game()) => ({ k: 'tried', card, seen: of.slots.map((p) => p?.cards.at(-1)?.id ?? null) });
const by = (p: Pt, dx: number, dy: number): Pt => ({ x: p.x + dx, y: p.y + dy });
const middleOf = (r: Rect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const off: Pt = { x: 40, y: 300 }; // nothing lies there
/** The middle of the card in hand, where it is drawn. */
const centre = (t: Seated): Pt => {
  const d = t.hand;
  if (!d || d.phase === 'pressed') throw new Error('nothing in hand');
  return { x: d.at.x + (d.s * CARD_W) / 2, y: d.at.y + (d.s * CARD_H) / 2 };
};
/** Carries what is in hand until its middle is at `c`. (Under a finger the card is not where the finger is.) */
const bring = (t: Seated, c: Pt) => {
  t.move(c);
  t.move(by(c, c.x - centre(t).x, c.y - centre(t).y));
  expect(centre(t).x).toBeCloseTo(c.x);
  expect(centre(t).y).toBeCloseTo(c.y);
};
/** A point of this window where an Ace may start a pile. */
const room = (t: Seated, ace: string): Pt => {
  const to = legalDrops(t.game, 0, ace).find((d) => d.k === 'felt')!;
  return toScreen(t.L.felt, to);
};
const right = (r: Rect, d: number): Pt => ({ x: r.x + r.w + d, y: r.y + r.h / 2 });

afterEach(() => void vi.useRealTimers());

describe('carrying a card (a mouse)', () => {
  it('a press that does not travel takes nothing up: the card lies where it was and nothing is sent', () => {
    const t = seatAt(game());
    t.down(t.at('0:H4'));
    t.move(by(t.at('0:H4'), 3, 3));
    expect(t.hand?.phase).toBe('pressed');
    expect(t.sight).toBeNull();
    t.up(by(t.at('0:H4'), 3, 3));
    expect(t.sent).toEqual([hold('0:H4')]); // (the click took it up: see "tap to move")
  });

  it('past the slop the card is taken up, the server is told, and it goes exactly as the pointer goes; let go on a pile that takes it, it is moved there', () => {
    const t = seatAt(game());
    const lay = t.card('0:H4');
    t.down(t.at('0:H4'));
    t.move(by(t.at('0:H4'), 50, -80));
    expect(t.sent).toEqual([hold('0:H4')]);
    expect(t.hand).toMatchObject({ phase: 'carried', pointer: 1, held: { k: 'card', id: '0:H4', ace: false }, ids: ['0:H4'], at: { x: lay.x + 50, y: lay.y - 80 }, s: lay.s });
    t.move(t.work(0));
    t.up(t.work(0));
    expect(t.sent).toEqual([hold('0:H4'), move('0:H4', work(0))]);
    expect(t.hand).toBeNull();
    expect(t.did).toEqual([]);
  });

  it('let go where nothing takes it, it is put back', () => {
    const t = seatAt(game());
    t.drag(t.at('0:H4'), off);
    t.drag(t.at('0:H4'), t.work(3)); // a Four does not go on a King
    expect(t.sent).toEqual([hold('0:H4'), release, hold('0:H4'), release]);
    expect(t.hand).toBeNull();
  });

  it('a card with others lying on it is carried with them, and all of them are moved', () => {
    const t = seatAt(table([{ nertz: 'C3', work: [['C8', 'H7'], 'D9', 'S5', 'CK'] }, {}]));
    const [under, over] = [t.card('0:C8'), t.card('0:H7')];
    const grip = { x: under.x + 20, y: under.y + 4 }; // the strip of the Eight that shows above the Seven
    t.down(grip);
    t.move(by(grip, 30, -40));
    expect(t.hand).toMatchObject({ ids: ['0:C8', '0:H7'], lead: '0:C8', at: { x: under.x + 30, y: under.y - 40 } });
    t.move(t.work(1));
    t.up(t.work(1));
    expect(t.sent).toEqual([hold('0:C8'), move('0:C8', work(1), 2)]);
    expect(over.y).toBeGreaterThan(under.y);
  });

  it('a card goes onto the pile of the middle it is let go on', () => {
    const t = seatAt(game());
    t.drag(t.at('0:S2'), t.slot(0));
    expect(t.sent).toEqual([hold('0:S2'), move('0:S2', slot(0))]);
  });

  // Regression (SMI-369): only the pointer and the card's middle counted, so at a big table, where a card of your hand
  // is twice the size of a pile in the middle, one let go with its pile under it was put back.
  it('let go with a pile that takes it mostly under it, and neither the pointer nor its middle over that pile, the card goes there', () => {
    const t = seatAt(table([{ waste: 'S2' }, ...Array.from({ length: 9 }, () => ({}))], { slots: [pile('S1', 1)] }), { W: 1636, H: 948 });
    const lay = t.card('0:S2');
    const [w, h] = [lay.s * CARD_W, lay.s * CARD_H];
    const hit = t.L.slotHit[0]!;
    const grip = { x: lay.x + 5, y: lay.y + 5 }; // by its corner
    const p = { x: hit.x - w / 2, y: hit.y + hit.h / 2 - h / 2 + 5 }; // its middle just left of the pile, which lies under its right half
    t.down(grip);
    t.move(by(grip, 30, -40));
    t.move(p);
    expect(inside(hit, p.x, p.y)).toBe(false);
    expect(inside(hit, centre(t).x, centre(t).y)).toBe(false);
    expect(w / 2 - 5).toBeGreaterThan(hit.w / 2); // (most of the pile)
    t.up(p);
    expect(t.sent).toEqual([hold('0:S2'), move('0:S2', slot(0))]);
  });

  it('an Ace comes down to the size of a pile over the felt, shows where it would start one, and starts it at that very point', () => {
    const t = seatAt(game());
    const at = room(t, '0:DA');
    t.down(t.at('0:DA'));
    t.move(by(t.at('0:DA'), 0, -20));
    expect(t.hand).toMatchObject({ held: { ace: true }, s: t.card('0:DA').s });
    expect(t.sight).toMatchObject({ over: false, felt: undefined });
    t.move(at);
    expect(t.hand?.phase === 'carried' && t.hand.s).toBeCloseTo(t.L.fs);
    expect(centre(t).x).toBeCloseTo(at.x);
    expect(t.sight).toMatchObject({ over: true, felt: { ok: true, rect: { w: t.L.fs * CARD_W } } });
    t.up(at);
    const to = toTable(t.L.felt, at.x, at.y);
    expect(t.sent).toEqual([hold('0:DA'), move('0:DA', { k: 'felt', x: Math.round(to.x * 1000) / 1000, y: Math.round(to.y * 1000) / 1000 })]);
  });

  it('an Ace let go on top of a pile starts one just clear of it, where its outline showed it would: by mouse and by finger alike', () => {
    const [{ w }, gap] = [cardSize(2, true), pileGap(2, true)];
    for (const size of [undefined, phone, { W: 844, H: 390, touch: true }, { W: 1636, H: 948, touch: false }]) {
      const t = seatAt(game(), size);
      const there = t.game.slots[0]!.at;
      t.down(t.at('0:DA'));
      bring(t, t.slot(0)); // the card itself on the pile: where a mouse that points at the pile has it
      const felt = t.sight?.felt;
      expect(felt?.ok).toBe(true);
      t.up(t.hand?.phase === 'carried' ? { x: t.hand.px, y: t.hand.py } : off);
      const sent = t.sent[1];
      const to = sent?.k === 'move' && sent.to.k === 'felt' ? sent.to : null;
      if (!to) throw new Error('not started on the felt');
      expect(t.game.slots.some((p) => p?.cards[0]?.id === '0:DA')).toBe(true); // the engine took it
      expect(Math.abs(to.x - there.x)).toBeCloseTo(w + gap, 2); // beside it, up against the room it keeps
      expect(to.y).toBeCloseTo(there.y, 2);
      const c = toScreen(t.L.felt, to);
      expect(felt!.rect.x + felt!.rect.w / 2).toBeCloseTo(c.x);
      expect(felt!.rect.y + felt!.rect.h / 2).toBeCloseTo(c.y);
    }
  });

  it('an Ace let go a little too near a pile starts one just clear of it, where its outline showed it would', () => {
    const t = seatAt(game());
    const [{ w }, gap] = [cardSize(2, true), pileGap(2, true)];
    const there = t.game.slots[0]!.at;
    const aim = { x: there.x + 0.7 * (w + gap), y: there.y };
    t.down(t.at('0:DA'));
    bring(t, toScreen(t.L.felt, aim));
    const felt = t.sight?.felt;
    expect(felt?.ok).toBe(true);
    t.up(t.hand?.phase === 'carried' ? { x: t.hand.px, y: t.hand.py } : off);
    expect(t.sent).toEqual([hold('0:DA'), move('0:DA', { k: 'felt', x: expect.any(Number), y: expect.any(Number) })]);
    const sent = t.sent[1];
    const to = sent?.k === 'move' && sent.to.k === 'felt' ? sent.to : null;
    if (!to) throw new Error('not started on the felt');
    expect(t.game.slots.some((p) => p?.cards[0]?.id === '0:DA')).toBe(true); // the engine took it
    expect(to.x - there.x).toBeGreaterThanOrEqual(w + gap);
    expect(to.x - there.x).toBeCloseTo(w + gap, 2); // up against the room the pile keeps, no further off
    expect(Math.hypot(to.x - aim.x, to.y - aim.y)).toBeLessThanOrEqual(w);
    const c = toScreen(t.L.felt, to);
    expect(felt!.rect.x + felt!.rect.w / 2).toBeCloseTo(c.x);
    expect(felt!.rect.y + felt!.rect.h / 2).toBeCloseTo(c.y);
  });

  it('an Ace let go where it may start a pile on the felt starts one there, though a Two of yours that would take it is within reach', () => {
    const t = seatAt(table([{ nertz: 'C3 DA', work: ['S5', 'H4', 'C2', 'CK'] }, {}], { slots: [pile('S1', 1)] }), { W: 844, H: 390, touch: true });
    const column = t.L.me!.workHit[2]!;
    t.down(t.at('0:DA'));
    bring(t, { x: column.x + column.w / 2, y: column.y - 0.5 * t.L.fs * CARD_W }); // straight above the Two, half a finger's reach off
    expect(t.sight).toMatchObject({ pile: undefined, felt: { ok: true } });
    t.up(t.hand?.phase === 'carried' ? { x: t.hand.px, y: t.hand.py } : off);
    expect(t.sent).toEqual([hold('0:DA'), move('0:DA', { k: 'felt', x: expect.any(Number), y: expect.any(Number) })]);
  });

  it('an Ace let go in a crowd, with no room within two cards of it, starts a pile at the nearest room there is, where its outline showed it would', () => {
    const { w, h } = cardSize(3, true);
    const [sx, sy] = [w + pileGap(3, true) + 0.01, h + pileGap(3, true) + 0.01]; // three rows of three piles, just clear of each other
    const aces = ['S1', 'H1', 'C1', 'D1'].flatMap((a) => [pile(a, 1), pile(a, 2)]).concat([pile('C1', 0)]);
    const crowd = table([{ nertz: 'C3 DQ', work: ['S5', 'H4', 'DA', 'CK'], waste: 'S2' }, { waste: 'S2' }, {}], {
      slots: aces.map((cards, i) => ({ cards, x: ((i % 3) - 1) * sx, y: (Math.floor(i / 3) - 1) * sy })),
    });
    const t = seatAt(crowd);
    t.down(t.at('0:DA'));
    const aim = { x: 0, y: 0 };
    bring(t, toScreen(t.L.felt, aim));
    const felt = t.sight?.felt;
    expect(felt?.ok).toBe(true);
    const placed = crowd.slots.flatMap((p) => (p ? [p.at] : []));
    const there = roomNear(aim, placed, 3, true)!;
    t.up(t.hand?.phase === 'carried' ? { x: t.hand.px, y: t.hand.py } : off);
    expect(t.sent).toEqual([hold('0:DA'), move('0:DA', { k: 'felt', ...there })]);
    expect(t.game.slots.some((p) => p?.cards[0]?.id === '0:DA')).toBe(true); // the engine took it
    expect(Math.hypot(there.x - aim.x, there.y - aim.y)).toBeGreaterThan(2 * w); // (no room within two cards of it)
    const c = toScreen(t.L.felt, there);
    expect(felt!.rect.x + felt!.rect.w / 2).toBeCloseTo(c.x);
    expect(felt!.rect.y + felt!.rect.h / 2).toBeCloseTo(c.y);
  });

  it('one card let go anywhere it is not played, far from the pile that was taken meanwhile: the server is asked whether that was a snipe all the same', () => {
    const t = seatAt(game());
    t.down(t.at('0:S2'));
    t.move(by(t.at('0:S2'), 0, -30));
    t.plays(1, move('1:S2', slot(0))); // the same card, there first: seen from half way
    t.up(off);
    expect(t.did).toEqual([tried('0:S2')]);
    expect(t.sent).toEqual([hold('0:S2'), release]);
  });

  it('one card let go on a pile of the middle that will not take it: the server is asked whether that was a snipe, with the top every pile had when the card was taken up', () => {
    const t = seatAt(game());
    t.down(t.at('0:S2'));
    t.move(by(t.at('0:S2'), 0, -30));
    t.plays(1, move('1:S2', slot(0))); // the same card, there first
    t.move(t.slot(0));
    t.up(t.slot(0));
    expect(t.did).toEqual([tried('0:S2')]);
    expect(t.sent).toEqual([hold('0:S2'), release]);
  });

  it('the same card played on a pile just before this one was taken up: the server is asked with the tops from before it, so that counts as a snipe too', () => {
    vi.useFakeTimers();
    const t = seatAt(game());
    vi.advanceTimersByTime(1000);
    t.plays(1, move('1:S2', slot(0))); // there first, but only just
    vi.advanceTimersByTime(PICKUP_GRACE - 50);
    t.drag(t.at('0:S2'), t.slot(0));
    expect(t.did).toEqual([tried('0:S2')]); // (the top before the Two)
    expect(t.sent).toEqual([hold('0:S2'), release]);
  });

  it('the same card played on a pile well before this one was taken up: the server is asked with the tops as they are, as the card never had that place', () => {
    vi.useFakeTimers();
    const t = seatAt(game());
    vi.advanceTimersByTime(1000);
    t.plays(1, move('1:S2', slot(0)));
    const then = t.game;
    vi.advanceTimersByTime(PICKUP_GRACE + 50);
    t.drag(t.at('0:S2'), t.slot(0));
    expect(t.did).toEqual([tried('0:S2', then)]); // (the Two on top)
    expect(t.sent).toEqual([hold('0:S2'), release]);
  });

  it('a pile cleared and begun again in its place just before this card was taken up: the server is asked of the new pile from its Ace, not of the one that is gone', () => {
    vi.useFakeTimers();
    const t = seatAt(table([{ nertz: 'C3 DQ', work: ['S5', 'H4', 'DA', 'CK'], waste: 'H2' }, { work: ['HA', 'H2'] }], { slots: [pile('S13', 1)] }));
    vi.advanceTimersByTime(1000);
    t.plays(1, { k: 'clear', slot: 0 });
    t.plays(1, move('1:HA', { k: 'felt', x: 0, y: 0 })); // (in the place the Spades left)
    vi.advanceTimersByTime(PICKUP_GRACE - 50);
    t.down(t.at('0:H2'));
    t.move(by(t.at('0:H2'), 0, -30));
    t.plays(1, move('1:H2', slot(0))); // the same card, there first
    t.up(off);
    expect(t.did).toEqual([{ k: 'tried', card: '0:H2', seen: t.game.slots.map(() => null) }]);
  });

  it('the pile took the card as the table was last drawn, but the game has moved on and the window will not play it: the card is put back, and the server is asked about that too', () => {
    const t = seatAt(game(), { scene: { plays: (intent) => intent.k !== 'move' } });
    t.drag(t.at('0:S2'), t.slot(0));
    expect(t.did).toEqual([tried('0:S2')]);
    expect(t.sent).toEqual([hold('0:S2'), release]);
  });

  it('nobody is asked about a run let go on the middle: only single cards go there', () => {
    const t = seatAt(table([{ nertz: 'C3', work: [['C8', 'H7'], 'D9', 'S5', 'CK'] }, {}], { slots: [pile('S1', 1)] }));
    const under = t.card('0:C8');
    t.drag({ x: under.x + 20, y: under.y + 4 }, t.slot(0));
    expect(t.did).toEqual([]);
    expect(t.sent).toEqual([hold('0:C8'), release]);
  });

  it('a press on the stock deals a group; one on another player\'s card, or on nothing, does nothing', () => {
    const t = seatAt(game());
    const stock = t.L.cards.find((c) => c.mine && c.pile === 'stock')!;
    t.tap(t.at(stock.card.id));
    t.down(off, 'stock'); // (the stock's empty place)
    t.up(off);
    expect(t.did).toEqual([{ k: 'deal' }, { k: 'deal' }]);
    t.tap(t.at('1:S2'));
    t.tap(off);
    expect(t.did).toHaveLength(2);
    expect(t.sent).toEqual([]);
    expect(t.hand).toBeNull();
  });

  it('nothing is started while nothing can be: the round is paused, or its end is playing out', () => {
    for (const t of [seatAt(game(), { room: { paused: { by: 'player', id: 1 } } }), seatAt(game(), { scene: { playingOut: true } }), seatAt(game(), { ...phone, room: { paused: { by: 'player', id: 1 } } })]) {
      t.drag(t.at('0:H4'), t.work(0));
      t.tap(t.at(t.L.cards.find((c) => c.mine && c.pile === 'stock')!.card.id));
      expect(t.sent).toEqual([]);
      expect(t.did).toEqual([]);
    }
  });

  it('a card that may not be held is not taken up', () => {
    const t = seatAt(game(), { scene: { plays: () => false } }); // (the line has just come back: nothing is played yet)
    t.down(t.at('0:H4'));
    t.move(t.work(0));
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([]);
  });

  it('while one pointer has a card no other takes anything up, nor moves it', () => {
    const t = seatAt(game());
    t.down(t.at('0:H4'));
    t.move(by(t.at('0:H4'), 40, -40));
    const was = t.hand;
    t.act({ k: 'down', pointer: 2, ...t.at('0:CK'), touch: false, main: true, on: { card: '0:CK' } });
    t.act({ k: 'move', pointer: 2, x: 5, y: 5 });
    t.act({ k: 'up', pointer: 2, x: 5, y: 5, touch: false });
    t.act({ k: 'cancel', pointer: 2 });
    expect(t.hand).toBe(was);
    expect(t.sent).toEqual([hold('0:H4')]);
  });

  it('a carry the browser cancels puts the card back; a press it cancels was nothing', () => {
    const t = seatAt(game());
    t.down(t.at('0:H4'));
    t.act({ k: 'cancel', pointer: 1 });
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([]);
    t.down(t.at('0:H4'));
    t.move(t.work(0));
    t.act({ k: 'cancel', pointer: 1 });
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([hold('0:H4'), release]);
  });

  it('Nertz is called with a card in hand: one that has somewhere to go may still land; one that has not is taken back by the table', () => {
    const t = seatAt(game());
    t.down(t.at('0:H4'));
    t.move(by(t.at('0:H4'), 0, -60));
    t.plays(1, { k: 'nertz' });
    expect(t.hand?.phase).toBe('carried');
    t.move(t.work(0));
    t.up(t.work(0));
    expect(t.sent).toEqual([hold('0:H4'), move('0:H4', work(0))]);

    const u = seatAt(game());
    u.down(u.at('0:CK'));
    u.move(by(u.at('0:CK'), 0, -60));
    u.plays(1, { k: 'nertz' });
    expect(u.hand).toBeNull();
    expect(u.sent).toEqual([hold('0:CK')]);
    u.drag(u.at('0:H4'), u.work(0)); // and nothing more can be started
    expect(u.sent).toEqual([hold('0:CK')]);
  });
});

describe('a card let go on a pile someone has just played up to it (a mouse, five at the table)', () => {
  // Seat 0's Nine of clubs, on its waste, for the clubs pile in the middle (its own Ace to Six). Seat 1 puts a Seven
  // on that pile; seat 2 carries an Eight there, and then takes up a Nine of its own.
  const race = (): GameState =>
    table([{ nertz: 'H3 DQ', work: ['S5', 'H4', 'D7', 'CK'], waste: 'C9' }, { waste: 'C7' }, { nertz: 'C8', waste: 'C9' }, {}, {}], { slots: [pile('C6', 0)] });
  const desk = { W: 2048, H: 1035 };
  /** The Seven on the pile; then seat 2's Eight in its hand, drawn carried across the felt in this window from here. */
  const sevenIn = (t: Seated): GameState => {
    vi.advanceTimersByTime(1000);
    t.plays(1, move('1:C7', slot(0)));
    vi.advanceTimersByTime(1200);
    t.plays(2, hold('2:C8'));
    return t.game;
  };
  /** The snapshot with the Eight on the pile reaches this window. */
  const eightIn = (t: Seated) => {
    t.plays(2, move('2:C8', slot(0)));
    t.plays(2, hold('2:C9'));
  };
  const takeNine = (t: Seated) => {
    t.down(t.at('0:C9'));
    t.move(by(t.at('0:C9'), 0, -40));
  };

  // The window judges the fit against the table as the server last sent it, from the moment its snapshot comes: a card
  // seen still gliding onto a pile (Table.tsx draws that) is on it already for the hand. So there is no moment after
  // the snapshot when a card let go on that pile is refused there.
  it.each([0, 170, 400, 650])('let go squarely on the pile %i ms after the snapshot with the Eight came, 230 ms after it was taken up, the Nine is played there, as its outline showed', (since) => {
    vi.useFakeTimers();
    const t = seatAt(race(), desk);
    sevenIn(t);
    const up = since - 230; // when the Nine is taken up, from the Eight's snapshot
    if (up < 0) {
      takeNine(t); // (while the Eight is still in seat 2's hand)
      vi.advanceTimersByTime(-up);
      eightIn(t);
    } else {
      eightIn(t);
      vi.advanceTimersByTime(up);
      takeNine(t);
    }
    vi.advanceTimersByTime(Math.min(230, since));
    t.move(t.slot(0));
    expect(t.sight?.pile).toEqual(t.L.slots[0]);
    t.up(t.slot(0));
    expect(t.sent).toEqual([hold('0:C9'), move('0:C9', slot(0))]);
    expect(t.did).toEqual([]);
  });

  it('let go on the pile while the Eight is still in seat 2\'s hand, it is put back: there is no outline, and the server is asked whether that was a snipe', () => {
    vi.useFakeTimers();
    const t = seatAt(race(), desk);
    const seven = sevenIn(t);
    takeNine(t);
    vi.advanceTimersByTime(230);
    t.move(t.slot(0));
    expect(t.sight?.pile).toBeUndefined();
    t.up(t.slot(0));
    expect(t.sent).toEqual([hold('0:C9'), release]);
    expect(t.did).toEqual([tried('0:C9', seven)]);
  });

  it('taken up a moment after the Eight came and let go just off the pile, it is put back, and the server is asked with the Seven on top: the tops from PICKUP_GRACE before it was taken up', () => {
    vi.useFakeTimers();
    const t = seatAt(race(), desk);
    const seven = sevenIn(t);
    eightIn(t);
    vi.advanceTimersByTime(PICKUP_GRACE - 3);
    takeNine(t);
    vi.advanceTimersByTime(230);
    const miss = right(t.L.slots[0]!, 1.5 * t.card('0:C9').s * CARD_W);
    t.move(miss);
    expect(t.sight?.pile).toBeUndefined();
    t.up(miss);
    expect(t.sent).toEqual([hold('0:C9'), release]);
    expect(t.did).toEqual([tried('0:C9', seven)]);
  });
});

describe('tap to move', () => {
  it('a tap (or a click) takes the card up where it lies: the server is told, it stands lifted, and no pointer has it; the next tap, on a pile that takes it, puts it there', () => {
    const t = seatAt(game());
    const lay = t.card('0:H4');
    t.tap(t.at('0:H4'));
    expect(t.sent).toEqual([hold('0:H4')]);
    expect(t.hand).toMatchObject({ phase: 'tapped', held: { k: 'card', id: '0:H4' }, at: { x: lay.x, y: lay.y - lay.s * CARD_H * 0.16 }, s: lay.s });
    expect(t.hand).not.toHaveProperty('pointer');
    t.move(t.work(0)); // the mouse goes over to the pile: the card stays where it stands
    expect(t.hand).toMatchObject({ phase: 'tapped', at: { x: lay.x } });
    expect(t.sight).toMatchObject({ felt: undefined, tray: false });
    t.tap(t.work(0));
    expect(t.sent).toEqual([hold('0:H4'), move('0:H4', work(0))]);
    expect(t.hand).toBeNull();
  });

  it('a tap anywhere else puts it back and does nothing more: it does not deal from the stock, nor take up another card', () => {
    const t = seatAt(game());
    t.tap(t.at('0:H4'));
    t.tap(t.at(t.L.cards.find((c) => c.mine && c.pile === 'stock')!.card.id));
    expect(t.sent).toEqual([hold('0:H4'), release]);
    t.tap(t.at('0:H4'));
    t.tap(t.at('0:CK'));
    expect(t.sent).toEqual([hold('0:H4'), release, hold('0:H4'), release]);
    expect(t.hand).toBeNull();
    expect(t.did).toEqual([tried('0:H4'), tried('0:H4')]); // (no deal, no nag: only the word of a card put back)
  });

  it('Escape puts a tapped card back, and leaves a carried one alone', () => {
    const t = seatAt(game());
    t.tap(t.at('0:H4'));
    t.act({ k: 'escape' });
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([hold('0:H4'), release]);
    t.down(t.at('0:H4'));
    t.move(t.work(0));
    t.act({ k: 'escape' });
    expect(t.hand?.phase).toBe('carried');
  });

  it('Space with a card tapped plays it where the mouse rests, if that pile takes it, then draws', () => {
    const t = seatAt(game());
    t.tap(t.at('0:S2'));
    t.act({ k: 'draw', mouse: middleOf(t.L.slotHit[0]!) });
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([hold('0:S2'), move('0:S2', slot(0))]);
    expect(t.did.at(-1)).toEqual({ k: 'deal' });
  });

  it('Space draws, and puts a tapped card back first with the mouse off the table or over nothing it goes on', () => {
    const t = seatAt(game());
    t.act({ k: 'draw' });
    expect(t.did).toEqual([{ k: 'deal' }]);
    t.tap(t.at('0:H4'));
    t.act({ k: 'draw' });
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([hold('0:H4'), release]);
    expect(t.did).toEqual([{ k: 'deal' }, tried('0:H4'), { k: 'deal' }]);
    t.tap(t.at('0:H4'));
    t.act({ k: 'draw', mouse: off });
    expect(t.hand).toBeNull();
    expect(t.sent.slice(-2)).toEqual([hold('0:H4'), release]);
  });

  it('Space while a card is dragged over a pile that takes it plays it there first, then draws', () => {
    const t = seatAt(game());
    const from = t.at('0:S2');
    t.down(from);
    t.move(by(from, 30, -40));
    t.move(middleOf(t.L.slotHit[0]!));
    t.act({ k: 'draw' });
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([hold('0:S2'), move('0:S2', slot(0))]);
    expect(t.did.at(-1)).toEqual({ k: 'deal' });
  });

  it('Space while a card is dragged over nothing puts it back first, and the button let go after does nothing more', () => {
    const t = seatAt(game());
    const from = t.at('0:H4');
    t.down(from);
    t.move(by(from, 30, -40));
    expect(t.hand?.phase).toBe('carried');
    t.act({ k: 'draw' });
    expect(t.hand).toBeNull();
    expect(t.did.at(-1)).toEqual({ k: 'deal' });
    const sent = t.sent.length;
    t.move(by(from, 60, -80));
    t.up(by(from, 60, -80));
    expect(t.hand).toBeNull();
    expect(t.sent.length).toBe(sent);
  });

  it('a tapped Ace starts its pile on the very spot of the felt that is tapped next', () => {
    const t = seatAt(game());
    const at = room(t, '0:DA');
    t.tap(t.at('0:DA'));
    t.tap(at);
    expect(t.sent).toEqual([hold('0:DA'), { k: 'move', cardId: '0:DA', count: 1, to: { k: 'felt', x: expect.closeTo(toTable(t.L.felt, at.x, at.y).x, 3), y: expect.closeTo(toTable(t.L.felt, at.x, at.y).y, 3) } }]);
  });

  it('tapped onto a pile of the middle that will not take it: the server is asked whether that was a snipe, as for a card let go there', () => {
    const t = seatAt(game());
    t.tap(t.at('0:S5'));
    t.tap(t.slot(0));
    expect(t.did).toEqual([tried('0:S5')]);
    expect(t.sent).toEqual([hold('0:S5'), release]);
  });

  it('tapped just beside a pile that would take it, a card goes back: a tap has no reach, only what is under the finger', () => {
    const t = seatAt(game(), phone);
    const hit = t.L.slotHit[0]!;
    const beside = { x: hit.x - 4, y: hit.y + hit.h / 2 };
    t.tap(t.at('0:S2'));
    t.tap(beside);
    expect(t.sent).toEqual([hold('0:S2'), release]);
    t.tap(t.at('0:S2'));
    t.tap(t.slot(0));
    expect(t.sent.at(-1)).toEqual(move('0:S2', slot(0)));
  });

  it('a tapped card may still be put down once Nertz is called', () => {
    const t = seatAt(game());
    t.tap(t.at('0:H4'));
    t.plays(1, { k: 'nertz' });
    t.tap(t.work(0));
    expect(t.sent).toEqual([hold('0:H4'), move('0:H4', work(0))]);
  });

  it('where the table rule is off a click takes nothing up, and a card is still carried', () => {
    const t = seatAt(game(), { scene: { tapToMove: false } });
    t.tap(t.at('0:H4'));
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([]);
    t.drag(t.at('0:H4'), t.work(0));
    expect(t.sent).toEqual([hold('0:H4'), move('0:H4', work(0))]);
  });
});

describe('a finger', () => {
  it('a tap that slips a few px is still a tap, with tap to play or without; further, and it is carried', () => {
    const t = seatAt(game(), phone);
    t.down(t.at('0:H4'));
    t.move(by(t.at('0:H4'), 7, 7));
    expect(t.hand?.phase).toBe('pressed');
    t.up(by(t.at('0:H4'), 7, 7));
    expect(t.hand?.phase).toBe('tapped');
    const far = seatAt(game(), phone);
    far.down(far.at('0:H4'));
    far.move(by(far.at('0:H4'), 12, 0));
    expect(far.hand?.phase).toBe('carried');
    const drags = seatAt(game(), { ...phone, scene: { tapToMove: false } });
    drags.down(drags.at('0:H4'));
    drags.move(by(drags.at('0:H4'), 7, 0));
    expect(drags.hand?.phase).toBe('pressed');
    drags.move(by(drags.at('0:H4'), 12, 0));
    expect(drags.hand?.phase).toBe('carried');
  });

  it('the card comes up as it is carried off, until its lower edge is just above the fingertip', () => {
    const t = seatAt(game(), phone);
    const from = t.at('0:H4');
    t.down(from);
    t.move(by(from, 22, 0)); // half the way along
    const half = t.hand;
    t.move(by(from, 120, 0)); // along your own row
    const d = t.hand;
    if (d?.phase !== 'carried' || half?.phase !== 'carried') throw new Error('not carried');
    expect(d.at.y + d.s * CARD_H).toBeCloseTo(from.y - 10);
    expect(half.at.y).toBeLessThan(t.card('0:H4').y);
    expect(half.at.y).toBeGreaterThan(d.at.y);
  });

  it('carried over your own hand, a card keeps the size and face it lay with; over the felt, on a phone it is the touch size, bigger than the piles, and on a desktop as it lay', () => {
    for (const [size, felt] of [[phone, 48], [{ W: 844, H: 390, touch: true }, 48], [{ ...phone, touch: false }, 48], [{}, null]] as const) {
      const t = seatAt(game(), size);
      const lay = t.card('0:S2');
      t.down(t.at('0:S2'));
      t.move(t.work(1)); // over your own work piles
      const d = t.hand;
      if (d?.phase !== 'carried') throw new Error('not carried');
      expect(d.s).toBeCloseTo(lay.s);
      expect(drawnMini(d.s * CARD_W)).toBe(drawnMini(lay.s * CARD_W));
      bring(t, t.slot(0)); // on the pile in the middle
      const s = t.hand?.phase === 'carried' ? t.hand.s : 0;
      expect(s * CARD_W).toBeCloseTo(felt ?? lay.s * CARD_W);
      if (felt) expect(s).toBeGreaterThan(t.L.fs);
    }
  });

  it('an Ace carried out of your hand on a phone keeps its size over your hand, and over the felt is the size of a pile in the middle', () => {
    for (const size of [phone, { W: 844, H: 390, touch: true }]) {
      const t = seatAt(game(), size);
      const lay = t.card('0:DA');
      t.down(t.at('0:DA'));
      t.move(t.work(0));
      expect(t.hand?.phase === 'carried' && t.hand.s).toBeCloseTo(lay.s);
      bring(t, room(t, '0:DA'));
      expect(t.hand?.phase === 'carried' && t.hand.s).toBeCloseTo(t.L.fs);
    }
  });

  it('the card is aimed by its own middle, not by the finger under it', () => {
    const t = seatAt(game(), phone);
    t.down(t.at('0:H4'));
    bring(t, t.work(0));
    const finger = t.hand?.phase === 'carried' ? { x: t.hand.px, y: t.hand.py } : off;
    expect(finger.y).toBeGreaterThan(t.work(0).y + 20);
    t.up(finger);
    expect(t.sent).toEqual([hold('0:H4'), move('0:H4', work(0))]);
  });

  it('a finger on a pile does not put there a card that is itself well off it; a mouse pointing at the same spot does', () => {
    const t = seatAt(game(), phone);
    const hit = t.L.me!.workHit[0]!;
    const spot = { x: hit.x + hit.w / 2, y: hit.y + 5 }; // just inside the top of the column
    t.down(t.at('0:H4'));
    t.move(spot);
    expect(centre(t).y).toBeLessThan(hit.y - 30);
    t.up(spot);
    expect(t.sent).toEqual([hold('0:H4'), release]);

    const mouse = seatAt(game(), { ...phone, touch: false });
    mouse.drag(mouse.at('0:H4'), spot);
    expect(mouse.sent).toEqual([hold('0:H4'), move('0:H4', work(0))]);
  });

  it('let go a little off a pile, a finger is taken to mean it; a mouse only if the card lies over it, or all but', () => {
    const t = seatAt(game(), phone);
    t.down(t.at('0:S2'));
    bring(t, right(t.L.slotHit[0]!, 20));
    t.up(t.hand?.phase === 'carried' ? { x: t.hand.px, y: t.hand.py } : off);
    expect(t.sent).toEqual([hold('0:S2'), move('0:S2', slot(0))]);

    const far = seatAt(game(), phone);
    far.down(far.at('0:S2'));
    bring(far, right(far.L.slotHit[0]!, 60));
    far.up(far.hand?.phase === 'carried' ? { x: far.hand.px, y: far.hand.py } : off);
    expect(far.sent).toEqual([hold('0:S2'), release]);

    const mouse = seatAt(game());
    mouse.drag(mouse.at('0:S2'), right(mouse.L.slotHit[0]!, (mouse.card('0:S2').s * CARD_W) / 2 + 10));
    expect(mouse.sent).toEqual([hold('0:S2'), release]);
  });

  it('a finger reaches about a card of the middle from a pile, on a tablet as on a phone; a mouse a quarter of that', () => {
    for (const size of [phone, { W: 820, H: 1180, touch: true }, { W: 1440, H: 900, touch: false }]) {
      const reach = (t: Seated) => (size.touch ? Math.max(26, t.L.fs * CARD_W) : (t.L.fs * CARD_W) / 4);
      const near = seatAt(game(), size);
      near.down(near.at('0:S2'));
      bring(near, right(near.L.slotHit[0]!, reach(near) * 0.8));
      expect(near.sight?.pile).toEqual(near.L.slots[0]); // what is shown is where it goes
      near.up(near.hand?.phase === 'carried' ? { x: near.hand.px, y: near.hand.py } : off);
      expect(near.sent).toEqual([hold('0:S2'), move('0:S2', slot(0))]);

      const far = seatAt(game(), size);
      far.down(far.at('0:S2'));
      bring(far, right(far.L.slotHit[0]!, reach(far) * 1.2));
      expect(far.sight?.pile).toBeUndefined();
      far.up(far.hand?.phase === 'carried' ? { x: far.hand.px, y: far.hand.py } : off);
      expect(far.sent).toEqual([hold('0:S2'), release]);
    }
  });

  describe('let go back where it came from, a card is put back, not put on a pile beside it that takes it', () => {
    /** Under a finger, carries the card taken up at `from` until its middle is at `c`, the finger well off `from` (the card risen all it will above it). */
    const aim = (t: Seated, from: Pt, c: Pt) => {
      t.down(from);
      t.move(by(from, 0, -150));
      const d = t.hand?.phase === 'carried' ? t.hand : null;
      t.move(by(c, d!.px - centre(t).x, d!.py - centre(t).y));
      expect(centre(t).x).toBeCloseTo(c.x);
      expect(centre(t).y).toBeCloseTo(c.y);
    };
    const letGo = (t: Seated) => t.up(t.hand?.phase === 'carried' ? { x: t.hand.px, y: t.hand.py } : off);

    /** Under a finger, takes up the card at `from`, carries it well off and brings the finger back to `f`: the card is drawn risen above it. */
    const fingerAt = (t: Seated, from: Pt, f: Pt) => {
      t.down(from);
      t.move(by(from, 0, -150));
      t.move(f);
    };

    it('a card off the waste, which on a phone lies just below the last work pile: over the waste it goes back; on the King that takes it, it goes there', () => {
      const queen = () => table([{ nertz: 'C3', work: ['S5', 'H4', 'DA', 'CK'], waste: 'HQ' }, {}]);
      const back = seatAt(queen(), phone);
      const [waste, column] = [back.L.me!.waste, back.L.me!.workHit[3]!];
      const from = { x: waste.x + waste.w / 2, y: waste.y + 2 };
      const home = { x: from.x, y: waste.y + 4 }; // just inside the top of the waste
      expect(home.y - (column.y + column.h)).toBeLessThan(Math.max(26, back.L.fs * CARD_W)); // the King's column is within reach all the same
      aim(back, from, home);
      expect(back.sight?.pile).toBeUndefined();
      letGo(back);
      expect(back.sent).toEqual([hold('0:HQ'), release]);

      for (const y of [waste.y - 1, column.y + column.h + 1]) {
        // just above the waste, over neither; just below the King's column, the waste nearer than the King: it goes back
        const near = seatAt(queen(), phone);
        aim(near, from, { x: from.x, y });
        expect(near.sight?.pile).toBeUndefined();
        letGo(near);
        expect(near.sent).toEqual([hold('0:HQ'), release]);
      }

      const on = seatAt(queen(), phone);
      aim(on, from, on.work(3));
      expect(on.sight?.pile).toEqual(on.L.me!.work[3]);
      letGo(on);
      expect(on.sent).toEqual([hold('0:HQ'), move('0:HQ', work(3))]);
    });

    // Regression (SMI-546, second pass): the work pile's column runs down through the room below its top card, to just
    // above the waste or the nertz pile, and a card risen above a finger on them is already up in it.
    it('the finger back on the waste or on the nertz pile, the card risen above it into the column of the work pile beside it, it goes back', () => {
      const deal = () => table([{ nertz: 'C3 HQ', work: ['SK', 'H4', 'D9', ''], waste: 'H9' }, {}, {}, {}, {}]);
      for (const [W, H] of [[393, 852], [411, 729]]) {
        for (const [id, i] of [['0:H9', 3], ['0:HQ', 0]] as const) {
          for (const k of [0.1, 0.25, 0.5, 0.75]) {
            const t = seatAt(deal(), { W, H, touch: true });
            const lay = t.card(id);
            const [w, h] = [lay.s * CARD_W, lay.s * CARD_H];
            const f = { x: lay.x + w / 2, y: lay.y + h * k };
            fingerAt(t, t.at(id), f);
            if (k <= 0.25 && i === 0) expect(inside(t.L.me!.workHit[i]!, centre(t).x, centre(t).y)).toBe(true); // the card is up in the column
            expect(t.sight?.pile, `${W}x${H} ${id} finger ${k} down it, middle at ${centre(t).x.toFixed(0)},${centre(t).y.toFixed(0)}`).toBeUndefined();
            t.up(f);
            expect(t.sent, `${W}x${H} ${id} finger ${k} down it`).toEqual([hold(id), release]);
          }
          const on = seatAt(deal(), { W, H, touch: true });
          aim(on, on.at(id), on.work(i));
          expect(on.sight?.pile).toEqual(on.L.me!.work[i]);
          letGo(on);
          expect(on.sent).toEqual([hold(id), move(id, work(i))]);
        }
      }
    });

    it('a card carried onto the top card of a long work pile, which comes down near the waste, goes on it, with the finger on the waste', () => {
      const deal = () => table([{ nertz: 'C3', work: ['S5', 'H4', 'DA', 'CK HQ CJ H10 C9'], waste: 'H8' }, {}]);
      const t = seatAt(deal(), phone);
      const top = t.L.me!.work[3]!;
      const waste = t.L.me!.waste;
      const f = { x: (waste.x + top.x + top.w) / 2, y: waste.y + 3 }; // over the waste, and below the top card
      fingerAt(t, t.at('0:H8'), f);
      expect(inside(top, centre(t).x, centre(t).y)).toBe(true);
      expect(t.sight?.pile).toEqual(top);
      t.up(f);
      expect(t.sent).toEqual([hold('0:H8'), move('0:H8', work(3))]);
    });

    it('a card off a work pile, let go just inside its own column with the Five that takes it a few px off, goes back; on the Five, it goes there', () => {
      const four = () => table([{ nertz: 'C3', work: ['S5', 'D4', 'CK', 'H9'] }, {}]);
      const back = seatAt(four(), phone);
      const own = back.L.me!.workHit[1]!;
      const from = back.at('0:D4');
      aim(back, from, { x: own.x + 2, y: from.y });
      expect(back.sight?.pile).toBeUndefined();
      letGo(back);
      expect(back.sent).toEqual([hold('0:D4'), release]);

      const on = seatAt(four(), phone);
      aim(on, from, on.work(0));
      expect(on.sight?.pile).toEqual(on.L.me!.work[0]);
      letGo(on);
      expect(on.sent).toEqual([hold('0:D4'), move('0:D4', work(0))]);
    });

    it('an Ace off a work pile that has risen up to the felt, let go over the felt with its middle still in that column, starts a pile there all the same', () => {
      const t = seatAt(table([{ nertz: 'S3', work: ['CK HQ CJ H10 C9 H8 C7 H6 C5 H4 C3 H2 SA', 'S5', 'D9', 'S8'] }, {}]), { W: 844, H: 390, touch: true });
      const column = t.L.me!.workHit[0]!;
      expect(column.y).toBeLessThan(t.L.me!.workHit[1]!.y); // it has risen above the row
      t.down(t.at('0:SA'));
      bring(t, { x: column.x + column.w / 2, y: column.y + 1 });
      expect(t.sight).toMatchObject({ pile: undefined, felt: { ok: true } });
      letGo(t);
      expect(t.sent).toEqual([hold('0:SA'), move('0:SA', { k: 'felt', x: expect.any(Number), y: expect.any(Number) })]);
    });
  });

  it('a tap that takes nothing up fans out the pile under it (or closes the one that is); the tap that takes a card up does not, nor the one that puts it down', () => {
    const t = seatAt(game(), phone);
    t.tap(t.at('0:H4'));
    t.tap(t.work(0));
    expect(t.sent).toEqual([hold('0:H4'), move('0:H4', work(0))]);
    expect(t.did).toEqual([]);
    t.tap(off);
    expect(t.did).toEqual([{ k: 'fan', ...off }]);

    const dragged = seatAt(game(), { ...phone, scene: { tapToMove: false } });
    dragged.tap(dragged.at('0:H4'));
    expect(dragged.did).toEqual([{ k: 'fan', ...dragged.at('0:H4') }]);
    expect(dragged.hand).toBeNull();
    expect(seatAt(game()).did).toEqual([]);
  });

  it('a mouse fans nothing out by clicking', () => {
    const t = seatAt(game(), { scene: { tapToMove: false } });
    t.tap(t.at('0:H4'));
    t.tap(off);
    expect(t.did).toEqual([]);
  });
});

describe('a finished pile of yours', () => {
  it('until it is in the tray nothing else is taken up or dealt: the player is told instead', () => {
    const t = seatAt(finished());
    t.drag(t.at('0:H4'), t.work(0));
    t.tap(t.at(t.L.cards.find((c) => c.mine && c.pile === 'stock')!.card.id));
    expect(t.did).toEqual([{ k: 'nag' }, { k: 'nag' }]);
    expect(t.sent).toEqual([]);
    expect(t.hand).toBeNull();
  });

  it('the whole pile is carried by its King to the tray, which shows when the pile is over it; the server is not told it is held', () => {
    const t = seatAt(finished());
    const tray = by({ x: t.L.trayHit.x, y: t.L.trayHit.y }, 20, 20);
    t.down(t.slot(0));
    t.move(by(t.slot(0), 60, 0));
    expect(t.hand).toMatchObject({ phase: 'carried', held: { k: 'pile', slot: 0 }, lead: '0:SK' });
    expect(t.hand?.ids).toEqual(t.L.cards.filter((c) => c.pile === 'slot').map((c) => c.card.id)); // (every card of the pile that is drawn)
    expect(t.sight).toMatchObject({ tray: false, report: null });
    t.move(tray);
    expect(t.sight?.tray).toBe(true);
    t.up(tray);
    expect(t.sent).toEqual([{ k: 'clear', slot: 0 }]);
    expect(t.hand).toBeNull();
  });

  it('the tray slides out to meet it and takes it anywhere it slid over, well short of where it rests', () => {
    const t = seatAt(finished());
    const far = { x: t.L.trayOpen.x + 4, y: t.L.trayOpen.y + 4 };
    expect(far.x).toBeLessThan(t.L.tray.x - t.L.slots[0]!.w);
    t.drag(t.slot(0), far);
    expect(t.sent).toEqual([{ k: 'clear', slot: 0 }]);
  });

  it('let go anywhere but over the tray it goes back, and nothing is sent', () => {
    const t = seatAt(finished());
    t.drag(t.slot(0), off);
    expect(t.sent).toEqual([]);
    expect(t.hand).toBeNull();
  });

  it('tapped, it stands in hand, and a tap on the tray takes it there; a tap anywhere else only puts it back', () => {
    const t = seatAt(finished());
    t.tap(t.slot(0));
    expect(t.hand).toMatchObject({ phase: 'tapped', held: { k: 'pile', slot: 0 } });
    t.tap(off);
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([]);
    t.tap(t.slot(0));
    t.tap(by({ x: t.L.trayHit.x, y: t.L.trayHit.y }, 20, 20));
    expect(t.sent).toEqual([{ k: 'clear', slot: 0 }]);
    expect(t.did).toEqual([]);
  });

  it('Nertz is called with the pile in hand: it is let go, and scores where it lies', () => {
    const t = seatAt(finished());
    t.down(t.slot(0));
    t.move(by(t.slot(0), 60, 0));
    t.plays(1, { k: 'nertz' });
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([]);
  });

  it('someone else\'s finished pile is not yours to take up', () => {
    const t = seatAt(table([{ nertz: 'C3', work: ['C5', 'H4', 'DA', 'CK'] }, {}], { slots: [pile('S13', 1)] }));
    t.drag(t.slot(0), off);
    t.tap(t.slot(0));
    expect(t.hand).toBeNull();
    expect(t.did).toEqual([]);
  });
});

describe('looking in the tray', () => {
  /** A point on the tray where it rests, on screen. */
  const onTray = (t: Seated): Pt => ({ x: t.L.tray.x + 3, y: t.L.tray.y + t.L.tray.h / 2 });
  const out = { k: 'look', out: true };
  const back = { k: 'look', out: false };
  /** As `game`, with two piles in the tray. */
  const played = (): GameState => table([{ nertz: 'C3 DQ', work: ['S5', 'H4', 'DA', 'CK'], waste: 'S2' }, {}], { tray: [pile('S13', 1), pile('H13', 1)] });

  it('a tap on the tray slides it out, the piles in it spread over it; a tap on it again slides it back, and it stays back', () => {
    const t = seatAt(played(), phone);
    const rest = t.L.cards.filter((c) => c.pile === 'tray').map((c) => c.y);
    const looks = () => t.did.filter((e) => e.k === 'look');
    t.tap(onTray(t));
    expect(looks()).toEqual([out]);
    expect(t.L.cards.filter((c) => c.pile === 'tray').map((c) => c.y)).not.toEqual(rest);
    t.tap(onTray(t));
    expect(looks()).toEqual([out, back]);
    expect(t.hand).toBeNull();
    expect(t.sent).toEqual([]);
    expect(t.L.cards.filter((c) => c.pile === 'tray').map((c) => c.y)).toEqual(rest);
    t.tap(onTray(t));
    expect(looks()).toEqual([out, back, out]);
  });

  it('the next press is never swallowed: on a card the slid-out tray lies over, it slides the tray back and takes the card up', () => {
    const t = seatAt(played(), phone);
    t.tap(onTray(t));
    // Upright, your last work pile is under it as it lies slid out.
    const hidden = t.L.cards.find((c) => c.mine && c.face === 'up' && inside(t.L.trayOpen, t.at(c.card.id).x, t.at(c.card.id).y))!.card.id;
    t.tap(t.at(hidden));
    expect(t.did.filter((e) => e.k === 'look')).toEqual([out, back]);
    expect(t.hand).toMatchObject({ phase: 'tapped', lead: hidden });
    expect(t.sent).toEqual([hold(hidden)]);
  });

  it('only on the tray itself: a tap just short of it does nothing', () => {
    const t = seatAt(played());
    t.tap({ x: t.L.tray.x - 4, y: t.L.tray.y + t.L.tray.h / 2 });
    expect(t.did).toEqual([]);
    expect(t.hand).toBeNull();
  });

  it('a click does it too; a press anywhere else slides it back and goes on to do what it does', () => {
    const t = seatAt(played());
    t.tap(onTray(t));
    t.tap(t.at('0:H4'));
    expect(t.did).toEqual([out, back]);
    expect(t.sent).toEqual([hold('0:H4')]);
  });

  it('only while the round is played', () => {
    for (const scene of [{ frozen: true }, { live: false }]) {
      const t = seatAt(played(), { scene });
      t.tap(onTray(t));
      expect(t.did).toEqual([]);
    }
  });

  it('a card taken up or carried off beside it does not slide it out, nor does a finished pile put in it', () => {
    const t = seatAt(game(), phone);
    const near = t.L.cards.filter((c) => c.mine && c.face === 'up').sort((a, b) => b.x - a.x)[0]!.card.id;
    t.tap(t.at(near));
    t.tap(t.at(near));
    t.drag(t.at(near), onTray(t));
    expect(t.did.filter((e) => e.k === 'look')).toEqual([]);

    const f = seatAt(finished());
    f.drag(f.slot(0), onTray(f));
    expect(f.sent).toEqual([{ k: 'clear', slot: 0 }]);
    expect(f.did).toEqual([]);
  });
});

describe('telling the others where the card is', () => {
  const at = (id: string): DragAt => ({ id, w: 0, h: [0, 0], p: [0, 0] });

  it('the first report goes at once, then at most DRAG_HZ a second: the last always goes out, late if need be', () => {
    vi.useFakeTimers();
    const out: string[] = [];
    const telling = reporter((r) => out.push(r.id));
    telling.tell(at('a'));
    telling.tell(at('b'));
    telling.tell(at('c'));
    expect(out).toEqual(['a']);
    vi.advanceTimersByTime(1000 / DRAG_HZ + 1);
    expect(out).toEqual(['a', 'c']);
    vi.advanceTimersByTime(1000);
    expect(out).toEqual(['a', 'c']);
    telling.tell(at('d'));
    expect(out).toEqual(['a', 'c', 'd']);
  });

  it('once it is stopped (the hand opened, the table is gone) nothing that was waiting is sent, and the next hand reports at once', () => {
    vi.useFakeTimers();
    const out: string[] = [];
    const telling = reporter((r) => out.push(r.id));
    telling.tell(at('a'));
    telling.tell(at('b'));
    telling.stop();
    vi.advanceTimersByTime(1000);
    expect(out).toEqual(['a']);
    telling.tell(at('c'));
    expect(out).toEqual(['a', 'c']);
  });

  it('a carried card is reported as it goes: how far from its pile in cards of the hand, where on the table, and how far along its way to a pile of the middle that takes it', () => {
    vi.useFakeTimers();
    const t = seatAt(game());
    const from = t.at('0:S2');
    const w = t.card('0:S2').s * CARD_W;
    t.down(from);
    t.move(by(from, w, -2 * w));
    expect(t.reports).toHaveLength(1);
    expect(t.reports[0]).toMatchObject({ id: '0:S2', h: [1, 2] });
    expect(t.reports[0]!.w).toBeGreaterThan(0);
    expect(t.reports[0]!.w).toBeLessThan(2); // (1 is the felt's edge, 2 the pile)
    t.move(by(t.slot(0), 0, 40));
    t.move(t.slot(0));
    expect(t.reports).toHaveLength(1); // not yet: too soon after the last
    vi.advanceTimersByTime(1000 / DRAG_HZ + 1);
    expect(t.reports).toHaveLength(2);
    const there = toTable(t.L.felt, t.slot(0).x, t.slot(0).y);
    expect(t.reports[1]).toMatchObject({ id: '0:S2', w: 2, p: [expect.closeTo(there.x, 2), expect.closeTo(there.y, 2)] });
    t.move(by(t.slot(0), 0, 5));
    t.up(by(t.slot(0), 0, 5));
    vi.advanceTimersByTime(1000);
    expect(t.reports).toHaveLength(2); // the hand is open: the report that was waiting is not sent
  });

  it('under a finger the card is over the felt before the finger is: it is on its way to a pile at the near edge all the same, and there when the card is', () => {
    const near = table([{ nertz: 'C3 DQ', work: ['S5', 'H4', 'DA', 'CK'], waste: 'S2' }, { waste: 'S2' }], { slots: [{ cards: pile('S1', 1), x: 0, y: 0.7 }] });
    const t = seatAt(near, phone);
    t.down(t.at('0:S2'));
    bring(t, by(t.slot(0), 0, t.L.fs * CARD_W * 0.35 + 2)); // two pixels short of the pile
    const finger = t.hand?.phase === 'carried' ? { x: t.hand.px, y: t.hand.py } : off;
    expect(offFelt(toTable(t.L.felt, finger.x, finger.y), 2)).toBeGreaterThan(0);
    expect(t.sight!.report!.w).toBeGreaterThan(1);
    expect(t.sight!.report!.w).toBeLessThan(2);
    bring(t, t.slot(0));
    expect(t.sight!.report!.w).toBe(2);
  });

  it('a card that stands tapped is reported where it stands, and one with no pile of the middle to go to has come no way', () => {
    vi.useFakeTimers();
    const t = seatAt(game());
    t.tap(t.at('0:H4'));
    expect(t.reports).toEqual([{ id: '0:H4', w: 0, h: [0, expect.closeTo(0.16 * (CARD_H / CARD_W), 2)], p: expect.anything() }]); // (standing where it was: no way out to the felt)
  });
});
