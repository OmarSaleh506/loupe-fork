// Checks how Loupe MCP's dashboard changes are applied (src/dash/agent.ts): automatic layout, refusals of what the
// editor could not save (unknown settings and variables, dropdown cycles, overlaps, Production live refresh), and
// that small changes touch only what they name.
// Run: bun dev/dash-agent-check.ts
import assert from "node:assert/strict";

const store = new Map<string, string>();
Object.assign(globalThis, {
  window: { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} },
  document: { documentElement: { dataset: {}, classList: { add() {}, remove() {} } } },
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
});
const { apply } = await import("../src/dash/agent");

const ctx = { engine: "postgres" as const, production: false, connection: "c1", database: "app" };
const kpi = (t: string) => ({ title: t, viz: "kpi", sql: "select count(*) as n from t", y: "n" });
const line = (t: string) => ({ title: t, viz: "line", sql: "select d, n from t", x: "d", y: ["n"] });
const at = (d: { widgets: { at: object }[] }) => d.widgets.map((w) => w.at);
const refused = (f: () => unknown, re: RegExp) => assert.throws(f, (e: Error) => re.test(e.message));

// Four numbers share the first row, two charts the next; three numbers take a third each, a lone chart the row.
const a = apply("create", null, { name: "Ops", widgets: [kpi("a"), kpi("b"), kpi("c"), kpi("d"), line("e"), line("f")] }, ctx).dashboard;
assert.deepEqual(at(a), [
  { x: 0, y: 0, w: 3, h: 4 }, { x: 3, y: 0, w: 3, h: 4 }, { x: 6, y: 0, w: 3, h: 4 }, { x: 9, y: 0, w: 3, h: 4 },
  { x: 0, y: 4, w: 6, h: 8 }, { x: 6, y: 4, w: 6, h: 8 },
]);
const b = apply("create", null, { name: "B", widgets: [kpi("a"), kpi("b"), kpi("c"), line("e"), { title: "rows", viz: "table", sql: "select * from t" }] }, ctx).dashboard;
assert.deepEqual(at(b).map((x) => (x as { w: number }).w), [4, 4, 4, 12, 12]);
assert.equal(a.connection, "c1");
assert.equal(a.widgets[0].mapping, "manual");
assert.equal(apply("create", null, { name: "x", widgets: [{ viz: "table", sql: "select 1" }] }, ctx).dashboard.widgets[0].mapping, "auto");

// Refusals: what the editor would not save.
refused(() => apply("create", null, { name: "x", widgets: [{ viz: "kpi", sql: "select 1", colour: "red" }] }, ctx), /Unknown widget setting colour/);
refused(() => apply("create", null, { name: "x", widgets: [{ viz: "pie", sql: "select 1" }] }, ctx), /viz must be one of/);
refused(() => apply("create", null, { name: "x", widgets: [{ viz: "kpi", sql: "select * from t where u = :user" }] }, ctx), /:user, which no variable answers to/);
refused(() => apply("create", null, { name: "x", widgets: [{ viz: "kpi", sql: "" }] }, ctx), /needs sql/);
refused(() => apply("create", null, { name: "x", widgets: [{ ...kpi("a"), at: { x: 10, y: 0, w: 4 } }] }, ctx), /12 columns/);
refused(() => apply("create", null, { name: "x", refresh: { live: true, seconds: 60 } }, { ...ctx, production: true }), /Production dashboards never refresh/);
refused(() => apply("create", null, { name: "x", variables: [{ name: "a", type: "query", sql: "select v from t where x = :b" }, { name: "b", type: "query", sql: "select v from t where x = :a" }] }, ctx), /wait on each other/);
refused(() => apply("create", null, { name: "x", variables: [{ name: "r", type: "daterange", default: "fortnight" }] }, ctx), /preset/);

// A searchable SQL dropdown, a date range, and widgets that use them.
const v = apply(
  "create",
  null,
  {
    name: "Candidate",
    variables: [
      { name: "candidate", type: "query", valueKind: "text", sql: "select id as value, full_name as label from candidates where :search = '' or full_name ilike '%' || :search || '%' order by 2" },
      { name: "period", type: "daterange", default: "last90" },
    ],
    widgets: [{ ...kpi("n"), sql: "select count(*) as n from attempts where (:candidate is null or candidate_id = cast(:candidate as uuid)) and started_at >= :period_start and started_at < :period_end" }],
  },
  ctx,
).dashboard;
assert.equal(v.variables[0].label, "Candidate");
assert.equal(v.variables[1].default, "last90");

// Small changes touch only what they name; layout moves are checked for overlap; removing a used variable is refused.
const id = a.widgets[4].id;
const u = apply("update_widget", a, { widget: id, changes: { viz: "bar" } }, ctx);
assert.equal(u.dashboard.widgets[4].viz, "bar");
assert.deepEqual(u.dashboard.widgets[4].at, a.widgets[4].at);
assert.equal(u.dashboard.widgets[4].sql, a.widgets[4].sql);
const added = apply("add_widget", a, { widget: { viz: "table", sql: "select 1" } }, ctx).dashboard;
const moved = apply("update", a, { layout: [{ widget: id, x: 0, y: 12, w: 12, h: 10 }] }, ctx).dashboard;
assert.deepEqual(moved.widgets[4].at, { x: 0, y: 12, w: 12, h: 10 });
refused(() => apply("variables", v, { remove: ["candidate"] }, ctx), /:candidate, which no variable answers to/);
// A moved widget pushes the ones it now covers down; two moved onto each other are refused.
const pushed = apply("update", a, { layout: [{ widget: id, x: 0, y: 0 }] }, ctx).dashboard;
assert.deepEqual(pushed.widgets[0].at, { x: 0, y: 8, w: 3, h: 4 });
assert.deepEqual(pushed.widgets[5].at, { x: 6, y: 4, w: 6, h: 8 });
refused(() => apply("update", a, { layout: [{ widget: id, x: 0, y: 0 }, { widget: a.widgets[5].id, x: 3, y: 0 }] }, ctx), /would overlap/);
assert.deepEqual(added.widgets.at(-1)!.at, { x: 0, y: 12, w: 12, h: 9 });
const re = apply("update", a, { arrange: true, order: [a.widgets[5].id] }, ctx).dashboard;
assert.equal(re.widgets[0].id, a.widgets[5].id);
assert.equal(re.widgets[0].at.w, 12);

// A lone number keeps a compact width; one the agent sized keeps its size, and the others share what is left.
const lone = apply("create", null, { name: "L", widgets: [kpi("a"), line("b")] }, ctx).dashboard;
assert.deepEqual(at(lone), [{ x: 0, y: 0, w: 3, h: 4 }, { x: 0, y: 4, w: 12, h: 8 }]);
const sized = apply("create", null, { name: "S", widgets: [{ ...kpi("a"), at: { w: 6, h: 5 } }, kpi("b"), kpi("c")] }, ctx).dashboard;
assert.deepEqual(at(sized), [{ x: 0, y: 0, w: 6, h: 5 }, { x: 6, y: 0, w: 3, h: 4 }, { x: 9, y: 0, w: 3, h: 4 }]);
// A chart sized to the full row leaves no room beside it: the chart that was not sized takes the next row, never a zero-wide cell.
const full = apply("create", null, { name: "F", widgets: [{ ...line("a"), at: { w: 12, h: 9 } }, line("b")] }, ctx).dashboard;
assert.deepEqual(at(full), [{ x: 0, y: 0, w: 12, h: 9 }, { x: 0, y: 9, w: 12, h: 8 }]);
refused(() => apply("create", null, { name: "x", widgets: [{ ...line("a"), at: { w: 2 } }] }, ctx), /at.w must be a whole number from 3/);

// Without a preview: the backend is asked for the query's columns (read with PREPARE), then the mapping is inferred,
// or the widget is refused with what the query returns.
const col = (name: string, category: string, type = category) => ({ name, type, category, origin: null });
const kSql = "select count(*) as n from t";
const lSql = "select d, n from t";
const asked = apply("create", null, { name: "N", widgets: [{ viz: "kpi", sql: kSql }, { viz: "line", sql: lSql }] }, { ...ctx, columns: {} }) as { need: { sql: string }[] };
assert.deepEqual(asked.need.map((x) => x.sql), [kSql, lSql]);
const cols = { [kSql]: [col("n", "int", "int8")], [lSql]: [col("d", "date"), col("n", "int", "int8")] };
const inferred = apply("create", null, { name: "N", widgets: [{ viz: "kpi", sql: kSql }, { viz: "line", sql: lSql }] }, { ...ctx, columns: cols }).dashboard;
assert.deepEqual(inferred.widgets.map((w) => [w.x, w.y]), [[null, ["n"]], ["d", ["n"]]]);
refused(() => apply("create", null, { name: "N", widgets: [{ viz: "calendar", sql: kSql }] }, { ...ctx, columns: cols }), /Its query returns n \(num\)/);
refused(() => apply("create", null, { name: "N", widgets: [{ viz: "kpi", sql: kSql, y: "total" }] }, { ...ctx, columns: cols }), /no column total/);
refused(() => apply("create", null, { name: "N", widgets: [{ viz: "kpi", sql: kSql }] }, { ...ctx, columns: { [kSql]: { error: 'column "m" does not exist', kind: "db" } } }), /server refused the query/);
// Columns that cannot be read: a mapped widget still saves, an unmapped one is refused.
const down = { [kSql]: { error: "Not connected.", kind: "connection" } };
assert.equal(apply("create", null, { name: "N", widgets: [kpi("a")].map((w) => ({ ...w, sql: kSql })) }, { ...ctx, columns: down }).dashboard.widgets.length, 1);
refused(() => apply("create", null, { name: "N", widgets: [{ viz: "kpi", sql: kSql }] }, { ...ctx, columns: down }), /pass x and y/);
// Switching the visualization keeps what still fits; changing only the layout reads nothing.
const sw = apply("update_widget", inferred, { widget: inferred.widgets[1].id, changes: { viz: "bar" } }, { ...ctx, columns: cols }).dashboard;
assert.deepEqual([sw.widgets[1].viz, sw.widgets[1].x, sw.widgets[1].y], ["bar", "d", ["n"]]);
assert.ok("dashboard" in apply("update", inferred, { name: "Renamed" }, { ...ctx, columns: {} }));
console.log("dash-agent-check: ok");
