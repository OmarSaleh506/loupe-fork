#!/bin/bash
# Publish one Loupe release to Homebrew users, end to end (see RELEASING.md):
#
#   scripts/publish.sh v0.15.2 [notes.md]
#
# 1. Checks: the tag exists here and carries that version, the release does not exist yet (a published version is
#    never replaced), and the cask already downloads from alidevs/loupe.
# 2. Artifact: reuses release/Loupe-X.Y.Z.zip when it exists and scripts/verify.sh passes; otherwise builds it with
#    scripts/release.sh (universal, Developer ID, hardened runtime, notarized, stapled, verified).
# 3. alidevs/loupe: pushes main and the tag, then creates GitHub Release vX.Y.Z on that tag with the zip, its .sha256
#    and the build's complete THIRD_PARTY_NOTICES, marked Latest. Downloads it back and verifies it again.
# 4. alidevs/homebrew-tap: Casks/loupe.rb gets the version and sha256, committed and pushed.
# 5. Homebrew: style, then audit --strict --online of the published cask.
#
# Never force-pushes, never edits or replaces a published release.
set -euo pipefail
tag=${1:?usage: scripts/publish.sh vX.Y.Z [notes.md]}
notes=${2:-}
version=${tag#v}
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
owner=alidevs
zip="$repo/release/Loupe-$version.zip"
say() { printf '\n== %s\n' "$*"; }

say "checks"
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "tag must look like v1.2.3" >&2; exit 1; }
git -C "$repo" rev-parse -q --verify "refs/tags/$tag" >/dev/null || { echo "tag $tag does not exist; tag the release commit first" >&2; exit 1; }
if gh release view "$tag" -R $owner/loupe >/dev/null 2>&1; then echo "$tag is already published; versions are never replaced" >&2; exit 1; fi
gh api "repos/$owner/homebrew-tap/contents/Casks/loupe.rb" -H "Accept: application/vnd.github.raw" | grep -q "github.com/$owner/loupe/releases/download/" \
  || { echo "the cask does not download from $owner/loupe yet" >&2; exit 1; }
[ "$(git -C "$repo" show "$tag:src-tauri/tauri.conf.json" | jq -r .version)" = "$version" ] || { echo "$tag does not carry version $version" >&2; exit 1; }
[ -z "$notes" ] || [ -f "$notes" ] || { echo "no notes file $notes" >&2; exit 1; }

say "artifact"
if [ -f "$zip" ] && "$repo/scripts/verify.sh" "$zip"; then
  echo "using the verified $zip"
else
  "$repo/scripts/release.sh" "$tag"
fi
[ "$(cd "$(dirname "$zip")" && shasum -a 256 -c "$(basename "$zip").sha256" >/dev/null && echo ok)" = ok ]
sha=$(cut -d' ' -f1 "$zip.sha256")
echo "Loupe-$version.zip sha256 $sha"

say "alidevs/loupe: push main and $tag"
git -C "$repo" push origin main
git -C "$repo" push origin "refs/tags/$tag"

tmp=$(mktemp -d "${TMPDIR:-/tmp}/loupe-publish.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

say "alidevs/loupe: GitHub Release $tag"
if [ -n "$notes" ]; then cp "$notes" "$tmp/notes.md"; else
  printf 'Loupe %s for macOS 13 or later, Apple Silicon and Intel. Signed with Developer ID and notarized by Apple.\n\n```sh\nbrew install --cask alidevs/tap/loupe\n```\n' "$version" > "$tmp/notes.md"
fi
gh release create "$tag" "$zip" "$zip.sha256" "$repo/release/THIRD_PARTY_NOTICES-$version.md" -R $owner/loupe \
  --title "$tag" --notes-file "$tmp/notes.md" --latest --verify-tag
mkdir "$tmp/download"
gh release download "$tag" -R $owner/loupe -p "Loupe-$version.zip*" -D "$tmp/download"
"$repo/scripts/verify.sh" "$tmp/download/Loupe-$version.zip"

say "alidevs/homebrew-tap"
gh repo clone $owner/homebrew-tap "$tmp/tap" -- -q
cask="$tmp/tap/Casks/loupe.rb"
sed -i '' -E "s/^  version \".*\"/  version \"$version\"/; s/^  sha256 \".*\"/  sha256 \"$sha\"/" "$cask"
grep -q "version \"$version\"" "$cask" && grep -q "sha256 \"$sha\"" "$cask"
if [ -n "$(git -C "$tmp/tap" status --porcelain)" ]; then
  git -C "$tmp/tap" commit -qam "loupe $version"
  git -C "$tmp/tap" push -q origin HEAD
fi

say "Homebrew checks"
brew tap $owner/tap >/dev/null 2>&1 || true
brew update >/dev/null
brew trust --cask $owner/tap/loupe >/dev/null
brew style --cask $owner/tap/loupe
brew audit --cask --strict --online $owner/tap/loupe
[ "$(brew info --cask --json=v2 $owner/tap/loupe | jq -r '.casks[0].version')" = "$version" ]
echo
echo "Published $tag: https://github.com/$owner/loupe/releases/tag/$tag"
echo "Users: brew install --cask $owner/tap/loupe   (or brew upgrade --cask loupe)"
