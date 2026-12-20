// Your deck style (with which side your nertz pile is on) is kept with your account, so that it is yours wherever you
// sign in. The screen goes by this browser's (client/prefs.ts); here it is taken from the account when the server says
// who is signed in, and saved to it as you change it. One not saved yet (however long the server cannot be reached, and
// through a reload) is kept under its account (client/who.ts): the account's does not undo it, nobody else is given it,
// and it goes up once its own account is signed in here again.
import { PROFILE_PATH } from '../shared/paths';
import { parseDeckStyle, type DeckStyle } from '../shared/protocol';
import { askJson } from './ask';
import { deckStyleOf, DEFAULT_PREFS, getPrefs, onStyleChosen, sameStyle, takeStyle } from './prefs';
import { alone } from './queue';
import { change, onWho, readKey, remembered, shown, writeKey, type Known } from './who';

/** Whose the deck style this browser shows is: an account's id, or WHOEVER; none for a guest's own, or before any was kept with an account. */
const WHOSE_KEY = 'nertz.styleOf';
/** Whoever the server will say is signed in: chosen while it had not, with nobody remembered. */
const WHOEVER = '';
/** Where one still to be saved to account `of` is kept. */
const unsavedKey = (of: string): string => `nertz.style.${of}`;
/** Both, as they were kept before: whose this browser's was, and whether that account had it. */
const OLD_KEY = 'nertz.deckStyle';

function unsaved(of: string): DeckStyle | null {
  try {
    return parseDeckStyle(JSON.parse(readKey(unsavedKey(of)) ?? 'null'));
  } catch {
    return null;
  }
}
const setUnsaved = (of: string, style: DeckStyle | null): boolean => writeKey(unsavedKey(of), style && JSON.stringify(style));

/**
 * What was kept the old way, kept this way: by the first window to come to it, under the lock a save takes, and gone once
 * the browser has it so. One not saved is that account's only if nothing has been kept since: neither another choice of
 * theirs, nor the cards dressed as somebody else's (a page from before, open still, goes on writing it).
 */
async function bringOver(): Promise<void> {
  const old = readKey(OLD_KEY);
  if (old === null) return;
  let kept = true;
  try {
    const { of, saved } = (JSON.parse(old) ?? {}) as { of?: unknown; saved?: unknown };
    const whose = readKey(WHOSE_KEY);
    if (typeof of === 'string' && (whose === null || whose === of)) {
      if (saved !== true && !unsaved(of)) kept = setUnsaved(of, deckStyleOf(getPrefs()));
      kept = writeKey(WHOSE_KEY, of) && kept;
    }
  } catch {
    // nothing that reads: nobody's
  }
  if (kept) writeKey(OLD_KEY, null);
}
const broughtOver = readKey(OLD_KEY) === null ? null : alone(WHOSE_KEY, bringOver).catch(() => {});

/** How long a save waits for its answer; and how long after one that got none it is tried again. */
const PATIENCE_MS = 20_000;
const AGAIN_MS = 30_000;
let again: ReturnType<typeof setTimeout> | undefined;
/** A save under way; and whether another was wanted meanwhile. */
let saving = false;
let more = false;
/**
 * What is unsaved of whoever is signed in here, saved: one save at a time, of all this browser's windows, then again if
 * it was changed meanwhile, so that the last chosen is the last saved.
 */
async function save(): Promise<void> {
  if (saving) return void (more = true);
  [saving, more] = [true, false];
  clearTimeout(again);
  await alone(WHOSE_KEY, async () => {
    for (;;) {
      const you = shown();
      const deckStyle = you ? unsaved(you) : null;
      if (!you || !deckStyle) return;
      const { status } = await askJson(PROFILE_PATH, { method: 'PUT', body: { deckStyle }, as: you, patience: PATIENCE_MS });
      if (status === 0 || status === 429 || status >= 500) return void (again = setTimeout(() => void save(), AGAIN_MS));
      if (status !== 200 && status !== 400) return; // (401: someone else is signed in, and it waits. 400: refused for good.)
      if (status === 200) change();
      const now = unsaved(you);
      if (now && sameStyle(now, deckStyle)) setUnsaved(you, null);
    }
  }).finally(() => (saving = false));
  if (more) void save();
}

/**
 * The server has said who is signed in (null for nobody): their account's deck style is this browser's from now on. But
 * one of theirs not saved yet is, if there is one, and is saved; and an account that has none is given what this browser
 * shows, unless that is the default, or someone else's, which gives way to the default.
 */
function settleStyle(you: Known | null): void {
  const of = readKey(WHOSE_KEY);
  const chosen = unsaved(WHOEVER);
  setUnsaved(WHOEVER, null);
  if (!you) return void (of === WHOEVER && writeKey(WHOSE_KEY, null)); // (it was a guest who chose it)
  if (chosen) setUnsaved(you.id, chosen);
  const mine = deckStyleOf(getPrefs());
  const someones = of !== null && of !== WHOEVER && of !== you.id;
  const style = unsaved(you.id) ?? you.deckStyle ?? (someones ? deckStyleOf(DEFAULT_PREFS) : mine);
  if (!sameStyle(style, mine)) takeStyle(style);
  if (!you.deckStyle && !someones && !sameStyle(style, deckStyleOf(DEFAULT_PREFS))) setUnsaved(you.id, style);
  writeKey(WHOSE_KEY, you.id);
  void save();
}

onWho((you) => void (broughtOver ? broughtOver.then(() => settleStyle(you)) : settleStyle(you)));

/** Account `id` is gone for good: if the cards are dressed as theirs, they are nobody's from now on, and as any browser's are to begin with. (One of theirs not saved goes with all that is under its id: client/who.ts `forgetAll`.) */
export function forgetStyle(id: string): void {
  if (readKey(WHOSE_KEY) !== id) return;
  takeStyle(deckStyleOf(DEFAULT_PREFS));
  writeKey(WHOSE_KEY, null);
}

onStyleChosen(() => {
  const of = shown() === null ? null : (shown() ?? remembered()?.id ?? WHOEVER);
  writeKey(WHOSE_KEY, of);
  if (of !== null) setUnsaved(of, deckStyleOf(getPrefs()));
  void save();
});
