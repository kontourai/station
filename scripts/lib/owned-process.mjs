import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { setImmediate as nextCheckPhase } from 'node:timers/promises';
import {
  describeRecentProcessBirthProbeFailures,
  isWindowsRoundTripUtcIso,
  resolveOwnProcessIdentity,
} from '../../packages/shared/src/process-identity.mjs';
import { buildWindowsOwnedGuard } from './windows-owned-guard-build.mjs';

const TERMINATION_FORCE_MS = 5_000;

/** The exact identities this process resolved for itself, by pid. */
const coordinatorIdentities = new Map();

/**
 * This coordinator's own exact identity, on the own-process probe schedule
 * (#2675): a cold Windows PowerShell start can outlast one 1.5s probe, and a
 * single attempt then refused every owned command. Still exact-or-null; no
 * PID-only fallback. A process's birth never changes, so an exact result is
 * kept: commands on this default path cannot start a guard until it is
 * known, so later ones no longer block while earlier guards wait for their
 * resume. A miss is not kept and is retried. The first lookup is still
 * synchronous: an owned process started before it through another path
 * (`executeOwnedProcess`, or a caller's own `resolveParentIdentity`) can be
 * delayed by it.
 */
export function resolveCoordinatorIdentity(pid, dependencies = {}) {
  const known = coordinatorIdentities.get(pid);
  if (known) return known;
  const probe = resolveOwnProcessIdentity(pid, dependencies);
  if (probe.state !== 'exact') return null;
  coordinatorIdentities.set(pid, probe.identity);
  return probe.identity;
}
// Per-stream raw-output cap. Two streams consume at most 6MiB, reserving the
// remaining 2MiB of the reporter's aggregate 8MiB budget for attachments.
const DEFAULT_OUTPUT_CAP_BYTES = 3 * 1024 * 1024;
const WINDOWS_LAUNCHER_IPC_DRAIN_TIMEOUT_MS = 5_000;
const WINDOWS_OUTPUT_EOF_TIMEOUT_MS = 5_000;
const WINDOWS_TREE_SETTLEMENT_TIMEOUT_MS = 5_000;
let coordinatorGuard;

function prepareCoordinatorGuard(prepareGuard) {
  if (prepareGuard) return prepareGuard();
  if (process.platform !== 'win32')
    return { path: 'station-windows-owned-guard.exe' };
  if (!coordinatorGuard) {
    coordinatorGuard = buildWindowsOwnedGuard();
    // The unique owner-private directory is removed on a normal coordinator
    // exit. A crash can leave it behind, but its randomized location is never
    // reused or trusted by a future run.
    process.once('exit', () => coordinatorGuard?.cleanup());
  }
  return coordinatorGuard;
}

function errorDetails(error) {
  return {
    name: error?.name ?? 'Error',
    message: error?.message ?? String(error),
    ...(error?.code ? { code: error.code } : {}),
  };
}

/** Terminates exactly the supplied Windows process tree, never a name pattern. */
/**
 * `taskkill`'s exit status for a pid it cannot find.
 *
 * The Windows twin of ESRCH, and it matters for the same reason (#2133):
 * `terminateSuiteExecution` checks `isAlive()` and signals afterwards, so a
 * child that ends on its own in between is reported as a failure to terminate
 * it -- when a process that has already exited is precisely the outcome
 * termination is asking for.
 *
 * `taskkill` documents 128 as "there is no running instance of the task", so
 * it is the one non-zero status that means success here. Every other non-zero
 * status stays a failure: 1 covers access-denied, which is a genuine inability
 * to terminate a live process and must not be swallowed.
 */
const TASKKILL_PROCESS_NOT_FOUND = 128;

export function runWindowsTaskkill(
  pid,
  force,
  spawnProcess = spawn,
  timeoutMs = TERMINATION_FORCE_MS,
) {
  return new Promise((resolve, reject) => {
    const taskkill = spawnProcess(
      'taskkill',
      ['/pid', String(pid), '/t', ...(force ? ['/f'] : [])],
      { stdio: 'ignore', windowsHide: true },
    );
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      try {
        taskkill.kill('SIGKILL');
      } catch {
        // The bounded taskkill timeout remains authoritative.
      }
      finish(new Error(`taskkill did not settle within ${timeoutMs}ms`));
    }, timeoutMs);
    taskkill.once('error', finish);
    taskkill.once('close', (code) =>
      finish(
        code === 0 || code === TASKKILL_PROCESS_NOT_FOUND
          ? undefined
          : new Error(`taskkill exited with status ${code ?? 'unknown'}`),
      ),
    );
  });
}

/**
 * Whether Node recorded the child's reaping. The strict caller checks only
 * after the current batch of libuv exit callbacks has finished.
 */
const leaderReaped = (child) =>
  child.exitCode != null || child.signalCode != null;

async function sendTreeSignal(
  child,
  signal,
  force,
  processLabel,
  runtime = { platform: process.platform },
  { onlyWhileLeaderUnreaped = false } = {},
) {
  if (onlyWhileLeaderUnreaped) {
    // libuv can reap several children before invoking any exit callback.
    // Wait past that batch so a sibling's handler cannot authorize a signal
    // while the target's exit status is still pending (#4920).
    await nextCheckPhase();
    // The group was created by this spawn (detached: setsid on POSIX, so its
    // id is the leader's pid). A session leader cannot change its group, and
    // its pid stays allocated while it is a zombie, so while Node has not
    // reaped it the group id still names the group this spawn created. Once
    // reaped, the group may have ended and its id been reused by an
    // unrelated process group, and no POSIX call signals a group only if it
    // is still a given one, so nothing is signalled.
    if (child.pid === undefined || leaderReaped(child))
      return { signalled: false, reason: 'leader-reaped' };
    await sendTreeSignal(child, signal, force, processLabel, runtime);
    return { signalled: true };
  }
  if (child.pid === undefined)
    throw new Error(`${processLabel} child has no pid`);
  if (runtime.platform === 'win32') {
    await (runtime.runWindowsTaskkill ?? runWindowsTaskkill)(child.pid, force);
    return;
  }
  const kill = runtime.kill ?? ((pid, value) => process.kill(pid, value));
  try {
    kill(-child.pid, signal);
  } catch {
    if (child.kill(signal)) return;
    // A process that has already exited cannot be signalled, and that is the
    // outcome termination is asking for -- not a failure to produce it.
    //
    // `terminateSuiteExecution` checks `isAlive()` and signals afterwards, so
    // a child that ends on its own in between lands exactly here: the group
    // kill throws ESRCH because the group is gone, and `child.kill()` returns
    // false because there is nothing left to signal. Reporting that as an
    // error made a completed teardown fail its own `errors` assertion
    // (#2133), which is a benign race dressed as a defect -- the inverse of
    // the rule that a caught error must not become success.
    //
    // Neither `child.kill()`'s false nor `child.exitCode` distinguishes the
    // two cases: false also means "could not deliver", and `exitCode` and
    // `signalCode` are both still null in the window between the process
    // dying and Node reaping it. Signal 0 asks the OS directly and answers
    // for the process rather than for Node's bookkeeping.
    if (processIsGone(child.pid, kill)) return;
    throw new Error(`failed to signal ${processLabel} with ${signal}`);
  }
}

/**
 * Whether the OS no longer knows `pid`.
 *
 * Signal 0 performs the permission and existence checks without delivering
 * anything. Only ESRCH means the process is gone; EPERM means it exists and
 * is someone else's, which is a real failure to signal and must stay one.
 */
function processIsGone(pid, kill) {
  try {
    kill(pid, 0);
    return false;
  } catch (error) {
    return error?.code === 'ESRCH';
  }
}

/** Spawns and owns one process group. Callers must inspect isAlive after close. */
export function executeOwnedProcess(
  executable,
  args,
  spawnProcess = spawn,
  processLabel = executable,
  spawnOptions = {},
  runtime = { platform: process.platform },
) {
  const child = spawnProcess(executable, args, {
    ...spawnOptions,
    stdio: spawnOptions.stdio ?? 'inherit',
    windowsHide: spawnOptions.windowsHide ?? true,
    detached: runtime.platform !== 'win32',
  });
  let settled = false;
  let finish;
  const onChildError = (error) => finish({ status: null, error, signal: null });
  const onChildClose = (status, signal) => finish({ status, signal });
  const onStdoutError = () => {};
  const onStderrError = () => {};
  const completion = new Promise((resolve) => {
    finish = (result) => {
      if (settled) return;
      settled = true;
      child.removeListener('error', onChildError);
      child.removeListener('close', onChildClose);
      child.stdout?.removeListener('error', onStdoutError);
      child.stderr?.removeListener('error', onStderrError);
      resolve(result);
    };
    child.once('error', onChildError);
    child.once('close', onChildClose);
  });
  // Register pipe error ownership before publishing identity. Data remains in
  // the OS pipe until captureOwnedProcessOutput attaches immediately after the
  // return, so no raw bytes are printed or discarded by this lifecycle layer.
  child.stdout?.once('error', onStdoutError);
  child.stderr?.once('error', onStderrError);
  // Publish exact identity immediately, before awaiting a single lifecycle
  // event.  This lets a crash-recovery owner target this group rather than a
  // process-name or a recycled PID.
  try {
    spawnOptions.onSpawn?.(child, {
      pid: child.pid ?? null,
      pgid: runtime.platform === 'win32' ? null : (child.pid ?? null),
      processStart: child.pid ? undefined : null,
    });
  } catch (error) {
    // A failed identity publication cannot leave a detached process running.
    // Keep lifecycle listeners installed and resolve a nonpass outcome only
    // after dispatching exact-tree termination.
    const cleanup = spawnOptions.onSpawnFailureCleanup
      ? spawnOptions.onSpawnFailureCleanup(child, error)
      : sendTreeSignal(child, 'SIGTERM', false, processLabel, runtime);
    void Promise.resolve(cleanup)
      .catch(() => {
        // The identity-publication error remains the causal result. Cleanup
        // dispatch failure must not escape as an unhandled rejection.
      })
      .finally(() => {
        finish({ status: null, error, signal: null });
      });
  }
  return {
    child,
    completion,
    promise: completion,
    isAlive: () => {
      if (!settled) return true;
      // `close` only proves the launcher has exited on Windows.  It does not
      // prove that descendants have gone away, and treating it as settlement
      // would let a later lane reuse mutable output while a child still owns
      // it.  A native Job-object settlement probe may be supplied by a host;
      // absent that proof we deliberately retain the fence and fail closed.
      if (runtime.platform === 'win32')
        return spawnOptions.treeSettled?.(child.pid) !== true;
      if (child.pid === undefined) return false;
      const kill = runtime.kill ?? ((pid, value) => process.kill(pid, value));
      try {
        kill(-child.pid, 0);
        return true;
      } catch (error) {
        // Only ESRCH establishes that the group is gone. EPERM names a live
        // group this process may not signal, and any other probe failure is
        // unknown: neither may report settlement or let termination skip its
        // signal (#4811).
        return error?.code !== 'ESRCH';
      }
    },
    terminate: () =>
      sendTreeSignal(child, 'SIGTERM', false, processLabel, runtime),
    /**
     * SIGKILL to the group this spawn created. With `onlyWhileLeaderUnreaped`
     * it signals only while Node has not reaped the leader, so the group id
     * cannot have been reused, and resolves `{ signalled }`; otherwise it
     * signals the group id whatever happened to the leader (descendants
     * that outlive it are the point of a tree kill), and resolves undefined.
     *
     * Strict mode waits past the current batch of child exit callbacks
     * before checking the leader. The POSIX signal follows synchronously.
     * @param {{ onlyWhileLeaderUnreaped?: boolean }} [options]
     */
    forceTerminate: (options) =>
      sendTreeSignal(child, 'SIGKILL', true, processLabel, runtime, options),
  };
}

function windowsOwnedStdio(stdio) {
  if (Array.isArray(stdio)) return [...stdio.slice(0, 3), 'ipc'];
  const mode = stdio ?? 'inherit';
  return [mode, mode, mode, 'ipc'];
}

function failedExecution(error) {
  const completion = Promise.resolve({ status: null, signal: null, error });
  return {
    child: { pid: undefined },
    completion,
    promise: completion,
    launcherCompletion: completion,
    completionRequiresCleanup: true,
    isAlive: () => false,
    terminate: async () => {},
    forceTerminate: async () => {},
  };
}

function windowsSettlementState(value) {
  const booleanKeys = [
    'complete',
    'guardClosed',
    'stdoutEof',
    'stderrEof',
    'stdoutDrained',
    'stderrDrained',
    'acknowledged',
    'aborted',
  ];
  if (
    !value ||
    typeof value !== 'object' ||
    !booleanKeys.every((key) => typeof value[key] === 'boolean') ||
    !(
      value.completeStatus === null || Number.isInteger(value.completeStatus)
    ) ||
    !(value.guardCloseOk === null || typeof value.guardCloseOk === 'boolean')
  )
    return null;
  return Object.fromEntries([
    ...booleanKeys.map((key) => [key, value[key]]),
    ['completeStatus', value.completeStatus],
    ['guardCloseOk', value.guardCloseOk],
  ]);
}

function settlementIdentity(value, { allowUnknownStart = false } = {}) {
  if (!Number.isInteger(value?.pid) || value.pid < 1) return null;
  if (typeof value?.start === 'string' && isWindowsRoundTripUtcIso(value.start))
    return { pid: value.pid, start: value.start };
  return allowUnknownStart ? { pid: value.pid, start: null } : null;
}

function deferred() {
  let resolveDeferred;
  const promise = new Promise((resolve) => {
    resolveDeferred = resolve;
  });
  return { promise, resolve: resolveDeferred };
}

/** Attaches EOF/error listeners immediately; the caller starts the timeout. */
function observeOwnedOutputEOF(child) {
  const streams = [child?.stdout, child?.stderr].filter(Boolean);
  let pending = streams.length;
  let settled = false;
  let failed = false;
  let failure;
  let resolveSettled;
  const settledPromise = new Promise((resolve) => {
    resolveSettled = resolve;
  });
  const ended = new Set();
  const finish = (error) => {
    if (settled) return;
    settled = true;
    failed = Boolean(error);
    failure = error;
    for (const stream of streams) {
      stream.removeListener('end', onEnd);
      stream.removeListener('close', onClose);
      stream.removeListener('error', onError);
    }
    resolveSettled();
  };
  const onEnd = function () {
    ended.add(this);
    pending -= 1;
    if (pending === 0) finish();
  };
  const onClose = function () {
    if (!ended.has(this))
      finish(new Error('Windows owned output stream closed before EOF'));
  };
  const onError = (error) => finish(error);
  for (const stream of streams) {
    stream.once('end', onEnd);
    stream.once('close', onClose);
    stream.once('error', onError);
  }
  // Spawn and listener setup are synchronous for Node children. These
  // snapshots also cover streams a custom spawn function has already closed or drained.
  for (const stream of streams) {
    if (stream.errored) {
      onError(stream.errored);
      break;
    }
    if (stream.readableEnded) onEnd.call(stream);
    else if (stream.closed || stream.destroyed) {
      onClose.call(stream);
      break;
    }
  }
  if (streams.length === 0) finish();
  return {
    wait(timeoutMs = WINDOWS_OUTPUT_EOF_TIMEOUT_MS) {
      if (settled) return failed ? Promise.reject(failure) : Promise.resolve();
      return new Promise((resolvePromise, reject) => {
        const timer = setTimeout(
          () =>
            finish(new Error('Windows owned output streams did not reach EOF')),
          timeoutMs,
        );
        settledPromise.then(() => {
          clearTimeout(timer);
          if (failed) reject(failure);
          else resolvePromise();
        });
      });
    },
  };
}

/**
 * Cross-platform command ownership. On Windows, a live Node IPC wrapper stays
 * above the command tree after the command reports completion. The caller's
 * normal post-result cleanup requests a private abort acknowledgement from the
 * wrapper; only a completed guard Job (or normal COMPLETE plus raw EOF) makes
 * isAlive false.
 */
export function executeOwnedCommand(
  executable,
  args,
  spawnProcess = spawn,
  processLabel = executable,
  spawnOptions = {},
  runtime = { platform: process.platform },
) {
  if (runtime.platform !== 'win32')
    return executeOwnedProcess(
      executable,
      args,
      spawnProcess,
      processLabel,
      spawnOptions,
      runtime,
    );

  const treeSettlement = { proven: false, abortRequested: false };
  const settlementEvidence = {
    kind: 'windows-owned-settlement',
    version: 1,
    identities: {
      coordinator: null,
      wrapper: null,
      target: null,
      guard: null,
    },
    barriers: {
      complete: false,
      completeStatus: null,
      guardClosed: false,
      guardCloseOk: null,
      stdoutEof: false,
      stderrEof: false,
      // Drain flags are only ever observed from a launcher state message.
      // They default to `null` (unknown), never `true`, so a record written
      // after the launcher died or IPC broke before any state arrived cannot
      // read as a drained snapshot nothing observed.
      stdoutDrained: null,
      stderrDrained: null,
      acknowledged: false,
      aborted: false,
      receiverOutputEof: false,
      treeSettlementAcknowledged: false,
      settlementProven: false,
    },
    // Count of validated `owned-command-settlement-state` messages folded into
    // `barriers`. Zero means the barrier fields above are coordinator
    // defaults, not an observed launcher snapshot.
    stateMessagesObserved: 0,
  };
  const abortSettlement = deferred();
  const { promise: innerCompletion, resolve: settleInner } = deferred();
  let innerSettled = false;
  let completeSettledJob = false;
  const resolveInner = (result, settledJob = false) => {
    if (innerSettled) return;
    innerSettled = true;
    completeSettledJob = settledJob;
    settleInner(result);
  };
  const callerOnSpawn = spawnOptions.onSpawn;
  let attempts = 0;
  const parent = spawnOptions.resolveParentIdentity
    ? spawnOptions.resolveParentIdentity(process.pid)
    : resolveCoordinatorIdentity(process.pid, {
        platform: runtime.platform,
        onAttempt: (attempt) => {
          attempts = attempt;
        },
      });
  if (!parent) {
    const details = attempts
      ? ` after ${attempts} probe attempt(s): ${describeRecentProcessBirthProbeFailures(process.pid) || 'no birth timestamp returned'}`
      : '';
    return failedExecution(
      new Error(
        `Windows owned command cannot start without an exact round-trip UTC coordinator CreationDate identity${details}`,
      ),
    );
  }
  settlementEvidence.identities.coordinator = settlementIdentity(parent);
  let guard;
  try {
    guard = spawnOptions.guardExecutable
      ? { path: spawnOptions.guardExecutable }
      : prepareCoordinatorGuard(spawnOptions.prepareGuard);
  } catch (error) {
    return failedExecution(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  const envelope = Buffer.from(
    JSON.stringify({ executable, args, parent, guardPath: guard.path }),
  ).toString('base64url');
  const execution = executeOwnedProcess(
    process.execPath,
    [resolve(import.meta.dirname, '../windows-owned-launcher.mjs'), envelope],
    spawnProcess,
    processLabel,
    {
      ...spawnOptions,
      stdio: windowsOwnedStdio(spawnOptions.stdio),
      treeSettled: () => treeSettlement.proven,
      onSpawnFailureCleanup: (child) => {
        // `ChildProcess.kill` uses the handle opened for this wrapper. Do not
        // dispatch PID-based taskkill from the owned-command path.
        try {
          child.kill('SIGTERM');
        } catch {
          // The missing identity remains the causal failure and no Job proof
          // is claimed from an unsuccessful wrapper-handle termination.
        }
      },
      onSpawn: (child, _identity) => {
        settlementEvidence.identities.wrapper = settlementIdentity(
          {
            pid: _identity?.pid ?? child.pid,
            start: _identity?.processStart ?? null,
          },
          { allowUnknownStart: true },
        );
        child.on('message', (message) => {
          if (message?.type === 'owned-command-tree-settled') {
            treeSettlement.proven = true;
            settlementEvidence.barriers.treeSettlementAcknowledged = true;
            settlementEvidence.barriers.settlementProven = true;
            abortSettlement.resolve();
            return;
          }
          if (message?.type === 'owned-command-settlement-state') {
            const state = windowsSettlementState(message.state);
            if (state) {
              Object.assign(settlementEvidence.barriers, state);
              settlementEvidence.stateMessagesObserved += 1;
            }
            return;
          }
          if (message?.type === 'owned-command-bound') {
            if (
              !Number.isInteger(message.pid) ||
              message.pid < 1 ||
              typeof message.processStart !== 'string' ||
              !message.processStart ||
              message.jobBound !== true ||
              !Number.isInteger(message.guard?.pid) ||
              message.guard.pid < 1 ||
              typeof message.guard?.start !== 'string' ||
              !message.guard.start
            ) {
              child.send?.({ type: 'owned-command-abort' });
              resolveInner({
                status: null,
                signal: null,
                error: new Error(
                  'Windows owned launcher returned an incomplete Job binding',
                ),
              });
              return;
            }
            settlementEvidence.identities.target = settlementIdentity({
              pid: message.pid,
              start: message.processStart,
            });
            settlementEvidence.identities.guard = settlementIdentity(
              message.guard,
            );
            try {
              callerOnSpawn?.(child, {
                pid: message.pid,
                pgid: null,
                processStart: message.processStart,
                jobBound: true,
                guard: message.guard,
              });
              child.send?.({
                type: 'owned-command-resume',
                token: message.token,
              });
            } catch (error) {
              child.send?.({
                type: 'owned-command-abort',
                token: message.token,
              });
              resolveInner({
                status: null,
                signal: null,
                error:
                  error instanceof Error ? error : new Error(String(error)),
              });
            }
            return;
          }
          if (message?.type !== 'owned-command-complete') {
            resolveInner({
              status: null,
              signal: null,
              error: new Error(
                'Windows owned launcher returned an invalid result',
              ),
            });
            return;
          }
          resolveInner(
            {
              status: Number.isInteger(message.status) ? message.status : null,
              signal:
                typeof message.signal === 'string' ? message.signal : null,
              ...(message.error
                ? { error: new Error(String(message.error)) }
                : {}),
            },
            Number.isInteger(message.status) &&
              !message.signal &&
              !message.error,
          );
        });
      },
    },
    runtime,
  );
  const { child } = execution;
  const observedExit = deferred();
  let wrapperExit;
  let wrapperDisconnected = false;
  let ipcDrainTimer;
  const finishWrapperExit = () => {
    if (wrapperExit) observedExit.resolve(wrapperExit);
  };
  const onDisconnect = () => {
    wrapperDisconnected = true;
    finishWrapperExit();
  };
  const onExit = (status, signal) => {
    wrapperExit = { status, signal };
    if (
      wrapperDisconnected ||
      (child.connected === false && child.channel == null)
    ) {
      finishWrapperExit();
      return;
    }
    // This timer must stay ref'd. Node can unref the parent's IPC channel
    // after an async send. When exit arrives first, the timer keeps the loop
    // alive to read COMPLETE. Unref'ing it can strand the awaited result.
    ipcDrainTimer = setTimeout(
      finishWrapperExit,
      spawnOptions.ipcDrainTimeoutMs ?? WINDOWS_LAUNCHER_IPC_DRAIN_TIMEOUT_MS,
    );
    void innerCompletion.then(finishWrapperExit);
  };
  child.once('disconnect', onDisconnect);
  if (leaderReaped(child))
    onExit(child.exitCode ?? null, child.signalCode ?? null);
  else child.once('exit', onExit);
  // Observe pipes as soon as the launcher spawn returns, but reserve the EOF
  // allowance for trailing output after command or launcher completion.
  const outputEOF = observeOwnedOutputEOF(child);
  const launcherCompletion = Promise.race([
    execution.completion,
    observedExit.promise,
  ]).finally(() => {
    clearTimeout(ipcDrainTimer);
    child.removeListener('disconnect', onDisconnect);
    child.removeListener('exit', onExit);
  });
  void launcherCompletion.then(async (launcher) => {
    // Node queues IPC message delivery separately from the lifecycle events.
    await nextCheckPhase();
    resolveInner({
      status: null,
      signal: launcher.signal,
      error:
        launcher.error ??
        new Error('Windows owned launcher exited before command completion'),
    });
  });
  const completion = innerCompletion.then(async (result) => {
    try {
      await outputEOF.wait(spawnOptions.outputEofTimeoutMs);
      settlementEvidence.barriers.receiverOutputEof = true;
      if (completeSettledJob && !result.error) {
        treeSettlement.proven = true;
        settlementEvidence.barriers.settlementProven = true;
      }
      return result;
    } catch (error) {
      return {
        status: null,
        signal: null,
        error:
          error instanceof Error
            ? error
            : new Error('Windows owned output EOF barrier failed'),
      };
    }
  });
  const releaseLauncher = () => {
    if (execution.child.connected !== false) {
      try {
        execution.child.disconnect?.();
      } catch {
        // Job settlement is already proven; the wrapper's handle is only a
        // local resource and cannot upgrade or revoke that proof.
      }
    }
  };
  const settleTree = async (forceWrapper = false) => {
    if (treeSettlement.proven) {
      releaseLauncher();
      if (forceWrapper && execution.isAlive()) execution.child.kill('SIGKILL');
      return;
    }
    if (!treeSettlement.abortRequested) {
      treeSettlement.abortRequested = true;
      if (execution.child.connected === false || !execution.child.send)
        throw new Error(
          'Windows owned launcher cannot acknowledge Job settlement',
        );
      try {
        const sent = execution.child.send(
          { type: 'owned-command-abort' },
          (error) => {
            if (error) abortSettlement.resolve(error);
          },
        );
        if (sent === false)
          throw new Error(
            'Windows owned launcher refused the Job settlement request',
          );
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    }
    try {
      await bounded(
        async () => {
          const deliveryError = await abortSettlement.promise;
          if (deliveryError) throw deliveryError;
        },
        spawnOptions.treeSettlementTimeoutMs ??
          WINDOWS_TREE_SETTLEMENT_TIMEOUT_MS,
        'Windows owned launcher did not acknowledge Job settlement',
      );
    } catch (error) {
      if (forceWrapper) {
        try {
          // This is the Node ChildProcess's existing handle, never a numeric
          // PID dispatch. It cannot prove the guard Job was reclaimed.
          execution.child.kill('SIGKILL');
        } catch {
          // Preserve the missing-ack fence below.
        }
      }
      throw error;
    }
    treeSettlement.proven = true;
  };
  return {
    ...execution,
    completion,
    promise: completion,
    launcherCompletion,
    // Windows can publish exit without close after IPC disconnect. Job proof
    // still owns descendants and output; exit proves only the wrapper ended.
    isAlive: () =>
      !(treeSettlement.proven && wrapperExit) && execution.isAlive(),
    completionRequiresCleanup: true,
    terminate: () => settleTree(false),
    forceTerminate: () => settleTree(true),
    settlementEvidence: () => JSON.parse(JSON.stringify(settlementEvidence)),
  };
}

/**
 * Immediately drains an owned child's pipe streams while retaining an exact
 * bounded raw-byte prefix per stream for later redaction. Every source byte is
 * counted even after the cap so a truncated capture can never masquerade as a
 * complete one; the retained prefix is decoded exactly once at settlement with
 * a fatal UTF-8 decoder. Invalid UTF-8 is remembered as a parser failure and
 * fail-closes the retained text to an empty string rather than printing garbled
 * bytes; chunks are never decoded independently, so a multibyte sequence split
 * across `data` events reassembles before decoding.
 *
 * Each stream resolves to { text, sourceBytes, retainedBytes, truncated,
 * invalidUtf8 }. `truncated` is the nonpass signal existing callers
 * consume (e.g. a child that exits zero but overflowed its cap must not look
 * like a complete passing evidence capture).
 */
export function captureOwnedProcessOutput(
  execution,
  { maxBytes = DEFAULT_OUTPUT_CAP_BYTES, onOverflow } = {},
) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new Error('output maxBytes must be a positive safe integer');
  let overflowNotified = false;
  const notifyOverflow = () => {
    if (overflowNotified) return;
    overflowNotified = true;
    try {
      // The owner decides how to terminate its exact process tree.  This hook
      // runs at the first overflow byte rather than after `close`, so a
      // noisy/hung child cannot hold the lane hostage indefinitely.
      void onOverflow?.();
    } catch {
      // Output capture must keep draining even if a caller's notification
      // hook throws; terminal classification remains fail-closed below.
    }
  };
  function capture(stream) {
    const retained = [];
    let probeBytes = 0;
    let sourceBytes = 0;
    let truncated = false;
    let invalidUtf8 = false;
    const validator = new TextDecoder('utf8', {
      fatal: true,
      ignoreBOM: true,
    });
    const onData = (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      try {
        validator.decode(buffer, { stream: true });
      } catch {
        invalidUtf8 = true;
      }
      sourceBytes += buffer.length;
      if (!truncated && sourceBytes > maxBytes) {
        truncated = true;
        // A single notification covers the whole capture: whichever stream
        // crosses its cap first alerts the owner once.
        notifyOverflow();
      }
      // Keep draining/counting every source byte after the cap, but retain
      // only the exact bounded prefix so redaction always sees real bytes.
      // Keep at most three look-ahead bytes beyond the persistence cap. UTF-8
      // code points are at most four bytes, so this is enough to distinguish a
      // valid code point crossing the cap from malformed source bytes.
      const probeLimit = maxBytes + 3;
      if (probeBytes < probeLimit) {
        const remaining = probeLimit - probeBytes;
        const slice =
          buffer.length <= remaining
            ? buffer
            : Buffer.from(buffer.subarray(0, remaining));
        retained.push(slice);
        probeBytes += slice.length;
      }
    };
    stream?.on('data', onData);
    return {
      finish() {
        stream?.removeListener('data', onData);
        try {
          validator.decode();
        } catch {
          invalidUtf8 = true;
        }
        const probe = Buffer.concat(retained);
        let text = '';
        if (probe.length > 0 && !invalidUtf8) {
          const minimum = Math.min(maxBytes, probe.length);
          let decoded = null;
          for (let length = probe.length; length >= minimum; length -= 1) {
            try {
              decoded = new TextDecoder('utf8', {
                fatal: true,
                ignoreBOM: true,
              }).decode(probe.subarray(0, length));
              break;
            } catch {
              // Try the preceding byte boundary. At most three look-ahead
              // bytes are discarded before a valid cap-crossing code point.
            }
          }
          if (decoded != null) {
            let bytes = 0;
            for (const point of decoded) {
              const pointBytes = Buffer.byteLength(point);
              if (bytes + pointBytes > maxBytes) break;
              text += point;
              bytes += pointBytes;
            }
          } else invalidUtf8 = true;
        }
        return {
          text,
          sourceBytes,
          retainedBytes: Buffer.byteLength(text),
          truncated: sourceBytes > maxBytes,
          invalidUtf8,
        };
      },
    };
  }
  const stdout = capture(execution.child.stdout);
  const stderr = capture(execution.child.stderr);
  return {
    finish() {
      const streams = { stdout: stdout.finish(), stderr: stderr.finish() };
      return {
        ...streams,
        invalidUtf8: streams.stdout.invalidUtf8 || streams.stderr.invalidUtf8,
        truncated: streams.stdout.truncated || streams.stderr.truncated,
      };
    },
  };
}

export function registerProcessSignal(signal, handler) {
  process.on(signal, handler);
  return () => process.off(signal, handler);
}

export async function waitForSuiteSettlement(execution, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (execution.isAlive()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    // `completion` may already be resolved while descendants are still being
    // reaped. Racing it here becomes a CPU-burning spin exactly when the host
    // is under the most process pressure.
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(25, remaining)),
    );
  }
  return true;
}

async function bounded(action, timeoutMs, message) {
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(action),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Soft terminate, wait, force terminate, and report remaining owned children. */
export async function terminateSuiteExecution(execution, options) {
  const processLabel = options.processLabel ?? 'owned process';
  const outcome = { settled: true, escalated: false, errors: [] };
  if (!execution?.isAlive()) return outcome;
  try {
    await bounded(
      execution.terminate,
      options.terminationGraceMs,
      'SIGTERM dispatch did not settle',
    );
  } catch (error) {
    outcome.errors.push({ signal: 'SIGTERM', ...errorDetails(error) });
  }
  if (
    await options.waitForSuiteSettlement(execution, options.terminationGraceMs)
  )
    return outcome;
  outcome.escalated = true;
  try {
    await bounded(
      execution.forceTerminate,
      options.terminationForceMs,
      'SIGKILL dispatch did not settle',
    );
  } catch (error) {
    outcome.errors.push({ signal: 'SIGKILL', ...errorDetails(error) });
  }
  if (
    await options.waitForSuiteSettlement(execution, options.terminationForceMs)
  )
    return outcome;
  outcome.settled = false;
  outcome.errors.push({
    signal: 'SIGKILL',
    name: 'Error',
    message: `${processLabel} process tree remained alive after SIGKILL deadline`,
  });
  return outcome;
}
