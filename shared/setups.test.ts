import { describe, expect, it } from 'vitest';
import { isHidden, NERTZ_SIZE } from './engine';
import { parseSetup, setupCode, setUpCoded, type CodedTable } from './setups';
import { faceDown } from './settings';
import { checkInvariants, inPlay, seats, seeded } from './testkit';
import type { AnyCard, GameState } from './types';

const face = (x: AnyCard) => (isHidden(x) ? '?' : `${x.rank === 10 ? 'T' : 'A23456789TJQK'[x.rank - 1]}${x.suit}`);
/** A pile's cards top first, as a code writes them. */
const top = (pile: readonly AnyCard[]) => [...pile].reverse().map(face);
const table = (code: string): CodedTable => {
  const t = parseSetup(code);
  if ('error' in t) throw new Error(t.error);
  return t;
};
const laid = (code: string, seed = 1): GameState => {
  const t = table(code);
  return setUpCoded(inPlay(seats(t.seated), seeded(seed)), t);
};

describe('a set-up code (`?setup=`)', () => {
  it('reads seats, hands, piles and cards, with the shorthands', () => {
    expect(table('10_nA*')).toEqual({ seated: 10, hands: [{ n: { cards: ['S', 'H', 'D', 'C'].map((suit) => ({ suit, rank: 1 })), rest: true } }] });
    expect(table('nAS')).toMatchObject({ seated: 2 }); // two at the table if not said
    expect(table('nAS_1KS_')).toMatchObject({ seated: 3 }); // or one per hand
    expect(table('5')).toEqual({ seated: 5, hands: [] });
    // 10 and T are the same rank, and cards may be written in either case.
    expect(table('19sth')).toEqual(table('19S10H'));
    expect(table('nADAC-.w2S.sKH.mQH')).toEqual({
      seated: 2,
      hands: [
        {
          n: { cards: [{ suit: 'D', rank: 1 }, { suit: 'C', rank: 1 }], rest: false },
          w: { cards: [{ suit: 'S', rank: 2 }], rest: true },
          s: { cards: [{ suit: 'H', rank: 13 }], rest: true },
          m: { cards: [{ suit: 'H', rank: 12 }], rest: true },
        },
      ],
    });
  });

  it('writes a table back as the code it was read from, in full', () => {
    for (const code of ['10_nASAHADAC', '3_nADAC-.1QHKS.4TD.wJC.s2H3H.m5S_n-_', '2', '4__1AS_2_3']) {
      expect(setupCode(table(code))).toBe(code);
      expect(table(setupCode(table(code)))).toEqual(table(code));
    }
    expect(setupCode(table('10_nA*'))).toBe('10_nASAHADAC');
    expect(table('10_nA')).toEqual(table('10_nA*'));
    expect(table('10f_nA')).toEqual({ ...table('10_nA'), level: 'fast' });
    expect(table('2i_nA')).toEqual({ ...table('2_nA'), level: 'insane' });
    expect(table('3X')).toEqual({ seated: 3, hands: [], level: 'faster' });
    expect(table('3_nA').level).toBeUndefined();
    expect(setupCode(table('4m_nKS'))).toBe('4m_nKS');
    expect(table('n2A')).toEqual(table('n2*A*'));
  });

  it('says what is wrong with a bad code', () => {
    const bad = (code: string) => (parseSetup(code) as { error: string }).error;
    expect(bad('nZZ')).toMatch(/not a card/);
    expect(bad('nAX')).toMatch(/not a card/);
    expect(bad('3q_nA')).toMatch(/speed is s, m, f, x or i/);
    expect(bad('xAS')).toMatch(/a pile is/);
    expect(bad('nAS.1AS')).toMatch(/AS twice in one deck/);
    expect(bad('n3S.m5S')).toMatch(/3S twice/); // the middle's pile holds the 3 too
    expect(bad('nA*.nKS')).toMatch(/n named twice/);
    expect(bad('1KSQS')).toMatch(/work pile/);
    expect(bad('n' + 'A*2*3*4*')).toMatch(/at most 13/);
    expect(bad('sAS-')).toMatch(/stock/);
    expect(bad('11')).toMatch(/from 2 to 10/);
    expect(bad('1')).toMatch(/from 2 to 10/);
    expect(bad('2_nAS_nAS_nAS')).toMatch(/3 hands for 2/);
  });

  it('lays out every hand as named, the rest as dealt, and keeps every invariant', () => {
    const g = laid('10_nA*');
    expect(checkInvariants(g)).toBeNull();
    expect(g.players).toHaveLength(10);
    for (const p of g.players) {
      expect(top(p.nertz).slice(0, 4)).toEqual(['AS', 'AH', 'AD', 'AC']);
      expect(p.nertz).toHaveLength(NERTZ_SIZE);
      expect(p.work.map((w) => [w.cards.length, w.down])).toEqual(faceDown(10).map((d) => [d + 1, d]));
    }
  });

  it('lays out piles exactly, the middle, the waste and the stock, a hand each', () => {
    const g = laid('3_nADAC-.1QHKS.4TD-.w2S3S.s9C.m5H_n-_');
    expect(checkInvariants(g)).toBeNull();
    const [me, two, three] = g.players;
    expect(top(me!.nertz)).toEqual(['AD', 'AC']);
    expect(top(me!.work[0]!.cards).slice(0, 2)).toEqual(['QH', 'KS']);
    expect(me!.work[0]!.down).toBe(me!.work[0]!.cards.length - 2);
    expect(me!.work[0]!.cards.length).toBe(2 + faceDown(3)[0]!);
    expect([me!.work[3]!.cards.map(face), me!.work[3]!.down]).toEqual([['TD'], 0]);
    expect(top(me!.waste)).toEqual(['2S', '3S']);
    expect(face(me!.stock.at(-1)!)).toBe('9C');
    expect(g.slots.filter((s) => s).map((s) => s!.cards.map(face))).toEqual([['AH', '2H', '3H', '4H', '5H']]);
    expect(two!.nertz).toEqual([]);
    expect(three!.nertz).toHaveLength(NERTZ_SIZE);
  });
});
