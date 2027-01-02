import { AGENT_ICON_TOKEN_MAX_LENGTH } from './agent.js';
import type { EngineId } from './agent-identity.js';

export type { EngineId } from './agent-identity.js';

import type { ChatAttachmentInput } from './chat-attachment.js';
import type { ChatStationToolsReceipt } from './chat-station-tools.js';
import {
  type ConfinementPlan,
  STATION_CONFINEMENT_RECORD_METADATA_KEY,
} from './execution-confinement.js';
import type { TenantExecutionContext } from './tenancy.js';
import {
  PARALLEL_WRITER_DECISION_METADATA_KEY,
  type WorkspaceIsolationConfig,
  type WorkspaceIsolationMetadata,
} from './workspace-isolation.js';

export const PROVIDER_BEDROCK = 'bedrock';
export const PROVIDER_CLAUDE = 'claude';
export const PROVIDER_CODEX = 'codex';

/**
 * Declared engine continuity, kept separate from Conversation policy. Station
 * owns the deterministic transcript replay fallback; an adapter declares only
 * the native mechanisms it can actually execute. Future fork mechanics must
 * consume this declaration rather than infer support from a provider name.
 */
export interface ProviderContinuityCapabilities {
  /** Continue the same execution Session beneath its Conversation. */
  resume: 'same-session' | 'none';
  /** Create an independent Conversation branch at a selected turn. */
  fork: 'native' | 'replay-seed' | 'none';
  /** Move an existing execution Session back to a prior turn. */
  rewind: 'in-place' | 'none';
  /** Opt-in enforcement of an exact native identity at the provider open seam. */
  resumeIdentity?: 'require-match';
  /** Resume a prior Session only within its recorded engine-home/profile binding. */
  nativeReturn?: 'same-binding';
  /**
   * Opt-in: this adapter refuses a resume without the binding key its start
   * recorded, so restart recovery and a credential retry that keeps its
   * profile pass that key as `ProviderSessionStartInput.nativeResumeBindingKey`.
   * Absent: recovery passes none and the adapter keeps its own resume rules
   * (a recorded key can legitimately change with the engine home, a profile
   * switch or an older key scheme).
   */
  recoveryBinding?: 'required';
}

/** Current delivery fidelity, not a promise that an interrupted effect is replayable. */
export interface DurabilityCapability {
  state: 'native' | 'emulated' | 'none';
  /** User-facing limit owned by the declaring adapter. */
  detail: string;
}

/** Every capability is explicit; an omitted cell is an invalid declaration. */
export interface ProviderDurabilityProfile {
  steerPlacement: DurabilityCapability & {
    boundary?: 'engine-defined' | 'station-observed';
  };
  crashContinuation: DurabilityCapability;
  toolReplay: DurabilityCapability;
  pendingApprovals: DurabilityCapability;
  contextCarriage: DurabilityCapability & {
    history?: 'station-memory' | 'seed';
  };
  fork: DurabilityCapability;
  /** State describes Station's recovery support; ownership is independent. */
  compaction: DurabilityCapability & {
    owner: 'station' | 'engine' | 'unknown';
  };
  partialOutput: DurabilityCapability;
  usage: DurabilityCapability;
}

/** Read a declared profile; an absent carrier remains unknown. */
export function readProviderDurabilityProfile<T>(
  source: { readonly durability?: T } | null | undefined,
): T | undefined {
  return source?.durability;
}

export const NATIVE_RESUME_IDENTITY_METADATA_KEY = 'nativeResumeIdentity';
export const NATIVE_RESUME_BINDING_METADATA_KEY = 'nativeResumeBindingKey';
export type NativeResumeIdentityStatus = 'matched' | 'mismatch';
export type ProviderSessionRetirement =
  | { status: 'retired' }
  | { status: 'indeterminate' };

export const NO_PROVIDER_CONTINUITY: ProviderContinuityCapabilities = {
  resume: 'none',
  fork: 'none',
  rewind: 'none',
};

/**
 * The complete model-selection decision Station makes before it invokes an
 * engine.  This is intentionally a closed union: callers must not turn an
 * omitted model into an invented id, nor treat an unavailable launch as a
 * nullable fourth state.
 */
export type ModelLaunchPlan =
  | {
      kind: 'station-resolved';
      modelConnectionId: string;
      modelId: string;
      /**
       * `catalog-pending` is an honest pre-dispatch selector. The Station
       * adapter changes it to `catalog-accepted` only after its own catalog
       * lookup has accepted the exact selector.
       */
      evidence: 'catalog-pending' | 'catalog-accepted';
    }
  | {
      kind: 'engine-selected';
      /**
       * `capability-absent` preserves omission-only reads for adapters that do
       * not declare model lifecycle capabilities. Such adapters never receive
       * a model override.
       * `adapter-retained` records that the adapter owns the previously
       * accepted selector and will hand it to its inner engine without
       * claiming a Station Model connection or catalog validation.
       */
      evidence: 'adapter-declared' | 'adapter-retained' | 'capability-absent';
    }
  | {
      kind: 'unavailable';
      reason:
        | 'model-required'
        | 'override-unsupported'
        | 'resume-override-unsupported'
        | 'turn-override-unsupported';
    };

/** Model controls are independent at each engine lifecycle point. */
export interface ModelLifecycleCapabilities {
  /** A start without a model can deliberately defer to the engine. */
  defaultAtStart: 'engine-selected' | 'station-resolved';
  /** Omission may retain the model already accepted for this session. */
  omissionAtResume: 'engine-selected' | 'retain-session-model';
  /** Omission may retain the model already accepted for this session. */
  omissionPerTurn: 'engine-selected' | 'retain-session-model';
  overrideAtStart: boolean;
  overrideAtResume: boolean;
  overridePerTurn: boolean;
}

/** Adapter-owned declaration used by the shared orchestration dispatch seam. */
export interface ModelLaunchCapabilities extends ModelLifecycleCapabilities {
  /** Required for Station-engine/model-backed exact selectors. */
  modelConnectionId?: string;
}

export type ModelLifecyclePoint = 'start' | 'resume' | 'turn';

export const MODEL_OVERRIDE_UNSUPPORTED_CODE = 'model-override-unsupported';
/**
 * A new session was refused because the model the request names is not one
 * the engine's own fresh session options offered. The engine answered, so the
 * start is settled rather than uncertain. Deterministic for that engine and
 * catalog, so NOT retryable as sent: the caller has to choose a model the
 * engine offers.
 */
export const MODEL_NOT_ADVERTISED_CODE = 'model_not_advertised';
export const SESSION_REATTACH_CONFLICT_CODE = 'session-reattach-conflict';
export type SessionReattachConflictReason =
  | 'model-change'
  | 'model-options-not-idempotent';
/** Server-owned metadata key for the accepted start launch plan. */
export const MODEL_LAUNCH_PLAN_METADATA_KEY = 'modelLaunchPlan';
/** Server-owned boolean retained solely for bounded resolution telemetry. */
export const MODEL_LAUNCH_REQUESTED_OVERRIDE_METADATA_KEY =
  'modelLaunchRequestedOverride';
/** Typed requested/applied facts, emitted only at an adapter acceptance seam. */
export const MODEL_SELECTION_RECEIPT_METADATA_KEY = 'modelSelectionReceipt';
/** Capability delivery is another server-produced configuration receipt. */
export const SESSION_CAPABILITY_DELIVERY_METADATA_KEY = 'capabilityDelivery';
/** Station's requested selector and bounded option snapshot. */
export const EFFECTIVE_MODEL_METADATA_KEY = 'effectiveModel';
export const EFFECTIVE_MODEL_OPTIONS_METADATA_KEY = 'effectiveModelOptions';
/** An independently observed provider model identity. */
export const REPORTED_MODEL_METADATA_KEY = 'reportedModel';
/**
 * archive#2649: the `/chat` execution engine's own dispatch-time record of
 * what Station composed into the model input (see
 * `CONTEXT_INJECTION_METADATA_KEY` in `turn-provenance.ts` — same string,
 * re-declared here only to avoid a contracts-internal import cycle; the
 * `reserved-keys` test pins the two equal). Server-minted evidence: a public
 * caller claiming Station injected context it never injected is exactly the
 * fabricated receipt this list exists to strip.
 */
export const CONTEXT_INJECTION_RESERVED_METADATA_KEY = 'contextInjection';
/**
 * archive#2821 hardening L3: a server-owned visibility choice for
 * machine-triggered turns (currently only the inbound webhook seam). Reserved
 * so a public `startSession`/`chat` caller cannot forge it into the untyped
 * `metadata` bag and mark its own ordinary session ephemeral (hidden from
 * inventories/listings). The one legitimate writer — the foreground webhook
 * execution seam — sets it through `OrchestrationService.startSessionInternal`'s
 * `ephemeralSessionVisibility` internal-only option, which re-stamps this key
 * into `metadata` AFTER this strip runs, never by surviving the strip itself.
 */
export const SESSION_VISIBILITY_METADATA_KEY = 'sessionVisibility';
/** Durable conversation/Station ownership is always resolved by Station. */
export const CONVERSATION_ID_RESERVED_METADATA_KEY = 'conversationId';
export const ENVIRONMENT_ID_RESERVED_METADATA_KEY = 'environmentId';
/**
 * #484 phase A: server-minted marker that a session was started for an
 * explicit portable-execution intent, carrying the admitted consent
 * identity (`{ portableProjectId, resourceId }`). Reserved so no public
 * caller can forge (or omit-then-claim) portable consent into the untyped
 * `metadata` bag: continuation paths (`continueDelegatedTask`,
 * `respondToDelegatedTaskRequest`) read this marker off the persisted
 * session binding and refuse a portable continuation that arrives without
 * a freshly re-admitted offer. The one legitimate writer is the
 * delegation dispatch, through `startSessionInternal`'s
 * `portableExecutionConsent` internal-only option, which re-stamps this
 * key into `metadata` AFTER the reserved-key strip runs.
 *
 * #484 continuation: the marker ALSO carries the ORIGINAL receiver-local
 * Project incarnation (`localProjectId` — the receiver Project record id
 * the admission was captured against). Two fields plus cwd/slug cannot
 * recognize a removed/recreated Project at the same path: the effect
 * guards compare the persisted incarnation against the freshly admitted
 * one, so a same-path replacement refuses instead of executing. Markers
 * minted before this field existed fail closed (they cannot prove their
 * association) and require a new explicit execution — they are never
 * silently upgraded. See `PortableExecutionConsentMarker`.
 */
export const PORTABLE_EXECUTION_CONSENT_METADATA_KEY =
  'portableExecutionConsent';

/**
 * #484 continuation: the server-issued portable consent marker shape,
 * owned HERE next to the reserved key so public callers can neither forge
 * it (the reserved-key strip removes it from every start input; only the
 * internal-only consent re-stamp writes it) nor clear it by omission
 * (reads are off persisted events, never the request).
 *
 * - `portableProjectId` / `resourceId`: the admitted portable consent
 *   identity (the operator's offered association).
 * - `localProjectId`: the ORIGINAL receiver-local Project incarnation —
 *   the receiver Project record id the admission was captured against.
 *   A recreated Project at the same path mints a new record id, so the
 *   persisted incarnation proves the thread's history consented to THIS
 *   incarnation, not a same-path successor.
 *
 * Additive and closed: readers MUST treat a marker missing `localProjectId`
 * as unprovable (fail closed), never as consent to the current incarnation.
 */
export interface PortableExecutionConsentMarker {
  readonly portableProjectId: string;
  readonly resourceId: string;
  readonly localProjectId: string;
}
/** Immutable Agent presentation copied into session start/configuration metadata. */
export const SESSION_AGENT_DISPLAY_NAME_METADATA_KEY = 'agentName';
export const SESSION_AGENT_ICON_METADATA_KEY = 'agentIcon';
export const SESSION_AGENT_DISPLAY_NAME_MAX_LENGTH = 100;
export const SESSION_AGENT_ICON_MAX_LENGTH = AGENT_ICON_TOKEN_MAX_LENGTH;
/**
 * Independent review MEDIUM-1 (station#895 wave C): a derivation, not a
 * label. `orchestration-service.ts`'s sendTurn dispatch stamps this `true`
 * into the turn's OWN metadata (server-owned, added after the reserved-key
 * strip below) at the exact moment it prepends a pending first-turn
 * instructions receipt into the composed model input — never merely
 * because a turn started. The delivering adapter carries it onto its
 * published `turn.started` event's own metadata, so
 * `station-control-delegation.ts`'s delivery disclosure can derive
 * `'delivered'` from "this turn's own record says composition happened
 * here", not from "some turn happened" (a label a receipt-present,
 * composition-skipped session would otherwise satisfy for free).
 */
export const FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY =
  'firstTurnInstructionsComposed';
/**
 * Epic #4003: the Task brief a Session dispatched for a Task receives with
 * its first turn, `{ version, digest, text }`. Stamped into start metadata by
 * Station's start choke point from a server-only internal option (after the
 * reserved-key strip), read back once before the first turn, and prepended to
 * that turn's ambient context on every engine.
 */
export const TASK_BRIEF_METADATA_KEY = 'stationTaskBrief';
/**
 * Stamped on the one turn that composed the pending Task brief, with the
 * brief's digest: that turn's own record of what it carried.
 */
export const TASK_BRIEF_COMPOSED_METADATA_KEY = 'stationTaskBriefComposed';
/**
 * #5062/#5065: what a new Session in a Project starts from, the
 * `ProjectSessionContext` (`project-session-context.ts`): the Project brief and
 * memory index, read once when the Session starts. Stamped into start
 * metadata by Station's start choke point after the reserved-key strip, and
 * prepended to the first turn's ambient context on every engine, like the
 * Task brief.
 */
export const PROJECT_SESSION_CONTEXT_METADATA_KEY = 'stationProjectContext';
/**
 * Stamped on the one turn that composed the Project context, with a
 * `ProjectSessionContextComposed` receipt (digest and approximate tokens).
 */
export const PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY =
  'stationProjectContextComposed';
export const STATION_INSTRUCTIONS_TURN_METADATA_KEY = 'stationInstructionsTurn';
export const TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY =
  'stationLearningContextContributions';
export const WORKSPACE_PANE_HOST_ACTION_METADATA_KEY =
  'workspacePaneHostAction';

/**
 * #2493: how far a session's engine may reach beyond its workspace. A
 * separate axis from `ApprovalMode`, derived by the server only:
 *
 * - `host`: the start was made by a caller that may grant full access (the
 *   operator in person, or a device holding `approval:full-access`), or the
 *   conversation's recorded decision is a concrete `never`. Full access then
 *   means what it always meant (Codex `danger-full-access`, Claude
 *   `bypassPermissions`).
 * - `workspace`: everything else, including an absent or unknown value. A
 *   `never` that arrived through an Agent or Station default runs sandboxed
 *   to the workspace (Codex) or at `auto` (an engine with no process
 *   sandbox).
 */
export type StationConfinement = 'host' | 'workspace';

/**
 * #2493: the confinement a session's start was granted, stamped by the
 * server on its start metadata so a respawn or recovery reads it back.
 * Reserved: a caller-supplied value is stripped before the stamp is written.
 */
export const STATION_CONFINEMENT_METADATA_KEY = 'stationConfinement';

/**
 * #1796: who granted a `host` start stamp, beside it: the server-derived
 * actor of the request that started the session (`{ kind: 'device',
 * deviceId }` or `{ kind: 'operator' }`). Revoking a device's full access
 * finds the sessions its grant unconfined through this. Absent on a
 * `workspace` start, and on starts from before it existed (unattributed).
 * Reserved like the stamp.
 */
export const STATION_CONFINEMENT_GRANTOR_METADATA_KEY =
  'stationConfinementGrantor';

/**
 * #3323: how Station came by the delegation context a dispatch route stamped
 * on the session it started (or on a paired-Station dispatch record):
 *
 * - `caller-derived`: from the verified station-control caller's own session
 *   records (`createRequestDelegationResolver`).
 * - `runtime-attested`: a claim Station's own runtime attested
 *   (`delegation-attestation.ts`), e.g. its own engine's pooled child.
 * - `direct-claim`: passed through from a request outside this Station's
 *   process (a peer Station, an operator, device or hosted-user credential),
 *   which this Station cannot verify.
 *
 * Absent on a session no dispatch route started with a context. Reserved: a
 * caller-supplied value is stripped before the route's own value is written.
 */
export const DELEGATION_PROVENANCE_METADATA_KEY = 'stationDelegationProvenance';
export const DELEGATION_GRANT_METADATA_KEY = 'stationDelegationGrant';

export type DelegationProvenance =
  | 'caller-derived'
  | 'runtime-attested'
  | 'direct-claim';

/**
 * The approval level a delegated Session inherited from the chat that
 * delegated it, stamped on its start by `prepareStart` (an `ApprovalMode`
 * other than `connection-default`). It is a start default, never a recorded
 * decision and never a full-access grant: a respawn and a continuation in
 * the same conversation start from it again, below any recorded decision.
 * Reserved: a caller-supplied value is stripped before Station writes its own.
 */
export const DELEGATION_APPROVAL_DEFAULT_METADATA_KEY =
  'stationDelegationApprovalDefault';

/**
 * #6067: whether a session has Station's default orchestration tools
 * (`STATION_DEFAULT_ORCHESTRATION_TOOLS`), decided once when its conversation
 * starts and recorded on the start by `prepareStart`. `orchestration` only
 * for a person's own interactive chat on a personal Station; `none` when
 * that person's start asked for none. A session with no record has none: a
 * delegated child, an agent-started or unowned session, a hosted tenant's.
 * A later session of the same conversation carries its predecessor's record;
 * nothing changes it mid-conversation. Reserved: a caller-supplied value is
 * stripped before Station writes its own.
 */
export const STATION_SESSION_TOOLS_METADATA_KEY = 'stationSessionTools';
/**
 * What a stored event's origin carried beyond the shape every Station version
 * reads (`storableClientOrigin` in `client-origin.ts`): kept beside it, where
 * an older Station ignores it. Station's own; stripped from caller input.
 */
export const CLIENT_ORIGIN_STANDING_METADATA_KEY =
  'stationClientOriginStanding';

export interface StationSessionToolsRecord {
  version: 1;
  tools: 'orchestration' | 'none';
}

export function parseStationSessionToolsRecord(
  value: unknown,
): StationSessionToolsRecord | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const { version, tools } = value as Record<string, unknown>;
  if (version !== 1 || (tools !== 'orchestration' && tools !== 'none'))
    return undefined;
  return { version: 1, tools };
}

/**
 * #6067: the start parameter that asks for a session without the default
 * orchestration tools, as start `metadata` (`{ stationTools: 'none' }`).
 * Restrict-only, so it is not reserved: a caller that sets it only removes
 * tools from the conversation it starts. Any other value is ignored.
 */
export const STATION_TOOLS_START_PARAMETER_METADATA_KEY = 'stationTools';

/**
 * Where a chat was asked, when its first question was written in a channel or
 * a Task (`ChatAskedIn`). Stamped by `prepareStart` from a server-only option.
 * Reserved: a caller-supplied value is stripped before Station writes its own.
 */
export const ASKED_IN_METADATA_KEY = 'stationAskedIn';
/** The send key of a further question a person writes to an Agent in a Task. */
export const TASK_REPLY_TURN_PREFIX = 'room-reply:';

export type ChatAskedIn =
  | {
      kind: 'channel';
      projectSlug: string;
      /** The channel's own id, also for the Project's default channel. */
      channelId: string;
      messageId: string;
    }
  | { kind: 'task'; taskId: string; messageId: string };

export function parseChatAskedIn(value: unknown): ChatAskedIn | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const v = value as Record<string, unknown>;
  const texts = (...names: string[]) =>
    names.every((name) => typeof v[name] === 'string' && v[name]);
  if (v.kind === 'channel' && texts('projectSlug', 'channelId', 'messageId'))
    return {
      kind: 'channel',
      projectSlug: v.projectSlug as string,
      channelId: v.channelId as string,
      messageId: v.messageId as string,
    };
  if (v.kind === 'task' && texts('taskId', 'messageId'))
    return {
      kind: 'task',
      taskId: v.taskId as string,
      messageId: v.messageId as string,
    };
  return undefined;
}

/**
 * Complete set of orchestration evidence fields a public caller may never
 * provide. Keep this list aligned with session-summary model projections:
 * launch plan, typed receipt, requested/effective selector and options, and
 * independently reported identity are all server- or adapter-derived facts.
 */
export const SKILL_EXPERIENCE_METADATA_KEY = 'stationSkillExperience' as const;

/**
 * Set on a session whose answers somebody besides its owner may read: in a
 * shared Project's channel or in a shared Task, or delegated from one. Station
 * starts it without the owner's private notes, profile and personal
 * instructions; what its tools reach is not decided here. Decided once, at its
 * start: what a run was already given can't be taken back when somebody joins
 * later. Station's own; stripped from caller input.
 */
export const READ_BY_OTHERS_METADATA_KEY = 'stationReadByOthers' as const;

export const RESERVED_ORCHESTRATION_METADATA_KEYS = [
  'usageAccountKey',
  NATIVE_RESUME_IDENTITY_METADATA_KEY,
  NATIVE_RESUME_BINDING_METADATA_KEY,
  SKILL_EXPERIENCE_METADATA_KEY,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  MODEL_LAUNCH_PLAN_METADATA_KEY,
  MODEL_LAUNCH_REQUESTED_OVERRIDE_METADATA_KEY,
  MODEL_SELECTION_RECEIPT_METADATA_KEY,
  EFFECTIVE_MODEL_METADATA_KEY,
  EFFECTIVE_MODEL_OPTIONS_METADATA_KEY,
  REPORTED_MODEL_METADATA_KEY,
  CONTEXT_INJECTION_RESERVED_METADATA_KEY,
  SESSION_VISIBILITY_METADATA_KEY,
  CONVERSATION_ID_RESERVED_METADATA_KEY,
  ENVIRONMENT_ID_RESERVED_METADATA_KEY,
  PORTABLE_EXECUTION_CONSENT_METADATA_KEY,
  SESSION_AGENT_DISPLAY_NAME_METADATA_KEY,
  SESSION_AGENT_ICON_METADATA_KEY,
  FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY,
  TASK_BRIEF_METADATA_KEY,
  TASK_BRIEF_COMPOSED_METADATA_KEY,
  PROJECT_SESSION_CONTEXT_METADATA_KEY,
  PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY,
  STATION_INSTRUCTIONS_TURN_METADATA_KEY,
  TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY,
  WORKSPACE_PANE_HOST_ACTION_METADATA_KEY,
  STATION_CONFINEMENT_METADATA_KEY,
  STATION_CONFINEMENT_GRANTOR_METADATA_KEY,
  STATION_CONFINEMENT_RECORD_METADATA_KEY,
  DELEGATION_PROVENANCE_METADATA_KEY,
  DELEGATION_GRANT_METADATA_KEY,
  DELEGATION_APPROVAL_DEFAULT_METADATA_KEY,
  PARALLEL_WRITER_DECISION_METADATA_KEY,
  STATION_SESSION_TOOLS_METADATA_KEY,
  ASKED_IN_METADATA_KEY,
  CLIENT_ORIGIN_STANDING_METADATA_KEY,
  READ_BY_OTHERS_METADATA_KEY,
] as const;

/**
 * Removes evidence keys that only Station may mint. This applies equally to
 * public metadata and to any adapter that projects a caller-controlled
 * options bag into canonical event metadata.
 */
export function stripReservedOrchestrationMetadata(
  metadata?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (
    !metadata ||
    !RESERVED_ORCHESTRATION_METADATA_KEYS.some((key) => key in metadata)
  ) {
    return metadata;
  }
  return Object.fromEntries(
    Object.entries(metadata).filter(
      ([key]) =>
        !RESERVED_ORCHESTRATION_METADATA_KEYS.includes(
          key as (typeof RESERVED_ORCHESTRATION_METADATA_KEYS)[number],
        ),
    ),
  );
}

export interface ModelSelectionReceipt {
  requestedModel?: string;
  appliedModel?: string;
}

export function modelSelectionReceipt(
  requestedModel: unknown,
  appliedModel?: unknown,
): ModelSelectionReceipt {
  const bounded = (value: unknown) =>
    typeof value === 'string' && value.trim() && value.trim().length <= 256
      ? value.trim()
      : undefined;
  const requested = bounded(requestedModel);
  const applied = bounded(appliedModel);
  return {
    ...(requested ? { requestedModel: requested } : {}),
    ...(applied ? { appliedModel: applied } : {}),
  };
}

/** Converts a validated Station selector from pre-dispatch to accepted fact. */
export function acceptModelLaunchPlan(
  plan: ModelLaunchPlan | undefined,
  options: { modelId: string; modelConnectionId?: string },
): ModelLaunchPlan | undefined {
  if (plan?.kind !== 'station-resolved') return plan;
  return {
    kind: 'station-resolved',
    modelConnectionId: options.modelConnectionId ?? plan.modelConnectionId,
    modelId: options.modelId,
    evidence: 'catalog-accepted',
  };
}

/**
 * Resolves a plan from a capability declaration and a caller input. Exact
 * selector validation remains adapter-owned; this function governs only
 * whether the adapter may be invoked and never fabricates a model id.
 */
export function resolveModelLaunchPlan(
  capabilities: ModelLaunchCapabilities | undefined,
  options: {
    lifecycle: ModelLifecyclePoint;
    requestedModelId?: string;
    retainedModelId?: string;
  },
): ModelLaunchPlan {
  const requestedModelId = options.requestedModelId?.trim();
  const retainedModelId = options.retainedModelId?.trim();
  // A turn or a resume may restate the model the engine already confirmed
  // for the session — that is retention, not a new launch. Scoped to the
  // lifecycles whose override capability is `false`: where an override IS
  // supported, the same selector rides the override path and its evidence
  // unchanged. 2026-09-18 live incident: an OpenCode (ACP) session recovered
  // after its engine exited refused the client's restated selector as
  // `resume-override-unsupported`, so the conversation could not be
  // continued from the UI while a model was selected — the recovery path
  // passes the retained model, and the restatement could never reach the
  // adapter's fresh start, which does support it.
  const isRetainedRestatement =
    requestedModelId !== undefined &&
    requestedModelId !== '' &&
    retainedModelId !== undefined &&
    requestedModelId === retainedModelId &&
    ((options.lifecycle === 'turn' &&
      capabilities?.overridePerTurn === false) ||
      (options.lifecycle === 'resume' &&
        capabilities?.overrideAtResume === false));
  const isOverride =
    requestedModelId !== undefined &&
    requestedModelId !== '' &&
    !isRetainedRestatement;
  const lifecycleOverrideSupported =
    options.lifecycle === 'start'
      ? capabilities?.overrideAtStart
      : options.lifecycle === 'resume'
        ? capabilities?.overrideAtResume
        : capabilities?.overridePerTurn;

  if (isOverride) {
    if (!lifecycleOverrideSupported) {
      return {
        kind: 'unavailable',
        reason:
          options.lifecycle === 'resume'
            ? 'resume-override-unsupported'
            : options.lifecycle === 'turn'
              ? 'turn-override-unsupported'
              : 'override-unsupported',
      };
    }
    if (capabilities?.defaultAtStart === 'station-resolved') {
      return capabilities.modelConnectionId
        ? {
            kind: 'station-resolved',
            modelConnectionId: capabilities.modelConnectionId,
            modelId: requestedModelId,
            evidence: 'catalog-pending',
          }
        : { kind: 'unavailable', reason: 'model-required' };
    }
    return { kind: 'engine-selected', evidence: 'adapter-declared' };
  }

  if (!capabilities) {
    return { kind: 'engine-selected', evidence: 'capability-absent' };
  }

  const omission =
    options.lifecycle === 'start'
      ? capabilities.defaultAtStart
      : options.lifecycle === 'resume'
        ? capabilities.omissionAtResume
        : capabilities.omissionPerTurn;
  if (omission === 'retain-session-model') {
    if (!retainedModelId) {
      // archive#1995: a session can legitimately hold no accepted model yet —
      // an engine-selected start deliberately defers model choice to the
      // engine (`defaultAtStart: 'engine-selected'`, provider.ts:54), and the
      // engine that could serve that start can equally serve a later omitted
      // selector: there is nothing to retain, not a missing requirement.
      // Failing closed here made every Station-engine session started
      // without an override unable to take a single turn. Adapters that
      // require Station to resolve the model (station-resolved starts) keep
      // the fail-closed behavior.
      return capabilities.defaultAtStart === 'engine-selected'
        ? { kind: 'engine-selected', evidence: 'adapter-declared' }
        : { kind: 'unavailable', reason: 'model-required' };
    }
    if (!capabilities.modelConnectionId) {
      return capabilities.defaultAtStart === 'engine-selected'
        ? { kind: 'engine-selected', evidence: 'adapter-retained' }
        : { kind: 'unavailable', reason: 'model-required' };
    }
    return {
      kind: 'station-resolved',
      modelConnectionId: capabilities.modelConnectionId,
      modelId: retainedModelId,
      evidence: 'catalog-pending',
    };
  }
  if (omission === 'engine-selected') {
    return { kind: 'engine-selected', evidence: 'adapter-declared' };
  }
  return { kind: 'unavailable', reason: 'model-required' };
}

/** A bounded, content-free metric attribute projection for launch outcomes. */
export function modelLaunchTelemetryAttributes(
  provider: EngineId,
  lifecycle: ModelLifecyclePoint,
  requestedOverride: boolean,
  plan: ModelLaunchPlan,
): Record<string, string> {
  const providerKind = [
    PROVIDER_ACP,
    PROVIDER_BEDROCK,
    PROVIDER_CLAUDE,
    PROVIDER_CODEX,
    PROVIDER_OLLAMA,
  ].includes(provider)
    ? provider
    : 'other';
  return {
    provider: providerKind,
    lifecycle,
    requested_override: requestedOverride ? 'true' : 'false',
    plan: plan.kind,
    outcome: plan.kind === 'unavailable' ? 'rejected' : 'accepted',
    reason: plan.kind === 'unavailable' ? plan.reason : 'none',
  };
}

/**
 * Session-level approval posture for an External agent, carried additively
 * through `ProviderSessionStartInput.modelOptions` /
 * `ProviderSendTurnInput.modelOptions` (both already an untyped
 * `Record<string, unknown>` bag, so this adds no shape change for callers
 * that omit it). Absent/omitted is equivalent to `'connection-default'` —
 * existing sessions and payloads that never set this field keep behaving
 * exactly as before.
 *
 * - `ask` — the engine asks before actions its own rules do not already
 *   allow. NOT "asks every time": each engine keeps its own allow list and
 *   read-only classifier underneath this mode, so some calls run without a
 *   Station approval request. For Claude that list includes the operator's
 *   `~/.claude/settings.json` AND a trusted workspace's checked-in
 *   `.claude/settings.json` — an accepted gap with a same-user threat model
 *   (#1545, and the `settingSources` comment in claude-adapter.ts).
 * - `auto` — run some actions automatically; the exact boundary is
 *   provider-specific (see each adapter's mapping — e.g. Codex asks at its
 *   own discretion within a workspace-scoped sandbox, Claude auto-accepts
 *   file edits but still asks for everything else).
 * - `never` — never ask; the agent runs fully autonomously with no sandbox.
 * - `connection-default` — a *selectable* sentinel meaning "clear my
 *   session override" — never a resolved/displayed posture. Once cleared,
 *   the effective mode falls through to the engine connection's
 *   configured default, and then to the adapter's own built-in default.
 *
 * Adapters that expose no native approval knob (Ollama, Bedrock, the
 * Station agent runtime) simply never read this field — it has no effect
 * for them, and UI surfaces should render read-only for those providers.
 * An ACP connection has the knob only when Station sets the engine's
 * approval rules at launch (`acpApprovalControl` in
 * `engine-capability-matrix.ts`, #3290).
 */
export type ApprovalMode = 'ask' | 'auto' | 'never' | 'connection-default';

/** Who the provider reports it would use to review eligible escalations. */
export type EngineApprovalReviewer = 'user' | 'automatic' | 'unknown';

export function isEngineApprovalReviewer(
  value: unknown,
): value is EngineApprovalReviewer {
  return value === 'user' || value === 'automatic' || value === 'unknown';
}

export const APPROVAL_MODES: readonly ApprovalMode[] = [
  'ask',
  'auto',
  'never',
  'connection-default',
];

export function isApprovalMode(value: unknown): value is ApprovalMode {
  return (
    typeof value === 'string' &&
    (APPROVAL_MODES as readonly string[]).includes(value)
  );
}

/** A posture an engine runs in: every mode except the `connection-default` sentinel. */
export type ConcreteApprovalMode = Exclude<ApprovalMode, 'connection-default'>;

/**
 * The concrete postures from strictest to broadest: `ask` < `auto` <
 * `never` (full access). The server's compare-and-set
 * (`approval-posture.ts`) and the managed approval ceiling (#4518) both rank
 * by this order. `connection-default` has no place in it: what it means
 * depends on defaults that can change, so a caller resolves it first.
 */
export const APPROVAL_MODE_BREADTH_ORDER: readonly ConcreteApprovalMode[] = [
  'ask',
  'auto',
  'never',
];

export function isConcreteApprovalMode(
  value: unknown,
): value is ConcreteApprovalMode {
  return isApprovalMode(value) && value !== 'connection-default';
}

/** The position of `mode` in {@link APPROVAL_MODE_BREADTH_ORDER}; higher is broader. */
export function approvalModeBreadth(mode: ConcreteApprovalMode): number {
  return APPROVAL_MODE_BREADTH_ORDER.indexOf(mode);
}

/**
 * Reads a validated `approvalMode` out of a `modelOptions` bag, ignoring
 * unrecognized/absent values rather than throwing — callers treat the
 * `undefined` result the same as `'connection-default'`.
 */
export function readApprovalMode(
  modelOptions?: Record<string, unknown>,
): ApprovalMode | undefined {
  const value = modelOptions?.approvalMode;
  return isApprovalMode(value) ? value : undefined;
}

export const PROVIDER_ACP = 'acp';
export const PROVIDER_OLLAMA = 'ollama';
export const PROVIDER_MUSE = 'muse';
/** GitHub Copilot through the Copilot SDK (Feature Preview `copilot-sdk-engine`). */
export const PROVIDER_COPILOT_SDK = 'copilot-sdk';

/**
 * OpenCode as its own engine: it runs saved ACP connection records, over
 * OpenCode 2's own server where verified and over ACP otherwise
 * (`opencode-adapter.ts`). New chats get it only while the
 * `opencode-native-engine` Feature Preview is on; a chat keeps the provider
 * it started with.
 */
export const PROVIDER_OPENCODE = 'opencode';

/**
 * Engines that run saved ACP connection records: `acp` itself, and an
 * engine that drives some of those records its own way (`opencode`). Read it
 * where a behaviour belongs to the ACP connection a session runs on (its
 * folder, its approval control, its agent scoping), never to tell the
 * engines apart.
 */
export const ACP_FAMILY_ENGINE_IDS: readonly string[] = [
  PROVIDER_ACP,
  PROVIDER_OPENCODE,
];

/**
 * User-facing approval actions implemented by the Station adapter. Native
 * protocol options alone do not establish a Station grant.
 */
export interface EngineApprovalDecisions {
  once: boolean;
  session: false | 'tool' | 'matching';
  always: boolean;
}

export const ENGINE_APPROVAL_DECISIONS = {
  acp: { once: true, session: 'tool', always: false },
  kiro: { once: true, session: 'tool', always: false },
  bedrock: { once: true, session: false, always: false },
  claude: { once: true, session: 'tool', always: false },
  codex: { once: true, session: 'tool', always: false },
  'copilot-sdk': { once: true, session: false, always: false },
  muse: { once: true, session: 'tool', always: false },
  ollama: { once: false, session: false, always: false },
  // Both transports keep the per-action and session-wide grants Station
  // answers `once` (`opencode-serve-session.ts` `respond`, and the ACP
  // adapter's `approvedTools`/`allApproved` for OpenCode over ACP).
  opencode: { once: true, session: 'tool', always: false },
  'remote-task': { once: false, session: false, always: false },
  'station-agent': { once: true, session: false, always: false },
} as const satisfies Record<string, EngineApprovalDecisions>;

const APPROVAL_DECISIONS_BY_ENGINE = new Map<string, EngineApprovalDecisions>(
  Object.entries(ENGINE_APPROVAL_DECISIONS),
);

const UNDECLARED_APPROVAL_DECISIONS: EngineApprovalDecisions = {
  once: true,
  session: false,
  always: false,
};

/** Older or third-party adapters can still answer the current request. */
export function engineApprovalDecisions(
  engine: string,
): EngineApprovalDecisions {
  return (
    APPROVAL_DECISIONS_BY_ENGINE.get(engine) ?? UNDECLARED_APPROVAL_DECISIONS
  );
}

/** Whether `engine` runs saved ACP connection records ({@link ACP_FAMILY_ENGINE_IDS}). */
export function isAcpFamilyEngine(engine: string | undefined | null): boolean {
  return typeof engine === 'string' && ACP_FAMILY_ENGINE_IDS.includes(engine);
}

/**
 * archive#978 — the per-provider `modelOptions` keys each adapter actually
 * reads and applies (not a wishlist of what a wire channel could carry).
 * Derived directly from each adapter's own `modelOptions` reads, cited here
 * so this table can't silently drift from adapter behavior:
 *
 * - `claude` (`claude-adapter.ts`): `resolvePermissionMode`/
 *   `resolveClaudePermissionMode` read `approvalMode`; `claudeAppliedModelOptions`
 *   reads `effort`/`thinking`/`fastMode`/`autoMode`, all four of which are
 *   diffed against the session's `currentModelOptions` and applied via the
 *   live SDK's `query.applyFlagSettings()` on every turn (`claude-adapter.ts`
 *   ~lines 548-583). Deviation from the plan's guess (`approvalMode`/`effort`/
 *   `thinking` only): `fastMode`/`autoMode` are genuinely read and applied
 *   too (flagSettings.fastMode/disableAutoMode), so they're included.
 * - `codex` (`codex-adapter.ts`/`codex-approval-mode.ts`): `resolveCodexApprovalKnobs`
 *   reads `approvalMode`; `mapReasoningEffort` reads `effort`, falling back to
 *   `reasoningEffort`. `mapServiceTier` sends the exact `serviceTier` at session
 *   start/resume and each turn, falling back to the legacy `fastMode` flag.
 * - `acp` (`acp-adapter.ts`): `modelOptions.mode` is the requested ACP
 *   session mode (station#1945). The adapter applies it from the fresh
 *   session catalog — `setConfigOption` when a `category: "mode"` option
 *   exists, otherwise `session/set_mode`. Display-only
 *   `effectiveModelMetadata` echoes still exist and do not add keys.
 *   #3290: `approvalMode` is not listed because it depends on the
 *   connection, not the provider. On a connection whose approval rules
 *   Station sets at launch (`acpApprovalControl` is `station`, OpenCode
 *   today) the adapter reads it to decide how Station answers the engine's
 *   `session/request_permission` calls, and the server admits it there
 *   (`approvalKnobSupported`). Any other ACP engine decides which calls ask
 *   itself, so the option stays unsupported and the adapter refuses it too.
 *   `modelOptions.effort` is applied through the session's config option
 *   whose `category` is `thought_level`, and only when the fresh session
 *   advertises one; a session without one (Kiro KAS 2.35 advertises none)
 *   refuses it rather than dropping it.
 * - `ollama`/`bedrock`: read only `modelOptions.systemPrompt` — system-prompt
 *   passthrough is explicitly excluded from archive#978's scope, so it is
 *   NOT added to either provider's support list; a caller-supplied
 *   `systemPrompt` is rejected as unsupported for every provider (review r1
 *   HIGH fix — see `unsupportedModelOptionKeys`'s docblock).
 *
 * A provider absent from this map (e.g. `station-agent`, the Station-owned
 * agent relay, out of scope for this table) is treated by
 * `unsupportedModelOptionKeys` as "no known restriction", never "block
 * everything" — callers targeting an unmapped provider are unaffected.
 */
export const PROVIDER_MODEL_OPTION_SUPPORT: Record<string, readonly string[]> =
  {
    [PROVIDER_CLAUDE]: [
      'approvalMode',
      'effort',
      'thinking',
      'fastMode',
      'autoMode',
    ],
    [PROVIDER_CODEX]: [
      'approvalMode',
      'effort',
      'reasoningEffort',
      'fastMode',
      'serviceTier',
    ],
    [PROVIDER_ACP]: ['mode', 'effort'],
    // `opencode-adapter.ts` reads `approvalMode` (OpenCode's approval rules
    // are always Station's to set) and `mode` (the OpenCode agent), and over
    // ACP hands `effort` to the inner ACP adapter, which applies it as above.
    // A session with `effort` runs over ACP rather than natively, where it
    // could not be honoured (`OPENCODE_NATIVE_UNSUPPORTED_SETTING`).
    [PROVIDER_OPENCODE]: ['approvalMode', 'mode', 'effort'],
    [PROVIDER_OLLAMA]: [],
    [PROVIDER_BEDROCK]: [],
    // #2452: `muse-adapter.ts` reads `approvalMode` (`readApprovalMode`) at
    // session start and on every turn, and a `muse serve` session applies it
    // (`museServeApprovalPlan`: MSP approval mode + host sandbox posture). A
    // session on the `muse exec` fallback cannot: it runs `--approval-mode
    // never` in muse's sandbox, and reports `approvalMode: 'auto'` as what
    // applied, beside a `muse-serve-unavailable` warning.
    // `effort` is read by `readMuseReasoningEffort` at start and on every
    // turn and sent as the turn's tier: `turn/start.reasoningEffort` on serve,
    // `--reasoning-effort` on exec. Station's effort words are all Muse tiers
    // (`none|minimal|low|medium|high|xhigh|max|ultra`), so it maps by
    // identity; a value outside that set is refused, never coerced. Nothing
    // else in `modelOptions` is read, so nothing else is listed.
    [PROVIDER_MUSE]: ['approvalMode', 'effort'],
    // `copilot-sdk-adapter.ts` reads `approvalMode` at session start and
    // answers each permission request with it (`copilot-sdk-approval.ts`).
    [PROVIDER_COPILOT_SDK]: ['approvalMode'],
  };

/**
 * Keys in `modelOptions` the given provider's adapter does not read/apply —
 * everything not in `PROVIDER_MODEL_OPTION_SUPPORT[provider]`. A provider
 * absent from the map returns an empty array (no restriction known), never
 * "every key" — see the map's docblock.
 *
 * archive#978: this is unconditional, with NO
 * scope-exempt keys — an exemption of `systemPrompt`
 * (so `OrchestrationService.runConnectionSmoke`'s internal
 * connectivity-check `startSession`, which sets `modelOptions.systemPrompt`,
 * would keep working) applied to every caller of this
 * function, not just the internal one: `ollama`/`bedrock` genuinely read
 * and apply `modelOptions.systemPrompt` as the session's system prompt and
 * are reachable as ordinary Engine connections (`station chat
 * --connection=<id>`, and the CLI's unfiltered `--model-option key=value`
 * escape hatch), so it reopened exactly the out-of-scope "system-prompt
 * passthrough" capability the plan excludes — a client could silently
 * override an Engine connection's configured system prompt for a turn.
 * `runConnectionSmoke` now bypasses this check via a service-internal-only
 * flag no HTTP route can set (`orchestration-service.ts`'s
 * `dispatchWithReceipt`/`dispatch` `internal.skipModelOptionSupportCheck`),
 * so this function itself needs no exemption for any key, for any caller.
 */
/**
 * Providers deliberately exempt from the support table, listed rather than
 * inferred from absence (archive#2839).
 *
 * `station-agent` is the Station-owned agent relay: it forwards to `/chat`,
 * which owns its own option handling, so the table has nothing to say about
 * it. That exemption is real — but it used to be expressed as *absence* from
 * `PROVIDER_MODEL_OPTION_SUPPORT`, which made "unlisted" mean "unrestricted".
 * A newly added provider then inherited no restriction at all until someone
 * remembered to add it, and the failure was silent in the permissive
 * direction. Naming the exemption turns "remembered to add it" into "had to
 * opt out of it".
 */
export const MODEL_OPTION_UNRESTRICTED_PROVIDERS: readonly string[] = [
  'station-agent',
];

export function unsupportedModelOptionKeys(
  provider: EngineId,
  modelOptions?: Record<string, unknown>,
): string[] {
  if (!modelOptions) return [];
  const supported = PROVIDER_MODEL_OPTION_SUPPORT[provider];
  if (supported) {
    return Object.keys(modelOptions).filter((key) => !supported.includes(key));
  }
  if (MODEL_OPTION_UNRESTRICTED_PROVIDERS.includes(provider)) return [];
  // Fail closed. A provider in neither list has declared no supported option,
  // so every key is unsupported: an adapter that reads `modelOptions` before
  // anyone declares what it honours must not silently receive them.
  return Object.keys(modelOptions);
}

/**
 * Canonical 400 wording for an unsupported `modelOptions` key — used
 * identically by the orchestration command intake (chat/runtime sessions)
 * and the delegation service so a caller sees the same shape regardless of
 * path (archive#978 AC4).
 */
export function unsupportedModelOptionError(
  provider: EngineId,
  key: string,
  targetLabel: string,
): string {
  return `Unsupported option '${key}' for ${provider} target '${targetLabel}'`;
}

/**
 * `RuntimeWarningEvent.code` published when a mid-session escalation to
 * `'never'` (Claude's `bypassPermissions`) is rejected because the live
 * process wasn't spawned with the SDK's required
 * `allowDangerouslySkipPermissions` flag. Shared between the Claude adapter
 * (which publishes it) and the UI's orchestration event handling (which
 * reverts the session's displayed approval mode so the chip never shows a
 * posture that didn't actually apply) — see claude-adapter.ts and
 * src-ui/src/hooks/orchestration/turnHandlers.ts.
 */
export const APPROVAL_ESCALATION_REQUIRES_RESTART_CODE =
  'approval-escalation-requires-restart';

/**
 * #3290: `RuntimeWarningEvent.code` published when Station could not move an
 * ACP engine (OpenCode) onto the launch rules a picked approval mode needs.
 * The session kept its engine process and its posture (`details.
 * appliedApprovalMode`, absent while the engine's own settings decide);
 * `details.requestedApprovalMode` names the mode that did not apply. The
 * same turn's `turn.started` metadata carries `approvalTakeoverFailed:
 * true`, so the composer chip does not show the pick as applied.
 */
export const ACP_APPROVAL_TAKEOVER_FAILED_CODE = 'acp-approval-takeover-failed';

/**
 * `RuntimeWarningEvent.code` an engine session publishes after it rewound
 * its context in place to before a turn (`rewindSession`): those turns stay
 * in the transcript but are hidden from the engine. `details.beforeTurnId`
 * names the chosen turn, `details.hiddenTurnIds` every turn it hid (the
 * chosen one included), and `details.affectedFileCount` how many files the
 * engine said it restored, when it said.
 */
export const ACP_SESSION_REWOUND_CODE = 'acp.session-rewound';

/**
 * `RuntimeWarningEvent.code` an engine session publishes when a rewind that
 * outlived its deadline was applied by the engine after a later turn started:
 * the transcript cannot say which turns the engine now hides, so none is
 * marked rewound. `details.beforeTurnId` names the rewind's chosen turn. (A
 * late rewind with no turn since is published as `ACP_SESSION_REWOUND_CODE`.)
 */
export const ACP_SESSION_REWOUND_LATE_CODE = 'acp.session-rewound-late';

/** Bound on the restored paths a rewind outcome carries; the count is exact. */
export const SESSION_REWIND_AFFECTED_PATHS_MAX = 50;

/**
 * Why a rewind was refused before anything reached the engine.
 * - `unsupported`: this session's engine declared no in-place rewind.
 * - `not-live`: no engine process holds this session now.
 * - `turn-running`: a turn is running; stop it first.
 * - `send-preparing`: a message is being sent and its turn is not running
 *   yet; try again once it is.
 * - `rewind-pending`: an earlier rewind is still with the engine (on time,
 *   or past its deadline and not yet answered).
 * - `unknown-turn`: the engine never reported an id for that turn in this
 *   process (an older turn, one from before a restart, one Station no
 *   longer keeps, or one an earlier rewind already hid).
 */
export type SessionRewindRefusalReason =
  | 'unsupported'
  | 'not-live'
  | 'turn-running'
  | 'send-preparing'
  | 'rewind-pending'
  | 'unknown-turn';

/**
 * The outcome of rewinding a live session's engine context to before a
 * turn. `rewound.affectedFiles` is present only when the engine reported
 * which files it restored (`paths` is at most
 * {@link SESSION_REWIND_AFFECTED_PATHS_MAX}; `count` is the engine's).
 * `failed` is the engine's own refusal or error.
 */
export type SessionRewindOutcome =
  | {
      kind: 'rewound';
      beforeTurnId: string;
      hiddenTurnIds: string[];
      affectedFiles?: { count: number; paths: string[] };
    }
  | { kind: 'refused'; reason: SessionRewindRefusalReason }
  | { kind: 'failed'; message: string };

/**
 * A session's continuity as its live engine process declared it. `live:
 * false` means no engine process holds the session, so nothing is offered.
 */
export interface SessionLiveContinuity {
  live: boolean;
  rewind: 'in-place' | 'none';
  fork: 'native' | 'none';
}

/**
 * `RuntimeWarningEvent.code` an ACP engine session publishes when the
 * Station agent it was started for could not be applied to the engine, so
 * the engine runs its own default agent instead.
 */
export const ACP_AGENT_PROJECTION_UNAPPLIED_CODE =
  'acp.agent-projection-unapplied';

/**
 * `RuntimeWarningEvent.code` an ACP session publishes when the engine could
 * not reload the stored conversation and Station started a new engine
 * session in its place, deliberately and only where a reviewed engine row
 * says the engine cannot reload it otherwise. The conversation's history
 * stays in Station; the engine no longer has it.
 */
export const ACP_SESSION_STARTED_FRESH_CODE = 'acp.session-started-fresh';

/** A provider explicitly disproved the exact native binding being resumed. */
export const ENGINE_SESSION_BINDING_DEAD_CODE = 'engine-session-binding-dead';

/**
 * `runtime.error` code for a turn whose engine process was killed because its
 * workload scope exhausted its memory budget. The evidence is the kernel's own
 * `oom_kill` count in the engine scope's `memory.events`, read before the
 * scope is stopped: the engine exited by SIGKILL and the scope recorded an
 * OOM kill that was not already reported as a command kill, or systemd
 * reported the scope `oom-kill` (`childWorkloadMemoryExhausted` in
 * `@kontourai/station-shared/child-workload`). A signal alone, or an unknown
 * count, is never enough. `details.workload` carries `result`,
 * `memoryPeakBytes`, `memoryMaxBytes`, `oomKills` and `unreportedOomKills`
 * when observed. Published by the Codex adapter today; the conversation is then
 * continued with a Station recovery note.
 */
export const ENGINE_MEMORY_EXHAUSTED_CODE = 'engine-memory-exhausted';

/**
 * Before #4257 the Codex adapter published a memory kill as a
 * `codex-turn-orphaned` `runtime.error` whose message began with this
 * sentence. Stored failures keep that shape.
 */
const LEGACY_CODEX_MEMORY_KILL_PREFIX =
  'Codex was killed because memory was exhausted.';

/**
 * Whether a `runtime.error` reports an engine memory kill: today's
 * {@link ENGINE_MEMORY_EXHAUSTED_CODE}, or the shape stored before #4257.
 */
export function isEngineMemoryExhaustedFailure(failure: {
  readonly code?: unknown;
  readonly message?: unknown;
}): boolean {
  return (
    failure.code === ENGINE_MEMORY_EXHAUSTED_CODE ||
    (failure.code === 'codex-turn-orphaned' &&
      typeof failure.message === 'string' &&
      failure.message.trimStart().startsWith(LEGACY_CODEX_MEMORY_KILL_PREFIX))
  );
}

/** The last raw error decides whether a turn can be continued. */
export function lastRuntimeError<T extends { readonly method?: unknown }>(
  events: readonly T[],
): T | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.method === 'runtime.error') return event;
  }
  return undefined;
}

/**
 * `runtime.warning` code: the kernel OOM killer killed a process inside an
 * engine's workload scope (normally a command the engine started) while the
 * engine kept running. `details` carries `newKills`, `oomKills` and
 * `memoryMaxBytes`. Which command it was is not known to Station; the engine
 * reports that command's own failure.
 */
export const WORKLOAD_COMMAND_OOM_KILLED_CODE = 'workload-command-oom-killed';

/**
 * #5113: `runtime.warning` codes for an engine's own workload scope entering
 * and leaving near-cap memory pressure. `details` carries
 * `workingSetBytes`, `memoryMaxBytes` and `thresholdPercent`. The engine is
 * told the same transition in its turn.
 */
export const WORKLOAD_MEMORY_PRESSURE_CODE = 'workload-memory-pressure';
export const WORKLOAD_MEMORY_PRESSURE_CLEARED_CODE =
  'workload-memory-pressure-cleared';

/**
 * A provider reported a failed query/turn without disproving its native binding.
 * This is not a completed turn, a retry instruction, or a resumability claim.
 */
export const ENGINE_TURN_FAILED_CODE = 'engine-turn-failed';

/**
 * #2269: `runtime.error` codes for a Muse turn that a Station-owned deadline
 * ended — a full idle window with no verified activity and no tool reported running,
 * or the turn budget a server-owned caller declared. Neither reports an
 * engine or connection failure. Published by the Muse adapter; the UI reads
 * them so its copy names the deadline instead of guessing at a cause.
 * `muse-turn-timeout` predates #2269 and keeps its string for existing
 * attribution.
 */
export const MUSE_TURN_IDLE_TIMEOUT_CODE = 'muse-turn-idle-timeout';
export const MUSE_TURN_TOTAL_TIMEOUT_CODE = 'muse-turn-timeout';

/**
 * #2300: `runtime.warning` code for a Muse child that Station's
 * lingering-child reap stopped AFTER its turn had already ended, while
 * background work the turn launched may still have been running in it (the
 * turn closed that work's rows as unresolved). Stopping the child ends that work, so the reap is
 * announced rather than done silently. A warning, not an error: the turn's
 * own outcome was already published and is not changed by it.
 */
export const MUSE_LINGERING_CHILD_REAPED_CODE = 'muse-lingering-child-reaped';

/**
 * #2300: `runtime.warning` code for a Muse turn held open for background
 * work (see the Muse adapter) that ended without muse delivering the
 * result: its follow-up run ended without completing, the process exited
 * first, or a declared turn budget expired. The turn itself still closes
 * with `turn.completed` — never `runtime.error`, whose "Send again" would
 * re-launch the work — so this warning is where the terminal, reason, or
 * exit code is recorded. It is persisted in the session's event log (the
 * session diagnostics log shows it) and toasted live; the transcript does
 * not render it.
 */
export const MUSE_HELD_TURN_UNFINISHED_CODE = 'muse-held-turn-unfinished';

/**
 * #2300: refusal code for a Muse send that arrived while the previous
 * turn had already ended but its `muse exec` process had not yet exited,
 * and did not exit within the adapter's short wait. The previous process
 * still owns the session's `--session-id`, so the send is refused rather
 * than run concurrently — retryable, because that process is only exiting:
 * the same send succeeds once it is gone (or once Station's idle reap stops
 * a process that lingers). Used ONLY while Station has not already tried to
 * stop that process and failed to confirm it; a slot held by such a process
 * frees itself on no schedule, so that send is refused definitively instead
 * (no code; stop the session to recover).
 */
export const MUSE_TURN_SLOT_RELEASING_CODE = 'muse_turn_slot_releasing';

/**
 * #2452: `runtime.warning` code for a Muse (`muse serve`) approval nobody
 * answered within Station's approval deadline. `muse serve` never times an
 * unanswered approval out on its own (probed for 360 s), so Station declines
 * it (`approval/decide` `abort`, with feedback the model reads) and resolves
 * the request `expired`. The turn, or the subagent that asked, continues.
 */
export const MUSE_APPROVAL_EXPIRED_CODE = 'muse-approval-expired';

/**
 * #2452: `runtime.warning` code for a Muse approval answer (the user's, or a
 * session grant's) that `muse serve` would not admit, even after one retry
 * from `approval/listPending`. The request stays bounded: Station escalates
 * (stops the child or interrupts the turn, then ends the host) if muse does
 * not settle it.
 */
export const MUSE_APPROVAL_DECIDE_FAILED_CODE = 'muse-approval-decide-failed';

/**
 * #2452: `runtime.warning` code for a Muse session that runs on the `muse
 * exec` fallback because `muse serve` could not be used (no such subcommand,
 * a failed handshake, or a protocol schema that is neither verified nor
 * shown, by the binary's own schema export, to declare what Station uses).
 * On that path no approval can reach Station: tools run under `--approval-mode
 * never`, whatever approval mode was requested.
 */
export const MUSE_SERVE_UNAVAILABLE_CODE = 'muse-serve-unavailable';

/**
 * #2452: `runtime.warning` code for a `muse serve` session whose host did not
 * apply a requested approval mode (`session/setApprovalMode` answered with a
 * different `effectiveMode`). The turn that needed the mode is refused, never
 * run under the mode muse kept.
 */
export const MUSE_APPROVAL_MODE_NOT_APPLIED_CODE =
  'muse-approval-mode-not-applied';

/**
 * #2452: `runtime.error` code for a `muse serve` turn the host process ended
 * by exiting (it is respawned, and the session resumed, on the next send).
 */
export const MUSE_SERVE_HOST_EXITED_CODE = 'muse-serve-host-exited';

/**
 * #2452: `runtime.warning` code for a stopped `muse serve` session whose
 * host process Station could not confirm stopped. The session is torn down
 * (`session.exited` is published); the process stays in Station's
 * owned-process registry so the next startup's sweep can reap it.
 */
export const MUSE_SERVE_STOP_UNCONFIRMED_CODE = 'muse-serve-stop-unconfirmed';

/**
 * `runtime.warning` code for a `muse serve` turn whose model call muse is
 * retrying (`turn/retryScheduled`, `turn/modelRetryScheduled`): the attempt
 * failed and muse scheduled another. The turn is still running; this is
 * not its outcome. `details` carries the attempt numbers and the delay.
 */
export const MUSE_MODEL_RETRY_SCHEDULED_CODE = 'muse-model-retry-scheduled';

/**
 * `runtime.warning` code for a `muse serve` session whose standing model the
 * provider muse now uses cannot serve (`session/modelRouteUnserved`). Muse
 * keeps the selection; turns on it fail until another model is chosen.
 */
export const MUSE_MODEL_ROUTE_UNSERVED_CODE = 'muse-model-route-unserved';

/**
 * `runtime.warning` code for a `muse serve` session on a host that reports it
 * cannot enforce its sandbox (`initialize.sandboxAvailability:
 * 'unavailable'`). Postures that rely on that sandbox run tools uncontained;
 * `details.reason` is muse's own reason when it sent one.
 */
export const MUSE_SANDBOX_UNAVAILABLE_CODE = 'muse-sandbox-unavailable';

/**
 * `runtime.warning` code, once per session, for a `muse serve` host whose MSP
 * stable-schema fingerprint is not one Station was verified against, but
 * whose own exported schema still declares every method, notification and
 * member Station uses, so the session runs on serve. `details.fingerprint`
 * names the schema and `details.museVersion` the host's version. Structure
 * is checked, meaning is not.
 */
export const MUSE_SERVE_SCHEMA_UNVERIFIED_COMPATIBLE_CODE =
  'muse-serve-schema-unverified-compatible';

/**
 * #2324: refusal code for a send that arrived while the engine is running a
 * turn it opened on its own (a provider-triggered turn, see
 * `PROVIDER_TURN_TRIGGER`). Accepting it would fold the message into a reply
 * the user did not ask for. Retryable: the same send succeeds once that turn
 * closes, so clients keep it queued and send it then. Also the code of a send
 * refused while the engine rewinds its context in place (`rewindSession`):
 * the same busy-until-it-ends refusal, with its own message.
 */
export const PROVIDER_TURN_IN_PROGRESS_CODE = 'provider_turn_in_progress';

/**
 * Refusal code for a send that waited for its session's engine start (for
 * an ACP session, reattaching to a stored native session) and the start had
 * still not finished within the adapter's wait. Retryable: the same send
 * succeeds once the session is ready, so clients keep it queued.
 */
export const PROVIDER_SESSION_STARTING_CODE = 'provider_session_starting';

/**
 * An engine answered that it needs its user to sign in (the ACP
 * `auth_required` error) before it would open a session or run a prompt.
 * Kind `auth`: not retryable until the user signs in with the engine.
 */
export const ENGINE_SIGN_IN_REQUIRED_CODE = 'engine-sign-in-required';

/**
 * A start asked for a credential profile other than `default` on a connection
 * whose engine sign-in Station owns (the Kiro bundle). Station keeps one
 * sign-in per such connection, under its default profile, so the start is
 * refused before anything is launched rather than answered with another
 * profile's token.
 */
export const ENGINE_CREDENTIAL_PROFILE_UNSUPPORTED_CODE =
  'engine-credential-profile-unsupported';

/**
 * Refusal code for a send whose session's engine start failed while the send
 * waited for it. Nothing was sent. Kept, not dropped: the client keeps the
 * message queued with the reason and a Retry, and does not retry on its own.
 */
export const PROVIDER_SESSION_START_FAILED_CODE =
  'provider_session_start_failed';

/**
 * Refusal code for a send whose idempotency key (`clientTurnId`) another
 * in-flight attempt still holds, or released without sending. Nothing new
 * was sent. Retryable with the same key: clients keep the message queued and
 * re-send it.
 */
export const CLIENT_TURN_IN_FLIGHT_CODE = 'client_turn_in_flight';
/** The key already names a different submitted intent. No turn was accepted. */
export const CLIENT_TURN_INPUT_CONFLICT_CODE = 'client_turn_input_conflict';

/** A steer request with this refusal did not acquire a new input claim. */
export const INBOX_KEY_CONFLICT_CODE = 'inbox_key_conflict';

export function errorCodeOf(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}

export function isSteerConflictCode(code: unknown): boolean {
  return (
    code === CLIENT_TURN_INPUT_CONFLICT_CODE || code === INBOX_KEY_CONFLICT_CODE
  );
}

/** This keyed input cannot be represented completely by the supported digest. */
export const CLIENT_TURN_INPUT_UNSUPPORTED_CODE =
  'client_turn_input_unsupported';

/**
 * A send refused before any engine effect because the bound engine cannot
 * take the attached input (an ACP engine whose `initialize` handshake did not
 * advertise `promptCapabilities.image`, or a file the engine only accepts as
 * an image). Deterministic, NOT retryable: the same send with the same
 * attachments is refused the same way, so clients must not offer a blind
 * retry — the user has to remove the attachments or pick another engine.
 */
export const ATTACHMENT_INPUT_UNSUPPORTED_CODE = 'attachment_input_unsupported';
/** A file wasn't added: the computer Station runs on is almost full. */
export const ATTACHMENT_DISK_LOW_CODE = 'attachment_disk_low';
/** A file wasn't added: this Station has a limit for files, and it is reached. */
export const ATTACHMENT_LIMIT_REACHED_CODE = 'attachment_limit_reached';

/**
 * #3290: a start or send refused because Station cannot apply its approval
 * mode to the ACP engine: the engine's resolved rules (the user's or an
 * organisation's configuration, or the binary itself) override Station's, or
 * the chat runs an agent Station does not govern. Deterministic, NOT
 * retryable: the same send is refused until that configuration or the
 * chat's mode changes, so clients name that next step instead of a retry.
 */
export const ACP_APPROVAL_GOVERNANCE_REFUSED_CODE =
  'acp_approval_governance_refused';

/**
 * Whether Station owns an orchestration session or only follows it.
 *
 * Older persisted sessions omit this field and are treated as station-owned
 * when projected into orchestration read models.
 */
export type SessionControlMode = 'station-owned' | 'read-only-attached';

/**
 * Stable, non-path metadata for a session followed from an external source.
 * Provider-specific discovery details remain outside the orchestration
 * contract so a source cannot leak local filesystem paths through APIs.
 */
/** An opaque source-owned configuration identity; it is not a path or credential. */
export interface ProviderSessionSourceAffinity {
  kind: string;
  ref: string;
}

/** A provider position backed by a completed-turn observation. */
export interface ProviderSessionContinuationBoundary {
  kind: 'completed-turn';
  providerTurnId: string;
  observedEventId: string;
}

export interface AttachedSessionSourceMetadata {
  kind: string;
  affinity?: ProviderSessionSourceAffinity;
  completedBoundary?: ProviderSessionContinuationBoundary;
  externalSessionId: string;
  revision?: string;
  /**
   * The newest write the source reported for this session (to the nearest
   * 30 seconds), including writes that produce no event. Read by
   * `attachedSourceActivity`.
   */
  lastWriteAt?: string;
}

// ── #895 wave A: per-agent capability delivery (agent-engine-unification.md §3.2/§5/§6.2) ──

/**
 * A Station tool server resolved for delivery to an external engine.
 * Never carries an environment. Ordinary environment-bearing servers are
 * withheld. A Station-hosted plugin gateway supplies only an identifier
 * and a tool selection here. Its adapter obtains credentials separately.
 */
export interface ResolvedAgentToolServer {
  /** Deliver through Station. No executable, environment or credential in this record. */
  pluginGateway?: true;
  /** Station tool-server id (`ToolDef.id`, kind 'mcp'). */
  id: string;
  /** Added solely by the coordinator designation, not authored by the Agent or Project. */
  coordinatorDerived?: true;
  coordinatorGeneration?: number;
  /**
   * #6067: Station Control added by the session's Station tools record, not
   * authored by the Agent or Project. Always carries `allowedTools`, and an
   * adapter that cannot hold the engine to that list delivers nothing.
   */
  stationDefault?: true;
  displayName?: string;
  transport?: 'stdio' | 'sse' | 'streamable-http';
  command?: string;
  args?: string[];
  endpoint?: string;
  /** Station verified this Agent's saved review against the delivered source instance. */
  wildcardReviewed?: true;
  /** Exact MCP names selected for this server; absent means all. */
  allowedTools?: string[];
  disabledTools?: string[];
  toolNames?: string[];
}

export interface ResolvedAgentSkill {
  /** Station skill id. */
  id: string;
  /** Absolute path of the installed skill directory (contains SKILL.md). */
  dir: string;
}

/**
 * The resolved agent definition a session runs as. Resolution happens once in
 * the orchestration layer; adapters provision from this field FIRST and fall
 * back to connection-level engine defaults only when a field is `undefined`
 * (never authored on the agent). An authored empty array is authoritative:
 * it disables the connection default for that capability.
 */
export interface ResolvedAgentDefinition {
  /** Real on-disk agent slug — never a synthetic `__agent:`/`__acp:` id. */
  slug: string;
  toolServers?: ResolvedAgentToolServer[];
  toolServerMode?: 'add' | 'replace';
  toolServerLoading?: 'on-demand' | 'always';
  skills?: ResolvedAgentSkill[];
  /**
   * #895 wave B: the agent's authored prompt for delivery to an external
   * engine. Only attached when the spec's `prompt` is non-empty after
   * trimming — an empty/whitespace prompt is UNAUTHORED for delivery
   * purposes (external-agent records default it to ''), unlike the
   * authored-empty-array rule for toolServers/skills.
   */
  systemPrompt?: string;
  /**
   * Station-owned orchestration instructions composed for this session from
   * the station-control tools it is actually offered. Delivered alongside —
   * never in place of — the authored `systemPrompt`, and reported under
   * `SessionCapabilityDeliveryMetadata.stationInstructions`, so it never
   * reads as Agent-authored text.
   */
  stationInstructions?: string;
  /**
   * Fix (external autoApprove parity): the agent's authored `tools.autoApprove` patterns
   * (`AgentTools.autoApprove`), carried through to external-engine adapters
   * so their tool-permission gates (Claude's `canUseTool`, ACP's
   * `session/request_permission`) can auto-approve a matching tool call
   * the same way Station's own engine already does via
   * `isAutoApproved`/`agent-hooks.ts`. Unlike `toolServers`/`skills`/
   * `systemPrompt` above, this is never delivered TO the engine — it is
   * consumed entirely Station-side as a gate in front of Station's
   * `ApprovalRegistry` — so it carries no delivery-channel/receipt
   * machinery and is attached whenever the spec authors it (including an
   * authored empty array, which simply means "no shortcuts").
   */
  autoApprove?: string[];
  askBeforeUse?: string[];
  /**
   * #90 D14: `false` when the agent's operator switched the built-in browser
   * tools (`station-browser`) off. Absent means the engine's default: an
   * adapter with bound in-process delivery (Claude) serves them.
   */
  browserTools?: boolean;
  // Later waves (additive): model preferences.
}

export type CapabilityDeliveryCapability =
  | 'toolServers'
  | 'skills'
  | 'systemPrompt';

/** Receipt id for the (single, unnamed) agent prompt — receipts never carry prompt text. */
export const SYSTEM_PROMPT_CAPABILITY_ID = 'agent-prompt';

export type CapabilityUndeliveredReason =
  | 'not-found' // id resolved to nothing (tool server or skill)
  | 'disabled' // configured tool server withheld by its lifecycle state
  | 'secret-boundary-env' // env-bearing tool server excluded at resolution
  | 'engine-unsupported' // agent authored it; this engine has no channel this wave
  | 'unsupported-transport' // channel-stage: ACP stdio-only passthrough
  | 'binary-not-found' // channel-stage: command missing on PATH
  | 'materialization-skipped' // channel-stage: skills copy skipped (detail carries the module's reason)
  | 'global-config-target-refused' // channel-stage: workspace materialization target resolves into the user's global engine config (agent-engine-unification.md §6.1 hard guard)
  | 'engine-capability-absent' // channel-stage: the connected engine's live handshake did not advertise the capability this delivery mechanism requires (archive#1684: an ACP CLI with no `mcpCapabilities.http`) — distinct from 'engine-unsupported', which is a static property of the engine CLASS
  | 'delivery-failed'; // channel-stage: unexpected resolution/materialization error

export interface CapabilityUndelivered {
  capability: CapabilityDeliveryCapability;
  id?: string;
  reason: CapabilityUndeliveredReason;
  detail?: string;
}

export interface CapabilityDeliveryChannelReport {
  /** 'agent' when the agent's authored field drove delivery; 'connection-default' otherwise. */
  source: 'agent' | 'connection-default';
  requested: string[];
  /** Filled by the delivering adapter in `session.configured` once the channel outcome is known. */
  delivered?: string[];
  /**
   * Ids Station added on its OWN account, delivered without anyone having
   * requested them (archive#1547 AC5: the credential-free `station-docs`
   * server on an engine that can never run the built-in assistant).
   *
   * A separate field rather than an extra entry in `requested` or a third
   * `source` value, because `source` and `requested` answer a question this
   * does not: whether the AGENT authored the capability, or the connection
   * defaulted it. Folding a Station grant into either would make one label
   * carry two facts — a session would read as though the agent asked for a
   * server it never mentioned, and the authored-vs-default distinction
   * `#895` wave A exists to record would blur on exactly the sessions where
   * a runtime grant is present. Every id here is also in `delivered`; this
   * names which of them nobody asked for.
   */
  runtimeProvided?: string[];
  undelivered: CapabilityUndelivered[];
  /**
   * Present only on the systemPrompt report when the prompt was NOT
   * delivered on the engine's system-prompt channel but is scheduled for
   * delivery as first-turn instructions (the `instructionsInFirstTurn`
   * capability row): the orchestration sendTurn choke point composes the
   * pending `firstTurnInstructions` into the conversation's first turn.
   * Absent means the ordinary channel semantics apply.
   */
  channel?: 'first-turn';
  /**
   * The pending authored prompt for first-turn composition. Server-owned
   * (reserved metadata key — a public caller can never forge it), present
   * only alongside `channel: 'first-turn'` and only until the conversation's
   * first turn composes it.
   */
  firstTurnInstructions?: string;
}

/**
 * Receipt for Station-owned orchestration instructions. `sections` lists the
 * composed section ids; `digest` identifies the exact text. `channel` is how
 * the text travels. A `none` channel records why Station withheld composition.
 * `delivered` records the channel-stage outcome when known.
 */
export interface StationInstructionsReceipt {
  version: 1;
  sections: string[];
  digest?: string;
  channel: 'system-prompt-append' | 'first-turn' | 'none';
  /** UTF-8 size of the channel text, including first-turn wrappers. */
  bytes?: number;
  appendText?: string;
  firstTurnText?: string;
  reason?: 'agent-disabled' | 'opencode-assurance-unavailable';
  delivered?: boolean;
}

/**
 * Session configuration receipt for capability delivery, carried in
 * `session.started`/`session.configured` event metadata under
 * `SESSION_CAPABILITY_DELIVERY_METADATA_KEY`. Server-owned: the orchestration
 * layer strips any client-supplied value of this key before dispatch.
 */
export interface SessionCapabilityDeliveryMetadata {
  agentSlug?: string;
  toolServers?: CapabilityDeliveryChannelReport;
  skills?: CapabilityDeliveryChannelReport;
  systemPrompt?: CapabilityDeliveryChannelReport;
  /** Receipt for Station-owned orchestration instructions (see `StationInstructionsReceipt`). */
  stationInstructions?: StationInstructionsReceipt;
  /**
   * #6067: the Station tools the resolver handed this start, or the one
   * reason it handed none. Recorded only while the Station-wide switch is on,
   * or for a conversation whose start recorded Station tools; otherwise
   * absent, so a start with the switch off carries what it did before.
   */
  stationTools?: ChatStationToolsReceipt;
  /** Server-owned statement of the pre-tool seam actually reached by this session. */
  toolPolicy?: {
    coverage: 'partial';
    permissionHook: 'requestPermission';
    evidence: 'sharedStagedPolicy';
    toolIdentity: 'self-reported';
    limitation: string;
  };
  /**
   * Agent settings augment slice B: present when this engine-bound agent
   * (`AgentSpec.execution.agentConnectionId` set) authored the
   * Station-engine `AgentSpec.model` field while leaving
   * `execution.modelId` — the field an engine-bound agent's model
   * selection actually reads — unset (or blank). `model` is read only
   * for a Station-engine (unbound) agent, so authoring it here is a
   * silent no-op: the session still starts, on whatever model the engine
   * defaults to. A read-only disclosure, never a refusal; names the field
   * that actually applies.
   */
  modelFieldWarning?: string;
}

export interface ProviderSessionStartInput {
  threadId: string;
  provider: EngineId;
  cwd?: string;
  /**
   * archive#1174: true when `cwd` was NOT resolved from an explicit
   * caller-supplied directory or a project's own `workingDirectory` —
   * i.e. `orchestration-service.ts`'s `resolveStartSessionCwd` fell through
   * to its home-directory default (or, on a degenerate host where even that
   * is unavailable, left `cwd` unset) because there was no real
   * project/user cwd to bind the session to. Adapters that materialize
   * content into `<cwd>/...` (Claude's skills materialization,
   * agent-engine-unification.md §6.1) use this to distinguish a session
   * that merely HAPPENS to sit at $HOME (this flag) from one legitimately
   * bound there by a project or an explicit caller cwd (flag absent) — the
   * former must never be treated as a real workspace target for a
   * workspace-overlay channel. Absent/false preserves every existing
   * resolution path byte-for-byte; only `resolveStartSessionCwd` sets it.
   */
  cwdDefaulted?: boolean;
  modelId?: string;
  modelOptions?: Record<string, unknown>;
  resumeCursor?: unknown;
  workspaceIsolation?: WorkspaceIsolationConfig;
  /**
   * Refuse a different native thread instead of silently starting fresh.
   * Requires an adapter declaring continuity.resumeIdentity; a queued prompt
   * or locally retained cursor is not proof that the provider matched it.
   */
  requireNativeResumeIdentity?: true;
  /** Server-owned opaque binding copied from the prior native activation. */
  nativeResumeBindingKey?: string;
  /**
   * Server-owned independent-review policy. Public orchestration commands
   * omit this field. Supporting Adapters must enforce it at their native
   * process sandbox boundary; a detached worktree alone is not read-only.
   */
  reviewIsolation?: {
    workspaceAccess: 'read-only';
    requestId: string;
    reviewerId: string;
  };
  /**
   * #2493: server-derived confinement for this spawn. Public orchestration
   * commands omit this field; absent is `workspace`.
   */
  confinement?: StationConfinement;
  /**
   * #2494: server-resolved confinement mechanism for this spawn, present only
   * when one is engaged. Public orchestration commands omit this field. The
   * adapter that engages the mechanism observes the started process and
   * stamps `STATION_CONFINEMENT_RECORD_METADATA_KEY` on `session.started`.
   */
  confinementPlan?: ConfinementPlan;
  metadata?: Record<string, unknown>;
  /**
   * Server-only opaque app-home selector for a single provider spawn. It is
   * intentionally separate from `metadata`: adapters must never copy it into
   * canonical events, receipts, telemetry, or runtime rows.
   */
  credentialProfileRef?: string;
  /**
   * Server-only precondition: the credential selection a foreground first send
   * was shown (`ExecutionTarget.expectedCredential`), carried down to the place
   * an adapter selects its credential and launch environment so it is judged
   * against the same read the spawn is built from. It can only refuse a start
   * (`execution_credential_changed`, before anything launches); it never
   * selects a credential. Public orchestration commands omit it, and the
   * orchestration service removes any value a caller supplies. Never copied
   * into events, receipts or telemetry.
   */
  expectedCredential?: {
    /** The saved account the caller signed in to, or `null` for the default one. */
    profileRef: string | null;
    /** For the default account: the opaque namespace name the caller was shown. */
    namespace?: string;
  };
  /** Keep the provider transcript resumable across Station restarts. */
  persistSession?: boolean;
  signal?: AbortSignal;
  /**
   * #895: resolved agent definition for a session started as a known on-disk
   * agent. Absent for synthetic (`__agent:`/`__acp:`) or agent-less sessions —
   * adapters then use their connection-level engine defaults, unchanged.
   * Server-resolved only; the orchestration HTTP schema never accepts it.
   */
  agent?: ResolvedAgentDefinition;
  /**
   * Internal tenant authority, resolved by Station before adapter dispatch.
   * It is not public command metadata and must never be inferred from a
   * token, model selector, or tool argument.
   */
  tenantExecutionContext?: TenantExecutionContext;
}

/** Server-resolved input for creating a Station-owned continuation. */
export interface ProviderSessionAdoptInput
  extends Omit<ProviderSessionStartInput, 'resumeCursor'> {
  /** Provider cursor of the read-only source. Never returned in adoption responses. */
  sourceSessionId: string;
  sourceKind: string;
  sourceAffinity?: ProviderSessionSourceAffinity;
  sourceBoundary?: ProviderSessionContinuationBoundary;
}

export interface ProviderSendTurnInput {
  /**
   * The exact text a person typed into Station's chat, set by orchestration
   * only for a person-authored send (`personAuthored`) and removed from
   * every other one. An adapter that sends text off this host sends only
   * this, never `input` (which can carry Station's composed context).
   */
  personText?: string;
  threadId: string;
  /** Server-assigned retained invocation; attribution only, never replay authority. */
  invocationId?: string;
  /** Model-facing turn input (may carry server-composed ambient context). */
  input: string;
  /**
   * The user's typed text for transcript-facing events (e.g. the
   * `turn.started` prompt). When absent, `input` is both the model-facing
   * and display text. Set by the orchestration service when ambient context
   * was composed into `input`, so persisted/rendered user turns stay exactly
   * what the user typed.
   */
  displayInput?: string;
  /**
   * Raw ambient context already composed into `input`. Claude can use it
   * with `displayInput` to preserve the text block boundary when the blocks
   * reproduce `input` exactly. The station-agent relay forwards the separate
   * fields so the downstream chat route composes them once and persists typed
   * text.
   */
  ambientContext?: string;
  attachments?: ChatAttachmentInput[];
  modelId?: string;
  modelOptions?: Record<string, unknown>;
  /** Server-owned continuation of the start-session review sandbox policy. */
  reviewIsolation?: {
    workspaceAccess: 'read-only';
    requestId: string;
    reviewerId: string;
  };
  /** #2493: server-derived confinement; absent is `workspace`. */
  confinement?: StationConfinement;
  /**
   * Server-owned execution facts for this dispatch. HTTP/client schemas do
   * not accept this bag; adapters may use the model-launch plan only to
   * replace a pending Station selector with their accepted catalog result.
   */
  metadata?: Record<string, unknown>;
  /**
   * Server-owned opaque token used to correlate a recovery dispatch with the
   * canonical `turn.started` event before the provider acknowledges sendTurn.
   * HTTP/client schemas do not accept this field.
   */
  recoveryCorrelationId?: string;
  /**
   * Cancels this send before the engine has it (and interrupts a turn the
   * engine accepted after it fired). Only an explicit, server-owned decision
   * may supply it: a Stop/cancel, a server deadline, a shutdown. Never wire
   * an HTTP request's or client connection's signal here: once Station has
   * the message, the client may close or disconnect and the send must still
   * go through.
   */
  signal?: AbortSignal;
  /**
   * A client-generated per-turn idempotency
   * key (minted once per turn client-side, reused verbatim on retry/replay —
   * see `useActiveChatSessionMessaging.ts`). Optional and additive: absent
   * for any caller that predates this field. The dispatch layer
   * (`OrchestrationService`'s `sendTurn` case) uses it to recognize a turn
   * that was already accepted/processed for this thread and avoid starting a
   * second execution — see `EventStore.claimClientTurn`. Adapters that
   * re-enter a server pipeline with its own idempotency choke point
   * (station-agent → `/chat`) forward it so that pipeline's own dedup
   * (`chat-turn-dedup.ts`) applies too; direct-model adapters may ignore it.
   */
  clientTurnId?: string;
}

export interface ProviderSession {
  /** Safe route captured from the configuration used to launch this session. */
  modelRoute?: { connectionId: string; label: string; endpoint: string };
  provider: EngineId;
  threadId: string;
  /**
   * archive#1827: `'dead'` is distinct from `'error'` and MUST stay that
   * way. `'error'` (archive#1090) means the failure may be user-recoverable
   * — a config problem (an ACP connection's changed args, a missing
   * credential) that the SAME persisted `resumeCursor` can retry once fixed
   * — so recovery keeps replaying it on every boot. `'dead'` means the
   * engine itself gave a structured, terminal answer about THIS binding
   * (e.g. Claude Agent SDK's `result` message reporting `is_error: true`
   * for a `--resume`d session whose native transcript no longer exists) —
   * no config change brings back that exact engine-side conversation, so
   * recovery must stop replaying it. Collapsing the two back into one
   * value would either resume a binding that structurally cannot resume
   * (the bug this fixes) or stop retrying a config problem a user just
   * fixed (the archive#1090 regression this must not reintroduce).
   */
  status: 'connecting' | 'ready' | 'running' | 'error' | 'dead' | 'closed';
  model?: string;
  cwd?: string;
  workspaceIsolation?: WorkspaceIsolationMetadata;
  resumeCursor?: unknown;
  /**
   * Set on the session a start returns when the engine could not reload the
   * conversation it was asked to resume and Station started a new engine
   * session in its place (`ACP_SESSION_STARTED_FRESH_CODE`). The new engine
   * holds none of what the conversation's first turn delivered, so
   * orchestration delivers that first-turn context again on the next turn.
   */
  engineContextStartedFresh?: true;
  controlMode?: SessionControlMode;
  attachedSource?: AttachedSessionSourceMetadata;
  /** Opaque Station lineage for an adopted continuation. */
  continuationSourceThreadId?: string;
  /** Server-owned key for durable attached-session adoption deduplication. */
  adoptionIdempotencyKey?: string;
  /** Whether provider recovery must preserve its durable transcript. */
  persistSession?: boolean;
  /** Retained for receipts/audit only; excluded from ordinary session lists. */
  ephemeral?: true;
  /** Server-owned hosted authority retained solely for recovery. */
  tenantExecutionContext?: TenantExecutionContext;
  createdAt: string;
  updatedAt: string;
}

/** An engine binding in one of these states cannot take a turn. */
export function providerSessionBindingEnded(status: string): boolean {
  return status === 'closed' || status === 'dead' || status === 'error';
}

export interface ProviderTurnStartResult {
  threadId: string;
  turnId: string;
  resumeCursor?: unknown;
}

/**
 * The send key of the turn Station sends to continue a conversation whose
 * engine was killed for memory: one per dead Session and turn, so every path
 * that continues it (Station's automatic continuation, a person's Continue on
 * any device) names the same turn and the conversation inbox and turn
 * deduplication admit it once. Derived server-side; clients only test it.
 */
export const MEMORY_CONTINUATION_CLIENT_TURN_PREFIX = 'memory-continue-';

const MEMORY_CONTINUATION_KEY = /^memory-continue-[0-9a-f]{40}(-p[2-5]?)?$/;

/**
 * Who asked for a continuation after a memory kill, read from its send key:
 * Station's automatic continuation uses the bare key; a person's Continue
 * uses `-p` (then `-p2` to `-p5` after a cancelled or refused one).
 */
export function memoryContinuationKeyKind(
  clientTurnId: string | undefined,
): 'automatic' | 'person' | undefined {
  const match = clientTurnId
    ? MEMORY_CONTINUATION_KEY.exec(clientTurnId)
    : null;
  if (!match) return undefined;
  return match[1] ? 'person' : 'automatic';
}

/** Whether a turn is Station's continuation after a memory kill. */
export function isStationMemoryContinuationTurn(turn: {
  readonly clientTurnId?: string;
  readonly clientOrigin?: { readonly actor: { readonly kind: string } };
}): boolean {
  return (
    turn.clientOrigin?.actor.kind === 'internal' &&
    memoryContinuationKeyKind(turn.clientTurnId) !== undefined
  );
}
