import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useDismiss } from './dismiss';

/** The top and bottom of what `el` can be seen in: the window, or what it scrolls in, where that ends sooner. */
function seenIn(el: HTMLElement): [top: number, bottom: number] {
  for (let at = el.parentElement; at; at = at.parentElement) {
    if (!/auto|scroll/.test(getComputedStyle(at).overflowY) || at.scrollHeight <= at.clientHeight) continue;
    const { top, bottom } = at.getBoundingClientRect();
    return [Math.max(0, top), Math.min(innerHeight, bottom)];
  }
  return [0, innerHeight];
}

/**
 * One of a few choices. The one chosen; pressed, all of them on a slip over what is under it (above it where there is
 * no room below; where there is room on neither side, the side with more, scrolling), put away by choosing, by Esc, or
 * by a press anywhere else. `label` names what is being chosen, `said` an option in words (what a screen reader says),
 * `show` how it is drawn (its words, unless told otherwise); `lead` goes before the one chosen. With none chosen
 * (`value` null: choosing does something there and then), it stands under its `label`.
 */
export function Dropdown<T extends string>({
  value,
  options,
  choose,
  label,
  said = (v) => v,
  show = said,
  lead,
  trigger,
  className,
}: {
  value: T | null;
  options: readonly T[];
  choose: (v: T) => void;
  label: string;
  said?: (v: T) => string;
  show?: (v: T) => ReactNode;
  lead?: ReactNode;
  trigger?: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const here = useRef<HTMLDivElement>(null);
  const shown = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useDismiss(here, open, () => setOpen(false));
  useLayoutEffect(() => {
    if (!open) return;
    const { top, bottom } = shown.current!.getBoundingClientRect();
    const el = list.current!;
    const tall = el.scrollHeight;
    const [from, to] = seenIn(here.current!);
    const below = to - bottom - 8;
    const above = top - from - 8;
    const fits = below >= tall || above >= tall;
    setUp(below < tall && (fits || above > below));
    // Room on neither side (a phone on its side): the side with more, the list scrolling within it to the one chosen.
    if (!fits) el.style.maxHeight = `${Math.max(above, below)}px`;
    const chosen = el.querySelector<HTMLElement>('[aria-selected="true"]');
    (chosen ?? el.querySelector<HTMLElement>('[role="option"]'))?.focus({ preventScroll: true });
    if (chosen) el.scrollTop = chosen.offsetTop + chosen.offsetHeight - el.clientHeight;
  }, [open]);
  /** Put away, with the focus back on what opened it. */
  const shut = (): void => (setOpen(false), shown.current?.focus());
  // Turned on its side (or made wider or narrower), the page is laid out anew and the list would stand where its button was.
  useEffect(() => {
    if (!open) return;
    const wide = innerWidth; // (only the width: a phone's address bar coming and going changes the height)
    const onResize = (): void => void (innerWidth !== wide && shut());
    addEventListener('resize', onResize);
    return () => removeEventListener('resize', onResize);
  }, [open]);
  const onKey = (e: React.KeyboardEvent): void => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') (e.preventDefault(), setOpen(true));
      return;
    }
    if (e.key === 'Tab') return shut(); // (and the Tab goes on from the button)
    const items = [...list.current!.querySelectorAll<HTMLElement>('[role="option"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const [next, before] = [Math.min(at + 1, items.length - 1), Math.max(at - 1, 0)];
    const moves: Record<string, number | undefined> = { ArrowDown: next, ArrowRight: next, ArrowUp: before, ArrowLeft: before, Home: 0, End: items.length - 1 };
    const to = moves[e.key];
    if (to === undefined && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation(); // (Esc puts this away, and not the slip it may be on)
    if (to === undefined) shut();
    else items[to]!.focus();
  };
  return (
    <div ref={here} className={className ? `dropdown ${className}` : 'dropdown'} onKeyDown={onKey}>
      <button ref={shown} type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={value === null ? label : `${label}: ${said(value)}`} data-tip={trigger && !open ? label : undefined} onClick={() => setOpen(!open)}>
        {lead}
        {trigger ?? (value === null ? label : show(value))}
        <svg className="caret" viewBox="0 0 10 6" aria-hidden="true">
          <path d="M1 1l4 4 4-4" />
        </svg>
      </button>
      {open && (
        <div ref={list} className={up ? 'up' : undefined} role="listbox" aria-label={label}>
          {options.map((o) => (
            <button key={o} type="button" role="option" aria-label={said(o)} aria-selected={o === value} tabIndex={-1} onClick={() => (choose(o), shut())}>
              {show(o)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A round icon button that opens a small slip above it. A press anywhere else or Escape puts it away. (`bare`: the icon
 * is the button itself, with no circle around it, in a plain square that is its hitbox.)
 */
export function Pop({ icon, label, bare, children }: { icon: ReactNode; label: string; bare?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(root, open, () => setOpen(false));
  return (
    <span className="pop-at" ref={root}>
      <button type="button" className={`icon${bare ? ' bare' : ''}${open ? ' on' : ''}`} aria-expanded={open} aria-label={label} data-tip={label} onClick={() => setOpen(!open)}>
        {icon}
      </button>
      {open && (
        <div className="pop" role="dialog" aria-label={label}>
          {children}
        </div>
      )}
    </span>
  );
}
