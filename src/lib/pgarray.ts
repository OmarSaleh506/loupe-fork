// PostgreSQL arrays in the UI. A one-dimensional array is edited as its elements, each as the text the server parses
// back into the element type. Shapes a list cannot hold (several dimensions, bounds of its own) are edited in the
// server's own array syntax, checked here before anything is sent and checked again by the server.

/** An element as text; null is SQL NULL, never the text "NULL". */
export type Elem = string | null;
export type Nested = Elem | Nested[];

export const elemText = (x: unknown): Elem => (x === null || x === undefined ? null : typeof x === "string" ? x : Object.is(x, -0) ? "-0" : String(x));

/** The elements of a loaded array, when a list can hold it: one dimension and no bounds of its own. */
export function listOf(v: unknown): Elem[] | null {
  return Array.isArray(v) && !v.some(Array.isArray) ? v.map(elemText) : null;
}

/** Quoted whenever the bare text would read as something else: empty, NULL, or holding a delimiter, quote or space. */
export function quoteElem(s: string): string {
  return s === "" || /^null$/i.test(s) || /[{}",\\\s]/.test(s) ? `"${s.replace(/[\\"]/g, "\\$&")}"` : s;
}

/** A value in the server's array syntax. A string is already that (an array with its own bounds arrives as its text). */
export function literalOf(v: unknown): string {
  if (typeof v === "string") return v;
  const one = (x: unknown): string => (Array.isArray(x) ? `{${x.map(one).join(",")}}` : x === null || x === undefined ? "NULL" : quoteElem(elemText(x)!));
  return one(v);
}

export interface Parsed {
  /** The bounds prefix as written, e.g. "[0:1]=", or "". */
  bounds: string;
  value: Nested[];
  /** Number of dimensions; 1 for an empty array. */
  dims: number;
}

/** Reads the server's array syntax: {a,"b c",NULL}, {{1,2},{3,4}}, [0:1]={x,y}. Rows must line up, as the server requires. */
export function parseLiteral(text: string): Parsed | { error: string } {
  const s = text;
  let i = 0;
  const ws = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  const fail = (error: string) => ({ error });
  ws();
  const b = /^(\[\s*[+-]?\d+\s*:\s*[+-]?\d+\s*\]\s*)+=/.exec(s.slice(i));
  const bounds = b ? b[0] : "";
  i += bounds.length;
  ws();
  if (s[i] !== "{") return fail(s.trim() ? "An array starts with {" : "Enter an array, such as {a,b}");
  const level = (): Nested[] | string => {
    i++; // {
    const out: Nested[] = [];
    ws();
    if (s[i] === "}") return (i++, out);
    for (;;) {
      ws();
      if (i >= s.length) return "Missing closing }";
      if (s[i] === "{") {
        const inner = level();
        if (typeof inner === "string") return inner;
        out.push(inner);
      } else if (s[i] === '"') {
        let v = "";
        i++;
        for (;;) {
          if (i >= s.length) return "A quoted element is not closed";
          if (s[i] === "\\") v += s[++i] ?? "";
          else if (s[i] === '"') break;
          else v += s[i];
          i++;
        }
        i++;
        out.push(v);
      } else {
        let v = "";
        let bare = true;
        let end = 0; // length of v up to its last character that is not trailing space
        while (i < s.length && s[i] !== "," && s[i] !== "}") {
          if (s[i] === "{" || s[i] === '"') return `Quote an element that holds ${s[i]}`;
          if (s[i] === "\\") {
            bare = false;
            v += s[++i] ?? "";
            end = v.length;
          } else {
            if (!/\s/.test(s[i]) || v.length) v += s[i];
            if (!/\s/.test(s[i])) end = v.length;
          }
          i++;
        }
        v = v.slice(0, end);
        if (!v && bare) return "An element is empty; write \"\" for empty text";
        out.push(bare && /^null$/i.test(v) ? null : v);
      }
      ws();
      if (s[i] === ",") (i++, ws());
      else if (s[i] === "}") return (i++, out);
      else return i >= s.length ? "Missing closing }" : `Expected , or } at position ${i + 1}`;
    }
  };
  const value = level();
  if (typeof value === "string") return fail(value);
  ws();
  if (i < s.length) return fail("There is text after the closing }");
  // Every level holds either elements or rows, and every row has the same shape.
  const shape = (x: Nested[]): string | null => {
    if (!x.length) return "";
    const rows = x.filter(Array.isArray) as Nested[][];
    if (rows.length && rows.length !== x.length) return null;
    if (!rows.length) return String(x.length);
    const inner = rows.map(shape);
    return inner.every((r) => r !== null && r === inner[0]) ? `${x.length}x${inner[0]}` : null;
  };
  const sh = shape(value);
  if (sh === null) return fail("Each row needs the same number of elements, and rows cannot sit beside single elements");
  if (value.length && sh.split("x").includes("")) return fail("A nested array cannot be empty");
  return { bounds, value, dims: Math.max(1, sh.split("x").length) };
}

/* What changed between two lists ------------------------------------------------------------- */

export type Step =
  | { t: "same"; b: number; v: Elem }
  | { t: "add"; b: number; v: Elem }
  | { t: "del"; a: number; v: Elem }
  | { t: "change"; b: number; from: Elem; v: Elem }
  | { t: "move"; a: number; b: number; v: Elem };

/** Element by element: kept, added, removed, changed in place, or moved. Indexes are 0-based positions in a and b. */
export function listDiff(a: Elem[], b: Elem[]): Step[] {
  const key = (x: Elem) => (x === null ? "\u0000null" : `s${x}`);
  const ka = a.map(key);
  const kb = b.map(key);
  const n = a.length;
  const m = b.length;
  type Op = { t: "same" | "add" | "del"; a: number; b: number };
  const ops: Op[] = [];
  if (n * m > 4_000_000) {
    a.forEach((_, i) => ops.push({ t: "del", a: i, b: -1 }));
    b.forEach((_, j) => ops.push({ t: "add", a: -1, b: j }));
  } else {
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = ka[i] === kb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (ka[i] === kb[j]) ops.push({ t: "same", a: i++, b: j++ });
      else if (L[i + 1][j] >= L[i][j + 1]) ops.push({ t: "del", a: i++, b: -1 });
      else ops.push({ t: "add", a: -1, b: j++ });
    }
    while (i < n) ops.push({ t: "del", a: i++, b: -1 });
    while (j < m) ops.push({ t: "add", a: -1, b: j++ });
  }
  // A removed element that comes back elsewhere moved.
  const adds = new Map<string, Op[]>();
  for (const o of ops) if (o.t === "add") (adds.get(kb[o.b]) ?? adds.set(kb[o.b], []).get(kb[o.b])!).push(o);
  const moved = new Map<Op, number>(); // add → the position it came from
  const gone = new Set<Op>();
  for (const o of ops) {
    if (o.t !== "del") continue;
    const to = adds.get(ka[o.a])?.shift();
    if (to) (moved.set(to, o.a), gone.add(o));
  }
  // A removal right before an addition is one element changed in place.
  const out: Step[] = [];
  const rest = ops.filter((o) => !gone.has(o));
  for (let k = 0; k < rest.length; k++) {
    const o = rest[k];
    if (o.t === "same") out.push({ t: "same", b: o.b, v: b[o.b] });
    else if (o.t === "add") out.push(moved.has(o) ? { t: "move", a: moved.get(o)!, b: o.b, v: b[o.b] } : { t: "add", b: o.b, v: b[o.b] });
    else {
      let dels = 0;
      while (rest[k + dels]?.t === "del") dels++;
      let ins = 0;
      while (rest[k + dels + ins]?.t === "add" && !moved.has(rest[k + dels + ins])) ins++;
      const pairs = Math.min(dels, ins);
      for (let p = 0; p < pairs; p++) out.push({ t: "change", b: rest[k + dels + p].b, from: a[rest[k + p].a], v: b[rest[k + dels + p].b] });
      for (let p = pairs; p < dels; p++) out.push({ t: "del", a: rest[k + p].a, v: a[rest[k + p].a] });
      for (let p = pairs; p < ins; p++) out.push({ t: "add", b: rest[k + dels + p].b, v: b[rest[k + dels + p].b] });
      k += dels + ins - 1;
    }
  }
  return out;
}
