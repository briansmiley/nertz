import { describe, expect, it } from 'vitest';
import type { RealLine, RealPerson } from '../shared/types';
import { bestOf, comesTo, hasScore, latestFirst, offered, OFFERED, scoreOf, toAdd } from './realPlayers';

const person = (handle: string, name = handle, you = false): RealPerson => ({ who: `who-${handle}`, name, handle, you });
const game = (...handles: (string | null)[]): Pick<RealLine, 'players'> => ({ players: handles.map((handle) => ({ name: handle ?? 'Guest', you: false, handle })) });
const names = (typed: string, free: RealPerson[]): string[] => toAdd(free, typed).offers.map((o) => `${o.name}${o.note ? ` (${o.note})` : ''}`);

describe('who is offered for a real game', () => {
  it('a guest can be typed with nobody to offer: following nobody, or with everyone on the sheet already', () => {
    expect(toAdd([], '')).toEqual({ offers: [], more: 0 });
    expect(toAdd([], ' Grandma  Wilhelmina ')).toEqual({ offers: [{ name: 'Grandma Wilhelmina', note: 'guest' }], more: 0 });
  });

  it('those what is typed is in come first (Enter takes the first), then the guest by that name', () => {
    const free = [person('rosie', 'Rosie'), person('sam', 'Sam'), person('ambrose', 'Ambrose')];
    expect(names('ros', free)).toEqual(['Rosie', 'Ambrose', 'ros (guest)']);
    // (Someone and a guest of one name: both, to choose between.)
    expect(names('Sam', free)).toEqual(['Sam', 'Sam (guest)']);
    expect(names('zed', free)).toEqual(['zed (guest)']);
  });

  it('of a name many have, each is found by their handle, after those whose name it is', () => {
    const sams = Array.from({ length: 10 }, (_, i) => person(`sam-${i}`, 'Sam'));
    expect(toAdd(sams, 'sam-9').offers[0]).toEqual(sams[9]);
    expect(names('ro', [person('rose', 'Anna'), person('anna', 'Ro')])).toEqual(['Ro', 'Anna', 'ro (guest)']);
    expect(offered([person('ada', 'Ada', true), person('sam-1', 'Sam'), person('sam-2', 'SAM'), person('bo', 'Bo')]).map((o) => o.note)).toEqual(['you', 'sam-1', 'sam-2', undefined]);
  });

  it('of many, no more than are offered at once, and how many besides; the guest is offered all the same', () => {
    const many = Array.from({ length: 130 }, (_, i) => person(`p${i}`, `Person ${i}`));
    expect(toAdd(many, '').offers).toHaveLength(OFFERED);
    expect(toAdd(many, '').more).toBe(130 - OFFERED);
    const typed = toAdd(many, 'person 1');
    expect(typed.offers.at(-1)).toEqual({ name: 'person 1', note: 'guest' });
    expect(typed.offers).toHaveLength(OFFERED + 1);
    expect(typed.more).toBe(41 - OFFERED);
    // (One more than that is offered, sooner than said to be one more.)
    expect(toAdd(many.slice(0, OFFERED + 1), '')).toMatchObject({ more: 0, offers: { length: OFFERED + 1 } });
    expect(toAdd(many.slice(0, OFFERED + 2), '')).toMatchObject({ more: 2, offers: { length: OFFERED } });
  });

  it('you are first, and then those of your latest real games, whoever was in the last of them first', () => {
    const people = [person('ada', 'ada', true), person('bo'), person('cleo'), person('dev'), person('elif')];
    expect(latestFirst(people, []).map((p) => p.handle)).toEqual(['ada', 'bo', 'cleo', 'dev', 'elif']);
    // (A guest, and someone since no longer among them, are nobody here.)
    expect(latestFirst(people, [game('elif', null, 'cleo'), game('dev', 'cleo', 'gone')]).map((p) => p.handle)).toEqual(['ada', 'cleo', 'elif', 'dev', 'bo']);
  });
});

describe('what is typed for a score', () => {
  it('is that score, or none for nothing', () => {
    expect(['7', '-4', '12', '-26', '52', '0', '-0', '07'].map(scoreOf)).toEqual([7, -4, 12, -26, 52, 0, 0, 7]);
    expect(scoreOf('')).toBeNull();
  });
  it('is read as the sheet itself writes it, and with spaces around it', () => {
    expect(['\u221212', ' -17 ', '\n8\n', '\u22120'].map(scoreOf)).toEqual([-12, -17, 8, 0]);
  });
  it('is no score, and never another one, when it does not read as one', () => {
    for (const text of ['-', '\u2212', '7\u22124', '1 2', '7-4', '53', '-27', '712', '1.5', '1.', '1e1', '+', ' ', 'x']) expect(scoreOf(text), text).toBeUndefined();
  });
});

describe('taking a player out of a real game', () => {
  it('is asked about only for one with a score, a nought among them', () => {
    const rounds = [[12, null, null], [7, null, 0]];
    expect(hasScore(rounds, 0)).toBe(true);
    expect(hasScore(rounds, 1)).toBe(false);
    expect(hasScore(rounds, 2)).toBe(true);
    expect(hasScore([], 0)).toBe(false);
  });
});

describe('what a player of a real game comes to', () => {
  const rounds = [[10, 4, null], [3, null, null], [-1, 5, null]];
  it('is their total, or their average over the rounds they played alone', () => {
    expect([0, 1, 2].map((seat) => comesTo(rounds, seat, false))).toEqual([12, 9, 0]);
    expect([0, 1, 2].map((seat) => comesTo(rounds, seat, true))).toEqual([4, 4.5, null]); // (the third sat them all out)
  });
  it('is the best of those who played alone: sitting every round out beats nobody', () => {
    expect(bestOf([[-3, -2, null]], 3, false)).toBe(-2);
    expect(bestOf([[-3, null, null]], 3, false)).toBeNull();
    expect(bestOf([[-3, 0, null]], 3, true)).toBe(0);
    expect(bestOf([[4, 4]], 2, false)).toBeNull();
  });
  it('counts a round of nought as played', () => {
    expect(comesTo([[6], [0]], 0, true)).toBe(3);
  });
});
