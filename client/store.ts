// What is kept outside any component, written once: something said to whoever listens (`signal`), and a value with
// whoever is told when it changes (`store`). Each module that keeps one says what its own is, and what else a change does.
import { useSyncExternalStore } from 'react';

export interface Signal<T = void> {
  /** Says it to everyone listening, in the order they came. */
  tell(said: T): void;
  /** Listens from now on. Returns the way to stop. */
  on(listener: (said: T) => void): () => void;
}

export function signal<T = void>(): Signal<T> {
  const listeners = new Set<(said: T) => void>();
  return {
    tell: (said) => {
      for (const l of listeners) l(said);
    },
    on: (l) => (listeners.add(l), () => void listeners.delete(l)),
  };
}

export interface Store<T> {
  get(): T;
  /** Another value in its place, told to everyone watching: nothing for the very one it has. */
  set(next: T): void;
  /** Calls `l` after every change. Returns the way to stop. */
  subscribe(l: () => void): () => void;
  /** The value, in a component, kept up to date. */
  use(): T;
}

export function store<T>(initial: T): Store<T> {
  let value = initial;
  const changed = signal();
  const get = (): T => value;
  return {
    get,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      changed.tell();
    },
    subscribe: changed.on,
    use: () => useSyncExternalStore(changed.on, get),
  };
}
