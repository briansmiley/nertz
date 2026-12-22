// Every path the server answers itself (server/index.ts), for the server to route by and the client to ask at; in dev,
// Vite passes each through to the server (vite.config.ts). Everything else is the client's: its files and its pages.

/** Signing in (server/accounts.ts): every route of Better Auth's is under it. Google is told to come back to `${url}${AUTH_PATH}/callback/google`. */
export const AUTH_PATH = '/api/auth';
/** One's own record, and `/stats/<handle>` someone's page (server/stats.ts). */
export const STATS_PATH = '/stats';
/** How much the game is played, for an admin, and `/usage/<game>` a sitting's score sheet (server/stats.ts). */
export const USAGE_PATH = '/usage';
/** The rounds one played, as they were played, and `/logs/<handle>` someone's or `/logs/everyone` everybody's (server/stats.ts). */
export const LOGS_PATH = '/logs';
/** The games played with real cards one wrote down or is in, `/real/<id>` one of them, and `/real/<id>/me` oneself in it (server/real.ts). */
export const REAL_PATH = '/real';
/** The one being written down. */
export const REAL_WRITING_PATH = `${REAL_PATH}/writing`;
/** Who one can put in one (`RealPerson`). */
export const REAL_PEOPLE_PATH = `${REAL_PATH}/people`;
/** A guest's name in the finished ones one wrote down, and who it is to be in all of them (server/real.ts). */
export const REAL_GUESTS_PATH = `${REAL_PATH}/guests`;
/** One's own profile (server/profile.ts). */
export const PROFILE_PATH = '/profile';
export const PICTURE_PATH = `${PROFILE_PATH}/picture`;
/** One's signing in itself: `DELETE` it, and it is over (server/profile.ts). */
export const SESSION_PATH = `${PROFILE_PATH}/session`;
/** Who you follow and who follows you, and you against them (`?versus`). PUT or DELETE a handle to follow or
 * unfollow, or DELETE `private/<unfollow>` for a private page. */
export const PEOPLE_PATH = `${PROFILE_PATH}/people`;
/** Pings to this browser (server/profile.ts): `GET` the key to subscribe with, `PUT` a `Device` (of yours; or with the address it had, `was`, the same one moved), `DELETE` one. */
export const PUSH_PATH = `${PROFILE_PATH}/push`;
/** That it is you, before how you sign in is changed (server/profile.ts): `PUT` `{ change, password }`, the one you have; or `{ change }` to have a code sent to your address, and `{ code }` to say it. `change` is what is to be (`Change`), and all it is good for. */
export const VOUCH_PATH = `${PROFILE_PATH}/vouch`;
/** Your password to sign in with (server/profile.ts): `PUT` `{ password }`, in place of any you had, once vouched for. */
export const PASSWORD_PATH = `${PROFILE_PATH}/password`;
/** The address you sign in with (server/profile.ts): once vouched for, `PUT` `{ email }` to have a code sent to a new one and `{ email, code }` to change to it. */
export const EMAIL_PATH = `${PROFILE_PATH}/email`;
/** Where a picture is served from: `${PICTURES_PATH}/<id>.webp` (server/pictures.ts). */
export const PICTURES_PATH = '/pictures';
/** Feedback (server/feedback.ts). */
export const FEEDBACK_PATH = '/feedback';
/** The tables someone is at just now. */
export const TABLES_PATH = '/tables';
/** Whether the server is up. */
export const HEALTHZ_PATH = '/healthz';
/** `${DEV_AS_PATH}/<handle>` signs the browser in as whoever's page that is: in local development, and on staging and previews as a made-up account (server/index.ts says when it answers). */
export const DEV_AS_PATH = '/dev/as';
/**
 * What a window says with anything it asks of one's own account: whose window it is (the id of the account it shows). The
 * server does it only if that is who its cookie says is signed in (server/http.ts `preamble`).
 */
export const AS_HEADER = 'x-nertz-as';
/** The game's websocket. */
export const WS_PATH = '/ws';

/** The paths the server answers over HTTP, each with everything under it. */
export const SERVER_PATHS = [AUTH_PATH, STATS_PATH, USAGE_PATH, LOGS_PATH, REAL_PATH, PROFILE_PATH, PICTURES_PATH, FEEDBACK_PATH, TABLES_PATH, HEALTHZ_PATH, DEV_AS_PATH];
