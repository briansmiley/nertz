import { useRef, useState } from 'react';

/** Show a choice at once. Once the latest request settles, the server's value takes over again, including on failure. */
export function useChoice<T extends boolean | string | number>(current: T, ask: (next: T) => Promise<unknown>): [T, (next: T) => void] {
  const [asked, setAsked] = useState<T | null>(null);
  const latest = useRef(0);
  const choose = (next: T) => {
    setAsked(next);
    const request = ++latest.current;
    const settled = () => {
      if (latest.current === request) setAsked(null);
    };
    void ask(next).then(settled, settled);
  };
  return [asked ?? current, choose];
}

export function useSwitch(is: boolean, ask: (on: boolean) => Promise<unknown>): [on: boolean, turn: () => void] {
  const [on, choose] = useChoice(is, ask);
  return [on, () => choose(!on)];
}
