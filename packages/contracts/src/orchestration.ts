import type { AgentId, EngineId } from './agent-identity.js';
import type { AttentionRequestReference } from './attention.js';
import type {
  ChatAttachmentKind,
  QueuedChatAttachmentDescriptor,
} from './chat-attachment.js';
import type { ChatStationTools } from './chat-station-tools.js';
import type { SessionChildWork } from './child-work.js';
import type { ClientOrigin, ClientOriginSender } from './client-origin.js';
import type { ConnectionRecoveryProjection } from './connection-recovery.js';
import type { ConversationPullRequestLinkObservation } from './conversation-pull-request-links.js';
import { displayText } from './display-text.js';
import type { HarnessQuestionAnswers } from './harness-questions.js';
import type {
  AllowedApprovalDecision,
  InputRequestContent,
  SessionGrantScope,
} from './input-request.js';
import type {
  ApprovalMode,
  AttachedSessionSourceMetadata,
  ChatAskedIn,
  EngineApprovalReviewer,
  ModelLaunchPlan,
  ProviderDurabilityProfile,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  SessionControlMode,
} from './provider.js';
import type {
  ProviderFailureCode,
  SessionFailureClassification,
} from './provider-failure.js';
import type { RunFailureKind, RunStatus } from './runs.js';
import type {
  CanonicalRuntimeEvent,
  TurnObservationLoss,
} from './runtime-events.js';
import type { InterruptedWork } from './session-attention.js';
import type {
  SessionLifecycleState,
  SessionTransitionReason,
  SessionTransitionSource,
} from './session-lifecycle.js';
import type { SkillExperienceIdentityV1 } from './skill-experience.js';
import type { ObservedSessionWorkspace } from './workspace-isolation.js';

export type {
  AttachedSessionSourceMetadata,
  ModelLaunchPlan,
  SessionControlMode,
} from './provider.js';

/**
 * `sendTurn` command input: the provider turn input plus optional ambient,
 * model-facing context (timezone, attached files, …). The orchestration service
 * composes `ambientContext` into the model-facing `input` at one choke point
 * and never forwards the field to provider adapters; the persisted/rendered
 * user turn stays the typed `input` alone.
 */
export interface OrchestrationSendTurnInput
  extends Omit<
    ProviderSendTurnInput,
    'invocationId' | 'recoveryCorrelationId' | 'reviewIsolation' | 'confinement'
  > {
  ambientContext?: string;
  /** Read-only constraint checked again at actual adapter invocation. */
  expectedInputRequest?: AttentionRequestReference;
  /**
   * The key the CLIENT named this send by, when Station deduplicates it under
   * a key of its own (a handoff's `handoff:<digest>` `clientTurnId`). Station
   * stamps this one on the turn's `turn.started`, so the client matches its
   * message exactly. Server-composed only; never forwarded to an adapter.
   */
  clientKey?: string;
}

/**
 * Public orchestration commands never accept a credential-profile selector.
 * That opaque ref is server-only recovery state and may only reach a provider
 * spawn through the internal restart/resume seam. They carry no credential
 * expectation either: which account a first send was shown is a refuse-only
 * precondition the server's foreground composition adds to the start itself.
 */
export type OrchestrationStartSessionInput = Omit<
  ProviderSessionStartInput,
  | 'credentialProfileRef'
  | 'expectedCredential'
  | 'reviewIsolation'
  | 'confinement'
  | 'requireNativeResumeIdentity'
  | 'nativeResumeBindingKey'
>;

/** Public wire discriminant guarantees old servers refuse before any provider effect. */
export interface ReceiptProtectedSteerCommand {
  type: 'steerTurnOnce';
  threadId: string;
  input: string;
  turnId?: string;
  clientInputId: string;
}

/**
 * #3386: where the continuation of a conversation that belongs to no project
 * runs. A conversation a project claims (by folder, or by repository from a
 * worktree) always continues in its own folder under that project, and
 * needs no target.
 *
 * - `project`: continue it under this project. Station accepts it only when
 *   the conversation's folder is inside the project's folder or in a genuine
 *   worktree of the project's repository; it never moves a conversation to
 *   another folder.
 * - `own-folder`: continue it as a No project chat confined to its own
 *   folder. Refused for a folder too broad to confine an agent to (the home
 *   folder, the filesystem root, and the like).
 */
export type AdoptSessionTarget =
  | { kind: 'project'; projectSlug: string }
  | { kind: 'own-folder' };

/**
 * Whether the external harness that wrote an attached session is still
 * working on it, read from the followed transcript alone. Station does not
 * own that process and cannot see it: neither Claude Code (no open handle on
 * its transcript) nor Codex (its app-server holds every loaded rollout open,
 * working or not) gives a process signal that means "running".
 *
 * - `active`: the transcript's latest turn has no completion and the
 *   transcript was written within {@link ATTACHED_SOURCE_ACTIVE_WINDOW_MS}.
 *   Continuing now forks a conversation that is still moving; adoption is
 *   refused unless the request says `continueWhileSourceActive`.
 * - `quiet`: the latest turn has no completion, but nothing was written for
 *   longer than the window. It was interrupted, crashed, its engine records
 *   no completions, or a silent tool is still running: Station cannot tell.
 * - `idle`: the latest turn ended (or none started).
 */
export interface AttachedSourceActivity {
  state: 'active' | 'quiet' | 'idle';
  /** Source time of the newest event Station imported from the transcript. */
  lastWriteAt?: string;
}

/** How recent a transcript write keeps an open turn `active`. */
export const ATTACHED_SOURCE_ACTIVE_WINDOW_MS = 5 * 60_000;

/**
 * The retired Feature Preview ID for third-party history. It is now the
 * {@link ExternalSessionHistorySettings} setting. Personal hosts still list
 * this ID in `GET /api/feature-previews` with `graduated: true` and
 * `enabled` set to the setting's master switch, for clients that gate on it.
 * Refusals keep `code: 'feature_preview_disabled'` with this `previewId`.
 */
export const EXTERNAL_SESSION_HISTORY_PREVIEW = 'external-session-history';

/** Local conversation stores third-party history can read, one consent each. */
export const EXTERNAL_SESSION_HISTORY_PROVIDERS = [
  'claude',
  'codex',
  'opencode',
  'grok',
  'acp',
] as const;

export type ExternalSessionHistoryProvider =
  (typeof EXTERNAL_SESSION_HISTORY_PROVIDERS)[number];

/**
 * The third-party history setting (`GET|PUT
 * /api/orchestration/external-history/settings`). Station reads a
 * provider's local history only while `enabled` and that provider are both
 * on. Everything is off by default.
 */
export interface ExternalSessionHistorySettings {
  enabled: boolean;
  providers: Record<ExternalSessionHistoryProvider, boolean>;
  /**
   * Whether this Station was started with `STATION_EXTERNAL_ACP_SESSIONS=1`.
   * ACP sessions are listed only with it, whatever their consent says.
   */
  acpListing: boolean;
}

/** A partial change. Omitted fields keep their saved values. */
export interface ExternalSessionHistorySettingsUpdate {
  enabled?: boolean;
  providers?: Partial<Record<ExternalSessionHistoryProvider, boolean>>;
}

/**
 * Why a third-party history request was refused, beside
 * `code: 'feature_preview_disabled'`: the setting is off, or the request
 * named (or would read) a provider without consent.
 */
export type ExternalSessionHistoryRefusalReason =
  | 'history_off'
  | 'provider_not_consented';

/** The Feature Preview that offers side chats (`relation: 'side-chat'` forks). */
export const SIDE_CHATS_PREVIEW = 'side-chats';

/**
 * What a fork is to its source beyond a copy. `side-chat`: a question asked
 * beside the source conversation, in its Project, and nested under it in a
 * History list. Absent (every fork recorded before this, and every ordinary
 * fork): an ordinary fork.
 */
export type ConversationForkRelation = 'side-chat';

export interface ExternalSessionHistoryEntry {
  id: string;
  provider: string;
  cwd: string;
  updatedAt: string;
  hasTranscript: boolean;
}

export interface ExternalSessionHistoryPage {
  sessions: ExternalSessionHistoryEntry[];
  nextOffset: number | null;
  partial: boolean;
}

export interface ExternalSessionTranscriptPage {
  messages: Array<{ id: string; role: 'user' | 'assistant'; text: string }>;
  nextCursor: string | null;
  startsNearEnd: boolean;
  truncated?: boolean;
}

export interface ExternalSessionHistoryImport {
  threadId: string;
  more: boolean;
}

export type OrchestrationCommand =
  | { type: 'startSession'; input: OrchestrationStartSessionInput }
  | {
      type: 'adoptSession';
      sourceThreadId: string;
      idempotencyKey?: string;
      /** #3386: where a conversation no project claims continues. */
      target?: AdoptSessionTarget;
      /**
       * Continue even though the source reads `active`
       * ({@link AttachedSourceActivity}); without it Station refuses with
       * `continuation_source_active`. The original keeps running either way.
       */
      continueWhileSourceActive?: true;
    }
  | { type: 'sendTurn'; input: OrchestrationSendTurnInput }
  | {
      type: 'interruptTurn';
      threadId: string;
      turnId?: string;
      /**
       * The per-turn idempotency key of the dispatch this Stop is aimed at
       * (`OrchestrationSendTurnInput.clientTurnId`). Only meaningful when the
       * engine has not started that turn yet: the cancel is then held against
       * this key, and applied to the turn THAT dispatch produces rather than
       * to whatever starts next on the thread (UX audit T1 review).
       */
      clientTurnId?: string;
    }
  | {
      /** Read-only receipt lookup; never claims or dispatches an input. */
      type: 'inspectSteerInput';
      threadId: string;
      input: string;
      turnId?: string;
      clientInputId: string;
    }
  | {
      type: 'steerTurn';
      threadId: string;
      input: string;
      turnId?: string;
      clientInputId?: string;
    }
  | {
      type: 'steerChildWork';
      threadId: string;
      childId: string;
      turnId: string;
      input: import('./child-work.js').ChildSteerMessage;
      clientInputId: string;
    }
  | {
      type: 'respondToRequest';
      /** Frame-origin action: admit this exact current package and its agents.invoke grant. */
      expectedSkillExperience?: {
        identity: SkillExperienceIdentityV1;
        eventId: string;
      };
      threadId: string;
      requestId: string;
      /** Compare this exact opened event immediately before responding. */
      expectedRequestEventId?: string;
      decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel';
      /**
       * Only with `acceptForSession`. `server` widens the session grant from
       * the one tool to the whole in-process Station browser server, and only
       * where the request offered it (an authentic `station-browser` call).
       * `rule` narrows it to the Bash command prefixes the engine suggested,
       * only where the request offered them (a Claude Bash ask); Station
       * then mints no tool grant. A scope the request did not offer, and a
       * `rule` answer to an engine other than Claude, is a one-call accept.
       * `all` widens the grant to every later ask in the session that a grant
       * may answer (never one addressed to a person, nor one Station's
       * configuration-edit guard, policy or rejections decide), only where
       * the request offered it; an adapter that does not honour `all` takes
       * the per-tool grant, which is narrower.
       * Absent keeps the per-tool grant, so an older client's answer is
       * unchanged. An engine without the server grant takes the per-tool
       * grant for `server`.
       */
      sessionGrantScope?: SessionGrantScope;
      /**
       * docs/design/event-content-spill.md: required to allow a request whose
       * content EventStore stored out of line (`spilledContent` set). The
       * `sha256-<hex>` digest of the stored request event exactly as
       * delivered (`JSON.stringify` of the reference-bearing payload), which
       * the client computes only after loading every reference. With it,
       * `expectedRequestEventId` must name the same event. Decline and
       * cancel never need it.
       */
      viewedContentDigest?: string;
      /**
       * #3390: accepted content for a form input request (a harness question
       * or a tool server's elicitation), keyed by field name. Only with
       * `accept`; the server validates it against the exact opened event.
       */
      content?: InputRequestContent;
      /**
       * @deprecated since 0.9.0; retained for compatibility. A pre-#3390 harness
       * answer, translated to `content` and validated the same way. Send
       * `content` instead; never both.
       */
      answers?: HarnessQuestionAnswers;
    }
  | { type: 'stopSession'; threadId: string }
  | {
      type: 'releaseUnknownOwnedWork';
      threadId: string;
      confirmation: 'child-process-may-still-be-running';
    }
  | {
      /**
       * #2436: record the conversation's approval posture. Ordered by server
       * receipt; applied at the next session start or turn start, whatever
       * path sends it. Result: {@link SetApprovalModeResult}.
       */
      type: 'setApprovalMode';
      threadId: string;
      approvalMode: ApprovalMode;
      /**
       * Compare-and-set: the sequence of the latest decision the caller had
       * seen when the user picked, or `null` when it had seen none. The pick
       * is recorded only if no newer decision exists for the conversation;
       * otherwise nothing is recorded and the result names the posture that
       * stands. Only a pick looser than the standing decision is held to it;
       * one at least as strict is always recorded. Required: a caller that
       * has seen no decision says so with `null`.
       */
      basedOnSequence: number | null;
    }
  /**
   * #2312: remove a Draft (see `OrchestrationSessionSummary.draft`) for every
   * device. The Draft fact is conversation-wide, so the whole conversation
   * goes: every Session in its lineage is torn down and deleted server-side,
   * and the next session-list read on any client no longer returns them. The
   * server re-derives the fact for every member under their lifecycle locks
   * and refuses (`not_a_draft`) if any member is not a Draft — a turn (even
   * one in flight), content or an attempted send — or if the conversation
   * gains a Session while the discard runs.
   */
  | { type: 'discardDraft'; threadId: string }
  /**
   * Delete a chat for good: every Session of it, its files, its search
   * entries, its notifications and its runs of subagents. Only a person asks
   * for it, for a chat of their own, on the chat's own Station. A chat that is
   * working, or that something still depends on, is refused with one of
   * {@link CONVERSATION_DELETION_REFUSALS}; the message names what to do.
   */
  | { type: 'deleteConversation'; threadId: string };

/** Why a chat was not deleted. Nothing was removed. */
export const CONVERSATION_DELETION_REFUSALS = [
  /** A turn, a subagent or a check-back is running in it. */
  'chat_working',
  /** Another device or tab is starting it, or it changed meanwhile. */
  'chat_busy',
  /** It leads an open Task. */
  'chat_leads_task',
  /** It holds an agent that lives in Orbit. */
  'chat_in_orbit',
  /** An automation is running in it, or waiting to. */
  'chat_automation_running',
  /** Another Station is still working for it. */
  'chat_remote_work',
  /** A chat split from it needs it. */
  'chat_needed_by_split',
  /** An older chat kept as a file; it has a delete of its own. */
  'chat_kept_as_file',
  /** It is not the caller's to delete. */
  'chat_not_yours',
  /** Something Station has to know first cannot be read. */
  'chat_unreadable',
] as const;
export type ConversationDeletionRefusal =
  (typeof CONVERSATION_DELETION_REFUSALS)[number];

/** What a `deleteConversation` command answers. */
export interface DeleteConversationResult {
  threadId: string;
  /**
   * `deleted`: gone everywhere Station can reach, or gone before. `finishing`:
   * its messages are gone; what is left beside them goes on by itself, also
   * after a restart.
   */
  outcome: 'deleted' | 'finishing';
  /**
   * What is not completely gone, and what a person can do about it. Only where
   * waiting alone does not help.
   */
  left?: string;
}

/**
 * Why an engine's own copy of a chat is not Station's to delete.
 * `other-messages`: it has messages Station didn't send. `began-outside`: it
 * is older than Station's chat, or Station continued it. `no-way`: Station
 * can't delete at this engine. `not-found`: not where the engine keeps its
 * chats; it may be gone already. `unreadable`: Station couldn't look.
 */
export type EngineCopyStays =
  | 'other-messages'
  | 'began-outside'
  | 'no-way'
  | 'not-found'
  | 'unreadable';

/**
 * What a person is told before a chat is deleted, as it stands now. The delete
 * asks everything again; this promises nothing about a moment later.
 */
export interface ConversationDeletionPreview {
  conversationId: string;
  /** Why it would stay. Nothing else here matters then. */
  refusal?: { code: ConversationDeletionRefusal; message: string };
  /**
   * The engine's own copy. `deleted`: Station deletes all of it. `stays`: some
   * or all stays where the engine keeps it. `none`: the engine has none.
   */
  engineCopy: 'deleted' | 'stays' | 'none';
  /** Why it stays, where one reason holds for all that stays. */
  engineCopyStays?: EngineCopyStays;
  /**
   * The engine this chat was copied from. Only Station's copy goes; the
   * original in that tool is never touched.
   */
  copiedFrom?: EngineId;
  /**
   * Station still keeps copies of its older data from a failed update, and the
   * chat can be in them. `in-updates`: this person can see in Updates where
   * they are. `somewhere`: they cannot. Absent when there are none.
   */
  olderDataCopies?: 'in-updates' | 'somewhere';
  /** Chats that went on in Station from this copied one, by name. They stay. */
  continuedChats?: string[];
  /** Its own subagents' chats, which go with it. */
  subagentChats: number;
  /** Messages that wait in it and will not be sent. */
  waitingMessages: number;
  /** Automations that run in it, by name. They are paused, not deleted. */
  automations: string[];
  /** Closed Tasks it led, by name. They stay; answers they link to do not. */
  closedTasks: string[];
  /**
   * The person's own memories that came from it, reviewed or waiting. They
   * stay. Absent when that is not known, which is not "none".
   */
  memories?: number;
  /** The same for the notes its agent saved in the Project's memory. */
  projectNotes?: number;
  /**
   * Links to its answers that still work. They end with it. Absent when that
   * is not known, which is not "none".
   */
  sharedAnswers?: number;
  /**
   * Its own copies of the repository. They stay, with everything in them.
   * `uncommittedChanges` is absent when Station can't tell. Absent as a whole
   * when it is not known whether there is one.
   */
  separateCopies?: { path: string; uncommittedChanges?: boolean }[];
  /** Other Stations it handed work to. What was sent there stays there. */
  otherStations: { station: string; state: 'working' | 'ended' | 'unknown' }[];
}

/**
 * The chats Station copied from other tools for one Project, or from folders in
 * no Project. Every number means whole chats.
 */
export interface CopiedChats {
  /** How many would be deleted now. */
  deletable: number;
  /** Stay, because somebody continued them in Station. */
  continued: number;
  /** Stay, because other work in Station still needs them. */
  needed: number;
  /** Stay, because their folder belongs to several Projects, this one included. */
  shared: number;
  /** The deletion that runs, or the last one. */
  deletion?: {
    /** `stopped`: copying was turned on again before it was through. */
    state: 'running' | 'done' | 'stopped';
    total: number;
    deleted: number;
    /** Could not be deleted at the last try. Station tries again by itself. */
    waiting: number;
  };
}

/** What a `setApprovalMode` command recorded, and where it sits in order. */
export interface SetApprovalModeResult {
  threadId: string;
  /**
   * `false` when a newer decision had already been recorded (compare-and-set
   * lost): the pick was dropped, and `approvalMode`/`sequence` name the
   * decision that stands.
   */
  recorded: boolean;
  approvalMode: ApprovalMode;
  /**
   * The standing decision's server global sequence: the SSE `id` its frame
   * carries. Clients order posture decisions by it, never by arrival.
   */
  sequence: number;
}

/**
 * #2436: the stable refusal for recording full access (or saving it as an
 * Agent's default) without the operator in person or `approval:full-access`.
 */
export const APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE =
  'approval-full-access-not-granted' as const;

/**
 * #1796: who asked for full access, as the refusing Station identifies the
 * request from its own verified credential. Safe metadata only: a device's
 * display name and a short id, never a credential.
 *
 * - `device`: a paired device without `approval:full-access`. The operator
 *   can grant it to this device.
 * - `agent`: an Agent's own call. No grant exists: an agent never gives
 *   itself, or any session, full access; a person must choose it.
 * - `person`: any other caller that is not the operator in person (for
 *   example an account session). The operator grants the scope to the
 *   device that person uses.
 */
export type ApprovalFullAccessRequester =
  | {
      readonly kind: 'device';
      readonly deviceId: string;
      readonly deviceName: string;
    }
  | { readonly kind: 'agent' }
  | { readonly kind: 'person' };

/**
 * #1796: the structured half of the `approval-full-access-not-granted`
 * refusal, sent as the envelope's `details`. The `error` text says the same
 * in words, without the device's name: a pairing name is chosen by the
 * requester, so it travels only here, as data a client renders as plain
 * text. `grant` is `null` when no grant exists (an Agent's call).
 */
export interface ApprovalFullAccessRefusalDetails {
  /** What the caller asked for: its own consent to full access. */
  readonly requested: 'never';
  readonly requester: ApprovalFullAccessRequester;
  /** The refusing Station. */
  readonly station: { readonly environmentId?: string };
  /** What only this Station's operator can do about it. */
  readonly grant: {
    readonly by: 'operator';
    readonly scope: 'approval:full-access';
    /**
     * The Station UI path, as steps on the operator's own session. Fixed
     * text: no step carries the device's name.
     */
    readonly uiSteps: readonly string[];
    /** The operator command, run on the Station's own host. */
    readonly cli?: string;
    /**
     * #3557: the device is tied to a person whose Station group does not
     * allow full access. The operator must make them Admin first (the
     * `uiSteps`); `groupLimited.cli`, when present, is still needed AFTER
     * that: both, not either.
     *
     * The command travels HERE, never as the top-level `cli`, so a client
     * that predates this field (and renders `cli` as an alternative to
     * `uiSteps`) cannot offer the two steps as options. For that client the
     * last `uiSteps` entry is the command as a step
     * ({@link groupLimitedCommandStep}); a client that reads this field
     * shows that entry as the command instead ({@link groupLimitedPeopleSteps}).
     */
    readonly groupLimited?: {
      readonly group: 'member';
      readonly cli?: string;
    };
  } | null;
}

/** A turn, and the invocation of it when the engine stamps one. */
export interface TurnIdentity {
  turnId: string;
  invocationId?: string;
}

/**
 * The identity of the terminal fact a summary's end time and cut-off come
 * from, or undefined on a host that sends none (an older host, a session with
 * no turn-scoped terminal fact).
 */
export function summaryTerminalIdentity(
  summary: Pick<
    OrchestrationSessionSummary,
    'lastTurnTerminalTurnId' | 'lastTurnTerminalInvocationId'
  >,
): TurnIdentity | undefined {
  return summary.lastTurnTerminalTurnId
    ? {
        turnId: summary.lastTurnTerminalTurnId,
        ...(summary.lastTurnTerminalInvocationId
          ? { invocationId: summary.lastTurnTerminalInvocationId }
          : {}),
      }
    : undefined;
}

/** The identity of the turn a summary says is running, or undefined. */
export function summaryActiveIdentity(
  summary: Pick<
    OrchestrationSessionSummary,
    'activeTurnId' | 'activeInvocationId'
  >,
): TurnIdentity | undefined {
  return summary.activeTurnId
    ? {
        turnId: summary.activeTurnId,
        ...(summary.activeInvocationId
          ? { invocationId: summary.activeInvocationId }
          : {}),
      }
    : undefined;
}

/**
 * Whether a fact the host ordered is older than what a client already took:
 * both carry the host's global sequence, and the fact's is lower. A fact or a
 * record with no sequence (an older host, a summary built without one) is
 * never older: the client then orders by identity, and by time without that.
 * Both numbers must come from one stream epoch: a replacement event store
 * restarts the numbering, so a client drops what it recorded in another epoch.
 */
export function isOlderHostSequence(
  incoming: number | undefined,
  recorded: number | undefined,
): boolean {
  return (
    incoming !== undefined && recorded !== undefined && incoming < recorded
  );
}

/**
 * Whether two identities name the same turn: the same turn id, and the same
 * invocation when both state one (a start with no invocation, such as a steer,
 * names the invocation it steers).
 */
export function sameTurnIdentity(a: TurnIdentity, b: TurnIdentity): boolean {
  return (
    a.turnId === b.turnId &&
    (a.invocationId === undefined ||
      b.invocationId === undefined ||
      a.invocationId === b.invocationId)
  );
}

/**
 * #3557: the step a group-limited refusal appends to `uiSteps` for its host
 * command, so a client that does not read `groupLimited` still lists the
 * command after the People steps.
 */
export function groupLimitedCommandStep(cli: string): string {
  return `Then, on the Station's host, run: ${cli}`;
}

/**
 * The longest `groupLimited.cli` kept: its appended step must also fit the
 * 256-character step bound, or the whole refusal would fail to parse.
 */
export const GROUP_LIMITED_CLI_MAX_LENGTH =
  256 - groupLimitedCommandStep('').length;

/**
 * #3557: a group-limited refusal's People steps, without the appended
 * command step (a client that reads `groupLimited.cli` shows that itself).
 */
export function groupLimitedPeopleSteps(
  grant: NonNullable<ApprovalFullAccessRefusalDetails['grant']>,
): readonly string[] {
  const cli = grant.groupLimited?.cli;
  // Indexed, not `.at()`: the contracts compile for older library targets.
  const last = grant.uiSteps[grant.uiSteps.length - 1];
  return cli !== undefined && last === groupLimitedCommandStep(cli)
    ? grant.uiSteps.slice(0, -1)
    : grant.uiSteps;
}

/** The longest device name a refusal carries, after sanitizing. */
export const FULL_ACCESS_REFUSAL_DEVICE_NAME_MAX = 64;

/**
 * Untrusted text (a device name, a conversation title) made safe to show as
 * one line, the same as every other approval and label surface shows it
 * (#3417): `displayText` (bidi controls and invisible characters removed, so
 * no reordering and no hidden text; controls, terminal escapes included,
 * turned into spaces so words never merge; ZWJ kept, so an emoji sequence
 * stays whole; whitespace collapsed), bounded to `max` code points. Markup is
 * left as text; a client renders it as plain text. Returns '' when nothing
 * visible remains.
 */
export function sanitizeUntrustedDisplayText(
  value: string,
  max: number,
): string {
  return Array.from(displayText(value)).slice(0, max).join('').trim();
}

/**
 * A requester-chosen device name, made safe to carry as data (see
 * `sanitizeUntrustedDisplayText`), or "this device" when nothing is left.
 */
export function sanitizeRefusalDeviceName(name: string): string {
  return (
    sanitizeUntrustedDisplayText(name, FULL_ACCESS_REFUSAL_DEVICE_NAME_MAX) ||
    'this device'
  );
}

const isBoundedString = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;

/** Only the one known group; anything else is dropped, not trusted. */
function parseGroupLimited(value: unknown): {
  groupLimited?: { group: 'member'; cli?: string };
} {
  const raw = value as { group?: unknown; cli?: unknown } | undefined | null;
  if (!raw || typeof raw !== 'object' || raw.group !== 'member') return {};
  return {
    groupLimited: {
      group: 'member',
      ...(isBoundedString(raw.cli, GROUP_LIMITED_CLI_MAX_LENGTH)
        ? { cli: raw.cli }
        : {}),
    },
  };
}

/**
 * Reads a refusal's `details` from an untrusted envelope, or `undefined` when
 * it is not one. Every string is bounded and the device name is sanitized
 * again, so a client never renders more than the contract allows.
 */
export function parseApprovalFullAccessRefusalDetails(
  value: unknown,
): ApprovalFullAccessRefusalDetails | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (record.requested !== 'never') return undefined;
  const rawRequester = record.requester as Record<string, unknown> | undefined;
  let requester: ApprovalFullAccessRequester;
  if (rawRequester?.kind === 'agent') requester = { kind: 'agent' };
  else if (rawRequester?.kind === 'person') requester = { kind: 'person' };
  else if (
    rawRequester?.kind === 'device' &&
    typeof rawRequester.deviceId === 'string' &&
    /^[0-9a-f-]{1,36}$/i.test(rawRequester.deviceId) &&
    isBoundedString(rawRequester.deviceName, 1024)
  )
    requester = {
      kind: 'device',
      deviceId: rawRequester.deviceId,
      deviceName: sanitizeRefusalDeviceName(rawRequester.deviceName),
    };
  else return undefined;
  const rawStation = record.station as Record<string, unknown> | undefined;
  const station =
    rawStation && isBoundedString(rawStation.environmentId, 128)
      ? { environmentId: rawStation.environmentId }
      : {};
  const rawGrant = record.grant as Record<string, unknown> | null | undefined;
  if (rawGrant === null) {
    return requester.kind === 'agent'
      ? { requested: 'never', requester, station, grant: null }
      : undefined;
  }
  if (
    !rawGrant ||
    requester.kind === 'agent' ||
    rawGrant.by !== 'operator' ||
    rawGrant.scope !== 'approval:full-access' ||
    !Array.isArray(rawGrant.uiSteps) ||
    rawGrant.uiSteps.length === 0 ||
    rawGrant.uiSteps.length > 8 ||
    !rawGrant.uiSteps.every((step) => isBoundedString(step, 256)) ||
    (rawGrant.cli !== undefined && !isBoundedString(rawGrant.cli, 256))
  )
    return undefined;
  return {
    requested: 'never',
    requester,
    station,
    grant: {
      by: 'operator',
      scope: 'approval:full-access',
      uiSteps: [...(rawGrant.uiSteps as string[])],
      ...(typeof rawGrant.cli === 'string' ? { cli: rawGrant.cli } : {}),
      ...parseGroupLimited(rawGrant.groupLimited),
    },
  };
}

/**
 * How long the orchestration service waits for the engine to acknowledge a
 * cooperative cancel before it forces teardown. Declared here — not privately
 * in the service — because the browser's Stop control has to outwait it: a
 * client request budget shorter than this one would abort a stop that is
 * working and report a failure that did not happen (UX audit T1).
 */
export const COOPERATIVE_STOP_BUDGET_MS = 5_000;

/**
 * What a Stop actually did, derived by the orchestration service from the
 * first local settlement of the cancel it dispatched — never asserted by the
 * caller and never chosen by an adapter payload.
 *
 * - `cooperative` — the engine acknowledged the cancel within
 *   {@link COOPERATIVE_STOP_BUDGET_MS}. The turn is over; the session stays
 *   resumable and its engine process is deliberately kept warm
 *   (`persistResumableStoppedSession`), so a UI that says "stopped the
 *   engine" here would be describing something that did not happen.
 * - `forced` — the budget expired with no acknowledgement, so Station
 *   published the turn's terminal itself and tore the session down
 *   (`adapter.stopSession`). Deliberately not "ended the OS process": that is
 *   what stopSession is FOR, but adapters differ — Claude's SDK path closes
 *   its handles and returns without observing a process exit — so a UI that
 *   promised process termination here would be overclaiming for some engines
 *   (UX audit T1 review).
 * - `turn-completed` — the engine finished the turn while the cancel was in
 *   flight. There is no stop outcome to report: the turn's own
 *   `turn.completed` is the only terminal fact.
 * - `pending-turn-start` — the engine session for this thread does not exist
 *   yet. A dispatched turn takes seconds to reach `turn.started`, and a Stop
 *   pressed inside that window used to be REFUSED outright (`No provider
 *   session found for thread`, observed on every real press in live
 *   verification). The cancel is recorded against the thread and applied to
 *   the turn the moment it starts; it expires unused if no turn starts.
 * - `no-active-turn` — nothing was running to interrupt (a dormant restored
 *   session, or a turn that had already settled).
 */
export type InterruptTurnResult =
  | {
      outcome: 'cooperative' | 'forced';
      threadId: string;
      turnId: string;
    }
  | { outcome: 'turn-completed'; threadId: string; turnId: string }
  | { outcome: 'pending-turn-start'; threadId: string }
  | { outcome: 'no-active-turn'; threadId: string };

/**
 * How long a `pending-turn-start` cancel stays armed. Long enough to cover the
 * observed dispatch-to-`turn.started` gap (0.5–2.6 s live, with headroom for a
 * cold engine start).
 *
 * The TTL is a backstop, not the safety property: a cancel that names a
 * `clientTurnId` is bound to the turn THAT dispatch produces and can never
 * reach another one (UX audit T1 review). The window only bounds how long an
 * uncorrelated cancel — one from a caller that sent no key — stays live.
 */
export const PENDING_TURN_INTERRUPT_TTL_MS = 60_000;

export type SteerTurnResult =
  | {
      /** Delivery may have happened; this input must not be sent again. */
      outcome: 'indeterminate';
      threadId: string;
      clientInputId: string;
    }
  | {
      /**
       * The input was enqueued to the live runtime iterable and durably
       * recorded in the transcript. The provider SDK exposes no delivery ack.
       */
      outcome: 'steered';
      threadId: string;
      turnId: string;
    }
  | { outcome: 'no-active-turn'; threadId: string }
  | {
      outcome: 'unsupported-engine';
      threadId: string;
      engineId: EngineId;
      engineName: string;
    }
  | {
      /**
       * A second steer arrived
       * for this thread while an earlier steer's attribution reservation
       * (`ClientOriginTurnPropagation`) was still in flight. Refused
       * outright rather than risk the earlier steer's `turn.started`
       * republishing under the WRONG (later) caller's principal — a
       * misattributed event is the one unacceptable outcome; a refused
       * one is honest and retryable.
       */
      outcome: 'concurrent-steer';
      threadId: string;
    }
  | {
      /**
       * #2898: the running turn started unconfined (`host`) and `workspace`
       * applies now (the full access that unconfined it was revoked). It
       * finishes as it is, but takes no new instructions; send them as a new
       * turn, which runs confined. Nothing was delivered. Only a narrowing
       * refuses: a widening (a recorded `never`) does not.
       *
       * Version skew: a UI from before #2898 does not know this outcome; its
       * `steerRefusalMessage` falls through to a default that returns the
       * result object, which may be rendered as the message content. UIs
       * from #2898 on return a plain sentence for any unknown outcome.
       */
      outcome: 'confinement-changed';
      threadId: string;
    };

export type SteerChildWorkResult =
  | { outcome: 'steered'; threadId: string; childId: string; turnId: string }
  | { outcome: 'indeterminate'; threadId: string; clientInputId: string }
  | {
      outcome:
        | 'unsupported'
        | 'no-active-task'
        | 'confinement-changed'
        | 'attachments-unavailable'
        | 'unavailable'
        | 'not-authorized';
      threadId: string;
    };

export type SteerInputInspectionResult =
  | Extract<SteerTurnResult, { outcome: 'steered' | 'indeterminate' }>
  | { outcome: 'not-received'; threadId: string; clientInputId: string };

/** Path- and provider-cursor-free response for attached-session adoption. */
export interface AdoptedSessionResult {
  threadId: string;
  provider: string;
  controlMode: 'station-owned';
  status: ProviderSession['status'];
  model?: string;
  createdAt: string;
  updatedAt: string;
  alreadyAdopted?: boolean;
}

export interface OrchestrationCommandReceipt {
  commandId: string;
  threadId: string;
  commandType: OrchestrationCommand['type'];
  status: 'accepted' | 'rejected' | 'failed';
  createdAt: string;
  /** Origin stamped by the authenticated request seam, when user-issued. */
  clientOrigin?: ClientOrigin;
}

/** Stable refusal code when a foreground session may already have started. */
export const FOREGROUND_MESSAGE_INDETERMINATE_CODE =
  'foreground_message_indeterminate' as const;

/**
 * Refusal codes of a send while the Session already has a turn start that
 * blocks it. Nothing was sent in any of them.
 *
 * `turn_start_held`: an earlier start by this Station process may have
 * reached the engine and cannot be confirmed or ruled out. The Session's
 * engine reports its process ending, so once it has ended the next send
 * records that turn as interrupted and goes ahead.
 *
 * `turn_start_held_until_restart`: the same, on an engine that does not
 * report its process ending: it stays held until that turn reports its end
 * or Station restarts.
 *
 * `turn_start_busy`: another start on the Session (from another request or
 * Station process, or the start of its engine) has not finished.
 */
export const TURN_START_HELD_CODE = 'turn_start_held' as const;
export const TURN_START_HELD_UNTIL_RESTART_CODE =
  'turn_start_held_until_restart' as const;
export const TURN_START_BUSY_CODE = 'turn_start_busy' as const;

/**
 * The Station's owner writes nothing in a chat with a part that is somebody
 * else's, and approves nothing there. The refusal's message is the sentence
 * for the person; the same request is refused again.
 */
export const SOMEBODY_ELSES_PART_CODE = 'chat-part-somebody-elses' as const;

/** The owner wrote in a chat that may be theirs: whose it is comes first. */
export const OWNER_ANSWERS_FIRST_CODE = 'owner_answers_first' as const;
export const OWNER_ANSWERS_FIRST_MESSAGE =
  "Station doesn't know yet whose chat this is. Answer under Needs you first, then send again.";

/**
 * Station can't read whose chat this is, so nobody goes on in it. Said to the
 * Station's owner alone; the refusal's own message also names the file.
 */
export const CHAT_OWNER_UNREADABLE_CODE = 'chat-owner-unreadable' as const;
export const CHAT_OWNER_UNREADABLE_MESSAGE =
  "Station can't read the file that says whose chat this is. Nothing was deleted. Restore that file from a backup to go on here, or start a new chat.";

/**
 * Exact evidence returned when foreground start effects completed but the
 * accepted command receipt is not known durable. Callers must not retry.
 */
export interface ForegroundMessageIndeterminate {
  code: typeof FOREGROUND_MESSAGE_INDETERMINATE_CODE;
  outcome: 'indeterminate';
  receipt: OrchestrationCommandReceipt;
  receiptStatus: 'unavailable';
  session: ProviderSession;
}

export interface OrchestrationCommandDispatchResult<T = unknown> {
  receipt: OrchestrationCommandReceipt;
  result: T;
  /** Present only when provider acceptance is known but receipt durability is not. */
  receiptStatus?: 'unavailable';
}

export interface OrchestrationDelegationContext {
  taskId: string;
  /**
   * Transport that owns the task. Present on delegator-side peer records so
   * Activity never offers local-session controls for work running elsewhere.
   */
  environmentKind?: 'current' | 'ssh' | 'peer';
  environmentId?: string;
  environmentName?: string;
  connectionId?: string;
  /**
   * All three name one public delegated-task target: an Agent.
   *
   * archive#3408: `'agent'` is the only one any writer in this repo actually
   * persists — both launch writers (`station-control-delegation.ts`'s
   * delegated-task start and `execution-target-execution.ts`'s foreground
   * dispatch) write it. It was missing from this union, and from the
   * projection allowlist deriving it, so the delegation record for a locally
   * launched task carried no target and `station delegate events` refused the
   * caller's own task. `'station-agent'` and `'agent-app'` are accepted for
   * compatibility; grep found no producer of either.
   */
  targetKind?: 'station-agent' | 'agent-app' | 'agent';
  targetId?: string;
  projectSlug?: string;
  /**
   * archive#1463: how `projectSlug` came to name the project the work lands
   * in. Slugs are locally generated with local dedupe suffixes, so a
   * cross-machine name match is a coincidence, not proof of identity — the
   * durable record says which it was rather than letting every slug read as
   * a verified binding. #1425's portable manifest `id` is the join key that
   * retires this.
   *
   * - `local` — the target is this Station, so the slug IS the local
   *   identity.
   * - `directory-corroborated` — a REMOTE target whose project working
   *   directory is byte-equal to the operator-verified project path for that
   *   environment. Real corroboration of the DIRECTORY, and still not proof
   *   of project identity: #1462 is the standing proof that two projects can
   *   be configured on one directory, so the remote `getProject(slug)` may
   *   have returned either of them. Recorded and disclosed, not silent.
   * - `unverified-cross-machine` — a remote target matched by project *name*
   *   only, or whose configured path equals the verified path only after
   *   normalization/tilde expansion against the probe-captured remote home
   *   (archive#1870). Accepted by the confinement gate, but not raw byte
   *   equality, so it earns no `directory-corroborated` claim. The old
   *   `~/`-relative SUFFIX tolerance is gone: a remote `~/dev/station` no
   *   longer matches `/home/anyone/dev/station` unless the recorded remote
   *   home makes them the same directory.
   *
   * Absent means the record predates this field (archive#1463); it is not a
   * fourth state and must not be read as `local`.
   */
  projectSlugJoin?:
    | 'local'
    | 'directory-corroborated'
    | 'unverified-cross-machine';
  parentTaskId?: string;
  /** Bounded dispatch prompt used only as the delegator-side Activity label. */
  title?: string;
  mode?: string;
  /**
   * The open request the PAIRED Station last reported for this task, on a
   * delegator-side peer record only (`environmentKind: 'peer'`). Copied from
   * that Station's own delegated-task status read (`pendingRequest`), which
   * derives it from its unresolved `request.opened` events; this Station
   * never derives it. Absent means the last status read reported none, or
   * no read has observed one yet. `id` names the request ON THE PAIRED
   * STATION: it is answerable only through
   * `POST /api/orchestration/delegations/:taskId/respond` with the record's
   * `environmentId`, never by a local `respondToRequest`.
   */
  peerPendingRequest?: OrchestrationPeerPendingRequest;
  /**
   * On a delegator-side peer record: the paired Station didn't answer the last
   * reads of this task, so its state is the last known.
   */
  statusUnavailable?: true;
}

/** See `OrchestrationDelegationContext.peerPendingRequest`. */
export interface OrchestrationPeerPendingRequest {
  id: string;
  /** Opening identity minted by the local delegation recorder. */
  instanceId?: string;
  /**
   * Last exact event observed for identity, even when a later read is sparse.
   * Null means no exact event has been observed. Older records omit this field.
   */
  instanceEventId?: string | null;
  /** The paired Station's `requestType`, when it reported a known one. */
  type?: CanonicalRequestType;
  /** The paired Station's request title, bounded. */
  title?: string;
  /**
   * `delegatedInputAnswers`: the request's own `request.opened` event id and
   * the paired Station's Session it is open on (its `currentSessionId`), so
   * an answer can be bound to exactly this request. Present only when the
   * paired Station reported them.
   */
  eventId?: string;
  threadId?: string;
  /** The question as the paired Station presents it, bounded. */
  body?: string;
  /**
   * The paired Station's own check of THIS Station's credential on the
   * route that answers the request. Absent when it did not report one (an
   * older Station).
   */
  callerCanRespond?: boolean;
  approvalOnceUnavailable?: true;
  allowedDecisions?: AllowedApprovalDecision[];
  /** When this Station observed it on the paired Station's status read. */
  observedAt: string;
}

type CanonicalRequestType = Extract<
  CanonicalRuntimeEvent,
  { method: 'request.opened' }
>['requestType'];

/**
 * Server-issued provenance for the input that created or currently drives a
 * conversation. Absent means Station cannot prove a supported origin.
 * Client UI source hints and reported device surfaces never populate this.
 */
export type OrchestrationInputOrigin = {
  kind: 'delegation';
  taskId: string;
  title?: string;
};

/**
 * WHICH arm decided a session's open requests cannot be answered here, kept
 * so a misfiring one is distinguishable ever after: `past_resume` (the
 * session's own folded state says the work cannot pick up again) vs
 * `provider_absent` (the serving process has no adapter for the provider at
 * all). A spike in the second is the shape a broken plugin load makes.
 *
 * This vocabulary is fixed by `projectRequestAnswerability`
 * (`src-server/services/orchestration/open-requests.ts`), which is the only
 * producer. Do not mint further terms here without an arm that computes one.
 */
export type RequestAnswerabilityQualification =
  | 'past_resume'
  | 'provider_absent';

/**
 * Whether anything in the SERVING process could still answer an open request
 * on this session, as observed at the moment the summary was emitted
 * (archive#1745 / ADR 0012).
 *
 * `answerable: false` is not a claim that anything was cancelled — nothing is
 * written and nothing is resolved. It says that when this response was built,
 * no path existed by which the request could be answered, so a surface
 * offering Allow/Deny would be offering an action that dispatches into
 * nothing. Read the same session a moment later, or through a different
 * Station instance, and the answer may differ: two of the three inputs
 * (thread attachment, adapter registration) are process-local and
 * time-varying, which is precisely why the negative arm carries `observedBy`
 * and `observedAt`. Without them a consumer would read "this session is
 * unanswerable" — timeless and universal — when the truth is "the serving
 * process held no adapter for it at 12:04:03".
 *
 * CONSUMERS ANNOTATE, THEY DO NOT SILENTLY FILTER. Rendering the basis is
 * what keeps the claim honest; dropping the row on one surface while another
 * still shows it is the divergence this decoration exists to end. The one
 * deliberate, documented exception is the attention projection, whose badge
 * is a count of ACTIONABLE items and which subtracts INTO the notification
 * popover rather than out of existence.
 *
 * ═══ CONSULT THIS ONLY WHERE A REQUEST IS ACTUALLY OPEN. ═══
 *
 * The subject of the sentence is THE REQUEST, not the session, and the two
 * come apart in the most ordinary state this system has. `turn.completed`
 * folds a session to `completed` (`session-lifecycle-service.ts`); recovery
 * deliberately skips already-closed sessions at boot
 * (`orchestration-session-state.ts`), so every previously-finished session is
 * DETACHED after a restart; and a detached `completed` session takes the
 * `past_resume` arm. **`answerable: false` is therefore the steady state of
 * the entire completed-conversation inventory** — correctly, because a
 * request on such a session could not be answered here. It says nothing
 * whatever about whether one exists.
 *
 * A consumer that reads this as "something is wrong with this session" will
 * de-count, demote, or annotate every conversation the user ever finished.
 * That defect reached three
 * surfaces at once: a sidebar badge that silently read 0 instead of naming
 * unseen completed work, a Home row rendering "Done" directly above
 * "Unanswerable", and a delegated-task card annotating every clean finish.
 *
 * So: gate every read on the session actually awaiting a response —
 * `pendingReview`, `needs_input`, `review_pending`, an open `request.opened`
 * you already hold — exactly as `attention-projection.ts` does by evaluating
 * it only for `requestKind: 'orchestration'` approval notifications. If you
 * cannot name the open request your surface is deciding about, this field is
 * not the one you want.
 *
 * The positive arm deliberately carries no basis. A stale `answerable: true`
 * is backstopped by enforcement — `respondToRequest`/`sendTurn` reject on
 * adapter absence regardless of what any summary said — so it cannot make
 * anything falsely executable, and the surfaces that need the basis are the
 * ones that suppress or disable.
 */
export type RequestAnswerability =
  | { answerable: true }
  | {
      answerable: false;
      qualification: RequestAnswerabilityQualification;
      /** Identity of the Station process that made this observation. */
      observedBy: string;
      /** ISO timestamp at which that process made it. */
      observedAt: string;
    };

const REQUEST_ANSWERABILITY_QUALIFICATIONS: readonly string[] = [
  'past_resume',
  'provider_absent',
];

/**
 * Make a value received OVER THE WIRE into an honest `RequestAnswerability`.
 *
 * The required-member design enforces at CONSTRUCTION, which is exactly where
 * a cross-process boundary is not: `(await response.json()) as { data?:
 * OrchestrationSessionSummary[] }` is an ASSERTION, not a validation, so a
 * peer older than ADR 0012 sends no decoration and every element is typed
 * with a required field that is `undefined` at runtime. A consumer folding
 * `session.answerability.answerable` then throws. This is the one place that
 * cannot be closed by the type, so it is closed by hand — in ONE function,
 * used by every boundary (the SDK's fetch helpers and the server's
 * remote-session reader), because two hand-written normalizers is the
 * divergent-copy disease this whole change is about.
 *
 * ABSENT → `{ answerable: true }`, and that is not a guess dressed as an
 * observation: the reader cannot observe a remote's adapter registry or
 * thread attachments, so it has no standing to claim `unanswerable`, and the
 * absence of a claim is not a claim. It also matches the disclosed permissive
 * direction — a card that renders and whose action fails loudly at the
 * server, rather than a live approval silently hidden.
 *
 * A NEGATIVE ARM MISSING ITS BASIS is downgraded the same way. `answerable:
 * false` without `observedBy`/`observedAt` is precisely the unattributed,
 * timeless label the arm's required basis exists to prevent; forwarding it
 * would let a peer launder a label through a type that promises a
 * derivation. An unknown `qualification` is treated the same, because a term
 * no arm computes is a claim nothing derives.
 *
 * A fully-stated negative arm passes through UNTOUCHED, including its own
 * `observedBy` — the remote's answer is the remote's, and overwriting it here
 * would replace a real observation with a local guess.
 */
export function normalizeRequestAnswerability(
  value: unknown,
): RequestAnswerability {
  if (typeof value !== 'object' || value === null) return { answerable: true };
  const candidate = value as Record<string, unknown>;
  if (candidate.answerable !== false) return { answerable: true };
  const { qualification, observedBy, observedAt } = candidate;
  if (
    typeof qualification !== 'string' ||
    !REQUEST_ANSWERABILITY_QUALIFICATIONS.includes(qualification) ||
    typeof observedBy !== 'string' ||
    observedBy.length === 0 ||
    typeof observedAt !== 'string' ||
    observedAt.length === 0
  ) {
    return { answerable: true };
  }
  return {
    answerable: false,
    qualification: qualification as RequestAnswerabilityQualification,
    observedBy,
    observedAt,
  };
}

/**
 * Apply {@link normalizeRequestAnswerability} to anything carrying the member.
 * Generic over the shape so the four wire shapes share one call site style.
 */
export function withNormalizedAnswerability<
  T extends { answerability: RequestAnswerability },
>(value: T): T {
  return {
    ...value,
    answerability: normalizeRequestAnswerability(value.answerability),
  };
}

/**
 * THE copy every surface renders for an unanswerable session (archive#1780/
 * #1781/#1782/#1783), so the four of them cannot tell four different stories
 * about one observation. `null` for the positive arm: there is nothing to
 * annotate, and returning a string there would invite a surface to render
 * "answerable" as a claim the positive arm deliberately carries no basis for.
 *
 * The sentence names all three things the negative arm knows, because
 * dropping any of them reintroduces the label the arm exists to prevent:
 * WHICH arm fired (`qualification`), WHO observed it (`observedBy`), and
 * WHEN (`observedAt`). "This session is unanswerable" is timeless and
 * universal; "the serving Station held no adapter for provider 'acme' at
 * 2026-08-03T12:04:03.000Z" is a record of one process's observation, which
 * is all that was ever true.
 *
 * `observedAt` is rendered VERBATIM rather than localised. It is the
 * observing process's clock, not the reader's — a cross-process claim
 * reformatted into the reader's timezone silently reattributes it — and a
 * verbatim ISO string is the same bytes in every consumer and every test,
 * which is what makes the copy contract checkable at all.
 *
 * `provider` is optional because not every caller has the session in hand
 * (the CLI joins by thread id; a notification row joins by summary). When it
 * is absent the sentence says so rather than naming a provider it does not
 * know — an honest gap, never an invented id.
 */
export function unanswerableRequestNotice(
  answerability: RequestAnswerability,
  options?: { provider?: string },
): string | null {
  if (answerability.answerable) return null;
  const cause =
    answerability.qualification === 'provider_absent'
      ? options?.provider
        ? `no adapter for provider '${options.provider}'`
        : 'no adapter for that provider'
      : 'the session cannot resume';
  return `Unanswerable by the serving Station (${cause}) — observed by ${answerability.observedBy} at ${answerability.observedAt}.`;
}

/**
 * The honest gap when a consumer could not JOIN a request to a session
 * summary at all — distinct from an observed `answerable: true`, and never
 * collapsed into it (`docs/guides/code-quality.md`, "a default that
 * decides"). Nothing was observed, so nothing is claimed; the row still
 * renders and its action still dispatches, because a consumer that could not
 * look has no standing to gate anything.
 */
export function unknownAnswerabilityNotice(subject?: string): string {
  return subject
    ? `Answerability unknown — no session summary was joined for ${subject}.`
    : 'Answerability unknown — no session summary was joined for this request.';
}

/**
 * archive#4054: a process-local observation made by the turn-stall watchdog,
 * not a lifecycle verdict. It is deliberately absent after the next observed
 * progress event or turn end; a quiet provider run can be expected rather
 * than anomalous (notably long tool calls on muse and station-agent).
 */
export interface TurnProgressSilence {
  detectedAt: string;
  windowMs: number;
  silentSinceEventAt: string;
  provider: ProviderSession['provider'];
}

/**
 * The watchdog's one progress derivation for an active turn. Consumers must
 * render this projection and must not infer silence from `lastEventAt`: that
 * timestamp covers every canonical event, while the watchdog intentionally
 * recognizes only its narrower progress vocabulary (#2959/#3031).
 */
export interface TurnProgressObservation {
  /** Execution Session observed by the watchdog, when reported by the host. */
  threadId?: string;
  /** Turn observed by the watchdog, when reported by the host. */
  turnId?: string;
  lastProgressEventAt: string;
  progressSilence?: TurnProgressSilence;
}

/**
 * #2309: the server's one projection of what a conversation is doing right
 * now, folded from committed canonical events across every execution child
 * of the conversation. Clients render this instead of re-deriving liveness
 * from the event stream; a content delta on its own never implies an open
 * turn.
 *
 * `openTurn` is the SAME fold `hasActiveTurn` uses (the shared open-turn step
 * in `session-lifecycle-service.ts`), so the two cannot disagree for a
 * thread. Background engine work outside an open turn (a backgrounded
 * subagent's progress, approvals between turns) never opens a turn here; it
 * shows only as `lastActivityAt`/`lastTool`.
 */
export interface ConversationTurnActivity {
  conversationId: string;
  /** Execution child the server would continue, even when no turn is open. */
  currentThreadId?: string;
  /**
   * Running children reported by the engine across this conversation's
   * execution lineage. This never implies an open turn and never enables
   * Stop or Steer. `followUpPending` is a bounded provider observation after
   * child settlement, and may be present with count zero.
   */
  runningChildWork?: {
    count: number;
    producers: import('./child-work.js').ChildWorkProducer[];
    oldestStartedAt?: string;
    followUpPending?: true;
  };
  /**
   * The `global_sequence` of the newest committed event folded into this
   * value. Several carriers deliver it (snapshot rows, stream frames, list
   * items, open resolutions); a client keeps the value with the highest
   * `asOfSequence` and discards older ones.
   */
  asOfSequence: number;
  /**
   * The open turn of the conversation's CURRENT execution child (the one the
   * server continues), absent when it has none. An open turn on an earlier,
   * retired child is never reported here. Continuation, handoff and context
   * boundaries refuse while a predecessor's turn is active, so on the
   * product's own paths such a turn is stuck (typically a crash with no
   * boundary row). Nothing refuses a `sendTurn` addressed directly to a
   * retired child's thread, though, so an API caller can run a real turn
   * there that this field will not show.
   */
  openTurn?: {
    turnId: string;
    /** The execution child (orchestration thread) running the turn. */
    threadId: string;
    /** `createdAt` of the turn's first `turn.started`; a steer keeps it. */
    startedAt: string;
    /**
     * #2324: `'provider'` when the engine opened this turn on its own (see
     * `PROVIDER_TURN_TRIGGER`) — a reply no send asked for. Read from the
     * turn's first `turn.started`, never inferred. A client must not treat
     * it as the answer to a send it is still waiting on.
     */
    trigger?: 'provider';
  };
  /** `createdAt` of the newest committed event on any child. */
  lastActivityAt?: string;
  /**
   * Tool calls started inside the open turn with no terminal yet, oldest
   * first (the most recently started is last). Absent when the list is
   * empty. A call still running when its turn closes is dropped, not
   * settled: its fate is the adapter's to report.
   */
  runningTools?: Array<{ name: string; callId: string; startedAt: string }>;
  /** The newest tool terminal on any child, in or out of a turn. */
  lastTool?: {
    name: string;
    callId: string;
    outcome: 'success' | 'error' | 'cancelled' | 'unresolved';
    completedAt: string;
  };
  /**
   * The turn-stall watchdog's own silence marker for `openTurn`, passed
   * through unchanged. Present only while the watchdog holds it for that
   * exact turn; never re-derived from `lastActivityAt`.
   */
  progressSilence?: TurnProgressSilence;
}

/**
 * #2269: the finite per-TURN supervision an adapter declared for one turn
 * (never an aggregate budget across later continuations or new turns).
 *
 * Distinct windows: `totalLimitMs` is an absolute wall-clock ceiling from
 * `startedAt` that no activity or approval can move; `idleLimitMs` fires
 * after a full window with no verified protocol activity measured from the
 * last verified activity (turn start initially), NOT from `startedAt`.
 * Each bound appears only when one was declared for the turn, because only
 * then does anything enforce it: `deadlineAt`/`totalLimitMs` together for a
 * total budget, `idleLimitMs` for an idle bound. Muse declares neither by
 * default (#2269), so its declaration usually carries no bound at all,
 * which means exactly that: Station will not end this turn on a schedule of
 * its own. A provider with no supervision publishes no declaration at all
 * (honest unknown, never a deadline derived from RPC/discovery timeouts or
 * request metadata).
 *
 * Producer rule: only the adapter that owns the child process may publish
 * these facts (on its own `turn.started` metadata), and only the delegation
 * projection may forward them. Request/child/user metadata is never a
 * source — it is untrusted input, not a budget override.
 */
export interface TurnSupervisionFacts {
  provider: ProviderSession['provider'];
  turnId: string;
  startedAt: string;
  /** Absolute wall-clock deadline (ISO timestamp); only with a declared total. */
  deadlineAt?: string;
  /**
   * Idle window, only when one was declared: full silence of verified
   * protocol activity this long ends the turn. Declared at turn start; the
   * owning adapter may suspend it for known in-progress work. Muse suspends
   * it while a tool is in flight and for the whole time a turn is held open
   * for background work (#2300); a held turn has no idle or post-terminal
   * bound and runs until muse finishes it or someone stops it, whatever this
   * value says. Absent: no idle bound; a silent turn is surfaced as silence
   * (`TurnProgressObservation.progressSilence`), not ended.
   */
  idleLimitMs?: number;
  /** Declared absolute turn budget in milliseconds; never rescheduled by activity. */
  totalLimitMs?: number;
}

/**
 * A compact, server-derived explanation for a session's CURRENT non-clean
 * ending. It is intentionally not a transcript excerpt: `detail`, when
 * present, is already one bounded, human-shaped line suitable for an inbox.
 *
 * Absent means either that the session finished cleanly or that Station has
 * no attributable terminal fact. Consumers render this projection; they must
 * not reconstruct a cause from lifecycle state, transport status, or logs.
 */
export interface TerminalAttribution {
  code?: ProviderFailureCode;
  turnId?: string;
  kind:
    | 'requested_stop'
    | 'stall_stop'
    | 'runtime_error'
    | 'timeout'
    | 'no_output'
    | 'exit'
    /**
     * #2310 review M1/F2: the conversation's only sends did not take and no
     * activity has been recorded since. Derived from `sendTurn` command
     * receipts, since a send that does not take publishes no runtime event.
     * `send_refused`: Station refused a send before it started (an
     * execution-phase refusal; authorization refusals never count).
     * `send_failed`: a send failed without that certainty — it may have
     * reached the provider — and nothing has been recorded since.
     */
    | 'send_refused'
    | 'send_failed';
  detail?: string;
}

export interface OwnedSessionActivity {
  runningChildCount: number;
  pendingStopCount: number;
  pendingStops: Array<{
    custody: 'local' | 'peer' | 'unknown';
    reason: string;
    count: number;
  }>;
}

/** #4568: a person's engine start waiting for the one engine-start slot. */
export interface EngineStartWaitObservation {
  /** When this start was queued behind another engine start. */
  since: string;
}

/**
 * #4568: the orchestration stream's `orchestration:engine-start-wait` frame.
 * `wait` is the current observation, or `null` once the start was admitted,
 * cancelled, timed out or failed. Sent when it changes and, for every wait
 * still pending, when a stream opens or replaces its snapshot. A first start
 * has no Session summary yet; `pendingStart` identifies its cancellable
 * preparation without asserting that a provider Session exists.
 */
export interface OrchestrationEngineStartWaitFrame {
  threadId: string;
  wait: EngineStartWaitObservation | null;
  /** An owned first start is still cancellable, including after capacity admission. */
  pendingStart?: true;
}

export interface WorkspaceFileCollision {
  otherSessionId: string;
  paths: string[];
}

export type WorkspaceWriter =
  | { kind: 'anonymous' }
  | {
      kind: 'chat' | 'task';
      id: string;
      name: string;
      waitingFor?: 'approval' | 'answer';
      yours?: true;
    };

export interface OrchestrationSessionSummary extends ProviderSession {
  /** Other live writers in this execution's folder, scoped to the reader. */
  workspaceWriters?: WorkspaceWriter[];
  workspaceFileCollisions?: WorkspaceFileCollision[];
  /** Soonest armed check-back in this conversation; approval proposals are excluded. */
  nextWakeUpAt?: string;
  /** Aggregate owned execution activity; the parent's own event fold is retained. */
  ownedWork?: OwnedSessionActivity & {
    state: 'running' | 'stopping' | 'waiting-on-peer' | 'unknown';
    ownLifecycleState: SessionLifecycleState;
  };
  /** Current adapter declaration, projected at read time. */
  durability?: ProviderDurabilityProfile;
  controlMode: SessionControlMode;
  /**
   * REQUIRED, and that is the point (ADR 0012 / archive#1778). The consumer
   * sweep found six independent emission routes for this shape and no
   * natural choke point, so convention cannot enumerate them — the compiler
   * can. A seventh emission path, or a sixteenth consumer that constructs
   * one, is a compile error rather than a summary that silently carries the
   * pre-decoration answer. `packages/contracts/src/__tests__/
   * orchestration-answerability.test.ts` pins that with `@ts-expect-error`.
   */
  answerability: RequestAnswerability;
  attachedSource?: AttachedSessionSourceMetadata;
  /**
   * Present when `cwd` is a folder Station created for this chat rather than
   * one the user chose: an otherwise-unbound ACP or confined Codex session
   * runs under `<stationHome>/runtime/<engine>-workspaces/session/<digest>`,
   * and (#4389) a chat with no Project runs in `<stationHome>/scratch/<id>`.
   * New Windows folders substitute a per-Station root outside private data.
   * The server decides (`isStationChatFolder`), so clients say
   * "No project" instead of printing a hash path, and never match the path
   * themselves.
   */
  cwdManagedWorkspace?: true;
  /**
   * #4433: the approval mode this session's engine last reported applying
   * (the newest `session.configured` or `turn.started` carrying
   * `metadata.approvalMode`). Durable, so a client that reopens or resyncs
   * a chat shows what the engine reported instead of falling back to the
   * inherited default until the next report.
   */
  appliedApprovalMode?: ApprovalMode;
  /**
   * #6067: the Station tools this Session's latest start delivered, or the
   * one reason it has none, from the resolver's receipt and the engine's
   * tool-server outcome (`chatStationTools`). Absent when nothing was
   * recorded: the Station-wide switch was off at the start, the start named
   * no Agent, or the host predates the field.
   */
  stationTools?: ChatStationTools;
  /**
   * Where its question was asked, when that was a channel or a Task: the
   * answer shows there, so lists of chats leave it out. Gone as soon as the
   * person writes in the chat itself.
   */
  askedIn?: ChatAskedIn;
  /** The latest engine-confirmed mode on this execution Session. */
  currentModeId?: string;
  /** Reviewer reported by the engine for this binding. Unknown if omitted or unrecognized. */
  reportedApprovalReviewer?: EngineApprovalReviewer;
  isLoaded: boolean;
  isPersisted: boolean;
  eventCount: number;
  /**
   * Provenance of the most recent `turn.started` event, when that exact event
   * carried a valid origin. The whole member is absent when the latest turn
   * carried none; consumers must not substitute an "unknown" origin.
   *
   * `hasOtherOrigins` compares actor + reported surface across attributed
   * turns. Build changes alone do not turn one device/surface into two origins.
   */
  turnOrigin?: {
    latest: ClientOrigin;
    hasOtherOrigins: boolean;
  };
  /**
   * `'provider'` when this session's most recent `turn.started` is a turn the
   * engine opened on its own (`isProviderTriggeredTurn`): a reply to
   * background work, not to a send. Absent for any other latest turn. An
   * inbox reads it so an engine-opened turn does not bring back a
   * conversation the person dismissed.
   */
  latestTurnTrigger?: 'provider';
  lastEventAt?: string;
  lastEventMethod?: CanonicalRuntimeEvent['method'];
  /** Current terminal runtime error text when the event fold can prove one. */
  lastRuntimeErrorMessage?: string;
  /**
   * #3157: that terminal runtime error is a provider usage limit
   * (`UsageLimitFailureDetails`). Clients hold queued follow-ups on it.
   */
  lastRuntimeErrorUsageLimit?: true;
  /** Reason from the latest non-recovery turn abort, when it is terminal. */
  lastTurnAbortReason?: string;
  /**
   * Present when this Session's latest turn completed because the engine
   * reached its output limit (`turn.completed` `finishReason: 'max-tokens'`),
   * so its reply is incomplete. Absent while a later turn runs, for every
   * other ending, and for engines that report no finish reason. Absent on
   * older hosts.
   */
  lastTurnCutOff?: 'max-tokens';
  /**
   * The identity of the terminal fact this summary's end time and
   * `lastTurnCutOff` come from: the turn (and, when the engine stamps one, the
   * invocation) of the Session's latest turn that has its own `turn.completed`,
   * `turn.aborted` or `runtime.error`. A client orders this summary's outcome
   * against a card by identity, never by timestamp, which a host clock that
   * steps backward can invert. Absent when no terminal fact was observed, when
   * the only error names no turn, and on older hosts, whose clients fall back
   * to time. See `summaryTerminalIdentity`.
   */
  lastTurnTerminalTurnId?: string;
  /** The invocation of the terminal fact in `lastTurnTerminalTurnId`, when it has one. */
  lastTurnTerminalInvocationId?: string;
  /**
   * The host's own order for that terminal fact: the event store's global
   * sequence of the same terminal event, monotonic across every Session. Turn
   * and invocation ids say whether two facts name the same turn, never which
   * is later; this says which is later, so an older summary never restores a
   * cut-off or reopens a card for a turn that has since finished. A
   * process-level error that names no turn carries its own sequence here
   * with no `lastTurnTerminalTurnId`: it is not assigned to a turn, and a
   * client orders it by this sequence like any other terminal fact. Absent
   * where the host built the summary without it, and on older hosts.
   */
  lastTurnTerminalSequence?: number;
  /**
   * The identity of the turn running now, by the lifecycle's own anchor (the
   * latest turn and invocation a start accepted). Present only while a turn is
   * open. A client that reopens a card from this summary waits on this turn,
   * not on the turn the card last finished. Absent on older hosts. See
   * `summaryActiveIdentity`.
   */
  activeTurnId?: string;
  /** The invocation of the running turn in `activeTurnId`, when it has one. */
  activeInvocationId?: string;
  /**
   * The global sequence of the running turn's start event, present with
   * `activeTurnId`. Compared against a card's recorded sequence it tells a
   * summary of an earlier moment from the current one.
   */
  activeTurnSequence?: number;
  /** Present only while this process is watching this session's active turn. */
  turnProgress?: TurnProgressObservation;
  /**
   * #4568: present only while a person's engine start for this Session (a cold
   * follow-up's respawn, or a credential-profile restart of a person's turn)
   * is queued behind another engine start. Process memory, never persisted;
   * removed when the start is admitted, cancelled, times out or fails.
   */
  engineStartWait?: EngineStartWaitObservation;
  /**
   * #2309: the activity of the conversation this session belongs to (every
   * execution child, not just this one). Absent on servers without the
   * projection and for sessions with no conversation lineage.
   */
  conversationActivity?: ConversationTurnActivity;
  /** Durable current execution child for this row's conversation, when read. */
  currentSessionId?: string;
  /**
   * The conversation's queued messages wait for a person to pick a model: the
   * engine no longer offers `model`. Only on the conversation's current
   * Session. Absent on older hosts.
   */
  heldQueue?: { model: string };
  /** Authoritative unresolved request ids when this summary carries a reader. */
  openRequestIds?: string[];
  /** Current requests that suspend progress; absent on older hosts. */
  blockingOpenRequestIds?: string[];
  /** Display-only kinds of unresolved requests; never changes request routing. Absent on older hosts. */
  openRequestKinds?: Record<string, 'input' | 'approval'>;
  lifecycleState?: SessionLifecycleState;
  previousLifecycleState?: SessionLifecycleState;
  /**
   * When the event that produced the current `lifecycleState` was recorded.
   * For a finished session this is the real finish time, which `updatedAt`
   * and `lastEventAt` are not (later bookkeeping events move them). Absent
   * when no event in the folded window changed the state; consumers then
   * fall back to `updatedAt`.
   */
  lifecycleChangedAt?: string;
  transitionReason?: SessionTransitionReason;
  transitionSource?: SessionTransitionSource;
  /**
   * How the latest turn was cut off, while that is the Session's state
   * (`isRecordedInterruption`). Absent for a reason Station does not know.
   */
  interruptedWork?: InterruptedWork;
  pendingReview?: boolean;
  /** Current turn only. A matching committed terminal supersedes the loss. */
  turnObservationLost?: TurnObservationLoss;
  blockedReason?: string;
  failureCode?: string;
  /**
   * The engine's classification of the `runtime.error` that supplied
   * `blockedReason`, when it carried one. Absent for unclassified errors,
   * exits and older records.
   */
  terminalFailure?: SessionFailureClassification;
  /**
   * Compact attribution for the current failed/stopped outcome. This is
   * absent for clean completion and for terminal sessions with no known cause.
   */
  terminalAttribution?: TerminalAttribution;
  projectSlug?: string;
  /** Durable conversation identity; may differ from this child session thread. */
  conversationId?: string;
  /** Server-resolved Station/Environment namespace that owns the conversation. */
  environmentId?: string;
  /**
   * archive#1462: present only when this Station could NOT attribute the
   * session to exactly one project — today, a read-only-attached session
   * whose working directory is configured as more than one project. It
   * carries the named candidates instead of an arbitrary winner, and
   * `projectSlug` is deliberately absent alongside it.
   *
   * Any surface that LABELS a session's project must render this state
   * rather than imply one of the candidates or fall back to "Unassigned"
   * (which would read as "no project" when the truth is "too many") — see
   * `sessionProjectLabel` in `sessionDisplay.ts`, which is the one helper
   * every such surface goes through, Home's project grouping included
   * (archive#3227 A3).
   *
   * Project-SCOPED collections are a deliberate, disclosed exception: a
   * surface that answers "which sessions belong to project X" is addressed
   * by exactly one project, and an ambiguous session has no such address.
   * `OrchestrationService.listProjectSessionBoard` therefore omits it from
   * every candidate project's board rather than claiming membership of each
   * — the alternative asserts the binding twice instead of zero times. The
   * accepted gap is that project context carries no "N sessions could not be
   * attributed" signal yet; that needs a project-context affordance of its
   * own and is tracked as archive#1519, not silently absorbed.
   *
   * `omittedCandidates` is the number of further candidates the read side
   * bounded away (`ATTACHED_SESSION_PROJECT_CANDIDATES_MAX`); when present,
   * the rendered list is a prefix and must say so.
   */
  projectAttribution?: {
    state: 'ambiguous';
    candidates: string[];
    omittedCandidates?: number;
  };
  projectLayoutSlug?: string;
  assignedAgentSlug?: AgentId;
  /**
   * A normalized, bounded title derived from the first meaningful user turn.
   * It is display-only: absent for promptless or earlier sessions and never
   * replaces the durable event transcript.
   */
  displayTitle?: string;
  /** `'user'` when `displayTitle` is a name a person gave the conversation. */
  titleSource?: 'user';
  /** See {@link ConversationListItem.canRename}. Absent means no. */
  canRename?: boolean;
  delegation?: OrchestrationDelegationContext;
  /**
   * #2456: this session's child work — `children` (what its engine reports
   * running under it; process-local like `turnProgress`, absent when nothing
   * was observed) and `asChild` (a Station delegate as its parent's child).
   * See `SessionChildWork`.
   */
  childWork?: SessionChildWork;
  /** Closed, server-derived input provenance; unknown origins stay absent. */
  inputOrigin?: OrchestrationInputOrigin;
  /**
   * Latest model Station itself requested/configured, from
   * session.configured/turn.started metadata. archive#1182: despite the
   * historical "provider-confirmed" framing, this is a requested value, not
   * an observation — it echoes back Station's own connection/turn model
   * selection, never something the runtime independently reported. See
   * `reportedModel` for the runtime's own claim, when one is available.
   */
  effectiveModel?: string;
  /** Additive explicit name for `effectiveModel`'s requested-only meaning. */
  requestedModel?: string;
  /** Model identity from an accepted adapter configuration event, if any. */
  appliedModel?: string;
  /** Latest bounded requested model controls; absent for old events. */
  effectiveModelOptions?: Record<string, string | number | boolean>;
  /** Accepted at session start; preserved independently from reported model. */
  modelLaunchPlan?: ModelLaunchPlan;
  /**
   * archive#1182: the model identity a runtime independently reported for
   * this session (e.g. the Claude Agent SDK's per-turn assistant-message
   * model, Codex's thread/start response, an ACP agent's own model-category
   * config option, an Ollama chat response's `model` field) — distinct from
   * `effectiveModel` and never derived from it. Absent when the connected
   * engine exposes no such signal (a disclosed gap, not a zero value) or on
   * sessions persisted before this field existed. A mismatch between this
   * and `effectiveModel` is the exact disagreement this ticket exists to
   * surface, not an error state.
   */
  reportedModel?: string;
  /**
   * True when the session has an open turn: the most recent of
   * turn.started/turn.completed/turn.aborted/session.exited in the event log
   * is a turn.started. Stays true across an in-turn approval pause
   * (request.opened/resolved don't close the turn). Drives deploy-time
   * drain checks (roadmap #761): a restart while this is true would
   * silently kill an in-flight External-agent subprocess.
   */
  hasActiveTurn?: boolean;
  /**
   * Read-only attached sessions only: whether the harness that wrote the
   * transcript is still working on it, derived at read time
   * ({@link AttachedSourceActivity}). Absent on older hosts and on every
   * other session.
   */
  attachedSourceActivity?: AttachedSourceActivity;
  /**
   * #2310: true when this session is a **Draft** — it exists, but no turn has
   * started and no send was attempted anywhere in its CONVERSATION's lineage
   * (the root Session and every continuation/handoff child), and nothing in
   * that lineage produced turn, content or tool events. A session that
   * carries history from elsewhere is never a Draft: read-only attached, an
   * adopted continuation, a Station-dispatched delegation (its prompt exists
   * by construction), or a fork target (it carries copied messages).
   *
   * A send that was attempted and did not take is not a Draft either: with
   * no activity recorded since, that session carries
   * `terminalAttribution.kind` `send_refused` or `send_failed` with the same
   * reason in `blockedReason`, and reads Failed through `isFirstSendFailure`
   * (`@kontourai/station-contracts/session-attention`). `lifecycleState`
   * is NOT rewritten — it stays the event fold, because control paths
   * (continuation, manual transitions) read it as runtime truth; a consumer
   * must not test `lifecycleState === 'failed'` for this case. A send
   * refused for authorization or ownership (a caller who cannot act on the
   * session) changes nothing.
   *
   * Lineage-aware on purpose: a continuation child minted for the NEXT turn,
   * or a root whose turns all ran in children, has no activity of its own and
   * is not a Draft.
   *
   * `false` is a derived "not a draft". ABSENT means the reader that built
   * this summary did not consult the lineage, so no draft claim is made — a
   * consumer must test `=== true`, never `!== false`.
   *
   * Freshness: a client learns that a Draft ended only by re-reading the
   * summary. The sending device re-reads on its own send; other devices depend
   * on the event stream refreshing the session read-model while a Chat pane
   * (docked or full-screen) for that Station is mounted (#2307; superseded by
   * #2309 Phase B).
   *
   * Unrelated to composer draft text (unsent input kept per device).
   */
  draft?: boolean;
}

export interface OrchestrationSessionDetail {
  session: OrchestrationSessionSummary;
  events: CanonicalRuntimeEvent[];
  /** Latest bounded recovery state, when Station observed a recoverable failure. */
  recovery?: ConnectionRecoveryProjection;
}

/**
 * Why a bounded read handed back less than the stored event — archive#3386.
 *
 * Absent means nothing was withheld. Present, it names WHICH budget fired, in
 * the `<what>_limit` vocabulary the attached-transcript reader already labels
 * its own bounded reads with (`AttachedSessionSourceOutcome`'s
 * `byte_limit`/`line_limit`), rather than a second spelling of one idea:
 * - `byte_limit` — the serialized payload exceeded the per-event ceiling and
 *   was reduced to its identity fields. The prompt, the attachments and every
 *   other field are absent from THIS read; they are still in the store.
 * - `output_limit` — a tool result's `output`/`error` was cut to the
 *   per-field ceiling. The rest of the payload is intact. `error` is always
 *   cut as text it was sent as. `output` is cut as text too, but — archive#3462
 *   — a non-string `output` (contract-typed `unknown`; real producers send
 *   structured results) is JSON-serialised first, so its cut text may be a
 *   truncated JSON fragment rather than valid JSON, and is not meant to be
 *   parsed back: it exists to show a bounded preview, not to round-trip the
 *   value.
 *
 * The distinction a consumer cannot make without it: bytes withheld by a read
 * budget look exactly like a blob reclaimed by retention, and an elided
 * `turn.started` looks exactly like a turn that never carried a prompt.
 */
export type RuntimeEventElisionReason = 'byte_limit' | 'output_limit';

export interface OrchestrationSequencedEvent {
  /**
   * The event's position, in the number space of the read that returned it:
   * - in an event WINDOW (`OrchestrationSessionEventWindow`,
   *   `OrchestrationConversationEventWindow`) it is the GLOBAL stream
   *   sequence — the same space as the window's `watermark` and as the live
   *   SSE frame ids a reader stitches past that watermark;
   * - in an event PAGE (`OrchestrationSessionEventPage`) it is the per-thread
   *   sequence, the same space as that page's `nextSequence` cursor.
   */
  sequence: number;
  event: CanonicalRuntimeEvent;
  /**
   * Set only when THIS read withheld part of the stored payload — never a
   * statement about the event as persisted (archive#3386).
   */
  elided?: RuntimeEventElisionReason;
}

/**
 * A forward page of ONE thread's events. Unlike the event windows, its
 * `events[].sequence` and `nextSequence` are the thread's own ordinal
 * (monotonic within this thread only), not the global stream sequence.
 */
export interface OrchestrationSessionEventPage {
  session: OrchestrationSessionSummary;
  events: OrchestrationSequencedEvent[];
  hasMore: boolean;
  /** Per-thread sequence to resume from. */
  nextSequence: number;
  /**
   * #5077: the thread's highest per-thread `sequence` (0 for none), read in
   * the same snapshot as `events`. Per-thread sequences may have gaps once
   * rows are compacted, so `session.eventCount` is a count and not a bound
   * on any sequence or cursor; this is. Optional because older hosts omit
   * it. Their logs are gap-free, so their `session.eventCount` equals it.
   */
  highWaterSequence?: number;
}

/** Derived SSE envelope routing, resolved from Station's lineage at delivery time. */
export interface OrchestrationConversationStreamBinding {
  conversationId: string;
  currentSessionId: string;
  /**
   * #2309: the conversation's activity AS OF DELIVERY — the fold's current
   * value when the frame is written, not a snapshot taken at this frame's
   * own commit, so a replayed or buffered frame can carry a newer value than
   * its event. Present on turn/tool/terminal and session start frames and,
   * at most once per second per execution child, on other frames (content
   * deltas, tool progress). That coalescing keeps the first frame of each
   * window and drops the trailing edge, so `lastActivityAt` delivered here
   * can lag the newest committed event by up to a second until the next
   * activity-bearing frame. Keep the value with the highest `asOfSequence`.
   */
  activity?: ConversationTurnActivity;
}

/** Versioned bounded hydration contract for one orchestration session. */
export interface OrchestrationSessionEventWindow {
  protocolVersion: 1;
  session: OrchestrationSessionSummary;
  /** Numbered by GLOBAL stream sequence, the same space as `watermark`. */
  events: OrchestrationSequencedEvent[];
  hasMore: boolean;
  nextCursor?: string;
  /**
   * The page's oldest event is its oldest turn's `turn.started`, re-added
   * across events the page's budget left out: the page is not contiguous, and
   * `nextCursor` reads that gap first. Absent when the page is contiguous, and
   * from hosts that predate the field.
   */
  turnStartDetached?: true;
  /** Thread-filtered stream watermark at the snapshot transaction boundary. */
  watermark: number;
  /**
   * Session's latest tool start in its latest turn, as of `watermark`,
   * independent of the transcript window's event/byte caps. The name is at
   * most 256 UTF-8 bytes. `null` means no usable bounded fact; absence means
   * this read does not support the projection. Never use an event fallback
   * for `null`, which also clears activity when a different turn starts.
   * Re-announcing the same turn (steering) preserves that turn's last tool.
   */
  latestTool?: { turnId: string; name: string } | null;
}

/**
 * Bounded transcript projection for one durable conversation. The contained
 * runtime events retain their exact child-session `threadId`; `sequence` is
 * the GLOBAL stream sequence (stable across the lineage's child sessions and
 * in the same space as `watermark`), which is what orders events from several
 * child sessions in one projection.
 */
export interface OrchestrationConversationEventWindow
  extends OrchestrationSessionEventWindow {
  conversationId: string;
  currentSessionId: string;
  /** Server's current person-continuation decision; absent on older hosts. */
  memoryContinuation?: { eligible: boolean; turnId?: string };
  /**
   * Immutable execution-session lineage for this transcript.  A conversation
   * may replace its current Session during a handoff, so a historical turn
   * must resolve its Agent from the Session that produced it rather than from
   * the conversation's current selection.  The Agent is optional because old
   * records may not have recorded one; consumers must show that gap rather
   * than borrowing the current Agent's identity.
   */
  sessionLineage?: Array<{
    sessionId: string;
    provider?: EngineId;
    agentSlug?: AgentId;
    /** Immutable presentation snapshot captured with the execution Session. */
    agentDisplayName?: string;
    agentIcon?: string;
  }>;
  /** Station-owned boundaries between replaceable execution Sessions. */
  handoffs: ConversationHandoffProjection[];
  /** Consumed-only context-boundary facts rendered into the durable transcript. */
  contextBoundaries: import('./conversation-context-boundary.js').ConversationContextBoundaryTranscriptMarker[];
}

export const STAGED_CONVERSATION_HANDOFF_PREVIEW = Object.freeze({
  id: 'staged-agent-changes',
  label: 'Stage chat Agent changes',
  description:
    'Choose the Agent and model for the next message. Sending starts a fresh Session with bounded conversation text.',
});

/** Send-time approval for a fresh Session seeded with bounded conversation text. */
export interface StagedConversationHandoff {
  expectedCurrentSessionId: string;
  contextPolicy: 'continue-from-history';
}

export const CONVERSATION_HANDOFF_CARRIED_FIELDS = Object.freeze([
  'authorizedTranscript',
  'ownerTenantWorkspace',
  'targetAgentModel',
] as const);

/**
 * The machine code on a handoff refused because the conversation's current
 * Session still has a turn running or has not settled, so a client can say
 * what to do instead of showing the server's sentence.
 */
export const CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE =
  'conversation_handoff_predecessor_busy';

/**
 * The machine code on a continuation refused because the conversation's
 * current Session failed while its engine process is still running: a
 * successor would resume the same native conversation in a second engine.
 * Nothing was sent; it clears once that process has stopped.
 */
export const CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE =
  'conversation_predecessor_engine_live';

/** No message was sent. A new conversation can start from the last answer. */
export const CONTINUATION_UNCONFIRMED_CODE = 'conversation_start_unconfirmed';
export const CONTINUATION_UNSTARTED_CODE =
  'conversation_continuation_unstarted';

export function isBlockedContinuation(code: unknown): boolean {
  return (
    code === CONTINUATION_UNCONFIRMED_CODE ||
    code === CONTINUATION_UNSTARTED_CODE
  );
}

export function unconfirmedStartMessage(withMessage: boolean): string {
  const reason = "Station can't tell if this chat is still starting.";
  return withMessage ? reason + " Your new message wasn't sent." : reason;
}

/**
 * Machine codes on a refused Agent/engine handoff beside
 * {@link CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE}. Each names a state of the
 * conversation the request conflicts with, so none is worth retrying as sent.
 */
export const CONVERSATION_HANDOFF_REFUSAL_CODES = Object.freeze({
  /** The idempotency key already names a different target or message. */
  idempotencyConflict: 'conversation_handoff_idempotency_conflict',
  /**
   * An earlier handoff is reserved and its target Session has not started;
   * that handoff must start (or be withdrawn) before another turn or handoff.
   */
  awaitingTarget: 'conversation_handoff_awaiting_target',
  /** A staged handoff named a current Session the conversation has moved past. */
  sessionChanged: 'conversation_handoff_session_changed',
  /** A staged handoff met a context change that has not been sent yet. */
  contextChangePending: 'conversation_handoff_context_change_pending',
} as const);
export type ConversationHandoffRefusalCode =
  (typeof CONVERSATION_HANDOFF_REFUSAL_CODES)[keyof typeof CONVERSATION_HANDOFF_REFUSAL_CODES];

/**
 * A turn refused because what its Session's engine was launched with (its
 * Agent, tool servers or engine connection) changed while the engine was
 * still running work started under the old configuration. Sending again
 * once that work ends restarts the Session in place under the current
 * configuration.
 */
export const SESSION_CONFIGURATION_REPLACED_CODE =
  'session_configuration_replaced';

export const CONVERSATION_HANDOFF_RESET_FIELDS = Object.freeze([
  'providerNativeCursor',
  'toolState',
  'sessionApprovals',
  'mcpAndEngineConfiguration',
  'activeTurnsAndInterrupts',
  'queuedRequests',
  'sessionLocalGrants',
  'taskWorkflowReferences',
] as const);

export type ConversationHandoffCarriedField =
  | (typeof CONVERSATION_HANDOFF_CARRIED_FIELDS)[number]
  | 'nativeSession';
export type ConversationHandoffResetField =
  (typeof CONVERSATION_HANDOFF_RESET_FIELDS)[number];

export const CONVERSATION_HANDOFF_DISCLOSURE_LABELS: Readonly<
  Record<
    ConversationHandoffCarriedField | ConversationHandoffResetField,
    string
  >
> = Object.freeze({
  // #3164: the seed carries recent whole messages under a size budget and
  // tells the new engine how many earlier ones it left out.
  authorizedTranscript: 'Recent conversation messages, up to a size limit',
  ownerTenantWorkspace: 'Workspace and identity',
  targetAgentModel: 'Selected Agent and model',
  nativeSession: 'Earlier native engine conversation',
  providerNativeCursor: 'Provider-native cursor',
  toolState: 'Tool state',
  sessionApprovals: 'Session approvals',
  mcpAndEngineConfiguration: 'MCP and engine-local configuration',
  activeTurnsAndInterrupts: 'In-flight requests and interrupts',
  queuedRequests: 'Queued requests',
  sessionLocalGrants: 'Session-local grants',
  taskWorkflowReferences: 'Session-local task and workflow references',
});

/** Browser-safe, authorized projection; provider events remain untouched. */
export interface ConversationHandoffProjection {
  predecessorSessionId: string;
  sessionId: string;
  /** Client key retained so response-loss observation can identify one effect. */
  idempotencyKey: string;
  targetAgentId: string;
  targetConnectionId?: string;
  targetExecutionAgentId?: string;
  /** Actual persisted successor binding, absent before that Session starts. */
  targetProvider?: EngineId;
  expectedDefinitionFingerprint?: string;
  targetModelId?: string;
  createdAt: string;
  carried: readonly ConversationHandoffCarriedField[];
  reset: readonly ConversationHandoffResetField[];
  /** A requested native return; provider acceptance remains a separate fact. */
  nativeReturn?: { sourceSessionId: string };
}

export type ConversationHandoffEffectStatus =
  | 'reserved'
  | 'accepted'
  | 'completed'
  | 'failed'
  | 'indeterminate';

/** Authorized durable effect truth; never re-resolves mutable Agent setup. */
export interface ConversationContextSeedReceipt {
  seedDigest: string;
  /** Session-local sequence intervals; never compare across Sessions. */
  sourceCutoffs: readonly {
    sessionId: string;
    afterSequence: number;
    throughSequence: number;
  }[];
  omission: {
    totalMessages: number;
    includedMessages: number;
    omittedMessages: number;
    newestShortened: boolean;
    nonTextMessages: number;
  };
}

export const CONVERSATION_CONTEXT_UNAVAILABLE_CODE =
  'conversation-context-unavailable';

/**
 * Machine codes on a refused `POST /agents/:slug/conversations/:id/fork`, so a
 * client says what to do instead of showing the server's sentence. Every 4xx
 * envelope that route answers for a JSON body within the size limit carries
 * one of these, a Station Control scope code, `conversation_lineage_too_long`,
 * or {@link CONVERSATION_CONTEXT_UNAVAILABLE_CODE} (a saved fork context that
 * needs reconciling). A body that is not JSON (400) or is too large (413)
 * gets the shared request-validation envelope, without a code.
 */
export const CONVERSATION_FORK_REFUSAL_CODES = Object.freeze({
  /** The request names a malformed Agent or conversation identity (400). */
  invalidRequest: 'conversation_fork_invalid_request',
  /** The source Agent or the conversation is absent or not visible (404). */
  sourceNotFound: 'conversation_fork_source_not_found',
  /** The target Agent is absent, or not available in the target Project (404). */
  targetUnavailable: 'conversation_fork_target_unavailable',
  /** The caller's identity could not be resolved (403). */
  callerUnresolved: 'conversation_fork_caller_unresolved',
  /** The source history could not be read in full right now (409). */
  historyUnavailable: 'conversation_fork_history_unavailable',
  /**
   * The history is past the fork read bound (decided before it is read), or
   * even its text up to the selected turn is too large to save (409).
   */
  historyTooLarge: 'conversation_fork_history_too_large',
  /** The selected turn is not a completed assistant answer (409). */
  turnIncomplete: 'conversation_fork_turn_incomplete',
  /** The source Agent does not own the conversation or the selected turn (409). */
  sourceAgentMismatch: 'conversation_fork_source_agent_mismatch',
  /** The idempotency key already names a different request or a deleted fork (409). */
  idempotencyConflict: 'conversation_fork_idempotency_conflict',
  /** A side chat was asked of a conversation that is itself a side chat (409). */
  sideChatOfSideChat: 'conversation_fork_side_chat_of_side_chat',
  /** The conversation already has the most side chats it may have (409). */
  sideChatLimit: 'conversation_fork_side_chat_limit',
  /** A side chat names a Project other than its source's (409). */
  sideChatOtherProject: 'conversation_fork_side_chat_other_project',
  /**
   * #5869: the source is a chat an automation rule started whose content
   * stays in it (403).
   */
  automationHeld: 'conversation_fork_automation_held',
} as const);
export type ConversationForkRefusalCode =
  (typeof CONVERSATION_FORK_REFUSAL_CODES)[keyof typeof CONVERSATION_FORK_REFUSAL_CODES];

export interface ConversationHandoffStatusProjection {
  conversationId: string;
  currentSessionId: string;
  status: ConversationHandoffEffectStatus;
  marker: ConversationHandoffProjection;
  providerTurnId?: string;
  nativeResumeIdentity?: import('./provider.js').NativeResumeIdentityStatus;
  /** A pinned handoff seed, not proof of provider transcript retention. */
  contextDelivery?: ConversationContextSeedReceipt & {
    status: ConversationHandoffEffectStatus;
    mode?: 'seed-text' | 'native-memory';
    nativeBinding?: 'matched' | 'changed' | 'unavailable';
    /** Complete text projection only; omitted/shortened history is never acknowledged. */
    acceptedTextThrough?: ConversationContextSeedReceipt['sourceCutoffs'];
  };
  /** Completed literal-seed ranges witnessed for this matched native identity. */
  nativeAcceptedTextThrough?: ConversationContextSeedReceipt['sourceCutoffs'];
}

/**
 * What Station knows about one foreground send, looked up by the idempotency
 * key the sender minted (`clientTurnId`) inside the conversation it named.
 * Read-only: the lookup never claims, releases or dispatches anything.
 *
 * - `not-received`: nothing on this Station holds the key for this caller —
 *   no request carrying it is being handled, and no turn claim exists in any
 *   Session of the conversation (or only one whose owner died before it began
 *   invoking, which the next send of the same key reclaims). Sending again
 *   with the SAME key is safe. Also the answer for a conversation the caller
 *   may not read: the two are deliberately indistinguishable.
 * - `received`: a request carrying the key is being handled now (the session
 *   may still be starting), or a live owner holds its claim. Wait; do not send
 *   again.
 * - `queued` (#3568): Station holds the message in the conversation's inbox
 *   (`ConversationInboxEntry`) behind a running turn, and sends it itself when
 *   that turn ends. It is safe to close the app. Do not send again; cancel it
 *   through the inbox instead.
 * - `started`: the engine accepted the turn. `turnId` is the provider turn and
 *   `sessionId` the execution Session that holds it.
 * - `indeterminate`: the owner died after it may have handed the turn to the
 *   engine. Never send again; inspect the conversation.
 * - `expired`: the turn was sent, and retention evicted its record. Never send
 *   again.
 * - `unknown`: this Station cannot see where the conversation's turns are
 *   recorded (it forwards them to another Station or Environment), so it can
 *   prove nothing either way. Never send again on this answer; treat it like
 *   `indeterminate`.
 */
export type TurnDeliveryInspection =
  | {
      outcome:
        | 'not-received'
        | 'received'
        | 'queued'
        | 'indeterminate'
        | 'expired'
        | 'unknown';
      conversationId: string;
      clientTurnId: string;
    }
  | {
      outcome: 'started';
      conversationId: string;
      clientTurnId: string;
      sessionId: string;
      turnId: string;
    };

export type TurnDeliveryOutcome = TurnDeliveryInspection['outcome'];

/**
 * #3568: where one message held in a conversation's inbox stands. The inbox
 * keeps a follow-up sent while the conversation's turn was running and sends
 * it itself when that turn ends, one at a time, in the order received.
 *
 * - `queued`: waiting for the running turn to end.
 * - `sending`: Station is sending it now (or was, when it last stopped).
 * - `sent`: the agent has it; `turnId` is the turn it started.
 * - `unconfirmed`: it may have reached the agent and nothing can prove which
 *   way. Never sent again. Later messages wait behind it until it is
 *   dismissed (cancelled).
 * - `refused`: Station could not send it, and nothing was sent; `reasonCode`
 *   says why. Later messages are not held behind it.
 * - `cancelled`: withdrawn before it was sent, or dismissed.
 */
export type ConversationInboxEntryState =
  | 'queued'
  | 'sending'
  | 'sent'
  | 'unconfirmed'
  | 'refused'
  | 'cancelled';

export interface ConversationInboxEntry {
  conversationId: string;
  /**
   * The send's idempotency key; resending the same body answers this entry.
   * Absent on someone else's entry that may still be sent (`queued`,
   * `sending`, `unconfirmed`). A send under such a key (`/chat` or
   * `/chat/:id/continue`) is refused `inbox_key_held`. While Station is
   * sending an entry, a live send of its key is refused `client_turn_in_flight`
   * to its own sender, or to anyone once the entry is dismissed (until that
   * send answers or Station restarts).
   */
  clientTurnId?: string;
  /** How the message is placed in the conversation. */
  kind: 'follow-up' | 'steer' | 'display';
  /** The execution head admitted with this entry, when supplied. */
  expectedHead?: string;
  /** Whether the authenticated reader is the recorded sender. */
  ownedByCaller?: boolean;
  /** The sender can explicitly replace this refused follow-up with a new send. */
  canResend?: boolean;
  state: ConversationInboxEntryState;
  /** 1 for the next to be sent, among entries still waiting; absent once settled. */
  position?: number;
  /** The model this message asks for, while it waits; absent when it names none. */
  model?: string;
  /**
   * The engine clearly does not offer this model, so Station has not sent the
   * message. It and everything behind it wait until its sender picks another
   * model or removes it. Only a message a person queued is held.
   */
  heldModel?: string;
  /**
   * The provider connection this message runs on, by name, while Station can't
   * reach it. Nothing was sent. It and everything behind it go by themselves
   * once the connection answers. Only a message a person queued waits so.
   */
  heldConnection?: string;
  message: string;
  /**
   * Files sent with the message, when it carries any (`followUpAttachments`
   * hosts). Descriptors only; the bytes stay on the Station.
   */
  attachments?: QueuedChatAttachmentDescriptor[];
  /** Kinds known to be refused at send time, when Station could identify them. */
  unsupportedAttachmentKinds?: ChatAttachmentKind[];
  createdAt: string;
  updatedAt: string;
  /** The turn it started, once `sent`. */
  turnId?: string;
  /** The execution Session it was sent to, once Station picked one. */
  sessionId?: string;
  /**
   * A queued head can report `engine_starting` while Station waits for its
   * connected engine or `start_waiting` after a temporary or unrecognized
   * refusal before sending. After 30 such attempts it reports `start_retry_limit`.
   * A fresh message blocked by an earlier unresolved start reports
   * `conversation_start_unconfirmed` and can be continued in a new chat.
   * A final engine check can report `engine_removed`,
   * `engine_disabled`, `engine_not_allowed`, `engine-sign-in-required`,
   * `engine_not_installed`, `engine_update_required` or `engine_start_failed`.
   * Other reasons it was `refused` or is `unconfirmed`:
   * `not_permitted`, `device_not_permitted`, `may_have_been_sent`,
   * `start_deadline`, `unreadable_entry`, `session_ended`,
   * `execution_engine_changed`, `provider_session_start_failed`,
   * `model_not_advertised`, `continuation_workspace_unbound`,
   * `continuation_workspace_direct_mismatch`,
   * `continuation_workspace_project_context_missing`,
   * `continuation_workspace_corrupt_worktree_binding`,
   * `continuation_workspace_worktree_gone`,
   * `continuation_workspace_different_project`,
   * `continuation_workspace_worktree_moved`, `attachment_unavailable` (a file
   * held with the message was no longer stored), `attachment_input_unsupported`
   * (the engine takes no files), `client_turn_input_conflict`,
   * `client_turn_input_unsupported`, `inbox_key_conflict`,
   * `owner_answers_first`, `engine_owner_only`, `access_ended` (who the message
   * is for), or `start_refused` for another known final refusal or an older
   * generic refusal.
   */
  reasonCode?: string;
  /** Station wording for `reasonCode`. An engine wait can include its configured name. */
  reason?: string;
}

/**
 * What `POST /chat` answers when the conversation's inbox has the message
 * (`whenBusy: 'queue'`). `entry` is where it stands now. The same send made
 * again while the conversation is still busy (or holds other messages)
 * answers this entry again, `sent` with its `turnId` once Station sent it;
 * made when the conversation is idle and holds nothing, it takes the live
 * path, whose turn claim answers with the turn already started. Either way it
 * is not sent twice.
 */
export interface ConversationInboxQueuedReceipt {
  outcome: 'queued';
  conversationId: string;
  clientTurnId: string;
  entry: ConversationInboxEntry;
}

/** Bounded agent-facing transcript rows; missing attribution stays unknown. */
export interface ConversationReadMessage {
  sender?: ClientOriginSender;
  index: number;
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  sessionId?: string;
  model?: { id: string; source: 'provider-reported' | 'selected' };
  textTruncated?: { originalBytes: number };
  tools?: string[];
  createdAt?: string;
  /** Another Station's record (`importedFrom`), not a row of this conversation. */
  importedFrom?: string;
}

export type ConversationReadProvenance =
  | { protocolVersion: 1; status: 'unavailable' }
  | {
      protocolVersion: 1;
      status: 'available';
      currentSessionId: string;
      sessions: NonNullable<
        OrchestrationConversationEventWindow['sessionLineage']
      >;
      handoffs: ConversationHandoffProjection[];
      /** A parent reference is provenance, not permission to read the parent. */
      forkedFrom?: {
        sourceConversationId: string;
        sourceSessionId?: string;
        branchPointTurnId?: string;
        continuation?: 'native' | 'replay-seed';
      };
    };

/** A title in the owner's inventory does not confer transcript or write access. */
export interface ConversationDiscoveryQuery {
  agent?: string;
  inboxState?: 'open' | 'settled';
  source?: 'runtime' | 'store';
  cursor?: string;
  limit?: number;
}

export interface ConversationDiscoveryPage {
  currentChat: { id: string; projectSlug: string | null } | null;
  items: Array<{
    id: string;
    title: string | null;
    agentSlug: string;
    projectSlug: string | null;
    updatedAt: string;
    source: 'runtime' | 'store';
    hasActiveTurn?: boolean;
    canRead: boolean;
    canSettle: boolean;
  }>;
  /** Coverage of the filtered, owner-visible inventory on this Station only. */
  coverage: 'partial' | 'complete';
  sources: Array<'runtime' | 'store'>;
  hasMore: boolean;
  nextCursor?: string;
}

export interface ConversationReadPage {
  conversationId: string;
  access: 'own' | 'scope' | 'reference' | 'person';
  notice: string;
  messageCount: number;
  messages: ConversationReadMessage[];
  prevCursor: string | null;
  nextCursor: string | null;
  /** Older servers omit this; absence does not mean there were no handoffs. */
  provenance?: ConversationReadProvenance;
}

export type AgentRunStatus = RunStatus;

export type AgentRunFailureKind = RunFailureKind;

export interface AgentRunSummary {
  runId: string;
  sessionId: string;
  providerId: string;
  source: 'orchestration';
  /**
   * Whether Station's own engine owns execution, an external engine does,
   * or (persisted-but-unresolvable adapter) it's unknown — replaces the
   * Phase-A `executionClass: 'managed'|'connected'|'unknown'` field
   * (archive#1003 Phase B; docs/design/agent-engine-unification.md §4.1).
   * Derived at read time from adapter metadata, never persisted in events.
   */
  engineExecution: 'station' | 'external' | 'unknown';
  /**
   * The serving process's observation (ADR 0012). A blocking request that
   * would otherwise be waiting_for_approval reads request_unavailable when
   * answerable is false. This can change on the next read without a decision
   * or a terminal event.
   */
  answerability: RequestAnswerability;
  status: AgentRunStatus;
  cwd?: string;
  runtimeThreadId?: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  failureKind?: AgentRunFailureKind;
  failureMessage?: string;
  retryEligible: boolean;
  attempt: number;
  eventCount: number;
}

export interface SessionBoardItem {
  sessionId: string;
  provider: string;
  controlMode: SessionControlMode;
  runtimeKind: string;
  /**
   * Station-vs-external collapse of the session's engine (archive#1003
   * Phase B — replaces the `'managed'|'connected'|'acp'|'unknown'`
   * vocabulary; mirrors `AgentRunSummary.engineExecution`'s tri-state).
   */
  agentType: 'station' | 'external' | 'unknown';
  /** Carried from the base summary's decoration, never re-derived here. */
  answerability: RequestAnswerability;
  lifecycleState: SessionLifecycleState;
  previousLifecycleState?: SessionLifecycleState;
  transitionReason?: SessionTransitionReason;
  transitionSource?: SessionTransitionSource;
  pendingReview: boolean;
  blockedReason?: string;
  projectSlug: string;
  projectLayoutSlug?: string;
  assignedAgentSlug?: AgentId;
  model?: string;
  status: ProviderSession['status'];
  createdAt: string;
  updatedAt: string;
  lastEventAt?: string;
  lastEventMethod?: CanonicalRuntimeEvent['method'];
  isLoaded: boolean;
  isPersisted: boolean;
  eventCount: number;
  retryEligible: boolean;
  openHref: string;
}

export interface TerminalProcessSummary {
  kind: 'terminal';
  sessionId: string;
  projectSlug: string;
  terminalId: string;
  /**
   * The launch directory, or null when the caller may only observe this
   * terminal: a host path needs operate authority.
   */
  cwd: string | null;
  status: 'starting' | 'running' | 'exited';
  pid: number | null;
  exitCode: number | null;
  hasRunningSubprocess: boolean;
  cols: number;
  rows: number;
}

export interface TerminalProcessDetail {
  process: TerminalProcessSummary;
  history: string;
}

/** See {@link ConversationListItem.readState}. */
export interface ConversationReadState {
  /**
   * This conversation's current content version (#3075): a monotonic
   * number that moves only when readable transcript content is appended,
   * never on lifecycle bookkeeping. Opaque: compare it only with versions
   * of the same conversation, and acknowledge it as rendered
   * (`readVersion`).
   */
  version: number;
  /** The highest version the caller has been shown, never above `version`. */
  seenVersion: number;
  /** `version > seenVersion`. */
  unread: boolean;
}

/**
 * See {@link ConversationListItem.readState}: the caller is a person, but
 * their read state could not be read (a store that does not decode). Unknown,
 * never "read"; the conversation itself is still listed.
 */
export interface ConversationReadStateUnavailable {
  /** The inventory's own version for the item (epoch ms of `updatedAt`). */
  version: number;
  unavailable: true;
}

/**
 * S2 of #1302 (conversation-surface consolidation): one item shape for the
 * global conversation-inventory endpoint (`GET /api/conversations`), folding
 * both legs the per-agent endpoint already unions — the orchestration
 * session projection (`source: 'runtime'`) and file-store conversations
 * (`source: 'store'`) — so every conversation-list surface (inbox, history
 * panel, ⌘O picker, SessionsView) can converge on one query and one item
 * model instead of each re-deriving its own. Ships dark in this slice: no
 * consumer reads it yet.
 */
export interface ConversationListItem {
  id: string;
  /** The current execution was read from Station's retention archive. */
  archived?: boolean;
  /** The current execution carries Station delegation provenance. */
  delegated?: boolean;
  pullRequests?: ConversationPullRequestLinkObservation[];
  observedWorkspace?: ObservedSessionWorkspace;
  source: 'runtime' | 'store';
  agentSlug: AgentId;
  projectSlug?: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  /** False when the transcript is owned by an external runtime event store. */
  mutable: boolean;
  /**
   * Whether the caller can rename this conversation, by the rule its rename
   * route applies. Separate from `mutable`, which also covers deletion. Absent
   * from an older Station: treat that as no.
   */
  canRename?: boolean;
  /**
   * Durable title provenance. A UI must ask before replacing a human-owned
   * title on a mutable store conversation. A runtime conversation carries
   * `prompt`, `provider` (supplied with its start) or `generated` (the title
   * model's, #4266), and none for a title recorded before #4266.
   * `agent` is a title a station-control agent set with `rename_session`: it
   * is not a person's, so any later rename replaces it without asking.
   */
  titleSource?: 'user' | 'generated' | 'provider' | 'prompt' | 'agent';
  /**
   * Carried from the base summary's decoration. Required on this shape too:
   * `useConversationInventoryQuery`'s consumers fold the same
   * `lifecycleState`/`pendingReview` fields, so a conversation item that
   * arrived undecorated would be exactly the sixteenth consumer this
   * decoration exists to name. Store-sourced items (`source: 'store'`) have
   * no orchestration session and no serving-process answer to give; they
   * carry `{ answerable: true }`, which is the truth for a transcript that
   * has no open request to answer.
   */
  answerability: RequestAnswerability;
  controlMode?: SessionControlMode;
  lifecycleState?: SessionLifecycleState;
  /** The current execution's `OrchestrationSessionSummary.lifecycleChangedAt`. */
  lifecycleChangedAt?: string;
  pendingReview?: boolean;
  provider?: string;
  /**
   * The engines this conversation actually ran on, distinct, in the order
   * they first ran (one per execution session, so a handoff between engines
   * lists both). Absent from older hosts and for file-store conversations.
   */
  executionProviders?: string[];
  /** Engine-reported identity preferred for a resumed conversation header. */
  model?: string;
  /** Adapter-accepted model identity, distinct from a reported model claim. */
  acceptedModel?: string;
  /** Server-resolved Station/Environment namespace for this conversation. */
  environmentId?: string;
  /**
   * The stored "last viewed" version this caller's person key holds. A raw
   * fact: read {@link readState} for whether the conversation is unread.
   */
  acknowledgedAt?: string;
  /**
   * #3075: the caller's read state, derived by the server
   * (`@kontourai/station-contracts/read-markers`). `version` is this item's
   * current content version, the value to send (as `readVersion`) when
   * marking what was rendered read. Absent when the server keeps no read state for the
   * caller; `{ version, unavailable: true }` when it keeps one but could not
   * read it. Never guess it from `acknowledgedAt`.
   */
  readState?: ConversationReadState | ConversationReadStateUnavailable;
  /**
   * Whether the conversation has an open turn. When `activity` is present
   * this is exactly `activity.openTurn !== undefined`.
   */
  hasActiveTurn?: boolean;
  /** #2309: the conversation's activity; absent from older servers. */
  activity?: ConversationTurnActivity;
  /** Immutable fork facts folded by the conversation read model. */
  forkProvenance?: {
    forkedFrom?: ConversationForkProvenance;
    forkedTo: ConversationForkProvenance[];
  };
  /**
   * The Automation that owns this conversation: its dedicated target runs
   * every time here. `name` is its slug (`/automations/<name>`), `label` the
   * name a person gave it. Absent for any other conversation (including one
   * an automation only targets), from older hosts, and when the scheduler
   * could not be read.
   */
  automation?: ConversationOwningAutomation;
  /**
   * Server-derived admission for exposing this row's metadata in another
   * conversation. Hosted/shared deployments remain refused until their
   * destination visibility contract can prove the exposure is permitted.
   */
  referenceEligibility?:
    | { eligible: true; visibility: 'personal-private' }
    | { eligible: false; reason: 'destination-visibility-unavailable' };
}

/** See {@link ConversationListItem.automation}. */
export interface ConversationOwningAutomation {
  name: string;
  label: string;
}

/**
 * Server-authoritative result of opening one inventory row.  Consumers must
 * branch on `status`; they must not infer a writable Session from an Agent or
 * provider decoration on the inventory row.
 */
/** Execution facts from the same authorized current-child read, never Agent defaults. */
export interface ConversationOpenExecution {
  durability?: ProviderDurabilityProfile;
  sessionId: string;
  /** Present only when this receiver verified the persisted execution owner as itself. */
  environment?: { kind: 'current' };
  agentId: AgentId;
  executionAgentId?: AgentId;
  expectedDefinitionFingerprint?: string;
  provider: EngineId;
  engineConnectionId?: string;
  model?: string;
  acceptedModel?: string;
}

/**
 * What THIS caller may write next, as the server's own HTTP boundary answers
 * it for the exact routes a client would post to: `continue` for sending a
 * turn into this conversation, `startChat` for starting a new chat. Computed
 * per request, so a paired device without the needed scope learns it from
 * the server instead of re-deriving the route table. Absent on older servers
 * and when the request carries no authenticated principal; absent means
 * unknown, and the server still enforces either way.
 */
export interface ConversationOpenCallerAccess {
  continue: boolean;
  startChat: boolean;
}

export type ConversationOpenResolution = (
  | {
      /** The next turn can start the reserved empty-context execution. */
      status: 'fresh-context-ready';
      conversation: ConversationListItem;
      predecessorSessionId: string;
      reservedSessionId: string;
      /** Earlier messages remain readable but are not passed to the next engine. */
      transcript: {
        available: true;
        owner: 'runtime';
        messageCount: number;
      };
      canContinue: boolean;
      continuationPending?: true;
      answerability: RequestAnswerability;
      recoveryActions: readonly [];
    }
  | {
      /** A saved, authorized fork with no provider Session until first send. */
      status: 'fork-ready';
      conversation: ConversationListItem;
      transcript: {
        available: true;
        owner: 'fork-context';
        messageCount: number;
      };
      canContinue: boolean;
      continuationPending?: boolean;
      answerability: RequestAnswerability;
      recoveryActions: readonly [];
    }
  | {
      status: 'resolved';
      conversation: ConversationListItem;
      currentSessionId: string;
      /** Absent on older servers; a replaced child cannot borrow its predecessor's execution state. */
      execution?: ConversationOpenExecution;
      transcript: {
        available: true;
        owner: 'runtime';
        /** Bounded transcript bytes stay behind the existing message/window APIs. */
        messageCount: number;
      };
      /** Computed from the current Session control/lifecycle facts. */
      canContinue: boolean;
      /** Continuation is temporarily blocked only by the current active turn. */
      continuationPending?: boolean;
      /**
       * #4179: whether the next ordinary turn starts a new Session (on the
       * Agent's then-current engine binding) rather than running in
       * `currentSessionId`: that Session's lifecycle is terminal, its engine
       * binding ended (`closed`/`dead`/`error`), or a continuation is
       * reserved but not started. The same rule as the server's continuation
       * decision, read with this resolution; a model change the Session
       * cannot apply per turn also starts one, and is not counted here.
       * Absent on older servers, and when the server would refuse that turn
       * (a handoff awaiting its target, a context delivery not yet
       * reconciled). It sits on the resolution rather than on
       * `execution`, whose field set older clients validate strictly.
       */
      nextTurnStartsSession?: boolean;
      /**
       * #2309: the conversation's activity read with this resolution — fresher
       * than any copy on the `conversation` row the caller supplied.
       */
      activity?: ConversationTurnActivity;
      answerability: RequestAnswerability;
      recoveryActions: readonly [];
    }
  | {
      status: 'missing-session';
      conversation: ConversationListItem;
      transcript: { available: false; owner: 'runtime' };
      canContinue: false;
      answerability: RequestAnswerability;
      recoveryActions: readonly ('retry' | 'start-new' | 'restore')[];
    }
  | {
      status: 'unavailable';
      conversation: ConversationListItem;
      transcript: { available: false; owner: 'runtime' | 'store' };
      canContinue: false;
      answerability: RequestAnswerability;
      recoveryActions: readonly ('retry' | 'start-new')[];
    }
) & { callerAccess?: ConversationOpenCallerAccess };

export interface ConversationForkProvenance {
  sourceConversationId: string;
  targetConversationId: string;
  targetAgent: string;
  forkedAt: string;
  branchPointTurnId?: string;
  sourceSessionId?: string;
  continuation?: 'native' | 'replay-seed';
  /**
   * Absent on an ordinary fork and on older hosts. Where the fork is a side
   * chat, the conversation list rows and the conversation point read carry it,
   * and only while the Side chats preview is on. `read_conversation` and every
   * other read of fork provenance are an ordinary fork's and never carry it.
   * With the preview off those two reads do not look at side chats at all, so a
   * side chat has no fork facts in them (`read_conversation`'s provenance still
   * names its parent, without the marker). A side chat's fact carries
   * `branchPointTurnId` but not `sourceSessionId`: both are optional here, and
   * no list reader uses the second.
   */
  relation?: ConversationForkRelation;
}

/** Bounded exact-answer text for user-selected quotation, never evidence standing. */
export interface OrchestrationQuoteSource {
  version: 1;
  sessionId: string;
  turnId: string;
  messageId: string;
  text: string;
  revision: string;
}
export const QUOTE_SOURCE_MAX_BYTES = 128 * 1024;
