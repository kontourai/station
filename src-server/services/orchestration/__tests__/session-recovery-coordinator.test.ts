import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TurnStartedEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { GateTestAdapter } from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { ProviderAdapterShape } from '../../../providers/adapter-shape.js';
import {
  connectionRecoveryOutcomes,
  credentialProfileApplication,
  recoveryAdmissionRefused,
} from '../../../telemetry/metrics.js';
import { CredentialProfileRecovery } from '../credential-profile-recovery.js';
import type {
  CredentialReceiptAcknowledgement,
  CredentialSettlementOutcome,
} from '../credential-recovery-module.js';
import {
  type CredentialProfileRecoveryAdapter,
  type CredentialProfileRecoveryAttempt,
  type CredentialProfileStageOutcome,
  createCredentialRecoveryModule,
} from '../credential-recovery-module.js';
import { EventStore } from '../event-store.js';
import type { RecoveryDispatchAdapter } from '../recovery-dispatch-adapter.js';
import { markSessionUntouched } from '../recovery-dispatch-adapter.js';
import {
  RECOVERY_SHUTDOWN_SETTLEMENT_MS,
  SessionRecoveryCoordinator as RuntimeSessionRecoveryCoordinator,
} from '../session-recovery-coordinator.js';
import {
  observeRecoveryFences,
  observeRecoveryScans,
} from './fixtures/recovery-scan-fault.js';

function recoveryLedger(eventStore: EventStore) {
  return eventStore.createRecoveryLedger();
}

function credentialAttempt(
  overrides: Partial<CredentialProfileRecoveryAttempt> = {},
): CredentialProfileRecoveryAttempt {
  return Object.freeze({
    candidateProfileRef: 'opaque',
    capability: 'restart_resume' as const,
    commit: async () => ({ kind: 'adopted' as const }),
    rollback: async () => ({ kind: 'rolled-back' as const }),
    inspect: async () => ({ kind: 'staged' as const }),
    acknowledge: async () => ({ kind: 'applied' as const }),
    ...overrides,
  });
}

type TestCredentialAttempt =
  | CredentialProfileRecoveryAttempt
  | Pick<
      CredentialProfileRecoveryAttempt,
      'candidateProfileRef' | 'capability'
    >;

type TestCredentialRecoveryAdapter = Omit<
  CredentialProfileRecoveryAdapter,
  'stage'
> & {
  stage: (
    input: Parameters<CredentialProfileRecoveryAdapter['stage']>[0],
  ) => Promise<
    TestCredentialAttempt | CredentialProfileStageOutcome | undefined
  >;
  commit?: () => Promise<CredentialSettlementOutcome>;
  rollback?: () => Promise<CredentialSettlementOutcome>;
  acknowledge?: () => Promise<CredentialReceiptAcknowledgement>;
};

vi.mock('../../../telemetry/metrics.js', () => ({
  connectionRecoveryOutcomes: { add: vi.fn() },
  recoveryAdmissionRefused: { add: vi.fn() },
  credentialProfileApplication: { add: vi.fn() },
  orchestrationEventsPersisted: { add: vi.fn() },
  orchestrationEventPersistDuration: { record: vi.fn() },
}));

/** Existing coordinator behavior tests inject the real Module at its Interface. */
type CoordinatorOptions = Omit<
  ConstructorParameters<typeof RuntimeSessionRecoveryCoordinator>[0],
  'recoveryDispatchAdapter'
> & {
  recoveryDispatchAdapter?: RecoveryDispatchAdapter;
  /** Existing archive#2526 scenarios are adapted at the test seam only. */
  sendTurn?: (input: {
    threadId: string;
    input: string;
    attachments?: TurnStartedEvent['attachments'];
    ambientContext?: string;
    modelId?: string;
    modelOptions?: Record<string, string | number | boolean>;
    recoveryCorrelationId: string;
    signal: AbortSignal;
    credentialProfileRef?: string;
  }) => Promise<{ turnId: string }>;
  interruptTurn?: (threadId: string, turnId: string) => Promise<void>;
  credentialRecoveryAdapter?: TestCredentialRecoveryAdapter;
  restartResume?: (input: {
    threadId: string;
    input: string;
    attachments?: TurnStartedEvent['attachments'];
    ambientContext?: string;
    modelId?: string;
    modelOptions?: Record<string, string | number | boolean>;
    recoveryCorrelationId: string;
    signal: AbortSignal;
    credentialProfileRef?: string;
  }) => Promise<{ turnId: string }>;
  restoreSession?: (input: {
    threadId: string;
    signal: AbortSignal;
  }) => Promise<void>;
  quarantineSession?: (threadId: string) => Promise<void>;
};

class SessionRecoveryCoordinator extends RuntimeSessionRecoveryCoordinator {
  constructor(options: CoordinatorOptions) {
    const {
      credentialRecoveryAdapter: adapter,
      sendTurn,
      interruptTurn,
      restartResume,
      restoreSession,
      quarantineSession,
      ...coordinatorOptions
    } = options;
    const recoveryDispatchAdapter: RecoveryDispatchAdapter =
      coordinatorOptions.recoveryDispatchAdapter ?? {
        dispatch: async ({ replay, credentialProfileRef }) => {
          const dispatch = credentialProfileRef ? restartResume : sendTurn;
          if (!dispatch) return { kind: 'rejected' };
          const result = await dispatch({ ...replay, credentialProfileRef });
          return { kind: 'accepted', turnId: result.turnId };
        },
        interrupt: interruptTurn
          ? async ({ threadId, turnId }) => interruptTurn(threadId, turnId)
          : undefined,
      };
    const recoveryLedger =
      coordinatorOptions.recoveryLedger ??
      coordinatorOptions.eventStore.createRecoveryLedger();
    const credentialRecovery = adapter
      ? createCredentialRecoveryModule({
          ledger: recoveryLedger,
          adapter: {
            ...adapter,
            stage: async (input) => {
              const raw = await adapter.stage(input);
              if (!raw) return { kind: 'unavailable' as const };
              if ('kind' in raw) return raw;
              const attempt =
                'commit' in raw
                  ? raw
                  : credentialAttempt({
                      candidateProfileRef: raw.candidateProfileRef,
                      capability: raw.capability,
                      commit:
                        adapter.commit ??
                        (async () => ({ kind: 'adopted' as const })),
                      rollback:
                        adapter.rollback ??
                        (async () => ({ kind: 'rolled-back' as const })),
                      acknowledge:
                        adapter.acknowledge ??
                        (async () => ({ kind: 'applied' as const })),
                    });
              return { kind: 'staged' as const, attempt };
            },
          },
          dispatchAdapter: recoveryDispatchAdapter,
          restoreSession: async (input) => restoreSession?.(input),
          quarantineSession,
          now: coordinatorOptions.now ?? (() => new Date()),
          logger: coordinatorOptions.logger,
        })
      : undefined;
    super({
      ...coordinatorOptions,
      recoveryLedger,
      recoveryDispatchAdapter,
      credentialRecovery,
    });
  }
}

describe('SessionRecoveryCoordinator', () => {
  const makeTempDir = trackTempDirs();
  const dirs: string[] = [];
  afterEach(() =>
    dirs
      .splice(0)
      .forEach((dir) => rmSync(dir, { recursive: true, force: true })),
  );

  test('#2823: a persistent unreadable scan visibly blocks all recovery and backs off to ten minutes', async () => {
    vi.useFakeTimers({ now: new Date('2026-07-29T12:00:00.000Z') });
    const store = new EventStore(
      join(makeTempDir('recovery-admission-outage-'), 'events.sqlite'),
    );
    const scan = observeRecoveryScans(store).mockImplementation((...args) => {
      if (args[1] === 'profile') throw new Error('private storage failure');
    });
    const logger = { warn: vi.fn() };
    const stage = vi.fn(async () => credentialAttempt());
    const restartResume = vi.fn(async () => ({ turnId: 'profile-turn' }));
    const sendTurn = vi.fn(async () => ({ turnId: 'ordinary-turn' }));
    const metric = vi.mocked(recoveryAdmissionRefused.add);
    const metricStart = metric.mock.calls.length;
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () => undefined,
      credentialRecoveryAdapter: { stage },
      restartResume,
      sendTurn,
      logger,
      now: () => new Date(),
    });
    try {
      for (const provider of ['claude', 'codex']) {
        const now = new Date().toISOString();
        store.appendEvent({
          eventId: `${provider}-source`,
          provider,
          threadId: provider,
          turnId: 'source-turn',
          method: 'turn.started',
          createdAt: now,
          prompt: 'input',
        });
        recoveryLedger(store).arm({
          fingerprint: `${provider}-recovery`,
          threadId: provider,
          provider,
          sourceEventId: `${provider}-source`,
          sourceTurnId: 'source-turn',
          failureKind: 'capacity',
          scope: 'account',
          decision: 'retry-now',
          dueAt: now,
          maxAttempts: 1,
          outcome: 'armed',
          createdAt: now,
          updatedAt: now,
        });
      }
      coordinator.reconcile();
      await vi.advanceTimersByTimeAsync(0);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn.mock.calls[0]).toEqual([
        'Automatic recovery is blocked until credential recovery readiness is reconciled',
        { reason: 'scan-unavailable' },
      ]);
      for (const delay of [60_000, 120_000, 240_000, 480_000, 600_000]) {
        for (const provider of ['claude', 'codex'])
          expect(coordinator.latestProjection(provider)).toMatchObject({
            outcome: 'armed',
            attempts: 0,
            admission: {
              state: 'blocked',
              reason: 'scan-unavailable',
              retryAt: new Date(Date.now() + delay).toISOString(),
            },
          });
        const before = scan.mock.calls.length;
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(scan).toHaveBeenCalledTimes(before);
        await vi.advanceTimersByTimeAsync(1);
        expect(scan.mock.calls.length).toBeGreaterThan(before);
      }
      const afterTwentyFiveMinutes = scan.mock.calls.length;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(scan).toHaveBeenCalledTimes(afterTwentyFiveMinutes);
      expect(stage).not.toHaveBeenCalled();
      expect(restartResume).not.toHaveBeenCalled();
      expect(sendTurn).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      const refusals = metric.mock.calls.slice(metricStart);
      expect(refusals.length).toBeGreaterThan(0);
      for (const call of refusals)
        expect(call).toEqual([1, { reason: 'scan-unavailable' }]);
      scan.mockImplementation(() => undefined);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(stage).toHaveBeenCalledTimes(2);
      expect(restartResume).toHaveBeenCalledTimes(2);
      expect(sendTurn).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(2);
      expect(logger.warn.mock.calls[1]).toEqual([
        'Automatic recovery admission restored',
      ]);
      for (const provider of ['claude', 'codex'])
        expect(
          coordinator.latestProjection(provider)?.admission,
        ).toBeUndefined();
    } finally {
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    }
  });

  test('#2823: retries profile recovery after startup storage becomes readable', async () => {
    vi.useFakeTimers({ now: new Date('2026-07-29T12:00:00.000Z') });
    const store = new EventStore(
      join(makeTempDir('recovery-readiness-'), 'events.sqlite'),
    );
    const now = new Date('2026-07-29T12:00:00.000Z');
    const scan = observeRecoveryScans(store);
    scan.mockImplementationOnce(() => {
      throw new Error('SQLITE_BUSY');
    });
    const stage = vi.fn(async () => ({
      candidateProfileRef: 'backup',
      capability: 'restart_resume' as const,
    }));
    const restartResume = vi.fn(async () => ({ turnId: 'profile-turn' }));
    const sendTurn = vi.fn(async () => ({ turnId: 'ordinary-turn' }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: { sameSession: true, application: 'restart_resume' },
          },
        }) as any,
      credentialRecoveryAdapter: { stage },
      restartResume,
      sendTurn,
      now: () => new Date(),
    });
    store.appendEvent({
      eventId: 'started',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    coordinator.observe({
      eventId: 'exhausted',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account', retryAfterMs: 0 },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stage).not.toHaveBeenCalled();
    expect(sendTurn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stage).toHaveBeenCalledOnce();
    expect(restartResume).toHaveBeenCalledOnce();
    expect(sendTurn).not.toHaveBeenCalled();
    await coordinator.dispose();
    store.close();
    vi.useRealTimers();
  });

  test('restarts a staged credential profile and commits only its matching completion without recording the ref', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const sendTurn = vi.fn(async () => ({ turnId: 'ordinary-turn' }));
    const restartResume = vi.fn(async () => ({ turnId: 'profile-turn' }));
    const commit = vi.fn(async () => ({ kind: 'adopted' as const }));
    const rollback = vi.fn(async () => ({ kind: 'rolled-back' as const }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: {
              sameSession: true,
              application: 'restart_resume',
            },
          },
        }) as any,
      sendTurn,
      restartResume,
      credentialRecoveryAdapter: {
        stage: async () => ({
          candidateProfileRef: 'canary-profile-ref',
          capability: 'restart_resume',
        }),
        commit,
        rollback,
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'account-exhausted',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account', retryAfterMs: 0 },
    });
    await vi.runAllTimersAsync();
    expect(sendTurn).not.toHaveBeenCalled();
    expect(restartResume).toHaveBeenCalledWith(
      expect.objectContaining({ credentialProfileRef: 'canary-profile-ref' }),
    );
    coordinator.observe({
      eventId: 'completed',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'profile-turn',
      createdAt: now.toISOString(),
      method: 'turn.completed',
      finishReason: 'stop',
    });
    await Promise.resolve();
    expect(commit).toHaveBeenCalledOnce();
    expect(rollback).not.toHaveBeenCalled();
    expect(
      JSON.stringify(vi.mocked(credentialProfileApplication.add).mock.calls),
    ).not.toContain('canary-profile-ref');
    store.close();
    vi.useRealTimers();
  });

  test.each([
    ['interactive', 'interactive', undefined],
    ['interactive', 'interactive', 'queued_background'],
    ['automation', 'automation', undefined],
    [undefined, 'unknown', undefined],
  ] as const)(
    '#4568: a profile restart of a source turn recorded as %s carries origin %s',
    async (recorded, carried, resourceAdmissionIntent) => {
      vi.useFakeTimers();
      const store = new EventStore(
        join(makeTempDir('recovery-coordinator-'), 'orchestration.sqlite'),
      );
      const now = new Date('2026-07-29T12:00:00.000Z');
      const restartResume = vi.fn(async () => ({ turnId: 'profile-turn' }));
      const profileAdapter: ProviderAdapterShape = new GateTestAdapter();
      profileAdapter.metadata.recovery = {
        sameSession: true,
        application: 'restart_resume',
      };
      const coordinator = new SessionRecoveryCoordinator({
        eventStore: store,
        adapterForProvider: () => profileAdapter,
        sendTurn: vi.fn(async () => ({ turnId: 'ordinary-turn' })),
        restartResume,
        credentialRecoveryAdapter: {
          stage: async () => ({
            candidateProfileRef: 'origin-profile-ref',
            capability: 'restart_resume',
          }),
        },
        now: () => now,
      });
      store.appendEvent({
        eventId: 'started',
        provider: 'claude',
        threadId: 'thread',
        turnId: 'turn',
        createdAt: now.toISOString(),
        method: 'turn.started',
        prompt: 'authoritative input',
        clientTurnId: 'source-submission',
        ...(recorded ? { dispatchOrigin: recorded } : {}),
        ...(resourceAdmissionIntent ? { resourceAdmissionIntent } : {}),
      });
      coordinator.observe({
        eventId: 'account-exhausted',
        provider: 'claude',
        threadId: 'thread',
        turnId: 'turn',
        createdAt: now.toISOString(),
        method: 'runtime.error',
        severity: 'error',
        message: 'account capacity exhausted',
        details: { scope: 'account', retryAfterMs: 0 },
      });
      await vi.runAllTimersAsync();
      expect(restartResume).toHaveBeenCalledWith(
        expect.objectContaining({
          credentialProfileRef: 'origin-profile-ref',
          dispatchOrigin: carried,
          resourceAdmissionIntent,
          sourceTurnId: 'turn',
          sourceClientTurnId: 'source-submission',
        }),
      );
      store.close();
      vi.useRealTimers();
    },
  );

  test('routes a Claude observed terminal event to exact profile compensation', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-observed-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const rollback = vi.fn(async () => {
      throw new Error('retain exact compensation');
    });
    const restoreSession = vi.fn(async () => undefined);
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: { sameSession: true, application: 'restart_resume' },
          },
        }) as any,
      recoveryDispatchAdapter: {
        dispatch: async () => ({
          kind: 'observed',
          turnId: 'claude-local-turn',
        }),
      },
      credentialRecoveryAdapter: {
        stage: async () => ({
          candidateProfileRef: 'opaque',
          capability: 'restart_resume',
        }),
        commit: vi.fn(async () => ({ kind: 'adopted' as const })),
        rollback,
      },
      restoreSession,
      now: () => now,
    });
    store.appendEvent({
      eventId: 'observed-source',
      provider: 'claude',
      threadId: 'thread-observed',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'observed-error',
      provider: 'claude',
      threadId: 'thread-observed',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account', retryAfterMs: 0 },
    });
    await vi.runAllTimersAsync();
    expect(
      recoveryLedger(store).latestProjection('thread-observed'),
    ).toMatchObject({
      outcome: 'resumed',
    });

    coordinator.observe({
      eventId: 'observed-completed',
      provider: 'claude',
      threadId: 'thread-observed',
      turnId: 'claude-local-turn',
      createdAt: now.toISOString(),
      method: 'turn.completed',
      finishReason: 'stop',
    });
    await vi.runAllTimersAsync();
    expect(restoreSession).toHaveBeenCalledOnce();
    expect(rollback).toHaveBeenCalledOnce();
    expect(
      recoveryLedger(store).latestProjection('thread-observed'),
    ).toMatchObject({
      outcome: 'compensation-required',
    });
    store.close();
    vi.useRealTimers();
  });

  test('completes an accepted ordinary retry when credential recovery is configured', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-ordinary-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const commit = vi.fn(async () => ({ kind: 'adopted' as const }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: vi.fn(async () => ({ turnId: 'ordinary-retry-turn' })),
      credentialRecoveryAdapter: {
        stage: async () => undefined,
        commit,
        rollback: vi.fn(async () => ({ kind: 'rolled-back' as const })),
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'ordinary-source',
      provider: 'codex',
      threadId: 'ordinary-thread',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'resume',
    });
    coordinator.observe({
      eventId: 'ordinary-error',
      provider: 'codex',
      threadId: 'ordinary-thread',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account', retryAfterMs: 0 },
    });
    await vi.runAllTimersAsync();
    coordinator.observe({
      eventId: 'ordinary-completed',
      provider: 'codex',
      threadId: 'ordinary-thread',
      turnId: 'ordinary-retry-turn',
      createdAt: now.toISOString(),
      method: 'turn.completed',
      finishReason: 'stop',
    });
    await vi.runAllTimersAsync();
    expect(
      recoveryLedger(store).latestProjection('ordinary-thread'),
    ).toMatchObject({ outcome: 'succeeded' });
    expect(commit).not.toHaveBeenCalled();
    store.close();
    vi.useRealTimers();
  });

  test('RECOVERY TELEMETRY DEFECT: emits the existing transient and terminal classifier decisions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const outcomes = vi.fn();
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: async () => ({ turnId: 'unused' }),
      onOutcome: outcomes,
      now: () => new Date('2026-08-11T12:00:00.000Z'),
    });
    for (const [turnId, message, details] of [
      ['transient', 'capacity exhausted', { retryAfterMs: 0 }],
      ['terminal', 'authentication failed', {}],
    ] as const) {
      store.appendEvent({
        eventId: `${turnId}-start`,
        provider: 'claude',
        threadId: turnId,
        turnId,
        createdAt: '2026-08-11T12:00:00.000Z',
        method: 'turn.started',
        prompt: 'never exported',
      });
      coordinator.observe({
        eventId: `${turnId}-error`,
        provider: 'claude',
        threadId: turnId,
        turnId,
        createdAt: '2026-08-11T12:00:00.000Z',
        method: 'runtime.error',
        severity: 'error',
        message,
        details,
      });
    }
    expect(
      outcomes,
      'recovery telemetry did not follow the existing classifier',
    ).toHaveBeenCalledWith({
      failureKind: 'capacity',
      decision: 'retry-now',
      outcome: 'armed',
    });
    expect(
      outcomes,
      'terminal recovery telemetry did not follow the existing classifier',
    ).toHaveBeenCalledWith({
      failureKind: 'authentication',
      decision: 'reconnect',
      outcome: 'manual',
    });
    // The armed transient intent holds a real timer; see #2324 below.
    await coordinator.dispose().catch(() => undefined);
    store.close();
  });

  test('shutdown rolls back a staged credential profile before clearing in-memory attempt state', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const rollback = vi.fn(async () => ({ kind: 'rolled-back' as const }));
    const restartResume = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<{ turnId: string }>((resolve) => {
          signal.addEventListener('abort', () =>
            resolve({ turnId: 'late-profile-turn' }),
          );
        }),
    );
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: {
              sameSession: true,
              application: 'restart_resume',
            },
          },
        }) as any,
      sendTurn: vi.fn(),
      restartResume,
      credentialRecoveryAdapter: {
        stage: async () => ({
          candidateProfileRef: 'profile-shutdown',
          capability: 'restart_resume',
        }),
        commit: vi.fn(async () => ({ kind: 'adopted' as const })),
        rollback,
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-shutdown-profile',
      provider: 'claude',
      threadId: 'thread-shutdown-profile',
      turnId: 'turn-shutdown-profile',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'account-exhausted-shutdown-profile',
      provider: 'claude',
      threadId: 'thread-shutdown-profile',
      turnId: 'turn-shutdown-profile',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account', retryAfterMs: 0 },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(restartResume).toHaveBeenCalledOnce();

    await coordinator.dispose();

    expect(rollback).toHaveBeenCalledOnce();
    expect(
      coordinator.latestProjection('thread-shutdown-profile'),
    ).toMatchObject({ outcome: 'canceled' });
    store.close();
    vi.useRealTimers();
  });

  test.each([
    ['without reset timing', {}],
    ['before a future reset', { retryAfterMs: 60_000 }],
  ])(
    'an eligible enrolled profile recovers immediately %s',
    async (_label, timing) => {
      vi.useFakeTimers();
      const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
      dirs.push(dir);
      const store = new EventStore(join(dir, 'orchestration.sqlite'));
      const now = new Date('2026-07-29T12:00:00.000Z');
      const restartResume = vi.fn(async () => ({ turnId: 'profile-turn' }));
      const coordinator = new SessionRecoveryCoordinator({
        eventStore: store,
        adapterForProvider: () =>
          ({
            metadata: {
              recovery: {
                sameSession: true,
                application: 'restart_resume',
              },
            },
          }) as any,
        sendTurn: vi.fn(),
        restartResume,
        credentialRecoveryAdapter: {
          stage: async () => ({
            candidateProfileRef: 'backup',
            capability: 'restart_resume',
          }),
          commit: vi.fn(async () => ({ kind: 'adopted' as const })),
          rollback: vi.fn(),
        },
        now: () => now,
      });
      store.appendEvent({
        eventId: 'started-immediate',
        provider: 'codex',
        threadId: 'thread-immediate',
        turnId: 'turn-immediate',
        createdAt: now.toISOString(),
        method: 'turn.started',
        prompt: 'authoritative input',
      });
      coordinator.observe({
        eventId: 'exhausted-immediate',
        provider: 'codex',
        threadId: 'thread-immediate',
        turnId: 'turn-immediate',
        createdAt: now.toISOString(),
        method: 'runtime.error',
        severity: 'error',
        message: 'account capacity exhausted',
        details: { scope: 'account', ...timing },
      });

      await vi.advanceTimersByTimeAsync(0);

      expect(restartResume).toHaveBeenCalledOnce();
      expect(coordinator.latestProjection('thread-immediate')).toMatchObject({
        outcome: 'resumed',
      });
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    },
  );

  test('#3157: credential failover still recovers a usage-limit stop while automatic resume is off', async () => {
    vi.useFakeTimers();
    const dir = makeTempDir('recovery-coordinator-');
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const restartResume = vi.fn(async () => ({ turnId: 'profile-turn' }));
    const sendTurn = vi.fn();
    const autoResume = vi.fn(() => false);
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: { sameSession: true, application: 'restart_resume' },
          },
        }) as any,
      sendTurn,
      restartResume,
      credentialRecoveryAdapter: {
        stage: async () => ({
          candidateProfileRef: 'backup',
          capability: 'restart_resume',
        }),
        commit: vi.fn(async () => ({ kind: 'adopted' as const })),
        rollback: vi.fn(),
      },
      autoResume,
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-limit-profile',
      provider: 'codex',
      threadId: 'thread-limit-profile',
      turnId: 'turn-limit-profile',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'limit-profile',
      provider: 'codex',
      threadId: 'thread-limit-profile',
      turnId: 'turn-limit-profile',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      code: 'usageLimitExceeded',
      message: "You've hit your usage limit.",
      details: {
        usageLimit: true,
        scope: 'account',
        resetAt: '2026-07-29T14:00:00.000Z',
      },
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(restartResume).toHaveBeenCalledOnce();
    expect(sendTurn).not.toHaveBeenCalled();
    expect(coordinator.latestProjection('thread-limit-profile')).toMatchObject({
      outcome: 'resumed',
    });
    await coordinator.dispose();
    store.close();
    vi.useRealTimers();
  });

  describe('Continue on <label> on a usage-limit stop', () => {
    const THREAD = 'thread-continue-on';
    const STOPPED_AT = new Date('2026-07-29T12:00:00.000Z');
    const RESET_AT = '2026-07-29T14:00:00.000Z';

    function stopOnUsageLimit(
      store: EventStore,
      coordinator: SessionRecoveryCoordinator,
    ) {
      store.upsertSession({
        provider: 'codex',
        threadId: THREAD,
        status: 'ready',
        createdAt: STOPPED_AT.toISOString(),
        updatedAt: STOPPED_AT.toISOString(),
      });
      store.appendEvent({
        eventId: 'started-continue-on',
        provider: 'codex',
        threadId: THREAD,
        turnId: 'turn-continue-on',
        createdAt: STOPPED_AT.toISOString(),
        method: 'turn.started',
        prompt: 'Finish the migration.',
      });
      const error = {
        eventId: 'limit-continue-on',
        provider: 'codex',
        threadId: THREAD,
        turnId: 'turn-continue-on',
        createdAt: STOPPED_AT.toISOString(),
        method: 'runtime.error' as const,
        severity: 'error' as const,
        code: 'usageLimitExceeded',
        message: "You've hit your usage limit.",
        details: { usageLimit: true, scope: 'account', resetAt: RESET_AT },
      };
      store.appendEvent(error);
      coordinator.observe(error);
    }

    function setup(
      stage: TestCredentialRecoveryAdapter['stage'],
      autoResume: () => boolean,
      extra: {
        recoveryDispatchAdapter?: RecoveryDispatchAdapter;
        rollback?: TestCredentialRecoveryAdapter['rollback'];
        restoreSession?: (input: {
          threadId: string;
          signal: AbortSignal;
        }) => Promise<void>;
        quarantineSession?: (threadId: string) => Promise<void>;
        onOutcome?: (input: { outcome: string }) => void;
        /** The ledger refuses to retire a waiting stop (a storage fault). */
        retireWaitingFails?: boolean;
      } = {},
    ) {
      vi.useFakeTimers({ now: STOPPED_AT });
      const store = new EventStore(
        join(makeTempDir('continue-on-'), 'orchestration.sqlite'),
      );
      const restartResume = vi.fn(async (_input: unknown) => ({
        turnId: 'profile-turn',
      }));
      const sendTurn = vi.fn(async () => ({ turnId: 'same-account-turn' }));
      const recoveryLedger = store.createRecoveryLedger();
      if (extra.retireWaitingFails)
        vi.spyOn(recoveryLedger, 'retireWaiting').mockReturnValue({
          kind: 'unavailable',
        } as any);
      const coordinator = new SessionRecoveryCoordinator({
        eventStore: store,
        recoveryLedger,
        adapterForProvider: () =>
          ({
            metadata: {
              recovery: { sameSession: true, application: 'restart_resume' },
            },
          }) as any,
        sendTurn,
        restartResume,
        credentialRecoveryAdapter: {
          stage,
          ...(extra.rollback ? { rollback: extra.rollback } : {}),
        },
        ...(extra.recoveryDispatchAdapter
          ? { recoveryDispatchAdapter: extra.recoveryDispatchAdapter }
          : {}),
        ...(extra.restoreSession
          ? { restoreSession: extra.restoreSession }
          : {}),
        ...(extra.quarantineSession
          ? { quarantineSession: extra.quarantineSession }
          : {}),
        ...(extra.onOutcome ? { onOutcome: extra.onOutcome } : {}),
        autoResume,
        resumeChoices: store.usageLimitResumeChoices(),
        now: () => new Date(Date.now()),
      });
      return { store, coordinator, restartResume, sendTurn };
    }

    const consentedOnly: TestCredentialRecoveryAdapter['stage'] = async (
      input,
    ) =>
      input.consentedProfileRef
        ? {
            candidateProfileRef: input.consentedProfileRef,
            capability: 'restart_resume',
          }
        : undefined;
    const stopIdOf = (coordinator: SessionRecoveryCoordinator) => {
      const stopId = coordinator.usageLimitStopId(THREAD);
      expect(stopId).toBeDefined();
      return stopId as string;
    };

    test('continues a waiting stop on the chosen account now, with automatic recovery off, and the reset sends nothing more', async () => {
      // Like production with `automatic: false`: only a consented stage
      // selects a profile.
      const stage = vi.fn<TestCredentialRecoveryAdapter['stage']>(
        async (input) =>
          input.consentedProfileRef === 'work'
            ? { candidateProfileRef: 'work', capability: 'restart_resume' }
            : undefined,
      );
      const { store, coordinator, restartResume, sendTurn } = setup(
        stage,
        () => true,
      );
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);
      expect(restartResume).not.toHaveBeenCalled();
      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'armed',
        dueAt: RESET_AT,
        usageLimit: true,
      });

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'resumed' });

      expect(stage).toHaveBeenLastCalledWith(
        expect.objectContaining({ consentedProfileRef: 'work' }),
      );
      expect(restartResume).toHaveBeenCalledOnce();
      expect(restartResume.mock.calls[0]?.[0]).toMatchObject({
        threadId: THREAD,
        input: 'Finish the migration.',
        credentialProfileRef: 'work',
      });
      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'resumed',
      });

      await vi.advanceTimersByTimeAsync(
        Date.parse(RESET_AT) - STOPPED_AT.getTime() + 60_000,
      );
      expect(sendTurn).not.toHaveBeenCalled();
      expect(restartResume).toHaveBeenCalledOnce();
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('an account that no longer qualifies leaves the stop waiting, and its reset still resumes it once', async () => {
      const stage = vi.fn<TestCredentialRecoveryAdapter['stage']>(
        async () => undefined,
      );
      const { store, coordinator, restartResume, sendTurn } = setup(
        stage,
        () => true,
      );
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'not-switched' });
      expect(restartResume).not.toHaveBeenCalled();
      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'armed',
        dueAt: RESET_AT,
      });

      await vi.advanceTimersByTimeAsync(
        Date.parse(RESET_AT) - STOPPED_AT.getTime() + 1_000,
      );
      expect(sendTurn).toHaveBeenCalledOnce();
      expect(restartResume).not.toHaveBeenCalled();
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('while credential recovery admission is blocked it switches nothing and the reset timer survives', async () => {
      const stage = vi.fn<TestCredentialRecoveryAdapter['stage']>(
        async (input) =>
          input.consentedProfileRef
            ? { candidateProfileRef: 'work', capability: 'restart_resume' }
            : undefined,
      );
      const { store, coordinator, restartResume, sendTurn } = setup(
        stage,
        () => true,
      );
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);
      const internals = coordinator as unknown as {
        credentialRecovery: { admission: () => string | undefined };
      };
      vi.spyOn(internals.credentialRecovery, 'admission').mockReturnValue(
        'scan-unavailable',
      );
      stage.mockClear();

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'not-switched' });
      expect(stage).not.toHaveBeenCalled();
      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'armed',
        dueAt: RESET_AT,
      });

      // Admission recovers before the reset: the original reset timer fires.
      vi.mocked(internals.credentialRecovery.admission).mockReturnValue(
        undefined,
      );
      await vi.advanceTimersByTimeAsync(
        Date.parse(RESET_AT) - STOPPED_AT.getTime() + 1_000,
      );
      expect(sendTurn).toHaveBeenCalledOnce();
      expect(restartResume).not.toHaveBeenCalled();
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('a click that finds recovery readiness unavailable keeps the reset timer instead of an unattended retry', async () => {
      const stage = vi.fn<TestCredentialRecoveryAdapter['stage']>(
        async (input) =>
          input.consentedProfileRef
            ? { candidateProfileRef: 'work', capability: 'restart_resume' }
            : undefined,
      );
      const { store, coordinator, restartResume, sendTurn } = setup(
        stage,
        () => true,
      );
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);
      const internals = coordinator as unknown as {
        credentialRecovery: { recover: (...args: unknown[]) => unknown };
      };
      // Readiness settles unavailable only after the click passed the check.
      vi.spyOn(internals.credentialRecovery, 'recover').mockResolvedValueOnce({
        kind: 'unavailable',
        reason: 'scan-unavailable',
      });

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'not-switched' });
      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'armed',
        dueAt: RESET_AT,
      });
      await vi.advanceTimersByTimeAsync(
        Date.parse(RESET_AT) - STOPPED_AT.getTime() + 1_000,
      );
      expect(sendTurn).toHaveBeenCalledOnce();
      expect(restartResume).not.toHaveBeenCalled();
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    /**
     * The production execution Adapter (`CredentialProfileRecovery`'s own
     * `createDispatchAdapter`), with only the service seams it calls stubbed:
     * the provider session restart, the turn send and the ordinary send.
     */
    function productionDispatch(options: {
      restart: (input: {
        threadId: string;
        credentialProfileRef?: string;
      }) => Promise<void>;
      providerSendTurn: () => Promise<{ turnId: string }>;
      /** The replay's posture check, run after the restart. */
      replayModelOptions?: () => Promise<void>;
      /** The retained workspace check, run after the restart. */
      assertWorkspace?: () => Promise<void>;
    }) {
      const providerSendTurn = vi.fn(options.providerSendTurn);
      const restartProviderSession = vi.fn(
        async (input: { threadId: string; credentialProfileRef?: string }) => {
          await options.restart(input);
          return {
            adapter: { provider: 'codex', sendTurn: providerSendTurn } as any,
          };
        },
      );
      const dispatchSendTurn = vi.fn(async (_replay: unknown) => ({
        threadId: THREAD,
        turnId: 'same-account-turn',
      }));
      const recovery = new CredentialProfileRecovery({
        dispatchSendTurn,
        providerAcceptsResponse: () => true,
        interruptRecoveredTurn: vi.fn(async () => undefined),
        restartProviderSession,
        reportRedispatchFailed: vi.fn(),
        replayModelOptions: async (_threadId, _provider, modelOptions) => {
          await options.replayModelOptions?.();
          return modelOptions;
        },
        assertAccessStillStands: () => {},
        assertRetainedWorkspaceAuthorized: async () => {
          await options.assertWorkspace?.();
        },
        replayConfinement: () => ({ mode: 'none' }) as any,
        onTurnDispatched: vi.fn(),
        forgetCoalescedThread: vi.fn(),
        markThreadQuarantined: vi.fn(),
        sessionAdapterFor: () => undefined,
        loadedProviderFor: () => undefined,
        providerForThread: () => undefined,
        forgetThreadState: vi.fn(),
        markSessionClosed: vi.fn() as any,
        logger: { warn: vi.fn() },
      });
      return {
        recovery,
        restartProviderSession,
        providerSendTurn,
        dispatchSendTurn,
      };
    }

    test('with the production adapter, a restart that fails before any send rolls the account back, restores the session and leaves the stop waiting', async () => {
      const rollback = vi.fn(async () => ({ kind: 'rolled-back' as const }));
      const production = productionDispatch({
        // The chosen account is signed out: its session cannot start.
        restart: async ({ credentialProfileRef }) => {
          if (credentialProfileRef) throw new Error('not signed in');
        },
        providerSendTurn: async () => ({ turnId: 'never' }),
      });
      const { store, coordinator } = setup(consentedOnly, () => true, {
        rollback,
        recoveryDispatchAdapter: production.recovery.createDispatchAdapter(),
        restoreSession: (input) => production.recovery.restoreSession(input),
      });
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'not-switched' });
      expect(production.providerSendTurn).not.toHaveBeenCalled();
      expect(rollback).toHaveBeenCalledOnce();
      // The failed restart, then the restore on the connection's own account.
      expect(
        production.restartProviderSession.mock.calls.map(
          ([input]) => input.credentialProfileRef,
        ),
      ).toEqual(['work', undefined]);
      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'armed',
        dueAt: RESET_AT,
      });

      await vi.advanceTimersByTimeAsync(
        Date.parse(RESET_AT) - STOPPED_AT.getTime() + 1_000,
      );
      expect(production.dispatchSendTurn).toHaveBeenCalledOnce();
      expect(production.providerSendTurn).not.toHaveBeenCalled();
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    for (const [check, failing] of [
      [
        'posture',
        {
          replayModelOptions: async () => {
            throw new Error('approval posture refused');
          },
        },
      ],
      [
        'workspace',
        {
          assertWorkspace: async () => {
            throw new Error('workspace no longer authorized');
          },
        },
      ],
    ] as const) {
      test(`with the production adapter, a ${check} refusal after the restart but before the send is unsent: the session is restored and the stop waits`, async () => {
        const production = productionDispatch({
          restart: async () => undefined,
          providerSendTurn: async () => ({ turnId: 'never' }),
          ...failing,
        });
        const { store, coordinator } = setup(consentedOnly, () => true, {
          recoveryDispatchAdapter: production.recovery.createDispatchAdapter(),
          restoreSession: (input) => production.recovery.restoreSession(input),
        });
        stopOnUsageLimit(store, coordinator);
        await vi.advanceTimersByTimeAsync(0);

        await expect(
          coordinator.continueUsageLimitOnProfile(
            THREAD,
            'work',
            stopIdOf(coordinator),
          ),
        ).resolves.toEqual({ kind: 'not-switched' });
        expect(production.providerSendTurn).not.toHaveBeenCalled();
        expect(
          production.restartProviderSession.mock.calls.map(
            ([input]) => input.credentialProfileRef,
          ),
        ).toEqual(['work', undefined]);
        expect(coordinator.latestProjection(THREAD)).toMatchObject({
          outcome: 'armed',
          dueAt: RESET_AT,
        });
        await coordinator.dispose();
        store.close();
        vi.useRealTimers();
      });
    }

    test('with the production adapter, a refusal before the restart touched anything leaves the session alone', async () => {
      const production = productionDispatch({
        restart: async ({ credentialProfileRef }) => {
          if (credentialProfileRef)
            throw markSessionUntouched(new Error('portable consent refused'));
        },
        providerSendTurn: async () => ({ turnId: 'never' }),
      });
      const { store, coordinator } = setup(consentedOnly, () => true, {
        recoveryDispatchAdapter: production.recovery.createDispatchAdapter(),
        restoreSession: (input) => production.recovery.restoreSession(input),
      });
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'not-switched' });
      // No restore: the refused restart never stopped the session.
      expect(
        production.restartProviderSession.mock.calls.map(
          ([input]) => input.credentialProfileRef,
        ),
      ).toEqual(['work']);
      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'armed',
      });
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('with the production adapter, a session that cannot be restored is quarantined and the stop is retired, not left waiting', async () => {
      const quarantineSession = vi.fn(async () => undefined);
      const production = productionDispatch({
        // Neither the chosen account nor the restore can start a session.
        restart: async () => {
          throw new Error('engine will not start');
        },
        providerSendTurn: async () => ({ turnId: 'never' }),
      });
      const { store, coordinator } = setup(consentedOnly, () => true, {
        recoveryDispatchAdapter: production.recovery.createDispatchAdapter(),
        restoreSession: (input) => production.recovery.restoreSession(input),
        quarantineSession,
      });
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'retired', reason: 'session-ended' });
      expect(quarantineSession).toHaveBeenCalledWith(THREAD);
      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'canceled',
        outcomeReason: 'session-ended',
      });
      await vi.advanceTimersByTimeAsync(
        Date.parse(RESET_AT) - STOPPED_AT.getTime() + 60_000,
      );
      expect(production.dispatchSendTurn).not.toHaveBeenCalled();
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('with the production adapter, an automatic attempt that fails before the send records its failed outcome', async () => {
      const outcomes: string[] = [];
      // Automatic recovery on: the stage selects without a person's choice.
      const automatic: TestCredentialRecoveryAdapter['stage'] = async () => ({
        candidateProfileRef: 'work',
        capability: 'restart_resume',
      });
      const production = productionDispatch({
        restart: async ({ credentialProfileRef }) => {
          if (credentialProfileRef) throw new Error('not signed in');
        },
        providerSendTurn: async () => ({ turnId: 'never' }),
      });
      const { store, coordinator } = setup(automatic, () => true, {
        recoveryDispatchAdapter: production.recovery.createDispatchAdapter(),
        restoreSession: (input) => production.recovery.restoreSession(input),
        onOutcome: ({ outcome }) => outcomes.push(outcome),
      });
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);

      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'failed',
      });
      // Exactly once each: a duplicate recording would show here.
      expect(outcomes).toEqual(['armed', 'failed']);
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('with the production adapter, an automatic attempt whose session is quarantined retires the stop as session-ended', async () => {
      const outcomes: string[] = [];
      const automatic: TestCredentialRecoveryAdapter['stage'] = async () => ({
        candidateProfileRef: 'work',
        capability: 'restart_resume',
      });
      const production = productionDispatch({
        restart: async () => {
          throw new Error('engine will not start');
        },
        providerSendTurn: async () => ({ turnId: 'never' }),
      });
      const { store, coordinator } = setup(automatic, () => true, {
        recoveryDispatchAdapter: production.recovery.createDispatchAdapter(),
        restoreSession: (input) => production.recovery.restoreSession(input),
        quarantineSession: vi.fn(async () => undefined),
        onOutcome: ({ outcome }) => outcomes.push(outcome),
      });
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);

      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'canceled',
        outcomeReason: 'session-ended',
      });
      expect(outcomes).toEqual(['armed', 'canceled']);
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('with the production adapter, a quarantine whose retirement cannot be written answers not-waiting, never still-waiting', async () => {
      const production = productionDispatch({
        restart: async () => {
          throw new Error('engine will not start');
        },
        providerSendTurn: async () => ({ turnId: 'never' }),
      });
      const { store, coordinator } = setup(consentedOnly, () => true, {
        recoveryDispatchAdapter: production.recovery.createDispatchAdapter(),
        restoreSession: (input) => production.recovery.restoreSession(input),
        quarantineSession: vi.fn(async () => undefined),
        retireWaitingFails: true,
      });
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'not-waiting' });
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('with the production adapter, a send that throws after it was invoked stays indeterminate and never resumes on its own', async () => {
      const production = productionDispatch({
        restart: async () => undefined,
        providerSendTurn: async () => {
          throw new Error('connection reset mid-send');
        },
      });
      const { store, coordinator } = setup(consentedOnly, () => true, {
        recoveryDispatchAdapter: production.recovery.createDispatchAdapter(),
        restoreSession: (input) => production.recovery.restoreSession(input),
      });
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'failed' });
      expect(production.providerSendTurn).toHaveBeenCalledOnce();
      expect(coordinator.latestProjection(THREAD)?.outcome).not.toBe('armed');

      await vi.advanceTimersByTimeAsync(
        Date.parse(RESET_AT) - STOPPED_AT.getTime() + 60_000,
      );
      expect(production.dispatchSendTurn).not.toHaveBeenCalled();
      expect(production.providerSendTurn).toHaveBeenCalledOnce();
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('a click from an older banner names a stop that is no longer the waiting one and switches nothing', async () => {
      const stage = vi.fn(consentedOnly);
      const { store, coordinator, restartResume } = setup(stage, () => true);
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);
      stage.mockClear();

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          `${THREAD}:an-older-turn:rate-limit:account`,
        ),
      ).resolves.toEqual({ kind: 'not-waiting' });
      expect(stage).not.toHaveBeenCalled();
      expect(restartResume).not.toHaveBeenCalled();
      expect(coordinator.latestProjection(THREAD)).toMatchObject({
        outcome: 'armed',
      });
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('two clicks at once, even for two different accounts, restart once', async () => {
      const { store, coordinator, restartResume, sendTurn } = setup(
        consentedOnly,
        () => true,
      );
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);
      const stopId = stopIdOf(coordinator);

      const results = await Promise.all([
        coordinator.continueUsageLimitOnProfile(THREAD, 'work', stopId),
        coordinator.continueUsageLimitOnProfile(THREAD, 'personal', stopId),
      ]);

      expect(restartResume).toHaveBeenCalledOnce();
      expect(
        results.filter((result) => result.kind === 'resumed'),
      ).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(
        Date.parse(RESET_AT) - STOPPED_AT.getTime() + 60_000,
      );
      expect(sendTurn).not.toHaveBeenCalled();
      expect(restartResume).toHaveBeenCalledOnce();
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('a click racing the reset timer dispatches the turn once', async () => {
      const { store, coordinator, restartResume, sendTurn } = setup(
        consentedOnly,
        () => true,
      );
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(
        Date.parse(RESET_AT) - STOPPED_AT.getTime() - 1,
      );
      const stopId = stopIdOf(coordinator);
      // The restart is still in flight when the reset passes, so the timer
      // fires in the middle of the click's dispatch.
      let resetPassedMidDispatch = false;
      restartResume.mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30_000));
        resetPassedMidDispatch = Date.now() > Date.parse(RESET_AT);
        return { turnId: 'profile-turn' };
      });

      const click = coordinator.continueUsageLimitOnProfile(
        THREAD,
        'work',
        stopId,
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await click;

      expect(resetPassedMidDispatch).toBe(true);
      expect(restartResume.mock.calls.length + sendTurn.mock.calls.length).toBe(
        1,
      );
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test("a click after Don't resume is the person's own consent: it continues once and the reset sends nothing", async () => {
      const { store, coordinator, restartResume, sendTurn } = setup(
        consentedOnly,
        () => true,
      );
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);
      await expect(
        coordinator.chooseUsageLimitResume(THREAD, 'hold'),
      ).resolves.toEqual({ kind: 'chosen', choice: 'hold' });

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'resumed' });
      expect(restartResume).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(
        Date.parse(RESET_AT) - STOPPED_AT.getTime() + 60_000,
      );
      expect(sendTurn).not.toHaveBeenCalled();
      expect(restartResume).toHaveBeenCalledOnce();
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });

    test('a newer turn retires the stop instead of switching accounts', async () => {
      const stage = vi.fn<TestCredentialRecoveryAdapter['stage']>(
        async (input) =>
          input.consentedProfileRef
            ? { candidateProfileRef: 'work', capability: 'restart_resume' }
            : undefined,
      );
      const { store, coordinator, restartResume } = setup(stage, () => false);
      stopOnUsageLimit(store, coordinator);
      await vi.advanceTimersByTimeAsync(0);
      stage.mockClear();
      const newer = {
        eventId: 'newer-turn',
        provider: 'codex',
        threadId: THREAD,
        turnId: 'turn-newer',
        createdAt: STOPPED_AT.toISOString(),
        method: 'turn.started' as const,
        prompt: 'Something else.',
      };
      store.appendEvent(newer);

      await expect(
        coordinator.continueUsageLimitOnProfile(
          THREAD,
          'work',
          stopIdOf(coordinator),
        ),
      ).resolves.toEqual({ kind: 'retired', reason: 'superseded' });
      expect(stage).not.toHaveBeenCalled();
      expect(restartResume).not.toHaveBeenCalled();
      await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    });
  });

  test('commit rejection rolls back, restores the committed profile session, and records failure', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const rollback = vi.fn(async () => ({ kind: 'rolled-back' as const }));
    const restoreSession = vi.fn(async () => undefined);
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: {
              sameSession: true,
              application: 'restart_resume',
            },
          },
        }) as any,
      sendTurn: vi.fn(),
      restartResume: vi.fn(async () => ({ turnId: 'candidate-turn' })),
      restoreSession,
      credentialRecoveryAdapter: {
        stage: async () => ({
          candidateProfileRef: 'backup',
          capability: 'restart_resume',
        }),
        commit: vi.fn(async () => {
          throw new Error('stale commit');
        }),
        rollback,
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-commit-failure',
      provider: 'codex',
      threadId: 'thread-commit-failure',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'exhausted-commit-failure',
      provider: 'codex',
      threadId: 'thread-commit-failure',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account' },
    });
    await vi.advanceTimersByTimeAsync(0);
    coordinator.observe({
      eventId: 'completed-commit-failure',
      provider: 'codex',
      threadId: 'thread-commit-failure',
      turnId: 'candidate-turn',
      createdAt: now.toISOString(),
      method: 'turn.completed',
      finishReason: 'stop',
    });
    await vi.runAllTimersAsync();

    expect(rollback).toHaveBeenCalledOnce();
    expect(restoreSession).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 'thread-commit-failure' }),
    );
    expect(coordinator.latestProjection('thread-commit-failure')).toMatchObject(
      { outcome: 'failed' },
    );
    store.close();
    vi.useRealTimers();
  });

  test('rollback rejection retains a non-terminal attempt for later compensation', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const rollback = vi.fn(async () => {
      throw new Error('persistent rollback unavailable');
    });
    const quarantineSession = vi.fn(async () => undefined);
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: {
              sameSession: true,
              application: 'restart_resume',
            },
          },
        }) as any,
      sendTurn: vi.fn(),
      restartResume: vi.fn(async () => ({ turnId: 'candidate-turn' })),
      restoreSession: vi.fn(async () => undefined),
      quarantineSession,
      credentialRecoveryAdapter: {
        stage: async () => ({
          candidateProfileRef: 'backup',
          capability: 'restart_resume',
        }),
        commit: vi.fn(async () => {
          throw new Error('stale commit');
        }),
        rollback,
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-rollback-failure',
      provider: 'codex',
      threadId: 'thread-rollback-failure',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'exhausted-rollback-failure',
      provider: 'codex',
      threadId: 'thread-rollback-failure',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account' },
    });
    await vi.advanceTimersByTimeAsync(0);
    coordinator.observe({
      eventId: 'completed-rollback-failure',
      provider: 'codex',
      threadId: 'thread-rollback-failure',
      turnId: 'candidate-turn',
      createdAt: now.toISOString(),
      method: 'turn.completed',
      finishReason: 'stop',
    });
    await vi.runAllTimersAsync();

    expect(rollback).toHaveBeenCalledOnce();
    expect(quarantineSession).not.toHaveBeenCalled();
    expect(
      coordinator.latestProjection('thread-rollback-failure'),
    ).toMatchObject({ outcome: 'compensation-required' });
    store.close();
    vi.useRealTimers();
  });

  test.each([
    {
      name: 'successful cleanup',
      rejectCleanup: false,
      expectedOutcome: 'failed',
    },
    {
      name: 'rejected cleanup',
      rejectCleanup: true,
      expectedOutcome: 'compensation-required',
    },
  ] as const)(
    'reconciles identity-free compensation ownership after restart: $name',
    async ({ rejectCleanup, expectedOutcome }) => {
      const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
      dirs.push(dir);
      const databasePath = join(dir, 'orchestration.sqlite');
      const now = new Date('2026-07-29T12:00:00.000Z');
      const fingerprint = 'thread-restart:source-turn:capacity:account';
      const beforeRestart = new EventStore(databasePath);
      recoveryLedger(beforeRestart).arm({
        fingerprint,
        threadId: 'thread-restart',
        provider: 'codex',
        sourceEventId: 'source-event',
        sourceTurnId: 'source-turn',
        failureKind: 'capacity',
        scope: 'account',
        decision: 'manual',
        maxAttempts: 1,
        outcome: 'resumed',
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
      expect(
        recoveryLedger(beforeRestart).compensationRequired(
          fingerprint,
          now.toISOString(),
        ),
      ).toEqual({ kind: 'applied' });
      beforeRestart.close();

      const afterRestart = new EventStore(databasePath);
      const rollbackPending = vi.fn(async () => {
        if (rejectCleanup) throw new Error('registry cleanup unavailable');
      });
      const credentialRecovery = createCredentialRecoveryModule({
        adapter: {
          stage: vi.fn(async () => ({ kind: 'unavailable' as const })),
          rollbackPending,
        },
        ledger: afterRestart.createRecoveryLedger(),
        dispatchAdapter: { dispatch: async () => ({ kind: 'rejected' }) },
        restoreSession: vi.fn(),
        now: () => now,
      });
      const coordinator = new SessionRecoveryCoordinator({
        eventStore: afterRestart,
        adapterForProvider: () => undefined,
        sendTurn: vi.fn(),
        credentialRecovery,
        now: () => now,
      });
      await credentialRecovery.reconcile();

      expect(rollbackPending).toHaveBeenCalledWith(['codex']);
      expect(coordinator.latestProjection('thread-restart')).toMatchObject({
        outcome: expectedOutcome,
      });
      afterRestart.close();
    },
  );

  test('a compensation snapshot cannot settle a later cross-provider marker', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const insertCompensation = (
      threadId: string,
      provider: 'codex' | 'claude',
    ) => {
      const fingerprint = `${threadId}:source-turn:capacity:account`;
      recoveryLedger(store).arm({
        fingerprint,
        threadId,
        provider,
        sourceEventId: `${threadId}-source`,
        sourceTurnId: 'source-turn',
        failureKind: 'capacity',
        scope: 'account',
        decision: 'manual',
        maxAttempts: 1,
        outcome: 'resumed',
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
      recoveryLedger(store).compensationRequired(
        fingerprint,
        now.toISOString(),
      );
      return fingerprint;
    };
    const codexFingerprint = insertCompensation(
      'thread-codex-compensation',
      'codex',
    );
    let resolveCodexCleanup: (() => void) | undefined;
    const rollbackPending = vi.fn((providers?: string[]) =>
      providers?.includes('codex')
        ? new Promise<void>((resolve) => {
            resolveCodexCleanup = resolve;
          })
        : Promise.resolve(),
    );
    const credentialRecovery = createCredentialRecoveryModule({
      adapter: {
        stage: vi.fn(async () => ({ kind: 'unavailable' as const })),
        rollbackPending,
      },
      ledger: store.createRecoveryLedger(),
      dispatchAdapter: { dispatch: async () => ({ kind: 'rejected' }) },
      restoreSession: vi.fn(),
      now: () => now,
    });
    new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () => undefined,
      sendTurn: vi.fn(),
      credentialRecovery,
      now: () => now,
    });
    const firstCleanup = credentialRecovery.reconcile();
    expect(rollbackPending).toHaveBeenNthCalledWith(1, ['codex']);

    const claudeFingerprint = insertCompensation(
      'thread-claude-compensation',
      'claude',
    );
    resolveCodexCleanup?.();
    await firstCleanup;
    await Promise.resolve();

    expect(recoveryLedger(store).find(codexFingerprint)).toMatchObject({
      outcome: 'failed',
    });
    expect(rollbackPending).toHaveBeenNthCalledWith(2, undefined);
    expect(rollbackPending).toHaveBeenNthCalledWith(3, ['claude']);
    expect(recoveryLedger(store).find(claudeFingerprint)).toMatchObject({
      outcome: 'failed',
    });
    store.close();
  });

  test('restoration rejection quarantines the candidate session before recording failure', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const quarantineSession = vi.fn(async () => undefined);
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: {
              sameSession: true,
              application: 'restart_resume',
            },
          },
        }) as any,
      sendTurn: vi.fn(),
      restartResume: vi.fn(async () => ({ turnId: 'candidate-turn' })),
      restoreSession: vi.fn(async () => {
        throw new Error('stop failed');
      }),
      quarantineSession,
      credentialRecoveryAdapter: {
        stage: async () => ({
          candidateProfileRef: 'backup',
          capability: 'restart_resume',
        }),
        commit: vi.fn(async () => {
          throw new Error('stale commit');
        }),
        rollback: vi.fn(async () => ({ kind: 'rolled-back' as const })),
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-restore-failure',
      provider: 'codex',
      threadId: 'thread-restore-failure',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'exhausted-restore-failure',
      provider: 'codex',
      threadId: 'thread-restore-failure',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account' },
    });
    await vi.advanceTimersByTimeAsync(0);
    coordinator.observe({
      eventId: 'completed-restore-failure',
      provider: 'codex',
      threadId: 'thread-restore-failure',
      turnId: 'candidate-turn',
      createdAt: now.toISOString(),
      method: 'turn.completed',
      finishReason: 'stop',
    });
    await vi.runAllTimersAsync();

    expect(quarantineSession).toHaveBeenCalledWith('thread-restore-failure');
    expect(
      coordinator.latestProjection('thread-restore-failure'),
    ).toMatchObject({ outcome: 'failed' });
    store.close();
    vi.useRealTimers();
  });

  test('shutdown after restart acknowledgement cancels and rolls back the resumed attempt', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const rollback = vi.fn(async () => ({ kind: 'rolled-back' as const }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: {
              sameSession: true,
              application: 'restart_resume',
            },
          },
        }) as any,
      sendTurn: vi.fn(),
      restartResume: vi.fn(async () => ({ turnId: 'acknowledged-turn' })),
      credentialRecoveryAdapter: {
        stage: async () => ({
          candidateProfileRef: 'backup',
          capability: 'restart_resume',
        }),
        commit: vi.fn(async () => ({ kind: 'adopted' as const })),
        rollback,
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-acknowledged',
      provider: 'codex',
      threadId: 'thread-acknowledged',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'exhausted-acknowledged',
      provider: 'codex',
      threadId: 'thread-acknowledged',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account' },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(coordinator.latestProjection('thread-acknowledged')).toMatchObject({
      outcome: 'resumed',
    });

    await coordinator.dispose();

    expect(rollback).toHaveBeenCalledOnce();
    expect(coordinator.latestProjection('thread-acknowledged')).toMatchObject({
      outcome: 'canceled',
    });
    store.close();
    vi.useRealTimers();
  });

  test('shutdown keeps a canceled claimed attempt durably compensable when rollback fails', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const rollback = vi.fn(async () => {
      throw new Error('rollback unavailable during shutdown');
    });
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: {
              sameSession: true,
              application: 'restart_resume',
            },
          },
        }) as any,
      sendTurn: vi.fn(),
      restartResume: vi.fn(async () => ({ turnId: 'acknowledged-turn' })),
      credentialRecoveryAdapter: {
        stage: async () => ({
          candidateProfileRef: 'backup',
          capability: 'restart_resume',
        }),
        commit: vi.fn(async () => ({ kind: 'adopted' as const })),
        rollback,
        rollbackPending: vi
          .fn(async (): Promise<void> => {
            throw new Error('compensation unavailable during shutdown');
          })
          .mockResolvedValueOnce(undefined),
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-shutdown-fault',
      provider: 'codex',
      threadId: 'thread-shutdown-fault',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'exhausted-shutdown-fault',
      provider: 'codex',
      threadId: 'thread-shutdown-fault',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account' },
    });
    await vi.advanceTimersByTimeAsync(0);

    await coordinator.dispose();

    expect(rollback).toHaveBeenCalledOnce();
    expect(
      recoveryLedger(store).find(
        'thread-shutdown-fault:source-turn:capacity:account',
      ),
    ).toMatchObject({ outcome: 'compensation-required' });
    store.close();
    vi.useRealTimers();
  });

  test('shutdown cancels the prepared manual profile recovery before staging settles', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const rollback = vi.fn(async () => ({ kind: 'rolled-back' as const }));
    let resolveStage:
      | ((attempt: {
          candidateProfileRef: string;
          capability: 'restart_resume';
        }) => void)
      | undefined;
    const stage = vi.fn(
      () =>
        new Promise<{
          candidateProfileRef: string;
          capability: 'restart_resume';
        }>((resolve) => {
          resolveStage = resolve;
        }),
    );
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: {
              sameSession: true,
              application: 'restart_resume',
            },
          },
        }) as any,
      sendTurn: vi.fn(),
      restartResume: vi.fn(),
      credentialRecoveryAdapter: {
        stage,
        commit: vi.fn(async () => ({ kind: 'adopted' as const })),
        rollback,
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-manual-stage-shutdown',
      provider: 'codex',
      threadId: 'thread-manual-stage-shutdown',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'exhausted-manual-stage-shutdown',
      provider: 'codex',
      threadId: 'thread-manual-stage-shutdown',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'account capacity exhausted',
      details: { scope: 'account' },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stage).toHaveBeenCalledOnce();

    const disposing = coordinator.dispose();
    resolveStage?.({
      candidateProfileRef: 'backup',
      capability: 'restart_resume',
    });
    await disposing;

    expect(rollback).toHaveBeenCalledOnce();
    expect(
      coordinator.latestProjection('thread-manual-stage-shutdown'),
    ).toMatchObject({ outcome: 'canceled' });
    store.close();
    vi.useRealTimers();
  });

  test('shutdown during scheduled profile staging cancels and rolls back the claimed intent', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const rollback = vi.fn(async () => ({ kind: 'rolled-back' as const }));
    let resolveStage:
      | ((attempt: {
          candidateProfileRef: string;
          capability: 'restart_resume';
        }) => void)
      | undefined;
    const stage = vi.fn(
      () =>
        new Promise<{
          candidateProfileRef: string;
          capability: 'restart_resume';
        }>((resolve) => {
          resolveStage = resolve;
        }),
    );
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({
          metadata: {
            recovery: {
              sameSession: true,
              application: 'restart_resume',
            },
          },
        }) as any,
      sendTurn: vi.fn(),
      restartResume: vi.fn(),
      credentialRecoveryAdapter: {
        stage,
        commit: vi.fn(async () => ({ kind: 'adopted' as const })),
        rollback,
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-scheduled-stage-shutdown',
      provider: 'codex',
      threadId: 'thread-scheduled-stage-shutdown',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    recoveryLedger(store).arm({
      fingerprint:
        'thread-scheduled-stage-shutdown:source-turn:capacity:account',
      threadId: 'thread-scheduled-stage-shutdown',
      provider: 'codex',
      sourceEventId: 'started-scheduled-stage-shutdown',
      sourceTurnId: 'source-turn',
      failureKind: 'capacity',
      scope: 'account',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.advanceTimersByTimeAsync(0);
    expect(stage).toHaveBeenCalledOnce();

    const disposing = coordinator.dispose();
    // A busy computer: it takes a while, and shutdown waits for it.
    await vi.advanceTimersByTimeAsync(1_000);
    resolveStage?.({
      candidateProfileRef: 'backup',
      capability: 'restart_resume',
    });
    await disposing;

    expect(rollback).toHaveBeenCalledOnce();
    expect(
      coordinator.latestProjection('thread-scheduled-stage-shutdown'),
    ).toMatchObject({ outcome: 'canceled' });
    store.close();
    vi.useRealTimers();
  });

  test.each(['shutdown', 'turn-abort'] as const)(
    'a completion that owns the lifecycle serializes a deferred commit before %s cancellation',
    async (cancellation) => {
      vi.useFakeTimers();
      const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
      dirs.push(dir);
      const store = new EventStore(join(dir, 'orchestration.sqlite'));
      const now = new Date('2026-07-29T12:00:00.000Z');
      let resolveCommit: ((outcome: { kind: 'adopted' }) => void) | undefined;
      const commit = vi.fn(
        () =>
          new Promise<{ kind: 'adopted' }>((resolve) => {
            resolveCommit = resolve;
          }),
      );
      const rollback = vi.fn(async () => ({ kind: 'rolled-back' as const }));
      const coordinator = new SessionRecoveryCoordinator({
        eventStore: store,
        adapterForProvider: () =>
          ({
            metadata: {
              recovery: {
                sameSession: true,
                application: 'restart_resume',
              },
            },
          }) as any,
        sendTurn: vi.fn(),
        restartResume: vi.fn(async () => ({ turnId: 'candidate-turn' })),
        credentialRecoveryAdapter: {
          stage: async () => ({
            candidateProfileRef: 'backup',
            capability: 'restart_resume',
          }),
          commit,
          rollback,
        },
        now: () => now,
      });
      store.appendEvent({
        eventId: `started-deferred-${cancellation}`,
        provider: 'codex',
        threadId: `thread-deferred-${cancellation}`,
        turnId: 'source-turn',
        createdAt: now.toISOString(),
        method: 'turn.started',
        prompt: 'authoritative input',
      });
      coordinator.observe({
        eventId: `exhausted-deferred-${cancellation}`,
        provider: 'codex',
        threadId: `thread-deferred-${cancellation}`,
        turnId: 'source-turn',
        createdAt: now.toISOString(),
        method: 'runtime.error',
        severity: 'error',
        message: 'account capacity exhausted',
        details: { scope: 'account' },
      });
      await vi.advanceTimersByTimeAsync(0);
      coordinator.observe({
        eventId: `completed-deferred-${cancellation}`,
        provider: 'codex',
        threadId: `thread-deferred-${cancellation}`,
        turnId: 'candidate-turn',
        createdAt: now.toISOString(),
        method: 'turn.completed',
        finishReason: 'stop',
      });
      await Promise.resolve();
      expect(commit).toHaveBeenCalledOnce();

      let disposal: Promise<void> | undefined;
      if (cancellation === 'shutdown') {
        disposal = coordinator.dispose();
      } else {
        coordinator.observe({
          eventId: 'aborted-after-completion',
          provider: 'codex',
          threadId: 'thread-deferred-turn-abort',
          turnId: 'candidate-turn',
          createdAt: now.toISOString(),
          method: 'turn.aborted',
          reason: 'late abort',
        });
      }
      resolveCommit?.({ kind: 'adopted' });
      await vi.runAllTimersAsync();
      await disposal;

      expect(
        coordinator.latestProjection(`thread-deferred-${cancellation}`),
      ).toMatchObject({ outcome: 'succeeded' });
      expect(rollback).not.toHaveBeenCalled();
      if (cancellation !== 'shutdown') await coordinator.dispose();
      store.close();
      vi.useRealTimers();
    },
  );

  test('reconciles a persisted wait after reconstruction and records success only on completion', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const sendTurn = vi.fn(async () => ({ turnId: 'recovered-turn' }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'wait-until-reset',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    expect(sendTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'thread',
        input: 'authoritative input',
      }),
    );
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'resumed',
    });
    coordinator.observe({
      eventId: 'completed',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'recovered-turn',
      createdAt: now.toISOString(),
      method: 'turn.completed',
      finishReason: 'stop',
    });
    await vi.runAllTimersAsync();
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'succeeded',
    });
    store.close();
    vi.useRealTimers();
  });

  test('an adapter without declared capability does not dispatch or persist a raw error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const sendTurn = vi.fn(async () => ({ turnId: 'unexpected' }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () => ({ metadata: {} }) as any,
      sendTurn,
    });
    store.appendEvent({
      eventId: 'started',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: '2026-07-29T12:00:00.000Z',
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'error',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: '2026-07-29T12:00:01.000Z',
      method: 'runtime.error',
      severity: 'error',
      message: '429 token secret-value',
    });
    expect(sendTurn).not.toHaveBeenCalled();
    expect(coordinator.latestProjection('thread')).toMatchObject({
      decision: 'unsupported',
      outcome: 'unsupported',
    });
    expect(
      recoveryLedger(store).find('thread:turn:rate-limit:unknown'),
    ).not.toHaveProperty('message');
    expect(
      JSON.stringify(vi.mocked(connectionRecoveryOutcomes.add).mock.calls),
    ).not.toContain('secret-value');
    store.close();
  });

  test('projects an unknown-reset manual decision without dispatching', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const sendTurn = vi.fn(async () => ({ turnId: 'unexpected' }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
    });
    store.appendEvent({
      eventId: 'started-manual',
      provider: 'claude',
      threadId: 'manual-thread',
      turnId: 'manual-turn',
      createdAt: '2026-07-29T12:00:00.000Z',
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'error-manual',
      provider: 'claude',
      threadId: 'manual-thread',
      turnId: 'manual-turn',
      createdAt: '2026-07-29T12:00:01.000Z',
      method: 'runtime.error',
      severity: 'error',
      message: 'provider capacity unavailable',
    });
    expect(sendTurn).not.toHaveBeenCalled();
    expect(coordinator.latestProjection('manual-thread')).toMatchObject({
      decision: 'manual',
      outcome: 'manual',
    });
    store.close();
  });

  test('fails closed when an untrusted runtime-error detail cannot be read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const sendTurn = vi.fn();
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
    });
    store.appendEvent({
      eventId: 'started-unreadable',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: '2026-07-29T12:00:00.000Z',
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    expect(() =>
      coordinator.observe({
        eventId: 'error-unreadable',
        provider: 'claude',
        threadId: 'thread',
        turnId: 'turn',
        createdAt: '2026-07-29T12:00:01.000Z',
        method: 'runtime.error',
        severity: 'error',
        message: 'provider capacity unavailable',
        details: new Proxy(
          {},
          {
            get: () => {
              throw new Error('untrusted detail');
            },
          },
        ),
      }),
    ).not.toThrow();
    expect(recoveryLedger(store).pending()).toEqual([]);
    expect(sendTurn).not.toHaveBeenCalled();
    store.close();
  });

  test('a recovered turn failure closes its intent instead of recursively rearming', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const sendTurn = vi.fn(async () => ({ turnId: 'recovered-turn' }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    coordinator.observe({
      eventId: 'recovered-error',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'recovered-turn',
      createdAt: now.toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: '429 still rate limited',
    });
    expect(sendTurn).toHaveBeenCalledTimes(1);
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'failed',
      attempts: 1,
    });
    expect(recoveryLedger(store).pending()).toEqual([]);
    store.close();
    vi.useRealTimers();
  });

  test('#2324: a failed turn the engine opened on its own is never armed for replay — a user turn with the same failure is', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const outcomes = vi.fn();
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: async () => ({ turnId: 'unused' }),
      onOutcome: outcomes,
      now: () => new Date('2026-08-11T12:00:00.000Z'),
    });
    const at = '2026-08-11T12:00:00.000Z';
    const failure = (threadId: string, turnId: string) =>
      coordinator.observe({
        eventId: `error-${threadId}`,
        provider: 'claude',
        threadId,
        turnId,
        createdAt: at,
        method: 'runtime.error',
        severity: 'error',
        message: 'capacity exhausted',
        details: { retryAfterMs: 0 },
      });
    // The provider turn, then a steer on it: the steer adds a start of its
    // own with the steer's text and no trigger.
    store.appendEvent({
      eventId: 'provider-started',
      provider: 'claude',
      threadId: 'provider-thread',
      turnId: 'provider:turn',
      createdAt: at,
      method: 'turn.started',
      metadata: { trigger: 'provider' },
    });
    store.appendEvent({
      eventId: 'provider-steered',
      provider: 'claude',
      threadId: 'provider-thread',
      turnId: 'provider:turn',
      createdAt: at,
      method: 'turn.started',
      prompt: 'steer text',
      inputKind: 'steer',
    });
    failure('provider-thread', 'provider:turn');
    expect(outcomes).not.toHaveBeenCalled();
    expect(recoveryLedger(store).pending()).toEqual([]);
    // Control: the identical failure on a user turn is armed, so the
    // refusal above is the provider trigger, not the fixture.
    store.appendEvent({
      eventId: 'user-started',
      provider: 'claude',
      threadId: 'user-thread',
      turnId: 'user-turn',
      createdAt: at,
      method: 'turn.started',
      prompt: 'typed input',
    });
    failure('user-thread', 'user-turn');
    expect(outcomes).toHaveBeenCalledTimes(1);
    expect(outcomes).toHaveBeenCalledWith({
      failureKind: 'capacity',
      decision: 'retry-now',
      outcome: 'armed',
    });
    // The armed control holds a real timer. Dispose before closing the store
    // so it cannot fire into a later test against a closed database, where
    // the fire-time fence (#3563) would keep re-arming it.
    await coordinator.dispose().catch(() => undefined);
    store.close();
  });

  test('replays the canonical turn envelope through sendTurn without recovery-side content', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const sendTurn = vi.fn(async () => ({ turnId: 'recovered-turn' }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-envelope',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'typed input',
      ambientContext: '[Timezone: America/Denver]',
      attachments: [
        {
          kind: 'image',
          name: 'screen.png',
          mimeType: 'image/png',
          dataUrl: 'data:image/png;base64,AA==',
          size: 1,
        },
      ],
      metadata: {
        effectiveModel: 'claude-sonnet',
        effectiveModelOptions: { effort: 'high', fastMode: true },
        permissionMode: 'acceptEdits',
        approvalMode: 'auto',
      },
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-envelope',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    expect(sendTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'thread',
        input: 'typed input',
        ambientContext: '[Timezone: America/Denver]',
        // The real bytes, not merely "an array": persistence stores these as a
        // blob reference (archive#3374), so this is what proves the replay
        // resolves the reference rather than handing the provider a husk.
        attachments: [
          {
            kind: 'image',
            name: 'screen.png',
            mimeType: 'image/png',
            dataUrl: 'data:image/png;base64,AA==',
            size: 1,
            blobRef: expect.stringMatching(/^sha256-[0-9a-f]{64}$/),
          },
        ],
        modelId: 'claude-sonnet',
        modelOptions: {
          effort: 'high',
          fastMode: true,
          approvalMode: 'auto',
        },
      }),
    );
    expect(
      JSON.stringify(
        recoveryLedger(store).find('thread:turn:rate-limit:server'),
      ),
    ).not.toContain('typed input');
    store.close();
    vi.useRealTimers();
  });

  /**
   * #3563: the startup source-terminal repair is a bulk CAS. When it answers
   * `unavailable`, a timer must still never replay a turn whose source
   * already ended, and must still resume one whose source is alive. Each
   * intent is fenced by the same rule when its timer fires; the startup
   * repair is defence in depth, not a gate on every recovery.
   */
  describe('a failed source-terminal repair at boot', () => {
    function armedPair(store: EventStore, now: Date) {
      for (const thread of ['ended', 'open'] as const) {
        store.appendEvent({
          eventId: `started-${thread}`,
          provider: 'claude',
          threadId: `thread-${thread}`,
          turnId: `turn-${thread}`,
          createdAt: now.toISOString(),
          method: 'turn.started',
          prompt: 'replayable input',
        });
        recoveryLedger(store).arm({
          fingerprint: `thread-${thread}:turn-${thread}:rate-limit:server`,
          threadId: `thread-${thread}`,
          provider: 'claude',
          sourceEventId: `started-${thread}`,
          sourceTurnId: `turn-${thread}`,
          failureKind: 'rate-limit',
          scope: 'server',
          decision: 'retry-now',
          dueAt: now.toISOString(),
          maxAttempts: 1,
          outcome: 'armed',
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        });
      }
      // The source turn of `thread-ended` reached a durable terminal while
      // its intent stayed armed (the original cancellation CAS was lost).
      store.appendEvent({
        eventId: 'aborted-ended',
        provider: 'claude',
        threadId: 'thread-ended',
        turnId: 'turn-ended',
        createdAt: now.toISOString(),
        method: 'turn.aborted',
        reason: 'interrupted',
      });
    }

    function coordinatorWithFaults(
      store: EventStore,
      now: Date,
      faults: { repair: number; fence: number },
    ) {
      const real = recoveryLedger(store);
      let repairFaults = faults.repair;
      let fenceFaults = faults.fence;
      const repairs = vi.fn((at: string) => {
        if (repairFaults > 0) {
          repairFaults -= 1;
          return { kind: 'unavailable' as const };
        }
        return real.cancelSourceTerminated(at);
      });
      const fences = vi.fn((fingerprint: string, at: string) => {
        if (fenceFaults > 0) {
          fenceFaults -= 1;
          return { kind: 'unavailable' as const };
        }
        return real.cancelIfSourceTerminated(fingerprint, at);
      });
      const sendTurn = vi.fn(async (input: { threadId: string }) => ({
        turnId: `recovered-${input.threadId}`,
      }));
      const warn = vi.fn();
      const coordinator = new SessionRecoveryCoordinator({
        eventStore: store,
        recoveryLedger: {
          ...real,
          cancelSourceTerminated: repairs,
          cancelIfSourceTerminated: fences,
        },
        adapterForProvider: () =>
          ({ metadata: { recovery: { sameSession: true } } }) as any,
        sendTurn,
        now: () => now,
        logger: { warn },
      });
      return { coordinator, fences, sendTurn, warn };
    }

    test('a repair that never lands still cancels the ended source and resumes the live one', async () => {
      vi.useFakeTimers();
      const dir = makeTempDir('recovery-coordinator-');
      const store = new EventStore(join(dir, 'orchestration.sqlite'));
      const now = new Date('2026-07-29T12:00:00.000Z');
      armedPair(store, now);
      const { coordinator, sendTurn, warn } = coordinatorWithFaults(
        store,
        now,
        { repair: Number.POSITIVE_INFINITY, fence: 0 },
      );
      try {
        coordinator.reconcile();
        await vi.advanceTimersByTimeAsync(0);
        expect(sendTurn.mock.calls.map(([input]) => input.threadId)).toEqual([
          'thread-open',
        ]);
        expect(coordinator.latestProjection('thread-ended')).toMatchObject({
          outcome: 'canceled',
        });
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('source-terminal repair'),
          expect.anything(),
        );
      } finally {
        await coordinator.dispose().catch(() => undefined);
        store.close();
        vi.useRealTimers();
      }
    });

    test('an unavailable fire-time fence defers the dispatch and keeps retrying', async () => {
      vi.useFakeTimers();
      const dir = makeTempDir('recovery-coordinator-');
      const store = new EventStore(join(dir, 'orchestration.sqlite'));
      const now = new Date('2026-07-29T12:00:00.000Z');
      armedPair(store, now);
      const { coordinator, fences, sendTurn, warn } = coordinatorWithFaults(
        store,
        now,
        { repair: 0, fence: 3 },
      );
      try {
        coordinator.reconcile();
        await vi.advanceTimersByTimeAsync(0);
        // The startup repair already canceled `thread-ended`; only the live
        // intent fires, and its fence cannot be read yet.
        expect(sendTurn).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('fire-time'),
          expect.anything(),
        );
        // Three unavailable answers, then the fence reads: never given up.
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(fences.mock.calls.length).toBeGreaterThanOrEqual(4);
        expect(sendTurn.mock.calls.map(([input]) => input.threadId)).toEqual([
          'thread-open',
        ]);
      } finally {
        await coordinator.dispose().catch(() => undefined);
        store.close();
        vi.useRealTimers();
      }
    });

    // Review F4: a ledger read that throws inside a timer must neither
    // escape as an uncaught error nor drop the recovery for good.
    test('a throwing intent read at fire time is retried, not lost', async () => {
      vi.useFakeTimers();
      const dir = makeTempDir('recovery-coordinator-');
      const store = new EventStore(join(dir, 'orchestration.sqlite'));
      const now = new Date('2026-07-29T12:00:00.000Z');
      armedPair(store, now);
      const real = recoveryLedger(store);
      let findFaults = 1;
      const sendTurn = vi.fn(async (input: { threadId: string }) => ({
        turnId: `recovered-${input.threadId}`,
      }));
      const coordinator = new SessionRecoveryCoordinator({
        eventStore: store,
        recoveryLedger: {
          ...real,
          find: (fingerprint: string) => {
            if (fingerprint.startsWith('thread-open:') && findFaults-- > 0)
              throw new Error('SQLITE_BUSY');
            return real.find(fingerprint);
          },
        },
        adapterForProvider: () =>
          ({ metadata: { recovery: { sameSession: true } } }) as any,
        sendTurn,
        now: () => now,
        logger: { warn: vi.fn() },
        // Production always wires the setting, which puts an intent read in
        // the timer callback itself, ahead of the fence (review M1).
        autoResume: async () => true,
      });
      try {
        coordinator.reconcile();
        await vi.advanceTimersByTimeAsync(0);
        expect(sendTurn).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(sendTurn.mock.calls.map(([input]) => input.threadId)).toEqual([
          'thread-open',
        ]);
      } finally {
        await coordinator.dispose().catch(() => undefined);
        store.close();
        vi.useRealTimers();
      }
    });

    // Review L2: the source can end after the fence read it as live and
    // before the claim lands (credential recovery awaits in between). The
    // claim's compare-and-set carries the same rule, so the pair is atomic.
    test('a source that ends between the fence and the claim is not resumed', async () => {
      vi.useFakeTimers();
      const dir = makeTempDir('recovery-coordinator-');
      const store = new EventStore(join(dir, 'orchestration.sqlite'));
      const now = new Date('2026-07-29T12:00:00.000Z');
      armedPair(store, now);
      const real = recoveryLedger(store);
      const sendTurn = vi.fn(async (input: { threadId: string }) => ({
        turnId: `recovered-${input.threadId}`,
      }));
      const coordinator = new SessionRecoveryCoordinator({
        eventStore: store,
        recoveryLedger: {
          ...real,
          cancelIfSourceTerminated: (fingerprint: string, at: string) => {
            const fenced = real.cancelIfSourceTerminated(fingerprint, at);
            if (fingerprint.startsWith('thread-open:')) {
              store.appendEvent({
                eventId: 'aborted-open-after-fence',
                provider: 'claude',
                threadId: 'thread-open',
                turnId: 'turn-open',
                createdAt: now.toISOString(),
                method: 'turn.aborted',
                reason: 'interrupted',
              });
            }
            return fenced;
          },
        },
        adapterForProvider: () =>
          ({ metadata: { recovery: { sameSession: true } } }) as any,
        sendTurn,
        now: () => now,
        logger: { warn: vi.fn() },
      });
      try {
        coordinator.reconcile();
        await vi.advanceTimersByTimeAsync(0);
        expect(sendTurn).not.toHaveBeenCalled();
      } finally {
        await coordinator.dispose().catch(() => undefined);
        store.close();
        vi.useRealTimers();
      }
    });
  });

  test('refuses to replay a turn whose attachment bytes are gone (#3374)', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const sendTurn = vi.fn(async () => ({ turnId: 'recovered-turn' }));
    const warn = vi.fn();
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
      now: () => now,
      logger: { warn },
    });
    store.appendEvent({
      eventId: 'started-reclaimed',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'what is in this screenshot?',
      attachments: [
        {
          kind: 'image',
          name: 'screen.png',
          mimeType: 'image/png',
          dataUrl: 'data:image/png;base64,AA==',
          size: 1,
        },
      ],
    });
    // What retention leaves behind: the event still records the attachment,
    // the bytes it referenced are gone.
    rmSync(join(dir, 'attachments'), { recursive: true, force: true });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-reclaimed',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });

    coordinator.reconcile();
    await vi.runAllTimersAsync();

    // Re-running the turn without the image asks the model a different
    // question than the user did, so the intent fails instead.
    expect(sendTurn).not.toHaveBeenCalled();
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'failed',
    });
    // The ledger row records `failed` with no reason column, so this log line
    // is the only place the user's failed recovery is explained. It must name
    // the attachment, not merely report that something went wrong.
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('attachment bytes are no longer stored'),
      expect.objectContaining({ attachments: ['screen.png'] }),
    );
    store.close();
    vi.useRealTimers();
  });

  test.each([
    {
      provider: 'claude' as const,
      metadata: { permissionMode: 'plan' },
      expected: { permissionMode: 'plan' },
    },
    {
      provider: 'codex' as const,
      metadata: {
        approvalPolicy: 'untrusted',
        sandbox: 'workspace-write',
      },
      expected: { approvalMode: 'ask' },
    },
    {
      provider: 'codex' as const,
      metadata: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
      expected: { approvalMode: 'never' },
    },
    // #2493: a confined session's never. Its confinement is restored from
    // the session's start stamp, never from this pair.
    {
      provider: 'codex' as const,
      metadata: { approvalPolicy: 'never', sandbox: 'workspace-write' },
      expected: { approvalMode: 'never' },
    },
  ])(
    'reconstructs $provider raw approval posture when normalized approvalMode is absent',
    async ({ provider, metadata, expected }) => {
      vi.useFakeTimers();
      const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
      dirs.push(dir);
      const store = new EventStore(join(dir, 'orchestration.sqlite'));
      const now = new Date('2026-07-29T12:00:00.000Z');
      const sendTurn = vi.fn(async () => ({ turnId: 'recovered-turn' }));
      const coordinator = new SessionRecoveryCoordinator({
        eventStore: store,
        adapterForProvider: () =>
          ({ metadata: { recovery: { sameSession: true } } }) as any,
        sendTurn,
        now: () => now,
      });
      store.appendEvent({
        eventId: 'started-approval',
        provider,
        threadId: 'thread',
        turnId: 'turn',
        createdAt: now.toISOString(),
        method: 'turn.started',
        prompt: 'input',
        metadata,
      });
      recoveryLedger(store).arm({
        fingerprint: 'thread:turn:rate-limit:server',
        threadId: 'thread',
        provider,
        sourceEventId: 'started-approval',
        sourceTurnId: 'turn',
        failureKind: 'rate-limit',
        scope: 'server',
        decision: 'retry-now',
        dueAt: now.toISOString(),
        maxAttempts: 1,
        outcome: 'armed',
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
      coordinator.reconcile();
      await vi.runAllTimersAsync();
      expect(sendTurn).toHaveBeenCalledWith(
        expect.objectContaining({ modelOptions: expected }),
      );
      store.close();
      vi.useRealTimers();
    },
  );

  test('projects reconnect as terminal manual work when no reconnect callback exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const sendTurn = vi.fn();
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
    });
    store.appendEvent({
      eventId: 'started-auth',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: '2026-07-29T12:00:00.000Z',
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    coordinator.observe({
      eventId: 'error-auth',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: '2026-07-29T12:00:01.000Z',
      method: 'runtime.error',
      severity: 'error',
      message: 'Authentication token expired',
    });
    expect(coordinator.latestProjection('thread')).toMatchObject({
      decision: 'reconnect',
      outcome: 'manual',
    });
    expect(recoveryLedger(store).pending()).toEqual([]);
    expect(sendTurn).not.toHaveBeenCalled();
    store.close();
  });

  test('source-turn abort cancels the timer before it can dispatch', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const sendTurn = vi.fn(async () => ({ turnId: 'unexpected' }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-abort',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-abort',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'wait-until-reset',
      dueAt: new Date(now.getTime() + 1_000).toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    coordinator.observe({
      eventId: 'aborted-source',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.aborted',
      reason: 'user canceled',
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendTurn).not.toHaveBeenCalled();
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'canceled',
    });
    store.close();
    vi.useRealTimers();
  });

  test('retries an unavailable first cancellation in its serialized lifecycle', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(
      join(tmpdir(), 'recovery-coordinator-cancel-retry-'),
    );
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const realLedger = recoveryLedger(store);
    const realCancel = realLedger.cancel.bind(realLedger);
    const cancel = vi
      .fn()
      .mockReturnValueOnce({ kind: 'unavailable' as const })
      .mockReturnValueOnce({ kind: 'unavailable' as const })
      .mockImplementation(realCancel);
    const ledger = new Proxy(realLedger, {
      get(target, property, receiver) {
        return property === 'cancel'
          ? cancel
          : Reflect.get(target, property, receiver);
      },
    });
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      recoveryLedger: ledger,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: vi.fn(async () => ({ turnId: 'unexpected' })),
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-cancel-retry',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    realLedger.arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-cancel-retry',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'wait-until-reset',
      dueAt: new Date(now.getTime() + 1_000).toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    coordinator.observe({
      eventId: 'aborted-cancel-retry',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.aborted',
      reason: 'user canceled',
    });
    await vi.advanceTimersByTimeAsync(0);
    // Two unavailable writes leave the durable intent pending; the caller
    // must not observe a false cancellation before the serialized retry.
    expect(realLedger.find('thread:turn:rate-limit:server')).toMatchObject({
      outcome: 'armed',
    });
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'armed',
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(cancel).toHaveBeenCalledTimes(3);
    expect(realLedger.find('thread:turn:rate-limit:server')).toMatchObject({
      outcome: 'canceled',
    });
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'canceled',
    });
    store.close();
    vi.useRealTimers();
  });

  test('restarts from a durable source abort when every original cancellation write was unavailable', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(
      join(tmpdir(), 'recovery-coordinator-cancel-restart-'),
    );
    dirs.push(dir);
    const path = join(dir, 'orchestration.sqlite');
    const now = new Date('2026-07-29T12:00:00.000Z');
    const firstStore = new EventStore(path);
    const realLedger = recoveryLedger(firstStore);
    const unavailableLedger = new Proxy(realLedger, {
      get(target, property, receiver) {
        return property === 'cancel'
          ? () => ({ kind: 'unavailable' as const })
          : Reflect.get(target, property, receiver);
      },
    });
    const first = new SessionRecoveryCoordinator({
      eventStore: firstStore,
      recoveryLedger: unavailableLedger,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: vi.fn(async () => ({ turnId: 'must-not-run' })),
      now: () => now,
    });
    firstStore.appendEvent({
      eventId: 'source-started-restart',
      provider: 'claude',
      threadId: 'thread-restart',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    realLedger.arm({
      fingerprint: 'thread-restart:source-turn:rate-limit:server',
      threadId: 'thread-restart',
      provider: 'claude',
      sourceEventId: 'source-started-restart',
      sourceTurnId: 'source-turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'wait-until-reset',
      dueAt: new Date(now.getTime() + 60_000).toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    const sourceAborted = {
      eventId: 'source-aborted-restart',
      provider: 'claude',
      threadId: 'thread-restart',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.aborted',
      reason: 'user canceled',
    } as const;
    firstStore.appendEvent(sourceAborted);
    first.observe(sourceAborted);
    await Promise.resolve();
    firstStore.close();

    const restartedStore = new EventStore(path);
    const dispatch = vi.fn(async () => ({ turnId: 'must-not-run' }));
    const restarted = new SessionRecoveryCoordinator({
      eventStore: restartedStore,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: dispatch,
      now: () => now,
    });
    restarted.reconcile();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(
      recoveryLedger(restartedStore).find(
        'thread-restart:source-turn:rate-limit:server',
      ),
    ).toMatchObject({ outcome: 'canceled' });
    expect(dispatch).not.toHaveBeenCalled();
    restartedStore.close();
    vi.useRealTimers();
  });

  test('persists a shutdown cancellation fence when every cancel CAS is unavailable', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-shutdown-fence-'));
    dirs.push(dir);
    const path = join(dir, 'orchestration.sqlite');
    const store = new EventStore(path);
    const real = recoveryLedger(store);
    const unavailable = new Proxy(real, {
      get(target, property, receiver) {
        return property === 'cancel'
          ? () => ({ kind: 'unavailable' as const })
          : Reflect.get(target, property, receiver);
      },
    });
    const now = new Date('2026-08-13T00:00:00.000Z');
    const fingerprint = 'shutdown:turn:rate-limit:server';
    real.arm({
      fingerprint,
      threadId: 'shutdown',
      provider: 'claude',
      sourceEventId: 'shutdown-source',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'wait-until-reset',
      dueAt: new Date(now.getTime() + 60_000).toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    const first = new SessionRecoveryCoordinator({
      eventStore: store,
      recoveryLedger: unavailable,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: vi.fn(async () => ({ turnId: 'must-not-run' })),
      now: () => now,
    });
    await expect(first.dispose()).rejects.toMatchObject({
      code: 'RECOVERY_SHUTDOWN_UNSETTLED',
      pending: 1,
    });
    store.close();

    const restartedStore = new EventStore(path);
    const dispatch = vi.fn(async () => ({ turnId: 'must-not-run' }));
    const restarted = new SessionRecoveryCoordinator({
      eventStore: restartedStore,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: dispatch,
      now: () => now,
    });
    restarted.reconcile();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recoveryLedger(restartedStore).find(fingerprint)).toMatchObject({
      outcome: 'canceled',
    });
    expect(dispatch).not.toHaveBeenCalled();
    await expect(restarted.dispose()).resolves.toBeUndefined();
    restartedStore.close();
    vi.useRealTimers();
  });

  /** A prior process claimed a due recovery and exited before invoking it. */
  function abandonedDueClaim() {
    const path = join(
      makeTempDir('recovery-due-startup-'),
      'orchestration.sqlite',
    );
    const first = new EventStore(path);
    const ledger = recoveryLedger(first);
    const intent = ledger.arm({
      fingerprint: 'due-thread:turn:capacity:account',
      threadId: 'due-thread',
      provider: 'claude',
      sourceEventId: 'due-event',
      sourceTurnId: 'turn',
      failureKind: 'capacity',
      scope: 'account',
      decision: 'retry-now',
      dueAt: '2026-08-11T12:00:00.000Z',
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: '2026-08-11T12:00:00.000Z',
      updatedAt: '2026-08-11T12:00:00.000Z',
    });
    expect(
      ledger.claim({
        fingerprint: intent.fingerprint,
        kind: 'due',
        now: '2026-08-11T12:00:00.000Z',
      }).kind,
    ).toBe('owner');
    // Closing releases this process's owner registration, as an exit would.
    first.close();
    return { path, fingerprint: intent.fingerprint };
  }

  function restartedCoordinator(store: EventStore) {
    const outcomes = vi.fn();
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: vi.fn(async () => ({ turnId: 'must-not-run' })),
      onOutcome: outcomes,
      now: () => new Date('2026-08-11T12:00:01.000Z'),
    });
    return { coordinator, outcomes };
  }

  test('#2823: startup records indeterminate for an abandoned due claim that its scan fenced', () => {
    const { path, fingerprint } = abandonedDueClaim();
    const store = new EventStore(path);
    const { coordinator, outcomes } = restartedCoordinator(store);

    coordinator.reconcile();

    expect(recoveryLedger(store).find(fingerprint)).toMatchObject({
      outcome: 'indeterminate',
    });
    expect(outcomes).toHaveBeenCalledWith({
      failureKind: 'capacity',
      decision: 'retry-now',
      outcome: 'indeterminate',
    });
    store.close();
  });

  test('#2823: startup records nothing when the due scan is unavailable', () => {
    const { path, fingerprint } = abandonedDueClaim();
    const store = new EventStore(path);
    observeRecoveryScans(store).mockImplementation(() => {
      throw new Error('SQLITE_BUSY: database is locked');
    });
    const { coordinator, outcomes } = restartedCoordinator(store);

    coordinator.reconcile();

    // Nothing was fenced, so there is no outcome to record; the claim stays
    // durable for a later startup.
    expect(outcomes).not.toHaveBeenCalled();
    expect(recoveryLedger(store).find(fingerprint)).toMatchObject({
      outcome: 'resumed',
      dispatchSettlement: 'prepared',
    });
    store.close();
  });

  test('#2823: retries an unavailable due scan in the same process', async () => {
    vi.useFakeTimers();
    const { path, fingerprint } = abandonedDueClaim();
    const store = new EventStore(path);
    const scan = observeRecoveryScans(store);
    scan.mockImplementationOnce(() => {
      throw new Error('SQLITE_BUSY');
    });
    const { coordinator, outcomes } = restartedCoordinator(store);
    coordinator.reconcile();
    expect(outcomes).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recoveryLedger(store).find(fingerprint)).toMatchObject({
      outcome: 'indeterminate',
    });
    expect(outcomes).toHaveBeenCalledWith({
      failureKind: 'capacity',
      decision: 'retry-now',
      outcome: 'indeterminate',
    });
    await coordinator.dispose();
    store.close();
    vi.useRealTimers();
  });

  test('#2823: records due claims fenced before a mid-scan failure and retries the remainder', async () => {
    vi.useFakeTimers();
    const { path, fingerprint } = abandonedDueClaim();
    const previous = new EventStore(path);
    const ledger = recoveryLedger(previous);
    const first = ledger.find(fingerprint);
    if (!first) throw new Error('missing first intent');
    const second = ledger.arm({
      ...first,
      fingerprint: 'second-due-claim',
      threadId: 'second-thread',
      sourceEventId: 'second-event',
      outcome: 'armed',
    });
    expect(
      ledger.claim({
        fingerprint: second.fingerprint,
        kind: 'due',
        now: '2026-08-11T12:00:00.000Z',
      }).kind,
    ).toBe('owner');
    previous.close();
    const store = new EventStore(path);
    let calls = 0;
    observeRecoveryFences(store).mockImplementation(() => {
      if (++calls === 2) throw new Error('SQLITE_BUSY');
    });
    const { coordinator, outcomes } = restartedCoordinator(store);
    coordinator.reconcile();
    expect(outcomes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(outcomes).toHaveBeenCalledTimes(2);
    expect(recoveryLedger(store).find(fingerprint)).toMatchObject({
      outcome: 'indeterminate',
    });
    expect(recoveryLedger(store).find(second.fingerprint)).toMatchObject({
      outcome: 'indeterminate',
    });
    await coordinator.dispose();
    store.close();
    vi.useRealTimers();
  });

  test('refuses a re-entrant runtime error after dispose publishes its stopping gate', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'recovery-stopping-gate-'));
    dirs.push(dir);
    const path = join(dir, 'orchestration.sqlite');
    const store = new EventStore(path);
    const now = new Date('2026-08-13T00:00:00.000Z');
    const real = recoveryLedger(store);
    let coordinator!: SessionRecoveryCoordinator;
    const stoppingLedger = new Proxy(real, {
      get(target, property, receiver) {
        if (property !== 'cancelShutdownRequested')
          return Reflect.get(target, property, receiver);
        return (at: string) => {
          // This runs synchronously from dispose's first shutdown operation,
          // before dispose reaches any await. It models a re-entrant provider
          // runtime.error while a shutdown storage call yields control.
          coordinator.observe({
            eventId: 'error-during-dispose',
            provider: 'claude',
            threadId: 'thread-during-dispose',
            turnId: 'source-turn',
            createdAt: at,
            method: 'runtime.error',
            severity: 'error',
            message: 'account capacity exhausted',
            details: { scope: 'account' },
          });
          return target.cancelShutdownRequested(at);
        };
      },
    });
    store.appendEvent({
      eventId: 'source-during-dispose',
      provider: 'claude',
      threadId: 'thread-during-dispose',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      recoveryLedger: stoppingLedger,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: vi.fn(async () => ({ turnId: 'must-not-run' })),
      now: () => now,
    });

    await expect(coordinator.dispose()).resolves.toBeUndefined();
    expect(real.pending()).toEqual([]);
    store.close();

    const reopened = new EventStore(path);
    expect(recoveryLedger(reopened).pending()).toEqual([]);
    reopened.close();
  });

  test('resumed-turn abort cancels the correlated recovery intent', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: async () => ({ turnId: 'recovered-turn' }),
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-resumed',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-resumed',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    coordinator.observe({
      eventId: 'aborted-resumed',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'recovered-turn',
      createdAt: now.toISOString(),
      method: 'turn.aborted',
      reason: 'user canceled',
    });
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'canceled',
    });
    expect(recoveryLedger(store).pending()).toEqual([]);
    store.close();
    vi.useRealTimers();
  });

  test('source-turn abort cancels an already claimed dispatch', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    let dispatchedSignal: AbortSignal | undefined;
    const sendTurn = vi.fn(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise<{ turnId: string }>((resolve) => {
          dispatchedSignal = signal;
          signal?.addEventListener('abort', () =>
            resolve({ turnId: 'canceled-turn' }),
          );
        }),
    );
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-in-flight-abort',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-in-flight-abort',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.advanceTimersByTimeAsync(0);
    expect(sendTurn).toHaveBeenCalledTimes(1);
    coordinator.observe({
      eventId: 'aborted-source-in-flight',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.aborted',
      reason: 'user canceled',
    });
    await vi.runAllTimersAsync();
    expect(dispatchedSignal?.aborted).toBe(true);
    expect(coordinator.latestProjection('thread')).toMatchObject({
      decision: 'retry-now',
      outcome: 'canceled',
    });
    store.close();
    vi.useRealTimers();
  });

  test('source-turn abort durably cancels a claimed dispatch that ignores AbortSignal', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    let dispatchedSignal: AbortSignal | undefined;
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: ({ signal }) => {
        dispatchedSignal = signal;
        return new Promise<{ turnId: string }>(() => {});
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-uncooperative-abort',
      provider: 'claude',
      threadId: 'thread-uncooperative-abort',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread-uncooperative-abort:source-turn:rate-limit:server',
      threadId: 'thread-uncooperative-abort',
      provider: 'claude',
      sourceEventId: 'started-uncooperative-abort',
      sourceTurnId: 'source-turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.advanceTimersByTimeAsync(0);

    coordinator.observe({
      eventId: 'aborted-uncooperative-source',
      provider: 'claude',
      threadId: 'thread-uncooperative-abort',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.aborted',
      reason: 'user canceled',
    });

    expect(dispatchedSignal?.aborted).toBe(true);
    expect(
      recoveryLedger(store).find(
        'thread-uncooperative-abort:source-turn:rate-limit:server',
      ),
    ).toMatchObject({ outcome: 'canceled' });
    store.close();
    vi.useRealTimers();
  });

  test('source-turn abort interrupts a recovered turn after sendTurn acknowledges it', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const interruptTurn = vi.fn(async () => undefined);
    let dispatchedSignal: AbortSignal | undefined;
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: async ({ signal }) => {
        dispatchedSignal = signal;
        return { turnId: 'recovered-turn' };
      },
      interruptTurn,
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-post-ack-abort',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-post-ack-abort',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    coordinator.observe({
      eventId: 'aborted-source-post-ack',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.aborted',
      reason: 'user canceled',
    });
    await vi.runAllTimersAsync();
    expect(dispatchedSignal?.aborted).toBe(true);
    expect(interruptTurn).toHaveBeenCalledWith('thread', 'recovered-turn');
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'canceled',
    });
    store.close();
    vi.useRealTimers();
  });

  test('does not treat a local fast turn observation as provider acceptance', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const interruptTurn = vi.fn(async () => undefined);
    let coordinator: SessionRecoveryCoordinator;
    coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: async ({ recoveryCorrelationId }) => {
        coordinator.observe({
          eventId: 'manual-started-concurrent',
          provider: 'claude',
          threadId: 'thread',
          turnId: 'manual-turn',
          createdAt: now.toISOString(),
          method: 'turn.started',
          prompt: 'manual input',
        });
        coordinator.observe({
          eventId: 'recovered-started-fast',
          provider: 'claude',
          threadId: 'thread',
          turnId: 'recovered-turn',
          createdAt: now.toISOString(),
          method: 'turn.started',
          prompt: 'input',
          metadata: { recoveryCorrelationId },
        });
        coordinator.observe({
          eventId: 'recovered-completed-fast',
          provider: 'claude',
          threadId: 'thread',
          turnId: 'recovered-turn',
          createdAt: now.toISOString(),
          method: 'turn.completed',
          finishReason: 'stop',
        });
        return { turnId: 'recovered-turn' };
      },
      interruptTurn,
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-fast',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-fast',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'resumed',
    });
    expect(interruptTurn).not.toHaveBeenCalled();
    store.close();
    vi.useRealTimers();
  });

  test('keeps a fast recovered failure terminal without contradictory cancellation telemetry', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const metricStart = vi.mocked(connectionRecoveryOutcomes.add).mock.calls
      .length;
    let coordinator: SessionRecoveryCoordinator;
    coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: async ({ recoveryCorrelationId }) => {
        coordinator.observe({
          eventId: 'recovered-started-fast-failure',
          provider: 'claude',
          threadId: 'thread',
          turnId: 'recovered-turn',
          createdAt: now.toISOString(),
          method: 'turn.started',
          prompt: 'input',
          metadata: { recoveryCorrelationId },
        });
        coordinator.observe({
          eventId: 'recovered-failed-fast',
          provider: 'claude',
          threadId: 'thread',
          turnId: 'recovered-turn',
          createdAt: now.toISOString(),
          method: 'runtime.error',
          severity: 'error',
          message: 'still unavailable',
        });
        return { turnId: 'recovered-turn' };
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-fast-failure',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-fast-failure',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'failed',
    });
    const newOutcomes = vi
      .mocked(connectionRecoveryOutcomes.add)
      .mock.calls.slice(metricStart)
      .map(([, attributes]) => attributes?.outcome);
    expect(newOutcomes).toContain('failed');
    expect(newOutcomes).not.toContain('canceled');
    store.close();
    vi.useRealTimers();
  });

  test('station#3510: a runtime.error persisted before dispatch acceptance still completes the recovery intent', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      recoveryDispatchAdapter: {
        dispatch: async () => {
          // Simulates the provider stream publishing a canonical terminal
          // for the recovered turn BEFORE the dispatch promise itself
          // resolves acceptance — durable (appended to the store), but
          // never observed LIVE by the coordinator. This is the exact race
          // archive#3510 describes: a turn that fails before
          // `recoveryDispatchAdapter.dispatch` returns.
          store.appendEvent({
            eventId: 'recovered-turn-failed',
            provider: 'codex',
            threadId: 'thread',
            turnId: 'recovered-turn',
            createdAt: now.toISOString(),
            method: 'runtime.error',
            severity: 'error',
            message: 'stream disconnected',
          });
          return { kind: 'accepted', turnId: 'recovered-turn' };
        },
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started',
      provider: 'codex',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'codex',
      sourceEventId: 'started',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    // Before the archive#3510 fix, `replayObservedTerminal` searched only
    // `turn.completed`/`turn.aborted` and found nothing here — the intent
    // stayed `resumed` forever. It must now close as `failed`.
    expect(recoveryLedger(store).latestProjection('thread')).toMatchObject({
      outcome: 'failed',
    });
    expect(recoveryLedger(store).pending()).toEqual([]);
    store.close();
    vi.useRealTimers();
  });

  test('station#3510: a deferred-retriable runtime.error found on replay does not close the intent', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      recoveryDispatchAdapter: {
        dispatch: async () => {
          // codex's own willRetry error: `isDeferredRetriableTurnError` —
          // the SAME predicate the stall watchdog uses — must exclude this
          // from the replay search too, or the two would disagree about
          // whether the turn had ended (archive#3510's explicit condition).
          store.appendEvent({
            eventId: 'recovered-turn-retriable',
            provider: 'codex',
            threadId: 'thread',
            turnId: 'recovered-turn',
            createdAt: now.toISOString(),
            method: 'runtime.error',
            severity: 'error',
            message: 'stream disconnected, retrying',
            retriable: true,
          });
          return { kind: 'accepted', turnId: 'recovered-turn' };
        },
      },
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started',
      provider: 'codex',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'authoritative input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'codex',
      sourceEventId: 'started',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    expect(recoveryLedger(store).latestProjection('thread')).toMatchObject({
      outcome: 'resumed',
    });
    store.close();
    vi.useRealTimers();
  });

  test('keeps same-thread exclusion until the recovered turn is terminal', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const sendTurn = vi.fn(async () => ({ turnId: 'recovered-turn' }));
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
      now: () => now,
    });
    for (const suffix of ['one', 'two']) {
      store.appendEvent({
        eventId: `started-${suffix}`,
        provider: 'claude',
        threadId: 'thread',
        turnId: `turn-${suffix}`,
        createdAt: now.toISOString(),
        method: 'turn.started',
        prompt: suffix,
      });
      recoveryLedger(store).arm({
        fingerprint: `thread:turn-${suffix}:rate-limit:server`,
        threadId: 'thread',
        provider: 'claude',
        sourceEventId: `started-${suffix}`,
        sourceTurnId: `turn-${suffix}`,
        failureKind: 'rate-limit',
        scope: 'server',
        decision: 'retry-now',
        dueAt: now.toISOString(),
        maxAttempts: 1,
        outcome: 'armed',
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
    }
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    expect(sendTurn).toHaveBeenCalledTimes(1);
    expect(
      recoveryLedger(store).find('thread:turn-one:rate-limit:server'),
    ).toMatchObject({ outcome: 'resumed' });
    expect(
      recoveryLedger(store).find('thread:turn-two:rate-limit:server'),
    ).toMatchObject({ outcome: 'failed' });
    store.close();
    vi.useRealTimers();
  });

  test('shutdown aborts and awaits a claimed dispatch and blocks future timer dispatch', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    let dispatchedSignal: AbortSignal | undefined;
    const sendTurn = vi.fn(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise<{ turnId: string }>((resolve) => {
          dispatchedSignal = signal;
          signal?.addEventListener('abort', () =>
            resolve({ turnId: 'late-turn' }),
          );
        }),
    );
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn,
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-shutdown',
      provider: 'claude',
      threadId: 'thread',
      turnId: 'turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:turn:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-shutdown',
      sourceTurnId: 'turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.runAllTimersAsync();
    await coordinator.dispose();
    expect(dispatchedSignal?.aborted).toBe(true);
    expect(coordinator.latestProjection('thread')).toMatchObject({
      outcome: 'canceled',
    });
    recoveryLedger(store).arm({
      fingerprint: 'thread:later:rate-limit:server',
      threadId: 'thread',
      provider: 'claude',
      sourceEventId: 'started-shutdown',
      sourceTurnId: 'later',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'wait-until-reset',
      dueAt: new Date(now.getTime() + 1_000).toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendTurn).toHaveBeenCalledTimes(1);
    store.close();
    vi.useRealTimers();
  });

  test('shutdown durably cancels when a claimed dispatch ignores AbortSignal', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'recovery-coordinator-'));
    dirs.push(dir);
    const store = new EventStore(join(dir, 'orchestration.sqlite'));
    const now = new Date('2026-07-29T12:00:00.000Z');
    const coordinator = new SessionRecoveryCoordinator({
      eventStore: store,
      adapterForProvider: () =>
        ({ metadata: { recovery: { sameSession: true } } }) as any,
      sendTurn: () => new Promise<{ turnId: string }>(() => {}),
      now: () => now,
    });
    store.appendEvent({
      eventId: 'started-uncooperative-shutdown',
      provider: 'claude',
      threadId: 'thread-uncooperative-shutdown',
      turnId: 'source-turn',
      createdAt: now.toISOString(),
      method: 'turn.started',
      prompt: 'input',
    });
    recoveryLedger(store).arm({
      fingerprint:
        'thread-uncooperative-shutdown:source-turn:rate-limit:server',
      threadId: 'thread-uncooperative-shutdown',
      provider: 'claude',
      sourceEventId: 'started-uncooperative-shutdown',
      sourceTurnId: 'source-turn',
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'retry-now',
      dueAt: now.toISOString(),
      maxAttempts: 1,
      outcome: 'armed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    coordinator.reconcile();
    await vi.advanceTimersByTimeAsync(0);

    const disposal = coordinator.dispose();
    await vi.advanceTimersByTimeAsync(RECOVERY_SHUTDOWN_SETTLEMENT_MS);
    await disposal;

    expect(
      recoveryLedger(store).find(
        'thread-uncooperative-shutdown:source-turn:rate-limit:server',
      ),
    ).toMatchObject({ outcome: 'canceled' });
    store.close();
    vi.useRealTimers();
  });
});
