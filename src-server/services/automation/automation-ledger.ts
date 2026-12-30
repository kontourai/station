/**
 * AutomationLedger: durable delivery dedupe, episodes and action claims for
 * Station Automations (epic kontourai/station#3439).
 *
 * It follows the SchedulerLedger protocol (`../scheduling/scheduler-ledger.ts`):
 * SQLite serializes every transition across processes; an action is
 * `claim` -> `beginInvocation` -> `settle`, each persisted before its effect.
 * A claim whose owner died before `beginInvocation` is released and may be
 * claimed again. A claim whose owner died after it is recorded as
 * `indeterminate` and is never replayed: its episode stops acting until an
 * operator resolves it.
 *
 * Three dedupe layers, all in storage:
 * - transport: `sha256(sourceId, transportId)` (the GitHub delivery id, or
 *   the semantic key for a polled event). A repeat is not recorded again.
 * - semantic: the same `(sourceId, semanticKey)` under a new transport id
 *   (a redelivery with a fresh GUID) is recorded as `duplicate`.
 * - episode: one open episode per episode key; one action claim per episode.
 *
 * Delivery rows hold bounded projections: hashed transport keys, outcome and
 * reason codes, and identifiers. Private action intents additionally retain
 * validated normalized fields and operator instructions. Raw GitHub bodies,
 * webhook secrets and transport delivery GUIDs are not retained.
 *
 * A rule without an episode policy is expected to use a per-delivery episode
 * (its semantic key, one attempt), so every action goes through a claim.
 *
 * Per-rule decisions (#4509): one delivery row can match several rules, so
 * each matched rule's decision is a row of its own in
 * `automation_rule_decisions`, keyed by `(delivery_key, rule_id)`. A row per
 * rule (rather than an array on the delivery row) lets an `observe` rule's
 * hourly start limit be counted with an indexed query, and stays bounded:
 * at most `maxRules` rows per accepted delivery, pruned by the same
 * retention window. An `observe` rule never opens an episode, takes a claim
 * or retains an intent (its `closeOn` may close an episode, which starts
 * nothing); it keeps its own open-episode marker in
 * `automation_observe_episodes`, so a recurring failure is recorded as
 * `episode-active` after its first `would-start`, and that marker can never
 * fence or admit a `live` action.
 *
 * Retention: rows that take part in semantic dedupe
 * (`AUTOMATION_SEMANTIC_DEDUPE_OUTCOMES`) require an authenticated delivery,
 * so they are bounded only by the retention window. The row ceiling applies
 * to every other row (refused, received, duplicate), which an
 * unauthenticated sender can create; a flood of refusals therefore can never
 * evict the row that makes a genuine redelivery a duplicate.
 *
 * Accepted residuals:
 * - A redelivery that races the first delivery across two processes while
 *   the first row is still `received` is not a semantic duplicate. Station
 *   runs one process per home, so the race needs a second server on the
 *   same home.
 * - An indeterminate per-delivery episode closes on settle, so only its
 *   delivery row (outcome `indeterminate`) blocks a replay. That row
 *   outlives the 72-hour freshness bound (`maxEventAgeMs`) because
 *   retention is seven days and accepted rows are not row-capped, so a
 *   replay old enough to escape it is refused as stale.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  AUTOMATION_EVENT_TYPES,
  AUTOMATION_EXECUTION_LIMITS,
  AUTOMATION_REFUSAL_REASONS,
  AUTOMATION_SEMANTIC_DEDUPE_OUTCOMES,
  AUTOMATION_SUPPRESSION_REASONS,
  type AutomationActionIntent,
  type AutomationAmendment,
  type AutomationDeliveryOutcome,
  type AutomationDeliveryRecord,
  type AutomationEpisodeState,
  type AutomationPollOutcome,
  type AutomationPollRecord,
  type AutomationPollStreamReason,
  type AutomationPollStreamRecord,
  type AutomationRefusalReason,
  type AutomationRuleDecision,
  type AutomationRuleDecisionOutcome,
  type AutomationStartFailure,
  type AutomationStepAnswerResult,
  type AutomationStepChoice,
  type AutomationSuppressionReason,
  type AutomationUnknownResult,
  automationStepQuestionKey,
  isGitHubNewItemEventType,
} from '@kontourai/station-contracts/automation';
import {
  exactProcessIdentity,
  probeExactProcessIdentity,
} from '@kontourai/station-shared/process-identity';
import { checkSqliteIntegrity } from '@kontourai/station-shared/sqlite-integrity';
import type {
  GitHubCreatedPollCursor,
  GitHubCreatedPollStep,
  GitHubCreatedResource,
} from '@kontourai/telltale';
import { resolveHomeDir } from '../../utils/paths.js';
import { applyWalJournalMode } from '../../utils/sqlite-wal.js';
import {
  automationIntentId,
  automationStepChoice,
  automationSteps,
  decodeAutomationActionIntent,
} from './automation-intent.js';
import { AutomationPolicyUnavailableError } from './automation-store.js';

const require = createRequire(import.meta.url);
const SQLITE_BUSY_TIMEOUT_MS = 5_000;
/** Same-process owners need a finer fence than PID/birth alone. */
const LIVE_OWNER_IDS = new Set<string>();
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (
    path: string,
    options?: { timeout?: number },
  ) => {
    exec(sql: string): void;
    prepare(sql: string): {
      run: (...args: unknown[]) => { changes?: number | bigint };
      get: (...args: unknown[]) => unknown;
      all: (...args: unknown[]) => unknown[];
    };
    close(): void;
  };
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS automation_deliveries (
  dedupe_key TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  semantic_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  received_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  reason TEXT,
  rule_id TEXT,
  episode_id TEXT,
  task_id TEXT,
  session_id TEXT
);
CREATE INDEX IF NOT EXISTS automation_deliveries_semantic
  ON automation_deliveries(source_id, semantic_key);
CREATE INDEX IF NOT EXISTS automation_deliveries_received
  ON automation_deliveries(received_ms);
CREATE TABLE IF NOT EXISTS automation_episodes (
  rule_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  episode_key TEXT NOT NULL,
  state TEXT NOT NULL
    CHECK (state IN ('open', 'exhausted', 'indeterminate', 'closed')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  closes_on_settle INTEGER NOT NULL DEFAULT 0,
  opened_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY (rule_id, episode_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS automation_episodes_one_unclosed
  ON automation_episodes(episode_key) WHERE state <> 'closed';
CREATE INDEX IF NOT EXISTS automation_episodes_closed_age
  ON automation_episodes(updated_ms) WHERE state = 'closed';
CREATE TABLE IF NOT EXISTS automation_action_claims (
  claim_id TEXT PRIMARY KEY,
  episode_key TEXT NOT NULL UNIQUE,
  rule_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  delivery_key TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  invocation_started INTEGER NOT NULL DEFAULT 0,
  owner_id TEXT NOT NULL,
  owner_pid INTEGER NOT NULL,
  owner_birth TEXT,
  claimed_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS automation_action_intents (
  intent_id TEXT PRIMARY KEY,
  episode_key TEXT NOT NULL,
  source_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  delivery_key TEXT NOT NULL,
  state TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  invoked_ms INTEGER,
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS automation_action_intents_rule ON automation_action_intents(rule_id, invoked_ms);
CREATE TABLE IF NOT EXISTS automation_task_observations (
  delivery_key TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  episode_key TEXT NOT NULL,
  task_id TEXT NOT NULL,
  url TEXT NOT NULL,
  label TEXT NOT NULL,
  received_ms INTEGER NOT NULL,
  closed_episode_id TEXT,
  PRIMARY KEY (delivery_key, rule_id)
);
CREATE INDEX IF NOT EXISTS automation_task_observations_age
  ON automation_task_observations(received_ms);
CREATE TABLE IF NOT EXISTS automation_thread_close_notices (
  delivery_key TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  episode_key TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  message TEXT NOT NULL,
  received_ms INTEGER NOT NULL,
  PRIMARY KEY (delivery_key, rule_id)
);
CREATE INDEX IF NOT EXISTS automation_thread_close_notices_age
  ON automation_thread_close_notices(received_ms);
CREATE TABLE IF NOT EXISTS automation_rule_decisions (
  delivery_key TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('observe', 'live')),
  outcome TEXT NOT NULL
    CHECK (outcome IN ('would-start', 'suppressed', 'intent-retained')),
  reason TEXT,
  action_kind TEXT NOT NULL,
  project_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  decided_ms INTEGER NOT NULL,
  PRIMARY KEY (delivery_key, rule_id)
);
CREATE INDEX IF NOT EXISTS automation_rule_decisions_rule
  ON automation_rule_decisions(rule_id, decided_ms);
CREATE INDEX IF NOT EXISTS automation_rule_decisions_age
  ON automation_rule_decisions(decided_ms);
CREATE TABLE IF NOT EXISTS automation_observe_episodes (
  episode_key TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  opened_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS automation_poll_state (
  source_id TEXT PRIMARY KEY,
  last_polled_ms INTEGER NOT NULL,
  cursor_ms INTEGER,
  last_outcome TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS automation_created_poll_cursors (
  source_id TEXT NOT NULL,
  resource TEXT NOT NULL CHECK (resource IN ('issue', 'pull_request')),
  cursor TEXT NOT NULL,
  last_polled_ms INTEGER NOT NULL,
  last_outcome TEXT NOT NULL,
  behind INTEGER,
  retry_at_ms INTEGER,
  PRIMARY KEY(source_id, resource)
);
`;

/** Bounded, payload-free view of one delivery (a published contract shape). */
export type { AutomationDeliveryRecord };

export type AutomationEpisodeRecord = Readonly<{
  ruleId: string;
  episodeId: string;
  episodeKey: string;
  state: AutomationEpisodeState;
  attemptCount: number;
  maxAttempts: number;
  openedAt: string;
  updatedAt: string;
  /** Its latest start failed before the Agent started; a retry is accepted. */
  startFailed?: true;
  /** Why, when the intent's reason says (see `START_FAILURES`). */
  startFailure?: AutomationStartFailure;
  /** The failed start's policy fingerprint, to tell whether the rule changed. */
  failedPolicyFingerprint?: string;
  /** The Task the failed start created, to tell whether it is still live. */
  failedTaskId?: string;
}>;

/** An intent's recorded reason, as the open episode reports it. */
const START_FAILURES: Readonly<Record<string, AutomationStartFailure>> = {
  agent_option_unsupported: 'agent-option-unsupported',
  agent_own_approval_required: 'agent-own-approval-required',
  task_not_canceled: 'task-not-canceled',
  'step-wait-limit': 'step-wait-limit',
  untrusted_marks_unavailable: 'untrusted-marks-unavailable',
  isolated_repair_not_started: 'repair-not-started',
};

/** An intent's recorded reason that its result is unknown, as shown. */
const UNKNOWN_RESULTS: Readonly<Record<string, AutomationUnknownResult>> = {
  isolated_repair_unconfirmed: 'repair-result-unknown',
  isolated_repair_owner_ended: 'repair-result-unknown',
};

/**
 * A poll source's progress: when it last polled (any outcome) and the
 * coverage cursor of its last complete or partial poll.
 */
export type AutomationPollState = Readonly<{
  sourceId: string;
  lastPolledAt: number;
  /** Absent until a complete or partial look. */
  cursorMs?: number;
  lastOutcome: AutomationPollOutcome;
}>;

export type RecordDeliveryInput = Readonly<{
  sourceId: string;
  /** `X-GitHub-Delivery` for a push; the semantic key for a polled event. */
  transportId: string;
  semanticKey: string;
  eventType: string;
  receivedAt: number;
  outcome: AutomationDeliveryOutcome;
  reason?: AutomationRefusalReason | AutomationSuppressionReason;
  ruleId?: string;
}>;

export type RecordDeliveryOutcome =
  | Readonly<{ kind: 'recorded'; deliveryKey: string }>
  | Readonly<{
      kind: 'duplicate';
      layer: 'transport' | 'semantic';
      deliveryKey: string;
    }>;

export type DeliveryUpdate = Readonly<{
  outcome: AutomationDeliveryOutcome;
  reason?: AutomationRefusalReason | AutomationSuppressionReason;
  ruleId?: string;
  episodeId?: string;
  taskId?: string;
  sessionId?: string;
}>;

export type OpenEpisodeOutcome = Readonly<{
  kind: 'opened' | 'existing';
  episode: AutomationEpisodeRecord;
}>;

export type ActionSettlement = Readonly<{
  state: 'completed' | 'failed' | 'indeterminate';
  now: number;
  taskId?: string;
  sessionId?: string;
}>;

export type ReceiptTransition = 'applied' | 'stale';

/**
 * One matched rule intake records a decision for (#4509). A `live`
 * candidate's decision follows from whether its intent was retained in the
 * same transaction; an `observe` candidate is evaluated against the ledger
 * without writing an episode, claim or intent.
 */
export type RuleDecisionCandidate = Readonly<{
  ruleId: string;
  ruleName: string;
  mode: 'observe' | 'live';
  actionKind: AutomationRuleDecision['actionKind'];
  projectId: string;
  agentId: string;
  episodeKey: string;
  episodeId: string;
  /**
   * The rule has an episode policy. Without one each delivery is its own
   * episode, so an `observe` rule keeps no open-episode marker for it.
   */
  keyedEpisode: boolean;
  maxStartsPerHour: number;
}>;

/** The capability to act for one episode. Only its holder may settle it. */
export interface AutomationActionReceipt {
  readonly claimId: string;
  readonly ruleId: string;
  readonly episodeId: string;
  readonly episodeKey: string;
  readonly deliveryKey: string;
  /** 1-based attempt this claim would consume. */
  readonly attempt: number;
  /** Persists that the effect may now happen; consumes the attempt. */
  beginInvocation(now: number): ReceiptTransition;
  /** Gives up a claim before invocation; consumes nothing. */
  release(): ReceiptTransition;
  settle(settlement: ActionSettlement): ReceiptTransition;
}

export type ClaimActionOutcome =
  | Readonly<{ kind: 'claimed'; receipt: AutomationActionReceipt }>
  | Readonly<{ kind: 'not-found' }>
  | Readonly<{
      kind: 'busy';
      /** Which admission limit held the claim (#4513); the claim may succeed later. */
      reason: Extract<
        AutomationSuppressionReason,
        | 'concurrency-limit'
        | 'rule-active-limit'
        | 'rate-limited'
        | 'episode-active'
      >;
    }>
  | Readonly<{ kind: 'exhausted' }>
  | Readonly<{ kind: 'indeterminate' }>;

/** Why `retryEpisode` refused, or the retained retry intent. */
export type RetryEpisodeOutcome =
  | Readonly<{ kind: 'retried'; intent: AutomationActionIntent }>
  | Readonly<{
      kind:
        | 'not-found'
        | 'not-exhausted'
        | 'indeterminate'
        | 'active'
        | 'no-intent'
        | 'stale'
        | 'policy-unavailable'
        | 'task-live';
    }>;

/** The current policy a retry adopts, or undefined when it may not act. */
export type RetryEpisodePolicy = (latest: AutomationActionIntent) =>
  | Readonly<{
      policyFingerprint: string;
      authorityFingerprint: string;
      action: AutomationActionIntent['action'];
    }>
  | undefined;

/** What recording a person's choice at a step's question did (#5869). */
export type AnswerStepOutcome =
  | Readonly<{
      kind: 'answered';
      intent: AutomationActionIntent;
      choice: AutomationStepChoice;
      /** The same choice was already recorded; nothing was written. */
      repeated?: true;
    }>
  | Readonly<{
      kind:
        | 'not-found'
        /** The run is not waiting: it ended, was revoked or has moved on. */
        | 'not-waiting'
        /** A person took over the chat; the run no longer acts. */
        | 'taken-over'
        /**
         * The answer names a wait that is not the run's open one (an earlier
         * question's delayed retry or stale click). Nothing was written.
         */
        | 'stale-wait'
        /** A different choice is already recorded for this wait. */
        | 'already-answered'
        | 'unknown-choice'
        | 'reviewer-required'
        /** Nobody answered within the wait ceiling. */
        | 'expired';
    }>;

/**
 * What the answer route's caller is told (#5869): the applied choice, or
 * why nothing was recorded.
 */
export type AutomationStepAnswerOutcome =
  | Readonly<{ kind: 'answered'; result: AutomationStepAnswerResult }>
  | Readonly<{
      kind:
        | Exclude<AnswerStepOutcome['kind'], 'answered'>
        /** The `githubAutomationTasks` setting is off. */
        | 'preview-disabled'
        /** Authority could not be checked; nothing was recorded. */
        | 'unavailable';
    }>;

/** What resuming a waiting run did (#5869). */
export type ResumeStepOutcome =
  | Readonly<{ kind: 'resumed'; intent: AutomationActionIntent }>
  /** A concurrency limit holds it; it stays waiting, answered. */
  | Readonly<{
      kind: 'busy';
      reason: 'concurrency-limit' | 'rule-active-limit';
    }>
  /**
   * Not waiting with a recorded `continue`, or waiting at another wait than
   * the one named: nothing was changed.
   */
  | Readonly<{ kind: 'stale' }>
  /**
   * The wait passed its ceiling before this resume: nothing was changed,
   * and the caller ends the run as an expired wait.
   */
  | Readonly<{ kind: 'expired' }>;

type TaskObservation = {
  closedEpisodeId?: string | null;
  ruleId: string;
  episodeKey: string;
  taskId: string;
  url: string;
  label: string;
};

/**
 * How a failed look is stored beyond the published outcome: `not_found`,
 * GitHub answered 404 (no such repository, or the credential cannot see
 * it); `credential_unresolved`, the source's credential binding could not
 * be resolved, so no request was sent.
 */
type FailedLookOutcome = 'not_found' | 'credential_unresolved';

/** The workflow-run stream's stored outcome. */
export type WorkflowPollOutcome = AutomationPollOutcome | FailedLookOutcome;

/**
 * A new-item stream's last look: Telltale's step outcome; `not_yet` when
 * Station stopped before an item dated after its own clock; `clock_behind`
 * when it refused one dated beyond the tolerated skew; `rate_limited`,
 * `forbidden` or `not_found` when the look failed on a 403, 404 or 429 that
 * Station's own fetch wrapper told apart (Telltale answers each
 * `unavailable`); `credential_unresolved` when no request was sent.
 */
export type CreatedPollOutcome =
  | GitHubCreatedPollStep['outcome']
  | 'not_yet'
  | 'clock_behind'
  | 'rate_limited'
  | 'forbidden'
  | FailedLookOutcome;

type CreatedPollState = Readonly<{
  cursor: GitHubCreatedPollCursor | undefined;
  lastPolledAt: number;
  lastOutcome: CreatedPollOutcome;
  /** Telltale's count of numbers still to classify, on a `partial` look. */
  behind?: number;
  /** On a `rate_limited` look: when GitHub said the allowance returns. */
  retryAt?: number;
}>;

const POLL_SEVERITY: Readonly<Record<AutomationPollOutcome, number>> = {
  unavailable: 3,
  unauthorized: 2,
  partial: 1,
  ok: 0,
};

/** A new-item stream's stored outcome as a published outcome and reason. */
function createdPollRecord(outcome: string): {
  lastOutcome: AutomationPollOutcome;
  reason?: AutomationPollStreamReason;
} {
  switch (outcome) {
    case 'ok':
      return { lastOutcome: 'ok' };
    case 'partial':
      return { lastOutcome: 'partial', reason: 'incomplete' };
    case 'not_yet':
    case 'clock_behind':
      return { lastOutcome: 'partial', reason: outcome };
    case 'unauthorized':
    case 'credential_unresolved':
      return { lastOutcome: 'unauthorized', reason: outcome };
    case 'invalid_cursor':
    case 'repository_changed':
    case 'rate_limited':
    case 'forbidden':
    case 'not_found':
      return { lastOutcome: 'unavailable', reason: outcome };
    default:
      return { lastOutcome: 'unavailable', reason: 'unavailable' };
  }
}

/** The workflow-run stream's stored outcome as a published outcome and reason. */
function workflowPollRecord(outcome: string): {
  lastOutcome: AutomationPollOutcome;
  reason?: AutomationPollStreamReason;
} {
  switch (outcome) {
    case 'ok':
      return { lastOutcome: 'ok' };
    case 'partial':
      return { lastOutcome: 'partial', reason: 'incomplete' };
    case 'unauthorized':
    case 'credential_unresolved':
      return { lastOutcome: 'unauthorized', reason: outcome };
    case 'not_found':
      return { lastOutcome: 'unavailable', reason: outcome };
    default:
      return { lastOutcome: 'unavailable', reason: 'unavailable' };
  }
}

type CreatedPollStream = Readonly<{
  sourceId: string;
  resource: GitHubCreatedResource;
}>;

/** Use the same wall budget for a read-only projection and the eventual amendment. */
export function amendedDeadline(
  current: AutomationActionIntent,
  action: AutomationActionIntent['action'],
) {
  return current.deadlineAt !== undefined && !current.personTakeoverAt
    ? current.deadlineAt -
        current.action.budget.maxWallRuntimeMs +
        action.budget.maxWallRuntimeMs
    : undefined;
}

export type ThreadCloseNotice = Readonly<{
  ruleId: string;
  episodeKey: string;
  threadId: string;
  message: string;
}>;

export type RetainedThreadCloseNotice = ThreadCloseNotice &
  Readonly<{
    deliveryKey: string;
    episodeId: string;
  }>;

export interface AutomationLedger {
  listTaskObservations(): (TaskObservation & { deliveryKey: string })[];
  listPriorEpisodeTasks(
    intent: AutomationActionIntent,
  ): { taskId: string; createdAt: string }[];
  settleTaskObservation(deliveryKey: string, ruleId: string): void;
  listThreadCloseNotices(): RetainedThreadCloseNotice[];
  settleThreadCloseNotice(deliveryKey: string, ruleId: string): void;
  recordIntake(input: {
    delivery: RecordDeliveryInput;
    openings: readonly OpenEpisodeInput[];
    closings: readonly { ruleId: string; episodeKey: string }[];
    intents?: readonly Omit<
      AutomationActionIntent,
      'deliveryKey' | 'state' | 'createdAt' | 'updatedAt'
    >[];
    decisions?: readonly RuleDecisionCandidate[];
    taskObservations?: readonly TaskObservation[];
    threadCloseNotices?: readonly ThreadCloseNotice[];
    now: number;
  }): {
    recorded: RecordDeliveryOutcome;
    openedEpisodeIds: string[];
    closedEpisodeIds: string[];
  };
  readIntent(intentId: string): AutomationActionIntent | undefined;
  /** Read-only batch for Inbox routing. Unlike the tick, never reconciles claims. */
  waitingIntents(): AutomationActionIntent[];
  /** The latest intent for this Task, or the intent for its exact session. */
  intentForTask(
    taskId: string,
    sessionId?: string,
    excludeIntentId?: string,
  ): AutomationActionIntent | undefined;
  /**
   * The intents a tick looks at. Three scans, each with its own bound, so
   * none can crowd out another (#5869): work in flight (`invoking`, `queued`,
   * `running`, and `indeterminate` runs that still hold a slot), runs
   * waiting for a person, and pending intents.
   *
   * `scope` names what the caller can act on, and is applied in the query,
   * before any limit: rows it would only skip never take a place. `actionKind`
   * keeps one consumer's intents out of the other's scan; `steppedPending:
   * false` leaves out pending stepped intents (held while their preview is
   * off). The pending scan is also fair between rules: it reads the oldest
   * pending intent of every rule, then every rule's second oldest, and so
   * on, up to `maxRules` rows. So one rule's backlog cannot hide another
   * rule's work, and every rule's oldest is always read.
   */
  listActionIntents(
    scope?: Readonly<{
      actionKind?: AutomationActionIntent['action']['kind'];
      actionKinds?: readonly AutomationActionIntent['action']['kind'][];
      steppedPending?: boolean;
      newItemPending?: boolean;
    }>,
  ): AutomationActionIntent[];
  /**
   * #5869: an `indeterminate` run stops holding an execution slot. The
   * caller has established, from durable facts, that nothing of it is
   * running or queued. The run stays `indeterminate`: fenced against replay
   * as before. Returns whether it applied.
   */
  releaseIndeterminateSlot(intentId: string, now: number): boolean;
  /**
   * Records why a pending intent's claim was held (#4513): its delivery row
   * becomes `suppressed(reason)` while the delivery is still `matched` or
   * `suppressed`. A row that already started, failed or was refused is left
   * alone. The intent itself stays pending.
   */
  recordSuppression(
    intentId: string,
    reason: AutomationSuppressionReason,
    now: number,
  ): void;
  /**
   * Claims a pending intent's action under the global and per-rule limits,
   * or records why it was held (#4513): a busy claim records
   * `suppressed(reason)` and the intent keeps waiting; an exhausted or
   * indeterminate episode refuses the intent with that reason. Both action
   * consumers start work only through this.
   */
  claimIntent(
    intent: AutomationActionIntent,
    input: Readonly<{ now: number; maxStartsPerHour: number }>,
  ): AutomationActionReceipt | undefined;
  /**
   * Operator `retry-episode` (#4513): an exhausted episode is allowed exactly
   * one more attempt, and a new pending intent for that attempt is retained
   * under `policy` (the current rule, never the old snapshot). Refused for an
   * indeterminate episode (its earlier effect is unknown), an episode with
   * live work, a stale event, or a rule that may not act now. Also refused
   * (`task-live`) while the Task its failed start created is still live:
   * `taskLive` reads that Task's current status inside this transaction.
   */
  retryEpisode(input: {
    ruleId: string;
    episodeId: string;
    now: number;
    policy: RetryEpisodePolicy;
    taskLive: (taskId: string) => boolean;
  }): RetryEpisodeOutcome;
  updateIntent(
    intentId: string,
    update: Partial<
      Pick<
        AutomationActionIntent,
        | 'state'
        | 'taskId'
        | 'taskCreatedAt'
        | 'sessionId'
        | 'conversationId'
        | 'turnId'
        | 'deadlineAt'
        | 'reason'
        | 'mandate'
        | 'revocation'
        | 'personTakeoverAt'
        | 'firstTurnId'
        | 'stepEngine'
      >
    >,
    now: number,
  ): void;
  /**
   * #5869: a stepped run's step `stepIndex` ended, so it now waits for a
   * person. Applies only to a `queued` or `running` intent at that step
   * whose step asks; anything else returns undefined and writes nothing.
   * The wait gets a new opaque id. Repeating it for a wait already open
   * returns that wait unchanged, id included.
   */
  enterStepWait(
    intentId: string,
    stepIndex: number,
    now: number,
  ): AutomationActionIntent | undefined;
  /**
   * #5869: records a person's choice on the open wait. This row is the only
   * thing that admits the next step; Task memory never does. The answer
   * names the wait it answers, compared here, inside the transaction: one
   * for any other wait is `stale-wait` and writes nothing. Refused once the
   * run is revoked, taken over, ended, or past `stepWaitCeilingMs`.
   */
  answerStep(
    intentId: string,
    answer: Readonly<{ waitId: string; choiceId: string; principalId: string }>,
    now: number,
  ): AnswerStepOutcome;
  /**
   * #5869: moves a waiting run with a recorded `continue` to its next step
   * (`queued`), under the global and per-rule concurrency limits a start
   * takes. The wall deadline moves later by the time waited, so waiting is
   * not working time. Inside the same transaction it rechecks the wait it
   * is asked about (`waitId`, when given) and that wait's ceiling: an
   * answer given in time does not let a later resume queue a turn. Given a
   * clock for `now`, it is read inside the transaction, once the write lock
   * is held, and that one time judges the ceiling and is written: waiting
   * for another writer cannot carry a resume past the ceiling.
   */
  resumeStep(
    intentId: string,
    now: number | (() => number),
    waitId?: string,
  ): ResumeStepOutcome;
  /**
   * #5869: ends a waiting run (a `stop` choice, the wait ceiling, a
   * revocation, a takeover, an engine that may no longer run it). Applies only while
   * `waiting`; returns whether it did. An answer recorded on the wait is
   * moved to `stepAnswers` in this same transaction (wait id, choice, who,
   * when), so the settled row keeps what the person chose.
   */
  endStepWait(
    intentId: string,
    end: Readonly<{
      state: 'completed' | 'failed' | 'stopped';
      reason: string;
    }>,
    now: number,
  ): boolean;
  /**
   * Adopts an amendment (#4511): the intent's action and fingerprint move to
   * the new version and the amendment is listed. Its mandate never changes.
   */
  amendIntent(
    intentId: string,
    amendment: Readonly<{
      action: AutomationActionIntent['action'];
      policyFingerprint: string;
      changed: AutomationAmendment['changed'];
    }>,
    now: number,
  ): AutomationActionIntent;
  recordDelivery(input: RecordDeliveryInput): RecordDeliveryOutcome;
  updateDelivery(deliveryKey: string, update: DeliveryUpdate): boolean;
  listDeliveries(limit?: number): AutomationDeliveryRecord[];
  openEpisode(input: OpenEpisodeInput): OpenEpisodeOutcome;
  closeEpisode(input: {
    episodeKey: string;
    now: number;
  }): AutomationEpisodeRecord | undefined;
  /** The current unclosed episode for a key. */
  episode(episodeKey: string): AutomationEpisodeRecord | undefined;
  /** Newest first, at most `limit` (default 100, ceiling 1,000). */
  listEpisodes(limit?: number): AutomationEpisodeRecord[];
  /** Unclosed episodes (open, exhausted, indeterminate), newest first. */
  listOpenEpisodes(limit?: number): AutomationEpisodeRecord[];
  claimAction(input: {
    episodeKey: string;
    deliveryKey: string;
    now: number;
    maxStartsPerHour?: number;
    maxConcurrentActions?: number;
    expectedEpisodeId?: string;
  }): ClaimActionOutcome;
  listPolls(): AutomationPollRecord[];
  pollState(sourceId: string): AutomationPollState | undefined;
  createdPollState(stream: CreatedPollStream): CreatedPollState | undefined;
  retainCreatedPollStreams(armed: readonly CreatedPollStream[]): void;
  /**
   * Drops one stopped new-item stream's cursor (`invalid_cursor` or
   * `repository_changed`), so its next look takes a new baseline and
   * nothing opened before it starts a run. Returns false, changing nothing,
   * when the stream has no row or has not stopped.
   */
  resetStoppedCreatedPoll(stream: CreatedPollStream): boolean;
  commitCreatedPoll<T>(
    stream: CreatedPollStream,
    state: CreatedPollState,
    work: () => T,
  ): T;
  /**
   * Records one poll attempt. Complete and partial looks can move the cursor
   * forward.
   */
  recordPoll(input: {
    sourceId: string;
    polledAt: number;
    outcome: WorkflowPollOutcome;
    cursorMs?: number;
  }): void;
  close(): void;
}

export type OpenEpisodeInput = Readonly<{
  ruleId: string;
  episodeKey: string;
  episodeId: string;
  maxAttempts: number;
  now: number;
  /**
   * For a rule without an episode policy: the episode exists only to fence
   * one delivery's action, so it closes as soon as that action settles.
   * A keyed episode stays open or exhausted until its `closeOn` event, so a
   * recurring failure keeps suppressing new starts (design section 5).
   */
  perDelivery?: boolean;
}>;

/** Rows each retention pass may delete, so one write never does unbounded work. */
const PRUNE_BATCH = 64;

/**
 * #4511/#4513 additive migration, idempotent. `retry` lets an operator's
 * `retry-episode` retain a second intent for the same episode (the old
 * `(rule_id, episode_id)` uniqueness becomes `(rule_id, episode_id, retry)`),
 * and `task_id` lets the Task read API find the intent bound to a Task.
 *
 * Downgrade: an older Station re-creates its `(rule_id, episode_id)` unique
 * index on open. Once an episode has been retried that fails, so the older
 * ledger refuses to open and reads as `policy_unavailable`: it fails closed.
 */
function migrateIntentColumns(db: {
  exec(sql: string): void;
  prepare(sql: string): { all: (...args: unknown[]) => unknown[] };
}): void {
  const columns = new Set(
    (
      db.prepare('PRAGMA table_info(automation_action_intents)').all() as {
        name: string;
      }[]
    ).map((column) => column.name),
  );
  if (!columns.has('retry'))
    db.exec(
      'ALTER TABLE automation_action_intents ADD COLUMN retry INTEGER NOT NULL DEFAULT 0',
    );
  if (!columns.has('task_id')) {
    db.exec('ALTER TABLE automation_action_intents ADD COLUMN task_id TEXT');
    db.exec(
      "UPDATE automation_action_intents SET task_id = json_extract(body, '$.taskId') WHERE task_id IS NULL",
    );
  }
  db.exec(`DROP INDEX IF EXISTS automation_action_intents_episode;
CREATE UNIQUE INDEX IF NOT EXISTS automation_action_intents_episode_retry
  ON automation_action_intents(rule_id, episode_id, retry);
CREATE INDEX IF NOT EXISTS automation_action_intents_task
  ON automation_action_intents(task_id) WHERE task_id IS NOT NULL;`);
}

/**
 * #5869 additive migration, idempotent: when a rate-limited new item stream
 * may look again. An older Station names its poll columns, so it ignores it.
 */
function migrateCreatedPollColumns(db: {
  exec(sql: string): void;
  prepare(sql: string): { all: (...args: unknown[]) => unknown[] };
}): void {
  const columns = new Set(
    (
      db
        .prepare('PRAGMA table_info(automation_created_poll_cursors)')
        .all() as { name: string }[]
    ).map((column) => column.name),
  );
  if (!columns.has('retry_at_ms'))
    db.exec(
      'ALTER TABLE automation_created_poll_cursors ADD COLUMN retry_at_ms INTEGER',
    );
}

/**
 * The delivery row an intent's terminal transition writes (#4513). A refusal
 * keeps its specific reason: `policy_changed` is never reported as
 * `policy_unavailable`, and a suppression reason makes the row `suppressed`.
 */
function deliveryEffect(
  state: 'refused' | 'failed' | 'stopped' | 'indeterminate',
  reason: string | undefined,
): {
  outcome: AutomationDeliveryOutcome;
  reason:
    | AutomationRefusalReason
    | AutomationSuppressionReason
    | AutomationStartFailure
    | AutomationUnknownResult
    | null;
} {
  // A failed start says why when its reason is one a person can act on.
  if (state === 'failed')
    return { outcome: state, reason: START_FAILURES[reason ?? ''] ?? null };
  if (state === 'indeterminate')
    return { outcome: state, reason: UNKNOWN_RESULTS[reason ?? ''] ?? null };
  if (state !== 'refused') return { outcome: state, reason: null };
  if ((AUTOMATION_SUPPRESSION_REASONS as readonly unknown[]).includes(reason))
    return {
      outcome: 'suppressed',
      reason: reason as AutomationSuppressionReason,
    };
  if ((AUTOMATION_REFUSAL_REASONS as readonly unknown[]).includes(reason))
    return { outcome: 'refused', reason: reason as AutomationRefusalReason };
  return { outcome: 'refused', reason: 'admission_refused' };
}

/**
 * Intent states that have not reached a terminal outcome. `waiting` (#5869)
 * is live: it holds its episode. It is deliberately absent from the
 * concurrency counts (`queued`, `running`, `indeterminate`): a run waiting
 * for a person holds no slot, and takes one again when it resumes.
 */
const LIVE_INTENT_STATES_SQL =
  "('pending','invoking','queued','running','waiting','indeterminate')";

/** Rows each of a tick's scans reads (see `listActionIntents`). */
const ACTION_SCAN_LIMIT = 200;

/**
 * Which intents hold an execution slot. An `indeterminate` run holds one
 * until the runtime releases it (`releaseIndeterminateSlot`): its outcome is
 * unknown and it is never replayed, but once its Session is quiescent
 * nothing of it is running, so it must not keep other work out for ever.
 */
const HOLDS_SLOT_SQL =
  "(state IN ('queued', 'running') OR (state = 'indeterminate' AND json_extract(body, '$.slotReleasedAt') IS NULL))";

const SEMANTIC_OUTCOMES_SQL = AUTOMATION_SEMANTIC_DEDUPE_OUTCOMES.map(
  (outcome) => `'${outcome}'`,
).join(', ');

/** Creates the file 0600 before SQLite does, so it is never briefly wider. */
function createPrivateFile(path: string): void {
  if (existsSync(path)) return;
  closeSync(
    openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    ),
  );
}

function tightenIfPresent(path: string): void {
  if (existsSync(path)) chmodSync(path, 0o600);
}

type ProcessIdentity = {
  exact(pid: number): { start: string } | null;
  probe(
    pid: number,
  ):
    | { state: 'dead' }
    | { state: 'unavailable' }
    | { state: 'exact'; identity: { pid: number; start: string } };
};

export interface AutomationLedgerOptions {
  /** Defaults to `<STATION_HOME>/automation`. */
  directory?: string;
  busyTimeoutMs?: number;
  /** Test seam for foreign-process liveness. */
  processIdentity?: ProcessIdentity;
  /** Test seam; production uses `AUTOMATION_EXECUTION_LIMITS`. */
  maxRetainedDeliveries?: number;
}

interface ClaimRow {
  claim_id: string;
  episode_key: string;
  rule_id: string;
  episode_id: string;
  delivery_key: string;
  attempt: number;
  invocation_started: number;
  owner_id: string;
  owner_pid: number;
  owner_birth: string | null;
}

interface EpisodeRow {
  rule_id: string;
  episode_id: string;
  episode_key: string;
  state: AutomationEpisodeState;
  attempt_count: number;
  max_attempts: number;
  opened_ms: number;
  updated_ms: number;
}

interface PollStateRow {
  source_id: string;
  last_polled_ms: number;
  cursor_ms: number | null;
  last_outcome: string;
}

interface DeliveryRow {
  dedupe_key: string;
  source_id: string;
  semantic_key: string;
  event_type: string;
  received_ms: number;
  updated_ms: number;
  outcome: AutomationDeliveryOutcome;
  reason: string | null;
  rule_id: string | null;
  episode_id: string | null;
  task_id: string | null;
  session_id: string | null;
}

/** sha256 over an unambiguous encoding of the source and transport ids. */
export function automationDeliveryKey(
  sourceId: string,
  transportId: string,
): string {
  return createHash('sha256')
    .update(JSON.stringify([sourceId, transportId]))
    .digest('hex');
}

export function createAutomationLedger(
  options: AutomationLedgerOptions = {},
): AutomationLedger {
  return new SqliteAutomationLedger(options);
}

/**
 * One lazily opened ledger shared by a process's poller and read routes, so
 * a Station with no Automation activity never creates the database.
 */
export class SharedAutomationLedger {
  private ledger: AutomationLedger | undefined;

  constructor(
    private readonly open: () => AutomationLedger = () =>
      createAutomationLedger(),
    private readonly storageExists?: () => boolean,
  ) {}

  /** Throws {@link AutomationPolicyUnavailableError} when it cannot open. */
  get(): AutomationLedger {
    this.ledger ??= this.open();
    return this.ledger;
  }

  /** Restore an existing journal without allocating a disabled feature's storage. */
  getExisting(): AutomationLedger | undefined {
    return this.ledger ?? (this.storageExists?.() ? this.get() : undefined);
  }

  close(): void {
    const ledger = this.ledger;
    this.ledger = undefined;
    ledger?.close();
  }
}

const iso = (ms: number) => new Date(ms).toISOString();

function episodeFromRow(row: EpisodeRow): AutomationEpisodeRecord {
  return {
    ruleId: row.rule_id,
    episodeId: row.episode_id,
    episodeKey: row.episode_key,
    state: row.state,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    openedAt: iso(row.opened_ms),
    updatedAt: iso(row.updated_ms),
  };
}

function deliveryFromRow(row: DeliveryRow): AutomationDeliveryRecord {
  return {
    deliveryKey: row.dedupe_key,
    sourceId: row.source_id,
    semanticKey: row.semantic_key,
    eventType: row.event_type,
    receivedAt: iso(row.received_ms),
    updatedAt: iso(row.updated_ms),
    outcome: row.outcome,
    ...(row.reason
      ? {
          reason: row.reason as NonNullable<AutomationDeliveryRecord['reason']>,
        }
      : {}),
    ...(row.rule_id ? { ruleId: row.rule_id } : {}),
    ...(row.episode_id ? { episodeId: row.episode_id } : {}),
    ...(row.task_id ? { taskId: row.task_id } : {}),
    ...(row.session_id ? { sessionId: row.session_id } : {}),
  };
}

type RuleDecision = Readonly<{
  outcome: AutomationRuleDecisionOutcome;
  reason?: AutomationSuppressionReason;
}>;

interface RuleDecisionRow {
  delivery_key: string;
  rule_id: string;
  rule_name: string;
  mode: AutomationRuleDecision['mode'];
  outcome: AutomationRuleDecisionOutcome;
  reason: string | null;
  action_kind: AutomationRuleDecision['actionKind'];
  project_id: string;
  agent_id: string;
  episode_id: string;
  decided_ms: number;
}

function ruleDecisionFromRow(row: RuleDecisionRow): AutomationRuleDecision {
  return {
    ruleId: row.rule_id,
    ruleName: row.rule_name,
    mode: row.mode,
    outcome: row.outcome,
    ...(row.reason
      ? { reason: row.reason as AutomationSuppressionReason }
      : {}),
    actionKind: row.action_kind,
    projectId: row.project_id,
    agentId: row.agent_id,
    episodeId: row.episode_id,
    decidedAt: iso(row.decided_ms),
  };
}

/** Why an existing unclosed episode keeps a new event from starting. */
function episodeSuppression(row: EpisodeRow): AutomationSuppressionReason {
  if (row.state === 'indeterminate') return 'episode-indeterminate';
  if (row.state === 'exhausted' || row.attempt_count >= row.max_attempts)
    return 'episode-exhausted';
  return 'episode-active';
}

/** Settled action state -> the delivery outcome that caused it. */
const SETTLED_DELIVERY_OUTCOME = {
  completed: 'started',
  failed: 'failed',
  indeterminate: 'indeterminate',
} as const satisfies Record<
  ActionSettlement['state'],
  AutomationDeliveryOutcome
>;

class SqliteAutomationLedger implements AutomationLedger {
  private readonly db: InstanceType<typeof DatabaseSync>;
  private readonly owner: { id: string; pid: number; birth?: string };
  private readonly identity: ProcessIdentity;
  private readonly maxRetainedDeliveries: number;

  constructor(options: AutomationLedgerOptions) {
    const directory = options.directory ?? join(resolveHomeDir(), 'automation');
    this.identity = options.processIdentity ?? {
      exact: exactProcessIdentity,
      probe: probeExactProcessIdentity,
    };
    const cap =
      options.maxRetainedDeliveries ??
      AUTOMATION_EXECUTION_LIMITS.maxRetainedDeliveries;
    if (!Number.isInteger(cap) || cap < 1) {
      throw new RangeError('maxRetainedDeliveries must be a positive integer');
    }
    this.maxRetainedDeliveries = cap;
    const exact = this.identity.exact(process.pid);
    this.owner = {
      id: randomUUID(),
      pid: process.pid,
      ...(exact ? { birth: exact.start } : {}),
    };
    const databasePath = join(directory, 'automation.sqlite');
    try {
      if (!existsSync(directory)) {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
      }
      const stat = lstatSync(directory);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error('automation ledger directory must be a real directory');
      }
      if (
        existsSync(databasePath) &&
        lstatSync(databasePath).isSymbolicLink()
      ) {
        throw new Error('automation ledger database must not be a symlink');
      }
      createPrivateFile(databasePath);
      tightenIfPresent(databasePath);
    } catch (error) {
      throw new AutomationPolicyUnavailableError('ledger path unsafe', {
        cause: error,
      });
    }
    const busyTimeoutMs = options.busyTimeoutMs ?? SQLITE_BUSY_TIMEOUT_MS;
    let db: InstanceType<typeof DatabaseSync>;
    try {
      db = new DatabaseSync(databasePath, { timeout: busyTimeoutMs });
    } catch (error) {
      throw new AutomationPolicyUnavailableError('ledger unopenable', {
        cause: error,
      });
    }
    this.db = db;
    try {
      const integrity = checkSqliteIntegrity(db);
      if (integrity.kind !== 'ok') {
        throw new Error(`ledger integrity ${integrity.kind}`);
      }
      db.exec(
        `PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyTimeoutMs))}`,
      );
      applyWalJournalMode(db, {
        store: 'automation ledger',
        onUnavailable: 'throw',
      });
      db.exec(SCHEMA);
      migrateIntentColumns(db);
      migrateCreatedPollColumns(db);
      // SQLite creates -wal/-shm with the database's mode; tighten anyway in
      // case they predate it.
      tightenIfPresent(`${databasePath}-wal`);
      tightenIfPresent(`${databasePath}-shm`);
    } catch (error) {
      try {
        db.close();
      } catch {
        // The initialization failure remains authoritative.
      }
      throw new AutomationPolicyUnavailableError('ledger unavailable', {
        cause: error,
      });
    }
    LIVE_OWNER_IDS.add(this.owner.id);
  }

  close(): void {
    LIVE_OWNER_IDS.delete(this.owner.id);
    this.db.close();
  }

  recordIntake(input: {
    delivery: RecordDeliveryInput;
    openings: readonly OpenEpisodeInput[];
    closings: readonly { ruleId: string; episodeKey: string }[];
    intents?: readonly Omit<
      AutomationActionIntent,
      'deliveryKey' | 'state' | 'createdAt' | 'updatedAt'
    >[];
    decisions?: readonly RuleDecisionCandidate[];
    taskObservations?: readonly TaskObservation[];
    threadCloseNotices?: readonly ThreadCloseNotice[];
    now: number;
  }) {
    return this.transaction(() => {
      const recorded = this.recordDelivery(input.delivery);
      const openedEpisodeIds: string[] = [];
      const closedEpisodeIds: string[] = [];
      if (recorded.kind === 'duplicate')
        return { recorded, openedEpisodeIds, closedEpisodeIds };
      const closedEpisodes = new Map<string, string>();
      let closedForRow: { ruleId: string; episodeId: string } | undefined;
      for (const closing of input.closings)
        this.db
          .prepare(
            'DELETE FROM automation_observe_episodes WHERE episode_key = ?',
          )
          .run(closing.episodeKey);
      for (const closing of input.closings) {
        const closed = this.closeEpisode({
          episodeKey: closing.episodeKey,
          now: input.now,
        });
        if (closed) {
          closedEpisodes.set(closing.episodeKey, closed.episodeId);
          closedEpisodeIds.push(closed.episodeId);
          closedForRow ??= {
            ruleId: closing.ruleId,
            episodeId: closed.episodeId,
          };
        }
      }
      for (const observation of input.taskObservations ?? []) {
        const closedEpisodeId =
          observation.label === 'Recovered'
            ? closedEpisodes.get(observation.episodeKey)
            : undefined;
        if (observation.label === 'Recovered' && !closedEpisodeId) continue;
        this.db
          .prepare(
            'INSERT INTO automation_task_observations (delivery_key, rule_id, episode_key, task_id, url, label, received_ms, closed_episode_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            recorded.deliveryKey,
            observation.ruleId,
            observation.episodeKey,
            observation.taskId,
            observation.url,
            observation.label,
            input.now,
            closedEpisodeId ?? null,
          );
      }
      for (const notice of input.threadCloseNotices ?? []) {
        const closedEpisodeId = closedEpisodes.get(notice.episodeKey);
        if (!closedEpisodeId) continue;
        this.db
          .prepare(
            'INSERT OR IGNORE INTO automation_thread_close_notices (delivery_key, rule_id, episode_key, episode_id, thread_id, message, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            recorded.deliveryKey,
            notice.ruleId,
            notice.episodeKey,
            closedEpisodeId,
            notice.threadId,
            notice.message.replaceAll('{{episodeId}}', closedEpisodeId),
            input.now,
          );
      }
      let firstEpisodeId: string | undefined;
      for (const opening of input.openings) {
        const opened = this.openEpisode(opening);
        if (opening.ruleId === input.delivery.ruleId)
          firstEpisodeId = opened.episode.episodeId;
        if (opened.kind === 'opened')
          openedEpisodeIds.push(opened.episode.episodeId);
      }
      if (
        firstEpisodeId ||
        (closedForRow && input.delivery.outcome !== 'matched')
      )
        this.updateDelivery(recorded.deliveryKey, {
          outcome: input.delivery.outcome,
          ...(firstEpisodeId ? { episodeId: firstEpisodeId } : closedForRow),
        });
      for (const candidate of input.intents ?? []) {
        const episode = this.unclosedEpisode(candidate.episodeKey);
        if (
          !episode ||
          episode.rule_id !== candidate.ruleId ||
          episode.episode_id !== candidate.episodeId
        )
          continue;
        const existing = this.db
          .prepare(
            'SELECT 1 FROM automation_action_intents WHERE rule_id = ? AND episode_id = ?',
          )
          .get(candidate.ruleId, candidate.episodeId);
        if (existing) continue;
        const size = this.db
          .prepare('SELECT COUNT(*) AS count FROM automation_action_intents')
          .get() as { count: number };
        if (size.count >= AUTOMATION_EXECUTION_LIMITS.maxRetainedDeliveries)
          throw new AutomationPolicyUnavailableError(
            'Automation intent capacity reached',
          );
        const intent = decodeAutomationActionIntent(
          JSON.stringify({
            ...candidate,
            deliveryKey: recorded.deliveryKey,
            state: 'pending',
            createdAt: input.now,
            updatedAt: input.now,
          }),
        );
        this.db
          .prepare(
            'INSERT INTO automation_action_intents (intent_id, episode_key, source_id, rule_id, episode_id, delivery_key, state, created_ms, updated_ms, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            intent.intentId,
            intent.episodeKey,
            intent.sourceId,
            intent.ruleId,
            intent.episodeId,
            intent.deliveryKey,
            intent.state,
            input.now,
            input.now,
            JSON.stringify(intent),
          );
      }
      for (const candidate of input.decisions ?? []) {
        const decision =
          candidate.mode === 'live'
            ? this.liveDecision(candidate, recorded.deliveryKey)
            : this.observeDecision(candidate, input.now);
        this.db
          .prepare(
            `INSERT INTO automation_rule_decisions
               (delivery_key, rule_id, rule_name, mode, outcome, reason,
                action_kind, project_id, agent_id, episode_id, decided_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            recorded.deliveryKey,
            candidate.ruleId,
            candidate.ruleName,
            candidate.mode,
            decision.outcome,
            decision.reason ?? null,
            candidate.actionKind,
            candidate.projectId,
            candidate.agentId,
            candidate.episodeId,
            input.now,
          );
      }
      return { recorded, openedEpisodeIds, closedEpisodeIds };
    });
  }

  /** A live rule's decision is whether this delivery retained its intent. */
  private liveDecision(
    candidate: RuleDecisionCandidate,
    deliveryKey: string,
  ): RuleDecision {
    const intent = this.db
      .prepare(
        'SELECT delivery_key FROM automation_action_intents WHERE rule_id = ? AND episode_id = ? AND retry = 0',
      )
      .get(candidate.ruleId, candidate.episodeId) as
      | { delivery_key: string }
      | undefined;
    if (intent?.delivery_key === deliveryKey)
      return { outcome: 'intent-retained' };
    const episode = this.unclosedEpisode(candidate.episodeKey);
    return {
      outcome: 'suppressed',
      reason: episode ? episodeSuppression(episode) : 'episode-active',
    };
  }

  /**
   * Evaluates an observe rule against current ledger state, writing nothing
   * but its own open-episode marker. The episode is checked first, unlike
   * `claimAction` (concurrency, the rule's active limit, hourly starts, then
   * episode state). A live event in an already-open episode never retains an
   * intent at intake, so that is the first thing that would stop it.
   *
   * Concurrency and the active limit read live claims and intents only. The
   * rule's would-starts never count as active, so this does not model what
   * the rule itself would be running had it been live. Hourly starts count
   * the rule's invoked live intents plus its earlier `would-start` decisions.
   */
  private observeDecision(
    candidate: RuleDecisionCandidate,
    now: number,
  ): RuleDecision {
    const limits = AUTOMATION_EXECUTION_LIMITS;
    const episode = this.unclosedEpisode(candidate.episodeKey);
    if (episode)
      return { outcome: 'suppressed', reason: episodeSuppression(episode) };
    if (
      candidate.keyedEpisode &&
      this.db
        .prepare(
          'SELECT 1 FROM automation_observe_episodes WHERE episode_key = ?',
        )
        .get(candidate.episodeKey)
    )
      return { outcome: 'suppressed', reason: 'episode-active' };
    const count = (sql: string, ...args: unknown[]) =>
      (this.db.prepare(sql).get(...args) as { count: number }).count;
    const claims = count(
      'SELECT COUNT(*) AS count FROM automation_action_claims',
    );
    const active = count(
      `SELECT COUNT(*) AS count FROM automation_action_intents WHERE ${HOLDS_SLOT_SQL}`,
    );
    if (claims + active >= limits.maxConcurrentActions)
      return { outcome: 'suppressed', reason: 'concurrency-limit' };
    const ruleActive =
      count(
        `SELECT COUNT(*) AS count FROM automation_action_intents WHERE rule_id = ? AND ${HOLDS_SLOT_SQL}`,
        candidate.ruleId,
      ) +
      count(
        'SELECT COUNT(*) AS count FROM automation_action_claims WHERE rule_id = ?',
        candidate.ruleId,
      );
    if (ruleActive >= limits.maxActivePerRule)
      return { outcome: 'suppressed', reason: 'rule-active-limit' };
    const since = now - 3_600_000;
    const starts =
      count(
        'SELECT COUNT(*) AS count FROM automation_action_intents WHERE rule_id = ? AND invoked_ms >= ?',
        candidate.ruleId,
        since,
      ) +
      count(
        "SELECT COUNT(*) AS count FROM automation_rule_decisions WHERE rule_id = ? AND mode = 'observe' AND outcome = 'would-start' AND decided_ms >= ?",
        candidate.ruleId,
        since,
      );
    if (starts >= candidate.maxStartsPerHour)
      return { outcome: 'suppressed', reason: 'rate-limited' };
    if (candidate.keyedEpisode)
      this.db
        .prepare(
          `INSERT INTO automation_observe_episodes
             (episode_key, rule_id, episode_id, opened_ms) VALUES (?, ?, ?, ?)`,
        )
        .run(candidate.episodeKey, candidate.ruleId, candidate.episodeId, now);
    return { outcome: 'would-start' };
  }

  readIntent(intentId: string): AutomationActionIntent | undefined {
    return this.read(() => {
      const row = this.db
        .prepare(
          'SELECT state, body FROM automation_action_intents WHERE intent_id = ?',
        )
        .get(intentId) as { state: string; body: string } | undefined;
      if (!row) return undefined;
      const decoded = decodeAutomationActionIntent(row.body);
      if (decoded.intentId !== intentId || decoded.state !== row.state)
        throw new Error('Retained Automation intent binding mismatch');
      return decoded;
    });
  }

  waitingIntents(): AutomationActionIntent[] {
    return this.read(() => {
      const rows = this.db
        .prepare(
          `SELECT i.intent_id, i.body FROM automation_action_intents i
        JOIN automation_episodes e ON e.episode_key = i.episode_key
          AND e.episode_id = i.episode_id AND e.state <> 'closed'
        WHERE i.state = 'waiting' LIMIT ?`,
        )
        .all(AUTOMATION_EXECUTION_LIMITS.maxWaitingRuns + 1) as Array<{
        intent_id: string;
        body: string;
      }>;
      if (rows.length > AUTOMATION_EXECUTION_LIMITS.maxWaitingRuns)
        throw new Error('Automation wait limit exceeded');
      return rows.map((row) => {
        const intent = decodeAutomationActionIntent(row.body);
        if (intent.intentId !== row.intent_id || intent.state !== 'waiting')
          throw new Error('Retained Automation intent binding mismatch');
        return intent;
      });
    });
  }

  listActionIntents(
    scope: Readonly<{
      actionKind?: AutomationActionIntent['action']['kind'];
      actionKinds?: readonly AutomationActionIntent['action']['kind'][];
      steppedPending?: boolean;
      newItemPending?: boolean;
    }> = {},
  ): AutomationActionIntent[] {
    return this.transaction(() => {
      this.reconcileDeadClaims(Date.now());
      // What the caller cannot act on is left out here, in the query, so it
      // can never fill a scan ahead of work the caller can act on.
      const kinds = scope.actionKinds?.length
        ? scope.actionKinds
        : scope.actionKind
          ? [scope.actionKind]
          : [];
      const kind = kinds.length
        ? ` AND json_extract(body, '$.action.kind') IN (${kinds.map(() => '?').join(', ')})`
        : '';
      const args = [...kinds];
      type Row = { intent_id: string; state: string; body: string };
      const scan = (where: string) =>
        this.db
          .prepare(
            `SELECT intent_id, state, body FROM automation_action_intents WHERE ${where}${kind} ORDER BY created_ms, intent_id LIMIT ${ACTION_SCAN_LIMIT}`,
          )
          .all(...args) as Row[];
      const heldTypes =
        scope.newItemPending === false
          ? AUTOMATION_EVENT_TYPES.filter(isGitHubNewItemEventType)
          : [];
      const newItemFilter = heldTypes.length
        ? ` AND json_extract(body, '$.event.type') NOT IN (${heldTypes.map(() => '?').join(', ')})`
        : '';
      const pending = this.db
        .prepare(
          `SELECT intent_id, state, body FROM (
             SELECT intent_id, state, body, created_ms,
                    ROW_NUMBER() OVER (
                      PARTITION BY rule_id ORDER BY created_ms, intent_id
                    ) AS rule_rank
               FROM automation_action_intents
              WHERE state = 'pending'${kind}${
                scope.steppedPending === false
                  ? " AND json_extract(body, '$.action.steps') IS NULL"
                  : ''
              }${newItemFilter}
           )
           ORDER BY rule_rank, created_ms, intent_id
           LIMIT ${AUTOMATION_EXECUTION_LIMITS.maxRules}`,
        )
        .all(...args, ...heldTypes) as Row[];
      const rows = [
        ...scan(`(state = 'invoking' OR ${HOLDS_SLOT_SQL})`),
        ...scan("state = 'waiting'"),
        ...pending,
      ];
      return rows.map((row) => {
        const decoded = decodeAutomationActionIntent(row.body);
        if (decoded.intentId !== row.intent_id || decoded.state !== row.state)
          throw new Error('Retained Automation intent binding mismatch');
        return decoded;
      });
    });
  }

  releaseIndeterminateSlot(intentId: string, now: number): boolean {
    return this.transaction(() => {
      const current = this.readIntent(intentId);
      if (current?.state !== 'indeterminate' || current.slotReleasedAt)
        return false;
      this.writeStepTransition(
        current,
        { ...current, slotReleasedAt: iso(now) },
        now,
      );
      return true;
    });
  }

  updateIntent(
    intentId: string,
    update: Partial<
      Pick<
        AutomationActionIntent,
        | 'state'
        | 'taskId'
        | 'taskCreatedAt'
        | 'sessionId'
        | 'conversationId'
        | 'turnId'
        | 'deadlineAt'
        | 'reason'
        | 'mandate'
        | 'revocation'
        | 'personTakeoverAt'
        | 'firstTurnId'
        | 'stepEngine'
      >
    >,
    now: number,
  ): void {
    this.transaction(() => {
      const current = this.readIntent(intentId);
      if (!current)
        throw new AutomationPolicyUnavailableError(
          'Automation intent not found',
        );
      // #5869: a wait is entered, answered, resumed and ended only by its
      // own transactions, which keep the step index, the wait and the
      // answers consistent. A terminal settlement of a waiting run goes
      // through `endStepWait`.
      if (
        update.state !== undefined &&
        update.state !== current.state &&
        (current.state === 'waiting' || update.state === 'waiting')
      )
        throw new AutomationPolicyUnavailableError(
          'Automation step wait changes only through its own transitions',
        );
      // #5869: the engine a stepped run starts on is recorded before its
      // Session exists and never changes once it does.
      if (
        update.stepEngine !== undefined &&
        current.sessionId !== undefined &&
        // Field by field: a stored record's keys are not in written order.
        (
          [
            'provider',
            'modelProviderId',
            'modelProviderDigest',
            'modelId',
          ] as const
        ).some((key) => update.stepEngine?.[key] !== current.stepEngine?.[key])
      )
        throw new AutomationPolicyUnavailableError(
          'Automation step engine is written before the run has a Session',
        );
      const next = {
        ...current,
        ...update,
        // Written once: the first turn the action ran never changes.
        ...(current.firstTurnId !== undefined
          ? { firstTurnId: current.firstTurnId }
          : {}),
        updatedAt: now,
      };
      if (!Number.isSafeInteger(now) || now < current.updatedAt)
        throw new AutomationPolicyUnavailableError(
          'Automation intent clock moved backwards',
        );
      // #4511: the mandate and a revocation are written once; a later write
      // may repeat them but never rewrite them.
      for (const key of ['mandate', 'revocation', 'personTakeoverAt'] as const)
        if (
          update[key] !== undefined &&
          current[key] !== undefined &&
          JSON.stringify(update[key]) !== JSON.stringify(current[key])
        )
          throw new AutomationPolicyUnavailableError(
            `Automation intent ${key} is immutable`,
          );
      // Validate before writing: a body that would not decode is never stored.
      decodeAutomationActionIntent(JSON.stringify(next));
      if (
        update.state === 'refused' ||
        update.state === 'failed' ||
        update.state === 'stopped' ||
        update.state === 'indeterminate'
      ) {
        const effect = deliveryEffect(update.state, next.reason);
        this.db
          .prepare(
            'UPDATE automation_deliveries SET outcome = ?, reason = ?, updated_ms = ? WHERE dedupe_key = ?',
          )
          .run(effect.outcome, effect.reason, now, current.deliveryKey);
      }

      this.db
        .prepare(
          'UPDATE automation_action_intents SET state = ?, updated_ms = ?, task_id = ?, body = ? WHERE intent_id = ?',
        )
        .run(
          next.state,
          now,
          next.taskId ?? null,
          JSON.stringify(next),
          intentId,
        );
      if (['completed', 'failed', 'stopped', 'refused'].includes(next.state))
        this.db
          .prepare(`UPDATE automation_episodes SET state='closed', updated_ms=?
          WHERE rule_id=? AND episode_id=? AND closes_on_settle=1`)
          .run(now, next.ruleId, next.episodeId);
    });
  }

  /** Stores a step transition's next body, validated before it is written. */
  private writeStepTransition(
    current: AutomationActionIntent,
    next: Record<string, unknown>,
    now: number,
  ): AutomationActionIntent {
    if (!Number.isSafeInteger(now) || now < current.updatedAt)
      throw new AutomationPolicyUnavailableError(
        'Automation intent clock moved backwards',
      );
    const decoded = decodeAutomationActionIntent(
      JSON.stringify({ ...next, updatedAt: now }),
    );
    this.db
      .prepare(
        'UPDATE automation_action_intents SET state = ?, updated_ms = ?, body = ? WHERE intent_id = ?',
      )
      .run(decoded.state, now, JSON.stringify(decoded), current.intentId);
    return decoded;
  }

  enterStepWait(
    intentId: string,
    stepIndex: number,
    now: number,
  ): AutomationActionIntent | undefined {
    return this.transaction(() => {
      const current = this.readIntent(intentId);
      if (!current || (current.stepIndex ?? 0) !== stepIndex) return undefined;
      if (current.state === 'waiting') return current;
      if (
        (current.state !== 'queued' && current.state !== 'running') ||
        current.personTakeoverAt ||
        current.revocation ||
        !automationSteps(current)?.[stepIndex]?.ask
      )
        return undefined;
      // Opaque and unguessable: it names this question in every answer.
      const id = randomBytes(16).toString('hex');
      return this.writeStepTransition(
        current,
        {
          ...current,
          state: 'waiting',
          wait: {
            id,
            stepIndex,
            questionKey: automationStepQuestionKey(stepIndex, id),
            openedAt: iso(now),
          },
        },
        now,
      );
    });
  }

  answerStep(
    intentId: string,
    answer: Readonly<{ waitId: string; choiceId: string; principalId: string }>,
    now: number,
  ): AnswerStepOutcome {
    return this.transaction(() => {
      const current = this.readIntent(intentId);
      if (!current) return { kind: 'not-found' };
      if (
        current.action.kind === 'dispatch-task' &&
        current.action.responsibility &&
        current.action.responsibility.reviewer.principalId !==
          answer.principalId
      )
        return { kind: 'reviewer-required' };
      if (current.personTakeoverAt) return { kind: 'taken-over' };
      if (current.state !== 'waiting' || !current.wait || current.revocation)
        return { kind: 'not-waiting' };
      // Choice ids repeat between questions; the wait id does not. An
      // answer for any wait but the open one changes nothing.
      if (current.wait.id !== answer.waitId) return { kind: 'stale-wait' };
      const choice = automationStepChoice(
        current,
        current.wait.stepIndex,
        answer.choiceId,
      );
      if (!choice) return { kind: 'unknown-choice' };
      if (current.wait.answer)
        return current.wait.answer.choiceId === answer.choiceId
          ? { kind: 'answered', intent: current, choice, repeated: true }
          : { kind: 'already-answered' };
      if (
        now - Date.parse(current.wait.openedAt) >=
        AUTOMATION_EXECUTION_LIMITS.stepWaitCeilingMs
      )
        return { kind: 'expired' };
      const intent = this.writeStepTransition(
        current,
        {
          ...current,
          wait: {
            ...current.wait,
            answer: {
              choiceId: answer.choiceId,
              principalId: answer.principalId,
              at: iso(now),
            },
          },
        },
        now,
      );
      return { kind: 'answered', intent, choice };
    });
  }

  resumeStep(
    intentId: string,
    clock: number | (() => number),
    waitId?: string,
  ): ResumeStepOutcome {
    return this.transaction(() => {
      // The write lock is held from here. The time is taken now, not before
      // the wait for the lock, and is the one time this transaction judges
      // the ceiling with and writes.
      const now = typeof clock === 'function' ? clock() : clock;
      this.reconcileDeadClaims(now);
      const current = this.readIntent(intentId);
      const answer = current?.wait?.answer;
      if (
        current?.state !== 'waiting' ||
        !current.wait ||
        (waitId !== undefined && current.wait.id !== waitId) ||
        !answer ||
        current.personTakeoverAt ||
        current.revocation ||
        automationStepChoice(current, current.wait.stepIndex, answer.choiceId)
          ?.next !== 'continue'
      )
        return { kind: 'stale' };
      // The ceiling counts from when the wait opened. Whatever was checked
      // before this transaction may have taken time.
      if (
        now - Date.parse(current.wait.openedAt) >=
        AUTOMATION_EXECUTION_LIMITS.stepWaitCeilingMs
      )
        return { kind: 'expired' };
      // The limits a start takes: a resumed step is running work again.
      const count = (sql: string, ...args: unknown[]) =>
        (this.db.prepare(sql).get(...args) as { count: number }).count;
      const active =
        count('SELECT COUNT(*) AS count FROM automation_action_claims') +
        count(
          `SELECT COUNT(*) AS count FROM automation_action_intents WHERE ${HOLDS_SLOT_SQL}`,
        );
      if (active >= AUTOMATION_EXECUTION_LIMITS.maxConcurrentActions)
        return { kind: 'busy', reason: 'concurrency-limit' };
      const ruleActive =
        count(
          'SELECT COUNT(*) AS count FROM automation_action_claims WHERE rule_id = ?',
          current.ruleId,
        ) +
        count(
          `SELECT COUNT(*) AS count FROM automation_action_intents WHERE rule_id = ? AND ${HOLDS_SLOT_SQL}`,
          current.ruleId,
        );
      if (ruleActive >= AUTOMATION_EXECUTION_LIMITS.maxActivePerRule)
        return { kind: 'busy', reason: 'rule-active-limit' };
      const { wait, turnId: _turnId, ...rest } = current;
      const waitedMs = Math.max(0, now - Date.parse(wait.openedAt));
      const intent = this.writeStepTransition(
        current,
        {
          ...rest,
          state: 'queued',
          stepIndex: wait.stepIndex + 1,
          stepAnswers: [
            ...(current.stepAnswers ?? []),
            { stepIndex: wait.stepIndex, waitId: wait.id, ...answer },
          ],
          ...(current.deadlineAt !== undefined
            ? { deadlineAt: current.deadlineAt + waitedMs }
            : {}),
        },
        now,
      );
      return { kind: 'resumed', intent };
    });
  }

  endStepWait(
    intentId: string,
    end: Readonly<{
      state: 'completed' | 'failed' | 'stopped';
      reason: string;
    }>,
    now: number,
  ): boolean {
    return this.transaction(() => {
      const current = this.readIntent(intentId);
      if (current?.state !== 'waiting') return false;
      const { wait, ...rest } = current;
      const next = this.writeStepTransition(
        current,
        {
          ...rest,
          state: end.state,
          reason: end.reason,
          // The person's choice outlives the wait: it settles with the run.
          ...(wait?.answer
            ? {
                stepAnswers: [
                  ...(current.stepAnswers ?? []),
                  {
                    stepIndex: wait.stepIndex,
                    waitId: wait.id,
                    ...wait.answer,
                  },
                ],
              }
            : {}),
        },
        now,
      );
      if (end.state !== 'completed') {
        const effect = deliveryEffect(end.state, next.reason);
        this.db
          .prepare(
            'UPDATE automation_deliveries SET outcome = ?, reason = ?, updated_ms = ? WHERE dedupe_key = ?',
          )
          .run(effect.outcome, effect.reason, now, current.deliveryKey);
      }
      this.db
        .prepare(`UPDATE automation_episodes SET state='closed', updated_ms=?
          WHERE rule_id=? AND episode_id=? AND closes_on_settle=1`)
        .run(now, next.ruleId, next.episodeId);
      return true;
    });
  }

  amendIntent(
    intentId: string,
    amendment: Readonly<{
      action: AutomationActionIntent['action'];
      policyFingerprint: string;
      changed: AutomationAmendment['changed'];
    }>,
    now: number,
  ): AutomationActionIntent {
    return this.transaction(() => {
      const current = this.readIntent(intentId);
      if (!current || current.action.kind !== amendment.action.kind)
        throw new AutomationPolicyUnavailableError(
          'Automation intent unavailable for amendment',
        );
      if (!Number.isSafeInteger(now) || now < current.updatedAt)
        throw new AutomationPolicyUnavailableError(
          'Automation intent clock moved backwards',
        );
      const amendments = [
        ...(current.amendments ?? []),
        {
          at: iso(now),
          policyFingerprint: amendment.policyFingerprint,
          changed: amendment.changed,
        },
      ].slice(-64);
      // Commit the deadline with the budget. After a restart the new
      // fingerprint will already match, so no second adjustment will run.
      const deadlineAt = amendedDeadline(current, amendment.action);
      const next: AutomationActionIntent = decodeAutomationActionIntent(
        JSON.stringify({
          ...current,
          ...(deadlineAt !== undefined ? { deadlineAt } : {}),
          action: amendment.action,
          policyFingerprint: amendment.policyFingerprint,
          amendments,
          updatedAt: now,
        }),
      );
      this.db
        .prepare(
          'UPDATE automation_action_intents SET updated_ms = ?, body = ? WHERE intent_id = ?',
        )
        .run(now, JSON.stringify(next), intentId);
      return next;
    });
  }

  listPriorEpisodeTasks(
    intent: AutomationActionIntent,
  ): { taskId: string; createdAt: string }[] {
    return this.read(
      () =>
        this.db
          .prepare(
            `SELECT DISTINCT task_id AS taskId, json_extract(body, '$.taskCreatedAt') AS createdAt
       FROM automation_action_intents
       WHERE rule_id = ? AND episode_key = ? AND source_id = ?
         AND task_id IS NOT NULL AND task_id <> ?
         AND json_extract(body, '$.action.projectId') = ?
         AND json_extract(body, '$.taskCreatedAt') IS NOT NULL
       LIMIT 100`,
          )
          .all(
            intent.ruleId,
            intent.episodeKey,
            intent.sourceId,
            intent.taskId,
            intent.action.projectId,
          ) as { taskId: string; createdAt: string }[],
    );
  }

  listTaskObservations(): (TaskObservation & { deliveryKey: string })[] {
    return this.read(
      () =>
        this.db
          .prepare(
            `SELECT delivery_key AS deliveryKey, rule_id AS ruleId, episode_key AS episodeKey,
        task_id AS taskId, url, label, closed_episode_id AS closedEpisodeId FROM automation_task_observations ORDER BY rowid LIMIT 100`,
          )
          .all() as (TaskObservation & { deliveryKey: string })[],
    );
  }

  settleTaskObservation(deliveryKey: string, ruleId: string): void {
    this.transaction(() =>
      this.db
        .prepare(
          'DELETE FROM automation_task_observations WHERE delivery_key = ? AND rule_id = ?',
        )
        .run(deliveryKey, ruleId),
    );
  }

  listThreadCloseNotices(): RetainedThreadCloseNotice[] {
    return this.read(
      () =>
        this.db
          .prepare(
            `SELECT delivery_key AS deliveryKey, rule_id AS ruleId, episode_key AS episodeKey,
        episode_id AS episodeId, thread_id AS threadId, message
        FROM automation_thread_close_notices ORDER BY rowid LIMIT 100`,
          )
          .all() as RetainedThreadCloseNotice[],
    );
  }

  settleThreadCloseNotice(deliveryKey: string, ruleId: string): void {
    this.transaction(() =>
      this.db
        .prepare(
          'DELETE FROM automation_thread_close_notices WHERE delivery_key = ? AND rule_id = ?',
        )
        .run(deliveryKey, ruleId),
    );
  }

  intentForTask(
    taskId: string,
    sessionId?: string,
    excludeIntentId?: string,
  ): AutomationActionIntent | undefined {
    return this.read(() => {
      const row = this.db
        .prepare(
          `SELECT intent_id, state, body FROM automation_action_intents
            WHERE task_id = ? AND (? IS NULL OR json_extract(body, '$.sessionId') = ?)
              AND (? IS NULL OR intent_id <> ?)
            ORDER BY created_ms DESC, rowid DESC LIMIT 1`,
        )
        .get(
          taskId,
          sessionId ?? null,
          sessionId ?? null,
          excludeIntentId ?? null,
          excludeIntentId ?? null,
        ) as { intent_id: string; state: string; body: string } | undefined;
      if (!row) return undefined;
      const decoded = decodeAutomationActionIntent(row.body);
      if (
        decoded.intentId !== row.intent_id ||
        decoded.state !== row.state ||
        decoded.taskId !== taskId
      )
        throw new Error('Retained Automation intent binding mismatch');
      return decoded;
    });
  }

  recordSuppression(
    intentId: string,
    reason: AutomationSuppressionReason,
    now: number,
  ): void {
    this.transaction(() => {
      const intent = this.readIntent(intentId);
      if (intent?.state !== 'pending') return;
      this.db
        .prepare(
          `UPDATE automation_deliveries
              SET outcome = 'suppressed', reason = ?, updated_ms = ?
            WHERE dedupe_key = ? AND outcome IN ('matched', 'suppressed')
              AND (rule_id IS NULL OR rule_id = ?)
              AND (outcome <> 'suppressed' OR reason IS NOT ?)`,
        )
        .run(reason, now, intent.deliveryKey, intent.ruleId, reason);
    });
  }

  /**
   * #5869: why a stepped run may not start now, or undefined. A stepped run
   * is counted from its start until it settles (running a step, or waiting
   * for a person), so the number waiting can never pass the cap later.
   */
  private stepWaitLimitReached(intent: AutomationActionIntent): boolean {
    if (!automationSteps(intent)) return false;
    const open = (sql: string, ...args: string[]) =>
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS count FROM automation_action_intents WHERE (state IN ('invoking', 'waiting') OR ${HOLDS_SLOT_SQL}) AND intent_id <> ? AND json_extract(body, '$.action.steps') IS NOT NULL${sql}`,
          )
          .get(intent.intentId, ...args) as { count: number }
      ).count;
    return (
      open('') >= AUTOMATION_EXECUTION_LIMITS.maxWaitingRuns ||
      open(' AND rule_id = ?', intent.ruleId) >=
        AUTOMATION_EXECUTION_LIMITS.maxWaitingRunsPerRule
    );
  }

  claimIntent(
    intent: AutomationActionIntent,
    input: Readonly<{ now: number; maxStartsPerHour: number }>,
  ): AutomationActionReceipt | undefined {
    // Refused before any claim: a stepped run past the cap starts nothing.
    // Counted and refused in one transaction.
    const capped = this.transaction(() => {
      if (!this.stepWaitLimitReached(intent)) return false;
      this.updateIntent(
        intent.intentId,
        { state: 'refused', reason: 'step-wait-limit' },
        input.now,
      );
      return true;
    });
    if (capped) return undefined;
    const claim = this.claimAction({
      episodeKey: intent.episodeKey,
      expectedEpisodeId: intent.episodeId,
      deliveryKey: intent.deliveryKey,
      now: input.now,
      maxStartsPerHour: input.maxStartsPerHour,
      maxConcurrentActions: AUTOMATION_EXECUTION_LIMITS.maxConcurrentActions,
    });
    if (claim.kind === 'claimed') return claim.receipt;
    if (claim.kind === 'busy')
      this.recordSuppression(intent.intentId, claim.reason, input.now);
    else if (claim.kind === 'exhausted' || claim.kind === 'indeterminate')
      this.updateIntent(
        intent.intentId,
        { state: 'refused', reason: `episode-${claim.kind}` },
        input.now,
      );
    return undefined;
  }

  retryEpisode(input: {
    ruleId: string;
    episodeId: string;
    now: number;
    policy: RetryEpisodePolicy;
    taskLive: (taskId: string) => boolean;
  }): RetryEpisodeOutcome {
    return this.transaction(() => {
      this.reconcileDeadClaims(input.now);
      const episode = this.db
        .prepare(
          "SELECT * FROM automation_episodes WHERE rule_id = ? AND episode_id = ? AND state <> 'closed'",
        )
        .get(input.ruleId, input.episodeId) as EpisodeRow | undefined;
      if (!episode) return { kind: 'not-found' };
      if (episode.state === 'indeterminate') return { kind: 'indeterminate' };
      if (
        episode.state !== 'exhausted' &&
        episode.attempt_count < episode.max_attempts &&
        !this.startFailedBeforeInvocation(input.ruleId, input.episodeId)
      )
        return { kind: 'not-exhausted' };
      const live = this.db
        .prepare(
          `SELECT 1 FROM automation_action_intents
            WHERE rule_id = ? AND episode_id = ? AND state IN ${LIVE_INTENT_STATES_SQL}
           UNION ALL
           SELECT 1 FROM automation_action_claims WHERE episode_key = ?`,
        )
        .get(input.ruleId, input.episodeId, episode.episode_key);
      if (live) return { kind: 'active' };
      // A Task the failed start left behind (its cancel failed, or has not
      // run yet) is still startable; a retry would add a second live Task.
      // Read its status now, under this transaction, not from the reason.
      const failed = this.failedStart(input.ruleId, input.episodeId);
      if (failed?.taskId !== undefined && input.taskLive(failed.taskId))
        return { kind: 'task-live' };
      const row = this.db
        .prepare(
          'SELECT intent_id, state, body FROM automation_action_intents WHERE rule_id = ? AND episode_id = ? ORDER BY retry DESC LIMIT 1',
        )
        .get(input.ruleId, input.episodeId) as
        | { intent_id: string; state: string; body: string }
        | undefined;
      if (!row) return { kind: 'no-intent' };
      const latest = decodeAutomationActionIntent(row.body);
      if (latest.intentId !== row.intent_id || latest.state !== row.state)
        throw new Error('Retained Automation intent binding mismatch');
      const occurredAt = Date.parse(latest.event.occurredAt);
      if (
        !Number.isFinite(occurredAt) ||
        occurredAt < input.now - AUTOMATION_EXECUTION_LIMITS.maxEventAgeMs
      )
        return { kind: 'stale' };
      const policy = input.policy(latest);
      if (!policy || policy.action.kind !== latest.action.kind)
        return { kind: 'policy-unavailable' };
      const retry = (latest.retry ?? 0) + 1;
      const intent = decodeAutomationActionIntent(
        JSON.stringify({
          intentId: automationIntentId(
            latest.ruleId,
            latest.episodeKey,
            latest.episodeId,
            retry,
          ),
          sourceId: latest.sourceId,
          ruleId: latest.ruleId,
          episodeKey: latest.episodeKey,
          episodeId: latest.episodeId,
          deliveryKey: latest.deliveryKey,
          policyFingerprint: policy.policyFingerprint,
          authorityFingerprint: policy.authorityFingerprint,
          retry,
          event: latest.event,
          action: policy.action,
          state: 'pending',
          createdAt: input.now,
          updatedAt: input.now,
        }),
      );
      // Exactly one more attempt: the ceiling is what has been used plus one.
      this.db
        .prepare(
          `UPDATE automation_episodes
              SET state = 'open', max_attempts = attempt_count + 1, updated_ms = ?
            WHERE rule_id = ? AND episode_id = ?`,
        )
        .run(input.now, input.ruleId, input.episodeId);
      this.db
        .prepare(
          'INSERT INTO automation_action_intents (intent_id, episode_key, source_id, rule_id, episode_id, delivery_key, state, created_ms, updated_ms, retry, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          intent.intentId,
          intent.episodeKey,
          intent.sourceId,
          intent.ruleId,
          intent.episodeId,
          intent.deliveryKey,
          intent.state,
          input.now,
          input.now,
          retry,
          JSON.stringify(intent),
        );
      this.db
        .prepare(
          "UPDATE automation_deliveries SET outcome = 'matched', reason = NULL, updated_ms = ? WHERE dedupe_key = ?",
        )
        .run(input.now, intent.deliveryKey);
      return { kind: 'retried', intent };
    });
  }

  /**
   * Whether the episode's latest intent ended `failed` or `refused` without
   * ever being invoked: its start failed before any effect, so the episode
   * still holds an unused attempt and only an operator retry moves it on.
   * An invoked or `indeterminate` intent never qualifies.
   */
  private startFailedBeforeInvocation(
    ruleId: string,
    episodeId: string,
  ): boolean {
    return this.failedStart(ruleId, episodeId) !== undefined;
  }

  /** The latest intent's failure reason when it failed before invocation. */
  private failedStart(
    ruleId: string,
    episodeId: string,
  ):
    | {
        reason: string | undefined;
        policyFingerprint: string;
        taskId: string | undefined;
      }
    | undefined {
    const row = this.db
      .prepare(
        'SELECT state, invoked_ms, body FROM automation_action_intents WHERE rule_id = ? AND episode_id = ? ORDER BY retry DESC LIMIT 1',
      )
      .get(ruleId, episodeId) as
      | { state: string; invoked_ms: number | null; body: string }
      | undefined;
    if (
      row === undefined ||
      row.invoked_ms !== null ||
      (row.state !== 'failed' && row.state !== 'refused')
    )
      return undefined;
    const intent = decodeAutomationActionIntent(row.body);
    return {
      reason: intent.reason,
      policyFingerprint: intent.policyFingerprint,
      taskId: intent.taskId,
    };
  }

  recordDelivery(input: RecordDeliveryInput): RecordDeliveryOutcome {
    // A refusal is unauthenticated or untrusted: it must not occupy the
    // transport key a genuine delivery will use, so it gets a key of its own.
    const deliveryKey =
      input.outcome === 'refused'
        ? `${automationDeliveryKey(input.sourceId, input.transportId)}:refused:${randomUUID()}`
        : automationDeliveryKey(input.sourceId, input.transportId);
    return this.transaction(() => {
      this.pruneBounded(input.receivedAt);
      if (input.outcome === 'refused') {
        this.insertDelivery(deliveryKey, input, input.outcome, input.reason);
        return { kind: 'recorded', deliveryKey };
      }
      if (
        this.db
          .prepare('SELECT 1 FROM automation_deliveries WHERE dedupe_key = ?')
          .get(deliveryKey)
      ) {
        return { kind: 'duplicate', layer: 'transport', deliveryKey };
      }
      // Only authenticated, accepted deliveries count: a refused or merely
      // received row never makes a later genuine delivery a duplicate.
      const semanticSeen = Boolean(
        this.db
          .prepare(
            `SELECT 1 FROM automation_deliveries
              WHERE source_id = ? AND semantic_key = ?
                AND outcome IN (${SEMANTIC_OUTCOMES_SQL})
              LIMIT 1`,
          )
          .get(input.sourceId, input.semanticKey),
      );
      if (semanticSeen) {
        this.insertDelivery(deliveryKey, input, 'duplicate', undefined);
      } else {
        this.insertDelivery(deliveryKey, input, input.outcome, input.reason);
      }
      return semanticSeen
        ? { kind: 'duplicate', layer: 'semantic', deliveryKey }
        : { kind: 'recorded', deliveryKey };
    });
  }

  private insertDelivery(
    deliveryKey: string,
    input: RecordDeliveryInput,
    outcome: AutomationDeliveryOutcome,
    reason: RecordDeliveryInput['reason'],
  ): void {
    this.db
      .prepare(
        `INSERT INTO automation_deliveries
           (dedupe_key, source_id, semantic_key, event_type, received_ms,
            updated_ms, outcome, reason, rule_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        deliveryKey,
        input.sourceId,
        input.semanticKey,
        input.eventType,
        input.receivedAt,
        input.receivedAt,
        outcome,
        reason ?? null,
        input.ruleId ?? null,
      );
  }

  /**
   * Retention, run inside each delivery write and bounded to
   * {@link PRUNE_BATCH} rows per table: deliveries past the retention
   * window, non-dedupe deliveries beyond the row ceiling (oldest first;
   * accepted rows are never row-capped), and closed
   * episodes past their retention. Open, exhausted and indeterminate
   * episodes are kept: they still decide whether work may start.
   */
  private pruneBounded(now: number): void {
    const limits = AUTOMATION_EXECUTION_LIMITS;
    this.db
      .prepare(
        `DELETE FROM automation_deliveries WHERE rowid IN (
           SELECT rowid FROM automation_deliveries
            WHERE received_ms < ? ORDER BY received_ms LIMIT ?)`,
      )
      .run(now - limits.deliveryRetentionMs, PRUNE_BATCH);
    this.db
      .prepare(
        `DELETE FROM automation_deliveries WHERE rowid IN (
           SELECT rowid FROM automation_deliveries
            WHERE outcome NOT IN (${SEMANTIC_OUTCOMES_SQL})
            ORDER BY received_ms DESC, rowid DESC LIMIT ? OFFSET ?)`,
      )
      .run(PRUNE_BATCH, this.maxRetainedDeliveries - 1);
    this.db
      .prepare(
        `DELETE FROM automation_episodes WHERE rowid IN (
           SELECT rowid FROM automation_episodes
            WHERE state = 'closed' AND updated_ms < ? LIMIT ?)`,
      )
      .run(now - limits.closedEpisodeRetentionMs, PRUNE_BATCH);
    // One accepted delivery can add a decision for each of up to `maxRules`
    // rules, so each pass may delete that many: expiry keeps pace with the
    // largest insert a single write can make.
    this.db
      .prepare(
        `DELETE FROM automation_rule_decisions WHERE rowid IN (
           SELECT rowid FROM automation_rule_decisions
            WHERE decided_ms < ? ORDER BY decided_ms LIMIT ?)`,
      )
      .run(now - limits.deliveryRetentionMs, limits.maxRules);
    this.db
      .prepare(
        `DELETE FROM automation_task_observations WHERE rowid IN (
         SELECT rowid FROM automation_task_observations
          WHERE received_ms < ? ORDER BY received_ms LIMIT ?)`,
      )
      .run(now - limits.deliveryRetentionMs, limits.maxRules);
    // A live episode stays open until `closeOn`; an observe marker is also
    // dropped after the closed-episode retention, so it cannot outlive the
    // decisions that explain it indefinitely.
    this.db
      .prepare(
        `DELETE FROM automation_observe_episodes WHERE rowid IN (
           SELECT rowid FROM automation_observe_episodes
            WHERE opened_ms < ? LIMIT ?)`,
      )
      .run(now - limits.closedEpisodeRetentionMs, PRUNE_BATCH);
  }

  updateDelivery(deliveryKey: string, update: DeliveryUpdate): boolean {
    return this.transaction(() => {
      const result = this.db
        .prepare(
          `UPDATE automation_deliveries
              SET outcome = ?, reason = ?,
                  rule_id = COALESCE(?, rule_id),
                  episode_id = COALESCE(?, episode_id),
                  task_id = COALESCE(?, task_id),
                  session_id = COALESCE(?, session_id),
                  updated_ms = ?
            WHERE dedupe_key = ?`,
        )
        .run(
          update.outcome,
          update.reason ?? null,
          update.ruleId ?? null,
          update.episodeId ?? null,
          update.taskId ?? null,
          update.sessionId ?? null,
          Date.now(),
          deliveryKey,
        );
      return Number(result.changes ?? 0) === 1;
    });
  }

  listDeliveries(limit = 100): AutomationDeliveryRecord[] {
    return this.read(() => {
      const rows = this.db
        .prepare(
          'SELECT * FROM automation_deliveries ORDER BY received_ms DESC, rowid DESC LIMIT ?',
        )
        .all(Math.max(1, Math.min(1_000, Math.floor(limit)))) as DeliveryRow[];
      const decisions = new Map<string, AutomationRuleDecision[]>();
      if (rows.length > 0)
        for (const row of this.db
          .prepare(
            `SELECT * FROM automation_rule_decisions
              WHERE delivery_key IN (${rows.map(() => '?').join(', ')})
              ORDER BY rule_id`,
          )
          .all(...rows.map((row) => row.dedupe_key)) as RuleDecisionRow[]) {
          const list = decisions.get(row.delivery_key) ?? [];
          list.push(ruleDecisionFromRow(row));
          decisions.set(row.delivery_key, list);
        }
      return rows.map((row) => {
        const delivery = deliveryFromRow(row);
        const recorded = decisions.get(row.dedupe_key);
        return recorded ? { ...delivery, decisions: recorded } : delivery;
      });
    });
  }

  openEpisode(input: OpenEpisodeInput): OpenEpisodeOutcome {
    if (
      !Number.isInteger(input.maxAttempts) ||
      input.maxAttempts < 1 ||
      input.maxAttempts > AUTOMATION_EXECUTION_LIMITS.maxEpisodeAttempts
    ) {
      throw new RangeError('maxAttempts out of range');
    }
    return this.transaction(() => {
      const existing = this.unclosedEpisode(input.episodeKey);
      if (existing)
        return { kind: 'existing', episode: episodeFromRow(existing) };
      this.db
        .prepare(
          `INSERT INTO automation_episodes
             (rule_id, episode_id, episode_key, state, attempt_count,
              max_attempts, closes_on_settle, opened_ms, updated_ms)
           VALUES (?, ?, ?, 'open', 0, ?, ?, ?, ?)`,
        )
        .run(
          input.ruleId,
          input.episodeId,
          input.episodeKey,
          input.maxAttempts,
          input.perDelivery ? 1 : 0,
          input.now,
          input.now,
        );
      const opened = this.unclosedEpisode(input.episodeKey);
      if (!opened) throw new Error('episode insert not visible');
      return { kind: 'opened', episode: episodeFromRow(opened) };
    });
  }

  closeEpisode(input: {
    episodeKey: string;
    now: number;
  }): AutomationEpisodeRecord | undefined {
    return this.transaction(() => {
      const row = this.unclosedEpisode(input.episodeKey);
      if (!row) return undefined;
      this.db
        .prepare(
          `UPDATE automation_episodes SET state = 'closed', updated_ms = ?
            WHERE rule_id = ? AND episode_id = ?`,
        )
        .run(input.now, row.rule_id, row.episode_id);
      return episodeFromRow({ ...row, state: 'closed', updated_ms: input.now });
    });
  }

  episode(episodeKey: string): AutomationEpisodeRecord | undefined {
    return this.read(() => {
      const row = this.unclosedEpisode(episodeKey);
      return row ? episodeFromRow(row) : undefined;
    });
  }

  listEpisodes(limit = 100): AutomationEpisodeRecord[] {
    return this.read(() =>
      (
        this.db
          .prepare(
            'SELECT * FROM automation_episodes ORDER BY opened_ms DESC, rowid DESC LIMIT ?',
          )
          .all(Math.max(1, Math.min(1_000, Math.floor(limit)))) as EpisodeRow[]
      ).map(episodeFromRow),
    );
  }

  listOpenEpisodes(limit = 100): AutomationEpisodeRecord[] {
    return this.read(() =>
      (
        this.db
          .prepare(
            "SELECT * FROM automation_episodes WHERE state <> 'closed' ORDER BY opened_ms DESC, rowid DESC LIMIT ?",
          )
          .all(Math.max(1, Math.min(1_000, Math.floor(limit)))) as EpisodeRow[]
      ).map((row) => {
        const episode = episodeFromRow(row);
        const failed =
          episode.state === 'open'
            ? this.failedStart(episode.ruleId, episode.episodeId)
            : undefined;
        if (!failed) return episode;
        const startFailure = START_FAILURES[failed.reason ?? ''];
        return {
          ...episode,
          startFailed: true as const,
          failedPolicyFingerprint: failed.policyFingerprint,
          ...(failed.taskId ? { failedTaskId: failed.taskId } : {}),
          ...(startFailure ? { startFailure } : {}),
        };
      }),
    );
  }

  claimAction(input: {
    episodeKey: string;
    deliveryKey: string;
    now: number;
    maxStartsPerHour?: number;
    maxConcurrentActions?: number;
    expectedEpisodeId?: string;
  }): ClaimActionOutcome {
    return this.transaction(() => {
      this.reconcileDeadClaims(input.now);
      if (input.maxConcurrentActions !== undefined) {
        const claims = this.db
          .prepare('SELECT COUNT(*) AS count FROM automation_action_claims')
          .get() as { count: number };
        const active = this.db
          .prepare(
            `SELECT COUNT(*) AS count FROM automation_action_intents WHERE ${HOLDS_SLOT_SQL}`,
          )
          .get() as { count: number };
        if (claims.count + active.count >= input.maxConcurrentActions)
          return { kind: 'busy', reason: 'concurrency-limit' };
        const perRule = this.db
          .prepare(
            `SELECT COUNT(*) AS count FROM automation_action_intents WHERE rule_id = (SELECT rule_id FROM automation_episodes WHERE episode_key = ? AND state <> 'closed') AND ${HOLDS_SLOT_SQL}`,
          )
          .get(input.episodeKey) as { count: number };
        const reserved = this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM automation_action_claims WHERE rule_id = (SELECT rule_id FROM automation_episodes WHERE episode_key = ? AND state <> 'closed')",
          )
          .get(input.episodeKey) as { count: number };
        if (
          perRule.count + reserved.count >=
          AUTOMATION_EXECUTION_LIMITS.maxActivePerRule
        )
          return { kind: 'busy', reason: 'rule-active-limit' };
      }
      if (input.maxStartsPerHour !== undefined) {
        const starts = this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM automation_action_intents WHERE rule_id = (SELECT rule_id FROM automation_episodes WHERE episode_key = ? AND state <> 'closed') AND invoked_ms >= ?",
          )
          .get(input.episodeKey, input.now - 3600000) as { count: number };
        if (starts.count >= input.maxStartsPerHour)
          return { kind: 'busy', reason: 'rate-limited' };
      }
      const episode = this.unclosedEpisode(input.episodeKey);
      if (!episode) return { kind: 'not-found' };
      if (
        input.expectedEpisodeId !== undefined &&
        input.expectedEpisodeId !== episode.episode_id
      )
        return { kind: 'not-found' };
      if (episode.state === 'indeterminate') return { kind: 'indeterminate' };
      if (
        episode.state === 'exhausted' ||
        episode.attempt_count >= episode.max_attempts
      ) {
        return { kind: 'exhausted' };
      }
      if (
        this.db
          .prepare(
            'SELECT 1 FROM automation_action_claims WHERE episode_key = ?',
          )
          .get(input.episodeKey)
      ) {
        return { kind: 'busy', reason: 'episode-active' };
      }
      const claimId = randomUUID();
      const attempt = episode.attempt_count + 1;
      this.db
        .prepare(
          `INSERT INTO automation_action_claims
             (claim_id, episode_key, rule_id, episode_id, delivery_key, attempt,
              invocation_started, owner_id, owner_pid, owner_birth, claimed_ms)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
        )
        .run(
          claimId,
          input.episodeKey,
          episode.rule_id,
          episode.episode_id,
          input.deliveryKey,
          attempt,
          this.owner.id,
          this.owner.pid,
          this.owner.birth ?? null,
          input.now,
        );
      return {
        kind: 'claimed',
        receipt: this.receipt({
          claim_id: claimId,
          episode_key: input.episodeKey,
          rule_id: episode.rule_id,
          episode_id: episode.episode_id,
          delivery_key: input.deliveryKey,
          attempt,
        }),
      };
    });
  }

  private receipt(
    claim: Pick<
      ClaimRow,
      | 'claim_id'
      | 'episode_key'
      | 'rule_id'
      | 'episode_id'
      | 'delivery_key'
      | 'attempt'
    >,
  ): AutomationActionReceipt {
    const ownedClaim = (invoked: 0 | 1) =>
      this.db
        .prepare(
          `SELECT * FROM automation_action_claims
            WHERE claim_id = ? AND owner_id = ? AND invocation_started = ?`,
        )
        .get(claim.claim_id, this.owner.id, invoked) as ClaimRow | undefined;
    return {
      claimId: claim.claim_id,
      ruleId: claim.rule_id,
      episodeId: claim.episode_id,
      episodeKey: claim.episode_key,
      deliveryKey: claim.delivery_key,
      attempt: claim.attempt,
      beginInvocation: (now) =>
        this.transaction(() => {
          if (!ownedClaim(0)) return 'stale';
          if (
            this.unclosedEpisode(claim.episode_key)?.episode_id !==
            claim.episode_id
          )
            return 'stale';
          this.db
            .prepare(
              'UPDATE automation_action_claims SET invocation_started = 1 WHERE claim_id = ?',
            )
            .run(claim.claim_id);
          const row = this.db
            .prepare(
              `SELECT intent_id FROM automation_action_intents WHERE rule_id = ? AND episode_id = ? AND state IN ${LIVE_INTENT_STATES_SQL} ORDER BY retry DESC LIMIT 1`,
            )
            .get(claim.rule_id, claim.episode_id) as
            | { intent_id: string }
            | undefined;
          if (row) {
            this.updateIntent(row.intent_id, { state: 'invoking' }, now);
            this.db
              .prepare(
                'UPDATE automation_action_intents SET invoked_ms = ? WHERE intent_id = ?',
              )
              .run(now, row.intent_id);
          }
          // The attempt is consumed the moment an effect may happen, so a
          // crash after this point can never earn a free retry.
          this.db
            .prepare(
              `UPDATE automation_episodes
                  SET attempt_count = attempt_count + 1, updated_ms = ?
                WHERE rule_id = ? AND episode_id = ?`,
            )
            .run(now, claim.rule_id, claim.episode_id);
          return 'applied';
        }),
      release: () =>
        this.transaction(() => {
          if (!ownedClaim(0)) return 'stale';
          this.db
            .prepare('DELETE FROM automation_action_claims WHERE claim_id = ?')
            .run(claim.claim_id);
          return 'applied';
        }),
      settle: (settlement) =>
        this.transaction(() => {
          if (!ownedClaim(1)) return 'stale';
          this.finishInvokedClaim(
            claim,
            settlement.state,
            settlement.now,
            settlement,
          );
          return 'applied';
        }),
    };
  }

  /** Deletes an invoked claim and folds its result into episode and delivery. */
  private finishInvokedClaim(
    claim: Pick<
      ClaimRow,
      'claim_id' | 'rule_id' | 'episode_id' | 'delivery_key'
    >,
    state: ActionSettlement['state'],
    now: number,
    refs: { taskId?: string; sessionId?: string } = {},
  ): void {
    this.db
      .prepare('DELETE FROM automation_action_claims WHERE claim_id = ?')
      .run(claim.claim_id);
    // A closed or per-delivery episode ends here; otherwise an unknown
    // result fences the episode and a known one leaves it open until
    // attempts run out.
    this.db
      .prepare(
        `UPDATE automation_episodes
            SET state = CASE
                  WHEN state = 'closed' THEN 'closed'
                  WHEN closes_on_settle = 1 AND NOT EXISTS (
                    SELECT 1 FROM automation_action_intents
                    WHERE rule_id=automation_episodes.rule_id AND episode_id=automation_episodes.episode_id
                      AND state IN ('invoking','queued','running','waiting','indeterminate')
                  ) THEN 'closed'
                  WHEN ? = 'indeterminate' THEN 'indeterminate'
                  WHEN state = 'indeterminate' THEN 'indeterminate'
                  WHEN attempt_count >= max_attempts THEN 'exhausted'
                  ELSE 'open'
                END,
                updated_ms = ?
          WHERE rule_id = ? AND episode_id = ?`,
      )
      .run(state, now, claim.rule_id, claim.episode_id);
    this.db
      .prepare(
        `UPDATE automation_deliveries
            SET outcome = ?, reason = NULL,
                rule_id = ?, episode_id = ?,
                task_id = COALESCE(?, task_id),
                session_id = COALESCE(?, session_id),
                updated_ms = ?
          WHERE dedupe_key = ?`,
      )
      .run(
        SETTLED_DELIVERY_OUTCOME[state],
        claim.rule_id,
        claim.episode_id,
        refs.taskId ?? null,
        refs.sessionId ?? null,
        now,
        claim.delivery_key,
      );
  }

  /**
   * A dead owner's claim is released when it never began invocation, and
   * recorded as `indeterminate` (never replayed) when it may have.
   */
  private reconcileDeadClaims(now: number): void {
    for (const claim of this.db
      .prepare('SELECT * FROM automation_action_claims')
      .all() as ClaimRow[]) {
      if (this.claimIsLive(claim)) continue;
      if (!claim.invocation_started) {
        this.db
          .prepare('DELETE FROM automation_action_claims WHERE claim_id = ?')
          .run(claim.claim_id);
        continue;
      }
      this.finishInvokedClaim(claim, 'indeterminate', now);
      const intent = this.db
        .prepare(
          `SELECT intent_id FROM automation_action_intents WHERE rule_id = ? AND episode_id = ? AND state IN ${LIVE_INTENT_STATES_SQL} ORDER BY retry DESC LIMIT 1`,
        )
        .get(claim.rule_id, claim.episode_id) as
        | { intent_id: string }
        | undefined;
      if (intent)
        this.updateIntent(
          intent.intent_id,
          { state: 'indeterminate', reason: 'owner_lost_after_invocation' },
          now,
        );
    }
  }

  listPolls(): AutomationPollRecord[] {
    return this.read(() => {
      const sources = new Map<
        string,
        {
          cursorMs: number | null;
          streams: (AutomationPollStreamRecord & { polledMs: number })[];
        }
      >();
      const add = (
        sourceId: string,
        stream: AutomationPollStreamRecord & { polledMs: number },
        cursorMs: number | null = null,
      ) => {
        const entry = sources.get(sourceId) ?? { cursorMs: null, streams: [] };
        if (cursorMs !== null) entry.cursorMs = cursorMs;
        entry.streams.push(stream);
        sources.set(sourceId, entry);
      };
      for (const row of this.db
        .prepare('SELECT * FROM automation_poll_state')
        .all() as PollStateRow[])
        add(
          row.source_id,
          {
            stream: 'workflow_run',
            lastPolledAt: iso(row.last_polled_ms),
            polledMs: row.last_polled_ms,
            ...workflowPollRecord(row.last_outcome),
          },
          row.cursor_ms,
        );
      for (const row of this.db
        .prepare(
          'SELECT source_id, resource, last_polled_ms, last_outcome, behind, retry_at_ms FROM automation_created_poll_cursors ORDER BY resource',
        )
        .all() as {
        source_id: string;
        resource: GitHubCreatedResource;
        last_polled_ms: number;
        last_outcome: string;
        behind: number | null;
        retry_at_ms: number | null;
      }[]) {
        const published = createdPollRecord(row.last_outcome);
        add(row.source_id, {
          stream: row.resource,
          lastPolledAt: iso(row.last_polled_ms),
          polledMs: row.last_polled_ms,
          ...published,
          ...(row.behind !== null && published.reason === 'incomplete'
            ? { behind: row.behind }
            : {}),
          ...(row.retry_at_ms !== null && published.reason === 'rate_limited'
            ? { retryAt: iso(row.retry_at_ms) }
            : {}),
        });
      }
      return [...sources]
        .map(([sourceId, { cursorMs, streams }]) => {
          const newest = Math.max(...streams.map(({ polledMs }) => polledMs));
          const worst = streams.reduce((a, b) =>
            POLL_SEVERITY[b.lastOutcome] > POLL_SEVERITY[a.lastOutcome] ? b : a,
          );
          return {
            newest,
            record: {
              sourceId,
              lastPolledAt: iso(newest),
              ...(cursorMs === null ? {} : { cursorAt: iso(cursorMs) }),
              lastOutcome: worst.lastOutcome,
              streams: streams.map(
                ({ polledMs: _polledMs, ...stream }) => stream,
              ),
            },
          };
        })
        .sort((a, b) => b.newest - a.newest)
        .slice(0, 200)
        .map(({ record }) => record);
    });
  }

  pollState(sourceId: string): AutomationPollState | undefined {
    return this.read(() => {
      const row = this.db
        .prepare('SELECT * FROM automation_poll_state WHERE source_id = ?')
        .get(sourceId) as PollStateRow | undefined;
      return row
        ? {
            sourceId: row.source_id,
            lastPolledAt: row.last_polled_ms,
            ...(row.cursor_ms === null ? {} : { cursorMs: row.cursor_ms }),
            lastOutcome: workflowPollRecord(row.last_outcome).lastOutcome,
          }
        : undefined;
    });
  }

  recordPoll(input: {
    sourceId: string;
    polledAt: number;
    outcome: WorkflowPollOutcome;
    cursorMs?: number;
  }): void {
    const cursor =
      input.outcome === 'ok' || input.outcome === 'partial'
        ? (input.cursorMs ?? null)
        : null;
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO automation_poll_state
             (source_id, last_polled_ms, cursor_ms, last_outcome)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(source_id) DO UPDATE SET
             last_polled_ms = excluded.last_polled_ms,
             last_outcome = excluded.last_outcome,
             cursor_ms = CASE
               WHEN excluded.cursor_ms IS NULL THEN cursor_ms
               WHEN cursor_ms IS NULL THEN excluded.cursor_ms
               ELSE MAX(cursor_ms, excluded.cursor_ms)
             END`,
        )
        .run(input.sourceId, input.polledAt, cursor, input.outcome);
    });
  }

  createdPollState(stream: CreatedPollStream): CreatedPollState | undefined {
    return this.read(() => {
      const row = this.db
        .prepare(
          'SELECT cursor, last_polled_ms, last_outcome, behind, retry_at_ms FROM automation_created_poll_cursors WHERE source_id = ? AND resource = ?',
        )
        .get(stream.sourceId, stream.resource) as
        | {
            cursor: string;
            last_polled_ms: number;
            last_outcome: CreatedPollState['lastOutcome'];
            behind: number | null;
            retry_at_ms: number | null;
          }
        | undefined;
      if (!row) return undefined;
      return {
        cursor: (JSON.parse(row.cursor) ?? undefined) as
          | GitHubCreatedPollCursor
          | undefined,
        lastPolledAt: row.last_polled_ms,
        lastOutcome: row.last_outcome,
        ...(row.behind === null ? {} : { behind: row.behind }),
        ...(row.retry_at_ms === null ? {} : { retryAt: row.retry_at_ms }),
      };
    });
  }

  retainCreatedPollStreams(armed: readonly CreatedPollStream[]): void {
    // Read first: a tick with nothing to drop takes no write lock.
    const keep = new Set(
      armed.map(({ sourceId, resource }) =>
        JSON.stringify([sourceId, resource]),
      ),
    );
    const stale = this.read(
      () =>
        this.db
          .prepare(
            'SELECT source_id, resource FROM automation_created_poll_cursors',
          )
          .all() as { source_id: string; resource: string }[],
    ).filter(
      ({ source_id, resource }) =>
        !keep.has(JSON.stringify([source_id, resource])),
    );
    if (stale.length === 0) return;
    this.transaction(() => {
      const drop = this.db.prepare(
        'DELETE FROM automation_created_poll_cursors WHERE source_id = ? AND resource = ?',
      );
      for (const { source_id, resource } of stale)
        drop.run(source_id, resource);
    });
  }

  resetStoppedCreatedPoll(stream: CreatedPollStream): boolean {
    return this.transaction(() => {
      const result = this.db
        .prepare(
          "DELETE FROM automation_created_poll_cursors WHERE source_id = ? AND resource = ? AND last_outcome IN ('invalid_cursor', 'repository_changed')",
        )
        .run(stream.sourceId, stream.resource);
      return Number(result.changes ?? 0) > 0;
    });
  }

  commitCreatedPoll<T>(
    stream: CreatedPollStream,
    state: CreatedPollState,
    work: () => T,
  ): T {
    return this.transaction(() => {
      const result = work();
      this.db
        .prepare(`
        INSERT INTO automation_created_poll_cursors
          (source_id, resource, cursor, last_polled_ms, last_outcome, behind, retry_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id, resource) DO UPDATE SET
          cursor = excluded.cursor,
          last_polled_ms = excluded.last_polled_ms,
          last_outcome = excluded.last_outcome,
          behind = excluded.behind,
          retry_at_ms = excluded.retry_at_ms
      `)
        .run(
          stream.sourceId,
          stream.resource,
          JSON.stringify(state.cursor ?? null),
          state.lastPolledAt,
          state.lastOutcome,
          state.behind ?? null,
          state.retryAt ?? null,
        );
      return result;
    });
  }

  private claimIsLive(claim: ClaimRow): boolean {
    // Same pid: the in-process registry is exact (see SchedulerLedger).
    if (claim.owner_pid === process.pid) {
      return LIVE_OWNER_IDS.has(claim.owner_id);
    }
    // A different pid with no recorded birth is undecidable: keep the fence.
    if (!claim.owner_birth) return true;
    const probe = this.identity.probe(claim.owner_pid);
    return (
      probe.state === 'unavailable' ||
      (probe.state === 'exact' &&
        probe.identity.start === claim.owner_birth &&
        probe.identity.pid === claim.owner_pid)
    );
  }

  private unclosedEpisode(episodeKey: string): EpisodeRow | undefined {
    return this.db
      .prepare(
        "SELECT * FROM automation_episodes WHERE episode_key = ? AND state <> 'closed'",
      )
      .get(episodeKey) as EpisodeRow | undefined;
  }

  private read<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      throw new AutomationPolicyUnavailableError('ledger read failed', {
        cause: error,
      });
    }
  }

  private transactionActive = false;

  private transaction<T>(work: () => T): T {
    // Intake combines the existing delivery and episode transitions in one commit.
    if (this.transactionActive) return work();
    try {
      this.db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      throw new AutomationPolicyUnavailableError('ledger busy or unavailable', {
        cause: error,
      });
    }
    try {
      this.transactionActive = true;
      const value = work();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // The original failure remains actionable.
      }
      if (error instanceof RangeError) throw error;
      throw new AutomationPolicyUnavailableError('ledger write failed', {
        cause: error,
      });
    } finally {
      this.transactionActive = false;
    }
  }
}
