#!/bin/bash
# Runs a command (a debug build of Loupe, `npm run tauri dev`, its MCP bridge) inside a disposable sandbox: its own home
# directory and its own keychain file. Debug builds refuse to start without one (src-tauri/src/devguard.rs).
#
#   dev/sandbox.sh [DIR] -- COMMAND...    DIR defaults to a new directory under $TMPDIR; it is kept, reuse it to resume.
#   dev/sandbox.sh DIR --rm               delete a sandbox and its keychain
set -euo pipefail

dir=""
if [ "${1:-}" != "--" ]; then dir="${1:-}"; shift || true; fi
[ -n "$dir" ] || dir=$(mktemp -d "${TMPDIR:-/tmp}/loupe-sandbox.XXXXXX")
mkdir -p "$dir/Library/Keychains" "$dir/Library/Preferences"
dir=$(cd "$dir" && pwd -P)
kc="$dir/Library/Keychains/sandbox.keychain-db"

# Every `security` call runs as the sandbox, so not even the search list of the real account is touched.
sec() { env HOME="$dir" CFFIXED_USER_HOME="$dir" security "$@"; }

if [ "${1:-}" = "--rm" ]; then
  [ -f "$kc" ] && sec delete-keychain "$kc"
  rm -rf "$dir"
  exit 0
fi
[ "${1:-}" = "--" ] && shift
[ $# -gt 0 ] || { echo "usage: dev/sandbox.sh [DIR] -- COMMAND..." >&2; exit 64; }

if [ ! -f "$kc" ]; then
  # The password only unlocks this throwaway file; it is kept next to it so a later run can unlock it again.
  head -c 24 /dev/urandom | base64 > "$dir/.keychain-password"
  chmod 600 "$dir/.keychain-password"
  sec create-keychain -p "$(cat "$dir/.keychain-password")" "$kc"
  sec set-keychain-settings "$kc"
fi
sec unlock-keychain -p "$(cat "$dir/.keychain-password")" "$kc"

echo "Loupe sandbox: $dir" >&2
exec env HOME="$dir" CFFIXED_USER_HOME="$dir" LOUPE_DEV_HOME="$dir" LOUPE_DEV_KEYCHAIN="$kc" "$@"
