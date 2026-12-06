#!/bin/bash
# Publish one Loupe release to Homebrew users, end to end (see RELEASING.md):
#
#   scripts/publish.sh v0.15.2 [notes.md]
#
# 1. Checks: the tag exists here, carries that version and is main's head (main fast-forwards origin/main); the
#    release does not exist yet (a published version is never replaced); the cask already downloads from alidevs/loupe;
#    LOUPE_PRIVATE_TERMS is set (see RELEASING.md), so scripts/verify.sh never skips its private-terms check.
# 2. Pushes main, so CI runs on the release commit while the artifact builds.
# 3. Artifact: reuses release/Loupe-X.Y.Z.zip only when it was built from that commit (Loupe-X.Y.Z.zip.commit) and
#    scripts/verify.sh passes; otherwise builds it with scripts/release.sh (universal, Developer ID, hardened runtime,
#    notarized, stapled, verified).
# 4. Waits for CI on that commit to pass, and only then pushes the tag (tags are immutable once pushed), creates GitHub
#    Release vX.Y.Z on it with the zip, its .sha256 and the build's complete THIRD_PARTY_NOTICES, marked Latest, and
#    downloads it back to verify it again.
# 5. alidevs/homebrew-tap: Casks/loupe.rb gets the version and sha256, committed and pushed.
# 6. Homebrew: style, then audit --strict --online of the published cask.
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
[ -n "${LOUPE_PRIVATE_TERMS:-}" ] || { echo "LOUPE_PRIVATE_TERMS is not set (RELEASING.md, one-time setup)" >&2; exit 1; }
commit=$(git -C "$repo" rev-parse "$tag^{commit}")
[ "$commit" = "$(git -C "$repo" rev-parse main)" ] || { echo "$tag is not main's head: tag the commit main ends at" >&2; exit 1; }
git -C "$repo" fetch -q origin main
git -C "$repo" merge-base --is-ancestor origin/main main || { echo "main does not fast-forward origin/main" >&2; exit 1; }

say "alidevs/loupe: push main (CI runs while the artifact builds)"
git -C "$repo" push origin main

say "artifact"
if [ -f "$zip" ] && [ "$(cat "$zip.commit" 2>/dev/null)" = "$commit" ] && "$repo/scripts/verify.sh" "$zip"; then
  echo "using the verified $zip, built from $commit"
else
  "$repo/scripts/release.sh" "$tag"
fi
[ "$(cd "$(dirname "$zip")" && shasum -a 256 -c "$(basename "$zip").sha256" >/dev/null && echo ok)" = ok ]
sha=$(cut -d' ' -f1 "$zip.sha256")
echo "Loupe-$version.zip sha256 $sha"

say "CI on $commit"
run=""
for _ in $(seq 30); do
  run=$(gh run list -R $owner/loupe --workflow ci.yml --commit "$commit" --event push --json databaseId -q '.[0].databaseId')
  [ -n "$run" ] && break
  sleep 10
done
[ -n "$run" ] || { echo "no CI run found for $commit" >&2; exit 1; }
gh run watch "$run" -R $owner/loupe --exit-status --interval 30 >/dev/null \
  || { echo "CI did not pass on $commit (gh run view $run -R $owner/loupe): $tag stays local; fix, re-tag, run again" >&2; exit 1; }

say "alidevs/loupe: push $tag"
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
