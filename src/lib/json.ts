import type { Engine } from "../data/model";
import { ident as sqlIdent } from "./sql";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Seg = string | number;
export type Path = Seg[];
export type JKind = "object" | "array" | "string" | "number" | "boolean" | "null";
export type Sem = "time" | "uuid" | "url" | "email" | "ip" | "code" | "multiline" | null;

/* Exact numbers ---------------------------------------------------------------------------------------- *
 * A JSON number whose digits a double cannot reproduce (9007199254740993, 12345678901234567890.1, 1.50) is
 * held as JSON.rawJSON(text): JSON.stringify writes those digits back unchanged, so copying, exporting,
 * comparing and editing never round. Every check below treats such a value as a number, never as an object. */
type Raw = { readonly rawJSON: string };
const J = JSON as unknown as { rawJSON?: (t: string) => Raw; isRawJSON?: (v: unknown) => boolean };

/** An exact number kept as its text. */
export const isRaw = (v: unknown): v is Raw => !!J.isRawJSON?.(v);
/** A JSON object or array (an exact number is neither). */
export const isContainer = (v: unknown): v is object => v !== null && typeof v === "object" && !isRaw(v);
/** A number's digits as the document has them. */
export const numText = (v: unknown): string => (isRaw(v) ? v.rawJSON : String(v));

/**
 * Whether every number in the JSON text reads back exactly as written, so the slow reviver below would keep none. A
 * number that may not (more than 15 characters, an exponent, a fraction ending in 0, -0, under 1e-6 written out) says
 * no; strings are skipped. Invalid text may answer either way: JSON.parse throws on it in both paths.
 */
function plainNumbers(t: string): boolean {
  const n = t.length;
  for (let i = 0; i < n; i++) {
    const c = t.charCodeAt(i);
    if (c === 34) {
      // To the closing quote: one not escaped by an odd run of backslashes.
      for (;;) {
        const q = t.indexOf('"', i + 1);
        if (q < 0) return true;
        let b = q - 1;
        while (t.charCodeAt(b) === 92) b--;
        i = q;
        if ((q - 1 - b) % 2 === 0) break;
      }
    } else if (c === 45 || (c >= 48 && c <= 57)) {
      const s = i;
      let dot = -1;
      for (i++; i < n; i++) {
        const d = t.charCodeAt(i);
        if (d === 46) dot = i;
        else if (d === 101 || d === 69 || d === 43 || d === 45) return false;
        else if (d < 48 || d > 57) break;
      }
      const len = i - s;
      if (len > 15 || (dot > 0 && t.charCodeAt(i - 1) === 48) || (c === 45 && t.charCodeAt(s + 1) === 48 && dot < 0) || t.startsWith("0.000000", c === 45 ? s + 1 : s)) return false;
      i--;
    }
  }
  return true;
}

/** JSON text to a value without losing a digit. Throws like JSON.parse on invalid text. */
export function parseJson(text: string): unknown {
  // The reviver costs several times the parse itself, so only a text that may need it gets it.
  if (!J.rawJSON || plainNumbers(text)) return JSON.parse(text);
  const raw = J.rawJSON;
  return JSON.parse(text, (_k, v, ctx?: { source?: string }) => (typeof v === "number" && ctx?.source !== undefined && String(v) !== ctx.source ? raw(ctx.source) : v));
}

export const isObj = (v: unknown): v is Record<string, Json> => isContainer(v) && !Array.isArray(v);

export function kindOf(v: unknown): JKind {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return "array";
  if (isRaw(v)) return "number";
  return typeof v === "object" ? "object" : (typeof v as JKind);
}

const RE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function semOf(v: unknown): Sem {
  if (typeof v !== "string") return null;
  if (RE_TIME.test(v)) return "time";
  if (RE_UUID.test(v)) return "uuid";
  if (/^(https?|s3):\/\//.test(v)) return "url";
  if (/^[^@\s]+@[^@\s]+\.[a-z]+$/i.test(v)) return "email";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return "ip";
  if (v.includes("\n")) return /[{}();=]/.test(v) ? "code" : "multiline";
  return null;
}

export function getAt(doc: unknown, path: Path): unknown {
  let cur = doc;
  for (const s of path) {
    if (!isContainer(cur)) return undefined;
    cur = (cur as Record<Seg, unknown>)[s];
  }
  return cur;
}

const ident = (k: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k);

/** Human path: integrity.events[12].metadata */
export function pathText(path: Path, root = "") {
  let s = root;
  for (const p of path) s += typeof p === "number" ? `[${p}]` : ident(p) ? (s ? "." : "") + p : `["${p}"]`;
  return s || "$";
}

const esc = (s: string) => s.replace(/[\\"]/g, "\\$&");
const sqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;
// MySQL reads a backslash inside a string literal as an escape.
const mysqlText = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;

/** Generic JSONPath: $.events[12].metadata */
export function jsonPath(path: Path) {
  return "$" + path.map((p) => (typeof p === "number" ? `[${p}]` : ident(p) ? `.${p}` : `."${esc(p)}"`)).join("");
}

/**
 * Engine-native extraction of a path inside a column: PostgreSQL `col #> '{a,0,b}'` (`#>>` as text),
 * MySQL `JSON_EXTRACT(col,'$.a[0].b')` (`JSON_UNQUOTE(…)` as text). `column` is the bare name.
 */
export function sqlPath(engine: Engine, column: string, path: Path, asText = false) {
  const col = sqlIdent(engine, column);
  if (!path.length && !asText) return col;
  if (engine === "mysql") {
    const get = `JSON_EXTRACT(${col},${mysqlText(jsonPath(path))})`;
    return asText ? `JSON_UNQUOTE(${get})` : get;
  }
  const steps = path.map((p) => (typeof p === "number" || /^\w+$/.test(p) ? String(p) : `"${esc(p)}"`));
  return `${col} ${asText ? "#>>" : "#>"} ${sqlText(`{${steps.join(",")}}`)}`;
}

/** A WHERE condition matching rows whose value at `path` equals `v`. Null for objects and arrays, which have no single comparable form. */
export function valueCondition(engine: Engine, column: string, type: string, path: Path, v: unknown): string | null {
  if (isContainer(v)) return null;
  const mysql = engine === "mysql";
  const text = sqlPath(engine, column, path, true);
  const get = sqlPath(engine, column, path);
  if (v === null) return mysql ? `JSON_TYPE(${get}) = 'NULL'` : `${/^jsonb/i.test(type) ? "jsonb" : "json"}_typeof(${get}) = 'null'`;
  if (kindOf(v) === "number") return mysql ? `${get} = ${numText(v)}` : `(${text})::numeric = ${numText(v)}`;
  return `${text} = ${(mysql ? mysqlText : sqlText)(numText(v))}`;
}

export function size(v: unknown) {
  return Array.isArray(v) ? v.length : isObj(v) ? Object.keys(v).length : 0;
}

export function stats(v: unknown) {
  let nodes = 0;
  let depth = 0;
  const walk = (x: unknown, d: number) => {
    nodes++;
    depth = Math.max(depth, d);
    if (isContainer(x)) for (const c of Object.values(x)) walk(c, d + 1);
  };
  walk(v, 0);
  return { nodes, depth, bytes: new TextEncoder().encode(JSON.stringify(v)).length };
}

/** An array whose items are (mostly) objects reads better as a collection than as a list. */
export function isRecordArray(v: unknown): v is Record<string, Json>[] {
  return Array.isArray(v) && v.length > 0 && v.filter(isObj).length / v.length >= 0.8;
}

export interface FieldStat {
  key: string;
  present: number;
  kinds: JKind[];
  sem: Sem;
}

/** Union of keys across a collection, in first-seen order, with presence and observed types. */
export function fieldsOf(arr: unknown[]): FieldStat[] {
  const map = new Map<string, { present: number; kinds: Set<JKind>; sems: Set<Sem> }>();
  for (const item of arr) {
    if (!isObj(item)) continue;
    for (const [k, v] of Object.entries(item)) {
      let f = map.get(k);
      if (!f) map.set(k, (f = { present: 0, kinds: new Set(), sems: new Set() }));
      f.present++;
      f.kinds.add(kindOf(v));
      f.sems.add(semOf(v));
    }
  }
  return [...map].map(([key, f]) => ({ key, present: f.present, kinds: [...f.kinds], sem: f.sems.size === 1 ? [...f.sems][0] : null }));
}

/** The field that timestamps every item, if there is exactly one obvious one. */
export function timeKey(arr: unknown[]): string | null {
  if (!isRecordArray(arr) || arr.length < 3) return null;
  const f = fieldsOf(arr).find((x) => x.sem === "time" && x.present === arr.length);
  return f?.key ?? null;
}

/** A string field with few distinct values: renders as a tag, colours consistently. */
export function categoryKey(arr: unknown[]): string | null {
  if (!isRecordArray(arr)) return null;
  for (const f of fieldsOf(arr)) {
    if (f.kinds.length !== 1 || f.kinds[0] !== "string" || f.sem) continue;
    const distinct = new Set(arr.map((x) => x[f.key]));
    if (distinct.size <= Math.max(3, arr.length / 2) && distinct.size < 16) return f.key;
  }
  return null;
}

const TABLE_COLUMNS = 8;

/** Columns for an array of records whose keys mostly agree (the fullest first) and how many keys did not fit; null when the items are too ragged to line up. */
export function tabular(arr: unknown[]): { keys: string[]; more: number } | null {
  const sample = arr.slice(0, 200);
  if (arr.length < 2 || !sample.every(isObj)) return null;
  const fields = fieldsOf(sample);
  if (!fields.length || fields.length > 40 || fields.reduce((n, f) => n + f.present, 0) < 0.7 * fields.length * sample.length) return null;
  const shown = fields
    .map((f, i) => ({ f, i }))
    .sort((a, b) => b.f.present - a.f.present || a.i - b.i)
    .slice(0, TABLE_COLUMNS)
    .sort((a, b) => a.i - b.i);
  return { keys: shown.map((s) => s.f.key), more: fields.length - shown.length };
}

/* Shape: the structure of a document independent of its values ------------- */
export interface ShapeNode {
  key: Seg | "[]";
  path: Path; // concrete path to the first instance, for navigation
  kinds: Map<JKind, number>;
  seen: number; // how many instances were folded into this node
  of: number; // how many parents could have held it
  children: ShapeNode[];
  lengths?: [number, number];
  values?: Map<string, number>; // string leaves with few distinct values read as categories
}

export function shapeOf(value: unknown): ShapeNode {
  type At = { v: unknown; p: Path };
  const build = (key: Seg | "[]", at: At[], of: number): ShapeNode => {
    const node: ShapeNode = { key, path: at[0]?.p ?? [], kinds: new Map(), seen: at.length, of, children: [] };
    const objects: At[] = [];
    const arrays: At[] = [];
    for (const x of at) {
      const k = kindOf(x.v);
      node.kinds.set(k, (node.kinds.get(k) ?? 0) + 1);
      if (k === "object") objects.push(x);
      if (k === "array") arrays.push(x);
    }
    const strs = at.filter((x) => typeof x.v === "string" && !semOf(x.v));
    if (strs.length > 1) {
      const m = new Map<string, number>();
      for (const x of strs) m.set(x.v as string, (m.get(x.v as string) ?? 0) + 1);
      if (m.size <= 12 && m.size < strs.length) node.values = m;
    }
    if (objects.length) {
      const keys: string[] = [];
      for (const o of objects) for (const k of Object.keys(o.v as object)) if (!keys.includes(k)) keys.push(k);
      for (const k of keys) {
        const holders = objects.filter((o) => k in (o.v as object)).map((o) => ({ v: (o.v as Record<string, Json>)[k], p: [...o.p, k] }));
        node.children.push(build(k, holders, objects.length));
      }
    }
    if (arrays.length) {
      const lens = arrays.map((a) => (a.v as unknown[]).length);
      node.lengths = [Math.min(...lens), Math.max(...lens)];
      const items = arrays.flatMap((a) => (a.v as unknown[]).map((v, i) => ({ v, p: [...a.p, i] })));
      if (items.length) node.children.push(build("[]", items, items.length));
    }
    return node;
  };
  return build("$", [{ v: value, p: [] }], 1);
}

/* Search -------------------------------------------------------------------- */
export interface Hit {
  path: Path;
  on: "key" | "value";
  text: string;
}
export function search(doc: unknown, q: string, limit = 400): Hit[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const hits: Hit[] = [];
  const walk = (v: unknown, path: Path) => {
    if (hits.length >= limit) return;
    if (isContainer(v)) {
      for (const [k, c] of Object.entries(v)) {
        const p = [...path, Array.isArray(v) ? Number(k) : k];
        if (!Array.isArray(v) && k.toLowerCase().includes(needle)) hits.push({ path: p, on: "key", text: k });
        walk(c, p);
      }
    } else if (numText(v).toLowerCase().includes(needle)) hits.push({ path, on: "value", text: numText(v) });
  };
  walk(doc, []);
  return hits;
}

/* Structural diff --------------------------------------------------------- */
export type DiffKind = "same" | "added" | "removed" | "changed" | "nested";
export interface DiffNode {
  kind: DiffKind;
  key: Seg;
  path: Path;
  a?: unknown;
  b?: unknown;
  children?: DiffNode[];
  moved?: [number, number];
  count: { added: number; removed: number; changed: number };
}

const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const zero = () => ({ added: 0, removed: 0, changed: 0 });

function leaf(kind: DiffKind, key: Seg, path: Path, a: unknown, b: unknown): DiffNode {
  const count = zero();
  if (kind === "added") count.added = 1;
  if (kind === "removed") count.removed = 1;
  if (kind === "changed") count.changed = 1;
  return { kind, key, path, a, b, count };
}

function nested(key: Seg, path: Path, a: unknown, b: unknown, children: DiffNode[]): DiffNode {
  const count = zero();
  for (const c of children) {
    count.added += c.count.added;
    count.removed += c.count.removed;
    count.changed += c.count.changed;
  }
  const dirty = count.added + count.removed + count.changed > 0 || children.some((c) => c.moved);
  return { kind: dirty ? "nested" : "same", key, path, a, b, children, count };
}

const ID_KEYS = ["id", "seq", "sku", "uuid", "key", "question_id", "number"];

export function diff(a: unknown, b: unknown, key: Seg = "$", path: Path = []): DiffNode {
  if (eq(a, b)) return leaf("same", key, path, a, b);
  const ka = kindOf(a);
  const kb = kindOf(b);
  if (ka === "object" && kb === "object") {
    const ao = a as Record<string, Json>;
    const bo = b as Record<string, Json>;
    const keys = [...Object.keys(ao)];
    for (const k of Object.keys(bo)) if (!keys.includes(k)) keys.push(k);
    return nested(key, path, a, b, keys.map((k) => (!(k in bo) ? leaf("removed", k, [...path, k], ao[k], undefined) : !(k in ao) ? leaf("added", k, [...path, k], undefined, bo[k]) : diff(ao[k], bo[k], k, [...path, k]))));
  }
  if (ka === "array" && kb === "array") return nested(key, path, a, b, diffArray(a as Json[], b as Json[], path));
  return leaf("changed", key, path, a, b);
}

function diffArray(a: Json[], b: Json[], path: Path): DiffNode[] {
  // Identity match: items carrying a stable unique key are aligned by it, so moves are moves, not edits.
  const idKey = ID_KEYS.find((k) => {
    const ids = (xs: Json[]) => xs.map((x) => (isObj(x) ? x[k] : undefined));
    const ia = ids(a);
    const ib = ids(b);
    return ia.every((x) => x != null) && ib.every((x) => x != null) && new Set(ia).size === a.length && new Set(ib).size === b.length;
  });
  const out: DiffNode[] = [];
  if (idKey) {
    const bIndex = new Map(b.map((x, i) => [(x as Record<string, Json>)[idKey], i]));
    const aIds = new Set(a.map((x) => (x as Record<string, Json>)[idKey]));
    a.forEach((x, i) => {
      const j = bIndex.get((x as Record<string, Json>)[idKey]);
      if (j === undefined) out.push(leaf("removed", i, [...path, i], x, undefined));
      else {
        const d = diff(x, b[j], j, [...path, j]);
        if (i !== j) d.moved = [i, j];
        out.push(d);
      }
    });
    b.forEach((x, j) => !aIds.has((x as Record<string, Json>)[idKey]) && out.push(leaf("added", j, [...path, j], undefined, x)));
    return out;
  }
  // Otherwise align on longest common subsequence of identical items, then pair the gaps.
  const n = a.length;
  const m = b.length;
  const sa = a.map((x) => JSON.stringify(x));
  const sb = b.map((x) => JSON.stringify(x));
  const L = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = sa[i] === sb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let i = 0;
  let j = 0;
  const gapA: number[] = [];
  const gapB: number[] = [];
  const flush = () => {
    const k = Math.min(gapA.length, gapB.length);
    for (let x = 0; x < k; x++) out.push(diff(a[gapA[x]], b[gapB[x]], gapB[x], [...path, gapB[x]]));
    for (let x = k; x < gapA.length; x++) out.push(leaf("removed", gapA[x], [...path, gapA[x]], a[gapA[x]], undefined));
    for (let x = k; x < gapB.length; x++) out.push(leaf("added", gapB[x], [...path, gapB[x]], undefined, b[gapB[x]]));
    gapA.length = 0;
    gapB.length = 0;
  };
  while (i < n || j < m) {
    if (i < n && j < m && sa[i] === sb[j]) {
      flush();
      out.push(leaf("same", j, [...path, j], a[i], b[j]));
      i++;
      j++;
    } else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) gapB.push(j++);
    else gapA.push(i++);
  }
  flush();
  return out;
}

/** Leaf-level changes in document order, for the change index. */
export function changesOf(d: DiffNode): DiffNode[] {
  if (d.kind === "same") return d.moved ? [d] : [];
  if (d.kind !== "nested") return [d];
  return (d.children ?? []).flatMap(changesOf);
}
