// Done, over things each kept as it is changed: what is still being typed in any of them is kept too, before they are put away.
import { useLayoutEffect, type RefObject } from 'react';

/** In the order they are kept: a first name may move the page, so the page's address is after it. */
const ORDER = ['name', 'page', 'password'] as const;

/** For each with something that may still be to keep, a way to keep it: whether it is (at once, if there is nothing). One that is not is still there to change. */
export type Settles = RefObject<Partial<Record<(typeof ORDER)[number], () => Promise<boolean>>>>;

export function useSettle(settles: Settles, which: (typeof ORDER)[number], keep: () => Promise<boolean>): void {
  useLayoutEffect(() => {
    settles.current[which] = keep;
    return () => void delete settles.current[which];
  });
}

/** Everything kept, one after another: false at the first that is not. */
export async function settled(settles: Settles): Promise<boolean> {
  for (const which of ORDER) if (!(await (settles.current[which]?.() ?? true))) return false;
  return true;
}
