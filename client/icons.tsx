// The line icons of the corner and its menu (Settings.tsx, Menu.tsx), and of the sheets that share them: 24 units
// square, drawn in the colour of the text around them.
// The connection banner's robots are built into the bundle, not public/icons: the broken one is wanted just when the
// line is down, too late to fetch it.
import robotBroken from './art/robot-broken.png?inline';
import robotFixed from './art/robot-fixed.png?inline';

/** Beacon. The bell keeps its frame when muted, as the speaker does. */
export function BellIcon() {
  return (
    <svg viewBox="0 0 96 96" aria-hidden="true" fill="#fcfaf4" stroke="#47505a" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M42 19V11a6 6 0 0 1 12 0v8" />
      <path d="M37 74c0 22 22 22 22 0" />
      <path d="M48 15C31 15 24 27 23 43c-1 15-5 16-10 22-4 5-2 10 4 10h62c6 0 8-5 4-10-5-6-9-7-10-22C72 27 65 15 48 15Z" />
      <path className="bell-spade" fill="#47505a" stroke="none" d="M48 30c-4 7-14 12-14 20 0 8 9 10 13 5l-3 8h8l-3-8c4 5 13 3 13-5 0-8-10-13-14-20Z" />
      <path className="bell-rings" fill="none" d="M17 16Q7 25 6 40M79 16q10 9 11 24" />
      <g className="bell-slash">
        <path d="M12 9l72 78" strokeWidth="11" />
        <path d="M12 9l72 78" stroke="#c84232" strokeWidth="5.5" />
      </g>
    </svg>
  );
}

/** How far apart notifications are: a stopwatch, in the bell's line and colours. */
export function TimerIcon() {
  return (
    <svg viewBox="0 0 96 96" aria-hidden="true" fill="#fcfaf4" stroke="#47505a" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M39 8h18M48 8v13M77 24l6 6" />
      <circle cx="48" cy="55" r="33" />
      <path d="M48 36v19l12 8" fill="none" strokeWidth="7" />
    </svg>
  );
}

/** Sound: the speaker, and struck through in red while it is off. */
export function Speaker({ off }: { off: boolean }) {
  return <img className="art" src={off ? '/icons/muted.png' : '/icons/volume.png'} alt="" aria-hidden="true" />;
}

/** For trying things out (the menu's testing buttons, Menu.tsx `Aids`): the table's time frozen, a snowflake. */
export function Freeze() {
  return <img className="art" src="/icons/freeze.png" alt="" aria-hidden="true" />;
}

/** The table's time made slower: a snail. */
export function Slower() {
  return <img className="art" src="/icons/slower.png" alt="" aria-hidden="true" />;
}

/** What the bots see shown: a robot's head, one eye green and one red, as the marks it puts on the cards. */
export function SeeBots() {
  return <img className="art" src="/icons/botsight.png" alt="" aria-hidden="true" />;
}

/** A bot goes out now: the robot, with a burst. */
export function BotOut() {
  return <img className="art" src="/icons/botout.png" alt="" aria-hidden="true" />;
}

/** The deal shown again: cards fanned, and a play mark. */
export function DealAgain() {
  return <img className="art" src="/icons/deal-again.png" alt="" aria-hidden="true" />;
}

/** The menu: three bars. */
export function MenuIcon() {
  return <img className="art" src="/icons/menu.png" alt="" aria-hidden="true" />;
}

/** Settings: a gear with a spade at its heart. Drawn art (public/icons), not a line icon. */
export function Gear() {
  return <img className="art" src="/icons/gear-bare.png" alt="" aria-hidden="true" />;
}

/** Leaving: out through a door. */
export function Door() {
  return <img className="art" src="/icons/leave.png" alt="" aria-hidden="true" />;
}

/** The score sheet: a pad with a tally on it. */
export function ScorePad() {
  return <img className="art" src="/icons/scores.png" alt="" aria-hidden="true" />;
}

/** Signing in: in through the door, the arrow green. */
export function SignInDoor() {
  return <img className="art" src="/icons/signin.png" alt="" aria-hidden="true" />;
}

/** Taking a seat: the chair tucked in at the table (standing up's, the other way). */
export function Sit() {
  return <img className="art" src="/icons/sit.png" alt="" aria-hidden="true" />;
}

/** Watching (spectating): an eye, a spade for its pupil. */
export function Eye() {
  return <img className="art" src="/icons/eye.png" alt="" aria-hidden="true" />;
}

/** Standing up: the chair pushed back from the table. */
export function Chair() {
  return <img className="art" src="/icons/stand.png" alt="" aria-hidden="true" />;
}

/** A private table: a secret agent's hat and glasses; struck through in red while the table is public. */
export function Incognito({ off }: { off: boolean }) {
  return <img className="art" src={off ? '/icons/incognito-off.png' : '/icons/incognito.png'} alt="" aria-hidden="true" />;
}

/** Someone's page: a leaf of paper, its corner turned down, with them on it. Drawn in line, as the small follow figure is (Profile.tsx). */
export function PageOf() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5.5 3.5h9l4 4v13h-13z" />
      <path d="M14.5 3.5v4h4" />
      <circle cx="12" cy="11.2" r="2.4" />
      <path d="M8 18c0-2.4 1.8-3.9 4-3.9s4 1.5 4 3.9" />
    </svg>
  );
}

/** Changing it: a pencil. */
export function Pencil() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 20h4L19 9l-4-4L4 16z" />
      <path d="M13.5 6.5l4 4" />
    </svg>
  );
}

/** A robot's head. */
export function Robot() {
  return (
    <svg viewBox="0 2 15.5 17.5" aria-hidden="true">
      <rect x="2" y="8" width="11.5" height="10" rx="2.5" />
      <path d="M7.75 8V5" />
      <circle cx="7.75" cy="4.2" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="5.7" cy="12.6" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="9.8" cy="12.6" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Add a bot: a robot's head, big (marigold antenna tips, a club and a spade for eyes, a red ear), and a plus beside it.
 * Drawn bare (no round button around it), so it is its own button (`Pop`'s `bare`).
 */
export function RobotPlus() {
  return (
    <svg className="robotplus" viewBox="0 0 24 24" aria-hidden="true">
      {/* (The head and the plus level with each other and with the centre of the round buttons beside it, the antennae in the room above; tipped, as a card is.) */}
      <g transform="translate(0 -1) rotate(-10 10 14.25)">
        <path d="M7 8.5V5.6M13 8.5V5.6" />
        <circle className="bulb" cx="7" cy="4.3" r="1.3" />
        <circle className="bulb" cx="13" cy="4.3" r="1.3" />
        <rect className="ear" x="1.3" y="11.6" width="2" height="4.4" rx="1" />
        <rect className="blank" x="3.3" y="8.5" width="13.4" height="11.5" rx="2.4" />
        <g className="eyes">
          <g transform="translate(7.5 12.9) scale(1.75)">
            <circle cy="-0.75" r="0.6" />
            <circle cx="-0.68" cy="0.28" r="0.6" />
            <circle cx="0.68" cy="0.28" r="0.6" />
            <path d="M-0.4 1.45 0 0.2 0.4 1.45Z" />
          </g>
          <path transform="translate(12.5 12.9) scale(1.75)" d="M0-1.35C.8-.45 1.3 0 1.3.58A.65.65 0 0 1 .18.95L.4 1.45H-.4L-.18.95A.65.65 0 0 1-1.3.58C-1.3 0-.8-.45 0-1.35Z" />
        </g>
        <path d="M8 17h4" />
      </g>
      <path className="plus" d="M21.1 10.8v5M18.6 13.3h5" />
    </svg>
  );
}

/** The connection lost: the robot cracked, a spade and an X for eyes, a zigzag mouth, snapped antenna, bulb red. */
export function RobotBroken() {
  return (
    <span className="robot-net">
      <img className="art" src={robotBroken} alt="" aria-hidden="true" />
    </span>
  );
}

/** The connection back: the robot mended and upright, a heart and a dot for eyes, the antenna straight, bulb green. */
export function RobotFixed() {
  return (
    <span className="robot-net">
      <img className="art" src={robotFixed} alt="" aria-hidden="true" />
    </span>
  );
}

/** The game updating: a hand of four cards, only their suits, fanned, the front one tucked to the back over and over. */
export function Riffle() {
  return (
    <span className="riffle" aria-hidden="true">
      <i>{'♠\uFE0E'}</i>
      <i className="red">{'♥\uFE0E'}</i>
      <i>{'♣\uFE0E'}</i>
      <i className="red">{'♦\uFE0E'}</i>
    </span>
  );
}

/** Feedback: a little beetle with a heart on its back. */
export function Bug() {
  return <img className="art" src="/icons/bug.png" alt="" aria-hidden="true" />;
}

/** How much the game is played (an admin's, Usage.tsx): bars on a line. */
export function Chart() {
  return <img className="art" src="/icons/chart.png" alt="" aria-hidden="true" />;
}

/** Pausing: two bars. */
export function PauseIcon() {
  return <img className="art" src="/icons/pause.png" alt="" aria-hidden="true" />;
}

/** Unpausing: play. */
export function Play() {
  return <img className="art" src="/icons/resume.png" alt="" aria-hidden="true" />;
}

/** Skipping to the scores: play's triangle twice. */
export function FastForward() {
  return (
    <span className="ff" aria-hidden="true">
      <img className="art" src="/icons/resume.png" alt="" />
      <img className="art" src="/icons/resume.png" alt="" />
    </span>
  );
}

/** Ending the round where it stands: the white flag, giving up on it. */
export function Flag() {
  return <img className="art" src="/icons/flag.png" alt="" aria-hidden="true" />;
}

/** Dealing again: two cards inside an arrow that comes round. */
export function Redeal() {
  return <img className="art" src="/icons/redeal.png" alt="" aria-hidden="true" />;
}

/** Copying (Lucide's copy): one sheet over another. */
/** A link: two rings of a chain. */
export function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </svg>
  );
}

/** Done (Lucide's check). */
export function Check() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

/** Away from the table (Lucide's unplug): a plug pulled out of its socket. */
export function Unplugged() {
  return (
    <svg className="unplugged" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m19 5 3-3M2 22l3-3" />
      <path d="M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z" />
      <path d="M7.5 13.5 10 11M10.5 16.5 13 14" />
      <path d="m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z" />
    </svg>
  );
}

/** Playing offline: the globe, struck through. */
export function GlobeOff() {
  return <img className="art" src="/icons/offline.png" alt="" aria-hidden="true" />;
}

/** Playing online: the same globe in the same place, whole, a green light on it. */
export function Globe() {
  return <img className="art" src="/icons/online.png" alt="" aria-hidden="true" />;
}

/** Resetting the table: the score pad inside an arrow that comes round. */
export function Again() {
  return <img className="art" src="/icons/reset.png" alt="" aria-hidden="true" />;
}

/** Holding the screen one way: the phone that way, an arrow turning it (clockwise onto its side, anticlockwise back upright); while held, its screen marigold with a padlock in place of the pip. */
export function Turn({ way, on }: { way: 'portrait' | 'landscape'; on: boolean }) {
  return <img className="art" src={`/icons/turn-${way}${on ? '-on' : ''}.png`} alt="" aria-hidden="true" />;
}

/**
 * The whole screen: four corners, arrows out to them round a heart (take it), or in from them to a diamond (leave it).
 * The corners and arrows are drawn art; the heart and diamond are one shape drawn here, which turns smoothly from one to the other (settings.css, `.pip`).
 * Its box is the art's own (public/icons/screen-*.png are cut from x 24, 144 wide, of a 192 square).
 */
export function WholeScreenIcon({ full }: { full: boolean }) {
  return (
    <span className="screen-art" aria-hidden="true">
      <img className="art" src={`/icons/screen-${full ? 'leave' : 'whole'}.png`} alt="" />
      <svg viewBox="24 0 144 192">
        <path className={`pip ${full ? 'diamond' : 'heart'}`} />
      </svg>
    </span>
  );
}

/** The round's best (the finale's label, the score sheet): a crown, set on their score for the round. */
export function Crown() {
  return (
    <svg className="crown" viewBox="0 0 24 18" role="img" aria-label="wins the round">
      <path d="M4 15.5 2.6 6.2l5.2 4L12 3.6l4.2 6.6 5.2-4L20 15.5Z" />
      <circle cx="2.6" cy="5.4" r="1.9" />
      <circle cx="12" cy="3" r="1.9" />
      <circle cx="21.4" cy="5.4" r="1.9" />
    </svg>
  );
}

/** The menu's icons (public/icons), kept loaded and decoded: the slip is mounted only while open, so its first opening would paint them late. */
const MENU_ICONS = ['gear-bare', 'pause', 'resume', 'flag', 'redeal', 'reset', 'stand', 'offline', 'online', 'leave', 'volume', 'muted', 'bug', 'scores', 'chart', 'turn-portrait', 'turn-portrait-on', 'turn-landscape', 'turn-landscape-on', 'screen-whole', 'screen-leave'];
const warm: HTMLImageElement[] = [];
export function warmMenuIcons() {
  if (warm.length) return;
  for (const name of MENU_ICONS) {
    const img = new Image();
    img.src = `/icons/${name}.png`;
    img.decode().catch(() => {});
    warm.push(img);
  }
}
