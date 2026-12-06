#!/bin/bash
# Write the complete third-party notices for a build to $1 (default: stdout): the hand-written
# THIRD_PARTY_NOTICES.md (curated notices, theme palettes), every npm package in the shipped frontend with its
# licence files, and every Rust crate in the app via cargo-about (src-tauri/about.toml). Run from a checkout with
# node_modules installed (`npm ci`). Needs: cargo install cargo-about --locked --features cli
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:-/dev/stdout}
{
  cat THIRD_PARTY_NOTICES.md
  echo
  node --input-type=module -e '
    import { execFileSync } from "node:child_process";
    import { readFileSync, readdirSync, statSync } from "node:fs";
    import { join } from "node:path";
    // Every production dependency, transitively: what Vite can put in the bundle.
    const lines = execFileSync("npm", ["ls", "--omit=dev", "--all", "--parseable", "--long"], { encoding: "utf8" })
      .trim().split("\n").slice(1);
    const seen = new Map();
    for (const l of lines) {
      const [dir, id] = l.split(":");
      if (id && !seen.has(id)) seen.set(id, dir);
    }
    console.log("# npm packages\n\nThe frontend bundles the packages below. Each licence is reproduced as the package ships it.\n");
    for (const [id, dir] of [...seen].sort(([a], [b]) => a.localeCompare(b))) {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      const files = readdirSync(dir).filter((f) => /^(licen[cs]e|notice|copying)/i.test(f) && statSync(join(dir, f)).isFile()).sort();
      const repo = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url ?? "";
      console.log(`## ${id}\n\nLicence: ${pkg.license ?? "see below"}${repo ? `. Source: ${repo.replace(/^git\+/, "")}` : ""}\n`);
      // No file to reproduce: fine for public-domain dedications (CC0, Unlicense); anything else needs a look.
      if (!files.length && !/^(CC0-1\.0|Unlicense)$/.test(pkg.license ?? "")) { console.error(`notices: ${id} ships no licence file`); process.exitCode = 1; }
      for (const f of files) console.log("```\n" + readFileSync(join(dir, f), "utf8").trim() + "\n```\n");
    }
  '
  (cd src-tauri && cargo about generate --locked --fail about.hbs)
} > "$out"
