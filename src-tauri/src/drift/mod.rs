// Schema Drift Explorer: read-only metadata snapshots of two connections (collect.rs), a normalized model (here), and
// a structural diff (diff.rs). Explanations, findings and migration SQL previews are built in the UI (src/drift/);
// nothing in this module, or anywhere else, executes migration SQL.
pub mod collect;
pub mod diff;

use crate::db::{self, Registry, Session};
use crate::error::Res;
use serde::Serialize;
use serde_json::Value;

/// One connection's metadata for the requested schemas, as its catalogs described it between `started_ms` and
/// `finished_ms` (not an atomic snapshot: objects may change while the queries run).
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub engine: &'static str,
    /// "PostgreSQL 16.14", "MySQL 8.4.11".
    pub server_version: String,
    /// (major, minor, patch). PostgreSQL 16.14 → (16, 14, 0); MySQL 8.0.28 → (8, 0, 28).
    pub version: (u32, u32, u32),
    pub database: String,
    pub started_ms: i64,
    pub finished_ms: i64,
    pub schemas: Vec<SchemaSnap>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SchemaSnap {
    pub name: String,
    /// The schema exists on this server.
    pub exists: bool,
    /// Every object in the schema was visible to this user. False when the catalogs only show what the user has
    /// privileges on (MySQL information_schema without schema-wide or global privileges): an object missing here may
    /// exist. `reason` says why.
    pub complete: bool,
    pub reason: Option<String>,
    /// Schema-level properties, in display order: PostgreSQL owner-independent settings are not included;
    /// MySQL "Default charset", "Default collation"; PostgreSQL "Encoding", "Collation", "Ctype" (of the database).
    pub props: Vec<Prop>,
    pub tables: Vec<TableSnap>,
    pub views: Vec<ViewSnap>,
    /// PostgreSQL enum types (MySQL enums are column types).
    pub enums: Vec<EnumSnap>,
    /// PostgreSQL sequences, including those owned by identity and serial columns.
    pub sequences: Vec<SeqSnap>,
}

/// A labelled value. `info`: shown, never counted as a difference (e.g. a MySQL view's DEFINER).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Prop {
    pub key: String,
    pub value: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub info: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TableSnap {
    pub name: String,
    /// "table" | "partitioned table" | "foreign table".
    pub kind: &'static str,
    /// Engine-specific table properties in display order. PostgreSQL: "Persistence" (unlogged), "Partition key",
    /// "Partition of" (parent + bound), "Row-level security", "Access method" (when not heap). MySQL: "Engine",
    /// "Collation", "Row format", "Create options". Never counters (AUTO_INCREMENT, row estimates, sizes).
    pub props: Vec<Prop>,
    pub columns: Vec<ColumnSnap>,
    pub indexes: Vec<IndexSnap>,
    pub constraints: Vec<ConstraintSnap>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSnap {
    pub name: String,
    /// 1-based position among the table's live columns.
    pub position: u32,
    /// As the catalog renders it: PostgreSQL format_type ("character varying(255)", "numeric(12,2)", "public.mood");
    /// MySQL COLUMN_TYPE ("varchar(255)", "int unsigned", "enum('a','b')").
    pub data_type: String,
    pub nullable: bool,
    /// The default expression as the catalog renders it. MySQL literals are quoted ('abc'), expression defaults
    /// (DEFAULT_GENERATED) are not. None: no default (MySQL DEFAULT NULL counts as none).
    pub default: Option<String>,
    /// PostgreSQL identity: "ALWAYS" | "BY DEFAULT".
    pub identity: Option<String>,
    pub generated: Option<Generated>,
    /// PostgreSQL: only when set explicitly on the column (differs from the type's default). MySQL: always for
    /// character columns.
    pub collation: Option<String>,
    /// MySQL character set for character columns.
    pub charset: Option<String>,
    /// MySQL EXTRA attributes other than generation and default-generation: "auto_increment",
    /// "on update CURRENT_TIMESTAMP", "INVISIBLE". Sorted.
    pub extra: Vec<String>,
    /// PostgreSQL: the enum type's qualified name when the column's type is an enum (or an array of one).
    pub enum_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Generated {
    pub expr: String,
    /// STORED (true) or VIRTUAL (false).
    pub stored: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IndexSnap {
    pub name: String,
    pub unique: bool,
    /// Lower case: btree, hash, gin, gist, spgist, brin; MySQL btree, hash, fulltext, spatial.
    pub method: String,
    pub keys: Vec<IndexKey>,
    /// PostgreSQL INCLUDE columns.
    pub include: Vec<String>,
    /// Partial index WHERE (PostgreSQL), as pg_get_expr renders it.
    pub predicate: Option<String>,
    /// PostgreSQL 15+ NULLS NOT DISTINCT.
    pub nulls_not_distinct: bool,
    /// MySQL 8 invisible indexes are false.
    pub visible: bool,
    /// The full definition for display: pg_get_indexdef, or a CREATE INDEX statement Loupe assembled for MySQL.
    pub definition: String,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IndexKey {
    /// A column name, or an expression as the catalog renders it.
    pub expr: String,
    /// `expr` is a plain column.
    pub column: bool,
    pub desc: bool,
    /// PostgreSQL: Some only when not the default for the direction (NULLS FIRST on ASC, NULLS LAST on DESC).
    pub nulls_first: Option<bool>,
    /// MySQL prefix length (SUB_PART).
    pub prefix: Option<u32>,
    /// PostgreSQL operator class when not the type's default.
    pub opclass: Option<String>,
    /// PostgreSQL collation when not the column's.
    pub collation: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConstraintSnap {
    pub name: String,
    /// "primary key" | "unique" | "foreign key" | "check" | "exclusion". MySQL UNIQUE keys are reported as unique
    /// indexes, not here; PostgreSQL unique constraints are here and their backing index is not in `indexes`.
    pub kind: &'static str,
    pub columns: Vec<String>,
    /// pg_get_constraintdef, or assembled for MySQL. For display and migration.
    pub definition: String,
    pub references: Option<FkRef>,
    /// CHECK expression (without the CHECK keyword).
    pub check: Option<String>,
    /// PostgreSQL convalidated (false: NOT VALID).
    pub validated: bool,
    /// MySQL 8.0.16+ ENFORCED (CHECK); always true elsewhere.
    pub enforced: bool,
    /// PostgreSQL: "DEFERRABLE INITIALLY DEFERRED" | "DEFERRABLE INITIALLY IMMEDIATE"; None when not deferrable.
    pub deferrable: Option<String>,
    /// PostgreSQL 15+ unique NULLS NOT DISTINCT.
    pub nulls_not_distinct: bool,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FkRef {
    pub schema: String,
    pub table: String,
    pub columns: Vec<String>,
    /// "NO ACTION" | "RESTRICT" | "CASCADE" | "SET NULL" | "SET DEFAULT".
    pub on_update: String,
    pub on_delete: String,
    /// "SIMPLE" | "FULL" | "PARTIAL" (PostgreSQL); "NONE" for MySQL.
    pub match_type: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ViewSnap {
    pub name: String,
    pub materialized: bool,
    /// The SELECT as the catalog renders it. None when this user may not see it (MySQL without SHOW VIEW).
    pub definition: Option<String>,
    pub columns: Vec<String>,
    /// MySQL "Check option", "Security", "Definer" (info); PostgreSQL view options (security_barrier,
    /// security_invoker, check_option).
    pub props: Vec<Prop>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EnumSnap {
    pub name: String,
    pub values: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SeqSnap {
    pub name: String,
    pub data_type: String,
    pub start: String,
    pub increment: String,
    pub min: String,
    pub max: String,
    pub cache: String,
    pub cycle: bool,
    /// "table.column" when owned by a column (serial or identity).
    pub owned_by: Option<String>,
    /// Owned by an identity column (its parameters are compared with the column).
    pub identity: bool,
}

/* The comparison ------------------------------------------------------------------------------------------------- */

/// Direction is always source → target: "added" exists only in the source (the target would need it), "removed"
/// exists only in the target (making the target match would remove it).
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Added,
    Removed,
    Modified,
    Same,
    /// Loupe cannot tell: an object hidden by privileges, a definition it may not read, or definitions that differ in
    /// text but may be equivalent.
    Uncertain,
}

/// How one property compares. `info`: differs but is not counted (index name when the structure matches, a
/// definer, column position). `uncertain`: may or may not be a real difference.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Change {
    Same,
    Changed,
    Info,
    Uncertain,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub prop: String,
    pub source: Option<String>,
    pub target: Option<String>,
    pub change: Change,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// Stable path: "s:public", "t:public.users", "c:public.users.email", "i:public.users.<name>",
    /// "k:public.users.<name>", "v:public.active_users", "e:public.mood", "q:public.users_id_seq".
    pub id: String,
    /// The table item for columns, indexes and constraints; the schema item otherwise.
    pub parent: Option<String>,
    /// "schema" | "table" | "column" | "index" | "constraint" | "view" | "enum" | "sequence".
    pub kind: &'static str,
    /// The source schema name of the pair.
    pub schema: String,
    pub table: Option<String>,
    /// The object's name in the source when present, else in the target.
    pub name: String,
    /// The target's name when it differs (an index matched by structure under another name).
    pub target_name: Option<String>,
    pub status: Status,
    pub rows: Vec<Row>,
    /// Plain sentences on what Loupe normalized or could not establish.
    pub notes: Vec<String>,
    /// The objects themselves (TableSnap, ColumnSnap, ... as JSON), for explanations and migration previews.
    pub source: Option<serde_json::Value>,
    pub target: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SideInfo {
    pub conn_id: String,
    pub conn_name: String,
    pub environment: Option<String>,
    pub engine: &'static str,
    pub server_version: String,
    pub version: (u32, u32, u32),
    pub database: String,
    pub started_ms: i64,
    pub finished_ms: i64,
    /// Per requested schema: exists, complete, reason.
    pub schemas: Vec<SchemaInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaInfo {
    pub name: String,
    pub exists: bool,
    pub complete: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub source: SideInfo,
    pub target: SideInfo,
    /// (source schema, target schema).
    pub pairs: Vec<(String, String)>,
    pub items: Vec<Item>,
    /// Every requested schema was fully visible on both sides.
    pub complete: bool,
}

/// Progress of one side's collection.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub done: u32,
    pub total: u32,
    pub label: &'static str,
}

impl SchemaSnap {
    pub fn info(&self) -> SchemaInfo {
        SchemaInfo { name: self.name.clone(), exists: self.exists, complete: self.complete, reason: self.reason.clone() }
    }
}

/// Schema names on a server, system schemas excluded. PostgreSQL lists every schema (catalogs show them regardless of
/// privileges); MySQL lists those this user can see.
pub async fn schemas(sess: &Session, reg: &Registry, rid: &str) -> Res<Vec<String>> {
    let sql = if sess.engine() == "postgres" {
        "select nspname::text from pg_namespace where nspname not in ('pg_catalog','information_schema') and nspname not like 'pg\\_toast%' and nspname not like 'pg\\_temp%' order by 1"
    } else {
        "select cast(SCHEMA_NAME as char) from information_schema.SCHEMATA where SCHEMA_NAME not in ('information_schema','performance_schema','mysql','sys') order by 1"
    };
    let e = db::execute(sess, reg, sql, rid, 30_000, 100_000, "introspection").await?;
    Ok(e.rows.into_iter().filter_map(|r| r.into_iter().next()).filter_map(|v| if let Value::String(s) = v { Some(s) } else { None }).collect())
}

fn side(sess: &Session, s: &Snapshot) -> SideInfo {
    SideInfo {
        conn_id: sess.meta.id.clone(),
        conn_name: sess.meta.name.clone(),
        environment: sess.meta.environment.clone(),
        engine: s.engine,
        server_version: s.server_version.clone(),
        version: s.version,
        database: s.database.clone(),
        started_ms: s.started_ms,
        finished_ms: s.finished_ms,
        schemas: s.schemas.iter().map(SchemaSnap::info).collect(),
    }
}

/// The two snapshots and their diff, as the UI shows them.
pub fn assemble(src: &Session, a: Snapshot, dst: &Session, b: Snapshot, pairs: Vec<(String, String)>) -> Comparison {
    let items = diff::compare(&a, &b, &pairs);
    let complete = a.schemas.iter().chain(&b.schemas).all(|s| s.complete);
    Comparison { source: side(src, &a), target: side(dst, &b), pairs, items, complete }
}
