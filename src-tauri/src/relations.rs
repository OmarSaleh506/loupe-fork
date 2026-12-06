// Exact counts of the rows that point at one record: every relationship in one statement, the record's values as
// bind parameters (never inside the SQL text), read-only, under a time limit, and cancellable like any request.
use crate::db::{classify, finish_my, finish_pg, hex, ident, kill, Pool, Registry, Session};
use crate::error::{DbError, Res};
use crate::history;
use crate::introspect::{Catalog, ColumnMeta};
use crate::{lost, App};
use serde::{Deserialize, Serialize};
use sqlx::mysql::{MySqlArguments, MySqlPool};
use sqlx::postgres::{PgArguments, PgPool};
use sqlx::query::Query;
use sqlx::{Executor, MySql, Postgres, Row};
use std::time::{Duration, Instant};
use tauri::State;

/// Rows counted per relationship. The statement reads one more, so "more than CAP" is known without counting on.
pub const CAP: u64 = 10_000;
/// Relationships one call counts.
pub const MAX_PROBES: usize = 50;

/// One relationship to count: the rows of `schema.table` whose foreign key `constraint` equals `values`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub schema: String,
    pub table: String,
    pub constraint: String,
    /// The record's value for each referenced column, in the constraint's column order, as text. null: it has none.
    pub values: Vec<Option<String>>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RefCount {
    pub schema: String,
    pub table: String,
    pub constraint: String,
    /// Rows found, at most `cap`.
    pub count: u64,
    /// More than `cap` rows reference the record.
    pub capped: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefCounts {
    pub cap: u64,
    /// One per probe, in the order they were asked.
    pub counts: Vec<RefCount>,
    pub ms: u64,
}

/* Planning: probes checked against the catalog and turned into one statement ---------------------- */

#[derive(Debug, PartialEq)]
pub(crate) enum Bind {
    Text(String),
    Int(i64),
    UInt(u64),
    Bytes(Vec<u8>),
}

struct Planned {
    sql: String,
    binds: Vec<Bind>,
    /// The probe each count of the statement belongs to.
    which: Vec<usize>,
}

/// PostgreSQL's cast target for a column: its type without length, precision or scale, so the value is compared as
/// it is and never cut or rounded to fit the referencing column.
fn pg_type(ty: &str) -> String {
    let (mut out, mut quoted, mut depth) = (String::new(), false, 0);
    for c in ty.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                out.push(c);
            }
            '(' if !quoted => depth += 1,
            ')' if !quoted && depth > 0 => depth -= 1,
            _ if depth > 0 => {}
            _ => out.push(c),
        }
    }
    match out.as_str() {
        "character" => "bpchar".into(),
        "bit" => "bit varying".into(),
        _ => out,
    }
}

fn bool01(s: &str) -> Res<i64> {
    match s.trim().to_ascii_lowercase().as_str() {
        "true" | "t" | "1" => Ok(1),
        "false" | "f" | "0" => Ok(0),
        _ => Err(DbError::input(format!("{s} is not true or false."))),
    }
}

fn unhex(s: &str) -> Res<Vec<u8>> {
    let bad = || DbError::input("A binary key value must be hex text starting with \\x.");
    let h = s.strip_prefix("\\x").ok_or_else(bad)?;
    (0..h.len()).step_by(2).map(|i| h.get(i..i + 2).and_then(|b| u8::from_str_radix(b, 16).ok())).collect::<Option<Vec<u8>>>().ok_or_else(bad)
}

/// An integer as a real integer parameter: MySQL reads a string as a double, which loses digits past 2^53.
fn int_bind(s: &str) -> Res<Bind> {
    let n: i128 = s.trim().parse().map_err(|_| DbError::input(format!("{s} is not a whole number.")))?;
    i64::try_from(n).map(Bind::Int).or_else(|_| u64::try_from(n).map(Bind::UInt)).map_err(|_| DbError::input(format!("{s} is outside the range of a 64-bit integer.")))
}

/// One value as the placeholder to put in the SQL (numbered for PostgreSQL, wrapped in a cast where the engine needs
/// one to compare exactly) and what to bind to it.
pub(crate) fn slot(pg: bool, n: usize, c: &ColumnMeta, v: &str) -> Res<(String, Bind)> {
    if matches!(c.category, "array" | "json") {
        return Err(DbError::input(format!("{} is a {} column, which cannot be matched exactly.", c.name, c.category)));
    }
    if pg {
        return Ok((format!("CAST(${n} AS {})", pg_type(&c.ty)), Bind::Text(v.into())));
    }
    let base = c.ty.split(|ch: char| ch == '(' || ch.is_whitespace()).next().unwrap_or("");
    Ok(match (c.category, base) {
        ("binary", _) => ("?".into(), Bind::Bytes(unhex(v)?)),
        ("bool", _) => ("?".into(), Bind::Int(bool01(v)?)),
        ("int", _) => ("?".into(), int_bind(v)?),
        ("num", "decimal") => (format!("CAST(? AS {})", c.ty.split_whitespace().next().unwrap_or("decimal")), Bind::Text(v.into())),
        ("num", "float") => ("CAST(? AS FLOAT)".into(), Bind::Text(v.into())),
        ("num", _) => ("CAST(? AS DOUBLE)".into(), Bind::Text(v.into())),
        _ => ("?".into(), Bind::Text(v.into())),
    })
}

/// One SELECT with a scalar subquery per probe: `SELECT count(*) FROM (SELECT 1 FROM child WHERE fk = $n … LIMIT cap+1)`.
/// A probe whose record has no value in its key is left out: no row can reference a NULL, so its count is 0.
fn plan(engine: &str, cat: &Catalog, probes: &[Probe]) -> Res<Planned> {
    let pg = engine == "postgres";
    let (mut parts, mut binds, mut which) = (vec![], vec![], vec![]);
    for (i, p) in probes.iter().enumerate() {
        let name = format!("{}.{}", p.schema, p.table);
        let t = cat.table(&p.schema, &p.table).ok_or_else(|| DbError::input(format!("{name} is not in the catalog. Refresh the connection.")))?;
        let fk = t.foreign_keys.iter().find(|f| f.name == p.constraint).ok_or_else(|| DbError::input(format!("{name} has no foreign key {}.", p.constraint)))?;
        if p.values.len() != fk.columns.len() {
            return Err(DbError::input(format!("{} takes {} values, not {}.", fk.name, fk.columns.len(), p.values.len())));
        }
        let Some(values) = p.values.iter().cloned().collect::<Option<Vec<String>>>() else { continue };
        let mut conds = vec![];
        for (col, v) in fk.columns.iter().zip(&values) {
            let c = t.columns.iter().find(|c| &c.name == col).ok_or_else(|| DbError::input(format!("{name} has no column {col}.")))?;
            let (placeholder, bind) = slot(pg, binds.len() + 1, c, v)?;
            conds.push(format!("{} = {placeholder}", ident(engine, col)));
            binds.push(bind);
        }
        let one = format!("(SELECT count(*) FROM (SELECT 1 FROM {}.{} WHERE {} LIMIT {}) c)", ident(engine, &t.schema), ident(engine, &t.name), conds.join(" AND "), CAP + 1);
        // Counts come back as text, so decoding never depends on the engine's integer type for count(*).
        parts.push(if pg { format!("{one}::text") } else { format!("CAST({one} AS CHAR)") });
        which.push(i);
    }
    Ok(Planned { sql: format!("SELECT {}", parts.join(", ")), binds, which })
}

/* Execution --------------------------------------------------------------------------------------- */

fn parse(v: Option<String>) -> Res<u64> {
    v.and_then(|s| s.parse().ok()).ok_or_else(|| DbError::new("db", "The server returned no count."))
}

fn pg_q<'q>(sql: &'q str, binds: &[Bind]) -> Query<'q, Postgres, PgArguments> {
    binds.iter().fold(sqlx::query(sql), |q, b| {
        q.bind(match b {
            Bind::Text(t) => t.clone(),
            Bind::Int(i) => i.to_string(),
            Bind::UInt(u) => u.to_string(),
            Bind::Bytes(v) => hex(v),
        })
    })
}

fn my_q<'q>(sql: &'q str, binds: &[Bind]) -> Query<'q, MySql, MySqlArguments> {
    binds.iter().fold(sqlx::query(sql), |q, b| match b {
        Bind::Text(t) => q.bind(t.clone()),
        Bind::Int(i) => q.bind(*i),
        Bind::UInt(u) => q.bind(*u),
        Bind::Bytes(v) => q.bind(v.clone()),
    })
}

/// Every row of the statement as text, in a read-only transaction on one pooled connection. PostgreSQL stops itself
/// at `timeout_ms`; the registry asks MySQL to, and answers cancel(requestId) for both. A statement stopped either
/// way is never a result. The statement must cast every column it selects to text.
async fn pg_read(sess: &Session, pool: &PgPool, reg: &Registry, rid: &str, sql: &str, binds: &[Bind], timeout_ms: u64) -> Res<Vec<Vec<Option<String>>>> {
    let started = Instant::now();
    let (mut conn, pid) = crate::db::first_trip!(pool, c => sqlx::query_scalar::<_, i32>("select pg_backend_pid()").fetch_one(&mut *c))?;
    let reason = reg.add(rid, sess.control.clone(), pid as i64, timeout_ms + 250);
    let work = async {
        (&mut *conn).execute("BEGIN READ ONLY").await?;
        (&mut *conn).execute(format!("SET LOCAL statement_timeout = {timeout_ms}").as_str()).await?;
        let rows = pg_q(sql, binds).fetch_all(&mut *conn).await?;
        rows.iter().map(|row| (0..row.len()).map(|i| row.try_get::<Option<String>, _>(i).map_err(DbError::from)).collect()).collect::<Res<Vec<Vec<Option<String>>>>>()
    };
    let out = tokio::time::timeout(Duration::from_millis(timeout_ms + 10_000), work).await;
    reg.remove(rid).await;
    let why = *reason.lock().unwrap();
    match out {
        Ok(Ok(_)) if why.is_some() => {
            finish_pg(conn).await;
            Err(classify(DbError::new("timeout", ""), why, timeout_ms, started))
        }
        Ok(Ok(rows)) => {
            finish_pg(conn).await;
            Ok(rows)
        }
        Ok(Err(e)) => {
            finish_pg(conn).await;
            Err(classify(e, why, timeout_ms, started))
        }
        Err(_) => {
            kill(&sess.control, pid as i64).await;
            drop(conn.detach());
            Err(classify(DbError::new("timeout", ""), Some(why.unwrap_or("timeout")), timeout_ms, started))
        }
    }
}

async fn my_read(sess: &Session, pool: &MySqlPool, reg: &Registry, rid: &str, sql: &str, binds: &[Bind], timeout_ms: u64) -> Res<Vec<Vec<Option<String>>>> {
    let started = Instant::now();
    let (mut conn, pid) = crate::db::first_trip!(pool, c => sqlx::query_scalar::<_, u64>("select connection_id()").fetch_one(&mut *c))?;
    let reason = reg.add(rid, sess.control.clone(), pid as i64, timeout_ms);
    let work = async {
        (&mut *conn).execute("START TRANSACTION READ ONLY").await?;
        let rows = my_q(sql, binds).fetch_all(&mut *conn).await?;
        rows.iter().map(|row| (0..row.len()).map(|i| row.try_get::<Option<String>, _>(i).map_err(DbError::from)).collect()).collect::<Res<Vec<Vec<Option<String>>>>>()
    };
    let out = tokio::time::timeout(Duration::from_millis(timeout_ms + 10_000), work).await;
    reg.remove(rid).await;
    let why = *reason.lock().unwrap();
    match out {
        // MySQL's SLEEP ends normally when interrupted: whatever came back after a stop is not a result.
        Ok(Ok(_)) if why.is_some() => {
            finish_my(conn).await;
            Err(classify(DbError::new("timeout", ""), why, timeout_ms, started))
        }
        Ok(Ok(rows)) => {
            finish_my(conn).await;
            Ok(rows)
        }
        Ok(Err(e)) => {
            finish_my(conn).await;
            Err(classify(e, why, timeout_ms, started))
        }
        Err(_) => {
            kill(&sess.control, pid as i64).await;
            drop(conn.detach());
            Err(classify(DbError::new("timeout", ""), Some(why.unwrap_or("timeout")), timeout_ms, started))
        }
    }
}

/// A read-only statement with bound values; every row, every column as text (see pg_read).
pub(crate) async fn read(sess: &Session, reg: &Registry, rid: &str, sql: &str, binds: &[Bind], timeout_ms: u64) -> Res<Vec<Vec<Option<String>>>> {
    match &sess.pool {
        Pool::Pg(pool) => pg_read(sess, pool, reg, rid, sql, binds, timeout_ms).await,
        Pool::My(pool) => my_read(sess, pool, reg, rid, sql, binds, timeout_ms).await,
    }
}

async fn run(sess: &Session, reg: &Registry, rid: &str, p: &Planned, timeout_ms: u64) -> Res<Vec<u64>> {
    let rows = read(sess, reg, rid, &p.sql, &p.binds, timeout_ms).await?;
    let row = rows.into_iter().next().ok_or_else(|| DbError::new("db", "The server returned no count."))?;
    row.into_iter().map(parse).collect()
}

/// Count every probe with one statement. Logged to the history as one of Loupe's own reads (`references`): the SQL
/// with its placeholders, never the values.
pub async fn count(sess: &Session, reg: &Registry, probes: &[Probe], rid: &str, timeout_ms: u64) -> Res<RefCounts> {
    if probes.len() > MAX_PROBES {
        return Err(DbError::input(format!("At most {MAX_PROBES} relationships are counted at once.")));
    }
    let cat = sess.catalog().await?;
    let p = plan(sess.engine(), &cat, probes)?;
    let timeout_ms = timeout_ms.clamp(500, 60_000);
    let t0 = Instant::now();
    let found = if p.which.is_empty() {
        vec![]
    } else {
        let at = history::now_ms();
        let out = run(sess, reg, rid, &p, timeout_ms).await;
        history::log(sess, "references", &p.sql, None, at, t0.elapsed().as_millis() as u64, out.as_ref().map(|c| (Some(c.len() as u64), None)));
        out?
    };
    let mut counts: Vec<RefCount> = probes.iter().map(|q| RefCount { schema: q.schema.clone(), table: q.table.clone(), constraint: q.constraint.clone(), count: 0, capped: false }).collect();
    for (&n, &i) in found.iter().zip(&p.which) {
        counts[i].count = n.min(CAP);
        counts[i].capped = n > CAP;
    }
    Ok(RefCounts { cap: CAP, counts, ms: t0.elapsed().as_millis() as u64 })
}

/// How many rows reference one record, per relationship (see `Probe`). `timeout_ms` is the whole call's limit.
#[tauri::command]
pub async fn count_references(app: State<'_, App>, h: tauri::AppHandle, id: String, probes: Vec<Probe>, request_id: String, timeout_ms: u64) -> Res<RefCounts> {
    let s = app.session(&id).await?;
    lost(&h, &id, count(&s, &app.running, &probes, &request_id, timeout_ms).await)
}

/// Checks against the dev databases (`docker compose -f dev/docker-compose.yml up -d`). The fixtures (`rel_*` in
/// PostgreSQL's `playground` and MySQL's `storefront`) are created here, as admin, and left in place.
/// Run with `cargo test relations:: -- --ignored`.
#[cfg(test)]
mod live {
    use super::*;
    use crate::db;
    use crate::settings::ConnConfig;
    use sqlx::mysql::{MySqlConnectOptions, MySqlConnection};
    use sqlx::postgres::{PgConnectOptions, PgConnection, PgSslMode};
    use sqlx::Connection;
    use std::sync::Arc;

    /// Table column order (pb, pa) differs from the key's (pa, pb); rel_many has more rows than CAP.
    const PG_FIXTURE: &[&str] = &[
        "create table if not exists playground.rel_parent (a integer not null, b text not null, label text, primary key (a, b))",
        "create table if not exists playground.rel_child (id serial primary key, pb text, pa integer, note text, constraint rel_child_parent_fkey foreign key (pa, pb) references playground.rel_parent (a, b))",
        "create index if not exists rel_child_parent_idx on playground.rel_child (pa, pb)",
        "create table if not exists playground.rel_node (id integer primary key, parent_id integer references playground.rel_node (id), name text)",
        "create table if not exists playground.rel_many (id serial primary key, pa integer not null, pb text not null, constraint rel_many_parent_fkey foreign key (pa, pb) references playground.rel_parent (a, b))",
        "create index if not exists rel_many_parent_idx on playground.rel_many (pa, pb)",
        "insert into playground.rel_parent (a, b, label) values (1, 'x', 'many'), (1, 'y', 'two'), (2, 'x', 'none'), (4, 'it''s \"x\"', 'quote') on conflict do nothing",
        "insert into playground.rel_child (pa, pb, note) select * from (values (1, 'y', 'n1'), (1, 'y', 'n2'), (4, 'it''s \"x\"', 'q')) v where not exists (select 1 from playground.rel_child)",
        "insert into playground.rel_node (id, parent_id, name) values (1, null, 'root'), (2, 1, 'a'), (3, 1, 'b'), (4, 2, 'c') on conflict do nothing",
        "insert into playground.rel_many (pa, pb) select 1, 'x' from generate_series(1, 10050) where not exists (select 1 from playground.rel_many)",
        "grant select on playground.rel_parent, playground.rel_child, playground.rel_node, playground.rel_many to loupe",
    ];
    const MY_FIXTURE: &[&str] = &[
        "create table if not exists rel_parent (a int not null, b varchar(40) not null, label varchar(40), primary key (a, b)) engine=InnoDB",
        "create table if not exists rel_child (id int auto_increment primary key, pb varchar(40), pa int, note varchar(40), key rel_child_parent_idx (pa, pb), constraint rel_child_parent_fkey foreign key (pa, pb) references rel_parent (a, b)) engine=InnoDB",
        "create table if not exists rel_node (id int primary key, parent_id int, name varchar(40), constraint rel_node_parent_fkey foreign key (parent_id) references rel_node (id)) engine=InnoDB",
        "create table if not exists rel_many (id int auto_increment primary key, pa int not null, pb varchar(40) not null, constraint rel_many_parent_fkey foreign key (pa, pb) references rel_parent (a, b)) engine=InnoDB",
        "insert ignore into rel_parent (a, b, label) values (1, 'x', 'many'), (1, 'y', 'two'), (2, 'x', 'none'), (4, 'it''s \"x\"', 'quote')",
        "insert into rel_child (pa, pb, note) select * from (select 1 a, 'y' b, 'n1' c union all select 1, 'y', 'n2' union all select 4, 'it''s \"x\"', 'q') v where not exists (select 1 from rel_child)",
        "insert ignore into rel_node (id, parent_id, name) values (1, null, 'root'), (2, 1, 'a'), (3, 1, 'b'), (4, 2, 'c')",
        "insert into rel_many (pa, pb) select 1, 'x' from (select id from page_views limit 10050) v where not exists (select 1 from rel_many)",
    ];

    async fn fixtures(engine: &str) {
        if engine == "postgres" {
            let o = PgConnectOptions::new().host("127.0.0.1").port(55442).username("postgres").password("postgres-dev").database("assessments").ssl_mode(PgSslMode::Require);
            let mut c = PgConnection::connect_with(&o).await.unwrap();
            for sql in PG_FIXTURE {
                (&mut c).execute(*sql).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
            }
        } else {
            let o = MySqlConnectOptions::new().host("127.0.0.1").port(53316).username("root").password("root-dev").database("storefront");
            let mut c = MySqlConnection::connect_with(&o).await.unwrap();
            for sql in MY_FIXTURE {
                (&mut c).execute(*sql).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
            }
        }
    }

    async fn open(id: &str, engine: &str, user: &str, pw: &str) -> Arc<Session> {
        history::init(std::env::temp_dir().join(format!("loupe-live-{}", std::process::id())));
        let (port, database) = if engine == "postgres" { (55442, "assessments") } else { (53316, "storefront") };
        let cfg = ConnConfig { id: id.into(), name: id.into(), engine: engine.into(), host: "127.0.0.1".into(), port, database: database.into(), user: user.into(), ssl: "require".into(), environment: Some("local".into()), ..Default::default() };
        Arc::new(db::open(&cfg, database, pw, 4).await.unwrap())
    }

    async fn admin_count(s: &Session, sql: &str) -> u64 {
        db::execute(s, &Registry::default(), sql, "t", 10_000, 10, "query").await.unwrap().rows[0][0].as_u64().unwrap()
    }

    fn probe(schema: &str, table: &str, constraint: &str, values: &[Option<&str>]) -> Probe {
        Probe { schema: schema.into(), table: table.into(), constraint: constraint.into(), values: values.iter().map(|v| v.map(String::from)).collect() }
    }

    async fn logged(id: &str) -> Vec<history::HistoryEntry> {
        history::list(history::HistoryQuery { conn_id: Some(id.into()), origins: Some(vec!["references".into()]), include_internal: true, limit: Some(1000), ..Default::default() }).await.unwrap()
    }

    async fn check(id: &str, s: Arc<Session>, admin: &Session, schema: &str, sleep: &str) {
        let engine = s.engine();
        let cat = s.introspect().await.unwrap();

        // The catalog lists a composite key's columns in the constraint's order, not the table's.
        let child = cat.table(schema, "rel_child").unwrap();
        let at = |n: &str| child.columns.iter().position(|c| c.name == n).unwrap();
        assert!(at("pb") < at("pa"), "the fixture lists pb before pa");
        let fk = child.foreign_keys.iter().find(|f| f.name == "rel_child_parent_fkey").unwrap();
        assert_eq!(fk.columns, ["pa", "pb"]);
        assert_eq!(fk.ref_columns, ["a", "b"]);
        assert_eq!((fk.ref_schema.as_str(), fk.ref_table.as_str()), (schema, "rel_parent"));
        let node = &cat.table(schema, "rel_node").unwrap().foreign_keys[0];
        assert_eq!((node.ref_table.as_str(), node.columns.as_slice()), ("rel_node", ["parent_id".to_string()].as_slice()));

        // Every relationship in one statement: exact counts equal the admin's, the cap holds, a missing value counts 0.
        let tricky = "it's \"x\"";
        let probes = vec![
            probe(schema, "rel_child", "rel_child_parent_fkey", &[Some("1"), Some("y")]),
            probe(schema, "rel_child", "rel_child_parent_fkey", &[Some("4"), Some(tricky)]),
            probe(schema, "rel_child", "rel_child_parent_fkey", &[Some("2"), Some("x")]),
            probe(schema, "rel_many", "rel_many_parent_fkey", &[Some("1"), Some("x")]),
            probe(schema, "rel_node", &node.name, &[Some("1")]),
            probe(schema, "rel_node", &node.name, &[None]),
        ];
        let reg = Registry::default();
        let before = logged(id).await.len();
        let out = count(&s, &reg, &probes, "r1", 10_000).await.unwrap();
        assert_eq!(logged(id).await.len(), before + 1, "one statement for every relationship");
        let got: Vec<(u64, bool)> = out.counts.iter().map(|c| (c.count, c.capped)).collect();
        assert_eq!(got, [(2, false), (1, false), (0, false), (CAP, true), (2, false), (0, false)]);
        let sqls = [
            format!("select count(*) from {schema}.rel_child where pa = 1 and pb = 'y'"),
            format!("select count(*) from {schema}.rel_child where pa = 4 and pb = 'it''s \"x\"'"),
            format!("select count(*) from {schema}.rel_child where pa = 2 and pb = 'x'"),
            format!("select count(*) from {schema}.rel_many where pa = 1 and pb = 'x'"),
            format!("select count(*) from {schema}.rel_node where parent_id = 1"),
        ];
        for (i, sql) in sqls.iter().enumerate() {
            let n = admin_count(admin, sql).await;
            assert_eq!(out.counts[i].count, n.min(CAP), "{sql}");
        }
        assert!(admin_count(admin, &sqls[3]).await > CAP);

        // Values are bind parameters: no value text in the SQL that runs, or in the history.
        let secret = "zz-secret'; drop table x; --";
        let q = probe(schema, "rel_child", "rel_child_parent_fkey", &[Some("1"), Some(secret)]);
        let planned = plan(engine, &cat, std::slice::from_ref(&q)).unwrap();
        assert!(!planned.sql.contains("zz-secret") && !planned.sql.contains("drop"), "{}", planned.sql);
        assert_eq!(planned.binds.len(), 2);
        assert!(planned.sql.contains(if engine == "postgres" { "$2" } else { "?" }), "{}", planned.sql);
        assert_eq!(count(&s, &reg, std::slice::from_ref(&q), "r2", 10_000).await.unwrap().counts[0].count, 0);
        let entries = logged(id).await;
        assert!(entries.iter().all(|e| !e.sql.contains("zz-secret") && e.params.is_none() && e.internal && e.ok), "{entries:?}");

        // Bad requests are refused before any statement runs.
        assert_eq!(count(&s, &reg, &[probe(schema, "rel_child", "nope", &[Some("1")])], "r", 5000).await.unwrap_err().kind, "input");
        assert_eq!(count(&s, &reg, &[probe(schema, "rel_child", "rel_child_parent_fkey", &[Some("1")])], "r", 5000).await.unwrap_err().kind, "input");
        assert_eq!(count(&s, &reg, &[], "r", 5000).await.unwrap().counts.len(), 0);

        // A slow statement times out, a running one cancels, and the pool is fine afterwards.
        let slow = || Planned { sql: sleep.into(), binds: vec![], which: vec![0] };
        assert_eq!(run(&s, &Registry::default(), "t", &slow(), 1000).await.unwrap_err().kind, "timeout");
        let (r2, s2, p) = (reg.clone(), s.clone(), slow());
        let h = tokio::spawn(async move { run(&s2, &r2, "c", &p, 30_000).await });
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(reg.cancel("c", "cancelled").await);
        assert_eq!(h.await.unwrap().unwrap_err().kind, "cancelled");
        assert_eq!(count(&s, &Registry::default(), &probes[..1], "r3", 10_000).await.unwrap().counts[0].count, 2);
    }

    #[tokio::test]
    #[ignore]
    async fn postgres_references() {
        fixtures("postgres").await;
        let s = open("t-rel-pg", "postgres", "loupe", "loupe-dev").await;
        let admin = open("t-rel-pg-admin", "postgres", "postgres", "postgres-dev").await;
        // A composite key already in the seed data, quoted column included.
        let cat = s.introspect().await.unwrap();
        let fk = cat.table("public", "exam_answers").unwrap().foreign_keys.iter().find(|f| f.name == "exam_answers_exam_id_position_fkey").unwrap();
        assert_eq!((fk.columns.as_slice(), fk.ref_columns.as_slice()), (["exam_id".to_string(), "position".to_string()].as_slice(), ["exam_id".to_string(), "position".to_string()].as_slice()));
        check("t-rel-pg", s, &admin, "playground", "select (select count(*) from pg_sleep(5))::text").await;
    }

    #[tokio::test]
    #[ignore]
    async fn mysql_references() {
        fixtures("mysql").await;
        let s = open("t-rel-my", "mysql", "loupe", "loupe-dev").await;
        let admin = open("t-rel-my-admin", "mysql", "root", "root-dev").await;
        check("t-rel-my", s, &admin, "storefront", "select cast(sleep(5) as char)").await;
    }
}
