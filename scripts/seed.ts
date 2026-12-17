// `npm run seed`: accounts to try things out with in local development (server/seed.ts), made afresh in the local
// database (data/nertz.db, or DATA_DIR's), beside anyone signed up there for real. Never against a deployed one.
import { dirname, join } from 'node:path';
import { openAccounts } from '../server/accounts';
import { dataFromEnv, openDb } from '../server/db';
import { openPictures } from '../server/pictures';
import { SEEDED, seed } from '../server/seed';

if (process.env.NODE_ENV === 'production') throw new Error('npm run seed is for local development only');
const file = dataFromEnv();
if (!file) throw new Error('no database to seed: set DATA_DIR, or leave NODE_ENV unset for data/');
const db = openDb(file);
// (Accounts open only to bring their tables up to date: nobody signs in here.)
await openAccounts(db, { url: 'http://localhost', secret: 'seeding-only-never-signs-anyone-in-0123456789', google: null, email: null });
const main = await seed(db, openPictures(join(dirname(file), 'pictures')));
db.close();
console.log(`${SEEDED.length} accounts seeded in ${file}. With npm run dev up, sign in as Main at http://localhost:5173/dev/as/${main} (or /dev/as/<any of their handles>).`);
