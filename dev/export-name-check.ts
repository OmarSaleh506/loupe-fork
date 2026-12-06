// Suggested export file names (src/lib/export.ts exportName): title, then local time; nothing that is not a name.
// Run: bun dev/export-name-check.ts
import assert from "node:assert/strict";
import { exportName } from "../src/lib/export";

const at = new Date(2026, 10, 26, 11, 43, 0);
assert.equal(exportName("awards", at), "awards_2026-11-26_114300");
assert.equal(exportName("Query Title", at), "query-title_2026-11-26_114300");
assert.equal(exportName("Query 2 statement 3", at), "query-2-statement-3_2026-11-26_114300");
assert.equal(exportName("_bk_20261120_saif", at), "_bk_20261120_saif_2026-11-26_114300");
// Paths, quotes and punctuation never reach the file system; Arabic stays.
assert.equal(exportName("../etc/passwd", at), "etc-passwd_2026-11-26_114300");
assert.equal(exportName("a'b\"c;--d", at), "a-b-c-d_2026-11-26_114300");
assert.equal(exportName("اختبار الدفاع", at), "اختبار-الدفاع_2026-11-26_114300");
assert.equal(exportName("  ", at), "export_2026-11-26_114300");
assert.equal(exportName("x".repeat(100), at).length, 60 + 18);
console.log("export-name-check: ok");
