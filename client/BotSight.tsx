// For trying things out (README, "Trying things out"): Shift+B, where testing is on, outlines what each bot has seen,
// round its own cards: green, the card it is about to move; red, each card of a move it looked at and is overlooking.
// Drawn over the table, not in it: each outline finds its card by the card's element (`data-id`, client/Table.tsx) and
// follows it wherever it goes: placed again whenever anything on the table is moved, as soon as it is, before the frame
// is drawn, whoever moved it.
import { useEffect, useRef, useState } from 'react';
import { isLive } from '../shared/engine';
import type { RoomView } from '../shared/types';
import { testing } from './aids';
import { onBots, post, useNet } from './net';

/** A card's corner, at its own size (styles/cards.css `.front`). */
const CORNER = 7;

type Mark = { id: string; noticed: boolean };

export function BotSight({ room }: { room: RoomView }) {
  const aids = testing(room);
  const online = useNet().status === 'online';
  const [on, setOn] = useState(false);
  const [marks, setMarks] = useState<Mark[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const watching = aids && on;

  useEffect(() => {
    if (!aids) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !e.shiftKey || e.code !== 'KeyB' || (e.target as Element).closest?.('input,textarea')) return;
      setOn((was) => !was);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [aids]);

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
