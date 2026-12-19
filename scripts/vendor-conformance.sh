#!/usr/bin/env bash
# Replace conformance/ with the bundle the admin has committed, so the copy
# here is exactly what the admin certifies. Run from this repository's root
# with the admin checked out next to it as bunting-admin:
#
#   scripts/vendor-conformance.sh            # the admin's HEAD
#   scripts/vendor-conformance.sh <ref>      # another admin commit
#
# Then set CONFORMANCE_BUNDLE_VERSION in packages/core/src/version.ts to the
# manifest's version. Never edit the vectors by hand.
set -euo pipefail

ref="${1:-HEAD}"
admin="${BUNTING_ADMIN:-../bunting-admin}"
archive="$(mktemp "${TMPDIR:-/tmp}/conformance.XXXXXX")"
trap 'rm -f "$archive"' EXIT

git -C "$admin" archive -o "$archive" --format=tar "$ref" conformance
rm -rf conformance
mkdir conformance
tar -xf "$archive" --strip-components=1 -C conformance
echo "Vendored conformance $(node -p "require('./conformance/manifest.json').version") from $admin at $ref"
