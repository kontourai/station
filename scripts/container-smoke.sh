#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
RUN_TOKEN=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(12).toString("hex"))')
COMPOSE_PROJECT_NAME="station-smoke-${RUN_TOKEN}"
export COMPOSE_PROJECT_NAME
compose=(docker compose -f "$ROOT/docker-compose.yml")
SHA=${STATION_RELEASE_SHA:-$(git -C "$ROOT" rev-parse HEAD)}
REF=${STATION_RELEASE_REF:-$(git -C "$ROOT" describe --tags --exact-match "$SHA" 2>/dev/null || printf 'v0.0.0-rc.1')}
CREATED_AT_INPUT=${STATION_RELEASE_CREATED_AT:-$(git -C "$ROOT" show -s --format=%ct "$SHA")}
CREATED_AT=$(node -e 'const value=process.argv[1]; const epochSeconds=Number(value); const date=value.trim()!==""&&Number.isFinite(epochSeconds)?new Date(epochSeconds*1000):new Date(value); if(!Number.isFinite(date.valueOf())) throw new Error("invalid release creation time"); process.stdout.write(date.toISOString())' "$CREATED_AT_INPUT")
REPOSITORY=${STATION_IMAGE_REPOSITORY:-kontourai/station}
STATION_IMAGE="station-container-smoke:${SHA}-${RUN_TOKEN}"
export STATION_IMAGE

if [[ ! "$SHA" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo 'container smoke requires a 40-character STATION_RELEASE_SHA' >&2
  exit 1
fi
node "$ROOT/scripts/lib/container-release-metadata.mjs" \
  --tag="$REF" --sha="$SHA" --created-at="$CREATED_AT" \
  --repository="$REPOSITORY" >/dev/null

node "$ROOT/scripts/check-container-build-context.mjs"

existing_resources=$(
  {
    docker ps --all --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
    docker network ls --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
    docker volume ls --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
  } | sed '/^$/d'
)
if [[ -n "$existing_resources" ]]; then
  echo "refusing to reuse existing Compose project: $COMPOSE_PROJECT_NAME" >&2
  exit 1
fi

WORKSPACE=$(mktemp -d "${TMPDIR:-/tmp}/station-container-workspace.XXXXXX")
cleanup() {
  status=$?
  trap - EXIT HUP INT TERM
  cleanup_failed=0
  if ! "${compose[@]}" down --remove-orphans >/dev/null 2>&1; then
    echo "Compose teardown failed for $COMPOSE_PROJECT_NAME" >&2
    cleanup_failed=1
  fi
  for volume in $(docker volume ls --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"); do
    owner=$(docker volume inspect --format '{{ index .Labels "com.docker.compose.project" }}' "$volume" 2>/dev/null || true)
    if [[ "$owner" != "$COMPOSE_PROJECT_NAME" ]]; then
      echo "refusing to remove unowned smoke volume: $volume" >&2
      cleanup_failed=1
      continue
    fi
    docker volume rm "$volume" >/dev/null || cleanup_failed=1
  done
  remaining_resources=$(
    {
      docker ps --all --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
      docker network ls --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
      docker volume ls --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
    } | sed '/^$/d'
  )
  if [[ -n "$remaining_resources" ]]; then
    echo "Smoke teardown left owned resources for $COMPOSE_PROJECT_NAME" >&2
    cleanup_failed=1
  fi
  if docker image inspect "$STATION_IMAGE" >/dev/null 2>&1; then
    image_owner=$(docker image inspect --format '{{ index .Config.Labels "com.kontourai.station.container-smoke" }}' "$STATION_IMAGE" 2>/dev/null || true)
    if [[ "$image_owner" != "$COMPOSE_PROJECT_NAME" ]]; then
      echo "refusing to remove unowned smoke image: $STATION_IMAGE" >&2
      cleanup_failed=1
    elif ! docker image rm "$STATION_IMAGE" >/dev/null; then
      echo "Smoke teardown could not remove owned image: $STATION_IMAGE" >&2
      cleanup_failed=1
    fi
  fi
  rm -rf "$WORKSPACE"
  if (( cleanup_failed != 0 && status == 0 )); then
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT HUP INT TERM

export STATION_RELEASE_SHA="$SHA"
export STATION_RELEASE_REF="$REF"
export STATION_RELEASE_CREATED_AT="$CREATED_AT"
# Exercise the default persistent workspace volume with the actual UID 1000.
export STATION_WORKSPACE_DIR=station-workspace
export STATION_UI_PORT=${STATION_UI_PORT:-$(node -e 'require("node:net").createServer().listen(0,"127.0.0.1",function(){console.log(this.address().port);this.close()})')}
export STATION_ALLOWED_ORIGINS="http://127.0.0.1:${STATION_UI_PORT}"

build_log="$WORKSPACE/docker-build.log"
if ! docker build --pull --progress=plain --tag "$STATION_IMAGE" \
  --label "com.kontourai.station.container-smoke=$COMPOSE_PROJECT_NAME" \
  --build-arg "STATION_RELEASE_SHA=$STATION_RELEASE_SHA" \
  --build-arg "STATION_RELEASE_REF=$STATION_RELEASE_REF" \
  --build-arg "STATION_RELEASE_CREATED_AT=$STATION_RELEASE_CREATED_AT" \
  --build-arg "STATION_IMAGE_REPOSITORY=$REPOSITORY" \
  "$ROOT" >"$build_log" 2>&1; then
  cat "$build_log" >&2
  echo 'container image build failed' >&2
  exit 1
fi
docker run --rm --entrypoint sh "$STATION_IMAGE" -c '
  app_paths="/app/packages /app/src-server /app/src-shared /app/scripts /app/schemas"
  if find $app_paths -path "*/node_modules/*" -prune -o \( -path "*/__tests__/*" -o -path "*/fixtures/*" -o -name "*.test.*" -o -name "*.spec.*" \) -print | grep -q .; then
    echo "runtime image contains application test or fixture files" >&2
    exit 1
  fi
  if grep -RIlE --include="*.pem" --include="*.key" "BEGIN .*PRIVATE KEY" $app_paths | grep -q .; then
    echo "runtime image contains application private-key material" >&2
    exit 1
  fi
'
"${compose[@]}" run --rm --no-deps -T station sh -ec '
  test "$(id -u)" = 1000
  git --version >/dev/null
  ssh -V 2>/dev/null
  source_root=$(mktemp -d /tmp/station-copy-source.XXXXXX)
  trap "rm -rf \"$source_root\"" EXIT
  mkdir "$source_root/repo"
  printf "station container sentinel\n" > "$source_root/repo/container-sentinel.txt"
  printf "committed\n" > "$source_root/repo/changes.txt"
  git -C "$source_root/repo" init --quiet --template= --initial-branch=main
  git -C "$source_root/repo" config core.autocrlf false
  git -C "$source_root/repo" add .
  git -C "$source_root/repo" -c user.name="Station smoke" -c user.email="smoke@example.invalid" commit --quiet -m "Seed container workspace"
  printf "staged\n" > "$source_root/repo/changes.txt"
  git -C "$source_root/repo" add changes.txt
  printf "working\n" > "$source_root/repo/changes.txt"
  ./station cloud keygen --output="$source_root/key"
  ./station cloud pack-workspace --workspace="$source_root/repo" --key-file="$source_root/key" --output="$source_root/package" --source-paused --json
  ./station cloud inspect-workspace --archive="$source_root/package" --key-file="$source_root/key" --json
  ./station cloud unpack-workspace --archive="$source_root/package" --key-file="$source_root/key" --destination=/workspace/imported --json
  ./station cloud verify-workspace --archive="$source_root/package" --key-file="$source_root/key" --workspace=/workspace/imported/workspace --workspace-paused --json
  test "$(git -C "$source_root/repo" rev-parse HEAD)" = "$(git -C /workspace/imported/workspace rev-parse HEAD)"
  test "$(git -C /workspace/imported/workspace show :changes.txt)" = staged
  test "$(cat /workspace/imported/workspace/changes.txt)" = working
  mkdir /workspace/import-fixture
  cp "$source_root/key" /workspace/import-fixture/key
  cp "$source_root/package" /workspace/import-fixture/package
'
"${compose[@]}" run --rm --no-deps -T station node --input-type=module -e \
  'import { verifyNodePtyHandshake } from "/app/scripts/lib/dependency-lifecycle-policy.mjs"; verifyNodePtyHandshake("/app/node_modules/node-pty");'
"${compose[@]}" up -d station

deadline=$((SECONDS + 90))
until identity=$(curl --fail --silent --show-error "http://127.0.0.1:${STATION_UI_PORT}/__station/identity"); do
  if (( SECONDS >= deadline )); then
    "${compose[@]}" logs --no-color station >&2 || true
    echo 'container identity did not become ready' >&2
    exit 1
  fi
  sleep 1
done
node -e 'const identity=JSON.parse(process.argv[1]); if(identity.sha !== process.argv[2]) throw new Error(`unexpected image SHA: ${identity.sha}`)' "$identity" "$SHA"

# Station makes its credential while it starts, which can be after the web page
# answers; the command only reads it.
deadline=$((SECONDS + 90))
until credential=$("${compose[@]}" exec -T station sh -c 'STATION_HOME=/data/station ./station environment credential show' 2>"$WORKSPACE/credential.err") && [[ -n "$credential" ]]; do
  if (( SECONDS >= deadline )); then
    "${compose[@]}" logs --no-color station >&2 || true
    tail -n 5 "$WORKSPACE/credential.err" >&2 || true
    echo 'Station did not make its credential' >&2
    exit 1
  fi
  sleep 1
done
deadline=$((SECONDS + 90))
until curl --fail --silent \
  --header "Authorization: Bearer $credential" \
  "http://127.0.0.1:${STATION_UI_PORT}/api/system/identity" >/dev/null; do
  if (( SECONDS >= deadline )); then
    "${compose[@]}" logs --no-color station >&2 || true
    echo 'authenticated Station API did not become ready' >&2
    exit 1
  fi
  sleep 1
done
# Exercise the combined command against the real authenticated target API.
STATION_API_CREDENTIAL="$credential" "${compose[@]}" exec -T -e STATION_API_CREDENTIAL station \
  ./station cloud import-project --archive=/workspace/import-fixture/package \
  --key-file=/workspace/import-fixture/key --destination=/workspace/command-import \
  --target-workspace=/workspace/command-import/workspace --name="CLI imported Project" \
  --slug=cli-imported-project --api-base=http://127.0.0.1:3141
"${compose[@]}" exec -T station sh -ec '
  test "$(git -C /workspace/command-import/workspace show :changes.txt)" = staged
  test "$(cat /workspace/command-import/workspace/changes.txt)" = working
  test -s /workspace/command-import/workspace-project-registration.json
  rm /workspace/import-fixture/key /workspace/import-fixture/package
  rmdir /workspace/import-fixture
'
STATION_CONTAINER_HOST_CREDENTIAL="$credential" \
STATION_CONTAINER_WORKSPACE=/workspace/imported/workspace \
PW_BASE_URL="http://127.0.0.1:${STATION_UI_PORT}" \
npx playwright test tests/container-self-host.spec.ts tests/device-pairing-mobile.spec.ts --workers=1
# A Project whose folder Station makes: only the data volume outlives this
# container, so the folder has to lie there.
STATION_API_CREDENTIAL="$credential" "${compose[@]}" exec -T -e STATION_API_CREDENTIAL station \
  node --input-type=module -e '
    import { writeFileSync } from "node:fs";
    const response = await fetch("http://127.0.0.1:3141/api/projects", {
      method: "POST",
      headers: {
        authorization: `Bearer ${process.env.STATION_API_CREDENTIAL}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Kept folder", slug: "kept-folder" }),
    });
    const { data } = await response.json();
    if (!data?.workingDirectory?.startsWith("/data/station/"))
      throw new Error(`New Project outside the data volume: ${response.status} ${data?.workingDirectory}`);
    writeFileSync(`${data.workingDirectory}/kept.txt`, "kept");
  '
old_container=$("${compose[@]}" ps -q station)
"${compose[@]}" up -d --force-recreate station
new_container=$("${compose[@]}" ps -q station)
[[ -n "$old_container" && -n "$new_container" && "$old_container" != "$new_container" ]] || { echo 'container was not recreated' >&2; exit 1; }
deadline=$((SECONDS + 90))
until curl --fail --silent "http://127.0.0.1:${STATION_UI_PORT}/__station/identity" >/dev/null; do
  (( SECONDS < deadline )) || { "${compose[@]}" logs --no-color station >&2 || true; exit 1; }
  sleep 1
done

deadline=$((SECONDS + 90))
until curl --fail --silent \
  --header "Authorization: Bearer $credential" \
  "http://127.0.0.1:${STATION_UI_PORT}/api/system/identity" >/dev/null; do
  if (( SECONDS >= deadline )); then
    "${compose[@]}" logs --no-color station >&2 || true
    echo 'authenticated Station API did not recover after recreation' >&2
    exit 1
  fi
  sleep 1
done
"${compose[@]}" exec -T station sh -ec 'test "$(cat /data/station/workspaces/kept-folder/kept.txt)" = kept'
# A crash, no shutdown: the same container starts again with the same process
# numbers, and must not take its own old lock for a running Station.
docker kill --signal=KILL "$new_container" >/dev/null
"${compose[@]}" start station
[[ "$("${compose[@]}" ps -q station)" == "$new_container" ]] || { echo 'container was recreated, not started again' >&2; exit 1; }
deadline=$((SECONDS + 90))
until curl --fail --silent \
  --header "Authorization: Bearer $credential" \
  "http://127.0.0.1:${STATION_UI_PORT}/api/system/identity" >/dev/null; do
  if (( SECONDS >= deadline )); then
    "${compose[@]}" logs --no-color --tail=60 station >&2 || true
    echo 'Station did not come back after a hard stop' >&2
    exit 1
  fi
  sleep 1
done
STATION_CONTAINER_HOST_CREDENTIAL="$credential" \
STATION_CONTAINER_WORKSPACE=/workspace/imported/workspace \
STATION_CONTAINER_EXPECT_PERSISTED=1 \
PW_BASE_URL="http://127.0.0.1:${STATION_UI_PORT}" \
npx playwright test tests/container-self-host.spec.ts --workers=1
unset credential
echo 'Container smoke passed.'
