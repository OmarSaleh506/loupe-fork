// Checks the cell editor's date and time handling (src/browse/temporal.ts) on the texts the databases really write,
// taken from the fixtures dev/seed/temporal.*.sql. Run: bun dev/temporal-check.ts
import assert from "node:assert/strict";
import { extraDigits, fromPicker, temporalOf, toPicker, withZone, zoneOf, type Temporal } from "../src/browse/temporal";

const t = (engine: string, type: string) => {
  const x = temporalOf(engine, type);
  assert.ok(x, `${engine} ${type} is a date or time type`);
  return x;
};

// What the catalog calls each type.
const pg = (type: string) => t("postgres", type);
const my = (type: string) => t("mysql", type);
for (const ty of ["integer", "text", "numeric(20,6)", "jsonb", "playground.lab_state", "bytea"]) assert.equal(temporalOf("postgres", ty), null, ty);
for (const ty of ["int", "varchar(40)", "decimal(20,6)", "json", "enum('a','b')"]) assert.equal(temporalOf("mysql", ty), null, ty);
assert.deepEqual([pg("date").base, pg("time without time zone").zoned, pg("time(3) with time zone").zoned, pg("timestamp without time zone").zoned, pg("timestamp(3) with time zone").digits, pg("interval year to month").base], ["date", false, true, false, 3, "interval"]);
assert.deepEqual([pg("timestamp with time zone").digits, pg("timestamp(0) without time zone").digits, my("datetime").digits, my("datetime(6)").digits, my("timestamp(3)").base, my("time(3)").digits, my("year").base, my("datetime generated").base], [6, 0, 0, 6, "stamp", 3, "year", "stamp"]);

// Every text a server wrote is accepted as it is (an untouched value must be able to stay), and an offset is
// refused where the type has none, so a time zone is never added to one that has none.
const accepted: [Temporal, string][] = [
  [pg("date"), "2026-10-28"], [pg("date"), "infinity"], [pg("date"), "-infinity"], [pg("date"), "0044-03-15 BC"], [pg("date"), "5874897-12-31"],
  [pg("time(3) without time zone"), "14:42:03.482"], [pg("time without time zone"), "24:00:00"], [pg("time without time zone"), "00:00:00"],
  [pg("time with time zone"), "14:42:03.482117+03"], [pg("time with time zone"), "12:34:56.789012-08:30"], [pg("time with time zone"), "24:00:00+14"], [pg("time with time zone"), "12:34:56+05:53:28"], [pg("time with time zone"), "00:00:00+00"],
  [pg("timestamp without time zone"), "2026-10-28 14:42:03.482117"], [pg("timestamp without time zone"), "infinity"], [pg("timestamp without time zone"), "0044-03-15 12:00:00 BC"], [pg("timestamp without time zone"), "294276-12-31 23:59:59.999999"],
  [pg("timestamp with time zone"), "2026-10-28 14:42:03.482117+03"], [pg("timestamp with time zone"), "0044-03-15 15:06:52+03:06:52 BC"], [pg("timestamp with time zone"), "1900-01-01 00:00:00+03:06:52"], [pg("timestamp with time zone"), "-infinity"], [pg("timestamp with time zone"), "2026-10-28T14:42:03Z"],
  [pg("interval"), "1 year 2 mons 3 days 04:05:06.789"], [pg("interval"), "-1 days +02:00:00"], [pg("interval"), "-178000000 years"], [pg("interval"), "00:00:00.000001"],
  [my("date"), "2026-10-28"], [my("date"), "0001-01-01"], [my("date"), "9999-12-31"], [my("date"), "0000-00-00"],
  [my("time(6)"), "838:59:59.000000"], [my("time"), "-838:59:59"], [my("time(3)"), "-00:00:01.500"], [my("time"), "00:00:00"],
  [my("datetime(6)"), "2026-10-28 14:42:03.482117"], [my("datetime"), "9999-12-31 23:59:59"], [my("datetime"), "2026-10-28"], [my("timestamp(3)"), "1970-01-01 00:00:01.000"],
  [my("year"), "2026"], [my("year"), "0000"], [my("year"), "2155"],
];
for (const [x, s] of accepted) assert.ok(x.ok(s), `${x.base} accepts ${s}`);
const refused: [Temporal, string][] = [
  [pg("timestamp without time zone"), "2026-10-28 14:42:03+03"], [pg("time without time zone"), "14:42:03+03"], [my("datetime"), "2026-10-28 14:42:03+03:00"], [my("timestamp"), "2026-10-28 14:42:03Z"],
  [pg("date"), "2026-10-28 14:42:03"], [my("date"), "2026-10-28 23:59:59"], [pg("timestamp with time zone"), "2026-10-28"], [pg("time with time zone"), "14:42:03+"], [pg("timestamp with time zone"), "2026-10-28 14:42:03+0"],
  [my("year"), "26"], [my("year"), "0"], [my("year"), "20266"], [my("time"), "1:2:3"], [pg("interval"), "  "], [pg("date"), ""],
];
for (const [x, s] of refused) assert.ok(!x.ok(s), `${x.base} refuses ${JSON.stringify(s)}`);

// The native control holds what it can; the rest is named, and the control is off.
const pick = (x: Temporal, s: string) => toPicker(x, s);
assert.deepEqual(pick(pg("date"), "2026-10-28"), { value: "2026-10-28" });
assert.deepEqual(pick(pg("date"), "0001-01-01"), { value: "0001-01-01" });
assert.deepEqual(pick(pg("date"), "infinity"), { why: "infinity" });
assert.deepEqual(pick(pg("date"), "-Infinity"), { why: "infinity" });
assert.deepEqual(pick(pg("date"), "0044-03-15 BC"), { why: "a BC date" });
assert.deepEqual(pick(pg("date"), "5874897-12-31"), { why: "a year past 9999" });
assert.deepEqual(pick(my("date"), "0000-00-00"), { why: "year 0000" });
assert.deepEqual(pick(pg("time without time zone"), "14:42:03.482117"), { value: "14:42:03" });
assert.deepEqual(pick(pg("time without time zone"), "14:42"), { value: "14:42:00" });
assert.deepEqual(pick(pg("time without time zone"), "24:00:00"), { why: "a time past 23:59:59" });
assert.deepEqual(pick(pg("time with time zone"), "12:34:56.789012-08:30"), { value: "12:34:56" });
assert.deepEqual(pick(my("time(6)"), "838:59:59.000000"), { why: "a time past 23:59:59" });
assert.deepEqual(pick(my("time"), "-838:59:59"), { why: "a negative time" });
assert.deepEqual(pick(my("time"), "09:05:00"), { value: "09:05:00" });
assert.deepEqual(pick(pg("timestamp with time zone"), "2026-10-28 14:42:03.482117+03"), { value: "2026-10-28T14:42:03" });
assert.deepEqual(pick(pg("timestamp with time zone"), "1900-01-01 00:00:00+03:06:52"), { value: "1900-01-01T00:00:00" });
assert.deepEqual(pick(pg("timestamp with time zone"), "0044-03-15 15:06:52+03:06:52 BC"), { why: "a BC date" });
assert.deepEqual(pick(pg("timestamp without time zone"), "294276-12-31 23:59:59.999999"), { why: "a year past 9999" });
assert.deepEqual(pick(pg("timestamp without time zone"), "infinity"), { why: "infinity" });
assert.deepEqual(pick(my("datetime(6)"), "2026-10-28 14:42:03.482117"), { value: "2026-10-28T14:42:03" });
assert.deepEqual(pick(my("datetime"), "2026-10-28"), { value: "" });
assert.deepEqual(pick(my("year"), "2026"), { value: "2026" });
assert.deepEqual(pick(my("year"), "0000"), { why: "year 0000" });
assert.deepEqual(pick(pg("interval"), "1 year"), { value: "" });
assert.deepEqual(pick(pg("timestamp with time zone"), ""), { value: "" });

// Changing the control changes only what it holds: the fraction, the offset, the separator and the era stay.
assert.equal(fromPicker(pg("timestamp with time zone"), "2026-10-28 14:42:03.482117+03", "2026-10-28T15:42:03"), "2026-10-28 15:42:03.482117+03");
assert.equal(fromPicker(pg("timestamp with time zone"), "2026-10-28 14:42:03.482117+05:30", "2027-01-01T00:00"), "2027-01-01 00:00:00.482117+05:30");
assert.equal(fromPicker(pg("timestamp without time zone"), "2026-10-28T14:42:03.5", "2026-10-29T14:42:03"), "2026-10-29T14:42:03.5");
assert.equal(fromPicker(pg("timestamp without time zone"), "", "2026-10-29T08:30"), "2026-10-29 08:30:00");
assert.equal(fromPicker(pg("timestamp with time zone"), "", "2026-10-29T08:30:15"), "2026-10-29 08:30:15");
assert.equal(fromPicker(my("datetime(6)"), "2026-10-28 14:42:03.482117", "2026-10-28T14:43:03"), "2026-10-28 14:43:03.482117");
assert.equal(fromPicker(my("datetime"), "2026-10-28 14:42:03+03", "2026-10-28T14:43:03"), "2026-10-28 14:43:03", "an offset is never carried into a type without one");
assert.equal(fromPicker(pg("time with time zone"), "12:34:56.789012-08:30", "13:00"), "13:00:00.789012-08:30");
assert.equal(fromPicker(pg("time without time zone"), "14:42:03.482117", "14:42:04"), "14:42:04.482117");
assert.equal(fromPicker(my("time(6)"), "14:42:03.482117", "09:05:00"), "09:05:00.482117");
assert.equal(fromPicker(pg("date"), "2026-10-28", "2027-02-03"), "2027-02-03");
assert.equal(fromPicker(my("year"), "2026", "1999"), "1999");
assert.equal(fromPicker(my("year"), "2026", "5"), "0005");
assert.equal(fromPicker(pg("date"), "2026-10-28", ""), null);
// Picking what is already there changes nothing, for every text the control can show.
for (const [x, s] of accepted) {
  const p = toPicker(x, s);
  if ("value" in p && p.value !== "" && x.base !== "interval" && /^\d{2}:\d{2}:\d{2}|:\d{2}[.+\-Z ]|:\d{2}$|^\d{4}$|^\d{4}-\d{2}-\d{2}$/.test(s)) assert.equal(fromPicker(x, s, p.value), s, `${x.base} ${s}`);
}

// The offset is its own part of the text.
assert.equal(zoneOf("2026-10-28 14:42:03.482117+03"), "+03");
assert.equal(zoneOf("0044-03-15 15:06:52+03:06:52 BC"), "+03:06:52");
assert.equal(zoneOf("12:34:56.789012-08:30"), "-08:30");
assert.equal(zoneOf("14:42:03Z"), "Z");
assert.equal(zoneOf("2026-10-28 14:42:03.482117"), "");
assert.equal(zoneOf("2026-10-28"), "");
assert.equal(zoneOf("2026-10-28 14:42:03+"), "+");
assert.equal(withZone("2026-10-28 14:42:03.482117+03", "+05:30"), "2026-10-28 14:42:03.482117+05:30");
assert.equal(withZone("2026-10-28 14:42:03.482117+03", ""), "2026-10-28 14:42:03.482117");
assert.equal(withZone("2026-10-28 14:42:03.482117", " -08 "), "2026-10-28 14:42:03.482117-08");
assert.equal(withZone("0044-03-15 15:06:52+03:06:52 BC", "Z"), "0044-03-15 15:06:52Z BC");
assert.equal(withZone("14:42:03", "+03"), "14:42:03+03");
assert.equal(withZone("", "+03"), "+03");

// Digits beyond the column's precision are the database's to round, and the person is told.
assert.equal(extraDigits(pg("timestamp(3) without time zone"), "2026-10-28 14:42:03.482117"), 3);
assert.equal(extraDigits(pg("timestamp(3) without time zone"), "2026-10-28 14:42:03.482"), 0);
assert.equal(extraDigits(pg("time without time zone"), "14:42:03.4821179"), 1);
assert.equal(extraDigits(my("datetime"), "2026-10-28 14:42:03.5"), 1);
assert.equal(extraDigits(my("datetime(6)"), "2026-10-28 14:42:03.482117"), 0);
assert.equal(extraDigits(my("time(3)"), "-838:59:59.0000"), 1);
assert.equal(extraDigits(pg("date"), "2026-10-28"), 0);
assert.equal(extraDigits(my("year"), "2026"), 0);

console.log("temporal: ok");
