import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { touchOnly } from './prefs';

/** One of those a `Combo` offers: `note`, a word in pencil after the name; `now`, it is the one already chosen. */
export interface Offer {
  name: string;
  handle?: string;
  /** Who they are (shared/types.ts `RealPerson.who`), where that is wanted. */
  who?: string;
  note?: string;
  now?: boolean;
}

/**
 * Someone, by name: a field to type in, and under it who `offers` says that could be, narrowed as one types. One is
 * chosen by a press, or by the arrows and Enter (which, with something typed, takes the first). They are always there,
 * not only while the field has the focus: a tap on a phone takes the focus from the field before it lands, and a list
 * shown only with it would be gone from under the finger. One pressed leaves the focus where it was: on the field, for
 * the next; off it, no keyboard brought up on a phone. `focus`: it is there to be typed in at once, but for a phone,
 * whose keyboard would cover the names. `mark`: what is drawn before the line, to say what writing on it does. With
 * them, how many there are besides (`more`), said after them: pressed, it is the field, to find them by.
 */
export function Combo({ label, placeholder, maxLength, focus, mark, offers, choose }: { label: string; placeholder: string; maxLength?: number; focus?: boolean; mark?: ReactNode; offers: (typed: string) => { offers: Offer[]; more?: number }; choose: (o: Offer) => void }) {
  const [typed, setTyped] = useState('');
  /** The one the arrows are on: null before they are used. */
  const [moved, setMoved] = useState<number | null>(null);
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { offers: offered, more = 0 } = offers(typed);
  const at = Math.min(moved ?? (typed.trim() ? 0 : -1), offered.length - 1);
  // (After the card it may be on has put the focus on its own button.)
  useEffect(() => {
    if (focus && !touchOnly()) field.current?.focus();
  }, [focus]);
  useEffect(() => {
    if (moved !== null) list.current?.children[moved]?.scrollIntoView({ block: 'nearest' });
  }, [moved]);
  const type = (s: string): void => (setTyped(s), setMoved(null), list.current?.scrollTo(0, 0));
  const chosen = (o: Offer | undefined): void => void (o && (choose(o), type('')));
  const onKey = (e: React.KeyboardEvent): void => {
    if (e.nativeEvent.isComposing || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    if (offered.length) setMoved(e.key === 'ArrowDown' ? (at + 1) % offered.length : at <= 0 ? offered.length - 1 : at - 1);
  };
  return (
    <form className="combo" style={{ '--offers': (typed ? offers('').offers : offered).length } as CSSProperties} onSubmit={(e) => (e.preventDefault(), chosen(offered[at]))}>
      <label>
        {mark}
        <input
          ref={field}
          role="combobox"
          aria-label={label}
          aria-autocomplete="list"
          aria-expanded={offered.length > 0}
          aria-controls={id}
          aria-activedescendant={at >= 0 ? `${id}${at}` : undefined}
          placeholder={placeholder}
          value={typed}
          maxLength={maxLength}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => type(e.target.value)}
          onKeyDown={onKey}
        />
      </label>
      <div className="offers" onMouseDown={(e) => e.preventDefault()}>
        <div ref={list} id={id} role="listbox" aria-label={label}>
          {offered.map((o, i) => (
            <button key={o.handle ?? ''} id={`${id}${i}`} type="button" role="option" tabIndex={-1} aria-selected={i === at} aria-current={o.now} onClick={() => chosen(o)}>
              {o.name}
              {o.note && <small> {o.note}</small>}
            </button>
          ))}
        </div>
        {more > 0 && (
          <button type="button" className="more" tabIndex={-1} onClick={() => field.current?.focus()}>
            and {more} more
          </button>
        )}
      </div>
    </form>
  );
}
