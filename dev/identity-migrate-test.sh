#!/bin/bash
# Proof and failure audit of the identity migration helper (src-tauri/helper/identity-migrate.swift) on disposable
# services, never Loupe's own items.
#
#   dev/identity-migrate-test.sh [--login] "Developer ID Application: Name (TEAM)"
#
# Without --login: a throwaway keychain file. With --login: the real login keychain, which also enforces partition
# lists (a throwaway file does not); the disposable items are purged at the end either way. Stand-ins, all signed with
# the given Developer ID:
#   OLD     identifier $OLD, default DR                         = an earlier Loupe as users have it (0.15.1-0.15.3)
#   OLDR    identifier $OLD, DR = scripts/legacy.dr line 2      = the maintainer's items, moved to that DR in 0.15.1
#   NEW     identifier $NEW, default DR                         = Loupe 0.15.4
#   HELPER  identifier $OLD, DR = scripts/helper.dr             = the helper as release.sh signs it (embedded Info.plist)
#   ADHOC   ad-hoc signed                                        = any other program
set -euo pipefail
login=0; [ "${1:-}" = --login ] && { login=1; shift; }
devid=${1:?Developer ID Application identity}
here=$(cd "$(dirname "$0")/.." && pwd)
dir=$(mktemp -d "${TMPDIR:-/tmp}/loupe-idm-test.XXXXXX")
OLD=dev.loupe.idtest.old NEW=dev.loupe.idtest.new
if [ $login = 1 ]; then
  kc="$HOME/Library/Keychains/login.keychain-db"; sec() { security "$@"; }
else
  kc="$dir/test.keychain-db"
  sec() { env HOME="$dir" CFFIXED_USER_HOME="$dir" security "$@"; }
  mkdir -p "$dir/Library/Preferences"
  sec create-keychain -p test "$kc"; sec set-keychain-settings "$kc"; sec unlock-keychain -p test "$kc"
fi
export PROBE_KEYCHAIN="$kc" PROBE_OLD=$OLD PROBE_NEW=$NEW
run() { "$dir/$1" "${@:2}"; }
cleanup() {
  for s in $OLD $NEW; do run ADHOC purge $s >/dev/null 2>&1 || true; done
  [ $login = 1 ] || sec delete-keychain "$kc" 2>/dev/null || true
  rm -rf "$dir"
}
trap cleanup EXIT
fail() { echo "FAIL $*"; exit 1; }
pass() { echo "PASS $*"; }

# A minimal Keychain client: put/get with prompts off, purge by reference (works whatever the item's ACL).
cat > "$dir/client.swift" <<'SWIFT'
import Foundation
import Security
let a = CommandLine.arguments
SecKeychainSetUserInteractionAllowed(false)
var kc: SecKeychain?
SecKeychainOpen(ProcessInfo.processInfo.environment["PROBE_KEYCHAIN"]!, &kc)
func q(_ s: String, _ acct: String? = nil) -> [String: Any] {
    var d: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: s, kSecMatchSearchList as String: [kc!]]
    if let acct { d[kSecAttrAccount as String] = acct }
    return d
}
switch a[1] {
case "put":
    let s = SecItemAdd([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: a[2], kSecAttrAccount as String: a[3],
                        kSecValueData as String: a[4].data(using: .utf8)!, kSecUseKeychain as String: kc!] as CFDictionary, nil)
    exit(s == errSecSuccess ? 0 : 1)
case "get":
    var d = q(a[2], a[3]); d[kSecReturnData as String] = true
    var out: CFTypeRef?
    let s = SecItemCopyMatching(d as CFDictionary, &out)
    if s == errSecSuccess { print(String(decoding: out as! Data, as: UTF8.self)) } else { print(s); exit(1) }
case "purge":
    var d = q(a[2]); d[kSecMatchLimit as String] = kSecMatchLimitAll; d[kSecReturnRef as String] = true
    var out: CFTypeRef?
    if SecItemCopyMatching(d as CFDictionary, &out) == errSecSuccess { for r in out as! [SecKeychainItem] { SecKeychainItemDelete(r) } }
default: exit(64)
}
SWIFT
swiftc -O "$dir/client.swift" -o "$dir/client" 2>/dev/null
swiftc -O -D PROBE -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$here/src-tauri/helper/Info.plist" "$here/src-tauri/helper/identity-migrate.swift" -o "$dir/HELPER" 2>/dev/null
for n in OLD OLDR NEW ADHOC; do cp "$dir/client" "$dir/$n"; done
newdr=$(sed "s/identifier \"io.github.alidevs.loupe\"/identifier \"$NEW\"/; s/identifier \"dev.loupe.prototype\"/identifier \"$OLD\"/" "$here/scripts/helper.dr")
oldr=$(sed -n 2p "$here/scripts/legacy.dr" | sed "s/identifier \"dev.loupe.prototype\"/identifier \"$OLD\"/")
sign() { codesign -f -s "$devid" -o runtime --timestamp=none "$@" 2>/dev/null; }
sign -i $OLD "$dir/OLD"; sign -i $OLD -r="designated => $oldr" "$dir/OLDR"; sign -i $NEW "$dir/NEW"
sign -i $OLD -r="$newdr" "$dir/HELPER"
codesign -f -s - "$dir/ADHOC" 2>/dev/null
echo "keychain: $kc"

echo "== 0. signatures"
codesign -d -r- "$dir/HELPER" 2>&1 | awk '/designated/{print "     HELPER DR: " substr($0, index($0,"=>")+3)}'
codesign --verify --strict "$dir/HELPER" 2>&1 && codesign -v -R="${newdr#designated => }" "$dir/HELPER" && pass "HELPER valid (strict) and satisfies its own DR (by its embedded Info.plist)" || fail "HELPER signature"
codesign -v -R="${newdr#designated => }" "$dir/NEW" && pass "NEW satisfies HELPER's DR" || fail "NEW does not satisfy HELPER's DR"
for who in OLD OLDR; do codesign -v -R="${newdr#designated => }" "$dir/$who" 2>/dev/null && fail "$who satisfies HELPER's DR" || pass "$who (an earlier Loupe) does not satisfy HELPER's DR: new items will not open to it"; done
while read -r r; do
  r=$(sed "s/identifier \"dev.loupe.prototype\"/identifier \"$OLD\"/" <<<"$r")
  codesign -v -R="$r" "$dir/HELPER" && pass "HELPER satisfies legacy DR: ${r:0:60}…" || fail "HELPER legacy DR $r"
done < "$here/scripts/legacy.dr"

expect() { # expect ok|denied NAME SERVICE ACCOUNT [VALUE]
  local out; if out=$(run "$2" get "$3" "$4" 2>&1); then
    [ "$1" = ok ] && [ "$out" = "${5:-}" ] || fail "$2 reads $3/$4 ($out)"
  else
    [ "$1" = denied ] || fail "$2 cannot read $3/$4: $out"
  fi
}
fingerprint() { sec dump-keychain -a "$kc" 2>/dev/null | awk -v s="\"svce\"<blob>=\"$1\"" '/^keychain:/{if(f)print b; b=""; f=0} {b=b"\n"$0} index($0,s){f=1} END{if(f)print b}' | grep -vE 'cdat|mdat' | shasum -a 256 | cut -c1-16; }

echo "== 1. old items as earlier Loupes made them"
for i in $(seq 1 20); do run OLD put $OLD conn-$i secret-$i; done
for i in $(seq 21 30); do run OLDR put $OLD conn-$i secret-$i; done
run OLD put $OLD mcp-grants '{"enabled":true}'
run OLD put $OLD mcp-client.c1 client-secret
run ADHOC put $OLD conn-x foreign                 # not Loupe's: the helper must not get it silently
run NEW put $NEW conn-5 newer                     # the new Loupe already saved conn-5: never overwritten
expect denied NEW $OLD conn-1; expect denied NEW $OLD conn-25; expect denied NEW $OLD mcp-grants
pass "NEW cannot read old items (the problem the helper solves)"
old_fp=$(fingerprint $OLD)

echo "== 2. arguments and malformed input are refused before anything is read"
accounts=$( (seq -f 'conn-%g' 1 30; echo conn-x; echo mcp-grants; echo mcp-client.c1; echo mcp-client.gone) )
for bad in "x" "--help"; do
  set +e; run HELPER "$bad" <<<"$accounts" >/dev/null 2>&1; rc=$?; set -e
  [ $rc = 64 ] && pass "argument '$bad' refused (64)" || fail "argument '$bad' rc=$rc"
done
for input in $'conn-1\nconn-1' $'conn 1' "$(printf 'conn-\001')" "$(head -c 300 /dev/zero | tr '\0' a)"; do
  set +e; out=$(run HELPER <<<"$input" 2>&1); rc=$?; set -e
  [ $rc = 64 ] && [ -z "$out" ] && pass "malformed input refused (64)" || fail "malformed input rc=$rc out=$out"
done
[ "$(fingerprint $NEW)" = "$(fingerprint $NEW)" ] && expect denied NEW $NEW conn-1 && pass "nothing written by refused runs"

if [ $login = 0 ]; then # never lock the real login keychain
  echo "== 3. locked keychain: exit 75, nothing read or written"
  sec lock-keychain "$kc"
  set +e; out=$(run HELPER <<<"$accounts" 2>&1); rc=$?; set -e
  sec unlock-keychain -p test "$kc"
  [ $rc = 75 ] && [ -z "$out" ] && pass "locked: 75, no output" || fail "locked rc=$rc out=$out"
  expect denied NEW $NEW conn-1
fi

echo "== 4. migration"
out=$(run HELPER <<<"$accounts")
grep -q secret <<<"$out" && fail "a secret appears in the output"
pass "no secret in the output"
want=$( (seq -f 'conn-%g'$'\tcopied' 1 4; printf 'conn-5\tpresent\n'; seq -f 'conn-%g'$'\tcopied' 6 30) )
diff <(head -30 <<<"$out") <(echo "$want") >/dev/null && pass "conn-1..30 copied, conn-5 present (left as it was)" || { echo "$out"; fail "statuses"; }
[[ $(sed -n 31p <<<"$out") == $'conn-x\tunreadable '* ]] && pass "conn-x (another program's item) unreadable, not copied" || fail "conn-x: $(sed -n 31p <<<"$out")"
[ "$(sed -n '32,34p' <<<"$out")" = $'mcp-grants\tcopied\nmcp-client.c1\tcopied\nmcp-client.gone\tabsent' ] && pass "mcp-grants, mcp-client.c1 copied; unknown client absent" || fail "mcp: $(sed -n '32,34p' <<<"$out")"
for i in $(seq 1 30); do [ $i = 5 ] || expect ok NEW $NEW conn-$i secret-$i; done
expect ok NEW $NEW conn-5 newer; expect ok NEW $NEW mcp-grants '{"enabled":true}'; expect ok NEW $NEW mcp-client.c1 client-secret
expect denied NEW $NEW conn-x
pass "NEW reads every copied item without a prompt; conn-5 keeps the newer value"
for who in OLD OLDR ADHOC; do expect denied $who $NEW conn-1; expect denied $who $NEW conn-25; done
pass "new items refuse OLD, OLDR (earlier Loupes) and ADHOC"
for i in $(seq 1 20); do expect ok OLD $OLD conn-$i secret-$i; done
for i in $(seq 21 30); do expect ok OLDR $OLD conn-$i secret-$i; done
[ "$(fingerprint $OLD)" = "$old_fp" ] && pass "old items unchanged (values, ACLs): an earlier Loupe still reads them" || fail "old items changed"
echo "     ACL of a copied item:"
sec dump-keychain -a "$kc" 2>/dev/null | awk -v s="\"svce\"<blob>=\"$NEW\"" -v a='"acct"<blob>="conn-1"' '/^keychain:/{f=0;g=0} index($0,s){f=1} index($0,a){g=1} f&&g&&/requirement|description: teamid/{sub(/^ +/,"");print "       " $0}'

echo "== 5. rerun: idempotent, never overwrites"
new_fp=$(fingerprint $NEW)
out=$(run HELPER <<<"$accounts")
[ "$(grep -c $'\tpresent$' <<<"$out")" = 32 ] && grep -q $'^conn-x\tunreadable' <<<"$out" && grep -q $'^mcp-client.gone\tabsent' <<<"$out" && pass "rerun: 32 present, conn-x unreadable, gone absent" || { echo "$out"; fail "rerun"; }
[ "$(fingerprint $NEW)" = "$new_fp" ] && [ "$(fingerprint $OLD)" = "$old_fp" ] && pass "rerun changed nothing" || fail "rerun changed items"
echo "All checks passed"
