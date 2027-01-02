import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import {
  channelProposalDigestInput,
  validateChannelSequencingEnvelope,
} from '@kontourai/station-contracts/channel-log';
import type {
  ProjectTaskRoomAppendBody,
  ProjectTaskRoomAppendIntent,
  ProjectTaskRoomAppendOutcome,
  ProjectTaskRoomAuthority,
  ProjectTaskRoomBody,
  ProjectTaskRoomCloseOutcome,
  ProjectTaskRoomGrant,
  ProjectTaskRoomGrantKind,
  ProjectTaskRoomOpenOutcome,
  ProjectTaskRoomOutputFeedback,
  ProjectTaskRoomPrincipal,
  ProjectTaskRoomReadOutcome,
  ProjectTaskRoomRecord,
  ProjectTaskRoomResolvedLink,
  ProjectTaskRoomScope,
} from '@kontourai/station-contracts/project-task-room';
import {
  isProjectTaskRoomMentions,
  isTaskRoomAttachments,
  PROJECT_TASK_ROOM_MAX_PAGE_JSON_ITEMS,
  PROJECT_TASK_ROOM_MAX_PAGE_RECORDS,
  parseProjectTaskRoomPrincipal,
} from '@kontourai/station-contracts/project-task-room';
import {
  projectTaskRoomHistoryDuration,
  projectTaskRoomHistoryOperations,
  projectTaskRoomHistoryPageRecords,
} from '../../telemetry/metrics.js';
import { deniedBeforeTaskCommit } from '../projects/task-transfer-fence.js';
import { measureBoundedJson, plainDataObject } from './bounded-json.js';
import {
  REPLICA_BYTES,
  type ReplicaAction,
  type ReplicaIntent,
  type ReplicaOutcome,
  replicaScopeDigest,
  validReplicaAction,
} from './project-task-room-replica.js';
import {
  captureReplicaFiles,
  type ReadLocalFile,
  readReplicaFile,
} from './project-task-room-replica-files.js';
import type { ProjectTaskRoomSourceSeal } from './project-task-room-source-seal.js';
import type { SqliteDatabase } from './sqlite-database.js';

export const PROJECT_TASK_ROOM_LIMITS = Object.freeze({
  requestBytes: 48 * 1024,
  bodyBytes: 16 * 1024,
  pageRecords: PROJECT_TASK_ROOM_MAX_PAGE_RECORDS,
  pageBytes: 512 * 1024,
  jsonDepth: 8,
  jsonItems: 160,
  stringBytes: 8 * 1024,
  idBytes: 256,
  retentionRecords: 10_000,
  retentionBytes: 64 * 1024 * 1024,
  maxIdentities: 50_000,
  workerResponseMs: 5_000,
});
const ROOM_WRITE_ADMISSION_MS = 1_000;
// Cap failed-worker startup/migration churn at one attempt per second per history.
const WORKER_FAILURE_COOLDOWN_MS = 1_000;
/**
 * The worker is a whole V8 isolate, started on the first request. Once no
 * request has been in flight for this long it is retired through the same
 * close a failed worker gets, and the next request starts a fresh one. Every
 * reply follows its commit, so an idle worker holds nothing durable.
 */
const WORKER_IDLE_RETIRE_MS = 60_000;

/**
 * How long the room worker tries for SQLite's write lock before a request
 * reads as `unavailable` (#1531).
 *
 * An append or an open asks for permission with nothing locked, takes the
 * lock only when it is free, and asks again whenever another writer had it.
 * A seal or transfer locks first and asks right before its commit, for a
 * short bounded time per attempt (`locked-commit-question.ts`). Other
 * connections write to the same database, so a request must be willing to
 * wait for them: a fixed 175 ms once reported rooms `unavailable` whose
 * history was fine.
 *
 * Derived from the admission deadline, because one attempt may ask twice and
 * each question may take that long. Capped so the wait plus the request's own
 * work stays inside the worker response budget -- a worker that answers
 * nothing for `workerResponseMs` is terminated, and a lock wait that consumed
 * that whole budget would turn every contention into a dead worker.
 */
const SQLITE_LOCK_WAIT_SLACK_MS = 250;
export function sqliteLockWaitMs(
  roomWriteAdmissionMs: number,
  workerResponseMs: number = PROJECT_TASK_ROOM_LIMITS.workerResponseMs,
): number {
  const admissionHold = 2 * roomWriteAdmissionMs + SQLITE_LOCK_WAIT_SLACK_MS;
  const ceiling = workerResponseMs - 4 * SQLITE_LOCK_WAIT_SLACK_MS;
  return Math.max(SQLITE_LOCK_WAIT_SLACK_MS, Math.min(admissionHold, ceiling));
}

export interface ProjectTaskRoomWriteAdmissionIdentity {
  readonly scope: ProjectTaskRoomScope;
  readonly channelId: string;
  readonly proposalId: string;
  readonly intentDigest: string;
}

export interface ProjectTaskRoomWriteAdmissionPort {
  begin(
    identity: ProjectTaskRoomWriteAdmissionIdentity,
  ): Promise<
    | { readonly kind: 'admitted' }
    | { readonly kind: 'conflict' | 'denied' | 'unavailable' }
  >;
  /**
   * `nothing-to-settle` is the controller stating that it holds no admission
   * under this identity at all — not that settling failed. A duplicate write
   * whose record predates the port reaches exactly that state, and it is the
   * only result that lets the history tell "there was never anything here"
   * apart from "the controller could not answer".
   *
   * AN ADAPTER MUST PRODUCE IT. `createPlannedHomeAdmissionStore.finish`
   * answers `not-found` for precisely this case, and an adapter that folds
   * `not-found` into `unavailable` — which is what the obvious "anything but
   * stored+finished is unavailable" mapping does — reproduces the defect this
   * result exists to fix: a durably present record that no retry can ever
   * settle. Map the store's `not-found` here, not to `unavailable`.
   */
  finish(
    input: ProjectTaskRoomWriteAdmissionIdentity & {
      readonly receiptDigest: string;
    },
  ): Promise<
    | { readonly kind: 'finished' }
    | { readonly kind: 'nothing-to-settle' }
    | { readonly kind: 'conflict' | 'denied' | 'unavailable' }
  >;
}

interface ProjectTaskRoomCapabilityReceipt {
  receiptId: string;
  capability: ProjectTaskRoomGrantKind;
  scope: ProjectTaskRoomScope;
  principal: ProjectTaskRoomPrincipal;
  policyRevision: string;
}
export type ProjectTaskRoomCapabilityResolution =
  | { kind: 'granted'; receipt: ProjectTaskRoomCapabilityReceipt }
  | { kind: 'not-found' | 'denied' | 'revoked' | 'unavailable' };
export interface ProjectTaskRoomCapabilityAuthority {
  resolve(input: {
    grant: ProjectTaskRoomGrant<ProjectTaskRoomGrantKind>;
    required: ProjectTaskRoomGrantKind;
  }): Promise<ProjectTaskRoomCapabilityResolution>;
}
type ProjectTaskRoomLinkResolution =
  | { kind: 'resolved'; link: ProjectTaskRoomResolvedLink }
  | { kind: 'unresolved' | 'unverified' | 'unavailable' };
export interface ProjectTaskRoomLinkAuthority {
  resolve(input: {
    kind: ProjectTaskRoomResolvedLink['kind'];
    reference: string;
    scope: ProjectTaskRoomScope;
  }): Promise<ProjectTaskRoomLinkResolution>;
}
type ProjectTaskRoomAgentResolution =
  | {
      kind: 'authorized';
      principal: Extract<ProjectTaskRoomPrincipal, { kind: 'agent' }>;
    }
  | { kind: 'denied' | 'revoked' | 'unavailable' };
export interface ProjectTaskRoomAgentGrantAuthority {
  revalidate(
    receipt: ProjectTaskRoomCapabilityReceipt,
  ): Promise<ProjectTaskRoomAgentResolution>;
}

interface StorageAdapter {
  request(
    value: unknown,
    beforeCommit?: (
      phase: StorageCommitPhase,
    ) => Promise<StorageCommitDisposition>,
  ): Promise<unknown>;
  close(): Promise<ProjectTaskRoomCloseOutcome>;
}
type StorageCommitPhase = 'authorize' | 'admit-new-write';
type StorageCommitDisposition = 'admitted' | 'denied' | 'unavailable';
export interface ProjectTaskRoomHistory extends ProjectTaskRoomAuthority {
  append(
    input: Parameters<ProjectTaskRoomAuthority['append']>[0] & {
      /** Runs after permanent duplicate detection, before a fresh record commits. */
      admitNewWrite?: () => Promise<boolean>;
    },
  ): Promise<ProjectTaskRoomAppendOutcome>;
  readSourceSeal(input: {
    grant: ProjectTaskRoomGrant<'history-read'>;
  }): Promise<
    | { kind: 'sealed'; seal: ProjectTaskRoomSourceSeal }
    | { kind: 'unsealed' | 'denied' | 'unavailable' }
  >;

  /** Newest records in order. Continue with nextCursor on a byte-limited page. */
  readLatest(input: {
    grant: ProjectTaskRoomGrant<'history-read'>;
    limit: number;
  }): Promise<ProjectTaskRoomReadOutcome>;

  findByProposal(input: {
    grant: ProjectTaskRoomGrant<'history-read'>;
    proposalId: string;
  }): Promise<ProjectTaskRoomRecord | undefined>;

  readReplicaAttachment?(input: {
    grant: ProjectTaskRoomGrant<'history-read' | 'message-write'>;
    taskCreatedAt: string;
    id: string;
  }): Promise<ReturnType<ReadLocalFile>>;
  transferReplica(
    input: ReplicaIntent & {
      grant: ProjectTaskRoomGrant<'home-transfer'>;
      replica: ReplicaAction;
      taskCreatedAt?: string;
      taskDigest?: string;
      readLocalFile?: ReadLocalFile;
      current: () => boolean;
    },
  ): Promise<ReplicaOutcome>;
  sealSource(input: {
    grant: ProjectTaskRoomGrant<'home-transfer'>;
    operationId: string;
    sourceHomeRef: string;
    targetHomeRef: string;
  }): Promise<
    | { kind: 'sealed'; seal: ProjectTaskRoomSourceSeal }
    | {
        kind:
          | 'denied'
          | 'unavailable'
          | 'conflict'
          | 'publication-pending'
          | 'execution-pending';
      }
  >;

  /** EventStore's synchronous shutdown fence; public callers use close(). */
  dispose(): void;
}

export interface ProjectTaskRoomOutputFeedbackTargets {
  validate(
    scope: ProjectTaskRoomScope,
    target: ProjectTaskRoomOutputFeedback['target'],
  ): Promise<'admitted' | 'denied' | 'unavailable'>;
}
interface ProjectTaskRoomHistoryInput {
  replicaFiles?: Pick<SqliteDatabase, 'prepare'>;
  outputFeedbackTargets?: ProjectTaskRoomOutputFeedbackTargets;
  databasePath: string;
  capabilities: ProjectTaskRoomCapabilityAuthority;
  links?: ProjectTaskRoomLinkAuthority;
  agents?: ProjectTaskRoomAgentGrantAuthority;
  /** Private controller-backed write fence. Absence preserves local-only rooms. */
  roomWriteAdmissions?: ProjectTaskRoomWriteAdmissionPort;
  /** Test-only response-loss seam after a durable append. */
  unavailableAfterCommitOnce?: boolean;
}
interface ProjectTaskRoomHistoryTestInput extends ProjectTaskRoomHistoryInput {
  /** Test-only adapter; production always owns a worker-thread connection. */
  storage?: StorageAdapter;
  faultAfterCommitOnce?: boolean;
  /** Test-only worker entry for startup/crash protocol proofs. */
  workerSourceUrl?: URL;
  limits?: {
    retentionRecords: number;
    retentionBytes: number;
    maxIdentities: number;
  };
  /** Test-only deadline; production stays below the worker response budget. */
  roomWriteAdmissionMs?: number;
  /** Test-only idle span before the worker is retired. */
  idleRetireMs?: number;
}

export function createProjectTaskRoomHistory(
  input: ProjectTaskRoomHistoryInput,
): ProjectTaskRoomHistory {
  return createProjectTaskRoomHistoryInternal(input);
}

/** Deliberate non-production factory for bounded retention/fault proofs. */
export function createProjectTaskRoomHistoryForTest(
  input: ProjectTaskRoomHistoryTestInput,
): ProjectTaskRoomHistory {
  return createProjectTaskRoomHistoryInternal(input);
}

function createProjectTaskRoomHistoryInternal(
  input: ProjectTaskRoomHistoryTestInput,
): ProjectTaskRoomHistory {
  const roomWriteAdmissions = input.roomWriteAdmissions;
  const beginAdmission = roomWriteAdmissions?.begin;
  const finishAdmission = roomWriteAdmissions?.finish;
  if (
    roomWriteAdmissions !== undefined &&
    (roomWriteAdmissions === null ||
      (typeof roomWriteAdmissions !== 'object' &&
        typeof roomWriteAdmissions !== 'function') ||
      typeof beginAdmission !== 'function' ||
      typeof finishAdmission !== 'function')
  )
    throw new Error('Project Task room write admission port is invalid');
  const beginRoomWriteAdmission = beginAdmission?.bind(roomWriteAdmissions);
  const finishRoomWriteAdmission = finishAdmission?.bind(roomWriteAdmissions);
  const storageLimits = input.limits ?? {
    retentionRecords: PROJECT_TASK_ROOM_LIMITS.retentionRecords,
    retentionBytes: PROJECT_TASK_ROOM_LIMITS.retentionBytes,
    maxIdentities: PROJECT_TASK_ROOM_LIMITS.maxIdentities,
  };
  const roomWriteAdmissionMs =
    input.roomWriteAdmissionMs ?? ROOM_WRITE_ADMISSION_MS;
  const storage =
    input.storage ??
    createWorkerStorage(
      input.databasePath,
      input.faultAfterCommitOnce,
      input.unavailableAfterCommitOnce,
      input.workerSourceUrl,
      storageLimits,
      sqliteLockWaitMs(roomWriteAdmissionMs),
      input.idleRetireMs,
    );
  const writeAdmissionRequired = roomWriteAdmissions !== undefined;
  let closed = false;
  let generation = 0;
  let closeSettlement: Promise<ProjectTaskRoomCloseOutcome> | undefined;
  const active = (operationGeneration: number) =>
    !closed && generation === operationGeneration;

  async function resolveCapability(
    grant: ProjectTaskRoomGrant<ProjectTaskRoomGrantKind>,
    required: ProjectTaskRoomGrantKind,
  ): Promise<ProjectTaskRoomCapabilityResolution> {
    if (!isGrant(grant)) return { kind: 'denied' };
    try {
      const result = await input.capabilities.resolve({ grant, required });
      return validCapabilityResult(result, required)
        ? deepCloneFreeze(result)
        : { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  async function resolveAuthorized(
    grant: ProjectTaskRoomGrant<ProjectTaskRoomGrantKind>,
    required: ProjectTaskRoomGrantKind,
    expected?: ProjectTaskRoomCapabilityReceipt,
  ): Promise<ProjectTaskRoomCapabilityResolution> {
    const resolved = await resolveCapability(grant, required);
    if (resolved.kind !== 'granted') return resolved;
    if (expected && canonical(resolved.receipt) !== canonical(expected))
      return { kind: 'unavailable' };
    if (resolved.receipt.principal.kind !== 'agent') return resolved;
    if (!input.agents) return { kind: 'denied' };
    try {
      const agent = await input.agents.revalidate(resolved.receipt);
      if (!validAgentResolution(agent)) return { kind: 'unavailable' };
      if (agent.kind !== 'authorized') return agent;
      return canonical(agent.principal) ===
        canonical(resolved.receipt.principal)
        ? resolved
        : { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  async function open({
    grant,
  }: {
    grant: ProjectTaskRoomGrant<'discover'>;
  }): Promise<ProjectTaskRoomOpenOutcome> {
    const started = performance.now();
    const operationGeneration = generation;
    let outcome: ProjectTaskRoomOpenOutcome = { kind: 'unavailable' };
    if (!closed) {
      const resolved = await resolveAuthorized(grant, 'discover');
      if (!active(operationGeneration)) {
        observe('open', 'unavailable', started);
        return { kind: 'unavailable' };
      }
      if (resolved.kind === 'not-found') outcome = { kind: 'not-found' };
      else if (resolved.kind === 'denied' || resolved.kind === 'revoked')
        outcome = { kind: 'denied' };
      else if (resolved.kind === 'granted') {
        const finalAuthorization = await resolveAuthorized(
          grant,
          'discover',
          resolved.receipt,
        );
        if (!active(operationGeneration)) {
          observe('open', 'unavailable', started);
          return { kind: 'unavailable' };
        }
        if (finalAuthorization.kind !== 'granted') {
          outcome =
            finalAuthorization.kind === 'unavailable'
              ? { kind: 'unavailable' }
              : { kind: 'denied' };
          observe('open', outcome.kind, started);
          return deepCloneFreeze(outcome);
        }
        const { scope, policyRevision } = finalAuthorization.receipt;
        const channelId = projectTaskRoomChannelId(scope);
        const stored = await totalStorage(
          storage,
          {
            type: 'open',
            scope,
            channelId,
            policyRevision,
            authorizationId: finalAuthorization.receipt.receiptId,
          },
          async () => {
            if (!active(operationGeneration)) return 'unavailable';
            const commitAuthorization = await resolveAuthorized(
              grant,
              'discover',
              finalAuthorization.receipt,
            );
            return authorizationDisposition(commitAuthorization);
          },
        );
        if (!active(operationGeneration)) {
          observe('open', 'unavailable', started);
          return { kind: 'unavailable' };
        }
        if (isKind(stored, 'opened'))
          outcome = { kind: 'opened', scope, channelId, assurance: 'L0' };
        else if (isKind(stored, 'existing'))
          outcome = { kind: 'existing', scope, channelId, assurance: 'L0' };
      }
    }
    observe('open', outcome.kind, started);
    return deepCloneFreeze(outcome);
  }

  async function append({
    grant,
    intent: providedIntent,
    admitNewWrite,
  }: Parameters<
    ProjectTaskRoomHistory['append']
  >[0]): Promise<ProjectTaskRoomAppendOutcome> {
    const started = performance.now();
    const operationGeneration = generation;
    let outcome: ProjectTaskRoomAppendOutcome = { kind: 'unavailable' };
    let intent: ProjectTaskRoomAppendIntent | undefined;
    if (validIntent(providedIntent)) {
      try {
        intent = deepCloneFreeze(providedIntent);
      } catch {
        intent = undefined;
      }
    }
    if (!closed && intent && isGrant(grant)) {
      const required = grant.capability;
      const resolved = await resolveAuthorized(grant, required);
      if (!active(operationGeneration)) {
        observe('append', 'unavailable', started);
        return { kind: 'unavailable' };
      }
      if (
        resolved.kind === 'denied' ||
        resolved.kind === 'revoked' ||
        resolved.kind === 'not-found'
      )
        outcome = { kind: 'denied' };
      else if (resolved.kind === 'granted') {
        const principalAuthorized =
          resolved.receipt.principal.kind === 'agent'
            ? required === 'agent-publish' &&
              intent.body.kind !== 'output-feedback'
            : required === capabilityFor(intent.body);
        if (!principalAuthorized) outcome = { kind: 'denied' };
        if (principalAuthorized) {
          const body = await resolveBody(
            intent.body,
            resolved.receipt.scope,
            input.links,
          );
          if (!active(operationGeneration)) {
            observe('append', 'unavailable', started);
            return { kind: 'unavailable' };
          }
          if (body.kind !== 'resolved') {
            outcome =
              body.kind === 'unavailable'
                ? { kind: 'unavailable' }
                : { kind: 'rejected', reason: body.kind };
          } else {
            const finalAuthorization = await resolveAuthorized(
              grant,
              required,
              resolved.receipt,
            );
            if (!active(operationGeneration)) {
              observe('append', 'unavailable', started);
              return { kind: 'unavailable' };
            }
            if (finalAuthorization.kind !== 'granted') {
              outcome =
                finalAuthorization.kind === 'unavailable'
                  ? { kind: 'unavailable' }
                  : { kind: 'denied' };
              observe('append', outcome.kind, started);
              return deepCloneFreeze(outcome);
            }
            const principal = finalAuthorization.receipt.principal;
            const semantic = {
              schemaVersion: 'station.project-task-room-proposal-semantics/v1',
              scope: finalAuthorization.receipt.scope,
              channelId: projectTaskRoomChannelId(
                finalAuthorization.receipt.scope,
              ),
              epoch: 0,
              proposalId: intent.proposalId,
              occurredAt: intent.occurredAt,
              principal,
              ...(intent.correlationId
                ? { correlationId: intent.correlationId }
                : {}),
              ...(intent.causationId
                ? { causationId: intent.causationId }
                : {}),
              body: body.body,
              grantReceipt: finalAuthorization.receipt,
            };
            const proposalDigest = sha(canonical(semantic));
            const writeAdmission = deepCloneFreeze({
              scope: finalAuthorization.receipt.scope,
              channelId: semantic.channelId,
              proposalId: intent.proposalId,
              intentDigest: proposalDigest,
            });
            const stored = await totalStorage(
              storage,
              {
                type: 'append',
                scope: finalAuthorization.receipt.scope,
                channelId: semantic.channelId,
                policyRevision: finalAuthorization.receipt.policyRevision,
                proposalId: intent.proposalId,
                proposalDigest,
                occurredAt: intent.occurredAt,
                ...(intent.correlationId
                  ? { correlationId: intent.correlationId }
                  : {}),
                ...(intent.causationId
                  ? { causationId: intent.causationId }
                  : {}),
                principal,
                body: body.body,
                grantReceipt: finalAuthorization.receipt,
                authorizationId: finalAuthorization.receipt.receiptId,
                writeAdmissionRequired:
                  writeAdmissionRequired || admitNewWrite !== undefined,
              },
              async (phase) => {
                if (!active(operationGeneration)) return 'unavailable';
                const commitAuthorization = await resolveAuthorized(
                  grant,
                  required,
                  finalAuthorization.receipt,
                );
                const local = authorizationDisposition(commitAuthorization);
                if (phase === 'authorize' || local !== 'admitted') return local;
                if (admitNewWrite) {
                  if (!(await admitNewWrite())) return 'denied';
                  if (!active(operationGeneration)) return 'unavailable';
                  const refreshed = await resolveAuthorized(
                    grant,
                    required,
                    finalAuthorization.receipt,
                  );
                  const disposition = authorizationDisposition(refreshed);
                  if (disposition !== 'admitted') return disposition;
                }
                // Only fresh identities need a retained output. Exact retries survive deletion.
                if (body.body.kind === 'output-feedback') {
                  if (!input.outputFeedbackTargets) return 'denied';
                  const target = await input.outputFeedbackTargets.validate(
                    finalAuthorization.receipt.scope,
                    body.body.target,
                  );
                  if (target !== 'admitted') return target;
                  if (!active(operationGeneration)) return 'unavailable';
                  const refreshed = await resolveAuthorized(
                    grant,
                    required,
                    finalAuthorization.receipt,
                  );
                  const disposition = authorizationDisposition(refreshed);
                  if (disposition !== 'admitted') return disposition;
                }
                if (!writeAdmissionRequired) return 'admitted';
                // A configured admission port must remain available at commit.
                if (!beginRoomWriteAdmission) return 'unavailable';
                const admission = await boundedAdmissionCall(
                  () => beginRoomWriteAdmission(writeAdmission),
                  roomWriteAdmissionMs,
                );
                if (!active(operationGeneration)) return 'unavailable';
                const postAdmissionAuthorization = await resolveAuthorized(
                  grant,
                  required,
                  finalAuthorization.receipt,
                );
                if (!active(operationGeneration)) return 'unavailable';
                const postLocal = authorizationDisposition(
                  postAdmissionAuthorization,
                );
                if (postLocal !== 'admitted') return postLocal;
                if (isKind(admission, 'admitted')) return 'admitted';
                // Known conflation, stated rather than papered over: the
                // port's `conflict` is five different refusals that the
                // controller's journal cannot tell apart at the call site.
                // `planned-home-admission-store.ts`'s `begin` returns the one
                // `conflict` for a full journal (MAX_PLANNED_HOME_ADMISSIONS,
                // never reclaimed), a transfer pending on the channel, an
                // owner-revision mismatch, a prior admission under the same id
                // with a different identity, and a shape error in Station's
                // own call. Only the last two are permanent for this identity
                // and none of the five is a permission decision, so reporting
                // them as `denied` is wrong for a caller reading it as "you
                // may not write here" — a tenant at the 4,096 ceiling sees a
                // permission refusal in every controlled room.
                //
                // No remapping is made here because none would be derived: a
                // capacity result does not exist in the store's vocabulary and
                // inventing one at this boundary would be a label computed
                // from nothing. Separating capacity requires the store to
                // return it, which is parent-PR surface (#1640). Until then
                // `denied` stays, deliberately, and this comment is the
                // record of what it does and does not mean.
                return isKind(admission, 'denied') ||
                  isKind(admission, 'conflict')
                  ? 'denied'
                  : 'unavailable';
              },
            );
            if (!active(operationGeneration)) {
              observe('append', 'unavailable', started);
              return { kind: 'unavailable' };
            }
            if (
              isAppendStorage(stored, {
                proposalId: intent.proposalId,
                proposalDigest,
                channelId: semantic.channelId,
              })
            ) {
              if (
                finishRoomWriteAdmission &&
                (stored.kind === 'committed' || stored.kind === 'duplicate')
              ) {
                const finished = await boundedAdmissionCall(
                  () =>
                    finishRoomWriteAdmission(
                      deepCloneFreeze({
                        ...writeAdmission,
                        receiptDigest: sha(canonical(stored.receipt)),
                      }),
                    ),
                  roomWriteAdmissionMs,
                );
                // Every remaining non-`finished` settlement — including a
                // `denied` one — reports `unavailable` for a write that is
                // already durable, which invites a retry against a decision
                // that may not change. That is kept on purpose: the retry is
                // the repair. It replays through the worker's duplicate
                // short-circuit, re-presents the same receipt digest, and
                // settles the admission as soon as the controller can answer,
                // which is exactly how a lost acknowledgement recovers. The
                // alternative — reporting the durable record as `denied` —
                // would tell the caller its write did not happen when it did.
                if (!active(operationGeneration))
                  outcome = { kind: 'unavailable' };
                else if (isKind(finished, 'finished')) outcome = stored;
                else if (
                  stored.kind === 'duplicate' &&
                  isKind(finished, 'nothing-to-settle')
                )
                  // The record is durably present and the controller holds no
                  // admission for it: this room's history predates the port,
                  // or an earlier attempt in this process never reached the
                  // admission step. Reporting unavailable here would make a
                  // record that already exists permanently unretryable, which
                  // is the opposite of what a write fence is for. A committed
                  // outcome is not given this treatment: that path always
                  // began an admission, so an absent one is a real
                  // inconsistency and stays unavailable.
                  outcome = stored;
                else outcome = { kind: 'unavailable' };
              } else
                outcome =
                  stored.kind === 'conflict'
                    ? { kind: 'rejected', reason: 'idempotency-conflict' }
                    : stored.kind === 'capacity'
                      ? { kind: 'rejected', reason: 'capacity' }
                      : stored.kind === 'denied'
                        ? { kind: 'denied' }
                        : stored.kind === 'unavailable'
                          ? { kind: 'unavailable' }
                          : stored;
            }
          }
        }
      }
    } else if (!closed)
      outcome = intent
        ? { kind: 'denied' }
        : { kind: 'rejected', reason: 'malformed' };
    observe(
      'append',
      outcome.kind === 'rejected' ? outcome.reason : outcome.kind,
      started,
    );
    return deepCloneFreeze(outcome);
  }

  async function read({
    grant,
    cursor: providedCursor,
    limit,
  }: {
    grant: ProjectTaskRoomGrant<'history-read'>;
    cursor?: import('@kontourai/station-contracts/project-task-room').ProjectTaskRoomCursor;
    limit?: number;
  }): Promise<ProjectTaskRoomReadOutcome> {
    const started = performance.now();
    const operationGeneration = generation;
    let outcome: ProjectTaskRoomReadOutcome = { kind: 'unavailable' };
    let cursor:
      | import('@kontourai/station-contracts/project-task-room').ProjectTaskRoomCursor
      | undefined;
    const readInputValid = validReadInput(providedCursor, limit);
    if (readInputValid && providedCursor) {
      try {
        cursor = deepCloneFreeze(providedCursor);
      } catch {
        cursor = undefined;
      }
    }
    if (!closed && readInputValid && (!providedCursor || cursor)) {
      const resolved = await resolveAuthorized(grant, 'history-read');
      if (!active(operationGeneration)) {
        observe('read', 'unavailable', started);
        return { kind: 'unavailable' };
      }
      if (
        resolved.kind === 'denied' ||
        resolved.kind === 'revoked' ||
        resolved.kind === 'not-found'
      )
        outcome = { kind: 'denied' };
      else if (resolved.kind === 'granted') {
        const stored = await totalStorage(storage, {
          type: 'read',
          scope: resolved.receipt.scope,
          channelId: projectTaskRoomChannelId(resolved.receipt.scope),
          ...(cursor ? { cursor } : {}),
          limit: Math.min(limit ?? 50, PROJECT_TASK_ROOM_LIMITS.pageRecords),
          pageBytes: PROJECT_TASK_ROOM_LIMITS.pageBytes - 4_096,
        });
        if (!active(operationGeneration)) {
          observe('read', 'unavailable', started);
          return { kind: 'unavailable' };
        }
        const deliveryAuthorization = await resolveAuthorized(
          grant,
          'history-read',
          resolved.receipt,
        );
        if (!active(operationGeneration)) {
          observe('read', 'unavailable', started);
          return { kind: 'unavailable' };
        }
        if (deliveryAuthorization.kind !== 'granted')
          outcome =
            deliveryAuthorization.kind === 'unavailable'
              ? { kind: 'unavailable' }
              : { kind: 'denied' };
        else if (
          isReadStorage(stored, {
            scope: resolved.receipt.scope,
            channelId: projectTaskRoomChannelId(resolved.receipt.scope),
            cursor,
            receipt: resolved.receipt,
          })
        )
          outcome = stored;
      }
    } else if (!closed) outcome = { kind: 'invalid-cursor' };
    observe(
      'read',
      outcome.kind,
      started,
      outcome.kind === 'available' ? outcome.records.length : undefined,
    );
    return deepCloneFreeze(outcome);
  }

  async function readSourceSeal({
    grant,
  }: Parameters<ProjectTaskRoomHistory['readSourceSeal']>[0]): ReturnType<
    ProjectTaskRoomHistory['readSourceSeal']
  > {
    const operationGeneration = generation;
    if (closed) return { kind: 'unavailable' };
    const resolved = await resolveAuthorized(grant, 'history-read');
    if (!active(operationGeneration)) return { kind: 'unavailable' };
    if (resolved.kind !== 'granted') return { kind: 'denied' };
    const stored = await totalStorage(storage, {
      type: 'read-source-seal',
      scope: resolved.receipt.scope,
      channelId: projectTaskRoomChannelId(resolved.receipt.scope),
    });
    const delivery = await resolveAuthorized(
      grant,
      'history-read',
      resolved.receipt,
    );
    if (!active(operationGeneration)) return { kind: 'unavailable' };
    if (delivery.kind !== 'granted') return { kind: 'denied' };
    if (
      isPlainOwn(stored, ['kind']) &&
      ['unsealed', 'denied', 'unavailable'].includes(stored.kind as string)
    )
      return stored as { kind: 'unsealed' | 'denied' | 'unavailable' };
    if (
      !isPlainOwn(stored, ['kind', 'seal']) ||
      stored.kind !== 'sealed' ||
      !isPlainOwn(stored.seal, [
        'operationId',
        'sourceHomeRef',
        'targetHomeRef',
        'checkpoint',
        'workingStateDigest',
      ]) ||
      !id(stored.seal.operationId) ||
      !id(stored.seal.sourceHomeRef) ||
      !id(stored.seal.targetHomeRef) ||
      stored.seal.sourceHomeRef === stored.seal.targetHomeRef ||
      typeof stored.seal.workingStateDigest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(stored.seal.workingStateDigest) ||
      !validCheckpoint(stored.seal.checkpoint) ||
      stored.seal.checkpoint.channelId !==
        projectTaskRoomChannelId(resolved.receipt.scope)
    )
      return { kind: 'unavailable' };
    return deepCloneFreeze(stored) as {
      kind: 'sealed';
      seal: ProjectTaskRoomSourceSeal;
    };
  }

  async function sealSource(
    input: Parameters<ProjectTaskRoomHistory['sealSource']>[0],
  ): ReturnType<ProjectTaskRoomHistory['sealSource']> {
    const result = await writeTransfer(input);
    return result.kind === 'unavailable' ||
      result.kind === 'activated' ||
      result.kind === 'ready' ||
      result.kind === 'imported' ||
      result.kind === 'exported'
      ? { kind: 'unavailable' }
      : result;
  }
  async function transferReplica(
    input: Parameters<ProjectTaskRoomHistory['transferReplica']>[0],
  ): Promise<ReplicaOutcome> {
    if (!validReplicaAction(input.replica) || !input.current())
      return deniedBeforeTaskCommit;
    const result = await writeTransfer(
      input,
      structuredClone(input.replica),
      input.current,
      input.taskCreatedAt,
      input.taskDigest,
      input.readLocalFile,
    );
    return result.kind === 'sealed' ? { kind: 'unavailable' } : result;
  }
  async function writeTransfer(
    {
      grant,
      operationId,
      sourceHomeRef,
      targetHomeRef,
    }: Parameters<ProjectTaskRoomHistory['sealSource']>[0],
    replica?: ReplicaAction,
    current: () => boolean = () => true,
    taskCreatedAt?: string,
    taskDigest?: string,
    readLocalFile?: ReadLocalFile,
  ): Promise<
    ReplicaOutcome | { kind: 'sealed'; seal: ProjectTaskRoomSourceSeal }
  > {
    const operationGeneration = generation;
    if (
      closed ||
      !id(operationId) ||
      !id(sourceHomeRef) ||
      !id(targetHomeRef) ||
      sourceHomeRef === targetHomeRef
    )
      return { kind: 'unavailable' };
    const resolved = await resolveAuthorized(grant, 'home-transfer');
    if (!active(operationGeneration)) return { kind: 'unavailable' };
    if (
      resolved.kind !== 'granted' ||
      resolved.receipt.principal.kind !== 'operator'
    )
      return deniedBeforeTaskCommit;
    if (
      replica &&
      'scopeDigest' in replica &&
      replica.scopeDigest !==
        replicaScopeDigest({
          taskDigest,
          scope: resolved.receipt.scope,
          channelId: projectTaskRoomChannelId(resolved.receipt.scope),
          policyRevision: resolved.receipt.policyRevision,
          operationId,
          sourceHomeRef,
          targetHomeRef,
        })
    )
      return { kind: 'conflict' };
    let capturedFiles: string | undefined;
    try {
      if (
        (replica?.action === 'export' || replica?.action === 'inspect') &&
        taskCreatedAt &&
        readLocalFile &&
        input.replicaFiles
      ) {
        capturedFiles = captureReplicaFiles(
          input.replicaFiles,
          projectTaskRoomChannelId(resolved.receipt.scope),
          readLocalFile,
          REPLICA_BYTES,
        );
      }
      if (replica?.action === 'import') {
        const archive: unknown = JSON.parse(replica.packet);
        if (!Array.isArray(archive) || !Array.isArray(archive[9]))
          return { kind: 'conflict' };
        const files = archive[9];
        if (
          files.length &&
          (!readLocalFile ||
            !input.replicaFiles ||
            files.length > 1280 ||
            files.some(
              (row) =>
                !Array.isArray(row) ||
                typeof row[0] !== 'string' ||
                readLocalFile(row[0]),
            ))
        )
          return { kind: 'conflict' };
      }
    } catch {
      return { kind: 'conflict' };
    }
    const stored = await totalStorage(
      storage,
      {
        type: 'seal-source',
        ...(capturedFiles ? { capturedFiles } : {}),
        ...(replica ? { replica, taskCreatedAt, taskDigest } : {}),
        scope: resolved.receipt.scope,
        channelId: projectTaskRoomChannelId(resolved.receipt.scope),
        policyRevision: resolved.receipt.policyRevision,
        authorizationId: resolved.receipt.receiptId,
        operationId,
        sourceHomeRef,
        targetHomeRef,
      },
      async () => {
        if (!active(operationGeneration)) return 'unavailable';
        const admission = await resolveAuthorized(
          grant,
          'home-transfer',
          resolved.receipt,
        );
        return current() ? authorizationDisposition(admission) : 'denied';
      },
    );
    if (!active(operationGeneration)) return { kind: 'unavailable' };
    if (
      isPlainOwn(stored, ['kind', 'rolledBack']) &&
      stored.kind === 'denied' &&
      stored.rolledBack === true
    )
      return deniedBeforeTaskCommit;
    if (
      isPlainOwn(stored, ['kind', 'reason']) &&
      stored.kind === 'unavailable' &&
      stored.reason === 'unanswered'
    )
      return { kind: 'unavailable', reason: 'unanswered' };
    if (
      isPlainOwn(stored, ['kind']) &&
      [
        'denied',
        'unavailable',
        'conflict',
        'publication-pending',
        'execution-pending',
      ].includes(stored.kind as string)
    )
      return stored as {
        kind:
          | 'denied'
          | 'unavailable'
          | 'conflict'
          | 'publication-pending'
          | 'execution-pending';
      };
    const delivery = await resolveAuthorized(
      grant,
      'home-transfer',
      resolved.receipt,
    );
    if (
      !active(operationGeneration) ||
      !current() ||
      delivery.kind !== 'granted'
    )
      return { kind: 'denied' };
    if (replica) {
      if (
        replica.action === 'export' &&
        isPlainOwn(stored, ['kind', 'packet']) &&
        stored.kind === 'exported' &&
        typeof stored.packet === 'string' &&
        Buffer.byteLength(stored.packet) <= REPLICA_BYTES
      )
        return { kind: 'exported', packet: stored.packet };
      if (
        (replica.action === 'check' ||
          replica.action === 'reserve' ||
          replica.action === 'inspect') &&
        isPlainOwn(stored, ['kind', 'scopeDigest']) &&
        stored.kind === 'ready' &&
        (replica.action === 'check' ||
          replica.scopeDigest === stored.scopeDigest) &&
        typeof stored.scopeDigest === 'string' &&
        /^[a-f0-9]{64}$/.test(stored.scopeDigest)
      )
        return { kind: 'ready', scopeDigest: stored.scopeDigest };
      if (
        replica.action === 'activate' &&
        isPlainOwn(stored, ['kind']) &&
        stored.kind === 'activated'
      )
        return { kind: 'activated' };
      if (
        replica.action === 'import' &&
        isPlainOwn(stored, ['kind']) &&
        stored.kind === 'imported'
      )
        return { kind: 'imported' };
      return { kind: 'unavailable' };
    }
    if (
      !isPlainOwn(stored, ['kind', 'seal']) ||
      stored.kind !== 'sealed' ||
      !isPlainOwn(stored.seal, [
        'operationId',
        'sourceHomeRef',
        'targetHomeRef',
        'checkpoint',
        'workingStateDigest',
      ]) ||
      stored.seal.operationId !== operationId ||
      stored.seal.sourceHomeRef !== sourceHomeRef ||
      stored.seal.targetHomeRef !== targetHomeRef ||
      typeof stored.seal.workingStateDigest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(stored.seal.workingStateDigest) ||
      !validCheckpoint(stored.seal.checkpoint) ||
      stored.seal.checkpoint.channelId !==
        projectTaskRoomChannelId(resolved.receipt.scope)
    )
      return { kind: 'unavailable' };
    return deepCloneFreeze(stored) as {
      kind: 'sealed';
      seal: ProjectTaskRoomSourceSeal;
    };
  }

  async function readLatest({
    grant,
    limit,
  }: Parameters<
    ProjectTaskRoomHistory['readLatest']
  >[0]): Promise<ProjectTaskRoomReadOutcome> {
    const operationGeneration = generation;
    if (closed || !validReadInput(undefined, limit))
      return { kind: 'unavailable' };
    const resolved = await resolveAuthorized(grant, 'history-read');
    if (!active(operationGeneration)) return { kind: 'unavailable' };
    if (resolved.kind !== 'granted') return { kind: 'denied' };
    const located = await totalStorage(storage, {
      type: 'locate-latest',
      scope: resolved.receipt.scope,
      channelId: projectTaskRoomChannelId(resolved.receipt.scope),
      limit: Math.min(limit, PROJECT_TASK_ROOM_LIMITS.pageRecords),
    });
    if (
      !active(operationGeneration) ||
      !isPlainOwn(located, ['kind', 'cursor']) ||
      located.kind !== 'located' ||
      !validReadInput(located.cursor, limit)
    )
      return { kind: 'unavailable' };
    // The one bounded page read checks history, scope and current authority.
    return read({
      grant,
      cursor:
        located.cursor as import('@kontourai/station-contracts/project-task-room').ProjectTaskRoomCursor,
      limit,
    });
  }

  async function findByProposal({
    grant,
    proposalId,
  }: Parameters<ProjectTaskRoomHistory['findByProposal']>[0]): Promise<
    ProjectTaskRoomRecord | undefined
  > {
    const operationGeneration = generation;
    if (closed || !id(proposalId)) return undefined;
    const resolved = await resolveAuthorized(grant, 'history-read');
    if (!active(operationGeneration) || resolved.kind !== 'granted')
      return undefined;
    const located = await totalStorage(storage, {
      type: 'locate-proposal',
      scope: resolved.receipt.scope,
      channelId: projectTaskRoomChannelId(resolved.receipt.scope),
      proposalId,
    });
    if (
      !active(operationGeneration) ||
      !isPlainOwn(located, ['kind', 'cursor']) ||
      located.kind !== 'located' ||
      !validReadInput(located.cursor, 1)
    )
      return undefined;
    // Reuse one bounded page read: it verifies the history, cursor, record,
    // exact scope and delivery-time authority. No quadratic pagination scan.
    const page = await read({
      grant,
      cursor:
        located.cursor as import('@kontourai/station-contracts/project-task-room').ProjectTaskRoomCursor,
      limit: 1,
    });
    if (
      !active(operationGeneration) ||
      page.kind !== 'available' ||
      page.records.length !== 1
    )
      return undefined;
    const record = page.records[0];
    return record.envelope.proposal.proposalId === proposalId
      ? record
      : undefined;
  }

  function close(): Promise<ProjectTaskRoomCloseOutcome> {
    if (closeSettlement) return closeSettlement;
    closed = true;
    generation += 1;
    closeSettlement = (async () => {
      try {
        const result = await storage.close();
        return isCloseOutcome(result) ? result : { kind: 'unavailable' };
      } catch {
        return { kind: 'unavailable' };
      }
    })();
    return closeSettlement;
  }
  async function readReplicaAttachment({
    grant,
    taskCreatedAt,
    id,
  }: Parameters<
    NonNullable<ProjectTaskRoomHistory['readReplicaAttachment']>
  >[0]) {
    const operationGeneration = generation;
    if (
      !input.replicaFiles ||
      !active(operationGeneration) ||
      (grant.capability !== 'history-read' &&
        grant.capability !== 'message-write')
    )
      return;
    const resolved = await resolveAuthorized(grant, grant.capability);
    if (resolved.kind !== 'granted' || !active(operationGeneration)) return;
    try {
      return readReplicaFile(
        input.replicaFiles,
        resolved.receipt.scope,
        taskCreatedAt,
        id,
      );
    } catch {
      return;
    }
  }
  function dispose() {
    void close();
  }
  return Object.freeze({
    open,
    append,
    read,
    sealSource,
    transferReplica,
    readSourceSeal,
    readReplicaAttachment,
    readLatest,
    findByProposal,
    close,
    dispose,
  });
}

function createWorkerStorage(
  databasePath: string,
  faultAfterCommitOnce?: boolean,
  unavailableAfterCommitOnce?: boolean,
  workerSourceUrl?: URL,
  limits: {
    retentionRecords: number;
    retentionBytes: number;
    maxIdentities: number;
  } = {
    retentionRecords: PROJECT_TASK_ROOM_LIMITS.retentionRecords,
    retentionBytes: PROJECT_TASK_ROOM_LIMITS.retentionBytes,
    maxIdentities: PROJECT_TASK_ROOM_LIMITS.maxIdentities,
  },
  lockWaitMs: number = sqliteLockWaitMs(ROOM_WRITE_ADMISSION_MS),
  idleRetireMs: number = WORKER_IDLE_RETIRE_MS,
): StorageAdapter {
  let current: StorageAdapter | undefined;
  let retiring: Promise<unknown> = Promise.resolve();
  let closed = false;
  let failedOnce = false;
  let retryAfter = 0;
  let inFlight = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  function retireWhenIdle() {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    if (closed || inFlight || !current) return;
    // request() and close() clear this timer, so it fires only while idle.
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      const generation = current;
      if (!generation) return;
      current = undefined;
      retiring = generation.close().catch(() => undefined);
    }, idleRetireMs);
    idleTimer.unref?.();
  }

  async function waitForRetirement(
    observed: Promise<unknown>,
  ): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(
          () => resolve(false),
          PROJECT_TASK_ROOM_LIMITS.workerResponseMs,
        );
      });
      return await Promise.race([observed.then(() => true), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async request(value, beforeCommit) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
      inFlight += 1;
      try {
        return await requestOnce(value, beforeCommit);
      } finally {
        inFlight -= 1;
        retireWhenIdle();
      }
    },
    async close() {
      closed = true;
      clearTimeout(idleTimer);
      idleTimer = undefined;
      const generation = current;
      current = undefined;
      if (generation) retiring = generation.close().catch(() => undefined);
      let observed: Promise<unknown>;
      do {
        observed = retiring;
        if (!(await waitForRetirement(observed)))
          return { kind: 'unavailable' };
      } while (observed !== retiring);
      return generation
        ? { kind: isKind(await retiring, 'closed') ? 'closed' : 'unavailable' }
        : { kind: failedOnce ? 'unavailable' : 'closed' };
    },
  };

  async function requestOnce(
    value: unknown,
    beforeCommit?: (
      phase: StorageCommitPhase,
    ) => Promise<StorageCommitDisposition>,
  ): Promise<unknown> {
    if (closed || performance.now() < retryAfter)
      return { kind: 'unavailable' };
    let observed: Promise<unknown>;
    do {
      observed = retiring;
      if (!(await waitForRetirement(observed))) return { kind: 'unavailable' };
    } while (observed !== retiring);
    if (closed || performance.now() < retryAfter)
      return { kind: 'unavailable' };
    if (!current) {
      try {
        const generation = createGeneration(() => {
          if (closed || current !== generation) return;
          current = undefined;
          failedOnce = true;
          retryAfter = performance.now() + WORKER_FAILURE_COOLDOWN_MS;
          // Release the old connection before a later request starts a worker.
          retiring = generation.close().catch(() => undefined);
        });
        current = generation;
      } catch {
        failedOnce = true;
        retryAfter = performance.now() + WORKER_FAILURE_COOLDOWN_MS;
        return { kind: 'unavailable' };
      }
    }
    // One attempt per caller; never replay a possibly committed operation.
    return current.request(value, beforeCommit);
  }

  function createGeneration(failed: () => void): StorageAdapter {
    const sourceUrl =
      workerSourceUrl ??
      new URL(
        import.meta.url.endsWith('.ts')
          ? './project-task-room-history-worker.ts'
          : './project-task-room-history-worker.js',
        import.meta.url,
      );
    const worker = new Worker(sourceUrl, {
      workerData: {
        databasePath,
        ...limits,
        lockWaitMs,
        // Test-only once faults re-arm for each replacement generation.
        faultAfterCommitOnce,
        unavailableAfterCommitOnce,
      },
      ...(sourceUrl.pathname.endsWith('.ts')
        ? { execArgv: ['--import', 'tsx'] }
        : {}),
    });
    let sequence = 0;
    let closed = false;
    let terminal = false;
    const pending = new Map<
      number,
      {
        resolve: (value: unknown) => void;
        timer: ReturnType<typeof setTimeout>;
        /** The worker has taken it up; the ones after it wait their turn. */
        begun?: true;
        beforeCommit?: (
          phase: StorageCommitPhase,
        ) => Promise<StorageCommitDisposition>;
      }
    >();
    /**
     * The worker answers one request after another. A request's time counts
     * from when the worker takes it up; while it waits behind another one,
     * that one's own deadline notices a worker that hangs.
     */
    const deadline = (id: number): ReturnType<typeof setTimeout> =>
      setTimeout(() => {
        const entry = pending.get(id);
        if (entry && !entry.begun && [...pending.values()].some((e) => e.begun))
          entry.timer = deadline(id);
        else failAll();
      }, PROJECT_TASK_ROOM_LIMITS.workerResponseMs);
    const failAll = () => {
      if (terminal) return;
      terminal = true;
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve({ kind: 'unavailable' });
      }
      pending.clear();
      failed();
    };
    worker.on('message', (message: unknown) => {
      if (isPlainOwn(message, ['type', 'id']) && message.type === 'begun') {
        const entry = pending.get(message.id as number);
        if (!entry) return;
        entry.begun = true;
        clearTimeout(entry.timer);
        entry.timer = deadline(message.id as number);
        return;
      }
      if (
        isPlainOwn(message, [
          'type',
          'id',
          'authorizationId',
          'phase',
          'question',
        ])
      ) {
        if (
          message.type !== 'authorize' ||
          !Number.isSafeInteger(message.id) ||
          (message.phase !== 'authorize' && message.phase !== 'admit-new-write')
        ) {
          failAll();
          return;
        }
        const entry = pending.get(message.id as number);
        const respond = (disposition: StorageCommitDisposition) => {
          if (
            closed ||
            terminal ||
            !entry ||
            pending.get(message.id as number) !== entry
          )
            return;
          try {
            worker.postMessage({
              type: 'authorization',
              id: message.id,
              authorizationId: message.authorizationId,
              phase: message.phase,
              question: message.question,
              disposition,
            });
          } catch {
            failAll();
          }
        };
        if (!entry?.beforeCommit) respond('denied');
        else
          void entry
            .beforeCommit(message.phase as StorageCommitPhase)
            .then(respond, () => respond('unavailable'));
        return;
      }
      if (!isPlainOwn(message, ['id', 'result'])) {
        failAll();
        return;
      }
      const id = (message as { id: unknown }).id;
      if (!Number.isSafeInteger(id)) return;
      const entry = pending.get(id as number);
      if (!entry) return;
      pending.delete(id as number);
      clearTimeout(entry.timer);
      entry.resolve((message as { result: unknown }).result);
    });
    worker.on('error', failAll);
    worker.on('exit', failAll);
    const request = (
      value: unknown,
      beforeCommit?: (
        phase: StorageCommitPhase,
      ) => Promise<StorageCommitDisposition>,
    ) =>
      new Promise<unknown>((resolve) => {
        if (closed || terminal) {
          resolve({ kind: 'unavailable' });
          return;
        }
        const id = ++sequence;
        pending.set(id, { resolve, timer: deadline(id), beforeCommit });
        try {
          worker.postMessage({ id, request: value });
        } catch {
          failAll();
        }
      });
    return {
      request,
      async close() {
        if (closed) return { kind: terminal ? 'unavailable' : 'closed' };
        const result = await request({ type: 'close' });
        closed = true;
        await worker.terminate();
        failAll();
        return isKind(result, 'closed')
          ? { kind: 'closed' }
          : { kind: 'unavailable' };
      },
    };
  }
}

async function totalStorage(
  storage: StorageAdapter,
  value: unknown,
  beforeCommit?: (
    phase: StorageCommitPhase,
  ) => Promise<StorageCommitDisposition>,
) {
  try {
    return await storage.request(value, beforeCommit);
  } catch {
    return { kind: 'unavailable' };
  }
}
function authorizationDisposition(
  resolution: ProjectTaskRoomCapabilityResolution,
): StorageCommitDisposition {
  return resolution.kind === 'granted'
    ? 'admitted'
    : resolution.kind === 'unavailable'
      ? 'unavailable'
      : 'denied';
}
const ADMISSION_TIMEOUT = Symbol('room-write-admission-timeout');
async function boundedAdmissionCall<T>(
  operation: () => Promise<T>,
  timeoutMs: number,
): Promise<T | undefined> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) return undefined;
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<typeof ADMISSION_TIMEOUT>((resolve) => {
      timer = setTimeout(() => resolve(ADMISSION_TIMEOUT), timeoutMs);
    });
    const result = await Promise.race([
      Promise.resolve().then(operation),
      timeout,
    ]);
    // Strictly greater: a call that returns exactly on the deadline met the
    // budget. Discarding it would report unavailable for an admission the
    // controller has already durably recorded.
    return result === ADMISSION_TIMEOUT ||
      performance.now() - started > timeoutMs
      ? undefined
      : result;
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function capabilityFor(
  body: ProjectTaskRoomAppendBody,
): ProjectTaskRoomGrantKind {
  return body.kind === 'human-message' || body.kind === 'output-feedback'
    ? 'message-write'
    : body.kind === 'outcome-link'
      ? 'revision-link'
      : 'lifecycle-append';
}
async function resolveBody(
  body: ProjectTaskRoomAppendBody,
  scope: ProjectTaskRoomScope,
  links?: ProjectTaskRoomLinkAuthority,
): Promise<
  | { kind: 'resolved'; body: ProjectTaskRoomBody }
  | { kind: 'link-unresolved' | 'link-unverified' | 'unavailable' }
> {
  if (body.kind === 'output-feedback') return { kind: 'resolved', body };
  if (body.kind === 'human-message')
    return {
      kind: 'resolved',
      body: {
        kind: 'human-message',
        text: body.text,
        ...(body.attachments ? { attachments: body.attachments } : {}),
        ...(body.mentions ? { mentions: body.mentions } : {}),
      },
    };
  if (body.kind === 'outcome-link') {
    const link = await totalLink(links, body.linkKind, body.reference, scope);
    return link.kind === 'resolved'
      ? { kind: 'resolved', body: { kind: 'outcome-link', link: link.link } }
      : { kind: linkFailure(link.kind) };
  }
  let run: ProjectTaskRoomResolvedLink | undefined;
  if (body.runReference) {
    const value = await totalLink(links, 'run', body.runReference, scope);
    if (value.kind !== 'resolved') return { kind: linkFailure(value.kind) };
    run = value.link;
  }
  if (body.kind === 'live-work-presence-ended')
    return {
      kind: 'resolved',
      body: {
        kind: body.kind,
        sessionId: body.sessionId,
        reason: body.reason,
        ...(run ? { run } : {}),
      },
    };
  let revision: ProjectTaskRoomResolvedLink | undefined;
  let outcomeLink: ProjectTaskRoomResolvedLink | undefined;
  if (body.kind === 'live-work-finished' && body.revisionReference) {
    const value = await totalLink(
      links,
      'revision',
      body.revisionReference,
      scope,
    );
    if (value.kind !== 'resolved') return { kind: linkFailure(value.kind) };
    revision = value.link;
  }
  if (body.kind === 'live-work-finished' && body.outcomeReference) {
    const value = await totalLink(
      links,
      'receipt',
      body.outcomeReference,
      scope,
    );
    if (value.kind !== 'resolved') return { kind: linkFailure(value.kind) };
    outcomeLink = value.link;
  }
  return body.kind === 'live-work-started'
    ? {
        kind: 'resolved',
        body: {
          kind: body.kind,
          sessionId: body.sessionId,
          ...(run ? { run } : {}),
        },
      }
    : {
        kind: 'resolved',
        body: {
          kind: body.kind,
          sessionId: body.sessionId,
          outcome: body.outcome,
          ...(run ? { run } : {}),
          ...(revision ? { revision } : {}),
          ...(outcomeLink ? { outcomeLink } : {}),
        },
      };
}
function linkFailure(kind: 'unresolved' | 'unverified' | 'unavailable') {
  return kind === 'unresolved'
    ? ('link-unresolved' as const)
    : kind === 'unverified'
      ? ('link-unverified' as const)
      : ('unavailable' as const);
}
async function totalLink(
  links: ProjectTaskRoomLinkAuthority | undefined,
  kind: ProjectTaskRoomResolvedLink['kind'],
  reference: string,
  scope: ProjectTaskRoomScope,
): Promise<ProjectTaskRoomLinkResolution> {
  if (!links) return { kind: 'unavailable' };
  try {
    const value = await links.resolve({ kind, reference, scope });
    return validLinkResolution(value, kind)
      ? deepCloneFreeze(value)
      : { kind: 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}
function validIntent(value: unknown): value is ProjectTaskRoomAppendIntent {
  if (!boundedPlain(value, PROJECT_TASK_ROOM_LIMITS.requestBytes)) return false;
  if (
    !isPlainOwn(value, [
      'proposalId',
      'occurredAt',
      'correlationId',
      'causationId',
      'body',
    ])
  )
    return false;
  const item = value as Record<string, unknown>;
  return (
    id(item.proposalId) &&
    id(item.occurredAt) &&
    optionalId(item.correlationId) &&
    optionalId(item.causationId) &&
    validAppendBody(item.body)
  );
}
function validAppendBody(value: unknown): value is ProjectTaskRoomAppendBody {
  if (
    !measureBoundedJson(value, {
      maxBytes: PROJECT_TASK_ROOM_LIMITS.bodyBytes,
      maxDepth: PROJECT_TASK_ROOM_LIMITS.jsonDepth,
      maxItems: PROJECT_TASK_ROOM_LIMITS.jsonItems,
      maxStringCodeUnits: PROJECT_TASK_ROOM_LIMITS.stringBytes,
      maxKeyCodeUnits: 64,
    }).ok ||
    !isPlainRecord(value)
  )
    return false;
  const kind = value.kind;
  if (kind === 'output-feedback') return validOutputFeedback(value);
  if (kind === 'human-message')
    return (
      isPlainOwn(value, ['kind', 'text', 'attachments', 'mentions']) &&
      text(value.text) &&
      (value.mentions === undefined ||
        isProjectTaskRoomMentions(value.mentions)) &&
      (value.attachments === undefined ||
        isTaskRoomAttachments(value.attachments))
    );
  if (kind === 'live-work-started')
    return (
      isPlainOwn(value, ['kind', 'sessionId', 'runReference']) &&
      id(value.sessionId) &&
      optionalId(value.runReference)
    );
  if (kind === 'live-work-finished')
    return (
      isPlainOwn(value, [
        'kind',
        'sessionId',
        'outcome',
        'runReference',
        'revisionReference',
        'outcomeReference',
      ]) &&
      id(value.sessionId) &&
      ['completed', 'failed', 'cancelled'].includes(value.outcome as string) &&
      optionalId(value.runReference) &&
      optionalId(value.revisionReference) &&
      optionalId(value.outcomeReference)
    );
  if (kind === 'live-work-presence-ended')
    return (
      isPlainOwn(value, ['kind', 'sessionId', 'reason', 'runReference']) &&
      id(value.sessionId) &&
      ['departed', 'withdrawn', 'expired'].includes(value.reason as string) &&
      optionalId(value.runReference)
    );
  return (
    kind === 'outcome-link' &&
    isPlainOwn(value, ['kind', 'linkKind', 'reference']) &&
    ['run', 'revision', 'proposed-change', 'evidence', 'receipt'].includes(
      value.linkKind as string,
    ) &&
    id(value.reference)
  );
}
function validReadInput(cursor: unknown, limit: unknown) {
  if (
    limit !== undefined &&
    (!Number.isSafeInteger(limit) || Number(limit) < 1)
  )
    return false;
  if (cursor === undefined) return true;
  return (
    boundedPlain(cursor, 2048) &&
    isPlainOwn(cursor, [
      'schemaVersion',
      'channelId',
      'epoch',
      'throughSeq',
      'checkpointDigest',
      'retainedAnchorSeq',
      'retainedAnchorDigest',
      'afterSeq',
      'afterEnvelopeDigest',
      'afterCheckpointDigest',
    ]) &&
    cursor.schemaVersion === 'station.project-task-room-cursor/v1' &&
    ['epoch', 'throughSeq', 'retainedAnchorSeq', 'afterSeq'].every(
      (key) => Number.isSafeInteger(cursor[key]) && cursor[key] >= 0,
    ) &&
    cursor.retainedAnchorSeq <= cursor.throughSeq &&
    ['channelId', 'checkpointDigest', 'retainedAnchorDigest'].every((key) =>
      id(cursor[key]),
    ) &&
    (cursor.afterEnvelopeDigest === null || id(cursor.afterEnvelopeDigest)) &&
    id(cursor.afterCheckpointDigest)
  );
}
function validCapabilityResult(
  value: unknown,
  required: ProjectTaskRoomGrantKind,
): value is ProjectTaskRoomCapabilityResolution {
  if (
    !isPlainRecord(value) ||
    !['granted', 'not-found', 'denied', 'revoked', 'unavailable'].includes(
      value.kind as string,
    )
  )
    return false;
  if (value.kind !== 'granted') return isPlainOwn(value, ['kind']);
  const receipt = value.receipt;
  return (
    isPlainOwn(value, ['kind', 'receipt']) &&
    validCapabilityReceipt(receipt, required)
  );
}
function validCapabilityReceipt(
  value: unknown,
  expectedCapability?: ProjectTaskRoomGrantKind,
): value is ProjectTaskRoomCapabilityReceipt {
  return (
    isPlainOwn(value, [
      'receiptId',
      'capability',
      'scope',
      'principal',
      'policyRevision',
    ]) &&
    [
      'discover',
      'history-read',
      'message-write',
      'lifecycle-append',
      'revision-link',
      'home-transfer',
      'agent-publish',
    ].includes(value.capability as string) &&
    (expectedCapability === undefined ||
      value.capability === expectedCapability) &&
    id(value.receiptId) &&
    id(value.policyRevision) &&
    validScope(value.scope) &&
    validPrincipal(value.principal)
  );
}
function validScope(value: unknown): value is ProjectTaskRoomScope {
  return (
    isPlainOwn(value, ['projectId', 'projectSlug', 'taskId']) &&
    id(value.projectId) &&
    id(value.projectSlug) &&
    id(value.taskId)
  );
}
function validPrincipal(value: unknown): value is ProjectTaskRoomPrincipal {
  return (
    parseProjectTaskRoomPrincipal(value, 'station.project-task-room/v5') !==
    null
  );
}
function validAgentResolution(
  value: unknown,
): value is ProjectTaskRoomAgentResolution {
  return (
    isPlainRecord(value) &&
    ['authorized', 'denied', 'revoked', 'unavailable'].includes(
      value.kind as string,
    ) &&
    (value.kind === 'authorized'
      ? isPlainOwn(value, ['kind', 'principal']) &&
        validPrincipal(value.principal) &&
        value.principal.kind === 'agent'
      : isPlainOwn(value, ['kind']))
  );
}
function validLinkResolution(
  value: unknown,
  kind: string,
): value is ProjectTaskRoomLinkResolution {
  return (
    isPlainRecord(value) &&
    ['resolved', 'unresolved', 'unverified', 'unavailable'].includes(
      value.kind as string,
    ) &&
    (value.kind === 'resolved'
      ? isPlainOwn(value, ['kind', 'link']) &&
        isPlainOwn(value.link, [
          'schemaVersion',
          'kind',
          'stableId',
          'digest',
          'authorityReceiptId',
        ]) &&
        value.link.schemaVersion ===
          'station.project-task-room-resolved-link/v1' &&
        value.link.kind === kind &&
        id(value.link.stableId) &&
        id(value.link.digest) &&
        id(value.link.authorityReceiptId)
      : isPlainOwn(value, ['kind']))
  );
}
function isGrant(
  value: unknown,
): value is ProjectTaskRoomGrant<ProjectTaskRoomGrantKind> {
  try {
    return (
      Object.isFrozen(value) &&
      isPlainOwn(value, ['schemaVersion', 'capability', 'opaqueToken']) &&
      value.schemaVersion === 'station.project-task-room-grant/v1' &&
      typeof value.capability === 'string' &&
      [
        'discover',
        'history-read',
        'message-write',
        'lifecycle-append',
        'revision-link',
        'home-transfer',
        'agent-publish',
      ].includes(value.capability) &&
      id(value.opaqueToken)
    );
  } catch {
    return false;
  }
}
function isKind(value: unknown, kind: string): value is { kind: string } {
  return isPlainOwn(value, ['kind']) && value.kind === kind;
}
function isCloseOutcome(value: unknown): value is ProjectTaskRoomCloseOutcome {
  return (
    isPlainOwn(value, ['kind']) &&
    ['closed', 'pending', 'unavailable'].includes(value.kind as string)
  );
}
function isAppendStorage(
  value: unknown,
  expected: { proposalId: string; proposalDigest: string; channelId: string },
): value is any {
  if (
    !isPlainRecord(value) ||
    ![
      'committed',
      'duplicate',
      'conflict',
      'capacity',
      'denied',
      'unavailable',
    ].includes(value.kind as string)
  )
    return false;
  if (value.kind === 'committed' || value.kind === 'duplicate')
    return (
      isPlainOwn(value, ['kind', 'receipt']) &&
      validReceipt(value.receipt) &&
      value.receipt.proposalId === expected.proposalId &&
      value.receipt.proposalDigest === expected.proposalDigest &&
      value.receipt.coordinate.channelId === expected.channelId &&
      value.receipt.checkpoint.channelId === expected.channelId &&
      value.receipt.coordinate.seq === value.receipt.checkpoint.throughSeq
    );
  return isPlainOwn(value, ['kind']);
}
function isReadStorage(
  value: unknown,
  expected: {
    scope: ProjectTaskRoomScope;
    channelId: string;
    cursor?: import('@kontourai/station-contracts/project-task-room').ProjectTaskRoomCursor;
    receipt: ProjectTaskRoomCapabilityReceipt;
  },
): value is ProjectTaskRoomReadOutcome {
  if (
    !boundedPlain(
      value,
      PROJECT_TASK_ROOM_LIMITS.pageBytes,
      PROJECT_TASK_ROOM_MAX_PAGE_JSON_ITEMS,
      16,
    ) ||
    !isPlainRecord(value) ||
    !['available', 'stale', 'gap', 'denied', 'unavailable'].includes(
      value.kind as string,
    )
  )
    return false;
  if (value.kind === 'denied' || value.kind === 'unavailable')
    return isPlainOwn(value, ['kind']);
  if (value.kind === 'stale')
    return (
      isPlainOwn(value, ['kind', 'checkpoint']) &&
      (value.checkpoint === undefined ||
        (validCheckpoint(value.checkpoint) &&
          value.checkpoint.channelId === expected.channelId))
    );
  if (value.kind === 'gap')
    return (
      isPlainOwn(value, [
        'kind',
        'missingThroughSeq',
        'checkpoint',
        'resumeCursor',
      ]) &&
      Number.isSafeInteger(value.missingThroughSeq) &&
      value.missingThroughSeq >= 0 &&
      validCheckpoint(value.checkpoint) &&
      value.checkpoint.channelId === expected.channelId &&
      value.checkpoint.retainedAnchorSeq === value.missingThroughSeq &&
      validReadInput(value.resumeCursor, undefined) &&
      value.resumeCursor.channelId === expected.channelId &&
      value.resumeCursor.epoch === value.checkpoint.epoch &&
      value.resumeCursor.throughSeq === value.checkpoint.throughSeq &&
      value.resumeCursor.checkpointDigest ===
        value.checkpoint.checkpointDigest &&
      value.resumeCursor.retainedAnchorSeq === value.missingThroughSeq &&
      value.resumeCursor.retainedAnchorDigest ===
        value.checkpoint.retainedAnchorDigest &&
      value.resumeCursor.afterSeq ===
        Math.min(
          value.resumeCursor.retainedAnchorSeq,
          value.resumeCursor.throughSeq,
        ) &&
      (value.resumeCursor.afterSeq !== value.resumeCursor.retainedAnchorSeq ||
        (value.resumeCursor.afterCheckpointDigest ===
          value.resumeCursor.retainedAnchorDigest &&
          (value.resumeCursor.afterSeq === 0
            ? value.resumeCursor.afterEnvelopeDigest === null
            : value.resumeCursor.afterEnvelopeDigest !== null))) &&
      (!expected.cursor ||
        (value.checkpoint.throughSeq === expected.cursor.throughSeq &&
          value.checkpoint.checkpointDigest ===
            expected.cursor.checkpointDigest))
    );
  if (
    !isPlainOwn(value, [
      'kind',
      'records',
      'checkpoint',
      'hasMore',
      'nextCursor',
      'integrity',
    ]) ||
    !Array.isArray(value.records) ||
    value.records.length > PROJECT_TASK_ROOM_LIMITS.pageRecords ||
    !validCheckpoint(value.checkpoint) ||
    value.checkpoint.channelId !== expected.channelId ||
    (expected.cursor !== undefined &&
      (value.checkpoint.throughSeq !== expected.cursor.throughSeq ||
        value.checkpoint.checkpointDigest !==
          expected.cursor.checkpointDigest)) ||
    typeof value.hasMore !== 'boolean' ||
    value.integrity !== 'L0'
  )
    return false;
  const startAfter =
    expected.cursor?.afterSeq ?? value.checkpoint.retainedAnchorSeq;
  let previousEnvelope = expected.cursor?.afterEnvelopeDigest ?? null;
  let rolling =
    expected.cursor?.afterCheckpointDigest ??
    value.checkpoint.retainedAnchorDigest;
  for (let index = 0; index < value.records.length; index += 1) {
    const record = value.records[index];
    if (
      !validRecord(record) ||
      !recordMatchesAuthority(record, expected) ||
      record.envelope.seq !== startAfter + index + 1 ||
      record.envelope.prevEnvelopeDigest !== previousEnvelope
    )
      return false;
    const envelopeDigest = sha(canonical(record.envelope));
    rolling = sha(`${rolling}\u0000${envelopeDigest}`);
    if (record.checkpointDigest !== rolling) return false;
    previousEnvelope = envelopeDigest;
  }
  const lastSeq = value.records.at(-1)?.envelope.seq ?? startAfter;
  if (value.hasMore) {
    if (
      value.records.length === 0 ||
      lastSeq >= value.checkpoint.throughSeq ||
      !value.nextCursor ||
      !validReadInput(value.nextCursor, undefined) ||
      value.nextCursor.channelId !== expected.channelId ||
      value.nextCursor.epoch !== value.checkpoint.epoch ||
      value.nextCursor.throughSeq !== value.checkpoint.throughSeq ||
      value.nextCursor.checkpointDigest !== value.checkpoint.checkpointDigest ||
      value.nextCursor.retainedAnchorSeq !==
        value.checkpoint.retainedAnchorSeq ||
      value.nextCursor.retainedAnchorDigest !==
        value.checkpoint.retainedAnchorDigest ||
      value.nextCursor.afterSeq !== lastSeq ||
      value.nextCursor.afterEnvelopeDigest !== previousEnvelope ||
      value.nextCursor.afterCheckpointDigest !== rolling
    )
      return false;
  } else if (
    value.nextCursor !== undefined ||
    lastSeq !== value.checkpoint.throughSeq ||
    rolling !== value.checkpoint.checkpointDigest
  )
    return false;
  return true;
}
function validReceipt(value: unknown) {
  return (
    boundedPlain(value, 4_096) &&
    isPlainOwn(value, [
      'schemaVersion',
      'proposalId',
      'proposalDigest',
      'envelopeDigest',
      'coordinate',
      'checkpoint',
      'committedAt',
      'assurance',
    ]) &&
    value.schemaVersion === 'station.project-task-room-append-receipt/v1' &&
    id(value.proposalId) &&
    id(value.proposalDigest) &&
    id(value.envelopeDigest) &&
    id(value.committedAt) &&
    value.assurance === 'L0' &&
    isPlainOwn(value.coordinate, ['channelId', 'epoch', 'seq']) &&
    id(value.coordinate.channelId) &&
    Number.isSafeInteger(value.coordinate.epoch) &&
    value.coordinate.epoch >= 0 &&
    Number.isSafeInteger(value.coordinate.seq) &&
    value.coordinate.seq >= 1 &&
    validCheckpoint(value.checkpoint) &&
    value.checkpoint.epoch === value.coordinate.epoch
  );
}
function validCheckpoint(value: unknown) {
  return (
    isPlainOwn(value, [
      'channelId',
      'epoch',
      'throughSeq',
      'checkpointDigest',
      'retainedAnchorSeq',
      'retainedAnchorDigest',
    ]) &&
    id(value.channelId) &&
    ['epoch', 'throughSeq', 'retainedAnchorSeq'].every(
      (key) => Number.isSafeInteger(value[key]) && value[key] >= 0,
    ) &&
    id(value.checkpointDigest) &&
    id(value.retainedAnchorDigest) &&
    value.retainedAnchorSeq <= value.throughSeq
  );
}
function validRecord(
  value: unknown,
): value is import('@kontourai/station-contracts/project-task-room').ProjectTaskRoomRecord {
  if (
    !boundedPlain(value, PROJECT_TASK_ROOM_LIMITS.requestBytes, 500) ||
    !isPlainOwn(value, [
      'schemaVersion',
      'scope',
      'principal',
      'correlationId',
      'causationId',
      'envelope',
      'body',
      'bodyBytes',
      'checkpointDigest',
    ]) ||
    ![
      'station.project-task-room/v2',
      'station.project-task-room/v3',
      'station.project-task-room/v4',
      'station.project-task-room/v5',
    ].includes(value.schemaVersion) ||
    !validScope(value.scope) ||
    !validPrincipal(value.principal) ||
    !parseProjectTaskRoomPrincipal(value.principal, value.schemaVersion) ||
    !optionalId(value.correlationId) ||
    !optionalId(value.causationId) ||
    !isPlainRecord(value.envelope) ||
    !validStoredBody(value.body) ||
    (value.body.kind === 'output-feedback' &&
      (![
        'station.project-task-room/v3',
        'station.project-task-room/v4',
        'station.project-task-room/v5',
      ].includes(value.schemaVersion) ||
        value.principal.kind === 'agent')) ||
    (value.body.kind === 'human-message' &&
      value.body.attachments !== undefined &&
      ![
        'station.project-task-room/v4',
        'station.project-task-room/v5',
      ].includes(value.schemaVersion)) ||
    (value.body.kind === 'human-message' &&
      value.body.mentions !== undefined &&
      value.schemaVersion !== 'station.project-task-room/v5') ||
    !Number.isSafeInteger(value.bodyBytes) ||
    value.bodyBytes < 0 ||
    !id(value.checkpointDigest)
  )
    return false;
  const bodyMeasure = measureBoundedJson(value.body, {
    maxBytes: PROJECT_TASK_ROOM_LIMITS.bodyBytes,
    maxDepth: PROJECT_TASK_ROOM_LIMITS.jsonDepth,
    maxItems: PROJECT_TASK_ROOM_LIMITS.jsonItems,
    maxStringCodeUnits: PROJECT_TASK_ROOM_LIMITS.stringBytes,
    maxKeyCodeUnits: 64,
  });
  const envelope = value.envelope;
  const payload = envelope.proposal?.body;
  return (
    bodyMeasure.ok &&
    bodyMeasure.bytes === value.bodyBytes &&
    validateChannelSequencingEnvelope(envelope).ok &&
    sha(channelProposalDigestInput(envelope.proposal)) ===
      envelope.proposalDigest &&
    isPlainOwn(payload, [
      'schemaVersion',
      'scope',
      'principal',
      'body',
      'correlationId',
      'causationId',
      'grantReceipt',
    ]) &&
    payload.schemaVersion === 'station.project-task-room-proposal/v1' &&
    canonical(payload.scope) === canonical(value.scope) &&
    canonical(payload.principal) === canonical(value.principal) &&
    canonical(payload.body) === canonical(value.body) &&
    payload.correlationId === value.correlationId &&
    payload.causationId === value.causationId
  );
}
function recordMatchesAuthority(
  record: import('@kontourai/station-contracts/project-task-room').ProjectTaskRoomRecord,
  expected: {
    scope: ProjectTaskRoomScope;
    channelId: string;
    receipt: ProjectTaskRoomCapabilityReceipt;
  },
) {
  const proposal = record.envelope.proposal;
  const payload = proposal.body;
  const expectedGrantCapability: ProjectTaskRoomGrantKind =
    record.principal.kind === 'agent'
      ? 'agent-publish'
      : record.body.kind === 'human-message' ||
          record.body.kind === 'output-feedback'
        ? 'message-write'
        : record.body.kind === 'outcome-link'
          ? 'revision-link'
          : 'lifecycle-append';
  if (
    canonical(record.scope) !== canonical(expected.scope) ||
    record.envelope.channelId !== expected.channelId ||
    !isPlainRecord(payload) ||
    !validCapabilityReceipt(payload.grantReceipt, expectedGrantCapability) ||
    canonical(payload.scope) !== canonical(record.scope) ||
    canonical(payload.principal) !== canonical(record.principal) ||
    canonical(payload.grantReceipt.scope) !== canonical(record.scope) ||
    canonical(payload.grantReceipt.principal) !== canonical(record.principal) ||
    payload.grantReceipt.policyRevision !== record.envelope.policyRevision
  )
    return false;
  if (record.principal.kind !== 'agent')
    return (
      proposal.kind === 'message' &&
      proposal.onBehalfOf === undefined &&
      proposal.author.memberId ===
        (record.principal.kind === 'member'
          ? record.principal.principalId
          : record.principal.operatorId) &&
      proposal.author.deviceId === record.principal.deviceId &&
      proposal.author.keyId === 'station-local-l0'
    );
  return (
    proposal.kind === 'agent-action' &&
    proposal.author.memberId === record.principal.ownerOperatorId &&
    proposal.author.deviceId === record.principal.deviceId &&
    proposal.author.keyId === record.principal.agentId &&
    proposal.onBehalfOf?.ownerMemberId === record.principal.ownerOperatorId &&
    proposal.onBehalfOf.authorizationId ===
      record.principal.authorizationReceiptId
  );
}
function validOutputFeedback(value: Record<string, unknown>) {
  return (
    isPlainOwn(value, ['kind', 'target', 'review', 'text']) &&
    isPlainOwn(value.target, ['outputId', 'digest', 'taskCreatedAt']) &&
    id(value.target.outputId) &&
    typeof value.target.digest === 'string' &&
    /^sha256:[0-9a-f]{64}$/.test(value.target.digest) &&
    typeof value.target.taskCreatedAt === 'string' &&
    value.target.taskCreatedAt.length === 24 &&
    Number.isFinite(Date.parse(value.target.taskCreatedAt)) &&
    new Date(value.target.taskCreatedAt).toISOString() ===
      value.target.taskCreatedAt &&
    typeof value.review === 'string' &&
    ['comment', 'changes-requested', 'accepted'].includes(value.review) &&
    text(value.text)
  );
}
function validStoredBody(value: unknown): value is ProjectTaskRoomBody {
  if (!isPlainRecord(value)) return false;
  if (value.kind === 'output-feedback') return validOutputFeedback(value);
  if (value.kind === 'human-message')
    return (
      isPlainOwn(value, ['kind', 'text', 'attachments', 'mentions']) &&
      text(value.text) &&
      (value.mentions === undefined ||
        isProjectTaskRoomMentions(value.mentions)) &&
      (value.attachments === undefined ||
        isTaskRoomAttachments(value.attachments))
    );
  if (value.kind === 'live-work-started')
    return (
      isPlainOwn(value, ['kind', 'sessionId', 'run']) &&
      id(value.sessionId) &&
      (value.run === undefined || validResolvedLink(value.run, 'run'))
    );
  if (value.kind === 'live-work-presence-ended')
    return (
      isPlainOwn(value, ['kind', 'sessionId', 'reason', 'run']) &&
      id(value.sessionId) &&
      ['departed', 'withdrawn', 'expired'].includes(value.reason as string) &&
      (value.run === undefined || validResolvedLink(value.run, 'run'))
    );
  if (value.kind === 'live-work-finished')
    return (
      isPlainOwn(value, [
        'kind',
        'sessionId',
        'outcome',
        'run',
        'revision',
        'outcomeLink',
      ]) &&
      id(value.sessionId) &&
      ['completed', 'failed', 'cancelled'].includes(value.outcome as string) &&
      (value.run === undefined || validResolvedLink(value.run, 'run')) &&
      (value.revision === undefined ||
        validResolvedLink(value.revision, 'revision')) &&
      (value.outcomeLink === undefined ||
        validResolvedLink(value.outcomeLink, 'receipt'))
    );
  return (
    value.kind === 'outcome-link' &&
    isPlainOwn(value, ['kind', 'link']) &&
    validResolvedLink(value.link)
  );
}
function validResolvedLink(value: unknown, exactKind?: string) {
  return (
    isPlainOwn(value, [
      'schemaVersion',
      'kind',
      'stableId',
      'digest',
      'authorityReceiptId',
    ]) &&
    value.schemaVersion === 'station.project-task-room-resolved-link/v1' &&
    ['run', 'revision', 'proposed-change', 'evidence', 'receipt'].includes(
      value.kind as string,
    ) &&
    (exactKind === undefined || value.kind === exactKind) &&
    id(value.stableId) &&
    id(value.digest) &&
    id(value.authorityReceiptId)
  );
}
function isPlainRecord(value: unknown): value is Record<string, any> {
  return plainDataObject(value);
}
function isPlainOwn(
  value: unknown,
  allowed: readonly string[],
): value is Record<string, any> {
  if (!isPlainRecord(value)) return false;
  const keys = Reflect.ownKeys(value);
  return (
    keys.every((key) => typeof key === 'string' && allowed.includes(key)) &&
    keys.length === Object.keys(value).length
  );
}
function boundedPlain(
  value: unknown,
  maxBytes: number,
  maxItems: number = PROJECT_TASK_ROOM_LIMITS.jsonItems,
  maxDepth: number = PROJECT_TASK_ROOM_LIMITS.jsonDepth,
) {
  return measureBoundedJson(value, {
    maxBytes,
    maxDepth,
    maxItems,
    maxStringCodeUnits: PROJECT_TASK_ROOM_LIMITS.stringBytes,
    maxKeyCodeUnits: 256,
  }).ok;
}
/**
 * C0 controls and DEL are excluded so that a room identifier this history
 * accepts is always an identifier the controller's admission validator
 * (`plannedHomeAdmissionIdentifier`) accepts too. Without that containment a
 * proposal id like `"line\nbreak"` writes fine into an uncontrolled room and
 * is refused only once a write-admission port is attached, which would make
 * the legal alphabet depend on the room's controller configuration.
 * `project-task-room-history.test.ts` asserts the containment directly; this
 * predicate must stay at least as narrow as that one.
 */
function controlCharacter(value: string) {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function id(value: unknown) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PROJECT_TASK_ROOM_LIMITS.idBytes &&
    new TextEncoder().encode(value).byteLength <=
      PROJECT_TASK_ROOM_LIMITS.idBytes &&
    !controlCharacter(value) &&
    isWellFormed(value)
  );
}
function text(value: unknown) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PROJECT_TASK_ROOM_LIMITS.stringBytes &&
    new TextEncoder().encode(value).byteLength <=
      PROJECT_TASK_ROOM_LIMITS.stringBytes &&
    isWellFormed(value)
  );
}
function optionalId(value: unknown) {
  return value === undefined || id(value);
}
function isWellFormed(value: string) {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    value,
  );
}
export function projectTaskRoomChannelId(scope: ProjectTaskRoomScope) {
  return `project-task:${sha(`${scope.projectId}\u0000${scope.taskId}`)}`;
}
function sha(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
function canonical(value: unknown): string {
  return JSON.stringify(sort(value));
}
function sort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sort);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, child]) => [key, sort(child)]),
    );
  return value;
}
function deepCloneFreeze<T>(value: T): T {
  const clone = structuredClone(value);
  const freeze = (item: unknown) => {
    if (item && typeof item === 'object') {
      for (const child of Object.values(item)) freeze(child);
      Object.freeze(item);
    }
  };
  freeze(clone);
  return clone;
}
function observe(
  operation: string,
  outcome: string,
  started: number,
  pageRecords?: number,
) {
  projectTaskRoomHistoryOperations.add(1, { operation, outcome });
  projectTaskRoomHistoryDuration.record(performance.now() - started, {
    operation,
    outcome,
  });
  if (pageRecords !== undefined)
    projectTaskRoomHistoryPageRecords.record(pageRecords, { outcome });
}
