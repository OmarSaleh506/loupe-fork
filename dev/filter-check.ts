// "Filter by this" / "Exclude this" from cells and the column's value list (src/sql/condition.ts refineWhere,
// columnFilter): the column's predicate is rewritten in place, repeated choices never add a second one, NULL is
// IS NULL / IS NOT NULL, the rest of the filter stays as written. Run: bun dev/filter-check.ts
import assert from "node:assert/strict";
import type { Column, Table } from "../src/data/model";
import { columnFilter, refineWhere, type PickMode } from "../src/sql/condition";

const col = (name: string, kind: Column["kind"], nullable = true, type: string = kind): Column => ({ name, type, kind, nullable });
const table: Table = {
  id: "public.exams",
  schema: "public",
  name: "exams",
  kind: "table",
  estimate: null,
  sizeBytes: null,
  pk: ["Id"],
  columns: [col("Id", "uuid", false), col("ExamType", "int", false), col("score", "int"), col("name", "text"), col("active", "bool"), col("at", "time"), col("meta", "json"), col("blob", "text", true, "varbinary(16)")],
  indexes: [],
  constraints: [],
  foreignKeys: [],
};

for (const engine of ["postgres", "mysql"] as const) {
  const q = (s: string) => (engine === "postgres" ? `"${s}"` : `\`${s}\``);
  const ET = q("ExamType");
  // Steps from the same starting filter, applied one after another: true excludes, false keeps, or a mode by name.
  const steps = (where: string, ...xs: [string, unknown[], boolean | PickMode][]) => xs.reduce((w, [c, v, m]) => refineWhere(engine, table, w, c, v, typeof m === "string" ? m : m ? "exclude" : "keep"), where);

  // Include: the first value is =, the next ones turn it into IN; a value already there is not added again.
  assert.equal(steps("", ["ExamType", [2], false]), `${ET} = 2`);
  assert.equal(steps("", ["ExamType", [2], false], ["ExamType", [3], false]), `${ET} IN (2, 3)`);
  assert.equal(steps("", ["ExamType", [2], false], ["ExamType", [3], false], ["ExamType", [2], false]), `${ET} IN (2, 3)`);
  assert.equal(steps("", ["ExamType", [3, 2, 3], false]), `${ET} IN (3, 2)`);
  // Exclude: <> then NOT IN. A NOT NULL column needs nothing for NULLs.
  assert.equal(steps("", ["ExamType", [2], true]), `${ET} <> 2`);
  assert.equal(steps("", ["ExamType", [2], true], ["ExamType", [3], true], ["ExamType", [3], true]), `${ET} NOT IN (2, 3)`);
  // A nullable column's exclusions keep its NULLs (NOT IN alone would drop them), until NULL is excluded too.
  assert.equal(steps("", ["score", [2], true]), "(score <> 2 OR score IS NULL)");
  assert.equal(steps("", ["score", [2], true], ["score", [3], true]), "(score NOT IN (2, 3) OR score IS NULL)");
  assert.equal(steps("", ["score", [2], true], ["score", [null], true]), "score <> 2");
  assert.equal(steps("", ["score", [null], true]), "score IS NOT NULL");
  assert.equal(steps("", ["score", [null], true], ["score", [2, 3], true]), "score NOT IN (2, 3)");
  // Including NULL: IS NULL, or with values, OR IS NULL.
  assert.equal(steps("", ["score", [null], false]), "score IS NULL");
  assert.equal(steps("", ["score", [1], false], ["score", [null], false]), "(score = 1 OR score IS NULL)");
  assert.equal(steps("", ["score", [1, null, 2], false]), "(score IN (1, 2) OR score IS NULL)");
  assert.equal(steps("", ["score", [1, null], false], ["score", [3], false]), "(score IN (1, 3) OR score IS NULL)");
  // Excluding what the predicate keeps takes it off; excluding all of it turns it around.
  assert.equal(steps("", ["ExamType", [2, 3], false], ["ExamType", [3], true]), `${ET} = 2`);
  assert.equal(steps("", ["ExamType", [2], false], ["ExamType", [2], true]), `${ET} <> 2`);
  assert.equal(steps("", ["score", [1, null], false], ["score", [null], true]), "score = 1");
  // Including something excluded takes it off the list; the last exclusion gone, the predicate goes.
  assert.equal(steps("", ["ExamType", [2, 3], true], ["ExamType", [3], false]), `${ET} <> 2`);
  assert.equal(steps("", ["ExamType", [2], true], ["ExamType", [2], false]), "");
  assert.equal(steps("", ["score", [null], true], ["score", [null], false]), "");
  // Including a value the exclusions do not name keeps just it.
  assert.equal(steps("", ["ExamType", [2], true], ["ExamType", [5], false]), `${ET} = 5`);

  // Other conditions stay exactly as written, wherever the column's predicate is; a dropped predicate takes its AND.
  assert.equal(steps("name like '%a%'", ["ExamType", [2], false]), `name like '%a%' AND ${ET} = 2`);
  assert.equal(steps(`name like '%a%' and ${ET} = 2 and score > 0`, ["ExamType", [3], false]), `name like '%a%' and ${ET} IN (2, 3) and score > 0`);
  assert.equal(steps(`${ET} <> 2 and score > 0`, ["ExamType", [2], false]), "score > 0");
  assert.equal(steps(`score > 0 AND ${ET} <> 2`, ["ExamType", [2], false]), "score > 0");
  // A top-level OR is parenthesised before the new condition is added; BETWEEN's AND does not split.
  assert.equal(steps("score = 1 or score = 2", ["name", ["x"], false]), "(score = 1 or score = 2) AND name = 'x'");
  assert.equal(steps("score between 1 and 5 and name = 'a'", ["name", ["b"], false]), "score between 1 and 5 and name IN ('a', 'b')");
  // A hand-written predicate in another shape is left alone: the new one is added beside it.
  assert.equal(steps("score + 0 = 2", ["score", [3], false]), "score + 0 = 2 AND score = 3");
  // Hand-written spellings of the same thing are understood: unquoted names as the engine folds them, != , ≠ of the filter bar.
  assert.equal(steps("SCORE in (1,2)", ["score", [3], false]), "score IN (1, 2, 3)");
  // PostgreSQL folds an unquoted ExamType to examtype: another column, not this one. MySQL ignores the case.
  assert.equal(steps("ExamType = 1", ["ExamType", [2], false]), engine === "mysql" ? `${ET} IN (1, 2)` : `ExamType = 1 AND ${ET} = 2`);
  assert.equal(steps("score != 4", ["score", [5], true]), "score NOT IN (4, 5)");
  const distinct = engine === "postgres" ? "score IS DISTINCT FROM 4" : "NOT (score <=> 4)";
  assert.equal(steps(distinct, ["score", [5], true]), "(score NOT IN (4, 5) OR score IS NULL)");
  assert.equal(steps("(score <> 4 OR score IS NULL)", ["score", [4], false]), "");

  // Strings, quotes, dates, booleans (MySQL's 1/0), negative numbers.
  assert.equal(steps("", ["name", ["O'Brien"], false], ["name", ["x"], false]), "name IN ('O''Brien', 'x')");
  assert.equal(steps("", ["at", ["2026-11-26 11:43:00.123456"], false]), "at = '2026-11-26 11:43:00.123456'");
  assert.equal(steps("", ["active", [1], false], ["active", [false], false]), "active IN (true, false)");
  assert.equal(steps("", ["score", [-3], false], ["score", [-3], false]), "score = -3");
  assert.equal(steps("", ["Id", ["0a1b"], false]), `${q("Id")} = '0a1b'`);
  // Backslashes: MySQL gets hex text (sql_mode never matters) and reads it back; PostgreSQL's standard strings keep them.
  const bs = steps("", ["name", ["a\\b"], false], ["name", ["a\\b"], false], ["name", ["c"], false]);
  assert.equal(bs, engine === "mysql" ? "name IN (_utf8mb4 X'615c62', 'c')" : "name IN ('a\\b', 'c')");
  assert.equal(steps("", ["name", ["عربي"], true], ["name", ["عربي"], true]), "(name <> 'عربي' OR name IS NULL)");

  // Unknown columns, JSON, binary, and no values leave the filter as it is.
  for (const c of ["nope", "meta", "blob"]) assert.equal(steps("score > 0", [c, ["x"], false]), "score > 0");
  assert.equal(steps("score > 0", ["score", [], false]), "score > 0");

  // The value list: values hidden by the current filter can be added, kept ones removed, without retyping anything.
  const flow = steps("score > 0", ["ExamType", [2], "keep"]);
  assert.equal(flow, `score > 0 AND ${ET} = 2`);
  assert.equal(steps(flow, ["ExamType", [3], "keep"]), `score > 0 AND ${ET} IN (2, 3)`);
  assert.equal(steps(flow, ["ExamType", [3], "keep"], ["ExamType", [2], "remove"]), `score > 0 AND ${ET} = 3`);
  assert.equal(steps(flow, ["ExamType", [2], "remove"]), "score > 0", "the last kept value removed clears the predicate");
  assert.equal(steps(`${ET} NOT IN (2, 3) AND score > 0`, ["ExamType", [3], "remove"]), `${ET} <> 2 AND score > 0`);
  assert.equal(steps("(score <> 4 OR score IS NULL)", ["score", [null], "exclude"], ["score", [null], "remove"]), "(score <> 4 OR score IS NULL)");
  assert.equal(steps("score > 0", ["ExamType", [2], "remove"]), "score > 0", "nothing to remove");
  // What the list shows for each value, and the rows it lists them from (the filter without the column's predicate).
  const kept = columnFilter(engine, table, `name = 'x' AND ${ET} IN (2, 3) AND score > 0`, "ExamType")!;
  assert.deepEqual([kept.active, kept.rest, kept.state(2), kept.state("3"), kept.state(1), kept.state(null)], [true, "name = 'x' AND score > 0", "kept", "kept", null, null]);
  const out = columnFilter(engine, table, "score NOT IN (1, 2)", "score")!;
  assert.deepEqual([out.rest, out.state(1), out.state(5), out.state(null)], ["", "excluded", null, "excluded"]);
  const none = columnFilter(engine, table, "score > 0", "ExamType")!;
  assert.deepEqual([none.active, none.rest, none.state(2)], [false, "score > 0", null]);
  assert.equal(columnFilter(engine, table, "", "meta"), null);
  assert.equal(columnFilter(engine, table, "active = true", "active")!.state(1), "kept", "MySQL's 1 reads as true");
  assert.deepEqual([kept.named, out.named, columnFilter(engine, table, "name IN ('O''Brien', 'x')", "name")!.named], [["2", "3"], [null, "1", "2"], ["O'Brien", "x"]]);
}

console.log("filter-check: ok");
