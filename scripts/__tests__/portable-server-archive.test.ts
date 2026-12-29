import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it, vi } from 'vitest';
import {
  PREBUILT_ARCHIVE_MARKER_CONTENT,
  PREBUILT_ARCHIVE_MARKER_FILENAME,
} from '../../packages/cli/src/commands/lifecycle.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { VERIFIED_PNPM_SETUP_ACTION } from '../actionlint-gate.mjs';
import { STATION_DOCS_INPUT_PATHS } from '../generate-station-docs.mjs';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from '../lib/bounded-capture.mjs';
import { assertBundledCatalog } from '../lib/bundled-registry.mjs';
import { stageDesktopNodeRuntime } from '../lib/desktop-node-runtime.mjs';
import { downloadBuildInput } from '../lib/download-build-input.mjs';
import {
  archiveTool,
  assertBuildSourceIsCheckout,
  buildPortableServerArchive,
  bundleStationCli,
  obtainNodeDistribution,
  PORTABLE_ARCHIVE_ROOT,
  PORTABLE_SERVER_TARGETS,
  PREBUILT_ARCHIVE_MARKER,
  readPortableNodeRuntime,
  resolvePortableServerTarget,
  stationCliBundleOptions,
} from '../lib/portable-server-archive.mjs';
import { stageWindowsBirthHelper } from '../lib/windows-birth-helper.mjs';
import { SUPPORTED_NODE_MAJOR } from '../node-runtime-contract.mjs';

const repoRoot = resolve(import.meta.dirname, '../..');
const makeTempDir = trackTempDirs();
// Pinned independently of PORTABLE_SERVER_TARGETS so a dropped or renamed
// target fails here rather than silently shrinking every derived list.
const SUPPORTED_TARGETS = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64',
  'linux-x64',
  'win32-x64',
];

describe('private desktop Node staging', () => {
  it('rejects a cross-target request before touching staged binaries', async () => {
    const root = makeTempDir('desktop-node-target-');
    mkdirSync(join(root, 'config'));
    writeFileSync(
      join(root, 'config/portable-server-node-runtime.json'),
      JSON.stringify(readPortableNodeRuntime()),
    );
    vi.stubEnv('STATION_DESKTOP_TARGET_TRIPLE', 'another-platform-triple');
    try {
      await expect(
        stageDesktopNodeRuntime(root, join(root, 'output')),
      ).rejects.toThrow(/requires a another-platform-triple build host/);
      expect(existsSync(join(root, 'src-desktop/binaries'))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('replaces stale target binaries with digest-verified bytes and retains the Node license', async () => {
    const root = makeTempDir('desktop-node-stage-');
    const runtime = readPortableNodeRuntime();
    const id = `${process.platform}-${process.arch}`;
    const name = 'node-fixture';
    const extension = process.platform === 'win32' ? 'zip' : 'tar.gz';
    const file = `${name}.${extension}`;
    const target = resolvePortableServerTarget(process.platform, process.arch);
    const input = join(root, 'input');
    mkdirSync(dirname(join(input, name, target.node.binary)), {
      recursive: true,
    });
    writeFileSync(
      join(input, name, target.node.binary),
      'pinned executable bytes',
    );
    writeFileSync(join(input, name, 'LICENSE'), 'Node fixture license');
    const cache = join(root, 'node_modules/.cache/station-node');
    mkdirSync(cache, { recursive: true });
    execFileSync(
      archiveTool(),
      ['-acf', join(cache, file), '-C', input, name],
      { windowsHide: true },
    );
    mkdirSync(join(root, 'config'));
    writeFileSync(
      join(root, 'config/portable-server-node-runtime.json'),
      JSON.stringify({
        ...runtime,
        distributions: {
          ...runtime.distributions,
          [id]: { file, sha256: sha256(readFileSync(join(cache, file))) },
        },
      }),
    );
    const binaries = join(root, 'src-desktop/binaries');
    mkdirSync(binaries, { recursive: true });
    writeFileSync(
      join(binaries, 'station-node-stale-target'),
      'obsolete bytes',
    );
    writeFileSync(join(binaries, 'other-helper'), 'keep');
    await stageDesktopNodeRuntime(root, join(root, 'output'));
    const staged = readdirSync(binaries).filter((name) =>
      name.startsWith('station-node-'),
    );
    expect(staged).toHaveLength(1);
    expect(readFileSync(join(binaries, staged[0]), 'utf8')).toBe(
      'pinned executable bytes',
    );
    expect(readFileSync(join(binaries, 'other-helper'), 'utf8')).toBe('keep');
    expect(
      readFileSync(
        join(root, 'output/dist-server/third-party/node/LICENSE'),
        'utf8',
      ),
    ).toBe('Node fixture license');
    if (process.platform === 'win32') {
      const directory = join(root, 'output/dist-server/third-party/windows');
      const helper = join(directory, 'station-windows-owned-guard.exe');
      expect(
        readFileSync(
          join(directory, 'station-windows-owned-guard.exe.sha256'),
          'utf8',
        ).trim(),
      ).toBe(sha256(readFileSync(helper)));
      expect(
        execFileSync(helper, ['--identity', String(process.pid)], {
          encoding: 'utf8',
          windowsHide: true,
        }).trim(),
      ).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    }
  });
});

function sha256(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex');
}

function fakeTarget(expectedBytes: string) {
  return {
    node: {
      file: 'node-v24.0.0-fake.tar.gz',
      url: 'https://nodejs.invalid/dist/node-v24.0.0-fake.tar.gz',
      sha256: sha256(expectedBytes),
    },
  };
}

function responding(body: string, status = 200) {
  return vi.fn(async () => new Response(body, { status }));
}

describe('stageWindowsBirthHelper (#2805)', () => {
  function fakeGuard() {
    const directory = makeTempDir('fake-owned-guard-');
    const path = join(directory, 'guard.exe');
    writeFileSync(path, 'guard bytes');
    return { path, cleanup: vi.fn() };
  }
  const BIRTH = '2026-10-31T10:00:00.1234560Z';

  it('stages the compiled guard beside node.exe with its SHA-256', () => {
    const runtime = makeTempDir('archive-runtime-');
    const guard = fakeGuard();
    const staged = stageWindowsBirthHelper(runtime, {
      platform: 'win32',
      build: () => guard,
      run: () => `${BIRTH}\r\n`,
      probeWithPowerShell: () => BIRTH,
    });
    expect(staged.helper).toBe(
      join(runtime, 'station-windows-owned-guard.exe'),
    );
    expect(readFileSync(staged.helper, 'utf8')).toBe('guard bytes');
    expect(
      readFileSync(
        join(runtime, 'station-windows-owned-guard.exe.sha256'),
        'utf8',
      ),
    ).toBe(`${createHash('sha256').update('guard bytes').digest('hex')}\n`);
    expect(guard.cleanup).toHaveBeenCalled();
  });

  it('refuses to build the archive when the helper disagrees with PowerShell', () => {
    for (const powerShell of ['2026-10-31T10:00:00.1234570Z', null]) {
      const guard = fakeGuard();
      expect(() =>
        stageWindowsBirthHelper(makeTempDir('archive-runtime-'), {
          platform: 'win32',
          build: () => guard,
          run: () => BIRTH,
          probeWithPowerShell: () => powerShell,
        }),
      ).toThrow(/disagrees with the PowerShell probe/);
      expect(guard.cleanup).toHaveBeenCalled();
    }
  });

  it('refuses to stage off Windows, where the guard cannot be compiled', () => {
    const build = vi.fn();
    expect(() =>
      stageWindowsBirthHelper(makeTempDir('archive-runtime-'), {
        platform: 'linux',
        build,
      }),
    ).toThrow(/build it on a Windows host/);
    expect(build).not.toHaveBeenCalled();
  });
});

describe('portable server Node.js pin', () => {
  it('pins an exact release of the Node.js major the repository supports', () => {
    expect(SUPPORTED_NODE_MAJOR).toBe(24);
    const runtime = readPortableNodeRuntime(repoRoot);
    expect(runtime.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Number(runtime.version.split('.')[0])).toBe(SUPPORTED_NODE_MAJOR);
    expect(runtime.origin).toBe(`https://nodejs.org/dist/v${runtime.version}/`);
  });

  it('resolves exactly the supported targets to their official distributions', () => {
    expect(Object.keys(PORTABLE_SERVER_TARGETS).sort()).toEqual(
      SUPPORTED_TARGETS,
    );
    const runtime = readPortableNodeRuntime(repoRoot);
    const official = {
      'darwin-arm64': 'darwin-arm64.tar.gz',
      'darwin-x64': 'darwin-x64.tar.gz',
      'linux-arm64': 'linux-arm64.tar.gz',
      'linux-x64': 'linux-x64.tar.gz',
      'win32-x64': 'win-x64.zip',
    };
    for (const id of SUPPORTED_TARGETS) {
      const [platform, arch] = id.split('-');
      const target = resolvePortableServerTarget(platform, arch, runtime);
      expect([target.platform, target.arch]).toEqual([platform, arch]);
      const windows = platform === 'win32';
      expect(target.archiveName).toBe(
        `station-server-${id}.${windows ? 'zip' : 'tar.gz'}`,
      );
      expect(target.node.file).toBe(
        `node-v${runtime.version}-${official[id as keyof typeof official]}`,
      );
      expect(target.node.url).toBe(
        `https://nodejs.org/dist/v${runtime.version}/${target.node.file}`,
      );
      expect(target.node.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(target.launcher.replaceAll('\\', '/')).toBe(
        windows ? 'bin/station.cmd' : 'bin/station',
      );
    }
    const digests = SUPPORTED_TARGETS.map(
      (id) => runtime.distributions[id].sha256,
    );
    expect(new Set(digests).size).toBe(digests.length);
  });

  it('refuses a host it has no archive definition or pinned runtime for', () => {
    const runtime = readPortableNodeRuntime(repoRoot);
    expect(() =>
      resolvePortableServerTarget('win32', 'arm64', runtime),
    ).toThrow(/No portable server archive is defined for win32-arm64/);
    const { 'linux-x64': _dropped, ...distributions } = runtime.distributions;
    expect(() =>
      resolvePortableServerTarget('linux', 'x64', {
        ...runtime,
        distributions,
      }),
    ).toThrow(/no pinned Node.js distribution for linux-x64/);
  });
});

describe('buildPortableServerArchive target', () => {
  it('refuses a target other than the build host before writing anything', async () => {
    // The staged node_modules are the host's install, so a cross-target
    // archive would ship the host's native modules under another name.
    const host = `${process.platform}-${process.arch}`;
    const foreign = SUPPORTED_TARGETS.find((id) => id !== host) ?? '';
    const [platform, arch] = foreign.split('-') as [
      NodeJS.Platform,
      NodeJS.Architecture,
    ];
    const outputDir = join(makeTempDir('station-portable-cross-'), 'out');
    await expect(
      buildPortableServerArchive({
        projectRoot: repoRoot,
        outputDir,
        platform,
        arch,
        tag: 'v0.0.0',
        sha: '0'.repeat(40),
        createdAt: '2026-01-01T00:00:00.000Z',
        // Optional at runtime; the JS signature's inferred type lists it.
        nodeDistribution: undefined,
        expectedRing: undefined,
      }),
    ).rejects.toThrow(
      new RegExp(`cannot build the ${foreign} portable archive on ${host}`),
    );
    expect(existsSync(outputDir)).toBe(false);
  });

  it('refuses a tag from another ring than the caller asked for before writing anything', async () => {
    const outputDir = join(makeTempDir('station-portable-ring-'), 'out');
    await expect(
      buildPortableServerArchive({
        projectRoot: repoRoot,
        outputDir,
        platform: process.platform,
        arch: process.arch,
        tag: 'v0.1.11-rc.3',
        sha: '0'.repeat(40),
        createdAt: '2026-01-01T00:00:00.000Z',
        nodeDistribution: undefined,
        expectedRing: 'nightly',
      }),
    ).rejects.toThrow(
      'v0.1.11-rc.3 is a stable release, not the requested nightly ring',
    );
    expect(existsSync(outputDir)).toBe(false);
  });
});

describe('obtainNodeDistribution', () => {
  it('downloads the pinned distribution once and caches only verified bytes', async () => {
    const cacheDir = makeTempDir('portable-node-cache-');
    const fetchImpl = responding('official node bytes');
    const target = fakeTarget('official node bytes');
    const bytes = await obtainNodeDistribution(target, {
      cacheDir,
      fetchImpl,
    });
    expect(bytes.toString('utf8')).toBe('official node bytes');
    expect(readFileSync(join(cacheDir, target.node.file), 'utf8')).toBe(
      'official node bytes',
    );
    expect(fetchImpl).toHaveBeenCalledWith(target.node.url, {
      signal: expect.any(AbortSignal),
    });
    const cached = await obtainNodeDistribution(target, {
      cacheDir,
      fetchImpl,
    });
    expect(cached.toString('utf8')).toBe('official node bytes');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('restarts an interrupted download and verifies the final response before caching', async () => {
    const cacheDir = makeTempDir('portable-node-cache-');
    const target = fakeTarget('official node bytes');
    const wait = vi.fn(async (_ms: number) => {
      expect(readdirSync(cacheDir)).toEqual([]);
    });
    const fetchImpl = responding('official node bytes')
      .mockRejectedValueOnce(
        new TypeError('fetch failed', {
          cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
        }),
      )
      .mockResolvedValueOnce(new Response('busy', { status: 503 }));
    const bytes = await obtainNodeDistribution(target, {
      cacheDir,
      fetchImpl,
      wait,
    });
    expect(wait.mock.calls).toEqual([[1000], [2000]]);
    expect(bytes.toString()).toBe('official node bytes');
    expect(readFileSync(join(cacheDir, target.node.file))).toEqual(bytes);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('stops after three socket failures and names the failed input', async () => {
    const cacheDir = makeTempDir('portable-node-cache-');
    const target = fakeTarget('official node bytes');
    const fetchImpl = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('lost'), { code: 'ECONNRESET' }),
      );
    await expect(
      obtainNodeDistribution(target, { cacheDir, fetchImpl, wait: vi.fn() }),
    ).rejects.toThrow(
      `Downloading ${target.node.url} failed with ECONNRESET (attempt 3)`,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(readdirSync(cacheDir)).toEqual([]);
  });

  it('never retries an oversized plugin input', async () => {
    const fetchImpl = responding('too large');
    await expect(
      downloadBuildInput('https://example.invalid/package.json', {
        fetchImpl,
        limit: 3,
        wait: vi.fn(),
      }),
    ).rejects.toThrow(/Size limit exceeded/);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('rejects downloaded bytes that differ from the pin and caches nothing', async () => {
    const cacheDir = makeTempDir('portable-node-cache-');
    const fetchImpl = responding('substituted bytes');
    await expect(
      obtainNodeDistribution(fakeTarget('official node bytes'), {
        cacheDir,
        fetchImpl,
      }),
    ).rejects.toThrow(/the pinned Node.js distribution is [0-9a-f]{64}/);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(readdirSync(cacheDir)).toEqual([]);
  });

  it('re-verifies a cached file instead of trusting the cache', async () => {
    const cacheDir = makeTempDir('portable-node-cache-');
    const target = fakeTarget('official node bytes');
    writeFileSync(join(cacheDir, target.node.file), 'tampered cache');
    const fetchImpl = responding('official node bytes');
    await expect(
      obtainNodeDistribution(target, { cacheDir, fetchImpl }),
    ).rejects.toThrow(/pinned Node.js distribution/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('verifies a caller-supplied distribution against the pin', async () => {
    const dir = makeTempDir('portable-node-supplied-');
    const supplied = join(dir, 'node.tar.gz');
    writeFileSync(supplied, 'some other node');
    const fetchImpl = responding('official node bytes');
    await expect(
      obtainNodeDistribution(fakeTarget('official node bytes'), {
        cacheDir: join(dir, 'cache'),
        nodeDistribution: supplied,
        fetchImpl,
      }),
    ).rejects.toThrow(/pinned Node.js distribution/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'cache'))).toBe(false);
  });

  it('fails on an HTTP error rather than caching a response body', async () => {
    const cacheDir = makeTempDir('portable-node-cache-');
    const fetchImpl = responding('official node bytes', 404);
    await expect(
      obtainNodeDistribution(fakeTarget('official node bytes'), {
        cacheDir,
        fetchImpl,
      }),
    ).rejects.toThrow(/failed with HTTP 404/);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(readdirSync(cacheDir)).toEqual([]);
  });
});

describe('portable server archive workflow', () => {
  type Workflow = {
    on: Record<
      string,
      { branches?: string[]; paths?: string[]; inputs?: unknown } | null
    >;
    permissions: Record<string, string>;
    jobs: {
      archive: {
        strategy: {
          'max-parallel': number;
          matrix: {
            include: Array<{ runner: string; target: string; format: string }>;
          };
        };
      };
    };
  };
  const source = readFileSync(
    join(repoRoot, '.github/workflows/portable-server-archives.yml'),
    'utf8',
  );
  const workflow = load(source) as Workflow;

  it('uses the verified pnpm bootstrap for the non-Intel archive runners', () => {
    type Step = { name?: string; uses?: string; if?: string; with?: unknown };
    const steps = (workflow.jobs.archive as unknown as { steps: Step[] }).steps;
    const setup = steps.find((step) => step.name === 'Setup pinned pnpm');
    expect(setup?.if).toBe("runner.os != 'macOS' || runner.arch != 'X64'");
    expect(setup?.uses).toBe(VERIFIED_PNPM_SETUP_ACTION);
    expect(setup?.with).toBeUndefined();
    expect(
      steps.some(
        (step) =>
          step.name === 'Setup pinned pnpm from its JS package (Intel macOS)' &&
          step.if === "runner.os == 'macOS' && runner.arch == 'X64'",
      ),
    ).toBe(true);
  });

  it('builds and smokes every supported target in its archive format', () => {
    expect(workflow.jobs.archive.strategy['max-parallel']).toBe(2);
    const include = workflow.jobs.archive.strategy.matrix.include;
    expect(include.map((entry) => entry.target).sort()).toEqual(
      SUPPORTED_TARGETS,
    );
    const runtime = readPortableNodeRuntime(repoRoot);
    for (const entry of include) {
      const [platform, arch] = entry.target.split('-');
      expect(entry.format).toBe(
        resolvePortableServerTarget(platform, arch, runtime).format,
      );
    }
  });

  it('stays a read-only packaging proof that publishes nothing', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(Object.keys(workflow.on).sort()).toEqual([
      'workflow_call',
      'workflow_dispatch',
    ]);
    // A caller passes identity only: no secret, and nothing flows back but
    // the run artifacts every trigger already uploads.
    expect(workflow.on.workflow_call).toEqual({
      inputs: {
        ref: expect.objectContaining({ required: true, type: 'string' }),
        version: expect.objectContaining({ required: true, type: 'string' }),
        ring: expect.objectContaining({ required: true, type: 'string' }),
        replace: expect.objectContaining({
          required: false,
          default: '',
          type: 'string',
        }),
        non_blocking: expect.objectContaining({
          required: false,
          default: false,
          type: 'boolean',
        }),
      },
    });
    expect(source).not.toMatch(
      /secrets\.|id-token|attest-build-provenance|gh release/,
    );
  });

  it("builds a caller's version only from the ref it checked out", () => {
    type Step = { name?: string; if?: string; run?: string; env?: object };
    const steps = (workflow.jobs.archive as unknown as { steps: Step[] }).steps;
    const confirm = steps.findIndex(
      (step) =>
        step.name === "Confirm a caller's ref is the checked-out commit",
    );
    const build = steps.findIndex((step) => step.name === 'Build the archive');
    expect(confirm).toBeGreaterThanOrEqual(0);
    expect(confirm).toBeLessThan(build);
    expect(steps[confirm].if).toBe(`\${{ inputs.ref != '' }}`);
    expect(steps[confirm].run).toContain(
      'test "$(git rev-parse HEAD)" = "$CALLER_REF"',
    );
    expect(steps[build].run).toContain('--ref "$RELEASE_REF"');
    expect(steps[build].run).toContain('--ring "$RELEASE_RING"');
    expect(steps[build].run).toContain('--with-telemetry-companion');
    const smoke = steps.find(
      (step) => step.name === 'Smoke the archive with no Node.js on PATH',
    );
    expect(smoke?.run).toContain('--require-telemetry-companion');
  });
});

it('the archive smoke refuses a missing required companion before launching the server', () => {
  const root = makeTempDir('portable-missing-companion-');
  const stage = join(root, PORTABLE_ARCHIVE_ROOT);
  mkdirSync(stage);
  writeFileSync(
    join(stage, '.station-release.json'),
    JSON.stringify({
      schemaVersion: 2,
      sha: 'a'.repeat(40),
      ref: 'v0.1.11',
      createdAt: '2026-10-23T00:00:00.000Z',
      channel: 'stable',
      releaseChannel: 'stable',
      prerelease: false,
    }),
  );
  const archive = join(root, 'server.tar.gz');
  execFileSyncBounded(
    archiveTool(),
    ['-czf', archive, '-C', root, PORTABLE_ARCHIVE_ROOT],
    { windowsHide: true },
  );
  const result = spawnSyncBounded(
    process.execPath,
    [
      'scripts/smoke-portable-server-archive.mjs',
      '--archive',
      archive,
      '--require-telemetry-companion',
    ],
    { cwd: repoRoot, encoding: 'utf8', windowsHide: true, timeout: 30_000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    'archive is missing its required telemetry companion payload',
  );
});

describe('portable Kontour AI catalog', () => {
  const listing = (id: string) => ({
    id,
    version: '1.2.0',
    source: `https://github.com/kontourai/station-plugins.git#${id}-v1.2.0`,
    showcase: { cover: `${id}-cover` },
  });
  const listings = ['board', 'guardian', 'notes'].map(listing);
  const pins = [{ id: 'board' }];
  const [board, guardian, notes] = listings.map(({ id, ...item }) => ({
    ...item,
    catalog: { itemId: id },
  }));
  const local = { ...board, source: '/archive/packages/board' };

  it('accepts reordered listings and local pins as the reviewed catalog grows', () => {
    assertBundledCatalog([notes, local, guardian], listings, pins);
    assertBundledCatalog([local, guardian], listings.slice(0, 2), pins);
  });

  it('reports a missing or substituted app even with the same total count', () => {
    expect(() => assertBundledCatalog([local, notes], listings, pins)).toThrow(
      'Missing Kontour AI listings: guardian',
    );
    expect(() =>
      assertBundledCatalog([local, notes, notes], listings, pins),
    ).toThrow('Unexpected or duplicate Kontour AI listing: notes');
  });

  it('rejects a wrong tag, version or cover for the same listing', () => {
    const check = (change: Partial<typeof guardian>) =>
      assertBundledCatalog(
        [local, { ...guardian, ...change }, notes],
        listings,
        pins,
      );
    expect(() => check({ source: notes.source })).toThrow(/source.*guardian/);
    expect(() => check({ version: '1.1.0' })).toThrow(/version.*guardian/);
    expect(() => check({ showcase: notes.showcase })).toThrow(
      /cover.*guardian/,
    );
    expect(() => check({ showcase: undefined })).toThrow(/cover.*guardian/);
  });
});

describe('portable archive workflow paths filter', () => {
  const workflow = load(
    readFileSync(
      join(repoRoot, '.github/workflows/portable-server-archives.yml'),
      'utf8',
    ),
  ) as { on: Record<string, { paths?: string[] }> };
  const registry = JSON.parse(
    readFileSync(join(repoRoot, 'scripts/pr-delivery-paths.json'), 'utf8'),
  ) as { portable: string[] };
  const paths = registry.portable;
  const covered = (file: string) =>
    paths.some((pattern) =>
      pattern.endsWith('/**')
        ? file.startsWith(pattern.slice(0, -2))
        : file === pattern,
    );

  /**
   * Repository files the builder and the smoke reach through relative
   * imports, followed transitively within scripts/ and the repository root
   * (esbuild.config.mjs runs as the server build; scripts/station-cli.ts is
   * the CLI the archive bundles). Imports into packages/ and src-server/ end
   * the walk: those trees are covered by prefix, or deliberately left to
   * ordinary CI (see the workflow's comment).
   */
  function localImportClosure(entries: string[]): string[] {
    const seen = new Set<string>();
    const visit = (file: string) => {
      const relativePath = relative(repoRoot, file).split(sep).join('/');
      if (seen.has(relativePath)) return;
      if (relativePath.includes('/') && !relativePath.startsWith('scripts/'))
        return;
      seen.add(relativePath);
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(
        /(?:from\s+|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g,
      )) {
        let target = resolve(dirname(file), match[1]);
        if (!existsSync(target) && target.endsWith('.js'))
          target = `${target.slice(0, -3)}.ts`;
        if (existsSync(target)) visit(target);
      }
    };
    for (const entry of entries) visit(join(repoRoot, entry));
    return [...seen].sort();
  }

  it('lists every local module the builder, the server build and the CLI bundle import', () => {
    const closure = localImportClosure([
      'scripts/build-portable-server-archive.mjs',
      'scripts/smoke-portable-server-archive.mjs',
      'esbuild.config.mjs',
      'scripts/station-cli.ts',
    ]);
    // Pinned so the walk itself cannot silently lose its reach.
    for (const known of [
      'esbuild.config.mjs',
      'scripts/lib/desktop-server-runtime.mjs',
      'scripts/lib/free-ports.mjs',
      'scripts/lib/portable-server-archive.mjs',
      'scripts/lib/server-build-config.mjs',
      'scripts/source-bootstrap.ts',
      'scripts/station-cli-implementation.ts',
    ]) {
      expect(closure).toContain(known);
    }
    expect(closure.filter((file) => !covered(file))).toEqual([]);
  });

  it('lists the inputs that shape an archive without being imported', () => {
    const required = [
      '.github/workflows/portable-server-archives.yml',
      '.nvmrc',
      'config/portable-server-node-runtime.json',
      'install.sh',
      'install.ps1',
      // The ring table and version grammar behind .station-release.json,
      // reached through packages/ where the import walk stops.
      'config/channel-ports.json',
      'packages/shared/src/release-manifest.mjs',
      'packages/shared/src/release-rings.generated.mjs',
      'packages/shared/src/portable-server-targets.mjs',
      'packages/contracts/src/product-telemetry.ts',
      'packages/shared/src/product-telemetry.ts',
      'packages/telemetry-broker/build.mjs',
      'deployment/telemetry/compose.yaml',
      'Dockerfile',
      'package.json',
      'packages/cli/src/cli.ts',
      'packaging/portable-server/bin/station.mjs',
      'patches/any.patch',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'schemas/app.schema.json',
      'examples/registry/default.json',
      'examples/minimal-layout/plugin.json',
      'examples/registry/kontour.json',
      'examples/registry/optional-packages.json',
      ...STATION_DOCS_INPUT_PATHS,
    ];
    expect(required.filter((file) => !covered(file))).toEqual([]);
  });

  it('delegates candidate scheduling to the shared delivery callers', () => {
    expect(workflow.on.push).toBeUndefined();
    expect(workflow.on.pull_request_target).toBeUndefined();
  });
});

describe('assertBuildSourceIsCheckout', () => {
  const HEAD = 'a'.repeat(40);
  const gitWith =
    (status: string) =>
    (args: string[]): string =>
      args[0] === 'rev-parse' ? `${HEAD}\n` : status;

  it('accepts the clean checked-out HEAD, in either case', () => {
    expect(() =>
      assertBuildSourceIsCheckout({
        sha: HEAD.toUpperCase(),
        git: gitWith(''),
      }),
    ).not.toThrow();
  });

  it('refuses a SHA other than HEAD', () => {
    expect(() =>
      assertBuildSourceIsCheckout({ sha: 'b'.repeat(40), git: gitWith('') }),
    ).toThrow(/is not the checked-out HEAD a{40}/);
  });

  it('refuses a working tree with uncommitted or untracked changes', () => {
    expect(() =>
      assertBuildSourceIsCheckout({
        sha: HEAD,
        git: gitWith(
          ' M scripts/lib/portable-server-archive.mjs\n?? new.txt\n',
        ),
      }),
    ).toThrow(/uncommitted changes[\s\S]*new\.txt/);
  });
});

describe('archive contract with the bundled CLI', () => {
  it('writes the prebuilt marker the CLI recognises', () => {
    expect(PREBUILT_ARCHIVE_MARKER).toEqual({
      name: PREBUILT_ARCHIVE_MARKER_FILENAME,
      content: PREBUILT_ARCHIVE_MARKER_CONTENT,
    });
  });

  it('bundles with exactly the reviewed options and drops the tsx shebang', async () => {
    const stageRoot = makeTempDir('portable-cli-bundle-');
    const outfile = join(stageRoot, 'lib', 'station-cli.mjs');
    const build = vi.fn(async (options: { outfile: string }) => {
      mkdirSync(dirname(options.outfile), { recursive: true });
      writeFileSync(
        options.outfile,
        '#!/usr/bin/env tsx\nexport const bundled = true;\n',
      );
    });
    await bundleStationCli(repoRoot, stageRoot, async () => ({ build }));
    expect(build).toHaveBeenCalledTimes(1);
    expect(build.mock.calls[0]?.[0]).toStrictEqual(
      stationCliBundleOptions(repoRoot, outfile),
    );
    expect(readFileSync(outfile, 'utf8')).toBe(
      'export const bundled = true;\n',
    );
  });

  it('never minifies the CLI bundle', () => {
    // lifecycle.ts runs `uiRequestHandler.toString()` in a separate `node -e`
    // UI server that shims only esbuild's unminified `__name` helper; a
    // minified bundle kills that server ("Timed out waiting for
    // .../__station/identity").
    const options = stationCliBundleOptions(repoRoot, '/tmp/station-cli.mjs');
    for (const flag of [
      'minify',
      'minifyIdentifiers',
      'minifySyntax',
      'minifyWhitespace',
    ]) {
      expect(options).not.toHaveProperty(flag);
    }
    expect(options.entryPoints).toEqual([
      join(repoRoot, 'scripts', 'station-cli.ts'),
    ]);
  });
});
