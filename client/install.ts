// Installing the game from its own menu (Settings.tsx `WholeScreen`), where the browser lets a page ask: Chrome and those
// built on it offer the page an install once it may be asked for, and never where the game is installed already. An
// iPhone's browsers and Firefox offer nothing. Chrome's own popup is left to come up as it would.
import { store } from './store';

/** The browser's offer (`beforeinstallprompt`), which TypeScript's own types lack. It can be taken up once. */
interface Offer extends Event {
  prompt(): Promise<unknown>;
}

/** The offer that stands, or none. */
const offer = store<Offer | null>(null);

/** Whether the game can be installed from here now. */
export const useInstallable = (): boolean => offer.use() !== null;

/** Listens for the offer, from before the page is first drawn: it comes once, whenever the browser likes. */
export function startInstall(): void {
  window.addEventListener('beforeinstallprompt', (e) => offer.set(e as Offer));
  window.addEventListener('appinstalled', () => offer.set(null));
}

/** Opens the browser's own install dialog. The offer is spent, whatever is answered: after a no, the browser may make another. */
export async function install(): Promise<void> {
  const at = offer.get();
  offer.set(null);
  await at?.prompt().catch(() => {});
}
