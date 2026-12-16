#!/usr/bin/env bash
# Verify the exact files destined for release. Extract one at a time so a
# runner only needs room for one uncompressed copy of the desktop runtime.
set -euo pipefail

if [[ $# != 6 || $4 != *.deb || $5 != *.rpm || $6 != *.AppImage ]]; then
  echo "Usage: $0 <nightly|stable> <sha> <expected manifest> <deb> <rpm> <AppImage>" >&2
  exit 1
fi

case "$1" in
  nightly) binary=station-nightly; product='Station Nightly' ;;
  stable) binary=station; product=Station ;;
  *) echo "Unknown Linux release channel: $1" >&2; exit 1 ;;
esac
sha=$2
expected=$3

verify_package() (
  package=$1
  echo "Checking $package"
  scratch=$(mktemp -d "${RUNNER_TEMP:?}/station-linux.XXXXXXXX")
  trap 'rm -rf -- "$scratch"' EXIT
  root=$scratch
  runtime="$root/usr/lib/$product"
  case "$package" in
    *.deb) dpkg-deb -x "$package" "$root" ;;
    *.rpm)
      # Tauri RPMs omit ARCHIVESIZE. rpm2cpio on Ubuntu 22.04 returns 1
      # even for an intact payload. Verify digests before using libarchive.
      rpm --checksig "$package"
      bsdtar -xf "$package" -C "$root"
      ;;
    *.AppImage)
      image=$(realpath "$package")
      (cd "$scratch" && "$image" --appimage-extract >/dev/null)
      root="$scratch/squashfs-root"
      runtime="$root/usr/share/Station"
      ;;
  esac

  for executable in "$root/usr/bin/$binary" "$root/usr/bin/station-node"; do
    [[ -f "$executable" && -x "$executable" ]] || { echo "Missing executable: $executable" >&2; exit 1; }
  done
  for file in command-station.js instance-registry-bridge.js; do
    [[ -f "$runtime/dist-server/$file" ]] || { echo "Missing file: $runtime/dist-server/$file" >&2; exit 1; }
  done
  for dir in node_modules schemas/agent-plugins; do
    [[ -d "$runtime/$dir" ]] || { echo "Missing directory: $runtime/$dir" >&2; exit 1; }
  done

  manifest=$(find "$root" -type f -name station-build.json)
  if [[ "$manifest" != "$runtime/dist-server/station-build.json" ]]; then
    echo "Expected exactly one manifest at $runtime/dist-server/station-build.json, found: $manifest" >&2
    exit 1
  fi
  node scripts/release-client-build-provenance.mjs verify \
    --source-sha "$sha" --expected "$expected" --actual "$manifest"
)

verify_package "$4"
verify_package "$5"
verify_package "$6"
