// Toned text on its tint (banners, transaction bars, pills) and labels on warning / danger fills keep 4.5:1 in every
// theme variant (src/data/themes.ts toneInk, legible). The Default theme's literals live in base.css.
// Run: bun dev/tone-check.ts
import assert from "node:assert/strict";
import { FAMILIES, contrast, mix, tokens, toneBases } from "../src/data/themes";

for (const v of FAMILIES.flatMap((f) => f.variants)) {
  const t = tokens(v.r);
  const L = v.mode === "light";
  for (const [tone, a] of [["good", L ? 0.1 : 0.14], ["warn", L ? 0.13 : 0.14], ["bad", L ? 0.09 : 0.15]] as const)
    for (const base of toneBases(v.r)) {
      const r = contrast(t[`--${tone}-ink`], mix(v.r[tone], base, a));
      assert.ok(r >= 4.5, `${v.id} --${tone}-ink on its tint over ${base}: ${r.toFixed(2)}`);
    }
  for (const tone of ["warn", "bad"]) {
    const r = contrast(t[`--${tone}-fill`], t[`--${tone}-fg`]);
    assert.ok(r >= 4.5, `${v.id} --${tone}-fg on --${tone}-fill: ${r.toFixed(2)}`);
  }
}

// The Default theme (base.css): its literal inks on its own rgba tints.
const css = await Bun.file(new URL("../src/styles/base.css", import.meta.url)).text();
const block = (sel: string) => {
  const at = css.indexOf(`${sel} {`);
  const body = css.slice(at, css.indexOf("\n}", at));
  return (k: string) => body.match(new RegExp(`\\n\\s*--${k}:\\s*([^;]+);`))![1].trim();
};
const hex = (c: string) => {
  const m = c.match(/rgba?\(([^)]+)\)/);
  if (!m) return { h: c, a: 1 };
  const [r, g, b, a = "1"] = m[1].split(",").map((s) => s.trim());
  return { h: "#" + [r, g, b].map((n) => (+n).toString(16).padStart(2, "0")).join(""), a: +a };
};
for (const mode of ["light", "dark"] as const) {
  const v = block(`[data-theme="${mode}"]`);
  const r = { mode, fg: v("fg"), bg: v("bg"), bg1: v("bg-1"), bg4: v("bg-4"), elev: hex(v("elev")).h };
  for (const tone of ["good", "warn", "bad"]) {
    const tint = hex(v(`${tone}-bg`));
    for (const base of toneBases(r)) {
      const x = contrast(v(`${tone}-ink`), mix(tint.h, base, tint.a));
      assert.ok(x >= 4.5, `Default ${mode} --${tone}-ink on its tint over ${base}: ${x.toFixed(2)}`);
    }
  }
  for (const tone of ["warn", "bad"]) {
    const fill = v(`${tone}-fill`) === `var(--${tone})` ? v(tone) : v(`${tone}-fill`);
    const x = contrast(fill, v(`${tone}-fg`));
    assert.ok(x >= 4.5, `Default ${mode} --${tone}-fg on --${tone}-fill: ${x.toFixed(2)}`);
  }
}
console.log("tone-check: ok");
