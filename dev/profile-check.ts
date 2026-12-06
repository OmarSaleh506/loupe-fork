// Column header profiles (src/browse/profile.ts profileOf): a Browse grid growing a page at a time is profiled from where
// it left off, and must read exactly what profile() reads over all its rows, an edited row and a quick-find subset included.
// Run: bun dev/profile-check.ts
import assert from "node:assert/strict";
import type { Column, Row } from "../src/data/model";
// profile.ts reaches settings.ts, which touches window and localStorage on load: stub them first (see explore-check.ts).
Object.assign(globalThis, {
  window: { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} },
  document: { documentElement: { dataset: {}, classList: { add() {}, remove() {} } } },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
});
const { profile, profileOf, profileStep, SYNC_ROWS, salientPaths } = await import("../src/browse/profile");

const col = (name: string, kind: Column["kind"], extra: Partial<Column> = {}): Column => ({ name, type: kind, kind, ...extra });
const cols = [col("n", "int"), col("id", "int", { pk: true }), col("t", "time"), col("s", "text"), col("e", "enum"), col("b", "bool"), col("j", "json"), col("a", "array")];
const all: Row[] = Array.from({ length: 1000 }, (_, i) => ({
  __key: String(i),
  n: i % 13 === 0 ? null : (i * 7919) % 500,
  id: i,
  t: new Date(1.7e12 + i * 6e7).toISOString(),
  s: i < 600 ? ["a", "b", "c"][i % 3] : `v${i}`, // categories, then too many: parts give way to distinct
  e: ["open", "done", null][i % 3],
  b: [true, false, 1, 0, null][i % 5],
  j: { k: i % 4, x: "same" },
  a: i % 6 ? [i % 2] : [],
}));

for (const c of cols) {
  let shown: Row[] = [];
  for (let at = 0; at < all.length; at += 200) {
    shown = [...shown, ...all.slice(at, at + 200)]; // Browse hands the grid a new copy per page
    assert.deepEqual(profileOf(c, shown.slice(), true), profile(c, shown), `${c.name}: grown to ${shown.length}`);
  }
  // An edit puts a new row object in place of the old one: that row is read again, not carried over.
  const edited = shown.slice();
  edited[5] = { ...edited[5], [c.name]: null };
  assert.deepEqual(profileOf(c, edited, true), profile(c, edited), `${c.name}: edited row`);
  const found = shown.filter((_, i) => i % 7 === 0);
  assert.deepEqual(profileOf(c, found, true), profile(c, found), `${c.name}: quick find`);
  assert.equal(profileOf(c, found, true), profileOf(c, found, false), `${c.name}: the same rows are not profiled twice`);
}

// A big result is profiled in slices (profileStep, a slice per deadline) and must read exactly what one full read does;
// a grid shown again mid-way carries on, and a finished profile is the one profileOf answers from then on.
const big: Row[] = Array.from({ length: SYNC_ROWS * 3 + 17 }, (_, i) => ({ ...all[i % all.length], __key: String(i), id: i }));
for (const c of cols) {
  assert.equal(profileOf(c, big, false), null, `${c.name}: too many rows for the render`);
  let p = null;
  let slices = 0;
  while (!(p = profileStep(c, big, false, 0))) slices++;
  assert.ok(slices > 3, `${c.name}: read in slices`);
  assert.deepEqual(p, profile(c, big), `${c.name}: sliced`);
  assert.equal(profileOf(c, big, false), p, `${c.name}: kept`);
}

// Salient JSON paths count "1" and 1 as different values, as their JSON text does.
const docs: Row[] = Array.from({ length: 10 }, (_, i) => ({ __key: String(i), d: { v: i % 2 ? "1" : 1, same: "x" } }));
assert.deepEqual(salientPaths(docs, "d"), [["v"]]);

console.log("profile-check: ok");
