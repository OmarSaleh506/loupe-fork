// Live catalog: a handful of catalog queries per engine, no per-table loops, nothing hardcoded.
use crate::db::{category_my, category_pg, Session};
use crate::error::Res;
use crate::history;
use futures_util::TryStreamExt;
use serde::Serialize;
use serde_json::Value;
use sqlx::{Executor, MySqlPool, PgPool, Row};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnMeta {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: String,
    pub category: &'static str,
    pub nullable: bool,
    pub default: Option<String>,
    pub comment: Option<String>,
    pub enum_values: Option<Vec<String>>,
    /// For an array column (PostgreSQL), the category of its elements.
    pub elem: Option<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKeyMeta {
    pub name: String,
    pub columns: Vec<String>,
    pub ref_schema: String,
    pub ref_table: String,
    pub ref_columns: Vec<String>,
    pub on_delete: String,
    pub on_update: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexMeta {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    pub primary: bool,
    pub method: String,
    pub predicate: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstraintMeta {
    pub name: String,
    pub kind: &'static str,
    pub definition: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableMeta {
    pub schema: String,
    pub name: String,
    pub kind: &'static str,
    pub comment: Option<String>,
    pub estimate: Option<f64>,
    pub size_bytes: Option<f64>,
    pub primary_key: Vec<String>,
    pub columns: Vec<ColumnMeta>,
    pub foreign_keys: Vec<ForeignKeyMeta>,
    pub indexes: Vec<IndexMeta>,
    pub constraints: Vec<ConstraintMeta>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub schemas: Vec<String>,
    pub tables: Vec<TableMeta>,
    /// When it was read (ms since the epoch).
    #[serde(skip)]
    pub read_at: i64,
}

impl Catalog {
    pub fn table(&self, schema: &str, name: &str) -> Option<&TableMeta> {
        self.tables.iter().find(|t| t.schema == schema && t.name == name)
    }
}

type Strs = Vec<Option<String>>;
fn s(r: &Strs, i: usize) -> String {
    r[i].clone().unwrap_or_default()
}
fn arr(r: &Strs, i: usize) -> Vec<String> {
    r[i].as_deref().and_then(|j| serde_json::from_str::<Vec<String>>(j).ok()).unwrap_or_default()
}

/// Statements of Loupe's own, sent as one message over the simple (text) protocol: one round trip for all of them.
/// Their rows, one set per statement; every selected column is cast to text by the query, so decoding never depends
/// on catalog column types. Reads only, so a connection found closed is replaced and the batch sent again (first_trip!).
async fn batch<DB: sqlx::Database>(sess: &Session, pool: &sqlx::Pool<DB>, text: &str) -> Res<Vec<Vec<Strs>>>
where
    for<'c> &'c mut DB::Connection: sqlx::Executor<'c, Database = DB>,
    for<'r> Option<String>: sqlx::Decode<'r, DB> + sqlx::Type<DB>,
    usize: sqlx::ColumnIndex<DB::Row>,
    <DB::Connection as sqlx::Connection>::Options: crate::db::Endpoint,
{
    let (at, t0) = (history::now_ms(), std::time::Instant::now());
    // A big catalog takes a while to read: it is given minutes, not STALL, before it counts as unanswered.
    let out = crate::db::first_trip!(pool, within std::time::Duration::from_secs(300), c => (&mut *c).fetch_many(text).try_collect::<Vec<_>>()).map(|(c, items)| {
        crate::db::release(pool, c);
        items
    });
    let rows = |items: &Vec<sqlx::Either<DB::QueryResult, DB::Row>>| items.iter().filter(|i| i.is_right()).count() as u64;
    history::log(sess, "introspection", text, None, at, t0.elapsed().as_millis() as u64, out.as_ref().map(|i| (Some(rows(i)), None)));
    let items = out?;
    // A statement's rows come before its completion: each completion starts the next statement's set.
    let mut sets: Vec<Vec<Strs>> = vec![vec![]];
    for item in items {
        match item {
            sqlx::Either::Left(_) => sets.push(vec![]),
            sqlx::Either::Right(r) => sets.last_mut().expect("never empty").push((0..r.len()).map(|i| r.try_get::<Option<String>, _>(i).ok().flatten()).collect()),
        }
    }
    Ok(sets)
}

fn rule(c: &str) -> String {
    match c {
        "a" => "NO ACTION",
        "r" => "RESTRICT",
        "c" => "CASCADE",
        "n" => "SET NULL",
        "d" => "SET DEFAULT",
        _ => "",
    }
    .into()
}

/// The catalog in four queries, sent together in one round trip and read in one REPEATABLE READ transaction, so they
/// all see the same snapshot. On a remote server, running them side by side would first open a connection for each:
/// several round trips more than the one this takes.
pub async fn postgres(sess: &Session, pool: &PgPool) -> Res<Catalog> {
    // No sizes here: pg_total_relation_size stats every relation's files, most of the catalog's time on a database with
    // thousands of tables. A table's size is read when it is shown (pg_table_size below). Comments come from a join on
    // pg_description, not col_description() per column, which is a lookup per row.
    let queries = [
        r#"
        select c.oid::text, n.nspname::text, c.relname::text, c.relkind::text, obj_description(c.oid, 'pg_class'),
               case when c.reltuples >= 0 then c.reltuples::bigint::text end
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r','v','m','f','p') and not c.relispartition
          and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%' and n.nspname not like 'pg_temp%'
          and has_schema_privilege(n.oid, 'USAGE')
        order by 2, 3"#,
        r#"
        select a.attrelid::text, a.attname::text, format_type(a.atttypid, a.atttypmod), (not a.attnotnull)::text,
               pg_get_expr(d.adbin, d.adrelid), ds.description,
               coalesce(bt.typname, t.typname)::text, coalesce(bt.typcategory, t.typcategory)::text, coalesce(bt.typtype, t.typtype)::text,
               case when coalesce(ebt.typtype, et.typtype, bt.typtype, t.typtype) = 'e' then (select json_agg(enumlabel order by enumsortorder)::text from pg_enum where enumtypid = coalesce(ebt.oid, et.oid, bt.oid, t.oid)) end,
               a.attnum::text,
               coalesce(ebt.typname, et.typname)::text, coalesce(ebt.typcategory, et.typcategory)::text, coalesce(ebt.typtype, et.typtype)::text
        from pg_attribute a
        join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
        join pg_type t on t.oid = a.atttypid
        left join pg_type bt on t.typtype = 'd' and bt.oid = t.typbasetype
        left join pg_type et on coalesce(bt.typcategory, t.typcategory) = 'A' and et.oid = coalesce(bt.typelem, t.typelem)
        left join pg_type ebt on et.typtype = 'd' and ebt.oid = et.typbasetype
        left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
        left join pg_description ds on ds.objoid = a.attrelid and ds.classoid = 'pg_catalog.pg_class'::regclass and ds.objsubid = a.attnum
        where a.attnum > 0 and not a.attisdropped and c.relkind in ('r','v','m','f','p') and not c.relispartition
          and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%' and n.nspname not like 'pg_temp%'
        order by a.attrelid, a.attnum"#,
        r#"
        select con.conrelid::text, con.conname::text, con.contype::text, pg_get_constraintdef(con.oid, true),
               (select json_agg(a.attname order by k.o)::text from unnest(con.conkey) with ordinality k(n, o) join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n),
               fn.nspname::text, fc.relname::text,
               (select json_agg(a.attname order by k.o)::text from unnest(con.confkey) with ordinality k(n, o) join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n),
               con.confdeltype::text, con.confupdtype::text
        from pg_constraint con
        join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
        left join pg_class fc on fc.oid = con.confrelid left join pg_namespace fn on fn.oid = fc.relnamespace
        where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
        order by con.conrelid, con.contype, con.conname"#,
        r#"
        select i.indrelid::text, ic.relname::text, i.indisunique::text, i.indisprimary::text, am.amname::text, pg_get_expr(i.indpred, i.indrelid, true),
               (select json_agg(pg_get_indexdef(i.indexrelid, k, true) order by k)::text from generate_series(1, i.indnkeyatts) k)
        from pg_index i
        join pg_class ic on ic.oid = i.indexrelid join pg_am am on am.oid = ic.relam
        join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
        order by i.indrelid, ic.relname"#,
    ];
    // Results: BEGIN, the four queries, COMMIT.
    let mut sets = batch(sess, pool, &format!("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;{};COMMIT", queries.join(";"))).await?.into_iter().skip(1);
    let mut next = || sets.next().unwrap_or_default();
    let (rels, cols, cons, idx) = (next(), next(), next(), next());

    let mut by_oid: HashMap<String, TableMeta> = HashMap::new();
    let mut order = vec![];
    for r in &rels {
        let kind = match s(r, 3).as_str() {
            "r" => "table",
            "v" => "view",
            "m" => "materialized view",
            "f" => "foreign table",
            _ => "partitioned table",
        };
        order.push(s(r, 0));
        by_oid.insert(
            s(r, 0),
            TableMeta {
                schema: s(r, 1),
                name: s(r, 2),
                kind,
                comment: r[4].clone(),
                estimate: r[5].as_deref().and_then(|v| v.parse().ok()),
                size_bytes: None,
                primary_key: vec![],
                columns: vec![],
                foreign_keys: vec![],
                indexes: vec![],
                constraints: vec![],
            },
        );
    }
    for r in &cols {
        if let Some(t) = by_oid.get_mut(&s(r, 0)) {
            let enum_values = r[9].as_deref().and_then(|j| serde_json::from_str(j).ok());
            t.columns.push(ColumnMeta {
                name: s(r, 1),
                ty: s(r, 2),
                category: category_pg(&s(r, 6), &s(r, 7), &s(r, 8)),
                nullable: s(r, 3) == "true",
                default: r[4].clone(),
                comment: r[5].clone(),
                enum_values,
                elem: r[11].as_ref().map(|n| category_pg(n, &s(r, 12), &s(r, 13))),
            });
        }
    }
    for r in &cons {
        let Some(t) = by_oid.get_mut(&s(r, 0)) else { continue };
        let kind = match s(r, 2).as_str() {
            "p" => "primary key",
            "f" => "foreign key",
            "u" => "unique",
            "x" => "exclusion",
            _ => "check",
        };
        if kind == "primary key" {
            t.primary_key = arr(r, 4);
        }
        if kind == "foreign key" {
            t.foreign_keys.push(ForeignKeyMeta {
                name: s(r, 1),
                columns: arr(r, 4),
                ref_schema: s(r, 5),
                ref_table: s(r, 6),
                ref_columns: arr(r, 7),
                on_delete: rule(&s(r, 8)),
                on_update: rule(&s(r, 9)),
            });
        }
        t.constraints.push(ConstraintMeta { name: s(r, 1), kind, definition: s(r, 3) });
    }
    for r in &idx {
        if let Some(t) = by_oid.get_mut(&s(r, 0)) {
            t.indexes.push(IndexMeta { name: s(r, 1), columns: arr(r, 6), unique: s(r, 2) == "true", primary: s(r, 3) == "true", method: s(r, 4), predicate: r[5].clone() });
        }
    }
    let tables: Vec<TableMeta> = order.into_iter().filter_map(|o| by_oid.remove(&o)).collect();
    let mut schemas: Vec<String> = tables.iter().map(|t| t.schema.clone()).collect();
    schemas.dedup();
    Ok(Catalog { schemas, tables, read_at: 0 })
}

/// One relation's size on disk (table, indexes and TOAST), for the table being shown. None for a view, or a name not found.
/// A read alone, so a pooled connection found closed is replaced (first_trip!).
pub async fn pg_table_size(sess: &Session, pool: &PgPool, schema: &str, table: &str) -> Res<Option<f64>> {
    let sql = "select pg_total_relation_size(c.oid)::text from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relname = $2 and c.relkind in ('r','m','p')";
    let (at, t0) = (history::now_ms(), std::time::Instant::now());
    let out = crate::db::first_trip!(pool, c => sqlx::query(sql).bind(schema).bind(table).fetch_optional(&mut *c)).map(|(c, row)| {
        crate::db::release(pool, c);
        row
    });
    history::log(sess, "introspection", sql, Some(vec![Value::from(schema), Value::from(table)]), at, t0.elapsed().as_millis() as u64, out.as_ref().map(|r| (Some(r.is_some() as u64), None)));
    Ok(out?.and_then(|r| r.try_get::<Option<String>, _>(0).ok().flatten()).and_then(|v| v.parse().ok()))
}

/// enum('a','b''c') → [a, b'c]
fn enum_values(column_type: &str) -> Option<Vec<String>> {
    let inner = column_type.strip_prefix("enum(")?.strip_suffix(')')?;
    let mut out = vec![];
    let mut cur = String::new();
    let mut chars = inner.chars().peekable();
    let mut quoted = false;
    while let Some(c) = chars.next() {
        match (c, quoted) {
            ('\'', false) => quoted = true,
            ('\'', true) if chars.peek() == Some(&'\'') => {
                cur.push('\'');
                chars.next();
            }
            ('\'', true) => {
                quoted = false;
                out.push(std::mem::take(&mut cur));
            }
            (c, true) => cur.push(c),
            _ => {}
        }
    }
    Some(out)
}

/// Five information_schema queries, sent together in one round trip (see postgres). The schema is an escaped literal:
/// a batch takes no bound values.
pub async fn mysql(sess: &Session, pool: &MySqlPool, schema: &str) -> Res<Catalog> {
    let queries = [
        "select cast(TABLE_NAME as char), cast(TABLE_TYPE as char), cast(TABLE_COMMENT as char), cast(TABLE_ROWS as char), cast(DATA_LENGTH + INDEX_LENGTH as char) from information_schema.TABLES where TABLE_SCHEMA = ? order by TABLE_NAME",
        "select cast(TABLE_NAME as char), cast(COLUMN_NAME as char), cast(COLUMN_TYPE as char), cast(DATA_TYPE as char), cast(IS_NULLABLE as char), cast(COLUMN_DEFAULT as char), cast(COLUMN_COMMENT as char), cast(EXTRA as char) from information_schema.COLUMNS where TABLE_SCHEMA = ? order by TABLE_NAME, ORDINAL_POSITION",
        // Foreign keys only, driven by REFERENTIAL_CONSTRAINTS: KEY_COLUMN_USAGE scanned for a whole schema reads every
        // index's columns too (most of the catalog's time with thousands of tables). Primary keys come from STATISTICS.
        "select cast(k.TABLE_NAME as char), cast(k.CONSTRAINT_NAME as char), cast(k.COLUMN_NAME as char), cast(k.REFERENCED_TABLE_SCHEMA as char), cast(k.REFERENCED_TABLE_NAME as char), cast(k.REFERENCED_COLUMN_NAME as char), cast(r.DELETE_RULE as char), cast(r.UPDATE_RULE as char) from information_schema.REFERENTIAL_CONSTRAINTS r join information_schema.KEY_COLUMN_USAGE k on k.CONSTRAINT_SCHEMA = r.CONSTRAINT_SCHEMA and k.CONSTRAINT_NAME = r.CONSTRAINT_NAME and k.TABLE_NAME = r.TABLE_NAME where r.CONSTRAINT_SCHEMA = ? order by k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION",
        "select cast(TABLE_NAME as char), cast(INDEX_NAME as char), cast(NON_UNIQUE as char), cast(COLUMN_NAME as char), cast(EXPRESSION as char), cast(INDEX_TYPE as char), cast(SUB_PART as char) from information_schema.STATISTICS where TABLE_SCHEMA = ? order by TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX",
        "select cast(t.TABLE_NAME as char), cast(c.CONSTRAINT_NAME as char), cast(c.CHECK_CLAUSE as char) from information_schema.CHECK_CONSTRAINTS c join information_schema.TABLE_CONSTRAINTS t on t.CONSTRAINT_SCHEMA = c.CONSTRAINT_SCHEMA and t.CONSTRAINT_NAME = c.CONSTRAINT_NAME where c.CONSTRAINT_SCHEMA = ? order by 1, 2",
    ];
    let text = queries.join(";").replace('?', &crate::db::lit("mysql", schema));
    let mut sets = batch(sess, pool, &text).await?.into_iter();
    let mut next = || sets.next().unwrap_or_default();
    let (rels, cols, keys, stats, checks) = (next(), next(), next(), next(), next());

    let mut tables: Vec<TableMeta> = rels
        .iter()
        .map(|r| {
            let view = s(r, 1) == "VIEW";
            TableMeta {
                schema: schema.to_string(),
                name: s(r, 0),
                kind: if view { "view" } else { "table" },
                comment: r[2].clone().filter(|c| !c.is_empty() && !(view && c == "VIEW")),
                estimate: if view { None } else { r[3].as_deref().and_then(|v| v.parse().ok()) },
                size_bytes: if view { None } else { r[4].as_deref().and_then(|v| v.parse().ok()) },
                primary_key: vec![],
                columns: vec![],
                foreign_keys: vec![],
                indexes: vec![],
                constraints: vec![],
            }
        })
        .collect();
    let pos: HashMap<String, usize> = tables.iter().enumerate().map(|(i, t)| (t.name.clone(), i)).collect();
    for r in &cols {
        let Some(&i) = pos.get(&s(r, 0)) else { continue };
        let column_type = s(r, 2);
        let extra = s(r, 7);
        let default = r[5].clone().or_else(|| (extra.contains("auto_increment")).then(|| "AUTO_INCREMENT".into()));
        tables[i].columns.push(ColumnMeta {
            name: s(r, 1),
            category: category_my(&s(r, 3), &column_type),
            enum_values: enum_values(&column_type),
            ty: if extra.contains("GENERATED") { format!("{column_type} generated") } else { column_type },
            nullable: s(r, 4) == "YES",
            default,
            comment: r[6].clone().filter(|c| !c.is_empty()),
            elem: None,
        });
    }
    // Foreign-key columns arrive one row per column; fold them by constraint, keeping order.
    for r in &keys {
        let Some(&i) = pos.get(&s(r, 0)) else { continue };
        let t = &mut tables[i];
        let name = s(r, 1);
        match t.foreign_keys.iter_mut().find(|f| f.name == name) {
            Some(f) => {
                f.columns.push(s(r, 2));
                f.ref_columns.push(s(r, 5));
            }
            None => t.foreign_keys.push(ForeignKeyMeta { name, columns: vec![s(r, 2)], ref_schema: s(r, 3), ref_table: s(r, 4), ref_columns: vec![s(r, 5)], on_delete: s(r, 6), on_update: s(r, 7) }),
        }
    }
    // The primary key is the PRIMARY index's columns, in index order (as KEY_COLUMN_USAGE lists them).
    for r in &stats {
        if s(r, 1) == "PRIMARY" {
            if let (Some(&i), Some(c)) = (pos.get(&s(r, 0)), &r[3]) {
                tables[i].primary_key.push(c.clone());
            }
        }
    }
    for r in &stats {
        let Some(&i) = pos.get(&s(r, 0)) else { continue };
        let t = &mut tables[i];
        let name = s(r, 1);
        let col = match (&r[3], &r[4]) {
            (Some(c), _) => match &r[6] {
                Some(n) => format!("{c}({n})"),
                None => c.clone(),
            },
            (None, Some(e)) => format!("({e})"),
            _ => String::new(),
        };
        match t.indexes.iter_mut().find(|x| x.name == name) {
            Some(x) => x.columns.push(col),
            None => t.indexes.push(IndexMeta { primary: name == "PRIMARY", unique: s(r, 2) == "0", method: s(r, 5), predicate: None, columns: vec![col], name }),
        }
    }
    for t in &mut tables {
        if !t.primary_key.is_empty() {
            t.constraints.push(ConstraintMeta { name: "PRIMARY".into(), kind: "primary key", definition: format!("PRIMARY KEY ({})", t.primary_key.join(", ")) });
        }
        for x in t.indexes.iter().filter(|x| x.unique && !x.primary) {
            t.constraints.push(ConstraintMeta { name: x.name.clone(), kind: "unique", definition: format!("UNIQUE ({})", x.columns.join(", ")) });
        }
        for f in &t.foreign_keys {
            t.constraints.push(ConstraintMeta {
                name: f.name.clone(),
                kind: "foreign key",
                definition: format!("FOREIGN KEY ({}) REFERENCES {}.{} ({}) ON DELETE {} ON UPDATE {}", f.columns.join(", "), f.ref_schema, f.ref_table, f.ref_columns.join(", "), f.on_delete, f.on_update),
            });
        }
    }
    for r in &checks {
        let Some(&i) = pos.get(&s(r, 0)) else { continue };
        tables[i].constraints.push(ConstraintMeta { name: s(r, 1), kind: "check", definition: format!("CHECK {}", s(r, 2)) });
    }
    Ok(Catalog { schemas: vec![schema.to_string()], tables, read_at: 0 })
}
