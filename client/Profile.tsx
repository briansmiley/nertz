// You, signed in: the name you go by and where your page is (both yours to change), your record, your real games and the way to write one down (Real.tsx), whether your page is
// yours alone, who you follow and who follows you, a password to sign in with, and the ways out: signing out, and your account gone for good. Opened by pressing your name at the foot of the home page's pad. And someone else's page (`/u/<handle>`),
// opened by pressing their name at a table: their record, yours against them, and following them or not.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { lost, percent, written } from '../shared/numbers';
import { cleanName, handleOf, MAX_HANDLE_LENGTH, MAX_NAME_LENGTH, MIN_PASSWORD_LENGTH } from '../shared/protocol';
import { RECORD_AMONG, type Account, type Person, type PlayerView, type RecordAmong, type Results, type Stats, type Versus, type Wins } from '../shared/types';
import { deleteAccount, follow, originalOf, rehandle, rename, repicture, setBell, setPassword, setPrivate, signedIn, signOut, useAccount, useBell, useComparisons, usePage, usePeople, useReal, useStats, waysIn } from './account';
import { showPage, switchList, type List } from './address';
import { useSwitch } from './choice';
import { Dropdown } from './Dropdown';
import { BellIcon, Pencil } from './icons';
import { Asked } from './Menu';
import { ChoosePicture, PictureCrop } from './PictureCrop';
import { setPrefs, usePrefs } from './prefs';
import { RealGames } from './Real';
import { usePicture } from './picture';

/** Which rounds are counted (every one played here, or one kind of them; or those of real games), drawn (people, bots, or both; a card), and said. */
const AMONG_DRAWN: Record<RecordAmong, { title: string; draw: React.JSX.Element }> = {
  all: {
    title: 'All',
    draw: (
      <>
        <Person x={0.5} small />
        <Bot x={8.3} small />
        <Person x={16.5} small />
      </>
    ),
  },
  humans: {
    title: 'Humans',
    draw: (
      <>
        <Person x={2} />
        <Person x={13} />
      </>
    ),
  },
  mixed: {
    title: 'Humans and bots',
    draw: (
      <>
        <Person x={2} />
        <Bot x={12} />
      </>
    ),
  },
  bots: { title: 'Bots', draw: <Bot x={6} /> },
  real: {
    title: 'Real life',
    draw: (
      <g transform="rotate(-8 12 12.5)">
        <rect x="6.5" y="5" width="11" height="15" rx="1.8" />
        <path d="M12 9.4 14.2 12.5 12 15.6 9.8 12.5Z" fill="currentColor" stroke="none" />
      </g>
    ),
  },
};

/** (`small`: three to a drawing, at three quarters of the size, standing on the same line.) */
const at = (x: number, small?: boolean): string => (small ? `translate(${x} 4.5) scale(0.75)` : `translate(${x} 0)`);

function Person({ x, small }: { x: number; small?: boolean }) {
  return (
    <g transform={at(x, small)}>
      <circle cx="4.5" cy="8" r="2.6" />
      <path d="M0 19.5c0-3.4 2-5.6 4.5-5.6s4.5 2.2 4.5 5.6" />
    </g>
  );
}

function Bot({ x, small }: { x: number; small?: boolean }) {
  return (
    <g transform={at(x, small)}>
      <rect x="0" y="9" width="10" height="9" rx="2.2" />
      <path d="M5 9V6.3" />
      <circle cx="5" cy="5.4" r="1" fill="currentColor" stroke="none" />
      <circle cx="3.2" cy="13.3" r="1" fill="currentColor" stroke="none" />
      <circle cx="6.8" cy="13.3" r="1" fill="currentColor" stroke="none" />
    </g>
  );
}

const AMONG_KEY = 'nertz.among';
const rememberedAmong = (): RecordAmong => {
  try {
    const was = localStorage.getItem(AMONG_KEY);
    return RECORD_AMONG.find((a) => a === was) ?? 'humans'; // ('people' is now none)
  } catch {
    return 'humans';
  }
};

/** Which rounds a record counts, as last chosen in this browser (one choice, for anyone's record), and `humans` until one is made. */
function useAmong(): [RecordAmong, (a: RecordAmong) => void] {
  const [among, setAmong] = useState(rememberedAmong);
  const choose = (a: RecordAmong): void => {
    setAmong(a);
    try {
      localStorage.setItem(AMONG_KEY, a);
    } catch {
      // storage unavailable: the choice lasts as long as the page
    }
  };
  return [among, choose];
}

/** A choice of rounds as it is shown: its drawing and its word. */
const drawn = (a: RecordAmong): React.JSX.Element => (
  <>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {AMONG_DRAWN[a].draw}
    </svg>
    {AMONG_DRAWN[a].title}
  </>
);

/** The rounds to count, of `options`: on a record (`RECORD_AMONG`), and on how much the game is played (`AMONG`, Usage.tsx). */
export function Which<A extends RecordAmong>({ among, choose, options, vs }: { among: A; choose: (a: A) => void; options: readonly A[]; vs?: boolean }) {
  return <Dropdown className="among" value={among} options={options} choose={choose} label="Which rounds" said={(a) => AMONG_DRAWN[a].title} show={drawn} lead={vs && <span className="vs">vs.</span>} />;
}

/** Whether W–L figures show as a win percentage (one choice, kept in this browser, for every place they are), and the switch for it. */
type Rate = { percent: boolean; flip: () => void };
const useRate = (): Rate => {
  const { winPercent: percent } = usePrefs();
  return { percent, flip: () => setPrefs({ winPercent: !percent }) };
};

/** A win share as a colour, strong at both ends (red at none, green at all) and the plain ink at half, the tint rising quickly from there: 40 and 60 already read as red and green. */
const rateColour = (share: number): string => {
  const p = Math.round(share * 100);
  const end = p < 50 ? '#cf1224' : '#08782f';
  return `color-mix(in oklab, ${end} ${Math.round((Math.abs(p - 50) / 50) ** 0.25 * 100)}%, var(--ink))`;
};

const winLabel = (rate: Rate, tied: boolean): string => (rate.percent ? 'win %' : tied ? 'W–T–L' : 'W–L');

/** Against the table (`own`) or one person, where a tie counts half. A round alone counts for nothing. */
function WinLoss({ result, rate, own }: { result: Wins & Partial<Results>; rate: Rate; own?: boolean }) {
  const { contested, won, tied = 0 } = result;
  if (!contested) return '–';
  if (rate.percent) {
    const share = (won + tied / 2) / contested;
    return <span style={{ color: rateColour(share) }}>{percent(share)}</span>;
  }
  return (
    <>
      <span className={own ? undefined : 'vs-you'}>{written(won)}</span>–
      {tied > 0 && <><span className="vs-level">{written(tied)}</span>–</>}
      <span className={own ? undefined : 'vs-them'}>{written(lost(result))}</span>
    </>
  );
}

function wins(result: Wins & Partial<Results>, rate: Rate, own = false): Figure {
  const label = winLabel(rate, !!result.tied);
  if (!result.contested) return ['–', label];
  return [
    <button type="button" className="rate" data-tip={rate.percent ? 'Show wins and losses' : 'Show win percentage'} onClick={rate.flip}>
      <WinLoss result={result} rate={rate} own={own} />
    </button>,
    label,
  ];
}

/** A figure, what it counts, and (where the word alone may not say) a little more about it. */
type Figure = [React.ReactNode, string, string?];

/**
 * Sets `--fit`, the share of its size every figure in the list keeps: 1, or where one is wider than its place (or
 * the line of them than the list), the most that lets them all fit. Too long for one line even at the least still easily
 * read, they go to a second (`data-wrap`).
 */
function fit(dl: HTMLElement): void {
  const places = [...dl.children] as HTMLElement[];
  /** (To a pixel: these are rounded. The words under the figures keep their size, and may run a little past their places.) */
  const fits = (): boolean =>
    places.every((p) => (p.lastElementChild as HTMLElement).offsetWidth <= p.offsetWidth + 1 && p.offsetLeft + p.offsetWidth <= dl.offsetLeft + dl.offsetWidth + 1);
  dl.removeAttribute('data-wrap');
  for (let size = 100; size >= 60; size -= 5) {
    dl.style.setProperty('--fit', String(size / 100));
    if (fits()) return;
  }
  dl.setAttribute('data-wrap', '');
}

function Figures({ figures }: { figures: Figure[] }) {
  const list = useRef<HTMLDListElement>(null);
  useLayoutEffect(() => fit(list.current!)); // (every time it is drawn: its figures may be others)
  useEffect(() => {
    const dl = list.current!;
    const again = (): void => fit(dl);
    const seen = new ResizeObserver(again); // (the list alone, as wide whatever its figures' size: fitting them sets nothing off again)
    seen.observe(dl);
    document.fonts.addEventListener('loadingdone', again);
    return () => {
      seen.disconnect();
      document.fonts.removeEventListener('loadingdone', again);
    };
  }, []);
  return (
    <dl className="record" ref={list}>
      {figures.map(([n, what, more], i) => (
        <div key={i} data-tip={more} className={more ? 'explained' : undefined}>
          <dt>{what}</dt>
          <dd>{n}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One count against another over some rounds, the first in green and the second in red; a dash when there are no rounds. */
const pair = (rounds: number, yours: number, theirs: number): React.ReactNode =>
  rounds ? (
    <>
      <span className="vs-you">{written(yours)}</span>–<span className="vs-them">{written(theirs)}</span>
    </>
  ) : (
    '–'
  );

/** Someone's record, as figures: of real games (`real`), only those their points say. */
function recordOf(stats: Stats, rate: Rate, real: boolean): Figure[] {
  /** A sum over the rounds, as so much a round. */
  const per = (sum: number): string => (stats.rounds ? written(sum / stats.rounds, 1) : '–');
  const figures: Figure[] = [
    [written(stats.rounds), stats.rounds === 1 ? 'round' : 'rounds'],
    wins(stats, rate, true),
  ];
  if (!real) figures.push([written(stats.nertz), 'Nertz']);
  figures.push(
    [stats.ahead === null ? '–' : `${written(stats.ahead * 100)}%`, 'ahead', 'Average ending rank: 1st = 100%, last = 0%'],
    [per(stats.points), 'avg score'],
    [stats.bestPoints === null ? '–' : written(stats.bestPoints), 'best score'],
  );
  if (!real)
    figures.push(
      [per(stats.cards), 'avg cards'],
      [stats.bestCards === null ? '–' : written(stats.bestCards), 'best cards'],
      [per(stats.nertzLeft), 'avg nertz left'],
      [pair(stats.rounds, stats.snipes, stats.sniped), 'snipes'],
    );
  return figures;
}

/** Yours against someone, as figures: the rounds you both played, how often each of you finished ahead, your points against theirs over them, and your snipes on them against theirs on you. */
function versusOf(v: Versus, rate: Rate, real: boolean): Figure[] {
  const percent = Math.round(v.edge * 100);
  const edge: Figure = [
    v.contested ? <span className={percent > 0 ? 'vs-you' : percent < 0 ? 'vs-them' : undefined}>{percent > 0 ? '+' : ''}{written(percent)}%</span> : '–',
    'edge',
    'How far ahead of them you finish on average, as a share of the table',
  ];
  const points: Figure = [pair(v.contested, v.points, v.theirs), 'points'];
  const snipes: Figure = [pair(v.contested, v.snipes, v.sniped), 'snipes'];
  return [[written(v.contested), v.contested === 1 ? 'round' : 'rounds'], wins(v, rate), edge, points, ...(real ? [] : [snipes])];
}

/** Your record: the rounds `among` says, chosen over the figures (and still there to choose again if an answer fails), and the figures, under each what it counts. */
function Record({ among, choose }: { among: RecordAmong; choose: (a: RecordAmong) => void }) {
  const stats = useStats(among);
  const rate = useRate();
  const had = useRef(false);
  had.current ||= stats !== null;
  if (!had.current) return null;
  return (
    <div className="stats" aria-busy={!!stats && stats.among !== among}>
      <Which among={among} choose={choose} options={RECORD_AMONG} vs />
      {stats && <Figures figures={recordOf(stats, rate, stats.among === 'real')} />}
    </div>
  );
}

/**
 * Someone's page, for you signed in: the name they go by, which rounds count (chosen over everything under it), their
 * record, and under it yours against them (on your own page, nobody to be against). A page that is nobody's (gone, or
 * never was) says so; one that could not be had (no answer, or the server failing) says that, with a way to ask again.
 */
export function Theirs({ handle, head }: { handle: string; head?: React.ReactNode }) {
  const [among, choose] = useAmong();
  const [page, again] = usePage(handle, among);
  const known = typeof page === 'object' ? page : null;
  const rate = useRate();
  return (
    <div className="profile theirs">
      <div className="you">
        {head}
        {known && <TheirPicture picture={known.picture} name={known.name} />}
        <h2>{page === 'none' ? 'Not found' : page === 'failed' ? 'Couldn’t load' : (known?.name ?? '')}</h2>
        {known && <Follow handle={handle} name={known.name ?? handle} />}
        {page === 'failed' && (
          <button type="button" className="again" onClick={again}>
            Try again
          </button>
        )}
      </div>
      {known && (
        <div className="stats" aria-busy={known.among !== among}>
          <Which among={among} choose={choose} options={RECORD_AMONG} vs />
          <Figures figures={recordOf(known.stats, rate, known.among === 'real')} />
          {known.versus && (
            <div className="versus">
              <h3>You vs {known.name ?? 'them'}</h3>
              <Figures figures={versusOf(known.versus, rate, known.among === 'real')} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Whoever's page `handle` is, followed or unfollowed: turned at once, and back if the server did not take it. Written
 * out on their page; at a table or in a list (`small`), a figure beside their name. Nothing until who you follow is known.
 */
export function Follow({ handle, name, small }: { handle: string; name: string; small?: boolean }) {
  const people = usePeople();
  const person = people?.find((p) => p.handle === handle);
  const [on, turn] = useSwitch(!!person?.following, (on) => follow(handle, on));
  if (!people) return null;
  const bell = on && <Bell handle={handle} name={name} choice={person?.bell} />;
  if (small)
    return (
      <>
        <SmallFollow name={name} on={on} turn={turn} />
        {bell}
      </>
    );
  return (
    <span className="follow-actions">
      <button type="button" className="follow" onClick={turn}>
        {on ? 'Unfollow' : 'Follow'}
      </button>
      {bell}
    </span>
  );
}

/** A request to hear about them if they send. Their own settings stay private. */
function Bell({ handle, name, choice }: { handle: string; name: string; choice: boolean | undefined }) {
  const on = useBell(handle, choice);
  if (on === undefined) return null;
  const label = on ? `Mute pings about ${name}` : `Notify me about ${name}`;
  return (
    <button type="button" className="bell" aria-label={`Notifications about ${name}`} aria-pressed={on} data-tip={label} onClick={() => void setBell(handle, !on)}>
      <BellIcon />
    </button>
  );
}

function SmallFollow({ name, on, turn }: { name: string; on: boolean; turn?: () => void }) {
  const mark = (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 19.5c0-3.6 2.7-6 6-6s6 2.4 6 6" />
      <path d={on ? 'M15.5 11.5l2 2 4-4.5' : 'M19 8v7M15.5 11.5h7'} />
    </svg>
  );
  if (!turn) return <span className="follow small" role="img" aria-label={`Following ${name}`} data-tip="Following">{mark}</span>;
  const says = on ? `Unfollow ${name}` : `Follow ${name}`;
  return (
    <button type="button" className="follow small" aria-pressed={on} aria-label={says} data-tip={says} onClick={turn}>
      {mark}
    </button>
  );
}

/** Once unfollowed a private page cannot be followed again. */
function PrivateFollow({ name, unfollow }: { name: string; unfollow: string }) {
  const [asking, ask] = useState(false);
  return (
    <>
      <SmallFollow name={name} on turn={() => ask(true)} />
      {asking && <Asked question={`Unfollow ${name}?`} label="Unfollow" danger yes={() => (ask(false), void follow(`private/${unfollow}`, false))} no={() => ask(false)} />}
    </>
  );
}

/**
 * By your own name (`who`, as the table has you) where the server keeps accounts and has nobody signed in there: what is
 * played is not going on one. The table's to say, not whether this window is signed in: the two differ while one has
 * yet to hear of the other, and the record goes by the table. Nothing while it is not known whether there are accounts, or
 * at a table of this window's own (what is played there is kept for whoever was last signed in).
 */
export function YouGuest({ who }: { who: PlayerView | undefined }) {
  const account = useAccount();
  return who?.guest && (signedIn(account) || waysIn(account)) ? <span className="youguest">Guest</span> : null;
}

/**
 * Beside someone's name at a table, for you signed in: follow them (`Follow`), if their page is anyone's; if they are not
 * signed in, a G for a guest in its place. Nothing for a bot, or for someone whose page is theirs alone. Beside your own
 * (`you`), whether you are one yourself.
 */
export function FollowOrGuest({ who, you }: { who: PlayerView; you: boolean }) {
  const people = usePeople();
  if (you) return <YouGuest who={who} />;
  if (who.handle) return <Follow handle={who.handle} name={who.name} small />;
  if (!people || !who.guest) return null;
  return (
    <span className="follow small guest" role="img" aria-label="Guest" data-tip="Guest">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M17.6 7A7.5 7.5 0 1 0 19.5 12.5H13.5" />
      </svg>
    </span>
  );
}

const LISTS: readonly List[] = ['following', 'followers'];
const TITLE: Record<List, string> = { following: 'Following', followers: 'Followers' };
const inList = (list: List) => (p: Person): boolean => (list === 'following' ? p.following : p.follower);

/** Someone at a table just now: its code, and pressed, you there too. */
function AtTable({ code, name, onTable }: { code: string; name: string; onTable: (code: string) => void }) {
  return (
    <button type="button" className="attable" aria-label={`Join ${name} at ${code}`} data-tip={`Join ${name}`} onClick={() => onTable(code)}>
      {code}
    </button>
  );
}

/** How many you follow, and how many follow you, under your name: each a way to its list (none, still there, to show it is none). */
function ListCounts({ handle }: { handle: string }) {
  const people = usePeople();
  return (
    <div className="listcounts">
      {LISTS.map((list) => (
        <button key={list} type="button" onClick={() => showPage(handle, list)}>
          <b>{people?.filter(inList(list)).length ?? 0}</b> <span>{list}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Who you follow, or who follows you, a line each on the pad's rules, as many as there are (the list scrolls, the head
 * stays): their picture and name, and you against them over every round; pressed, their page, and back here from it.
 * Among who follows you, in the margin by each whose page you can see, following them back (or not). One whose page is theirs
 * alone can still be unfollowed from Following.
 */
export function PeopleList({ list, head, onTable }: { list: List; head?: React.ReactNode; onTable?: (code: string) => void }) {
  const people = usePeople()?.filter(inList(list));
  const bells = signedIn(useAccount())?.bells;
  const comparisons = useComparisons();
  const ties = people?.some(({ handle }) => handle && comparisons?.get(handle)?.tied) ?? false;
  const rate = useRate();
  return (
    <div className={`profile peoplelist ${list}`}>
      <div className="you">
        {head}
        {list === 'following' && bells && !!people?.length && (
          <Dropdown
            className="all-bells"
            trigger={<BellIcon />}
            label="Change all bells"
            value={null}
            options={['on', 'off'] as const}
            said={(state) => `Turn all bells ${state}`}
            choose={(state) => void setBell(null, state === 'on')}
          />
        )}
        <h2 className="lists">
          {LISTS.map((l) =>
            l === list ? (
              <span key={l} aria-current="page">{TITLE[l]}</span>
            ) : (
              <button key={l} type="button" onClick={() => switchList(l)}>
                {TITLE[l]}
              </button>
            ),
          )}
        </h2>
        {!!people?.length && (
          <button type="button" className="wl rate" data-tip={rate.percent ? 'Show wins and losses' : 'Show win percentage'} onClick={rate.flip}>
            {winLabel(rate, ties)}
          </button>
        )}
      </div>
      {people && (
        <ul>
          {people.map(({ name, handle, picture, table, following, unfollow, bell }, i) => {
            const called = name ?? handle ?? 'Private page';
            const result = handle ? comparisons?.get(handle) : null;
            const rounds = result?.contested;
            return (
              <li key={handle ?? unfollow ?? `private ${i}`}>
                {handle ? (
                  <a
                    href={`/u/${handle}`}
                    data-tip={rounds ? `You vs ${called}: ${rounds} ${rounds === 1 ? 'round' : 'rounds'}` : undefined}
                    onClick={(e) => !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) && (e.preventDefault(), showPage(handle))}
                  >
                    <TheirPicture picture={picture} name={called} />
                    <span className="name">{called}</span>
                    <span className="wl">{result && <WinLoss result={result} rate={rate} />}</span>
                  </a>
                ) : (
                  <span className="private" data-tip="Private page">
                    <TheirPicture picture={null} name={called} />
                    <span className="name">{called}</span>
                  </span>
                )}
                {list === 'followers' && handle && <Follow handle={handle} name={called} small />}
                {list === 'followers' && !handle && following && <SmallFollow name={called} on />}
                {list === 'following' && (handle || unfollow) && <Bell handle={handle ?? `private/${unfollow}`} name={called} choice={bell} />}
                {list === 'following' && unfollow && <PrivateFollow name={name ?? 'this private page'} unfollow={unfollow} />}
                {table && onTable && <AtTable code={table} name={called} onTable={onTable} />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Their picture, else their initial. */
function TheirPicture({ picture, name }: { picture: string | null; name: string | null }) {
  const shown = usePicture(picture);
  return (
    <span className="theirpicture" aria-hidden="true">
      {shown.src ? <img src={shown.src} alt="" onError={shown.onError} /> : <i>{name ? [...name][0]!.toUpperCase() : ''}</i>}
    </span>
  );
}

/** The name you go by, changed where it is written: kept on Enter or on leaving it, put back if left empty. */
function YourName({ account }: { account: Account }) {
  const [name, setName] = useState(account.name ?? '');
  useEffect(() => setName(account.name ?? ''), [account.name]);
  const keep = async (): Promise<void> => {
    const clean = cleanName(name);
    if (!clean || clean === account.name) return setName(account.name ?? '');
    if (!(await rename(clean))) setName(account.name ?? '');
  };
  return (
    <input
      className="yourname"
      autoFocus={!account.name} /* (new, and no name yet: the first thing to do) */
      aria-label="Your name"
      placeholder="Name"
      value={name}
      maxLength={MAX_NAME_LENGTH}
      size={Math.max(4, name.length)} /* (where field-sizing is not had: about as wide as the name) */
      autoComplete="nickname"
      spellCheck={false}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => void keep()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') (setName(account.name ?? ''), e.stopPropagation());
      }}
    />
  );
}

/** What a handle is being typed as: lowercase, and only what a handle can have in it. */
const typedHandle = (s: string): string => s.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, MAX_HANDLE_LENGTH);

/** Where setting a handle has got to: nothing asked yet; asked; someone else's (or the site's); or no yes, for any other reason. */
type Claim = 'idle' | 'asking' | 'taken' | 'failed';

/** How long Failed is said before the button is Set again, to try again. */
const FAILED_MS = 2500;

/**
 * Where your page is, `/u/<handle>`, changed where it is written. Typing a different one brings up Set (or Enter), which
 * asks for it (faint while what is typed cannot be one): had, the button goes; someone else's, or the site's, it says
 * Taken until the handle is changed; no answer, or any other no, it says Failed for a moment, and is Set again. Leaving
 * the field puts yours back (unless it is being asked for), so what it shows is yours unless you are at it.
 */
function YourHandle({ account }: { account: Account }) {
  const [handle, setHandle] = useState(account.handle);
  const [claim, setClaim] = useState<Claim>('idle');
  /** Set is being pressed: the field losing the focus to it is not leaving. */
  const pressing = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => (setHandle(account.handle), setClaim('idle')), [account.handle]);
  useEffect(() => {
    if (claim !== 'failed') return;
    const t = setTimeout(() => setClaim((c) => (c === 'failed' ? 'idle' : c)), FAILED_MS);
    return () => clearTimeout(t);
  }, [claim]);
  const back = (): void => (setHandle(account.handle), setClaim('idle'));
  const asked = handleOf(handle.replace(/-+/g, '-').replace(/^-|-$/g, ''));
  const set = async (): Promise<void> => {
    if (asked === null || asked === account.handle || claim === 'taken' || claim === 'asking') return;
    setHandle(asked);
    setClaim('asking');
    const claimed = await rehandle(asked);
    setClaim(claimed === 'yours' ? 'idle' : claimed);
  };
  return (
    <span className={`yourhandle ${claim}`} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && !pressing.current && claim !== 'asking' && back()}>
      <label>
        <span aria-hidden="true">/u/</span>
        <input
          ref={field}
          aria-label="Your page's address"
          aria-invalid={claim === 'taken' || undefined}
          value={handle}
          maxLength={MAX_HANDLE_LENGTH}
          size={Math.max(3, handle.length)} /* (where field-sizing is not had: about as wide as the handle) */
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => (setHandle(typedHandle(e.target.value)), setClaim('idle'))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void set();
            if (e.key === 'Escape') (back(), e.currentTarget.blur(), e.stopPropagation());
          }}
        />
      </label>
      {handle !== account.handle && (
        <button
          type="button"
          className="set"
          aria-live="polite"
          disabled={asked === null || asked === account.handle || claim === 'taken' || claim === 'asking'}
          // (The field keeps the focus where a press can be stopped from taking it, and where it cannot (a tap, on some
          // phones) losing it to Set is not leaving. Nothing is held back on the pointer's press: on iOS, a tap whose
          // pointerdown is held back may get no click.)
          onPointerDown={(e) => (pressing.current = !e.currentTarget.disabled)}
          onPointerCancel={() => (pressing.current = false)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => ((pressing.current = false), field.current?.focus(), void set())}
        >
          {claim === 'taken' ? 'Taken' : claim === 'failed' ? 'Failed' : 'Set'}
        </button>
      )}
    </span>
  );
}

/**
 * Your picture, as anyone else sees it: the one you have (server/accounts.ts), else your initial. Under the pointer, a pencil over it. Pressed, the
 * one you have opens to be moved, zoomed, changed or taken down (PictureCrop); with none, a file is chosen first, and
 * opens there. One that could not be read, or put up or taken down, says so under it for a moment.
 */
function YourPicture({ account }: { account: Account }) {
  const [busy, setBusy] = useState(false);
  /** The picture open in the dialog: a file chosen, or the one you have. */
  const [fitting, setFitting] = useState<File | 'yours' | null>(null);
  /** What went wrong, said for a moment (a new one each time, for its moment to start again). */
  const [said, say] = useState<{ text: string } | null>(null);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => say(null), FAILED_MS);
    return () => clearTimeout(t);
  }, [said]);
  const unread = (): void => say({ text: 'Couldn’t read that picture' });
  const shown = usePicture(account.picture);
  /** Whether it is done with, one way or the other: not so if the server was too busy for it, and it is there to be sent again. */
  const put = async (going: Promise<boolean | 'unread' | 'busy'>, failed: string): Promise<boolean> => {
    setBusy(true);
    const went = await going;
    setBusy(false);
    if (went === 'busy') return false;
    setFitting(null);
    if (went === 'unread') unread();
    else if (!went) say({ text: failed });
    return true;
  };
  const shows = (
    <>
      {shown.src ? <img src={shown.src} alt="" onError={shown.onError} /> : <i aria-hidden="true">{account.name ? [...account.name][0]!.toUpperCase() : ''}</i>}
      <span className="edit" aria-hidden="true">
        <Pencil />
      </span>
    </>
  );
  return (
    <>
      <span className={`yourpicture${busy ? ' busy' : ''}`}>
        {account.picture ? (
          <button type="button" className="press" data-tip="Change picture" aria-label="Your picture" disabled={busy} onClick={() => setFitting('yours')}>
            {shows}
          </button>
        ) : (
          <label className="press" data-tip="Put up a picture">
            <ChoosePicture label="Your picture" disabled={busy} onChoose={setFitting} />
            {shows}
          </label>
        )}
        {fitting && (
          <PictureCrop
            picture={fitting === 'yours' ? originalOf(account.picture!) : fitting}
            onCancel={() => setFitting(null)}
            onFail={() => (setFitting(null), unread())}
            onSave={(crop) => put(repicture(fitting === 'yours' ? account.picture! : fitting, crop), 'Couldn’t put it up')}
            onChoose={setFitting}
            onRemove={() => void put(repicture(null), 'Couldn’t take it down')}
          />
        )}
      </span>
      {said && (
        <p className="picturesaid" role="alert">
          {said.text}
        </p>
      )}
    </>
  );
}

/** Whether your page is yours alone: a switch, turned at once, and back if the server did not take it. */
function Private({ account }: { account: Account }) {
  const [on, turn] = useSwitch(account.private, setPrivate);
  return (
    <button type="button" role="switch" aria-checked={on} className="private" data-tip="Only you see your page" onClick={turn}>
      <span className="lever" aria-hidden="true" />
      Private
    </button>
  );
}

/** A new password to sign in with, in place of any you had: Set once it is long enough; taken, `done`; not, Failed on the button. */
function NewPassword({ done }: { done: () => void }) {
  const [password, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const set = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || password.length < MIN_PASSWORD_LENGTH) return;
    setBusy(true);
    const taken = await setPassword(password);
    setBusy(false);
    if (taken) done();
    else setFailed(true);
  };
  return (
    <form className="newpassword" onSubmit={(e) => void set(e)}>
      <input type="password" aria-label="New password" placeholder="New password" value={password} minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" autoFocus onChange={(e) => (setTyped(e.target.value), setFailed(false))} />
      <button type="submit" className="go" disabled={busy || password.length < MIN_PASSWORD_LENGTH}>
        {busy ? '…' : failed ? 'Failed' : 'Set'}
      </button>
    </form>
  );
}

/** Everything about you, laid out the same wherever it is shown. */
export function Profile({ account, head }: { account: Account; head?: React.ReactNode }) {
  /** Deleting the account: asked once more (`Asked`), then going, the button waiting on it; one that did not go puts the question away. */
  const [deleting, setDeleting] = useState<'asked' | 'going' | null>(null);
  /** A new password: being typed under the buttons, or just set. */
  const [password, setPasswordOpen] = useState<'open' | 'set' | null>(null);
  const [among, choose] = useAmong();
  const real = useReal();
  return (
    <div className="profile">
      <div className="you">
        {head}
        <YourPicture account={account} />
        <div className="names">
          <YourName account={account} />
          <YourHandle account={account} />
        </div>
        <Private account={account} />
        <ListCounts handle={account.handle} />
      </div>
      <Record among={among} choose={choose} />
      <RealGames account={account} games={real?.games ?? []} />
      <div className="outs">
        <button type="button" className="gone" onClick={() => setDeleting('asked')}>
          Delete account
        </button>
        <button type="button" aria-expanded={password === 'open'} onClick={() => setPasswordOpen(password === 'open' ? null : 'open')}>
          {password === 'set' ? 'Password set' : 'Password'}
        </button>
        <button type="button" onClick={() => void signOut()}>
          Sign out
        </button>
      </div>
      {password === 'open' && <NewPassword done={() => setPasswordOpen('set')} />}
      {deleting && <Asked label="Delete account" danger busy={deleting === 'going'} yes={() => (setDeleting('going'), void deleteAccount().then((gone) => gone || setDeleting(null)))} no={() => setDeleting(null)} />}
    </div>
  );
}
