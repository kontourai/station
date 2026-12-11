import { randomUUID } from 'node:crypto';
import { isPrincipalRef } from '@kontourai/station-contracts/principal';
import { CreateRequestConflictError } from './create-request-claims.js';
import { DelegationAttemptCapacityError } from './delegation-attempt-claim-store.js';
import type {
  DelegationResultActor,
  DelegationResultArm,
} from './delegation-result-delivery.js';
import type { SqliteDatabase } from './sqlite-database.js';

const MAX_ATTEMPTS = 1_024;
const LOOKUP_INTERVAL_MS = 15_000;
const MAX_LOOKUPS = 4;
const LOOKUP_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;

export interface PeerDispatchRequest {
  readonly actor: DelegationResultActor;
  readonly parentConversationId: string;
  readonly clientTurnId: string;
}

export interface PeerDispatchBinding {
  readonly environmentId: string;
  readonly grantBinding: string;
  readonly intentDigest: string;
}

export interface PeerDispatchReservation {
  reserve(binding: PeerDispatchBinding): string;
  confirm(taskId: string, turnId: string): void;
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
}

function fromRow(row: AttemptRow): PeerDispatchAttempt {
  const principal: unknown = row.principal_json
    ? JSON.parse(row.principal_json)
    : undefined;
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
  };
}

export function createPeerDelegationAttemptStore(db: SqliteDatabase) {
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
      UNIQUE(user_id, parent_id, client_turn_id)
    )
  `);
  const find = db.prepare(`
    SELECT * FROM peer_delegation_attempts
    WHERE user_id = ? AND parent_id = ? AND client_turn_id = ?
  `);
  const insert = db.prepare(`
    INSERT INTO peer_delegation_attempts (
      attempt_id, user_id, principal_json, parent_id, client_turn_id,
      environment_id, grant_binding, intent_digest, created_at, checked_at
    )
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 0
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
    'UPDATE peer_delegation_attempts SET finished = 1 WHERE attempt_id = ?',
  );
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
    finish: (attemptId: string) => finish.run(attemptId),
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

  confirm(attempt: PeerDispatchAttempt, taskId: string, turnId: string): void {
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
      if (armed === 'armed' || armed === 'already-armed')
        this.store.finish(attempt.attemptId);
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
            this.confirm(attempt, reply.taskId, reply.turnId);
          else this.store.finish(attempt.attemptId);
        } catch (error) {
          this.ports.warn(error);
        }
      }),
    );
  }
}
