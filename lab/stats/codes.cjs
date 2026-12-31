// Every table code that has had a round kept, with who played there: --who for the names, else the codes alone.
const rows = db.prepare(
  `select r.code, group_concat(distinct h.name) as who from round r left join hand h on h.round = r.id and h.bot is null
    group by r.code order by r.code`,
).all();
for (const r of rows) console.log(has('who') ? `${r.code}  ${r.who ?? ''}` : r.code);
