/**
 * #3158: put a delegated task's result into the conversation that delegated
 * it, once, without the parent polling.
 *
 * Who is told. The `POST /delegations` route records ownership when the
 * context `request-delegation.ts` derived from a station-control caller
 * (`caller-derived` provenance) names that caller's own conversation as the
 * parent. Nothing a model writes (`parentTaskId`, a `_delegation` argument, a
 * root conversation id) can name the conversation a result wakes, and a
 * grandchild's result reaches only its own parent. `caller-derived` covers
 * every caller channel, including a copied (`bearer-exposed`) or app-held
 * (`delegated-custody`) token, so the route also records the attribution the
 * dispatch itself carried (`verified-bound` only for a bound caller acting for
 * an authenticated owner, otherwise `unattributed-agent`) and delivery replays
 * exactly that attribution, never a stronger one. That is no more than the
 * same caller can already do with `send_to_session` into its own Session.
 *
 * What triggers it. A child state TRANSITION, read from the durable event log
 * after the event was persisted (the bus publishes after the append) and
 * re-read at startup. A verified turn terminal or an engine exit records the
 * turn's settlement. The watchdog and start deadline can record liveness
 * notices. A saved Station supplies its own verified settlement through an
 * authenticated task read. An opened request records `needs_input` without
 * spending turn suppressions.
 *
 * Exactly once. Each transition is one row, keyed by the child conversation
 * and the transition (`settled:<session>:<turn>`), holding the text composed
 * from the child's stored output when the row was written, so every re-drive
 * sends identical text. The row's state is the ONE consumption record that
 * automatic delivery and `get_task` race through:
 *
 *   pending  --claim-->  claimed  --effect-->  delivered
 *      |                    |  (refused, no effect) -> pending, or its fence
 *      |                    |  (indeterminate) stays claimed; re-driven at
 *      |                    |   startup under the SAME delivery id
 *      +-- get_task read -> consumed     +-- interrupt_task -> cancelled
 *
 * A read that arrives while a row is claimed (an effect may be in flight)
 * cannot retract it; it sets a fence the row takes if the attempt turns out to
 * have had no effect. A row that keeps failing, or stays unconfirmed, is
 * settled `undeliverable` after a bounded number of attempts.
 *
 * Cancellation. An `interrupt_task` is recorded before its effect as two
 * kinds of record keyed by that interrupt's own token, so a refused interrupt
 * undoes only itself:
 *  - a single-use SUPPRESSION of the turn it stops. When that turn is not in
 *    the log yet, the suppression waits as the service's own pending
 *    interrupt does: every waiting one binds to the next turn that appears
 *    there within the service's pending-interrupt TTL (so refusing one leaves
 *    the others), and a terminal the service also drops its pending cancel
 *    on (not `runtime.error`), logged on the child's Session whether or not
 *    it settled a turn, drops those still waiting. A transition found late
 *    (after a restart) takes only suppressions older than this process; a
 *    turn running in this process only those made since it started. A
 *    bound one cancels that turn's result only if the turn did not complete
 *    normally (the interrupt stopped it). It is spent by its turn's
 *    settlement, whatever that cancels;
 *  - a LINK from each open row to the token. A row is cancelled while any link
 *    exists. A refusal deletes its own links and unspent suppression, and
 *    reopens a row only if no other link remains and the row is still
 *    `cancelled`: a later read, delivery or second interrupt wins.
 *
 * An interrupt the service reports stopped nothing (`no-active-turn`: no turn
 * running, or not the turn it named) is undone exactly as a refusal is.
 *
 * How it is delivered. Through `deliverSessionMessage` (`auto`): an idle
 * parent gets a new turn; a running one is steered only when its adapter
 * reports mid-turn steer; otherwise the row stays pending and is driven again
 * when the parent's turn ends (the durable next-turn input). The delivery id
 * is the start's `clientTurnId` and the steer's `clientInputId`, and the
 * branch and Session are recorded before the effect. Turn deduplication is
 * per Session, so an unconfirmed start is re-driven only into the Session it
 * named; if the parent has moved to another Session, the row is settled
 * `undeliverable` (possibly delivered) rather than started again.
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  deliverSessionMessage,
  parseSessionDeliveryDecision,
  type SessionDeliveryBranch,
  type SessionMessageDelivery,
  type SessionMessageDeliveryPorts,
  type SessionStartResult,
  type SessionSteerResult,
} from '@kontourai/monument';
import {
  CLIENT_ORIGIN_VERSION,
  type ClientOrigin,
  type ClientOriginSender,
  UNKNOWN_CLIENT_REPORTED_ORIGIN,
} from '@kontourai/station-contracts/client-origin';
import type { PullRequestLinkIdentity } from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  type InterruptTurnResult,
  PENDING_TURN_INTERRUPT_TTL_MS,
} from '@kontourai/station-contracts/orchestration';
import {
  isPrincipalRef,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import type { PullRequestFeedbackObservation } from '@kontourai/station-contracts/pull-request-feedback';
import {
  PR_WAIT_EVENTS,
  type PullRequestWaitOptions,
  type PullRequestWaitResult,
  pullRequestWaitStatus,
} from '@kontourai/station-contracts/pull-request-watch';
import type {
  CanonicalRuntimeEvent,
  RequestOpenedEvent,
  SessionStateChangedEvent,
} from '@kontourai/station-contracts/runtime-events';
import {
  INTERRUPTION_SENTENCES,
  type InterruptedWork,
} from '@kontourai/station-contracts/session-attention';
import {
  isSessionLifecycleState,
  isSessionLifecycleStateAtRest,
} from '@kontourai/station-contracts/session-lifecycle';
import { frameAgentMessage } from '@kontourai/station-shared/agent-message-frame';
import { errorMessage } from '../../utils/error-message.js';
import { isRecord } from '../../utils/is-record.js';
import { sameOwner } from '../identity/operator-owner.js';
import {
  sharedUntrustedContentLedger,
  type UntrustedContentLedger,
} from '../plugins/untrusted-content-policy.js';
import type { StartOwnerAttribution } from './session-owner-attribution.js';
import type { SessionSenderIdentity } from './session-sender-identity.js';
import {
  evaluateSessionWait,
  type SessionInterruptedTurn,
  type SessionSettledTurn,
  type SessionTurnWaitPorts,
  type SessionWaitFoldEvent,
} from './session-turn-wait.js';
import type { SqliteDatabase } from './sqlite-database.js';

/**
 * The origin a delivered result's turn records: Station's own server code,
 * never a person (`isPersonActor` stays false). Which child sent it is the
 * row's record here; projecting it as a turn's sender is #3419's
 * `delegation-result` kind.
 */
export const DELEGATION_RESULT_CLIENT_ORIGIN: ClientOrigin = Object.freeze({
  version: CLIENT_ORIGIN_VERSION,
  actor: Object.freeze({ kind: 'internal' as const }),
  reported: UNKNOWN_CLIENT_REPORTED_ORIGIN,
});

export type DelegationResultTransition =
  | 'settled'
  | 'stalled'
  | 'not_started'
  | 'needs_input'
  | 'blocked'
  | 'pull_request';

export type DelegationResultState =
  | 'pending'
  | 'claimed'
  | 'delivered'
  | 'consumed'
  | 'cancelled'
  /** The parent, child or source no longer authorizes this delivery. */
  | 'refused'
  /** Bounded attempts ran out; `result_json.reason` says whether it may have landed. */
  | 'undeliverable';

/** The most children one Station tracks; arming past it is refused, not evicted. */
const DELEGATION_RESULT_MAX_OWNERS = 10_000;
const MAX_SOURCE_DIGESTS = 128;

function validSourceDigests(values: unknown): values is string[] {
  return (
    Array.isArray(values) &&
    values.length > 0 &&
    values.length <= MAX_SOURCE_DIGESTS &&
    values.every(
      (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
    )
  );
}
/** Settled rows and idle owners are forgotten after this long. */
const DELEGATION_RESULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** The longest child output a delivery quotes; the rest stays in the child. */
const DELEGATION_RESULT_OUTPUT_MAX_CHARS = 8_000;
/** The most streamed text chunks one turn's output read takes. */
const DELEGATION_RESULT_OUTPUT_MAX_EVENTS = 2_000;
/** Failed or unconfirmed attempts before a row is settled `undeliverable`. */
const DELEGATION_RESULT_MAX_ATTEMPTS = 5;
/** How often a result asks again while nobody can say yet who it is for. */
const ACCESS_RECHECK_MS = 60_000;
/** Delays of the bounded re-checks after a refusal or failure. */
const RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 120_000] as const;
/**
 * How long a suppression for a turn the log has not shown yet waits for that
 * turn's `turn.started`: exactly as long as the orchestration service keeps
 * the interrupt itself armed for a turn that has not started
 * (`PENDING_TURN_INTERRUPT_TTL_MS`). A turn that appears later was not
 * stopped by this interrupt (its pending cancel had expired), so its result
 * is not suppressed. Valid while `now < created + window`, as the service's
 * `expiresAt` is.
 */
export const DELEGATION_RESULT_UNLOGGED_TURN_WINDOW_MS =
  PENDING_TURN_INTERRUPT_TTL_MS;
/** Startup reconciliation yields to the event loop after this many owners. */
const RECONCILE_CHUNK = 200;

export const DELEGATION_RESULT_DELIVERY_SCHEMA = `CREATE TABLE IF NOT EXISTS delegation_result_owners (
  child_conversation_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  parent_conversation_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  owner_attribution TEXT NOT NULL,
  owner_principal_json TEXT,
  child_agent TEXT,
  remote_environment_id TEXT,
  remote_grant_binding TEXT,
  remote_attempt_id TEXT,
  remote_initial_turn_id TEXT,
  start_failure_reason TEXT,
  armed_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS delegation_result_knowledge (
  child_conversation_id TEXT PRIMARY KEY,
  source_digests TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS delegation_result_session_watches (
  watch_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  cursor INTEGER NOT NULL,
  attention INTEGER NOT NULL,
  settle INTEGER NOT NULL DEFAULT 1,
  pending_json TEXT,
  cancelled INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS delegation_result_session_watches_session
  ON delegation_result_session_watches (session_id);
CREATE TABLE IF NOT EXISTS delegation_result_pull_request_watches (
  watch_id TEXT PRIMARY KEY,
  pr_key TEXT NOT NULL,
  identity_json TEXT NOT NULL,
  authorization_json TEXT,
  status_json TEXT,
  closed INTEGER NOT NULL DEFAULT 0,
  cancelled INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS delegation_result_pull_request_watches_pr
  ON delegation_result_pull_request_watches (pr_key, closed);
CREATE INDEX IF NOT EXISTS delegation_result_owners_task
  ON delegation_result_owners (task_id);
CREATE TABLE IF NOT EXISTS delegation_result_deliveries (
  child_conversation_id TEXT NOT NULL,
  transition_key TEXT NOT NULL,
  transition TEXT NOT NULL,
  parent_conversation_id TEXT NOT NULL,
  child_session_id TEXT NOT NULL,
  child_turn_id TEXT,
  outcome TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  text TEXT NOT NULL,
  state TEXT NOT NULL,
  fence TEXT,
  decision TEXT,
  unconfirmed TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  result_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (child_conversation_id, transition_key)
);
CREATE INDEX IF NOT EXISTS delegation_result_deliveries_open
  ON delegation_result_deliveries (state, parent_conversation_id);
CREATE TABLE IF NOT EXISTS delegation_result_suppressions (
  token TEXT PRIMARY KEY,
  child_conversation_id TEXT NOT NULL,
  turn_id TEXT,
  from_unlogged INTEGER NOT NULL DEFAULT 0,
  spent INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS delegation_result_suppressions_child
  ON delegation_result_suppressions (child_conversation_id, spent);
CREATE TABLE IF NOT EXISTS delegation_result_cancel_links (
  child_conversation_id TEXT NOT NULL,
  transition_key TEXT NOT NULL,
  token TEXT NOT NULL,
  PRIMARY KEY (child_conversation_id, transition_key, token)
);
CREATE INDEX IF NOT EXISTS delegation_result_cancel_links_token
  ON delegation_result_cancel_links (token)`;

/**
 * Bring a database written by an earlier version of this schema up to date.
 * `CREATE TABLE IF NOT EXISTS` leaves an existing table as it was, so every
 * column added since the tables first shipped is added here when missing.
 * Owners recorded before attribution was stored get `unattributed-agent`:
 * the weakest attribution, never an upgrade. A claimed row an earlier
 * version fenced as cancelled keeps that cancel as a link.
 */
export function migrateDelegationResultSchema(
  db: TransactionalSqliteDatabase,
): void {
  // All or nothing, so a crash cannot leave a column added but not
  // backfilled.
  writeTransaction(db, 'delegation_result_migration', () =>
    migrateDelegationResultSchemaNow(db),
  );
}

/** The EventStore connection, as far as a write transaction needs it. */
export type TransactionalSqliteDatabase = SqliteDatabase & {
  /** node:sqlite: true while any transaction or savepoint is open. */
  readonly isTransaction: boolean;
};

/**
 * Run `run` as one write transaction on a connection a peer runtime may be
 * writing to (a shared STATION_HOME, archive#2895).
 *
 * At top level it is `BEGIN IMMEDIATE`, as `EventStore` opens its own write
 * transactions (`reserveAttachmentCapacity`): the write lock is taken first,
 * through the busy timeout. A deferred transaction (a bare SAVEPOINT) that
 * reads before it writes holds a read snapshot when it asks for the write
 * lock, and SQLite then answers SQLITE_BUSY at once, without consulting the
 * busy handler, whenever a peer holds that lock. Nested in a caller's
 * transaction it is a SAVEPOINT, and the caller owns how the lock was taken.
 */
export function writeTransaction<T>(
  db: TransactionalSqliteDatabase,
  savepoint: string,
  run: () => T,
  mode: 'immediate' | 'deferred' = 'immediate',
): T {
  if (db.isTransaction) {
    db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const value = run();
      db.exec(`RELEASE ${savepoint}`);
      return value;
    } catch (error) {
      try {
        db.exec(`ROLLBACK TO ${savepoint}`);
        db.exec(`RELEASE ${savepoint}`);
      } catch {
        // The original failure is the one to report.
      }
      throw error;
    }
  }
  db.exec(mode === 'immediate' ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const value = run();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    try {
      // A failure SQLite already rolled back leaves nothing to roll back,
      // and "no transaction is active" must not replace the real error.
      if (db.isTransaction) db.exec('ROLLBACK');
    } catch {
      // The original failure is the one to report.
    }
    throw error;
  }
}

function migrateDelegationResultSchemaNow(db: SqliteDatabase): void {
  db.exec(DELEGATION_RESULT_DELIVERY_SCHEMA);
  const columns = (table: string) =>
    new Set(
      (
        db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
      ).map((column) => column.name),
    );
  const owners = columns('delegation_result_owners');
  if (!owners.has('owner_attribution'))
    db.exec(
      `ALTER TABLE delegation_result_owners
       ADD COLUMN owner_attribution TEXT NOT NULL DEFAULT 'unattributed-agent'`,
    );
  if (!owners.has('owner_principal_json'))
    db.exec(
      'ALTER TABLE delegation_result_owners ADD COLUMN owner_principal_json TEXT',
    );
  if (!owners.has('remote_environment_id'))
    db.exec(
      'ALTER TABLE delegation_result_owners ADD COLUMN remote_environment_id TEXT',
    );
  if (!owners.has('remote_grant_binding'))
    db.exec(
      'ALTER TABLE delegation_result_owners ADD COLUMN remote_grant_binding TEXT',
    );
  if (!owners.has('remote_attempt_id'))
    db.exec(
      'ALTER TABLE delegation_result_owners ADD COLUMN remote_attempt_id TEXT',
    );
  if (!owners.has('remote_initial_turn_id'))
    db.exec(
      'ALTER TABLE delegation_result_owners ADD COLUMN remote_initial_turn_id TEXT',
    );
  if (!owners.has('start_failure_reason'))
    db.exec(
      'ALTER TABLE delegation_result_owners ADD COLUMN start_failure_reason TEXT',
    );
  if (!owners.has('last_activity_at'))
    db.exec(
      `ALTER TABLE delegation_result_owners
       ADD COLUMN last_activity_at INTEGER NOT NULL DEFAULT 0`,
    );
  // Every run, not only when the column was just added: an owner left at the
  // column default by an interrupted earlier migration would otherwise read
  // as idle since 1970 and be pruned with its result undelivered.
  db.exec(
    `UPDATE delegation_result_owners SET last_activity_at = armed_at
     WHERE last_activity_at = 0`,
  );
  const watches = columns('delegation_result_session_watches');
  if (!watches.has('settle'))
    db.exec(
      'ALTER TABLE delegation_result_session_watches ADD COLUMN settle INTEGER NOT NULL DEFAULT 1',
    );
  if (!watches.has('cancelled'))
    db.exec(
      'ALTER TABLE delegation_result_session_watches ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0',
    );
  if (!watches.has('pending_json'))
    db.exec(
      'ALTER TABLE delegation_result_session_watches ADD COLUMN pending_json TEXT',
    );
  const prWatches = columns('delegation_result_pull_request_watches');
  if (!prWatches.has('cancelled'))
    db.exec(
      'ALTER TABLE delegation_result_pull_request_watches ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0',
    );
  if (!prWatches.has('authorization_json'))
    db.exec(
      'ALTER TABLE delegation_result_pull_request_watches ADD COLUMN authorization_json TEXT',
    );
  const deliveries = columns('delegation_result_deliveries');
  if (!deliveries.has('attempts'))
    db.exec(
      `ALTER TABLE delegation_result_deliveries
       ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`,
    );
  if (!deliveries.has('unconfirmed'))
    db.exec(
      'ALTER TABLE delegation_result_deliveries ADD COLUMN unconfirmed TEXT',
    );
  const suppressions = columns('delegation_result_suppressions');
  if (!suppressions.has('from_unlogged')) {
    db.exec(
      `ALTER TABLE delegation_result_suppressions
       ADD COLUMN from_unlogged INTEGER NOT NULL DEFAULT 0`,
    );
    // An earlier version wrote an unlogged-turn suppression as a row with no
    // turn yet. Left at the default it would read as one that NAMED its
    // turn and cancel even a turn that completed normally. A bound unspent
    // row cannot be told apart from an explicit one and stays explicit.
    db.exec(
      `UPDATE delegation_result_suppressions SET from_unlogged = 1
       WHERE turn_id IS NULL AND spent = 0`,
    );
  }
  db.exec(
    `INSERT OR IGNORE INTO delegation_result_cancel_links
       (child_conversation_id, transition_key, token)
     SELECT child_conversation_id, transition_key, 'migrated-cancel'
     FROM delegation_result_deliveries
     WHERE state = 'claimed' AND fence = 'cancelled'`,
  );
  db.exec(
    `UPDATE delegation_result_deliveries SET fence = NULL
     WHERE state = 'claimed' AND fence = 'cancelled'`,
  );
}

/** Who a delivery acts as: exactly what the delegating dispatch carried. */
export interface DelegationResultActor {
  readonly userId: string;
  readonly attribution: StartOwnerAttribution;
  readonly principal?: PrincipalRef;
}

export interface DelegationResultOwner {
  readonly childConversationId: string;
  readonly taskId: string;
  readonly parentConversationId: string;
  readonly actor: DelegationResultActor;
  readonly childAgent?: string;
  readonly armedAt: number;
  readonly remoteEnvironmentId?: string;
  readonly remoteAttempt?: {
    readonly attemptId: string;
    readonly grantBinding: string;
    readonly turnId: string;
  };
  readonly startFailureReason?: string;
}

interface PullRequestWatchAuthorization extends PullRequestWaitOptions {
  readonly sourceConversationId: string;
  readonly projectId: string;
}

interface PullRequestWatchStatus {
  readonly reviewIds?: string[];
  readonly decision?: string;
  readonly approvalRequired?: boolean;
  readonly conflict?: boolean;
  readonly checks?: 'passed' | 'failed' | 'pending';

  readonly state: PullRequestFeedbackObservation['state'];
  readonly head: string;
  readonly required?: 'failed' | 'passed';
  readonly removal?: string;
}

interface PendingSessionWatch {
  readonly branch: SessionDeliveryBranch;
  readonly conversationId: string;
  readonly deliveryId: string;
}

interface SessionWatch {
  readonly sessionId: string;
  readonly turnId: string;
  readonly cursor: number;
  readonly attention: boolean;
  readonly settle?: boolean;
  readonly cancelled?: boolean;
  readonly pending?: PendingSessionWatch;
}

export type DelegationResultArm = Pick<
  DelegationResultOwner,
  | 'childConversationId'
  | 'taskId'
  | 'parentConversationId'
  | 'actor'
  | 'remoteEnvironmentId'
  | 'remoteAttempt'
> & { readonly childAgent?: string };

/**
 * A settled turn's outcome, or `interrupted`: a Station restart cut the
 * child's turn off, and recovery closed it without settling it.
 */
export type DelegationResultOutcome =
  | SessionSettledTurn['outcome']
  | 'interrupted'
  | 'stalled'
  | 'not_started'
  | 'needs-input'
  | 'pull-request-status';

export interface DelegationResultRow {
  readonly childConversationId: string;
  readonly transitionKey: string;
  readonly transition: DelegationResultTransition;
  readonly parentConversationId: string;
  readonly childSessionId: string;
  readonly childTurnId?: string;
  readonly outcome: DelegationResultOutcome;
  readonly deliveryId: string;
  readonly text: string;
  readonly state: DelegationResultState;
  readonly fence?: 'consumed';
  readonly decision?: string;
  /** The branch and Session of an attempt that may have landed; sticky. */
  readonly unconfirmed?: string;
  readonly attempts: number;
}

/** Who asked to cancel: the recorded parent conversation, or its owner in person. */
export type DelegationResultCanceller =
  | { readonly kind: 'conversation'; readonly conversationId: string }
  | { readonly kind: 'person'; readonly userId: string };

/** A provisional cancel, undone if the interrupt it guards is refused. */
export interface DelegationResultCancellation {
  readonly childConversationId: string;
  readonly token: string;
}

function changes(result: unknown): number {
  const value = (result as { changes?: number | bigint } | undefined)?.changes;
  return typeof value === 'bigint' ? Number(value) : (value ?? 0);
}

function parsePrincipal(value: unknown): PrincipalRef | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return isPrincipalRef(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export type ConfirmedDelegationDelivery = Extract<
  SessionMessageDelivery,
  { outcome: 'started' | 'steered' }
>;

/** The durable delivery records and their conditional state transitions. */
export function createSqliteDelegationResultStore(
  db: TransactionalSqliteDatabase,
  now: () => number = () => Date.now(),
) {
  const ownerOf = (row: Record<string, unknown>): DelegationResultOwner => {
    const principal = parsePrincipal(row.owner_principal_json);
    return {
      childConversationId: String(row.child_conversation_id),
      taskId: String(row.task_id),
      parentConversationId: String(row.parent_conversation_id),
      actor: {
        userId: String(row.owner_user_id),
        attribution: row.owner_attribution as StartOwnerAttribution,
        ...(principal ? { principal } : {}),
      },
      ...(row.child_agent ? { childAgent: String(row.child_agent) } : {}),
      armedAt: Number(row.armed_at),
      ...(typeof row.start_failure_reason === 'string'
        ? { startFailureReason: row.start_failure_reason }
        : {}),
      ...(typeof row.remote_environment_id === 'string'
        ? { remoteEnvironmentId: row.remote_environment_id }
        : {}),
      ...(typeof row.remote_attempt_id === 'string' &&
      typeof row.remote_grant_binding === 'string' &&
      typeof row.remote_initial_turn_id === 'string'
        ? {
            remoteAttempt: {
              attemptId: row.remote_attempt_id,
              grantBinding: row.remote_grant_binding,
              turnId: row.remote_initial_turn_id,
            },
          }
        : {}),
    };
  };
  const rowOf = (row: Record<string, unknown>): DelegationResultRow => ({
    childConversationId: String(row.child_conversation_id),
    transitionKey: String(row.transition_key),
    transition: row.transition as DelegationResultTransition,
    parentConversationId: String(row.parent_conversation_id),
    childSessionId: String(row.child_session_id),
    ...(row.child_turn_id ? { childTurnId: String(row.child_turn_id) } : {}),
    outcome: row.outcome as DelegationResultOutcome,
    deliveryId: String(row.delivery_id),
    text: String(row.text),
    state: row.state as DelegationResultState,
    ...(row.fence === 'consumed' ? { fence: 'consumed' as const } : {}),
    ...(row.decision ? { decision: String(row.decision) } : {}),
    ...(row.unconfirmed ? { unconfirmed: String(row.unconfirmed) } : {}),
    attempts: Number(row.attempts ?? 0),
  });
  const rowKey = (
    row: Pick<DelegationResultRow, 'childConversationId' | 'transitionKey'>,
  ) => [row.childConversationId, row.transitionKey];
  const ownerCount = () =>
    (
      db
        .prepare('SELECT COUNT(*) AS total FROM delegation_result_owners')
        .get() as { total: number }
    ).total;
  /** The state a claim falls back to when its attempt had no effect. */
  const RELEASED_STATE = `CASE
    WHEN fence = 'consumed' THEN 'consumed'
    WHEN EXISTS (SELECT 1 FROM delegation_result_cancel_links link
      WHERE link.child_conversation_id = delegation_result_deliveries.child_conversation_id
        AND link.transition_key = delegation_result_deliveries.transition_key)
      THEN 'cancelled'
    ELSE 'pending' END`;
  const readOwner = (childConversationId: string) => {
    const row = db
      .prepare(
        'SELECT * FROM delegation_result_owners WHERE child_conversation_id = ?',
      )
      .get(childConversationId) as Record<string, unknown> | undefined;
    return row ? ownerOf(row) : undefined;
  };
  /**
   * One transition, all or nothing, holding the write lock from its first
   * statement (see `writeTransaction`): `arm` and `spendSuppressions` read
   * before they write.
   */
  let savepoints = 0;
  const atomically = <T>(run: () => T): T => {
    savepoints += 1;
    return writeTransaction(db, `delegation_result_${savepoints}`, run);
  };
  const unloggedSince = () => now() - DELEGATION_RESULT_UNLOGGED_TURN_WINDOW_MS;
  /** When this store was opened: the start of this process's live events. */
  const openedAt = now();
  /**
   * Forget the unlogged-turn suppressions no turn has taken yet, or only
   * those created before `createdBefore` (see `record`).
   */
  const dropUnbound = (childConversationId: string, createdBefore?: number) =>
    db
      .prepare(
        `DELETE FROM delegation_result_suppressions
         WHERE child_conversation_id = ? AND spent = 0 AND turn_id IS NULL
           AND created_at < ?`,
      )
      .run(childConversationId, createdBefore ?? Number.MAX_SAFE_INTEGER);
  /**
   * A turn is now in the log: drop unlogged-turn suppressions past their
   * window, then bind EVERY one still waiting to this turn, unless one is
   * already bound to it. This mirrors the service, which keeps ONE pending
   * interrupt per thread (a second replaces the first) and applies it to the
   * thread's next `turn.started` only (`CooperativeStop
   * .recordPendingTurnInterrupt` / `applyPendingTurnInterrupt`): however many
   * interrupts preceded this turn, they stop this turn or nothing, so they
   * are bound together, spent together, and none can reach a later turn.
   * Keeping each one (rather than only the newest) is what lets a refusal
   * undo just itself: the service still holds the other interrupt's pending
   * cancel, and its suppression must still be here when that cancel stops
   * the turn, whichever of them was refused.
   *
   * `epoch` is which suppressions this turn may take. A turn running in this
   * process (`since-open`: its `turn.started` or terminal landed live, or it
   * is open in the log) takes only those created since the store opened:
   * the service's pending interrupts are in memory, so one recorded before a
   * restart can no longer stop anything. A transition found late
   * (`before-open`; see `record`) takes only the older ones.
   */
  const bindUnlogged = (
    childConversationId: string,
    turnId: string,
    epoch: 'since-open' | 'before-open',
  ) => {
    db.prepare(
      `DELETE FROM delegation_result_suppressions
       WHERE child_conversation_id = ? AND spent = 0 AND turn_id IS NULL
         AND created_at <= ?`,
    ).run(childConversationId, unloggedSince());
    const bound = db
      .prepare(
        `SELECT 1 AS present FROM delegation_result_suppressions
         WHERE child_conversation_id = ? AND turn_id = ? AND from_unlogged = 1`,
      )
      .get(childConversationId, turnId);
    if (bound) return;
    db.prepare(
      `UPDATE delegation_result_suppressions SET turn_id = ?
       WHERE child_conversation_id = ? AND spent = 0 AND turn_id IS NULL
         AND created_at >= ? AND created_at < ?`,
    ).run(
      turnId,
      childConversationId,
      epoch === 'since-open' ? openedAt : 0,
      epoch === 'since-open' ? Number.MAX_SAFE_INTEGER : openedAt,
    );
  };
  /**
   * Spend every unspent suppression bound to this turn, once, and return the
   * tokens whose cancel applies. The two kinds deliberately differ for a turn
   * that completed normally:
   *  - a suppression for a turn the interrupt NAMED (it was in the log)
   *    cancels the result whatever the outcome: the parent asked to stop that
   *    turn, so even a completion that won the race is not pushed to it;
   *  - an unlogged-turn suppression cancels only a turn that did not complete
   *    normally. It was bound by position (the next turn the log showed), not
   *    by identity, so a turn that completed normally is delivered: either
   *    the interrupt lost the race or that turn was not the one it stopped.
   */
  const spend = (
    childConversationId: string,
    turnId: string,
    outcome: DelegationResultOutcome,
  ): string[] => {
    const matched = db
      .prepare(
        `SELECT token, from_unlogged FROM delegation_result_suppressions
         WHERE child_conversation_id = ? AND turn_id = ? AND spent = 0`,
      )
      .all(childConversationId, turnId) as {
      token: string;
      from_unlogged: number;
    }[];
    for (const { token } of matched)
      db.prepare(
        'UPDATE delegation_result_suppressions SET spent = 1 WHERE token = ?',
      ).run(token);
    return matched
      .filter(
        (suppression) =>
          suppression.from_unlogged !== 1 || outcome !== 'completed',
      )
      .map((suppression) => suppression.token);
  };
  const prune = () => {
    const cutoff = now() - DELEGATION_RESULT_RETENTION_MS;
    db.prepare(
      `DELETE FROM delegation_result_deliveries
       WHERE updated_at < ? AND state NOT IN ('pending', 'claimed')`,
    ).run(cutoff);
    db.prepare(
      `DELETE FROM delegation_result_cancel_links WHERE NOT EXISTS (
         SELECT 1 FROM delegation_result_deliveries row
         WHERE row.child_conversation_id = delegation_result_cancel_links.child_conversation_id
           AND row.transition_key = delegation_result_cancel_links.transition_key)`,
    ).run();
    db.prepare(
      'DELETE FROM delegation_result_suppressions WHERE created_at < ?',
    ).run(cutoff);
    db.prepare(
      `DELETE FROM delegation_result_owners WHERE last_activity_at < ?
       AND child_conversation_id NOT IN (
         SELECT child_conversation_id FROM delegation_result_deliveries
         WHERE state IN ('pending', 'claimed'))`,
    ).run(cutoff);
    // Manual reads can still project old events after the delivery owner
    // expires. Keep the dependency until its conversation history is gone.
    if (
      db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE name='orchestration_events'",
        )
        .get()
    )
      db.prepare(
        `DELETE FROM delegation_result_knowledge WHERE updated_at < ?
         AND NOT EXISTS (SELECT 1 FROM delegation_result_owners owner
           WHERE owner.child_conversation_id = delegation_result_knowledge.child_conversation_id)
         AND NOT EXISTS (SELECT 1 FROM orchestration_events event
           WHERE event.thread_id = delegation_result_knowledge.child_conversation_id)
         AND NOT EXISTS (SELECT 1 FROM orchestration_conversation_sessions session
           WHERE session.conversation_id = delegation_result_knowledge.child_conversation_id)`,
      ).run(cutoff);
    db.exec(`DELETE FROM delegation_result_pull_request_watches WHERE NOT EXISTS (
      SELECT 1 FROM delegation_result_owners WHERE child_conversation_id = watch_id
    )`);
    db.exec(`DELETE FROM delegation_result_session_watches WHERE NOT EXISTS (
      SELECT 1 FROM delegation_result_owners WHERE child_conversation_id = watch_id
    )`);
  };

  // A child may read a source before the dispatch receipt arms its parent.
  // Track only registration digests. Never drop an earlier dependency to fit a new one.
  const knowledgeReads = (id: string) => {
    const row = db
      .prepare(
        'SELECT source_digests FROM delegation_result_knowledge WHERE child_conversation_id = ?',
      )
      .get(id) as { source_digests: string } | undefined;
    if (!row) return [];
    const parsed: unknown = JSON.parse(row.source_digests);
    if (!validSourceDigests(parsed))
      throw new Error('Invalid delegated source record.');
    return parsed;
  };
  return {
    knowledgeReads,
    rememberKnowledgeReads(id: string, digests: readonly string[]): boolean {
      if (!id || !validSourceDigests(digests)) return false;
      return atomically(() => {
        const previous = knowledgeReads(id);
        const combined = new Set([...previous, ...digests]);
        if (combined.size > MAX_SOURCE_DIGESTS) return false;
        if (combined.size === previous.length) return true;
        if (!previous.length) {
          const full = () =>
            (
              db
                .prepare(
                  'SELECT COUNT(*) AS total FROM delegation_result_knowledge',
                )
                .get() as { total: number }
            ).total >= DELEGATION_RESULT_MAX_OWNERS;
          if (full()) {
            prune();
            if (full()) return false;
          }
        }
        db.prepare(
          `INSERT INTO delegation_result_knowledge (child_conversation_id,source_digests,updated_at)
           VALUES (?,?,?) ON CONFLICT(child_conversation_id) DO UPDATE SET
           source_digests = excluded.source_digests, updated_at = excluded.updated_at`,
        ).run(id, JSON.stringify([...combined]), now());
        return true;
      });
    },
    /**
     * Record ownership once; a later arm of the same child keeps the first.
     * At the cap, expired owners are pruned first; still full is a refusal.
     */
    arm(owner: DelegationResultArm): 'armed' | 'already-armed' | 'capacity' {
      return atomically(() => this.armNow(owner));
    },
    armNow(owner: DelegationResultArm): 'armed' | 'already-armed' | 'capacity' {
      if (readOwner(owner.childConversationId)) return 'already-armed';
      if (ownerCount() >= DELEGATION_RESULT_MAX_OWNERS) {
        prune();
        if (ownerCount() >= DELEGATION_RESULT_MAX_OWNERS) return 'capacity';
      }
      const at = now();
      const inserted = db
        .prepare(
          `INSERT OR IGNORE INTO delegation_result_owners
             (child_conversation_id, task_id, parent_conversation_id, owner_user_id,
              owner_attribution, owner_principal_json, child_agent, armed_at, last_activity_at,
              remote_environment_id, remote_attempt_id, remote_grant_binding, remote_initial_turn_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          owner.childConversationId,
          owner.taskId,
          owner.parentConversationId,
          owner.actor.userId,
          owner.actor.attribution,
          owner.actor.principal ? JSON.stringify(owner.actor.principal) : null,
          owner.childAgent ?? null,
          at,
          at,
          owner.remoteEnvironmentId ?? null,
          owner.remoteAttempt?.attemptId ?? null,
          owner.remoteAttempt?.grantBinding ?? null,
          owner.remoteAttempt?.turnId ?? null,
        );
      return changes(inserted) > 0 ? 'armed' : 'already-armed';
    },
    recordStartFailure(childConversationId: string, reason: string): void {
      db.prepare(
        'UPDATE delegation_result_owners SET start_failure_reason = ? WHERE child_conversation_id = ?',
      ).run(reason, childConversationId);
    },
    armSessionWatch(owner: DelegationResultArm, watch: SessionWatch) {
      return atomically(() => {
        const result = this.armNow(owner);
        if (result === 'armed')
          db.prepare(
            `INSERT INTO delegation_result_session_watches
               (watch_id, session_id, turn_id, cursor, attention, settle, pending_json)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            owner.childConversationId,
            watch.sessionId,
            watch.turnId,
            watch.cursor,
            Number(watch.attention),
            Number(watch.settle !== false),
            watch.pending ? JSON.stringify(watch.pending) : null,
          );
        return result;
      });
    },
    sessionWatch(watchId: string): SessionWatch | undefined {
      const row = db
        .prepare(
          `SELECT session_id, turn_id, cursor, attention, settle, cancelled, pending_json
         FROM delegation_result_session_watches WHERE watch_id = ?`,
        )
        .get(watchId) as
        | {
            session_id: string;
            turn_id: string;
            cursor: number;
            attention: number;
            settle: number;
            cancelled: number;
            pending_json: string | null;
          }
        | undefined;
      return (
        row && {
          sessionId: row.session_id,
          turnId: row.turn_id,
          cursor: row.cursor,
          attention: row.attention === 1,
          settle: row.settle === 1,
          cancelled: row.cancelled === 1,
          ...(row.pending_json
            ? { pending: JSON.parse(row.pending_json) as PendingSessionWatch }
            : {}),
        }
      );
    },
    activateSessionWatch(
      watchId: string,
      sessionId: string,
      turnId: string,
    ): boolean {
      return (
        changes(
          db
            .prepare(
              `UPDATE delegation_result_session_watches
         SET cursor = CASE WHEN session_id = ? THEN cursor ELSE 0 END,
             session_id = ?, turn_id = ?, pending_json = NULL
         WHERE watch_id = ? AND pending_json IS NOT NULL AND cancelled = 0`,
            )
            .run(sessionId, sessionId, turnId, watchId),
        ) > 0
      );
    },
    dropPendingWatch(watchId: string): void {
      atomically(() => {
        const deleted = changes(
          db
            .prepare(
              `DELETE FROM delegation_result_session_watches
           WHERE watch_id = ? AND pending_json IS NOT NULL AND cancelled = 0`,
            )
            .run(watchId),
        );
        if (deleted)
          db.prepare(
            'DELETE FROM delegation_result_owners WHERE child_conversation_id = ?',
          ).run(watchId);
      });
    },
    confirmedSteerWatchTurn(
      sessionId: string,
      deliveryId: string,
    ): string | undefined {
      const result = db
        .prepare(
          'SELECT confirmed_turn_id FROM orchestration_steer_inputs WHERE thread_id = ? AND client_input_id = ?',
        )
        .get(sessionId, deliveryId) as
        | { confirmed_turn_id: string | null }
        | undefined;
      return result?.confirmed_turn_id ?? undefined;
    },
    watchesForSession(sessionId: string): string[] {
      return (
        db
          .prepare(
            `SELECT watch_id FROM delegation_result_session_watches
         WHERE session_id = ? AND cancelled = 0 AND NOT EXISTS (
           SELECT 1 FROM delegation_result_deliveries
           WHERE child_conversation_id = watch_id AND transition = 'settled'
         )`,
          )
          .all(sessionId) as { watch_id: string }[]
      ).map(({ watch_id }) => watch_id);
    },
    armPullRequestWatch(
      owner: DelegationResultArm,
      prKey: string,
      identity: PullRequestLinkIdentity,
      authorization: PullRequestWatchAuthorization,
    ) {
      return atomically(() => {
        const result = this.armNow(owner);
        const binding = JSON.stringify({
          ...authorization,
          generation: randomUUID(),
        });
        if (result === 'armed')
          db.prepare(
            `INSERT INTO delegation_result_pull_request_watches
               (watch_id, pr_key, identity_json, authorization_json) VALUES (?, ?, ?, ?)`,
          ).run(
            owner.childConversationId,
            prKey,
            JSON.stringify(identity),
            binding,
          );
        if (result === 'already-armed') {
          const previous = readOwner(owner.childConversationId);
          if (
            previous?.parentConversationId === owner.parentConversationId &&
            previous.actor.userId === owner.actor.userId &&
            changes(
              db
                .prepare(
                  `UPDATE delegation_result_pull_request_watches
                 SET authorization_json = ?, status_json = NULL, closed = 0, cancelled = 0
                 WHERE watch_id = ? AND pr_key = ? AND (cancelled = 1 OR closed = 1)
                    AND NOT EXISTS (SELECT 1 FROM delegation_result_deliveries delivery
                      WHERE delivery.child_conversation_id = watch_id AND delivery.state IN ('pending','claimed') AND delivery.fence IS NULL)`,
                )
                .run(binding, owner.childConversationId, prKey),
            )
          ) {
            db.prepare(
              `UPDATE delegation_result_owners
               SET owner_attribution = ?, owner_principal_json = ? WHERE child_conversation_id = ?`,
            ).run(
              owner.actor.attribution,
              owner.actor.principal
                ? JSON.stringify(owner.actor.principal)
                : null,
              owner.childConversationId,
            );
            this.touchOwner(owner.childConversationId);
            return 'armed';
          }
          const original = this.pullRequestWatchAuthorization(
            owner.childConversationId,
          );
          if (
            !original ||
            db
              .prepare(
                'SELECT 1 FROM delegation_result_pull_request_watches WHERE watch_id = ? AND closed = 1',
              )
              .get(owner.childConversationId) ||
            previous?.actor.userId !== owner.actor.userId ||
            previous.parentConversationId !== owner.parentConversationId ||
            original.sourceConversationId !==
              authorization.sourceConversationId ||
            original.projectId !== authorization.projectId ||
            original.until !== authorization.until ||
            JSON.stringify(original.notifyOn) !==
              JSON.stringify(authorization.notifyOn)
          )
            return 'conflict' as const;
        }
        return result;
      });
    },
    pullRequestWatchAuthorization(
      watchId: string,
    ): (PullRequestWatchAuthorization & { generation?: string }) | undefined {
      const row = db
        .prepare(
          'SELECT authorization_json FROM delegation_result_pull_request_watches WHERE watch_id = ? AND cancelled = 0',
        )
        .get(watchId) as { authorization_json: string | null } | undefined;
      if (!row?.authorization_json) return undefined;
      const value = JSON.parse(
        row.authorization_json,
      ) as Partial<PullRequestWatchAuthorization> & { generation?: string };
      if (
        typeof value.sourceConversationId !== 'string' ||
        typeof value.projectId !== 'string'
      )
        return undefined;
      return {
        sourceConversationId: value.sourceConversationId,
        projectId: value.projectId,
        ...(value.until ? { until: value.until } : {}),
        ...(value.notifyOn ? { notifyOn: value.notifyOn } : {}),
        ...(value.generation ? { generation: value.generation } : {}),
      };
    },
    isPullRequestWatch(watchId: string): boolean {
      return Boolean(
        db
          .prepare(
            'SELECT 1 FROM delegation_result_pull_request_watches WHERE watch_id = ?',
          )
          .get(watchId),
      );
    },
    activePullRequestWaits() {
      const rows = db
        .prepare(`SELECT w.pr_key, o.parent_conversation_id, o.armed_at,
        json_extract(w.authorization_json,'$.sourceConversationId') AS source,
        json_extract(w.authorization_json,'$.until') AS goal
        FROM delegation_result_pull_request_watches w JOIN delegation_result_owners o
        ON w.watch_id=o.child_conversation_id
        WHERE w.cancelled=0 AND w.closed=0`)
        .all();
      return rows.flatMap((row) =>
        isRecord(row) &&
        typeof row.pr_key === 'string' &&
        typeof row.parent_conversation_id === 'string' &&
        typeof row.armed_at === 'number' &&
        typeof row.source === 'string'
          ? [
              {
                key: row.pr_key,
                chat: row.parent_conversation_id,
                source: row.source,
                since: new Date(row.armed_at).toISOString(),
                until: typeof row.goal === 'string' ? row.goal : 'status',
              },
            ]
          : [],
      );
    },
    watchedPullRequests(): {
      prKey: string;
      identity: PullRequestLinkIdentity;
    }[] {
      const rows = db
        .prepare(
          `SELECT DISTINCT pr_key, identity_json
         FROM delegation_result_pull_request_watches watch
         WHERE cancelled = 0 AND (closed = 0 OR EXISTS (
           SELECT 1 FROM delegation_result_deliveries delivery
           WHERE delivery.child_conversation_id = watch.watch_id
             AND delivery.state IN ('pending', 'claimed') AND delivery.fence IS NULL
         )) ORDER BY pr_key`,
        )
        .all() as { pr_key: string; identity_json: string }[];
      return rows.map((row) => ({
        prKey: row.pr_key,
        identity: JSON.parse(row.identity_json) as PullRequestLinkIdentity,
      }));
    },
    observePullRequestWatch(
      prKey: string,
      status: PullRequestWatchStatus,
      event: (
        prior: PullRequestWatchStatus | undefined,
        owner: DelegationResultOwner,
      ) => boolean | 'finish',
    ): string[] {
      return atomically(() => {
        const rows = db
          .prepare(
            `SELECT watch_id, status_json, closed FROM delegation_result_pull_request_watches
           WHERE pr_key = ? AND cancelled = 0`,
          )
          .all(prKey) as {
          watch_id: string;
          status_json: string | null;
          closed: number;
        }[];
        for (const row of rows) {
          if (row.closed) continue;
          const owner = readOwner(row.watch_id);
          if (!owner) continue;
          const prior = row.status_json
            ? (JSON.parse(row.status_json) as PullRequestWatchStatus)
            : undefined;
          const outcome = event(prior, owner);
          if (!outcome) continue;
          db.prepare(
            `UPDATE delegation_result_pull_request_watches SET status_json = ?, closed = ?
             WHERE watch_id = ?`,
          ).run(
            JSON.stringify(status),
            Number(outcome === 'finish' || status.state !== 'OPEN'),
            row.watch_id,
          );
          this.touchOwner(row.watch_id);
        }
        return rows.map(({ watch_id }) => watch_id);
      });
    },
    cancelWatch(watchId: string, parentConversationId: string, userId: string) {
      return atomically(() => {
        const owner = readOwner(watchId);
        if (
          owner?.parentConversationId !== parentConversationId ||
          !sameOwner(owner.actor.userId, userId)
        )
          return undefined;
        const sessionRows = changes(
          db
            .prepare(
              'UPDATE delegation_result_session_watches SET cancelled = 1 WHERE watch_id = ?',
            )
            .run(watchId),
        );
        const prRows = changes(
          db
            .prepare(
              'UPDATE delegation_result_pull_request_watches SET cancelled = 1 WHERE watch_id = ?',
            )
            .run(watchId),
        );
        if (!sessionRows && !prRows) return undefined;
        const inFlight = this.listForChild(watchId).some(
          ({ state }) => state === 'claimed',
        );
        this.consumeNow(watchId);
        this.touchOwner(watchId);
        return { cancelled: true as const, inFlight };
      });
    },
    owner: readOwner,
    /** The owner a task reference names: its conversation id or task id. */
    ownerByReference(
      reference: string,
      remoteEnvironmentId?: string,
    ): DelegationResultOwner | undefined {
      const row = db
        .prepare(
          `SELECT * FROM delegation_result_owners
           WHERE (child_conversation_id = ? OR task_id = ? OR task_id = ?)
             AND remote_environment_id IS ?
             AND NOT EXISTS (
               SELECT 1 FROM delegation_result_session_watches
               WHERE watch_id = child_conversation_id
             )
             AND NOT EXISTS (
               SELECT 1 FROM delegation_result_pull_request_watches
               WHERE watch_id = child_conversation_id
             )
           LIMIT 1`,
        )
        .get(
          reference,
          reference,
          `task:${reference}`,
          remoteEnvironmentId ?? null,
        ) as Record<string, unknown> | undefined;
      return row ? ownerOf(row) : undefined;
    },
    listOwners(limit = DELEGATION_RESULT_MAX_OWNERS): DelegationResultOwner[] {
      return (
        db
          .prepare(
            'SELECT * FROM delegation_result_owners ORDER BY armed_at DESC LIMIT ?',
          )
          .all(limit) as Record<string, unknown>[]
      ).map(ownerOf);
    },
    has(childConversationId: string, transitionKey: string): boolean {
      return (
        db
          .prepare(
            `SELECT 1 AS present FROM delegation_result_deliveries
             WHERE child_conversation_id = ? AND transition_key = ?`,
          )
          .get(childConversationId, transitionKey) !== undefined
      );
    },
    /** When this store was opened (see `record`'s `caughtUp`). */
    openedAt,
    /**
     * Insert a transition's row once, and in the same transaction spend the
     * suppressions its turn matches: the row is cancelled and linked to each
     * applying token, so a refused interrupt can reopen it. Returns whether
     * this call wrote the row; a suppression is never spent by a row that
     * was not written.
     *
     * `caughtUp`: the transition is found late, not as its terminal event
     * landed (startup reconciliation, an arm, a read or a reopen got there
     * first). An armed child's terminals are recorded as they land from the
     * moment this store opens, and no interrupt can suppress a child before
     * it is armed, so a late transition's terminal came before either: an
     * unlogged-turn suppression created since the store opened waits for a
     * later turn and is neither bound to this transition nor dropped by it.
     * Only those created before the store opened (whose interrupts may have
     * been for this turn) are. Conversely a transition recorded as it lands
     * binds only suppressions created since the store opened (see
     * `bindUnlogged`).
     */
    record(
      row: Omit<
        DelegationResultRow,
        'fence' | 'decision' | 'unconfirmed' | 'attempts' | 'state'
      >,
      options: {
        readonly caughtUp?: boolean;
        readonly suppressWake?: boolean;
      } = {},
    ): boolean {
      const waitingBefore = options.caughtUp ? openedAt : undefined;
      return atomically(() => {
        const at = now();
        const written =
          changes(
            db
              .prepare(
                `INSERT OR IGNORE INTO delegation_result_deliveries
                   (child_conversation_id, transition_key, transition, parent_conversation_id,
                    child_session_id, child_turn_id, outcome, delivery_id, text, state,
                    created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                row.childConversationId,
                row.transitionKey,
                row.transition,
                row.parentConversationId,
                row.childSessionId,
                row.childTurnId ?? null,
                row.outcome,
                row.deliveryId,
                row.text,
                options.suppressWake ? 'consumed' : 'pending',
                at,
                at,
              ),
          ) > 0;
        if (!written) return false;
        this.touchOwner(row.childConversationId);
        if (row.transition !== 'settled') return true;
        if (row.childTurnId) {
          bindUnlogged(
            row.childConversationId,
            row.childTurnId,
            options.caughtUp ? 'before-open' : 'since-open',
          );
          const tokens = spend(
            row.childConversationId,
            row.childTurnId,
            row.outcome,
          );
          for (const token of tokens)
            db.prepare(
              `INSERT OR IGNORE INTO delegation_result_cancel_links
                 (child_conversation_id, transition_key, token) VALUES (?, ?, ?)`,
            ).run(row.childConversationId, row.transitionKey, token);
          if (tokens.length > 0)
            db.prepare(
              `UPDATE delegation_result_deliveries SET state = 'cancelled'
               WHERE child_conversation_id = ? AND transition_key = ?`,
            ).run(row.childConversationId, row.transitionKey);
        }
        // A terminal ends a pending interrupt the turns so far did not take,
        // so a stale cancel cannot reach a turn started later: exactly the
        // terminals on which the service drops its own pending cancel
        // (`turn.completed`, `turn.aborted`, `session.exited`;
        // `CooperativeStop.applyPendingTurnInterrupt`). A `runtime.error`
        // leaves the service's cancel armed for the next turn, so it leaves
        // the suppression waiting for that turn too.
        if (row.outcome !== 'error')
          dropUnbound(row.childConversationId, waitingBefore);
        return true;
      });
    },
    /** The owner's child is active: keep it from being pruned as idle. */
    touchOwner(childConversationId: string): void {
      db.prepare(
        `UPDATE delegation_result_owners SET last_activity_at = ?
         WHERE child_conversation_id = ?`,
      ).run(now(), childConversationId);
    },
    read(
      childConversationId: string,
      transitionKey: string,
    ): DelegationResultRow | undefined {
      const row = db
        .prepare(
          `SELECT * FROM delegation_result_deliveries
           WHERE child_conversation_id = ? AND transition_key = ?`,
        )
        .get(childConversationId, transitionKey) as
        | Record<string, unknown>
        | undefined;
      return row ? rowOf(row) : undefined;
    },
    listForChild(childConversationId: string): DelegationResultRow[] {
      return (
        db
          .prepare(
            `SELECT * FROM delegation_result_deliveries
             WHERE child_conversation_id = ? ORDER BY created_at ASC`,
          )
          .all(childConversationId) as Record<string, unknown>[]
      ).map(rowOf);
    },
    /** Rows not yet settled, optionally only those addressed to one parent. */
    listOpen(parentConversationId?: string): DelegationResultRow[] {
      return (
        (parentConversationId === undefined
          ? db
              .prepare(
                `SELECT * FROM delegation_result_deliveries
                 WHERE state IN ('pending', 'claimed') ORDER BY created_at ASC`,
              )
              .all()
          : db
              .prepare(
                `SELECT * FROM delegation_result_deliveries
                 WHERE state IN ('pending', 'claimed') AND parent_conversation_id = ?
                 ORDER BY created_at ASC`,
              )
              .all(parentConversationId)) as Record<string, unknown>[]
      ).map(rowOf);
    },
    /** pending -> claimed; false when a read or interrupt got there first. */
    claim(row: DelegationResultRow): boolean {
      return (
        changes(
          db
            .prepare(
              `UPDATE delegation_result_deliveries SET state = 'claimed', updated_at = ?
               WHERE child_conversation_id = ? AND transition_key = ? AND state = 'pending'`,
            )
            .run(now(), ...rowKey(row)),
        ) > 0
      );
    },
    /** Persist the branch and Session before the effect, so a re-drive pins both. */
    recordDecision(row: DelegationResultRow, decision: string): void {
      db.prepare(
        `UPDATE delegation_result_deliveries SET decision = ?, updated_at = ?
         WHERE child_conversation_id = ? AND transition_key = ? AND state = 'claimed'`,
      ).run(decision, now(), ...rowKey(row));
    },
    delivered(
      row: DelegationResultRow,
      result: ConfirmedDelegationDelivery,
    ): boolean {
      return (
        changes(
          db
            .prepare(
              `UPDATE delegation_result_deliveries
         SET state = 'delivered', result_json = ?, updated_at = ?
         WHERE child_conversation_id = ? AND transition_key = ? AND state = 'claimed'`,
            )
            .run(JSON.stringify(result), now(), ...rowKey(row)),
        ) > 0
      );
    },
    /** A final state for a row that will not be sent (or not again). */
    settle(
      row: DelegationResultRow,
      state: 'refused' | 'undeliverable',
      reason: string,
    ): void {
      db.prepare(
        `UPDATE delegation_result_deliveries
         SET state = ?, result_json = ?, updated_at = ?
         WHERE child_conversation_id = ? AND transition_key = ?
           AND state IN ('pending', 'claimed')`,
      ).run(state, JSON.stringify({ reason }), now(), ...rowKey(row));
    },
    /**
     * claimed -> consumed, cancelled or pending: the attempt provably had no
     * effect, so its branch is forgotten and a read or interrupt that arrived
     * during it now applies. `clearUnconfirmed` only when the refusal proves
     * an earlier unconfirmed attempt never landed either (a steer receipt
     * answering no turn / not supported).
     */
    release(row: DelegationResultRow, clearUnconfirmed = false): void {
      db.prepare(
        `UPDATE delegation_result_deliveries
         SET state = ${RELEASED_STATE}, decision = NULL,
             unconfirmed = CASE WHEN ? THEN NULL ELSE unconfirmed END,
             updated_at = ?
         WHERE child_conversation_id = ? AND transition_key = ? AND state = 'claimed'`,
      ).run(clearUnconfirmed ? 1 : 0, now(), ...rowKey(row));
    },
    /**
     * Count one failed or unconfirmed attempt and return the new total. A
     * failure (no effect) also releases the claim; an unconfirmed attempt
     * keeps it and pins its branch and Session for good (`unconfirmed`), so
     * no later attempt can land in another Session or on another branch.
     */
    countAttempt(row: DelegationResultRow, release: boolean): number {
      db.prepare(
        `UPDATE delegation_result_deliveries
         SET attempts = attempts + 1,
             unconfirmed = CASE WHEN ? THEN unconfirmed ELSE COALESCE(unconfirmed, decision) END,
             state = CASE WHEN ? THEN ${RELEASED_STATE} ELSE state END,
             decision = CASE WHEN ? THEN NULL ELSE decision END,
             updated_at = ?
         WHERE child_conversation_id = ? AND transition_key = ? AND state = 'claimed'`,
      ).run(
        release ? 1 : 0,
        release ? 1 : 0,
        release ? 1 : 0,
        now(),
        ...rowKey(row),
      );
      return (
        this.read(row.childConversationId, row.transitionKey)?.attempts ?? 0
      );
    },
    /**
     * A `get_task` read: every open or provisionally cancelled row of the
     * child is consumed now, a claimed row through its fence. A consumed row
     * is never reopened by a refused interrupt.
     */
    consume(childConversationId: string): number {
      return atomically(() => this.consumeNow(childConversationId));
    },
    consumeNow(childConversationId: string): number {
      const at = now();
      db.prepare(
        `UPDATE delegation_result_deliveries SET fence = 'consumed', updated_at = ?
         WHERE child_conversation_id = ? AND state = 'claimed'`,
      ).run(at, childConversationId);
      return changes(
        db
          .prepare(
            `UPDATE delegation_result_deliveries SET state = 'consumed', updated_at = ?
             WHERE child_conversation_id = ? AND state IN ('pending', 'cancelled')`,
          )
          .run(at, childConversationId),
      );
    },
    /**
     * An interrupt's provisional cancel: link every open or cancelled row to
     * its token (a claimed row takes the link when it is released), cancel
     * the pending ones, and record its single-use suppression. `turnId`
     * names the turn it stops; `undefined` the turn the log has not shown
     * yet; `null` nothing to suppress.
     */
    beginCancel(
      childConversationId: string,
      token: string,
      turnId: string | undefined | null,
    ): void {
      atomically(() => this.beginCancelNow(childConversationId, token, turnId));
    },
    beginCancelNow(
      childConversationId: string,
      token: string,
      turnId: string | undefined | null,
    ): void {
      const at = now();
      db.prepare(
        `INSERT OR IGNORE INTO delegation_result_cancel_links
           (child_conversation_id, transition_key, token)
         SELECT child_conversation_id, transition_key, ?
         FROM delegation_result_deliveries
         WHERE child_conversation_id = ? AND state IN ('pending', 'claimed', 'cancelled')`,
      ).run(token, childConversationId);
      db.prepare(
        `UPDATE delegation_result_deliveries SET state = 'cancelled', updated_at = ?
         WHERE child_conversation_id = ? AND state = 'pending'`,
      ).run(at, childConversationId);
      if (turnId !== null)
        db.prepare(
          `INSERT INTO delegation_result_suppressions
             (token, child_conversation_id, turn_id, from_unlogged, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(
          token,
          childConversationId,
          turnId ?? null,
          turnId === undefined ? 1 : 0,
          at,
        );
    },
    /**
     * The child's Session logged a terminal the service drops its pending
     * cancel on, whether or not it settled a turn: forget the unlogged-turn
     * suppressions still waiting (see `DelegationResultDelivery.onFoldEvent`).
     */
    dropUnboundSuppressions(childConversationId: string): void {
      atomically(() => dropUnbound(childConversationId));
    },
    /**
     * A turn is open in the log, so it runs in this process (a process that
     * died mid-turn left no engine behind): see `bindUnlogged`.
     */
    bindUnloggedSuppressions(
      childConversationId: string,
      turnId: string,
    ): void {
      atomically(() => bindUnlogged(childConversationId, turnId, 'since-open'));
    },
    /** Spend a turn's suppressions; see `spend`. */
    spendSuppressions(
      childConversationId: string,
      turnId: string,
      outcome: DelegationResultOutcome,
    ): string[] {
      return atomically(() => spend(childConversationId, turnId, outcome));
    },
    /**
     * The interrupt behind `token` was refused: delete its unspent
     * suppression and its links, and reopen a row only when no other link
     * holds it and it is still `cancelled`. A row a read consumed, a
     * delivery claimed, or another interrupt holds stays as it is.
     */
    refuseCancel(token: string): void {
      atomically(() => this.refuseCancelNow(token));
    },
    refuseCancelNow(token: string): void {
      db.prepare(
        'DELETE FROM delegation_result_suppressions WHERE token = ? AND spent = 0',
      ).run(token);
      const linked = db
        .prepare(
          `SELECT child_conversation_id, transition_key
           FROM delegation_result_cancel_links WHERE token = ?`,
        )
        .all(token) as {
        child_conversation_id: string;
        transition_key: string;
      }[];
      db.prepare(
        'DELETE FROM delegation_result_cancel_links WHERE token = ?',
      ).run(token);
      const at = now();
      for (const row of linked)
        db.prepare(
          `UPDATE delegation_result_deliveries SET state = 'pending', updated_at = ?
           WHERE child_conversation_id = ? AND transition_key = ? AND state = 'cancelled'
             AND NOT EXISTS (SELECT 1 FROM delegation_result_cancel_links link
               WHERE link.child_conversation_id = ? AND link.transition_key = ?)`,
        ).run(
          at,
          row.child_conversation_id,
          row.transition_key,
          row.child_conversation_id,
          row.transition_key,
        );
    },
    prune: () => atomically(prune),
  };
}

export type DelegationResultStore = ReturnType<
  typeof createSqliteDelegationResultStore
>;

/** One persisted event, as the coordinator reads the child's output. */
export interface DelegationResultOutputEvent {
  readonly turnId?: string;
  readonly method: string;
  readonly payload: unknown;
}

export function openDelegationRequests(
  events: readonly { sequence: number; payload: CanonicalRuntimeEvent }[],
): { sequence: number; event: RequestOpenedEvent }[] {
  const open = new Map<
    string,
    { sequence: number; event: RequestOpenedEvent }
  >();
  for (const { sequence, payload } of events) {
    if (payload.method === 'request.opened')
      open.set(payload.requestId, { sequence, event: payload });
    if (payload.method === 'request.resolved') open.delete(payload.requestId);
  }
  return [...open.values()];
}

export interface DelegatedChildSettlement {
  readonly eventId: string;
  readonly turnId?: string;
  readonly outcome: SessionSettledTurn['outcome'] | 'interrupted';
  readonly output: string;
  /** Part of `output` was clipped. Older Stations read only this. */
  readonly outputIncomplete: boolean;
  /** What was left out. Absent on an older Station's answer. */
  readonly outputOmitted?: DelegatedOutputOmission;
}

/** What a quoted child output leaves out; it always comes before the quote. */
interface DelegatedOutputOmission {
  /** Characters cut from the start of the quoted text. */
  readonly leadingCharacters?: number;
  /** Streamed chunks before the last ones the bounded read takes. */
  readonly earlierChunks?: true;
}

interface DelegatedOutput {
  readonly output: string;
  readonly outputIncomplete: boolean;
  readonly outputOmitted?: DelegatedOutputOmission;
}

const NO_OUTPUT: DelegatedOutput = { output: '', outputIncomplete: false };

/** The end of `text` that fits a delivery, with what was cut added to `omitted`. */
function boundedOutput(
  text: string,
  omitted: DelegatedOutputOmission = {},
): DelegatedOutput {
  const trimmed = text.trim();
  let start = Math.max(0, trimmed.length - DELEGATION_RESULT_OUTPUT_MAX_CHARS);
  // Never start on the second half of a surrogate pair.
  if (start > 0 && /^[\uDC00-\uDFFF]/.test(trimmed.slice(start, start + 1)))
    start += 1;
  const all: DelegatedOutputOmission = {
    ...omitted,
    ...(start > 0
      ? { leadingCharacters: start + (omitted.leadingCharacters ?? 0) }
      : {}),
  };
  return {
    output: trimmed.slice(start),
    outputIncomplete:
      all.leadingCharacters !== undefined || all.earlierChunks === true,
    ...(Object.keys(all).length > 0 ? { outputOmitted: all } : {}),
  };
}

function readOutputOmission(value: unknown): DelegatedOutputOmission {
  if (!isRecord(value)) return {};
  const { leadingCharacters } = value;
  return {
    ...(typeof leadingCharacters === 'number' &&
    Number.isSafeInteger(leadingCharacters) &&
    leadingCharacters > 0
      ? { leadingCharacters }
      : {}),
    ...(value.earlierChunks === true ? { earlierChunks: true } : {}),
  };
}

export function readRemoteDelegatedSettlement(
  value: object,
): DelegatedChildSettlement | undefined {
  if (!('resultSettlement' in value)) return;
  const settlement = value.resultSettlement;
  if (
    !settlement ||
    typeof settlement !== 'object' ||
    !('eventId' in settlement) ||
    typeof settlement.eventId !== 'string' ||
    settlement.eventId.length === 0 ||
    settlement.eventId.length > 512 ||
    !('output' in settlement) ||
    typeof settlement.output !== 'string' ||
    !('outcome' in settlement)
  )
    return;
  const { outcome, eventId } = settlement;
  if (
    outcome !== 'completed' &&
    outcome !== 'aborted' &&
    outcome !== 'error' &&
    outcome !== 'exited' &&
    outcome !== 'interrupted'
  )
    return;
  const output = boundedOutput(
    settlement.output,
    readOutputOmission(
      'outputOmitted' in settlement ? settlement.outputOmitted : undefined,
    ),
  );
  return {
    eventId,
    ...('turnId' in settlement && typeof settlement.turnId === 'string'
      ? { turnId: settlement.turnId }
      : {}),
    outcome,
    ...output,
    outputIncomplete:
      output.outputIncomplete ||
      ('outputIncomplete' in settlement &&
        settlement.outputIncomplete === true),
  };
}

interface DelegatedChildObservation {
  readonly sessionId: string;
  readonly status: string;
  readonly stallEpisode?: string;
  readonly reason?: string;
  readonly settlement?: DelegatedChildSettlement;
}

const CHILD_POLL_INTERVAL_MS = 15_000;
const MAX_CONCURRENT_CHILD_POLLS = 4;
const DEFAULT_START_DEADLINE_MS = 300_000;

export function resolveDelegatedStartDeadlineMs(
  value = process.env.STATION_DELEGATED_START_DEADLINE_MS,
): number {
  const ms = Number(value);
  return Number.isInteger(ms) && ms >= 10_000 && ms <= 3_600_000 ? ms : 300_000;
}

export const PARENT_LIFETIME_METHODS = [
  'session.started',
  'turn.started',
  'session.exited',
] as const;

export interface DelegationResultDeliveryPorts {
  /**
   * #4828: the untrusted-content ledger a delivered result carries a child's
   * untrusted read through; the shared one by default.
   */
  untrustedContentLedger?: UntrustedContentLedger;
  readonly store: DelegationResultStore;
  readChild?(
    owner: DelegationResultOwner,
  ): Promise<DelegatedChildObservation | undefined>;
  readChildStall?(threadId: string): string | undefined;
  parentSessionEnded?(threadId: string): boolean;
  startDeadlineMs?: number;
  /** The Session's lifecycle fold events, oldest first (`ACTIVE_TURN_FOLD_METHODS`). */
  foldEvents(threadId: string): readonly SessionWaitFoldEvent[];
  /** Reauthorize registrations a local child read before its result can leave. */
  mayShareKnowledge?(
    owner: DelegationResultOwner,
    child: string,
    parent: string,
    digests: readonly string[],
  ): boolean;
  mayReadPullRequestWatch?(
    owner: DelegationResultOwner,
    authorization: PullRequestWatchAuthorization,
  ): boolean;
  inspectWatchStart?(
    conversationId: string,
    deliveryId: string,
  ): { sessionId: string; turnId: string } | undefined;
  blockedEvents?(
    threadId: string,
  ): readonly { sequence: number; event: SessionStateChangedEvent }[];
  requestEvents?(threadId: string): readonly {
    sequence: number;
    event: RequestOpenedEvent;
  }[];
  headSequence(threadId: string): number;
  /**
   * One turn's events of these methods, oldest first, at most `limit`: the
   * turn's first ones, or its last with `window: 'latest'`.
   */
  turnEvents(
    threadId: string,
    turnId: string,
    methods: readonly string[],
    limit: number,
    invocationId?: string,
    window?: 'earliest' | 'latest',
  ): readonly DelegationResultOutputEvent[];
  /** The conversation a Session belongs to (itself when it has none). */
  conversationOf(threadId: string): string;
  /** A conversation's current execution Session. */
  currentSessionId(conversationId: string): string;
  /** Whether the live coordinator holds a turn the log has not shown yet. */
  coordinatorBusy(threadId: string): boolean;
  readInputlessTurnDisposition?: SessionTurnWaitPorts['readInputlessTurnDisposition'];
  readInvocationTerminal?: SessionTurnWaitPorts['readInvocationTerminal'];
  /** The recorded owner of a Session, read from its start record. */
  sessionOwnerId(threadId: string): string | undefined;
  /**
   * Whether nobody can say yet that whoever the parent is for still has
   * access. The result waits; a turn that runs may still be told.
   */
  accessWaits?(userId: string): boolean;
  /**
   * The finished chat's title, Agent and engine, as `send_to_session` records
   * its sender's. Absent, a delivered turn's sender names only its Session.
   */
  senderIdentity?(threadId: string): SessionSenderIdentity | undefined;
  /**
   * Start a turn on the parent conversation as `actor`. Throws only when the
   * start was cleanly refused (no effect); an uncertain outcome is
   * `indeterminate`.
   */
  start(input: {
    readonly parentConversationId: string;
    readonly threadId: string;
    readonly actor: DelegationResultActor;
    readonly sender: ClientOriginSender;
    readonly text: string;
    readonly clientTurnId: string;
  }): Promise<SessionStartResult>;
  /** A receipted steer of the parent's running turn; never throws. */
  steer(input: {
    readonly threadId: string;
    readonly actor: DelegationResultActor;
    readonly sender: ClientOriginSender;
    readonly text: string;
    readonly clientInputId: string;
  }): Promise<SessionSteerResult>;
  /** Publish a local result and commit the receipt before publishing it live. */
  recordOutgoing?(
    row: DelegationResultRow,
    delivery: ConfirmedDelegationDelivery,
    recipientAnchor: boolean,
    markDelivered: () => boolean,
  ): boolean;
  /** Called after each canonical event is persisted; returns the unsubscribe. */
  subscribe(
    listener: (event: { threadId: string; method: string }) => void,
  ): () => void;
  readonly logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
  /** Test seam for the bounded retry schedule. */
  readonly retryDelaysMs?: readonly number[];
}

/** The orchestration service's receipted dispatch, as the steer port uses it. */
export type DelegationResultSteerDispatch = (
  command: {
    readonly type: 'steerTurn';
    readonly threadId: string;
    readonly input: string;
    readonly clientInputId: string;
  },
  context: {
    readonly userId: string;
    readonly ownerAttribution: StartOwnerAttribution;
    readonly principal?: PrincipalRef;
    readonly clientOrigin: ClientOrigin;
  },
) => Promise<{ readonly result?: unknown }>;

/**
 * The steer port over the service's `steerTurn`, as the actor the delegating
 * dispatch carried and with Station's internal origin. A throw may follow an
 * accepted steer, so it is never read as "nothing was sent": it is
 * `indeterminate`, and the steer receipt settles a later re-drive. Only the
 * service's explicit refusals mean no effect.
 */
export function createDelegationResultSteerPort(
  dispatch: DelegationResultSteerDispatch,
): DelegationResultDeliveryPorts['steer'] {
  return async ({ threadId, actor, sender, text, clientInputId }) => {
    let dispatched: { readonly result?: unknown };
    try {
      dispatched = await dispatch(
        { type: 'steerTurn', threadId, input: text, clientInputId },
        {
          userId: actor.userId,
          ownerAttribution: actor.attribution,
          ...(actor.principal ? { principal: actor.principal } : {}),
          clientOrigin: { ...DELEGATION_RESULT_CLIENT_ORIGIN, sender },
        },
      );
    } catch {
      return { outcome: 'indeterminate' };
    }
    const result = dispatched.result as
      | { outcome?: string; turnId?: string }
      | undefined;
    switch (result?.outcome) {
      case 'steered':
        return { outcome: 'steered', turnId: result.turnId ?? '' };
      case 'no-active-turn':
      case 'unsupported-engine':
      case 'concurrent-steer':
        return { outcome: result.outcome };
      default:
        return { outcome: 'indeterminate' };
    }
  };
}

/**
 * The terminals on which the orchestration service drops a pending cancel
 * that no turn has taken (`CooperativeStop.applyPendingTurnInterrupt`); a
 * `runtime.error` leaves it armed.
 */
const PENDING_INTERRUPT_TERMINALS = new Set([
  'turn.completed',
  'turn.aborted',
  'session.exited',
]);

const FOLD_METHODS = new Set([
  'session.state-changed',
  'request.opened',
  'turn.started',
  'turn.completed',
  'turn.aborted',
  'runtime.error',
  'session.exited',
]);

const OUTCOME_WORDS: Record<DelegationResultOutcome, string> = {
  completed: 'finished its turn',
  'needs-input': 'needs the person',
  'pull-request-status': 'received a pull request update',
  interrupted: 'was interrupted',
  aborted: 'was stopped',
  error: 'failed',
  exited: 'ended when its Session exited',
  stalled: 'went quiet and may still be working',
  not_started: 'did not start before the start deadline',
};

const HEADER_OPEN =
  '[Station: the result of a task this Session delegated. Station delivered it; it is not from the person.';
const LINE_TERMINATORS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/u;

/** One line of display text: no control or line-breaking characters. */
function flat(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 200);
}

/**
 * The text the parent's engine is given. The header is fixed text plus
 * JSON-quoted, flattened identifiers (no child-controlled character can end
 * the line), and every output line is prefixed `> `, so whatever the child
 * wrote stays quoted. Compatible with #3419's framing of agent-sent text.
 */
function composeDelegationResultText(input: {
  readonly taskId: string;
  readonly agent?: string;
  readonly childSessionId: string;
  readonly outcome: DelegationResultOutcome;
  readonly output: DelegatedOutput;
  readonly reason?: string;
  /** For `interrupted`: what cut it off, where Station knows. */
  readonly work?: InterruptedWork;
}): string {
  const who = `${input.agent ? `agent ${JSON.stringify(flat(input.agent))}, ` : ''}Session ${JSON.stringify(flat(input.childSessionId))}`;
  const header = `${HEADER_OPEN} Task ${JSON.stringify(flat(input.taskId))} (${who}) ${OUTCOME_WORDS[input.outcome]}.`;
  const output = input.output.output.trim();
  if (input.outcome === 'stalled') return `${header}]`;
  if (input.outcome === 'not_started')
    return `${header}${input.reason ? ` Reason: ${JSON.stringify(flat(input.reason))}.` : ''}]`;
  if (input.outcome === 'interrupted')
    return `${header}${input.work ? ` ${INTERRUPTION_SENTENCES[input.work]}` : ''} Read the task's Session for any partial work.]`;
  if (!output)
    return `${header} It recorded no text output; read the task for details.]`;
  const lines = output
    .split(LINE_TERMINATORS)
    .map((line) => (line.length === 0 ? '>' : `> ${line}`));
  const omission = omissionNotice(input.output);
  return `${header} Its output follows, each line prefixed "> ".]\n${lines.join('\n')}${omission ? `\n${omission}` : ''}`;
}

/** Names what the quoted output leaves out, or nothing when it is whole. */
function omissionNotice(output: DelegatedOutput): string | undefined {
  const omitted = output.outputOmitted ?? {};
  const parts = [
    ...(omitted.earlierChunks
      ? [
          `text before the last ${DELEGATION_RESULT_OUTPUT_MAX_EVENTS} streamed chunks`,
        ]
      : []),
    ...(omitted.leadingCharacters
      ? [`the first ${omitted.leadingCharacters} characters of this output`]
      : []),
  ];
  if (parts.length > 0)
    return `[Station: omitted ${parts.join(' and ')}; read the task's Session for the rest.]`;
  // An older Station keeps the start of a long output and says only that.
  return output.outputIncomplete
    ? "[Station: the other Station clipped this output and its end may be missing; read the task's Session for the rest.]"
    : undefined;
}

/**
 * The child's stored output for one turn: the engine's own final text
 * (`turn.completed.outputText`) when it recorded one, else the turn's streamed
 * assistant text in order, its last {@link DELEGATION_RESULT_OUTPUT_MAX_EVENTS}
 * chunks. A conclusion comes last, so a clip always keeps the end. Reasoning
 * is never included.
 */
function storedTurnOutput(
  ports: Pick<DelegationResultDeliveryPorts, 'turnEvents'>,
  threadId: string,
  turnId: string,
  invocationId?: string,
): DelegatedOutput {
  const completed = ports.turnEvents(
    threadId,
    turnId,
    ['turn.completed'],
    1,
    invocationId,
  );
  const { outputText } = (completed[0]?.payload ?? {}) as {
    outputText?: unknown;
  };
  if (typeof outputText === 'string' && outputText.trim())
    return boundedOutput(outputText);
  const deltas = ports.turnEvents(
    threadId,
    turnId,
    ['content.text-delta'],
    DELEGATION_RESULT_OUTPUT_MAX_EVENTS + 1,
    invocationId,
    'latest',
  );
  return boundedOutput(
    deltas
      .slice(-DELEGATION_RESULT_OUTPUT_MAX_EVENTS)
      .map((event) => {
        const delta = (event.payload as { delta?: unknown }).delta;
        return typeof delta === 'string' ? delta : '';
      })
      .join(''),
    deltas.length > DELEGATION_RESULT_OUTPUT_MAX_EVENTS
      ? { earlierChunks: true }
      : {},
  );
}

type ResultSettlementIdentity =
  | {
      threadId: string;
      kind: 'invocation' | 'native';
      value: string;
      nativeOnlyLegacy?: true;
    }
  /** The recovery abort's own event id; it proves the interruption alone. */
  | { threadId: string; kind: 'interrupted' | 'remote'; value: string }
  | { threadId: string; kind: 'sequence'; value: number };
const RESULT_SETTLEMENT_CODEC = 'station.delegation-result/2';
function settlementKey(identity: ResultSettlementIdentity): string {
  return JSON.stringify([
    RESULT_SETTLEMENT_CODEC,
    identity.threadId,
    identity.kind,
    identity.value,
  ]);
}
function readSettlementIdentity(
  row: DelegationResultRow,
): ResultSettlementIdentity | undefined {
  if (row.transitionKey.startsWith('[')) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(row.transitionKey);
    } catch {
      return undefined;
    }
    if (
      !Array.isArray(decoded) ||
      decoded.length !== 4 ||
      decoded[0] !== RESULT_SETTLEMENT_CODEC ||
      decoded[1] !== row.childSessionId ||
      JSON.stringify(decoded) !== row.transitionKey
    )
      return undefined;
    const threadId = row.childSessionId;
    const kind: unknown = decoded[2];
    const value: unknown = decoded[3];
    if (
      (kind === 'invocation' || kind === 'native') &&
      typeof value === 'string' &&
      value !== '' &&
      (kind !== 'native' || row.childTurnId === value)
    )
      return { threadId, kind, value };
    if (kind === 'remote' && typeof value === 'string' && value !== '')
      return { threadId, kind, value };
    if (
      kind === 'interrupted' &&
      typeof value === 'string' &&
      value !== '' &&
      row.childTurnId !== undefined &&
      row.outcome === 'interrupted'
    )
      return { threadId, kind, value };
    if (
      kind === 'sequence' &&
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      value > 0 &&
      row.childTurnId === undefined
    )
      return { threadId, kind, value };
    return undefined;
  }
  const prefix = `settled:${row.childSessionId}:`;
  if (!row.transitionKey.startsWith(prefix)) return undefined;
  const value = row.transitionKey.slice(prefix.length);
  if (value === row.childTurnId) {
    // Old native and invocation encodings overlap; absence of a witness cannot disambiguate them.
    return value.startsWith('invocation-')
      ? undefined
      : {
          threadId: row.childSessionId,
          kind: 'native',
          value,
          nativeOnlyLegacy: true,
        };
  }
  if (value.startsWith('invocation-') && value.length > 'invocation-'.length)
    return {
      threadId: row.childSessionId,
      kind: 'invocation',
      value: value.slice('invocation-'.length),
    };
  if (row.childTurnId === undefined && /^sequence-[1-9][0-9]*$/.test(value)) {
    const sequence = Number(value.slice('sequence-'.length));
    if (Number.isSafeInteger(sequence))
      return {
        threadId: row.childSessionId,
        kind: 'sequence',
        value: sequence,
      };
  }
  return undefined;
}

function deliveryIdFor(childSessionId: string, terminalEventId: string) {
  return `dr-${createHash('sha256')
    .update(JSON.stringify([childSessionId, terminalEventId]))
    .digest('hex')
    .slice(0, 40)}`;
}

const rowKeyOf = (row: DelegationResultRow) =>
  `${row.childConversationId}\u0000${row.transitionKey}`;

export class DelegationResultDelivery {
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly retries = new Map<
    string,
    { attempt: number; timer: ReturnType<typeof setTimeout> }
  >();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;
  private readonly childPolls = new Map<
    string,
    { owner: DelegationResultOwner; timer: ReturnType<typeof setTimeout> }
  >();
  // Each child has one outstanding timer or queue entry. A slow remote
  // Station can hold one slot while other Stations and local deadlines run.
  private readonly dueChildPolls = new Map<
    string | undefined,
    Map<string, DelegationResultOwner>
  >();
  private readonly pollingRunners = new Set<string>();
  private readonly activeChildPolls = new Map<string, Promise<void>>();

  constructor(private readonly ports: DelegationResultDeliveryPorts) {}

  /** Follow persisted events from now on. */
  start(): void {
    this.unsubscribe ??= this.ports.subscribe(({ threadId, method }) => {
      if (!FOLD_METHODS.has(method) && method !== 'projection.updated') return;
      try {
        this.onFoldEvent(threadId, method);
      } catch (error) {
        this.ports.logger.warn('delegation result delivery failed', {
          error: errorMessage(error),
        });
      }
    });
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const { timer } of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    for (const id of this.childPolls.keys()) this.stopChildPoll(id);
  }

  /** Every in-flight drive has finished (tests and orderly shutdown). */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0 || this.activeChildPolls.size > 0)
      await Promise.allSettled([
        ...this.inFlight.values(),
        ...this.activeChildPolls.values(),
      ]);
  }

  /**
   * Record that a caller's conversation owns a child's results, then look at
   * the child once: a child that settled before this ran is not missed.
   */
  arm(
    owner: DelegationResultArm,
  ): 'armed' | 'already-armed' | 'capacity' | 'conflict' {
    const armed = this.ports.store.arm(owner);
    if (armed === 'capacity') {
      this.ports.logger.warn('delegation result ownership capacity reached', {
        limit: DELEGATION_RESULT_MAX_OWNERS,
      });
      return armed;
    }
    const saved = this.ports.store.owner(owner.childConversationId);
    if (
      owner.remoteAttempt &&
      (!saved ||
        saved.remoteAttempt?.grantBinding !==
          owner.remoteAttempt.grantBinding ||
        saved.remoteAttempt?.turnId !== owner.remoteAttempt.turnId ||
        saved.remoteAttempt?.attemptId !== owner.remoteAttempt.attemptId ||
        saved.actor.userId !== owner.actor.userId ||
        saved.parentConversationId !== owner.parentConversationId)
    )
      return 'conflict';
    this.evaluateChild(owner.childConversationId);
    this.observeStall(owner.childConversationId);
    this.driveChild(owner.childConversationId);
    if (saved) this.scheduleChildPoll(saved);
    return armed;
  }

  recordStartFailure(childConversationId: string, reason: string): void {
    this.ports.store.recordStartFailure(childConversationId, reason);
  }

  watchPullRequest(
    owner: DelegationResultArm,
    prKey: string,
    identity: PullRequestLinkIdentity,
    authorization: PullRequestWatchAuthorization,
  ) {
    return this.ports.store.armPullRequestWatch(
      owner,
      prKey,
      identity,
      authorization.notifyOn
        ? {
            ...authorization,
            notifyOn: [...new Set(authorization.notifyOn)].sort(),
          }
        : authorization,
    );
  }

  // A scheduler tick can join the registration read. The registering call
  // owns its first observation so a completed goal produces just one answer.
  private readonly registeringWatches = new Map<string, string>();

  async startPullRequestWatch(
    owner: DelegationResultArm,
    prKey: string,
    identity: PullRequestLinkIdentity,
    authorization: PullRequestWatchAuthorization,
    read: () => Promise<PullRequestFeedbackObservation | undefined>,
  ): Promise<PullRequestWaitResult | undefined> {
    const id = owner.childConversationId;
    const status = this.watchPullRequest(owner, prKey, identity, authorization);
    if (status !== 'armed') return { id, status };
    const generation =
      this.ports.store.pullRequestWatchAuthorization(id)?.generation;
    if (!generation) return;
    this.registeringWatches.set(id, generation);
    let observation: PullRequestFeedbackObservation | undefined;
    try {
      observation = await read();
    } finally {
      if (this.registeringWatches.get(id) === generation)
        this.registeringWatches.delete(id);
    }
    if (this.stopped) return;
    const stored = this.ports.store.owner(id);
    if (
      !stored ||
      this.ports.store.pullRequestWatchAuthorization(id)?.generation !==
        generation
    )
      return;
    if (!this.mayReadPullRequestWatch(stored)) {
      this.cancelWatch(id, owner.parentConversationId, owner.actor.userId);
      return;
    }
    if (!observation) return { id, status };
    const settled = this.observePullRequest(prKey, observation, id);
    return {
      id,
      status: settled ? 'settled' : status,
      baseline: pullRequestWaitStatus(observation),
    };
  }

  activePullRequestWaits() {
    return this.ports.store.activePullRequestWaits();
  }
  watchedPullRequests() {
    return this.ports.store.watchedPullRequests();
  }

  observePullRequest(
    prKey: string,
    observation: PullRequestFeedbackObservation,
    registering?: string,
  ) {
    if (this.stopped) return;
    let settled = false;
    const current = pullRequestWaitStatus(observation);
    const required =
      current.required && current.checks !== 'pending'
        ? current.checks
        : undefined;
    const reviewIds = [
      ...observation.reviews.map((r) => [r.id, r.state].join('/')),
      ...observation.threads
        .filter((t) => !t.resolved && !t.outdated)
        .map((t) => [t.id, t.comments.at(-1)?.id].join('/')),
    ].sort();
    const landing = observation.snapshot?.landing;
    const removal = landing?.state === 'removed' ? landing : undefined;
    const status: PullRequestWatchStatus = {
      reviewIds,
      decision: current.review,
      approvalRequired: current.approvalRequired,
      conflict: current.conflict,
      checks: current.checks,
      state: observation.state,
      head: observation.headSha,
      ...(required ? { required } : {}),
      ...(removal ? { removal: removal.id } : {}),
    };
    const watchIds = this.ports.store.observePullRequestWatch(
      prKey,
      status,
      (prior, owner) => {
        if (this.registeringWatches.has(owner.childConversationId))
          return false;
        if (!this.mayReadPullRequestWatch(owner)) return false;
        const options = this.ports.store.pullRequestWatchAuthorization(
          owner.childConversationId,
        );
        const generation = options?.generation;
        const identity = observation.identity;
        const record = (key: string, message: string, details?: string) => {
          const transitionKey = `pull_request:${generation ?? 'initial'}:${key}`;
          const childSessionId = this.ports.currentSessionId(
            owner.parentConversationId,
          );
          this.ports.store.record({
            childConversationId: owner.childConversationId,
            transitionKey,
            transition: 'pull_request',
            parentConversationId: owner.parentConversationId,
            childSessionId,
            outcome: 'pull-request-status',
            deliveryId: deliveryIdFor(owner.childConversationId, transitionKey),
            text: [
              `[Station: pull request ${flat(identity.repository.owner)}/${flat(identity.repository.name)} #${flat(identity.ref)} ${message}.]`,
              ...(details ? [`> ${flat(details)}`] : []),
            ].join('\n'),
          });
        };
        const starting = owner.childConversationId === registering && !prior;
        if (status.state !== 'OPEN') {
          if (starting) settled = true;
          else
            record(
              status.state,
              status.state === 'MERGED' ? 'merged' : 'closed',
            );
          return true;
        }
        const until = options?.until;
        const changedHead = prior?.head !== status.head;
        const notify =
          options?.notifyOn ??
          (until ? PR_WAIT_EVENTS : (['queue-removal'] as const));
        const wants = (event: (typeof PR_WAIT_EVENTS)[number]) =>
          notify.some((key) => key === event);
        const reviewed =
          !!prior &&
          ((!!current.review && current.review !== prior.decision) ||
            (!!prior.reviewIds &&
              reviewIds.some((id) => !prior.reviewIds?.includes(id))));
        const reached =
          until === 'checks'
            ? current.checks !== 'pending'
            : until === 'review'
              ? reviewed || (!prior && !!current.review)
              : until === 'ready'
                ? current.ready
                : false;
        if (starting && reached) {
          settled = true;
          return 'finish';
        }
        const changes: string[] = [];
        if (
          prior &&
          status.approvalRequired &&
          (!prior.approvalRequired || changedHead) &&
          wants('failure')
        )
          changes.push('needs workflow approval');
        if (
          removal &&
          prior &&
          prior.removal !== removal.id &&
          wants('queue-removal')
        )
          changes.push('was removed from the merge queue');
        if (
          prior &&
          status.conflict &&
          (!prior.conflict || changedHead) &&
          wants('conflict')
        )
          changes.push('has a merge conflict');
        if ((reviewed && wants('review')) || (until === 'review' && reached))
          changes.push('has a review update');
        if (until === 'ready' && reached)
          changes.push('is ready for your review');
        if (
          (until === 'checks' && reached) ||
          (prior &&
            !until &&
            required &&
            (changedHead || prior.required !== required)) ||
          (prior &&
            wants('failure') &&
            current.checks === 'failed' &&
            (changedHead || prior.checks !== 'failed'))
        )
          changes.push(
            (current.required ? 'required checks ' : 'checks ') +
              current.checks,
          );
        if (changes.length)
          record(
            `status:${status.head}:${observation.observedAt}:${changes.join(',')}`,
            `${changes.join(', ')} on ${status.head.slice(0, 8)}`,
            changes.includes('was removed from the merge queue')
              ? removal?.reason
              : undefined,
          );
        if (reached) return 'finish';
        return true;
      },
    );
    for (const watchId of watchIds)
      for (const row of this.ports.store.listForChild(watchId))
        if (row.state === 'pending' || row.state === 'claimed')
          this.drive(row, true);
    return settled;
  }

  handlesApprovalWake(
    parentConversationId: string,
    sessionId: string,
    itemKey: string,
  ): boolean {
    const prefix = `needs-you:orchestration:${sessionId}:`;
    if (!itemKey.startsWith(prefix)) return false;
    const watched = this.ports.store.watchesForSession(sessionId);
    const requestId = itemKey.slice(prefix.length);
    const request = this.ports
      .requestEvents?.(sessionId)
      .find(({ event }) => event.requestId === requestId);
    if (!request) return false;
    const transitionKey = `needs_input:${sessionId}:${request.event.eventId}`;
    return [this.ports.conversationOf(sessionId), ...watched].some(
      (id) =>
        this.ports.store.owner(id)?.parentConversationId ===
          parentConversationId &&
        this.ports.store
          .listForChild(id)
          .some(
            (row) =>
              row.transitionKey === transitionKey &&
              (row.state === 'pending' ||
                row.state === 'claimed' ||
                row.state === 'delivered'),
          ),
    );
  }

  cancelWatch(watchId: string, parentConversationId: string, userId: string) {
    return this.ports.store.cancelWatch(watchId, parentConversationId, userId);
  }

  prepareWatch(
    owner: DelegationResultArm,
    watch: Omit<SessionWatch, 'turnId' | 'pending'>,
    pending: PendingSessionWatch,
  ) {
    return this.ports.store.armSessionWatch(owner, {
      ...watch,
      turnId: '',
      pending,
    });
  }

  dropPendingWatch(watchId: string): void {
    this.ports.store.dropPendingWatch(watchId);
  }

  watchSession(owner: DelegationResultArm, watch: SessionWatch) {
    const result = this.ports.store.armSessionWatch(owner, watch);
    const activated = this.ports.store.activateSessionWatch(
      owner.childConversationId,
      watch.sessionId,
      watch.turnId,
    );
    if (result === 'armed' || activated) {
      this.evaluateChild(owner.childConversationId);
      this.driveChild(owner.childConversationId);
    }
    return result;
  }

  /**
   * A `get_task` read by the owning parent that reported the child at rest
   * consumes the transition it saw. The child is evaluated first, from the
   * same store the read used, so a settlement whose event the coordinator
   * has not processed yet is recorded and consumed rather than delivered
   * afterwards.
   */
  recordRead(input: {
    readonly taskReference: string;
    readonly readerConversationId: string;
    readonly status: string;
    readonly remoteEnvironmentId?: string;
    readonly remoteSessionId?: string;
    readonly remoteSettlement?: DelegatedChildSettlement;
  }): boolean {
    const owner = this.ports.store.ownerByReference(
      input.taskReference,
      input.remoteEnvironmentId,
    );
    if (!owner || owner.parentConversationId !== input.readerConversationId)
      return false;
    if (owner.remoteEnvironmentId) {
      if (
        owner.remoteAttempt ||
        !input.remoteSessionId ||
        !input.remoteSettlement
      )
        return false;
      this.recordRemoteSettlement(
        owner,
        input.remoteSessionId,
        input.remoteSettlement,
      );
      this.stopChildPoll(owner.childConversationId);
    } else {
      if (
        !isSessionLifecycleState(input.status) ||
        !isSessionLifecycleStateAtRest(input.status)
      )
        return false;
      this.evaluateChild(owner.childConversationId);
    }
    this.ports.store.consume(owner.childConversationId);
    return true;
  }

  /**
   * `interrupt_task`, before its effect: fence the turn the interrupt will
   * stop (or, if its `turn.started` is not in the log yet, the next turn to
   * settle) and cancel results not yet delivered. Only the recorded parent
   * conversation, or the delegating owner acting in person, may cancel.
   * Returns the cancellation so a refused interrupt can undo it
   * ({@link reopenCancellation}).
   *
   * `turnId` is the turn the interrupt request names. The service stops only
   * that turn, running or held for it (`CooperativeStop`), so exactly that
   * turn is suppressed, as a turn the interrupt named, whether or not the
   * log shows it yet. While the child has an engine session, a named turn
   * that is not the running one gets `no-active-turn` (unless the stop
   * coalesces onto one already in flight; see {@link settleCancellation}),
   * and {@link settleCancellation} undoes this. A dormant Session (restored
   * at boot, no engine) also gets `no-active-turn`. A Session with no engine
   * that is not dormant gets `pending-turn-start` for any named turn, so the
   * cancel is kept. Accepted
   * gap: a named suppression has no TTL, while the service drops its held
   * stop after `PENDING_TURN_INTERRUPT_TTL_MS`. A named turn that starts only
   * after that is still suppressed; one that never starts sits inert until
   * `prune`.
   */
  beginCancel(
    taskReference: string,
    by: DelegationResultCanceller,
    turnId?: string,
  ): DelegationResultCancellation | undefined {
    const owner = this.ports.store.ownerByReference(taskReference);
    if (!owner) return undefined;
    if (
      by.kind === 'conversation'
        ? by.conversationId !== owner.parentConversationId
        : by.userId !== owner.actor.userId
    )
      return undefined;
    const thread = this.ports.currentSessionId(owner.childConversationId);
    const open = evaluateSessionWait(
      { ...this.foldPorts(), coordinatorBusy: () => false },
      thread,
      'idle',
      0,
    ).view.openTurnId;
    const cancellation: DelegationResultCancellation = {
      childConversationId: owner.childConversationId,
      token: randomUUID(),
    };
    this.ports.store.beginCancel(
      owner.childConversationId,
      cancellation.token,
      turnId ??
        open ??
        // A turn the coordinator accepted but the log has not shown yet.
        (this.ports.coordinatorBusy(thread) ? undefined : null),
    );
    return cancellation;
  }

  /**
   * The interrupt behind `cancellation` ran: keep its cancel only if the
   * stop did something, as the orchestration service derived it
   * (`InterruptTurnResult`). `no-active-turn` means nothing was interrupted
   * (no turn was running, or the requested turn was not the running one), so
   * the cancel is undone exactly as a refused interrupt's is. Every other
   * outcome is an effect: `cooperative` and `forced` stopped the turn,
   * `pending-turn-start` holds the stop for the turn not yet started, and
   * `turn-completed` means the stop reached the running turn as it finished
   * (a turn the interrupt named is suppressed even then; see `spend`). An
   * outcome the stopping Station did not report keeps the cancel, as before
   * outcomes were reported. Accepted gap: a second stop coalesced onto one
   * already running reports that stop's outcome without checking its own
   * requested turn (`CooperativeStop.interruptUserTurnCooperatively`), so an
   * interrupt naming a stale turn that coalesces onto the user's own Stop
   * keeps its cancel.
   */
  settleCancellation(
    cancellation: DelegationResultCancellation,
    outcome: InterruptTurnResult['outcome'] | undefined,
  ): void {
    if (outcome === 'no-active-turn') this.reopenCancellation(cancellation);
  }

  /** The interrupt was refused or stopped nothing: undo only this cancellation. */
  reopenCancellation(cancellation: DelegationResultCancellation): void {
    this.ports.store.refuseCancel(cancellation.token);
    this.evaluateChild(cancellation.childConversationId);
    this.driveChild(cancellation.childConversationId);
  }

  /** Startup: record transitions missed while down, then drive open rows. */
  async reconcile(): Promise<void> {
    this.ports.store.prune();
    let seen = 0;
    for (const owner of this.ports.store.listOwners()) {
      this.evaluateChild(owner.childConversationId);
      this.observeStall(owner.childConversationId);
      this.scheduleChildPoll(owner);
      seen += 1;
      if (seen % RECONCILE_CHUNK === 0)
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
    for (const row of this.ports.store.listOpen()) this.drive(row, true);
    await this.idle();
  }

  private parentCanReceive(owner: DelegationResultOwner): boolean {
    const thread = this.ports.currentSessionId(owner.parentConversationId);
    return (
      this.ports.sessionOwnerId(thread) === owner.actor.userId &&
      this.ports.parentSessionEnded?.(thread) !== true
    );
  }

  private stopChildPoll(id: string): void {
    const poll = this.childPolls.get(id);
    if (!poll) return;
    clearTimeout(poll.timer);
    this.childPolls.delete(id);
    const runner = poll.owner.remoteEnvironmentId;
    const due = this.dueChildPolls.get(runner);
    due?.delete(id);
    if (due?.size === 0) this.dueChildPolls.delete(runner);
  }

  private needsChildPoll(owner: DelegationResultOwner): boolean {
    const { childConversationId: id, remoteEnvironmentId } = owner;
    return (
      !this.stopped &&
      this.parentCanReceive(owner) &&
      !this.ports.store.sessionWatch(id) &&
      !this.ports.store.isPullRequestWatch(id) &&
      !this.ports.store
        .listForChild(id)
        .some(
          (row) =>
            row.transition === 'not_started' || row.transition === 'settled',
        ) &&
      (remoteEnvironmentId !== undefined ||
        !this.ports
          .foldEvents(this.ports.currentSessionId(id))
          .some(({ event }) => event.method === 'turn.started'))
    );
  }

  private scheduleChildPoll(
    owner: DelegationResultOwner,
    delay?: number,
  ): void {
    const id = owner.childConversationId;
    if (
      !this.ports.readChild ||
      this.childPolls.has(id) ||
      this.activeChildPolls.has(id) ||
      !this.needsChildPoll(owner)
    )
      return;
    const runner = owner.remoteEnvironmentId;
    const timer = setTimeout(
      () => {
        const due =
          this.dueChildPolls.get(runner) ??
          new Map<string, DelegationResultOwner>();
        due.set(id, owner);
        this.dueChildPolls.set(runner, due);
        this.startDueChildPoll();
      },
      delay ??
        (runner ? 0 : Math.max(0, this.startDeadline(owner) - Date.now())),
    );
    timer.unref();
    this.childPolls.set(id, { owner, timer });
  }

  private startDeadline(owner: DelegationResultOwner): number {
    return (
      owner.armedAt + (this.ports.startDeadlineMs ?? DEFAULT_START_DEADLINE_MS)
    );
  }

  private nextChildRunner(): string | undefined {
    if (this.dueChildPolls.has(undefined)) return;
    for (const runner of this.dueChildPolls.keys()) {
      if (runner !== undefined && !this.pollingRunners.has(runner))
        return runner;
    }
  }

  // One timer firing or one completion opens at most one slot. Drain local
  // deadlines first, then rotate runners with more than one child waiting.
  private startDueChildPoll(): void {
    if (
      this.stopped ||
      this.activeChildPolls.size >= MAX_CONCURRENT_CHILD_POLLS
    )
      return;
    const runner = this.nextChildRunner();
    const due = this.dueChildPolls.get(runner);
    const owner = due?.values().next().value;
    if (!owner || !due) return;
    const id = owner.childConversationId;
    this.stopChildPoll(id);
    if (runner !== undefined) {
      this.pollingRunners.add(runner);
      if (due.size) {
        this.dueChildPolls.delete(runner);
        this.dueChildPolls.set(runner, due);
      }
    }
    let retry = runner !== undefined;
    const pending = this.pollChild(owner)
      .catch((error) => {
        retry = true;
        this.ports.logger.warn('delegated child observation failed', {
          taskId: owner.taskId,
          error: errorMessage(error),
        });
      })
      .finally(() => {
        this.activeChildPolls.delete(id);
        if (runner !== undefined) this.pollingRunners.delete(runner);
        this.startDueChildPoll();
        if (retry && !this.stopped && this.ports.store.owner(id))
          this.scheduleChildPoll(owner, CHILD_POLL_INTERVAL_MS);
      });
    this.activeChildPolls.set(id, pending);
  }

  private async pollChild(owner: DelegationResultOwner): Promise<void> {
    const currentOwner = this.ports.store.owner(owner.childConversationId);
    if (!currentOwner || !this.needsChildPoll(owner)) return;
    const child = await this.ports.readChild?.(currentOwner);
    if (!child || !this.needsChildPoll(owner)) return;
    const failure = this.ports.store.owner(
      owner.childConversationId,
    )?.startFailureReason;
    if (owner.remoteAttempt) {
      if (child.settlement?.turnId === owner.remoteAttempt.turnId)
        this.recordRemoteSettlement(owner, child.sessionId, child.settlement);
    } else if (owner.remoteEnvironmentId && child.settlement) {
      this.recordRemoteSettlement(owner, child.sessionId, child.settlement);
    } else if (
      (child.status === 'queued' || failure !== undefined) &&
      Date.now() >= this.startDeadline(owner)
    ) {
      this.recordObservation(
        owner,
        child.sessionId,
        'not_started',
        'deadline',
        'not_started',
        NO_OUTPUT,
        failure ?? child.reason,
      );
    } else if (
      owner.remoteEnvironmentId &&
      child.status === 'stalled' &&
      child.stallEpisode
    ) {
      this.recordObservation(
        owner,
        child.sessionId,
        'stalled',
        child.stallEpisode,
        'stalled',
      );
    }
    this.driveChild(owner.childConversationId);
  }

  private recordRemoteSettlement(
    owner: DelegationResultOwner,
    sessionId: string,
    settlement: DelegatedChildSettlement,
  ): void {
    const { eventId, outcome } = settlement;
    this.recordObservation(
      owner,
      sessionId,
      'settled',
      eventId,
      outcome,
      settlement,
    );
  }

  private observeStall(id: string): void {
    const owner = this.ports.store.owner(id);
    if (
      !owner ||
      owner.remoteEnvironmentId ||
      !this.ports.readChildStall ||
      this.ports.store.sessionWatch(id) ||
      this.ports.store.isPullRequestWatch(id)
    )
      return;
    const thread = this.ports.currentSessionId(id);
    const episode = this.ports.readChildStall(thread);
    if (episode && this.parentCanReceive(owner)) {
      this.recordObservation(owner, thread, 'stalled', episode, 'stalled');
      this.driveChild(id);
    }
  }

  private recordObservation(
    owner: DelegationResultOwner,
    thread: string,
    transition: 'stalled' | 'not_started' | 'settled',
    witness: string,
    outcome: DelegationResultOutcome,
    output: DelegatedOutput = NO_OUTPUT,
    reason?: string,
  ): void {
    const transitionKey =
      transition === 'settled'
        ? settlementKey({ threadId: thread, kind: 'remote', value: witness })
        : JSON.stringify([transition, thread, witness]);
    const childConversationId = owner.childConversationId;
    if (!this.ports.store.has(childConversationId, transitionKey))
      this.ports.store.record({
        childConversationId,
        transitionKey,
        transition,
        parentConversationId: owner.parentConversationId,
        childSessionId: thread,
        outcome,
        deliveryId: deliveryIdFor(childConversationId, transitionKey),
        text: composeDelegationResultText({
          taskId: owner.taskId,
          ...(owner.childAgent ? { agent: owner.childAgent } : {}),
          childSessionId: thread,
          outcome,
          output,
          ...(reason ? { reason } : {}),
        }),
      });
  }

  /** A scoped task read can carry a verified settlement to its delegating Station. */
  readChildSettlement(
    thread: string,
    turnId?: string,
  ): DelegatedChildSettlement | undefined {
    const events = this.ports.foldEvents(thread);
    const { view, interrupted, lastTurnEndSequence } = evaluateSessionWait(
      {
        ...this.foldPorts(),
        foldEvents: () => events,
        coordinatorBusy: () => false,
      },
      thread,
      'turn-settled',
      0,
      { reportEngineExit: true, turnId },
    );
    if (view.state !== 'idle') return;
    const settled = view.settledTurn;
    if (
      interrupted &&
      interrupted.sequence === lastTurnEndSequence &&
      (turnId === undefined || interrupted.turnId === turnId) &&
      (!settled || interrupted.sequence > settled.sequence)
    )
      return {
        eventId: interrupted.eventId,
        ...(turnId ? { turnId } : {}),
        outcome: 'interrupted',
        output: '',
        outputIncomplete: false,
      };
    if (
      !settled ||
      settled.sequence !== lastTurnEndSequence ||
      (turnId !== undefined && settled.turnId !== turnId) ||
      !this.hasSettlementProof(thread, settled)
    )
      return;
    const terminal = events.find(
      ({ sequence }) => sequence === settled.sequence,
    )?.event;
    if (!terminal) return;
    const output = settled.turnId
      ? storedTurnOutput(
          this.ports,
          thread,
          settled.turnId,
          settled.invocationId,
        )
      : NO_OUTPUT;
    return {
      eventId: terminal.eventId,
      ...(turnId ? { turnId } : {}),
      outcome: settled.outcome,
      ...output,
    };
  }

  private hasSettlementProof(
    thread: string,
    settled: SessionSettledTurn,
  ): boolean {
    if (settled.outcome === 'exited') return true;
    return settled.invocationId === undefined
      ? this.ports.readInputlessTurnDisposition?.(thread)?.kind === 'inputless'
      : this.ports.readInvocationTerminal?.(
          thread,
          settled.invocationId,
          settled.turnId,
        )?.kind === 'found';
  }

  private foldPorts() {
    return {
      readInvocationTerminal: this.ports.readInvocationTerminal,
      readInputlessTurnDisposition: this.ports.readInputlessTurnDisposition,
      foldEvents: (threadId: string) => this.ports.foldEvents(threadId),
      headSequence: (threadId: string) => this.ports.headSequence(threadId),
      coordinatorBusy: (threadId: string) =>
        this.ports.coordinatorBusy(threadId),
    };
  }

  private onFoldEvent(threadId: string, method: string): void {
    if (this.stopped) return;
    const conversationId = this.ports.conversationOf(threadId);
    if (method === 'projection.updated') {
      this.observeStall(conversationId);
      return;
    }
    if (method === 'session.exited') {
      for (const [id, { owner }] of this.childPolls) {
        if (
          owner.parentConversationId === conversationId &&
          !this.parentCanReceive(owner)
        )
          this.stopChildPoll(id);
      }
    }
    const owner = this.ports.store.owner(conversationId);
    if (owner && !owner.remoteEnvironmentId) {
      this.ports.store.touchOwner(conversationId);
      if (method === 'request.opened') {
        if (threadId === this.ports.currentSessionId(conversationId))
          this.recordRequests(owner, threadId);
      } else if (method === 'session.state-changed') {
        if (threadId === this.ports.currentSessionId(conversationId))
          this.recordBlocks(owner, threadId);
      } else {
        this.evaluateChild(conversationId, 'live');
      }
      // The service drops its pending cancel on any of these terminals for
      // the thread, settled turn or not (`CooperativeStop
      // .applyPendingTurnInterrupt`): a held dispatch whose Session exits
      // before its `turn.started` settles nothing, so `record` never runs.
      // This event landed after every suppression already recorded.
      if (
        PENDING_INTERRUPT_TERMINALS.has(method) &&
        threadId === this.ports.currentSessionId(conversationId)
      )
        this.ports.store.dropUnboundSuppressions(conversationId);
      this.driveChild(conversationId);
      if (method === 'turn.started') this.stopChildPoll(conversationId);
    }
    for (const watchId of this.ports.store.watchesForSession(threadId)) {
      this.evaluateChild(watchId);
      this.driveChild(watchId);
    }
    // The thread may be a parent whose turn just ended: a queued result can
    // now start its next turn.
    for (const row of this.ports.store.listOpen(conversationId))
      if (row.state === 'pending') this.drive(row, false);
  }

  /**
   * Record the child's current transition, if it has one this store has not
   * seen. The child is read from the log alone: an in-memory "busy" that
   * outlives the terminal event must not hide a settlement. `live` is the
   * evaluation of an event that just landed; any other finds a transition
   * late (see the store's `record`).
   */
  private evaluateChild(
    childConversationId: string,
    source: 'live' | 'caught-up' = 'caught-up',
  ): void {
    const owner = this.ports.store.owner(childConversationId);
    if (!owner || owner.remoteEnvironmentId) return;
    if (this.ports.store.isPullRequestWatch(childConversationId)) return;
    const watch = this.ports.store.sessionWatch(childConversationId);
    if (watch?.cancelled) return;
    if (watch?.pending) {
      const { branch, deliveryId, conversationId } = watch.pending;
      const steerTurnId =
        branch === 'steer'
          ? this.ports.store.confirmedSteerWatchTurn(
              watch.sessionId,
              deliveryId,
            )
          : undefined;
      const confirmed =
        branch === 'start'
          ? this.ports.inspectWatchStart?.(conversationId, deliveryId)
          : steerTurnId
            ? { sessionId: watch.sessionId, turnId: steerTurnId }
            : undefined;
      if (
        confirmed &&
        this.ports.store.activateSessionWatch(
          childConversationId,
          confirmed.sessionId,
          confirmed.turnId,
        )
      )
        this.evaluateChild(childConversationId);
      return;
    }
    const thread =
      watch?.sessionId ?? this.ports.currentSessionId(childConversationId);
    if (
      watch &&
      this.ports.store
        .listForChild(childConversationId)
        .some((row) => row.transition === 'settled')
    )
      return;
    if (source === 'caught-up' && (!watch || watch.attention)) {
      this.recordRequests(owner, thread, watch);
      this.recordBlocks(owner, thread, watch);
    }
    const events = this.ports.foldEvents(thread);
    const nextTurn = watch
      ? events.findIndex(
          ({ event, sequence }) =>
            sequence > watch.cursor &&
            event.method === 'turn.started' &&
            event.turnId !== watch.turnId,
        )
      : -1;
    const { view, interrupted, lastTurnEndSequence } = evaluateSessionWait(
      {
        ...this.foldPorts(),
        foldEvents: () => (nextTurn < 0 ? events : events.slice(0, nextTurn)),
        coordinatorBusy: () => false,
      },
      thread,
      'turn-settled',
      watch?.cursor ?? 0,
      { reportEngineExit: true },
    );
    if (watch) {
      const terminal =
        interrupted &&
        (!view.settledTurn || interrupted.sequence > view.settledTurn.sequence)
          ? interrupted
          : view.settledTurn;
      if (terminal?.turnId !== watch.turnId) return;
    }
    if (view.openTurnId)
      this.ports.store.bindUnloggedSuppressions(
        childConversationId,
        view.openTurnId,
      );
    const settled = view.settledTurn;
    if (view.state !== 'idle') return;
    if (
      interrupted &&
      interrupted.sequence === lastTurnEndSequence &&
      (!settled || interrupted.sequence > settled.sequence)
    ) {
      this.recordInterrupted(
        childConversationId,
        owner,
        thread,
        interrupted,
        source,
      );
      return;
    }
    if (
      !settled ||
      settled.sequence !== lastTurnEndSequence ||
      !this.hasSettlementProof(thread, settled)
    )
      return;
    const identity: ResultSettlementIdentity =
      settled.invocationId !== undefined
        ? { threadId: thread, kind: 'invocation', value: settled.invocationId }
        : settled.turnId !== undefined
          ? { threadId: thread, kind: 'native', value: settled.turnId }
          : { threadId: thread, kind: 'sequence', value: settled.sequence };
    const transitionKey = settlementKey(identity);
    if (this.ports.store.has(childConversationId, transitionKey)) return;
    for (const row of this.ports.store.listForChild(childConversationId)) {
      const retained = readSettlementIdentity(row);
      if (retained && settlementKey(retained) === transitionKey) return;
      if (
        row.childSessionId === thread &&
        row.childTurnId === settled.turnId &&
        (retained === undefined ||
          (retained.kind === 'native' && retained.nativeOnlyLegacy === true) ||
          ((row.state === 'pending' || row.state === 'claimed') &&
            !this.canDeliverRow(row)))
      )
        return;
    }
    const output = settled.turnId
      ? storedTurnOutput(
          this.ports,
          thread,
          settled.turnId,
          settled.invocationId,
        )
      : NO_OUTPUT;
    const terminal = events.find(
      ({ sequence }) => sequence === settled.sequence,
    )?.event;
    if (!terminal)
      throw new Error(
        'Child terminal identity is unavailable; result remains undelivered.',
      );
    this.ports.store.record(
      {
        childConversationId,
        transitionKey,
        transition: 'settled',
        parentConversationId: owner.parentConversationId,
        childSessionId: thread,
        ...(settled.turnId ? { childTurnId: settled.turnId } : {}),
        outcome: settled.outcome,
        deliveryId: deliveryIdFor(
          thread,
          watch
            ? JSON.stringify([owner.parentConversationId, terminal.eventId])
            : terminal.eventId,
        ),
        text: composeDelegationResultText({
          taskId: owner.taskId,
          ...(owner.childAgent ? { agent: owner.childAgent } : {}),
          childSessionId: thread,
          outcome: settled.outcome,
          output,
        }),
      },
      {
        caughtUp: source === 'caught-up',
        suppressWake:
          watch?.settle === false &&
          settled.outcome !== 'error' &&
          settled.outcome !== 'exited',
      },
    );
  }

  /**
   * A restart cut the child's turn off. Recovery's abort closes it without
   * settling it (nothing acknowledges the work), so no settled result ever
   * comes; tell the parent instead, once per abort. Identified by the abort's
   * own event id, never by turn or invocation, so it cannot be mistaken for a
   * settlement of either. No output is quoted: the turn's text cannot be
   * attributed to this run without inferring an invocation from a turn id.
   */
  private recordInterrupted(
    childConversationId: string,
    owner: DelegationResultOwner,
    thread: string,
    interrupted: SessionInterruptedTurn,
    source: 'live' | 'caught-up',
  ): void {
    const transitionKey = settlementKey({
      threadId: thread,
      kind: 'interrupted',
      value: interrupted.eventId,
    });
    if (this.ports.store.has(childConversationId, transitionKey)) return;
    this.ports.store.record(
      {
        childConversationId,
        transitionKey,
        transition: 'settled',
        parentConversationId: owner.parentConversationId,
        childSessionId: thread,
        childTurnId: interrupted.turnId,
        outcome: 'interrupted',
        deliveryId: deliveryIdFor(
          thread,
          this.ports.store.sessionWatch(childConversationId)
            ? JSON.stringify([owner.parentConversationId, interrupted.eventId])
            : interrupted.eventId,
        ),
        text: composeDelegationResultText({
          taskId: owner.taskId,
          ...(owner.childAgent ? { agent: owner.childAgent } : {}),
          childSessionId: thread,
          outcome: 'interrupted',
          output: NO_OUTPUT,
          ...(interrupted.work ? { work: interrupted.work } : {}),
        }),
      },
      { caughtUp: source === 'caught-up' },
    );
  }

  private recordBlocks(
    owner: DelegationResultOwner,
    thread: string,
    watch?: SessionWatch,
  ): void {
    for (const { event, sequence } of this.ports.blockedEvents?.(thread) ??
      []) {
      if (watch) {
        if (
          sequence <= watch.cursor ||
          (event.turnId && event.turnId !== watch.turnId)
        )
          continue;
      } else if (!(Date.parse(event.createdAt) >= owner.armedAt)) continue;
      const transitionKey = `blocked:${thread}:${event.eventId}`;
      this.ports.store.record({
        childConversationId: owner.childConversationId,
        transitionKey,
        transition: 'blocked',
        parentConversationId: owner.parentConversationId,
        childSessionId: thread,
        outcome: 'needs-input',
        deliveryId: deliveryIdFor(
          thread,
          watch
            ? JSON.stringify([owner.parentConversationId, event.eventId])
            : event.eventId,
        ),
        text: `[Station: Session ${JSON.stringify(flat(thread))} is blocked. Open the Session for its current status.]`,
      });
    }
  }

  private recordRequests(
    owner: DelegationResultOwner,
    thread: string,
    watch?: SessionWatch,
  ): void {
    for (const { event: request, sequence } of this.ports.requestEvents?.(
      thread,
    ) ?? []) {
      if (watch) {
        if (sequence <= watch.cursor || request.turnId !== watch.turnId)
          continue;
      } else if (!(Date.parse(request.createdAt) >= owner.armedAt)) continue;
      const transitionKey = `needs_input:${thread}:${request.eventId}`;
      if (this.ports.store.has(owner.childConversationId, transitionKey))
        continue;
      this.ports.store.record({
        childConversationId: owner.childConversationId,
        transitionKey,
        transition: 'needs_input',
        parentConversationId: owner.parentConversationId,
        childSessionId: thread,
        ...(request.turnId ? { childTurnId: request.turnId } : {}),
        outcome: 'needs-input',
        deliveryId: deliveryIdFor(
          thread,
          watch
            ? JSON.stringify([owner.parentConversationId, request.eventId])
            : request.eventId,
        ),
        text: [
          `[Station: Session ${JSON.stringify(flat(thread))} needs the person. Decisions stay with the person. Open the Session for its current status.]`,
          `> ${flat(request.title)}`,
        ].join('\n'),
      });
    }
  }

  private driveChild(childConversationId: string): void {
    for (const row of this.ports.store.listForChild(childConversationId))
      if (row.state === 'pending') this.drive(row, false);
  }

  /**
   * Run one row's delivery, at most one at a time per row. A claimed row is
   * re-driven only at startup (`redriveClaimed`): it may already have had
   * its effect, and its recorded branch, Session and delivery id make the
   * re-drive land on the same turn or steer receipt rather than a new one.
   */
  private drive(row: DelegationResultRow, redriveClaimed: boolean): void {
    if (this.stopped) return;
    if (row.state === 'claimed' && !redriveClaimed) return;
    const key = rowKeyOf(row);
    if (this.inFlight.has(key)) return;
    const run = this.attempt(row)
      .catch((error) => {
        this.ports.logger.warn('delegation result delivery failed', {
          deliveryId: row.deliveryId,
          error: errorMessage(error),
        });
      })
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, run);
  }

  private isBusy(threadId: string): boolean {
    return !evaluateSessionWait(this.foldPorts(), threadId, 'idle', 0)
      .satisfied;
  }

  private canDeliverRow(row: DelegationResultRow): boolean {
    if (row.transition !== 'settled') return true;
    const identity = readSettlementIdentity(row);
    if (!identity) return false;
    if (identity.kind === 'remote')
      return (
        this.ports.store.owner(row.childConversationId)?.remoteEnvironmentId !==
        undefined
      );
    if (identity.kind === 'interrupted' || row.outcome === 'exited')
      return true;
    if (
      identity.kind !== 'invocation' &&
      this.ports.readInputlessTurnDisposition?.(row.childSessionId)?.kind !==
        'inputless'
    )
      return false;
    if (identity.kind === 'native' && identity.nativeOnlyLegacy) {
      try {
        if (
          this.ports
            .foldEvents(row.childSessionId)
            .some(
              ({ event }) =>
                event.turnId === row.childTurnId &&
                event.invocationId !== undefined,
            )
        )
          return false;
      } catch {
        return false;
      }
    }
    return (
      identity.kind !== 'invocation' ||
      this.ports.readInvocationTerminal?.(
        row.childSessionId,
        identity.value,
        row.childTurnId,
      )?.kind === 'found'
    );
  }

  private mayReadPullRequestWatch(owner: DelegationResultOwner): boolean {
    const authorization = this.ports.store.pullRequestWatchAuthorization(
      owner.childConversationId,
    );
    return Boolean(
      authorization &&
        this.ports.mayReadPullRequestWatch?.(owner, authorization) === true,
    );
  }

  private async attempt(row: DelegationResultRow): Promise<void> {
    const store = this.ports.store;
    if (!this.canDeliverRow(row)) return;
    const owner = store.owner(row.childConversationId);
    if (!owner) return store.settle(row, 'refused', 'owner-missing');
    if (
      (owner.remoteEnvironmentId ||
        row.transition === 'stalled' ||
        row.transition === 'not_started') &&
      !this.parentCanReceive(owner)
    )
      return store.settle(row, 'refused', 'parent-ended');
    if (row.transition === 'pull_request') {
      if (row.fence === 'consumed') return store.release(row);
      if (!this.mayReadPullRequestWatch(owner)) return;
    }
    if (
      row.state === 'pending' &&
      this.ports.accessWaits?.(owner.actor.userId) &&
      !this.isBusy(this.ports.currentSessionId(owner.parentConversationId))
    )
      return this.scheduleRetry(row, 'access');
    let pinned: { branch: SessionDeliveryBranch; threadId: string } | undefined;
    if (row.state === 'pending') {
      if (!store.claim(row)) return;
    } else if (row.state !== 'claimed') return;
    // An attempt that may have landed pins every later one to its branch and
    // Session; otherwise a claimed row re-drives its own recorded decision.
    const savedDecision = row.unconfirmed ?? row.decision;
    pinned = parseSessionDeliveryDecision(savedDecision);
    const current = this.ports.currentSessionId(owner.parentConversationId);
    // Turn deduplication is per Session: an unconfirmed start re-driven into
    // a successor Session would start a second turn.
    if (pinned?.branch === 'start' && pinned.threadId !== current)
      return this.giveUp(
        row,
        'parent-session-changed-after-unconfirmed-start (may have been delivered)',
      );
    const threadId = pinned?.threadId ?? current;
    // The parent must still belong to the owner that delegated; a result is
    // never sent into a conversation another principal now owns.
    if (this.ports.sessionOwnerId(threadId) !== owner.actor.userId)
      return store.settle(row, 'refused', 'parent-owner-changed');

    const sender: ClientOriginSender = {
      kind: 'delegation-result',
      sessionId: row.childSessionId,
      ...(owner.childAgent ? { agent: owner.childAgent } : {}),
      requestKey: row.deliveryId,
    };
    // The turn a reader opens names the chat the result came from, as a
    // `send_to_session` message names its sender. The engine's text keeps
    // `sender`: a row re-driven after this identity arrived must repeat the
    // bytes an earlier attempt may have started.
    const identity =
      row.transition === 'pull_request' || owner.remoteEnvironmentId
        ? undefined
        : this.ports.senderIdentity?.(row.childSessionId);
    // A pre-upgrade receipt may already own an input with the legacy key.
    const recipientAnchor = Boolean(
      identity && this.ports.recordOutgoing && !savedDecision,
    );
    const recorded: ClientOriginSender = {
      ...sender,
      ...(recipientAnchor
        ? { requestKey: `delegation-result:${row.deliveryId}` }
        : {}),
      ...(identity?.title ? { title: identity.title } : {}),
      ...(!sender.agent && identity?.agent ? { agent: identity.agent } : {}),
      ...(identity ? { engine: identity.engine } : {}),
    };
    const ports: SessionMessageDeliveryPorts = {
      prepareText: (text) => frameAgentMessage(sender, text),
      isBusy: (thread) => this.isBusy(thread),
      start: ({ text, clientTurnId }) => {
        if (
          this.ports.currentSessionId(owner.parentConversationId) !== threadId
        )
          throw new Error('The parent moved to another Session.');
        if (this.ports.accessWaits?.(owner.actor.userId))
          throw new Error('The owner has still to answer who this is for.');
        return this.ports.start({
          parentConversationId: owner.parentConversationId,
          threadId,
          actor: owner.actor,
          sender: recorded,
          text,
          clientTurnId,
        });
      },
      steer: ({ threadId: thread, text, clientInputId }) =>
        this.ports.steer({
          threadId: thread,
          actor: owner.actor,
          sender: recorded,
          text,
          clientInputId,
        }),
    };
    // #4828: a child that read content written by others hands it to the
    // parent with its result, so the parent is marked (durably when wired)
    // before the result can reach its next turn.
    const ledger =
      this.ports.untrustedContentLedger ?? sharedUntrustedContentLedger;
    const carryUntrusted =
      row.transition === 'pull_request' ||
      (row.transition === 'settled' &&
        owner.remoteEnvironmentId !== undefined) ||
      (await ledger.conversationHasRead(
        this.ports.conversationOf(row.childSessionId),
        row.childSessionId,
      ));
    if (
      row.transition === 'needs_input' &&
      !this.ports
        .requestEvents?.(row.childSessionId)
        .some(
          ({ event }) =>
            row.transitionKey ===
            `needs_input:${row.childSessionId}:${event.eventId}`,
        )
    )
      return store.settle(row, 'refused', 'resolved');
    if (
      row.transition === 'blocked' &&
      !this.ports
        .blockedEvents?.(row.childSessionId)
        .some(
          ({ event }) =>
            row.transitionKey ===
            `blocked:${row.childSessionId}:${event.eventId}`,
        )
    )
      return store.settle(row, 'refused', 'resolved');

    // Run after the last asynchronous read. An unavailable check withholds the
    // result, including a queued result being recovered after restart.
    if (!owner.remoteEnvironmentId && row.transition !== 'pull_request') {
      let allowed = false;
      try {
        const reads = store.knowledgeReads(owner.childConversationId);
        allowed =
          !reads.length ||
          this.ports.mayShareKnowledge?.(
            owner,
            row.childSessionId,
            threadId,
            reads,
          ) === true;
      } catch {
        // A corrupt receipt cannot establish authority.
      }
      if (!allowed) return store.settle(row, 'refused', 'source-access-ended');
    }
    if (carryUntrusted)
      for (const id of new Set([owner.parentConversationId, threadId]))
        ledger.markConversation(id, Promise.resolve(true));
    let delivery: Awaited<ReturnType<typeof deliverSessionMessage>>;
    try {
      delivery = await deliverSessionMessage(ports, {
        threadId,
        text: row.text,
        mode: 'auto',
        deliveryId: row.deliveryId,
        ...(pinned ? { decided: pinned.branch } : {}),
        recordDecision: (branch) =>
          store.recordDecision(row, `${branch}:${threadId}`),
      });
    } catch (error) {
      // Only a start throws, and only when it was cleanly refused: free the
      // row and count the attempt. Bounded, so a parent that can never take
      // a turn (no Agent binding) settles instead of retrying forever.
      const attempts = store.countAttempt(row, true);
      if (attempts >= DELEGATION_RESULT_MAX_ATTEMPTS)
        return this.giveUp(row, `start refused: ${errorMessage(error)}`);
      this.scheduleRetry(row, 'failure');
      return;
    }
    switch (delivery.outcome) {
      case 'started':
      case 'steered':
        if (
          !identity ||
          !this.ports.recordOutgoing?.(row, delivery, recipientAnchor, () =>
            store.delivered(row, delivery),
          )
        )
          store.delivered(row, delivery);
        this.clearRetry(row);
        return;
      case 'session_busy':
      case 'no_active_turn':
        // Nothing was sent. Queued for the parent's next turn end. That end
        // may already have been processed while this row was claimed, so an
        // idle parent is re-checked at once; the retry covers a busy flag
        // that outlived the terminal event.
        // A refused steer also proves an earlier unconfirmed steer to this
        // Session never landed, because the re-drive reuses its Session,
        // `clientInputId` and text: `steerTurn` reads the steer receipt
        // (`EventStore.readSteerInput`) before any refusal branch
        // (`orchestration-service.ts`, `case 'steerTurn'`), and the receipt
        // is claimed (`claimSteerInput`) before the adapter is called. A
        // steer that reached the engine therefore answers `steered` or
        // `indeterminate` from its receipt, never a refusal. Receipts are
        // removed only with the whole thread (`deleteThread`). See the
        // real-service re-drive tests in
        // `__tests__/delegation-result-delivery.test.ts`.
        store.release(row, pinned?.branch === 'steer');
        if (!ports.isBusy(threadId)) this.recheckSoon(row);
        else this.scheduleRetry(row, 'busy');
        return;
      case 'indeterminate': {
        // Possibly delivered: never sent again under a new id. The row stays
        // claimed with its branch and is re-driven at the next startup, a
        // bounded number of times.
        const attempts = store.countAttempt(row, false);
        if (attempts >= DELEGATION_RESULT_MAX_ATTEMPTS)
          this.giveUp(row, 'unconfirmed (may have been delivered)');
        return;
      }
    }
  }

  private giveUp(row: DelegationResultRow, reason: string): void {
    this.ports.store.settle(row, 'undeliverable', reason);
    this.clearRetry(row);
    this.ports.logger.warn('delegation result not delivered', {
      deliveryId: row.deliveryId,
      reason,
    });
  }

  /**
   * A timer's re-drive. It runs outside any caller, so it never throws and
   * the row stays as it is for the next event or startup. A store closed at
   * shutdown (`node:sqlite` answers `ERR_INVALID_STATE`) is expected and
   * logged as such; any other failure is a defect and is logged with its
   * stack.
   */
  private redrivePending(row: DelegationResultRow): void {
    if (this.stopped) return;
    try {
      const current = this.ports.store.read(
        row.childConversationId,
        row.transitionKey,
      );
      if (current?.state === 'pending') this.drive(current, false);
    } catch (error) {
      const storeClosed =
        (error as { code?: unknown } | null)?.code === 'ERR_INVALID_STATE';
      this.ports.logger.warn(
        storeClosed
          ? 'delegation result re-check skipped: the store is closed'
          : 'delegation result re-check failed',
        {
          deliveryId: row.deliveryId,
          error: errorMessage(error),
          ...(storeClosed
            ? {}
            : { stack: error instanceof Error ? error.stack : undefined }),
        },
      );
    }
  }

  /** Drive a released row again once its current attempt has finished. */
  private recheckSoon(row: DelegationResultRow): void {
    if (this.stopped) return;
    const timer = setTimeout(() => this.redrivePending(row), 0);
    timer.unref?.();
  }

  /**
   * A bounded re-check. Waiting on a busy parent and recovering from refused
   * starts have separate budgets, so waits cannot use up the retries that
   * take a failing row to `undeliverable`. Waiting for the owner's answer has
   * no end but the answer.
   */
  private scheduleRetry(
    row: DelegationResultRow,
    kind: 'busy' | 'failure' | 'access',
  ): void {
    if (this.stopped) return;
    const delays = this.ports.retryDelaysMs ?? RETRY_DELAYS_MS;
    const key = `${kind}\u0000${rowKeyOf(row)}`;
    const attempt = (this.retries.get(key)?.attempt ?? 0) + 1;
    const previous = this.retries.get(key);
    if (previous) clearTimeout(previous.timer);
    if (kind !== 'access' && attempt > delays.length) {
      this.retries.delete(key);
      return;
    }
    const timer = setTimeout(
      () => this.redrivePending(row),
      kind === 'access' ? ACCESS_RECHECK_MS : delays[attempt - 1],
    );
    timer.unref?.();
    this.retries.set(key, { attempt, timer });
  }

  private clearRetry(row: DelegationResultRow): void {
    for (const kind of ['busy', 'failure', 'access'] as const) {
      const key = `${kind}\u0000${rowKeyOf(row)}`;
      const retry = this.retries.get(key);
      if (retry) clearTimeout(retry.timer);
      this.retries.delete(key);
    }
  }
}
