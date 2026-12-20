// A window's store (client/net.ts) at a real table (server/room.ts), with a line between them that takes its time: what
// the player does here against what the server makes of it, when snapshots come late, answers cross and races are lost.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Room } from '../server/room';
import { seatAt } from '../server/seat';
import { FakeConn, startRound } from '../server/testkit';
import { applyIntent, completedBy, deal, grab, inFlight, isHidden, isLive, mustClear } from '../shared/engine';
import { HEAR_MS, STOCK_CARD_MS } from '../shared/protocol';
import { hold, legalMoves, move, onto, pile, seeded, table } from '../shared/testkit';
import type { GameState, Intent, PlayerState, Sent } from '../shared/types';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('location', { origin: 'http://localhost:5173', search: '', reload() {} });
  vi.stubGlobal('history', { replaceState() {} });
  vi.stubGlobal('fetch', () => new Promise(() => {}));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A window at a table with one other player, play open, its line `ms` each way. */
async function atTable(game: GameState, ms: number) {
  vi.resetModules();
  /** How long what is sent now takes: each way, in the order it was sent whatever the delays. */
  const line = { up: 0, down: 0 };
  const way = (dir: keyof typeof line) => {
    let due = 0;
    return (fn: () => void) => {
      due = Math.max(due, Date.now() + line[dir]);
      setTimeout(fn, due - Date.now());
    };
  };
  const [up, down] = [way('up'), way('down')];
  const sent: Intent[] = [];
  /** The draws that got to the table, and whether it took them. */
  const drew: boolean[] = [];
  const room = new Room('TEST', { rng: seeded(1), schedule: (flush) => void setTimeout(flush, 0), hearMs: HEAR_MS, deal: () => ({ ...game, status: { at: 'dealing' } }) });
  let socket!: { onopen(): void; onmessage(e: { data: string }): void };
  const conn = { send: (msg: unknown) => down(() => socket.onmessage({ data: JSON.stringify(msg) })), close() {} };
  const seat = seatAt(conn, { find: () => room, open: () => room, taken() {}, released() {} });
  vi.stubGlobal(
    'WebSocket',
    class {
      static OPEN = 1;
      readyState = 1;
      constructor() {
        socket = this as never;
      }
      send(text: string) {
        const msg = JSON.parse(text) as { t: string; intent?: Intent };
        if (msg.t === 'intent') sent.push(msg.intent!);
        up(() => {
          const was = room.game?.players[0]?.waste;
          seat.hear(text);
          if (msg.intent?.k === 'draw') drew.push(room.game!.players[0]!.waste !== was);
        });
      }
      close() {}
    },
  );
  const net = await import('./net');
  net.create('Ada');
  socket.onopen();
  vi.advanceTimersByTime(1);
  const other = new FakeConn();
  room.join(other, 'Bo', 'tok-bo', true);
  vi.advanceTimersByTime(1);
  line.up = line.down = ms; // (from before play opens: the window's clock is as far behind the table's as a message takes)
  startRound(room, conn);
  vi.advanceTimersByTime(1000);
  sent.length = 0;
  let seq = 0;
  return {
    net,
    room,
    line,
    sent,
    drew,
    /** The kinds of what the window has sent. */
    kinds: () => sent.map((i) => i.k),
    /** Your hand as the server has it. */
    mine: (): PlayerState => room.game!.players[0]!,
    glide: (seat: number) => net.current().glides.get(net.current().room!.game!.players[seat]!.waste.at(-1)?.id ?? '')?.at,
    wait: (t: number) => void vi.advanceTimersByTime(t),
    /** A press on the stock, as the table takes it (client/Table.tsx). */
    press: () => net.pressStock(),
    /** The other player plays, at the server. */
    them: (intent: Sent) => room.handle(other, { t: 'intent', seq: seq++, intent }),
  };
}
const DRAW: Sent = { k: 'draw' };

describe('what can be done goes by the rules and the clock, whatever is being shown', () => {
  it('a draw made behind a turnover lands late by the server: the next one is drawn all the same, with nothing else going on', async () => {
    const t = await atTable(table([{ waste: 'D2 S3 D4 C5 H6 S7 D8', stock: [], rest: 0, work: ['H9'] }, {}]), 400);
    t.press(); // (the waste goes back: its faces are known, and so are those of the draw after)
    t.wait(25);
    t.press();
    t.wait(2735);
    t.press();
    t.wait(1000);
    expect(t.kinds()).toEqual(['draw', 'draw', 'draw']);
    expect(t.mine().waste).toHaveLength(6);
  });

  it('a draw sent before the last is answered is shown once: the answer, that the last was later at the table, does not put its cards back on the stock', async () => {
    const t = await atTable(table([{ waste: 'D2 S3 D4 C5 H6 S7 D8 C9 C10 H11', stock: [], rest: 0, work: ['H9'] }, {}]), 400);
    t.press();
    t.wait(25);
    t.press();
    t.wait(700);
    t.press();
    const wastes: number[] = [];
    for (let i = 0; i < 3000; i++) t.wait(1), wastes.push(t.net.current().room!.game!.players[0]!.waste.length);
    expect(t.drew).toEqual([true, true, true]);
    expect(new Set(wastes)).toEqual(new Set([6]));
  });

  it('a press while the server has yet to have that group down, though it lies here, is kept until it has', async () => {
    const t = await atTable(table([{ waste: 'D2 S3 D4 C5 H6 S7 D8', stock: [], rest: 0, work: ['H9'] }, {}]), 400);
    t.press();
    t.wait(25);
    t.press();
    t.wait(900);
    expect(t.glide(0)).toBe('over');
    t.press();
    t.wait(3000);
    expect(t.mine().waste).toHaveLength(6);
  });

  it('a press with the last of the stock drawn is not kept, whether its group is on its way here or lies here and not yet there: the waste stays', async () => {
    const t = await atTable(table([{ waste: 'D2 S3 D4', stock: [], rest: 0, work: ['H9'] }, {}]), 400);
    t.press();
    t.wait(115);
    t.press();
    t.wait(950);
    expect(t.glide(0)).toBe('over');
    t.press();
    t.wait(3000);
    expect(t.kinds()).toEqual(['draw', 'draw']);
    expect(t.mine().waste).toHaveLength(3);
  });

  for (const ms of [0, 150, 400])
    it(`somebody else's group seen late is down here as soon as they are known to have moved on (${ms} ms each way)`, async () => {
      const t = await atTable(table([{}, { work: ['H9'] }]), ms);
      t.line.down = ms + 300;
      t.them(DRAW);
      t.wait(10);
      t.line.down = ms;
      t.wait(520);
      t.them(hold(t.room.game!.players[1]!.work[0]!.cards[0]!.id));
      t.wait(ms + 5);
      expect(t.glide(1)).toBe('gliding');
    });

  for (const ms of [150, 400])
    it(`a card that has just come down can be taken up as a call comes sooner than expected (${ms} ms each way)`, async () => {
      const t = await atTable(table([{ stock: 'H2', rest: 0, work: ['S9'] }, { nertz: [], work: ['C9'] }], { slots: [pile('HA', 1)] }), ms);
      t.press();
      t.wait(ms);
      t.wait(175);
      t.line.down = ms - 40;
      t.them({ k: 'nertz' });
      t.wait(ms - 40 + 87);
      const top = t.mine().waste.at(-1)!.id;
      expect(t.net.current().room!.game!.status.at).toBe('grace');
      expect(t.glide(0)).not.toBe(1);
      t.net.send(hold(top));
      t.wait(1000);
      expect(t.kinds()).toEqual(['draw', 'hold', 'heard']);
      expect(t.mine().holding).toBe(top);
    });

  for (const ms of [150, 400])
    it(`a race lost with the card just turned up leaves its group lying there, and the next press is taken (${ms} ms each way)`, async () => {
      const t = await atTable(table([{ stock: 'H2 S6 C5', rest: 0, work: ['S9'] }, { work: ['H2'] }], { slots: [pile('HA', 1)] }), ms);
      t.press();
      t.wait(ms + 490);
      t.line.down = ms + 170;
      const mine = () => t.net.current().room!.game!.players[0]!;
      t.them(move(t.room.game!.players[1]!.work[0]!.cards[0]!.id, onto(t.room.game!.slots[0]!.cards[0].id)));
      for (let i = 0; i < 3000 && t.glide(0) !== 'gliding'; i++) t.wait(1);
      t.wait(116);
      const top = mine().waste.at(-1)!.id;
      if (isHidden(mine().waste.at(-1)!)) throw new Error('its face is not here');
      t.net.send(hold(top));
      t.wait(12);
      t.net.send(move(top, onto(t.room.game!.slots[0]!.cards[0].id)));
      const shown: unknown[] = [];
      for (let i = 0; i < 120; i++) t.wait(1), shown.push(t.glide(0));
      t.press();
      t.wait(3000);
      expect(shown.some((at) => typeof at === 'number')).toBe(false);
      expect(t.kinds().filter((k) => k === 'draw')).toHaveLength(2);
      expect(t.mine()).toMatchObject({ waste: [], stock: { length: 3 } });
    });

  it('a group of yours with its faces yet to come holds up nobody else\'s: their cards leave the stock a step apart', async () => {
    const t = await atTable(table([{}, {}]), 400);
    t.press();
    t.them(DRAW);
    t.wait(400 + 5);
    const at = [t.glide(1)];
    for (let i = 0; i < 2; i++) t.wait(STOCK_CARD_MS), at.push(t.glide(1));
    expect(at).toEqual([1, 2, 3]);
  });
});

describe('play at random, over a line whose delays are random', () => {
  /** How far a draw has got here, for telling that it never goes back. */
  const far = (at: number | 'gliding' | 'over') => (at === 'over' ? 5 : at === 'gliding' ? 4 : at);
  /** Carrying the finished pile of `seat` to the tray, if one waits. */
  const clears = (game: GameState, seat: number): Intent | undefined => {
    const done = game.slots.find((pile) => completedBy(pile) === seat);
    return done ? { k: 'clear', ace: done.cards[0]!.id } : undefined;
  };
  for (const ms of [5, 60, 150, 400])
    it(`shows each draw once, drops no press the rules would take, and has the same things to do as the table once it is quiet (${ms} ms each way)`, async () => {
      const seen = { pressed: 0, kept: 0, called: 0 };
      for (let seed = 1; seed <= 6; seed++) {
        const rng = seeded(seed);
        const t = await atTable(deal([0, 1], seeded(seed)), ms);
        const view = () => t.net.current().room!.game!;
        const me = () => view().players[0]!;
        const of = <T>(xs: readonly T[]): T | undefined => xs[Math.floor(rng() * xs.length)];
        const wait = (least: number, most: number) => {
          [t.line.up, t.line.down] = [ms * (1 + rng()), ms * (1 + rng())];
          t.wait(Math.round(least + rng() * (most - least)));
        };
        const shown = new Map<string, number>();
        t.net.subscribe(() => {
          const game = t.net.current().room?.game;
          for (const p of game?.players ?? []) {
            for (const c of p.stock) shown.delete(c.id); // (drawn again, it is another draw)
            const top = p.waste.at(-1)?.id;
            const glide = p.draw && t.net.current().glides.get(top!);
            if (!glide) continue;
            if (far(glide.at) < (shown.get(top!) ?? 0)) throw new Error(`the draw of ${top} went back to ${glide.at}`);
            shown.set(top!, far(glide.at));
          }
        });
        for (let turn = 0; turn < 40 && isLive(t.room.game!); turn++) {
          for (let i = 0; i < 6; i++) {
            const roll = rng();
            if (mustClear(view(), 0)) t.net.send(clears(view(), 0)!);
            else if (roll < 0.45) {
              const [draws, top] = [t.kinds().filter((k) => k === 'draw').length, me().waste.at(-1)?.id];
              const takes = t.net.playable(DRAW) && (me().stock.length > 0 || t.net.current().glides.get(top ?? '')?.at === 'over');
              t.press();
              const went = () => t.kinds().filter((k) => k === 'draw').length > draws;
              if (takes) {
                seen.pressed++;
                if (!went()) seen.kept++, wait(4 * ms + 1000, 4 * ms + 1000); // (its faces may be a round trip away)
                expect(went() || me().waste.at(-1)?.id !== top).toBe(true);
              }
            } else if (roll < 0.7) {
              // A card taken up, and put somewhere or back: the waste's top, the card under its group, one of a work pile.
              const n = me().draw?.n ?? 0;
              const card = of([me().waste.at(-1), me().waste.at(-1), me().waste.at(-1 - n), me().nertz.at(-1), ...me().work.map((w) => w.cards.at(-1))])?.id;
              if (card && t.net.send(hold(card))) {
                if (me().draw === null && n) seen.called++;
                wait(5, 150);
                const put = of(legalMoves(view(), 0).filter((m) => m.k === 'move' && m.cardId === card));
                if (me().holding === card) t.net.send(put ?? { k: 'release' });
              }
            } else {
              t.them(clears(t.room.game!, 1) ?? of(legalMoves(t.room.game!, 1)) ?? DRAW);
            }
            wait(5, 320);
          }
          // Quiet: everything is answered, and nothing is on its way.
          t.net.send({ k: 'release' });
          t.wait(4 * ms + 2500);
          const table = t.room.game!;
          if (!isLive(table)) break;
          const now = 1e9; // (long after anything was drawn)
          const ids = [...me().nertz, ...me().waste, ...me().stock, ...me().work.flatMap((w) => w.cards)].map((c) => c.id);
          expect(inFlight(view(), me(), t.net.current().now)).toBeNull();
          expect(t.net.playable(DRAW)).toBe(applyIntent(table, 0, DRAW, now).ok);
          expect(ids.filter((id) => t.net.playable(hold(id)))).toEqual(ids.filter((id) => applyIntent(table, 0, hold(id), now).ok));
          const top = me().waste.at(-1)?.id;
          if (top) expect(grab(view(), 0, top, t.net.current().now)).not.toBeNull(); // (by the clock the table is drawn by too)
        }
        t.room.close();
        t.net.leave();
      }
      expect(Math.min(seen.kept, seen.called)).toBeGreaterThan(0); // (there were such presses, and draws called off)
      expect(seen.pressed).toBeGreaterThan(100);
    });
});
