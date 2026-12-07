# Releasing Loupe

Releases are built and signed on the maintainer's Mac and published to two repositories:

| Repository | Holds |
|---|---|
| `alidevs/loupe` | Source, and GitHub Releases `vX.Y.Z` with `Loupe-X.Y.Z.zip`, its `.sha256` and the build's complete `THIRD_PARTY_NOTICES-X.Y.Z.md`. |
| `alidevs/homebrew-tap` | `Casks/loupe.rb`. Users run `brew install --cask alidevs/tap/loupe`. |

Download URL, stable per version: `https://github.com/alidevs/loupe/releases/download/vX.Y.Z/Loupe-X.Y.Z.zip`.
Releases up to v0.15.1 were first published from `alidevs/loupe-releases`, now archived; its URLs keep working.

## One-time setup

1. **Developer ID Application certificate** for team M49EW9S7D4 (Account Holder creates it at developer.apple.com →
   Certificates, or Xcode → Settings → Accounts → Manage Certificates). It must be team M49EW9S7D4: Keychain items are
   partitioned by team, and `scripts/helper.dr` and `scripts/legacy.dr` name it.
2. **Notary credentials** in the keychain, never in files or env:
   `xcrun notarytool store-credentials loupe-notary --apple-id <id> --team-id M49EW9S7D4` (app-specific password), or
   `--key AuthKey_X.p8 --key-id … --issuer …` (App Store Connect API key; delete the .p8 afterwards).
3. **Rust toolchain**: nothing to do. `rust-toolchain.toml` pins the version and both macOS targets, and rustup
   installs them on first use, so local builds, CI and releases use the same compiler and Clippy.
4. **Private terms** (required by `scripts/publish.sh`): `LOUPE_PRIVATE_TERMS='name1|name2'` in the release
   environment makes `scripts/verify.sh` fail if any of those strings appears in the app's binary or resources. Keep the
   list outside the repository, e.g. one `LOUPE_PRIVATE_TERMS=…` line in `~/.config/loupe/release.env`, and run
   `env $(cat ~/.config/loupe/release.env) scripts/publish.sh …`.
5. **Identity.** Since 0.15.4 Loupe is `io.github.alidevs.loupe` (bundle identifier, Keychain service, data folder);
   up to 0.15.3 it was `dev.loupe.prototype`. `scripts/release.sh` builds the migration helper
   (`src-tauri/helper/identity-migrate.swift`) into `Contents/Helpers`, signed with the earlier identifier and the
   designated requirement in `scripts/helper.dr` (Loupe's identity, or the helper by the `LoupeRole` key of its
   embedded `src-tauri/helper/Info.plist`); `scripts/verify.sh` checks that it satisfies both requirements earlier
   items trust (`scripts/legacy.dr`) and that the app satisfies `scripts/helper.dr`. Keep shipping the helper: users may
   skip releases. Its proof on disposable items:
   ```sh
   dev/identity-migrate-test.sh "Developer ID Application: … (M49EW9S7D4)"           # throwaway keychain
   dev/identity-migrate-test.sh --login "Developer ID Application: … (M49EW9S7D4)"   # login keychain (partition lists)
   ```
   Crash recovery is tested with `LOUPE_TEST_ABORT=<point>` (`copied`, `data`, `webkit`, `keychain` in
   `src-tauri/src/identity.rs`; `save-legacy`, `save-grants`, `save-file`, `revoke-secret` in `src-tauri/src/mcp`).

## Each release

1. Bump the version (package.json, package-lock.json ×2, src-tauri/tauri.conf.json, src-tauri/Cargo.toml, Cargo.lock),
   run the checks, commit, tag `vX.Y.Z` (annotated) on the commit `main` ends at. Never move a published tag.
2. `scripts/publish.sh vX.Y.Z [notes.md]`: the whole release in one command. It stops unless the tag exists, carries
   that version and is `main`'s head, `main` fast-forwards `origin/main`, the release is not published yet, the cask
   downloads from `alidevs/loupe` and `LOUPE_PRIVATE_TERMS` is set; then
   - pushes `main`, so CI runs on the release commit while the artifact builds;
   - builds `release/Loupe-X.Y.Z.zip` + `.sha256` with `scripts/release.sh` (clean worktree of the tag, universal,
     Developer ID, hardened runtime, notarized, stapled, every `scripts/verify.sh` check passing), or reuses that zip
     when it was built from the same commit (`Loupe-X.Y.Z.zip.commit`) and verifies;
   - waits for CI to pass on that commit, and only then pushes the tag: a failing commit never gets a published tag;
   - creates GitHub Release `vX.Y.Z` on that tag with the zip, `.sha256` and notices (Latest), then downloads it back
     and verifies it again;
   - sets `version` and `sha256` in `homebrew-tap/Casks/loupe.rb`, commits, pushes;
   - runs `brew style` and `brew audit --cask --strict --online alidevs/tap/loupe` (Homebrew 7 loads third-party
     casks only once trusted; `brew install` of the full name trusts it for users).
   `scripts/release.sh vX.Y.Z` alone builds and verifies without publishing (`NOTARY_PROFILE=none`: not notarized, a
   local dry run).
3. Check as a user: `brew update && brew upgrade --cask loupe` (or `brew install --cask alidevs/tap/loupe`), launch.

`brew uninstall --cask loupe` removes only the app; `zap` removes settings and history (both identities' folders) but
never Keychain items.
Never `--no-quarantine`, never ask users to bypass Gatekeeper: a release that Gatekeeper refuses is not published.
