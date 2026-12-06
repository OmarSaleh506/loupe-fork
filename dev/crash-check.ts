// The crash report (src/shell/crashReport.ts) keeps only code-defined metadata: no message text, quoted or not, and
// no query strings, ever reaches the log or the crash screen. Run: bun dev/crash-check.ts
import assert from "node:assert/strict";
import { crashReport, crashSummary, type CrashReport } from "../src/shell/crashReport";

const SECRETS = ["hunter2", "s3cret", "a@b.c", "select", "users", "4111111111111111", "token=", "Bearer", "ali", "eyJhbGci"];
const clean = (r: CrashReport) => {
  const all = JSON.stringify(r) + crashSummary(r);
  for (const s of SECRETS) assert.ok(!all.includes(s), `leaked ${s}: ${all}`);
  return r;
};

// Quoted and unquoted values in the message (engines that start the stack with the message included).
const quoted = new TypeError(`Cannot read 'x' of "hunter2" near \`select * from users where email = 'a@b.c'\``);
const unquoted = new Error(`password hunter2 for ali, card 4111111111111111, token=eyJhbGciOiJIUzI1NiJ9 Bearer s3cret`);
for (const e of [quoted, unquoted]) {
  const r = clean(crashReport(e, "\n    at Grid (http://localhost:1420/src/browse/Grid.tsx:12:3)\n    at div\n    at BrowseView (http://localhost:1420/src/views/BrowseView.tsx?t=1&token=s3cret:4:1)"));
  assert.ok(r.kind === "TypeError" || r.kind === "Error");
  assert.deepEqual(r.components, ["Grid", "BrowseView"]);
  // Bun's own frames are file paths on this Mac (they name the user): not URLs, so not kept.
  assert.deepEqual(r.frames, []);
}
assert.equal(crashSummary(crashReport(quoted, "Grid@http://localhost:1420/src/browse/Grid.tsx:1:1\ndiv@unknown:0:0\nApp@tauri://localhost/assets/index-ab12.js:3:9")), "TypeError in Grid › App");

// WebKit frames: identifiers and paths only; query strings and anything with values in it go.
const e = new Error("x");
e.stack = [
  "render@tauri://localhost/assets/index-ab12.js?key=s3cret:10:20",
  "@http://localhost:1420/src/App.tsx:5:6",
  "removeChild@[native code]",
  "Error: password hunter2 for ali",
  "select * from users@http://evil/x.js:1:1",
].join("\n");
// The last line has text before its location: dropped whole, not trimmed into a frame.
assert.deepEqual(clean(crashReport(e)).frames, ["render@/assets/index-ab12.js:10:20", "?@/src/App.tsx:5:6", "removeChild@[native code]"]);

// A custom error name carrying data, React's minified errors (their args can be values), things that are not Errors.
const named = new Error("x");
named.name = "password hunter2";
assert.equal(clean(crashReport(named)).kind, "Error");
assert.equal(clean(crashReport(new Error("Minified React error #130; visit https://react.dev/errors/130?args[]=hunter2"))).kind, "Error (React #130)");
assert.equal(clean(crashReport("password=hunter2")).kind, "Thrown string");
assert.equal(clean(crashReport({ sql: "select * from users", password: "hunter2" })).kind, "Thrown object");
console.log("crash-check: ok");
