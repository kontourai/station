import type { DelegationFileRefusalCode } from './attachment-staging.js';
import { COORDINATOR_CLIENT_OBSERVATION_INVALID_CODE } from './coordinator.js';
import {
  CLIENT_PROTOCOL_INVALID_ERROR_CODE,
  CLIENT_PROTOCOL_UNSUPPORTED_ERROR_CODE,
} from './environment-security.js';
import { CONFINEMENT_REFUSAL_CODES } from './execution-confinement.js';
import {
  AGENTS_REFRESHING_CODE,
  CONTINUATION_WORKSPACE_REFUSAL_CODES,
  ENGINE_NO_ANSWER_CODE,
  ENGINE_NOT_READY_CODE,
  EXECUTION_CREDENTIAL_CHANGED_CODE,
  EXECUTION_ENGINE_CHANGED_CODE,
} from './execution-target.js';
import { AUTH_RATE_LIMITED_ERROR_CODE } from './http.js';
import {
  MANAGED_POLICY_APPROVAL_CEILING_CODE,
  MANAGED_POLICY_CAPABILITY_DISABLED_CODE,
  MANAGED_POLICY_ENGINE_REFUSED_CODE,
  MANAGED_POLICY_REMOTE_CLIENTS_CODE,
  MANAGED_POLICY_UPDATES_REFUSED_CODE,
} from './managed-policy-codes.js';
import {
  AGENT_CONFIGURATION_CHANGED_CODE,
  AGENT_START_CANCELLED_CODE,
  MODEL_PROVIDER_AMBIGUOUS_CODE,
} from './model-provider-ambiguous.js';
import {
  APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE,
  CONTINUATION_UNCONFIRMED_CODE,
  CONTINUATION_UNSTARTED_CODE,
  CONVERSATION_CONTEXT_UNAVAILABLE_CODE,
  CONVERSATION_FORK_REFUSAL_CODES,
  CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE,
  CONVERSATION_HANDOFF_REFUSAL_CODES,
  CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE,
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  SESSION_CONFIGURATION_REPLACED_CODE,
  TURN_START_BUSY_CODE,
  TURN_START_HELD_CODE,
  TURN_START_HELD_UNTIL_RESTART_CODE,
} from './orchestration.js';
import {
  CONVERSATION_CHECKPOINT_MISSING_CODE,
  CONVERSATION_IMPORT_DELETED_CODE,
  PAIRED_STATION_REQUIRED_CODE,
  PEER_CONVERSATION_HANDOFF_ACCESS_CODE,
  PEER_CONVERSATION_HANDOFF_PAIRING_CODE,
  PEER_CONVERSATION_HANDOFF_REFUSAL_CODE,
} from './peer-chat.js';
import { PRINCIPAL_UNRESOLVED_CODE } from './principal.js';
import {
  PROJECT_IDENTITY_NOT_PREPARED_CODE,
  PROJECT_SETUP_UNFINISHED_CODE,
} from './project-identity.js';
import { PROJECT_HELD_REFUSAL_CODE } from './project-lifecycle.js';
import {
  PROJECT_ROOM_DISK_LOW_CODE,
  PROJECT_ROOM_FILES_UNAVAILABLE_CODE,
  PROJECT_ROOM_FORBIDDEN_CODE,
  PROJECT_ROOM_PROJECT_NOT_FOUND_CODE,
} from './project-room.js';
import { PROJECT_MEMORY_FULL_CODE } from './project-session-context.js';
import {
  ACP_APPROVAL_GOVERNANCE_REFUSED_CODE,
  ACP_APPROVAL_TAKEOVER_FAILED_CODE,
  APPROVAL_ESCALATION_REQUIRES_RESTART_CODE,
  ATTACHMENT_DISK_LOW_CODE,
  ATTACHMENT_INPUT_UNSUPPORTED_CODE,
  ATTACHMENT_LIMIT_REACHED_CODE,
  CLIENT_TURN_IN_FLIGHT_CODE,
  CLIENT_TURN_INPUT_CONFLICT_CODE,
  CLIENT_TURN_INPUT_UNSUPPORTED_CODE,
  ENGINE_CREDENTIAL_PROFILE_UNSUPPORTED_CODE,
  ENGINE_MEMORY_EXHAUSTED_CODE,
  ENGINE_SESSION_BINDING_DEAD_CODE,
  ENGINE_SIGN_IN_REQUIRED_CODE,
  ENGINE_TURN_FAILED_CODE,
  INBOX_KEY_CONFLICT_CODE,
  MODEL_NOT_ADVERTISED_CODE,
  MODEL_OVERRIDE_UNSUPPORTED_CODE,
  MUSE_APPROVAL_DECIDE_FAILED_CODE,
  MUSE_APPROVAL_EXPIRED_CODE,
  MUSE_APPROVAL_MODE_NOT_APPLIED_CODE,
  MUSE_HELD_TURN_UNFINISHED_CODE,
  MUSE_LINGERING_CHILD_REAPED_CODE,
  MUSE_MODEL_RETRY_SCHEDULED_CODE,
  MUSE_MODEL_ROUTE_UNSERVED_CODE,
  MUSE_SANDBOX_UNAVAILABLE_CODE,
  MUSE_SERVE_HOST_EXITED_CODE,
  MUSE_SERVE_SCHEMA_UNVERIFIED_COMPATIBLE_CODE,
  MUSE_SERVE_STOP_UNCONFIRMED_CODE,
  MUSE_SERVE_UNAVAILABLE_CODE,
  MUSE_TURN_IDLE_TIMEOUT_CODE,
  MUSE_TURN_SLOT_RELEASING_CODE,
  MUSE_TURN_TOTAL_TIMEOUT_CODE,
  PROVIDER_SESSION_START_FAILED_CODE,
  PROVIDER_SESSION_STARTING_CODE,
  PROVIDER_TURN_IN_PROGRESS_CODE,
  SESSION_REATTACH_CONFLICT_CODE,
  WORKLOAD_COMMAND_OOM_KILLED_CODE,
  WORKLOAD_MEMORY_PRESSURE_CLEARED_CODE,
  WORKLOAD_MEMORY_PRESSURE_CODE,
} from './provider.js';
import { SESSION_ENDED_REJECTION_CODE } from './session-lifecycle.js';
import { PARALLEL_WRITER_REFUSED_CODE } from './workspace-isolation.js';

export const PROVIDER_PLAN_QUOTA_EXHAUSTED_CODE =
  'provider-plan-quota-exhausted';
export const CODEX_DECISION_UNACKNOWLEDGED_CODE =
  'engine-decision-unacknowledged';
export const CODEX_DECISION_REPLY_REFUSED_CODE = 'engine-decision-not-sent';
export const TRANSCRIPT_LINE_SKIPPED_CODE = 'transcript-line-skipped';
export const SESSION_RECOVERY_FAILED_CODE = 'session_recovery_failed';
export const ACP_RESUME_CONFIGURATION_CHANGED_CODE =
  'acp_resume_configuration_changed';
export const MCP_SIGN_IN_REQUIRED_CODE = 'mcp_sign_in_required';
export const SESSION_START_INDETERMINATE_CODE = 'SESSION_START_INDETERMINATE';
export const CONFINED_FULL_ACCESS_UNAVAILABLE_CODE =
  'confined_full_access_unavailable';
/**
 * #4769: a confined session's restricted network refused a connection to a
 * host its policy does not allow (a `runtime.warning` naming the host and
 * port, never a payload or path).
 */
export const CONFINED_NETWORK_DENIED_CODE = 'confined_network_denied';
export const WORKTREE_UNAVAILABLE_CODE = 'worktree_unavailable';
export const SESSION_START_IN_FLIGHT_CODE = 'session_start_in_flight';
export const RESOURCE_ENGINE_START_CAPACITY_CODE =
  'resource_engine_start_capacity';
/** #4568: a person's Stop cancelled their engine start before any provider start. */
export const RESOURCE_ENGINE_START_CANCELLED_CODE =
  'resource_engine_start_cancelled';
export const ADOPTION_ENGINE_NOT_READY_CODE = 'continuation_engine_not_ready';
/**
 * A start or turn refused because the Feature Preview that gates the engine
 * is off (docs/guides/feature-previews.md). Same code as the HTTP refusal.
 */
export const FEATURE_PREVIEW_DISABLED_CODE = 'feature_preview_disabled';
/** This Station never offers the engine (a hosted Station); nothing started. */
export const ENGINE_NOT_OFFERED_CODE = 'engine_not_offered';
export const ADOPTION_CONTINUATION_IN_PROGRESS_CODE =
  'adoption_continuation_in_progress';
/**
 * The attached source reads `active` (`AttachedSourceActivity`) and the
 * request did not say `continueWhileSourceActive`. Nothing was created.
 */
export const ADOPTION_SOURCE_ACTIVE_CODE = 'continuation_source_active';

export const ENGINE_STARTUP_FAILURE_GUIDANCE = {
  sandbox_unavailable:
    'The host could not create the engine sandbox. Ask its operator to repair the host sandbox prerequisites, then start a new task; keep sandbox protections enabled.',
  provider_model_unavailable:
    'The configured provider could not route the requested model. Check provider credentials and model availability before continuing; this error does not establish quota exhaustion.',
} as const;

export type EngineStartupFailureCode =
  keyof typeof ENGINE_STARTUP_FAILURE_GUIDANCE;

export function engineStartupFailureGuidance(
  code: unknown,
): string | undefined {
  return typeof code === 'string' &&
    Object.getOwnPropertyDescriptor(ENGINE_STARTUP_FAILURE_GUIDANCE, code) !==
      undefined
    ? ENGINE_STARTUP_FAILURE_GUIDANCE[code as EngineStartupFailureCode]
    : undefined;
}

/** Fixed eligibility for a caller-requested retry; never an automatic replay instruction. */
export const PROVIDER_FAILURE_RETRYABLE = {
  warning: false,
  auth: false,
  rate_limited: true,
  quota_exhausted: false,
  model_unavailable: false,
  provider_error: false,
  engine_crashed: true,
  unavailable: true,
  timeout: true,
  cancelled: false,
  busy: true,
  input_unsupported: false,
  session_gone: false,
  permission_denied: false,
  conflict: false,
  indeterminate: false,
} as const;

export type ProviderFailureKind = keyof typeof PROVIDER_FAILURE_RETRYABLE;

export interface ProviderFailure {
  kind: ProviderFailureKind;
  retryable: boolean;
  /** Refused means no provider-visible effect; failed may have spent resources. */
  failurePhase: 'refused' | 'failed' | 'indeterminate';
  /** Earliest known retry time, as an ISO 8601 timestamp. */
  retryAfter?: string;
}

/**
 * The bounded part of a {@link ProviderFailure} that a session summary and an
 * attention item carry about the failure that ended a session: its kind and
 * the provider's earliest known retry instant. `retryAfter` is an ISO 8601
 * timestamp only when the provider gave one; free-text reset times are never
 * parsed into it.
 */
export type SessionFailureClassification = Pick<
  ProviderFailure,
  'kind' | 'retryAfter'
>;

/** The classification a terminal `runtime.error` carries, or `undefined`. */
export function sessionFailureClassification(
  failure: Partial<ProviderFailure> | undefined,
): SessionFailureClassification | undefined {
  if (!failure) return undefined;
  const { kind, retryAfter } = failure;
  if (
    typeof kind !== 'string' ||
    // biome-ignore lint/suspicious/noPrototypeBuiltins: SDK and pane consumers target ES2020. Object.hasOwn requires ES2022.
    !Object.prototype.hasOwnProperty.call(PROVIDER_FAILURE_RETRYABLE, kind)
  )
    return undefined;
  // Date.parse alone also accepts local times, numeric strings and prose.
  if (
    typeof retryAfter !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(
      retryAfter,
    ) ||
    !Number.isFinite(Date.parse(retryAfter)) ||
    new Date(retryAfter.slice(0, 10)).toISOString().slice(0, 10) !==
      retryAfter.slice(0, 10)
  )
    return { kind };
  return { kind, retryAfter };
}

/** Existing diagnostic codes retain their wire spelling, including warning codes. */
export const PROVIDER_FAILURE_KINDS = {
  [MODEL_PROVIDER_AMBIGUOUS_CODE]: 'model_unavailable',
  [MCP_SIGN_IN_REQUIRED_CODE]: 'auth',
  delegation_files_unsupported: 'input_unsupported',
  delegation_files_duplicate_name: 'input_unsupported',
  delegation_files_count: 'input_unsupported',
  delegation_files_size: 'input_unsupported',
  delegation_files_invalid_name: 'input_unsupported',
  delegation_files_invalid_data: 'input_unsupported',
  delegation_files_ref_invalid: 'input_unsupported',
  delegation_files_unavailable: 'unavailable',
  // A queued follow-up's file was no longer stored when it was due to send;
  // like an expired stage, only attaching it again can help.
  attachment_unavailable: 'input_unsupported',
  delegation_files_start_refused: 'provider_error',
  delegation_files_turn_refused: 'provider_error',
  delegation_files_outcome_unknown: 'indeterminate',
  delegation_files_cleanup_failed: 'provider_error',
  stage_not_found: 'input_unsupported',
  stage_expired: 'input_unsupported',
  stage_forbidden: 'permission_denied',
  stage_grant_invalid: 'permission_denied',
  stage_cancelled: 'cancelled',
  stage_incomplete: 'input_unsupported',
  stage_invalid_upload: 'input_unsupported',
  stage_capacity: 'busy',
  [PROVIDER_PLAN_QUOTA_EXHAUSTED_CODE]: 'quota_exhausted',
  'acp-transport-closed': 'unavailable',
  sandbox_unavailable: 'permission_denied',
  // A coding engine starts only for this Station's owner.
  engine_owner_only: 'permission_denied',
  // The same, until the owner has said whose the chat is.
  owner_answers_first: 'permission_denied',
  access_ended: 'permission_denied',
  // Whose chat it is can't be read, so nobody goes on in it.
  'chat-owner-unreadable': 'permission_denied',
  // A usage source address in a private network is never read.
  recipient_source_private_address: 'permission_denied',
  provider_model_unavailable: 'model_unavailable',
  // A scheduled run needed a tool nobody was there to allow.
  tool_not_allowed: 'permission_denied',
  [CODEX_DECISION_UNACKNOWLEDGED_CODE]: 'warning',
  [CODEX_DECISION_REPLY_REFUSED_CODE]: 'warning',
  [TRANSCRIPT_LINE_SKIPPED_CODE]: 'warning',
  [SESSION_RECOVERY_FAILED_CODE]: 'unavailable',
  [ACP_RESUME_CONFIGURATION_CHANGED_CODE]: 'conflict',
  [SESSION_START_INDETERMINATE_CODE]: 'indeterminate',
  [CONFINED_FULL_ACCESS_UNAVAILABLE_CODE]: 'permission_denied',
  [CONFINED_NETWORK_DENIED_CODE]: 'permission_denied',
  [SESSION_START_IN_FLIGHT_CODE]: 'busy',
  [WORKTREE_UNAVAILABLE_CODE]: 'permission_denied',
  [PARALLEL_WRITER_REFUSED_CODE]: 'permission_denied',
  [RESOURCE_ENGINE_START_CAPACITY_CODE]: 'busy',
  [RESOURCE_ENGINE_START_CANCELLED_CODE]: 'cancelled',
  [ADOPTION_CONTINUATION_IN_PROGRESS_CODE]: 'busy',
  // The current Session still has a turn running; the handoff waits for it.
  [CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE]: 'busy',
  // A handoff that conflicts with the conversation's state
  // (`CONVERSATION_HANDOFF_REFUSAL_CODES`): the person resolves it first.
  [CONVERSATION_HANDOFF_REFUSAL_CODES.idempotencyConflict]: 'conflict',
  [CONVERSATION_HANDOFF_REFUSAL_CODES.awaitingTarget]: 'conflict',
  [CONVERSATION_HANDOFF_REFUSAL_CODES.sessionChanged]: 'conflict',
  [CONVERSATION_HANDOFF_REFUSAL_CODES.contextChangePending]: 'conflict',
  // A replaced Session still runs work from before the change; sending again
  // once it ends restarts the Session.
  [SESSION_CONFIGURATION_REPLACED_CODE]: 'busy',
  // A turn start refused beside one that may still run: waiting clears the
  // held and busy starts and a live failed engine's stop; only a restart
  // clears a held start whose engine cannot report its end.
  [TURN_START_HELD_CODE]: 'busy',
  [TURN_START_BUSY_CODE]: 'busy',
  [CONTINUATION_UNCONFIRMED_CODE]: 'conflict',
  [CONTINUATION_UNSTARTED_CODE]: 'conflict',
  [CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE]: 'busy',
  [TURN_START_HELD_UNTIL_RESTART_CODE]: 'conflict',
  // Continuing a conversation on a paired Station: the paired Station refused
  // the import outright (not retryable as sent), refused this Station's
  // credential, or takes imports only from a Station paired as a Station.
  [PEER_CONVERSATION_HANDOFF_REFUSAL_CODE]: 'conflict',
  [PEER_CONVERSATION_HANDOFF_ACCESS_CODE]: 'permission_denied',
  [PEER_CONVERSATION_HANDOFF_PAIRING_CODE]: 'permission_denied',
  [PAIRED_STATION_REQUIRED_CODE]: 'permission_denied',
  // The import this key saved was deleted before it started.
  [CONVERSATION_IMPORT_DELETED_CODE]: 'session_gone',
  // A message, start or answer for a chat a person deleted: never sent again.
  chat_deleted: 'session_gone',
  // Copied chats would come back at once: the person turns copying off first.
  copying_is_on: 'conflict',
  // A receipt lookup found no import. Sending a changed patch needs new consent.
  [CONVERSATION_CHECKPOINT_MISSING_CODE]: 'conflict',
  [ADOPTION_ENGINE_NOT_READY_CODE]: 'unavailable',
  [FEATURE_PREVIEW_DISABLED_CODE]: 'unavailable',
  [ENGINE_NOT_OFFERED_CODE]: 'unavailable',
  [ADOPTION_SOURCE_ACTIVE_CODE]: 'busy',
  // A second consumer violates Station's internal queue-ownership invariant.
  async_event_queue_consumer_conflict: 'conflict',
  foreground_invocation_unavailable: 'conflict',
  delegation_attempt_capacity: 'busy',
  delegation_attempt_indeterminate: 'indeterminate',
  create_request_capacity: 'busy',
  create_request_conflict: 'conflict',
  create_request_indeterminate: 'indeterminate',
  continuation_place_refused: 'input_unsupported',
  'muse-exit-without-terminal': 'engine_crashed',
  'muse-spawn-failed': 'unavailable',
  'muse-terminal-not-completed': 'provider_error',
  // Station's own OpenCode server client refused a route it never calls
  // (credential, auth, config writes): a retry cannot reach it.
  opencode_serve_denied_path: 'permission_denied',
  [CONFINEMENT_REFUSAL_CODES[0]]: 'permission_denied',
  [CONFINEMENT_REFUSAL_CODES[1]]: 'permission_denied',
  [CONFINEMENT_REFUSAL_CODES[2]]: 'permission_denied',
  [CONTINUATION_WORKSPACE_REFUSAL_CODES[0]]: 'input_unsupported',
  [CONTINUATION_WORKSPACE_REFUSAL_CODES[1]]: 'input_unsupported',
  [CONTINUATION_WORKSPACE_REFUSAL_CODES[2]]: 'input_unsupported',
  [CONTINUATION_WORKSPACE_REFUSAL_CODES[3]]: 'input_unsupported',
  [CONTINUATION_WORKSPACE_REFUSAL_CODES[4]]: 'input_unsupported',
  [CONTINUATION_WORKSPACE_REFUSAL_CODES[5]]: 'input_unsupported',
  [CONTINUATION_WORKSPACE_REFUSAL_CODES[6]]: 'input_unsupported',
  [CLIENT_PROTOCOL_UNSUPPORTED_ERROR_CODE]: 'input_unsupported',
  [CLIENT_PROTOCOL_INVALID_ERROR_CODE]: 'input_unsupported',
  [EXECUTION_ENGINE_CHANGED_CODE]: 'conflict',
  [AGENTS_REFRESHING_CODE]: 'busy',
  [AGENT_CONFIGURATION_CHANGED_CODE]: 'conflict',
  [AGENT_START_CANCELLED_CODE]: 'cancelled',
  [ENGINE_NO_ANSWER_CODE]: 'unavailable',
  [ENGINE_NOT_READY_CODE]: 'unavailable',
  [EXECUTION_CREDENTIAL_CHANGED_CODE]: 'conflict',
  [AUTH_RATE_LIMITED_ERROR_CODE]: 'rate_limited',
  [APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE]: 'permission_denied',
  [FOREGROUND_MESSAGE_INDETERMINATE_CODE]: 'indeterminate',
  [CONVERSATION_CONTEXT_UNAVAILABLE_CODE]: 'conflict',
  // A refused fork (`CONVERSATION_FORK_REFUSAL_CODES`): only a history read
  // that could not complete is worth retrying as sent.
  [CONVERSATION_FORK_REFUSAL_CODES.invalidRequest]: 'input_unsupported',
  [CONVERSATION_FORK_REFUSAL_CODES.sourceNotFound]: 'session_gone',
  [CONVERSATION_FORK_REFUSAL_CODES.targetUnavailable]: 'input_unsupported',
  [CONVERSATION_FORK_REFUSAL_CODES.callerUnresolved]: 'auth',
  [CONVERSATION_FORK_REFUSAL_CODES.historyUnavailable]: 'unavailable',
  [CONVERSATION_FORK_REFUSAL_CODES.historyTooLarge]: 'input_unsupported',
  [CONVERSATION_FORK_REFUSAL_CODES.turnIncomplete]: 'input_unsupported',
  [CONVERSATION_FORK_REFUSAL_CODES.sourceAgentMismatch]: 'conflict',
  [CONVERSATION_FORK_REFUSAL_CODES.idempotencyConflict]: 'conflict',
  [PRINCIPAL_UNRESOLVED_CODE]: 'auth',
  [PROJECT_IDENTITY_NOT_PREPARED_CODE]: 'input_unsupported',
  // Lasts until a person puts right what is in the way.
  [PROJECT_SETUP_UNFINISHED_CODE]: 'conflict',
  // No such Project on this Station (#4855): like `stage_not_found`, an
  // absent target, not an outage; a retry cannot find it.
  [PROJECT_ROOM_PROJECT_NOT_FOUND_CODE]: 'input_unsupported',
  // Someone else's (or an Agent's) room message (#4797): a retry is refused too.
  [PROJECT_ROOM_FORBIDDEN_CODE]: 'permission_denied',
  // A paused or archived Project admits no turn (#5069): only a person's
  // Resume or Unarchive changes that, so a retry cannot succeed.
  [PROJECT_HELD_REFUSAL_CODE]: 'conflict',
  // The room's file store cannot prove its references (#4852): attachments
  // pause until an operator repairs it; a later retry can succeed.
  [PROJECT_ROOM_FILES_UNAVAILABLE_CODE]: 'unavailable',
  [PROJECT_ROOM_DISK_LOW_CODE]: 'conflict',
  [MODEL_OVERRIDE_UNSUPPORTED_CODE]: 'input_unsupported',
  [MODEL_NOT_ADVERTISED_CODE]: 'model_unavailable',
  [SESSION_REATTACH_CONFLICT_CODE]: 'conflict',
  [APPROVAL_ESCALATION_REQUIRES_RESTART_CODE]: 'warning',
  [ENGINE_SESSION_BINDING_DEAD_CODE]: 'session_gone',
  [ENGINE_TURN_FAILED_CODE]: 'provider_error',
  // The kernel killed the engine for memory; Station or a person continues
  // the turn in a successor Session.
  [ENGINE_MEMORY_EXHAUSTED_CODE]: 'engine_crashed',
  // A command inside the engine's scope was killed; the engine kept running.
  [WORKLOAD_COMMAND_OOM_KILLED_CODE]: 'warning',
  // The engine's own scope neared its memory limit, or left that state.
  [WORKLOAD_MEMORY_PRESSURE_CODE]: 'warning',
  [WORKLOAD_MEMORY_PRESSURE_CLEARED_CODE]: 'warning',
  engine_proxy_unavailable: 'provider_error',
  [ENGINE_SIGN_IN_REQUIRED_CODE]: 'auth',
  [ENGINE_CREDENTIAL_PROFILE_UNSUPPORTED_CODE]: 'input_unsupported',
  [MUSE_TURN_IDLE_TIMEOUT_CODE]: 'timeout',
  [MUSE_TURN_TOTAL_TIMEOUT_CODE]: 'timeout',
  [MUSE_LINGERING_CHILD_REAPED_CODE]: 'warning',
  [MUSE_HELD_TURN_UNFINISHED_CODE]: 'warning',
  [MUSE_TURN_SLOT_RELEASING_CODE]: 'busy',
  [MUSE_APPROVAL_EXPIRED_CODE]: 'warning',
  [MUSE_APPROVAL_DECIDE_FAILED_CODE]: 'warning',
  [MUSE_SERVE_UNAVAILABLE_CODE]: 'warning',
  [MUSE_APPROVAL_MODE_NOT_APPLIED_CODE]: 'warning',
  [MUSE_MODEL_RETRY_SCHEDULED_CODE]: 'warning',
  [MUSE_MODEL_ROUTE_UNSERVED_CODE]: 'warning',
  [MUSE_SANDBOX_UNAVAILABLE_CODE]: 'warning',
  [MUSE_SERVE_SCHEMA_UNVERIFIED_COMPATIBLE_CODE]: 'warning',
  [ACP_APPROVAL_TAKEOVER_FAILED_CODE]: 'warning',
  [ACP_APPROVAL_GOVERNANCE_REFUSED_CODE]: 'permission_denied',
  // #4519: remote access the machine's managed policy forbids.
  [MANAGED_POLICY_REMOTE_CLIENTS_CODE]: 'permission_denied',
  // #4522: an update check, download or install the managed policy forbids.
  [MANAGED_POLICY_UPDATES_REFUSED_CODE]: 'permission_denied',
  // #4518: a posture above the machine's managed approval ceiling.
  [MANAGED_POLICY_APPROVAL_CEILING_CODE]: 'permission_denied',
  [MUSE_SERVE_HOST_EXITED_CODE]: 'engine_crashed',
  [MUSE_SERVE_STOP_UNCONFIRMED_CODE]: 'warning',
  [PROVIDER_TURN_IN_PROGRESS_CODE]: 'busy',
  [PROVIDER_SESSION_STARTING_CODE]: 'busy',
  [PROVIDER_SESSION_START_FAILED_CODE]: 'unavailable',
  [CLIENT_TURN_IN_FLIGHT_CODE]: 'busy',
  [CLIENT_TURN_INPUT_CONFLICT_CODE]: 'conflict',
  [INBOX_KEY_CONFLICT_CODE]: 'conflict',
  [CLIENT_TURN_INPUT_UNSUPPORTED_CODE]: 'input_unsupported',
  [COORDINATOR_CLIENT_OBSERVATION_INVALID_CODE]: 'input_unsupported',
  'person-authored-turn-required': 'permission_denied',
  client_turn_settled: 'conflict',
  [ATTACHMENT_INPUT_UNSUPPORTED_CODE]: 'input_unsupported',
  // Refused until somebody frees space or raises the limit.
  [ATTACHMENT_DISK_LOW_CODE]: 'conflict',
  [ATTACHMENT_LIMIT_REACHED_CODE]: 'conflict',
  [SESSION_ENDED_REJECTION_CODE]: 'session_gone',
  // #4521: a capability the machine's managed policy turned off.
  [MANAGED_POLICY_CAPABILITY_DISABLED_CODE]: 'permission_denied',
  // #4517: a managed policy locks the setting a write would change.
  managed_setting_locked: 'permission_denied',
  // #5065: a Project's memory holds its maximum notes. Not retryable: like
  // `project_held`, it is a state refusal that lasts until the state changes
  // (a person or agent forgets a note), not a transient capacity limit.
  [PROJECT_MEMORY_FULL_CODE]: 'conflict',
  // #4520: an engine the managed policy does not allow, or a launch that
  // cannot honor a locked pin.
  [MANAGED_POLICY_ENGINE_REFUSED_CODE]: 'permission_denied',
  // #5869: a turn of an automation that runs in steps, refused before it
  // reaches an engine that may not run one. Asking again does not change the
  // engine, so it is not retryable.
  step_engine_unsupported: 'input_unsupported',
} as const satisfies Readonly<
  Record<string, ProviderFailureKind> &
    Record<DelegationFileRefusalCode, ProviderFailureKind>
>;

export type ProviderFailureCode = keyof typeof PROVIDER_FAILURE_KINDS;
