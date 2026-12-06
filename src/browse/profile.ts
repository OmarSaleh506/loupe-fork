import { dec, decAdd, type Dec } from "../dash/format";
import type { Explored, Freq } from "../data/api";
import type { Column, Row } from "../data/model";
import { timeParts } from "../lib/format";
import { isContainer, isObj, kindOf } from "../lib/json";

export type Profile =
  | { type: "parts"; parts: { value: string; n: number }[]; nulls: number; total: number }
  | { type: "hist"; bins: number[]; lo: number; hi: number; nulls: number; total: number; time: boolean }
  | { type: "distinct"; distinct: number; nulls: number; total: number };

const BINS = 22;

/** A profile being built row by row: what it needs to finish, so a page of rows added to a Browse grid only reads that page. */
interface Acc {
  /** The rows read so far (the array given last); `n` of them. */
  rows: Row[];
  n: number;
  nulls: number;
  present: number;
  /** Numbers and times as numbers; null for other kinds. */
  nums: number[] | null;
  /** Category counts; null for other kinds, and once there are more than 8 (a profile of parts can never come back). */
  counts: Map<string, number> | null;
  /** Distinct present values; null once the column is sure to be a histogram. */
  distinct: Set<unknown> | null;
}

const start = (col: Column): Acc => ({
  rows: [],
  n: 0,
  nulls: 0,
  present: 0,
  nums: col.kind === "num" || col.kind === "int" || col.kind === "money" || col.kind === "time" ? [] : null,
  counts: col.kind === "enum" || col.kind === "bool" || col.kind === "text" || col.kind === "array" ? new Map() : null,
  distinct: new Set(),
});

function read(col: Column, a: Acc, rows: Row[], end = rows.length) {
  const time = col.kind === "time";
  const hist = !col.pk && !col.fk;
  for (let i = a.n; i < end; i++) {
    const v = rows[i][col.name];
    if (v === null || v === undefined) {
      a.nulls++;
      continue;
    }
    a.present++;
    if (a.nums) {
      const n = time ? (timeParts(String(v))?.ms ?? NaN) : Number(v);
      if (!Number.isNaN(n)) a.nums.push(n);
      // More than two numbers make a histogram, for good: the distinct values are never shown.
      if (hist && a.nums.length > 2) a.distinct = null;
    }
    if (a.counts) {
      const key = Array.isArray(v) ? (v.length ? v.join(", ") : "{}") : String(v === 1 ? true : v === 0 && col.kind === "bool" ? false : v);
      a.counts.set(key, (a.counts.get(key) ?? 0) + 1);
      if (a.counts.size > 8) a.counts = null;
    }
    a.distinct?.add(typeof v === "object" ? JSON.stringify(v) : v);
  }
  a.rows = rows;
  a.n = end;
}

function finish(col: Column, a: Acc): Profile {
  const { nulls, n: total, nums, counts } = a;
  if (nums && !col.pk && !col.fk && nums.length > 2) {
    // A loop, not Math.min(...nums): spreading tens of thousands of arguments is slow and can overflow the stack.
    let lo = Infinity;
    let hi = -Infinity;
    for (const n of nums) (n < lo && (lo = n), n > hi && (hi = n));
    const bins = new Array(BINS).fill(0);
    for (const n of nums) bins[Math.min(BINS - 1, Math.floor(((n - lo) / (hi - lo || 1)) * BINS))]++;
    return { type: "hist", bins, lo, hi, nulls, total, time: col.kind === "time" };
  }
  if (counts && (col.kind !== "text" || counts.size < a.present / 3)) {
    const parts = [...counts].map(([value, n]) => ({ value, n })).sort((x, y) => y.n - x.n);
    return { type: "parts", parts, nulls, total };
  }
  return { type: "distinct", distinct: a.distinct!.size, nulls, total };
}

/** A column's shape over the loaded rows: proportions for categories, a histogram for numbers and time. */
export function profile(col: Column, rows: Row[]): Profile {
  const a = start(col);
  read(col, a, rows);
  return finish(col, a);
}

// Profiles of row arrays seen before: a grid shown again (a page or tab switched back to, a re-render) reads none of its rows.
const done = new WeakMap<Row[], WeakMap<Column, Profile>>();
// Profiles being read a slice at a time (big results): kept with their rows, so a grid shown again carries on where it stopped.
const partial = new WeakMap<Row[], Map<Column, Acc>>();
// Browse grids grow a page at a time: the last profile per column, to carry on from. Only arrays never changed in place are
// given here (Browse passes a copy of its loaded rows), so rows that are the same objects at the same places are the same rows.
// ponytail: a small LRU (about two tables of columns); a bigger one only if switching between many growing tables shows up.
const growing = new Map<Column, Acc>();
const GROWING_MAX = 32;
/** Rows a profile may still have to read and be worked out at once, inside a render. More go to the background (profileStep). */
export const SYNC_ROWS = 5000;

/** The profile in progress for these rows: carried on from a Browse grid's previous page when these rows start with its rows. */
function accFor(col: Column, rows: Row[], grows: boolean): Acc {
  let byCol = partial.get(rows);
  let a = byCol?.get(col);
  if (a) return a;
  a = grows ? growing.get(col) : undefined;
  // Carried on only when the rows read so far are still the first ones, the same objects: an edited row is a new object.
  if (a && (a.n > rows.length || a.rows.some((r, i) => i < a!.n && r !== rows[i]))) a = undefined;
  // Taken over: one profile in progress belongs to one row array.
  if (a) growing.delete(col);
  a ??= start(col);
  if (!byCol) partial.set(rows, (byCol = new Map()));
  byCol.set(col, a);
  return a;
}

function complete(col: Column, rows: Row[], a: Acc, grows: boolean): Profile {
  const p = finish(col, a);
  partial.get(rows)?.delete(col);
  if (grows) {
    growing.delete(col);
    growing.set(col, a);
    if (growing.size > GROWING_MAX) growing.delete(growing.keys().next().value!);
  }
  let byCol = done.get(rows);
  if (!byCol) done.set(rows, (byCol = new WeakMap()));
  byCol.set(col, p);
  return p;
}

/**
 * profile(), remembered: `grows` when the rows given next may be these plus more (Browse paging). Null when more than
 * SYNC_ROWS rows are left to read: profileStep reads them in slices.
 */
export function profileOf(col: Column, rows: Row[], grows: boolean): Profile | null {
  const hit = done.get(rows)?.get(col);
  if (hit) return hit;
  const a = accFor(col, rows, grows);
  if (rows.length - a.n > SYNC_ROWS) return null;
  read(col, a, rows);
  return complete(col, rows, a, grows);
}

/** Reads more of profileOf's rows until `deadline` (performance.now()); the profile once every row is read, else null. */
export function profileStep(col: Column, rows: Row[], grows: boolean, deadline: number): Profile | null {
  const hit = done.get(rows)?.get(col);
  if (hit) return hit;
  const a = accFor(col, rows, grows);
  while (a.n < rows.length) {
    read(col, a, rows, Math.min(rows.length, a.n + 1000));
    if (performance.now() >= deadline) break;
  }
  return a.n === rows.length ? complete(col, rows, a, grows) : null;
}

/**
 * The parts of a JSON column worth reading in a grid cell: paths whose values actually differ between rows.
 * A preview that says "version 3" on every row says nothing.
 */
export function salientPaths(rows: Row[], col: string, max = 4): (string | number)[][] {
  const docs = rows.map((r) => r[col]).filter((v) => isObj(v)) as Record<string, unknown>[];
  if (docs.length < 2) return [];
  const cands: { path: string[]; score: number; order: number }[] = [];
  const consider = (path: string[], get: (d: Record<string, unknown>) => unknown) => {
    const vals = docs.map(get).filter((v) => v !== undefined);
    if (vals.length < docs.length * 0.5) return;
    const first = vals.find((v) => v !== null);
    if (Array.isArray(first)) {
      // Whether array lengths differ at all: stop at the second length seen.
      const lens = new Set<number>();
      for (const v of vals) if (lens.add(Array.isArray(v) ? v.length : -1).size > 1) break;
      cands.push({ path, score: lens.size > 1 ? 3 : 0.4, order: cands.length });
    } else if (isContainer(first)) {
      if (path.length === 1) for (const k of Object.keys(first)) consider([...path, k], (d) => (get(d) as Record<string, unknown> | null)?.[k]);
    } else {
      if (typeof first === "string" && /^\d{4}-\d{2}-\d{2}T|^[0-9a-f]{8}-|^(https?|s3):/.test(first)) return;
      // Distinct values as JSON reads them; only "under 2" and "8 or fewer" matter, so counting stops at 9. Scalars are their
      // own key (as distinct as their JSON text), objects and arrays go by their JSON text, apart: no serializing per value.
      const scalars = new Set<unknown>();
      const docsSeen = new Set<string>();
      for (const v of vals) {
        if (v !== null && typeof v === "object") docsSeen.add(JSON.stringify(v));
        else scalars.add(v);
        if (scalars.size + docsSeen.size > 8) break;
      }
      const distinct = scalars.size + docsSeen.size;
      if (distinct < 2) return;
      const kind = typeof first;
      const score = kind === "string" ? (distinct <= 8 ? 3.5 : String(first).length > 40 ? 0.3 : 1) : kind === "number" ? 2.5 : 1.5;
      cands.push({ path, score, order: cands.length });
    }
  };
  for (const k of Object.keys(docs[0])) consider([k], (d) => d[k]);
  return cands
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, max)
    .sort((a, b) => a.order - b.order)
    .map((c) => c.path);
}

/* Explore column over loaded rows (SQL results) -------------------------------------------------------------------- *
 * The same figures explore.rs reads on the server, worked out from rows already in memory: nothing is sent anywhere.
 * Buckets, quartiles by rank (NTILE(4)), 1.5 × IQR fences and list lengths follow explore.rs so both read alike. */

const BUCKETS = 24;
const TOP = 12;
const KEYS = 20;

const shapeOf = (col: Column): Explored["shape"] =>
  col.kind === "int" || col.kind === "num" || col.kind === "money" ? "number" : col.kind === "time" || col.kind === "date" ? "time" : col.kind === "bool" ? "bool" : col.kind === "json" ? "json" : "category";

/** A value as the explorer lists and compares it; null for NULL. Booleans read true/false whatever the driver sent. */
export function valueText(col: Column, v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (col.kind === "bool") {
    if (v === true || v === 1 || v === "1" || v === "t" || v === "true") return "true";
    if (v === false || v === 0 || v === "0" || v === "f" || v === "false") return "false";
  }
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/** A number's text without what the server printed around it: money comes as "-$1,234.50". */
const digits = (col: Column, v: unknown) => (col.kind === "money" ? String(v).replace(/[^\d.\-]/g, "") : String(v));

/** A number or time as a number to order and bucket by (times: ms since 1970, infinity included); NaN when it is neither. */
function measure(col: Column, v: unknown): number {
  if (v === null || v === undefined) return NaN;
  if (col.kind === "time" || col.kind === "date") return v === "infinity" ? Infinity : v === "-infinity" ? -Infinity : (timeParts(String(v), "server")?.ms ?? NaN);
  return typeof v === "number" ? v : Number(digits(col, v));
}

/** Most frequent first; ties in value order (numbers by value, as the server orders them). */
const byCount = (m: Map<string, number>, max: number, numeric = false): Freq[] =>
  [...m]
    .map(([value, n]) => ({ value, n }))
    .sort((a, b) => b.n - a.n || (numeric && Number(a.value) - Number(b.value)) || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0))
    .slice(0, max);

/** One column over the rows given: what explore.rs would say had it read exactly these rows. */
export function exploreRows(col: Column, rows: Row[]): Explored {
  const t0 = performance.now();
  let shape = shapeOf(col);
  const present: unknown[] = [];
  for (const r of rows) if (r[col.name] !== null && r[col.name] !== undefined) present.push(r[col.name]);
  const texts = present.map((v) => valueText(col, v)!);
  const out: Explored = { shape, rows: rows.length, sampled: false, sample: null, sampleOrder: [], nulls: rows.length - present.length, distinct: new Set(texts).size, min: null, max: null, avg: null, top: [], bins: [], spread: null, jsonTypes: [], jsonKeys: [], ms: 0 };

  if (present.length && (shape === "number" || shape === "time")) {
    const all: { d: number; s: string }[] = [];
    present.forEach((v, i) => {
      const d = measure(col, v);
      if (!Number.isNaN(d)) all.push({ d, s: texts[i] });
    });
    // Times the explorer cannot place on a line (a time of day) are listed as values instead.
    if (!all.length && shape === "time") shape = out.shape = "category";
    // Equal at the precision measured (times: milliseconds): the text orders them, as the server's own order does.
    all.sort((a, b) => a.d - b.d || (a.s < b.s ? -1 : a.s > b.s ? 1 : 0));
    out.min = all[0]?.s ?? null;
    out.max = all.at(-1)?.s ?? null;
    // Infinity is the least or greatest value, but no bucket, mean or quartile can hold it.
    const pts = all.filter((p) => Number.isFinite(p.d));
    if (pts.length) {
      const lo = pts[0].d;
      const hi = pts[pts.length - 1].d;
      const bins = new Map<number, { n: number; lo: string; hi: string }>();
      for (const p of pts) {
        const b = hi === lo ? 0 : Math.min(BUCKETS - 1, Math.floor(((p.d - lo) * BUCKETS) / (hi - lo)));
        const at = bins.get(b);
        if (at) (at.n++, (at.hi = p.s));
        else bins.set(b, { n: 1, lo: p.s, hi: p.s });
      }
      out.bins = [...bins].sort((a, b) => a[0] - b[0]).map(([, x]) => x);
      if (shape === "number") {
        // Summed exactly (decimals as BigInt): doubles would let ±1e19 swallow every small value beside them.
        let sum: Dec = { int: 0n, scale: 0 };
        for (const p of pts) sum = decAdd(sum, dec(digits(col, p.s)) ?? dec(p.d)!);
        out.avg = String(Number(sum.int) / 10 ** sum.scale / pts.length);
        // NTILE(4): the first (m mod 4) tiles hold one more; a quartile is the largest value of its tile.
        const m = pts.length;
        const size = (t: number) => Math.floor(m / 4) + (t < m % 4 ? 1 : 0);
        const ends = [size(0), size(0) + size(1), size(0) + size(1) + size(2)];
        const q = ends.map((e, t) => (size(t) ? pts[e - 1] : null));
        const [q1, q3] = [q[0], q[2]];
        const fences = q1 && q3 ? [q1.d - 1.5 * (q3.d - q1.d), q3.d + 1.5 * (q3.d - q1.d)] : null;
        out.spread = {
          q1: q[0]?.s ?? null,
          median: q[1]?.s ?? null,
          q3: q[2]?.s ?? null,
          outliers: fences ? all.filter((p) => p.d < fences[0] || p.d > fences[1]).length : 0,
          lowFence: fences ? String(fences[0]) : null,
          highFence: fences ? String(fences[1]) : null,
        };
      }
    }
  }
  if (present.length && (shape === "category" || shape === "bool" || col.kind === "int" || col.kind === "enum")) {
    const counts = new Map<string, number>();
    for (const t of texts) counts.set(t, (counts.get(t) ?? 0) + 1);
    out.top = byCount(counts, TOP, shape === "number");
  }
  if (present.length && shape === "json") {
    const types = new Map<string, number>();
    const keys = new Map<string, number>();
    for (const v of present) {
      const k = kindOf(v);
      types.set(k, (types.get(k) ?? 0) + 1);
      if (isObj(v)) for (const key of Object.keys(v)) keys.set(key, (keys.get(key) ?? 0) + 1);
    }
    out.jsonTypes = byCount(types, Infinity);
    out.jsonKeys = byCount(keys, KEYS);
  }
  out.ms = Math.round(performance.now() - t0);
  return out;
}

/** What a click in the explorer asks for: Browse turns it into a filter-bar condition, SQL results into a row test. */
export type Choice =
  | { kind: "value"; value: string | null; exclude: boolean }
  | { kind: "range"; lo: string; hi: string }
  | { kind: "outliers"; low: string; high: string }
  | { kind: "jsonType"; type: string }
  | { kind: "jsonKey"; key: string };

export function choiceLabel(col: string, c: Choice): string {
  switch (c.kind) {
    case "value":
      return c.value == null ? `${col} is ${c.exclude ? "not " : ""}NULL` : `${col} ${c.exclude ? "≠" : "="} ${c.value}`;
    case "range":
      return c.lo === c.hi ? `${col} = ${c.lo}` : `${col} ${c.lo} – ${c.hi}`;
    case "outliers":
      return `${col} outliers`;
    case "jsonType":
      return `${col} is ${c.type.toLowerCase()}`;
    case "jsonKey":
      return `${col} has “${c.key}”`;
  }
}

/** The rows a choice keeps, among loaded rows. Excluding a value keeps the NULLs, as the bars count them apart. */
export function choiceTest(col: Column, c: Choice): (r: Row) => boolean {
  const at = (r: Row) => r[col.name];
  switch (c.kind) {
    case "value":
      return c.exclude ? (r) => valueText(col, at(r)) !== c.value : (r) => valueText(col, at(r)) === c.value;
    case "range": {
      const [lo, hi] = [measure(col, c.lo), measure(col, c.hi)];
      return (r) => {
        const d = measure(col, at(r));
        return d >= lo && d <= hi;
      };
    }
    case "outliers": {
      const [lo, hi] = [Number(c.low), Number(c.high)];
      return (r) => {
        const d = measure(col, at(r));
        return d < lo || d > hi;
      };
    }
    case "jsonType":
      return (r) => at(r) != null && kindOf(at(r)) === c.type;
    case "jsonKey":
      return (r) => isObj(at(r)) && Object.hasOwn(at(r) as object, c.key);
  }
}
