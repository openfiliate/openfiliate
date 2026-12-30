#!/usr/bin/env bash
# Publishes an SDK that is installed straight from a Git repository (Go, Swift, PHP): copies the
# committed files of sdks/sdk-<name> to github.com/openfiliate/openfiliate-<name> and tags them.
#
#   sdks/scripts/mirror.sh go 1.1.1
#
# The Go module proxy keeps a version forever, so an existing tag is never moved.
set -euo pipefail

name="${1:?usage: mirror.sh go|swift|php VERSION}"
version="${2:?usage: mirror.sh go|swift|php VERSION}"
case "$name" in
  go | php) tag="v$version" ;;
  swift) tag="$version" ;;
  *) echo "Only go, swift and php are published from their own repository." >&2; exit 1 ;;
esac
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Version must look like 1.2.3." >&2; exit 1; }

root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
if [ -n "$(git -C "$root" status --porcelain -- "sdks/sdk-$name")" ]; then
  echo "Commit the changes in sdks/sdk-$name first." >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git clone --quiet "https://github.com/openfiliate/openfiliate-$name.git" "$work/repo"
cd "$work/repo"
if git rev-parse --quiet --verify "refs/tags/$tag" >/dev/null; then
  echo "$tag is already published." >&2
  exit 1
fi
git config user.name "$(git -C "$root" config user.name)"
git config user.email "$(git -C "$root" config user.email)"
git symbolic-ref HEAD refs/heads/main
git rm -rq --ignore-unmatch .
git -C "$root" archive "HEAD:sdks/sdk-$name" | tar -x
git add -A
git diff --cached --quiet || git commit --quiet -m "Release $tag" -m "From openfiliate/openfiliate@$(git -C "$root" rev-parse --short HEAD)"
git tag -a "$tag" -m "$tag"
git push --quiet --atomic origin main "$tag"
echo "Published openfiliate-$name $tag"
