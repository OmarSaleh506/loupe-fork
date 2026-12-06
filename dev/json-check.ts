// JSON cells keep every digit (src/lib/json.ts parseJson): a number a double cannot reproduce is held as its text. The
// plain JSON.parse fast path is taken only when no number needs that; this checks it gives exactly what the always-revive
// path gives, on random documents (exponents, -0, long digits, trailing zeros, tiny decimals, digits inside strings,
// escaped quotes) and on the edge cases by name. Run: bun dev/json-check.ts
import assert from "node:assert/strict";
import { parseJson } from "../src/lib/json";

const J = JSON as unknown as { rawJSON?: (t: string) => unknown };
assert.ok(J.rawJSON, "this runtime has no JSON.rawJSON: run with Bun");
const revived = (text: string) => JSON.parse(text, (_k, v, ctx?: { source?: string }) => (typeof v === "number" && ctx?.source !== undefined && String(v) !== ctx.source ? J.rawJSON!(ctx.source) : v));
// Raw numbers written as RAW:<text>, so a raw and a plain number of the same value never compare equal.
const shape = (v: unknown) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && "rawJSON" in x ? `RAW:${(x as { rawJSON: string }).rawJSON}` : x));
const same = (text: string) => {
  let a: string, b: string;
  try {
    a = shape(revived(text));
  } catch {
    a = "throws";
  }
  try {
    b = shape(parseJson(text));
  } catch {
    b = "throws";
  }
  assert.equal(b, a, text);
};

for (const t of ["-0", "0", "0.0", "1.50", "1e5", "1E-7", "9007199254740993", "9007199254740992", "123456789012345", "0.0000001", "0.000001", "1e+21", "100000000000000000000", "123456789.12345678", "[1,-0.5,2.675]", '{"a":"x 1.50 y","b":3}', '{"a":"q\\"1.50","b":2}', '{"a":"\\\\","b":1.0}', '{"a":"\\\\\\"","b":-0}', '{"id": "c4ca4238a0b923820dcc509a6f75849b", "n": 2}', '"1.50"', "[1,", "nope"]) same(t);

let seed = 11;
const r = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
const digits = (n: number) => Array.from({ length: n }, (_, i) => (i === 0 ? 1 + r(9) : r(10))).join("");
const num = () =>
  (r(4) ? "" : "-") +
  (r(5) ? digits(1 + r(r(3) ? 6 : 24)) : "0") +
  (r(2) ? "" : "." + (r(4) ? "" : "0".repeat(r(9))) + (r(3) ? digits(1 + r(18)) : "0") + (r(5) ? "" : "0".repeat(1 + r(3)))) +
  (r(6) ? "" : (r(2) ? "e" : "E") + ["", "+", "-"][r(3)] + (1 + r(30)));
const str = () => JSON.stringify(Array.from({ length: r(4) }, () => [num(), "c4ca4238a0b923820dcc509a6f75849b", "v1.0", 'q"1.50', "x\\", "1e5"][r(6)]).join(" "));
const val = (d: number): string => (d > 2 || r(3) === 0 ? (r(3) ? num() : str()) : r(2) ? `[${Array.from({ length: r(5) }, () => val(d + 1)).join(",")}]` : `{${Array.from({ length: r(5) }, (_, i) => `"k${i}": ${val(d + 1)}`).join(",")}}`);
for (let i = 0; i < 100_000; i++) same(val(0));
console.log("json-check: ok (100,000 documents)");
