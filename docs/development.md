# Development

**Prerequisites:** macOS 13 or later, Rust (stable), Node.js with npm, Docker for the dev databases, and [Bun](https://bun.sh) for the checks.

```sh
npm install
npm run tauri dev       # the app, with Vite on http://localhost:1420
npm run build           # type-check and build the frontend
npm run tauri build -- --bundles app   # Loupe.app in src-tauri/target/release/bundle/macos
```

**Dev databases.** PostgreSQL 16 on `127.0.0.1:55442` and MySQL 8.4 on `127.0.0.1:53316`, seeded with synthetic data for every feature (user `loupe`, password `loupe-dev`, read only). The first start takes about a minute. [`dev/README.md`](../dev/README.md) lists every fixture.

```sh
docker compose -f dev/docker-compose.yml up -d
```

**Checks.** Unit tests, live tests against the dev databases (the schema-drift ones also need the extra containers described in `dev/README.md`), and the frontend checks, one per `dev/*-check.ts`:

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored --test-threads=1
npx tsc --noEmit -p .
for f in dev/*-check.ts; do bun "$f"; done
```

Debug builds keep their data apart from an installed Loupe and refuse to run outside `dev/sandbox.sh`, so development never touches your real connections or Keychain.

**App icon.** `src-tauri/icons/Loupe.icon` is the Icon Composer document (light and dark layers); `src-tauri/icons/build-catalog.sh` compiles it into the `Assets.car` every build ships. `icon.icns`, `icon.ico` and the PNGs beside it are the legacy and Windows sizes, with hand-tuned 16 and 32 px images. Brand marks, wordmarks and 2048 px masters are in [`brand/`](../brand/README.md).

**Releases** are signed with Developer ID, notarized and published here with one command; see [RELEASING.md](../RELEASING.md).

Before a pull request, read [CONTRIBUTING.md](../CONTRIBUTING.md).
