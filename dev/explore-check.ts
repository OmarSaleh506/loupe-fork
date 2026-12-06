// Explore column over SQL results (src/browse/profile.ts exploreRows, choiceTest): the figures worked out from loaded
// rows, the row tests clicks add, and the result columns they key on. Run: bun dev/explore-check.ts
import assert from "node:assert/strict";
import type { Column, Row } from "../src/data/model";
// profile.ts reaches settings.ts, which touches window and localStorage on load: stub them first, then import (a static
// import would run before the stubs).
const store = new Map<string, string>();
Object.assign(globalThis, {
  window: { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} },
  document: { documentElement: { dataset: {}, classList: { add() {}, remove() {} } } },
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
});
const { choiceLabel, choiceTest, exploreRows } = await import("../src/browse/profile");
const { resultTable, toRows, uniqueNames } = await import("../src/data/model");
const { parseJson } = await import("../src/lib/json");

const col = (name: string, kind: Column["kind"]): Column => ({ name, type: kind, kind });
const rowsOf = (name: string, vals: unknown[]): Row[] => vals.map((v, i) => ({ __key: `#${i}`, [name]: v }));
const keep = (c: Column, rows: Row[], choice: Parameters<typeof choiceTest>[1]) => rows.filter(choiceTest(c, choice)).map((r) => r[c.name]);

// Numbers: 1..8 and one far value. NTILE(4) over 9 values is 3,2,2,2: Q1 3, median 5, Q3 7, fences 3 ∓ 6 and 7 + 6.
const n = col("score", "int");
const nums = rowsOf("score", [5, 1, 100, 3, null, 2, 8, 4, 7, 6, null]);
const before = JSON.stringify(nums);
const dn = exploreRows(n, nums);
assert.equal(JSON.stringify(nums), before, "the loaded rows are not changed");
assert.deepEqual([dn.shape, dn.rows, dn.nulls, dn.distinct, dn.min, dn.max, dn.sampled], ["number", 11, 2, 9, "1", "100", false]);
assert.equal(Number(dn.avg), 136 / 9);
assert.deepEqual(dn.spread, { q1: "3", median: "5", q3: "7", outliers: 1, lowFence: "-3", highFence: "13" });
assert.equal(dn.bins.reduce((s, b) => s + b.n, 0), 9, "every non-NULL value falls in a bucket");
assert.deepEqual([dn.bins[0].lo, dn.bins.at(-1)!.hi, dn.bins.at(-1)!.n], ["1", "100", 1]);
assert.deepEqual(keep(n, nums, { kind: "outliers", low: dn.spread!.lowFence!, high: dn.spread!.highFence! }), [100]);
assert.deepEqual(dn.bins[0], { n: 5, lo: "1", hi: "5" });
assert.deepEqual(keep(n, nums, { kind: "range", lo: dn.bins[0].lo, hi: dn.bins[0].hi }), [5, 1, 3, 2, 4]);
// Integers also list their most frequent values; ties in value order.
assert.deepEqual(exploreRows(n, rowsOf("score", [2, 1, 2, 1, 3])).top, [{ value: "1", n: 2 }, { value: "2", n: 2 }, { value: "3", n: 1 }]);
// Fewer than four values leave some quartiles empty, as NTILE does: no spread is drawn and nothing is an outlier.
assert.deepEqual(exploreRows(n, rowsOf("score", [4])).spread, { q1: "4", median: null, q3: null, outliers: 0, lowFence: null, highFence: null });

// Exact decimals stay as the server wrote them.
const money = col("total", "num");
const dm = exploreRows(money, rowsOf("total", ["12345678901234567.25", "0.10", "3.5"]));
assert.deepEqual([dm.min, dm.max], ["0.10", "12345678901234567.25"]);
// The mean is summed exactly: two huge values that cancel leave the small ones (MySQL copy_lab.amount).
const dmean = exploreRows(money, rowsOf("total", ["12345678901234567890.123456789", "1.5", "-12345678901234567890.123456789", "2.5"]));
assert.equal(Number(dmean.avg), 1);
// Integer ties list by value, not as text.
assert.deepEqual(exploreRows(n, rowsOf("score", [10, 9, 100, 57, 57])).top.map((f) => f.value), ["57", "9", "10", "100"]);
// Money as PostgreSQL prints it; infinity is the least or greatest value but sits in no bucket.
const dmo = exploreRows(col("price", "money"), rowsOf("price", ["-$92,233,720,368,547,758.08", "$1,234,567.89", "$5.00"]));
assert.deepEqual([dmo.min, dmo.max, dmo.bins.reduce((s, x) => s + x.n, 0)], ["-$92,233,720,368,547,758.08", "$1,234,567.89", 3]);
const dinf = exploreRows(col("r", "num"), rowsOf("r", [1, 2, 3, 4, "Infinity", "NaN"]));
assert.deepEqual([dinf.min, dinf.max, dinf.bins.reduce((s, x) => s + x.n, 0), dinf.spread?.outliers], ["1", "Infinity", 4, 1]);
const dinfd = exploreRows(col("d", "date"), rowsOf("d", ["2026-01-01", "-infinity", "2026-02-01", "infinity"]));
assert.deepEqual([dinfd.shape, dinfd.min, dinfd.max, dinfd.bins.length], ["time", "-infinity", "infinity", 2]);

// Times: earliest and latest, buckets over time, a range keeps what lies in it. A time of day is listed as values.
const ts = col("at", "time");
const times = rowsOf("at", ["2026-10-28 10:00:00", "2026-10-01 00:00:00", "2026-10-28T09:00:00+03:00", null]);
const dt = exploreRows(ts, times);
assert.deepEqual([dt.shape, dt.min, dt.nulls, dt.spread], ["time", "2026-10-01 00:00:00", 1, null]);
assert.deepEqual(keep(ts, times, { kind: "range", lo: "2026-10-28 00:00:00", hi: "2026-10-29 00:00:00" }).length, 2);
const tod = exploreRows(ts, rowsOf("at", ["10:00:00", "10:00:00", "11:30:00"]));
assert.deepEqual([tod.shape, tod.bins.length, tod.top[0]], ["category", 0, { value: "10:00:00", n: 2 }]);

// Booleans: MySQL's 1/0 and PostgreSQL's true/false read alike; picking a value keeps exactly those rows.
const b = col("active", "bool");
const bools = rowsOf("active", [1, 0, true, false, true, null]);
const db = exploreRows(b, bools);
assert.deepEqual([db.shape, db.top, db.distinct], ["bool", [{ value: "true", n: 3 }, { value: "false", n: 2 }], 2]);
assert.deepEqual(keep(b, bools, { kind: "value", value: "true", exclude: false }), [1, true, true]);
// Excluding a value keeps the NULLs (counted apart); picking NULL keeps only those.
assert.deepEqual(keep(b, bools, { kind: "value", value: "true", exclude: true }), [0, false, null]);
assert.deepEqual(keep(b, bools, { kind: "value", value: null, exclude: false }), [null]);
assert.deepEqual(keep(b, bools, { kind: "value", value: null, exclude: true }).length, 5);

// JSON: value types (an exact big number is a number) and top-level keys; both filter.
const j = col("meta", "json");
const docs = rowsOf("meta", [parseJson('{"a":1,"b":[1]}'), parseJson('{"a":12345678901234567890}'), parseJson("[1,2]"), parseJson('"x"'), null]);
const dj = exploreRows(j, docs);
assert.deepEqual(dj.jsonTypes, [{ value: "object", n: 2 }, { value: "array", n: 1 }, { value: "string", n: 1 }]);
assert.deepEqual(dj.jsonKeys, [{ value: "a", n: 2 }, { value: "b", n: 1 }]);
assert.equal(keep(j, docs, { kind: "jsonType", type: "array" }).length, 1);
assert.equal(keep(j, docs, { kind: "jsonKey", key: "b" }).length, 1);

// Text: frequencies, distinct, every-value-once.
const t = col("status", "text");
const dtx = exploreRows(t, rowsOf("status", ["paid", "paid", "", "refunded", null]));
assert.deepEqual([dtx.shape, dtx.distinct, dtx.top[0], dtx.top.length], ["category", 3, { value: "paid", n: 2 }, 3]);

// Nothing but NULLs, and no rows at all.
const allNull = exploreRows(n, rowsOf("score", [null, null]));
assert.deepEqual([allNull.rows, allNull.nulls, allNull.distinct, allNull.bins, allNull.top, allNull.spread], [2, 2, 0, [], [], null]);
assert.deepEqual([exploreRows(t, []).rows, exploreRows(t, []).top], [0, []]);

// Steps combine with AND, and labels say what each keeps.
const multi: Row[] = [{ s: "a", v: 1 }, { s: "a", v: 9 }, { s: "b", v: 9 }].map((r, i) => ({ __key: `#${i}`, ...r }));
const tests = [choiceTest(col("s", "text"), { kind: "value", value: "a", exclude: false }), choiceTest(col("v", "int"), { kind: "range", lo: "5", hi: "9" })];
assert.deepEqual(multi.filter((r) => tests.every((f) => f(r))).map((r) => r.__key), ["#1"]);
assert.deepEqual(
  [choiceLabel("s", { kind: "value", value: "a", exclude: true }), choiceLabel("s", { kind: "value", value: null, exclude: true }), choiceLabel("v", { kind: "range", lo: "5", hi: "5" }), choiceLabel("m", { kind: "jsonKey", key: "a" })],
  ["s ≠ a", "s is not NULL", "v = 5", "m has “a”"],
);

// JOINs repeat names: every column keeps its values under a name of its own, even beside one really called "id (2)".
assert.deepEqual(uniqueNames([{ name: "id" }, { name: "id" }, { name: "id (2)" }, { name: "id" }]), ["id", "id (3)", "id (2)", "id (4)"]);
const cols = [{ name: "id", type: "int4", category: "int" as const, origin: null }, { name: "id", type: "text", category: "text" as const, origin: null }];
const joined = toRows(cols, [[1, "a"], [2, "a"]], null);
const rt = resultTable(cols);
assert.deepEqual(rt.columns.map((c) => [c.name, c.kind]), [["id", "int"], ["id (2)", "text"]]);
assert.deepEqual(exploreRows(rt.columns[1], joined).top, [{ value: "a", n: 2 }]);
assert.deepEqual([exploreRows(rt.columns[0], joined).min, exploreRows(rt.columns[0], joined).max], ["1", "2"]);

// The most rows a statement returns (50,000), quickly enough to open on a click.
const big = rowsOf("v", Array.from({ length: 50_000 }, (_, i) => (i % 97 === 0 ? null : (i * 7919) % 100_003)));
const t0 = performance.now();
const dbig = exploreRows(col("v", "int"), big);
const ms = performance.now() - t0;
assert.equal(dbig.rows - dbig.nulls, dbig.bins.reduce((s, x) => s + x.n, 0));
assert.ok(ms < 500, `50,000 rows took ${ms.toFixed(0)} ms`);

console.log(`explore-check: ok (50,000 rows in ${ms.toFixed(0)} ms)`);
