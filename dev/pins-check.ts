// Pinned tables (src/shell/pins.ts): per connection/database, by schema and name, order kept, saved. Run: bun dev/pins-check.ts
import assert from "node:assert/strict";
const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) } });
// pins.ts reads localStorage when it loads: stub it first, then import.
const { isPinned, movePin, pinKey, togglePin, usePins } = await import("../src/shell/pins");

const a = pinKey("c1", "app");
const b = pinKey("c1", "other");
// The same name in two schemas, and a name holding a dot, are different pins.
togglePin(a, { schema: "public", name: "users" });
togglePin(a, { schema: "audit", name: "users" });
togglePin(a, { schema: "public", name: "a.b" });
assert.ok(isPinned(a, { schema: "audit", name: "users" }));
assert.ok(!isPinned(a, { schema: "public.a", name: "b" }));
assert.ok(!isPinned(b, { schema: "public", name: "users" }), "pins belong to their connection and database");
// Reorder: moving down and up, out-of-range ends clamp, a bad index does nothing.
movePin(a, 0, 2);
assert.deepEqual(usePins.getState()[a].map((p) => `${p.schema}.${p.name}`), ["audit.users", "public.a.b", "public.users"]);
movePin(a, 2, -5);
assert.deepEqual(usePins.getState()[a].map((p) => p.schema + "." + p.name), ["public.users", "audit.users", "public.a.b"]);
movePin(a, 9, 0);
assert.equal(usePins.getState()[a].length, 3);
// Saved, and an unpinned last pin leaves no empty entry.
assert.deepEqual(JSON.parse(store.get("loupe.pins.v1")!)[a][0], { schema: "public", name: "users" });
for (const p of [...usePins.getState()[a]]) togglePin(a, p);
assert.equal(usePins.getState()[a], undefined);
assert.deepEqual(JSON.parse(store.get("loupe.pins.v1")!), {});
console.log("pins-check: ok");
