import type { AgentId, EngineConnectionId } from './agent-identity.js';
import type {
  ProjectMemberAction,
  ProjectMemberRole,
} from './project-membership.js';
import type { ApprovalMode } from './provider.js';
import type {
  WorkspaceIsolationConfig,
  WorkspaceIsolationMode,
} from './workspace-isolation.js';

export const AGENT_ICON_TOKEN_MAX_LENGTH = 16;
export const AGENT_ICON_BRAND_KEYS = [
  'claude',
  'codex',
  'pi',
  'kiro',
  'opencode',
] as const;
export type AgentIconBrandKey = (typeof AGENT_ICON_BRAND_KEYS)[number];

export function agentIconBrandKey(
  value: unknown,
): AgentIconBrandKey | undefined {
  if (typeof value !== 'string' || !value.startsWith('brand:'))
    return undefined;
  const key = value.slice('brand:'.length);
  return AGENT_ICON_BRAND_KEYS.find((candidate) => candidate === key);
}

export function isSupportedAgentIconGlyphToken(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= AGENT_ICON_TOKEN_MAX_LENGTH &&
    !value.startsWith('brand:') &&
    !/^(?:https?:|data:|\/|[A-Za-z]:[\\/])/.test(value) &&
    !/[\\/]/.test(value) &&
    !/\.(?:png|jpe?g|webp|ico)$/i.test(value)
  );
}

export function isSupportedAgentIconToken(value: unknown): value is string {
  return (
    Boolean(agentIconBrandKey(value)) || isSupportedAgentIconGlyphToken(value)
  );
}

export interface AgentGuardrails {
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  /**
   * station#3239: typed and accepted, but no runtime/adapter reads it today
   * — unlike its siblings, it does not constrain generation on any engine.
   * Do not treat it as a working safety control until an adapter wires it.
   */
  stopSequences?: string[];
}

/** Default agent guardrails applied when an agent doesn't specify its own. */
export const DEFAULT_GUARDRAILS = {
  maxTokens: 4096,
  temperature: 0.7,
} as const;

/**
 * The capabilities that define the reserved Station role, independent of
 * which engine executes it. Keep the ids here so bootstrap, persistence,
 * catalog projection, and session delivery cannot drift into separate
 * hand-maintained defaults.
 */
export const BUILTIN_STATION_AGENT_MCP_SERVER_IDS = [
  'station-control',
  'station-knowledge',
  'station-docs',
] as const;

/**
 * #6067: the Station Control tools a person's own chat is given by default,
 * on any Agent and engine, so it can find, read, fork, settle and delegate
 * work without anyone attaching a server. A bounded list, never the whole
 * server: nothing here creates or changes Agents, Connections, Projects,
 * plugins, schedules or credentials, and none needs the operator role. Each
 * acts with the chat owner's access (`docs/decisions/html-replies.md` records
 * why each is in the set). The session's Station tools record
 * (`STATION_SESSION_TOOLS_METADATA_KEY`) decides whether a session gets them.
 */
export const STATION_DEFAULT_ORCHESTRATION_TOOLS = [
  'list_conversations',
  'read_conversation',
  'search_conversations',
  'list_active_work',
  'get_session_digest',
  'fork_conversation',
  'settle_conversation',
  'list_delegation_targets',
  'delegate_task',
  'get_task',
  'list_delegated_tasks',
] as const;

/**
 * #6067: the built-in tool server an Agent's editor shows for that bounded
 * set. It is a reserved identity, not an installed integration: it is never
 * stored in `tools.mcpServers`, never reviewed as an installed source, and
 * never the whole `station-control` server. Whether an Agent has it is
 * `tools.stationDefaults`; which of its tools the Agent takes is
 * `station-orchestration_<tool>` entries in `tools.available`, as for any
 * server.
 */
export const STATION_ORCHESTRATION_SERVER_ID = 'station-orchestration';
export const STATION_ORCHESTRATION_SERVER_LABEL = 'Station tools';

/**
 * How an Agent holds the Station tools server: Station added it and the
 * person left it (`default`), the person added it back (`attached`), or the
 * person removed it (`removed`).
 */
export type StationToolsAttachment = 'default' | 'attached' | 'removed';

/**
 * An Agent's effective Station tools, from its stored configuration alone:
 * the default included, so a reader sees what a stored Agent leaves unsaid.
 * It does not say whether a chat receives them; `AgentStationToolsView` does.
 */
export interface AgentStationToolsConfig {
  serverId: typeof STATION_ORCHESTRATION_SERVER_ID;
  attachment: StationToolsAttachment;
  /** The tools the Agent takes, in the set's order. Empty when removed. */
  tools: string[];
}

/** The one reason an Agent's chats get no Station tools. */
export type StationToolsUnavailableReason =
  | 'station-agent'
  | 'removed'
  | 'hosted'
  | 'switch-off'
  | 'engine-unsupported'
  | 'engine-outdated'
  | 'no-tools'
  | 'unavailable';

export interface AgentStationToolsTool {
  name: string;
  /** One line, in the reader's words. */
  description: string;
  access: 'read' | 'write';
  /** Whether the Agent takes this tool. */
  selected: boolean;
  /**
   * `outside-project`: a tool that starts work somewhere. Aimed outside the
   * chat's own Project and folder it waits for the person, whatever the
   * chat's approval setting, on an engine whose chats can be asked (Claude
   * Code), and is refused on every other engine. `chat` when only the
   * chat's approval setting decides.
   */
  asksFirst: 'outside-project' | 'chat';
  /** What this tool does on this Agent's engine, as a sentence. */
  approval: string;
}

/**
 * #6067: what a new chat on an Agent gets from the Station tools server, as
 * the server decides it. A client renders it and derives nothing.
 */
export interface AgentStationToolsView extends AgentStationToolsConfig {
  label: string;
  /** Whether a chat the person starts on this Agent gets the tools. */
  applies: boolean;
  /** The row's status, as a word or two and its tone. */
  status: { label: string; tone: 'positive' | 'neutral' | 'caution' };
  /** Present exactly when `applies` is false. */
  unavailable?: {
    reason: StationToolsUnavailableReason;
    message: string;
    /**
     * The next step, when there is one. `station-tools-setting` opens the
     * Station tools in chats setting; `feature-previews` comes only from a
     * Station that still offered it as a Feature Preview.
     */
    action?: {
      kind:
        | 'station-tools-setting'
        | 'feature-previews'
        | 'add'
        | 'choose-tools';
      label: string;
    };
  };
  /** Every tool in the set, selected or not, in the set's order. */
  catalog: AgentStationToolsTool[];
  /** The Agent takes every tool, now and as the set grows. */
  everyTool: boolean;
  /** How the tools reach this Agent's engine, in plain words. */
  delivery?: string;
  /** What Station adds to the chat's instructions for these tools. */
  guidance?: { text: string; bytes: number; delivery: string };
  /** Why there is no guidance, when the tools apply but none is sent. */
  guidanceOff?: string;
}

/**
 * The editor's unsaved choices, sent with the Station tools read so the
 * answer follows them before a save. A field that is present replaces the
 * stored one (`null` clears it); an absent field leaves it. `connection` is
 * the engine connection the Agent would run on (`null`: Station's own
 * engine), and `prompt` says only whether the Agent has instructions of its
 * own. The same limits as a save apply.
 */
export interface AgentStationToolsDraft {
  connection?: string | null;
  stationDefaults?: boolean | null;
  available?: string[] | null;
  mcpServers?: string[];
  mcpLoading?: 'on-demand' | 'always' | null;
  stationInstructions?: boolean | null;
  browser?: boolean | null;
  prompt?: boolean;
}

/** Where an agent comes from: a local Station agent or an ACP-connected one. */
export type AgentSource = 'local' | 'acp';

export interface AgentTools {
  mcpServers: string[];
  /** Server-assigned identity of each reviewed tool server attachment. */
  mcpServerInstances?: Record<string, string>;
  /** Add to harness MCPs, or replace its configured list. Absent preserves legacy behavior. */
  mcpMode?: 'add' | 'replace';
  /** MCP loading preference; supported by Claude native tool search. */
  mcpLoading?: 'on-demand' | 'always';
  /** Include Station's tool guidance when available. Defaults to true. */
  stationInstructions?: boolean;
  /**
   * #6067: whether this Agent has the Station tools server
   * (`STATION_ORCHESTRATION_SERVER_ID`), the bounded set a person's own chat
   * gets (`STATION_DEFAULT_ORCHESTRATION_TOOLS`). Absent means Station's
   * default, which is attached; `false` is the person removing it; `true` is
   * the person adding it back. It never grants anything beyond that set, and
   * a save that omits it keeps the stored value.
   */
  stationDefaults?: boolean;
  available?: string[];
  /**
   * Tools that run without asking in ATTENDED chat. Patterns may name the
   * original MCP tool (`station-control_*`) or the runtime name. Unattended
   * runs and delegated children do not honour original-name patterns here;
   * use `unattendedAutoApprove` for those (#2613).
   */
  autoApprove?: string[];
  /** Explicit attended prompts; take precedence over automatic and session grants. */
  askBeforeUse?: string[];
  /**
   * #2613: explicit opt-in for tools this agent may run with nobody present —
   * scheduled jobs, `/invoke`, the CLI, and delegated children that cannot
   * grant approvals — on Station's own engine. Same pattern syntax and name
   * forms as `autoApprove`. Delegation allow/block lists and config
   * protection still apply, and the approval guardian is consulted before the
   * opt-in: in enforce mode only a guardian allow lets the call run (a deny or
   * a defer, including its error fallback, blocks it); in review mode it never
   * blocks. Absent means no unattended opt-in.
   */
  unattendedAutoApprove?: string[];
  /**
   * #90 D14: the built-in browser tools (`station-browser`). Absent means
   * the default: ON for engines Station can deliver them to bound (Claude).
   * `false` is the operator switching them off for this agent.
   */
  browser?: boolean;
}

export interface SlashCommand {
  name: string;
  description?: string;
  prompt: string;
  params?: SlashCommandParam[];
}

export interface SlashCommandParam {
  name: string;
  description?: string;
  required?: boolean;
  default?: string;
}

export interface AgentQuickPrompt {
  id: string;
  label: string;
  prompt: string;
  agent?: AgentId;
}

export interface AgentUIConfig {
  component?: string;
  workflowShortcuts?: string[];
}

export const AGENT_SHARED_TURNS_VERSION =
  'station.agent-shared-turns/v1' as const;

export interface AgentExecutionConfig {
  /** Operator declaration only; admission and confinement remain server responsibilities. */
  sharedTurns?: {
    version: typeof AGENT_SHARED_TURNS_VERSION;
    mode: 'model-only';
    allowedModelIds: readonly string[];
  };
  /**
   * The engine connection this Agent runs on. ABSENT means Station's own
   * engine (`engineId 'station'`) — the target contract in
   * `docs/design/agent-engine-unification.md` §3.2/§7.1: "an external custom
   * Agent persists an `engineConnectionId`, while a Station-engine Agent
   * omits it."
   *
   * station#3662: this used to be required, which forced the seeded `station`
   * Agent to name a connection id (`'station'`) that the registry itself
   * refuses to accept as an engine connection (`ReservedStationIdentityError`)
   * — a binding nothing could ever resolve. `resolveExecutionTarget`
   * (`src-server/services/execution-target/execution-target-resolver.ts`)
   * already reads absence exactly this way: no binding → `engine: 'station'`,
   * `provider: 'station-agent'`; a present binding is looked up and must be
   * ready. Making the field optional lets the record say what that resolver
   * already means.
   */
  agentConnectionId?: EngineConnectionId;
  modelConnectionId?: string | null;
  modelId?: string | null;
  /**
   * station#3530: which credential profile (account) of the bound engine this
   * agent runs on. Absent means "whatever the connection's own
   * `credentialRecovery.activeProfileRef` selects" — today's behavior,
   * byte-identical.
   *
   * Credential profiles already store per-account app-homes
   * (`credentialProfileStorageId(engineId, ref)` keys them two-dimensionally),
   * but only one was reachable at a time because selection lived on the
   * CONNECTION. This field moves selection to the agent, so a personal and a
   * work account of one engine can back two agents simultaneously.
   *
   * Resolution order, highest first: an explicit per-call ref (credential
   * recovery supplies one) → this field → the connection's active profile →
   * `useAppHome` → the user's global engine config.
   *
   * Fail-closed, like every other selected profile, in BOTH directions: if the
   * profile cannot be prepared the session start fails, and if the agent's own
   * execution config cannot be READ the start also fails — a failed read means
   * we do not know whether a pin exists, which is not the same as knowing
   * there is none. A turn can never be attributed to credentials that were not
   * the ones applied.
   */
  credentialProfileRef?: string | null;
  /**
   * #2436: the approval posture this Agent's sessions start in, and what a
   * Default pick returns to. Precedence at a session start (and when a Default
   * pick is applied): the conversation's recorded decision, then this, then
   * this Station's `AppConfig.defaultApprovalMode`. It lives with the other
   * per-Agent engine-execution settings (`credentialProfileRef` above): like
   * them it is read by the server where the engine session starts
   * (`approval-posture.ts`), and it only means anything for an engine whose
   * adapter has an approval knob. `'connection-default'` or absent states no
   * posture.
   *
   * Saving `'never'` requires the operator in person or a device holding
   * `approval:full-access`, the same authority as recording full access on a
   * session: a default is a posture every session of the Agent starts in.
   */
  approvalMode?: ApprovalMode;
  workspaceIsolationMode?: WorkspaceIsolationMode;
  runtimeOptions?: Record<string, unknown>;
  modelOptions?: Record<string, unknown>;
  workspaceIsolation?: WorkspaceIsolationConfig;
  /**
   * station#2959: per-agent override for the turn-stall window — how long a
   * turn may run with no observed progress event (a streamed chunk, a tool
   * lifecycle event, or a session state transition) before Station treats it
   * as stalled and enters the same cooperative-stop protocol a user-initiated
   * Stop uses. Absent (or non-positive) means this agent uses
   * `DEFAULT_TURN_STALL_WINDOW_MS`
   * (`@kontourai/station-contracts/turn-stall-window`), not "never".
   */
  turnStallWindowMs?: number;
}

/**
 * `AgentSpec.delegation`: limits on the sessions an Agent delegates work to.
 * `createChildDelegationContext` (src-server/runtime/agents/delegation.ts)
 * folds them into each child's context, which its own children inherit.
 * `schemas/agent.schema.json` admits `denyApprovals`, `maxDepth` (1-2) and
 * `blockedTools` on a stored Agent; `allowedTools` is not yet storable.
 */
export interface AgentDelegationPolicy {
  maxDepth?: number;
  allowedTools?: string[];
  blockedTools?: string[];
  /**
   * The delegates never ask a person: a call that would need approval is
   * denied. Absent or false (the default since 2026-11-28): their requests
   * reach a person like the delegating chat's.
   */
  denyApprovals?: boolean;
}

/**
 * A built-in restriction applied to every delegated child Agent. The runtime
 * consumes this exact catalog when it creates a child delegation context; its
 * text is also the user-facing explanation of what the pattern refuses.
 */
export interface BuiltinDelegationDenial {
  pattern: string;
  refusal: string;
}

/**
 * Station's non-overridable delegated-child denials. Keep the enforcement
 * patterns and their human explanation together: callers must project this
 * constant rather than maintaining a second list for display.
 */
export const BUILTIN_DELEGATION_DENIALS: readonly BuiltinDelegationDenial[] = [
  {
    pattern: 'station-control_send_message',
    refusal:
      'Refuses a delegated child from sending messages through Station control.',
  },
  {
    pattern: 'station-control_add_*',
    refusal: 'Refuses a delegated child from adding Station-managed resources.',
  },
  {
    pattern: 'station-control_create_*',
    refusal:
      'Refuses a delegated child from creating Station-managed resources.',
  },
  {
    pattern: 'station-control_delete_*',
    refusal:
      'Refuses a delegated child from deleting Station-managed resources.',
  },
  {
    pattern: 'station-control_run_job',
    refusal: 'Refuses a delegated child from starting scheduled jobs.',
  },
  {
    pattern: 'station-control_update_*',
    refusal:
      'Refuses a delegated child from changing Station-managed resources.',
  },
  {
    pattern: 'station-control_remove_*',
    refusal:
      'Refuses a delegated child from removing Station-managed resources.',
  },
  {
    pattern: 'station-control_connect_*',
    refusal: 'Refuses a delegated child from connecting managed environments.',
  },
  {
    pattern: 'station-control_disconnect_*',
    refusal:
      'Refuses a delegated child from disconnecting managed environments.',
  },
];

export interface DelegationDeniedCommandCatalog {
  builtIn: readonly BuiltinDelegationDenial[];
  operatorConfigured: readonly BuiltinDelegationDenial[];
}

/**
 * Renderable catalog for an Agent's delegated children. Built-ins always come
 * from the enforcement constant above; configured patterns remain a separate
 * source so an operator can tell what Station refuses by default.
 */
export function delegationDeniedCommandCatalog(
  blockedTools: readonly string[] | undefined,
): DelegationDeniedCommandCatalog {
  return {
    builtIn: BUILTIN_DELEGATION_DENIALS,
    operatorConfigured: (blockedTools ?? []).map((pattern) => ({
      pattern,
      refusal: `Refuses a delegated child from using tools matching '${pattern}' because this Agent is configured to deny them.`,
    })),
  };
}

export interface AgentDelegationContext {
  mode: 'isolated-child';
  depth: number;
  maxDepth: number;
  parentAgentSlug: AgentId;
  parentConversationId?: string;
  /** Exact initiating execution; lifecycle authority also requires server-derived provenance. */
  parentSessionId?: string;
  rootAgentSlug: AgentId;
  rootConversationId?: string;
  allowedTools?: string[];
  /** Additional inherited allowlists: a tool must match every group. Empty groups deny all tools. */
  toolAllowlistConstraints?: string[][];
  blockedTools?: string[];
  denyApprovals?: boolean;
}

/**
 * #3276: who may list, read and invoke an Agent besides the operator.
 *
 * Versioned so a later grammar is an explicit contract change, never a
 * silent reinterpretation. The operator's own requests are admitted to every
 * Agent whatever its audience. A Project member's request is admitted only
 * by a member audience on an Agent owned by a Project where that member's
 * current, active membership holds the named permission or one of the named
 * roles. A member audience therefore requires the Agent's `project`.
 *
 * Absent means `operator` — every Agent written before this field existed
 * keeps its behavior with no migration. Admission to an audience is not
 * authority: the turn a member starts runs with the intersection of the
 * Agent's declared scope and the member's current access
 * (docs/design/project-membership.md, "Agent audience").
 */
export const AGENT_AUDIENCE_VERSION = 'station.agent-audience/v1' as const;
export const AGENT_AUDIENCE_KINDS = [
  'operator',
  'project-permission',
  'project-roles',
] as const;
export type AgentAudienceKind = (typeof AGENT_AUDIENCE_KINDS)[number];

export type AgentAudience =
  | { version: typeof AGENT_AUDIENCE_VERSION; kind: 'operator' }
  | {
      version: typeof AGENT_AUDIENCE_VERSION;
      kind: 'project-permission';
      /** Members whose current membership holds this action. */
      permission: ProjectMemberAction;
    }
  | {
      version: typeof AGENT_AUDIENCE_VERSION;
      kind: 'project-roles';
      /** Members whose current membership role is one of these. Non-empty. */
      roles: readonly ProjectMemberRole[];
    };

export const MEMBER_AGENT_VIEW_VERSION = 'station.member-agent/v1' as const;

/**
 * #3276: what a Project member's request receives for an Agent its audience
 * admits — identity and presentation only. The prompt, tools, engine binding
 * and every other piece of operator configuration stay out, as
 * `MemberProjectView` keeps workspace and provider settings out.
 */
export interface MemberAgentView {
  version: typeof MEMBER_AGENT_VIEW_VERSION;
  kind: 'member-agent';
  slug: AgentId;
  name: string;
  description?: string;
  /** The owning Project whose membership admitted the caller. */
  project: string;
}

/** A reviewed snapshot. Discovery never adds a name to this list. */
export interface AgentSkillBindings {
  mode: 'inherit' | 'selected';
  sources: Record<string, string>;
}

export function matchesSkillSource(
  skill: { name: string; sourceId?: string },
  bindings?: AgentSkillBindings,
): boolean {
  return (
    !bindings ||
    (skill.sourceId !== undefined &&
      Object.prototype.hasOwnProperty.call(bindings.sources, skill.name) &&
      bindings.sources[skill.name] === skill.sourceId)
  );
}

export interface AgentSpec {
  name: string;
  prompt: string;
  description?: string;
  icon?: string;
  model?: string;
  /** Owning project slug; absent = global scope (agent-engine-unification.md §3.3). */
  project?: string;
  /** #3276: who besides the operator may use this Agent; absent = operator only. */
  audience?: AgentAudience;
  execution?: AgentExecutionConfig;
  delegation?: AgentDelegationPolicy;
  region?: string;
  /** VoltAgent model steps per turn (1–100). Null or absent uses the fallback. */
  maxSteps?: number | null;
  guardrails?: AgentGuardrails;
  tools?: AgentTools;
  /** Empty disables delivery. Older omitted lists have no Station catalog. */
  skills?: string[];
  skillBindings?: AgentSkillBindings;
  commands?: Record<string, SlashCommand>;
  ui?: AgentUIConfig;
  /** How this otherwise ordinary, editable definition was first created. */
  provenance?: {
    origin: 'engine-detection';
    engineId: string;
    detectedAt: string;
  };
}

/** Remove only the retired fields at legacy configuration boundaries. */
export function withoutRetiredAgentConfigFields(value: AgentSpec): AgentSpec;
export function withoutRetiredAgentConfigFields(value: unknown): unknown;
export function withoutRetiredAgentConfigFields(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const ui = record.ui;
  const hasQuickPrompts =
    ui !== null &&
    typeof ui === 'object' &&
    !Array.isArray(ui) &&
    Object.getOwnPropertyDescriptor(ui, 'quickPrompts') !== undefined;
  if (
    Object.getOwnPropertyDescriptor(record, 'streaming') === undefined &&
    !hasQuickPrompts
  )
    return value;

  const next = { ...record };
  delete next.streaming;
  if (hasQuickPrompts) {
    const nextUi = { ...ui } as Record<string, unknown>;
    delete nextUi.quickPrompts;
    next.ui = nextUi;
  }
  return next;
}

export interface AgentMetadata {
  slug: AgentId;
  name: string;
  model?: string;
  updatedAt: string;
  description?: string;
  prompt?: string;
  plugin?: string;
  /** Owning project slug; absent = global scope (agent-engine-unification.md §3.3). */
  project?: string;
  /** #3276: carried from the spec so catalog reads can apply it; absent = operator only. */
  audience?: AgentAudience;
  ui?: AgentUIConfig;
  workflowWarnings?: string[];
  /**
   * Carried through from the spec (station#954 cold-boot fix) so the
   * managed-runtime agent registry (`runtime-agent-registry.ts`) can
   * classify external-engine-bound records — via
   * `resolveEngineCapabilityMatrix` (`engine-capability-matrix.ts`) — and
   * skip attempting to build a Station-engine (managed) VoltAgent instance
   * for them, without loading the full spec twice.
   */
  execution?: AgentExecutionConfig;
}
