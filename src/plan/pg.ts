// PostgreSQL: EXPLAIN (FORMAT JSON) and EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) into the normalized plan.
import { index, type Detail, type Op, type Plan, type PlanNode } from "./model";

type J = Record<string, unknown>;

const OPS: Record<string, Op> = {
  "Seq Scan": "table-scan",
  "Parallel Seq Scan": "table-scan",
  "Index Scan": "index-scan",
  "Index Only Scan": "index-only-scan",
  "Bitmap Index Scan": "bitmap-index",
  "Bitmap Heap Scan": "bitmap-heap",
  BitmapAnd: "bitmap-combine",
  BitmapOr: "bitmap-combine",
  "Nested Loop": "nested-loop",
  "Hash Join": "hash-join",
  "Merge Join": "merge-join",
  Hash: "hash",
  Sort: "sort",
  "Incremental Sort": "incremental-sort",
  Aggregate: "aggregate",
  GroupAggregate: "aggregate",
  HashAggregate: "aggregate",
  Group: "aggregate",
  WindowAgg: "window",
  Unique: "unique",
  SetOp: "unique",
  Limit: "limit",
  Materialize: "materialize",
  Memoize: "memoize",
  "CTE Scan": "derived-scan",
  "Subquery Scan": "derived-scan",
  "Function Scan": "derived-scan",
  "Values Scan": "derived-scan",
  "WorkTable Scan": "derived-scan",
  "Table Function Scan": "derived-scan",
  Gather: "gather",
  "Gather Merge": "gather",
  Append: "append",
  "Merge Append": "append",
  "Recursive Union": "append",
  ModifyTable: "modify",
  Result: "result",
  ProjectSet: "result",
  LockRows: "other",
};

// The node's conditions and keys, in the order EXPLAIN prints them.
const DETAILS = ["Index Cond", "Recheck Cond", "Hash Cond", "Merge Cond", "Join Filter", "Filter", "Sort Key", "Presorted Key", "Group Key", "One-Time Filter", "Cache Key", "TID Cond", "Function Name", "CTE Name", "Subplan Name"];

const n = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

function node(j: J): PlanNode {
  const type = String(j["Node Type"] ?? "Unknown");
  const { Plans: _, ...own } = j;
  const details: Detail[] = [];
  for (const k of DETAILS) {
    const v = j[k];
    if (v == null) continue;
    details.push({ label: k, text: Array.isArray(v) ? v.join(", ") : String(v) });
  }
  if (j["Partial Mode"] && j["Partial Mode"] !== "Simple") details.push({ label: "Partial Mode", text: String(j["Partial Mode"]) });
  // EXPLAIN prints ModifyTable as "Update on t", Aggregate by its strategy.
  const strategy = j.Strategy as string | undefined;
  const label =
    type === "ModifyTable" ? `${j.Operation ?? "Modify"} on ${j["Relation Name"] ?? ""}`.trim()
    : type === "Aggregate" && strategy === "Hashed" ? "HashAggregate"
    : type === "Aggregate" && strategy === "Sorted" ? "GroupAggregate"
    : j["Parallel Aware"] === true && !type.startsWith("Parallel") ? `Parallel ${type}`
    : type;
  const loops = n(j["Actual Loops"]);
  const measured = loops != null;
  const out: PlanNode = {
    id: 0,
    depth: 0,
    processes: 1,
    engine: "postgres",
    label,
    op: OPS[type] ?? "other",
    table: (j["Relation Name"] as string) ?? undefined,
    alias: (j.Alias as string) ?? undefined,
    index: (j["Index Name"] as string) ?? undefined,
    joinType: (j["Join Type"] as string) ?? undefined,
    strategy,
    role: (j["Parent Relationship"] as string) ?? undefined,
    details,
    est: { rows: n(j["Plan Rows"]), cost: n(j["Total Cost"]), startupCost: n(j["Startup Cost"]) },
    act: measured ? { rows: n(j["Actual Rows"]) ?? 0, loops: loops!, firstMs: n(j["Actual Startup Time"]), lastMs: n(j["Actual Total Time"]), never: loops === 0 } : undefined,
    children: ((j.Plans as J[] | undefined) ?? []).map(node),
    raw: JSON.stringify(own, null, 2),
  };
  const removed = { filter: n(j["Rows Removed by Filter"]), joinFilter: n(j["Rows Removed by Join Filter"]), recheck: n(j["Rows Removed by Index Recheck"]) };
  if (Object.values(removed).some((v) => v != null)) out.removed = removed;
  // Parallel workers report their own sorts; one that spilled counts.
  const sorts = [j, ...((j.Workers as J[] | undefined) ?? [])].filter((w) => w["Sort Method"] || w["Sort Space Type"]);
  if (sorts.length) {
    const spilled = sorts.find((w) => w["Sort Space Type"] === "Disk" || /external/i.test(String(w["Sort Method"] ?? "")));
    const s = spilled ?? sorts[0];
    out.sort = { method: s["Sort Method"] as string, kb: n(s["Sort Space Used"]), disk: !!spilled };
  }
  if (j["Hash Batches"] != null) out.hash = { batches: n(j["Hash Batches"]), originalBatches: n(j["Original Hash Batches"]), kb: n(j["Peak Memory Usage"]) };
  if (j["Heap Fetches"] != null) out.heapFetches = n(j["Heap Fetches"]);
  if (j["Shared Hit Blocks"] != null) out.buffers = { hit: n(j["Shared Hit Blocks"]) ?? 0, read: n(j["Shared Read Blocks"]) ?? 0, tempRead: n(j["Temp Read Blocks"]) ?? 0, tempWritten: n(j["Temp Written Blocks"]) ?? 0 };
  if (j["Workers Planned"] != null) out.workers = { planned: n(j["Workers Planned"]), launched: n(j["Workers Launched"]) };
  return out;
}

export function readPg(raw: string, sql: string, statement: string, measured: boolean, elapsed: number): Plan {
  const doc = JSON.parse(raw) as unknown;
  const top = (Array.isArray(doc) ? doc[0] : doc) as J;
  if (!top || typeof top !== "object" || !top.Plan) throw new Error("PostgreSQL returned a plan that cannot be read.");
  const root = node(top.Plan as J);
  return { engine: "postgres", measured, root, nodes: index(root), planningMs: n(top["Planning Time"]), executionMs: n(top["Execution Time"]), sql, statement, raw, ms: elapsed };
}
