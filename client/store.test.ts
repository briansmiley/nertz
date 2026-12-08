import { describe, expect, it } from 'vitest';
import { signal, store } from './store';

describe('a signal', () => {
  it('says each thing to everyone listening, in the order they came', () => {
    const s = signal<number>();
    const heard: string[] = [];
    s.on((n) => heard.push(`a${n}`));
    s.on((n) => heard.push(`b${n}`));
    s.tell(1);
    s.tell(2);
    expect(heard).toEqual(['a1', 'b1', 'a2', 'b2']);
  });

  it('says nothing more to one that stopped listening, and the others still hear', () => {
    const s = signal<number>();
    const heard: string[] = [];
    const off = s.on((n) => heard.push(`a${n}`));
    s.on((n) => heard.push(`b${n}`));
    off();
    off(); // (twice is once)
    s.tell(1);
    expect(heard).toEqual(['b1']);
  });

  it('counts a listener once, however often it came', () => {
    const s = signal();
    let heard = 0;
    const l = () => void heard++;
    s.on(l);
    s.on(l);
    s.tell();
    expect(heard).toBe(1);
  });

  it('lets a listener stop listening, or another start, while it is being told', () => {
    const s = signal();
    const heard: string[] = [];
    const off = s.on(() => (heard.push('a'), off()));
    s.on(() => heard.push('b'));
    s.tell();
    s.tell();
    expect(heard).toEqual(['a', 'b', 'b']);
  });
});

describe('a store', () => {
  it('has what it was begun with, then whatever it was last set to', () => {
    const s = store(1);
    expect(s.get()).toBe(1);
    s.set(2);
    expect(s.get()).toBe(2);
  });

  it('tells whoever watches after each change, the new value already in place', () => {
    const s = store('a');
    const seen: string[] = [];
    s.subscribe(() => seen.push(s.get()));
    s.set('b');
    s.set('c');
    expect(seen).toEqual(['b', 'c']);
  });

  it('tells nobody of the very value it has', () => {
    const kept = { n: 1 };
    const s = store(kept);
    let told = 0;
    s.subscribe(() => void told++);
    s.set(kept);
    expect(told).toBe(0);
    s.set({ n: 1 }); // (another object is another value, whatever is in it)
    expect(told).toBe(1);
  });

  it('stops telling one that stopped watching', () => {
    const s = store(0);
    let told = 0;
    const off = s.subscribe(() => void told++);
    s.set(1);
    off();
    s.set(2);
    expect(told).toBe(1);
  });

  it('is in step when a watcher sets it again while being told', () => {
    const s = store(0);
    const seen: number[] = [];
    s.subscribe(() => {
      seen.push(s.get());
      if (s.get() === 1) s.set(2);
    });
    s.set(1);
    expect(s.get()).toBe(2);
    expect(seen).toEqual([1, 2]);
  });
});
