#!/bin/bash
# macOS resolves the user-domain default relative to HOME. Run inside the
# shell runner's isolated environment, after the build, for the whole lane.
set -euo pipefail
umask 077

home="$(mktemp -d "$HOME/station-keychain.XXXXXX")"
export HOME="$home" USERPROFILE="$home"
keychain="$HOME/Library/Keychains/proof.keychain-db"
cleanup() {
  local status=$?
  if [[ -e "$keychain" ]]; then
    security delete-keychain "$keychain" || status=1
  fi
  rm -rf -- "$home" || status=1
  exit "$status"
}
trap cleanup EXIT
mkdir -p "$HOME/Library/Keychains" "$HOME/Library/Preferences"
if security default-keychain -d user >/dev/null 2>&1; then
  echo 'Refusing to replace an existing default Keychain.' >&2
  exit 1
fi
password="$(openssl rand -hex 32)"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 3600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
unset password
security default-keychain -d user -s "$keychain"
selected="$(security default-keychain -d user)"
path='^[[:space:]]*"(/[^"]+)"$'
if ! [[ "$selected" =~ $path && "${BASH_REMATCH[1]}" -ef "$keychain" ]]; then
  echo 'The fixture Keychain is not the default.' >&2
  exit 1
fi
"$@"
