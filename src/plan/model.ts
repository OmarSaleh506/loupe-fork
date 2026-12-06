// A normalized execution plan. Each engine's adapter (pg.ts, mysql.ts) maps its own plan into this shape, keeping the
// engine's own name for every operation: the same `op` on both engines means "the same family", never "the same code".
import type { Engine } from "../data/model";

/** Operation families the explanation engine knows. */
export type Op =
  | "table-scan" // PG Seq Scan · MySQL Table scan
  | "index-scan" // PG Index Scan · MySQL Index scan (whole index, in order)
  | "index-only-scan" // PG Index Only Scan
  | "index-lookup" // MySQL Index lookup (ref): every row with this key value
  | "unique-lookup" // MySQL Single-row index lookup (eq_ref/const)
  | "index-range" // MySQL Index range scan
  | "bitmap-index" // PG Bitmap Index Scan
  | "bitmap-heap" // PG Bitmap Heap Scan
  | "bitmap-combine" // PG BitmapAnd / BitmapOr
  | "nested-loop"
  | "hash-join"
  | "merge-join"
  | "hash" // the build side of a hash join
  | "sort"
  | "incremental-sort"
  | "aggregate"
  | "window"
  | "unique"
  | "limit"
  | "filter" // MySQL Filter (PostgreSQL attaches filters to the node that reads)
  | "materialize"
  | "memoize"
  | "temp-scan" // MySQL Table scan on <temporary>
  | "derived-scan" // PG CTE Scan, Subquery Scan, Function Scan, Values Scan
  | "gather" // PG Gather / Gather Merge (parallel workers)
  | "append" // unions, partitions
  | "modify" // PG ModifyTable (Insert/Update/Delete on …)
  | "result"
  | "other";

export interface Detail {
  label: string; // the engine's own words: "Filter", "Index Cond", "Sort Key", "Hash Cond", …
  text: string;
}

export interface PlanNode {
  id: number;
  depth: number;
  engine: Engine;
  /** The engine's own name for the operation: "Seq Scan", "Index lookup", "Nested loop inner join". */
  label: string;
  op: Op;
  table?: string; // as the plan names it (MySQL gives aliases)
  alias?: string;
  index?: string;
  joinType?: string; // Inner, Left, Semi, Anti, …
  strategy?: string; // aggregate: Plain, Sorted, Hashed, Mixed, temporary table
  /** Where the node sits under its parent: Outer/Inner (joins), InitPlan, SubPlan, Member, … */
  role?: string;
  details: Detail[];
  est: { rows?: number; cost?: number; startupCost?: number };
  /** Measured, per loop as the engine reports it (rows and times are averages over the loops). */
  act?: { rows: number; loops: number; firstMs?: number; lastMs?: number; never?: boolean };
  removed?: { filter?: number; joinFilter?: number; recheck?: number; index?: number };
  sort?: { method?: string; kb?: number; disk?: boolean; limit?: number };
  hash?: { batches?: number; originalBatches?: number; kb?: number };
  heapFetches?: number;
  buffers?: { hit: number; read: number; tempRead: number; tempWritten: number };
  workers?: { planned?: number; launched?: number };
  /** PostgreSQL processes that ran this node at the same time: the leader and its workers under a Gather, else 1. */
  processes: number;
  children: PlanNode[];
  /** This node exactly as the server described it (JSON without its children, or the TREE line). */
  raw: string;
}

export interface Plan {
  engine: Engine;
  measured: boolean;
  root: PlanNode;
  /** Every node, parents before children (ids are positions here). */
  nodes: PlanNode[];
  planningMs?: number;
  executionMs?: number;
  /** The statement explained, and the EXPLAIN that ran. */
  sql: string;
  statement: string;
  raw: string;
  ms: number;
}

/* Measures every view needs ------------------------------------------------------------------ */

/** Rows the node produced in total (actual rows are per loop). */
export const actualTotal = (n: PlanNode) => (n.act && !n.act.never ? n.act.rows * n.act.loops : 0);

/** Time spent in the node and below it, added up over all its loops and over all the processes that ran it (ms). Under
 *  a Gather, three processes busy for 10 ms each make 30 ms here: process time, not time on the clock. */
export const inclusiveMs = (n: PlanNode) => (n.act?.lastMs != null && !n.act.never ? n.act.lastMs * n.act.loops : undefined);

/** Time on the clock spent in the node and below it (ms). Parallel processes run at the same time, so their summed time
 *  is divided by their number: the average process's time, which is about the elapsed time when work is shared evenly. */
export const elapsedMs = (n: PlanNode) => {
  const t = inclusiveMs(n);
  return t == null ? undefined : t / n.processes;
};

/** Elapsed time in the node itself: its elapsed time less its children's (subqueries included: they run inside it).
 *  Never below zero (shared subplans and uneven parallel work can make the children's sum exceed the parent's). */
export function selfMs(n: PlanNode): number | undefined {
  const own = elapsedMs(n);
  if (own == null) return undefined;
  return Math.max(0, own - n.children.reduce((s, c) => s + (elapsedMs(c) ?? 0), 0));
}

/** The node reads a table itself. */
export const reads = (n: PlanNode) => !!n.table && ["table-scan", "index-scan", "index-only-scan", "index-lookup", "unique-lookup", "index-range", "bitmap-heap"].includes(n.op);

export function index(root: PlanNode): PlanNode[] {
  const out: PlanNode[] = [];
  const walk = (n: PlanNode, depth: number, processes: number) => {
    n.id = out.length;
    n.depth = depth;
    n.processes = processes;
    out.push(n);
    n.children.forEach((c) => walk(c, depth + 1, n.op === "gather" ? participants(n) : processes));
  };
  walk(root, 0, 1);
  return out;
}

/** Processes under a Gather: each runs the part below once per Gather run, so the child's loops say how many took part
 *  (the leader may not). Without measurements: the workers launched or planned, plus the leader. */
function participants(g: PlanNode): number {
  const c = g.children[0];
  if (g.act && !g.act.never && g.act.loops > 0 && c?.act && !c.act.never) return Math.max(1, c.act.loops / g.act.loops);
  return (g.workers?.launched ?? g.workers?.planned ?? 0) + 1;
}

/** Numbers as people read them: 12,345 · 1.2M · 0.33. */
export function num(n: number | undefined): string {
  if (n == null || !Number.isFinite(n)) return "–";
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, "")}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (a >= 100 || Number.isInteger(n)) return Math.round(n).toLocaleString("en-US");
  return n.toFixed(a >= 10 ? 1 : 2).replace(/\.?0+$/, "");
}

export function ms(n: number | undefined): string {
  if (n == null) return "–";
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)} s`;
  if (n >= 10) return `${Math.round(n)} ms`;
  if (n >= 1) return `${n.toFixed(1)} ms`;
  return `${n.toFixed(2)} ms`;
}
