// How often something may be done, written once. Two kinds: so many times in any stretch of time, each time counted
// until it is that long ago (`windowed`); and a budget spent as it goes and filled again steadily, up to a burst
// (`bucket`). Whoever limits something says which, how much, and by what it is counted. Nothing of Node's own: the
// room keeps one, and a window that plays offline runs the room (client/local.ts; client/bundle.test.ts holds every
// such file to it).

/** At most so many in any stretch of time, counted apart for each key. */
export interface Windowed<K> {
  /** Whether `key` has had all it may, as of `at`. */
  full(key: K, at?: number): boolean;
  /** One more counted against `key`, as done at `at`: whether or not it may have had it. */
  count(key: K, at?: number): void;
  /** `n` (one, unless said) counted at once, if that many more fit: whether they did. */
  take(key: K, at?: number, n?: number): boolean;
  /** The last `n` (one, unless said) counted against `key` were not done after all. */
  give(key: K, n?: number): void;
}

/**
 * At most `limit` in any `ms`, for each key. A key with nothing left to count is forgotten: all such are looked for
 * once every `ms`, so what is kept is never more than the keys of the last two stretches.
 */
export function windowed<K>(limit: number, ms: number, now: () => number = Date.now): Windowed<K> {
  const counted = new Map<K, number[]>();
  let swept = -Infinity;
  const live = (key: K, at: number): number[] => {
    if (at - swept >= ms) {
      swept = at;
      for (const [k, times] of counted) if (times.every((t) => at - t >= ms)) counted.delete(k);
    }
    return (counted.get(key) ?? []).filter((t) => at - t < ms);
  };
  const full = (key: K, at = now()): boolean => live(key, at).length >= limit;
  const count = (key: K, at = now()): void => void counted.set(key, [...live(key, at), at]);
  return {
    full,
    count,
    take: (key, at = now(), n = 1) => {
      const times = live(key, at);
      if (times.length + n > limit) return false;
      counted.set(key, [...times, ...Array<number>(n).fill(at)]);
      return true;
    },
    give: (key, n = 1) => {
      const times = counted.get(key);
      if (times?.length && n > 0) counted.set(key, times.slice(0, Math.max(0, times.length - n)));
    },
  };
}

/** A budget, spent as it goes and filled again steadily. Whoever it limits keeps it, and it goes with them. */
export interface Bucket {
  /** Spends `cost` (1, unless said) if that much is left, as of `at`: whether it was. */
  take(cost?: number, at?: number): boolean;
}

/** A budget of `burst` to begin with, filled again at `perSecond` and never past `burst`. */
export function bucket(burst: number, perSecond: number, now: () => number = Date.now): Bucket {
  let left = burst;
  let filled = now();
  return {
    take: (cost = 1, at = now()) => {
      left = Math.min(burst, left + ((at - filled) / 1000) * perSecond);
      filled = at;
      if (left < cost) return false;
      left -= cost;
      return true;
    },
  };
}
