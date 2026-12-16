#!/usr/bin/env bash
# Run with the same Gitleaks release as the reusable secret scan. Keep all
# synthetic history, reports and scanner output outside the Station checkout.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/.." && pwd)"
scratch="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/station-scan.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE GIT_OBJECT_DIRECTORY GIT_COMMON_DIR
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git init -q "$scratch/repo"
cd "$scratch/repo"
git config user.name 'Station scan control'
git config user.email 'scan-control@example.invalid'
cp "$root/.gitleaks.toml" "$root/.gitleaksignore" .
echo 'Harmless sample' >fixture.txt
# The policy files configure the scanner. Only the samples belong in this
# history. Recommitting policy would change commit-specific fingerprints.
git add fixture.txt
git commit -qm 'Clean input'

scan() {
  gitleaks git . --log-opts=HEAD --redact --no-banner --verbose \
    --report-format json --report-path "$scratch/$1.json" >"$scratch/$1.log" 2>&1
}

gitleaks version
scan clean
jq -e 'type == "array" and length == 0' "$scratch/clean.json" >/dev/null
echo 'Clean history passed.'

# Construct an inert test string at runtime so no Station commit contains it.
printf 'gh%s_%s\n' p 'A1b2C3d4E5f6G7h8J9k0LmNoPqRsTuVwXyZ0' >fixture.txt
git commit -qam 'Synthetic finding'
source_commit="$(git rev-parse HEAD)"
git rm -q fixture.txt
git commit -qm 'Delete the sample'
status=0
scan history || status=$?
if [[ $status != 1 ]] || ! jq -e --arg commit "$source_commit" '
  length == 1 and .[0].RuleID == "github-pat" and
  .[0].Commit == $commit and .[0].File == "fixture.txt" and
  .[0].Secret == "REDACTED" and .[0].Match == "REDACTED"
' "$scratch/history.json" >/dev/null; then
  echo "Expected one redacted finding from the deleted sample (scanner exit $status)." >&2
  exit 1
fi
echo 'Deleted synthetic sample detected and redacted in the expected commit.'
