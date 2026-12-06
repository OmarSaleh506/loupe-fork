// Checks the array editor's reading and writing of PostgreSQL array syntax (src/lib/pgarray.ts) on texts the server
// writes (dev/seed/arrays.pg.sql), and its element-by-element diff. Run: bun dev/pgarray-check.ts
import assert from "node:assert/strict";
import { listDiff, listOf, literalOf, parseLiteral, quoteElem, type Elem } from "../src/lib/pgarray";

const ok = (s: string) => {
  const p = parseLiteral(s);
  assert.ok(!("error" in p), `${s}: ${"error" in p ? p.error : ""}`);
  return p;
};
const bad = (s: string) => assert.ok("error" in parseLiteral(s), `${s} is refused`);

// The server's own text, read back exactly.
assert.deepEqual(ok("{lms_v2:admin:*,lms_v2:viewer}").value, ["lms_v2:admin:*", "lms_v2:viewer"]);
assert.deepEqual(ok('{colon:x,"quote \\"q\\"","comma, here","back\\\\slash","{brace}","NULL",""," padded ","عربي ✓",NULL}').value, ["colon:x", 'quote "q"', "comma, here", "back\\slash", "{brace}", "NULL", "", " padded ", "عربي ✓", null]);
assert.deepEqual(ok("{{1,2},{3,4}}"), { bounds: "", value: [["1", "2"], ["3", "4"]], dims: 2 });
assert.deepEqual(ok("{{NULL,1},{2,NULL}}").value, [[null, "1"], ["2", null]]);
assert.deepEqual(ok("[0:1]={zero,one}"), { bounds: "[0:1]=", value: ["zero", "one"], dims: 1 });
assert.deepEqual(ok("{}"), { bounds: "", value: [], dims: 1 });
assert.deepEqual(ok("{ a , b c ,null}").value, ["a", "b c", null], "spaces around elements are not part of them");
assert.deepEqual(ok(String.raw`{a\,b,\NULL}`).value, ["a,b", "NULL"], "an escaped NULL is text");
for (const s of ["", "a,b", "{a", "{a,}", "{,a}", "{{1,2},{3}}", "{{1},2}", '{"a}', "{a}x", "{a{b}", "{{}}"]) bad(s);

// Writing: what is read back is what was written, NULL and "NULL" and "" kept apart.
const awkward: Elem[] = ["lms_v2:admin:*", 'quote "q"', "comma, here", "back\\slash", "{brace}", "NULL", "null", "", " padded ", "عربي ✓", null, "a\nb"];
assert.deepEqual(ok(literalOf(awkward)).value, awkward);
assert.equal(literalOf(["lms_v2:admin:*", "lms_v2:viewer"]), "{lms_v2:admin:*,lms_v2:viewer}");
assert.equal(literalOf([[1, null], [3, 4]]), "{{1,NULL},{3,4}}");
assert.equal(literalOf("[0:1]={zero,one}"), "[0:1]={zero,one}");
assert.equal(quoteElem(""), '""');
assert.deepEqual(listOf([1, "2", null, true]), ["1", "2", null, "true"]);
assert.equal(listOf([[1]]), null, "a list cannot hold two dimensions");
assert.equal(listOf("[0:1]={a,b}"), null);

// The diff names each change once.
const kinds = (a: Elem[], b: Elem[]) => listDiff(a, b).map((s) => (s.t === "move" ? `move ${s.v} ${s.a}>${s.b}` : s.t === "change" ? `change ${s.from}>${s.v}` : `${s.t} ${s.v}`));
assert.deepEqual(kinds(["a", "b"], ["a", "b"]), ["same a", "same b"]);
assert.deepEqual(kinds(["a", "b"], ["a", "b", "c"]), ["same a", "same b", "add c"]);
assert.deepEqual(kinds(["a", "b", "c"], ["a", "c"]), ["same a", "del b", "same c"]);
assert.deepEqual(kinds(["a", "b", "c"], ["a", "x", "c"]), ["same a", "change b>x", "same c"]);
assert.deepEqual(kinds(["a", "b", "c"], ["c", "a", "b"]), ["move c 2>0", "same a", "same b"]);
assert.deepEqual(kinds(["a", null], ["a", "NULL"]), ["same a", "change null>NULL"], "SQL NULL and the text NULL differ");
assert.deepEqual(kinds([], []), []);
assert.deepEqual(kinds(["x"], []), ["del x"]);
console.log("pgarray: ok");
