import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate as nextCheckPhase } from 'node:timers/promises';
import { describe, expect, test, vi } from 'vitest';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from '../lib/bounded-capture.mjs';
import {
  captureOwnedProcessOutput,
  executeOwnedCommand,
  executeOwnedProcess,
  runWindowsTaskkill,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../lib/owned-process.mjs';

const NEVER = new Promise<never>(() => {});

type MockChild = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
};
function mockChild(): MockChild {
  const child = new EventEmitter() as MockChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

function launchMockWindowsCommand(
  child: MockChild,
  timeouts: { outputEofTimeoutMs?: number; ipcDrainTimeoutMs?: number } = {},
) {
  return executeOwnedCommand(
    'phase.exe',
    [],
    (() => child) as never,
    'fixture',
    {
      resolveParentIdentity: () => ({
        pid: 99,
        start: '2026-12-08T00:00:00.0000000Z',
      }),
      guardExecutable: 'unused',
      ...timeouts,
    },
    { platform: 'win32' },
  );
}

describe('owned process lifecycle', () => {
  test('binds and completes without a launcher CIM resolver or PID cleanup', async () => {
    let taskkillCalls = 0;
    const wrapperSignals: string[] = [];
    const child = Object.assign(mockChild(), {
      pid: 4242,
      kill: (signal: string) => {
        wrapperSignals.push(signal);
        return true;
      },
      send: () => true,
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
      },
      {
        platform: 'win32',
        runWindowsTaskkill: async () => {
          taskkillCalls += 1;
        },
      },
    );
    child.emit('message', {
      type: 'owned-command-bound',
      pid: 5151,
      processStart: 'target-birth',
      guard: { pid: 5152, start: 'guard-birth' },
      jobBound: true,
    });
    child.emit('message', { type: 'owned-command-complete', status: 0 });
    child.stdout.emit('end');
    child.stderr.emit('end');

    await expect(execution.promise).resolves.toMatchObject({
      status: 0,
    });
    child.emit('close', 0, null);
    await expect(execution.forceTerminate()).resolves.toBeUndefined();
    expect(taskkillCalls).toBe(0);
    expect(wrapperSignals).toEqual([]);
  });

  test('forces only the lingering wrapper handle after normal Job settlement', async () => {
    let taskkillCalls = 0;
    const signals: string[] = [];
    const child = Object.assign(mockChild(), {
      pid: 4242,
      connected: true,
      kill: (signal: string) => {
        signals.push(signal);
        child.emit('close', 0, null);
        return true;
      },
      send: () => true,
      disconnect: () => {
        child.connected = false;
      },
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
      },
      {
        platform: 'win32',
        runWindowsTaskkill: async () => {
          taskkillCalls += 1;
        },
      },
    );
    child.emit('message', {
      type: 'owned-command-bound',
      pid: 5151,
      processStart: 'target-birth',
      guard: { pid: 5152, start: 'guard-birth' },
      jobBound: true,
    });
    child.emit('message', { type: 'owned-command-complete', status: 0 });
    child.stdout.emit('end');
    child.stderr.emit('end');
    await expect(execution.promise).resolves.toMatchObject({ status: 0 });
    expect(execution.isAlive()).toBe(true);
    const cleanup = await terminateSuiteExecution(execution, {
      terminationGraceMs: 10,
      terminationForceMs: 50,
      waitForSuiteSettlement,
    });
    expect(cleanup).toMatchObject({
      settled: true,
      escalated: true,
      errors: [],
    });
    expect(signals).toEqual(['SIGKILL']);
    expect(taskkillCalls).toBe(0);
    expect(execution.isAlive()).toBe(false);
  });

  test.each(['close', 'exit'] as const)(
    'records normal COMPLETE plus raw EOF as Job settlement after wrapper %s',
    async (wrapperEvent) => {
      const child = Object.assign(mockChild(), {
        pid: 4242,
        connected: true,
        kill: () => true,
        send: () => true,
        disconnect: () => {},
      });
      const execution = executeOwnedCommand(
        'phase.exe',
        [],
        (() => child) as never,
        'fixture',
        {
          resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        },
        { platform: 'win32' },
      );
      child.emit('message', {
        type: 'owned-command-bound',
        pid: 5151,
        processStart: 'target-birth',
        guard: { pid: 5152, start: 'guard-birth' },
        jobBound: true,
      });
      child.emit('message', { type: 'owned-command-complete', status: 0 });
      child.stdout.emit('end');
      child.stderr.emit('end');
      child.emit(wrapperEvent, 0, null);

      await expect(execution.promise).resolves.toMatchObject({ status: 0 });
      expect(execution.isAlive()).toBe(false);
    },
  );

  test('reports a missing command result when a disconnected launcher exits zero', () => {
    const owner = new URL('../lib/owned-process.mjs', import.meta.url);
    const output = execFileSyncBounded(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
          import { spawn } from 'node:child_process';
          import { captureOwnedProcessOutput, executeOwnedCommand } from ${JSON.stringify(owner.href)};
          const execution = executeOwnedCommand('fixture', [], (file, _args, options) => {
            const child = spawn(file, ['-e', 'console.log("check finished")'], options);
            child.disconnect();
            return child;
          }, 'fixture', {
            resolveParentIdentity: () => ({ pid: process.pid, start: 'fixture' }),
            guardExecutable: 'unused',
            stdio: ['ignore', 'pipe', 'pipe'],
          }, { platform: 'win32' });
          const capture = captureOwnedProcessOutput(execution);
          const result = await execution.completion;
          console.log(JSON.stringify({
            launcherStatus: execution.child.exitCode,
            commandStatus: result.status,
            error: result.error?.message,
            stdout: capture.finish().stdout.text.trim(),
            jobSettled: !execution.isAlive(),
          }));
        `,
      ],
      { encoding: 'utf8', timeout: 15_000 },
    );
    expect(JSON.parse(output)).toEqual({
      launcherStatus: 0,
      commandStatus: null,
      error: 'Windows owned launcher exited before command completion',
      stdout: 'check finished',
      jobSettled: false,
    });
  });

  test('keeps the subprocess alive for COMPLETE after launcher exit', () => {
    const owner = new URL('../lib/owned-process.mjs', import.meta.url);
    const result = spawnSyncBounded(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
          import { EventEmitter } from 'node:events';
          import { executeOwnedCommand } from ${JSON.stringify(owner.href)};
          const child = Object.assign(new EventEmitter(), { pid: 4242, connected: true, channel: {} });
          const execution = executeOwnedCommand('fixture', [], () => child, 'fixture', {
            resolveParentIdentity: () => ({ pid: process.pid, start: 'fixture' }),
            guardExecutable: 'unused',
            ipcDrainTimeoutMs: 2_000,
          }, { platform: 'win32' });
          child.emit('exit', 0, null);
          // Simulate IPC that cannot keep the parent alive on its own.
          setTimeout(() => child.emit('message', { type: 'owned-command-complete', status: 0 }), 50).unref();
          const { status } = await execution.completion;
          console.log(JSON.stringify({ status, jobSettled: !execution.isAlive() }));
        `,
      ],
      { encoding: 'utf8', timeout: 15_000 },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ status: 0, jobSettled: true });
  });

  test.each([
    ['IPC is already disconnected at exit', false, false, 0, null],
    [
      'a defensive spawn stub has already recorded the exit code',
      false,
      true,
      0,
      null,
    ],
    [
      'a defensive spawn stub has already recorded the exit signal',
      false,
      true,
      null,
      'SIGTERM',
    ],
    ['IPC still reports connected at exit', true, false, 0, null],
  ] as const)(
    'reports a missing command result without close or disconnect when %s',
    async (_ordering, connected, alreadyReaped, status, signal) => {
      const child = Object.assign(mockChild(), {
        pid: 4242,
        connected,
        channel: connected ? {} : null,
        exitCode: alreadyReaped ? status : null,
        signalCode: alreadyReaped ? signal : null,
      });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const execution = launchMockWindowsCommand(child);
        const receive = vi.fn();
        void execution.completion.then(receive);
        child.stdout.emit('end');
        child.stderr.emit('end');
        if (!alreadyReaped) {
          child.exitCode = status;
          child.signalCode = signal;
          child.emit('exit', status, signal);
        }

        if (connected) await vi.runOnlyPendingTimersAsync();
        await nextCheckPhase();
        await nextCheckPhase();
        expect(receive).toHaveBeenCalledExactlyOnceWith({
          status: null,
          signal,
          error: expect.objectContaining({
            message: 'Windows owned launcher exited before command completion',
          }),
        });
        await expect(execution.launcherCompletion).resolves.toEqual({
          status,
          signal,
        });
        expect(execution.isAlive()).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test('accepts COMPLETE after exit while IPC remains connected and cancels the drain deadline', async () => {
    const child = Object.assign(mockChild(), {
      pid: 4242,
      connected: true,
      channel: {},
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const execution = launchMockWindowsCommand(child, {
        ipcDrainTimeoutMs: 100,
      });
      const receive = vi.fn();
      void execution.completion.then(receive);
      child.stdout.emit('end');
      child.stderr.emit('end');
      child.emit('exit', 0, null);

      await nextCheckPhase();
      expect(receive).not.toHaveBeenCalled();
      child.emit('message', { type: 'owned-command-complete', status: 0 });
      await nextCheckPhase();

      expect(receive).toHaveBeenCalledExactlyOnceWith({
        status: 0,
        signal: null,
      });
      expect(execution.isAlive()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('keeps the first COMPLETE as Job proof when a duplicate arrives before receiver EOF', async () => {
    const child = Object.assign(mockChild(), { pid: 4242 });
    const execution = launchMockWindowsCommand(child);
    child.emit('message', { type: 'owned-command-complete', status: 0 });
    child.emit('message', {
      type: 'owned-command-complete',
      status: null,
      error: 'duplicate result',
    });
    child.stdout.emit('end');
    child.stderr.emit('end');
    child.emit('close', 0, null);

    await expect(execution.completion).resolves.toEqual({
      status: 0,
      signal: null,
    });
    expect(execution.isAlive()).toBe(false);
  });

  test.each([
    ['EOF', { status: 0 }],
    [
      'close before EOF',
      {
        status: null,
        error: expect.objectContaining({
          message: 'Windows owned output stream closed before EOF',
        }),
      },
    ],
    [
      'error',
      {
        status: null,
        error: expect.objectContaining({ message: 'raw output failure' }),
      },
    ],
  ] as const)(
    'defensively handles receiver %s recorded before a spawn stub returns',
    async (terminal, expected) => {
      const stdout = new PassThrough();
      if (terminal === 'error') {
        const failed = once(stdout, 'error');
        stdout.destroy(new Error('raw output failure'));
        await failed;
      } else {
        const closed = once(stdout, 'close');
        if (terminal === 'EOF') {
          stdout.resume();
          stdout.end();
        } else {
          stdout.destroy();
        }
        await closed;
      }
      const child = Object.assign(mockChild(), { pid: 4242, stdout });
      const execution = launchMockWindowsCommand(child, {
        outputEofTimeoutMs: 1,
      });
      child.emit('message', { type: 'owned-command-complete', status: 0 });
      child.stderr.emit('end');
      child.emit('close', 0, null);

      await expect(execution.completion).resolves.toMatchObject(expected);
      expect(execution.isAlive()).toBe(terminal !== 'EOF');
    },
  );

  test('settles an abort only after the launcher Job-settlement acknowledgement', async () => {
    const sent: unknown[] = [];
    const child = Object.assign(mockChild(), {
      pid: 4242,
      connected: true,
      kill: () => true,
      send: (message: unknown) => {
        sent.push(message);
        return true;
      },
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
      },
      { platform: 'win32' },
    );
    const settlement = execution.terminate();
    await Promise.resolve();
    expect(sent).toContainEqual({ type: 'owned-command-abort' });

    child.emit('message', { type: 'owned-command-tree-settled' });
    await expect(settlement).resolves.toBeUndefined();
    expect(execution.settlementEvidence().barriers).toMatchObject({
      treeSettlementAcknowledged: true,
      settlementProven: true,
    });
    child.emit('close', 0, null);
    await execution.launcherCompletion;
    expect(execution.isAlive()).toBe(false);
  });

  test('reports asynchronous abort delivery failure without acknowledging Job settlement', async () => {
    const emittedErrors: Error[] = [];
    const child = Object.assign(mockChild(), {
      pid: 4242,
      connected: true,
      kill: () => true,
      send: (_message: unknown, callback?: (error: Error) => void) => {
        queueMicrotask(() => {
          const error = Object.assign(new Error('write EPIPE'), {
            code: 'EPIPE',
          });
          if (callback) callback(error);
          else child.emit('error', error);
        });
        return true;
      },
    });
    child.on('error', (error: Error) => emittedErrors.push(error));
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        treeSettlementTimeoutMs: 10,
      },
      { platform: 'win32' },
    );
    try {
      await expect(execution.terminate()).rejects.toThrow('write EPIPE');
      expect(emittedErrors).toEqual([]);
      expect(execution.settlementEvidence().barriers).toMatchObject({
        treeSettlementAcknowledged: false,
        settlementProven: false,
      });
    } finally {
      child.stdout.emit('end');
      child.stderr.emit('end');
      child.emit('close', 1, null);
      await execution.launcherCompletion;
    }
  });

  test('retains the fence when the launcher does not acknowledge abort settlement', async () => {
    const child = Object.assign(mockChild(), {
      pid: 4242,
      connected: true,
      kill: () => true,
      send: () => true,
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        treeSettlementTimeoutMs: 1,
      },
      { platform: 'win32' },
    );
    child.emit('exit', 0, null);
    expect(execution.isAlive()).toBe(true);
    await expect(execution.terminate()).rejects.toThrow(/did not acknowledge/);
    expect(execution.settlementEvidence().barriers).toMatchObject({
      treeSettlementAcknowledged: false,
      settlementProven: false,
    });
    expect(execution.settlementEvidence()).toMatchObject({
      barriers: {
        treeSettlementAcknowledged: false,
        settlementProven: false,
      },
    });
    child.emit('close', 0, null);
    await execution.launcherCompletion;
    expect(execution.isAlive()).toBe(true);
  });

  test('force-kills only the wrapper handle and retains the fence without Job proof', async () => {
    const wrapperSignals: string[] = [];
    const child = Object.assign(mockChild(), {
      pid: 4242,
      connected: true,
      kill: (signal: string) => {
        wrapperSignals.push(signal);
        return true;
      },
      send: () => true,
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        treeSettlementTimeoutMs: 1,
      },
      { platform: 'win32' },
    );
    await expect(execution.forceTerminate()).rejects.toThrow(
      /did not acknowledge/,
    );
    expect(wrapperSignals).toEqual(['SIGKILL']);
    child.emit('close', 0, null);
    await execution.launcherCompletion;
    expect(execution.isAlive()).toBe(true);
  });

  test('never signals bound target or guard identities by PID when they are recycled or unavailable', async () => {
    const sent: unknown[] = [];
    const wrapperSignals: string[] = [];
    const child = Object.assign(mockChild(), {
      pid: 4242,
      connected: true,
      kill: (signal: string) => {
        wrapperSignals.push(signal);
        return true;
      },
      send: (message: unknown) => {
        sent.push(message);
        return true;
      },
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        treeSettlementTimeoutMs: 1,
      },
      { platform: 'win32' },
    );
    child.emit('message', {
      type: 'owned-command-bound',
      pid: 5151,
      processStart: 'recycled-or-unavailable-target',
      guard: { pid: 5152, start: 'recycled-or-unavailable-guard' },
      jobBound: true,
    });

    await expect(execution.forceTerminate()).rejects.toThrow(
      /did not acknowledge/,
    );
    expect(sent).toContainEqual({ type: 'owned-command-abort' });
    expect(wrapperSignals).toEqual(['SIGKILL']);
  });

  test('does not spawn a Windows phase when the round-trip UTC coordinator CreationDate is unavailable', async () => {
    let spawns = 0;
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => {
        spawns += 1;
        return mockChild();
      }) as never,
      'fixture',
      { resolveParentIdentity: () => null },
      { platform: 'win32' },
    );
    await expect(execution.promise).resolves.toMatchObject({
      status: null,
      error: expect.any(Error),
    });
    expect(spawns).toBe(0);
  });

  test('publishes a Windows child only after the Job guard binding acknowledgement', async () => {
    const child = Object.assign(mockChild(), {
      pid: 4242,
      kill: () => true,
      send: () => true,
    });
    let bound: unknown;
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        onSpawn: (_child: unknown, identity: unknown) => {
          bound = identity;
        },
      },
      { platform: 'win32' },
    );
    expect(bound).toBeUndefined();
    child.emit('message', {
      type: 'owned-command-bound',
      pid: 5151,
      processStart: 'child-birth',
      guard: { pid: 5152, start: 'guard-birth' },
      jobBound: true,
    });
    expect(bound).toMatchObject({
      pid: 5151,
      processStart: 'child-birth',
      jobBound: true,
      guard: { pid: 5152, start: 'guard-birth' },
    });
    child.emit('message', { type: 'owned-command-complete', status: 0 });
    child.stdout.emit('end');
    child.stderr.emit('end');
    await expect(execution.promise).resolves.toMatchObject({ status: 0 });
  });

  test('aborts the suspended guard when lease publication throws', async () => {
    const sent: unknown[] = [];
    const child = Object.assign(mockChild(), {
      pid: 4242,
      kill: () => true,
      send: (message: unknown) => sent.push(message),
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        onSpawn: () => {
          throw new Error('lease write failed');
        },
      },
      { platform: 'win32' },
    );
    child.emit('message', {
      type: 'owned-command-bound',
      token: 'guard-token',
      pid: 5151,
      processStart: 'child-birth',
      guard: { pid: 5152, start: 'guard-birth' },
      jobBound: true,
    });
    child.stdout.emit('end');
    child.stderr.emit('end');
    await expect(execution.promise).resolves.toMatchObject({
      status: null,
      error: expect.objectContaining({ message: 'lease write failed' }),
    });
    expect(sent).toContainEqual({
      type: 'owned-command-abort',
      token: 'guard-token',
    });
  });

  test('rejects a Job acknowledgement missing exact guard identity before onSpawn', async () => {
    const sent: unknown[] = [];
    const child = Object.assign(mockChild(), {
      pid: 4242,
      kill: () => true,
      send: (message: unknown) => sent.push(message),
    });
    let published = false;
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        onSpawn: () => {
          published = true;
        },
      },
      { platform: 'win32' },
    );
    child.emit('message', {
      type: 'owned-command-bound',
      pid: 5151,
      processStart: 'child-birth',
      jobBound: true,
    });
    child.stdout.emit('end');
    child.stderr.emit('end');
    await expect(execution.promise).resolves.toMatchObject({ status: null });
    expect(published).toBe(false);
    expect(sent).toContainEqual({ type: 'owned-command-abort' });
  });

  test('waits for trailing raw stdout and stderr EOF after COMPLETE 0 before capture settles', async () => {
    const child = Object.assign(mockChild(), {
      pid: 4242,
      kill: () => true,
      send: () => true,
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        onSpawn: () => {},
      },
      { platform: 'win32' },
    );
    const capture = captureOwnedProcessOutput(execution);
    child.emit('message', {
      type: 'owned-command-bound',
      pid: 5151,
      processStart: 'child-birth',
      guard: { pid: 5152, start: 'guard-birth' },
      jobBound: true,
    });
    child.emit('message', { type: 'owned-command-complete', status: 0 });
    child.stdout.emit('data', Buffer.from('late stdout'));
    child.stderr.emit('data', Buffer.from('late stderr'));
    let settled = false;
    void execution.promise.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    child.stdout.emit('end');
    child.stderr.emit('end');
    await expect(execution.promise).resolves.toMatchObject({ status: 0 });
    expect(capture.finish()).toMatchObject({
      stdout: { text: 'late stdout' },
      stderr: { text: 'late stderr' },
    });
  });

  test('retains exact Windows identities and missing receiver EOF evidence', async () => {
    const coordinatorStart = '2026-09-06T23:17:13.4057000Z';
    const targetStart = '2026-09-06T23:17:14.0000000Z';
    const guardStart = '2026-09-06T23:17:13.9000000Z';
    const child = Object.assign(mockChild(), {
      pid: 4242,
      connected: true,
      kill: () => true,
      send: () => true,
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({
          pid: 99,
          start: coordinatorStart,
          env: 'ghp_parent-secret-must-not-persist',
        }),
        outputEofTimeoutMs: 1,
      },
      { platform: 'win32' },
    );
    child.emit('message', {
      type: 'owned-command-bound',
      pid: 5151,
      processStart: targetStart,
      guard: {
        pid: 5152,
        start: guardStart,
        argv: 'ghp_guard-secret-must-not-persist',
      },
      command: 'ghp_target-secret-must-not-persist',
      jobBound: true,
    });
    child.emit('message', {
      type: 'owned-command-settlement-state',
      state: {
        complete: true,
        completeStatus: 0,
        guardClosed: true,
        guardCloseOk: true,
        stdoutEof: true,
        stderrEof: false,
        stdoutDrained: true,
        stderrDrained: true,
        acknowledged: false,
        aborted: false,
      },
    });
    child.emit('message', { type: 'owned-command-complete', status: 0 });
    child.stdout.emit('end');

    await expect(execution.promise).resolves.toMatchObject({ status: null });
    const evidence = execution.settlementEvidence();
    expect(evidence.identities).toEqual({
      coordinator: { pid: 99, start: coordinatorStart },
      wrapper: { pid: 4242, start: null },
      target: { pid: 5151, start: targetStart },
      guard: { pid: 5152, start: guardStart },
    });
    expect(evidence).toMatchObject({
      stateMessagesObserved: 1,
      barriers: {
        complete: true,
        guardClosed: true,
        stdoutEof: true,
        stderrEof: false,
        stdoutDrained: true,
        stderrDrained: true,
        acknowledged: false,
        receiverOutputEof: false,
        settlementProven: false,
      },
    });
    child.emit('message', {
      type: 'owned-command-bound',
      pid: 6161,
      processStart: 'x'.repeat(10_000),
      guard: { pid: 6162, start: 'y'.repeat(10_000) },
      jobBound: true,
    });
    expect(execution.settlementEvidence().identities).toMatchObject({
      target: null,
      guard: null,
    });
  });

  test('leaves drain flags unknown and counts zero observations when no state message arrives', async () => {
    const child = Object.assign(mockChild(), {
      pid: 4242,
      connected: true,
      kill: () => true,
      send: () => true,
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        outputEofTimeoutMs: 1,
      },
      { platform: 'win32' },
    );
    // The launcher dies (or IPC breaks) before it ever publishes a state
    // message: only the wrapper close and a missing receiver EOF are seen.
    child.emit('close', 1, null);

    await expect(execution.promise).resolves.toMatchObject({ status: null });
    const evidence = execution.settlementEvidence();
    expect(evidence.stateMessagesObserved).toBe(0);
    expect(evidence.barriers).toMatchObject({
      complete: false,
      guardClosed: false,
      stdoutEof: false,
      stderrEof: false,
      acknowledged: false,
      settlementProven: false,
    });
    // `null`, not `true`: nothing observed a drain, so the record must not
    // read as a drained snapshot.
    expect(evidence.barriers.stdoutDrained).toBeNull();
    expect(evidence.barriers.stderrDrained).toBeNull();
    // A malformed state message is not an observation either.
    child.emit('message', {
      type: 'owned-command-settlement-state',
      state: { stdoutDrained: true },
    });
    expect(execution.settlementEvidence().stateMessagesObserved).toBe(0);
    expect(execution.settlementEvidence().barriers.stdoutDrained).toBeNull();
  });

  test('fails closed when a receiver output stream errors before EOF', async () => {
    const child = Object.assign(mockChild(), {
      pid: 4242,
      kill: () => true,
      send: () => true,
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        outputEofTimeoutMs: 1_000,
      },
      { platform: 'win32' },
    );
    child.emit('message', {
      type: 'owned-command-bound',
      pid: 5151,
      processStart: 'child-birth',
      guard: { pid: 5152, start: 'guard-birth' },
      jobBound: true,
    });
    child.emit('message', { type: 'owned-command-complete', status: 0 });
    child.stdout.emit('error', new Error('raw output failure'));
    child.stderr.emit('end');

    // A clean COMPLETE 0 cannot outrank the broken pipe.
    await expect(execution.promise).resolves.toMatchObject({
      status: null,
      error: expect.objectContaining({ message: 'raw output failure' }),
    });
    expect(execution.settlementEvidence().barriers).toMatchObject({
      receiverOutputEof: false,
      settlementProven: false,
    });
  });

  test('does not coerce an object into a diagnostic start identity', () => {
    const child = Object.assign(mockChild(), { pid: 4242 });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({
          pid: 99,
          start: {
            secret: 'ghp_coerced-start-secret-must-not-persist',
            toString: () => '2026-09-06T23:17:13.4057000Z',
          },
        }),
      },
      { platform: 'win32' },
    );

    expect(execution.settlementEvidence().identities.coordinator).toBeNull();
  });

  test('records an output EOF failure before command completion without an unhandled rejection', async () => {
    const child = Object.assign(mockChild(), {
      pid: 4242,
      kill: () => true,
      send: () => true,
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const execution = executeOwnedCommand(
        'phase.exe',
        [],
        (() => child) as never,
        'fixture',
        {
          resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        },
        { platform: 'win32' },
      );
      child.stdout.emit('close');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);

      child.emit('message', {
        type: 'owned-command-bound',
        pid: 5151,
        processStart: 'child-birth',
        guard: { pid: 5152, start: 'guard-birth' },
        jobBound: true,
      });
      child.emit('message', { type: 'owned-command-complete', status: 0 });

      await expect(execution.promise).resolves.toMatchObject({
        status: null,
        error: expect.objectContaining({
          message: expect.stringMatching(/closed before EOF/),
        }),
      });
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('starts the trailing EOF timeout only after command completion', async () => {
    const child = Object.assign(mockChild(), {
      pid: 4242,
      kill: () => true,
      send: () => true,
    });
    const execution = executeOwnedCommand(
      'phase.exe',
      [],
      (() => child) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
        outputEofTimeoutMs: 1,
      },
      { platform: 'win32' },
    );
    let settled = false;
    void execution.promise.then(() => {
      settled = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    child.emit('message', {
      type: 'owned-command-bound',
      pid: 5151,
      processStart: 'child-birth',
      guard: { pid: 5152, start: 'guard-birth' },
      jobBound: true,
    });
    child.emit('message', { type: 'owned-command-complete', status: 0 });
    child.stdout.emit('end');
    child.stderr.emit('end');

    await expect(execution.promise).resolves.toMatchObject({ status: 0 });
  });

  test('preserves empty, spaced, and quoted Windows guard arguments in its opaque envelope', async () => {
    const child = Object.assign(mockChild(), { pid: 4242, kill: () => true });
    const calls: unknown[][] = [];
    const execution = executeOwnedCommand(
      'C:\\Program Files\\fixture.exe',
      ['', 'two words', 'a"quoted"value'],
      ((...args: unknown[]) => {
        calls.push(args);
        return child;
      }) as never,
      'fixture',
      {
        resolveParentIdentity: () => ({ pid: 99, start: 'parent-birth' }),
      },
      { platform: 'win32' },
    );
    const launcherArgs = calls[0][1] as string[];
    const envelope = JSON.parse(
      Buffer.from(launcherArgs[1], 'base64url').toString('utf8'),
    );
    expect(envelope).toMatchObject({
      executable: 'C:\\Program Files\\fixture.exe',
      args: ['', 'two words', 'a"quoted"value'],
    });
    child.emit('message', { type: 'owned-command-complete', status: 0 });
    child.stdout.emit('end');
    child.stderr.emit('end');
    await execution.promise;
  });

  test('retains exact bytes when the stream fits within the cap', () => {
    const child = mockChild();
    const capture = captureOwnedProcessOutput({ child } as never, {
      maxBytes: 16,
    });
    child.stdout.emit('data', Buffer.from('hello world', 'utf8'));
    const output = capture.finish();
    expect(output.stdout).toMatchObject({
      text: 'hello world',
      sourceBytes: 11,
      retainedBytes: 11,
      truncated: false,
      invalidUtf8: false,
    });
    expect(output.stdout.text).toBe('hello world');
  });

  test('retains the exact bounded prefix and counts every drained source byte on overflow', () => {
    const child = mockChild();
    const capture = captureOwnedProcessOutput({ child } as never, {
      maxBytes: 4,
    });
    child.stdout.emit('data', Buffer.from('ab'));
    child.stdout.emit('data', Buffer.from('cd'));
    child.stdout.emit('data', Buffer.from('ef'));
    child.stdout.emit('data', Buffer.from('gh'));
    const output = capture.finish();
    expect(output.stdout).toMatchObject({
      text: 'abcd',
      sourceBytes: 8,
      retainedBytes: 4,
      truncated: true,
    });
  });

  test('reassembles a multibyte sequence split across chunks before decoding', () => {
    const child = mockChild();
    const capture = captureOwnedProcessOutput({ child } as never, {
      maxBytes: 64,
    });
    // 'é' is 0xC3 0xA9; emit it split across two data events after ASCII text.
    child.stdout.emit('data', Buffer.from('caf'));
    child.stdout.emit('data', Buffer.from([0xc3]));
    child.stdout.emit('data', Buffer.from([0xa9]));
    const output = capture.finish();
    expect(output.stdout.text).toBe('café');
    expect(output.stdout.invalidUtf8).toBe(false);
  });

  test('backs off a valid multibyte code point that crosses the byte cap', () => {
    const child = mockChild();
    const capture = captureOwnedProcessOutput({ child } as never, {
      maxBytes: 2,
    });
    child.stdout.emit('data', Buffer.from('aé'));
    const output = capture.finish();
    expect(output.stdout).toMatchObject({
      text: 'a',
      sourceBytes: 3,
      retainedBytes: 1,
      truncated: true,
      invalidUtf8: false,
    });
  });

  test('keeps stdout and stderr as independent bounded streams', () => {
    const child = mockChild();
    const capture = captureOwnedProcessOutput({ child } as never, {
      maxBytes: 4,
    });
    child.stdout.emit('data', Buffer.from('stdout-bytes'));
    child.stderr.emit('data', Buffer.from('er'));
    const output = capture.finish();
    expect(output.stdout).toMatchObject({
      text: 'stdo',
      sourceBytes: 12,
      truncated: true,
    });
    expect(output.stderr).toMatchObject({
      text: 'er',
      sourceBytes: 2,
      truncated: false,
    });
    expect(output.truncated).toBe(true);
  });

  test('fail-closes invalid UTF-8 without printing the garbled bytes', () => {
    const child = mockChild();
    const capture = captureOwnedProcessOutput({ child } as never, {
      maxBytes: 64,
    });
    child.stderr.emit('data', Buffer.from([0xc3, 0x28]));
    const output = capture.finish();
    expect(output.stderr.invalidUtf8).toBe(true);
    expect(output.stderr.text).toBe('');
    expect(output.stderr.sourceBytes).toBe(2);
    expect(output.invalidUtf8).toBe(true);
  });

  test('remembers malformed UTF-8 observed immediately beyond the output cap', () => {
    const child = mockChild();
    const capture = captureOwnedProcessOutput({ child } as never, {
      maxBytes: 2,
    });
    child.stdout.emit('data', Buffer.from([0x61, 0x62, 0xff]));
    const output = capture.finish();
    expect(output.stdout).toMatchObject({
      text: '',
      sourceBytes: 3,
      truncated: true,
      invalidUtf8: true,
    });
  });

  test('a successful child that overflows its cap carries the nonpass truncation signal', async () => {
    const execution = executeOwnedProcess(
      process.execPath,
      ['-e', 'process.stdout.write(Buffer.alloc(5000, 0x61));'],
      undefined,
      'overflow success',
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const capture = captureOwnedProcessOutput(execution, { maxBytes: 1024 });
    const result = await execution.promise;
    const output = capture.finish();
    // The child exited zero, but its full stream was not retained. Existing
    // callers (e.g. run-vitest-corpus) consume `truncated` as a nonpass signal
    // (passed = status === 0 && !error), so this cannot look like a complete
    // passing evidence capture.
    expect(result.status).toBe(0);
    expect(output.truncated).toBe(true);
    expect(output.stdout.sourceBytes).toBe(5000);
    expect(output.stdout.retainedBytes).toBe(1024);
    expect(output.stdout.text).toBe('a'.repeat(1024));
  });

  test('notifies the exact owner at the first bounded-output overflow', () => {
    const child = mockChild();
    let overflows = 0;
    const capture = captureOwnedProcessOutput({ child } as never, {
      maxBytes: 4,
      onOverflow: () => {
        overflows += 1;
      },
    });
    child.stdout.emit('data', Buffer.from('overflow'));
    child.stderr.emit('data', Buffer.from('again'));
    capture.finish();
    expect(overflows).toBe(1);
  });

  test('cleans lifecycle and pipe listeners after identity publication throws', async () => {
    const child = new EventEmitter() as EventEmitter & {
      pid: number;
      kill: (signal: string) => boolean;
      stdout: EventEmitter;
      stderr: EventEmitter;
    };
    child.pid = 999_999;
    child.kill = () => true;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const execution = executeOwnedProcess(
      'fixture',
      [],
      (() => child) as never,
      'fixture',
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        onSpawn: () => {
          throw new Error('identity publication failed');
        },
      },
    );
    const capture = captureOwnedProcessOutput(execution);
    child.stdout.emit('data', Buffer.from('x'.repeat(16 * 1024)));
    await expect(execution.promise).resolves.toMatchObject({ status: null });
    capture.finish();
    expect(child.listenerCount('error')).toBe(0);
    expect(child.listenerCount('close')).toBe(0);
    expect(child.stdout.listenerCount('data')).toBe(0);
    expect(child.stdout.listenerCount('error')).toBe(0);
    expect(child.stderr.listenerCount('data')).toBe(0);
    expect(child.stderr.listenerCount('error')).toBe(0);
  });

  test('owns an exact detached child rather than discovering by process name', async () => {
    const child = new EventEmitter() as EventEmitter & {
      pid: number;
      kill: (signal: string) => boolean;
    };
    child.pid = 4242;
    child.kill = () => true;
    const calls: unknown[][] = [];
    const execution = executeOwnedProcess(
      'node',
      ['fixture.mjs'],
      ((...args: unknown[]) => {
        calls.push(args);
        return child;
      }) as never,
      'fixture',
    );
    child.emit('close', 0, null);
    await expect(execution.promise).resolves.toEqual({
      status: 0,
      signal: null,
    });
    expect(calls[0]).toEqual([
      'node',
      ['fixture.mjs'],
      expect.objectContaining({ detached: process.platform !== 'win32' }),
    ]);
  });

  test('reports a surviving owned tree after bounded TERM and KILL cleanup', async () => {
    const signals: string[] = [];
    const outcome = await terminateSuiteExecution(
      {
        promise: NEVER,
        isAlive: () => true,
        terminate: () => signals.push('TERM'),
        forceTerminate: () => signals.push('KILL'),
      },
      {
        processLabel: 'fixture',
        terminationGraceMs: 1,
        terminationForceMs: 1,
        waitForSuiteSettlement: async () => false,
      },
    );
    expect(signals).toEqual(['TERM', 'KILL']);
    expect(outcome).toMatchObject({ settled: false, escalated: true });
    expect(outcome.errors.at(-1)?.message).toMatch(/remained alive/);
  });

  test('settles a real ready owned process tree without escalation', async () => {
    const execution = executeOwnedCommand(
      process.execPath,
      [
        '-e',
        "process.on('SIGTERM', () => process.exit(0)); process.stdout.write('owned-ready\\n'); setInterval(() => {}, 1000)",
      ],
      undefined,
      'cooperative child',
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    try {
      await new Promise<void>((resolveReady, rejectReady) => {
        const stdout = execution.child?.stdout;
        if (!stdout)
          return rejectReady(new Error('owned child stdout missing'));
        let output = '';
        let settled = false;
        const finish = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          stdout.removeListener('data', onData);
          if (error) rejectReady(error);
          else resolveReady();
        };
        const onData = (chunk: Buffer) => {
          output += chunk.toString('utf8');
          if (output.includes('owned-ready\n')) finish();
        };
        const timer = setTimeout(
          () => finish(new Error('owned child never announced readiness')),
          10_000,
        );
        stdout.on('data', onData);
        void execution.promise.then(
          () => finish(new Error('owned child exited before readiness')),
          (error: Error) => finish(error),
        );
      });
      await expect(
        terminateSuiteExecution(execution, {
          processLabel: 'cooperative child',
          waitForSuiteSettlement,
          terminationGraceMs: 1_000,
          terminationForceMs: 1_000,
        }),
      ).resolves.toEqual({ settled: true, escalated: false, errors: [] });
    } finally {
      if (execution.isAlive())
        await terminateSuiteExecution(execution, {
          processLabel: 'cooperative child',
          waitForSuiteSettlement,
          terminationGraceMs: 1_000,
          terminationForceMs: 1_000,
        });
    }
  });

  test('fails closed on Windows launcher close without a proven tree settlement', async () => {
    const child = new EventEmitter() as EventEmitter & {
      pid: number;
      kill: (signal: string) => boolean;
    };
    child.pid = 7171;
    child.kill = () => true;
    const execution = executeOwnedProcess(
      'fixture',
      [],
      (() => child) as never,
      'fixture',
      {},
      { platform: 'win32' },
    );
    child.emit('close', 0, null);
    await execution.completion;
    expect(execution.isAlive()).toBe(true);
    const proven = executeOwnedProcess(
      'fixture',
      [],
      (() => child) as never,
      'fixture',
      { treeSettled: () => true },
      { platform: 'win32' },
    );
    child.emit('close', 0, null);
    await proven.completion;
    expect(proven.isAlive()).toBe(false);
  });
});

/**
 * #2133: every other test in this file passes `platform: 'win32'`, so the
 * POSIX signal path had no coverage at all — which is how it came to treat a
 * process that had already exited as a failure to terminate it.
 *
 * `terminateSuiteExecution` checks `isAlive()` and signals afterwards. A child
 * that ends on its own in that window makes the group kill throw ESRCH and
 * `child.kill()` return false, and the helper reported that as a SIGTERM
 * error. The full-regression corpus hit it on
 * `local-collaboration-lab.test.ts`, whose teardown asserts
 * `stopped.errors` is empty: the process was gone, `settled` was true, and the
 * run still failed.
 */
describe('terminating a POSIX process tree', () => {
  const esrch = () =>
    Object.assign(new Error('no such process'), { code: 'ESRCH' });
  const eperm = () =>
    Object.assign(new Error('operation not permitted'), { code: 'EPERM' });

  function posixExecution(input: {
    childKill: () => boolean;
    kill: (pid: number, signal: string | number) => void;
    exitCode?: number | null;
    signalCode?: string | null;
  }) {
    const child = Object.assign(mockChild(), {
      pid: 4242,
      kill: input.childKill,
      exitCode: input.exitCode ?? null,
      signalCode: input.signalCode ?? null,
    });
    return executeOwnedProcess(
      'lab',
      [],
      (() => child) as never,
      'local collaboration test',
      {},
      { platform: 'darwin', kill: input.kill } as never,
    );
  }

  test('a child that exited before the signal landed is not a failure', async () => {
    const attempts: Array<[number, string | number]> = [];
    const execution = posixExecution({
      childKill: () => false,
      kill: (pid, signal) => {
        attempts.push([pid, signal]);
        throw esrch();
      },
    });

    await expect(execution.terminate()).resolves.toBeUndefined();
    // The group kill, then the existence probe — signal 0 asks the OS about
    // the process itself rather than trusting Node's not-yet-reaped state.
    expect(attempts).toEqual([
      [-4242, 'SIGTERM'],
      [4242, 0],
    ]);
  });

  test('a child that is alive but unsignalable is still a failure', async () => {
    const execution = posixExecution({
      childKill: () => false,
      // The group is gone, but the process itself answers the probe: it
      // exists, and something really did fail to signal it.
      kill: (_pid, signal) => {
        if (signal === 0) return;
        throw esrch();
      },
    });

    await expect(execution.terminate()).rejects.toThrow(
      'failed to signal local collaboration test with SIGTERM',
    );
  });

  test('EPERM on the probe is not treated as gone', async () => {
    const execution = posixExecution({
      childKill: () => false,
      kill: (_pid, signal) => {
        if (signal === 0) throw eperm();
        throw esrch();
      },
    });

    // EPERM means the process exists and belongs to somebody else. Only ESRCH
    // means gone, and conflating them would turn a genuine inability to
    // terminate a live process into a silent success.
    await expect(execution.terminate()).rejects.toThrow('failed to signal');
  });

  test('a deliverable group signal never reaches the fallback', async () => {
    let childKills = 0;
    const attempts: Array<[number, string | number]> = [];
    const execution = posixExecution({
      childKill: () => {
        childKills += 1;
        return true;
      },
      kill: (pid, signal) => {
        attempts.push([pid, signal]);
      },
    });

    await expect(execution.terminate()).resolves.toBeUndefined();
    expect(attempts).toEqual([[-4242, 'SIGTERM']]);
    expect(childKills).toBe(0);
  });

  test('only while the leader is unreaped does a strict force signal reach the group', async () => {
    const attempts: Array<[number, string | number]> = [];
    const kill = (pid: number, signal: string | number) => {
      attempts.push([pid, signal]);
    };
    const unreaped = posixExecution({ childKill: () => true, kill });
    await expect(
      unreaped.forceTerminate({ onlyWhileLeaderUnreaped: true }),
    ).resolves.toEqual({ signalled: true });
    expect(attempts).toEqual([[-4242, 'SIGKILL']]);
    attempts.length = 0;
    // Reaped, by exit status or by signal: the group id may have been
    // reused, so neither the group nor the pid is signalled.
    let childKills = 0;
    for (const reaped of [{ exitCode: 0 }, { signalCode: 'SIGTERM' }]) {
      const execution = posixExecution({
        childKill: () => {
          childKills += 1;
          return true;
        },
        kill,
        ...reaped,
      });
      await expect(
        execution.forceTerminate({ onlyWhileLeaderUnreaped: true }),
      ).resolves.toEqual({ signalled: false, reason: 'leader-reaped' });
    }
    expect(attempts).toEqual([]);
    expect(childKills).toBe(0);
    // Without the option a tree kill still reaches descendants that outlive
    // the leader, as other callers rely on.
    const legacy = posixExecution({ childKill: () => true, kill, exitCode: 0 });
    await expect(legacy.forceTerminate()).resolves.toBeUndefined();
    expect(attempts).toEqual([[-4242, 'SIGKILL']]);
  });

  test.skipIf(!['darwin', 'linux'].includes(process.platform))(
    'strict force termination waits for exit status after a sibling exit',
    async () => {
      const attemptedSignals: number[] = [];
      const runtime = {
        platform: process.platform,
        kill: (pid: number) => {
          attemptedSignals.push(pid);
        },
      };
      const start = () =>
        executeOwnedProcess(
          process.execPath,
          [
            '-e',
            "process.stdin.once('data', () => process.exit(0)); process.stdout.write('ready');",
          ],
          undefined,
          'exit-batch fixture',
          { stdio: ['pipe', 'pipe', 'ignore'] },
          runtime,
        );
      const first = start();
      const second = start();
      const fixtures = [first, second];
      type Execution = typeof first;
      const termination =
        Promise.withResolvers<
          Awaited<ReturnType<Execution['forceTerminate']>>
        >();
      let observed:
        | { statusPending: boolean; alreadyGone: boolean }
        | undefined;
      const onSiblingExit = (target: Execution) => {
        if (observed) return;
        let alreadyGone = false;
        try {
          if (target.child.pid !== undefined) process.kill(target.child.pid, 0);
        } catch (error) {
          alreadyGone = (error as NodeJS.ErrnoException).code === 'ESRCH';
        }
        observed = {
          statusPending:
            target.child.exitCode === null && target.child.signalCode === null,
          alreadyGone,
        };
        termination.resolve(
          target.forceTerminate({ onlyWhileLeaderUnreaped: true }),
        );
      };

      try {
        await Promise.all(
          fixtures.map(async ({ child }) => {
            if (!child.stdout || !child.stdin || child.pid === undefined)
              throw new Error('exit-batch fixture did not start with pipes');
            expect(await once(child.stdout, 'data')).toEqual([
              Buffer.from('ready'),
            ]);
          }),
        );
        first.child.once('exit', () => onSiblingExit(second));
        second.child.once('exit', () => onSiblingExit(first));
        for (const { child } of fixtures) child.stdin?.write('exit');

        // Keep this JS turn open until both children have exited. libuv then
        // reaps them in one batch before dispatching either exit callback.
        const pids = fixtures.map(({ child }) => child.pid).join(',');
        const deadline = performance.now() + 3_000;
        const pause = new Int32Array(new SharedArrayBuffer(4));
        let bothExited = false;
        while (performance.now() < deadline && !bothExited) {
          const states = execFileSyncBounded(
            '/bin/ps',
            ['-o', 'stat=', '-p', pids],
            { encoding: 'utf8', timeout: 1_000, windowsHide: true },
          )
            .trim()
            .split(/\s+/);
          bothExited =
            states.length === 2 &&
            states.every((state) => state.startsWith('Z'));
          if (!bothExited) Atomics.wait(pause, 0, 0, 5);
        }
        expect(bothExited, 'both owned children exited before dispatch').toBe(
          true,
        );
        await Promise.all(fixtures.map(({ completion }) => completion));
        expect(observed).toEqual({ statusPending: true, alreadyGone: true });
        await expect(termination.promise).resolves.toEqual({
          signalled: false,
          reason: 'leader-reaped',
        });
        expect(attemptedSignals).toEqual([]);
      } finally {
        for (const { child } of fixtures) {
          if (child.exitCode === null && child.signalCode === null)
            child.stdin?.end('exit');
        }
        await Promise.all(fixtures.map(({ completion }) => completion));
      }
    },
  );

  test('a settled teardown of an exited child reports no errors', async () => {
    const execution = posixExecution({
      childKill: () => false,
      kill: () => {
        throw esrch();
      },
    });

    // The exact shape the corpus produced: the process is gone, so settlement
    // succeeds. Before the fix this returned `settled: true` alongside a
    // SIGTERM error, and the lab suite's `expect(stopped.errors).toEqual([])`
    // turned a completed teardown into a red full-regression run.
    const outcome = await terminateSuiteExecution(execution, {
      processLabel: 'local collaboration test',
      terminationGraceMs: 2000,
      terminationForceMs: 3000,
      waitForSuiteSettlement: async () => true,
    });

    expect(outcome).toMatchObject({ settled: true, escalated: false });
    expect(outcome.errors).toEqual([]);
  });

  /**
   * #4811: after the launcher closes, `isAlive` probes the process group with
   * signal 0. ESRCH proves the group is gone; EPERM is a live group this
   * process may not signal; any other probe failure is unknown. Only the
   * first may report settlement or let termination return without a signal.
   */
  describe('the post-close process-group liveness probe', () => {
    const unknownProbeError = () =>
      Object.assign(new Error('probe failed'), { code: 'EIO' });

    function closedExecution(probeError: () => Error) {
      const attempts: Array<[number, string | number]> = [];
      const execution = posixExecution({
        childKill: () => true,
        kill: (pid, signal) => {
          attempts.push([pid, signal]);
          if (signal === 0) throw probeError();
        },
      });
      execution.child.emit('close', 0, null);
      return { execution, attempts };
    }

    function terminate(execution: ReturnType<typeof posixExecution>) {
      return terminateSuiteExecution(execution, {
        processLabel: 'local collaboration test',
        terminationGraceMs: 1,
        terminationForceMs: 1,
        waitForSuiteSettlement,
      });
    }

    test('ESRCH settles the group and termination sends no signal', async () => {
      const { execution, attempts } = closedExecution(esrch);
      await execution.completion;

      expect(execution.isAlive()).toBe(false);
      await expect(waitForSuiteSettlement(execution, 1)).resolves.toBe(true);
      await expect(terminate(execution)).resolves.toEqual({
        settled: true,
        escalated: false,
        errors: [],
      });
      expect(
        attempts.every(([pid, signal]) => pid === -4242 && signal === 0),
      ).toBe(true);
    });

    for (const [name, probeError] of [
      ['EPERM', eperm],
      ['an unexpected probe error', unknownProbeError],
      [
        'a probe error without a code',
        () => new Error('probe failed without a code'),
      ],
    ] as const) {
      test(`${name} keeps the group alive, so termination signals it and never reports settlement`, async () => {
        const { execution, attempts } = closedExecution(probeError);
        await execution.completion;

        expect(execution.isAlive()).toBe(true);
        await expect(waitForSuiteSettlement(execution, 1)).resolves.toBe(false);
        const outcome = await terminate(execution);

        expect(outcome).toMatchObject({ settled: false, escalated: true });
        expect(outcome.errors.at(-1)?.message).toMatch(/remained alive/);
        expect(attempts.filter(([, signal]) => signal !== 0)).toEqual([
          [-4242, 'SIGTERM'],
          [-4242, 'SIGKILL'],
        ]);
      });
    }
  });
});

/**
 * The Windows half of #2133.
 *
 * `terminateSuiteExecution` checks `isAlive()` and signals afterwards, so a
 * child that ends on its own in between is signalled after it is gone. On
 * POSIX that surfaced as ESRCH; on Windows `taskkill` exits 128 — "there is no
 * running instance of the task" — and every non-zero status was an error, so
 * the same benign race produced the same false termination failure.
 *
 * The real `runWindowsTaskkill` had no direct coverage: every other test in
 * this file injects a fake through `runtime.runWindowsTaskkill`, so its exit
 * handling ran nowhere.
 */
describe('runWindowsTaskkill exit handling', () => {
  function taskkillExiting(code: number | null) {
    return () => {
      const child = new EventEmitter() as EventEmitter & {
        kill: (signal?: string) => boolean;
      };
      child.kill = () => true;
      queueMicrotask(() => child.emit('close', code));
      return child as never;
    };
  }

  test('a pid taskkill cannot find is not a termination failure', async () => {
    // 128 is the whole point: the process is already gone, which is what
    // termination wanted.
    await expect(
      runWindowsTaskkill(4242, false, taskkillExiting(128)),
    ).resolves.toBeUndefined();
  });

  test('a successful kill resolves', async () => {
    await expect(
      runWindowsTaskkill(4242, true, taskkillExiting(0)),
    ).resolves.toBeUndefined();
  });

  test('any other non-zero status is still a failure', async () => {
    // 1 is access-denied — a genuine inability to terminate a LIVE process.
    // Swallowing it would turn "I could not kill this" into a silent success,
    // which is the opposite of the fix above.
    await expect(
      runWindowsTaskkill(4242, false, taskkillExiting(1)),
    ).rejects.toThrow('taskkill exited with status 1');
  });

  test('a close with no status is a failure, named as unknown', async () => {
    await expect(
      runWindowsTaskkill(4242, false, taskkillExiting(null)),
    ).rejects.toThrow('taskkill exited with status unknown');
  });
});
