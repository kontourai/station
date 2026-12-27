import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import type {
  CoreHandoffRequestMessage,
  CoreToSupervisorMessage,
} from '@kontourai/station-supervisor/protocol';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  systemOps: { add: vi.fn() },
}));
const spawnMock = vi.fn();
const execFileMock = vi.fn((...args: unknown[]) => {
  const optsOrCb = args[2];
  const cb = args[3] as ((error: unknown, result: unknown) => void) | undefined;
  const callback =
    typeof optsOrCb === 'function'
      ? (optsOrCb as (error: unknown, result: unknown) => void)
      : cb;
  callback?.(null, { stdout: '', stderr: '' });
});
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawn: (...args: unknown[]) => spawnMock(...args),
  execFile: (...args: unknown[]) => execFileMock(...args),
}));
vi.mock('../install-provenance.js', () => ({
  resolveInstallProvenance: vi.fn(),
  fetchChannelLatestSha: vi.fn(),
  resolveSelfUpdateEligibility: vi.fn(),
}));
vi.mock('../../../utils/git-exec.js', () => ({
  execGit: vi.fn(),
}));

const { createSystemUpdateRoutes, performGitPullRestart } = await import(
  '../system-update-routes.js'
);
const { installListenerLink, SupervisorLink } = await import(
  '../../../runtime/bootstrap/supervisor-link.js'
);
const {
  resolveInstallProvenance,
  fetchChannelLatestSha,
  resolveSelfUpdateEligibility,
} = await import('../install-provenance.js');
const { execGit } = await import('../../../utils/git-exec.js');
const {
  readSelfUpdateRestartRecord,
  restartStateFilePath,
  writeSelfUpdateRestartRecord,
} = await import('../self-update-restart-state.js');

const trackedHome = trackTempDirs();
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);

const bundleProvenance = {
  installKind: 'desktop-bundle' as const,
  stampPath: '/bundle/Resources/station-nightly-source.json',
  channel: 'nightly',
  ref: 'origin/main',
  sha: SHA,
  repository: 'https://github.com/kontourai/station.git',
  createdAt: '2026-08-02T00:00:00Z',
  sourceCheckout: null,
};

function createApp(
  // The full `Logger` surface this route uses. `createSystemUpdateRoutes`
  // takes `logger: any`, so a stub missing a level is not a type error — it
  // is a `logger.<level> is not a function` throw inside the route's own
  // catch block, which turns a diagnostic into a changed response body.
  logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  restartStateWriter?: typeof writeSelfUpdateRestartRecord,
) {
  const deps = { getAppConfig: () => ({}), eventBus: { emit: vi.fn() } };
  return createSystemUpdateRoutes(deps as never, logger, restartStateWriter);
}

beforeEach(() => {
  // Bundles are ineligible for self-update unless a test opts in (archive#1624).
  vi.mocked(resolveSelfUpdateEligibility).mockResolvedValue({
    eligible: false,
    reason: 'no source checkout recorded',
  });
  // The GET diagnostics read the REAL process env for the server identity;
  // scrub it so `serverIdentity` is deterministically null unless a test
  // explicitly arms it.
  for (const key of [
    'STATION_BUILD_SHA',
    'STATION_BUILD_BRANCH',
    'STATION_BUILD_BUILT_AT',
    'STATION_INSTANCE_ID',
    'STATION_BOOT_ID',
    'STATION_SUPERVISOR_PID',
    'STATION_SERVICE_MANAGED',
  ]) {
    delete process.env[key];
  }
});

/**
 * What `station upgrade` checks before running the owned installer (#2673):
 * the `dependencies:install` binding and the lifecycle script it runs. A
 * source-checkout apply fixture that omits them models a tree the route now
 * refuses to install into.
 */
function writeOwnedDependencyLifecycle(root: string) {
  writeFileSync(
    joinPath(root, 'package.json'),
    `${JSON.stringify({
      scripts: {
        'dependencies:install': 'node scripts/dependency-lifecycle.mjs install',
      },
    })}\n`,
  );
  mkdirSync(joinPath(root, 'scripts'), { recursive: true });
  writeFileSync(
    joinPath(root, 'scripts', 'dependency-lifecycle.mjs'),
    'export {};\n',
  );
}

/** The `[file, args]` pairs every execFile call ran, in order. */
function execFileCommands(): Array<[string, string[]]> {
  return execFileMock.mock.calls.map(
    (call) => [call[0] as string, call[1] as string[]] as [string, string[]],
  );
}

describe('GET /core-update on a desktop bundle', () => {
  test('reports channel provenance and update availability, never an error field (AC1)', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue(bundleProvenance);
    vi.mocked(fetchChannelLatestSha).mockResolvedValue(OTHER_SHA);

    const res = await createApp().request('/core-update');
    const body = await json(res);
    expect(body).toEqual({
      installKind: 'desktop-bundle',
      applyMethod: 'reinstall',
      channel: 'nightly',
      branch: 'main',
      currentHash: SHA.slice(0, 7),
      remoteHash: OTHER_SHA.slice(0, 7),
      updateAvailable: true,
      serverIdentity: null,
      provenanceIssue: null,
      technicalDetail: null,
      // The beforeEach default refusal reason surfaces as a diagnostic —
      // this is what lets the UI say WHY apply is unavailable.
      selfUpdateUnavailableReason: 'no source checkout recorded',
      selfUpdateUnavailableCode: null,
    });
    expect(body.error).toBeUndefined();
  });

  test('carries the server identity triple when the process has one', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue(bundleProvenance);
    vi.mocked(fetchChannelLatestSha).mockResolvedValue(SHA);
    process.env.STATION_BUILD_SHA = 'abcdef0123456789abcdef0123456789abcdef01';
    process.env.STATION_INSTANCE_ID = 'desktop';
    process.env.STATION_BOOT_ID = '22222222-2222-4222-8222-222222222222';
    try {
      const body = await json(await createApp().request('/core-update'));
      expect(body.serverIdentity).toEqual({
        instanceId: 'desktop',
        bootId: '22222222-2222-4222-8222-222222222222',
        // Env-only sha: labeled as checkout-derived, never build-stamp.
        sha: 'abcdef0123456789abcdef0123456789abcdef01',
        shaSource: 'checkout',
      });
    } finally {
      delete process.env.STATION_BUILD_SHA;
      delete process.env.STATION_INSTANCE_ID;
      delete process.env.STATION_BOOT_ID;
    }
  });

  test('an up-to-date bundle reports updateAvailable false', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue(bundleProvenance);
    vi.mocked(fetchChannelLatestSha).mockResolvedValue(SHA);

    const body = await json(await createApp().request('/core-update'));
    expect(body.updateAvailable).toBe(false);
    expect(body.remoteHash).toBe(SHA.slice(0, 7));
    expect(body.selfUpdateUnavailableReason).toBe(
      'no source checkout recorded',
    );
  });

  test('remote failure is a disclosed warning, not an error the SDK throws on (AC2)', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue(bundleProvenance);
    vi.mocked(fetchChannelLatestSha).mockRejectedValue(
      new Error('getaddrinfo ENOTFOUND github.com'),
    );

    const body = await json(await createApp().request('/core-update'));
    expect(body.updateAvailable).toBe(false);
    expect(body.remoteUnreachable).toBe(true);
    expect(body.message).toContain('nightly');
    expect(body.error).toBeUndefined();
    // Provenance still reported even though the remote was unreachable.
    expect(body.channel).toBe('nightly');
    expect(body.currentHash).toBe(SHA.slice(0, 7));
    // The caught comparison diagnostic lands in technicalDetail; the
    // user-facing message stays the summarized sentence.
    expect(body.technicalDetail).toContain('ENOTFOUND');
    expect(body.message).not.toContain('ENOTFOUND');
  });
});

describe('GET /core-update on an unknown install', () => {
  test('states what is missing instead of "Not a git repository" (AC1/AC6)', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'unknown',
      detail: 'no git checkout and no station-nightly-source.json build stamp',
      reason: 'missing',
    });

    const body = await json(await createApp().request('/core-update'));
    expect(body.installKind).toBe('unknown');
    expect(body.updateAvailable).toBe(false);
    // The user-facing message carries NO filesystem paths — the resolver
    // detail with the paths lives in technicalDetail only.
    expect(body.message).toBe(
      'This install carries no update provenance, so updates cannot be checked from here.',
    );
    expect(body.error).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('Not a git repository');
    // Missing-provenance diagnostics: the reason comes from the resolver's
    // typed code, the detail (with its filesystem paths) from the field.
    expect(body.provenanceIssue).toBe('missing');
    expect(body.technicalDetail).toBe(
      'no git checkout and no station-nightly-source.json build stamp',
    );
    expect(body.message).not.toContain('station-nightly-source.json');
    expect(body.serverIdentity).toBeNull();
    expect(body.selfUpdateUnavailableReason).toBeNull();
  });

  test('an invalid stamp names the invalidity, never absence (update-ux PR2)', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'unknown',
      detail:
        'a build stamp exists at /bundle/station-nightly-source.json but is malformed',
      reason: 'invalid-stamp',
    });

    const body = await json(await createApp().request('/core-update'));
    expect(body.updateAvailable).toBe(false);
    expect(body.applyMethod).toBeUndefined();
    expect(body.provenanceIssue).toBe('invalid-stamp');
    // Exact bytes, paths-free: the malformed-stamp path (with the stamp
    // location) must stay in technicalDetail, never in the message.
    expect(body.message).toBe(
      "This server's update provenance is invalid. Station cannot determine whether a server update is available, so updates cannot be checked from here.",
    );
    expect(body.technicalDetail).toContain('malformed');
    expect(body.error).toBeUndefined();
  });
});

describe('GET /core-update on a source checkout (AC4)', () => {
  test('keeps the git compare shape and gains additive install fields', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'source-checkout',
      gitRoot: '/repo',
      branch: 'main',
      sha: 'abc1234',
    });
    vi.mocked(execGit).mockImplementation(async (args: string[]) => {
      if (args[0] === 'rev-parse' && args.includes('@{u}')) {
        return { stdout: `${OTHER_SHA}\n`, stderr: '' } as never;
      }
      if (args[0] === 'rev-list' && args[1] === 'HEAD..@{u}') {
        return { stdout: '3\n', stderr: '' } as never;
      }
      if (args[0] === 'rev-list' && args[1] === '@{u}..HEAD') {
        return { stdout: '0\n', stderr: '' } as never;
      }
      return { stdout: '', stderr: '' } as never;
    });

    const body = await json(await createApp().request('/core-update'));
    expect(body).toMatchObject({
      installKind: 'source-checkout',
      applyMethod: 'git-pull',
      currentHash: 'abc1234',
      remoteHash: OTHER_SHA.slice(0, 7),
      branch: 'main',
      behind: 3,
      ahead: 0,
      updateAvailable: true,
      // A healthy checkout comparison carries the diagnostics too — null
      // where nothing is wrong (update-ux PR2).
      serverIdentity: null,
      provenanceIssue: null,
      technicalDetail: null,
      selfUpdateUnavailableReason: null,
    });
  });

  test('names the copies a failed update left, however Station was installed', async () => {
    const home = trackedHome('station-update-kept-');
    const kept = joinPath(home, 'service', 'kept-data');
    mkdirSync(joinPath(kept, 'an-update'), { recursive: true });
    writeFileSync(joinPath(kept, 'an-update', 'earlier'), 'older data');
    vi.stubEnv('STATION_HOME', home);
    const owner = new Request('http://station.test/core-update');
    setRuntimeAuthenticatedRequestPrincipal(owner, {
      source: 'bearer',
      credential: 'fixture-operator',
      authority: 'operator-credential',
    });
    vi.mocked(execGit).mockRejectedValue(new Error('offline'));
    try {
      for (const provenance of [
        {
          installKind: 'source-checkout',
          gitRoot: '/repo',
          branch: 'main',
          sha: 'abc1234',
        },
        bundleProvenance,
      ]) {
        vi.mocked(resolveInstallProvenance).mockReturnValue(
          provenance as never,
        );
        expect(
          await json(await createApp().request(owner)),
          provenance.installKind,
        ).toMatchObject({ keptHomeData: { path: kept, bytes: 10 } });
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('a failed comparison keeps its identity and discloses the caught diagnostic', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'source-checkout',
      gitRoot: '/repo',
      branch: 'main',
      sha: 'abc1234',
    });
    process.env.STATION_BUILD_SHA = 'abcdef0123456789abcdef0123456789abcdef01';
    process.env.STATION_INSTANCE_ID = 'desktop';
    process.env.STATION_BOOT_ID = '22222222-2222-4222-8222-222222222222';
    // Upstream EXISTS (first rev-parse succeeds), then the fetch that
    // follows fails — that is what reaches the route's outer catch, unlike
    // an upstream-less checkout which takes the disclosed noUpstream branch.
    let gitCall = 0;
    vi.mocked(execGit).mockImplementation(async () => {
      gitCall += 1;
      if (gitCall === 1)
        return { stdout: 'origin/main\n', stderr: '' } as never;
      throw new Error('git fetch timed out');
    });
    try {
      const body = await json(await createApp().request('/core-update'));
      expect(body.updateAvailable).toBe(false);
      // The SDK throws on `error`, but the identity of the process that
      // failed was still captured BEFORE the comparison — it must survive.
      expect(body.error).toContain('git fetch timed out');
      expect(body.serverIdentity).toMatchObject({ instanceId: 'desktop' });
      expect(body.technicalDetail).toContain('git fetch timed out');
      expect(body.provenanceIssue).toBeNull();
      expect(body.selfUpdateUnavailableReason).toBeNull();
    } finally {
      delete process.env.STATION_BUILD_SHA;
      delete process.env.STATION_INSTANCE_ID;
      delete process.env.STATION_BOOT_ID;
    }
  });

  test('a checkout without an upstream keeps noUpstream and gains the additive fields', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'source-checkout',
      gitRoot: '/repo',
      branch: 'main',
      sha: 'abc1234',
    });
    // Every git call fails: no upstream, no origin to auto-configure one.
    vi.mocked(execGit).mockRejectedValue(new Error('no upstream configured'));

    const body = await json(await createApp().request('/core-update'));
    expect(body).toMatchObject({
      installKind: 'source-checkout',
      applyMethod: 'git-pull',
      currentHash: 'abc1234',
      branch: 'main',
      behind: 0,
      ahead: 0,
      updateAvailable: false,
      noUpstream: true,
      serverIdentity: null,
      provenanceIssue: null,
      technicalDetail: null,
      selfUpdateUnavailableReason: null,
    });
    expect(body.error).toBeUndefined();
  });
});

describe('POST /core-update apply guard (AC3)', () => {
  test('a desktop bundle gets a clean 409 naming the reinstall path', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue(bundleProvenance);
    vi.mocked(execGit).mockClear();

    const res = await createApp().request('/core-update', { method: 'POST' });
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.success).toBe(false);
    expect(body.error).toContain('nightly');
    expect(body.error).toContain('reinstall');
    // The guard fires before any git mutation is attempted.
    expect(vi.mocked(execGit)).not.toHaveBeenCalled();
  });

  test('an unknown install gets a 409 without a git attempt', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'unknown',
      detail: 'nothing found',
      reason: 'missing',
    });
    vi.mocked(execGit).mockClear();

    const res = await createApp().request('/core-update', { method: 'POST' });
    expect(res.status).toBe(409);
    expect(vi.mocked(execGit)).not.toHaveBeenCalled();
  });
});

describe('git-based self-update (#1624)', () => {
  const eligible = {
    eligible: true as const,
    checkoutPath: '/Users/dev/station',
    installerPath: '/Users/dev/station/ops/nightly/install-macos.zsh',
  };

  test('an eligible bundle reports applyMethod self-update on GET', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      ...bundleProvenance,
      sourceCheckout: '/Users/dev/station',
    });
    vi.mocked(resolveSelfUpdateEligibility).mockResolvedValue(eligible);
    vi.mocked(fetchChannelLatestSha).mockResolvedValue(OTHER_SHA);

    const body = await json(await createApp().request('/core-update'));
    expect(body.applyMethod).toBe('self-update');
    expect(body.updateAvailable).toBe(true);
    // Eligible means no unavailable reason to disclose.
    expect(body.selfUpdateUnavailableReason).toBeNull();
    expect(body.error).toBeUndefined();
  });

  test('an ineligible bundle keeps applyMethod reinstall and the reason lands in the POST 409', async () => {
    vi.mocked(resolveInstallProvenance).mockReturnValue(bundleProvenance);
    vi.mocked(fetchChannelLatestSha).mockResolvedValue(OTHER_SHA);

    const get = await json(await createApp().request('/core-update'));
    expect(get.applyMethod).toBe('reinstall');

    const res = await createApp().request('/core-update', { method: 'POST' });
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.error).toContain('no source checkout recorded');
  });
});

describe('POST self-update apply (#1624)', () => {
  const eligible = {
    eligible: true as const,
    checkoutPath: '/Users/dev/station',
    installerPath: '/Users/dev/station/ops/nightly/install-macos.zsh',
  };

  test('spawns the verified installer detached with --relaunch and answers 202', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join: joinPath } = await import('node:path');
    const home = mkdtempSync(joinPath(tmpdir(), 'self-update-home-'));
    const stationHome = mkdtempSync(joinPath(tmpdir(), 'self-update-station-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('STATION_HOME', stationHome);
    try {
      vi.mocked(resolveInstallProvenance).mockReturnValue({
        ...bundleProvenance,
        sourceCheckout: '/Users/dev/station',
      });
      vi.mocked(resolveSelfUpdateEligibility).mockResolvedValue(eligible);
      spawnMock.mockReturnValue({ pid: 4242, unref: vi.fn() });

      const res = await createApp().request('/core-update', {
        method: 'POST',
      });
      expect(res.status).toBe(202);
      const body = await json(res);
      expect(body).toMatchObject({ success: true, updating: true });
      expect(String(body.logPath)).toContain(stationHome);
      // The executed file is ALWAYS the verified checkout's own installer,
      // detached so the server's exit cannot kill the swap.
      expect(spawnMock).toHaveBeenCalledWith(
        '/bin/zsh',
        [eligible.installerPath, '--relaunch'],
        expect.objectContaining({
          cwd: eligible.checkoutPath,
          detached: true,
          env: expect.objectContaining({ STATION_ROOT: expect.any(String) }),
        }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('refuses while the installer lock dir exists', async () => {
    const { mkdtempSync, mkdirSync: mkdir } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join: joinPath } = await import('node:path');
    // The lock lives under the root THIS runtime actually uses, which is
    // derived from STATION_HOME. A decoy `$HOME/.station` holds no lock: the
    // route used to re-derive `~/.station` by hand, ignoring STATION_HOME, so
    // it read the decoy and let a second installer start on top of a running
    // one for every instance whose home is not the ambient default.
    const decoyHome = mkdtempSync(joinPath(tmpdir(), 'self-update-decoy-'));
    mkdir(joinPath(decoyHome, '.station'), { recursive: true });
    const stationHome = mkdtempSync(joinPath(tmpdir(), 'self-update-lock-'));
    mkdir(joinPath(stationHome, 'cache', 'nightly', 'install.lock'), {
      recursive: true,
    });
    vi.stubEnv('HOME', decoyHome);
    vi.stubEnv('STATION_ROOT', '');
    vi.stubEnv('STATION_HOME', stationHome);
    try {
      vi.mocked(resolveInstallProvenance).mockReturnValue({
        ...bundleProvenance,
        sourceCheckout: '/Users/dev/station',
      });
      vi.mocked(resolveSelfUpdateEligibility).mockResolvedValue(eligible);
      spawnMock.mockClear();

      const res = await createApp().request('/core-update', {
        method: 'POST',
      });
      expect(res.status).toBe(409);
      expect((await json(res)).error).toContain('already in progress');
      expect(spawnMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('POST /core-update git-pull restart (station#1903)', () => {
  let tmpDirs: string[] = [];
  function tmpGitRoot({ ownedLifecycle = true } = {}): string {
    const dir = mkdtempSync(joinPath(tmpdir(), 'core-update-git-pull-'));
    tmpDirs.push(dir);
    if (ownedLifecycle) writeOwnedDependencyLifecycle(dir);
    return dir;
  }

  beforeEach(() => {
    spawnMock.mockReset();
    execFileMock.mockClear();
    // The route schedules a REAL 500ms setTimeout that ends by calling
    // process.exit(0). Left as a real timer, it survives past the end of
    // whichever test schedules it and fires later in this worker process's
    // life — against whatever test happens to be running at that moment.
    // Fake timers make it inert unless a test explicitly advances past it.
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    // Env stubs (e.g. the supervisor-marker scrub test) must not leak into
    // later tests in this worker; idempotent otherwise.
    vi.unstubAllEnvs();
    for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
    tmpDirs = [];
  });

  test.each(['pending', 'verified', 'failed'] as const)(
    'GET restart-status reports the durable watchdog %s verdict with its correlation',
    async (status) => {
      const gitRoot = tmpGitRoot();
      const startedAt = '2026-08-09T12:00:00.000Z';
      vi.mocked(resolveInstallProvenance).mockReturnValue({
        installKind: 'source-checkout',
        gitRoot,
        branch: 'main',
        sha: 'abc1234',
      });
      const base = {
        instanceId: 'instance-1',
        hash: 'bbbbbbb',
        pid: 7777,
        port: 3141,
        startedAt,
      };
      writeSelfUpdateRestartRecord(
        restartStateFilePath(gitRoot),
        status === 'pending'
          ? { ...base, pid: 0, status }
          : status === 'verified'
            ? {
                ...base,
                status,
                resolvedAt: '2026-08-09T12:00:12.000Z',
              }
            : {
                ...base,
                status,
                resolvedAt: '2026-08-09T12:00:12.000Z',
                failureCode: 'health-unreachable',
              },
      );

      expect(
        await json(await createApp().request('/core-update/restart-status')),
      ).toEqual({
        status,
        expectedHash: 'bbbbbbb',
        expectedInstanceId: 'instance-1',
        // The server's deadline includes the explicit launch hand-off grace,
        // so the client does not time out before the watchdog can write.
        deadlineAt: '2026-08-09T12:01:35.000Z',
        ...(status === 'pending'
          ? {}
          : { resolvedAt: '2026-08-09T12:00:12.000Z' }),
      });
    },
  );

  test('GET restart-status fails closed when no durable watchdog record is readable', async () => {
    const gitRoot = tmpGitRoot();
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'source-checkout',
      gitRoot,
      branch: 'main',
      sha: 'abc1234',
    });

    expect(
      await json(await createApp().request('/core-update/restart-status')),
    ).toEqual({ status: 'unavailable' });
  });

  test('GET restart-status fails closed for a corrupt durable watchdog record', async () => {
    const gitRoot = tmpGitRoot();
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'source-checkout',
      gitRoot,
      branch: 'main',
      sha: 'abc1234',
    });
    const path = restartStateFilePath(gitRoot);
    writeSelfUpdateRestartRecord(path, {
      instanceId: 'instance-1',
      hash: 'bbbbbbb',
      pid: 0,
      port: 3141,
      startedAt: '2026-08-09T12:00:00.000Z',
      status: 'pending',
    });
    writeFileSync(path, '{bad json');

    expect(
      await json(await createApp().request('/core-update/restart-status')),
    ).toEqual({ status: 'unavailable' });
  });

  test('builds, writes a pending restart-state record, and never claims the update itself succeeded (AC: stop returning unverified success)', async () => {
    const gitRoot = tmpGitRoot();
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'source-checkout',
      gitRoot,
      branch: 'main',
      sha: 'abc1234',
    });
    vi.mocked(execGit).mockImplementation(async (args: string[]) => {
      if (args[0] === 'pull') return { stdout: '', stderr: '' } as never;
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { stdout: `${SHA}\n`, stderr: '' } as never;
      }
      return { stdout: '', stderr: '' } as never;
    });
    spawnMock.mockReturnValue({ pid: 7777, unref: vi.fn() });

    const res = await createApp().request('/core-update', { method: 'POST' });
    const body = await json(res);

    expect(body.success).toBe(true);
    expect(body.restarting).toBe(true);
    expect(body.restart).toMatchObject({
      expectedHash: SHA.slice(0, 7),
      expectedInstanceId: 'default',
    });
    // The build succeeding and the restart being initiated are both true and
    // may be said plainly — but nothing here may claim the UPDATE (i.e. the
    // new server) succeeded; that is unknown until the watchdog verifies it.
    expect(body.message).not.toMatch(/^Updated to/);
    expect(body.message).toContain(SHA.slice(0, 7));

    // A durable pending record exists synchronously, before the 500ms
    // restart timer even fires — so a crash right here still leaves a trail.
    const record = readSelfUpdateRestartRecord(restartStateFilePath(gitRoot));
    expect(record).toMatchObject({
      status: 'pending',
      hash: SHA.slice(0, 7),
    });
  });

  test('keeps a committed pending update accepted and scheduled when its warning sink throws', async () => {
    const gitRoot = tmpGitRoot();
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'source-checkout',
      gitRoot,
      branch: 'main',
      sha: 'abc1234',
    });
    vi.mocked(execGit).mockImplementation(async (args: string[]) => {
      if (args[0] === 'pull') return { stdout: '', stderr: '' } as never;
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { stdout: `${SHA}\n`, stderr: '' } as never;
      }
      return { stdout: '', stderr: '' } as never;
    });
    const writer = vi.fn((path, record) => {
      writeSelfUpdateRestartRecord(path, record);
      return {
        committed: true as const,
        durability: 'uncertain' as const,
        warning: 'directory fsync interrupted',
      };
    });
    const logger = {
      // Only `warn` throws: this test is named for the WARNING sink, and the
      // route's other levels must stay ordinary so a failure here can only be
      // the warning path. `debug` is present because `createApp`'s stub now
      // carries every level the route calls.
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(() => {
        throw new Error('log sink unavailable');
      }),
      error: vi.fn(),
    };

    const response = await createApp(logger, writer).request('/core-update', {
      method: 'POST',
    });

    expect(response.status).toBe(200);
    expect((await json(response)).restarting).toBe(true);
    expect(writer).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
  });

  test('the real restart timer, once it fires, spawns the child carrying the identity env the watchdog needs (end-to-end, AC: review finding 1)', async () => {
    const gitRoot = tmpGitRoot();
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never);
    try {
      vi.mocked(resolveInstallProvenance).mockReturnValue({
        installKind: 'source-checkout',
        gitRoot,
        branch: 'main',
        sha: 'abc1234',
      });
      vi.mocked(execGit).mockImplementation(async (args: string[]) => {
        if (args[0] === 'pull') return { stdout: '', stderr: '' } as never;
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
          return { stdout: `${SHA}\n`, stderr: '' } as never;
        }
        return { stdout: '', stderr: '' } as never;
      });
      spawnMock.mockReturnValue({ pid: 8888, unref: vi.fn() });

      const res = await createApp().request('/core-update', { method: 'POST' });
      expect(res.status).toBe(200);

      await vi.advanceTimersByTimeAsync(500);

      expect(spawnMock).toHaveBeenCalled();
      const [, , childOpts] = spawnMock.mock.calls[0] as [
        string,
        string[],
        { env?: Record<string, string> },
      ];
      // The FULL sha (not the truncated display hash) must reach the
      // child's env, matching what /api/system/status's build.shortSha will
      // report — this is what lets the watchdog's identity check verify a
      // genuinely successful restart instead of forever mismatching.
      expect(childOpts.env?.STATION_BUILD_SHA).toBe(SHA);
      expect(childOpts.env?.STATION_INSTANCE_ID).toBe('default');
      expect(exitSpy).toHaveBeenCalledWith(0);
    } finally {
      exitSpy.mockRestore();
    }
  });

  test('an execFile build failure never schedules a restart or writes a restart-state record', async () => {
    const gitRoot = tmpGitRoot();
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'source-checkout',
      gitRoot,
      branch: 'main',
      sha: 'abc1234',
    });
    vi.mocked(execGit).mockResolvedValue({ stdout: '', stderr: '' } as never);
    execFileMock.mockImplementationOnce((...args: unknown[]) => {
      const optsOrCb = args[2];
      const cb = args[3] as
        | ((error: unknown, result: unknown) => void)
        | undefined;
      const callback =
        typeof optsOrCb === 'function'
          ? (optsOrCb as (error: unknown, result: unknown) => void)
          : cb;
      callback?.(new Error('build failed'), { stdout: '', stderr: '' });
    });

    const res = await createApp().request('/core-update', { method: 'POST' });
    expect(res.status).toBe(500);
    const body = await json(res);
    expect(body.success).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();
    expect(
      readSelfUpdateRestartRecord(restartStateFilePath(gitRoot)),
    ).toBeNull();
  });

  function armBehindSourceCheckout(gitRoot: string) {
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'source-checkout',
      gitRoot,
      branch: 'main',
      sha: 'abc1234',
    });
    vi.mocked(execGit).mockClear();
    vi.mocked(execGit).mockImplementation(async (args: string[]) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { stdout: `${SHA}\n`, stderr: '' } as never;
      }
      if (args[0] === 'rev-parse' && args.includes('@{u}')) {
        return { stdout: `${OTHER_SHA}\n`, stderr: '' } as never;
      }
      if (args[0] === 'rev-list' && args[1] === 'HEAD..@{u}') {
        return { stdout: '3\n', stderr: '' } as never;
      }
      if (args[0] === 'rev-list' && args[1] === '@{u}..HEAD') {
        return { stdout: '0\n', stderr: '' } as never;
      }
      return { stdout: '', stderr: '' } as never;
    });
    spawnMock.mockReturnValue({ pid: 7777, unref: vi.fn() });
  }

  // The unit's marker names the installed service; a bare supervisor PID
  // (Windows service, desktop, dev harness) names only "a supervisor", and
  // its remedy must not claim the service (review L3).
  // When both markers are present the service marker wins: its remedy names
  // the installed service, which is the more specific truth.
  const SUPERVISION_CASES = [
    [
      'STATION_SUPERVISOR_PID=4242',
      'supervised',
      { STATION_SUPERVISOR_PID: '4242' },
      'a supervising process',
    ],
    [
      'STATION_SERVICE_MANAGED=1',
      'service-managed',
      { STATION_SERVICE_MANAGED: '1' },
      'runs under the installed Station service',
    ],
    [
      'both markers',
      'service-managed',
      { STATION_SUPERVISOR_PID: '4242', STATION_SERVICE_MANAGED: '1' },
      'runs under the installed Station service',
    ],
  ] as const;

  function stubSupervisionEnv(env: Readonly<Record<string, string>>) {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  }

  test.each(SUPERVISION_CASES)(
    'under a supervisor (%s) POST refuses 409 as %s with its remedy before any git or build work (#2674)',
    async (_label, code, env, phrase) => {
      const gitRoot = tmpGitRoot();
      armBehindSourceCheckout(gitRoot);
      stubSupervisionEnv(env);

      const res = await createApp().request('/core-update', {
        method: 'POST',
      });

      expect(res.status).toBe(409);
      const body = await json(res);
      expect(body.success).toBe(false);
      expect(body.selfUpdateUnavailableCode).toBe(code);
      expect(body.error).toContain(phrase);
      expect(body.error).toContain('"station upgrade"');
      expect(body.error).toContain('"station service stop"');
      expect(body.error).toContain('"station service start"');
      // Rendered as plain text in the settings card: no literal backticks.
      expect(body.error).not.toContain('`');
      expect(vi.mocked(execGit)).not.toHaveBeenCalled();
      expect(execFileMock).not.toHaveBeenCalled();
      expect(spawnMock).not.toHaveBeenCalled();
      expect(
        readSelfUpdateRestartRecord(restartStateFilePath(gitRoot)),
      ).toBeNull();
    },
  );

  test.each([
    ['STATION_SERVICE_MANAGED=0', { STATION_SERVICE_MANAGED: '0' }],
    ['STATION_SERVICE_MANAGED=true', { STATION_SERVICE_MANAGED: 'true' }],
    ['an empty supervisor PID', { STATION_SUPERVISOR_PID: '' }],
    ['a whitespace supervisor PID', { STATION_SUPERVISOR_PID: '  ' }],
  ])(
    'an unsupervised checkout is not refused: %s is not a marker',
    async (_label, env) => {
      const gitRoot = tmpGitRoot();
      armBehindSourceCheckout(gitRoot);
      stubSupervisionEnv(env);

      const res = await createApp().request('/core-update', { method: 'POST' });

      expect(res.status).toBe(200);
      expect((await json(res)).restarting).toBe(true);
      expect(vi.mocked(execGit)).toHaveBeenCalledWith(
        ['pull', '--ff-only'],
        expect.objectContaining({ cwd: gitRoot }),
      );
    },
  );

  test("installs through the owned dependency lifecycle, then builds through the checkout's own `station build`, never raw build:* (#2673)", async () => {
    const gitRoot = tmpGitRoot();
    armBehindSourceCheckout(gitRoot);

    const res = await createApp().request('/core-update', { method: 'POST' });

    expect(res.status).toBe(200);
    expect(execFileCommands()).toEqual([
      ['npm', ['run', 'dependencies:install']],
      [joinPath(gitRoot, 'station'), ['build', '--instance=default']],
    ]);
    for (const call of execFileMock.mock.calls) {
      expect(call[2]).toMatchObject({ cwd: gitRoot, windowsHide: true });
      // execFile kills a child past 1 MiB of buffered output by default; an
      // install + Vite build prints more than that (review L6).
      expect(
        (call[2] as { maxBuffer?: number }).maxBuffer,
      ).toBeGreaterThanOrEqual(16 * 1024 * 1024);
    }
    // The pull precedes the install: the pulled tree's dependencies are the
    // ones installed.
    const pullOrder = vi.mocked(execGit).mock.invocationCallOrder[0];
    expect(pullOrder).toBeLessThan(execFileMock.mock.invocationCallOrder[0]);
  });

  test('a build failure after the install says dependencies may already be updated under the running server, and restarts nothing', async () => {
    const gitRoot = tmpGitRoot();
    armBehindSourceCheckout(gitRoot);
    execFileMock.mockImplementation((...args: unknown[]) => {
      const callback = (typeof args[2] === 'function' ? args[2] : args[3]) as
        | ((error: unknown, result: unknown) => void)
        | undefined;
      const failed = args[0] !== 'npm';
      callback?.(failed ? new Error('vite build exploded') : null, {
        stdout: '',
        stderr: '',
      });
    });
    try {
      const res = await createApp().request('/core-update', {
        method: 'POST',
      });

      expect(res.status).toBe(500);
      const body = await json(res);
      expect(body.error).toContain('Core update failed while building');
      expect(body.error).toContain('vite build exploded');
      expect(body.error).toContain(
        'dependencies may already be updated under this running server',
      );
      expect(spawnMock).not.toHaveBeenCalled();
      expect(
        readSelfUpdateRestartRecord(restartStateFilePath(gitRoot)),
      ).toBeNull();
    } finally {
      execFileMock.mockImplementation((...args: unknown[]) => {
        const callback = (typeof args[2] === 'function' ? args[2] : args[3]) as
          | ((error: unknown, result: unknown) => void)
          | undefined;
        callback?.(null, { stdout: '', stderr: '' });
      });
    }
  });

  test('a pulled tree without the owned dependency lifecycle fails closed: nothing installed, built, or restarted (#2673)', async () => {
    const gitRoot = tmpGitRoot({ ownedLifecycle: false });
    armBehindSourceCheckout(gitRoot);
    writeFileSync(
      joinPath(gitRoot, 'package.json'),
      `${JSON.stringify({ scripts: {} })}\n`,
    );

    const res = await createApp().request('/core-update', { method: 'POST' });

    expect(res.status).toBe(500);
    const body = await json(res);
    expect(body.success).toBe(false);
    expect(body.error).toContain(
      'does not define the "dependencies:install" script',
    );
    expect(body.error).toContain('raw "npm install" is not a substitute');
    expect(execFileMock).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(
      readSelfUpdateRestartRecord(restartStateFilePath(gitRoot)),
    ).toBeNull();
  });

  test('a pulled tree missing the lifecycle script itself also fails closed', async () => {
    const gitRoot = tmpGitRoot();
    armBehindSourceCheckout(gitRoot);
    rmSync(joinPath(gitRoot, 'scripts', 'dependency-lifecycle.mjs'));

    const res = await createApp().request('/core-update', { method: 'POST' });

    expect(res.status).toBe(500);
    expect((await json(res)).error).toMatch(
      /dependency-lifecycle\.mjs is missing/,
    );
    expect(execFileMock).not.toHaveBeenCalled();
  });

  test.each(SUPERVISION_CASES)(
    'GET under a supervisor (%s) keeps the comparison facts and states %s with its remedy',
    async (_label, code, env, phrase) => {
      armBehindSourceCheckout(tmpGitRoot());
      stubSupervisionEnv(env);

      const body = await json(await createApp().request('/core-update'));

      expect(body).toMatchObject({
        installKind: 'source-checkout',
        applyMethod: 'git-pull',
        behind: 3,
        updateAvailable: true,
        selfUpdateUnavailableCode: code,
      });
      expect(body.selfUpdateUnavailableReason).toContain(phrase);
      expect(body.selfUpdateUnavailableReason).toContain(
        '"station service stop"',
      );
      expect(body.selfUpdateUnavailableReason).toContain('"station upgrade"');
      expect(body.selfUpdateUnavailableReason).not.toContain('`');
    },
  );

  test('GET on an unsupervised checkout states no refusal', async () => {
    armBehindSourceCheckout(tmpGitRoot());

    const body = await json(await createApp().request('/core-update'));

    expect(body.updateAvailable).toBe(true);
    expect(body.selfUpdateUnavailableCode).toBeNull();
    expect(body.selfUpdateUnavailableReason).toBeNull();
  });
});

describe('POST /core-update under the process supervisor (#3851 handoff)', () => {
  /** The supervisor's side of the generation IPC channel. */
  class SupervisorChannel extends EventEmitter {
    readonly env: NodeJS.ProcessEnv = { STATION_SUPERVISOR_IPC: '1' };
    connected = true;
    readonly sent: CoreToSupervisorMessage[] = [];
    exit = vi.fn();
    send = (
      message: CoreToSupervisorMessage,
      _handle?: unknown,
      _options?: undefined,
      callback?: (error: Error | null) => void,
    ) => {
      this.sent.push(message);
      callback?.(null);
      return true;
    };
    deliver(message: unknown): void {
      this.emit('message', message, undefined);
    }
  }

  // Created first, so its after-hook removes the directory after the others run.
  const makeTempDir = trackTempDirs();
  let gitRoot: string;
  let channel: SupervisorChannel;

  beforeEach(async () => {
    gitRoot = makeTempDir('core-update-supervised-');
    writeOwnedDependencyLifecycle(gitRoot);
    vi.mocked(resolveInstallProvenance).mockReturnValue({
      installKind: 'source-checkout',
      gitRoot,
      branch: 'main',
      sha: 'abc1234',
    });
    vi.mocked(execGit).mockImplementation(async (args: string[]) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { stdout: `${SHA}\n`, stderr: '' } as never;
      }
      return { stdout: '', stderr: '' } as never;
    });
    spawnMock.mockReset();
    execFileMock.mockClear();
    // What a supervisor sets on every generation it forks.
    vi.stubEnv('STATION_SUPERVISOR_IPC', '1');
    vi.stubEnv('STATION_SUPERVISOR_PID', '4242');
    vi.stubEnv('STATION_SERVICE_MANAGED', '1');
    vi.stubEnv('STATION_INSTANCE_ID', 'work');
    channel = new SupervisorChannel();
    const link = new SupervisorLink({
      process: channel,
      log: () => {},
      drainIdleGraceMs: 10,
    });
    const parked = link.park();
    channel.deliver({ type: 'promote', listeners: [] });
    await parked;
    link.onDrain(() => {});
    installListenerLink(link);
  });

  afterEach(() => {
    installListenerLink(null);
    vi.unstubAllEnvs();
  });

  async function postWhenAsked(
    answer: (requestId: unknown) => unknown,
  ): Promise<Response> {
    const response = createApp().request('/core-update', { method: 'POST' });
    await vi.waitFor(() =>
      expect(channel.sent.some((m) => m.type === 'handoff.request')).toBe(true),
    );
    const request = channel.sent.find(
      (m): m is CoreHandoffRequestMessage => m.type === 'handoff.request',
    );
    channel.deliver(answer(request?.requestId));
    return response;
  }

  test('GET offers the update although the supervisor and service markers are set', async () => {
    vi.mocked(execGit).mockImplementation(async (args: string[]) => {
      if (args[0] === 'rev-list') return { stdout: '0\n', stderr: '' } as never;
      return { stdout: `${SHA}\n`, stderr: '' } as never;
    });
    const body = await json(await createApp().request('/core-update'));
    expect(body.selfUpdateUnavailableCode).toBeNull();
    expect(body.selfUpdateUnavailableReason).toBeNull();
  });

  test('builds its own instance and hands off instead of spawning a replacement', async () => {
    const response = await postWhenAsked(() => ({
      type: 'drain',
      deadlineMs: 1_000,
    }));
    const body = await json(response);
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({
      success: true,
      restarting: true,
      restart: { expectedHash: SHA.slice(0, 7), expectedInstanceId: 'work' },
    });
    expect(execFileCommands()).toContainEqual([
      joinPath(gitRoot, 'station'),
      ['build', '--instance=work'],
    ]);
    // No replacement process and no watchdog: the handoff replaces it.
    expect(spawnMock).not.toHaveBeenCalled();
    expect(
      readSelfUpdateRestartRecord(restartStateFilePath(gitRoot)),
    ).toMatchObject({ status: 'pending', hash: SHA.slice(0, 7), pid: 0 });
  });

  test('a second apply while the first hands off is refused without another pull', async () => {
    const app = createApp();
    const first = app.request('/core-update', { method: 'POST' });
    await vi.waitFor(() =>
      expect(channel.sent.some((m) => m.type === 'handoff.request')).toBe(true),
    );
    channel.deliver({ type: 'drain', deadlineMs: 1_000 });
    expect((await first).status).toBe(200);
    const pulls = () =>
      vi.mocked(execGit).mock.calls.filter(([args]) => args[0] === 'pull')
        .length;
    const pulled = pulls();

    const second = await app.request('/core-update', { method: 'POST' });
    expect(second.status).toBe(409);
    expect(await json(second)).toMatchObject({
      success: false,
      restarting: true,
    });
    expect(pulls()).toBe(pulled);
  });

  test('a refused update can be retried: the in-flight guard lets the next apply run', async () => {
    const app = createApp();
    const pulls = () =>
      vi.mocked(execGit).mock.calls.filter(([args]) => args[0] === 'pull')
        .length;
    const asked = () =>
      channel.sent.filter((m) => m.type === 'handoff.request');

    const first = app.request('/core-update', { method: 'POST' });
    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    channel.deliver({
      type: 'handoff.refused',
      requestId: asked()[0]?.requestId,
      reason: 'busy',
    });
    expect((await first).status).toBe(409);
    const pulledOnce = pulls();

    const retry = app.request('/core-update', { method: 'POST' });
    await vi.waitFor(() => expect(asked()).toHaveLength(2));
    expect(pulls()).toBe(pulledOnce + 1);
    channel.deliver({ type: 'drain', deadlineMs: 1_000 });
    expect((await retry).status).toBe(200);
  });

  test('a failed build can be retried too', async () => {
    const app = createApp();
    execFileMock.mockImplementationOnce((...args: unknown[]) => {
      const callback = args.find((arg) => typeof arg === 'function') as
        | ((error: unknown, result: unknown) => void)
        | undefined;
      callback?.(new Error('install failed'), { stdout: '', stderr: '' });
    });
    expect((await app.request('/core-update', { method: 'POST' })).status).toBe(
      500,
    );
    const retry = app.request('/core-update', { method: 'POST' });
    await vi.waitFor(() =>
      expect(channel.sent.some((m) => m.type === 'handoff.request')).toBe(true),
    );
    channel.deliver({ type: 'drain', deadlineMs: 1_000 });
    expect((await retry).status).toBe(200);
  });

  test('with no supervisor to answer, the restart record says so instead of staying pending', async () => {
    // Supervised by its environment, but no link answers: as when the
    // supervisor never replies within the handoff answer bound.
    installListenerLink(null);
    const response = await createApp().request('/core-update', {
      method: 'POST',
    });
    expect(response.status).toBe(409);
    expect((await json(response)).error).toContain(
      'no supervisor runs this server',
    );
    expect(
      readSelfUpdateRestartRecord(restartStateFilePath(gitRoot)),
    ).toMatchObject({ status: 'failed', failureCode: 'handoff-unanswered' });
  });

  test('a refused handoff keeps this server, says so, and records the failure', async () => {
    const response = await postWhenAsked((requestId) => ({
      type: 'handoff.refused',
      requestId,
      reason: 'busy',
    }));
    expect(response.status).toBe(409);
    const body = await json(response);
    expect(body.success).toBe(false);
    expect(body.error).toContain('the supervisor refused the handoff (busy)');
    expect(spawnMock).not.toHaveBeenCalled();
    expect(
      readSelfUpdateRestartRecord(restartStateFilePath(gitRoot)),
    ).toMatchObject({
      status: 'failed',
      failureCode: 'handoff-refused',
      pid: process.pid,
    });
  });
});

describe('performGitPullRestart (station#1903)', () => {
  test('spawns the new server, then spawns a DETACHED watchdog carrying the health-check target, and exits', () => {
    const childHandle = { pid: 5555, unref: vi.fn() };
    const watchdogHandle = { pid: 6666, unref: vi.fn() };
    const spawnFn = vi
      .fn()
      .mockReturnValueOnce(childHandle)
      .mockReturnValueOnce(watchdogHandle);
    const exitFn = vi.fn();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    vi.stubEnv('STATION_SUPERVISOR_PID', 'old-supervisor');
    vi.stubEnv('STATION_SERVICE_MANAGED', '1');

    performGitPullRestart({
      gitRoot: '/repo',
      port: '3141',
      newHash: 'def5678',
      newHashFull: 'def5678'.padEnd(40, '0'),
      instanceId: 'default',
      restartStatePath: '/repo/.station/self-update-restart.json',
      startedAt: '2026-08-02T03:28:43.483Z',
      moduleDir: '/repo/dist-server',
      logger,
      spawnFn,
      exitFn,
    });

    expect(spawnFn).toHaveBeenNthCalledWith(
      1,
      process.execPath,
      ['dist-server/command-station.js'],
      expect.objectContaining({
        cwd: '/repo',
        detached: true,
        env: expect.objectContaining({
          // The new server must report ITS OWN identity via
          // /api/system/status — inheriting the parent's env unchanged
          // would leave it reporting the OLD build's sha/instanceId, and
          // the watchdog's identity check would never verify a genuinely
          // successful restart (archive#1903 review finding 1).
          STATION_BUILD_SHA: 'def5678'.padEnd(40, '0'),
          STATION_INSTANCE_ID: 'default',
        }),
      }),
    );
    expect(spawnFn.mock.calls[0][2].env).not.toHaveProperty(
      'STATION_SUPERVISOR_PID',
    );
    // Deliberately inherited (#2674): the replacement still lives in the
    // service's unit, and this marker is what lets IT refuse a later in-place
    // update now that the PID is gone. This spawn does not use the child-env
    // scrub, which removes the marker for every other child.
    expect(spawnFn.mock.calls[0][2].env).toMatchObject({
      STATION_SERVICE_MANAGED: '1',
    });
    expect(childHandle.unref).toHaveBeenCalled();

    const [watchdogCmd, watchdogArgs, watchdogOpts] = spawnFn.mock.calls[1] as [
      string,
      string[],
      Record<string, unknown>,
    ];
    expect(watchdogCmd).toBe(process.execPath);
    // Built with path.join, so in the platform's own separators.
    expect(watchdogArgs[0]).toBe(
      joinPath('/repo/dist-server', 'self-update-watchdog.js'),
    );
    expect(JSON.parse(watchdogArgs[1])).toMatchObject({
      pid: 5555,
      port: 3141,
      hash: 'def5678',
      instanceId: 'default',
      gitRoot: '/repo',
    });
    expect(watchdogOpts).toMatchObject({ cwd: '/repo', detached: true });
    expect(watchdogHandle.unref).toHaveBeenCalled();

    // The parent MUST still exit even though it can no longer verify
    // anything itself — exiting is what frees the port for the child.
    expect(exitFn).toHaveBeenCalledWith(0);
  });

  test('a watchdog spawn failure is logged but the parent still exits (the port must still be freed)', () => {
    const childHandle = { pid: 5555, unref: vi.fn() };
    const spawnFn = vi
      .fn()
      .mockReturnValueOnce(childHandle)
      .mockImplementationOnce(() => {
        throw new Error('ENOENT: self-update-watchdog.js not found');
      });
    const exitFn = vi.fn();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    performGitPullRestart({
      gitRoot: '/repo',
      port: '3141',
      newHash: 'def5678',
      newHashFull: 'def5678'.padEnd(40, '0'),
      instanceId: 'default',
      restartStatePath: '/repo/.station/self-update-restart.json',
      startedAt: '2026-08-02T03:28:43.483Z',
      moduleDir: '/repo/dist-server',
      logger,
      spawnFn,
      exitFn,
    });

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('health-verification watchdog'),
      expect.anything(),
    );
    expect(exitFn).toHaveBeenCalledWith(0);
  });

  test('no pid from the child spawn logs an error and still exits, spawning no watchdog', () => {
    const spawnFn = vi
      .fn()
      .mockReturnValueOnce({ pid: undefined, unref: vi.fn() });
    const exitFn = vi.fn();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    performGitPullRestart({
      gitRoot: '/repo',
      port: '3141',
      newHash: 'def5678',
      newHashFull: 'def5678'.padEnd(40, '0'),
      instanceId: 'default',
      restartStatePath: '/repo/.station/self-update-restart.json',
      startedAt: '2026-08-02T03:28:43.483Z',
      moduleDir: '/repo/dist-server',
      logger,
      spawnFn,
      exitFn,
    });

    expect(spawnFn).toHaveBeenCalledTimes(1); // only the child attempt
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('no pid'),
    );
    expect(exitFn).toHaveBeenCalledWith(0);
  });
});
