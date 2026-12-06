#!/bin/sh
# Compiles icons/Loupe.icon (the Icon Composer document with the light and
# dark app icon) into icons/Assets.car, which bundle.macOS.files ships and
# CFBundleIconName in src-tauri/Info.plist points at. Runs before every
# `tauri build` (beforeBuildCommand), so the catalog always matches the
# document; Assets.car is not committed.
#
# Tauri can compile .icon files itself, but its actool call fails under
# Xcode 27 with "Bad file descriptor" (tauri-apps/tauri#16386): actool hands
# the work to the ibtoold daemon, which breaks when spawned from the bundler.
# A fresh daemon, absolute paths and stdin from /dev/null avoid it.
set -eu

icons=$(cd "$(dirname "$0")" && pwd)
out="$icons/Assets.car"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rm -f "$out"

# actool names the icon after the document, and CFBundleIconName is "Icon".
cp -R "$icons/Loupe.icon" "$work/Icon.icon"
mkdir "$work/out"

for attempt in 1 2 3; do
  pkill -x ibtoold 2>/dev/null || true
  (cd "$work" && xcrun actool "$work/Icon.icon" --compile "$work/out" \
    --output-format human-readable-text --errors \
    --output-partial-info-plist "$work/out/partial.plist" \
    --app-icon Icon --include-all-app-icons \
    --enable-on-demand-resources NO --development-region en \
    --target-device mac --minimum-deployment-target 10.13 \
    --platform macosx </dev/null >"$work/actool.log" 2>&1) || true
  [ -f "$work/out/Assets.car" ] && break
  sleep 1
done

if [ ! -f "$work/out/Assets.car" ]; then
  cat "$work/actool.log" >&2
  echo "build-catalog: actool did not produce Assets.car" >&2
  exit 1
fi

# Both appearances must be present, or the dark icon silently disappears.
info=$(xcrun assetutil --info "$work/out/Assets.car")
for appearance in NSAppearanceNameAqua NSAppearanceNameDarkAqua; do
  if ! printf '%s' "$info" | grep -q "\"$appearance\""; then
    echo "build-catalog: Assets.car has no $appearance icon" >&2
    exit 1
  fi
done

cp "$work/out/Assets.car" "$out"
echo "build-catalog: $out"
