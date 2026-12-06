// MySQL: EXPLAIN FORMAT=TREE and EXPLAIN ANALYZE (8.0.16+) into the normalized plan. Each line is one iterator,
// indented four spaces per level under its parent, followed by "(cost=… rows=…)" and, when measured,
// "(actual time=first..last rows=… loops=…)" or "(never executed)".
import { index, type Detail, type Op, type Plan, type PlanNode } from "./model";

const unquote = (s: string) => s.replace(/`/g, "");

interface Shape {
  re: RegExp;
  op: Op;
  build?: (m: RegExpExecArray) => Partial<PlanNode>;
}

const cond = (label: string, text?: string): Detail[] => (text ? [{ label, text: unquote(text) }] : []);

// Order matters: the first pattern that matches names the iterator.
const SHAPES: Shape[] = [
  { re: /^Table scan on <temporary>/, op: "temp-scan" },
  { re: /^Table scan on (\S+)/, op: "table-scan", build: (m) => ({ table: unquote(m[1]) }) },
  { re: /^Single-row (covering )?index lookup on (\S+) using (\S+) \((.*)\)$/, op: "unique-lookup", build: (m) => ({ table: unquote(m[2]), index: unquote(m[3]), details: cond("Lookup", m[4]), strategy: m[1] ? "covering" : undefined }) },
  { re: /^(Covering )?[Ii]ndex lookup on (\S+) using (\S+) \((.*)\)$/, op: "index-lookup", build: (m) => ({ table: unquote(m[2]), index: unquote(m[3]), details: cond("Lookup", m[4]), strategy: m[1] ? "covering" : undefined }) },
  { re: /^(Covering )?[Ii]ndex range scan on (\S+) using (\S+?)(?: over (.*))?$/, op: "index-range", build: (m) => ({ table: unquote(m[2]), index: unquote(m[3]), details: cond("Range", m[4]), strategy: m[1] ? "covering" : undefined }) },
  { re: /^(Covering )?[Ii]ndex skip scan on (\S+) using (\S+?)(?: over (.*))?$/, op: "index-range", build: (m) => ({ table: unquote(m[2]), index: unquote(m[3]), details: cond("Range", m[4]), strategy: m[1] ? "covering" : "skip scan" }) },
  { re: /^(Covering )?[Ii]ndex scan on (\S+) using (\S+?)( \(reverse\))?$/, op: "index-scan", build: (m) => ({ table: unquote(m[2]), index: unquote(m[3]), strategy: m[1] ? "covering" : undefined }) },
  { re: /^Constant row from (\S+)/, op: "unique-lookup", build: (m) => ({ table: unquote(m[1]) }) },
  { re: /^Filter: (.*)$/, op: "filter", build: (m) => ({ details: cond("Filter", m[1]) }) },
  { re: /^Nested loop (inner|left|semi|anti|left anti|semijoin|antijoin)?\s*join/i, op: "nested-loop", build: (m) => ({ joinType: m[1] }) },
  { re: /^Nested loop (semijoin|antijoin)/i, op: "nested-loop", build: (m) => ({ joinType: m[1] }) },
  { re: /^(Inner|Left|Semi|Anti|Left anti|Outer)? ?hash ?(semi|anti)?join(?: \((.*)\))?/i, op: "hash-join", build: (m) => ({ joinType: m[1] ?? m[2], details: cond("Hash condition", m[3]) }) },
  { re: /^Hash$/, op: "hash" },
  { re: /^Sort( row IDs)?: (.*?)(?:, limit input to (\d+) row\(s\) per chunk)?$/, op: "sort", build: (m) => ({ details: cond("Sort key", m[2]), sort: m[3] ? { limit: Number(m[3]) } : undefined }) },
  { re: /^Aggregate using temporary table/, op: "aggregate", build: () => ({ strategy: "temporary table" }) },
  { re: /^Group aggregate(?: with rollup)?: (.*)$/, op: "aggregate", build: (m) => ({ strategy: "sorted", details: cond("Computes", m[1]) }) },
  { re: /^Aggregate: (.*)$/, op: "aggregate", build: (m) => ({ strategy: "plain", details: cond("Computes", m[1]) }) },
  { re: /^Group \(no aggregates\)/, op: "aggregate", build: () => ({ strategy: "sorted" }) },
  { re: /^Window (?:aggregate|multi-pass aggregate)/, op: "window" },
  { re: /^Remove duplicates/, op: "unique" },
  { re: /^Limit(?:\/Offset)?: (.*)$/, op: "limit", build: (m) => ({ details: cond("Limit", m[1]) }) },
  { re: /^Materialize(?: CTE (\S+))?/, op: "materialize", build: (m) => ({ details: cond("CTE", m[1]) }) },
  { re: /^Temporary table/, op: "materialize" },
  { re: /^(Union|Intersect|Except)/, op: "append" },
  { re: /^Append/, op: "append" },
  { re: /^Select #\d+ \((subquery|dependent subquery|uncacheable subquery)/, op: "other" },
  { re: /^(Rows fetched before execution|Zero rows|Stream results)/, op: "result" },
];

const NUM = String.raw`[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?`;
const ACTUAL = new RegExp(String.raw`\s*\(actual time=(${NUM})\.\.(${NUM}) rows=(${NUM}) loops=(${NUM})\)$`);
const COST = new RegExp(String.raw`\s*\(cost=(${NUM})(?:\.\.(${NUM}))? rows=(${NUM})\)$`);

/** Splits "(cost=1.2 rows=3) (actual time=0.1..0.2 rows=3 loops=1)" off the end of a line. */
function metrics(line: string): { head: string; est: PlanNode["est"]; act?: PlanNode["act"] } {
  let head = line;
  let act: PlanNode["act"];
  const a = ACTUAL.exec(head);
  if (a) {
    act = { firstMs: Number(a[1]), lastMs: Number(a[2]), rows: Number(a[3]), loops: Number(a[4]) };
    head = head.slice(0, a.index);
  } else if (/\s*\(never executed\)$/.test(head)) {
    act = { rows: 0, loops: 0, never: true };
    head = head.replace(/\s*\(never executed\)$/, "");
  }
  const est: PlanNode["est"] = {};
  const c = COST.exec(head);
  if (c) {
    est.cost = Number(c[2] ?? c[1]);
    if (c[2]) est.startupCost = Number(c[1]);
    est.rows = Number(c[3]);
    head = head.slice(0, c.index);
  }
  return { head: head.trim(), est, act };
}

export function readMysql(raw: string, sql: string, statement: string, measured: boolean, elapsed: number): Plan {
  const stack: PlanNode[] = [];
  let root: PlanNode | null = null;
  for (const line of raw.replace(/\\n/g, "\n").split("\n")) {
    const at = line.indexOf("-> ");
    if (at < 0) {
      // A condition with a line break inside it continues the previous iterator's text.
      const last = stack[stack.length - 1];
      if (last && line.trim()) last.raw += `\n${line}`;
      continue;
    }
    const depth = Math.round(at / 4);
    const { head, est, act } = metrics(line.slice(at + 3));
    const shape = SHAPES.map((s) => ({ s, m: s.re.exec(head) })).find((x) => x.m);
    const built = shape?.s.build?.(shape.m!) ?? {};
    const node: PlanNode = { id: 0, depth, engine: "mysql", label: shape?.s.op === "temp-scan" ? head : head.replace(/:.*$/, "").replace(/ \(.*$/, "").replace(/ on .*$/, ""), op: shape?.s.op ?? "other", details: [], est, act: measured ? act : undefined, children: [], raw: line.trim(), ...built, processes: 1 };
    if (node.op === "other" && !built.details) node.details = [{ label: "Operation", text: unquote(head) }];
    while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) {
      // MySQL lists a join's inputs in order: the first drives the loop or probes the hash table, the second is looked up or built.
      node.role = /^Select #\d+ \(/.test(head) ? "SubPlan" : parent.children.length === 0 ? "Outer" : "Inner";
      parent.children.push(node);
    } else if (!root) root = node;
    stack.push(node);
  }
  if (!root) throw new Error("MySQL returned a plan that cannot be read.");
  return { engine: "mysql", measured, root, nodes: index(root), executionMs: measured && root.act?.lastMs != null ? root.act.lastMs * root.act.loops : undefined, sql, statement, raw, ms: elapsed };
}
