// Checks Format SQL (src/sql/format.ts) on realistic PostgreSQL and MySQL: what it lays out, what it must leave
// byte-for-byte alone, and what it must refuse. Run: bun dev/format-check.ts
import assert from "node:assert/strict";
import { formatSql, lex, loadFormatter } from "../src/sql/format";
import type { Engine } from "../src/data/api";

await loadFormatter();

/** The executable content: every token but comments' trailing spaces, with keyword case ignored where it may change. */
const comment = (s: string) => (!s.startsWith("/*") ? s.trimEnd() : /^\/\*[!+]/.test(s) ? s : s.replace(/\n[ \t]*/g, "\n"));
const tokens = (sql: string, engine: Engine) => lex(sql, engine).map((t) => `${t.k}:${t.k === "word" ? t.s.toLowerCase() : t.k === "cm" ? comment(t.s) : t.s}`);

function ok(sql: string, engine: Engine) {
  const r = formatSql(sql, engine);
  if (!r.ok) assert.fail(`refused: ${r.reason}\n${sql}`);
  assert.deepEqual(tokens(r.text, engine), tokens(sql, engine), "tokens changed");
  const again = formatSql(r.text, engine);
  assert.ok(again.ok && again.text === r.text, "formatting is stable");
  return r;
}
function refused(sql: string, engine: Engine, why: RegExp) {
  const r = formatSql(sql, engine);
  assert.ok(!r.ok, `should refuse:\n${sql}\ngot:\n${r.ok ? r.text : ""}`);
  assert.match(r.reason, why);
}

/* PostgreSQL ------------------------------------------------------------------------------------------------- */
const pg = ok(
  `-- active users and their newest orders
with recent as materialized (select * from orders where placed_at > now() - interval '7 days')
select u.id, u.meta->>'name' as n, u.tags[1:2], x::int, e'it\\'s', $fn$ it's $1 $fn$, U&'d\\0061t', jsonb_path_query(j, '$.a[*] ? (@ > 1)'),
  row_number() over (partition by o.customer_id order by o.total desc) rn
from users u join recent o on o.customer_id = u.id and (u.active or u.vip) /* keep: billing */
where u.id = $1 and lower(u.username) = :name -- trailing
  and j ? 'k' and j ?| array['a','b'] and j @> '{"a":1}' and j #>> '{a,b}' is not null
  and exists (select 1 from refunds r where r.order_id = o.id)
order by 1;
select "Mixed Case"."Col" from "Mixed Case"`,
  "postgres",
);
ok("select 1 /* a note\n   over two lines */ from t", "postgres"); // a plain comment may be re-indented
assert.match(pg.text, /^-- active users and their newest orders\nWITH\n  recent AS MATERIALIZED \(/);
assert.match(pg.text, /lower\(u\.username\) = :name -- trailing\n/, "a line comment stays on its line");
assert.match(pg.text, /\$fn\$ it's \$1 \$fn\$/, "dollar quotes are untouched");
assert.match(pg.text, /\n\nSELECT\n  "Mixed Case"\."Col"/, "statements stay apart; quoted names keep their case");
ok("select a.b, 1.5e3, .5, x'1F', b'101', E'\\n', $1, $2 from t where a = $1", "postgres");
ok("select * from t where", "postgres"); // still being typed: laid out, nothing invented
// Whitespace that PostgreSQL reads: concatenation needs a line break; `+-` is one operator, `+ -` two.
refused("select 'a'\n'b'", "postgres", /adjacent strings/);
refused("select a+-b from t", "postgres", /changed how|changed/);
refused("select 'unterminated", "postgres", /not closed/);
refused("select 1 /* open", "postgres", /not closed/);
refused("select $$ never closed", "postgres", /not closed/);

/* MySQL ------------------------------------------------------------------------------------------------------ */
const my = ok(
  "select `o`.id, o.meta->>'$.a', o.meta->'$.b[0]', @rownum := @rownum + 1, @@session.sql_mode, _utf8mb4'x', x'0A', 'it''s', 'a\\'b', \"dq\" from `order` o where status = ? and Orders.id = :id # hash comment\n and /*!80000 1=1 and */ 1 /*+ BKA(o) */ -- dash comment\n order by o.id desc limit 5",
  "mysql",
);
assert.match(my.text, /\/\*!80000 1=1 and \*\/ 1 \/\*\+ BKA\(o\) \*\//, "executable comments and hints are untouched");
assert.match(my.text, /status = \?\n  AND Orders\.id = :id # hash comment\n/, "non-reserved words and table names keep their case");
const kept = ok("select status, user, value from Orders as O join storefront.Order x on x.id = O.id where O.id > 1", "mysql");
assert.match(kept.text, /FROM\n  Orders AS O\n  JOIN storefront\.Order x ON x\.id = O\.id/);
ok("select c.email, count(*) from customers c join orders o on o.customer_id = c.id where o.status='shipped' group by c.email order by 2 desc limit 5; select 1", "mysql");
refused("DELIMITER //\ncreate procedure p() begin select 1; end//", "mysql", /DELIMITER/);
refused("select 'it\\'s", "mysql", /not closed/);

/* Caret and surrounding text ----------------------------------------------------------------------------------- */
const src = "  select id from t where id = 1\n";
const r = formatSql(src, "postgres");
assert.ok(r.ok);
assert.ok(r.text.startsWith("  SELECT") && r.text.endsWith("= 1\n"), "leading and trailing whitespace is kept");
const at = src.indexOf("where") + 2;
assert.equal(r.text.slice(r.caret(at) - 2, r.caret(at) + 3), "WHERE", "the caret stays inside the same word");
assert.equal(r.text.slice(r.caret(src.indexOf("t where")), r.caret(src.indexOf("t where")) + 1), "t");

console.log("format: ok");
