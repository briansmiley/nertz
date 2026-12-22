// The address (client/address.ts) in a browser window of the test's own: what each path is, and what its history holds
// after each way of going somewhere, and of coming back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressIn, decksIn } from './address';

const ORIGIN = 'https://nertz.example';

/** One window: its history's entries (each an address and what was kept with it), and which of them it is at. */
let entries: { url: string; state: unknown }[];
let at: number;
let assigned: string[];
const url = (): string => entries[at]!.url;
/** The browser's own back (-1) or forward (1), which whoever listens for is told of; nowhere to go, nothing happens. */
function step(by: number): void {
  if (!entries[at + by]) return;
  at += by;
  for (const told of listening) told();
}
let listening: Set<() => void>;

/** Opens the window at `to`, and loads the address module in it, as the page's script would. */
async function open(to = '/'): Promise<typeof import('./address')> {
  entries = [{ url: to, state: null }];
  at = 0;
  vi.resetModules();
  return import('./address');
}

beforeEach(() => {
  assigned = [];
  listening = new Set();
  const here = () => new URL(url(), ORIGIN);
  vi.stubGlobal('location', {
    origin: ORIGIN,
    get pathname() {
      return here().pathname;
    },
    get search() {
      return here().search;
    },
    assign: (to: string) => void assigned.push(to),
  });
  vi.stubGlobal('history', {
    get state() {
      return entries[at]!.state;
    },
    pushState: (state: unknown, _title: string, to: string) => void (entries.splice(at + 1, Infinity, { url: to, state }), at++),
    replaceState: (state: unknown, _title: string, to: string) => void (entries[at] = { url: to, state }),
    back: () => step(-1),
  });
  vi.stubGlobal('window', {
    addEventListener: (type: string, told: () => void) => type === 'popstate' && listening.add(told),
    removeEventListener: (type: string, told: () => void) => type === 'popstate' && listening.delete(told),
  });
});
afterEach(() => void vi.unstubAllGlobals());

/** Every address in the window's history, the one it is at in brackets. */
const trail = (): string => entries.map((e, i) => (i === at ? `[${e.url}]` : e.url)).join(' ');

describe('whose page the address is', () => {
  const pageIn = (path: string): string | null => addressIn(path)?.handle ?? null;
  it('is the handle in /u/<handle>, in any case, and nobody\'s for anything else', () => {
    expect(pageIn('/u/0123456789abcdef')).toBe('0123456789abcdef');
    expect(pageIn('/u/k3f9x2')).toBe('k3f9x2');
    expect(pageIn('/u/Ada-Lovelace')).toBe('ada-lovelace');
    expect(pageIn('/u/0123456789abcdef/')).toBe('0123456789abcdef');
    expect(pageIn('/')).toBeNull();
    expect(pageIn('/u/')).toBeNull();
    expect(pageIn('/u/0123456789ABCDEF')).toBe('0123456789abcdef');
    expect(pageIn('/u/ab')).toBeNull();
    expect(pageIn('/u/-ada')).toBeNull();
    expect(pageIn('/u/a--b')).toBeNull();
    expect(pageIn('/u/0123456789abcdef/more')).toBeNull();
    expect(pageIn('/x/0123456789abcdef')).toBeNull();
  });

  it('is on it who they follow at /u/<handle>/following, who follows them at /followers, and nothing else after the handle', () => {
    expect(addressIn('/u/Ada/following')).toEqual({ handle: 'ada', list: 'following' });
    expect(addressIn('/u/ada/following/')).toEqual({ handle: 'ada', list: 'following' });
    expect(addressIn('/u/ada/followers')).toEqual({ handle: 'ada', list: 'followers' });
    expect(addressIn('/u/ada')).toEqual({ handle: 'ada', list: null });
    expect(addressIn('/u/ada/fans')).toBeNull();
    expect(addressIn('/u/ab/following')).toBeNull();
  });

  it('is on it the real game being written at /u/<handle>/real, one kept at /real/<id>, and all of them at /games; no id after a list', () => {
    expect(addressIn('/u/ada/real')).toEqual({ handle: 'ada', list: 'real' });
    expect(addressIn('/u/ada/real/')).toEqual({ handle: 'ada', list: 'real' });
    expect(addressIn('/u/ada/real/0a1b2c')).toEqual({ handle: 'ada', list: 'real', game: '0a1b2c' });
    expect(addressIn('/u/ada/following/0a1b2c')).toBeNull();
    expect(addressIn('/u/ada/real/0a1b2c/more')).toBeNull();
    expect(addressIn('/u/ada/games')).toEqual({ handle: 'ada', list: 'games' });
    expect(addressIn('/u/ada/games/0a1b2c')).toBeNull();
  });

  it('is the decks page at /decks, in any case, and nobody\'s page', () => {
    for (const path of ['/decks', '/decks/', '/Decks']) expect(decksIn(path)).toBe(true);
    for (const path of ['/', '/decks/more', '/cards', '/u/decks']) expect(decksIn(path)).toBe(false);
    expect(addressIn('/decks')).toBeNull();
  });
});

describe('the table the address names', () => {
  it('is the code in ?room=, in any case, and none for anything that is not a code', async () => {
    expect((await open('/?room=abcd')).roomInUrl()).toBe('ABCD');
    expect((await open('/?deal=aces&room=ABCD')).roomInUrl()).toBe('ABCD');
    expect((await open('/?room=AB')).roomInUrl()).toBe('');
    expect((await open('/')).roomInUrl()).toBe('');
  });

  it('a pasted invite link names its table too, and other text none', async () => {
    const a = await open();
    expect(a.roomIn('https://nertz.example/?room=vhzd')).toBe('VHZD');
    expect(a.roomIn('Come play! https://nertz.example/?deal=aces&room=VHZD#x')).toBe('VHZD');
    expect(a.roomIn('Up for a game? https://nertz.example/?room=VHZD see you there')).toBe('VHZD');
    expect(a.roomIn('VHZD')).toBe('');
    expect(a.roomIn('https://nertz.example/')).toBe('');
    expect(a.roomIn('https://nertz.example/?room=HTTPS')).toBe('');
  });

  it('is linked to at home, and the address as it stands is where to come back to', async () => {
    const a = await open('/?room=ABCD&deal=aces');
    expect(a.linkTo('WXYZ')).toBe(`${ORIGIN}/?room=WXYZ`);
    expect(a.here()).toBe('/?room=ABCD&deal=aces');
    a.leaveFor('https://accounts.example/sign-in');
    expect(assigned).toEqual(['https://accounts.example/sign-in']);
  });
});

describe('going to a page, and back', () => {
  it("goes from here, so back is the browser's own: to where it was gone to from, with what was there", async () => {
    const a = await open('/?room=ABCD');
    a.showPage('ada');
    expect(trail()).toBe('/?room=ABCD [/u/ada]');
    a.showPage('ada', 'following');
    a.showPage('bob');
    expect(trail()).toBe('/?room=ABCD /u/ada /u/ada/following [/u/bob]');
    a.goBack();
    a.goBack('ada');
    expect(trail()).toBe('/?room=ABCD [/u/ada] /u/ada/following /u/bob');
    a.goBack();
    expect(trail()).toBe('[/?room=ABCD] /u/ada /u/ada/following /u/bob');
  });

  it('stays where it is, gone to again: one back still leaves it', async () => {
    const a = await open();
    a.showPage('ada');
    a.showPage('ada');
    a.showDecks();
    a.showDecks();
    expect(trail()).toBe('/ /u/ada [/decks]');
  });

  it('opened by a link, has nothing here to go back to: the address is made home, or the page asked for, in its place', async () => {
    let a = await open('/u/ada/following');
    a.goBack('ada');
    expect(trail()).toBe('[/u/ada]');
    a.goBack();
    expect(trail()).toBe('[/]');
    a = await open('/decks');
    a.goBack();
    expect(trail()).toBe('[/]');
  });

  it('follows your page where it is up, once it has moved, and back from it is as it was', async () => {
    const a = await open();
    a.showPage('ada', 'following');
    a.moved('ada', 'ada-lovelace');
    expect(trail()).toBe('/ [/u/ada-lovelace/following]');
    a.moved('bob', 'bobby');
    expect(trail()).toBe('/ [/u/ada-lovelace/following]');
    a.goBack();
    expect(trail()).toBe('[/] /u/ada-lovelace/following');
  });

  it('turns from one list to the other in its place, so back leaves the lists', async () => {
    const a = await open();
    a.showPage('ada');
    a.showPage('ada', 'following');
    a.switchList('followers');
    expect(trail()).toBe('/ /u/ada [/u/ada/followers]');
    a.switchList('followers');
    expect(trail()).toBe('/ /u/ada [/u/ada/followers]');
    a.goBack();
    expect(trail()).toBe('/ [/u/ada] /u/ada/followers');
    a.switchList('following'); // (on no list, nothing)
    expect(trail()).toBe('/ [/u/ada] /u/ada/followers');
  });

  it('leaves a page only if it is the one up', async () => {
    const a = await open();
    a.showPage('ada');
    a.leavePage('bob');
    expect(trail()).toBe('/ [/u/ada]');
    a.leavePage('ada');
    expect(trail()).toBe('[/] /u/ada');
  });
});

describe('the way in', () => {
  it("is gone to from here at the address it was turned to at, so the browser's back comes back to the form", async () => {
    const a = await open('/?room=ABCD');
    a.showWayIn();
    a.showWayIn();
    expect(trail()).toBe('/?room=ABCD [/?room=ABCD]');
    expect(a.here()).toBe('/?room=ABCD'); // (where Google comes back to: the invite stays one)
    a.goBack();
    expect(trail()).toBe('[/?room=ABCD] /?room=ABCD');
  });

  it('signed in at, is their page in its place: back from it is back to the form', async () => {
    const a = await open('/?room=ABCD');
    a.showWayIn();
    a.cameIn('ada');
    expect(trail()).toBe('/?room=ABCD [/u/ada]');
    a.goBack();
    expect(trail()).toBe('[/?room=ABCD] /u/ada');
  });

  it("signed in anywhere else (at the form, at someone's page), the address stays", async () => {
    const a = await open();
    a.cameIn('ada');
    expect(trail()).toBe('[/]');
    a.showPage('bob');
    a.cameIn('ada');
    expect(trail()).toBe('/ [/u/bob]');
  });
});

describe('a real game finished', () => {
  it('is at its own address, in the place of its sheet: and nowhere else', async () => {
    const a = await open('/u/ada');
    a.showPage('ada', 'real');
    a.keptAs('0a1b');
    expect(trail()).toBe('/u/ada [/u/ada/real/0a1b]');
    a.keptAs('2c');
    expect(trail()).toBe('/u/ada [/u/ada/real/0a1b]');
    a.goBack();
    expect(trail()).toBe('[/u/ada] /u/ada/real/0a1b');
  });
});

describe('a window with something in it that would be lost', () => {
  it('asks before it goes until everyone who holds it has let go', async () => {
    const asks = new Set<unknown>();
    vi.stubGlobal('addEventListener', (_: string, f: unknown) => asks.add(f));
    vi.stubGlobal('removeEventListener', (_: string, f: unknown) => asks.delete(f));
    const a = await open('/u/ada/real');
    const unsent = a.holdWindow();
    const edited = a.holdPage(() => {});
    edited();
    expect(asks.size).toBe(1);
    unsent();
    expect(asks.size).toBe(0);
  });
});

describe('at a table', () => {
  it('the address names it at home, and nothing else of the query is touched; left, it names none', async () => {
    const a = await open('/?deal=aces');
    a.setRoom('ABCD');
    expect(trail()).toBe('[/?deal=aces&room=ABCD]');
    a.setRoom(null);
    expect(trail()).toBe('[/?deal=aces]');
    a.setRoom(null);
    expect(trail()).toBe('[/?deal=aces]');
  });

  it('names it on a browser whose URLSearchParams has no size (Safari before 17)', async () => {
    const size = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size');
    delete (URLSearchParams.prototype as { size?: number }).size;
    try {
      const a = await open('/?deal=aces');
      a.setRoom('ABCD');
      expect(trail()).toBe('[/?deal=aces&room=ABCD]');
      a.setRoom(null);
      expect(trail()).toBe('[/?deal=aces]');
    } finally {
      if (size) Object.defineProperty(URLSearchParams.prototype, 'size', size);
    }
  });

  it("sat down at from a page's address, the address is the table's, not the page's", async () => {
    const a = await open('/u/ada');
    a.setRoom('ABCD');
    expect(trail()).toBe('[/?room=ABCD]');
  });

  it("the browser's forward to a page gone to before lands back at the table: a reload sits back down", async () => {
    const a = await open();
    a.showPage('ada'); // your name
    a.goBack();
    a.setRoom('ABCD'); // a table started
    expect(trail()).toBe('[/?room=ABCD] /u/ada');
    step(1);
    expect(trail()).toBe('/?room=ABCD [/?room=ABCD]');
    expect(a.roomInUrl()).toBe('ABCD');
    expect(history.state).toBeNull(); // (no page gone to from here any more)
    step(-1);
    expect(trail()).toBe('[/?room=ABCD] /?room=ABCD');
  });

  it("the browser's back from one sat down at on a page gone to lands back at the table too", async () => {
    const a = await open();
    a.showPage('ada');
    a.setRoom('ABCD');
    expect(trail()).toBe('/ [/?room=ABCD]');
    step(-1);
    expect(trail()).toBe('[/?room=ABCD] /?room=ABCD');
  });

  it("a page laid over it is put away by the browser's back, and put away otherwise takes its entry back: the address stays the table's", async () => {
    const a = await open();
    a.setRoom('ABCD');
    let closed = 0;
    const gone = a.layOver(() => closed++);
    expect(trail()).toBe('/?room=ABCD [/?room=ABCD]');
    step(-1);
    expect(closed).toBe(1);
    gone(); // (as it is put away)
    expect(trail()).toBe('[/?room=ABCD] /?room=ABCD');
    const away = a.layOver(() => closed++);
    away();
    expect(closed).toBe(1);
    expect(trail()).toBe('[/?room=ABCD] /?room=ABCD');
  });

  it("left, the browser's back and forward go where they go", async () => {
    const a = await open();
    a.showDecks();
    a.goBack();
    a.setRoom('ABCD');
    a.setRoom(null);
    step(1);
    expect(trail()).toBe('/ [/decks]');
  });
});
