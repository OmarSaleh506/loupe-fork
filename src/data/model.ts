import type { Catalog, ColumnMeta, DbError, ResultColumn, TableMeta, Value } from "./api";
import { parseJson } from "../lib/json";

export type Engine = "postgres" | "mysql";

/** Semantic kind drives rendering everywhere: grid, inspector, JSON lab, schema map. */
export type Kind = "uuid" | "int" | "num" | "money" | "text" | "bool" | "time" | "date" | "json" | "enum" | "array" | "inet";

export interface Column {
  name: string;
  type: string; // engine spelling, shown verbatim
  kind: Kind;
  nullable?: boolean;
  pk?: boolean;
  fk?: { table: string; column: string }; // single-column foreign keys only; composite ones live in constraints
  values?: string[]; // enum members (of the elements, for an array of an enum)
  elem?: Kind; // PostgreSQL arrays: the elements' kind
  default?: string;
  comment?: string;
}

export interface Index {
  name: string;
  columns: string[];
  unique?: boolean;
  primary?: boolean;
  method: string;
  where?: string;
}

export interface Constraint {
  name: string;
  type: string;
  def: string;
}

/** A foreign key constraint, composite ones included: columns[i] points at refColumns[i] of table `table`. */
export interface ForeignKey {
  name: string;
  columns: string[];
  table: string; // referenced table id, schema.name
  refColumns: string[];
}

/** A loaded row. KEY identifies it within its table (primary key) or within a result (position). */
export type Row = Record<string, unknown>;
export const KEY = "__key";

export interface Table {
  id: string; // schema.name
  schema: string;
  name: string;
  kind: TableMeta["kind"];
  comment?: string;
  title?: string; // a text column people would call the record by, when one exists
  subtitle?: string;
  estimate: number | null; // planner estimate, never a count
  sizeBytes: number | null;
  pk: string[]; // primary key columns, empty when none
  columns: Column[];
  indexes: Index[];
  constraints: Constraint[];
  foreignKeys: ForeignKey[]; // every foreign key constraint of the table; Column.fk keeps the single-column ones
}

export interface Database {
  name: string;
  engine: Engine;
  schemas: string[];
  tables: Table[];
  /** The catalog is still being read (a session shows its workspace as soon as it opens): `tables` is empty, or the previous catalog's. */
  loading?: boolean;
  /** The catalog could not be read; the session itself is open. */
  failed?: DbError;
}

const kindOfCategory = (c: ColumnMeta["category"]): Kind => (c === "binary" || c === "other" ? "text" : c);

// The record's name, when the table has a column that is obviously one. Never invented: absent → the key is shown.
const TITLE_NAMES = ["name", "title", "full_name", "display_name", "label", "username", "subject", "headline", "number", "code", "slug", "sku", "email"];
const SUBTITLE_NAMES = ["email", "slug", "code", "number", "sku", "username", "status"];

export function fromCatalog(name: string, engine: Engine, cat: Catalog): Database {
  const tables = cat.tables.map((m): Table => {
    const id = `${m.schema}.${m.name}`;
    const single = new Map(m.foreignKeys.filter((f) => f.columns.length === 1).map((f) => [f.columns[0], f]));
    const columns = m.columns.map((c): Column => {
      const f = single.get(c.name);
      return {
        name: c.name,
        type: c.type,
        kind: kindOfCategory(c.category),
        nullable: c.nullable,
        pk: m.primaryKey.includes(c.name),
        fk: f ? { table: `${f.refSchema}.${f.refTable}`, column: f.refColumns[0] } : undefined,
        values: c.enumValues ?? undefined,
        elem: c.elem ? kindOfCategory(c.elem) : undefined,
        default: c.default ?? undefined,
        comment: c.comment ?? undefined,
      };
    });
    const textual = (n: string) => columns.find((c) => c.name.toLowerCase() === n && (c.kind === "text" || c.kind === "enum") && !c.fk);
    const title = TITLE_NAMES.map(textual).find(Boolean)?.name;
    const subtitle = SUBTITLE_NAMES.map(textual).find((c) => c && c.name !== title)?.name;
    return {
      id,
      schema: m.schema,
      name: m.name,
      kind: m.kind,
      comment: m.comment ?? undefined,
      title,
      subtitle,
      estimate: m.estimate,
      sizeBytes: m.sizeBytes,
      pk: m.primaryKey,
      columns,
      indexes: m.indexes.map((i) => ({ name: i.name, columns: i.columns, unique: i.unique, primary: i.primary, method: i.method, where: i.predicate ?? undefined })),
      constraints: m.constraints.map((c) => ({ name: c.name, type: c.kind, def: c.definition })),
      foreignKeys: m.foreignKeys.map((f) => ({ name: f.name, columns: f.columns, table: `${f.refSchema}.${f.refTable}`, refColumns: f.refColumns })),
    };
  });
  return { name, engine, schemas: cat.schemas, tables };
}

/** Result sets may repeat a column name (a.id, b.id); later ones get a numbered suffix so no value is lost. A suffix
 *  never takes a name another column of the result already has (a column really called "id (2)"). */
export function uniqueNames(cols: { name: string }[]): string[] {
  const used = new Set(cols.map((c) => c.name));
  const seen = new Set<string>();
  return cols.map((c) => {
    if (!seen.has(c.name)) return (seen.add(c.name), c.name);
    let n = 2;
    while (used.has(`${c.name} (${n})`)) n++;
    const name = `${c.name} (${n})`;
    used.add(name);
    return name;
  });
}

/** Rows from the wire (arrays) to objects, keyed by primary key when the table has one. JSON columns arrive as
 * the server's text and are parsed without losing a digit (see parseJson), each on first read: a 50,000-row result
 * shows its first rows without parsing 50,000 documents first. A cell read (or set) once is a plain value from then on. */
export function toRows(cols: { name: string; category?: string }[], rows: Value[][], t: Table | null, offset = 0): Row[] {
  const names = uniqueNames(cols);
  const json = cols.map((c) => c.category === "json");
  const keyed = !!t?.pk.length;
  const out: Row[] = new Array(rows.length);
  // Plain loops: this runs over every cell of a result before its first rows show.
  for (let i = 0; i < rows.length; i++) {
    const vals = rows[i];
    const r: Row = {};
    for (let k = 0; k < names.length; k++) {
      const v = vals[k];
      if (json[k] && typeof v === "string") lazyJson(r, names[k], v);
      else r[names[k]] = v;
    }
    r[KEY] = keyed && t!.pk.every((p) => p in r) ? keyOf(t!, r) : `#${offset + i}`;
    out[i] = r;
  }
  return out;
}

/** A JSON cell parsed when first read; reading, spreading, JSON.stringify and Object.keys all see the parsed value. */
function lazyJson(r: Row, name: string, text: string) {
  const settle = (v: unknown) => (Object.defineProperty(r, name, { value: v, writable: true, enumerable: true, configurable: true }), v);
  Object.defineProperty(r, name, { get: () => settle(jsonCell(text)), set: settle, enumerable: true, configurable: true });
}

/** A JSON column's value from its text; text that is not JSON stays as it came. */
export function jsonCell(v: Value): Value {
  if (typeof v !== "string") return v;
  try {
    return parseJson(v) as Value;
  } catch {
    return v;
  }
}

export function keyOf(t: Table, row: Row): string {
  return t.pk.length === 1 ? String(row[t.pk[0]]) : JSON.stringify(t.pk.map((p) => String(row[p])));
}

/** The primary-key values behind a key, for refetching one record. */
export function keyValues(t: Table, key: string): string[] {
  return t.pk.length === 1 ? [key] : (JSON.parse(key) as string[]);
}

/** A grid-ready table for an arbitrary result set (SQL workspace). Columns keep the server's types. */
export function resultTable(cols: ResultColumn[]): Table {
  return {
    id: "result",
    schema: "",
    name: "result",
    kind: "table",
    estimate: null,
    sizeBytes: null,
    pk: [],
    columns: uniqueNames(cols).map((name, i) => ({ name, type: cols[i].type, kind: kindOfCategory(cols[i].category) })),
    indexes: [],
    constraints: [],
    foreignKeys: [],
  };
}

export function tableById(db: Database, id: string) {
  return db.tables.find((t) => t.id === id);
}

/** Tables that hold a foreign key pointing at `t`. */
export function incoming(db: Database, t: Table) {
  const out: { table: Table; column: Column }[] = [];
  for (const o of db.tables) for (const c of o.columns) if (c.fk?.table === t.id) out.push({ table: o, column: c });
  return out;
}

/** Foreign key constraints that point at `t`, composite and self-referencing ones included, ordered by table then constraint name. */
export function referencing(db: Database, t: Table) {
  const out: { table: Table; fk: ForeignKey }[] = [];
  for (const o of db.tables) for (const fk of o.foreignKeys) if (fk.table === t.id) out.push({ table: o, fk });
  return out.sort((a, b) => a.table.id.localeCompare(b.table.id) || a.fk.name.localeCompare(b.fk.name));
}

export function outgoing(db: Database, t: Table) {
  return t.columns
    .filter((c) => c.fk)
    .map((c) => ({ column: c, table: tableById(db, c.fk!.table)! }))
    .filter((x) => x.table);
}

export function titleOf(t: Table, row: Row): string {
  const v = t.title ? row[t.title] : null;
  if (v != null && v !== "") return String(v);
  return `${t.name} ${shortId(t.pk.length === 1 ? row[t.pk[0]] : row[KEY])}`;
}

export function shortId(v: unknown) {
  const s = String(v);
  if (/^[0-9a-f]{8}-/.test(s)) return s.slice(0, 8);
  if (s.startsWith("[")) return s; // composite key
  return `#${s}`;
}
