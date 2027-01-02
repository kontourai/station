import {
  type AllowedApprovalDecision,
  approvalChoicesOutsideOwnerChat,
  readAllowedApprovalDecisions,
} from './input-request.js';
import type { SurfaceId } from './presence.js';

export type NotificationPriority = 'low' | 'normal' | 'high' | 'urgent';
export const NOTIFICATION_STATUSES = [
  'pending',
  'delivered',
  'dismissed',
  'expired',
  'actioned',
] as const;

export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

export interface NotificationAction {
  id: string;
  label: string;
  variant?: 'primary' | 'secondary' | 'danger';
}

export interface Notification {
  id: string;
  source: string;
  category: string;
  title: string;
  body?: string;
  priority: NotificationPriority;
  status: NotificationStatus;
  scheduledAt?: string | null;
  deliveredAt?: string | null;
  ttl?: number;
  actions?: NotificationAction[];
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  /** Present on Inbox list rows the server can complete without dispatching a decision. */
  completionRevision?: number;
}

export const APPROVAL_INBOX_NOTIFICATION_SOURCE = 'approval-inbox';

export const APPROVAL_NOTIFICATION_SCOPE_ACTIONS = {
  server: 'acceptForSessionServer',
  rule: 'acceptForSessionRule',
  all: 'acceptForSessionAll',
} as const;

export function actionsFromApprovalDecisions(
  choices: readonly AllowedApprovalDecision[] | undefined,
): NotificationAction[] {
  return (choices ?? [])
    .filter((choice) => choice.decision !== 'cancel')
    .map((choice) => ({
      id: choice.sessionGrantScope
        ? APPROVAL_NOTIFICATION_SCOPE_ACTIONS[choice.sessionGrantScope]
        : choice.decision,
      label: choice.label,
      variant:
        choice.decision === 'decline'
          ? 'danger'
          : choice.decision === 'accept'
            ? 'primary'
            : 'secondary',
    }));
}

export function publishedNotificationApprovalDecisions(
  notification: Pick<Notification, 'source' | 'metadata'>,
): AllowedApprovalDecision[] | undefined {
  if (notification.source !== APPROVAL_INBOX_NOTIFICATION_SOURCE)
    return undefined;
  return approvalChoicesOutsideOwnerChat(
    readAllowedApprovalDecisions(notification.metadata?.allowedDecisions),
  );
}

export function notificationApprovalDecisionIds(
  notification: Pick<Notification, 'source' | 'metadata'>,
): AllowedApprovalDecision['decision'][] | undefined {
  const choices = publishedNotificationApprovalDecisions(notification);
  return choices && [...new Set(choices.map(({ decision }) => decision))];
}

/** Approval inbox buttons always come from the published choice list. */
export function publishedNotificationActions(
  notification: Pick<Notification, 'source' | 'actions' | 'metadata'>,
): NotificationAction[] {
  return notification.source === APPROVAL_INBOX_NOTIFICATION_SOURCE
    ? actionsFromApprovalDecisions(
        publishedNotificationApprovalDecisions(notification),
      )
    : (notification.actions ?? []);
}

export interface ScheduleNotificationOpts {
  category: string;
  title: string;
  body?: string;
  priority?: NotificationPriority;
  scheduledAt?: string;
  ttl?: number;
  actions?: NotificationAction[];
  metadata?: Record<string, unknown>;
  dedupeTag?: string;
}

/**
 * Categories whose notifications are a person BLOCKING something — a decision
 * the system cannot make and that expires if nobody answers (a device pairing
 * request lives five minutes).
 *
 * Declared here because both halves depend on the exact strings and neither
 * owns them: the producers (`DevicePairingNotificationProvider`,
 * `ApprovalInbox`) emit them, and the client escalates them past the in-app
 * tray. station#1912 shipped that escalation keyed off the attention
 * projection's `kind: 'approval'`, which is derived ONLY from
 * `approval-request` — so the pairing case that motivated the work could
 * never have fired. A shared constant makes that drift a type error instead
 * of silence.
 */
export const BLOCKING_NOTIFICATION_CATEGORIES = {
  devicePairing: 'pairing-request',
  approvalRequest: 'approval-request',
} as const;

export type BlockingNotificationCategory =
  (typeof BLOCKING_NOTIFICATION_CATEGORIES)[keyof typeof BLOCKING_NOTIFICATION_CATEGORIES];

/**
 * Unified notification envelope (#2582 / #2583).
 *
 * Stored at `Notification.metadata.envelope`, never as a new top-level
 * column: the server's store validator rejects unknown top-level keys and the
 * store fails closed on an invalid document, so a new column would make every
 * previous build refuse the whole file. Records without an envelope keep
 * working; readers must treat a missing or malformed envelope as "legacy".
 *
 * Reads are lenient and writes are strict (both parsers live in
 * `@kontourai/station-shared/notification-envelope`; this package carries
 * shapes and constants only). A v1 reader ignores keys it does not know, so a
 * newer build may ADD optional fields without bumping `v`; any change an older
 * reader would misread (a new urgency, a changed meaning) bumps `v`, and an
 * unknown `v` reads as a legacy record.
 */
export type NotificationUrgency = 'info' | 'attention' | 'done' | 'failed';

export const NOTIFICATION_URGENCIES: readonly NotificationUrgency[] = [
  'info',
  'attention',
  'done',
  'failed',
];

export const NOTIFICATION_TITLE_MAX = 80;
export const NOTIFICATION_BODY_MAX = 300;
export const NOTIFICATION_DEDUPE_KEY_MAX = 64;
/** An agent dedupe key is 1..NOTIFICATION_DEDUPE_KEY_MAX characters from `[A-Za-z0-9._:-]`. */
export const NOTIFICATION_DEDUPE_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
export const NOTIFICATION_LINK_MAX = 512;

/** Assurance of the verified station-control caller that sent the notification. */
export type NotificationAgentAssurance =
  | 'bound'
  | 'delegated-custody'
  | 'bearer-exposed';

export type NotificationSource =
  | {
      kind: 'agent';
      sessionId: string;
      projectId?: string;
      agent?: string;
      conversationId?: string;
      assurance: NotificationAgentAssurance;
    }
  | {
      kind: 'system';
      subsystem: string;
      /**
       * The local Project (`ProjectConfig.id`) of the session the record is
       * about, recorded when that session started (#5072). The Project's
       * notification level and its foreground suppression apply only when
       * it is present. Absent: not about a Project's work.
       */
      projectId?: string;
    }
  | { kind: 'provider'; providerId: string }
  /**
   * Read-side only: a v1 source whose `kind` this build does not know (a
   * newer build wrote it). Readers fail closed on it — the envelope is read
   * as `interrupt: 'silent'` — and writers never produce it.
   */
  | { kind: 'unknown'; observedKind: string };

export type NotificationAudience =
  | { kind: 'owner' }
  | { kind: 'session-readers'; sessionId: string }
  /** Legacy read-side records may omit projectId; new writes must supply it. */
  | { kind: 'principal'; principalId: string; projectId?: string };

export type NotificationTarget =
  | { kind: 'session'; sessionId: string }
  /** Same-origin relative Station path (e.g. `/sessions/abc`). */
  | { kind: 'path'; path: string };

export type NotificationInterrupt = 'default' | 'silent';

/**
 * The delivery surface a read/dismiss marker names. Owned by
 * `@kontourai/station-contracts/presence`; re-exported so notification
 * imports keep working.
 */
export type { SurfaceId } from './presence.js';

export interface NotificationEnvelopeV1 {
  v: 1;
  source: NotificationSource;
  audience: NotificationAudience;
  urgency: NotificationUrgency;
  target?: NotificationTarget;
  interrupt: NotificationInterrupt;
  /**
   * Set only by the service (`markRead` / `dismiss`), never by a producer.
   * First surface wins; later reads never overwrite these.
   */
  readAt?: string;
  readBy?: SurfaceId;
  dismissedAt?: string;
  dismissedBy?: SurfaceId;
}

/**
 * The `Notification.source` of the records Station writes when an agent's
 * turn finishes, stops or fails (`turn-completed`, `turn-stopped`,
 * `turn-failed`), and their envelope's `source.subsystem`. Clients key on it
 * to tell those records from any other writer's.
 */
export const TURN_COMPLETION_NOTIFICATION_SOURCE = 'turn-completion';

/**
 * On a {@link TURN_COMPLETION_NOTIFICATION_SOURCE} record: how many files the
 * turn changed. Absent when the engine did not report it, and on records
 * written before Station kept it; neither means zero.
 */
export const TURN_FILES_CHANGED_METADATA_KEY = 'filesChanged';

/** The file count a finished turn's record carries, if it carries one. */
export function turnFilesChanged(
  notification: Pick<Notification, 'source' | 'metadata'>,
): number | undefined {
  if (notification.source !== TURN_COMPLETION_NOTIFICATION_SOURCE) return;
  const count = notification.metadata?.[TURN_FILES_CHANGED_METADATA_KEY];
  return typeof count === 'number' && Number.isInteger(count) && count >= 0
    ? count
    : undefined;
}

/**
 * The query parameter an OS notification's open link carries (Web Push,
 * the desktop alert feed): the id of the record whose alert was opened. The
 * client that loads the link marks that record read as opened, then removes
 * the parameter.
 */
export const OPENED_NOTIFICATION_QUERY_PARAM = 'openedNotification';

/**
 * The query parameter an OS notification's open link carries for the
 * Station that sent it: that Station's environment id, the `environmentId`
 * a client saved for it when it connected. A client opening the link while
 * connected to another Station switches to the saved connection with that
 * id before it navigates, and says so when it has none. It names a saved
 * connection, never an origin: the link itself stays a relative path.
 */
export const NOTIFICATION_STATION_QUERY_PARAM = 'station';

const NOTIFICATION_STATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** An environment id as a notification link may carry it. */
export function isNotificationStationId(value: unknown): value is string {
  return (
    typeof value === 'string' && NOTIFICATION_STATION_ID_PATTERN.test(value)
  );
}

/**
 * The one href a notification for a session opens, on every channel: the
 * chat dock open on that session, inside its Project when it has one. The
 * dock's cold open (`useChatDockActiveChatSync`) resolves the id against the
 * Station, so the same href serves runtime and managed sessions.
 */
export function notificationSessionHref(input: {
  sessionId: string;
  projectSlug?: string;
}): string {
  const query = `chat=${encodeURIComponent(input.sessionId)}&dock=open`;
  return input.projectSlug
    ? `/projects/${encodeURIComponent(input.projectSlug)}?${query}`
    : `/?${query}`;
}

/** Categories agent notifications are stored under, one per urgency. */
export const AGENT_NOTIFICATION_CATEGORIES = {
  info: 'agent-info',
  attention: 'agent-attention',
  done: 'agent-done',
  failed: 'agent-failed',
} as const satisfies Record<NotificationUrgency, string>;

export type AgentNotificationCategory =
  (typeof AGENT_NOTIFICATION_CATEGORIES)[NotificationUrgency];

/** What the `notify_user` station-control tool accepts from an agent. */
export interface NotifyUserRequest {
  title: string;
  body?: string;
  urgency: NotificationUrgency;
  dedupeKey?: string;
  /** Relative Station path; defaults to the calling session. */
  link?: string;
}

export type NotifyUserStatus =
  | 'sent'
  | 'updated'
  | 'deduped'
  | 'muted'
  | 'rate_limited'
  | 'unavailable'
  | 'caller-required';

/** Never carries device or delivery counts. */
export interface NotifyUserResult {
  status: NotifyUserStatus;
  notificationId?: string;
  retryAfterSec?: number;
}
