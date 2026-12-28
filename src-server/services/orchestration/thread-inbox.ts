/** Conversation-owned input: persist before claiming, and never replay an uncertain handoff. */

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  type ConversationKeyInspection,
  type InboxCancelResult,
  type InboxEntryRecord,
  type InboxSubmitResult,
  type InboxWriteResult,
  inboxHead,
  inboxInputIsRetired,
  type KernelCommand,
  type KernelResults,
  type OwnerLiveness,
  type SessionStartResult,
  type SessionTurnBoundaryReadAuthority as SessionTurnBoundaryAuthority,
  startUnlessDelivered,
} from '@kontourai/monument';
import {
  openSqliteKernelStorage,
  type SqliteKernelTables,
} from '@kontourai/monument/sqlite';
import {
  CHAT_FILE_MIME_TYPES,
  CHAT_IMAGE_MIME_TYPES,
  QUEUED_ATTACHMENT_UNAVAILABLE_CODE,
  type QueuedChatAttachmentDescriptor,
} from '@kontourai/station-contracts/chat-attachment';
import {
  type ClientOrigin,
  isClientOrigin,
  storableClientOrigin,
  UNKNOWN_CLIENT_ORIGIN,
} from '@kontourai/station-contracts/client-origin';
import type { ExecutionModelRequest } from '@kontourai/station-contracts/execution-target';
import {
  AGENTS_REFRESHING_CODE,
  CONTINUATION_WORKSPACE_REFUSAL_CODES,
  EXECUTION_CREDENTIAL_CHANGED_CODE,
  EXECUTION_ENGINE_CHANGED_CODE,
} from '@kontourai/station-contracts/execution-target';
import {
  type ConversationInboxEntry,
  type ConversationInboxEntryState,
  SESSION_START_HELD_CODE,
  type TurnDeliveryOutcome,
} from '@kontourai/station-contracts/orchestration';
import {
  isPrincipalRef,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import {
  ATTACHMENT_DISK_LOW_CODE,
  ATTACHMENT_INPUT_UNSUPPORTED_CODE,
  ATTACHMENT_LIMIT_REACHED_CODE,
  CLIENT_TURN_IN_FLIGHT_CODE,
  CLIENT_TURN_INPUT_CONFLICT_CODE,
  ENGINE_SIGN_IN_REQUIRED_CODE,
  errorCodeOf,
  isSteerConflictCode,
  MEMORY_CONTINUATION_CLIENT_TURN_PREFIX,
  MODEL_NOT_ADVERTISED_CODE,
  MUSE_TURN_SLOT_RELEASING_CODE,
  PROVIDER_SESSION_START_FAILED_CODE,
  PROVIDER_SESSION_STARTING_CODE,
  PROVIDER_TURN_IN_PROGRESS_CODE,
} from '@kontourai/station-contracts/provider';
import {
  isProviderTriggeredTurn,
  TURN_DISPATCH_ORIGINS,
  type TurnDispatchOrigin,
} from '@kontourai/station-contracts/runtime-events';
import { SESSION_ENDED_REJECTION_CODE } from '@kontourai/station-contracts/session-lifecycle';
import { ClientTurnInputConflictError } from '../../providers/adapter-shape.js';
import { errorMessage } from '../../utils/error-message.js';
import { sameOwner } from '../identity/operator-owner.js';
import { WORKTREE_UNAVAILABLE_CODE } from '../projects/worktree-provisioning-service.js';
import { whoMayGoOnRefusal } from './coding-engine-for-others.js';
import {
  type PostToolSteerInput,
  registerPostToolInbox,
} from './post-tool-inbox.js';
import {
  activeTurnIdForEvents,
  turnIdentityAnchorForEvents,
} from './session-lifecycle-service.js';
import {
  isStartOwnerAttribution,
  type StartOwnerAttribution,
  UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
  VERIFIED_NARROWED_OWNER_ATTRIBUTION,
} from './session-owner-attribution.js';
import {
  evaluateSessionWait,
  type SessionTurnWaitPorts,
  type SessionWaitFoldEvent,
} from './session-turn-wait.js';
import {
  SOMEBODY_ELSES_PART_CODE,
  SOMEBODY_ELSES_PART_COPY,
  SomebodyElsesPartError,
} from './somebody-elses-part.js';
import type { SqliteDatabase } from './sqlite-database.js';
import { whoStartsNow } from './who-starts-now.js';

/** The inbox is the only machine this kernel storage keeps. */
const THREAD_INBOX_KERNEL_TABLES: SqliteKernelTables = {
  turnDedup: 'unused',
  requestKeys: 'unused',
  turnBoundary: 'unused',
};

/** No inbox command asks about owner liveness. */
const NO_LIVENESS: OwnerLiveness = () => 'unknown';

const SHARED_TASK_PREFIX = 'shared-task:v1:';
const SHARED_DIGEST = /^[a-f0-9]{64}$/;

function reservedInbox(id: string): boolean {
  return id.startsWith(SHARED_TASK_PREFIX);
}

function sharedTaskInbox(id: string): boolean {
  return (
    reservedInbox(id) && SHARED_DIGEST.test(id.slice(SHARED_TASK_PREFIX.length))
  );
}

function sharedPayload(digest: string): string {
  return JSON.stringify({ sharedTask: 1, digest });
}

/**
 * Events after which a waiting follow-up may now be placeable: a turn's
 * start or end, and a Session becoming ready or changing state (a start that
 * was still in progress ends with no turn terminal).
 */
const TRIGGER_METHODS: ReadonlySet<string> = new Set([
  'turn.started',
  'turn.completed',
  'turn.aborted',
  'runtime.error',
  'session.exited',
  'session.started',
  'session.configured',
  'session.state-changed',
]);

/**
 * Refusals that say only "not now": nothing was sent, and the same send
 * succeeds once the Session is free, or once Station has read its Agents
 * again. The entry goes back to the queue.
 */
const BUSY_REFUSAL_CODES: ReadonlySet<string> = new Set([
  AGENTS_REFRESHING_CODE,
  PROVIDER_TURN_IN_PROGRESS_CODE,
  PROVIDER_SESSION_STARTING_CODE,
  MUSE_TURN_SLOT_RELEASING_CODE,
  'session_start_in_flight',
  'resource_engine_start_capacity',
]);

/** Delays of the bounded re-checks after a busy wait or a held key. */
const RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 120_000] as const;

/** Who sent a queued follow-up, as the route resolved them. */
export interface ThreadInboxActor {
  readonly userId: string;
  readonly principal?: PrincipalRef;
  readonly ownerAttribution?: StartOwnerAttribution;
  /**
   * Owner decision RD-1: Station sends this entry for work a paired device
   * without owner standing queued or scheduled (a scheduled Automation's
   * creator), so its turn runs without the operator's elevated agent powers.
   * A person's own follow-up says it in its persisted `clientOrigin`. Written
   * only by server code.
   */
  readonly standing?: 'narrowed';
}

/**
 * A file held with a queued follow-up: its descriptor and the content address
 * of its bytes in the attachment blob store. `blobRef` is written only by the
 * server from bytes the sender supplied, never copied from a request.
 */
export interface ThreadInboxAttachment extends QueuedChatAttachmentDescriptor {
  readonly blobRef: string;
}

interface InboxSteerTarget {
  readonly threadId: string;
  readonly turnId: string;
  readonly openingSequence: number;
}

function isInboxSteerTarget(value: unknown): value is InboxSteerTarget {
  return (
    typeof value === 'object' &&
    value !== null &&
    'threadId' in value &&
    typeof value.threadId === 'string' &&
    'turnId' in value &&
    typeof value.turnId === 'string' &&
    'openingSequence' in value &&
    typeof value.openingSequence === 'number' &&
    Number.isSafeInteger(value.openingSequence)
  );
}

/**
 * The client origin an entry's placement sends with: the sender's persisted
 * origin, or Station's unknown one, narrowed (RD-1) when the entry records
 * work a paired device without owner standing queued or scheduled. A
 * person's own origin keeps its device standing as stamped.
 */
export function inboxEntryClientOrigin(
  payload: ThreadInboxPayload,
  /**
   * Whether an origin may use full access now (`originMayUseFullAccess`).
   * Given, an entry somebody edited sends as the first editor who may not:
   * full access applies only if its sender and every editor may use it.
   */
  mayUseFullAccess?: (origin: ClientOrigin) => boolean,
): ClientOrigin {
  if (mayUseFullAccess && payload.editors?.length) {
    const blocked = payload.editors.find((editor) => {
      try {
        return !mayUseFullAccess(editor);
      } catch {
        return true;
      }
    });
    if (blocked) return blocked;
  }
  const origin = payload.clientOrigin ?? UNKNOWN_CLIENT_ORIGIN;
  if (payload.actor.standing !== 'narrowed') return origin;
  if (origin.actor.kind === 'device')
    return { ...origin, actor: { ...origin.actor, standing: 'narrowed' } };
  // An entry a narrowed device edited sends as that device: its words.
  const editor = [...(payload.editors ?? [])].reverse().find(originIsNarrowed);
  if (editor) return editor;
  return { ...origin, actor: { kind: 'internal', standing: 'narrowed' } };
}

function originIsNarrowed(origin: ClientOrigin): boolean {
  return (origin.actor as { standing?: unknown }).standing === 'narrowed';
}

/**
 * A payload as it is stored: its origin in the shape every Station version
 * reads (`storableClientOrigin`). A narrowed standing it carried moves to the
 * entry's actor, where {@link inboxEntryClientOrigin} puts it back on send and
 * an older Station ignores it.
 */
export function storableInboxPayload<T extends ThreadInboxPayload>(
  payload: T,
): T {
  if (!payload.clientOrigin) return payload;
  const stored = storableClientOrigin(payload.clientOrigin);
  if (!stored.standing) return payload;
  return {
    ...payload,
    clientOrigin: stored.origin,
    actor:
      stored.standing.standing === 'narrowed'
        ? { ...payload.actor, standing: 'narrowed' as const }
        : payload.actor,
  };
}

/**
 * RD-1: an entry with `editor` recorded among its editors (once each). A
 * narrowed editor (or none known: Station cannot say who changed it) narrows
 * the entry; nothing an editor does widens it again.
 */
function withEditor(
  payload: ThreadInboxPayload,
  editor: ClientOrigin | undefined,
): ThreadInboxPayload {
  const stamped = editor ?? UNKNOWN_CLIENT_ORIGIN;
  const known = JSON.stringify(stamped);
  // Last: whoever changed it, or passed it on, is the one who is there now.
  const editors = [
    ...(payload.editors ?? []).filter((one) => JSON.stringify(one) !== known),
    stamped,
  ];
  const narrows = editor === undefined || originIsNarrowed(stamped);
  return {
    ...payload,
    editors,
    ...(narrows
      ? { actor: { ...payload.actor, standing: 'narrowed' as const } }
      : {}),
  };
}

/** Whose device is asked only what a live message is asked. */
type InPerson = 'nobody' | 'last-writer' | 'everybody';

/** Everybody whose words a message holds: who queued it, then who changed it. */
export function writersOf(
  payload: Pick<ThreadInboxPayload, 'actor' | 'clientOrigin' | 'editors'>,
): readonly ClientOrigin[] {
  const sender = payload.clientOrigin ?? UNKNOWN_CLIENT_ORIGIN;
  return [
    payload.actor.standing === 'narrowed' && sender.actor.kind === 'device'
      ? { ...sender, actor: { ...sender.actor, standing: 'narrowed' } }
      : sender,
    ...(payload.editors ?? []),
  ];
}

/** Of two people's words in one message the stricter mark stays. */
function stricterAttribution(
  ...marks: (StartOwnerAttribution | undefined)[]
): StartOwnerAttribution | undefined {
  const strictest: readonly StartOwnerAttribution[] = [
    UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
    VERIFIED_NARROWED_OWNER_ATTRIBUTION,
  ];
  return strictest.find((mark) => marks.includes(mark)) ?? marks.find(Boolean);
}

/**
 * Where each field comes from when somebody passes a waiting message on
 * (`passedOn`). Pressing never makes words one's own: what belongs to the words,
 * and every limit on them, is the waiting message's. The press brings only
 * where and how it goes on now. A new field fails here until it is placed.
 *
 * Full access, confinement, folder and engine aren't kept on a message: they
 * are decided when it is sent, by asking everybody on record.
 */
const PASSED_ON = {
  // The words, and what was sent with them.
  message: 'waiting',
  attachments: 'waiting',
  ambientContext: 'waiting',
  model: 'waiting',
  // Who wrote them, and whether anybody typed them.
  clientOrigin: 'waiting',
  authoredBy: 'waiting',
  // What caused them: an automation's stay an automation's.
  dispatchOrigin: 'waiting',
  serverAutomationIntentId: 'waiting',
  automaticBackground: 'waiting',
  // The key, the turn and the Session it goes to now.
  inputDigest: 'press',
  expectedHead: 'press',
  expectedInboxSessionId: 'press',
  steerTarget: 'press',
  // The presser's person, who is the sender's (`sameOwner`), with the stricter
  // limits of the two; and everybody who changed it, then the presser.
  actor: 'both',
  editors: 'both',
} as const satisfies Record<
  keyof ThreadInboxPayload,
  'waiting' | 'press' | 'both'
>;

/** `waiting` as somebody passes it on who isn't its sender, or is again. */
function passedOn(
  waiting: ThreadInboxPayload,
  pressed: ThreadInboxPayload,
): ThreadInboxPayload {
  const ownerAttribution = stricterAttribution(
    waiting.actor.ownerAttribution,
    pressed.actor.ownerAttribution,
  );
  const only = (payload: ThreadInboxPayload, source: 'waiting' | 'press') =>
    Object.fromEntries(
      Object.entries(payload).filter(
        ([field]) => PASSED_ON[field as keyof typeof PASSED_ON] === source,
      ),
    );
  return withEditor(
    {
      ...only(pressed, 'press'),
      ...only(waiting, 'waiting'),
      message: waiting.message,
      actor: {
        ...pressed.actor,
        ...(ownerAttribution ? { ownerAttribution } : {}),
        ...(waiting.actor.standing ? { standing: waiting.actor.standing } : {}),
      },
      ...(waiting.editors ? { editors: waiting.editors } : {}),
    },
    pressed.clientOrigin,
  );
}

/** What a queued follow-up sends: the continuation's input, and its sender. */
export interface ThreadInboxPayload {
  readonly message: string;
  /** Files sent with the message, read back from the blob store at placement. */
  readonly attachments?: readonly ThreadInboxAttachment[];
  readonly expectedHead?: string;
  /** The Session that admitted a managed-folder follow-up or restart continuation. */
  readonly expectedInboxSessionId?: string;
  /** Server-captured turn for an admitted steer. Older rows lack this field. */
  readonly steerTarget?: InboxSteerTarget;
  /** Server-created Automation intent, revalidated against its private ledger at placement. */
  readonly serverAutomationIntentId?: string;
  /** Original server-captured identity; older queued entries have unknown proof. */
  readonly inputDigest?: string;
  /** Retains the fixed replay route's resource admission class at placement. */
  readonly automaticBackground?: true;
  /**
   * #4512: who caused this entry's turn, as the Station sender that queued it
   * knows (a scheduled Automation run, a person's Continue). Written only by
   * server code, never copied from a request; see `inboxTurnDispatchOrigin`.
   */
  readonly dispatchOrigin?: TurnDispatchOrigin;
  readonly ambientContext?: string;
  readonly model?: ExecutionModelRequest;
  readonly actor: ThreadInboxActor;
  readonly clientOrigin?: ClientOrigin;
  /**
   * RD-1: who changed `message` after it was queued, in the order they did,
   * as the server stamped each. A narrowed editor narrows the entry
   * (`actor.standing`) and its words send as that editor; full access asks
   * every one of them as well as the sender.
   */
  readonly editors?: readonly ClientOrigin[];
  /**
   * #4827: a person typed `message` into one of Station's clients, as the
   * composer route that queued it proved (`personTypedRequest`). Written
   * only by those routes, never copied from a request; placement forwards
   * it so the turn is stamped `authoredBy: 'person'`. It says who wrote the
   * words: whoever passes the message on neither gives nor takes it, and a
   * change nobody typed ends it.
   */
  readonly authoredBy?: 'person';
}

/**
 * #4512: the `dispatchOrigin` an inbox placement records, from the entry's
 * own server-written facts, first match wins:
 *
 * 1. An Automation action's entry (`serverAutomationIntentId`) is `automation`.
 * 2. The origin the Station sender wrote on the entry (`dispatchOrigin`): a
 *    scheduled Automation run says `automation`; a person's memory Continue
 *    and a person's Task review send say `interactive`; an automatic memory
 *    continuation says the dead turn's own recorded origin; coordinator and
 *    Project supervision wakes say `unknown` (a person's coordinator is not
 *    unattended work).
 * 3. A person's entry (operator or paired device) is `interactive`.
 * 4. A delegated child's result (`sender.kind` `delegation-result`, which
 *    the server stamps) is `delegation` only when the parent Session is
 *    itself unattended: bound to a Task, or itself a delegated child Station
 *    derived (`parent.delegatedChild`). Delivered into anyone else's chat it
 *    inherits that conversation's own classification (`parent.priorOrigin`:
 *    a person's chat stays `interactive`), and without those facts it is
 *    `unknown`.
 * 5. Station's own entry (`internal` actor) into a Session bound to a Task
 *    (`taskBound`: its room execution binding) is `task-dispatch`: a Task
 *    question wake, or a check-back the agent scheduled for itself. Off a
 *    Task's Session those are `unknown`.
 * 6. Anything else is `unknown`.
 */
export function inboxTurnDispatchOrigin(
  payload: Pick<
    ThreadInboxPayload,
    'serverAutomationIntentId' | 'dispatchOrigin' | 'clientOrigin'
  >,
  taskBound: boolean,
  parent?: SessionDispatchFacts,
): TurnDispatchOrigin {
  if (payload.serverAutomationIntentId) return 'automation';
  if (payload.dispatchOrigin) return payload.dispatchOrigin;
  const actor = payload.clientOrigin?.actor.kind;
  if (actor === 'operator' || actor === 'device') return 'interactive';
  if (
    actor === 'internal' &&
    payload.clientOrigin?.sender?.kind === 'delegation-result'
  )
    return taskBound || parent?.delegatedChild
      ? 'delegation'
      : (parent?.priorOrigin() ?? 'unknown');
  if (actor === 'internal' && taskBound) return 'task-dispatch';
  return 'unknown';
}

/**
 * #4512: what the Session that takes a turn says about who it works for,
 * read from its own server-written record.
 */
export interface SessionDispatchFacts {
  /** Started as a delegated child whose context Station derived or attested. */
  readonly delegatedChild: boolean;
  /** The origin of its newest turn that was not a delegated result. */
  priorOrigin(): TurnDispatchOrigin;
}

/** JSON with object keys sorted, so equal inputs digest equally. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  return JSON.stringify(value ?? null);
}

/**
 * The digest a reused key must match: who sent it and everything that
 * changes what the engine receives. The client origin is not part of it: the
 * same message resent from another surface is the same submission.
 */
function threadInboxDigest(
  payload: ThreadInboxPayload,
  expectedHead?: string,
): string {
  return createHash('sha256')
    .update(
      canonicalJson([
        payload.actor.userId,
        payload.message,
        // The same text with different files is a different submission.
        ...(payload.attachments?.length
          ? [
              {
                attachments: payload.attachments.map((file) => [
                  file.kind,
                  file.name,
                  file.mimeType,
                  file.blobRef,
                ]),
              },
            ]
          : []),
        payload.ambientContext ?? null,
        payload.model ?? null,
        ...(payload.serverAutomationIntentId
          ? [payload.serverAutomationIntentId]
          : []),
        ...(expectedHead !== undefined ? [{ expectedHead }] : []),
      ]),
    )
    .digest('hex');
}

const QUEUED_ATTACHMENT_MIME_TYPES: ReadonlySet<string> = new Set([
  ...CHAT_IMAGE_MIME_TYPES,
  ...CHAT_FILE_MIME_TYPES,
]);
const BLOB_REF = /^sha256-[0-9a-f]{64}$/;

/**
 * The files a stored payload names, or `null` when the field is present but
 * not exactly well-formed: an entry whose files cannot be read must not be
 * sent as if it had none.
 */
function decodeAttachments(
  value: unknown,
): readonly ThreadInboxAttachment[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) return null;
  const files: ThreadInboxAttachment[] = [];
  for (const item of value) {
    const file = item as Record<string, unknown> | null;
    if (
      !file ||
      (file.kind !== 'image' && file.kind !== 'file') ||
      typeof file.name !== 'string' ||
      typeof file.mimeType !== 'string' ||
      !QUEUED_ATTACHMENT_MIME_TYPES.has(file.mimeType) ||
      typeof file.size !== 'number' ||
      !Number.isSafeInteger(file.size) ||
      file.size <= 0 ||
      typeof file.blobRef !== 'string' ||
      !BLOB_REF.test(file.blobRef)
    )
      return null;
    files.push({
      kind: file.kind,
      name: file.name,
      mimeType: file.mimeType as ThreadInboxAttachment['mimeType'],
      size: file.size,
      blobRef: file.blobRef,
    });
  }
  return files;
}

/** Exported for tests that pin what a stored entry keeps (#4827). */
export function decodePayload(raw: string): ThreadInboxPayload | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const value = parsed as Record<string, unknown> | null;
  const actor = value?.actor as Record<string, unknown> | undefined;
  if (
    typeof value?.message !== 'string' ||
    typeof actor?.userId !== 'string' ||
    'sharedTask' in value
  )
    return undefined;
  if (
    value.serverAutomationIntentId !== undefined &&
    (typeof value.serverAutomationIntentId !== 'string' ||
      !/^[0-9a-f]{64}$/.test(value.serverAutomationIntentId))
  )
    return undefined;
  const expectedInboxSessionId = value.expectedInboxSessionId;
  if (
    expectedInboxSessionId !== undefined &&
    (typeof expectedInboxSessionId !== 'string' || !expectedInboxSessionId)
  )
    return undefined;
  const attachments = decodeAttachments(value.attachments);
  if (attachments === null) return undefined;
  const steerTarget = value.steerTarget;
  if (steerTarget !== undefined && !isInboxSteerTarget(steerTarget))
    return undefined;
  const attribution = actor.ownerAttribution;
  return {
    message: value.message,
    ...(attachments ? { attachments } : {}),
    ...(expectedInboxSessionId ? { expectedInboxSessionId } : {}),
    ...(value.automaticBackground === true
      ? { automaticBackground: true }
      : {}),
    ...(typeof value.expectedHead === 'string'
      ? { expectedHead: value.expectedHead }
      : {}),
    ...(steerTarget ? { steerTarget } : {}),
    ...(typeof value.serverAutomationIntentId === 'string'
      ? { serverAutomationIntentId: value.serverAutomationIntentId }
      : {}),
    ...(typeof value.inputDigest === 'string'
      ? { inputDigest: value.inputDigest }
      : {}),
    // An origin this build does not know replays as none.
    ...(typeof value.dispatchOrigin === 'string' &&
    (TURN_DISPATCH_ORIGINS as readonly string[]).includes(value.dispatchOrigin)
      ? { dispatchOrigin: value.dispatchOrigin as TurnDispatchOrigin }
      : {}),
    ...(typeof value.ambientContext === 'string'
      ? { ambientContext: value.ambientContext }
      : {}),
    ...(value.model && typeof value.model === 'object'
      ? { model: value.model as ExecutionModelRequest }
      : {}),
    actor: {
      userId: actor.userId,
      ...(isPrincipalRef(actor.principal)
        ? { principal: actor.principal }
        : {}),
      // Only the values a start knows; anything else replays as none,
      // which the start then reads as no stronger than unattributed.
      ...(isStartOwnerAttribution(attribution)
        ? { ownerAttribution: attribution }
        : {}),
      // RD-1: work a narrowed device queued keeps that standing.
      ...(actor.standing === 'narrowed' ||
      (Array.isArray(value.editors) && !value.editors.every(isClientOrigin))
        ? { standing: 'narrowed' as const }
        : {}),
    },
    ...(isClientOrigin(value.clientOrigin)
      ? { clientOrigin: value.clientOrigin }
      : {}),
    ...(Array.isArray(value.editors) && value.editors.length > 0
      ? {
          // One that can't be read is still somebody.
          editors: value.editors.map((editor) =>
            isClientOrigin(editor) ? editor : UNKNOWN_CLIENT_ORIGIN,
          ),
        }
      : {}),
    ...(value.authoredBy === 'person' ? { authoredBy: 'person' as const } : {}),
  };
}

/** Existing FIFO acceptance, returned only after the caller's read/send checks. */
export class ConversationTurnQueuedError extends Error {
  constructor(
    readonly entry: ConversationInboxEntry & { clientTurnId: string },
  ) {
    super('This message is already waiting in the conversation inbox.');
    this.name = 'ConversationTurnQueuedError';
  }
}

/** What a settled entry recorded about its effect. */
interface PlacementOutcome {
  readonly turnId?: string;
  readonly sessionId?: string;
  /** A stable code (`not_permitted`, `may_have_been_sent`, an error code). */
  readonly reasonCode?: string;
  /** A fixed, user-facing message; never raw error text. */
  readonly reason?: string;
}

const WAITING_FOR_DEVICE = {
  reasonCode: 'device_waiting',
  reason:
    'Waiting for the owner to answer about the device or token that queued or changed this message.',
};
/** The same wait while this computer's own Tailscale login isn't known yet. */
const WAITING_FOR_OWN_LOGIN = {
  reasonCode: 'own_login_waiting',
  reason:
    'Waiting until Station knows whose device or token queued or changed this message. The owner can turn on Tailscale on Station’s computer, or answer under “Needs you”.',
};

function decodeOutcome(raw: string | null): PlacementOutcome {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      ...(typeof parsed.turnId === 'string' ? { turnId: parsed.turnId } : {}),
      ...(typeof parsed.sessionId === 'string'
        ? { sessionId: parsed.sessionId }
        : {}),
      ...(typeof parsed.reasonCode === 'string'
        ? { reasonCode: parsed.reasonCode }
        : {}),
      ...(typeof parsed.reason === 'string' ? { reason: parsed.reason } : {}),
    };
  } catch {
    return {};
  }
}

const PUBLIC_STATE: Record<
  InboxEntryRecord['state'],
  ConversationInboxEntryState
> = {
  queued: 'queued',
  placing: 'sending',
  placed: 'sent',
  unconfirmed: 'unconfirmed',
  refused: 'refused',
  cancelled: 'cancelled',
};

function decodeSteerPlacement(
  value: string | null,
): { threadId: string; turnId: string; boundary?: 'post-tool' } | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'threadId' in parsed &&
      'turnId' in parsed &&
      typeof parsed.threadId === 'string' &&
      typeof parsed.turnId === 'string'
    )
      return {
        threadId: parsed.threadId,
        turnId: parsed.turnId,
        ...('boundary' in parsed && parsed.boundary === 'post-tool'
          ? { boundary: 'post-tool' as const }
          : {}),
      };
  } catch {
    /* A corrupt placement cannot establish a handoff target. */
  }
  return undefined;
}

/** The public projection of one entry; `position` among those still waiting. */
function projectThreadInboxEntry(
  entry: InboxEntryRecord,
  position?: number,
): ConversationInboxEntry {
  const payload = decodePayload(entry.payload);
  const outcome = decodeOutcome(entry.outcome);
  const placementSession =
    entry.kind === 'steer' && entry.placement?.startsWith('{')
      ? decodeSteerPlacement(entry.placement)?.threadId
      : (entry.placement ?? undefined);
  const sessionId = outcome.sessionId ?? placementSession;
  return {
    conversationId: entry.inboxId,
    clientTurnId: entry.key,
    kind: entry.kind,
    ...(payload?.expectedHead ? { expectedHead: payload.expectedHead } : {}),
    state: PUBLIC_STATE[entry.state],
    ...(position !== undefined ? { position } : {}),
    message: payload?.message ?? '',
    // Descriptors only: the blob reference stays on the Station.
    ...(payload?.attachments?.length
      ? {
          attachments: payload.attachments.map(
            ({ kind, name, mimeType, size }) => ({
              kind,
              name,
              mimeType,
              size,
            }),
          ),
        }
      : {}),
    createdAt: new Date(entry.createdAt).toISOString(),
    updatedAt: new Date(entry.updatedAt).toISOString(),
    ...(outcome.turnId ? { turnId: outcome.turnId } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(outcome.reasonCode ? { reasonCode: outcome.reasonCode } : {}),
    ...(outcome.reason ? { reason: outcome.reason } : {}),
  };
}

/**
 * States in which an entry may still be sent: waiting, being sent, or
 * `unconfirmed` (a start abandoned at its deadline may be queued again).
 */
const MAY_STILL_SEND: ReadonlySet<InboxEntryRecord['state']> = new Set([
  'queued',
  'placing',
  'unconfirmed',
]);

/** Positions (1 = next) of the follow-ups still waiting, by key. */
function waitingPositions(
  entries: readonly InboxEntryRecord[],
): Map<string, number> {
  const positions = new Map<string, number>();
  for (const entry of entries)
    if (entry.kind === 'follow-up' && MAY_STILL_SEND.has(entry.state))
      positions.set(entry.key, positions.size + 1);
  return positions;
}

/**
 * The storage half: Monument's inbox commands over EventStore's connection.
 * Shared submissions and withdrawals compare the retained row under the
 * SQLite writer lock. The room owner publishes their changes separately.
 */
export function createSqliteThreadInboxStore(
  db: SqliteDatabase,
  onChanged?: (conversationId: string) => void,
) {
  const kernel = openSqliteKernelStorage({
    database: db,
    tables: THREAD_INBOX_KERNEL_TABLES,
  });
  const run = <C extends KernelCommand>(
    command: C,
    inHostTransaction = false,
  ): KernelResults[C['type']] => {
    const prior =
      command.type === 'inbox.cancel'
        ? kernel.executeSync(
            { type: 'inbox.read', inboxId: command.inboxId, key: command.key },
            { liveness: NO_LIVENESS },
            { withinHostTransaction: inHostTransaction },
          )
        : undefined;
    const result = kernel.executeSync(
      command,
      { liveness: NO_LIVENESS },
      { withinHostTransaction: inHostTransaction },
    );
    // Only a participant refuses a command, and this storage has none.
    if (result.kind === 'refused' && 'participant' in result)
      throw new Error(`thread inbox: ${command.type} was refused.`);
    if (
      !inHostTransaction &&
      'inboxId' in command &&
      !reservedInbox(command.inboxId) &&
      ['accepted', 'claimed', 'applied', 'cancelled'].includes(result.kind) &&
      !(prior?.kind === 'found' && prior.entry.state === 'cancelled')
    )
      onChanged?.(command.inboxId);
    return result as KernelResults[C['type']];
  };
  const writeShared = <T>(write: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  return {
    submitShared(input: {
      inboxId: string;
      key: string;
      digest: string;
      now: number;
    }): InboxSubmitResult {
      const { inboxId, key, digest, now } = input;
      if (
        !sharedTaskInbox(inboxId) ||
        typeof key !== 'string' ||
        !key ||
        typeof digest !== 'string' ||
        !SHARED_DIGEST.test(digest)
      )
        return { kind: 'conflict' };
      const payload = sharedPayload(digest);
      return writeShared<InboxSubmitResult>(() => {
        // Generic resubmission can requeue a refused or cancelled entry.
        const prior = run({ type: 'inbox.read', inboxId, key }, true);
        if (prior.kind === 'found') {
          const { entry } = prior;
          return entry.kind === 'follow-up' &&
            entry.digest === digest &&
            entry.payload === payload
            ? { kind: 'existing', entry }
            : { kind: 'conflict' };
        }
        return run(
          {
            type: 'inbox.submit',
            inboxId,
            key,
            digest,
            payload,
            kind: 'follow-up',
            now,
          },
          true,
        );
      });
    },
    cancelShared(expected: InboxEntryRecord, now: number): InboxWriteResult {
      const { inboxId, key, digest } = expected;
      if (
        !sharedTaskInbox(inboxId) ||
        expected.kind !== 'follow-up' ||
        expected.state !== 'queued' ||
        expected.placement !== null ||
        !SHARED_DIGEST.test(digest) ||
        expected.payload !== sharedPayload(digest)
      )
        return { kind: 'stale' };
      return writeShared<InboxWriteResult>(() => {
        const current = run({ type: 'inbox.read', inboxId, key }, true);
        if (
          current.kind !== 'found' ||
          !isDeepStrictEqual(current.entry, expected)
        )
          return { kind: 'stale' };
        const result = run(
          { type: 'inbox.cancel', inboxId, key, now, retireKey: true },
          true,
        );
        return result.kind === 'cancelled'
          ? { kind: 'applied', entry: result.entry }
          : { kind: 'stale' };
      });
    },
    submit(input: {
      conversationId: string;
      clientTurnId: string;
      payload: ThreadInboxPayload;
      now: number;
      kind?: 'follow-up' | 'steer' | 'display';
      expectedHead?: string;
      readHead?: () => string;
      promoteKey?: string;
    }): InboxSubmitResult | { kind: 'stale-head'; currentHead: string } {
      if (reservedInbox(input.conversationId) || 'sharedTask' in input.payload)
        return { kind: 'conflict' };
      const command = {
        type: 'inbox.submit',
        inboxId: input.conversationId,
        key: input.clientTurnId,
        kind: input.kind ?? 'follow-up',
        digest: threadInboxDigest(input.payload, input.expectedHead),
        payload: JSON.stringify({
          ...storableInboxPayload(input.payload),
          ...(input.expectedHead !== undefined
            ? { expectedHead: input.expectedHead }
            : {}),
        }),
        now: input.now,
      } as const;
      if (input.expectedHead === undefined) return run(command);
      if (!input.readHead)
        throw new Error('Expected head requires an atomic head reader.');
      db.exec('BEGIN IMMEDIATE');
      let result:
        | InboxSubmitResult
        | { kind: 'stale-head'; currentHead: string };
      try {
        const prior = run(
          {
            type: 'inbox.read',
            inboxId: input.conversationId,
            key: input.clientTurnId,
          },
          true,
        );
        const currentHead = input.readHead();
        const replaysExisting =
          prior.kind === 'found' &&
          prior.entry.state !== 'refused' &&
          (prior.entry.state !== 'cancelled' || prior.entry.placement !== null);
        if (
          input.promoteKey !== undefined &&
          currentHead === input.expectedHead
        ) {
          const source = run(
            {
              type: 'inbox.read',
              inboxId: input.conversationId,
              key: input.promoteKey,
            },
            true,
          );
          const sourcePayload =
            source.kind === 'found'
              ? decodePayload(source.entry.payload)
              : undefined;
          if (
            prior.kind !== 'absent' ||
            source.kind !== 'found' ||
            source.entry.kind !== 'follow-up' ||
            source.entry.state !== 'queued' ||
            source.entry.placement !== null ||
            !sameOwner(
              sourcePayload?.actor.userId,
              input.payload.actor.userId,
            ) ||
            sourcePayload?.message !== input.payload.message
          ) {
            db.exec('ROLLBACK');
            return { kind: 'conflict' };
          }
          run(
            {
              type: 'inbox.cancel',
              inboxId: input.conversationId,
              key: input.promoteKey,
              now: input.now,
              retireKey: true,
            },
            true,
          );
        }
        result =
          (input.promoteKey === undefined && replaysExisting) ||
          currentHead === input.expectedHead
            ? run(command, true)
            : { kind: 'stale-head', currentHead };
        if (input.promoteKey !== undefined && result.kind !== 'accepted') {
          db.exec('ROLLBACK');
          return result;
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      if (result.kind === 'accepted') onChanged?.(input.conversationId);
      return result;
    },
    edit(entry: InboxEntryRecord, payload: ThreadInboxPayload, now: number) {
      if (reservedInbox(entry.inboxId) || 'sharedTask' in payload)
        return { kind: 'conflict' } as const;
      return run({
        type: 'inbox.edit',
        inboxId: entry.inboxId,
        key: entry.key,
        previousPayload: entry.payload,
        payload: JSON.stringify(storableInboxPayload(payload)),
        now,
      });
    },
    move(
      conversationId: string,
      key: string,
      neighbor: string,
      direction: 'up' | 'down',
    ) {
      if (reservedInbox(conversationId)) return { kind: 'conflict' } as const;
      return run({
        type: 'inbox.move',
        inboxId: conversationId,
        key,
        neighbor,
        direction,
      });
    },
    claimNext(conversationId: string, placement: string, now: number) {
      if (reservedInbox(conversationId)) return { kind: 'empty' } as const;
      return run({
        type: 'inbox.claimNext',
        inboxId: conversationId,
        placement,
        now,
      });
    },
    claimExpected(expected: InboxEntryRecord, placement: string, now: number) {
      return run({
        type: 'inbox.advanceQueued',
        inboxId: expected.inboxId,
        expected,
        to: 'placing',
        placement,
        now,
      });
    },
    refuseQueued(
      expected: InboxEntryRecord,
      outcome: PlacementOutcome,
      now: number,
    ) {
      return run({
        type: 'inbox.advanceQueued',
        inboxId: expected.inboxId,
        expected,
        to: 'refused',
        outcome: JSON.stringify(outcome),
        now,
      });
    },
    settle(
      entry: InboxEntryRecord,
      to: 'placed' | 'unconfirmed' | 'refused',
      outcome: PlacementOutcome,
      now: number,
    ) {
      return run({
        type: 'inbox.settle',
        inboxId: entry.inboxId,
        key: entry.key,
        to,
        outcome: JSON.stringify(outcome),
        now,
      });
    },
    release(entry: InboxEntryRecord, keepPlacement: boolean, now: number) {
      return run({
        type: 'inbox.release',
        inboxId: entry.inboxId,
        key: entry.key,
        keepPlacement,
        now,
      });
    },
    resolveUnconfirmed(
      entry: InboxEntryRecord,
      to: 'placed' | 'queued',
      outcome: PlacementOutcome,
      now: number,
    ) {
      if (reservedInbox(entry.inboxId)) return { kind: 'stale' } as const;
      return run({
        type: 'inbox.resolveUnconfirmed',
        inboxId: entry.inboxId,
        key: entry.key,
        to,
        outcome: JSON.stringify(outcome),
        now,
      });
    },
    cancel(
      conversationId: string,
      clientTurnId: string,
      now: number,
    ): InboxCancelResult {
      if (reservedInbox(conversationId)) return { kind: 'missing' };
      return run({
        type: 'inbox.cancel',
        inboxId: conversationId,
        key: clientTurnId,
        now,
      });
    },
    read(conversationId: string, clientTurnId: string) {
      const result = run({
        type: 'inbox.read',
        inboxId: conversationId,
        key: clientTurnId,
      });
      return result.kind === 'found' ? result.entry : undefined;
    },
    readPendingSubmission(conversationId: string, clientTurnId: string) {
      if (reservedInbox(conversationId)) return undefined;
      const result = run({
        type: 'inbox.read',
        inboxId: conversationId,
        key: clientTurnId,
      });
      if (result.kind !== 'found') return undefined;
      const retired = inboxInputIsRetired(result.entry);
      if (!retired && !MAY_STILL_SEND.has(result.entry.state)) return undefined;
      const payload = decodePayload(result.entry.payload);
      if (!payload)
        throw new Error('Station could not read this queued message.');
      return {
        entry: {
          ...projectThreadInboxEntry(result.entry),
          clientTurnId: result.entry.key,
        },
        userId: payload.actor.userId,
        ...(retired ? { retired: true as const } : {}),
        ...(payload.inputDigest !== undefined
          ? { inputDigest: payload.inputDigest }
          : {}),
      };
    },
    list(conversationId: string): readonly InboxEntryRecord[] {
      return run({ type: 'inbox.list', inboxId: conversationId }).entries;
    },
    hasWaitingFollowUp(
      conversationId: string,
      withinHostTransaction = false,
    ): boolean {
      if (reservedInbox(conversationId)) return false;
      return run(
        { type: 'inbox.list', inboxId: conversationId },
        withinHostTransaction,
      ).entries.some((entry) => MAY_STILL_SEND.has(entry.state));
    },
    listOpen(): readonly InboxEntryRecord[] {
      return run({ type: 'inbox.listOpen' }).entries;
    },
    /** Forget a deleted conversation's entries, inside the caller's transaction. */
    forget(conversationId: string): void {
      if (reservedInbox(conversationId)) return;
      kernel.executeSync(
        { type: 'inbox.forget', inboxId: conversationId },
        { liveness: NO_LIVENESS },
        { withinHostTransaction: true },
      );
    },
  };
}

export type ThreadInboxStore = ReturnType<typeof createSqliteThreadInboxStore>;

/**
 * The files these entries name, by the hash of their content. Read from the
 * text, so an entry Station can no longer decode still holds on to its files.
 */
export function threadInboxFiles(
  entries: readonly InboxEntryRecord[],
): string[] {
  return entries.flatMap(
    ({ payload }) => payload.match(/sha256-[0-9a-f]{64}/g) ?? [],
  );
}

/**
 * Whether a stored inbox record proves its turn was never sent: refused, or
 * cancelled while still queued. Monument retains placement and outcome on
 * cancellation, so only queued entries have no placement; dismissing an
 * unconfirmed one keeps its possible-effect target and proves nothing.
 */
export function threadInboxRecordNonDelivery(
  record: ReturnType<ThreadInboxStore['read']>,
): 'refused' | 'cancelled' | undefined {
  if (record && reservedInbox(record.inboxId)) return undefined;
  if (record?.state === 'refused') return 'refused';
  return record?.state === 'cancelled' &&
    record.placement === null &&
    !inboxInputIsRetired(record)
    ? 'cancelled'
    : undefined;
}

export interface AutomationInboxPlacement {
  placementRefusal(input: {
    conversationId: string;
    clientTurnId: string;
    payload: ThreadInboxPayload;
  }): { reasonCode: string; reason: string } | undefined;
  /**
   * Runs the entry's start under the automation's own authority. `start`
   * takes `sameSessionOnly` when the turn may run only in the Session the
   * run already has (#5869): the continuation then refuses, before any
   * reservation or launch, rather than start a successor Session.
   */
  runPlacement(
    input: {
      conversationId: string;
      threadId: string;
      clientTurnId: string;
      payload: ThreadInboxPayload;
    },
    start: (options?: {
      readonly sameSessionOnly?: true;
    }) => Promise<SessionStartResult>,
  ): Promise<SessionStartResult>;
}

export interface ThreadInboxDeliveryPorts {
  /** Shared Task work has its own admission, dispatch and recovery rules. */
  readonly sharedTask?: {
    drive(head: InboxEntryRecord): Promise<'waiting' | 'advanced' | 'held'>;
  };
  readonly automation?: AutomationInboxPlacement;
  readonly store: ThreadInboxStore;
  /** A Session's lifecycle fold events, oldest first (`ACTIVE_TURN_FOLD_METHODS`). */
  foldEvents(threadId: string): readonly SessionWaitFoldEvent[];
  headSequence(threadId: string): number;
  /** Whether the live coordinator holds a turn the log has not shown yet. */
  coordinatorBusy(threadId: string): boolean;
  /** Fresh input placement only; never requested-work acknowledgement. */
  hasPossibleEffect?: SessionTurnBoundaryAuthority['hasPossibleEffect'];
  readInputlessTurnDisposition?: SessionTurnWaitPorts['readInputlessTurnDisposition'];
  readInvocationTerminal?: SessionTurnWaitPorts['readInvocationTerminal'];
  /** The conversation a Session belongs to (itself when it has none). */
  conversationOf(threadId: string): string;
  /** A conversation's current execution Session. */
  currentSessionId(conversationId: string): string;
  /** Whether two Sessions run the same Agent on the same engine and folder. */
  sameSessionBinding?(threadId: string, otherThreadId: string): boolean;
  /**
   * Whether `userId` may send to the conversation now, by the same rule a
   * live `POST /chat` continuation applies (its recorded owner, or a reader
   * a personal Station lets continue it).
   */
  mayContinue(conversationId: string, userId: string): boolean;
  /** Whether `userId` may switch off what goes there; as `mayContinue`. */
  mayEnd?(conversationId: string, userId: string): boolean;
  /** Whether that is because a part of the chat is somebody else's. */
  ownerWritesInSomebodyElses?(conversationId: string, userId: string): boolean;
  /**
   * Whether a paired device or personal access token is still unrevoked and
   * still holds the scope a live send needs, and (account-tied) its account
   * is enabled and not signed out everywhere at or after `since`, the time
   * the entry was queued. A device-sent entry is refused without it (fail
   * closed). A null answer waits for the owner to identify the device. While
   * this computer's own login isn't known that holds what waits, and not
   * whoever writes `inPerson`.
   */
  deviceMaySend?(
    deviceId: string,
    since: number,
    inPerson: boolean,
  ): boolean | null;
  /** Whether Station still has to read this computer's own login. */
  ownLoginWanted?(): boolean;
  /**
   * Whether nobody can say yet that whoever an entry of Station's own is for
   * still has access. It waits like a message such a device queued.
   */
  accessWaits?(userId: string): boolean;
  /**
   * A sender's own placement policy, checked when an entry is about to be
   * placed, after the live send rule. A refusal settles the entry `refused`
   * with that code; nothing is sent. #3628: a coordinator wake whose
   * conversation is no longer the coordinator, that waited too long, that
   * names a Session its person can no longer read, or whose preview is off.
   */
  placementRefusal?(input: {
    readonly conversationId: string;
    readonly clientTurnId: string;
    readonly payload: ThreadInboxPayload;
    readonly queuedAt: number;
  }): { readonly reasonCode: string; readonly reason: string } | undefined;
  /** The turn ledger's answer for the key across the whole conversation. */
  inspectDelivery(
    conversationId: string,
    clientTurnId: string,
    inputDigest?: string,
    userId?: string,
  ): ConversationKeyInspection;
  /** Current live-turn admission, including confinement revocation. Missing means wait. */
  postToolMaySteer?(
    threadId: string,
    turnId: string,
    clientOrigin: ClientOrigin | undefined,
  ): boolean;
  /** Whether an origin may use full access now (`originMayUseFullAccess`). */
  mayUseFullAccess?(origin: ClientOrigin): boolean;
  /**
   * RD-1: narrow the running turn for a queued entry about to be given to it
   * at a tool boundary, before the engine has it (`narrowRunningTurnFor`).
   * Required with `recordPostToolSteer`: without it no steer is given there.
   */
  narrowForPostToolSteer?(threadId: string, payload: ThreadInboxPayload): void;
  /** Persist the accepted model input as conversation history and a steer receipt. */
  recordPostToolSteer?(input: {
    threadId: string;
    turnId: string;
    clientInputId: string;
    payload: ThreadInboxPayload;
  }): void;
  steerFidelity?(
    threadId: string,
  ):
    | 'native'
    | 'interrupting'
    | 'emulated'
    | 'none'
    | 'pending'
    | Promise<'native' | 'interrupting' | 'emulated' | 'none' | 'pending'>;
  /** Read the durable receipt before deciding whether a steer may be handed off. */
  inspectSteer?(input: {
    readonly threadId: string;
    readonly clientInputId: string;
    readonly input: string;
    readonly turnId?: string;
  }):
    | { readonly outcome: 'steered'; readonly turnId: string }
    | { readonly outcome: 'indeterminate' }
    | undefined;
  /** Hand a steer off as the recorded sender; errors may follow an effect. */
  steer?(input: {
    readonly threadId: string;
    readonly clientInputId: string;
    readonly payload: ThreadInboxPayload;
    readonly turnId: string;
    readonly targetIsCurrent?: () => boolean;
  }): Promise<{ readonly outcome: string; readonly turnId?: string }>;
  /**
   * Continue the conversation with the entry's input, as its recorded actor.
   * Throws only when the start was refused before any effect; an uncertain
   * outcome is `indeterminate`.
   */
  start(input: {
    readonly conversationId: string;
    readonly threadId: string;
    readonly payload: ThreadInboxPayload;
    readonly clientTurnId: string;
    /** #5869: this turn never starts a Session (see `runPlacement`). */
    readonly sameSessionOnly?: true;
  }): Promise<SessionStartResult>;
  /** Called after each canonical event is persisted; returns the unsubscribe. */
  subscribe(
    listener: (event: { threadId: string; method: string }) => void,
  ): () => void;
  readonly logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
  /** Test seams. */
  readonly retryDelaysMs?: readonly number[];
  /** Re-checks while entries wait; the last delay repeats up to this many. */
  readonly maxRetries?: number;
  /** How long one start may take before the entry is `unconfirmed`. */
  readonly placementDeadlineMs?: number;
  readonly now?: () => number;
}

export type ThreadInboxSubmission =
  | { readonly outcome: 'queued'; readonly entry: ConversationInboxEntry }
  /** The key names a different message. Nothing was written. */
  | { readonly outcome: 'conflict' }
  | { readonly outcome: 'capacity'; readonly limit: number }
  /**
   * Placement would refuse this sender; nothing was written, and the caller
   * sends it the live way (which refuses it at once).
   */
  | { readonly outcome: 'not-permitted' };

type ThreadInboxHeadSubmission =
  | ThreadInboxSubmission
  | { readonly outcome: 'stale-head'; readonly currentHead: string };

interface ThreadInboxInput {
  conversationId: string;
  clientTurnId: string;
  payload: ThreadInboxPayload;
}

export type ThreadInboxCancel =
  | InboxCancelResult
  /** Not the caller's to withdraw (or dismiss); reads as missing. */
  | { readonly kind: 'forbidden' };

function isSteerInputConflict(error: unknown): boolean {
  return (
    error instanceof ClientTurnInputConflictError ||
    (isSteerConflictCode(errorCodeOf(error)) &&
      (error as { failurePhase?: unknown })?.failurePhase === 'refused')
  );
}

const STEER_CONFLICT_OUTCOME: PlacementOutcome = {
  reasonCode: CLIENT_TURN_INPUT_CONFLICT_CODE,
  reason:
    'That steer key names different input. Review the conversation before resending.',
};

const STEER_TURN_ENDED: PlacementOutcome = {
  reasonCode: 'steer_turn_ended',
  reason: 'The turn ended before Station could steer it.',
};

function errorText(error: unknown): string {
  return errorMessage(error);
}

/**
 * The refusal codes an entry may record as its `reasonCode`, a closed list:
 * the start refusals a continuation can answer with, by their contract
 * names. Anything else is `start_refused`, so a reader never sees a code
 * nobody documented. The inbox's own codes are set where they arise:
 * `not_permitted`, `device_not_permitted`, `may_have_been_sent`,
 * `start_deadline`, `unreadable_entry` and `placement_policy_failed`; a
 * sender's `placementRefusal` policy sets its own (#3628:
 * `coordinator_retired`, `coordinator_wake_expired`,
 * `coordinator_source_unreadable`, `coordinator_preview_disabled`).
 */
const START_REFUSAL_CODES: ReadonlySet<string> = new Set([
  SESSION_START_HELD_CODE,
  SESSION_ENDED_REJECTION_CODE,
  QUEUED_ATTACHMENT_UNAVAILABLE_CODE,
  // A queued message's files the engine it reaches cannot take.
  ATTACHMENT_INPUT_UNSUPPORTED_CODE,
  EXECUTION_CREDENTIAL_CHANGED_CODE,
  EXECUTION_ENGINE_CHANGED_CODE,
  PROVIDER_SESSION_START_FAILED_CODE,
  MODEL_NOT_ADVERTISED_CODE,
  // Every `ContinuationWorkspaceError` code: its type is this list's.
  ...CONTINUATION_WORKSPACE_REFUSAL_CODES,
  WORKTREE_UNAVAILABLE_CODE,
]);

/**
 * What a refused start records: an allowed code and a fixed message, never
 * the error's own text (which every reader of the inbox would see).
 */
function refusalOf(error: unknown): PlacementOutcome {
  const code = errorCodeOf(error);
  if (code === SOMEBODY_ELSES_PART_CODE)
    return { reasonCode: code, reason: SOMEBODY_ELSES_PART_COPY };
  // Who the message is for or from: one of a few fixed sentences.
  const who = whoMayGoOnRefusal(error);
  if (who) return { reasonCode: who.code, reason: who.reason };
  if (code === QUEUED_ATTACHMENT_UNAVAILABLE_CODE)
    return {
      reasonCode: code,
      reason:
        'A file in this message is no longer stored on Station. Nothing was sent.',
    };
  if (code === ATTACHMENT_DISK_LOW_CODE)
    return {
      reasonCode: code,
      reason:
        'The computer Station runs on is almost full, so this message with its file wasn’t sent. Free up some space and send it again.',
    };
  if (code === ATTACHMENT_LIMIT_REACHED_CODE)
    return {
      reasonCode: code,
      reason:
        'A limit for files is reached, so this message with its file wasn’t sent. Start a new chat for more files, or raise this Station’s own limit.',
    };
  return {
    reasonCode: code && START_REFUSAL_CODES.has(code) ? code : 'start_refused',
    reason: 'Station could not send this message. Nothing was sent.',
  };
}

const DEADLINE = Symbol('thread-inbox-placement-deadline');

/** Fallback re-check bound: the last delay repeats this many times at most. */
const MAX_RETRIES = 30;
/** A start that has not answered by then is treated as possibly sent. */
const PLACEMENT_DEADLINE_MS = 10 * 60 * 1000;

export class ThreadInboxDelivery {
  /** One drive per conversation; `again` re-runs it when an event lands mid-drive. */
  private readonly drives = new Map<
    string,
    { run: Promise<void>; again: boolean }
  >();
  /** One timer per conversation. Only timer firings advance the count. */
  private readonly retries = new Map<
    string,
    {
      fired: number;
      deviceWait: 'waiting' | 'resumed' | undefined;
      redrive: boolean;
      timer: ReturnType<typeof setTimeout> | undefined;
    }
  >();
  /**
   * Keys this process is starting, per conversation, from before the start
   * begins until it answers, including past its deadline. While one is here
   * the ledger cannot be trusted: a cold start claims the key only once its
   * Session exists, so `not-received` would let a second send of it run (a
   * re-queue, or a live send). A restart empties it, and the old process is
   * gone with its start, so the ledger is trusted then.
   */
  private readonly startsInProgress = new Map<string, Set<string>>();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;
  private unregisterPostTool: (() => void) | undefined;

  private readonly startedAt: number;

  constructor(private readonly ports: ThreadInboxDeliveryPorts) {
    this.startedAt = this.now();
  }

  private now(): number {
    return this.ports.now?.() ?? Date.now();
  }

  /** Neither a direct id nor a Session alias grants access to a shared inbox. */
  private personalInboxOf(conversationId: string): string | undefined {
    if (reservedInbox(conversationId)) return undefined;
    const inbox = this.ports.conversationOf(conversationId);
    return reservedInbox(inbox) ? undefined : inbox;
  }

  /** Follow persisted events from now on. */
  start(): void {
    this.unregisterPostTool ??= registerPostToolInbox({
      owns: (threadId, turnId) => this.ownsPostToolTurn(threadId, turnId),
      deliver: (threadId, turnId, inject) =>
        this.deliverPostTool(threadId, turnId, inject),
    });
    this.unsubscribe ??= this.ports.subscribe(({ threadId, method }) => {
      if (!TRIGGER_METHODS.has(method)) return;
      try {
        const inbox = this.personalInboxOf(threadId);
        if (inbox !== undefined) this.drive(inbox, false);
      } catch (error) {
        this.ports.logger.warn('thread inbox delivery failed', {
          error: errorText(error),
        });
      }
    });
  }

  /**
   * Resume after a Session becomes free or the shared owner publishes a
   * receipt. Shared inboxes have no personal Session alias.
   */
  nudge(threadId: string): void {
    try {
      const inbox = reservedInbox(threadId)
        ? threadId
        : this.personalInboxOf(threadId);
      if (inbox !== undefined) this.drive(inbox, false);
    } catch (error) {
      this.ports.logger.warn('thread inbox delivery failed', {
        error: errorText(error),
      });
    }
  }

  stop(): void {
    this.stopped = true;
    this.unregisterPostTool?.();
    this.unregisterPostTool = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const { timer } of this.retries.values())
      if (timer) clearTimeout(timer);
    this.retries.clear();
  }

  private ownsPostToolTurn(threadId: string, turnId: string): boolean {
    const inbox = this.personalInboxOf(threadId);
    return (
      inbox !== undefined &&
      this.ports.currentSessionId(inbox) === threadId &&
      activeTurnIdForEvents(
        this.ports.foldEvents(threadId).map(({ event }) => event),
      ) === turnId
    );
  }

  private observeSteerTurn(threadId: string): InboxSteerTarget | undefined {
    const events = this.ports.foldEvents(threadId);
    const lifecycle = events.map(({ event }) => event);
    const turnId = activeTurnIdForEvents(lifecycle);
    if (!turnId) return undefined;
    const anchor = turnIdentityAnchorForEvents(lifecycle);
    const invocationId =
      typeof anchor === 'object' ? anchor.invocationId : undefined;
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const { event, sequence } = events[index];
      if (
        event.method === 'turn.started' &&
        event.turnId === turnId &&
        event.invocationId === invocationId &&
        event.inputKind !== 'steer'
      )
        return isProviderTriggeredTurn(event)
          ? undefined
          : { threadId, turnId, openingSequence: sequence };
    }
  }

  currentSteerTarget(conversationId: string): string | undefined {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return undefined;
    const target = this.observeSteerTurn(this.ports.currentSessionId(inbox));
    return (
      target &&
      JSON.stringify([target.threadId, target.turnId, target.openingSequence])
    );
  }

  currentSteerHead(conversationId: string): string | null {
    const target = this.currentSteerTarget(conversationId);
    return target === undefined ? null : `turn:${target}`;
  }

  private ownsSteerTurn(
    conversationId: string,
    target: InboxSteerTarget,
  ): boolean {
    if (this.ports.currentSessionId(conversationId) !== target.threadId)
      return false;
    const live = this.observeSteerTurn(target.threadId);
    return (
      live?.turnId === target.turnId &&
      live.openingSequence === target.openingSequence
    );
  }

  private deliverPostTool(
    threadId: string,
    turnId: string,
    inject: (input: PostToolSteerInput) => void,
  ): void {
    const conversationId = this.personalInboxOf(threadId);
    if (conversationId === undefined) return;
    for (;;) {
      const head = inboxHead(this.ports.store.list(conversationId));
      if (this.stopped || head?.kind !== 'steer' || head.state !== 'queued')
        return;
      const waiting = decodePayload(head.payload);
      const target = waiting?.steerTarget;
      if (
        target &&
        (target.threadId !== threadId ||
          target.turnId !== turnId ||
          !this.ownsSteerTurn(conversationId, target))
      )
        return;
      const recordPostToolSteer = this.ports.recordPostToolSteer;
      const narrowForPostToolSteer = this.ports.narrowForPostToolSteer;
      if (
        this.ports.postToolMaySteer?.(
          threadId,
          turnId,
          waiting
            ? inboxEntryClientOrigin(waiting, (origin) =>
                this.ports.mayUseFullAccess
                  ? this.ports.mayUseFullAccess(origin)
                  : true,
              )
            : undefined,
        ) !== true ||
        !recordPostToolSteer ||
        !narrowForPostToolSteer
      )
        return;
      const claimed = this.ports.store.claimExpected(
        head,
        JSON.stringify({ threadId, turnId, boundary: 'post-tool' }),
        this.now(),
      );
      if (claimed.kind === 'stale') return;
      const payload = decodePayload(claimed.entry.payload);
      const refusal = payload
        ? this.refusalFor(conversationId, payload, claimed.entry.createdAt)
        : {
            reasonCode: 'unreadable_entry',
            reason: 'Station could not read this steer.',
          };
      if (refusal || !payload) {
        this.ports.store.settle(claimed.entry, 'refused', refusal!, this.now());
        continue;
      }
      let policy: PlacementOutcome | undefined;
      try {
        policy = this.ports.placementRefusal?.({
          conversationId,
          clientTurnId: head.key,
          payload,
          queuedAt: head.createdAt,
        });
      } catch {
        policy = {
          reasonCode: 'placement_policy_failed',
          reason: 'Station could not check this message. Nothing was sent.',
        };
      }
      try {
        if (policy) {
          this.ports.store.settle(claimed.entry, 'refused', policy, this.now());
          continue;
        }
        const receipt = this.ports.inspectSteer?.({
          threadId,
          turnId,
          clientInputId: head.key,
          input: payload.message,
        });
        if (receipt?.outcome === 'indeterminate') {
          this.ports.store.settle(
            claimed.entry,
            'unconfirmed',
            { reasonCode: 'may_have_been_sent' },
            this.now(),
          );
          return;
        }
        if (receipt?.outcome === 'steered') {
          this.ports.store.settle(
            claimed.entry,
            'placed',
            { sessionId: threadId, turnId: receipt.turnId },
            this.now(),
          );
          continue;
        }
        const onUnconfirmed = () => {
          if (!this.stopped)
            this.ports.store.settle(
              claimed.entry,
              'unconfirmed',
              { reasonCode: 'may_have_been_sent' },
              this.now(),
            );
        };
        const stillClaimed = () =>
          !this.stopped &&
          this.ports.store.read(conversationId, head.key)?.state === 'placing';
        const targetIsCurrent = () =>
          target
            ? this.ownsSteerTurn(conversationId, target)
            : this.ownsPostToolTurn(threadId, turnId);
        // RD-1: before the engine has the words.
        narrowForPostToolSteer(threadId, payload);
        inject({
          key: head.key,
          onUnconfirmed,
          text: payload.message,
          canDispatch: () => stillClaimed() && targetIsCurrent(),
          onNotDispatched: () => {
            if (stillClaimed())
              this.ports.store.settle(
                claimed.entry,
                'refused',
                STEER_TURN_ENDED,
                this.now(),
              );
          },
          onDispatched: async (persistMemory) => {
            if (!stillClaimed()) return;
            try {
              if (!targetIsCurrent()) {
                onUnconfirmed();
                return;
              }
              await persistMemory();
              if (!stillClaimed()) return;
              if (!targetIsCurrent()) {
                onUnconfirmed();
                return;
              }
              recordPostToolSteer({
                threadId,
                turnId,
                clientInputId: head.key,
                // RD-1: recorded with the standing it was queued with, so
                // that a restart reads the turn as narrowed too.
                payload:
                  payload.actor.standing === 'narrowed'
                    ? {
                        ...payload,
                        clientOrigin: inboxEntryClientOrigin(payload),
                      }
                    : payload,
              });
              this.ports.store.settle(
                claimed.entry,
                'placed',
                { sessionId: threadId, turnId },
                this.now(),
              );
            } catch (error) {
              this.ports.logger.warn(
                'post-tool steer dispatch recording failed',
                { error: errorText(error) },
              );
              onUnconfirmed();
            }
          },
        });
        return;
      } catch (error) {
        if (isSteerInputConflict(error)) {
          this.ports.store.settle(
            claimed.entry,
            'refused',
            STEER_CONFLICT_OUTCOME,
            this.now(),
          );
          continue;
        }
        this.ports.logger.warn('post-tool steer handoff is unknown', {
          conversationId,
          error: errorText(error),
        });
        this.ports.store.settle(
          claimed.entry,
          'unconfirmed',
          { reasonCode: 'may_have_been_sent' },
          this.now(),
        );
        return;
      }
    }
  }

  /** Every drive in flight has finished (tests and orderly shutdown). */
  async idle(): Promise<void> {
    while (this.drives.size > 0)
      await Promise.allSettled([...this.drives.values()].map((d) => d.run));
  }

  /** Startup: place what a restart left queued, and re-drive what was placing. */
  async reconcile(): Promise<void> {
    const conversations = new Set(
      this.ports.store.listOpen().map((entry) => entry.inboxId),
    );
    for (const conversationId of conversations)
      this.drive(conversationId, true);
    await this.idle();
  }

  /**
   * Whether a send to this conversation must wait in its inbox: its current
   * Session is running a turn, or earlier follow-ups are still waiting (a new
   * one never overtakes them here; `letPass` decides who goes first). Except
   * after a refused sign-in: those wait until the engine answers again, and
   * this send is the try.
   */
  mustQueue(conversationId: string): boolean {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return true;
    const current = this.ports.currentSessionId(inbox);
    if (this.isBusy(current)) return true;
    const waiting = this.ports.store
      .list(inbox)
      .filter((entry) => MAY_STILL_SEND.has(entry.state));
    if (waiting.length === 0) return false;
    return !(
      waiting.every(({ state }) => state === 'queued') &&
      this.awaitsSignIn(current)
    );
  }

  /**
   * The engine goes on with the same conversation in a new Session after it
   * refused its sign-in, so a message written for the refused one is for the
   * new one, as long as Agent, engine and folder are still the ones it was
   * accepted for. Any other change of Session still stops it, and an
   * automation's step stays with the Session of its run.
   */
  private pastRefusedSignIn(
    payload: ThreadInboxPayload | undefined,
    current: string,
  ): ThreadInboxPayload | undefined {
    const written = payload?.expectedInboxSessionId;
    return payload &&
      written &&
      written !== current &&
      !payload.serverAutomationIntentId &&
      this.awaitsSignIn(written) &&
      this.ports.sameSessionBinding?.(written, current)
      ? { ...payload, expectedInboxSessionId: current }
      : payload;
  }

  /**
   * The engine refused this Session's latest turn for its sign-in. What waits
   * behind it would only be refused as well, one after the other, and the
   * refused message would come back after them.
   */
  private awaitsSignIn(threadId: string): boolean {
    const events = this.ports.foldEvents(threadId);
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const { event } = events[index]!;
      if (event.method === 'turn.started') return false;
      if (event.method === 'runtime.error')
        return event.code === ENGINE_SIGN_IN_REQUIRED_CODE;
    }
    return false;
  }

  /**
   * Whether follow-ups are waiting in this conversation's inbox (queued,
   * being placed, or placed without confirmation), whether or not its
   * Session is busy. Takes a conversation or Session id. The "finished"
   * alert holds on it: the waiting follow-up becomes the next turn.
   */
  hasWaitingFollowUp(conversationId: string): boolean {
    const inbox = this.personalInboxOf(conversationId);
    return inbox !== undefined && this.ports.store.hasWaitingFollowUp(inbox);
  }

  /** The same sender authority applied when a continuation is submitted. */
  mayContinue(conversationId: string, userId: string): boolean {
    const inbox = this.personalInboxOf(conversationId);
    return inbox !== undefined && this.ports.mayContinue(inbox, userId);
  }

  /** Whether this person may switch off what is sent to the conversation. */
  mayEnd(conversationId: string, userId: string): boolean {
    const inbox = this.personalInboxOf(conversationId);
    return (
      inbox !== undefined &&
      (this.ports.mayEnd
        ? this.ports.mayEnd(inbox, userId)
        : this.ports.mayContinue(inbox, userId))
    );
  }

  currentHead(conversationId: string): string {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return '';
    const threadId = this.ports.currentSessionId(inbox);
    return JSON.stringify([threadId, this.ports.headSequence(threadId)]);
  }

  private inspectDelivery(
    conversationId: string,
    clientTurnId: string,
    payload: ThreadInboxPayload,
  ) {
    try {
      const inspection = this.ports.inspectDelivery(
        conversationId,
        clientTurnId,
        payload.inputDigest,
        payload.actor.userId,
      );
      if (inspection === null || inspection === undefined)
        throw new Error('The requested conversation is unavailable.');
      return inspection;
    } catch (error) {
      // The owner may not be able to read the part that is somebody else's.
      if (
        this.ports.ownerWritesInSomebodyElses?.(
          conversationId,
          payload.actor.userId,
        )
      )
        throw new SomebodyElsesPartError();
      throw error;
    }
  }

  /**
   * Accept a follow-up, durable before this returns, and try to place it. A
   * sender placement would refuse is never accepted.
   */
  submit(
    input: ThreadInboxInput & { expectedHead: string },
  ): ThreadInboxHeadSubmission;
  submit(input: ThreadInboxInput): ThreadInboxSubmission;
  submit(
    input: ThreadInboxInput & { expectedHead?: string },
  ): ThreadInboxHeadSubmission {
    return this.submitEntry(input, 'follow-up');
  }

  submitSteer(
    input: ThreadInboxInput & { expectedHead: string },
  ): ThreadInboxHeadSubmission {
    return this.submitEntry(input, 'steer');
  }

  editQueued(
    conversationId: string,
    key: string,
    previous: string,
    message: string,
    userId: string,
    /** RD-1: the editor as the server stamped them. */
    editor: ClientOrigin | undefined,
    /** Whether a person typed the change (`personTypedRequest`). */
    typed = false,
  ): boolean {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return false;
    const entry = this.ports.store.read(inbox, key);
    const payload = entry && decodePayload(entry.payload);
    if (
      !entry ||
      !payload ||
      !sameOwner(payload.actor.userId, userId) ||
      payload.message !== previous ||
      payload.serverAutomationIntentId ||
      payload.automaticBackground ||
      this.refusalFor(inbox, payload, this.now(), 'everybody') ||
      this.heldToItsOwn(conversationId, [key], editor)
    )
      return false;
    return (
      this.ports.store.edit(
        entry,
        {
          ...withEditor(payload, editor),
          message,
          authoredBy: typed ? payload.authoredBy : undefined,
        },
        this.now(),
      ).kind === 'applied'
    );
  }

  /**
   * Whether `by` is a device the owner is still asked about and one of these
   * messages isn't its own. What others have waiting it may not change, move,
   * remove or steer; its own it may, and they wait for the answer.
   */
  heldToItsOwn(
    conversationId: string,
    keys: readonly string[],
    by: ClientOrigin | undefined,
  ): boolean {
    if (by?.actor.kind !== 'device') return false;
    const { deviceId } = by.actor;
    if (this.ports.deviceMaySend?.(deviceId, this.now(), false) !== null)
      return false;
    const inbox = this.personalInboxOf(conversationId);
    return keys.some((key) => {
      const entry = inbox ? this.ports.store.read(inbox, key) : undefined;
      const sender = entry && decodePayload(entry.payload)?.clientOrigin?.actor;
      return !(sender?.kind === 'device' && sender.deviceId === deviceId);
    });
  }

  moveQueued(
    conversationId: string,
    key: string,
    neighbor: string,
    direction: 'up' | 'down',
    userId: string,
  ): boolean {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return false;
    if (!this.ports.mayContinue(inbox, userId)) return false;
    for (const id of [key, neighbor]) {
      const record = this.ports.store.read(inbox, id);
      if (
        !record ||
        !sameOwner(decodePayload(record.payload)?.actor.userId, userId)
      )
        return false;
    }
    return (
      this.ports.store.move(inbox, key, neighbor, direction).kind === 'applied'
    );
  }

  async promoteQueued(
    input: ThreadInboxInput & { expectedTurn: string },
    source: string,
  ): Promise<ThreadInboxHeadSubmission | { outcome: 'steering-unavailable' }> {
    const inbox = this.personalInboxOf(input.conversationId);
    if (inbox === undefined) return { outcome: 'conflict' };
    const record = this.ports.store.read(inbox, source);
    const payload = record && decodePayload(record.payload);
    if (
      record?.kind !== 'follow-up' ||
      record.state !== 'queued' ||
      record.placement !== null ||
      !payload ||
      !sameOwner(payload.actor.userId, input.payload.actor.userId) ||
      payload.message !== input.payload.message ||
      payload.attachments?.length ||
      payload.automaticBackground ||
      payload.serverAutomationIntentId
    )
      return { outcome: 'conflict' };
    // Only whoever presses is there now. Anybody else on record who still waits
    // for the owner's answer keeps the message where it is.
    const steer = passedOn(payload, input.payload);
    if (this.refusalFor(inbox, steer, this.now(), 'last-writer'))
      return { outcome: 'not-permitted' };
    if (this.currentSteerTarget(inbox) !== input.expectedTurn)
      return { outcome: 'stale-head', currentHead: this.currentHead(inbox) };
    const fidelity = await this.ports.steerFidelity?.(
      this.ports.currentSessionId(inbox),
    );
    if (!fidelity || fidelity === 'none' || fidelity === 'pending')
      return { outcome: 'steering-unavailable' };
    const expectedHead = this.currentHead(inbox);
    if (this.currentSteerTarget(inbox) !== input.expectedTurn)
      return { outcome: 'stale-head', currentHead: expectedHead };
    return this.submitEntry(
      { ...input, payload: steer, expectedHead },
      'steer',
      source,
    );
  }

  submitDisplay(
    input: ThreadInboxInput & { expectedHead?: string },
  ): ThreadInboxHeadSubmission {
    return this.submitEntry(input, 'display');
  }

  private assertSteerKeyUnclaimed(
    input: Parameters<NonNullable<ThreadInboxDeliveryPorts['inspectSteer']>>[0],
  ): void {
    if (this.ports.inspectSteer?.(input))
      throw new ClientTurnInputConflictError();
  }

  private submitEntry(
    input: ThreadInboxInput & { expectedHead?: string },
    kind: 'follow-up' | 'steer' | 'display',
    promoteKey?: string,
  ): ThreadInboxHeadSubmission {
    // Only Station's own continuation may use its reserved key prefix: an
    // ordinary sender could otherwise pre-claim that key and turn Station's
    // continuation into a conflict.
    if (
      input.clientTurnId.startsWith(MEMORY_CONTINUATION_CLIENT_TURN_PREFIX) &&
      input.payload.clientOrigin?.actor.kind !== 'internal'
    )
      return { outcome: 'not-permitted' };
    if (input.payload.serverAutomationIntentId && !this.ports.automation)
      return { outcome: 'not-permitted' };
    const inbox = this.personalInboxOf(input.conversationId);
    // A personal "not-permitted" response can fall back to a live send.
    if (inbox === undefined || 'sharedTask' in input.payload)
      return { outcome: 'conflict' };
    const now = this.now();
    const refusal = this.refusalFor(inbox, input.payload, now, 'last-writer');
    // What Station writes itself is taken and waits; nobody could send it again.
    if (
      refusal &&
      !(refusal === WAITING_FOR_DEVICE && this.ownEntryWaits(input.payload))
    )
      return { outcome: 'not-permitted' };
    this.inspectDelivery(inbox, input.clientTurnId, input.payload);
    const prior = this.ports.store.read(inbox, input.clientTurnId);
    if (prior && inboxInputIsRetired(prior)) return { outcome: 'conflict' };
    const priorPayload = prior ? decodePayload(prior.payload) : undefined;
    let steerTarget = priorPayload?.steerTarget;
    if (
      kind === 'steer' &&
      (!prior ||
        prior.state === 'refused' ||
        (prior.state === 'cancelled' && prior.placement === null))
    ) {
      if (prior && !priorPayload) return { outcome: 'conflict' };
      const threadId = this.ports.currentSessionId(inbox);
      const observed = this.observeSteerTurn(threadId);
      if (!prior) {
        if (!observed)
          return {
            outcome: 'stale-head',
            currentHead: this.currentHead(inbox),
          };
        steerTarget = observed;
      }
      this.assertSteerKeyUnclaimed({
        threadId: steerTarget?.threadId ?? threadId,
        clientInputId: input.clientTurnId,
        input: input.payload.message,
        turnId: steerTarget?.turnId ?? observed?.turnId,
      });
    }

    if (
      priorPayload?.expectedInboxSessionId !== undefined &&
      priorPayload.expectedInboxSessionId !==
        input.payload.expectedInboxSessionId
    )
      return { outcome: 'conflict' };

    const priorDigest = priorPayload?.inputDigest;
    if (
      priorDigest !== undefined &&
      input.payload.inputDigest !== undefined &&
      priorDigest !== input.payload.inputDigest
    )
      throw new ClientTurnInputConflictError();
    const result = this.ports.store.submit({
      ...input,
      ...(steerTarget ? { payload: { ...input.payload, steerTarget } } : {}),
      conversationId: inbox,
      kind,
      now,
      promoteKey,
      readHead: () =>
        (kind === 'steer' && input.expectedHead?.startsWith('turn:')
          ? this.currentSteerHead(inbox)
          : null) ?? this.currentHead(inbox),
    });
    if (result.kind === 'stale-head')
      return { outcome: 'stale-head', currentHead: result.currentHead };
    if (result.kind === 'conflict') return { outcome: 'conflict' };
    if (result.kind === 'capacity')
      return { outcome: 'capacity', limit: result.limit };
    // A newly accepted message gets the full re-check budget again, even if
    // an earlier one spent it.
    if (result.kind === 'accepted') this.resetRetryBudget(inbox);
    // The turn may have ended before this committed: look once now.
    this.drive(inbox, false);
    return {
      outcome: 'queued',
      entry:
        this.project(inbox, result.entry.key) ??
        projectThreadInboxEntry(result.entry),
    };
  }

  /**
   * Every retained entry of the conversation, in the order they are sent.
   * The key of someone else's entry that may still be sent (`queued`,
   * `sending`, or `unconfirmed`, which a later drive may queue again) is
   * left out for `viewerUserId`.
   */
  list(
    conversationId: string,
    viewerUserId?: string,
  ): ConversationInboxEntry[] {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return [];
    const entries = this.ports.store.list(inbox);
    const positions = waitingPositions(entries);
    return entries.map((entry) => {
      const payload = decodePayload(entry.payload);
      const senderId = payload?.actor.userId;
      const projected = {
        ...projectThreadInboxEntry(entry, positions.get(entry.key)),
        ...(entry.state === 'queued' &&
        payload &&
        this.deviceWaiting(payload, entry.createdAt)
          ? this.ports.ownLoginWanted?.()
            ? WAITING_FOR_OWN_LOGIN
            : WAITING_FOR_DEVICE
          : {}),
        ...(viewerUserId === undefined
          ? {}
          : { ownedByCaller: senderId === viewerUserId }),
      };
      if (
        viewerUserId === undefined ||
        !MAY_STILL_SEND.has(entry.state) ||
        senderId === viewerUserId
      )
        return projected;
      const { clientTurnId: _hidden, ...withoutKey } = projected;
      return withoutKey;
    });
  }

  /**
   * Whether the inbox holds `clientTurnId` for someone other than `userId`
   * in a state it may still send (`queued`, `sending`, `unconfirmed`). A
   * live send under that key would take the turn claim the entry waits for,
   * so `/chat` refuses it.
   */
  heldByOther(
    conversationId: string,
    clientTurnId: string,
    userId: string,
  ): boolean {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return true;
    const record = this.ports.store.read(inbox, clientTurnId);
    return (
      record !== undefined &&
      (MAY_STILL_SEND.has(record.state) || inboxInputIsRetired(record)) &&
      !sameOwner(decodePayload(record.payload)?.actor.userId, userId)
    );
  }

  /**
   * Whether this process is starting `clientTurnId` now, before or after its
   * deadline. The ledger may not hold the key yet, so a live send under it
   * would be a second send; `/chat` and `/chat/:id/continue` refuse it.
   */
  inFlight(conversationId: string, clientTurnId: string): boolean {
    const inbox = this.personalInboxOf(conversationId);
    return (
      inbox !== undefined &&
      this.startsInProgress.get(inbox)?.has(clientTurnId) === true
    );
  }

  /** Whether retrying a retained key would target a replacement Session. */
  keyBindingChanged(
    conversationId: string,
    clientTurnId: string,
    userId: string,
  ): boolean {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return false;
    const record = this.ports.store.read(inbox, clientTurnId);
    if (!record || record.state === 'placed') return false;
    const current = this.ports.currentSessionId(inbox);
    const payload = this.pastRefusedSignIn(
      decodePayload(record.payload),
      current,
    );
    return (
      payload !== undefined &&
      sameOwner(payload.actor.userId, userId) &&
      payload.expectedInboxSessionId !== undefined &&
      payload.expectedInboxSessionId !== current
    );
  }

  /** One entry as `list` shows it. */
  entry(
    conversationId: string,
    clientTurnId: string,
  ): ConversationInboxEntry | undefined {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return undefined;
    const record = this.ports.store.read(inbox, clientTurnId);
    if (!record) return undefined;
    return this.project(inbox, clientTurnId) ?? projectThreadInboxEntry(record);
  }

  /** A retained proof of non-delivery; an absent or dismissed uncertain key proves nothing. */
  nonDeliveryReason(
    conversationId: string,
    clientTurnId: string,
  ): 'refused' | 'cancelled' | undefined {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return undefined;
    return threadInboxRecordNonDelivery(
      this.ports.store.read(inbox, clientTurnId),
    );
  }

  /**
   * What the delivery lookup says of a key the inbox holds, or undefined when
   * the inbox has nothing to add (the turn ledger answers for a sent one).
   */
  deliveryOutcome(
    conversationId: string,
    clientTurnId: string,
    userId: string,
  ):
    | Extract<TurnDeliveryOutcome, 'queued' | 'received' | 'indeterminate'>
    | undefined {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return undefined;
    const record = this.ports.store.read(inbox, clientTurnId);
    if (
      !record ||
      !sameOwner(decodePayload(record.payload)?.actor.userId, userId)
    )
      return undefined;
    switch (record.state) {
      case 'queued':
        return 'queued';
      case 'placing':
        return 'received';
      case 'unconfirmed':
        return 'indeterminate';
      default:
        return undefined;
    }
  }

  /**
   * Withdraw several of one sender's waiting entries at once: every one is
   * cancelled before the conversation is driven again, so none of them can be
   * placed in between (cancelling one at a time drives after each). Entries
   * that are not the caller's, or no longer waiting, are left as they are.
   * Returns the keys it cancelled.
   */
  cancelQueued(
    conversationId: string,
    clientTurnIds: readonly string[],
    callerUserId: string,
  ): string[] {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return [];
    const cancelled: string[] = [];
    for (const key of clientTurnIds) {
      const record = this.ports.store.read(inbox, key);
      if (
        record?.state !== 'queued' ||
        !sameOwner(decodePayload(record.payload)?.actor.userId, callerUserId)
      )
        continue;
      if (this.ports.store.cancel(inbox, key, this.now()).kind === 'cancelled')
        cancelled.push(key);
    }
    if (cancelled.length) this.drive(inbox, false);
    return cancelled;
  }

  /**
   * Withdraw a waiting entry (its sender only), or dismiss one that is
   * `unconfirmed` or `refused` (anyone who may send to the conversation:
   * otherwise one person's possibly-sent message would hold everyone's).
   */
  cancel(
    conversationId: string,
    clientTurnId: string,
    callerUserId: string,
  ): ThreadInboxCancel {
    const inbox = this.personalInboxOf(conversationId);
    if (inbox === undefined) return { kind: 'missing' };
    const record = this.ports.store.read(inbox, clientTurnId);
    if (!record) return { kind: 'missing' };
    const sender = decodePayload(record.payload)?.actor.userId;
    const dismissal =
      record.state === 'unconfirmed' || record.state === 'refused';
    const allowed = dismissal
      ? sender === callerUserId || this.ports.mayContinue(inbox, callerUserId)
      : sender === callerUserId;
    if (!allowed) return { kind: 'forbidden' };
    const result = this.ports.store.cancel(inbox, clientTurnId, this.now());
    // A dismissed head unblocks what waited behind it.
    if (result.kind === 'cancelled') this.drive(inbox, false);
    return result;
  }

  /**
   * Why placement would refuse this sender now: the live send rule, and a
   * device that is still paired and still holds the scope to send.
   */
  private refusalFor(
    conversationId: string,
    payload: ThreadInboxPayload,
    since: number,
    inPerson: InPerson = this.writtenIntoTurn(payload, since),
  ): PlacementOutcome | undefined {
    if (
      this.ports.ownerWritesInSomebodyElses?.(
        conversationId,
        payload.actor.userId,
      )
    )
      return {
        reasonCode: SOMEBODY_ELSES_PART_CODE,
        reason: SOMEBODY_ELSES_PART_COPY,
      };
    if (!this.ports.mayContinue(conversationId, payload.actor.userId))
      return {
        reasonCode: 'not_permitted',
        reason:
          'The person who queued this may no longer send to this conversation.',
      };
    if (this.ownEntryWaits(payload)) return WAITING_FOR_DEVICE;
    const may = this.writersMaySend(payload, since, inPerson);
    if (may === null) return WAITING_FOR_DEVICE;
    if (may !== true)
      return {
        reasonCode: 'device_not_permitted',
        reason:
          'A device or token that queued or changed this was removed, or may no longer send.',
      };
    return undefined;
  }

  /**
   * Whether every device and token whose words a message holds may still send
   * it. One that may not decides, then one the owner is still asked about.
   * Whoever wrote at the computer may. Who is there now (`inPerson`) is asked
   * only what a live message is asked.
   */
  private writersMaySend(
    payload: ThreadInboxPayload,
    since: number,
    inPerson: InPerson,
  ): boolean | null {
    const { ports } = this;
    const writers = writersOf(payload);
    const last = writers.at(-1)?.actor;
    const answers = writers.map(({ actor }) => {
      if (actor.kind !== 'device') return true;
      const isHere =
        inPerson === 'everybody' ||
        (inPerson === 'last-writer' &&
          last?.kind === 'device' &&
          last.deviceId === actor.deviceId);
      return ports.deviceMaySend
        ? ports.deviceMaySend(actor.deviceId, since, isHere)
        : false;
    });
    if (answers.includes(false)) return false;
    return answers.includes(null) ? null : true;
  }

  private deviceWaiting(payload: ThreadInboxPayload, since: number) {
    return (
      this.ownEntryWaits(payload) ||
      this.writersMaySend(
        payload,
        since,
        this.writtenIntoTurn(payload, since),
      ) === null
    );
  }

  /**
   * What a device or token queued and only waits for the owner's answer about
   * it holds up nobody else: the first message that waits for none goes in
   * front. Whoever is asked about stays in their own order. Station's own
   * entries and automations neither step aside nor pass, and nothing passes a
   * message that may have been sent.
   */
  private letPass(conversationId: string): boolean {
    const { store } = this.ports;
    const waiting = store
      .list(conversationId)
      .filter(
        ({ kind, state }) => kind === 'follow-up' && MAY_STILL_SEND.has(state),
      );
    for (const [index, entry] of waiting.entries()) {
      const message =
        entry.state === 'queued' ? decodePayload(entry.payload) : undefined;
      if (
        !message ||
        message.serverAutomationIntentId ||
        whoStartsNow(message) === 'station'
      )
        return false;
      if (this.deviceWaiting(message, entry.createdAt)) continue;
      // In front already: a steer is what waits.
      if (index === 0) return false;
      return waiting
        .slice(0, index)
        .reverse()
        .every(
          ({ key }) =>
            store.move(conversationId, entry.key, key, 'up').kind === 'applied',
        );
    }
    return false;
  }

  /** Into a turn that runs, since this start: it ends with that turn. */
  private writtenIntoTurn(
    payload: ThreadInboxPayload,
    since: number,
  ): InPerson {
    return payload.steerTarget !== undefined && since >= this.startedAt
      ? 'last-writer'
      : 'nobody';
  }

  private ownEntryWaits(payload: ThreadInboxPayload): boolean {
    return (
      payload.clientOrigin?.actor.kind !== 'device' &&
      this.ports.accessWaits?.(payload.actor.userId) === true
    );
  }

  private project(
    inbox: string,
    clientTurnId: string,
  ): ConversationInboxEntry | undefined {
    const entries = this.ports.store.list(inbox);
    const record = entries.find((entry) => entry.key === clientTurnId);
    return record
      ? projectThreadInboxEntry(
          record,
          waitingPositions(entries).get(record.key),
        )
      : undefined;
  }

  private isBusy(threadId: string): boolean {
    if (this.ports.coordinatorBusy(threadId)) return true;
    const durable = this.ports.hasPossibleEffect?.(threadId);
    if (durable?.kind !== 'available' || durable.active) return true;
    const events = this.ports.foldEvents(threadId);
    const idle = evaluateSessionWait(
      {
        foldEvents: () => events,
        headSequence: (thread) => this.ports.headSequence(thread),
        coordinatorBusy: (thread) => this.ports.coordinatorBusy(thread),
        readInvocationTerminal: this.ports.readInvocationTerminal,
        readInputlessTurnDisposition: this.ports.readInputlessTurnDisposition,
      },
      threadId,
      'idle',
      0,
    );
    if (idle.satisfied) return false;
    const anchor = turnIdentityAnchorForEvents(
      events.map(({ event }) => event),
    );
    // Guarded recovery may dispose a captured effect without an ordinary ACK.
    // A later provider/legacy start remains busy under the shared anchor policy.
    return typeof anchor !== 'object' || anchor.turnId !== idle.view.openTurnId;
  }

  /**
   * Run the conversation's placement loop, one at a time. An event that lands
   * while it runs makes it look again when it finishes. `redrive` (startup,
   * or a re-check after a drive failed) lets it re-drive a `placing` head.
   */
  private drive(conversationId: string, redrive: boolean): void {
    if (this.stopped) return;
    const running = this.drives.get(conversationId);
    if (running) {
      running.again = true;
      return;
    }
    const state = { run: Promise.resolve(), again: false };
    this.drives.set(conversationId, state);
    state.run = (async () => {
      let first = true;
      while (first || state.again) {
        state.again = false;
        try {
          await this.place(conversationId, first && redrive);
        } catch (error) {
          if (reservedInbox(conversationId)) {
            this.clearRetry(conversationId);
            this.ports.logger.warn('shared task inbox delivery held');
            return;
          }
          // A store write failed mid-placement (the entry may be left
          // `placing`): look again later, re-driving it under its key.
          this.ports.logger.warn('thread inbox delivery failed', {
            conversationId,
            error: errorText(error),
          });
          this.scheduleRetry(conversationId, true);
        }
        first = false;
        if (this.stopped) break;
      }
    })().finally(() => this.drives.delete(conversationId));
  }

  /** The start, bounded: past the deadline it may still reach the engine. */
  private async startWithin(
    conversationId: string,
    clientTurnId: string,
    begin: () => Promise<SessionStartResult>,
  ): Promise<SessionStartResult | typeof DEADLINE> {
    // In progress from before it begins until it answers: a cold start
    // claims the key only once its Session exists, so until then only this
    // set knows a send of it is under way.
    const keys = this.startsInProgress.get(conversationId) ?? new Set<string>();
    keys.add(clientTurnId);
    this.startsInProgress.set(conversationId, keys);
    let abandoned = false;
    const answered = () => {
      keys.delete(clientTurnId);
      if (keys.size === 0 && this.startsInProgress.get(conversationId) === keys)
        this.startsInProgress.delete(conversationId);
      // Abandoned at its deadline: now that it answered, read the ledger.
      if (abandoned) this.drive(conversationId, false);
    };
    let work: Promise<SessionStartResult>;
    try {
      work = begin();
    } catch (error) {
      answered();
      throw error;
    }
    const tracked = work.finally(answered);
    // An abandoned start may still settle; its answer is the ledger's now.
    tracked.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<typeof DEADLINE>((resolve) => {
      timer = setTimeout(() => {
        abandoned = true;
        resolve(DEADLINE);
      }, this.ports.placementDeadlineMs ?? PLACEMENT_DEADLINE_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([tracked, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * An entry abandoned at its start deadline, judged again from the ledger:
   * `started` anywhere settles it `placed`; no Session holding the key (the
   * abandoned start never claimed it, or was refused cleanly) queues it
   * again, but only once a start this process abandoned has answered.
   * Anything else leaves it `unconfirmed`. Returns whether it moved.
   */
  private resolveAbandoned(
    conversationId: string,
    head: InboxEntryRecord,
  ): boolean {
    if (head.kind === 'steer' && head.placement?.startsWith('{')) {
      const placement = decodeSteerPlacement(head.placement);
      if (!placement) return false;
      const payload = decodePayload(head.payload);
      if (!payload) throw new Error('Station could not read this steer.');
      let receipt: ReturnType<
        NonNullable<ThreadInboxDeliveryPorts['inspectSteer']>
      >;
      try {
        receipt = this.ports.inspectSteer?.({
          ...placement,
          clientInputId: head.key,
          input: payload.message,
        });
      } catch (error) {
        // A conflicting receipt cannot disprove this already-unknown handoff.
        if (isSteerInputConflict(error)) return false;
        throw error;
      }
      if (receipt?.outcome !== 'steered') return false;
      this.ports.store.resolveUnconfirmed(
        head,
        'placed',
        {
          sessionId: placement.threadId,
          turnId: receipt.turnId,
        },
        this.now(),
      );
      return true;
    }
    if (decodeOutcome(head.outcome).reasonCode !== 'start_deadline')
      return false;
    const payload = decodePayload(head.payload);
    if (!payload)
      throw new Error('Station could not read this queued message.');
    const held = this.inspectDelivery(conversationId, head.key, payload);
    if (held?.outcome === 'started') {
      this.ports.store.resolveUnconfirmed(
        head,
        'placed',
        { turnId: held.turnId, sessionId: held.sessionId },
        this.now(),
      );
      return true;
    }
    // `not-received` proves nothing while the abandoned start still runs in
    // this process (a cold start claims the key only once its Session
    // exists): queuing it again would start it a second time alongside it.
    if (
      held?.outcome === 'not-received' &&
      !this.startsInProgress.get(conversationId)?.has(head.key)
    ) {
      this.ports.store.resolveUnconfirmed(head, 'queued', {}, this.now());
      return true;
    }
    return false;
  }

  private async placeNativeSteer(
    conversationId: string,
    entry: InboxEntryRecord,
    threadId: string,
    turnId: string,
    recovering = false,
  ): Promise<void> {
    const store = this.ports.store;
    const payload = decodePayload(entry.payload);
    if (!payload || !this.ports.inspectSteer || !this.ports.steer) {
      store.settle(
        entry,
        'unconfirmed',
        { reasonCode: 'may_have_been_sent' },
        this.now(),
      );
      return;
    }
    const receiptInput = {
      threadId,
      turnId,
      clientInputId: entry.key,
      input: payload.message,
    };
    let receipt: ReturnType<
      NonNullable<ThreadInboxDeliveryPorts['inspectSteer']>
    >;
    try {
      receipt = this.ports.inspectSteer(receiptInput);
    } catch (error) {
      if (!isSteerInputConflict(error)) throw error;
      store.settle(
        entry,
        recovering ? 'unconfirmed' : 'refused',
        recovering
          ? { reasonCode: 'may_have_been_sent' }
          : STEER_CONFLICT_OUTCOME,
        this.now(),
      );
      return;
    }
    if (receipt?.outcome === 'steered') {
      store.settle(
        entry,
        'placed',
        { sessionId: threadId, turnId: receipt.turnId },
        this.now(),
      );
      return;
    }
    if (receipt?.outcome === 'indeterminate' || recovering) {
      store.settle(
        entry,
        'unconfirmed',
        { reasonCode: 'may_have_been_sent' },
        this.now(),
      );
      return;
    }
    const target = payload.steerTarget;
    const targetIsCurrent = target
      ? () => this.ownsSteerTurn(conversationId, target)
      : undefined;
    if (targetIsCurrent?.() === false) {
      store.settle(entry, 'refused', STEER_TURN_ENDED, this.now());
      return;
    }
    let refusal = this.refusalFor(conversationId, payload, entry.createdAt);
    if (!refusal && this.ports.placementRefusal) {
      try {
        refusal = this.ports.placementRefusal({
          conversationId,
          clientTurnId: entry.key,
          payload,
          queuedAt: entry.createdAt,
        });
      } catch {
        refusal = {
          reasonCode: 'placement_policy_failed',
          reason: 'Station could not check this message. Nothing was sent.',
        };
      }
    }
    if (refusal) {
      store.settle(entry, 'refused', refusal, this.now());
      return;
    }
    let outcome: string | undefined;
    try {
      const result = await this.startWithin(
        conversationId,
        entry.key,
        async () => {
          const sent = await this.ports.steer!({
            threadId,
            turnId,
            clientInputId: entry.key,
            payload,
            targetIsCurrent,
          });
          outcome = sent.outcome;
          return sent.outcome === 'steered' && sent.turnId
            ? {
                outcome: 'started',
                conversationId,
                sessionId: threadId,
                turnId: sent.turnId,
              }
            : { outcome: 'indeterminate' };
        },
      );
      if (this.stopped) return;
      if (result !== DEADLINE && result.outcome === 'started') {
        store.settle(
          entry,
          'placed',
          { sessionId: threadId, turnId: result.turnId },
          this.now(),
        );
      } else if (
        outcome === 'no-active-turn' ||
        outcome === 'unsupported-engine' ||
        outcome === 'concurrent-steer' ||
        outcome === 'confinement-changed'
      ) {
        store.release(entry, false, this.now());
        this.scheduleRetry(conversationId);
      } else {
        store.settle(
          entry,
          'unconfirmed',
          { reasonCode: 'may_have_been_sent' },
          this.now(),
        );
      }
    } catch (error) {
      if (this.stopped) return;
      if (isSteerInputConflict(error)) {
        store.settle(entry, 'refused', STEER_CONFLICT_OUTCOME, this.now());
        return;
      }
      store.settle(
        entry,
        'unconfirmed',
        { reasonCode: 'may_have_been_sent' },
        this.now(),
      );
    }
  }

  private async placeShared(inboxId: string): Promise<void> {
    const owner = this.ports.sharedTask;
    if (!owner || !sharedTaskInbox(inboxId)) return;
    let previous: InboxEntryRecord | undefined;
    while (!this.stopped) {
      const head = inboxHead(this.ports.store.list(inboxId));
      if (!head || isDeepStrictEqual(head, previous)) {
        this.clearRetry(inboxId);
        return;
      }
      const result = await owner.drive(head);
      if (result === 'waiting') {
        this.scheduleRetry(inboxId);
        return;
      }
      this.clearRetry(inboxId);
      if (result !== 'advanced') return;
      previous = head;
    }
  }

  private async place(conversationId: string, redrive: boolean): Promise<void> {
    if (reservedInbox(conversationId)) return this.placeShared(conversationId);
    const store = this.ports.store;
    // #4003 verifier V3: an entry the inbox accepted and then did not
    // deliver (refused, or unconfirmed) is recorded on the entry, which the
    // conversation inbox read lists, and logged here, so a refused wake or
    // held follow-up is observable without reading the store.
    const settle: typeof store.settle = (entry, to, outcome, now) => {
      const settled =
        entry.state === 'queued' && to === 'refused'
          ? store.refuseQueued(entry, outcome, now)
          : store.settle(entry, to, outcome, now);
      // Only a settle that applied: a stale one (another drive settled the
      // entry first) wrote nothing and is not this outcome (round 2, P3-8).
      if (to !== 'placed' && settled.kind === 'applied')
        this.ports.logger.warn('thread inbox entry not delivered', {
          conversationId,
          clientTurnId: entry.key,
          state: to,
          ...(outcome.reasonCode ? { reasonCode: outcome.reasonCode } : {}),
        });
      return settled;
    };
    // Each entry is attempted at most once per drive. The inbox settles or
    // releases every attempt, so a head met twice means its state did not
    // move: look again later rather than start it again in a loop.
    const attemptedKeys = new Set<string>();
    for (;;) {
      if (this.stopped) return;
      const head = inboxHead(store.list(conversationId));
      if (!head) return;
      if (head.state === 'unconfirmed') {
        if (this.resolveAbandoned(conversationId, head)) continue;
        if (head.kind === 'steer') this.scheduleRetry(conversationId);
        return;
      }
      if (attemptedKeys.has(head.key)) {
        this.ports.logger.warn('thread inbox entry did not settle', {
          conversationId,
          clientTurnId: head.key,
          state: head.state,
        });
        this.scheduleRetry(conversationId);
        return;
      }
      attemptedKeys.add(head.key);
      const current = this.ports.currentSessionId(conversationId);
      // The next turn of this chat, whoever starts it, drives this again.
      if (head.state === 'queued') {
        if (this.awaitsSignIn(current)) return;
        const waiting = decodePayload(head.payload);
        // A steer whose turn is over is refused below, whoever wrote it.
        const over =
          waiting?.steerTarget !== undefined &&
          !this.ownsSteerTurn(conversationId, waiting.steerTarget);
        if (waiting && !over && this.deviceWaiting(waiting, head.createdAt)) {
          if (!this.isBusy(current) && this.letPass(conversationId)) {
            attemptedKeys.delete(head.key);
            continue;
          }
          this.scheduleRetry(conversationId, false, true);
          return;
        }
        // Waiting for the owner can exhaust the ordinary retries. Restore
        // them once so alternating answers cannot keep renewing the timer.
        const retry = this.retries.get(conversationId);
        if (retry?.deviceWait === 'waiting') {
          retry.deviceWait = 'resumed';
          retry.fired = 0;
        }
      }
      if (head.kind === 'steer') {
        if (head.state === 'placing' && head.placement?.startsWith('{')) {
          const pinned = decodeSteerPlacement(head.placement);
          if (pinned?.boundary === 'post-tool') {
            const payload = decodePayload(head.payload);
            if (
              !payload ||
              !(payload.steerTarget
                ? this.ownsSteerTurn(conversationId, payload.steerTarget)
                : this.ownsPostToolTurn(pinned.threadId, pinned.turnId))
            ) {
              store.settle(
                head,
                'unconfirmed',
                { reasonCode: 'may_have_been_sent' },
                this.now(),
              );
              continue;
            }
          }
          if (!redrive) return;
          if (!pinned) {
            store.settle(
              head,
              'unconfirmed',
              { reasonCode: 'may_have_been_sent' },
              this.now(),
            );
            continue;
          }
          redrive = false;
          await this.placeNativeSteer(
            conversationId,
            head,
            pinned.threadId,
            pinned.turnId,
            true,
          );
          continue;
        }
        const target =
          head.state === 'queued'
            ? decodePayload(head.payload)?.steerTarget
            : undefined;
        if (head.state === 'queued' && (target || this.isBusy(current))) {
          const stillCurrent = () =>
            !target || this.ownsSteerTurn(conversationId, target);
          const matchedBefore = stillCurrent();
          const fidelity = matchedBefore
            ? await this.ports.steerFidelity?.(current)
            : undefined;
          if (this.stopped) return;
          const ended = !matchedBefore || !stillCurrent();
          if (ended || fidelity === 'none') {
            const refused = settle(
              head,
              'refused',
              ended
                ? STEER_TURN_ENDED
                : {
                    reasonCode: 'unsupported-engine',
                    reason:
                      'The engine has no declared steering support. Nothing was sent.',
                  },
              this.now(),
            );
            if (refused.kind === 'stale') {
              this.scheduleRetry(conversationId);
              return;
            }
            continue;
          }
          if (
            (fidelity !== 'native' && fidelity !== 'interrupting') ||
            !this.ports.steer ||
            !this.ports.inspectSteer
          ) {
            this.scheduleRetry(conversationId);
            return;
          }
          const turnId =
            target?.turnId ??
            activeTurnIdForEvents(
              this.ports.foldEvents(current).map(({ event }) => event),
            );
          if (!turnId) {
            this.scheduleRetry(conversationId);
            return;
          }
          const claimed = store.claimExpected(
            head,
            JSON.stringify({ threadId: current, turnId }),
            this.now(),
          );
          if (claimed.kind === 'stale') {
            this.scheduleRetry(conversationId);
            return;
          }
          await this.placeNativeSteer(
            conversationId,
            claimed.entry,
            current,
            turnId,
          );
          continue;
        }
      }
      let entry: InboxEntryRecord;
      if (head.state === 'placing') {
        if (!redrive) return;
        // Once per drive: a placing head re-driven now is this loop's own.
        redrive = false;
        entry = head;
      } else {
        if (this.isBusy(current)) {
          // Waits for the turn's terminal; the re-check covers a live busy
          // flag that outlives it, or a start that ends with no terminal.
          this.scheduleRetry(conversationId);
          return;
        }
        const claimed = store.claimExpected(head, current, this.now());
        if (claimed.kind === 'stale') {
          this.scheduleRetry(conversationId);
          return;
        }
        entry = claimed.entry;
      }
      const payload = this.pastRefusedSignIn(
        decodePayload(entry.payload),
        current,
      );
      if (!payload) {
        settle(
          entry,
          'refused',
          {
            reasonCode: 'unreadable_entry',
            reason: 'Station could not read this message back.',
          },
          this.now(),
        );
        continue;
      }
      let refusal: PlacementOutcome | undefined;
      let started: SessionStartResult | typeof DEADLINE;
      try {
        // The whole conversation's ledger first (D1): a key an earlier
        // attempt took on any Session is answered from there, never sent
        // again into a successor Session.
        started = await this.startWithin(conversationId, entry.key, () =>
          startUnlessDelivered({
            conversationId,
            inspect: () =>
              this.inspectDelivery(conversationId, entry.key, payload),
            start: async () => {
              // The live send's own rule, checked again: a sender or device that
              // lost the right since it queued is refused, and nothing is sent.
              refusal = this.refusalFor(
                conversationId,
                payload,
                entry.createdAt,
              );
              if (
                !refusal &&
                payload.expectedInboxSessionId !== undefined &&
                this.ports.currentSessionId(conversationId) !==
                  payload.expectedInboxSessionId
              ) {
                refusal = {
                  reasonCode: 'conversation_binding_changed',
                  reason:
                    'The conversation changed while this message was waiting.',
                };
              }
              if (!refusal && this.ports.placementRefusal) {
                try {
                  refusal = this.ports.placementRefusal({
                    conversationId,
                    clientTurnId: entry.key,
                    payload,
                    queuedAt: entry.createdAt,
                  });
                } catch (error) {
                  // A policy that cannot decide refuses: nothing is sent.
                  this.ports.logger.warn(
                    'thread inbox placement policy failed',
                    {
                      error: errorText(error),
                    },
                  );
                  refusal = {
                    reasonCode: 'placement_policy_failed',
                    reason:
                      'Station could not check this message. Nothing was sent.',
                  };
                }
              }
              if (!refusal && payload.serverAutomationIntentId) {
                refusal =
                  this.ports.automation?.placementRefusal({
                    conversationId,
                    clientTurnId: entry.key,
                    payload,
                  }) ??
                  (this.ports.automation
                    ? undefined
                    : {
                        reasonCode: 'automation_placement_unavailable',
                        reason: 'Automation placement is unavailable.',
                      });
              }
              if (refusal) return { outcome: 'indeterminate' };
              if (entry.kind === 'steer') {
                const receipt = this.ports.inspectSteer?.({
                  threadId: current,
                  clientInputId: entry.key,
                  input: payload.message,
                  turnId: activeTurnIdForEvents(
                    this.ports.foldEvents(current).map(({ event }) => event),
                  ),
                });
                if (receipt?.outcome === 'steered')
                  return {
                    outcome: 'started',
                    conversationId,
                    sessionId: current,
                    turnId: receipt.turnId,
                  };
                if (receipt?.outcome === 'indeterminate')
                  return { outcome: 'indeterminate' };
              }
              const input = {
                conversationId,
                threadId: current,
                payload,
                clientTurnId: entry.key,
              };
              if (payload.serverAutomationIntentId) {
                if (!this.ports.automation) return { outcome: 'indeterminate' };
                return this.ports.automation.runPlacement(input, (options) =>
                  this.ports.start(
                    options?.sameSessionOnly
                      ? { ...input, sameSessionOnly: true }
                      : input,
                  ),
                );
              }
              return this.ports.start(input);
            },
          }),
        );
      } catch (error) {
        // A stopped process records nothing more; its next startup re-drives.
        if (this.stopped) return;
        if (entry.kind === 'steer' && isSteerInputConflict(error)) {
          settle(entry, 'refused', STEER_CONFLICT_OUTCOME, this.now());
          continue;
        }
        const code = errorCodeOf(error);
        if (
          code === CLIENT_TURN_IN_FLIGHT_CODE ||
          (code && BUSY_REFUSAL_CODES.has(code)) ||
          this.isBusy(this.ports.currentSessionId(conversationId))
        ) {
          // Nothing was sent: the Session is not free yet, or a live attempt
          // holds the key. Back to the queue; the ledger answers next time.
          store.release(entry, false, this.now());
          this.scheduleRetry(conversationId);
          return;
        }
        settle(
          entry,
          'refused',
          { sessionId: entry.placement ?? current, ...refusalOf(error) },
          this.now(),
        );
        continue;
      }
      if (this.stopped) return;
      if (refusal === WAITING_FOR_DEVICE) {
        store.release(entry, false, this.now());
        this.scheduleRetry(conversationId, false, true);
        return;
      }
      if (refusal) {
        settle(entry, 'refused', refusal, this.now());
        continue;
      }
      if (started === DEADLINE) {
        settle(
          entry,
          'unconfirmed',
          {
            reasonCode: 'start_deadline',
            reason:
              'Station gave up waiting for the agent to take it; it may have been sent.',
          },
          this.now(),
        );
        return;
      }
      if (started.outcome === 'started') {
        settle(
          entry,
          'placed',
          { turnId: started.turnId, sessionId: started.sessionId },
          this.now(),
        );
        this.clearRetry(conversationId);
        // The next entry waits for this turn to end.
        continue;
      }
      settle(
        entry,
        'unconfirmed',
        {
          reasonCode: 'may_have_been_sent',
          reason:
            'Station could not confirm it reached the agent; it may have been sent.',
        },
        this.now(),
      );
      return;
    }
  }

  /**
   * The periodic re-check, one pending per conversation: the delays in
   * order, then the last one again. Only a pending device decision can
   * keep the timer running past the cap. It covers a busy flag that outlives its
   * terminal, a start that ends with no terminal event, and a drive that
   * failed mid-placement (`redrive`).
   */
  private scheduleRetry(
    conversationId: string,
    redrive = false,
    waitingForDevice = false,
  ): void {
    if (this.stopped) return;
    const delays = this.ports.retryDelaysMs ?? RETRY_DELAYS_MS;
    if (delays.length === 0) return;
    const state = this.retries.get(conversationId) ?? {
      fired: 0,
      deviceWait: undefined,
      redrive: false,
      timer: undefined,
    };
    this.retries.set(conversationId, state);
    state.redrive ||= redrive;
    if (waitingForDevice) state.deviceWait ??= 'waiting';
    if (state.timer) return;
    if (
      !waitingForDevice &&
      state.fired >=
        Math.max(delays.length, this.ports.maxRetries ?? MAX_RETRIES)
    )
      return;
    let waiting = false;
    try {
      waiting = this.ports.store
        .list(conversationId)
        .some(
          (entry) =>
            entry.state === 'queued' ||
            entry.state === 'placing' ||
            (entry.state === 'unconfirmed' &&
              (entry.kind === 'steer' || reservedInbox(conversationId))),
        );
    } catch {
      // The store is failing: look again on schedule.
      waiting = true;
    }
    if (!waiting) return;
    const timer = setTimeout(
      () => {
        state.timer = undefined;
        state.fired += 1;
        const again = state.redrive;
        state.redrive = false;
        this.drive(conversationId, again);
      },
      delays[Math.min(state.fired, delays.length - 1)],
    );
    timer.unref?.();
    state.timer = timer;
  }

  /** A new message: the re-check count starts again; a pending timer stays. */
  private resetRetryBudget(conversationId: string): void {
    const retry = this.retries.get(conversationId);
    if (retry) {
      retry.fired = 0;
      retry.deviceWait = undefined;
    }
  }

  private clearRetry(conversationId: string): void {
    const retry = this.retries.get(conversationId);
    if (retry?.timer) clearTimeout(retry.timer);
    this.retries.delete(conversationId);
  }
}
