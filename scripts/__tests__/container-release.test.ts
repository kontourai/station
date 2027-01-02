import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, relative, resolve, sep } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, test } from 'vitest';
import { validatePackagedReleaseManifest } from '../../packages/cli/src/commands/lifecycle.js';
import { receiverBuildProvenance } from '../../packages/telemetry-broker/artifact-manifest.mjs';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { checkContainerHealth } from '../container-healthcheck.mjs';
import {
  createContainerReleaseDescriptor,
  createContainerReleaseMetadata,
  createPackagedReleaseManifest,
} from '../lib/container-release-metadata.mjs';

const root = resolve(import.meta.dirname, '../..');
const sha = 'a'.repeat(40);
const createdAt = '2026-07-23T05:50:00.000Z';

async function withHealthServer(
  handler: RequestListener,
  assertion: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer(handler);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    await assertion(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

describe('container live health', () => {
  test('requires matching immutable identity and a ready backend over real HTTP', async () => {
    const requests: string[] = [];
    await withHealthServer(
      (request, response) => {
        requests.push(request.url ?? '');
        response.setHeader('Content-Type', 'application/json');
        response.end(
          JSON.stringify(
            request.url === '/__station/identity'
              ? { sha }
              : { ready: true, status: 'ready' },
          ),
        );
      },
      async (baseUrl) => {
        await expect(
          checkContainerHealth({ baseUrl, expectedSha: sha }),
        ).resolves.toBeUndefined();
        expect(requests.sort()).toEqual([
          '/__station/identity',
          '/api/system/readiness',
        ]);
      },
    );
  });

  test.each([
    {
      label: 'unavailable backend',
      identitySha: sha,
      readinessStatus: 503,
      readiness: { ready: true, status: 'ready' },
      error: 'not ready',
    },
    {
      label: 'unready backend payload',
      identitySha: sha,
      readinessStatus: 200,
      readiness: { ready: false, status: 'starting' },
      error: 'backend is not ready',
    },
    {
      label: 'wrong image',
      identitySha: 'b'.repeat(40),
      readinessStatus: 200,
      readiness: { ready: true, status: 'ready' },
      error: 'identity mismatch',
    },
  ])(
    'rejects $label even when the public identity endpoint answers',
    async (scenario) => {
      await withHealthServer(
        (request, response) => {
          const identity = request.url === '/__station/identity';
          response.statusCode = identity ? 200 : scenario.readinessStatus;
          response.end(
            JSON.stringify(
              identity ? { sha: scenario.identitySha } : scenario.readiness,
            ),
          );
        },
        async (baseUrl) => {
          await expect(
            checkContainerHealth({ baseUrl, expectedSha: sha }),
          ).rejects.toThrow(scenario.error);
        },
      );
    },
  );

  test('rejects malformed backend JSON and missing image identity', async () => {
    await withHealthServer(
      (request, response) => {
        response.end(
          request.url === '/__station/identity'
            ? JSON.stringify({ sha })
            : 'not-json',
        );
      },
      async (baseUrl) => {
        await expect(
          checkContainerHealth({ baseUrl, expectedSha: sha }),
        ).rejects.toThrow();
        await expect(
          checkContainerHealth({ baseUrl, expectedSha: '' }),
        ).rejects.toThrow('SHA is missing or invalid');
      },
    );
  });

  test('times out a stalled backend instead of waiting for its eventual healthy response', async () => {
    await withHealthServer(
      (request, response) => {
        if (request.url === '/__station/identity') {
          response.end(JSON.stringify({ sha }));
          return;
        }
        const timer = setTimeout(
          () => response.end(JSON.stringify({ ready: true, status: 'ready' })),
          500,
        );
        response.once('close', () => clearTimeout(timer));
      },
      async (baseUrl) => {
        await expect(
          checkContainerHealth({ baseUrl, expectedSha: sha, timeoutMs: 50 }),
        ).rejects.toThrow();
      },
    );
  });
});

function dockerStage(dockerfile: string, name: string): string {
  const lines = dockerfile.split('\n');
  const starts: { name: string; line: number }[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^FROM\s+\S+\s+AS\s+(\S+)/i);
    if (match) starts.push({ name: match[1], line: i });
  }
  const idx = starts.findIndex((stage) => stage.name === name);
  if (idx === -1) return '';
  const begin = starts[idx].line;
  const end = idx + 1 < starts.length ? starts[idx + 1].line : lines.length;
  return lines.slice(begin, end).join('\n');
}

// Models Docker's MatchesOrParentMatches: each pattern is evaluated in order
// against the path AND every parent directory of it, and the last match wins.
// The parent check is what lets the leading `*` exclude a nested file such as
// packaging/node-pty-prebuilds/manifest.json through its top-level directory.
// The previous helper matched the path alone, so any slashed path no pattern
// named came back "included" by default — and reported the #1264 break (a
// COPY of a directory the allowlist never admits) as green.
function dockerContextIncludes(ignore: string, path: string): boolean {
  const candidates = [path];
  for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
    candidates.push(path.slice(0, i));
  }
  let included = true;
  for (const raw of ignore.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const negated = line.startsWith('!');
    // Docker cleans each pattern, so a trailing slash names the directory.
    const pattern = (negated ? line.slice(1) : line).replace(/\/+$/, '');
    const escaped = pattern
      .replaceAll('**/', '@@ANYDIRS@@')
      .replaceAll('**', '@@ANY@@')
      .replace(/[.+^${}()|\\]/g, '\\$&')
      .replaceAll('*', '[^/]*')
      .replaceAll('@@ANYDIRS@@', '(.*/)?')
      .replaceAll('@@ANY@@', '.*');
    const regex = new RegExp(`^${escaped}$`);
    if (candidates.some((candidate) => regex.test(candidate))) {
      included = negated;
    }
  }
  return included;
}

// Parse every COPY directive's source paths from a Dockerfile stage. Handles
// both Docker COPY forms — shell `COPY [--flag ...] src [src ...] dest` and
// JSON `COPY [--flag ...] ["src", ..., "dest"]` — and fails closed: any COPY
// it cannot fully parse throws instead of being silently skipped. The prior
// loose regex plus `continue` on single-token lines mis-tokenized JSON-form
// COPY and skipped malformed lines, so `/app/.`, `/app/*`, `./.`, and
// `COPY ["/app", "./"]` all slipped through unflagged. Line continuations
// (`\` at end of line) are joined first so a multi-line COPY is one directive.
function parseCopySources(stage: string): string[] {
  const sources: string[] = [];
  const joined = stage.replace(/\\\n\s*/g, ' ');
  for (const rawLine of joined.split('\n')) {
    const match = rawLine.match(/^\s*COPY\b\s*(.*)$/i);
    if (!match) continue;
    let rest = match[1];
    while (/^--\S+\s*/.test(rest)) {
      rest = rest.replace(/^--\S+\s*/, '');
    }
    rest = rest.trim();
    if (rest.length === 0) {
      throw new Error(
        `Malformed COPY (no source/destination): ${rawLine.trim()}`,
      );
    }
    let args: string[];
    if (rest.startsWith('[')) {
      const end = rest.lastIndexOf(']');
      if (end === -1) {
        throw new Error(`Malformed JSON COPY (missing "]"): ${rawLine.trim()}`);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rest.slice(0, end + 1));
      } catch {
        throw new Error(
          `Malformed JSON COPY (invalid JSON): ${rawLine.trim()}`,
        );
      }
      if (
        !Array.isArray(parsed) ||
        parsed.length < 2 ||
        !parsed.every((item) => typeof item === 'string')
      ) {
        throw new Error(
          `Malformed JSON COPY (need array of >=2 strings): ${rawLine.trim()}`,
        );
      }
      args = parsed;
    } else {
      args = rest.split(/\s+/).filter(Boolean);
      if (args.length < 2) {
        throw new Error(
          `Malformed COPY (need >=1 source and a destination): ${rawLine.trim()}`,
        );
      }
    }
    sources.push(...args.slice(0, -1));
  }
  return sources;
}

// A COPY source is "broad" if it carries the whole build context, the build
// root, the entire /app workspace, or any src-desktop tree — all of which
// carry src-desktop/tauri.conf.json transitively and so false-green a literal
// "tauri.conf.json" absence check. Glob metacharacters and redundant "."
// segments are normalized away first so semantically-broad variants reduce to
// a broad root: /app/. , /app/./ , /app/* , /app/ -> /app ; ./. , ./* , ./ -> .
// The `(?=\/|$)` lookahead on the dot-stripper protects dotfile segments such
// as /app/.station-release.json (its leading "." is followed by a name, not a
// slash or end), so legitimate sources are not mis-flagged as broad.
function isBroadCopySource(src: string): boolean {
  if (/(^|\/)src-desktop(\/|$)/.test(src)) return true;
  let s = src.replace(/[*?[\]]/g, '');
  s = s.replace(/\/+/g, '/');
  let prev = '';
  while (prev !== s) {
    prev = s;
    s = s.replace(/\/\.(?=\/|$)/g, '');
    if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  }
  return s === '.' || s === '/' || s === '/app';
}

// The runtime stage's exact allowlisted COPY sources. Any addition (broad or
// not) fails the contract test until this set is consciously updated — that is
// the gate: a broad source like /app or . cannot sneak in unnoticed.
const ALLOWED_RUNTIME_COPY_SOURCES = new Set([
  '/app/node_modules',
  '/app/package.json',
  '/app/pnpm-lock.yaml',
  '/app/pnpm-workspace.yaml',
  '/app/station',
  '/app/.station-release.json',
  '/app/packages',
  '/app/src-server',
  '/app/src-shared',
  '/app/schemas',
  '/app/scripts',
  '/app/config',
  '/app/examples',
  '/app/dist-server-container',
  '/app/dist-ui-container',
]);

describe('container release metadata', () => {
  test('derives stable immutable tags and OCI labels', () => {
    expect(
      createContainerReleaseMetadata({
        tag: 'v1.2.3',
        sha,
        createdAt,
        repository: 'kontourai/station',
      }),
    ).toEqual(
      expect.objectContaining({
        channel: 'stable',
        tags: [`v1.2.3`, '1.2.3', `sha-${sha}`, 'latest'],
        labels: expect.objectContaining({
          'org.opencontainers.image.revision': sha,
          'org.opencontainers.image.version': 'v1.2.3',
        }),
      }),
    );
  });

  test('tags a release candidate only with its own tag and source SHA (#4929)', () => {
    const metadata = createContainerReleaseMetadata({
      tag: 'v1.2.3-rc.4',
      sha,
      createdAt,
      repository: 'kontourai/station',
    });
    expect(metadata).toMatchObject({
      channel: 'stable',
      tag: 'v1.2.3-rc.4',
      tags: ['v1.2.3-rc.4', `sha-${sha}`],
      stationManifest: {
        schemaVersion: 3,
        version: '1.2.3',
        channel: 'stable',
        releaseChannel: 'stable',
        prerelease: false,
      },
    });
    // `latest` and the bare version move only when a candidate is promoted.
    expect(metadata.tags).not.toContain('latest');
    expect(metadata.tags).not.toContain('1.2.3');
    expect(metadata.tags).not.toContain('v1.2.3');
  });

  test.each(['v1.2.3-preview.4', 'v1.2.3-rc.0', 'v1.2.3-rc.99'])(
    'refuses container metadata for %s',
    (tag) => {
      expect(() =>
        createContainerReleaseMetadata({
          tag,
          sha,
          createdAt,
          repository: 'kontourai/station',
        }),
      ).toThrow('Invalid container release metadata');
    },
  );

  test('candidate and final tags produce identical version-bound packaged provenance', () => {
    const candidate = createPackagedReleaseManifest({
      tag: 'v1.2.3-rc.4',
      sha,
      createdAt,
    });
    const final = createPackagedReleaseManifest({
      tag: 'v1.2.3',
      sha,
      createdAt,
    });
    expect(candidate).toEqual({
      schemaVersion: 3,
      sha,
      version: '1.2.3',
      createdAt,
      channel: 'stable',
      releaseChannel: 'stable',
      prerelease: false,
    });
    expect(final).toEqual(candidate);
    expect(validatePackagedReleaseManifest(candidate)).toEqual(candidate);
    expect(() =>
      createPackagedReleaseManifest({
        tag: 'v1.2.3-preview.4',
        sha,
        createdAt,
      }),
    ).toThrow('Invalid container release metadata');
  });

  test('derives every release ring from the generated ring table, nightly included', () => {
    const nightly = createPackagedReleaseManifest({
      tag: 'v0.1.11-nightly.245600',
      sha,
      createdAt,
    });
    expect(nightly).toEqual({
      schemaVersion: 2,
      sha,
      ref: 'v0.1.11-nightly.245600',
      createdAt,
      channel: 'nightly',
      releaseChannel: 'nightly',
      prerelease: true,
    });
    expect(validatePackagedReleaseManifest(nightly)).toEqual(nightly);
    expect(
      createPackagedReleaseManifest({ tag: 'v1.2.3', sha, createdAt }),
    ).toMatchObject({
      channel: 'stable',
      releaseChannel: 'stable',
      prerelease: false,
    });
    for (const tag of [
      'v1.2.3-beta.1',
      'v1.2.3-nightly.0',
      'v1.2.3-nightly.1.2',
      'v1.2.3-preview',
      'v1.2.3-rc.0',
      'v1.2.3-rc.99',
      '1.2.3',
    ])
      expect(
        () => createPackagedReleaseManifest({ tag, sha, createdAt }),
        tag,
      ).toThrow(/tag must be one release ring's version/);
  });

  test('publishes container images for stable tags only', () => {
    expect(() =>
      createContainerReleaseMetadata({
        tag: 'v0.1.11-nightly.245600',
        sha,
        createdAt,
        repository: 'kontourai/station',
      }),
    ).toThrow(/stable tags only, not nightly/);
  });

  test('binds immutable digest promotion to the same release metadata', () => {
    const metadata = createContainerReleaseMetadata({
      tag: 'v1.2.3-rc.4',
      sha,
      createdAt,
      repository: 'kontourai/station',
    });
    expect(
      createContainerReleaseDescriptor({
        metadata,
        digest: `sha256:${'b'.repeat(64)}`,
      }),
    ).toEqual({
      image: 'ghcr.io/kontourai/station',
      digest: `sha256:${'b'.repeat(64)}`,
      sha,
      tag: 'v1.2.3-rc.4',
      createdAt,
      platforms: ['linux/amd64', 'linux/arm64'],
      tags: ['v1.2.3-rc.4', `sha-${sha}`],
    });
  });

  test.each(['sha256:short', `sha512:${'b'.repeat(64)}`, undefined])(
    'rejects malformed immutable digest %s',
    (digest) => {
      const metadata = createContainerReleaseMetadata({
        tag: 'v1.2.3',
        sha,
        createdAt,
        repository: 'kontourai/station',
      });
      expect(() =>
        createContainerReleaseDescriptor({ metadata, digest }),
      ).toThrow('Invalid container release metadata');
    },
  );

  test.each([
    { tag: 'v01.2.3', sha, createdAt, repository: 'kontourai/station' },
    { tag: 'v1.2.3', sha: 'short', createdAt, repository: 'kontourai/station' },
    {
      tag: 'v1.2.3',
      sha,
      createdAt: '2026-07-23',
      repository: 'kontourai/station',
    },
    {
      tag: 'v1.2.3',
      sha,
      createdAt: 'not-a-date',
      repository: 'kontourai/station',
    },
    { tag: 'v1.2.3', sha, createdAt, repository: 'Kontourai/Station' },
  ])('rejects malformed release provenance %#', (input) => {
    expect(() => createContainerReleaseMetadata(input)).toThrow(
      'Invalid container release metadata',
    );
  });
});

describe('container source contract', () => {
  const dockerfile = readFileSync(resolve(root, 'Dockerfile'), 'utf8');
  const compose = readFileSync(resolve(root, 'docker-compose.yml'), 'utf8');
  const release = readFileSync(
    resolve(root, '.github/workflows/release.yml'),
    'utf8',
  );
  const publishRelease = readFileSync(
    resolve(root, '.github/workflows/publish-release.yml'),
    'utf8',
  );
  const smokeWorkflow = readFileSync(
    resolve(root, '.github/workflows/container-smoke.yml'),
    'utf8',
  );
  const smoke = readFileSync(
    resolve(root, 'scripts/container-smoke.sh'),
    'utf8',
  );
  const deployment = readFileSync(
    resolve(root, 'docs/guides/deployment.md'),
    'utf8',
  );
  const ignore = readFileSync(resolve(root, '.dockerignore'), 'utf8');

  test('keeps one non-root same-origin lifecycle container with durable mounts', () => {
    const runtimeStage = dockerfile.split(' AS runtime')[1];
    expect(dockerfile).toContain('FROM node:24-slim');
    expect(dockerfile).toContain('node:24-slim@sha256:');
    expect(dockerfile).toContain('USER node');
    expect(dockerfile).toContain('tini');
    expect(dockerfile).toContain('service", "run"');
    expect(dockerfile).toContain('.station-release.json');
    expect(dockerfile).toContain(
      'CMD ["node", "/app/scripts/container-healthcheck.mjs"]',
    );
    expect(runtimeStage).toContain('tini git openssh-client ca-certificates');
    expect(dockerfile).toContain('STATION_IMAGE_SHA');
    expect(dockerfile).toContain('STATION_HOME=/data/station');
    expect(dockerfile).toContain(
      'mkdir -p /app/.station /data/station /workspace',
    );
    expect(dockerfile).toContain(
      'chown -R node:node /app/.station /data /workspace',
    );
    expect(dockerfile).not.toContain('COPY . .');
    expect(dockerfile).not.toContain('/app /app');
    expect(dockerfile).toContain('g++ make python3');
    const workspaces = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ).workspaces as string[];
    for (const workspace of workspaces)
      expect(dockerfile).toContain(
        `COPY ${workspace}/package.json ${workspace}/`,
      );
    expect(dockerfile).toContain(
      'COPY schemas/dependency-lifecycle-allowlist.schema.json',
    );
    // Ordering contract only: the two script COPYs must be the last thing
    // before `RUN npm run dependencies:ci`, so the install stage is not
    // invalidated by unrelated source changes. Deliberately NOT pinning the
    // scripts/lib/ file list here — completeness of that list is derived from
    // the real import graph by the COPY-completeness test below, and pinning
    // it twice means a legitimate addition edits a literal in two places and
    // still proves nothing about whether the list is sufficient (#1469).
    expect(dockerfile).toMatch(
      /COPY scripts\/node-runtime-contract\.mjs scripts\/dependency-lifecycle\.mjs scripts\/\s+COPY scripts\/lib\/[^\n]*scripts\/lib\/\s+RUN npm run dependencies:ci/,
    );
    expect(runtimeStage).not.toContain('g++ make python3');
    // Runtime dependencies must come from the manifest-only install stage.
    // `build` inherits that stage but is invalidated by every source COPY, so
    // copying node_modules from it turns a source-only change into an
    // expensive recursive runtime-layer rebuild.
    expect(runtimeStage).toContain(
      'COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules',
    );
    expect(runtimeStage).not.toContain(
      'COPY --from=build --chown=node:node /app/node_modules ./node_modules',
    );
    // Release identity changes every build. Declare it only after the heavy
    // dependency copy so source-only release builds can reuse that layer.
    expect(runtimeStage.indexOf('ARG STATION_RELEASE_SHA')).toBeGreaterThan(
      runtimeStage.indexOf(
        'COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules',
      ),
    );
    expect(compose).toContain('station:');
    expect(compose).not.toContain('\n  server:');
    expect(compose).not.toContain('\n  ui:');
    expect(compose).not.toContain('build:');
    expect(compose).toContain('127.0.0.1');
    expect(compose).toContain(
      'ALLOWED_ORIGINS: $' + '{STATION_ALLOWED_ORIGINS:-}',
    );
    expect(compose).toContain('station-workspace');
    expect(compose).toContain('/data/station');
    expect(compose).toContain(':/workspace');
    expect(compose).not.toContain('env_file:');
    expect(compose).toContain(
      '["CMD", "node", "/app/scripts/container-healthcheck.mjs"]',
    );
    expect(compose).toContain('stop_grace_period: 30s');
    expect(compose).toContain('driver: local');
    expect(compose).toContain('max-size: "10m"');
    expect(compose).toContain('max-file: "3"');
    expect(ignore).toMatch(/^\*$/m);
    // Pattern-exact, not a substring: `!.gitignore` is a build input (Biome's
    // vcs.useIgnoreFile needs it), but no line may re-admit the .git directory
    // itself, as `!.git`, `!.git/`, `!.git/**` or a glob such as `!.git*`.
    // Docker trims surrounding whitespace and normalizes `./` and `**/`.
    expect(ignore).not.toMatch(
      /^[ \t]*![ \t]*(?:\.?\/|\*\*\/)?\.git(?:[ \t]*$|[/*?[])/m,
    );
    expect(ignore).not.toContain('!.env');
    expect(ignore).not.toContain('!.station');
    expect(ignore).not.toContain('!.ssh');
    expect(ignore).toContain('**/node_modules/**');
    expect(ignore).toContain('**/dist/**');
    expect(ignore).toContain('**/__tests__/**');
    expect(ignore).toContain('**/fixtures/**');
    expect(ignore).toContain('**/*.pem');
  });

  test('binds release publication and smoke to immutable provenance and cleanup', () => {
    // Parsed per job: other jobs (host-archives, the native producers) carry
    // the same `needs:` line, so a substring match proves nothing about the
    // container job.
    const jobs = (
      load(release) as { jobs: Record<string, { needs?: string[] }> }
    ).jobs;
    expect(jobs.container.needs).toEqual([
      'preflight',
      'full-regression',
      'advisory',
    ]);
    expect(jobs['assemble-draft'].needs).toEqual([
      'preflight',
      'desktop-macos',
      'desktop-windows',
      'desktop-linux',
      'sign-desktop-updates',
      'portable',
      'host-manifest',
      'android',
      'ios-simulator',
      'ios-device',
      'container',
      'advisory',
    ]);
    expect(release).toContain('packages: write');
    expect(release).toContain('linux/amd64,linux/arm64');
    expect(release).toContain('provenance: mode=max');
    expect(release).toContain('sbom: true');
    expect(release).toContain('container-release-metadata.mjs');
    expect(release).toContain(
      'Refuse to overwrite immutable source image staging',
    );
    expect(release).toContain('group: station-release-$' + '{{ github.ref }}');
    expect(release).toContain('station-container-release.json');
    expect(publishRelease).toContain('Resolve tag to one immutable commit');
    expect(publishRelease).toContain(
      'Promote only the recorded immutable GHCR digest',
    );
    expect(publishRelease).toContain('environment: native-release-publish');
    expect(smokeWorkflow).toContain('scripts/container-smoke.sh');
    expect(smoke).toContain(
      'node "$ROOT/scripts/check-container-build-context.mjs"',
    );
    expect(smoke).toContain('trap cleanup EXIT HUP INT TERM');
    expect(smoke).toContain('docker compose');
    expect(smoke).not.toContain('COMPOSE_PROJECT_NAME=${');
    expect(smoke).not.toContain('down --volumes');
    expect(smoke).toContain('randomBytes(12)');
    expect(smoke).toContain("printf 'v0.0.0-rc.1'");
    expect(smoke).toContain('Number.isFinite(epochSeconds)');
    expect(smoke).not.toContain('/^\\\\d+$/');
    expect(smoke).toContain('com.docker.compose.project');
    expect(smoke).toContain('remaining_resources');
    expect(smoke).toContain(
      'station-container-smoke:$' + '{SHA}-$' + '{RUN_TOKEN}',
    );
    expect(smoke).toContain(
      'com.kontourai.station.container-smoke=$COMPOSE_PROJECT_NAME',
    );
    expect(smoke).toContain('docker image rm "$STATION_IMAGE"');
    expect(smoke).toContain('refusing to remove unowned smoke image');
    expect(smoke).toContain('runtime image contains application test');
    expect(smoke).toContain('-path "*/node_modules/*" -prune');
    expect(smoke).toContain('runtime image contains application private-key');
    expect(smoke).toContain('STATION_CONTAINER_HOST_CREDENTIAL');
    expect(smoke).toContain('build_log="$WORKSPACE/docker-build.log"');
    expect(smoke).toContain('docker build --pull --progress=plain');
    expect(smoke).toContain('cat "$build_log" >&2');
    expect(smoke).toContain('container image build failed');
    expect(smoke).toContain(
      '"http://127.0.0.1:$' + '{STATION_UI_PORT}/api/system/identity"',
    );
    expect(smoke).toContain('authenticated Station API did not become ready');
    expect(smoke).toContain(
      'authenticated Station API did not recover after recreation',
    );
    expect(smoke).toContain('STATION_WORKSPACE_DIR=station-workspace');
    expect(smoke).toContain('up -d --force-recreate station');
    expect(smoke).toContain('container was not recreated');
    expect(smoke).toContain('verifyNodePtyHandshake');
    expect(smoke).toContain(
      'STATION_ALLOWED_ORIGINS="http://127.0.0.1:$' + '{STATION_UI_PORT}"',
    );
    expect(smoke).toContain('container-self-host.spec.ts');
    expect(smoke).toContain('device-pairing-mobile.spec.ts');
    expect(deployment).toContain('environment access list');
    expect(deployment).toContain('environment access approve <request-id>');
    expect(deployment).toContain(
      'STATION_ALLOWED_ORIGINS=https://station.example.com',
    );
  });

  test('ships src-desktop/tauri.conf.json into the container build for vite config', () => {
    // vite.config.ts imports src-desktop/tauri.conf.json eagerly at config-load
    // time. Regression for container smoke run 30691732234 (file absent from
    // build context): the allowlist must admit ONLY that one src-desktop file,
    // and the Dockerfile build stage must COPY it before `RUN ./station build`.

    // The allowlist admits only src-desktop/tauri.conf.json: un-ignore the
    // directory, re-ignore every entry beneath it, then un-ignore exactly that
    // one file — in that order. Reordering silently re-ignores the file or
    // admits siblings, so the exact three-line sequence is the contract.
    expect(ignore).toMatch(
      /!src-desktop\/\nsrc-desktop\/\*\n!src-desktop\/tauri\.conf\.json\n/,
    );
    expect(ignore.match(/^!src-desktop\/.+/gm)).toEqual([
      '!src-desktop/tauri.conf.json',
    ]);

    // The COPY must land inside the build stage and precede `RUN ./station
    // build` (a COPY only in the runtime stage, or after the build, would
    // reproduce the original smoke failure).
    const buildStage = dockerStage(dockerfile, 'build');
    const buildLines = buildStage.split('\n');
    const copyIdx = buildLines.findIndex((line) =>
      /^COPY\s+src-desktop\/tauri\.conf\.json\b/.test(line),
    );
    const stationBuildIdx = buildLines.findIndex((line) =>
      /RUN\s+(?:\S+=\S+\s+)*\.\/station\s+build/.test(line),
    );
    expect(copyIdx).toBeGreaterThanOrEqual(0);
    expect(stationBuildIdx).toBeGreaterThanOrEqual(0);
    expect(copyIdx).toBeLessThan(stationBuildIdx);

    // The runtime stage consumes only built artifacts — it never copies the
    // source config, from either the host context or the build stage.
    const runtimeStage = dockerStage(dockerfile, 'runtime');
    expect(runtimeStage).toBeTruthy();
    expect(runtimeStage).not.toContain('tauri.conf.json');

    // A literal "tauri.conf.json" absence false-greens if the runtime stage
    // broadly COPYs a tree that carries it transitively — the whole build
    // context (.), the build root (/), the build workspace (/app), or any
    // src-desktop source. The prior loose regex plus a `continue` on
    // single-token lines mis-tokenized JSON-form COPY and skipped malformed
    // lines, so /app/., /app/*, ./., and COPY ["/app", "./"] all slipped
    // through. parseCopySources handles shell AND JSON forms and fails closed
    // (throws on any COPY it cannot fully parse), so every source is seen.
    const runtimeCopySources = parseCopySources(runtimeStage);
    expect(
      runtimeCopySources,
      'runtime stage must COPY at least one artifact',
    ).not.toEqual([]);

    // Primary gate: the runtime stage's COPY sources must be exactly the
    // allowlisted set. Any added source (broad or narrow) fails until the
    // allowlist is consciously updated, so a broad source cannot sneak in.
    expect(new Set(runtimeCopySources)).toEqual(ALLOWED_RUNTIME_COPY_SOURCES);

    // Defense in depth + allowlist-integrity guard: no actual runtime COPY
    // source may itself be broad (the allowlist already excludes them, but this
    // documents the semantic intent and catches a broad entry added to the set).
    for (const src of runtimeCopySources) {
      expect(
        isBroadCopySource(src),
        `runtime COPY source must not be broad (whole context/root/app or src-desktop): "${src}"`,
      ).toBe(false);
    }
  });

  test('admits exactly the lifecycle bootstrap inputs required by Docker COPY', () => {
    for (const path of [
      '.npmrc',
      'config/dependency-lifecycle-allowlist.json',
      'patches/example.patch',
      'packaging/node-pty-prebuilds/manifest.json',
      'scripts/dependency-lifecycle.mjs',
      'scripts/lib/dependency-lifecycle-policy.mjs',
    ])
      expect(dockerContextIncludes(ignore, path)).toBe(true);
    // A hand-written list only covers the paths someone remembered to add.
    // #1264 added `COPY packaging/node-pty-prebuilds` without admitting the
    // directory here, and the container smoke on main was the first thing to
    // notice. So the contract is derived from the Dockerfile: every COPY
    // source the context-reading stages name must be admitted by the
    // allowlist. (The runtime stage copies only from the build stage, and
    // its sources are pinned separately above.)
    for (const stageName of ['dependencies', 'build']) {
      const stage = dockerStage(dockerfile, stageName);
      expect(stage, `Dockerfile must define stage "${stageName}"`).toBeTruthy();
      expect(
        stage,
        `stage "${stageName}" is expected to COPY from the build context only`,
      ).not.toMatch(/^\s*COPY\b[^\n]*--from=/m);
      for (const source of parseCopySources(stage)) {
        expect(
          dockerContextIncludes(ignore, source),
          `.dockerignore must admit "${source}", which stage "${stageName}" COPYs`,
        ).toBe(true);
      }
    }
    // Only the prebuild channel comes in from packaging/ — its siblings
    // (installer and tap material) stay out of the image.
    expect(dockerContextIncludes(ignore, 'packaging/homebrew/station.rb')).toBe(
      false,
    );
    // Post-flip policy: tracked config/ and scripts/ ship wholesale (the
    // repo is public; per-file curation cost five consecutive build breaks).
    // The discriminating exclusions are the test and dogfood trees.
    expect(dockerContextIncludes(ignore, 'config/unrelated.json')).toBe(true);
    expect(
      dockerContextIncludes(ignore, 'scripts/__tests__/unrelated.test.ts'),
    ).toBe(false);
  });

  test('gives the server build every packaging file esbuild.config.mjs copies', () => {
    // #3735 made the server build cpSync Cedar's notices out of packaging/,
    // and the image build died with ENOENT because neither the build context
    // nor the build stage carried them (#3403). Derive the inputs from the
    // build config so a new copied notice is covered without editing a list.
    const config = readFileSync(resolve(root, 'esbuild.config.mjs'), 'utf8');
    const loopNames = [
      ...config.matchAll(/for \(const name of \[([^\]]*)\]\)/g),
    ].flatMap((match) =>
      [...match[1].matchAll(/'([^']+)'/g)].map((name) => name[1]),
    );
    const inputs = [
      ...config.matchAll(/cpSync\(\s*[`'](packaging\/[^`']+)[`']/g),
    ]
      .map((match) => match[1])
      .flatMap((source) =>
        /\$\{name\}/.test(source)
          ? loopNames.map((name) => source.replace(/\$\{name\}/, name))
          : [source],
      );
    expect(
      inputs,
      'no packaging/ cpSync sources found in esbuild.config.mjs',
    ).toContain('packaging/licenses/cedar/LICENSE');
    const provided = ['dependencies', 'build'].flatMap((stageName) =>
      parseCopySources(dockerStage(dockerfile, stageName)),
    );
    for (const input of inputs) {
      expect(existsSync(resolve(root, input)), `${input} exists`).toBe(true);
      expect(
        dockerContextIncludes(ignore, input),
        `.dockerignore must admit "${input}", which the server build copies`,
      ).toBe(true);
      expect(
        provided.some(
          (source) => input === source || input.startsWith(`${source}/`),
        ),
        `a dependencies/build stage COPY must provide "${input}", which the server build copies`,
      ).toBe(true);
    }
  });

  test('COPYs every local module the dependencies stage imports at build time', () => {
    // #1469 added `scripts/lib/dependency-install-retirement.mjs` and imported
    // it from `scripts/dependency-lifecycle.mjs`, which the dependencies stage
    // copies file by file. The image built and then `RUN npm run
    // dependencies:ci` died with ERR_MODULE_NOT_FOUND on a path that exists in
    // the repo and not in the image; container smoke on main was the first
    // thing to notice, exactly as the #1264 comment above records from the
    // other direction.
    //
    // The test above proves .dockerignore ADMITS what the Dockerfile copies.
    // Nothing proved the Dockerfile copies what the copied code REQUIRES, and
    // that is the half that broke. Derive it from the real import graph rather
    // than a second hand-written list, which would go stale the same way.
    const stage = dockerStage(dockerfile, 'dependencies');
    expect(stage, 'Dockerfile must define stage "dependencies"').toBeTruthy();
    const copied = new Set(parseCopySources(stage));

    // Derived from the COPY list, not named here. The stage copies more than
    // one entry script (`node-runtime-contract.mjs` alongside
    // `dependency-lifecycle.mjs`), and a hardcoded entry covers whichever one
    // its author had in mind — leaving a local import added to the other
    // invisible to exactly the check written to see it. Deriving is also what
    // this test's own comment argues for, one level up.
    const entries = [...copied].filter((source) =>
      /^scripts\/[^/]+\.mjs$/.test(source),
    );
    expect(
      entries.length,
      'no top-level scripts/*.mjs entries found in the dependencies stage COPY list',
    ).toBeGreaterThan(1);

    const seen = new Set<string>();
    const required = new Set<string>();
    const queue: string[] = [...entries];
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined || seen.has(current)) continue;
      seen.add(current);
      const source = readFileSync(resolve(root, current), 'utf8');
      // Relative specifiers only. Bare specifiers resolve from node_modules,
      // which the managed pnpm bootstrap installs inside the image.
      for (const match of source.matchAll(
        /from\s+'(\.[^']+\.mjs)'|import\s+'(\.[^']+\.mjs)'/g,
      )) {
        const specifier = match[1] ?? match[2];
        // POSIX separators: `relative()` yields `scripts\\lib\\x.mjs` on
        // Windows, while COPY sources are Dockerfile literals and always
        // forward-slashed, so an unnormalised lookup can never match there.
        // The Windows portable floor caught this on the first push.
        const repoRelative = relative(
          root,
          resolve(dirname(resolve(root, current)), specifier),
        )
          .split(sep)
          .join('/');
        required.add(repoRelative);
        queue.push(repoRelative);
      }
    }

    // A "check every X" assertion passes vacuously when X is empty, so pin
    // that the walk actually found the graph before reading its verdict.
    expect(
      required.size,
      `no local imports discovered from ${entries.join(' / ')}; the walk found nothing`,
    ).toBeGreaterThan(0);

    for (const module of required) {
      expect(
        copied.has(module),
        `Dockerfile stage "dependencies" must COPY "${module}", which ` +
          `${entries.join(' / ')} imports (transitively) — otherwise the image ` +
          'builds and ' +
          '`npm run dependencies:ci` fails with ERR_MODULE_NOT_FOUND (#1469).',
      ).toBe(true);
    }
  });
});

// Adversarial in-memory fixtures proving the strengthened parser + broad-source
// detector catch every named false-green variant and still accept the real
// runtime sources. These do not touch the Dockerfile.
describe('runtime COPY source parser', () => {
  describe('isBroadCopySource rejects semantically-broad variants', () => {
    test.each([
      '.',
      './',
      './.',
      './*',
      '/',
      '//',
      '/app',
      '/app/',
      '/app/.',
      '/app/./',
      '/app/*',
      './src-desktop',
      'src-desktop',
      'src-desktop/',
      '/app/src-desktop',
    ])('rejects %s', (src) => {
      expect(isBroadCopySource(src)).toBe(true);
      expect(ALLOWED_RUNTIME_COPY_SOURCES.has(src)).toBe(false);
    });
  });

  describe('current runtime COPY sources are accepted (not broad, allowlisted)', () => {
    test.each([...ALLOWED_RUNTIME_COPY_SOURCES])('accepts %s', (src) => {
      expect(isBroadCopySource(src)).toBe(false);
    });
  });

  describe('parseCopySources handles shell and JSON forms and fails closed', () => {
    test('parses shell-form COPY with flags and multiple sources', () => {
      const stage = [
        'FROM node AS runtime',
        'WORKDIR /app',
        'COPY --from=build --chown=node:node /app/node_modules ./node_modules',
        'COPY --from=build /app/a /app/b ./dest/',
      ].join('\n');
      expect(parseCopySources(stage)).toEqual([
        '/app/node_modules',
        '/app/a',
        '/app/b',
      ]);
    });

    test('parses JSON-form COPY and surfaces its sources (no false-green)', () => {
      const stage = [
        'FROM node AS runtime',
        'COPY --from=build ["/app", "./"]',
        'COPY ["src/a", "src/b", "/dest"]',
      ].join('\n');
      expect(parseCopySources(stage)).toEqual(['/app', 'src/a', 'src/b']);
    });

    test('joins line-continuation COPY into one directive', () => {
      const stage = [
        'FROM node AS runtime',
        'COPY --from=build \\',
        '  /app/a \\',
        '  /app/b \\',
        '  ./dest',
      ].join('\n');
      expect(parseCopySources(stage)).toEqual(['/app/a', '/app/b']);
    });

    test.each([
      'COPY --from=build ["/app", "./"]',
      'COPY --from=build /app/. ./',
      'COPY --from=build /app/* ./',
      'COPY ./. ./',
      'COPY --from=build /app ./',
      'COPY --from=build / ./',
      'COPY . ./',
    ])('flags the broad variant: %s', (line) => {
      const stage = `FROM node AS runtime\n${line}\n`;
      const sources = parseCopySources(stage);
      expect(sources.length).toBeGreaterThan(0);
      expect(sources.some(isBroadCopySource)).toBe(true);
      expect(sources.every((s) => !ALLOWED_RUNTIME_COPY_SOURCES.has(s))).toBe(
        true,
      );
    });

    test.each([
      'COPY',
      'COPY --from=build',
      'COPY /app',
      'COPY ["src", "dest"',
      'COPY ["src", 42]',
      'COPY ["only"]',
    ])('fails closed on malformed COPY: %s', (line) => {
      const stage = `FROM node AS runtime\n${line}\n`;
      expect(() => parseCopySources(stage)).toThrow();
    });
  });
});

const receiverTempDir = trackTempDirs();
test.each([
  ['v1.2.3-rc.1', 'v1.2.3'],
  ['v1.2.3-nightly.12', 'v1.2.3-nightly.12'],
])(
  'receiver artifact provenance reads the product identity of %s',
  async (tag, ref) => {
    const dir = receiverTempDir('station-receiver-provenance-');
    const release = createPackagedReleaseManifest({ tag, sha, createdAt });
    writeFileSync(
      resolve(dir, '.station-release.json'),
      JSON.stringify(release),
    );
    await expect(receiverBuildProvenance(dir)).resolves.toEqual({
      kind: 'declared-release',
      head: sha,
      ref,
      createdAt,
    });
  },
);

test('receiver artifact provenance rejects retired preview instead of remapping it to Stable', async () => {
  const dir = receiverTempDir('station-receiver-legacy-');
  writeFileSync(
    resolve(dir, '.station-release.json'),
    JSON.stringify({
      schemaVersion: 2,
      ref: 'v1.2.3-preview.1',
      sha,
      createdAt,
      channel: 'beta',
      releaseChannel: 'preview',
      prerelease: true,
    }),
  );
  await expect(receiverBuildProvenance(dir)).rejects.toThrow(
    'Invalid receiver source provenance',
  );
});

test('receiver artifact provenance rejects extra origin fields in version-bound provenance', async () => {
  const dir = receiverTempDir('station-receiver-invalid-');
  const release = createPackagedReleaseManifest({
    tag: 'v1.2.3-rc.1',
    sha,
    createdAt,
  });
  writeFileSync(
    resolve(dir, '.station-release.json'),
    JSON.stringify({ ...release, ref: 'v1.2.3-rc.1' }),
  );
  await expect(receiverBuildProvenance(dir)).rejects.toThrow(
    'Invalid receiver source provenance',
  );
});
