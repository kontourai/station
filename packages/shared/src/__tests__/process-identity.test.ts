/**
 * station#2904 — `birthProvesReuse`, the single comparison seam for every
 * birth-aware liveness check (findRunning, the shared-home warning, the
 * adopt guard, claimDesktopSidecar).
 *
 * The fail-open branch IS the fix and had zero test power before this file:
 * `lookupProcessBirthFingerprint` returns NULL on any probe failure — never
 * undefined — so the earlier `observed !== undefined` sentinels were
 * tautologies, and a transient `ps` timeout read a LIVE instance as
 * pid-reused. Delete the `observed == null` guard and only the failure-path
 * test here reds; everything else stays green, which is exactly how the
 * defect shipped the first time.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { withoutStationCredentials } from '../child-workload.js';
import {
  birthProvesReuse,
  describeProcessBirthProbe,
  describeRecentProcessBirthProbeFailures,
  lookupProcessBirthFingerprint,
  lookupProcessBirthFingerprintAsync,
  lookupWindowsProcessImageIdentity,
  probeExactProcessIdentity,
  probeExactProcessIdentityAsync,
  processBirthPredatesCurrentBoot,
  resolveOwnProcessIdentity,
  WINDOWS_OWN_PROCESS_BIRTH_DEADLINE_MS,
  WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS,
  WINDOWS_OWN_PROCESS_BIRTH_RETRY_DELAY_MS,
  WINDOWS_OWN_PROCESS_BIRTH_RETRY_TIMEOUT_MS,
  WINDOWS_OWN_PROCESS_BIRTH_TIMEOUT_MS,
  WINDOWS_PROCESS_IMAGE_IDENTITY_TIMEOUT_MS,
} from '../process-identity.mjs';
import { windowsPowerShell7Path } from '../windows-system-utility.mjs';

// The portable-archive smoke's launcher environment (#2675): only System32
// and the Windows directory on PATH, so a bare `powershell.exe` cannot be
// found — Windows PowerShell lives under System32\WindowsPowerShell\v1.0.
const MINIMAL_WINDOWS_ENV = {
  SystemRoot: 'D:\\WinRoot',
  PATH: 'D:\\WinRoot\\System32;D:\\WinRoot',
};
const MINIMAL_ENV_POWERSHELL =
  'D:\\WinRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

describe('birthProvesReuse (station#2904)', () => {
  test('only ESRCH makes the exact-identity liveness probe dead', () => {
    const failure = (code?: string) => () => {
      const error = new Error(
        'injected signal-0 failure',
      ) as NodeJS.ErrnoException;
      if (code) error.code = code;
      throw error;
    };
    expect(probeExactProcessIdentity(42, { kill: failure('ESRCH') })).toEqual({
      state: 'dead',
    });
    // EPERM with an unreadable birth stays unavailable: nothing proves reuse.
    expect(
      probeExactProcessIdentity(42, {
        kill: failure('EPERM'),
        lookup: () => null,
      }),
    ).toEqual({ state: 'unavailable' });
    expect(
      probeExactProcessIdentity(42, {
        kill: failure(),
        lookup: () => 'birth-never-read',
      }),
    ).toEqual({
      state: 'unavailable',
    });
  });

  // #3563: EPERM proves the pid EXISTS (it belongs to another user), so it is
  // not a reason to skip the birth lookup. A dead owner's pid reused by a
  // foreign process used to read as `unavailable`, which every birth-aware
  // caller treats as live, so it fenced the owner's work until a later boot.
  test('EPERM still reads the birth, so a foreign reused pid is decidable', async () => {
    const eperm = () => {
      const error = new Error('injected EPERM') as NodeJS.ErrnoException;
      error.code = 'EPERM';
      throw error;
    };
    const lookups: number[] = [];
    expect(
      probeExactProcessIdentity(42, {
        platform: 'darwin',
        kill: eperm,
        lookup: (pid: number) => {
          lookups.push(pid);
          return 'foreign-birth';
        },
      }),
    ).toEqual({
      state: 'exact',
      identity: { pid: 42, start: 'foreign-birth' },
    });
    expect(lookups).toEqual([42]);
    await expect(
      probeExactProcessIdentityAsync(42, {
        platform: 'darwin',
        kill: eperm,
        lookup: async () => 'foreign-birth',
      }),
    ).resolves.toEqual({
      state: 'exact',
      identity: { pid: 42, start: 'foreign-birth' },
    });
    await expect(
      probeExactProcessIdentityAsync(42, {
        platform: 'darwin',
        kill: eperm,
        lookup: async () => null,
      }),
    ).resolves.toEqual({ state: 'unavailable' });
  });

  // #3563 fix round 1: on Windows libuv reports EPERM for elevated,
  // other-user and service processes, and a denied StartTime read cannot be
  // told apart from a real birth by the caller. Until a real non-elevated
  // caller proves the lookup there, EPERM stays `unavailable` on win32.
  test('EPERM on win32 stays unavailable without trusting a birth lookup', async () => {
    const eperm = () => {
      const error = new Error('injected EPERM') as NodeJS.ErrnoException;
      error.code = 'EPERM';
      throw error;
    };
    const lookups: number[] = [];
    expect(
      probeExactProcessIdentity(42, {
        platform: 'win32',
        kill: eperm,
        lookup: (pid: number) => {
          lookups.push(pid);
          return '2026-01-01T00:00:00.0000000Z';
        },
      }),
    ).toEqual({ state: 'unavailable' });
    await expect(
      probeExactProcessIdentityAsync(42, {
        platform: 'win32',
        kill: eperm,
        lookup: async (pid: number) => {
          lookups.push(pid);
          return '2026-01-01T00:00:00.0000000Z';
        },
      }),
    ).resolves.toEqual({ state: 'unavailable' });
    expect(lookups).toEqual([]);
  });

  // DateTime.MinValue is what a PowerShell probe prints when StartTime throws
  // and the script carries on. It is no process's birth (FILETIME starts in
  // 1601), so it must read as an unreadable birth, never as a reused pid.
  test('a Windows DateTime.MinValue birth is unreadable, not a different birth', () => {
    const exec = () => '0001-01-01T00:00:00.0000000Z\r\n';
    expect(
      lookupProcessBirthFingerprint(42, {
        platform: 'win32',
        exec,
        env: { SystemRoot: 'C:\\Windows' },
      }),
    ).toBeNull();
    expect(
      probeExactProcessIdentity(42, {
        platform: 'win32',
        exec,
        env: { SystemRoot: 'C:\\Windows' },
        alive: () => 'alive',
      }),
    ).toEqual({ state: 'unavailable' });
  });

  test('the Windows birth command stops on its first error', () => {
    let script = '';
    lookupProcessBirthFingerprint(42, {
      platform: 'win32',
      exec: (_file: string, args: readonly string[]) => {
        script = args[args.length - 1] ?? '';
        return '2026-01-01T00:00:00.0000000Z';
      },
      env: { SystemRoot: 'C:\\Windows' },
    });
    expect(script.startsWith("$ErrorActionPreference = 'Stop'; ")).toBe(true);
  });

  test('a probe FAILURE is not proof of reuse — fail-open', () => {
    // The discriminating case. The injected exec throws, the lookup returns
    // null, and null must read as "no proof", never as a mismatch.
    const throwingExec = () => {
      throw new Error('injected ps failure');
    };
    expect(
      birthProvesReuse('Mon Aug 17 13:00:00 2026', process.pid, {
        platform: 'darwin',
        exec: throwingExec,
      }),
    ).toBe(false);
  });

  test('an EMPTY probe result is not proof of reuse either', () => {
    // `ps` printing nothing for a pid also yields null via `.trim() || null`.
    const emptyExec = () => '';
    expect(
      birthProvesReuse('Mon Aug 17 13:00:00 2026', process.pid, {
        platform: 'darwin',
        exec: emptyExec,
      }),
    ).toBe(false);
  });

  test('a genuine mismatch IS proof of reuse', () => {
    const observedExec = () => 'Mon Aug 17 13:00:00 2026\n';
    expect(
      birthProvesReuse('Tue Jan  6 01:02:03 2026', process.pid, {
        platform: 'darwin',
        exec: observedExec,
      }),
    ).toBe(true);
  });

  test('a match is not reuse', () => {
    const observedExec = () => 'Mon Aug 17 13:00:00 2026\n';
    expect(
      birthProvesReuse('Mon Aug 17 13:00:00 2026', process.pid, {
        platform: 'darwin',
        exec: observedExec,
      }),
    ).toBe(false);
  });

  test('no recorded birth means nothing to prove', () => {
    expect(birthProvesReuse(undefined, process.pid)).toBe(false);
    expect(birthProvesReuse(null, process.pid)).toBe(false);
    expect(birthProvesReuse('', process.pid)).toBe(false);
  });

  test('the real probe is env-pinned: stable for the same live process', () => {
    // The writer/reader skew defense (LC_ALL=C + TZ=UTC): the same live
    // process must fingerprint identically across reads, or every consumer
    // treats a live instance as pid-reused — the lazy-start-competitor
    // hazard this seam exists to prevent.
    const first = lookupProcessBirthFingerprint(process.pid);
    const second = lookupProcessBirthFingerprint(process.pid);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(birthProvesReuse(first, process.pid)).toBe(false);
  });

  test('reads Windows creation time from the process handle with guard-identical precision', () => {
    const canonical = '2026-08-29T16:16:27.1234567Z';
    const exec = vi.fn<
      (
        file: string,
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => string
    >(() => `${canonical}\n`);
    expect(
      lookupProcessBirthFingerprint(42, {
        platform: 'win32',
        exec,
        env: MINIMAL_WINDOWS_ENV,
      }),
    ).toBe(canonical);
    expect(exec).toHaveBeenCalledWith(
      MINIMAL_ENV_POWERSHELL,
      expect.arrayContaining([
        '-Command',
        expect.stringMatching(
          /GetProcessById\(42\).*Ticks % 10.*yyyy-MM-ddTHH:mm:ss\.fffffffZ/,
        ),
      ]),
      expect.objectContaining({ encoding: 'utf8', windowsHide: true }),
    );
    expect(exec.mock.calls[0]?.[1]?.join(' ') ?? '').not.toContain(
      'Get-CimInstance',
    );
    expect(
      lookupProcessBirthFingerprint(42, {
        platform: 'win32',
        exec: () => '2026-02-30T16:16:27.1234567Z\n',
      }),
    ).toBeNull();
    expect(
      lookupProcessBirthFingerprint(42, {
        platform: 'win32',
        exec: () => '08/29/2026 16:16:27\n',
      }),
    ).toBeNull();
    expect(
      lookupProcessBirthFingerprint(42, {
        platform: 'win32',
        exec: () => '0000-01-01T00:00:00.0000000Z\n',
      }),
    ).toBeNull();
    expect(
      birthProvesReuse(canonical, 42, {
        platform: 'win32',
        exec: () => '2026-08-29T16:16:27.1234568Z\n',
      }),
    ).toBe(true);
  });

  test('uses the same direct Windows creation-time authority asynchronously', async () => {
    const canonical = '2026-08-29T16:16:27.1234567Z';
    const exec = vi.fn(async () => `${canonical}\n`);
    await expect(
      lookupProcessBirthFingerprintAsync(42, {
        platform: 'win32',
        exec,
        env: MINIMAL_WINDOWS_ENV,
      }),
    ).resolves.toBe(canonical);
    expect(exec).toHaveBeenCalledWith(
      MINIMAL_ENV_POWERSHELL,
      expect.arrayContaining([
        '-Command',
        expect.stringContaining('yyyy-MM-ddTHH:mm:ss.fffffffZ'),
      ]),
      expect.objectContaining({ encoding: 'utf8', windowsHide: true }),
    );
    await expect(
      lookupProcessBirthFingerprintAsync(42, {
        platform: 'win32',
        exec: async () => '0000-01-01T00:00:00.0000000Z\n',
      }),
    ).resolves.toBeNull();
    await expect(
      lookupProcessBirthFingerprintAsync(42, {
        platform: 'win32',
        exec: async () => 'August 29, 2026\n',
      }),
    ).resolves.toBeNull();
  });

  test('own-process publication retries the same direct Windows authority after a transient unavailable probe', () => {
    const canonical = '2026-08-29T16:16:27.1234567Z';
    const exec = vi
      .fn<
        (
          file: string,
          args: readonly string[],
          options?: Record<string, unknown>,
        ) => string
      >()
      .mockReturnValueOnce('')
      .mockReturnValue(canonical);
    const alive = vi.fn(() => 'alive' as const);
    const wait = vi.fn();
    expect(
      resolveOwnProcessIdentity(42, {
        platform: 'win32',
        exec,
        alive,
        wait,
        env: MINIMAL_WINDOWS_ENV,
      }),
    ).toEqual({
      state: 'exact',
      identity: { pid: 42, start: '2026-08-29T16:16:27.1234567Z' },
    });
    expect(exec).toHaveBeenCalledTimes(2);
    expect(exec.mock.calls.map((call) => call[0])).toEqual([
      MINIMAL_ENV_POWERSHELL,
      'pwsh.exe',
    ]);
    expect(exec.mock.calls[1]?.[1]).toEqual(exec.mock.calls[0]?.[1]);
    expect(alive).toHaveBeenCalledTimes(2);
    expect(exec.mock.calls.map((call) => call[2]?.timeout)).toEqual([
      WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS,
      WINDOWS_OWN_PROCESS_BIRTH_RETRY_TIMEOUT_MS,
    ]);
    expect(wait).toHaveBeenCalledWith(WINDOWS_OWN_PROCESS_BIRTH_RETRY_DELAY_MS);
  });

  test('own-process publication exhausts its bounded direct probes without granting PID-only ownership', () => {
    const unavailable = vi.fn(() => null);
    const wait = vi.fn();
    expect(
      resolveOwnProcessIdentity(42, {
        platform: 'win32',
        lookup: unavailable,
        alive: () => 'alive',
        wait,
      }),
    ).toEqual({ state: 'unavailable' });
    expect(unavailable).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledOnce();

    const deadlineLookup = vi.fn(() => null);
    const deadlineWait = vi.fn();
    const now = vi
      .fn<() => number>()
      .mockReturnValueOnce(0)
      .mockReturnValue(WINDOWS_OWN_PROCESS_BIRTH_DEADLINE_MS);
    expect(
      resolveOwnProcessIdentity(42, {
        platform: 'win32',
        lookup: deadlineLookup,
        alive: () => 'alive',
        now,
        wait: deadlineWait,
      }),
    ).toEqual({ state: 'unavailable' });
    expect(deadlineLookup).toHaveBeenCalledOnce();
    expect(deadlineWait).not.toHaveBeenCalled();
  });

  test('stops own-process retries when the PID dies', () => {
    const lookup = vi.fn(() => null);
    const alive = vi
      .fn<() => 'alive' | 'dead'>()
      .mockReturnValueOnce('alive')
      .mockReturnValue('dead');
    const wait = vi.fn();
    expect(
      resolveOwnProcessIdentity(42, {
        platform: 'win32',
        lookup,
        alive,
        wait,
      }),
    ).toEqual({ state: 'dead' });
    expect(lookup).toHaveBeenCalledOnce();
    expect(alive).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledOnce();
  });

  test('own-process publication retries a transient POSIX probe failure within a bound (#2470)', () => {
    // Our own pid is alive, so a null is a macOS `ps` that hit its short
    // timeout under load. The saved Station lock relied on this retry before
    // it moved onto the shared resolver.
    const lookup = vi
      .fn<(pid: number) => string | null>()
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(null)
      .mockReturnValue('Mon Aug 17 13:25:00 2026');
    const wait = vi.fn();
    expect(
      resolveOwnProcessIdentity(42, {
        platform: 'darwin',
        lookup,
        alive: () => 'alive',
        wait,
      }),
    ).toEqual({
      state: 'exact',
      identity: { pid: 42, start: 'Mon Aug 17 13:25:00 2026' },
    });
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[100], [100]]);

    const unavailable = vi.fn(() => null);
    const exhaustedWait = vi.fn();
    expect(
      resolveOwnProcessIdentity(42, {
        platform: 'linux',
        lookup: unavailable,
        alive: () => 'alive',
        wait: exhaustedWait,
      }),
    ).toEqual({ state: 'unavailable' });
    expect(unavailable).toHaveBeenCalledTimes(3);
    expect(exhaustedWait).toHaveBeenCalledTimes(2);
  });

  test('keeps claimant and reclaim identity probes single-attempt on Windows', () => {
    const lookup = vi.fn(() => null);
    expect(
      probeExactProcessIdentity(42, {
        platform: 'win32',
        lookup,
        alive: () => 'alive',
      }),
    ).toEqual({ state: 'unavailable' });
    expect(lookup).toHaveBeenCalledOnce();
  });

  test('gives only own-process publication the larger bounded shell-start budget', () => {
    const canonical = '2026-08-29T16:16:27.1234567Z';
    const exec = vi.fn<
      (
        file: string,
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => string
    >(() => canonical);
    const common = {
      platform: 'win32' as const,
      exec,
      alive: () => 'alive' as const,
    };

    expect(WINDOWS_OWN_PROCESS_BIRTH_TIMEOUT_MS).toBe(
      WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS,
    );

    expect(resolveOwnProcessIdentity(42, common).state).toBe('exact');
    expect(exec.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({
        timeout: WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS,
      }),
    );

    expect(probeExactProcessIdentity(42, common).state).toBe('exact');
    expect(exec.mock.calls[1]?.[2]).toEqual(
      expect.objectContaining({ timeout: 1_500 }),
    );
  });

  test('resolves Windows PowerShell by its System32 path, not PATH, for every birth lookup (#2675)', async () => {
    const canonical = '2026-08-29T16:16:27.1234567Z';
    const spawned: string[] = [];
    // A PATH-searching spawn: it finds only what is literally on PATH, like
    // libuv does for a bare command name.
    const pathOnly = (file: string) => {
      spawned.push(file);
      if (!file.includes('\\')) {
        const error = new Error(
          `spawnSync ${file} ENOENT`,
        ) as NodeJS.ErrnoException;
        error.code = 'ENOENT';
        throw error;
      }
      return `${canonical}\n`;
    };
    const dependencies = {
      platform: 'win32' as const,
      env: MINIMAL_WINDOWS_ENV,
      alive: () => 'alive' as const,
      wait: () => {},
    };

    // The lifecycle lock's own-birth lookup (lookupProcessBirthFingerprintCached
    // -> lookupProcessBirthFingerprint with no windowsShell).
    expect(
      lookupProcessBirthFingerprint(42, { ...dependencies, exec: pathOnly }),
    ).toBe(canonical);
    await expect(
      lookupProcessBirthFingerprintAsync(42, {
        ...dependencies,
        exec: async (file: string) => pathOnly(file),
      }),
    ).resolves.toBe(canonical);
    // Coordinator publication: the first attempt must succeed, not burn its
    // budget on an unresolvable bare name and fall through to pwsh.
    expect(
      resolveOwnProcessIdentity(42, { ...dependencies, exec: pathOnly }),
    ).toEqual({ state: 'exact', identity: { pid: 42, start: canonical } });
    expect(spawned).toEqual([
      MINIMAL_ENV_POWERSHELL,
      MINIMAL_ENV_POWERSHELL,
      MINIMAL_ENV_POWERSHELL,
    ]);

    // WINDIR stands in when SystemRoot is absent.
    const windirExec = vi.fn((_file: string) => canonical);
    lookupProcessBirthFingerprint(42, {
      platform: 'win32',
      env: { WINDIR: 'E:\\Windows' },
      exec: windirExec,
    });
    expect(windirExec.mock.calls[0]?.[0]).toBe(
      'E:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );

    // A relative or UNC SystemRoot is refused (fail closed to null), never
    // turned into a PATH or network lookup.
    const refused = vi.fn(() => canonical);
    for (const SystemRoot of ['Windows', '\\\\server\\share\\Windows']) {
      expect(
        lookupProcessBirthFingerprint(42, {
          platform: 'win32',
          env: { SystemRoot },
          exec: refused,
        }),
      ).toBeNull();
    }
    expect(refused).not.toHaveBeenCalled();
  });

  test('retries the own-process probe with PowerShell 7 from its install path on a minimal PATH (#2805)', () => {
    const canonical = '2026-08-29T16:16:27.1234567Z';
    // The smoke's scrubbed environment names no ProgramFiles: PowerShell 7's
    // default location is Program Files on the Windows directory's drive.
    const pwsh7 = 'D:\\Program Files\\PowerShell\\7\\pwsh.exe';
    const spawned: string[] = [];
    const exec = (file: string) => {
      spawned.push(file);
      if (file === MINIMAL_ENV_POWERSHELL) {
        throw Object.assign(new Error('spawnSync powershell.exe ETIMEDOUT'), {
          code: 'ETIMEDOUT',
        });
      }
      if (!file.includes('\\')) {
        throw Object.assign(new Error(`spawnSync ${file} ENOENT`), {
          code: 'ENOENT',
        });
      }
      return `${canonical}\n`;
    };
    const probed: string[] = [];
    expect(
      resolveOwnProcessIdentity(42, {
        platform: 'win32',
        env: MINIMAL_WINDOWS_ENV,
        fileExists: (path: string) => {
          probed.push(path);
          return path === pwsh7;
        },
        alive: () => 'alive',
        wait: () => {},
        exec,
      }),
    ).toEqual({ state: 'exact', identity: { pid: 42, start: canonical } });
    expect(spawned).toEqual([MINIMAL_ENV_POWERSHELL, pwsh7]);
    expect(probed).toEqual([pwsh7]);
  });

  test('locates PowerShell 7 by ProgramW6432, then ProgramFiles, then the system drive, else PATH (#2805)', () => {
    const at =
      (...present: string[]) =>
      (path: string) =>
        present.includes(path);
    const env = {
      ProgramW6432: 'E:\\Apps64',
      ProgramFiles: 'F:\\Apps',
      SystemRoot: 'D:\\WinRoot',
    };
    const w6432 = 'E:\\Apps64\\PowerShell\\7\\pwsh.exe';
    const programFiles = 'F:\\Apps\\PowerShell\\7\\pwsh.exe';
    const systemDrive = 'D:\\Program Files\\PowerShell\\7\\pwsh.exe';
    expect(windowsPowerShell7Path(env, at(w6432, programFiles))).toBe(w6432);
    expect(windowsPowerShell7Path(env, at(programFiles, systemDrive))).toBe(
      programFiles,
    );
    expect(windowsPowerShell7Path(env, at(systemDrive))).toBe(systemDrive);
    // Not installed at any standard location: PATH lookup, as before.
    expect(windowsPowerShell7Path(env, at())).toBe('pwsh.exe');
    // A throwing existence check is an absent file, not a probe failure.
    expect(
      windowsPowerShell7Path(env, () => {
        throw new Error('EACCES');
      }),
    ).toBe('pwsh.exe');
    // Relative and UNC locations are never consulted.
    const consulted: string[] = [];
    windowsPowerShell7Path(
      {
        ProgramW6432: 'Apps',
        ProgramFiles: '\\\\server\\share',
        SystemRoot: 'D:\\WinRoot',
      },
      (path) => {
        consulted.push(path);
        return false;
      },
    );
    expect(consulted).toEqual([systemDrive]);
  });

  test('names the default birth probe so a fail-closed lock can say which lookup failed (#2675)', () => {
    expect(describeProcessBirthProbe('win32', MINIMAL_WINDOWS_ENV)).toBe(
      `Windows PowerShell probe (${MINIMAL_ENV_POWERSHELL})`,
    );
    expect(describeProcessBirthProbe('win32', { SystemRoot: 'Windows' })).toBe(
      'Windows PowerShell probe (Windows SystemRoot must be a local absolute path)',
    );
    expect(describeProcessBirthProbe('linux')).toBe('/proc/<pid>/stat probe');
    expect(describeProcessBirthProbe('darwin')).toBe('`ps -o lstart=` probe');
  });

  test('records why a Windows birth probe returned nothing, bounded, until the next success (#2675)', async () => {
    const pid = 7331;
    const windows = { platform: 'win32' as const, env: MINIMAL_WINDOWS_ENV };
    const failWith = (fields: Record<string, unknown>) => () => {
      throw Object.assign(new Error('probe failed'), fields);
    };
    // Sync execFileSync timeout, with a stderr snippet clipped to a bound.
    expect(
      lookupProcessBirthFingerprint(pid, {
        ...windows,
        timeoutMs: 10_000,
        exec: failWith({ code: 'ETIMEDOUT', stderr: `x${' y'.repeat(400)}` }),
      }),
    ).toBeNull();
    // Async execFile: a timeout kill, then a non-zero exit (numeric code).
    await expect(
      lookupProcessBirthFingerprintAsync(pid, {
        ...windows,
        timeoutMs: 1_500,
        exec: async () =>
          failWith({ killed: true, signal: 'SIGKILL', code: null })(),
      }),
    ).resolves.toBeNull();
    await expect(
      lookupProcessBirthFingerprintAsync(pid, {
        ...windows,
        windowsShell: 'pwsh.exe',
        exec: async () => failWith({ code: 1, stderr: 'Access denied' })(),
      }),
    ).resolves.toBeNull();
    const described = describeRecentProcessBirthProbeFailures(pid);
    expect(described).toMatch(
      /^powershell\.exe timed out after 10000ms; stderr: x y y .*\.\.\.; powershell\.exe timed out after 1500ms; pwsh\.exe exited 1; stderr: Access denied$/,
    );
    expect(described.length).toBeLessThan(400);

    // Bounded history: a fourth failure evicts the oldest.
    lookupProcessBirthFingerprint(pid, {
      ...windows,
      exec: () => 'not a timestamp\n',
    });
    expect(describeRecentProcessBirthProbeFailures(pid)).toBe(
      'powershell.exe timed out after 1500ms; pwsh.exe exited 1; stderr: Access denied; powershell.exe printed no canonical start time: not a timestamp',
    );
    expect(describeRecentProcessBirthProbeFailures(pid + 1)).toBe('');

    // A success clears the pid's history: only failures since it explain a null.
    lookupProcessBirthFingerprint(pid, {
      ...windows,
      exec: () => '2026-08-29T16:16:27.1234567Z\n',
    });
    expect(describeRecentProcessBirthProbeFailures(pid)).toBe('');
  });
});

// #561: the orphan sweep drops a dead leader's record from an earlier boot
// without signaling. Every null below is a "cannot tell" the sweep must read
// as retain, never as either answer.
describe('processBirthPredatesCurrentBoot', () => {
  const sysctl =
    (output: string) =>
    (file: string, args: readonly string[]): string => {
      expect(file).toBe('sysctl');
      expect(args).toEqual(['-n', 'kern.boottime']);
      return output;
    };
  const bootOutput =
    '{ sec = 1790526207, usec = 331171 } Sun Sep 27 10:23:27 2026\n';

  test('compares an lstart birth with kern.boottime', () => {
    // 1790526207 is 2026-09-27T16:23:27Z.
    expect(
      processBirthPredatesCurrentBoot('Sun Sep 27 16:23:26 2026', {
        platform: 'darwin',
        exec: sysctl(bootOutput),
      }),
    ).toBe(true);
    expect(
      processBirthPredatesCurrentBoot('Sun Sep 27 16:23:27 2026', {
        platform: 'darwin',
        exec: sysctl(bootOutput),
      }),
    ).toBe(false);
  });

  test('compares a Linux birth with the current boot id', () => {
    const readFile = () => '0b6c3e9a-1f2d-4c5b-9a8e-7d6f5e4c3b2a\n';
    expect(
      processBirthPredatesCurrentBoot(
        'linux:0b6c3e9a-1f2d-4c5b-9a8e-7d6f5e4c3b2a:42',
        { platform: 'linux', readFile },
      ),
    ).toBe(false);
    expect(
      processBirthPredatesCurrentBoot(
        'linux:00000000-0000-0000-0000-000000000000:42',
        { platform: 'linux', readFile },
      ),
    ).toBe(true);
  });

  test('is null when the boot clock or the birth cannot be read', () => {
    expect(
      processBirthPredatesCurrentBoot('Sun Sep 27 14:23:26 2026', {
        platform: 'darwin',
        exec: () => {
          throw new Error('sysctl timed out');
        },
      }),
    ).toBeNull();
    expect(
      processBirthPredatesCurrentBoot('Sun Sep 27 14:23:26 2026', {
        platform: 'darwin',
        exec: sysctl('kern.boottime: unknown'),
      }),
    ).toBeNull();
    expect(
      processBirthPredatesCurrentBoot('linux:abc:1', {
        platform: 'linux',
        readFile: () => {
          throw new Error('ENOENT');
        },
      }),
    ).toBeNull();
    expect(
      processBirthPredatesCurrentBoot('not a birth', { platform: 'darwin' }),
    ).toBeNull();
    expect(
      processBirthPredatesCurrentBoot('Sun Sep 27 14:23:26 2026', {
        platform: 'win32',
      }),
    ).toBeNull();
  });
});

describe('lookupWindowsProcessImageIdentity (#2675)', () => {
  test('runs System32 PowerShell, never PATH, on the cold-start budget', () => {
    expect(WINDOWS_PROCESS_IMAGE_IDENTITY_TIMEOUT_MS).toBe(10_000);
    const calls: Array<{ command: string; options: Record<string, unknown> }> =
      [];
    const identity = lookupWindowsProcessImageIdentity(4242, {
      env: MINIMAL_WINDOWS_ENV,
      exec: (command, _args, options) => {
        calls.push({ command, options: options ?? {} });
        return `2026-10-11T09:15:02.1234560Z\r\n${Buffer.from('D:\\Station\\runtime\\node.exe').toString('base64')}\r\n`;
      },
    });
    expect(identity).toEqual({
      birth: '2026-10-11T09:15:02.1234560Z',
      image: 'D:\\Station\\runtime\\node.exe',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe(MINIMAL_ENV_POWERSHELL);
    expect(calls[0].options.timeout).toBe(10_000);
  });

  test('reads the start time with exactly the birth probe statements', () => {
    let birthScript = '';
    lookupProcessBirthFingerprint(4244, {
      platform: 'win32',
      env: MINIMAL_WINDOWS_ENV,
      exec: (_command, args) => {
        birthScript = String(args.at(-1));
        return '2026-10-11T09:15:02.1234560Z';
      },
    });
    let imageScript = '';
    lookupWindowsProcessImageIdentity(4244, {
      env: MINIMAL_WINDOWS_ENV,
      exec: (_command, args) => {
        imageScript = String(args.at(-1));
        return '';
      },
    });
    expect(birthScript).toContain('GetProcessById(4244)');
    expect(imageScript).toContain(
      `function Read-StationBirth { ${birthScript} }`,
    );
  });

  test('records why a probe produced nothing', () => {
    expect(
      lookupWindowsProcessImageIdentity(4243, {
        env: MINIMAL_WINDOWS_ENV,
        exec: () => {
          throw Object.assign(new Error('exit 3'), { status: 3 });
        },
      }),
    ).toBeNull();
    expect(describeRecentProcessBirthProbeFailures(4243)).toContain(
      'powershell.exe exited 3',
    );
  });
});

/**
 * #6019 S3: no probe this module starts receives the server's credentials.
 * The names are the server's reserved credential names; the first case
 * proves `withoutStationCredentials` withholds every one of them too, so the
 * two lists cannot drift apart in that direction. Only names and booleans
 * are kept as evidence, never an environment's values.
 */
describe('probe environments carry no Station credential (#6019 S3)', () => {
  const RESERVED = [
    'STATION_INTERNAL_API_TOKEN',
    'STATION_UI_BOOTSTRAP_TOKEN',
    'STATION_CONTROL_CALLER_TOKEN',
    'STATION_INTERNAL_TENANT',
    'STATION_OTEL_API_KEY',
    'STATION_TELEMETRY_API_KEY',
    'STATION_PRODUCT_TELEMETRY_KEY',
    'STATION_USAGE_TELEMETRY_KEY',
  ];
  const SENTINEL = 'synthetic-probe-sentinel';
  afterEach(() => vi.unstubAllEnvs());

  type ProbeOptions = { env?: NodeJS.ProcessEnv } | undefined;
  type SyncProbe = (
    command: string,
    args: readonly string[],
    options?: ProbeOptions,
  ) => string;
  type AsyncProbe = (
    command: string,
    args: readonly string[],
    options?: ProbeOptions,
  ) => Promise<string>;

  function plant(): void {
    for (const name of RESERVED) vi.stubEnv(name, SENTINEL);
    // A Windows spelling of one of them.
    vi.stubEnv('Station_Internal_Api_Token', SENTINEL);
    vi.stubEnv('STATION_PROBE_CONTROL', 'kept');
  }

  /** What each probe was started with: names and booleans only. */
  function evidence(calls: ReadonlyArray<Parameters<SyncProbe>>) {
    return calls.map(([command, , options]) => {
      const env = options?.env;
      return {
        command,
        envGiven: env !== undefined,
        withheldNamesPresent: Object.keys(env ?? {}).filter((name) =>
          RESERVED.includes(name.toUpperCase()),
        ),
        sentinelPresent: Object.values(env ?? {}).includes(SENTINEL),
        controlKept: env?.STATION_PROBE_CONTROL === 'kept',
      };
    });
  }

  function expectClean(calls: ReadonlyArray<Parameters<SyncProbe>>): void {
    expect(calls.length).toBeGreaterThan(0);
    for (const seen of evidence(calls)) {
      expect(seen).toEqual({
        command: seen.command,
        // An omitted env would inherit everything: it must be given.
        envGiven: true,
        withheldNamesPresent: [],
        sentinelPresent: false,
        controlKept: true,
      });
    }
  }

  test('the server scrub withholds the same names', () => {
    const env = Object.fromEntries(RESERVED.map((name) => [name, 'x']));
    expect(withoutStationCredentials(env)).toEqual({});
  });

  test('ps on macOS and the boot-time read, sync and async', async () => {
    plant();
    const exec = vi.fn<SyncProbe>((command) =>
      command === 'sysctl'
        ? '{ sec = 1, usec = 0 }'
        : 'Mon Jan  1 00:00:00 2026',
    );
    lookupProcessBirthFingerprint(4242, { platform: 'darwin', exec });
    processBirthPredatesCurrentBoot('Mon Jan  1 00:00:00 2026', {
      platform: 'darwin',
      exec,
    });
    const execAsync = vi.fn<AsyncProbe>(async () => 'Mon Jan  1 00:00:00 2026');
    await lookupProcessBirthFingerprintAsync(4242, {
      platform: 'darwin',
      exec: execAsync,
    });
    expect(exec.mock.calls.map(([command]) => command)).toEqual([
      'ps',
      'sysctl',
    ]);
    expectClean(exec.mock.calls);
    expectClean(execAsync.mock.calls);
  });

  test('the Windows PowerShell probes, sync and async', async () => {
    plant();
    const windowsEnv = { SystemRoot: 'C:\\Windows' };
    const exec = vi.fn<SyncProbe>(() => '');
    lookupProcessBirthFingerprint(4242, {
      platform: 'win32',
      exec,
      env: windowsEnv,
      fileExists: () => false,
    });
    lookupWindowsProcessImageIdentity(4242, { exec, env: windowsEnv });
    const execAsync = vi.fn<AsyncProbe>(async () => '');
    await lookupProcessBirthFingerprintAsync(4242, {
      platform: 'win32',
      exec: execAsync,
      env: windowsEnv,
      fileExists: () => false,
    });
    expectClean(exec.mock.calls);
    expectClean(execAsync.mock.calls);
  });
});
