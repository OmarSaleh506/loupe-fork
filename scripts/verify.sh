#!/bin/bash
# Check a Loupe release archive the way a user's Mac will see it. Exits non-zero if any check fails.
#   scripts/verify.sh release/Loupe-0.13.1.zip      (Loupe-X.zip.sha256 next to it is compared when present)
set -uo pipefail
zip=${1:?usage: scripts/verify.sh Loupe-X.Y.Z.zip}
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/loupe-verify.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
fails=0
check() { local name=$1; shift; if out=$("$@" 2>&1); then echo "PASS $name"; else echo "FAIL $name"; echo "$out" | sed 's/^/     /' | head -8; fails=$((fails+1)); fi; }

if [ -f "$zip.sha256" ]; then
  check "sha256 matches $(basename "$zip").sha256" bash -c "cd '$(dirname "$zip")' && shasum -a 256 -c '$(basename "$zip").sha256'"
fi
echo "     sha256 $(shasum -a 256 "$zip" | cut -d' ' -f1)"
# Unpack as a download would arrive: quarantined.
ditto -x -k "$zip" "$tmp"
app="$tmp/Loupe.app"
xattr -w com.apple.quarantine "0081;$(printf %x "$(date +%s)");Safari;" "$app"
bin="$app/Contents/MacOS/loupe"
info=$(codesign -dvv "$app" 2>&1)

check "signature valid (deep, strict)" codesign --verify --deep --strict "$app"
check "identifier io.github.alidevs.loupe" grep -qx 'Identifier=io.github.alidevs.loupe' <<<"$info"
check "signed by Developer ID Application, team M49EW9S7D4" bash -c 'grep -q "^Authority=Developer ID Application: .*(M49EW9S7D4)" <<<"$1" && grep -qx "TeamIdentifier=M49EW9S7D4" <<<"$1"' _ "$info"
check "hardened runtime" grep -q 'flags=.*(runtime)' <<<"$info"
check "secure timestamp" grep -q '^Timestamp=' <<<"$info"
check "no entitlements" bash -c '[ -z "$(codesign -d --entitlements - --xml "$1" 2>/dev/null)" ]' _ "$app"
check "satisfies the requirement migrated Keychain items trust (scripts/helper.dr)" codesign -v -R="$(sed 's/^designated => //' "$here/helper.dr")" "$app"
# The identity migration helper: the earlier identifier (to read the earlier Loupe's items), the requirement its copies
# trust (scripts/helper.dr: Loupe, or the helper by its embedded Info.plist), and the same release properties as the app.
helper="$app/Contents/Helpers/loupe-identity-migrate"
hinfo=$(codesign -dvv "$helper" 2>&1)
check "helper: identifier dev.loupe.prototype, Developer ID team M49EW9S7D4" bash -c 'grep -qx "Identifier=dev.loupe.prototype" <<<"$1" && grep -q "^Authority=Developer ID Application: .*(M49EW9S7D4)" <<<"$1" && grep -qx "TeamIdentifier=M49EW9S7D4" <<<"$1"' _ "$hinfo"
check "helper: hardened runtime, secure timestamp" bash -c 'grep -q "flags=.*(runtime)" <<<"$1" && grep -q "^Timestamp=" <<<"$1"' _ "$hinfo"
check "helper: designated requirement = scripts/helper.dr, embedded Info.plist" bash -c '[ "$(codesign -d -r- "$1" 2>&1 | grep "^designated")" = "$(csreq -r "$2" -t)" ] && grep -qx "Info.plist entries=3" <<<"$3"' _ "$helper" "$here/helper.dr" "$hinfo"
check "helper: satisfies both requirements earlier Loupes' items trust (scripts/legacy.dr)" bash -c 'while read -r r; do codesign -v -R="$r" "$1" || exit 1; done < "$2"' _ "$helper" "$here/legacy.dr"
check "helper: universal, minimum macOS = LSMinimumSystemVersion" bash -c 'm=$(plutil -extract LSMinimumSystemVersion raw "$1/Contents/Info.plist"); a=$(lipo -archs "$2"); [[ $a == *arm64* && $a == *x86_64* ]] && for a in arm64 x86_64; do [ "$(vtool -arch $a -show-build "$2" | awk "/minos/{print \$2}")" = "$m" ] || exit 1; done' _ "$app" "$helper"
check "universal: arm64 + x86_64" bash -c 'a=$(lipo -archs "$1"); [[ $a == *arm64* && $a == *x86_64* ]]' _ "$bin"
check "binary minimum macOS = LSMinimumSystemVersion (each arch)" bash -c 'm=$(plutil -extract LSMinimumSystemVersion raw "$1/Contents/Info.plist"); for a in arm64 x86_64; do [ "$(vtool -arch $a -show-build "$1/Contents/MacOS/loupe" | awk "/minos/{print \$2}")" = "$m" ] || { echo "$a minos differs from $m"; exit 1; }; done' _ "$app"
check "notarization ticket stapled" xcrun stapler validate "$app"
check "Gatekeeper accepts (quarantined)" spctl --assess --type execute -vv "$app"
check "no build-machine paths" bash -c '! strings -n 6 "$1" "$2" | grep -q "/Users/"' _ "$bin" "$helper"
# Terms that must never ship (names of private projects, hosts): kept out of this public script, set by the release machine.
if [ -n "${LOUPE_PRIVATE_TERMS:-}" ]; then
  check "no private terms (binaries, resources)" bash -c '! grep -r -l -i -a -E "$2" "$1/Contents/MacOS" "$1/Contents/Helpers" "$1/Contents/Resources"' _ "$app" "$LOUPE_PRIVATE_TERMS"
else
  echo "SKIP no private terms (LOUPE_PRIVATE_TERMS not set)"
fi
check "licence notices bundled (npm + Rust)" bash -c 'f="$1/Contents/Resources/THIRD_PARTY_NOTICES.md"; grep -q "^# npm packages" "$f" && grep -q "^# Rust crates" "$f"' _ "$app"
plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist" | sed 's/^/     version /'
plutil -extract LSMinimumSystemVersion raw "$app/Contents/Info.plist" | sed 's/^/     minimum macOS /'
[ $fails -eq 0 ] && echo "All checks passed" || { echo "$fails check(s) failed"; exit 1; }
