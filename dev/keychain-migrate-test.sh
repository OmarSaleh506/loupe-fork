#!/bin/bash
# Proof and failure audit of scripts/keychain-migrate.swift on disposable items (service dev.loupe.kctest*), never
# Loupe's own (dev.loupe.prototype, whose ACLs are compared before and after).
#
#   dev/keychain-migrate-test.sh [--login] "Apple Development: Name (ID)" ["Developer ID Application: Name (TEAM)"]
#
# Without --login: a throwaway keychain file with its own search list. With --login: the real login keychain, which
# also enforces partition lists (the throwaway file does not). The disposable items are purged at the end either way.
# Stand-ins, signed with the given identities:
#   OLD   identifier dev.loupe.kctest, Apple Development, default DR   = the installed Apple Development build
#   NEW   with a Developer ID identity: identifier dev.loupe.kctest, Developer ID, default DR = the Developer ID build
#         without one: identifier dev.loupe.kctest.v2, Apple Development (fails OLD's DR on the identifier instead)
#   TOOL  identifier dev.loupe.kctest, Apple Development, DR = scripts/loupe.dr with the test identifier(s)
#   ADHOC ad-hoc signed                                                 = any other program
set -euo pipefail
login=0; [ "${1:-}" = --login ] && { login=1; shift; }
dev=${1:?Apple Development identity}; devid=${2:-}
here=$(cd "$(dirname "$0")/.." && pwd)
dir=$(mktemp -d "${TMPDIR:-/tmp}/loupe-kc-test.XXXXXX")
S=dev.loupe.kctest
if [ $login = 1 ]; then
  kc="$HOME/Library/Keychains/login.keychain-db"; E=(env); sec() { security "$@"; }
else
  kc="$dir/test.keychain-db"; E=(env HOME="$dir" CFFIXED_USER_HOME="$dir")
  sec() { env HOME="$dir" CFFIXED_USER_HOME="$dir" security "$@"; }
  mkdir -p "$dir/Library/Preferences"
  sec create-keychain -p test "$kc"; sec set-keychain-settings "$kc"; sec unlock-keychain -p test "$kc"
  sec list-keychains -d user -s "$kc"; sec default-keychain -d user -s "$kc"
fi
run() { "${E[@]}" "$dir/$1" "${@:2}"; }
cleanup() {
  for s in $S $S.foreign; do run TOOL purge $s "$kc" >/dev/null 2>&1 || true; done
  [ $login = 1 ] || sec delete-keychain "$kc" 2>/dev/null || true
  rm -rf "$dir"
}
trap cleanup EXIT
# ACL fingerprint of Loupe's real items: must be identical after the test.
loupe_acl() { security dump-keychain -a "$HOME/Library/Keychains/login.keychain-db" 2>/dev/null | awk '/^keychain:/{if(f)print b; b=""; f=0} {b=b"\n"$0} /"svce"<blob>="dev.loupe.prototype"/{f=1} END{if(f)print b}' | grep -v -E 'cdat|mdat' | shasum -a 256 | cut -c1-16; }
before_acl=$(loupe_acl)

swiftc -O "$here/scripts/keychain-migrate.swift" -o "$dir/bin" 2>/dev/null
for n in OLD NEW TOOL ADHOC; do cp "$dir/bin" "$dir/$n"; done
tooldr=$(sed "s/identifier \"dev.loupe.prototype\"/identifier \"$S\"/" "$here/scripts/loupe.dr")
codesign -f -s "$dev" -i $S "$dir/OLD" 2>/dev/null
if [ -n "$devid" ]; then
  codesign -f -s "$devid" -o runtime --timestamp -i $S "$dir/NEW" 2>/dev/null; mode="real Developer ID"
else
  codesign -f -s "$dev" -i $S.v2 "$dir/NEW" 2>/dev/null; mode="identifier stand-in"
  tooldr=$(sed "s/identifier \"$S\"/(identifier \"$S\" or identifier \"$S.v2\")/" <<<"$tooldr")
fi
codesign -f -s "$dev" -i $S -r="$tooldr" "$dir/TOOL" 2>/dev/null
codesign -f -s - "$dir/ADHOC" 2>/dev/null
echo "keychain: $kc   NEW: $mode"
codesign -d -r- "$dir/NEW" 2>&1 | awk '/designated/{print "NEW DR: " substr($0, index($0,"=>")+3)}'
codesign -v -R="$(sed 's/^designated => //' <<<"$tooldr")" "$dir/NEW" && echo "PASS NEW satisfies TOOL's DR" || { echo "FAIL NEW does not satisfy TOOL's DR"; exit 1; }

expect() { # expect ok|denied NAME ACCOUNT [VALUE]
  local out; if out=$(run "$2" get $S "$3" "$kc" 2>&1); then
    [ "$1" = ok ] && [ "$out" = "${4:-}" ] && echo "PASS $2 reads $3" || { echo "FAIL $2 reads $3"; exit 1; }
  else
    [ "$1" = denied ] && echo "PASS $2 cannot read $3 (${out#get: })" || { echo "FAIL $2 cannot read $3: $out"; exit 1; }
  fi
}
acl() { sec dump-keychain -a "$kc" | awk -v a="\"acct\"<blob>=\"$1\"" '/^keychain:/{f=0} index($0,a){f=1} f&&/requirement|description: .*(teamid|cdhash|apple)/{sub(/^ +/,"");print "     " $0}'; }
fill() { for i in $(seq 1 35); do run OLD put $S "conn-$i" "secret-$i" "$kc"; done; run OLD put $S mcp-grants '{"enabled":true}' "$kc"; }
all_ok() { for i in $(seq 1 35); do expect ok "$1" "conn-$i" "secret-$i" >/dev/null; done; expect ok "$1" mcp-grants '{"enabled":true}' >/dev/null; echo "PASS $1 reads all 36 items"; }
count() { local n; n=$(run TOOL list $S "$kc"); [ "$n" = "$1 items" ] && echo "PASS $1 items (no duplicates, no leftover copies)" || { echo "FAIL count: $n"; exit 1; }; }

echo "== 1. an item the tool cannot read stops the run before any change"
run OLD put $S.foreign a one "$kc"; run ADHOC put $S.foreign b two "$kc"
out=$(run TOOL migrate $S.foreign "$kc" 2>&1) && { echo "FAIL migrated"; exit 1; } || echo "PASS refused: $out"
[ "$(run OLD get $S.foreign a "$kc")" = one ] && [ "$(acl a | grep -c 'leaf\[subject.CN\]')" = 1 ] && echo "PASS item a unchanged (value and ACL)"
run TOOL purge $S.foreign "$kc" >/dev/null

echo "== 2. Apple Development items, before"
fill; expect ok OLD conn-1 secret-1; expect denied NEW conn-1; expect denied NEW mcp-grants; expect denied ADHOC conn-1
echo "     ACL as Loupe 0.13.0 makes it:"; acl conn-1
run TOOL check $S "$kc" | sed 's/^/     /'

echo "== 3. interrupted runs, then a rerun finishes"
for at in copy:conn-3 delete:conn-7 recreate:conn-11; do
  out=$(KCM_FAIL_AT=$at run TOOL migrate $S "$kc" 2>&1) || true
  a=${at#*:}
  case $at in
    delete:*) expect denied OLD "$a" | sed 's/PASS/PASS (window)/' ;;  # gone until the rerun restores it from the copy
    *) expect ok OLD "$a" "secret-${a#conn-}" ;;
  esac
  [ "$(run TOOL get $S "$a.loupe-migrating" "$kc")" = "secret-${a#conn-}" ] && echo "PASS stopped after $at; the copy holds the secret"
  run TOOL migrate $S "$kc" | sed 's/^/     /'
  expect ok OLD "$a" "secret-${a#conn-}"; count 36
done

echo "== 4. after"
all_ok NEW; all_ok OLD; expect denied ADHOC conn-1
echo "     ACL of a migrated item:"; acl conn-1
run TOOL migrate $S "$kc" | sed 's/^/     rerun: /'; count 36; all_ok NEW
run NEW put $S conn-new fresh "$kc"; expect ok NEW conn-new fresh; count 37

if [ $login = 0 ]; then
  echo "== 5. the same service in a second keychain of the search list stops the run"
  kc2="$dir/other.keychain-db"; sec create-keychain -p test "$kc2"; sec unlock-keychain -p test "$kc2"
  sec list-keychains -d user -s "$kc" "$kc2"
  "${E[@]}" "$dir/OLD" put $S conn-1 other "$kc2"
  out=$(run TOOL migrate $S "$kc" 2>&1) && { echo "FAIL migrated"; exit 1; } || echo "PASS refused: ${out%%;*}"
  sec delete-keychain "$kc2"
fi

run TOOL purge $S "$kc" >/dev/null; count 0
[ "$(loupe_acl)" = "$before_acl" ] && echo "PASS Loupe's dev.loupe.prototype items unchanged (ACL fingerprint $before_acl)" || { echo "FAIL Loupe items changed"; exit 1; }
