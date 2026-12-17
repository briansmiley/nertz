// For trying things out (README, "Trying things out"): Shift+B, where testing is on, outlines what each bot has seen,
// round its own cards: green, the card it is about to move; red, each card of a move it looked at and is overlooking.
// Drawn over the table, not in it: each outline finds its card by the card's element (`data-id`, client/Table.tsx) and
// follows it wherever it goes: placed again whenever anything on the table is moved, as soon as it is, before the frame
// is drawn, whoever moved it. And beside each bot's name, a wheel that runs down over the pause it is thinking through
// (`BotWait`).
import { useEffect, useRef, useState } from 'react';
import { isLive } from '../shared/engine';
import type { RoomView } from '../shared/types';
import { testing, useSight } from './aids';
import { onBots, post, useNet } from './net';

/** A card's corner, at its own size (styles/cards.css `.front`). */
const CORNER = 7;

type Mark = { id: string; noticed: boolean };

export function BotSight({ room }: { room: RoomView }) {
  const aids = testing(room);
  const online = useNet().status === 'online';
  const on = useSight();
  const [marks, setMarks] = useState<Mark[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const watching = aids && on;

  // (Said again on every new line: the server knows only the windows that have told it on this one.)
  useEffect(() => {
    if (!watching || !online) return;
    const off = onBots(({ bots }) => setMarks(bots.flatMap((b) => [...(b.noticed ? [{ id: b.noticed, noticed: true }] : []), ...b.missed.filter((id) => id !== b.noticed).map((id) => ({ id, noticed: false }))])));
    post({ t: 'watchBots', on: true });
    return () => {
      off();
      post({ t: 'watchBots', on: false });
      setMarks([]);
    };
  }, [watching, online]);

  const live = !!room.game && isLive(room.game) && !room.paused;
  useEffect(() => {
    if (!live || marks.length === 0) return;
    const place = () => {
      const rings = [...(box.current?.children ?? [])] as HTMLElement[];
      // Every card read, then every outline written: one layout each time.
      const at = rings.map((ring) => {
        const card = document.querySelector<HTMLElement>(`.table .card[data-id="${CSS.escape(ring.dataset.of!)}"]`);
        if (!card?.firstElementChild) return null;
        // The card's own box (moved and sized, never turned), and how its face is turned and narrowed within it.
        const r = card.getBoundingClientRect();
        const m = new DOMMatrixReadOnly(getComputedStyle(card.firstElementChild).transform);
        return { r, s: r.width / card.offsetWidth, w: Math.hypot(m.a, m.b), turn: Math.atan2(m.b, m.a) };
      });
      rings.forEach((ring, i) => {
        const a = at[i];
        ring.hidden = !a;
        if (!a) return;
        ring.style.width = `${a.r.width * a.w}px`;
        ring.style.height = `${a.r.height}px`;
        ring.style.borderRadius = `${CORNER * a.s}px`;
        ring.style.transform = `translate(${a.r.left + (a.r.width * (1 - a.w)) / 2}px, ${a.r.top}px) rotate(${a.turn}rad)`;
      });
    };
    place();
    const table = document.querySelector('.table');
    if (!table) return;
    const moved = new MutationObserver(place);
    moved.observe(table, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
    return () => moved.disconnect();
  }, [live, marks]);

  if (!watching || !live) return null;
  return (
    <div ref={box} className="botsight" aria-hidden="true">
      {marks.map((m) => (
        <i key={m.id} className={m.noticed ? 'noticed' : 'missed'} data-of={m.id} hidden />
      ))}
    </div>
  );
}

/**
 * Beside a bot's name, while what the bots see is shown: a wheel that runs down over the pause it is thinking through
 * (`thinks`, server/room.ts `nap`), empty when it is not thinking. The pause is told on the table's time, and run here at
 * the clock's pace (`RoomView.clock`): slower at a slower one, stopped while frozen or paused.
 */
export function BotWait({ room, seat }: { room: RoomView; seat: number }) {
  const sight = useSight();
  const watching = testing(room) && sight;
  const pace = room.clock?.pace;
  const rate = useRef(1);
  rate.current = room.paused || pace?.frozen ? 0 : (pace?.speed ?? 1);
  /** How much of the pause is left, of all of it. */
  const [left, setLeft] = useState(0);

  useEffect(() => {
    if (!watching) return;
    let wait: { ms: number; left: number; at: number } | null = null;
    const show = () => setLeft(wait ? Math.max(0, wait.left) / wait.ms : 0);
    const off = onBots(({ bots }) => {
      const thinks = bots.find((b) => b.seat === seat)?.thinks;
      wait = thinks ? { ...thinks, at: performance.now() } : null;
      show();
    });
    const tick = setInterval(() => {
      if (!wait) return;
      const now = performance.now();
      wait.left -= (now - wait.at) * rate.current;
      wait.at = now;
      show();
    }, 50);
    return () => {
      off();
      clearInterval(tick);
      setLeft(0);
    };
  }, [watching, seat]);

  if (!watching) return null;
  const round = 2 * Math.PI * 4.5;
  return (
    <i className="thinks" aria-hidden="true">
      <svg viewBox="0 0 20 20">
        <circle cx="10" cy="10" r="9" />
        <circle cx="10" cy="10" r="4.5" strokeDasharray={round} strokeDashoffset={round * (1 - left)} />
      </svg>
    </i>
  );
}
