import { ChildProcess, execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { windowsSystemUtilityPath } from '@kontourai/station-shared/windows-system-utility';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  captureOwnedProcessOutput,
  executeOwnedCommand,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../../../scripts/lib/owned-process.mjs';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { isPtyUnavailableError } from '../../domain/pty-adapter.js';
import { NodePtyAdapter } from '../node-pty-adapter.js';

const census = vi.hoisted(() => ({ read: vi.fn() }));
const workloads = vi.hoisted(() => ({ prepare: vi.fn() }));
vi.mock('@kontourai/station-shared/child-workload', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-shared/child-workload')
  >()),
  prepareChildWorkload: workloads.prepare,
}));
vi.mock('node:child_process', async (original) => {
  const { promisify } = await import('node:util');
  const actual = await original<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: Object.assign(vi.fn(actual.execFile), {
      [promisify.custom]: census.read,
    }),
  };
});

const SPAWN_INPUT = {
  shell: '/bin/sh',
  cwd: '/tmp',
  cols: 80,
  rows: 24,
  env: {} as NodeJS.ProcessEnv,
};

/** The loader failure shape node-pty's own `loadNativeModule` produces. */
function nativeLoadFailure(): Error {
  return new Error(
    'Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-arm64: Error: Cannot find module\nsecond line that must not leak into the reason',
  );
}

describe('NodePtyAdapter no-pty configuration (#1244)', () => {
  test('probeCapability reports unavailable with the actionable reason', async () => {
    const adapter = new NodePtyAdapter(() =>
      Promise.reject(nativeLoadFailure()),
    );
    const capability = await adapter.probeCapability();
    expect(capability.state).toBe('unavailable');
    if (capability.state !== 'unavailable') return;
    expect(capability.reason).toContain('node-pty failed to load');
    expect(capability.reason).toContain('npm run dependencies:install');
    expect(capability.reason).toContain('agent execution is unaffected');
    // The loader's first line is preserved as the cause…
    expect(capability.reason).toContain('Failed to load native module');
    // …but never its multi-line dump.
    expect(capability.reason).not.toContain('second line');
  });

  test('spawn rejects with the specific PtyUnavailableError, not a generic failure', async () => {
    const adapter = new NodePtyAdapter(() =>
      Promise.reject(nativeLoadFailure()),
    );
    const rejection = await adapter.spawn(SPAWN_INPUT).then(
      () => null,
      (error: unknown) => error,
    );
    expect(isPtyUnavailableError(rejection)).toBe(true);
    expect((rejection as Error).message).toContain(
      'npm run dependencies:install',
    );
  });

  test('a loadable backend keeps the default spawn path and reports available', async () => {
    const fakePty = {
      pid: 4242,
      onData: vi.fn(() => ({ dispose: vi.fn() })),
      onExit: vi.fn(() => ({ dispose: vi.fn() })),
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
    };
    const spawn = vi.fn(() => fakePty);
    const adapter = new NodePtyAdapter(
      () =>
        Promise.resolve({ spawn }) as unknown as Promise<
          typeof import('node-pty')
        >,
    );
    expect(await adapter.probeCapability()).toEqual({ state: 'available' });
    const process = await adapter.spawn(SPAWN_INPUT);
    expect(process.pid).toBe(4242);
    expect(spawn).toHaveBeenCalledWith(
      '/bin/sh',
      [],
      expect.objectContaining({ cwd: '/tmp', cols: 80, rows: 24 }),
    );
  });
});

/** A node-pty stand-in whose output and exit the test drives. */
function drivenPty() {
  const data = new Set<(data: string) => void>();
  const exits = new Set<(event: { exitCode: number }) => void>();
  const pty = {
    pid: 4243,
    onData: vi.fn((cb: (data: string) => void) => {
      data.add(cb);
      return { dispose: () => data.delete(cb) };
    }),
    onExit: vi.fn((cb: (event: { exitCode: number }) => void) => {
      exits.add(cb);
      return { dispose: () => exits.delete(cb) };
    }),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  };
  // A stand-in for the module's spawn only.
  const nodePty = { spawn: () => pty } as never;
  const adapter = new NodePtyAdapter(() => Promise.resolve(nodePty));
  return {
    adapter,
    pty,
    output: (text: string) => {
      for (const cb of [...data]) cb(text);
    },
    exit: () => {
      for (const cb of [...exits]) cb({ exitCode: 0 });
    },
  };
}

describe('termination report (#4626)', () => {
  // Its fake taskkill call must not reach a later test's execFile history,
  // even when an assertion here fails.
  afterEach(() => {
    vi.mocked(execFile).mockReset();
  });

  test('says whether the exit event and output have arrived', async () => {
    const { adapter, output, exit } = drivenPty();
    const proc = await adapter.spawn(SPAWN_INPUT);
    expect(proc.describeTermination?.()).toBe(
      'no exit event yet; last output never',
    );
    output('x');
    proc.pause?.();
    expect(proc.describeTermination?.()).toMatch(
      /^no exit event yet; last output \d+ ms ago; output paused$/,
    );
    proc.resume?.();
    exit();
    expect(proc.describeTermination?.()).toMatch(
      /^exit event \d+ ms ago; last output \d+ ms ago$/,
    );
  });

  test.runIf(process.platform === 'win32').each([false, true])(
    'retains native cleanup and failure evidence when taskkill resolution refuses (#5627), fallback throws: %s',
    async (fallbackThrows) => {
      const { adapter, pty, exit } = drivenPty();
      const proc = await adapter.spawn(SPAWN_INPUT);
      if (fallbackThrows) {
        pty.kill.mockImplementation(() => {
          throw new Error('native kill refused');
        });
      }
      vi.stubEnv('SystemRoot', 'relative-windows');
      try {
        const ending = proc.terminate!();
        await expect(ending).rejects.toThrow(
          /Terminal process-tree cleanup failed: Windows SystemRoot must be a local absolute path.*helper pid=unassigned.*spawn=pending/,
        );
        if (fallbackThrows) {
          await expect(ending).rejects.toThrow(
            'native cleanup failed: native kill refused',
          );
        }
        expect(pty.kill).toHaveBeenCalledExactlyOnceWith();
        expect(execFile).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
        exit();
      }
    },
  );

  test.runIf(process.platform === 'win32')(
    'retains bounded taskkill timeout evidence before and after helper settlement (#5627)',
    async () => {
      const { adapter, exit } = drivenPty();
      const proc = await adapter.spawn(SPAWN_INPUT);
      const helper = new ChildProcess();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      helper.stdout = stdout;
      helper.stderr = stderr;
      Object.defineProperty(helper, 'pid', { value: 5627 });
      let finish!: (error: Error) => void;
      vi.mocked(execFile).mockImplementationOnce(((
        _file: string,
        _args: string[],
        _options: object,
        callback: (error: Error) => void,
      ) => {
        finish = callback;
        return helper;
      }) as never);
      const ending = proc.terminate!();
      const rejected = expect(ending).rejects.toThrow(
        /Terminal process-tree cleanup failed:.*signal=SIGTERM.*killed=true.*stdout=.*stdout-tail.*stderr=.*stderr-tail/s,
      );
      try {
        helper.emit('spawn');
        stdout.write(`${'x'.repeat(10_000)}stdout-tail`);
        stderr.write(`${'y'.repeat(10_000)}stderr-tail`);
        Object.defineProperties(helper, {
          exitCode: { value: null },
          signalCode: { value: 'SIGTERM' },
          killed: { value: true },
        });
        helper.emit('exit', null, 'SIGTERM');
        const pending = proc.describeTermination!();
        expect(pending).toContain(
          JSON.stringify(
            join(
              process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows',
              'System32',
              'taskkill.exe',
            ),
          ),
        );
        expect(pending).toContain('helper pid=5627');
        expect(pending).toContain('spawn=observed');
        expect(pending).toContain('exit=observed');
        expect(pending).toContain('close=pending');
        expect(pending).toContain('killed=true');
        expect(pending).toContain('stdout-tail');
        expect(pending).toContain('stderr-tail');
        expect(pending.length).toBeLessThan(5_000);
      } finally {
        helper.emit('close', null, 'SIGTERM');
        finish(
          Object.assign(new Error('Command failed: taskkill'), {
            code: null,
            signal: 'SIGTERM',
            killed: true,
          }),
        );
        exit();
        await rejected;
      }
      expect(proc.describeTermination!()).toContain('close=observed');
    },
  );

  test.runIf(process.platform === 'win32')(
    'a Windows ending reports the tree kill and an exit that has not followed it',
    async () => {
      const { adapter, exit } = drivenPty();
      const proc = await adapter.spawn(SPAWN_INPUT);
      // No real taskkill: the fake pid could name a real process.
      vi.mocked(execFile).mockImplementationOnce(((
        _file: string,
        _args: string[],
        _options: object,
        callback: (error: Error | null) => void,
      ) => {
        setTimeout(() => callback(null), 20);
        return new ChildProcess();
      }) as never);
      const ending = proc.terminate!();
      await vi.waitFor(() =>
        expect(proc.describeTermination?.()).toMatch(
          /^taskkill exited 0 after \d+ ms; no exit event yet; last output never; utility=/,
        ),
      );
      exit();
      await ending;
    },
  );
});

describe('pending native PTY startup admission', () => {
  afterEach(() => {
    workloads.prepare.mockReset();
    vi.useRealTimers();
  });

  async function pendingBackend() {
    const socket = new EventEmitter();
    const data = new EventEmitter();
    const exits = new Set<
      (event: { exitCode: number; signal?: number }) => void
    >();
    const pty = {
      pid: 0,
      cols: 80,
      rows: 24,
      process: 'cmd.exe',
      handleFlowControl: false,
      _socket: socket,
      _agent: { kill: vi.fn() },
      onData: (callback: (value: string) => void) => {
        data.on('data', callback);
        return { dispose: () => data.off('data', callback) };
      },
      onExit: (
        callback: (event: { exitCode: number; signal?: number }) => void,
      ) => {
        exits.add(callback);
        return { dispose: () => exits.delete(callback) };
      },
      write: vi.fn(),
      resize: vi.fn(),
      clear: vi.fn(),
      kill: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    } satisfies import('node-pty').IPty & {
      _socket: EventEmitter;
      _agent: { kill(): void };
    };
    const launch = {
      command: SPAWN_INPUT.shell,
      args: [],
      env: SPAWN_INPUT.env,
      started: vi.fn(),
      close: vi.fn(async () => {}),
    };
    workloads.prepare.mockReturnValue(launch);
    const native = await vi.importActual<typeof import('node-pty')>('node-pty');
    const spawn = vi.fn(() => pty);
    const adapter = new NodePtyAdapter(async () => ({ ...native, spawn }));
    return {
      pty,
      socket,
      launch,
      spawn,
      adapter,
      data: (value: string) => data.emit('data', value),
      exit: () => {
        for (const callback of [...exits]) callback({ exitCode: 1 });
        exits.clear();
      },
    };
  }

  test('does not publish PID zero and terminates its quiet ready Windows process', async () => {
    const backend = await pendingBackend();
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const taskkill = vi
      .mocked(execFile)
      .mockImplementation((_file, _args, _options, callback) => {
        callback!(null, '', '');
        backend.exit();
        return new ChildProcess();
      });
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      let admitted = false;
      const pending = backend.adapter.spawn(SPAWN_INPUT).then((proc) => {
        admitted = true;
        return proc;
      });
      await vi.waitFor(() => expect(backend.spawn).toHaveBeenCalledOnce());
      expect(admitted).toBe(false);
      expect(backend.pty.pause).toHaveBeenCalledOnce();
      expect(backend.pty.resume).not.toHaveBeenCalled();
      expect(backend.launch.started).not.toHaveBeenCalled();
      backend.pty.pid = 9321;
      backend.socket.emit('ready_datapipe');
      const proc = await pending;
      expect(proc.pid).toBe(9321);
      expect(backend.launch.started).toHaveBeenCalledExactlyOnceWith(9321);
      expect(backend.pty.resume).not.toHaveBeenCalled();
      const output = vi.fn();
      proc.onData(output);
      expect(backend.pty.resume).toHaveBeenCalledOnce();
      backend.data('after admission');
      expect(output).toHaveBeenCalledExactlyOnceWith('after admission');
      await proc.terminate!();
      expect(taskkill).toHaveBeenCalledExactlyOnceWith(
        windowsSystemUtilityPath('taskkill'),
        ['/T', '/F', '/PID', '9321'],
        { timeout: 5_000, windowsHide: true },
        expect.any(Function),
      );
      await vi.waitFor(() =>
        expect(backend.launch.close).toHaveBeenCalledOnce(),
      );
    } finally {
      backend.socket.emit('ready_datapipe');
      backend.exit();
      Object.defineProperty(process, 'platform', platform);
      vi.mocked(execFile).mockReset();
    }
  });

  test.each([
    'after admission',
    'during workload tracking',
    'failed workload tracking',
  ] as const)('releases a quiet backend exactly once: %s', async (ending) => {
    const backend = await pendingBackend();
    const trackingError = new Error('workload tracking refused');
    if (ending !== 'after admission') {
      backend.launch.started.mockImplementation(() => {
        backend.exit();
        if (ending === 'failed workload tracking') throw trackingError;
      });
    }
    const pending = backend.adapter.spawn(SPAWN_INPUT);
    const rejected =
      ending === 'failed workload tracking'
        ? expect(pending).rejects.toBe(trackingError)
        : undefined;
    await vi.waitFor(() => expect(backend.spawn).toHaveBeenCalledOnce());
    backend.pty.pid = 9321;
    backend.socket.emit('ready_datapipe');
    if (rejected) await rejected;
    else {
      const proc = await pending;
      expect(proc.pid).toBe(9321);
      if (ending === 'after admission') {
        proc.onData(() => {});
        backend.exit();
      }
      const cancelled = vi.fn();
      proc.onExit(cancelled)();
      const replay = vi.fn();
      proc.onExit(replay);
      await Promise.resolve();
      expect(cancelled).not.toHaveBeenCalled();
      expect(replay).toHaveBeenCalledExactlyOnceWith({
        exitCode: 1,
        signal: null,
        outputIncomplete:
          ending === 'during workload tracking' && process.platform === 'win32',
      });
    }
    await vi.waitFor(() => expect(backend.launch.close).toHaveBeenCalledOnce());
    expect(backend.pty.kill).toHaveBeenCalledOnce();
    expect(backend.pty._agent.kill).not.toHaveBeenCalled();
  });

  test.each([
    'error',
    'error during ready',
    'close',
    'exit',
    'exit during ready',
    'invalid PID',
  ] as const)(
    'refuses a pre-admission %s and closes its owned launch',
    async (failure) => {
      const backend = await pendingBackend();
      if (failure === 'error during ready') {
        backend.socket.once('ready_datapipe', () => {
          backend.pty.pid = 9321;
          // node-pty's ready handler installs this pipe-error ownership check.
          backend.socket.on('error', () => {
            if (backend.socket.listenerCount('error') < 2) {
              throw new Error('unowned terminal pipe error');
            }
          });
        });
      }
      const rejected = backend.adapter.spawn(SPAWN_INPUT).then(
        () => null,
        (error: unknown) => error,
      );
      await vi.waitFor(() => expect(backend.spawn).toHaveBeenCalledOnce());
      const reason = new Error('named pipe refused');
      if (failure === 'error') backend.socket.emit('error', reason);
      else if (failure === 'error during ready') {
        backend.socket.emit('ready_datapipe');
        backend.socket.emit('error', reason);
      } else if (failure === 'close') backend.socket.emit('close');
      else if (failure === 'exit') backend.exit();
      else if (failure === 'exit during ready') {
        backend.pty.pid = 9321;
        backend.socket.emit('ready_datapipe');
        backend.exit();
      } else backend.socket.emit('ready_datapipe');
      const error = await rejected;
      expect(error).toBeInstanceOf(Error);
      if (failure === 'error' || failure === 'error during ready') {
        expect(error).toBe(reason);
      }
      expect(isPtyUnavailableError(error)).toBe(false);
      expect(backend.launch.started).not.toHaveBeenCalled();
      expect(backend.launch.close).toHaveBeenCalledOnce();
      const killedByAdapter = failure === 'exit' ? 0 : 1;
      expect(backend.pty.kill).toHaveBeenCalledTimes(killedByAdapter);
      expect(backend.pty._agent.kill).not.toHaveBeenCalled();
      backend.pty.pid = 9321;
      backend.socket.emit('ready_datapipe');
      await Promise.resolve();
      expect(backend.launch.started).not.toHaveBeenCalled();
      expect(backend.pty.kill).toHaveBeenCalledTimes(killedByAdapter);
      expect(backend.socket.listenerCount('ready_datapipe')).toBe(0);
      if (failure !== 'close') {
        expect(() =>
          backend.socket.emit('error', new Error('pipe closing')),
        ).not.toThrow();
        backend.socket.emit('close');
      }
      expect(backend.socket.listenerCount('error')).toBe(
        failure === 'error during ready' ? 1 : 0,
      );
    },
  );

  test('bounds a missing readiness signal and ignores a later completion', async () => {
    const backend = await pendingBackend();
    vi.useFakeTimers();
    const rejected = backend.adapter.spawn(SPAWN_INPUT).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(4_999);
    expect(backend.launch.close).not.toHaveBeenCalled();
    expect(backend.launch.started).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await rejected).toMatchObject({
      message: 'PTY startup readiness timed out',
    });
    expect(backend.pty.kill).toHaveBeenCalledOnce();
    expect(backend.pty._agent.kill).not.toHaveBeenCalled();
    expect(backend.launch.close).toHaveBeenCalledOnce();
    backend.pty.pid = 9321;
    backend.socket.emit('ready_datapipe');
    await vi.runAllTimersAsync();
    expect(backend.launch.started).not.toHaveBeenCalled();
    expect(backend.socket.listenerCount('ready_datapipe')).toBe(0);
  });
});

describe.skipIf(process.platform !== 'win32')('Windows ConPTY release', () => {
  const makeTempDir = trackTempDirs();

  async function runNativeFixture(fixture: URL, schema: string, label: string) {
    const execution = executeOwnedCommand(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        fileURLToPath(fixture),
        makeTempDir('node-pty-native-lifecycle-'),
      ],
      spawn,
      label,
      {
        cwd: fileURLToPath(new URL('../../../', import.meta.url)),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const capture = captureOwnedProcessOutput(execution, {
      maxBytes: 64 * 1024,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let result: Awaited<typeof execution.completion> | undefined;
    let failure: unknown;
    let containment: Awaited<ReturnType<typeof terminateSuiteExecution>>;
    try {
      result = await Promise.race([
        execution.completion,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Native PTY child did not retire')),
            20_000,
          );
        }),
      ]);
    } catch (error) {
      failure = error;
    } finally {
      clearTimeout(timer);
      containment = await terminateSuiteExecution(execution, {
        waitForSuiteSettlement,
        terminationGraceMs: 1_000,
        terminationForceMs: 2_000,
        processLabel: label,
      });
    }
    const output = capture.finish();
    const diagnostic = JSON.stringify({
      result,
      failure: failure instanceof Error ? failure.message : failure,
      containment,
      stdout: output.stdout.text,
      stderr: output.stderr.text,
    });
    expect(failure, diagnostic).toBeUndefined();
    expect(result, diagnostic).toMatchObject({ status: 0, signal: null });
    expect(result?.error, diagnostic).toBeUndefined();
    expect(output.truncated, diagnostic).toBe(false);
    expect(output.invalidUtf8, diagnostic).toBe(false);
    expect(containment, diagnostic).toEqual({
      settled: true,
      escalated: false,
      errors: [],
    });
    expect(execution.isAlive(), diagnostic).toBe(false);
    const receipts = output.stdout.text
      .split(/\r?\n/)
      .filter((line) => line.startsWith(`{"schema":"${schema}"`));
    expect(receipts, diagnostic).toHaveLength(1);
    const receipt = JSON.parse(receipts[0]);
    expect(receipt, diagnostic).toMatchObject({ status: 'PASS' });
    return { receipt, diagnostic };
  }

  test('concurrent native exits and resizes survive through process retirement (#4626)', async () => {
    const { receipt, diagnostic } = await runNativeFixture(
      new URL('./fixtures/node-pty-concurrent-exit.mjs', import.meta.url),
      'station-pty-concurrent-exit/1',
      'native PTY concurrent exit regression',
    );
    expect(receipt, diagnostic).toMatchObject({
      started: 30,
      ready: 30,
      exited: 30,
    });
    expect(receipt.resizes, diagnostic).toBeGreaterThan(0);
  }, 30_000);

  test('a paused silent native child exits and releases its output reader', async () => {
    const { receipt, diagnostic } = await runNativeFixture(
      new URL('./fixtures/node-pty-quiet-exit.mjs', import.meta.url),
      'station-pty-quiet-exit/1',
      'native PTY quiet exit regression',
    );
    expect(Number.isInteger(receipt.pid), diagnostic).toBe(true);
    expect(receipt.pid, diagnostic).toBeGreaterThan(0);
    expect(receipt, diagnostic).toMatchObject({ outputBytes: 0, exitCode: 0 });
    expect([null, 0], diagnostic).toContain(receipt.signal);
    expect(receipt.readerPortsAfter, diagnostic).toBeLessThanOrEqual(
      receipt.readerPortsBefore,
    );
  }, 30_000);

  test('cancelled vendor allocation ignores late worker readiness and errors', async () => {
    const { receipt, diagnostic } = await runNativeFixture(
      new URL('./fixtures/node-pty-cancel-ready.mjs', import.meta.url),
      'station-pty-cancel-ready/1',
      'vendor readiness cancellation',
    );
    expect(receipt, diagnostic).toMatchObject({
      status: 'PASS',
      cancelled: {
        mode: 'cancel',
        connections: 0,
        errors: 0,
        pid: 0,
        disposals: 1,
      },
      timedOut: {
        mode: 'timeout',
        connections: 0,
        errors: 1,
        pid: 0,
        disposals: 1,
      },
    });
  }, 30_000);

  /** node-pty runs each ConPTY's output reader on a worker thread. */
  const workerThreads = () =>
    process.getActiveResourcesInfo().filter((name) => name === 'MessagePort')
      .length;

  test('asynchronous startup retains the first output and exit for the caller', async () => {
    const before = workerThreads();
    let socket: import('node:net').Socket | undefined;
    const adapter = new NodePtyAdapter(async () => {
      const backend = await import('node-pty');
      return {
        ...backend,
        spawn: (...args: Parameters<typeof backend.spawn>) => {
          const raw = backend.spawn(...args);
          socket = (raw as typeof raw & { _socket: import('node:net').Socket })
            ._socket;
          return raw;
        },
      };
    });
    const proc = await adapter.spawn({
      shell: process.env.COMSPEC ?? 'cmd.exe',
      args: ['/d', '/q', '/c', 'echo STATION_STARTUP_4629 & exit /b 7'],
      cwd: tmpdir(),
      cols: 80,
      rows: 24,
      env: process.env,
    });
    try {
      expect(proc.pid).toBeGreaterThan(0);
      // Require real pending output before attaching the consumer; otherwise
      // a fast subscription never exercises the startup handoff gap.
      await expect
        .poll(() => socket?.readableLength ?? 0, { timeout: 2_000 })
        .toBeGreaterThan(0);
      const output: string[] = [];
      proc.onData((data) => output.push(data));
      const exit = await new Promise<{ exitCode: number }>((resolve) =>
        proc.onExit(resolve),
      );
      expect(output.join('')).toContain('STATION_STARTUP_4629');
      expect(exit.exitCode).toBe(7);
      const replay = await new Promise<{ exitCode: number }>((resolve) =>
        proc.onExit(resolve),
      );
      expect(replay.exitCode).toBe(7);
    } finally {
      await proc.terminate?.();
      await expect.poll(workerThreads, { timeout: 6_000 }).toBe(before);
    }
  });

  test('asynchronous startup rejects an unavailable directory and releases its worker', async () => {
    const before = workerThreads();
    await expect(
      new NodePtyAdapter().spawn({
        shell: process.env.COMSPEC ?? 'cmd.exe',
        args: ['/d', '/q'],
        cwd: join(tmpdir(), 'station-missing-directory-4629'),
        cols: 80,
        rows: 24,
        env: process.env,
      }),
    ).rejects.toThrow('PTY exited before startup completed');
    await expect.poll(workerThreads, { timeout: 6_000 }).toBe(before);
  });

  test.each([
    'taskkill close',
    'natural exit',
    'close before first output',
  ] as const)(
    'a %s releases the ConPTY and never signals the old shell pid later',
    async (ending) => {
      const before = workerThreads();
      const signalled: number[] = [];
      const transportErrors: unknown[] = [];
      let releaseReady = () => {};
      let readyObserved = Promise.resolve();
      type ConptyTarget = import('node-pty').IPty & {
        on(event: 'error', listener: (error: Error) => void): void;
        _socket: import('node:net').Socket;
        _agent: {
          exitCode?: number;
          kill(): void;
          _getConsoleProcessList(): Promise<number[]>;
          _conoutSocketWorker: {
            _isDisposed: boolean;
            _worker: import('node:worker_threads').Worker;
            _onReady: { fire(): void };
          };
        };
      };
      let held: ConptyTarget | undefined;
      const load =
        ending === 'close before first output'
          ? async () => {
              const backend = await import('node-pty');
              return {
                ...backend,
                spawn: (...args: Parameters<typeof backend.spawn>) => {
                  const raw = backend.spawn(...args) as ConptyTarget;
                  held = raw;
                  // Hold the real socket's first output notification across
                  // cleanup, so kill cannot rely on its readiness callback.
                  const worker = raw._agent._conoutSocketWorker;
                  const gate = new Promise<void>((resolve) => {
                    releaseReady = resolve;
                  });
                  readyObserved = new Promise<void>((resolve) => {
                    const emit = raw._socket.emit.bind(raw._socket);
                    raw._socket.emit = (
                      event: string | symbol,
                      ...args: unknown[]
                    ) => {
                      if (event !== 'data') return emit(event, ...args);
                      resolve();
                      void gate.then(() => {
                        try {
                          emit(event, ...args);
                        } catch (error) {
                          transportErrors.push(error);
                        }
                      });
                      return true;
                    };
                  });
                  raw.on('error', (error) => transportErrors.push(error));
                  worker._worker.on('error', (error) =>
                    transportErrors.push(error),
                  );
                  return raw;
                },
              };
            }
          : undefined;
      const signal = process.kill.bind(process);
      const kill = vi.spyOn(process, 'kill').mockImplementation((pid, name) => {
        signalled.push(Number(pid));
        return signal(pid, name);
      });
      try {
        const proc = await new NodePtyAdapter(load).spawn({
          shell: process.env.COMSPEC ?? 'cmd.exe',
          args: ['/d', '/q'],
          cwd: tmpdir(),
          cols: 80,
          rows: 24,
          env: process.env,
        });
        expect(proc.pid).toBeGreaterThan(0);
        proc.onData(() => {});
        let exits = 0;
        const exited = new Promise<void>((resolve) =>
          proc.onExit(() => {
            exits++;
            resolve();
          }),
        );
        if (ending === 'close before first output') await readyObserved;
        else await new Promise((resolve) => setTimeout(resolve, 1_000));
        if (ending === 'natural exit') proc.write('exit\r');
        else {
          let deadline: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              proc.terminate!(),
              new Promise<never>((_resolve, reject) => {
                deadline = setTimeout(
                  () =>
                    reject(
                      new Error(
                        'ConPTY exit was not delivered before first output',
                      ),
                    ),
                  6_000,
                );
              }),
            ]);
          } finally {
            clearTimeout(deadline);
          }
        }
        releaseReady();
        await exited;
        // node-pty's console-list fallback signals five seconds after kill();
        // its output reader thread is released a second after the release.
        await new Promise((resolve) => setTimeout(resolve, 6_500));
        expect(signalled).not.toContain(proc.pid);
        expect(workerThreads()).toBe(before);
        expect(exits).toBe(1);
        expect(transportErrors).toEqual([]);
      } finally {
        releaseReady();
        // Failed fault-injection runs still release the owned console by its
        // native handle, only after native exit is known; never an old PID.
        if (
          held &&
          held._agent.exitCode !== undefined &&
          !held._agent._conoutSocketWorker._isDisposed
        ) {
          held._agent._getConsoleProcessList = () => Promise.resolve([]);
          held._agent.kill();
          await expect.poll(workerThreads, { timeout: 6_000 }).toBe(before);
        }
        kill.mockRestore();
      }
    },
    30_000,
  );
});

describe.skipIf(process.platform === 'win32')(
  'owned PTY cleanup and paused exit observations',
  () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.mocked(execFile).mockReset();
      census.read.mockReset();
    });

    async function backend(nativeTty?: string) {
      vi.useFakeTimers();
      const exits: ((event: { exitCode: number; signal?: number }) => void)[] =
        [];
      const pty = {
        pid: 4242,
        cols: 80,
        rows: 24,
        process: 'sh',
        handleFlowControl: false,
        onData: vi.fn(() => ({ dispose() {} })),
        onExit: (
          callback: (event: { exitCode: number; signal?: number }) => void,
        ) => {
          exits.push(callback);
          return { dispose() {} };
        },
        write() {},
        resize() {},
        clear() {},
        kill: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
      } satisfies import('node-pty').IPty;
      if (nativeTty !== undefined) Object.assign(pty, { _pty: nativeTty });
      const native =
        await vi.importActual<typeof import('node-pty')>('node-pty');
      const adapter = new NodePtyAdapter(async () => ({
        ...native,
        spawn: () => pty,
      }));
      const proc = await adapter.spawn(SPAWN_INPUT);
      const onExit = vi.fn();
      proc.onExit(onExit);
      return {
        proc,
        pty,
        onExit,
        exit: () => exits.forEach((callback) => callback({ exitCode: 0 })),
      };
    }

    test.each(['??', 'none'])(
      'kills the owned shell when the census refuses tty %s',
      async (tty) => {
        const { proc, pty } = await backend();
        census.read.mockResolvedValue({ stdout: `4242 1 4242 ${tty}\n` });
        const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
        await expect(proc.terminate!()).rejects.toThrow(
          'Terminal controlling tty ownership unavailable',
        );
        expect(pty.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
        expect(signal).not.toHaveBeenCalled();
      },
    );

    test('the native tty binding admits cleanup only after the child attaches to it', async () => {
      const { proc, pty } = await backend('/dev/ttys3994');
      census.read
        .mockResolvedValueOnce({ stdout: '4242 1 4242 ??\n' })
        .mockResolvedValue({ stdout: '4242 1 4242 ttys3994\n' });
      const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
      const stopped = expect(proc.terminate!()).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(10);
      await stopped;
      expect(signal).toHaveBeenCalledWith(-4242, 'SIGKILL');
      expect(pty.kill).not.toHaveBeenCalled();
    });

    test('an ending that went wrong is tried again, and what is left of it is looked for anew', async () => {
      const { proc, exit } = await backend('/dev/ttys3994');
      const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
      census.read.mockRejectedValueOnce(new Error('census refused'));
      await expect(proc.terminate!()).rejects.toThrow('census refused');
      // While its shell is there nobody has to look.
      const seen = census.read.mock.calls.length;
      expect(await proc.isGone!()).toBe(false);
      expect(census.read).toHaveBeenCalledTimes(seen);
      census.read.mockResolvedValue({ stdout: '4242 1 4242 ttys3994\n' });
      await proc.terminate!();
      expect(signal).toHaveBeenCalledWith(-4242, 'SIGKILL');
      exit();
      census.read.mockResolvedValue({ stdout: '77 1 77 ttys3994\n' });
      expect(await proc.isGone!()).toBe(false);
      census.read.mockRejectedValue(new Error('census refused'));
      expect(await proc.isGone!()).toBe(false);
      census.read.mockResolvedValue({ stdout: '77 1 77 ttysOther\n' });
      expect(await proc.isGone!()).toBe(true);
    });

    test('paused observation retries cap backoff at one second', async () => {
      const { proc, pty } = await backend();
      vi.mocked(execFile).mockImplementation(
        (_file, _args, _options, callback) => {
          callback?.(
            Object.assign(new Error('unknown'), { code: 2, cmd: 'ps' }),
            '',
            '',
          );
          return new ChildProcess();
        },
      );
      proc.pause!();
      for (const delay of [50, 100, 200, 400, 800, 1000, 1000]) {
        const observed = vi.mocked(execFile).mock.calls.length;
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(execFile).toHaveBeenCalledTimes(observed);
        await vi.advanceTimersByTimeAsync(1);
        expect(execFile).toHaveBeenCalledTimes(observed + 1);
      }
      expect(pty.resume).not.toHaveBeenCalled();
      proc.resume!();
    });

    test('exit 1 with stderr stays paused instead of declaring the child gone', async () => {
      const { proc, pty } = await backend();
      vi.mocked(execFile).mockImplementation(
        (_file, _args, _options, callback) => {
          callback?.(
            Object.assign(new Error('diagnostic'), { code: 1, cmd: 'ps' }),
            '',
            'ps: observation denied',
          );
          return new ChildProcess();
        },
      );
      proc.pause!();
      await vi.advanceTimersByTimeAsync(150);
      expect(execFile).toHaveBeenCalledTimes(2);
      expect(pty.resume).not.toHaveBeenCalled();
      proc.resume!();
    });

    test.each([
      ['timeout', { killed: true, signal: 'SIGTERM' }],
      ['missing', { code: 'ENOENT' }],
      ['persistent', { code: 2 }],
      ['timed-out exit 1', { code: 1, killed: true }],
      ['signaled exit 1', { code: 1, signal: 'SIGTERM' }],
    ] as const)(
      '%s ps failure stays paused and retries with bounded backoff',
      async (failure, properties) => {
        const { proc, pty, onExit, exit } = await backend();
        let calls = 0;
        vi.mocked(execFile).mockImplementation(
          (_file, _args, _options, callback) => {
            calls++;
            const error =
              failure === 'persistent' || calls === 1
                ? Object.assign(
                    new Error('observation unavailable'),
                    { cmd: 'ps' },
                    properties,
                  )
                : null;
            callback?.(error, error ? '' : 'S', '');
            return new ChildProcess();
          },
        );
        proc.pause!();
        await vi.advanceTimersByTimeAsync(1550);
        expect(calls).toBeGreaterThan(1);
        expect(calls).toBeLessThanOrEqual(5);
        expect(pty.resume).not.toHaveBeenCalled();
        proc.resume!();
        const observed = calls;
        await vi.advanceTimersByTimeAsync(2000);
        expect(calls).toBe(observed);
        exit();
        expect(onExit).toHaveBeenCalledWith(
          expect.objectContaining({ outputIncomplete: false }),
        );
      },
    );

    test.each(['Z', '?Es', 'gone'] as const)(
      'positive %s observation releases delivery and retains incomplete output after drain',
      async (status) => {
        const { proc, pty, onExit, exit } = await backend();
        vi.mocked(execFile).mockImplementation(
          (_file, _args, _options, callback) => {
            callback?.(
              status === 'gone'
                ? Object.assign(new Error('gone'), { code: 1, cmd: 'ps' })
                : null,
              status === 'gone' ? '' : status,
              '',
            );
            return new ChildProcess();
          },
        );
        proc.pause!();
        await vi.advanceTimersByTimeAsync(50);
        expect(pty.resume).toHaveBeenCalledOnce();
        exit();
        expect(onExit).toHaveBeenCalledWith(
          expect.objectContaining({ outputIncomplete: true }),
        );
      },
    );

    test('backend exit while paused marks output incomplete without a census observation', async () => {
      const { proc, onExit, exit } = await backend();
      proc.pause!();
      exit();
      expect(onExit).toHaveBeenCalledWith(
        expect.objectContaining({ outputIncomplete: true }),
      );
      await vi.advanceTimersByTimeAsync(2000);
      expect(execFile).not.toHaveBeenCalled();
    });
  },
);
