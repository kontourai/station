/**
 * #3628: a person's coordinator Session, and its wake on attention states.
 *
 * Designation. One conversation per person (the request principal's user id)
 * is their coordinator. It is a row on EventStore's own connection, so it
 * survives a restart. A second designation is refused unless the person asks
 * to replace the first (`replace`), and a conversation is one person's
 * coordinator at most. The sender a wake turn replays is the person's own
 * dispatch actor as recorded at designation, never a stronger one.
 *
 * Wake. When work the person can read reaches an attention state (needs you,
 * failed, finished), Station already writes a notification for it
 * (`approval-inbox.ts`, `turn-completion-notifications.ts`, `notify_user`).
 * Every one of those reaches the bus as NOTIFICATION_DELIVERED; this module
 * reads that one stream rather than a second copy of each producer's rules.
 * An item is recorded once per person (keyed by the notification's dedupe
 * tag, else its id) and remembered for `COORDINATOR_WAKE_DEDUPE_WINDOW_MS`,
 * so the same item does not wake the coordinator twice in that window, and
 * items are gathered for `COORDINATOR_WAKE_COALESCE_MS` before one framed
 * turn names them all. At most `COORDINATOR_WAKE_MAX_PER_HOUR` wakes go out
 * per rolling hour; items past the cap wait for the next slot rather than
 * being dropped, and past `COORDINATOR_WAKE_MAX_PENDING_ITEMS` waiting items
 * a new one is refused (it still shows in the person's Attention).
 *
 * Who is not woken, so a wake can never cause another wake:
 * - the coordinator for its own conversation's turns (its wake turn ending
 *   writes a "finished" notification of its own);
 * - the coordinator for a finished or failed child it delegated: #3158's
 *   delegation result delivery already brings that settled turn back, once.
 *   A delegated child that needs the person does wake it: nothing else would.
 *
 * Delivery is the conversation's durable inbox (#3568), the path agent
 * wake-ups use: a running coordinator turn finishes before the wake is
 * placed, and the inbox applies the live continuation's permission rule. The
 * wake row and its items are committed before the inbox is called, and the
 * inbox key is derived from the wake's id, so a restart between the two
 * submits the same turn again and the inbox accepts it once. When the inbox
 * takes nothing (capacity, permission, an error), the items go back and the
 * wake is tried again after `COORDINATOR_WAKE_RETRY_DELAYS_MS`.
 *
 * The retry attempt and its due time are durable (`coordinator_retries`),
 * so a restart resumes the backoff where it was.
 *
 * Read access is decided when an item is observed, when a wake is composed
 * (and re-sent after a restart), and once more when the inbox is about to
 * place it (`placementRefusal`, the inbox's sender policy): a wake naming a
 * Session the person can no longer read is refused there, nothing is sent,
 * and its readable items go back for a fresh wake. The same policy refuses a
 * wake whose conversation is no longer the coordinator, and one that waited
 * longer than `COORDINATOR_WAKE_QUEUED_MAX_AGE_MS`. When the person stops
 * using a conversation as coordinator (undesignated, replaced, or deleted),
 * `retire` withdraws the wakes still queued in its inbox in one inbox
 * operation, cancels the old target's backoff, and arms what still waits for
 * the new one. A wake already being placed cannot be withdrawn.
 *
 * Everything here waits on the `coordinator-session` Feature Preview, read at
 * each branch. While it is off nothing is recorded, waiting items are dropped
 * at their next flush, and a queued wake is refused at placement
 * (`coordinator_preview_disabled`). Designations are kept.
 */
import { randomUUID } from 'node:crypto';
import type { Notification } from '@kontourai/station-contracts';
import {
  CLIENT_ORIGIN_VERSION,
  type ClientOrigin,
  UNKNOWN_CLIENT_REPORTED_ORIGIN,
} from '@kontourai/station-contracts/client-origin';
import {
  COORDINATOR_PICTURE_FINISHED_WINDOW_MS,
  COORDINATOR_PICTURE_MAX_ITEMS,
  COORDINATOR_PICTURE_SUMMARY_MAX_CHARS,
  COORDINATOR_WAKE_COALESCE_MS,
  COORDINATOR_WAKE_DEDUPE_WINDOW_MS,
  COORDINATOR_WAKE_MAX_ITEMS_PER_TURN,
  COORDINATOR_WAKE_MAX_PENDING_ITEMS,
  COORDINATOR_WAKE_MAX_PER_HOUR,
  COORDINATOR_WAKE_QUEUED_MAX_AGE_MS,
  COORDINATOR_WAKE_RETRY_DELAYS_MS,
  COORDINATOR_WAKE_WINDOW_MS,
  type CoordinatorAttentionKind,
  type CoordinatorDelivery,
  type CoordinatorDesignation,
  type CoordinatorPictureItem,
  type CoordinatorPictureStatus,
  type CoordinatorRefusalCode,
  coordinatorWakeClientTurnId,
  isCoordinatorWakeClientTurnId,
} from '@kontourai/station-contracts/coordinator';
import {
  deliversAuthoredToolServers,
  ENGINE_CAPABILITY_MATRICES,
} from '@kontourai/station-contracts/engine-capability-matrix';
import {
  isPrincipalRef,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import { SESSION_CAPABILITY_DELIVERY_METADATA_KEY } from '@kontourai/station-contracts/provider';
import {
  isDeferredRetriableTurnError,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { classifyNotificationCategory } from '@kontourai/station-shared/notification-priority';
import { errorMessage } from '../../utils/error-message.js';
import { notificationSessionIdentity } from '../notifications/notification-session.js';
import {
  type TransactionalSqliteDatabase,
  writeTransaction,
} from './delegation-result-delivery.js';
import type { EventBus } from './event-bus.js';
import type { EventStore } from './event-store.js';
import { cutText, singleLine } from './quoted-text.js';
import type { StartOwnerAttribution } from './session-owner-attribution.js';
import type {
  ThreadInboxDelivery,
  ThreadInboxPayload,
  ThreadInboxSubmission,
} from './thread-inbox.js';

/** A wake's turn is Station's own, never a person's or an agent's. */
const COORDINATOR_WAKE_CLIENT_ORIGIN: ClientOrigin = Object.freeze({
  version: CLIENT_ORIGIN_VERSION,
  actor: Object.freeze({ kind: 'internal' as const }),
  reported: UNKNOWN_CLIENT_REPORTED_ORIGIN,
});

/** The longest item title a wake quotes. */
const ITEM_TITLE_MAX_CHARS = 160;

const COORDINATOR_SCHEMA = `CREATE TABLE IF NOT EXISTS coordinator_designations (
  user_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL UNIQUE,
  actor_attribution TEXT,
  actor_principal_json TEXT,
  designated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS coordinator_wake_items (
  user_id TEXT NOT NULL,
  item_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  wake_id TEXT,
  PRIMARY KEY (user_id, item_key)
);
CREATE INDEX IF NOT EXISTS coordinator_wake_items_waiting
  ON coordinator_wake_items (user_id, wake_id, observed_at);
CREATE TABLE IF NOT EXISTS coordinator_wakes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  message TEXT NOT NULL,
  state TEXT NOT NULL,
  reason_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS coordinator_wakes_user
  ON coordinator_wakes (user_id, created_at);
CREATE TABLE IF NOT EXISTS coordinator_retries (
  user_id TEXT PRIMARY KEY,
  attempt INTEGER NOT NULL,
  next_at INTEGER NOT NULL
)`;

/** Who a wake turn is sent as: the person, as their designation resolved. */
export interface CoordinatorActor {
  readonly userId: string;
  /** Absent for a person's own request: replayed as absent, never stronger. */
  readonly attribution?: StartOwnerAttribution;
  readonly principal?: PrincipalRef;
}

export interface CoordinatorDesignationRecord extends CoordinatorDesignation {
  readonly actor: CoordinatorActor;
}

/** One piece of the person's work that reached an attention state. */
export interface CoordinatorAttentionItem {
  readonly kind: CoordinatorAttentionKind;
  readonly sessionId: string;
  /** Stable per item: a repeat of the same key is the same item. */
  readonly itemKey: string;
  readonly title: string;
}

export type CoordinatorWakeState = 'sending' | 'sent' | 'failed';

export interface CoordinatorWakeRecord {
  readonly id: string;
  readonly userId: string;
  readonly conversationId: string;
  readonly message: string;
  readonly state: CoordinatorWakeState;
  readonly reasonCode?: string;
  readonly createdAtMs: number;
}

export type DesignateResult =
  | {
      readonly outcome: 'designated';
      readonly designation: CoordinatorDesignationRecord;
    }
  | { readonly outcome: 'refused'; readonly code: CoordinatorRefusalCode };

const iso = (ms: number) => new Date(ms).toISOString();

function parsePrincipal(value: unknown): PrincipalRef | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return isPrincipalRef(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function designationOf(
  row: Record<string, unknown>,
): CoordinatorDesignationRecord {
  const principal = parsePrincipal(row.actor_principal_json);
  return {
    conversationId: String(row.conversation_id),
    designatedAt: iso(Number(row.designated_at)),
    actor: {
      userId: String(row.user_id),
      // Only the two values a start knows; any other stored value replays as
      // the weaker one, and none (a person) as none.
      ...(row.actor_attribution === null || row.actor_attribution === undefined
        ? {}
        : {
            attribution:
              row.actor_attribution === 'verified-bound'
                ? ('verified-bound' as const)
                : ('unattributed-agent' as const),
          }),
      ...(principal ? { principal } : {}),
    },
  };
}

function wakeOf(row: Record<string, unknown>): CoordinatorWakeRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    conversationId: String(row.conversation_id),
    message: String(row.message),
    state: String(row.state) as CoordinatorWakeState,
    ...(typeof row.reason_code === 'string'
      ? { reasonCode: row.reason_code }
      : {}),
    createdAtMs: Number(row.created_at),
  };
}

function itemOf(row: Record<string, unknown>): CoordinatorAttentionItem {
  return {
    kind: String(row.kind) as CoordinatorAttentionKind,
    sessionId: String(row.session_id),
    itemKey: String(row.item_key),
    title: String(row.title),
  };
}

function changed(result: unknown): boolean {
  return Number((result as { changes?: number | bigint }).changes ?? 0) > 0;
}

/** The durable designations, items and wakes; every transition is one statement. */
export function createSqliteCoordinatorStore(db: TransactionalSqliteDatabase) {
  db.exec(COORDINATOR_SCHEMA);
  const ensurePictureSchema = () =>
    db.exec(`CREATE TABLE IF NOT EXISTS coordinator_picture (
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    status TEXT NOT NULL,
    summary TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, conversation_id)
  )`);
  const pictureTableExists = () =>
    Boolean(
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'coordinator_picture'",
        )
        .get(),
    );
  const readDesignation = (userId: string) => {
    const row = db
      .prepare('SELECT * FROM coordinator_designations WHERE user_id = ?')
      .get(userId) as Record<string, unknown> | undefined;
    return row ? designationOf(row) : undefined;
  };
  return {
    designation: readDesignation,
    pictureItems(userId: string): CoordinatorPictureItem[] {
      if (!pictureTableExists()) return [];
      const rows = db
        .prepare(
          'SELECT conversation_id, status, summary, updated_at FROM coordinator_picture WHERE user_id = ? ORDER BY updated_at DESC, conversation_id',
        )
        .all(userId) as Array<{
        conversation_id: string;
        status: CoordinatorPictureStatus;
        summary: string;
        updated_at: number;
      }>;
      return rows.map((row) => ({
        conversationId: row.conversation_id,
        status: row.status,
        summary: row.summary,
        updatedAt: row.updated_at,
      }));
    },
    setPictureItem(input: {
      userId: string;
      conversationId: string;
      status: CoordinatorPictureStatus;
      summary: string;
      now: number;
      /**
       * Whether the writer can still read a stored note's conversation. A
       * full picture drops the oldest note it cannot read to make room: no
       * reader can see or remove that note, so it would otherwise hold its
       * place for good. With room left, a hidden note is kept.
       */
      mayKeep?: (conversationId: string) => boolean;
    }): { outcome: 'saved' | 'invalid' | 'capacity' } {
      if (
        !input.userId ||
        !input.conversationId ||
        input.conversationId.length > 512 ||
        !['in-flight', 'waiting', 'finished'].includes(input.status) ||
        !input.summary.trim() ||
        Array.from(input.summary).length >
          COORDINATOR_PICTURE_SUMMARY_MAX_CHARS ||
        !Number.isSafeInteger(input.now)
      )
        return { outcome: 'invalid' };
      ensurePictureSchema();
      return writeTransaction(db, 'coordinator_picture_set', () => {
        db.prepare(
          "DELETE FROM coordinator_picture WHERE user_id = ? AND status = 'finished' AND updated_at <= ?",
        ).run(input.userId, input.now - COORDINATOR_PICTURE_FINISHED_WINDOW_MS);
        const existing = db
          .prepare(
            'SELECT 1 FROM coordinator_picture WHERE user_id = ? AND conversation_id = ?',
          )
          .get(input.userId, input.conversationId);
        const count = db
          .prepare(
            'SELECT COUNT(*) AS count FROM coordinator_picture WHERE user_id = ?',
          )
          .get(input.userId) as { count: number };
        if (!existing && count.count >= COORDINATOR_PICTURE_MAX_ITEMS) {
          const unreadable = input.mayKeep
            ? (
                db
                  .prepare(
                    'SELECT conversation_id FROM coordinator_picture WHERE user_id = ? ORDER BY updated_at, conversation_id',
                  )
                  .all(input.userId) as Array<{ conversation_id: string }>
              ).find((row) => !input.mayKeep!(row.conversation_id))
            : undefined;
          if (!unreadable) return { outcome: 'capacity' as const };
          db.prepare(
            'DELETE FROM coordinator_picture WHERE user_id = ? AND conversation_id = ?',
          ).run(input.userId, unreadable.conversation_id);
        }
        db.prepare(
          'INSERT INTO coordinator_picture (user_id, conversation_id, status, summary, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, conversation_id) DO UPDATE SET status=excluded.status, summary=excluded.summary, updated_at=excluded.updated_at',
        ).run(
          input.userId,
          input.conversationId,
          input.status,
          input.summary,
          input.now,
        );
        return { outcome: 'saved' as const };
      });
    },
    removePictureItem(userId: string, conversationId: string): boolean {
      if (!pictureTableExists()) return false;
      return changed(
        db
          .prepare(
            'DELETE FROM coordinator_picture WHERE user_id = ? AND conversation_id = ?',
          )
          .run(userId, conversationId),
      );
    },
    /** The person whose coordinator this conversation is, if any. */
    designationForConversation(conversationId: string) {
      const row = db
        .prepare(
          'SELECT * FROM coordinator_designations WHERE conversation_id = ?',
        )
        .get(conversationId) as Record<string, unknown> | undefined;
      return row ? designationOf(row) : undefined;
    },
    designations(): CoordinatorDesignationRecord[] {
      return (
        db.prepare('SELECT * FROM coordinator_designations').all() as Record<
          string,
          unknown
        >[]
      ).map(designationOf);
    },
    /**
     * Record the person's coordinator. Refused when they already have one
     * and did not ask to replace it, or when the conversation is someone
     * else's. Re-designating the same conversation is a no-op success.
     */
    designate(input: {
      conversationId: string;
      actor: CoordinatorActor;
      replace: boolean;
      now: number;
    }): DesignateResult {
      return writeTransaction(db, 'coordinator_designate', () => {
        const taken = this.designationForConversation(input.conversationId);
        if (taken && taken.actor.userId !== input.actor.userId)
          return {
            outcome: 'refused' as const,
            code: 'coordinator_conversation_taken' as const,
          };
        const existing = readDesignation(input.actor.userId);
        if (existing?.conversationId === input.conversationId)
          return { outcome: 'designated' as const, designation: existing };
        if (existing && !input.replace)
          return {
            outcome: 'refused' as const,
            code: 'coordinator_already_designated' as const,
          };
        db.prepare(
          'DELETE FROM coordinator_designations WHERE user_id = ?',
        ).run(input.actor.userId);
        db.prepare(
          `INSERT INTO coordinator_designations (user_id, conversation_id,
             actor_attribution, actor_principal_json, designated_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(
          input.actor.userId,
          input.conversationId,
          input.actor.attribution ?? null,
          input.actor.principal ? JSON.stringify(input.actor.principal) : null,
          input.now,
        );
        return {
          outcome: 'designated' as const,
          designation: readDesignation(input.actor.userId)!,
        };
      });
    },
    /**
     * Clear the person's designation and the items still waiting for it.
     * False when they had none.
     */
    undesignate(userId: string): boolean {
      return writeTransaction(db, 'coordinator_undesignate', () => {
        db.prepare(
          'DELETE FROM coordinator_wake_items WHERE user_id = ? AND wake_id IS NULL',
        ).run(userId);
        db.prepare('DELETE FROM coordinator_retries WHERE user_id = ?').run(
          userId,
        );
        return changed(
          db
            .prepare('DELETE FROM coordinator_designations WHERE user_id = ?')
            .run(userId),
        );
      });
    },
    /**
     * Record an item for the person. `duplicate` when the same item was
     * recorded before (waiting or delivered), `full` when
     * `COORDINATOR_WAKE_MAX_PENDING_ITEMS` are already waiting.
     */
    recordItem(
      userId: string,
      item: CoordinatorAttentionItem,
      now: number,
    ): 'recorded' | 'duplicate' | 'full' {
      return writeTransaction(db, 'coordinator_item_insert', () => {
        db.prepare(
          `DELETE FROM coordinator_wake_items
            WHERE wake_id IS NOT NULL AND observed_at <= ?`,
        ).run(now - COORDINATOR_WAKE_DEDUPE_WINDOW_MS);
        const seen = db
          .prepare(
            'SELECT 1 FROM coordinator_wake_items WHERE user_id = ? AND item_key = ?',
          )
          .get(userId, item.itemKey);
        if (seen) return 'duplicate' as const;
        const waiting = db
          .prepare(
            'SELECT item_key FROM coordinator_wake_items WHERE user_id = ? AND wake_id IS NULL LIMIT ?',
          )
          .all(userId, COORDINATOR_WAKE_MAX_PENDING_ITEMS + 1);
        if (waiting.length >= COORDINATOR_WAKE_MAX_PENDING_ITEMS)
          return 'full' as const;
        db.prepare(
          `INSERT INTO coordinator_wake_items (user_id, item_key, kind,
             session_id, title, observed_at, wake_id)
           VALUES (?, ?, ?, ?, ?, ?, NULL)`,
        ).run(userId, item.itemKey, item.kind, item.sessionId, item.title, now);
        return 'recorded' as const;
      });
    },
    /**
     * Retire waiting items without sending them (their Session is no longer
     * readable, or the preview is off). The row stays as the item's dedupe
     * record for the window.
     */
    dropItems(userId: string, itemKeys: readonly string[]): void {
      const drop = db.prepare(
        "UPDATE coordinator_wake_items SET wake_id = 'dropped' WHERE user_id = ? AND item_key = ? AND wake_id IS NULL",
      );
      writeTransaction(db, 'coordinator_item_drop', () => {
        for (const key of itemKeys) drop.run(userId, key);
      });
    },
    /** The items one wake claimed. */
    wakeItems(wakeId: string): CoordinatorAttentionItem[] {
      return (
        db
          .prepare(
            'SELECT * FROM coordinator_wake_items WHERE wake_id = ? ORDER BY observed_at, item_key',
          )
          .all(wakeId) as Record<string, unknown>[]
      ).map(itemOf);
    },
    /**
     * The conversation is gone: drop every person's working-picture note
     * about it, any designation of it and the items waiting for it. Returns
     * the person it was designated for, if any.
     */
    forgetConversation(conversationId: string): string | undefined {
      return writeTransaction(db, 'coordinator_forget_conversation', () => {
        if (pictureTableExists())
          db.prepare(
            'DELETE FROM coordinator_picture WHERE conversation_id = ?',
          ).run(conversationId);
        const owner = this.designationForConversation(conversationId);
        if (!owner) return undefined;
        db.prepare(
          'DELETE FROM coordinator_wake_items WHERE user_id = ? AND wake_id IS NULL',
        ).run(owner.actor.userId);
        db.prepare('DELETE FROM coordinator_retries WHERE user_id = ?').run(
          owner.actor.userId,
        );
        db.prepare(
          'DELETE FROM coordinator_designations WHERE conversation_id = ?',
        ).run(conversationId);
        return owner.actor.userId;
      });
    },
    /**
     * The person's retry after a wake the inbox took nothing of: how many
     * attempts failed in a row, and when the next is due. Durable, so a
     * restart keeps the backoff.
     */
    retry(userId: string): { attempt: number; nextAt: number } | undefined {
      const row = db
        .prepare(
          'SELECT attempt, next_at FROM coordinator_retries WHERE user_id = ?',
        )
        .get(userId) as { attempt: number; next_at: number } | undefined;
      return row
        ? { attempt: Number(row.attempt), nextAt: Number(row.next_at) }
        : undefined;
    },
    setRetry(userId: string, attempt: number, nextAt: number): void {
      db.prepare(
        `INSERT INTO coordinator_retries (user_id, attempt, next_at) VALUES (?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET attempt = excluded.attempt, next_at = excluded.next_at`,
      ).run(userId, attempt, nextAt);
    },
    clearRetry(userId: string): void {
      db.prepare('DELETE FROM coordinator_retries WHERE user_id = ?').run(
        userId,
      );
    },
    /** Put a wake's items back to wait (it was refused before placement). */
    releaseWakeItems(wakeId: string): void {
      db.prepare(
        'UPDATE coordinator_wake_items SET wake_id = NULL WHERE wake_id = ?',
      ).run(wakeId);
    },
    /** People with items waiting for a wake. */
    usersWithWaitingItems(): string[] {
      return (
        db
          .prepare(
            'SELECT DISTINCT user_id FROM coordinator_wake_items WHERE wake_id IS NULL',
          )
          .all() as { user_id: string }[]
      ).map((row) => row.user_id);
    },
    waitingItems(userId: string): CoordinatorAttentionItem[] {
      return (
        db
          .prepare(
            `SELECT * FROM coordinator_wake_items
              WHERE user_id = ? AND wake_id IS NULL ORDER BY observed_at, item_key`,
          )
          .all(userId) as Record<string, unknown>[]
      ).map(itemOf);
    },
    /**
     * Claim every waiting item into one new wake, unless the person has used
     * their hourly wakes. Returns the wake, `capped` with the time the next
     * slot opens, or `empty`. One transaction: two flushes cannot both claim
     * an item or both pass the cap.
     */
    claimWake(input: {
      designation: CoordinatorDesignationRecord;
      now: number;
      compose: (items: readonly CoordinatorAttentionItem[]) => string;
    }):
      | { readonly outcome: 'claimed'; readonly wake: CoordinatorWakeRecord }
      | { readonly outcome: 'capped'; readonly nextSlotAt: number }
      | { readonly outcome: 'empty' } {
      return writeTransaction(db, 'coordinator_wake_claim', () => {
        const userId = input.designation.actor.userId;
        const windowStart = input.now - COORDINATOR_WAKE_WINDOW_MS;
        db.prepare(
          "DELETE FROM coordinator_wakes WHERE state != 'sending' AND created_at <= ?",
        ).run(windowStart);
        const items = this.waitingItems(userId);
        if (items.length === 0) return { outcome: 'empty' as const };
        const recent = db
          .prepare(
            `SELECT created_at FROM coordinator_wakes
              WHERE user_id = ? AND created_at > ? ORDER BY created_at LIMIT ?`,
          )
          .all(userId, windowStart, COORDINATOR_WAKE_MAX_PER_HOUR + 1) as {
          created_at: number;
        }[];
        if (recent.length >= COORDINATOR_WAKE_MAX_PER_HOUR)
          return {
            outcome: 'capped' as const,
            nextSlotAt:
              Number(recent[0]!.created_at) + COORDINATOR_WAKE_WINDOW_MS,
          };
        const id = randomUUID();
        db.prepare(
          `INSERT INTO coordinator_wakes (id, user_id, conversation_id, message,
             state, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'sending', ?, ?)`,
        ).run(
          id,
          userId,
          input.designation.conversationId,
          input.compose(items),
          input.now,
          input.now,
        );
        db.prepare(
          'UPDATE coordinator_wake_items SET wake_id = ? WHERE user_id = ? AND wake_id IS NULL',
        ).run(id, userId);
        return {
          outcome: 'claimed' as const,
          wake: this.wake(id)!,
        };
      });
    },
    wake(id: string): CoordinatorWakeRecord | undefined {
      const row = db
        .prepare('SELECT * FROM coordinator_wakes WHERE id = ?')
        .get(id) as Record<string, unknown> | undefined;
      return row ? wakeOf(row) : undefined;
    },
    /** Wakes a restart may have cut short between commit and hand-off. */
    sendingWakes(): CoordinatorWakeRecord[] {
      return (
        db
          .prepare(
            "SELECT * FROM coordinator_wakes WHERE state = 'sending' ORDER BY created_at",
          )
          .all() as Record<string, unknown>[]
      ).map(wakeOf);
    },
    /**
     * Settle a wake still `sending`. `release` puts its items back to wait
     * for the next wake: only when nothing reached the inbox.
     */
    settleWake(
      id: string,
      to: 'sent' | 'failed',
      now: number,
      detail: { reasonCode?: string; release?: boolean } = {},
    ): boolean {
      return writeTransaction(db, 'coordinator_wake_settle', () => {
        const settled = changed(
          db
            .prepare(
              `UPDATE coordinator_wakes SET state = ?, reason_code = ?, updated_at = ?
                WHERE id = ? AND state = 'sending'`,
            )
            .run(to, detail.reasonCode ?? null, now, id),
        );
        if (settled && detail.release)
          db.prepare(
            'UPDATE coordinator_wake_items SET wake_id = NULL WHERE wake_id = ?',
          ).run(id);
        return settled;
      });
    },
  };
}

export type CoordinatorStore = ReturnType<typeof createSqliteCoordinatorStore>;

/**
 * The attention item a delivered notification names, or undefined when it is
 * not one: a category outside the needs-you / failed / finished tiers, a
 * stop the person asked for, or a record naming no Session (pairing requests,
 * scheduler housekeeping: nothing the coordinator can open).
 */
export function coordinatorAttentionOf(
  notification: Pick<Notification, 'id' | 'category' | 'title' | 'metadata'>,
): CoordinatorAttentionItem | undefined {
  if (notification.category === 'turn-stopped') return undefined;
  const outcome = classifyNotificationCategory(notification.category);
  const kind: CoordinatorAttentionKind | undefined =
    outcome === 'needs-input'
      ? 'needs-you'
      : outcome === 'failed'
        ? 'failed'
        : outcome === 'done'
          ? 'finished'
          : undefined;
  if (!kind) return undefined;
  const envelope = readNotificationEnvelope(notification);
  const sessionId = notificationSessionIdentity(notification, envelope);
  if (!sessionId) return undefined;
  const dedupeTag = (notification.metadata as { dedupeTag?: unknown } | null)
    ?.dedupeTag;
  return {
    kind,
    sessionId,
    itemKey: `${kind}:${typeof dedupeTag === 'string' ? dedupeTag : `notification:${notification.id}`}`,
    title: cutText(singleLine(notification.title), ITEM_TITLE_MAX_CHARS),
  };
}

const KIND_LABEL: Record<CoordinatorAttentionKind, string> = {
  'needs-you': 'Needs the person',
  failed: 'Failed',
  finished: 'Finished',
};

/**
 * What the coordinator reads when it is woken. Station's own words frame it:
 * the turn is sent as the person (the conversation's own permissions), so
 * it says plainly that Station wrote it. The only outside text is each
 * notification's title, one line, cut, and quoted as data.
 */
function coordinatorWakeMessage(
  items: readonly CoordinatorAttentionItem[],
): string {
  const shown = items.slice(0, COORDINATOR_WAKE_MAX_ITEMS_PER_TURN);
  // An item whose Session is a held automation chat carries no title: the
  // line names the Session and its state only.
  const lines = shown.map((item) =>
    item.title
      ? `- ${KIND_LABEL[item.kind]}: Session ${item.sessionId}\n  > ${item.title}`
      : `- ${KIND_LABEL[item.kind]}: Session ${item.sessionId}`,
  );
  const more = items.length - shown.length;
  return [
    '[Station] Work you coordinate for the person changed. This message is from Station, not the person.',
    "Read each Session's stored output before you report to the person; a status alone is not the result. Decisions and approvals stay with the person.",
    '',
    ...lines,
    ...(more > 0
      ? [`- and ${more} more; list the person's work to see them.`]
      : []),
  ].join('\n');
}

export interface CoordinatorWakePorts {
  readonly store: CoordinatorStore;
  /** The `coordinator-session` preview, read at each branch. */
  enabled(): boolean;
  readonly pictureEnabled?: () => boolean;
  /** Whether the person may read the Session (the same rule as its readers). */
  mayRead(userId: string, sessionId: string): boolean;
  /** The conversation a Session belongs to (itself when it has none). */
  conversationOf(sessionId: string): string;
  /** The conversation that delegated this one, when one did (#3158). */
  delegatedBy(conversationId: string): string | undefined;
  /**
   * Whether the Session is a held automation chat whose content is kept
   * from the coordinator conversation (#5869). Then the wake keeps the item
   * but quotes none of its text. A read that throws counts as held.
   */
  heldFrom?(sessionId: string, coordinatorConversationId: string): boolean;
  handlesApprovalWake?(
    parentConversationId: string,
    sessionId: string,
    itemKey: string,
  ): boolean;
  /** Hand a wake to the coordinator conversation's inbox. */
  submit(input: {
    conversationId: string;
    clientTurnId: string;
    payload: ThreadInboxPayload;
  }): ThreadInboxSubmission;
  /**
   * Withdraw the person's coordinator wakes still queued in a conversation's
   * inbox (not yet placed); returns how many were withdrawn.
   */
  withdrawQueuedWakes(conversationId: string, userId: string): number;
  readonly logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
  readonly now?: () => number;
  /** Test seam: replaces the unref'd `setTimeout` behind coalescing. */
  readonly setTimer?: (callback: () => void, delayMs: number) => () => void;
}

export type CoordinatorObserveOutcome = {
  readonly userId: string;
  readonly outcome: 'recorded' | 'duplicate' | 'full';
};

function defaultSetTimer(callback: () => void, delayMs: number) {
  const timer = setTimeout(callback, delayMs);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/** Gathers attention items per person and sends the coordinator one turn. */
export class CoordinatorWakeDelivery {
  private readonly timers = new Map<string, () => void>();
  private stopped = false;

  constructor(private readonly ports: CoordinatorWakePorts) {}

  private now(): number {
    return this.ports.now?.() ?? Date.now();
  }

  /**
   * A notification was delivered: record it for every person whose
   * coordinator should hear of it, and arm their coalescing timer.
   */
  observeNotification(
    notification: Parameters<typeof coordinatorAttentionOf>[0],
  ): CoordinatorObserveOutcome[] {
    const item = coordinatorAttentionOf(notification);
    return item ? this.observe(item) : [];
  }

  observe(item: CoordinatorAttentionItem): CoordinatorObserveOutcome[] {
    if (this.stopped || !this.ports.enabled()) return [];
    const conversationId = this.ports.conversationOf(item.sessionId);
    const delegatedBy = this.ports.delegatedBy(conversationId);
    const outcomes: CoordinatorObserveOutcome[] = [];
    for (const designation of this.ports.store.designations()) {
      if (designation.conversationId === conversationId) continue;
      // #3158 already returns a delegated child's settled turn (any
      // outcome) to its parent; a child waiting on the person does not settle.
      if (
        (item.kind !== 'needs-you' &&
          delegatedBy === designation.conversationId) ||
        (item.kind === 'needs-you' &&
          this.ports.handlesApprovalWake?.(
            designation.conversationId,
            item.sessionId,
            item.itemKey,
          ))
      )
        continue;
      const userId = designation.actor.userId;
      let readable = false;
      try {
        readable = this.ports.mayRead(userId, item.sessionId);
      } catch {
        readable = false;
      }
      if (!readable) continue;
      const outcome = this.ports.store.recordItem(
        userId,
        this.heldFrom(item.sessionId, designation.conversationId)
          ? { ...item, title: '' }
          : item,
        this.now(),
      );
      outcomes.push({ userId, outcome });
      if (outcome === 'recorded')
        this.arm(userId, COORDINATOR_WAKE_COALESCE_MS);
    }
    return outcomes;
  }

  /** Startup: hand over wakes a restart cut short, and arm waiting items. */
  reconcile(): void {
    for (const wake of this.ports.store.sendingWakes()) this.send(wake);
    for (const userId of this.ports.store.usersWithWaitingItems())
      this.arm(userId, this.resumeDelay(userId));
  }

  /**
   * How long a person's waiting items wait now: the rest of a retry backoff a
   * restart interrupted, else the coalescing window.
   */
  private resumeDelay(userId: string): number {
    const retry = this.ports.store.retry(userId);
    return retry
      ? Math.max(0, retry.nextAt - this.now())
      : COORDINATOR_WAKE_COALESCE_MS;
  }

  /**
   * The person's coordinator is no longer `conversationId` (undesignated,
   * replaced, or the conversation was deleted): withdraw the wakes still
   * queued for it, so the old conversation is not woken after it stopped
   * being the coordinator. A wake already being placed cannot be withdrawn.
   */
  retire(userId: string, conversationId: string): number {
    // The old target's backoff is not the new one's: cancel its timer and
    // retry state, then arm what still waits under the new designation.
    this.timers.get(userId)?.();
    this.timers.delete(userId);
    this.ports.store.clearRetry(userId);
    let withdrawn = 0;
    try {
      withdrawn = this.ports.withdrawQueuedWakes(conversationId, userId);
    } catch (error) {
      this.ports.logger.warn('coordinator wakes could not be withdrawn', {
        error: errorMessage(error),
      });
    }
    if (
      this.ports.store.designation(userId) &&
      this.ports.store.waitingItems(userId).length > 0
    )
      this.arm(userId, COORDINATOR_WAKE_COALESCE_MS);
    return withdrawn;
  }

  /**
   * The inbox's placement policy for a coordinator wake (`placementRefusal`),
   * decided when the inbox is about to place it. Refused, nothing is sent:
   *
   * - `coordinator_retired`: the conversation is no longer the person's
   *   coordinator (a withdrawal raced the inbox, or a restart lost it);
   * - `coordinator_wake_expired`: it waited longer than
   *   `COORDINATOR_WAKE_QUEUED_MAX_AGE_MS`; its items are not re-sent;
   * - `coordinator_source_unreadable`: the person can no longer read a
   *   Session it names; the readable items go back for a fresh wake.
   *
   * Other inbox entries are not this policy's: undefined.
   */
  placementRefusal(input: {
    readonly conversationId: string;
    readonly clientTurnId: string;
    readonly userId: string;
    readonly queuedAt: number;
  }): { reasonCode: string; reason: string } | undefined {
    if (!isCoordinatorWakeClientTurnId(input.clientTurnId)) return undefined;
    // Its items stay claimed, so turning the preview back on does not re-send them.
    if (!this.ports.enabled())
      return {
        reasonCode: 'coordinator_preview_disabled',
        reason: 'The coordinator preview is off. Nothing was sent.',
      };
    const wakeId = input.clientTurnId.slice('coordinator-wake:'.length);
    const designation = this.ports.store.designation(input.userId);
    if (designation?.conversationId !== input.conversationId)
      return {
        reasonCode: 'coordinator_retired',
        reason: 'This chat is no longer the coordinator. Nothing was sent.',
      };
    if (this.now() - input.queuedAt > COORDINATOR_WAKE_QUEUED_MAX_AGE_MS)
      return {
        reasonCode: 'coordinator_wake_expired',
        reason: 'This update waited too long to be sent. Nothing was sent.',
      };
    const items = this.ports.store.wakeItems(wakeId);
    const unreadable = items.filter(
      (item) => !this.readable(input.userId, item.sessionId),
    );
    if (unreadable.length === 0) return undefined;
    this.ports.store.releaseWakeItems(wakeId);
    this.ports.store.dropItems(
      input.userId,
      unreadable.map((item) => item.itemKey),
    );
    this.arm(input.userId, 0);
    return {
      reasonCode: 'coordinator_source_unreadable',
      reason:
        'This update named work the person can no longer read. Nothing was sent.',
    };
  }

  stop(): void {
    this.stopped = true;
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
  }

  /** Arm the person's flush unless one is already armed: a burst is one wake. */
  private arm(userId: string, delayMs: number): void {
    if (this.stopped || this.timers.has(userId)) return;
    const setTimer = this.ports.setTimer ?? defaultSetTimer;
    this.timers.set(
      userId,
      setTimer(
        () => {
          this.timers.delete(userId);
          this.flush(userId);
        },
        Math.max(0, delayMs),
      ),
    );
  }

  /**
   * The inbox took nothing: try again after the next delay in
   * `COORDINATOR_WAKE_RETRY_DELAYS_MS` (the last repeats). Each attempt is a
   * wake row, so the hourly cap bounds retries too.
   */
  private retryLater(userId: string): void {
    const attempt = this.ports.store.retry(userId)?.attempt ?? 0;
    const delays = COORDINATOR_WAKE_RETRY_DELAYS_MS;
    const delay = delays[Math.min(attempt, delays.length - 1)]!;
    this.ports.store.setRetry(userId, attempt + 1, this.now() + delay);
    this.arm(userId, delay);
  }

  private heldFrom(sessionId: string, coordinatorConversationId: string) {
    if (!this.ports.heldFrom) return false;
    try {
      return this.ports.heldFrom(sessionId, coordinatorConversationId);
    } catch {
      return true;
    }
  }

  private readable(userId: string, sessionId: string): boolean {
    try {
      return this.ports.mayRead(userId, sessionId);
    } catch {
      return false;
    }
  }

  /** Send the person's waiting items as one wake, if the hourly cap allows. */
  flush(
    userId: string,
  ): 'sent' | 'capped' | 'empty' | 'failed' | 'undesignated' | 'disabled' {
    if (this.stopped) return 'failed';
    if (!this.ports.enabled()) {
      // Items waiting when the preview was turned off are dropped, not held
      // to arrive all at once when it is turned back on.
      const waiting = this.ports.store.waitingItems(userId);
      if (waiting.length)
        this.ports.store.dropItems(
          userId,
          waiting.map((item) => item.itemKey),
        );
      this.ports.store.clearRetry(userId);
      return 'disabled';
    }
    const designation = this.ports.store.designation(userId);
    if (!designation) return 'undesignated';
    // Read access is decided again now: it may have been withdrawn while the
    // item waited. An unreadable item is dropped, never sent.
    const unreadable = this.ports.store
      .waitingItems(userId)
      .filter((item) => !this.readable(userId, item.sessionId))
      .map((item) => item.itemKey);
    if (unreadable.length) this.ports.store.dropItems(userId, unreadable);
    const now = this.now();
    const claimed = this.ports.store.claimWake({
      designation,
      now,
      compose: (items) => {
        const message = coordinatorWakeMessage(items);
        return this.ports.pictureEnabled?.()
          ? `${message}\nAfter reading the work, update its conversation in coordinator_picture_update; include only information from that conversation.`
          : message;
      },
    });
    if (claimed.outcome === 'empty') return 'empty';
    if (claimed.outcome === 'capped') {
      this.arm(userId, claimed.nextSlotAt - now);
      return 'capped';
    }
    return this.send(claimed.wake);
  }

  private send(wake: CoordinatorWakeRecord): 'sent' | 'failed' {
    const now = this.now();
    if (!this.ports.enabled()) {
      // A wake a restart cut short while the preview is off: its items are
      // not released, so they are not sent later either.
      this.ports.store.settleWake(wake.id, 'failed', now, {
        reasonCode: 'preview_disabled',
      });
      return 'failed';
    }
    const designation = this.ports.store.designation(wake.userId);
    if (!designation || designation.conversationId !== wake.conversationId) {
      // Undesignated or moved since it was claimed: nothing was handed over.
      this.ports.store.settleWake(wake.id, 'failed', now, {
        reasonCode: 'undesignated',
      });
      return 'failed';
    }
    // A wake a restart cut short was composed before it; if any item it
    // names is no longer readable, compose again from the readable ones.
    if (
      this.ports.store
        .wakeItems(wake.id)
        .some((item) => !this.readable(wake.userId, item.sessionId))
    ) {
      this.ports.store.settleWake(wake.id, 'failed', now, {
        reasonCode: 'source_unreadable',
        release: true,
      });
      this.arm(wake.userId, 0);
      return 'failed';
    }
    let submitted: ThreadInboxSubmission;
    try {
      submitted = this.ports.submit({
        conversationId: wake.conversationId,
        clientTurnId: coordinatorWakeClientTurnId(wake.id),
        payload: {
          message: wake.message,
          actor: {
            userId: designation.actor.userId,
            ...(designation.actor.attribution
              ? { ownerAttribution: designation.actor.attribution }
              : {}),
            ...(designation.actor.principal
              ? { principal: designation.actor.principal }
              : {}),
          },
          clientOrigin: {
            ...COORDINATOR_WAKE_CLIENT_ORIGIN,
            sender: { kind: 'coordinator', sessionId: wake.conversationId },
          },
          // #4512: a person's coordinator is not unattended work, whatever
          // its Session is bound to; recovery leaves it to the person.
          dispatchOrigin: 'unknown',
        },
      });
    } catch (error) {
      this.ports.logger.warn('coordinator wake could not be sent', {
        wakeId: wake.id,
        error: errorMessage(error),
      });
      this.ports.store.settleWake(wake.id, 'failed', now, {
        reasonCode: 'send_failed',
        release: true,
      });
      this.retryLater(wake.userId);
      return 'failed';
    }
    if (submitted.outcome === 'queued') {
      this.ports.store.settleWake(wake.id, 'sent', now);
      this.ports.store.clearRetry(wake.userId);
      return 'sent';
    }
    // Nothing was written to the inbox: the items wait for the next attempt.
    this.ports.store.settleWake(wake.id, 'failed', now, {
      reasonCode:
        submitted.outcome === 'not-permitted'
          ? 'not_permitted'
          : submitted.outcome,
      release: true,
    });
    this.retryLater(wake.userId);
    return 'failed';
  }
}

/**
 * The fields of a NOTIFICATION_DELIVERED frame the wake reads, or undefined
 * when they are not there. The frame is the public notification as JSON.
 */
function deliveredNotificationOf(
  data: Record<string, unknown> | undefined,
): Parameters<typeof coordinatorAttentionOf>[0] | undefined {
  if (
    typeof data?.id !== 'string' ||
    typeof data.category !== 'string' ||
    typeof data.title !== 'string'
  )
    return undefined;
  const metadata = data.metadata;
  return {
    id: data.id,
    category: data.category,
    title: data.title,
    metadata:
      metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? (metadata as Record<string, unknown>)
        : {},
  };
}

/**
 * The production wiring: one EventBus listener for NOTIFICATION_DELIVERED,
 * the inbox's submit, and the conversation and delegation reads. Kept here
 * so the integration test drives exactly what the runtime runs. Never throws
 * into the bus (a throwing listener is dropped).
 */
export function wireCoordinatorWakes(deps: {
  readonly eventBus: Pick<EventBus, 'subscribe'>;
  readonly eventStore: Pick<
    EventStore,
    'conversationForSession' | 'delegationResultStore'
  >;
  readonly store: CoordinatorStore;
  enabled(): boolean;
  readonly threadInbox: Pick<
    ThreadInboxDelivery,
    'submit' | 'list' | 'cancelQueued'
  >;
  mayRead(userId: string, sessionId: string): boolean;
  readonly heldFrom?: CoordinatorWakePorts['heldFrom'];
  readonly pictureEnabled?: () => boolean;
  readonly handlesApprovalWake?: CoordinatorWakePorts['handlesApprovalWake'];
  readonly logger: CoordinatorWakePorts['logger'];
  readonly now?: () => number;
  readonly setTimer?: CoordinatorWakePorts['setTimer'];
}): CoordinatorWakeDelivery & { unsubscribe(): void } {
  const delivery = new CoordinatorWakeDelivery({
    store: deps.store,
    enabled: deps.enabled,
    ...(deps.handlesApprovalWake
      ? { handlesApprovalWake: deps.handlesApprovalWake }
      : {}),
    ...(deps.pictureEnabled ? { pictureEnabled: deps.pictureEnabled } : {}),
    mayRead: deps.mayRead,
    ...(deps.heldFrom ? { heldFrom: deps.heldFrom } : {}),
    conversationOf: (sessionId) =>
      deps.eventStore.conversationForSession(sessionId)?.conversationId ??
      sessionId,
    delegatedBy: (conversationId) =>
      deps.eventStore.delegationResultStore().owner(conversationId)
        ?.parentConversationId,
    submit: (input) => deps.threadInbox.submit(input),
    // One inbox operation: every matching entry is cancelled before the
    // conversation is driven again, so none is placed in between.
    withdrawQueuedWakes: (conversationId, userId) =>
      deps.threadInbox.cancelQueued(
        conversationId,
        deps.threadInbox
          .list(conversationId, userId)
          .flatMap((entry) =>
            entry.state === 'queued' &&
            entry.clientTurnId !== undefined &&
            isCoordinatorWakeClientTurnId(entry.clientTurnId)
              ? [entry.clientTurnId]
              : [],
          ),
        userId,
      ).length,
    logger: deps.logger,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.setTimer ? { setTimer: deps.setTimer } : {}),
  });
  const unsubscribe = deps.eventBus.subscribe((frame) => {
    if (frame.event !== SERVER_EVENTS.NOTIFICATION_DELIVERED) return;
    try {
      const notification = deliveredNotificationOf(frame.data);
      if (notification) delivery.observeNotification(notification);
    } catch (error) {
      deps.logger.warn('coordinator wake could not read a notification', {
        error: errorMessage(error),
      });
    }
  });
  return Object.assign(delivery, {
    unsubscribe: () => {
      unsubscribe();
      delivery.stop();
    },
  });
}

/** A lifecycle event of the coordinator's current Session, as stored. */
export interface CoordinatorSessionEvent {
  readonly method: string;
  readonly provider?: string;
  readonly metadata?: unknown;
}

/**
 * Whether Station can reach a coordinator conversation now (the GET and PUT
 * routes' `delivery`), derived from its current Session:
 *
 * - wakes are `blocked` when the Session's last turn has ended in the log
 *   but its durable turn boundary is still held, because the terminal named
 *   no invocation (#4051). The inbox holds a wake until that changes. A long
 *   turn or an approval wait has no terminal yet, so it reads `ready`.
 * - tools are pending while the Session that is running now started without
 *   the built-in `station-control` server; the next Session gets it.
 */
export function readCoordinatorDelivery(
  conversationId: string,
  ports: {
    currentSessionId(conversationId: string): string;
    /** `session.started`, `session.configured` and `session.exited`, oldest first. */
    lifecycleEvents(threadId: string): readonly CoordinatorSessionEvent[];
    /**
     * The Session's last turn has ended in the log: its newest `turn.started`
     * is followed by a terminal. Not `hasActiveTurn`, which also reads the
     * durable boundary and so cannot tell the two apart.
     */
    lastTurnEnded(threadId: string): boolean;
    /** The durable turn boundary still holds an unretired row. */
    boundaryActive(threadId: string): boolean;
  },
): CoordinatorDelivery {
  const threadId = ports.currentSessionId(conversationId);
  let live = false;
  let engine: string | undefined;
  let toolsRestarted = false;
  let requested: readonly unknown[] | undefined;
  for (const event of ports.lifecycleEvents(threadId)) {
    if (event.method === 'session.exited') {
      live = false;
      continue;
    }
    if (event.method === 'session.started') {
      live = true;
      requested = undefined;
      toolsRestarted =
        (event.metadata as Record<string, unknown> | undefined)
          ?.coordinatorToolsRestart === true;
      if (typeof event.provider === 'string') engine = event.provider;
    }
    const report = (event.metadata as Record<string, unknown> | undefined)?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as { toolServers?: { requested?: unknown } } | undefined;
    const servers = report?.toolServers?.requested;
    if (Array.isArray(servers)) requested = servers;
  }
  const blocked =
    ports.lastTurnEnded(threadId) && ports.boundaryActive(threadId);
  const matrix = engine
    ? ENGINE_CAPABILITY_MATRICES[
        engine as keyof typeof ENGINE_CAPABILITY_MATRICES
      ]
    : undefined;
  // #6067: an engine that takes only a chat's default tools never carries a
  // coordinator's server, exactly as one with no tool server channel.
  const toolsUnavailable =
    matrix !== undefined && !deliversAuthoredToolServers(matrix);
  return {
    wakes: blocked ? 'blocked' : 'ready',
    toolsPending:
      live &&
      !toolsUnavailable &&
      !(requested ?? []).includes('station-control'),
    ...(toolsUnavailable ? { toolsUnavailable: true } : {}),
    ...(toolsRestarted ? { toolsRestarted: true } : {}),
    ...(engine ? { engine } : {}),
  };
}

const TURN_TERMINAL_METHODS = [
  'turn.completed',
  'turn.aborted',
  'runtime.error',
];

/**
 * The production ports `readCoordinatorDelivery` reads, over the event store
 * and the orchestration service. The runtime routes and the integration test
 * both use this, so the test reads what production reads.
 */
export function coordinatorDeliveryPorts(deps: {
  readonly eventStore: Pick<
    EventStore,
    'listEventsByMethods' | 'sessionTurnBoundaryAuthority'
  >;
  readonly service: { currentConversationSessionId(id: string): string };
}): Parameters<typeof readCoordinatorDelivery>[1] {
  return {
    currentSessionId: (id) => deps.service.currentConversationSessionId(id),
    lifecycleEvents: (threadId) =>
      deps.eventStore
        .listEventsByMethods(threadId, [
          'session.started',
          'session.configured',
          'session.exited',
        ])
        .map((stored) => stored.payload),
    lastTurnEnded: (threadId) => {
      const events = deps.eventStore.listEventsByMethods(threadId, [
        'turn.started',
        ...TURN_TERMINAL_METHODS,
      ]);
      let ended = false;
      let turnId: string | undefined;
      for (const { payload: event } of events) {
        if (event.method === 'turn.started') {
          turnId = event.turnId;
          ended = false;
        } else if (
          !isDeferredRetriableTurnError(event) &&
          (!event.turnId || !turnId || event.turnId === turnId)
        ) {
          ended = true;
        }
      }
      return ended;
    },
    boundaryActive: (threadId) => {
      const possible = deps.eventStore
        .sessionTurnBoundaryAuthority()
        .hasPossibleEffect(threadId);
      return possible.kind === 'available' && possible.active;
    },
  };
}
