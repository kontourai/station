import { randomUUID } from 'node:crypto';
import {
  isFullGitCommit,
  parseVerifiedWorkspaceRevision,
  type ResourceVersion,
  type VerifiedWorkspaceRevision,
} from '@kontourai/station-contracts/execution-preparation';
import { isPrincipalRef } from '@kontourai/station-contracts/principal';
import { isObjectRecord } from '@kontourai/station-contracts/record-guard';
import type {
  TaskRemoteDelegation,
  TaskRemoteDelegations,
} from '@kontourai/station-contracts/task-graph';
import { CreateRequestConflictError } from './create-request-claims.js';
import { DelegationAttemptCapacityError } from './delegation-attempt-claim-store.js';
import {
  type DelegationResultActor,
  type DelegationResultArm,
  type TransactionalSqliteDatabase,
  writeTransaction,
} from './delegation-result-delivery.js';

const MAX_ATTEMPTS = 1_024;
const LOOKUP_INTERVAL_MS = 15_000;
const MAX_LOOKUPS = 4;
const LOOKUP_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;
const ATTEMPTS_SHOWN = 20;
const ATTEMPT_ARMED = 1;
const ATTEMPT_REFUSED = 2;

export interface PeerDispatchRequest {
  readonly actor: DelegationResultActor;
  readonly parentConversationId: string;
  readonly clientTurnId: string;
}

interface PeerDispatchBinding {
  readonly environmentId: string;
  readonly grantBinding: string;
  readonly intentDigest: string;
  readonly preparation?: {
    readonly resourceId: string;
    readonly version: ResourceVersion;
  };
}

export interface PeerDispatchReservation {
  reserve(binding: PeerDispatchBinding): string;
  confirm(
    taskId: string,
    turnId: string,
    workspaceRevision?: VerifiedWorkspaceRevision,
  ): void;
}

export interface PeerDispatchAttempt
  extends PeerDispatchRequest,
    PeerDispatchBinding {
  readonly attemptId: string;
}

interface AttemptRow {
  attempt_id: string;
  user_id: string;
  principal_json: string | null;
  parent_id: string;
  client_turn_id: string;
  environment_id: string;
  grant_binding: string;
  intent_digest: string;
  required_revision_json: string | null;
}

interface AttemptViewRow {
  attempt_id: string;
  environment_id: string;
  finished: number;
  task_id: string | null;
  turn_id: string | null;
  outcome: string | null;
  result: string | null;
  verified_revision_json: string | null;
}

function parseStoredRevisionJson(value: string | null): unknown {
  if (value === null) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function readRequiredRevision(
  value: string | null,
): PeerDispatchBinding['preparation'] {
  const data = parseStoredRevisionJson(value);
  if (!isObjectRecord(data)) return undefined;
  const { resourceId, version } = data;
  if (
    typeof resourceId !== 'string' ||
    resourceId.length === 0 ||
    resourceId.length > 512 ||
    !isObjectRecord(version) ||
    version.scheme !== 'git-commit' ||
    !isFullGitCommit(version.value)
  )
    return undefined;
  return {
    resourceId,
    version: { scheme: version.scheme, value: version.value },
  };
}

function attemptEvidence(
  row: AttemptViewRow,
): TaskRemoteDelegation['evidence'] {
  if (row.finished === ATTEMPT_REFUSED) return { state: 'refused' };
  if (!row.task_id || !row.turn_id) return { state: 'unknown' };
  const { outcome } = row;
  const evidence: Extract<
    TaskRemoteDelegation['evidence'],
    { state: 'accepted' }
  > = {
    state: 'accepted',
    taskId: row.task_id,
    turnId: row.turn_id,
  };
  if (row.verified_revision_json) {
    const revision = parseVerifiedWorkspaceRevision(
      parseStoredRevisionJson(row.verified_revision_json),
    );
    if (revision) evidence.workspaceRevision = revision;
  }
  if (
    row.result !== null &&
    (outcome === 'completed' ||
      outcome === 'aborted' ||
      outcome === 'error' ||
      outcome === 'exited' ||
      outcome === 'interrupted')
  )
    evidence.result = { outcome, text: row.result };
  return evidence;
}

function fromRow(row: AttemptRow): PeerDispatchAttempt {
  const principal: unknown = row.principal_json
    ? JSON.parse(row.principal_json)
    : undefined;
  const preparation = readRequiredRevision(row.required_revision_json);
  return {
    attemptId: row.attempt_id,
    actor: {
      userId: row.user_id,
      attribution: 'verified-bound',
      ...(isPrincipalRef(principal) ? { principal } : {}),
    },
    parentConversationId: row.parent_id,
    clientTurnId: row.client_turn_id,
    environmentId: row.environment_id,
    grantBinding: row.grant_binding,
    intentDigest: row.intent_digest,
    ...(preparation ? { preparation } : {}),
  };
}

export function createPeerDelegationAttemptStore(
  db: TransactionalSqliteDatabase,
) {
  writeTransaction(db, 'peer_delegation_attempt_migration', () => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS peer_delegation_attempts (
      attempt_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      principal_json TEXT,
      parent_id TEXT NOT NULL,
      client_turn_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      grant_binding TEXT NOT NULL,
      intent_digest TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      checked_at INTEGER NOT NULL,
      finished INTEGER NOT NULL DEFAULT 0,
      required_revision_json TEXT,
      verified_revision_json TEXT,
      UNIQUE(user_id, parent_id, client_turn_id)
    )
  `);
    const columns = new Set(
      (
        db.prepare('PRAGMA table_info(peer_delegation_attempts)').all() as {
          name: string;
        }[]
      ).map(({ name }) => name),
    );
    if (!columns.has('required_revision_json'))
      db.exec(
        'ALTER TABLE peer_delegation_attempts ADD COLUMN required_revision_json TEXT',
      );
    if (!columns.has('verified_revision_json'))
      db.exec(
        'ALTER TABLE peer_delegation_attempts ADD COLUMN verified_revision_json TEXT',
      );
  });
  const find = db.prepare(`
    SELECT * FROM peer_delegation_attempts
    WHERE user_id = ? AND parent_id = ? AND client_turn_id = ?
  `);
  const insert = db.prepare(`
    INSERT INTO peer_delegation_attempts (
      attempt_id, user_id, principal_json, parent_id, client_turn_id,
      environment_id, grant_binding, intent_digest, required_revision_json,
      created_at, checked_at
    )
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0
    WHERE (SELECT COUNT(*) FROM peer_delegation_attempts) < ?
    ON CONFLICT(user_id, parent_id, client_turn_id) DO NOTHING
    RETURNING attempt_id
  `);
  const pending = db.prepare(`
    SELECT * FROM peer_delegation_attempts
    WHERE finished = 0 AND created_at >= ?
    ORDER BY checked_at, created_at, attempt_id LIMIT ?
  `);
  const checked = db.prepare(
    'UPDATE peer_delegation_attempts SET checked_at = ? WHERE attempt_id = ?',
  );
  const finish = db.prepare(
    `UPDATE peer_delegation_attempts
     SET finished = @outcome, verified_revision_json = @revision
     WHERE attempt_id = @attemptId
       AND (finished = 0 OR (
         finished = ${ATTEMPT_ARMED} AND @outcome = ${ATTEMPT_ARMED}
         AND @sameOwner = 1 AND verified_revision_json IS NULL
         AND @revision IS NOT NULL
       ))`,
  );
  const list = db.prepare(`
    WITH recent AS (
      SELECT attempt_id, environment_id, grant_binding, finished, created_at, verified_revision_json
      FROM peer_delegation_attempts WHERE user_id = ? AND parent_id = ?
      ORDER BY created_at DESC, attempt_id DESC LIMIT ?
    )
    SELECT a.attempt_id, a.environment_id, a.finished, owner.task_id,
           owner.remote_initial_turn_id AS turn_id, result.outcome, result.text AS result,
           a.verified_revision_json
    FROM recent a
    LEFT JOIN delegation_result_owners owner
      ON owner.remote_attempt_id = a.attempt_id
      AND owner.remote_environment_id = a.environment_id
      AND owner.remote_grant_binding = a.grant_binding
      AND owner.owner_user_id = ? AND owner.parent_conversation_id = ?
    LEFT JOIN delegation_result_deliveries result
      ON result.rowid = (
        SELECT d.rowid FROM delegation_result_deliveries d
        WHERE d.child_conversation_id = owner.child_conversation_id
          AND d.transition = 'settled'
          AND (d.child_turn_id IS NULL OR d.child_turn_id = owner.remote_initial_turn_id)
        ORDER BY d.created_at, d.transition_key LIMIT 1
      )
    ORDER BY a.created_at DESC, a.attempt_id DESC
  `);
  const read = (request: PeerDispatchRequest) => {
    const row = find.get(
      request.actor.userId,
      request.parentConversationId,
      request.clientTurnId,
    ) as AttemptRow | undefined;
    return row && fromRow(row);
  };
  return {
    read,
    reserve(
      request: PeerDispatchRequest,
      binding: PeerDispatchBinding,
    ): { attempt: PeerDispatchAttempt; created: boolean } {
      const attemptId = randomUUID();
      const created = insert.get(
        attemptId,
        request.actor.userId,
        request.actor.principal
          ? JSON.stringify(request.actor.principal)
          : null,
        request.parentConversationId,
        request.clientTurnId,
        binding.environmentId,
        binding.grantBinding,
        binding.intentDigest,
        binding.preparation ? JSON.stringify(binding.preparation) : null,
        Date.now(),
        MAX_ATTEMPTS,
      );
      if (created)
        return {
          attempt: { ...request, ...binding, attemptId },
          created: true,
        };
      const attempt = read(request);
      if (!attempt) throw new DelegationAttemptCapacityError();
      if (
        attempt.environmentId !== binding.environmentId ||
        attempt.grantBinding !== binding.grantBinding ||
        attempt.intentDigest !== binding.intentDigest
      ) {
        throw new CreateRequestConflictError();
      }
      return { attempt, created: false };
    },
    pending: () =>
      (
        pending.all(Date.now() - LOOKUP_WINDOW_MS, MAX_LOOKUPS) as AttemptRow[]
      ).map(fromRow),
    markChecked: (attemptId: string) => checked.run(Date.now(), attemptId),
    list(userId: string, parentConversationId: string): TaskRemoteDelegations {
      const rows = list.all(
        userId,
        parentConversationId,
        ATTEMPTS_SHOWN + 1,
        userId,
        parentConversationId,
      ) as AttemptViewRow[];
      return {
        attempts: rows.slice(0, ATTEMPTS_SHOWN).map((row) => ({
          attemptId: row.attempt_id,
          environmentId: row.environment_id,
          evidence: attemptEvidence(row),
        })),
        more: rows.length > ATTEMPTS_SHOWN,
      };
    },
    finish: (
      attemptId: string,
      outcome: 'armed' | 'refused',
      revision?: VerifiedWorkspaceRevision,
      sameOwner = false,
    ) =>
      finish.run({
        outcome: outcome === 'refused' ? ATTEMPT_REFUSED : ATTEMPT_ARMED,
        revision: revision ? JSON.stringify(revision) : null,
        attemptId,
        sameOwner: sameOwner ? 1 : 0,
      }),
  };
}

export type PeerDelegationAttemptStore = ReturnType<
  typeof createPeerDelegationAttemptStore
>;

export type PeerAttemptObservation =
  | {
      readonly kind: 'accepted';
      readonly taskId: string;
      readonly turnId: string;
      readonly workspaceRevision?: VerifiedWorkspaceRevision;
    }
  | { readonly kind: 'refused' };

export class PeerDelegationRecovery {
  private timer?: NodeJS.Timeout;
  private pending?: Promise<void>;
  private stopped = false;

  constructor(
    readonly store: PeerDelegationAttemptStore,
    private readonly ports: {
      parentIsCurrent(request: PeerDispatchRequest): boolean;
      lookup(
        attempt: PeerDispatchAttempt,
      ): Promise<PeerAttemptObservation | undefined>;
      arm(
        owner: DelegationResultArm,
      ): 'armed' | 'already-armed' | 'capacity' | 'conflict';
      warn(error: unknown): void;
    },
  ) {}

  start(): void {
    if (this.stopped || this.timer) return;
    this.reconcile();
    this.timer = setInterval(() => this.reconcile(), LOOKUP_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async idle(): Promise<void> {
    await this.pending;
  }

  confirm(
    attempt: PeerDispatchAttempt,
    taskId: string,
    turnId: string,
    workspaceRevision?: VerifiedWorkspaceRevision,
  ): void {
    if (this.stopped || !this.ports.parentIsCurrent(attempt)) return;
    try {
      const armed = this.ports.arm({
        childConversationId: JSON.stringify([
          'remote',
          attempt.environmentId,
          taskId,
        ]),
        taskId,
        parentConversationId: attempt.parentConversationId,
        actor: attempt.actor,
        remoteEnvironmentId: attempt.environmentId,
        remoteAttempt: {
          attemptId: attempt.attemptId,
          grantBinding: attempt.grantBinding,
          turnId,
        },
      });
      if (armed === 'armed' || armed === 'already-armed') {
        const required = attempt.preparation;
        const verified =
          required &&
          workspaceRevision &&
          workspaceRevision.resourceId === required.resourceId &&
          workspaceRevision.scheme === required.version.scheme &&
          workspaceRevision.value === required.version.value
            ? workspaceRevision
            : undefined;
        this.store.finish(
          attempt.attemptId,
          'armed',
          verified,
          armed === 'already-armed',
        );
      }
    } catch (error) {
      this.ports.warn(error);
    }
  }

  private reconcile(): void {
    if (this.stopped || this.pending) return;
    this.pending = this.readPending()
      .catch((error: unknown) => this.ports.warn(error))
      .finally(() => {
        this.pending = undefined;
      });
  }

  private async readPending(): Promise<void> {
    await Promise.all(
      this.store.pending().map(async (attempt) => {
        try {
          this.store.markChecked(attempt.attemptId);
          if (!this.ports.parentIsCurrent(attempt)) return;
          const reply = await this.ports.lookup(attempt);
          if (!reply || this.stopped || !this.ports.parentIsCurrent(attempt))
            return;
          if (reply.kind === 'accepted')
            this.confirm(
              attempt,
              reply.taskId,
              reply.turnId,
              reply.workspaceRevision,
            );
          else this.store.finish(attempt.attemptId, 'refused');
        } catch (error) {
          this.ports.warn(error);
        }
      }),
    );
  }
}
