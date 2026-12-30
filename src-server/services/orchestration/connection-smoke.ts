import crypto from 'node:crypto';
import type { EngineId } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import type { ProviderAdapterShape } from '../../providers/adapter-shape.js';
import { providerFailureForCode } from '../../providers/provider-failure.js';
import { raceWithSignal, throwIfAborted } from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import type {
  ConnectionSmokeRunInput,
  ConnectionSmokeRunResult,
} from '../connections/connection-service.js';
import {
  answersEngineCheck,
  ENGINE_CHECK_REQUEST,
  type EngineCheckFailure,
} from '../connections/engine-check-words.js';
// Type-only import back into the service module: erased at runtime, so no
// import cycle exists.
import type { OrchestrationService } from './orchestration-service.js';
import { StationItself } from './station-itself.js';

/** What the engine said, for "Details": shortened, without known credentials. */
function shownDetail(value: unknown): string {
  return redactSecrets(String(value))
    .replace(
      /(api[_-]?key|token|secret|password)(["'=:\s]+)\S+/gi,
      '$1$2[redacted]',
    )
    .slice(0, 500);
}

/** A sign-in or a limit is said in Station's words, whichever engine met it. */
function causeOf(failure: {
  kind?: unknown;
  code?: unknown;
  message: string;
}): EngineCheckFailure['cause'] {
  const kind =
    failure.kind ??
    (typeof failure.code === 'string'
      ? providerFailureForCode(failure.code).kind
      : undefined);
  if (kind === 'auth') return 'auth';
  return kind === 'rate_limited' ||
    kind === 'quota_exhausted' ||
    /\b(?:usage|rate|session) limit\b/i.test(failure.message)
    ? 'limit'
    : undefined;
}

interface ConnectionSmokeDeps {
  /**
   * The service's PUBLIC dispatch — carries the initialize() latch (T9)
   * and is the only entry accepting the third `internal` argument the
   * smoke's systemPrompt / credential-profile selection requires.
   */
  dispatch: OrchestrationService['dispatch'];
  /**
   * Poll read of the ephemeral thread's canonical payloads. Absorbs the
   * optional event store at the ctor seam so this module never sees it.
   */
  listEventPayloads: (threadId: string) => CanonicalRuntimeEvent[];
  /** The SERVICE forwarder, never `transcriptReads` — keeps the T9 latch. */
  readSessionMessages: OrchestrationService['readSessionMessages'];
  /**
   * C1 stays on the service. Called, not captured: reads the LIVE
   * `options.adapterStopTimeoutMs` at each invocation.
   */
  adapterStopTimeoutMs: () => number;
  /**
   * C1's two deadline wrappers. `deadlineAt` is REQUIRED here (it is
   * optional on the service) so the shared cleanup grace cannot be
   * dropped by omission inside this module.
   */
  runCleanupWithinDeadline: (
    cleanup: () => Promise<void>,
    label: string,
    deadlineAt: number,
  ) => Promise<void>;
  runOperationWithinDeadline: (
    operation: Promise<void>,
    label: string,
    deadlineAt: number,
  ) => Promise<void>;
  adapterFor: (provider: EngineId) => ProviderAdapterShape | undefined;
  /** C7's ONE raw read, as a named boolean — never a Map handle (T13). */
  hasThreadProvider: (threadId: string) => boolean;
  /** Deliberately NEVER rescinded on the smoke path — see the class docblock. */
  armInternalStop: (threadId: string) => void;
  deleteThread: (threadId: string) => void;
  invalidateSessionOwner: (threadId: string) => void;
}

/**
 * Connection smoke — one explicit, bounded, no-tools chat turn plus the
 * erasure of its ephemeral orchestration session (epic archive#4024,
 * archive#4195; C17 in docs/design/orchestration-decomposition-map.md §II.3).
 * Owns NO state: eleven named deps and nothing else, which is why this
 * cluster was cuttable on the strength of the existing seams alone.
 *
 * DELIBERATE: this path arms internal-stop suppression at two sites and
 * never rescinds it. Only the first site (the started-session cleanup) is
 * live-reachable with an open turn today: a durable `turn.started` can only
 * exist via `publishCanonicalEvent`, which sets `threadProviders` first, so
 * the adapter-owns branch's arm is a defensive change-detector under the
 * current service invariant (its guard fixture pins the call, not a
 * behavior the invariant permits). `InternalStopSuppression.arm` returns the open turn id;
 * both call sites discard it on purpose (archive#3525) — a smoke turn is
 * never a user conversation, so its own diagnostic timeout ending it must
 * not surface as "your agent needs attention." Suppression is consumed
 * downstream by turn-completion-notifications; the un-consumed case is
 * bounded by `arm`'s own leak-prevention timer, not by a rescind here.
 * Contrast the credential-restart path, which binds and rescinds.
 *
 * The `initialize()` latch stays on the service forwarder (T9). Two deps
 * carry latches of their own (`dispatch`, `readSessionMessages`); do not
 * re-point either at a lower-level collaborator.
 *
 * Emits NO metrics (T12) and holds no map handle (T13): C7's ownership
 * reads arrive through `hasThreadProvider`.
 */
export class ConnectionSmoke {
  constructor(private readonly deps: ConnectionSmokeDeps) {}

  /**
   * Run one explicit, bounded, no-tools chat turn and then erase its ephemeral
   * orchestration session. This is never called by inventory/menu reads.
   */
  async runConnectionSmoke(
    input: ConnectionSmokeRunInput,
  ): Promise<ConnectionSmokeRunResult> {
    const startedAt = Date.now();
    const failed = (
      failure: EngineCheckFailure & { detail?: string },
    ): ConnectionSmokeRunResult => ({
      ok: false,
      durationMs: Date.now() - startedAt,
      ...failure,
      ...(input.modelId ? { model: input.modelId } : {}),
    });
    const timedOut = () =>
      failed({ reasonCode: 'timeout', timeoutMs: input.timeoutMs });
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error('The engine check took too long.')),
      input.timeoutMs,
    );
    const threadId = `station-smoke-${input.provider}-${crypto.randomUUID()}`;
    const stationItself = StationItself.forOwner('connection-test');
    let sessionStarted = false;
    let turnStarted = false;
    let startOperationSettled = false;
    const startOperation = this.deps
      .dispatch(
        {
          type: 'startSession',
          input: {
            threadId,
            provider: input.provider,
            ...(input.modelId ? { modelId: input.modelId } : {}),
            cwd: input.cwd,
            modelOptions: {
              systemPrompt: `This is a one-turn connectivity check. ${ENGINE_CHECK_REQUEST}`,
            },
            metadata: {
              ...input.metadata,
              stationSmoke: true,
              connectionId: input.connectionId,
            },
            ...(input.credentialProfileRef
              ? { credentialProfileRef: input.credentialProfileRef }
              : {}),
            signal: controller.signal,
          },
        },
        undefined,
        // archive#978 review r1: this internal connectivity probe is the one
        // legitimate `systemPrompt` sender — see `unsupportedModelOptionKeys`'s
        // docblock (contracts `provider.ts`) for why that key is otherwise
        // rejected unconditionally now, for every provider and every other
        // caller.
        {
          skipModelOptionSupportCheck: true,
          credentialProfileApplication: true,
          // The owner's connection, and nobody's chat: it is erased below.
          stationItself,
        },
      )
      .finally(() => {
        startOperationSettled = true;
      });
    const result = await (async (): Promise<ConnectionSmokeRunResult> => {
      try {
        await raceWithSignal(startOperation, controller.signal);
        sessionStarted = true;
        const turn = await raceWithSignal(
          this.deps.dispatch(
            {
              type: 'sendTurn',
              input: {
                threadId,
                input: ENGINE_CHECK_REQUEST,
                ...(input.modelId ? { modelId: input.modelId } : {}),
                signal: controller.signal,
              },
            },
            undefined,
            { stationItself },
          ),
          controller.signal,
        );
        if (!turn || !('turnId' in turn)) {
          return failed({ reasonCode: 'turn-failed', notTaken: true });
        }
        turnStarted = true;
        const deadline = startedAt + input.timeoutMs;
        while (Date.now() < deadline) {
          throwIfAborted(controller.signal);
          const events = this.deps.listEventPayloads(threadId);
          const runtimeError = events.find(
            (event) => event.method === 'runtime.error',
          );
          if (runtimeError?.method === 'runtime.error') {
            return failed({
              reasonCode: 'turn-failed',
              cause: causeOf(runtimeError),
              detail: shownDetail(runtimeError.message),
            });
          }
          const aborted = events.find(
            (event) =>
              event.method === 'turn.aborted' && event.turnId === turn.turnId,
          );
          if (aborted?.method === 'turn.aborted') {
            return failed({
              reasonCode: 'cancelled',
              ...(aborted.reason
                ? { detail: shownDetail(aborted.reason) }
                : {}),
            });
          }
          const completed = events.find(
            (event) =>
              event.method === 'turn.completed' && event.turnId === turn.turnId,
          );
          if (completed?.method === 'turn.completed') {
            const projectedOutput = this.deps
              .readSessionMessages(threadId, INTERNAL_SESSION_READ_SCOPE)
              .filter((message) => message.role === 'assistant')
              .flatMap((message) => message.parts)
              .filter((part) => part.type === 'text')
              .map((part) => part.text ?? '')
              .join('')
              .trim();
            if (!projectedOutput)
              return failed({ reasonCode: 'empty-response' });
            if (!answersEngineCheck(projectedOutput))
              return failed({
                reasonCode: 'unexpected-response',
                detail: shownDetail(projectedOutput),
              });
            return {
              ok: true,
              durationMs: Date.now() - startedAt,
              ...(input.modelId ? { model: input.modelId } : {}),
            };
          }
          await raceWithSignal(
            new Promise((resolve) => setTimeout(resolve, 100)),
            controller.signal,
          );
        }
        return timedOut();
      } catch (error) {
        if (controller.signal.aborted) return timedOut();
        const message = errorMessage(error);
        return failed({
          reasonCode: turnStarted ? 'turn-failed' : 'start-failed',
          cause: causeOf({
            ...(error as { kind?: unknown; code?: unknown } | null),
            message,
          }),
          detail: shownDetail(message),
        });
      }
    })().finally(() => clearTimeout(timeout));
    // The user-supplied timeout bounds the diagnostic turn. Resource ownership
    // gets one separate shared grace, so observation plus cleanup cannot each
    // consume a fresh adapter-stop deadline.
    const cleanupDeadline = Date.now() + this.deps.adapterStopTimeoutMs();
    let cleanupError: unknown;
    try {
      const adapter = this.deps.adapterFor(input.provider);
      const ownershipReleased = async () => {
        if (this.deps.hasThreadProvider(threadId) || !adapter) return false;
        let adapterOwnsSession = true;
        await this.deps.runOperationWithinDeadline(
          adapter.hasSession(threadId).then((ownsSession) => {
            adapterOwnsSession = ownsSession;
          }),
          `${adapter.provider} smoke ownership check`,
          cleanupDeadline,
        );
        return (
          !adapterOwnsSession &&
          !this.deps.hasThreadProvider(threadId) &&
          Date.now() <= cleanupDeadline
        );
      };
      const cleanupObservableOwnership = async () => {
        if (sessionStarted && (await ownershipReleased())) {
          sessionStarted = false;
          return;
        }
        if (sessionStarted || this.deps.hasThreadProvider(threadId)) {
          // archive#3525: this connectivity probe's turn was never a user
          // conversation — its own diagnostic timeout ending it is internal
          // machinery, not something to alarm a user about.
          this.deps.armInternalStop(threadId);
          await this.deps.runCleanupWithinDeadline(
            async () => {
              try {
                await this.deps.dispatch({ type: 'stopSession', threadId });
              } catch (error) {
                // Adapter resolution can release a stale binding before stop
                // refuses. Confirm absence rather than matching error text.
                if (!(await ownershipReleased())) throw error;
              }
            },
            `${input.provider} smoke session cleanup`,
            cleanupDeadline,
          );
          sessionStarted = false;
          return;
        }
        if (!adapter) return;
        let adapterOwnsSession = false;
        await this.deps.runOperationWithinDeadline(
          adapter.hasSession(threadId).then((ownsSession) => {
            adapterOwnsSession = ownsSession;
          }),
          `${adapter.provider} unbound smoke ownership check`,
          cleanupDeadline,
        );
        if (adapterOwnsSession) {
          this.deps.armInternalStop(threadId);
          await this.deps.runCleanupWithinDeadline(
            () => adapter.stopSession(threadId),
            `${adapter.provider} unbound smoke cleanup`,
            cleanupDeadline,
          );
        }
      };

      // startSession can fail after an adapter session has been tracked (for
      // example while persisting or binding it). Treat tracked ownership as a
      // cleanup obligation even when dispatch never returned successfully.
      await cleanupObservableOwnership();
      if (controller.signal.aborted && !startOperationSettled) {
        await this.deps.runOperationWithinDeadline(
          startOperation.then(
            () => undefined,
            () => undefined,
          ),
          `${input.provider} timed-out smoke startup settlement`,
          cleanupDeadline,
        );
      }
      if (controller.signal.aborted) {
        await cleanupObservableOwnership();
      }
    } catch (error) {
      cleanupError = error;
    }
    const durationMs = Date.now() - startedAt;
    if (cleanupError) {
      return failed({
        reasonCode: 'cleanup-failed',
        ...(result.ok ? {} : { first: result }),
        detail:
          (!result.ok && result.detail) ||
          shownDetail(errorMessage(cleanupError)),
      });
    }
    this.deps.deleteThread(threadId);
    this.deps.invalidateSessionOwner(threadId);
    return { ...result, durationMs };
  }
}
