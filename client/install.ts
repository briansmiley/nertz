// Installing the game from its own menu (Menu.tsx `Install`). Chrome and those built on it let a page ask: they offer it
// an install once it may be asked for (`beforeinstallprompt`), and never where the game is installed already. Every other
// browser has a way of its own or none, and is only told of (`howTo`). Chrome's own popup is left to come up as it would.
// And closing it, once installed, from the same menu (`closeGame`).
import { iPhone } from './device';
import { store } from './store';

/** The browser's offer, which TypeScript's own types lack. It can be taken up once. */
interface Offer extends Event {
  prompt(): Promise<unknown>;
}

/** Where installing stands: the browser's offer, none (it is for the player to do), or done, as far as can be told: a tab beside the installed game cannot. */
const at = store<Offer | 'none' | 'done'>('none');

/** Whether there is anything to install: not in the installed game itself, nor once it has just been. */
export const useInstallable = (): boolean => at.use() !== 'done';

/** Whether this window is the installed game's own (`startInstall`): not so in a tab it has just been installed from. */
let installed = false;

/** Listens for the offer, from before the page is first drawn: it comes once, whenever the browser likes. */
export function startInstall(): void {
  // (Asked now, before the page can have taken the whole screen for itself, which would read as the installed game's.)
  if (window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || (navigator as { standalone?: boolean }).standalone === true) {
    installed = true;
    at.set('done');
  }
  window.addEventListener('beforeinstallprompt', (e) => at.set(e as Offer));
  window.addEventListener('appinstalled', () => at.set('done'));
}

/** Opens the browser's own install dialog, if it has made an offer: whether it opened (no, if the offer no longer stood, as where Chrome's own popup has used it). The offer is then spent, whatever is answered: after a no, the browser may make another. */
export async function install(): Promise<boolean> {
  const offer = at.get();
  if (typeof offer === 'string') return false;
  at.set('none');
  return offer.prompt().then(
    () => true,
    () => false,
  );
}

/**
 * Whether the game has to offer a way to close it: on its first page, installed on Android, where it has the whole screen
 * and nothing of the system's shows. A desktop window has its own close button, and an iPhone lets no page close itself.
 */
export const closable = (): boolean => installed && /Android/.test(navigator.userAgent) && location.pathname === '/';

/** The window was asked to close and is still there, which the menu then says. */
export const stayed = store(false);

/**
 * Closes the installed game. The browser allows it only while the window's history has a single entry (going back does
 * not shorten it), and otherwise does nothing: whether it is closing, `closed` says at once.
 */
export function closeGame(): void {
  window.close();
  stayed.set(!window.closed);
}

/**
 * How to install it by hand, in this browser. It goes by the system, which can be told, more than by the browser, which
 * often cannot (a page opened inside another app's window passes for the system's own): so on a phone, where to go if it is not there.
 */
export function howTo(): string {
  const { userAgent, vendor } = navigator;
  if (iPhone()) return 'Share → Add to Home Screen';
  if (/Android/.test(userAgent)) return 'Browser menu → Install, or Add to Home screen. Not there? Open this page in Chrome.';
  if (/^Apple/.test(vendor)) return 'File → Add to Dock';
  if (/Chrome\//.test(userAgent)) return 'Browser menu → Install. It may be under Save and share, or Apps.';
  return `To install, open this page in Chrome or ${/Macintosh/.test(userAgent) ? 'Safari' : 'Edge'}.`;
}
