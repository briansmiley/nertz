// Everything of ours that names an account, apart from its profile and the open tables (Room.restored asks about
// each account as it comes back). The same statements take one account out as it goes, and at boot finish the work
// of a server that did not know about all the places we keep one. Even the last profile may have gone.
import { transaction, type Db } from './db';

/** What goes with an account. A guest has no account to lose, and keeps the name they played under. */
function statements(gone: (column: string) => string, has = (_table: string) => true) {
  const seat = gone("s.value ->> 'account'");
  return {
    people: [
      `delete from follow where ${gone('account')} or ${gone('followed')}`,
      `delete from device where ${gone('account')}`,
      // Better Auth's tables are there only where there have been accounts.
      ...['session', 'account'].filter(has).map((table) => `delete from ${table} where ${gone('userId')}`),
    ],
    reports: [`update report set account = null, admin = 0, name = null where ${gone('account')}`],
    rounds: [
      `update hand set account = null, name = '' where ${gone('account')}`,
      `delete from offline_sitting where ${gone('account')}`,
      // A game they were writing is nobody's to finish. One finished stays, with everyone's scores.
      `delete from real_game where ${gone('logged_by')} and finished_at is null`,
      `update real_game set logged_by = null where ${gone('logged_by')}`,
      // (Another revision of each it is in: nothing made from one that has it in it is written over that.)
      `update real_game set rev = lower(hex(randomblob(16))) where id in (select game from real_player where ${gone('account')})`,
      `update real_player set account = null, name = '' where ${gone('account')}`,
      `delete from real_left where ${gone('account')}`,
      `delete from real_gone where ${gone('logged_by')}`,
      // By the header itself: a seat dealt in that never played has no hand.
      `update round_log
          set header = json_set(header, '$.seats', json((select json_group_array(iif(${seat}, json_set(s.value, '$.account', null), json(s.value)))
                                                           from json_each(header, '$.seats') s)))
        where exists (select 1 from json_each(header, '$.seats') s where ${seat})`,
    ],
  };
}

/** Run in the transaction that deletes the account. */
export function forget(db: Db, what: keyof ReturnType<typeof statements>, account: string): void {
  for (const sql of statements((column) => `${column} = $account`)[what]) db.prepare(sql).run({ $account: account });
}

/** Run once at startup, before any of it can be seen. NULL NOT IN an empty table is true, hence the explicit test. */
export function sweepAccounts(db: Db): void {
  const table = db.prepare("select 1 from sqlite_schema where type = 'table' and name = ?");
  const has = (name: string): boolean => !!table.get(name);
  // A user from before profiles gets one at the next boot with accounts on (openAccounts).
  const here = 'select account from profile' + (has('user') ? ' union select id from "user"' : '');
  const all = statements((column) => `(${column} is not null and ${column} not in (${here}))`, has);
  transaction(db, () => {
    for (const sql of Object.values(all).flat()) db.exec(sql);
  });
}
