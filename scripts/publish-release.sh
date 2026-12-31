#!/usr/bin/env bash
# Adds files to the GitHub release of a version tag. The iPhone and the Android workflow both use it.
#
#   publish-release.sh <tag> <latest|not-latest> <file>...
#
# Whoever comes first creates the release, never as the latest: AltStore reads altstore.json from the
# latest release, so only the workflow that uploads that file may say `latest`, and it takes effect
# after the upload. Files of the same name are replaced; an existing release keeps its title and notes.
set -euo pipefail

usage() {
  echo 'usage: publish-release.sh vMAJOR.MINOR.PATCH latest|not-latest <file>...' >&2
  exit 2
}
[ $# -ge 3 ] || usage
tag=$1 mode=$2
shift 2
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || usage
[[ $mode =~ ^(not-)?latest$ ]] || usage

release() { gh release "$@" --repo "$GITHUB_REPOSITORY"; }

# Creates it only when GitHub says there is none: any other failure of `view` says nothing about the release.
if ! answer="$(release view "$tag" --json tagName 2>&1)"; then
  if [[ $answer != *'release not found'* ]]; then
    printf '%s\n' "$answer" >&2
    exit 1
  fi
  # If creating fails for any reason but the other workflow being faster, the upload finds no release and fails.
  release create "$tag" --verify-tag --latest=false --title "Forgor $tag" \
      --notes 'iPhone (iOS 26 or later): import Forgor.ipa into SideStore or AltStore. Android (7 or later): install Forgor.apk.' ||
    echo 'Could not create the release; the other workflow may have been faster.'
fi

release upload "$tag" "$@" --clobber

state="$(release view "$tag" --json isDraft,isPrerelease \
  --jq 'if .isDraft then "draft" elif .isPrerelease then "prerelease" else "published" end')"
if [ "$state" != published ]; then
  echo "::warning::The files are uploaded, but $tag is a $state. Publish it by hand once altstore.json is there too."
  exit 0
fi

[ "$mode" = latest ] || exit 0

# Publishing an older tag again must not take AltStore back to that version.
latest="$(release list --limit 100 --json tagName,isLatest --jq '.[] | select(.isLatest) | .tagName')"
if [ "$(printf '%s\n' "$tag" "$latest" | sort -V | tail -n 1)" != "$tag" ]; then
  echo "::notice::$latest stays the latest release; $tag is older."
  exit 0
fi
release edit "$tag" --latest
