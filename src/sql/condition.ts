// SQL conditions for the filter bar: engine-correct literals, structured filters turned into text, AND-combining, and
// "Filter by this" / "Exclude this" from cells merged into the column's own predicate.
import type { Engine } from "../data/api";
import type { Column, Table } from "../data/model";
import { literal, quoteIdent, valueLiteral } from "./dialect";
import { tokenize, unquote, type Tok } from "./scope";

export type CondOp = "=" | "≠" | ">" | "<" | "contains" | "is null" | "is not null" | "in";
export interface Cond {
  col: string;
  path?: (string | number)[]; // reach into a JSON column
  op: CondOp;
  value?: string;
  values?: string[];
}

export { valueLiteral as quoteLiteral };

const likeEscape = (s: string) => s.replace(/[!%_]/g, (c) => `!${c}`);

/** The text at a JSON path, as the engine spells it. */
function jsonText(engine: Engine, col: string, path: (string | number)[]): string {
  if (engine === "postgres") return `(${col} #>> ${literal(engine, `{${path.map((p) => (typeof p === "number" ? p : `"${p.replace(/["\\]/g, "\\$&")}"`)).join(",")}}`)})`;
  const jp = path.map((p) => (typeof p === "number" ? `[${p}]` : /^[A-Za-z_]\w*$/.test(p) ? `.${p}` : `."${p.replace(/["\\]/g, "\\$&")}"`)).join("");
  return `${col}->>${literal(engine, `$${jp}`)}`;
}

/** One structured filter as a SQL condition that means the same thing. */
export function conditionOf(engine: Engine, t: Table, f: Cond): string {
  const column = t.columns.find((c) => c.name === f.col);
  const id = quoteIdent(engine, f.col);
  const path = f.path?.length ? f.path : null;
  const target = path ? jsonText(engine, id, path) : id;
  const typed = !path && !!column && !["json", "array", "binary"].includes(column.kind);
  const val = (v: string) => (typed ? valueLiteral(engine, column!.kind, v) : literal(engine, v));
  const asText = typed && (column!.kind === "text" || column!.kind === "enum") ? target : engine === "mysql" ? (path ? target : `CAST(${target} AS CHAR)`) : path ? target : `${target}::text`;
  switch (f.op) {
    case "is null":
      return `${target} IS NULL`;
    case "is not null":
      return `${target} IS NOT NULL`;
    case "=":
      return `${target} = ${val(f.value ?? "")}`;
    case "≠":
      return engine === "mysql" ? `NOT (${target} <=> ${val(f.value ?? "")})` : `${target} IS DISTINCT FROM ${val(f.value ?? "")}`;
    case ">":
    case "<":
      return `${target} ${f.op} ${val(f.value ?? "")}`;
    case "in":
      return `${target} IN (${(f.values ?? []).map(val).join(", ")})`;
    case "contains": {
      const v = f.value ?? "";
      const pattern = literal(engine, `%${likeEscape(v)}%`);
      const esc = /[!%_]/.test(v) ? " ESCAPE '!'" : "";
      return `${asText} ${engine === "postgres" ? "ILIKE" : "LIKE"} ${pattern}${esc}`;
    }
  }
}

const hasTopLevelOr = (sql: string, engine: Engine) => {
  let depth = 0;
  for (const t of tokenize(sql, engine)) {
    if (t.k === "p" && t.s === "(") depth++;
    else if (t.k === "p" && t.s === ")") depth--;
    else if (depth === 0 && t.k === "word" && t.s.toLowerCase() === "or") return true;
  }
  return false;
};

/** `a AND b`, parenthesising a side only when it has a top-level OR. */
export function combine(engine: Engine, a: string, b: string): string {
  const x = a.trim();
  const y = b.trim();
  if (!x || !y) return x || y;
  const wrap = (s: string) => (hasTopLevelOr(s, engine) ? `(${s})` : s);
  return `${wrap(x)} AND ${wrap(y)}`;
}

/* Filter by cell values ----------------------------------------------------------- */

/** Why a column cannot be filtered on by equality from a cell, or null when it can. */
export function cellFilterBlocker(c: Column): string | null {
  if (c.kind === "json") return "JSON does not compare by value";
  if (c.kind === "array") return "arrays do not compare by value";
  if (/bytea|blob|binary/i.test(c.type)) return "binary values";
  return null;
}

/** What a column's predicate keeps. in: the values (and NULL when `nul`); out: all but the values (and NULL too when `nul`). Values are SQL literals. */
interface Pred {
  out: boolean;
  vals: string[];
  nul: boolean;
}

const isP = (t: Tok | undefined, s: string) => t?.k === "p" && t.s === s;
const isW = (t: Tok | undefined, w: string) => t?.k === "word" && t.s.toLowerCase() === w;
const isOp = (t: Tok | undefined, ...ops: string[]) => t?.k === "op" && ops.includes(t.s);

/** The tokens wrapped in one pair of parentheses that encloses all of them. */
const unwrap = (ts: Tok[]): Tok[] => {
  while (ts.length > 2 && isP(ts[0], "(") && isP(ts[ts.length - 1], ")")) {
    let depth = 0;
    const whole = ts.every((t, i) => ((depth += isP(t, "(") ? 1 : isP(t, ")") ? -1 : 0), depth > 0 || i === ts.length - 1));
    if (!whole) break;
    ts = ts.slice(1, -1);
  }
  return ts;
};

/** One literal at ts[i]: its text and the index after it. Only spellings that read the same in every mode are decoded. */
function literalAt(engine: Engine, ts: Tok[], i: number): { text: string; next: number } | null {
  const t = ts[i];
  if (t?.k === "num") return { text: t.s, next: i + 1 };
  if (isOp(t, "-") && ts[i + 1]?.k === "num") return { text: `-${ts[i + 1].s}`, next: i + 2 };
  if (isW(t, "true") || isW(t, "false")) return { text: t.s.toLowerCase(), next: i + 1 };
  // A plain '…' string; a MySQL one with a backslash depends on sql_mode, so it is left alone.
  if (t?.k === "str" && !t.open && t.s[0] === "'" && !(engine === "mysql" && t.s.includes("\\"))) return { text: t.s.slice(1, -1).replaceAll("''", "'"), next: i + 1 };
  // MySQL hex text, as literal() writes it.
  const x = ts[i + 1];
  const hex = ts[i + 2];
  if (engine === "mysql" && isW(t, "_utf8mb4") && x?.k === "word" && /^x$/i.test(x.s) && hex?.k === "str" && hex.from === x.to && /^'([0-9a-f]{2})*'$/i.test(hex.s)) {
    const bytes = hex.s.slice(1, -1).match(/../g) ?? [];
    return { text: new TextDecoder().decode(new Uint8Array(bytes.map((b) => parseInt(b, 16)))), next: i + 3 };
  }
  return null;
}

/** `( lit, lit, … )` at ts[i] to the end of the tokens. */
function listAt(engine: Engine, ts: Tok[], i: number, val: (s: string) => string): string[] | null {
  if (!isP(ts[i], "(") || !isP(ts[ts.length - 1], ")")) return null;
  const out: string[] = [];
  for (let j = i + 1; ; ) {
    const l = literalAt(engine, ts, j);
    if (!l) return null;
    out.push(val(l.text));
    if (l.next === ts.length - 1) return out;
    if (!isP(ts[l.next], ",")) return null;
    j = l.next + 1;
  }
}

/** The column's predicate in one conjunct, when it is one of the shapes this file writes (or the equivalent ≠ forms). */
function parsePred(engine: Engine, toks: Tok[], col: string, val: (s: string) => string): Pred | null {
  const isCol = (t: Tok | undefined) => !!t && (t.k === "qid" ? unquote(t) === col : t.k === "word" && (engine === "mysql" ? t.s.toLowerCase() === col.toLowerCase() : t.s.toLowerCase() === col));
  const lone = (ts: Tok[], from: number) => {
    const l = literalAt(engine, ts, from);
    return l && l.next === ts.length ? val(l.text) : null;
  };
  const simple = (raw: Tok[]): Pred | null => {
    const ts = unwrap(raw);
    if (engine === "mysql" && isW(ts[0], "not") && isP(ts[1], "(") && isCol(ts[2]) && isOp(ts[3], "<=>") && isP(ts[ts.length - 1], ")")) {
      const v = lone(ts.slice(0, -1), 4);
      return v ? { out: true, vals: [v], nul: false } : null;
    }
    if (!isCol(ts[0])) return null;
    if (isOp(ts[1], "=")) {
      const v = lone(ts, 2);
      return v ? { out: false, vals: [v], nul: false } : null;
    }
    if (isOp(ts[1], "<>", "!=")) {
      const v = lone(ts, 2);
      return v ? { out: true, vals: [v], nul: true } : null;
    }
    if (isW(ts[1], "in")) {
      const vs = listAt(engine, ts, 2, val);
      return vs ? { out: false, vals: vs, nul: false } : null;
    }
    if (isW(ts[1], "not") && isW(ts[2], "in")) {
      const vs = listAt(engine, ts, 3, val);
      return vs ? { out: true, vals: vs, nul: true } : null;
    }
    if (isW(ts[1], "is")) {
      if (isW(ts[2], "null") && ts.length === 3) return { out: false, vals: [], nul: true };
      if (isW(ts[2], "not") && isW(ts[3], "null") && ts.length === 4) return { out: true, vals: [], nul: true };
      if (engine === "postgres" && isW(ts[2], "distinct") && isW(ts[3], "from")) {
        const v = lone(ts, 4);
        return v ? { out: true, vals: [v], nul: false } : null;
      }
    }
    return null;
  };
  const ts = unwrap(toks);
  // `… OR col IS NULL`: the values and NULL (in), or all but the values, NULL kept (out).
  let depth = 0;
  const ors = ts.flatMap((t, i) => ((depth += isP(t, "(") ? 1 : isP(t, ")") ? -1 : 0), depth === 0 && isW(t, "or") ? [i] : []));
  if (ors.length > 1) return null;
  if (!ors.length) return simple(ts);
  const [a, b] = [ts.slice(0, ors[0]), ts.slice(ors[0] + 1)];
  const isNull = (side: Tok[]) => {
    const p = simple(side);
    return !!p && !p.out && p.nul && !p.vals.length;
  };
  const rest = isNull(b) ? a : isNull(a) ? b : null;
  const p = rest && simple(rest);
  if (!p || !p.vals.length || p.out !== p.nul) return null;
  return { out: p.out, vals: p.vals, nul: !p.out };
}

/** The predicate as SQL; null when it keeps every row. A nullable column's exclusions keep its NULLs unless NULL is excluded too. */
function renderPred(id: string, p: Pred, nullable: boolean): string | null {
  const list = `(${p.vals.join(", ")})`;
  if (!p.out) {
    const base = !p.vals.length ? null : p.vals.length === 1 ? `${id} = ${p.vals[0]}` : `${id} IN ${list}`;
    if (!p.nul) return base;
    return base ? `(${base} OR ${id} IS NULL)` : `${id} IS NULL`;
  }
  const base = !p.vals.length ? null : p.vals.length === 1 ? `${id} <> ${p.vals[0]}` : `${id} NOT IN ${list}`;
  if (!base) return p.nul ? `${id} IS NOT NULL` : null;
  return p.nul || !nullable ? base : `(${base} OR ${id} IS NULL)`;
}

const uniq = (xs: string[]) => [...new Set(xs)];

/** keep: add to what the column keeps ("Filter by this"); exclude: drop from it ("Exclude this"); remove: take the
 *  values out of the column's predicate again (a kept value unkept, an excluded one allowed back). */
export type PickMode = "keep" | "exclude" | "remove";

/** Including what the predicate excludes takes it off the list; including anything else keeps just that. Excluding what
 *  it keeps takes it off; excluding all of it turns it around. Removing never turns it around: the last value gone, the
 *  predicate goes. */
function refine(p: Pred | null, vals: string[], nul: boolean, mode: PickMode): Pred | null {
  const left = (q: Pred) => (q.vals.length || q.nul ? q : null);
  const without = (q: Pred) => left({ out: q.out, vals: q.vals.filter((v) => !vals.includes(v)), nul: q.nul && !nul });
  if (mode === "remove") return p && without(p);
  if (mode === "keep") {
    if (!p) return { out: false, vals: uniq(vals), nul };
    if (!p.out) return { out: false, vals: uniq([...p.vals, ...vals]), nul: p.nul || nul };
    const hit = vals.some((v) => p.vals.includes(v)) || (nul && p.nul);
    return hit ? without(p) : { out: false, vals: uniq(vals), nul };
  }
  if (!p) return { out: true, vals: uniq(vals), nul };
  if (p.out) return { out: true, vals: uniq([...p.vals, ...vals]), nul: p.nul || nul };
  return without(p) ?? { out: true, vals: uniq(vals), nul };
}

/** The top-level conjuncts of a filter: their places in the text and their significant tokens. A filter with a top-level
 *  OR is one conjunct. The AND of BETWEEN … AND … and ANDs inside CASE do not split. */
function conjuncts(where: string, engine: Engine): { from: number; to: number; toks: Tok[] }[] {
  const toks = tokenize(where, engine).filter((t) => t.k !== "ws" && t.k !== "cm");
  if (!toks.length) return [];
  if (hasTopLevelOr(where, engine)) return [{ from: toks[0].from, to: toks[toks.length - 1].to, toks }];
  const out: { from: number; to: number; toks: Tok[] }[] = [];
  let cur: Tok[] = [];
  let [depth, cases, between] = [0, 0, false];
  for (const t of toks) {
    if (isP(t, "(")) depth++;
    else if (isP(t, ")")) depth--;
    else if (depth === 0 && isW(t, "case")) cases++;
    else if (depth === 0 && isW(t, "end")) cases--;
    else if (depth === 0 && cases === 0 && isW(t, "between")) between = true;
    else if (depth === 0 && cases === 0 && isW(t, "and")) {
      if (between) between = false;
      else {
        if (cur.length) out.push({ from: cur[0].from, to: cur[cur.length - 1].to, toks: cur });
        cur = [];
        continue;
      }
    }
    cur.push(t);
  }
  if (cur.length) out.push({ from: cur[0].from, to: cur[cur.length - 1].to, toks: cur });
  return out;
}

/** A column's place in a filter: the value spelling it compares with, and its predicate when the filter has one. */
function locate(engine: Engine, t: Table, where: string, col: string) {
  const c = t.columns.find((x) => x.name === col);
  if (!c || cellFilterBlocker(c)) return null;
  const val = (s: string) => valueLiteral(engine, c.kind, c.kind === "bool" && /^[01]$/.test(s) ? (s === "1" ? "true" : "false") : s);
  const nullable = c.nullable !== false;
  const parts = conjuncts(where, engine);
  for (let k = 0; k < parts.length; k++) {
    const p = parsePred(engine, parts[k].toks, col, val);
    if (!p) continue;
    // A NOT NULL column has no NULLs to exclude: `c <> 2` is just "all but 2".
    if (p.out && !nullable) p.nul = false;
    // The filter without this predicate (it takes its AND along).
    const rest = parts.length === 1 ? "" : (k === 0 ? where.slice(0, parts[0].from) + where.slice(parts[1].from) : where.slice(0, parts[k - 1].to) + where.slice(parts[k].to)).trim();
    return { val, nullable, p, at: parts[k], rest };
  }
  return { val, nullable, p: null, at: null, rest: where };
}

/** NULL stays null; anything else is the text the server printed. */
const textOf = (v: unknown) => (v == null ? null : typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v));

/**
 * What a column's predicate in the filter does to each value, for a list of values to pick from: "kept" (it is among
 * the values kept), "excluded" (among those excluded), or null (no predicate names it). `rest` is the filter without the
 * predicate: the rows whose values are worth listing, including the ones the predicate hides. Null for a column that
 * cannot be filtered by value.
 */
export function columnFilter(engine: Engine, t: Table, where: string, col: string): { active: boolean; rest: string; named: (string | null)[]; state: (v: unknown) => "kept" | "excluded" | null } | null {
  const l = locate(engine, t, where, col);
  if (!l) return null;
  const { p, val, rest } = l;
  // The values the predicate names, as text again (a literal that will not read back stays as written).
  const text = (sql: string) => literalAt(engine, tokenize(sql, engine).filter((x) => x.k !== "ws" && x.k !== "cm"), 0)?.text ?? sql;
  return {
    active: !!p,
    rest,
    named: p ? [...(p.nul ? [null] : []), ...p.vals.map(text)] : [],
    state: (v) => {
      if (!p) return null;
      const x = textOf(v);
      const named = x === null ? p.nul : p.vals.includes(val(x));
      return named ? (p.out ? "excluded" : "kept") : null;
    },
  };
}

/**
 * A filter with cell values kept ("Filter by this"), dropped ("Exclude this") or removed again on one column. The
 * column's existing predicate is rewritten in place (`c = 2` → `c IN (2, 3)`), so repeating a choice never adds a
 * second one; everything else in the filter stays exactly as written. NULL becomes IS NULL / IS NOT NULL. Unknown
 * columns, JSON, arrays and binary values leave the filter as it is.
 */
export function refineWhere(engine: Engine, t: Table, where: string, col: string, cells: unknown[], mode: PickMode): string {
  const l = locate(engine, t, where, col);
  if (!l || !cells.length || (mode === "remove" && !l.p)) return where;
  const texts = cells.map(textOf);
  const vals = uniq(texts.filter((x): x is string => x !== null).map(l.val));
  const next = refine(l.p, vals, texts.includes(null), mode);
  const sql = next && renderPred(quoteIdent(engine, col), next, l.nullable);
  if (!l.at) return sql ? combine(engine, where, sql) : where;
  return sql ? where.slice(0, l.at.from) + sql + where.slice(l.at.to) : l.rest;
}
