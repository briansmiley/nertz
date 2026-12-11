// Every path the server answers itself (server/index.ts), for the server to route by and the client to ask at; in dev,
// Vite passes each through to the server (vite.config.ts). Everything else is the client's: its files and its pages.

/** Signing in (server/accounts.ts): every route of Better Auth's is under it. Google is told to come back to `${url}${AUTH_PATH}/callback/google`. */
export const AUTH_PATH = '/api/auth';
/** One's own record, and `/stats/<handle>` someone's page (server/stats.ts). */
export const STATS_PATH = '/stats';
/** How much the game is played, for an admin, and `/usage/<game>` a sitting's score sheet (server/stats.ts). */
export const USAGE_PATH = '/usage';
/** One's own profile (server/profile.ts). */
export const PROFILE_PATH = '/profile';
export const PICTURE_PATH = `${PROFILE_PATH}/picture`;
export const FOLLOWING_PATH = `${PROFILE_PATH}/following`;
/** Pings to this browser (server/profile.ts): `GET` the key to subscribe with, `PUT` a `Device`, `DELETE` one. */
export const PUSH_PATH = `${PROFILE_PATH}/push`;
/** Where a picture is served from: `${PICTURES_PATH}/<id>.webp` (server/pictures.ts). */
export const PICTURES_PATH = '/pictures';
/** Frame-rate logs (server/perflog.ts): `POST`, `GET`, and `GET <path>/<id>`. */
export const PERF_LOGS_PATH = '/perf-logs';
/** Feedback (server/feedback.ts). */
export const FEEDBACK_PATH = '/feedback';
/** The tables someone is at just now. */
export const TABLES_PATH = '/tables';
/** Whether the server is up. */
export const HEALTHZ_PATH = '/healthz';
/** The game's websocket. */
export const WS_PATH = '/ws';

/** The paths the server answers over HTTP, each with everything under it. */
export const SERVER_PATHS = [AUTH_PATH, STATS_PATH, USAGE_PATH, PROFILE_PATH, PICTURES_PATH, PERF_LOGS_PATH, FEEDBACK_PATH, TABLES_PATH, HEALTHZ_PATH];
