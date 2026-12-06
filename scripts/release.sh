#!/bin/bash
# Build a distributable Loupe from one commit: universal (Apple Silicon + Intel), Developer ID signed with the
# hardened runtime, notarized, stapled, zipped. See RELEASING.md.
#
#   scripts/release.sh v0.13.1                         -> release/Loupe-0.13.1.zip and .sha256
#
#   SIGN_IDENTITY   codesign identity        (default "Developer ID Application: … (M49EW9S7D4)", found in the keychain)
#   NOTARY_PROFILE  notarytool keychain profile (default loupe-notary; `xcrun notarytool store-credentials loupe-notary`)
#                   "none" builds and signs without notarizing: a local dry run, never a release.
# Credentials stay in the keychain: nothing here reads, prints or exports them.
set -euo pipefail
ref=${1:?usage: scripts/release.sh <tag-or-commit>}
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
sha=$(git -C "$repo" rev-parse --verify "$ref^{commit}")
identity=${SIGN_IDENTITY:-$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: .*(M49EW9S7D4)\)"/\1/p' | head -1)}
[ -n "$identity" ] || { echo "No Developer ID Application identity for team M49EW9S7D4 in the keychain" >&2; exit 1; }
profile=${NOTARY_PROFILE:-loupe-notary}
out="$repo/release"

# A clean checkout of exactly that commit: no local edits, no stale build output.
tmp=$(mktemp -d "${TMPDIR:-/tmp}/loupe-release.XXXXXX")
work="$tmp/loupe"
git -C "$repo" worktree add --detach "$work" "$sha" >/dev/null
trap 'git -C "$repo" worktree remove --force "$work"; rm -rf "$tmp"' EXIT
cd "$work"
version=$(jq -r .version src-tauri/tauri.conf.json)
echo "Loupe $version from $sha, signed by $identity"

# No package lifecycle scripts on the signing Mac: the build needs none (only fsevents, the dev server's file watcher,
# has one), and a dependency's install script would otherwise run here with the keychain unlocked.
npm ci --ignore-scripts --no-audit --no-fund
export SOURCE_DATE_EPOCH=$(git log -1 --format=%ct "$sha")
# Keep build-machine paths (user name, checkout) out of the binary's panic locations.
export RUSTFLAGS="--remap-path-prefix=$HOME/.cargo=/cargo --remap-path-prefix=$work=/loupe"
unset CARGO_TARGET_DIR
# Built unsigned, then signed here: Tauri's signature carries no secure timestamp, which notarization requires.
npx tauri build --target universal-apple-darwin --bundles app
app="$work/src-tauri/target/universal-apple-darwin/release/bundle/macos/Loupe.app"
mkdir -p "$out"
# Every licence notice the app's npm packages and Rust crates require, inside the signed bundle and next to the zip.
scripts/notices.sh "$app/Contents/Resources/THIRD_PARTY_NOTICES.md"
cp "$app/Contents/Resources/THIRD_PARTY_NOTICES.md" "$out/THIRD_PARTY_NOTICES-$version.md"
# The identity migration helper (src-tauri/helper/identity-migrate.swift): signed with Loupe's identifier before 0.15.4,
# so the earlier Loupe's Keychain items open to it, and with the designated requirement in scripts/helper.dr: Loupe's
# identity, or this helper by the LoupeRole key of its embedded Info.plist. The items it copies open to those two only,
# never to an earlier Loupe. Signed first: the bundle's signature seals it.
helper="$app/Contents/Helpers/loupe-identity-migrate"
mkdir -p "$(dirname "$helper")"
for arch in arm64 x86_64; do
  swiftc -O -target "$arch-apple-macos13.0" -file-prefix-map "$work=/loupe" -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker src-tauri/helper/Info.plist src-tauri/helper/identity-migrate.swift -o "$tmp/helper-$arch"
done
lipo -create "$tmp/helper-arm64" "$tmp/helper-x86_64" -output "$helper"
codesign --force --options runtime --timestamp --sign "$identity" -i dev.loupe.prototype -r="$(cat scripts/helper.dr)" "$helper"
codesign --force --options runtime --timestamp --sign "$identity" "$app"

zip="$out/Loupe-$version.zip"
rm -f "$zip" "$zip.sha256" "$zip.commit"
if [ "$profile" != none ]; then
  ditto -c -k --keepParent "$app" "$tmp/notarize.zip"
  xcrun notarytool submit "$tmp/notarize.zip" --keychain-profile "$profile" --wait --timeout 1h --output-format json > "$tmp/notary.json"
  status=$(jq -r .status "$tmp/notary.json")
  if [ "$status" != Accepted ]; then
    echo "Notarization: $status" >&2
    xcrun notarytool log "$(jq -r .id "$tmp/notary.json")" --keychain-profile "$profile" >&2 || true
    exit 1
  fi
  echo "Notarized: submission $(jq -r .id "$tmp/notary.json")"
  xcrun stapler staple "$app"
else
  echo "NOTARY_PROFILE=none: not notarized, not for distribution" >&2
fi
ditto -c -k --keepParent "$app" "$zip"
(cd "$out" && shasum -a 256 "$(basename "$zip")" > "$(basename "$zip").sha256")
# The commit it was built from: publish.sh reuses a zip only for that commit.
echo "$sha" > "$zip.commit"
echo "$zip"
cat "$zip.sha256"
"$repo/scripts/verify.sh" "$zip"
