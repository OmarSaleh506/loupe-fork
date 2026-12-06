// Entity Timeline reads: the rows of one table whose key columns match a batch of key tuples, reading only the
// columns asked for. One statement per relationship step (never one per record), the values as bind parameters,
// read-only, bounded, under a time limit and cancellable. Which steps to take is the UI's job
// (src/timeline/discover.ts); everything it asks for is checked against the catalog here first.
//
// Order. The matching rows are read through the key's own index, at most SORT_CAP + 1 of them, and only that set is
// sorted by the table's primary key; the page is then taken from it, after a keyset cursor when the UI continues.
// The sort never covers more than SORT_CAP rows and the server cannot answer by walking the primary key index
// instead (the inner LIMIT keeps the derived table from being merged). When more than SORT_CAP rows match, the set
// read is the server's choice: the result says it is not ordered and carries no cursor.
use crate::db::{ident, lit, Registry, Session};
use crate::error::{DbError, Res};
use crate::history;
use crate::introspect::{Catalog, ColumnMeta};
use crate::relations::{read, slot, Bind};
use crate::{lost, App};
use serde::{Deserialize, Serialize};
use std::time::Instant;
use tauri::State;

/// Key tuples one statement matches.
pub const MAX_KEYS: usize = 500;
/// Rows one statement returns (it reads one more, to know that more exist).
pub const MAX_ROWS: u32 = 5000;
pub const MAX_COLUMNS: usize = 48;
/// Matching rows one statement reads and sorts, at most. Up to this many, the order (and every page) is exact.
pub const SORT_CAP: u64 = 10_000;

/// The rows of `schema.table` where `(by…)` equals one of `keys`, reading `columns`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fetch {
    pub schema: String,
    pub table: String,
    pub by: Vec<String>,
    /// Each key has one value per `by` column, as text. A key with a NULL part matches nothing, so the UI leaves it out.
    pub keys: Vec<Vec<String>>,
    pub columns: Vec<String>,
    pub limit: u32,
    /// Continue after this row: its primary key values, as `Fetched.next` returned them.
    #[serde(default)]
    pub after: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fetched {
    /// One value per requested column, as text. Times that carry a zone end in an offset or Z (see `select`).
    pub rows: Vec<Vec<Option<String>>>,
    /// More than `limit` rows matched after the cursor; only `limit` are here.
    pub capped: bool,
    /// Every row matching the keys (cursor ignored), when at most SORT_CAP; None when more, or unknown.
    pub total: Option<u64>,
    /// The rows are the first ones in primary-key order (after the cursor). False: more than SORT_CAP matched, or
    /// the table has no key to order by, so which rows came back may change from one run to the next.
    pub ordered: bool,
    /// Cursor for the next page: the primary key of the last row here, when capped and ordered.
    pub next: Option<Vec<String>>,
    pub ms: u64,
}

struct Planned {
    sql: String,
    binds: Vec<Bind>,
    /// Per column: a MySQL TIMESTAMP read as epoch seconds, written back as UTC text.
    epoch: Vec<bool>,
    /// Primary key columns the rows are ordered by (and the cursor holds); 0 when the table has none.
    keys: usize,
    /// Rows are ordered by some columns at all (primary key, or every readable column of a table without one).
    sorted: bool,
}

/// How one column is read as text. PostgreSQL prints timestamptz with the session's offset, so it keeps its zone.
/// MySQL prints TIMESTAMP in the session's zone with no offset, which would make an instant look zoneless: it is
/// read as epoch seconds instead. DATETIME and DATE stay exactly as stored, without a zone.
fn select(engine: &str, c: &ColumnMeta) -> (String, bool) {
    let id = ident(engine, &c.name);
    if engine == "postgres" {
        return (format!("{id}::text"), false);
    }
    let base = c.ty.split(|ch: char| ch == '(' || ch.is_whitespace()).next().unwrap_or("").to_ascii_lowercase();
    match (c.category, base.as_str()) {
        ("binary", _) => (format!("CAST(CONCAT({}, LOWER(HEX({id}))) AS CHAR)", lit(engine, "\\x")), false),
        ("time", "timestamp") => (format!("CAST(UNIX_TIMESTAMP({id}) AS CHAR)"), true),
        _ => (format!("CAST({id} AS CHAR)"), false),
    }
}

/// A key column as cursor text that binds back to the same value (see relations::slot).
fn cursor_text(engine: &str, alias: &str, c: &ColumnMeta) -> String {
    if engine == "postgres" {
        return format!("{alias}::text");
    }
    if c.category == "binary" {
        return format!("CAST(CONCAT({}, LOWER(HEX({alias}))) AS CHAR)", lit(engine, "\\x"));
    }
    format!("CAST({alias} AS CHAR)")
}

fn plan(engine: &str, cat: &Catalog, f: &Fetch) -> Res<Planned> {
    let pg = engine == "postgres";
    let name = format!("{}.{}", f.schema, f.table);
    let t = cat.table(&f.schema, &f.table).ok_or_else(|| DbError::input(format!("{name} is not in the catalog. Refresh the connection.")))?;
    let col = |n: &String| t.columns.iter().find(|c| &c.name == n).ok_or_else(|| DbError::input(format!("{name} has no column {n}.")));
    if f.by.is_empty() || f.by.len() > 16 {
        return Err(DbError::input("A timeline step matches between 1 and 16 columns."));
    }
    if f.columns.is_empty() || f.columns.len() > MAX_COLUMNS {
        return Err(DbError::input(format!("A timeline step reads between 1 and {MAX_COLUMNS} columns.")));
    }
    if f.keys.is_empty() || f.keys.len() > MAX_KEYS {
        return Err(DbError::input(format!("A timeline step matches between 1 and {MAX_KEYS} keys.")));
    }
    if f.limit == 0 || f.limit > MAX_ROWS {
        return Err(DbError::input(format!("A timeline step returns between 1 and {MAX_ROWS} rows.")));
    }
    let by = f.by.iter().map(col).collect::<Res<Vec<&ColumnMeta>>>()?;
    let read = f.columns.iter().map(col).collect::<Res<Vec<&ColumnMeta>>>()?;
    let pk = t.primary_key.iter().map(col).collect::<Res<Vec<&ColumnMeta>>>()?;
    // Without a primary key, every comparable column read orders the rows: equal rows are indistinguishable anyway.
    let order: Vec<&ColumnMeta> = if pk.is_empty() { read.iter().copied().filter(|c| !matches!(c.category, "json" | "array")).collect() } else { pk.clone() };

    let (mut reads, mut epoch) = (vec![], vec![]);
    for (i, c) in read.iter().enumerate() {
        let (expr, e) = select(engine, c);
        reads.push(format!("{expr} AS c{i}"));
        epoch.push(e);
    }
    for (j, c) in order.iter().enumerate() {
        reads.push(format!("{} AS k{j}", ident(engine, &c.name)));
    }
    let mut binds = vec![];
    let mut tuples = vec![];
    for key in &f.keys {
        if key.len() != by.len() {
            return Err(DbError::input(format!("Each key has {} values, not {}.", by.len(), key.len())));
        }
        let mut parts = vec![];
        for (c, v) in by.iter().zip(key) {
            let (placeholder, bind) = slot(pg, binds.len() + 1, c, v)?;
            parts.push(placeholder);
            binds.push(bind);
        }
        tuples.push(if parts.len() == 1 { parts.remove(0) } else { format!("({})", parts.join(", ")) });
    }
    let target = if by.len() == 1 { ident(engine, &by[0].name) } else { format!("({})", by.iter().map(|c| ident(engine, &c.name)).collect::<Vec<_>>().join(", ")) };
    let row = |xs: Vec<String>| if xs.len() == 1 { xs.into_iter().next().unwrap() } else { format!("({})", xs.join(", ")) };

    let mut cond = String::new();
    if let Some(after) = &f.after {
        if pk.is_empty() {
            return Err(DbError::input(format!("{name} has no primary key to continue after.")));
        }
        if after.len() != pk.len() {
            return Err(DbError::input(format!("The cursor has {} values, not {}.", after.len(), pk.len())));
        }
        let mut slots = vec![];
        for (c, v) in pk.iter().zip(after) {
            let (placeholder, bind) = slot(pg, binds.len() + 1, c, v)?;
            slots.push(placeholder);
            binds.push(bind);
        }
        cond = format!(" WHERE {} > {}", row((0..pk.len()).map(|j| format!("w.k{j}")).collect()), row(slots));
    }
    let mut outer: Vec<String> = (0..read.len()).map(|i| format!("c{i}")).collect();
    // Named x…, so ORDER BY below can only mean the raw key (PostgreSQL resolves a bare name to an output column first).
    outer.extend(pk.iter().enumerate().map(|(j, c)| format!("{} AS x{j}", cursor_text(engine, &format!("w.k{j}"), c))));
    outer.push(if pg { "n_::text".into() } else { "CAST(n_ AS CHAR)".into() });
    let order_by = if order.is_empty() { String::new() } else { format!(" ORDER BY {}", (0..order.len()).map(|j| format!("w.k{j}")).collect::<Vec<_>>().join(", ")) };
    let sql = format!(
        "SELECT {} FROM (SELECT m.*, count(*) OVER () AS n_ FROM (SELECT {} FROM {}.{} WHERE {target} IN ({}) LIMIT {}) m) w{cond}{order_by} LIMIT {}",
        outer.join(", "),
        reads.join(", "),
        ident(engine, &t.schema),
        ident(engine, &t.name),
        tuples.join(", "),
        SORT_CAP + 1,
        f.limit + 1
    );
    Ok(Planned { sql, binds, epoch, keys: pk.len(), sorted: !order.is_empty() })
}

/// Days since 1970-01-01 as a civil date (H. Hinnant's algorithm).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// MySQL's UNIX_TIMESTAMP text ("1760261400.123") as UTC text with the same fraction. 0 is the zero TIMESTAMP
/// ('0000-00-00 00:00:00', which is no instant), returned as MySQL writes it.
fn epoch_text(s: &str) -> String {
    let (whole, frac) = s.split_once('.').unwrap_or((s, ""));
    let Ok(secs) = whole.parse::<i64>() else { return s.to_string() };
    if secs == 0 && frac.trim_matches('0').is_empty() {
        return "0000-00-00 00:00:00".into();
    }
    let (y, m, d) = civil(secs.div_euclid(86_400));
    let t = secs.rem_euclid(86_400);
    let frac = if frac.is_empty() { String::new() } else { format!(".{frac}") };
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}{frac}Z", t / 3600, t % 3600 / 60, t % 60)
}

pub async fn fetch(sess: &Session, reg: &Registry, f: &Fetch, rid: &str, timeout_ms: u64) -> Res<Fetched> {
    let cat = sess.catalog().await?;
    let p = plan(sess.engine(), &cat, f)?;
    let timeout_ms = timeout_ms.clamp(500, 60_000);
    let (at, t0) = (history::now_ms(), Instant::now());
    let out = read(sess, reg, rid, &p.sql, &p.binds, timeout_ms).await;
    history::log(sess, "timeline", &p.sql, None, at, t0.elapsed().as_millis() as u64, out.as_ref().map(|r| (Some(r.len() as u64), None)));
    let mut rows = out?;
    let n = f.columns.len();
    // Every row carries the size of the whole matching set; with none, a first page proves it empty.
    let matched: Option<u64> = match rows.first() {
        Some(r) => r[n + p.keys].as_deref().and_then(|v| v.parse().ok()),
        None if f.after.is_none() => Some(0),
        None => None,
    };
    let within = matched.is_none_or(|m| m <= SORT_CAP);
    // Past SORT_CAP the set read was cut short by the inner LIMIT: whatever the page holds, rows are missing.
    let capped = rows.len() > f.limit as usize || !within;
    rows.truncate(f.limit as usize);
    let next = if capped && within && p.keys > 0 { rows.last().map(|r| r[n..n + p.keys].iter().map(|v| v.clone().unwrap_or_default()).collect()) } else { None };
    for row in &mut rows {
        row.truncate(n);
        for (v, &e) in row.iter_mut().zip(&p.epoch) {
            if let (Some(s), true) = (v.as_mut(), e) {
                *s = epoch_text(s);
            }
        }
    }
    Ok(Fetched { rows, capped, total: matched.filter(|&m| m <= SORT_CAP), ordered: within && p.sorted, next, ms: t0.elapsed().as_millis() as u64 })
}

/// One step of an Entity Timeline (see `Fetch`). Logged to the history as "timeline".
#[tauri::command]
pub async fn timeline_fetch(app: State<'_, App>, h: tauri::AppHandle, id: String, fetch: Fetch, request_id: String, timeout_ms: u64) -> Res<Fetched> {
    let s = app.session(&id).await?;
    lost(&h, &id, self::fetch(&s, &app.running, &fetch, &request_id, timeout_ms).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::introspect::TableMeta;

    fn col(name: &str, ty: &str, category: &'static str) -> ColumnMeta {
        ColumnMeta { name: name.into(), ty: ty.into(), category, nullable: true, default: None, comment: None, enum_values: None, elem: None }
    }

    fn cat(schema: &str) -> Catalog {
        let t = TableMeta {
            schema: schema.into(),
            name: "pay\"ments".into(),
            kind: "table",
            comment: None,
            estimate: None,
            size_bytes: None,
            primary_key: vec!["id".into()],
            columns: vec![col("id", "bigint", "int"), col("org", "integer", "int"), col("ref", "text", "text"), col("paid_at", "timestamp(3)", "time"), col("doc", "jsonb", "json"), col("hash", "binary(16)", "binary")],
            foreign_keys: vec![],
            indexes: vec![],
            constraints: vec![],
        };
        Catalog { schemas: vec![schema.into()], tables: vec![t], read_at: 0 }
    }

    fn req(by: &[&str], keys: &[&[&str]], columns: &[&str], limit: u32) -> Fetch {
        Fetch { schema: "s".into(), table: "pay\"ments".into(), by: by.iter().map(|s| s.to_string()).collect(), keys: keys.iter().map(|k| k.iter().map(|s| s.to_string()).collect()).collect(), columns: columns.iter().map(|s| s.to_string()).collect(), limit, after: None }
    }

    #[test]
    fn one_statement_with_bound_values() {
        let secret = "x'); drop table users; --";
        let p = plan("postgres", &cat("s"), &req(&["org", "ref"], &[&["7", secret], &["8", "b"]], &["id", "paid_at"], 200)).unwrap();
        assert_eq!(
            p.sql,
            r#"SELECT c0, c1, w.k0::text AS x0, n_::text FROM (SELECT m.*, count(*) OVER () AS n_ FROM (SELECT "id"::text AS c0, "paid_at"::text AS c1, "id" AS k0 FROM "s"."pay""ments" WHERE ("org", "ref") IN ((CAST($1 AS integer), CAST($2 AS text)), (CAST($3 AS integer), CAST($4 AS text))) LIMIT 10001) m) w ORDER BY w.k0 LIMIT 201"#
        );
        assert!(!p.sql.contains("drop"));
        assert_eq!(p.binds.len(), 4);
        assert_eq!(p.binds[1], Bind::Text(secret.into()));

        // A cursor continues after the last row, its values bound after the keys'.
        let mut after = req(&["org"], &[&["7"]], &["id"], 200);
        after.after = Some(vec!["41".into()]);
        let a = plan("postgres", &cat("s"), &after).unwrap();
        assert!(a.sql.ends_with(r#"LIMIT 10001) m) w WHERE w.k0 > CAST($2 AS bigint) ORDER BY w.k0 LIMIT 201"#), "{}", a.sql);

        let m = plan("mysql", &cat("s"), &req(&["id"], &[&["1"], &["18446744073709551615"]], &["id", "paid_at", "hash"], 5)).unwrap();
        assert_eq!(m.sql, "SELECT c0, c1, c2, CAST(w.k0 AS CHAR) AS x0, CAST(n_ AS CHAR) FROM (SELECT m.*, count(*) OVER () AS n_ FROM (SELECT CAST(`id` AS CHAR) AS c0, CAST(UNIX_TIMESTAMP(`paid_at`) AS CHAR) AS c1, CAST(CONCAT(_utf8mb4 X'5C78', LOWER(HEX(`hash`))) AS CHAR) AS c2, `id` AS k0 FROM `s`.`pay\"ments` WHERE `id` IN (?, ?) LIMIT 10001) m) w ORDER BY w.k0 LIMIT 6");
        assert_eq!(m.binds, [Bind::Int(1), Bind::UInt(u64::MAX)]);
        assert_eq!(m.epoch, [false, true, false]);
    }

    #[test]
    fn composite_keys_and_tables_without_one() {
        let mut c = cat("s");
        c.tables[0].primary_key = vec!["org".into(), "ref".into()];
        let mut f = req(&["id"], &[&["1"]], &["ref"], 10);
        f.after = Some(vec!["7".into(), "b".into()]);
        let p = plan("postgres", &c, &f).unwrap();
        assert!(p.sql.contains(r#"WHERE (w.k0, w.k1) > (CAST($2 AS integer), CAST($3 AS text)) ORDER BY w.k0, w.k1 LIMIT 11"#), "{}", p.sql);
        assert_eq!(p.keys, 2);
        f.after = Some(vec!["7".into()]);
        assert_eq!(plan("postgres", &c, &f).err().map(|e| e.kind), Some("input"));
        // No primary key: ordered by the comparable columns read, never continued by cursor.
        c.tables[0].primary_key = vec![];
        let p = plan("postgres", &c, &req(&["id"], &[&["1"]], &["ref", "doc"], 10)).unwrap();
        assert!(p.sql.contains(r#""ref" AS k0 FROM"#) && p.sql.contains("ORDER BY w.k0 LIMIT"), "{}", p.sql);
        assert_eq!((p.keys, p.sorted), (0, true));
        assert_eq!(plan("postgres", &c, &f).err().map(|e| e.kind), Some("input"));
    }

    #[test]
    fn refuses_what_the_catalog_does_not_have() {
        let c = cat("s");
        let kind = |f: Fetch| plan("postgres", &c, &f).err().map(|e| e.kind);
        assert_eq!(kind(req(&["nope"], &[&["1"]], &["id"], 10)), Some("input"));
        assert_eq!(kind(req(&["id"], &[&["1"]], &["nope"], 10)), Some("input"));
        assert_eq!(kind(req(&["org", "ref"], &[&["1"]], &["id"], 10)), Some("input"));
        assert_eq!(kind(req(&["doc"], &[&["{}"]], &["id"], 10)), Some("input"));
        assert_eq!(kind(req(&["id"], &[], &["id"], 10)), Some("input"));
        assert_eq!(kind(req(&["id"], &[&["1"]], &["id"], 0)), Some("input"));
        assert_eq!(kind(req(&["id"], &[&["1"]], &["id"], MAX_ROWS + 1)), Some("input"));
        let many: Vec<Vec<String>> = (0..=MAX_KEYS).map(|i| vec![i.to_string()]).collect();
        assert_eq!(plan("postgres", &c, &Fetch { keys: many, ..req(&["id"], &[], &["id"], 10) }).err().map(|e| e.kind), Some("input"));
        let mut other = req(&["id"], &[&["1"]], &["id"], 10);
        other.table = "users".into();
        assert_eq!(kind(other), Some("input"));
    }

    #[test]
    fn mysql_timestamps_become_utc() {
        assert_eq!(epoch_text("1760261400"), "2025-10-12 09:30:00Z");
        assert_eq!(epoch_text("1760261400.120000"), "2025-10-12 09:30:00.120000Z");
        assert_eq!(epoch_text("951782400.5"), "2000-02-29 00:00:00.5Z");
        assert_eq!(epoch_text("2147483647"), "2038-01-19 03:14:07Z");
        assert_eq!(epoch_text("0"), "0000-00-00 00:00:00");
        assert_eq!(epoch_text("0.000000"), "0000-00-00 00:00:00");
    }
}

/// Against the dev databases, with the fixtures of dev/seed/timeline.pg.sql and timeline.my.sql applied.
/// Run with `cargo test --manifest-path src-tauri/Cargo.toml timeline:: -- --include-ignored`.
#[cfg(test)]
mod live {
    use super::*;
    use crate::db;
    use crate::settings::ConnConfig;
    use std::sync::Arc;
    use std::time::Duration;

    async fn open(id: &str, engine: &str, user: &str) -> Arc<Session> {
        history::init(std::env::temp_dir().join(format!("loupe-live-{}", std::process::id())));
        let (port, database) = if engine == "postgres" { (55442, "assessments") } else { (53316, "timeline_lab") };
        let cfg = ConnConfig { id: id.into(), name: id.into(), engine: engine.into(), host: "127.0.0.1".into(), port, database: database.into(), user: user.into(), ssl: "require".into(), environment: Some("local".into()), ..Default::default() };
        Arc::new(db::open(&cfg, database, "loupe-dev", 4).await.unwrap())
    }

    fn f(schema: &str, table: &str, by: &[&str], keys: &[&[&str]], columns: &[&str], limit: u32) -> Fetch {
        Fetch { schema: schema.into(), table: table.into(), by: by.iter().map(|s| s.to_string()).collect(), keys: keys.iter().map(|k| k.iter().map(|s| s.to_string()).collect()).collect(), columns: columns.iter().map(|s| s.to_string()).collect(), limit, after: None }
    }

    fn ids(r: &Fetched) -> Vec<u64> {
        r.rows.iter().map(|x| x[0].as_deref().unwrap().parse().unwrap()).collect()
    }

    async fn check(s: Arc<Session>, schema: &str, zoned: &str) {
        let reg = Registry::default();
        // An instant keeps its zone; a zoneless value stays exactly as stored.
        let u = fetch(&s, &reg, &f(schema, "users", &["id"], &[&["10482"]], &["id", "email", "created_at", "last_seen_local", "birth_date"], 10), "a", 5000).await.unwrap();
        assert_eq!(u.rows.len(), 1);
        assert_eq!(u.rows[0][1].as_deref(), Some("ada@example.test"));
        assert_eq!(u.rows[0][2].as_deref(), Some(zoned));
        assert_eq!(u.rows[0][3].as_deref(), Some("2025-10-20 21:15:00"));
        assert_eq!(u.rows[0][4].as_deref(), Some("1990-12-10"));
        // Microseconds survive.
        let p = fetch(&s, &reg, &f(schema, "payments", &["id"], &[&["901"]], &["paid_at"], 1), "p", 5000).await.unwrap();
        assert!(p.rows[0][0].as_deref().unwrap().contains(":31.482117"), "{:?}", p.rows);

        // Composite keys, several tuples in one statement; a key matching nothing adds nothing.
        let a = fetch(&s, &reg, &f(schema, "exam_attempts", &["exam_id", "attempt_no"], &[&["1", "1"], &["1", "2"], &["9", "9"]], &["exam_id", "attempt_no", "user_id"], 10), "b", 5000).await.unwrap();
        assert_eq!(a.rows.len(), 2);
        assert!(a.rows.iter().all(|r| r[2].as_deref() == Some("10482")));
        assert!(!a.capped);

        // High cardinality: the first rows by primary key, the whole set counted, and a cursor to continue.
        let q = f(schema, "attendance", &["user_id"], &[&["10482"]], &["id"], 200);
        let h = fetch(&s, &reg, &q, "c", 5000).await.unwrap();
        let all = fetch(&s, &reg, &f(schema, "attendance", &["user_id"], &[&["10482"]], &["id"], 5000), "c2", 5000).await.unwrap();
        assert_eq!((all.rows.len(), all.capped, all.total, all.ordered), (1200, false, Some(1200), true));
        let mut sorted = ids(&all);
        sorted.sort();
        assert_eq!(ids(&all), sorted, "primary-key order");
        assert_eq!((h.rows.len(), h.capped, h.total, h.ordered), (200, true, Some(1200), true));
        assert_eq!(ids(&h), sorted[..200]);
        assert_eq!(h.next.as_deref(), Some(&[sorted[199].to_string()][..]));
        // The same request again: the same rows. The next page: the following ones, none twice, none skipped.
        assert_eq!(ids(&fetch(&s, &reg, &q, "c3", 5000).await.unwrap()), ids(&h));
        let mut paged = ids(&h);
        let mut cur = h.next.clone();
        while let Some(after) = cur {
            let p = fetch(&s, &reg, &Fetch { after: Some(after), limit: 450, ..f(schema, "attendance", &["user_id"], &[&["10482"]], &["id"], 450) }, "c4", 5000).await.unwrap();
            assert!(p.ordered);
            paged.extend(ids(&p));
            cur = p.next;
        }
        assert_eq!(paged, sorted);

        // A composite primary key, one row per page.
        let first = fetch(&s, &reg, &f(schema, "exam_attempts", &["user_id"], &[&["10482"]], &["exam_id", "attempt_no"], 1), "e1", 5000).await.unwrap();
        assert_eq!((first.rows[0].clone(), first.next.clone()), (vec![Some("1".into()), Some("1".into())], Some(vec!["1".into(), "1".into()])));
        let second = fetch(&s, &reg, &Fetch { after: first.next, ..f(schema, "exam_attempts", &["user_id"], &[&["10482"]], &["exam_id", "attempt_no"], 1) }, "e2", 5000).await.unwrap();
        assert_eq!((second.rows[0].clone(), second.capped, second.next), (vec![Some("1".into()), Some("2".into())], false, None));

        // More rows match than are sorted: an unordered subset, said so, with no cursor.
        let big = fetch(&s, &reg, &f(schema, "audit_events", &["user_id"], &[&["10483"]], &["id"], 200), "u", 10_000).await.unwrap();
        assert_eq!((big.rows.len(), big.capped, big.total, big.ordered, big.next), (200, true, None, false, None));

        // Cancellation stops a running step.
        let (r2, s2) = (reg.clone(), s.clone());
        let h = tokio::spawn(async move {
            let slow = if s2.engine() == "postgres" { "select (select count(*) from pg_sleep(5))::text" } else { "select cast(sleep(5) as char)" };
            read(&s2, &r2, "slow", slow, &[], 30_000).await
        });
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(reg.cancel("slow", "cancelled").await);
        assert_eq!(h.await.unwrap().unwrap_err().kind, "cancelled");
        // And a slow one times out.
        assert_eq!(read(&s, &reg, "t", if s.engine() == "postgres" { "select (select count(*) from pg_sleep(3))::text" } else { "select cast(sleep(3) as char)" }, &[], 600).await.unwrap_err().kind, "timeout");
    }

    #[tokio::test]
    #[ignore]
    async fn postgres_timeline() {
        let s = open("t-tl-pg", "postgres", "loupe").await;
        // timestamptz keeps the offset the session prints it with.
        check(s, "timeline", "2025-10-12 09:30:00+00").await;
        // An account with ordinary grants. Missing privileges: the server's error, never an empty result.
        let s = open("t-tl-pg-limited", "postgres", "loupe_timeline").await;
        let e = fetch(&s, &Registry::default(), &f("timeline", "payment_cards", &["user_id"], &[&["10482"]], &["id"], 10), "d", 5000).await.unwrap_err();
        assert_eq!((e.kind, e.code.as_deref()), ("db", Some("42501")), "{e:?}");
        // A schema it has no USAGE on is not in the catalog at all; a foreign key into it still is.
        let cat = s.catalog().await.unwrap();
        assert!(cat.table("timeline_private", "risk_flags").is_none());
        assert!(cat.table("timeline", "users").unwrap().foreign_keys.iter().any(|f| f.ref_schema == "timeline_private"));
    }

    #[tokio::test]
    #[ignore]
    async fn mysql_timeline() {
        let s = open("t-tl-my", "mysql", "loupe").await;
        // TIMESTAMP arrives as UTC text whatever the session's zone; DATETIME and DATE without one.
        check(s.clone(), "timeline_lab", "2025-10-12 09:30:00Z").await;
        let x = fetch(&s, &Registry::default(), &f("timeline_lab", "exam_submissions", &["ExamId", "AttemptNo"], &[&["1", "1"]], &["Id", "SubmittedAt", "GradedOn"], 5), "x", 5000).await.unwrap();
        assert_eq!(x.rows, [[Some("7001".to_string()), Some("2025-10-18 13:30:00.250".to_string()), Some("2025-10-19".to_string())]]);
        // Tables without a grant are invisible; the foreign key into one is still listed.
        let cat = s.catalog().await.unwrap();
        assert!(cat.table("timeline_lab", "payment_cards").is_none());
        assert!(cat.table("timeline_lab", "users").unwrap().foreign_keys.iter().any(|f| f.ref_table == "regions"));
    }
}
