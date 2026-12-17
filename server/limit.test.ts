import { describe, expect, it } from 'vitest';
import { bucket, windowed } from './limit';

describe('so many in any stretch of time', () => {
  it('lets a key have its limit, and no more until one of them is the whole stretch ago', () => {
    let t = 0;
    const w = windowed<string>(2, 1000, () => t);
    expect(w.take('a')).toBe(true);
    t = 400;
    expect([w.take('a'), w.take('a')]).toEqual([true, false]);
    t = 999;
    expect(w.take('a')).toBe(false);
    t = 1000; // (the first is a whole stretch ago: it counts no more)
    expect([w.take('a'), w.take('a')]).toEqual([true, false]);
    t = 1399;
    expect(w.take('a')).toBe(false);
    t = 1400; // (and now the second)
    expect([w.take('a'), w.take('a')]).toEqual([true, false]);
  });

  it('counts each key apart', () => {
    const w = windowed<string>(1, 1000, () => 0);
    expect([w.take('a'), w.take('b'), w.take('a'), w.take('b')]).toEqual([true, true, false, false]);
  });

  it('keys can be anything, each itself and no other like it', () => {
    const w = windowed<object>(1, 1000, () => 0);
    const [ann, bob] = [{ name: 'Ann' }, { name: 'Ann' }];
    expect([w.take(ann), w.take(bob), w.take(ann)]).toEqual([true, true, false]);
  });

  it('says whether a key is full without counting anything, and counts without asking', () => {
    const w = windowed<string>(2, 1000, () => 0);
    expect([w.full('a'), w.full('a')]).toEqual([false, false]);
    w.count('a');
    expect(w.full('a')).toBe(false);
    w.count('a');
    expect(w.full('a')).toBe(true);
    w.count('a'); // (counted whether or not it may: past the limit, it is still full once one has gone by)
    expect(w.full('a')).toBe(true);
  });

  it('counts one as done when it was, if that is said', () => {
    let t = 500;
    const w = windowed<string>(1, 1000, () => t);
    w.count('a', 100);
    expect(w.full('a')).toBe(true);
    expect(w.full('a', 1099)).toBe(true);
    expect(w.full('a', 1100)).toBe(false);
    t = 1100;
    expect(w.take('a')).toBe(true);
  });

  it('gives back the last one counted, and nothing where there is none', () => {
    const w = windowed<string>(2, 1000, () => 0);
    w.give('a');
    expect([w.take('a'), w.take('a'), w.take('a')]).toEqual([true, true, false]);
    w.give('a');
    expect([w.take('a'), w.take('a')]).toEqual([true, false]);
    w.give('b'); // (nobody else's)
    expect(w.full('a')).toBe(true);
  });

  it('takes several at once only if that many more fit, and gives back the last several', () => {
    let t = 0;
    const w = windowed<string>(5, 1000, () => t);
    expect(w.take('a', 0, 3)).toBe(true);
    expect(w.take('a', 0, 3)).toBe(false); // (two left: none of the three taken)
    expect(w.full('a')).toBe(false);
    w.give('a', 2);
    expect(w.take('a', 0, 4)).toBe(true);
    expect(w.full('a')).toBe(true);
    w.give('a', 0); // (nothing)
    expect(w.full('a')).toBe(true);
    w.give('a', 99); // (all there is)
    expect(w.take('a', 0, 5)).toBe(true);
    t = 1000; // (each counted when it was taken: all a stretch ago)
    expect(w.take('a', t, 5)).toBe(true);
  });

  it('a limit of none is always full', () => {
    const w = windowed<string>(0, 1000, () => 0);
    expect([w.full('a'), w.take('a')]).toEqual([true, false]);
  });

  it('forgets the keys with nothing left to count, and nothing of those that have', () => {
    let t = 0;
    const w = windowed<number>(2, 1000, () => t);
    for (let k = 0; k < 10_000; k++) w.take(k);
    t = 600;
    expect(w.take(-1)).toBe(true);
    t = 1000; // (the ten thousand are a stretch ago; -1 is not)
    expect(w.take(-1)).toBe(true);
    expect(w.take(-1)).toBe(false);
    expect([w.take(0), w.take(0), w.take(0)]).toEqual([true, true, false]); // (forgotten or not, it counts from nothing)
    t = 1600;
    expect(w.take(-1)).toBe(true); // (its first, at 600, has gone by; its second, at 1000, has not)
    expect(w.take(-1)).toBe(false);
  });
});

describe('a budget filled again steadily', () => {
  it('begins with its burst, and is spent one at a time', () => {
    const b = bucket(3, 1, () => 0);
    expect([b.take(), b.take(), b.take(), b.take()]).toEqual([true, true, true, false]);
  });

  it('fills again at its rate, and never past its burst', () => {
    let t = 0;
    const b = bucket(2, 4, () => t); // (one every 250 ms)
    expect([b.take(), b.take(), b.take()]).toEqual([true, true, false]);
    t = 249;
    expect(b.take()).toBe(false);
    t = 250;
    expect([b.take(), b.take()]).toEqual([true, false]);
    t = 60_000; // (a long while: full, and no fuller)
    expect([b.take(), b.take(), b.take()]).toEqual([true, true, false]);
  });

  it('spends what a thing costs, if that much is left: what is refused costs nothing', () => {
    let t = 0;
    const b = bucket(100, 10, () => t);
    expect(b.take(60)).toBe(true);
    expect(b.take(60)).toBe(false);
    expect(b.take(40)).toBe(true); // (all that was left)
    expect(b.take(1)).toBe(false);
    t = 1000;
    expect([b.take(11), b.take(10), b.take(1)]).toEqual([false, true, false]);
  });

  it('goes by when a thing was done, if that is said', () => {
    const b = bucket(1, 1, () => 0);
    expect([b.take(1, 0), b.take(1, 500), b.take(1, 1000)]).toEqual([true, false, true]);
  });
});
