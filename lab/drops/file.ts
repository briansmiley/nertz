import { fileURLToPath } from 'node:url';

/** Where the drops are written, one to a line (data/ is not in git). */
export const FILE = fileURLToPath(new URL('../../data/drops.jsonl', import.meta.url));
