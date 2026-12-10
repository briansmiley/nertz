// Shots wait on the page's clock and are handed to the audio clock just before their moment: none is ever heard late,
// however long the page was away (a phone, in another app) while the audio clock stood still.
import { describe, expect, it } from 'vitest';
import { AHEAD_MS, GAINED_MS, LATE_MS, Lead, Pending, type Stop } from './pending';

/** Records each shot handed over: its moment (ms on the page's clock) and when it was handed over. */
function audio() {
  const given: { due: number; at: number; delay: number }[] = [];
  let now = 0;
  const shot = (due: number, cut: Stop = () => {}) => (delay: number) => (given.push({ due, at: now, delay }), cut);
  return { given, shot, at: (t: number) => (now = t) };
}

describe('Pending', () => {
  it('hands a shot near its moment to the audio clock at once', () => {
    const p = new Pending();
    const a = audio();
    p.add(0, 150, a.shot(150));
    expect(a.given).toEqual([{ due: 150, at: 0, delay: 0.15 }]);
    expect(p.next).toBeNull();
  });

  it('keeps one further ahead until just before its moment, then hands it over with the time that is left', () => {
    const p = new Pending();
    const a = audio();
    p.add(0, 1000, a.shot(1000));
    expect(p.next).toBe(1000 - AHEAD_MS);
    p.run(a.at(700));
    expect(a.given).toHaveLength(0);
    p.run(a.at(850));
    expect(a.given).toEqual([{ due: 1000, at: 850, delay: 0.15 }]);
    expect(p.next).toBeNull();
  });

  it('hands shots over earliest first, whatever order they were asked for in', () => {
    const p = new Pending();
    const a = audio();
    for (const due of [3000, 1000, 2000]) p.add(0, due, a.shot(due));
    expect(p.next).toBe(1000 - AHEAD_MS);
    for (let t = 0; t <= 3000; t += 100) p.run(a.at(t));
    expect(a.given.map((g) => g.due)).toEqual([1000, 2000, 3000]);
  });

  it('the wash, with the page away halfway through it: what came due while away is never heard, and the rest is in step', () => {
    const p = new Pending();
    const a = audio();
    const lands = Array.from({ length: 120 }, (_, k) => 1000 + k * 100); // a whisper every 100 ms, for 12 s
    for (const due of lands) p.add(0, due, a.shot(due));
    // The page looks at its timers every 50 ms, except from 3 s to 8 s, when it is in the background and nothing runs.
    for (let t = 0; t <= 14000; t += 50) if (t <= 3000 || t >= 8000) p.run(a.at(t));
    for (const g of a.given) {
      expect(g.at + g.delay * 1000).toBeCloseTo(Math.max(g.due, g.at)); // when it sounds is its moment...
      expect(g.at - g.due).toBeLessThanOrEqual(LATE_MS); // ...or, at the very most, a moment after it
    }
    const heard = a.given.map((g) => g.due);
    expect(heard.filter((d) => d > 3000 + AHEAD_MS && d < 8000 - LATE_MS)).toEqual([]);
    expect(heard.filter((d) => d <= 3000 + AHEAD_MS)).toEqual(lands.filter((d) => d <= 3000 + AHEAD_MS));
    expect(heard.filter((d) => d >= 8000)).toEqual(lands.filter((d) => d >= 8000));
    expect(p.next).toBeNull();
  });

  it('a shot stopped while it waits is never handed over; one stopped after is cut short', () => {
    const p = new Pending();
    const a = audio();
    let cut = 0;
    const waiting = p.add(0, 1000, a.shot(1000));
    const given = p.add(0, 2000, a.shot(2000, () => cut++));
    waiting();
    p.run(a.at(1000));
    p.run(a.at(1900));
    expect(a.given.map((g) => g.due)).toEqual([2000]);
    given();
    expect(cut).toBe(1);
    waiting(); // (and stopping one that is gone does nothing)
    expect(cut).toBe(1);
  });
});

// An audio clock that has got ahead of the page's plays whatever it is given late by as much (sound.ts makes another).
describe('Lead', () => {
  /** The clocks every 50 ms from `from` to `to` (ms on the page's clock), the audio's as `audio` has it: what it had gained by the end, and the most on the way. */
  function watch(lead: Lead, from: number, to: number, audio: (page: number) => number) {
    let [last, most] = [0, 0];
    for (let t = from; t <= to; t += 50) most = Math.max(most, (last = lead.at(t, audio(t))));
    return { last, most };
  }

  it('an audio clock that keeps the page\'s time has gained nothing, however long it took to start', () => {
    expect(watch(new Lead(5000, 0), 5000, 60_000, (t) => Math.max(0, t - 5300)).most).toBe(0);
  });

  it('one read a buffer at a time, or filling the speakers\' buffer as it starts, has gained less than is minded', () => {
    expect(watch(new Lead(0, 0), 0, 60_000, (t) => Math.floor(t / 93) * 93).most).toBeLessThan(GAINED_MS);
    expect(watch(new Lead(1000, 0), 1000, 60_000, (t) => (t < 1150 ? 0 : t - 1150 + 100)).most).toBeLessThan(GAINED_MS); // (100 ms counted off at once as it starts)
  });

  it('one that stood still while the page was away has gained nothing, then or after', () => {
    const audio = (t: number) => (t < 10_000 ? t : t < 40_000 ? 10_000 : t - 30_000);
    expect(watch(new Lead(0, 0), 0, 60_000, audio).most).toBe(0);
  });

  it('one that counted off a second the speakers never played has gained that second, and keeps it', () => {
    const lead = new Lead(0, 0);
    const audio = (t: number) => (t < 10_000 ? t : t + 1000);
    expect(watch(lead, 0, 9950, audio).most).toBe(0);
    expect(lead.at(10_000, audio(10_000))).toBeCloseTo(1000, 0);
    expect(watch(lead, 10_050, 20_000, audio).last).toBeGreaterThan(GAINED_MS);
  });

  it('what it gains a little at a time, each time the page is busy, adds up', () => {
    const lead = new Lead(0, 0);
    const audio = (t: number) => t + 90 * Math.floor(t / 2000); // (90 ms more every two seconds)
    expect(watch(lead, 0, 3950, audio).most).toBeLessThan(GAINED_MS);
    expect(watch(lead, 4000, 8000, audio).last).toBeGreaterThanOrEqual(GAINED_MS);
  });

  it('one that gained its second before it was first looked at (the page busy from the press that started it) has gained it all the same', () => {
    // Asked to start at 1 s, going 200 ms later, a second counted off meanwhile: first looked at at 3 s.
    expect(new Lead(1000, 0).at(3000, 3000 - 1200 + 1000)).toBeGreaterThan(GAINED_MS);
  });

  it('what it had gained is not lost by its standing still a while: what it gains after is on top of it', () => {
    const lead = new Lead(0, 0);
    watch(lead, 0, 9950, (t) => t);
    const some = watch(lead, 10_000, 20_000, (t) => t + 150).last; // (150 ms counted off, 10 s in)
    expect(some).toBeGreaterThan(100);
    expect(some).toBeLessThan(GAINED_MS);
    lead.stopped(20_000, 20_150); // (stopped as the page goes)
    lead.stopped(50_000, 20_150); // (and still, as it comes back half a minute on)
    const audio = (t: number) => 20_150 + (t - 50_000) + (t < 55_000 ? 0 : 100); // (going again; 100 ms more counted off, 5 s on)
    expect(watch(lead, 50_000, 54_950, audio).most).toBeLessThan(GAINED_MS);
    expect(watch(lead, 55_000, 56_000, audio).last).toBeGreaterThanOrEqual(GAINED_MS);
  });

  it('two clocks whose crystals differ have not gained on one another, however long they run', () => {
    expect(watch(new Lead(0, 0), 0, 3_600_000, (t) => t * 1.0002).most).toBeLessThan(1);
  });
});
