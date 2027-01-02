import type {
  AgentDelegationPolicy,
  AgentExecutionConfig,
  AgentGuardrails,
  AgentSource,
  AgentSpec,
  AgentStationToolsConfig,
  AgentTools,
  AgentUIConfig,
  DelegationDeniedCommandCatalog,
  SlashCommand,
} from './agent.js';
import type {
  AgentId,
  EngineConnectionId,
  EngineId,
} from './agent-identity.js';
import type { MODEL_PROVIDER_AMBIGUOUS_CODE } from './model-provider-ambiguous.js';
import type { AgentOwnershipFinding } from './project-reference-integrity.js';
import type { ModelOption } from './tool.js';

export const AGENT_PROFILE_CAPABILITIES = [
  'instructions',
  'skills',
  'toolServers',
  'toolSelection',
] as const;
export type AgentProfileCapability =
  (typeof AGENT_PROFILE_CAPABILITIES)[number];

/**
 * Why Station refuses every model on an Agent's saved shared Task list. A code
 * only: it never names a connection, an address or an account.
 */
export type AgentSharedRequestsIssue =
  /** Runs on an external engine. */
  | 'engine'
  /** Uses its own account, model options or engine options. */
  | 'agent-options'
  /** Has no usable instructions, or they are over the limit. */
  | 'instructions'
  /** Names no saved connection, or one that is gone. */
  | 'provider-missing'
  | 'provider-duplicate'
  /** Not an Ollama connection. */
  | 'provider-type'
  | 'provider-off'
  /** The connection does not offer chat models. */
  | 'provider-capability'
  /** Not Ollama's standard local address. */
  | 'provider-address'
  /** Has settings shared requests do not accept. */
  | 'provider-settings'
  /** A cloud model, a malformed name or an empty list. */
  | 'model-name'
  /** The connection's default is a different model. */
  | 'default-model'
  /** The saved connections could not be read, so nothing is known. */
  | 'provider-unreadable';

/**
 * Shared wire projection returned by the enriched Agent catalog.
 *
 * Capability identity (`engineId`) is deliberately distinct from the
 * navigable connection identity carried by `execution.agentConnectionId`.
 * Keeping this shape in contracts prevents API, SDK, and UI consumers from
 * silently widening one namespace into the other.
 */
export interface EnrichedAgentProjection {
  slug: AgentId;
  name: string;
  prompt?: string;
  description?: string;
  model?: string;
  region?: string;
  guardrails?: AgentGuardrails;
  maxSteps?: AgentSpec['maxSteps'];
  icon?: string;
  /** Display fallback for an Agent bound to a built-in app. */
  engineIcon?: string;
  updatedAt?: string;
  commands?: Record<string, SlashCommand>;
  ui?: AgentUIConfig;
  toolsConfig?: Partial<AgentTools>;
  /**
   * #6067: the Agent's effective Station tools server, Station's default
   * included, so a reader sees what the stored `toolsConfig` leaves unsaid.
   * Detail reads only. Absent for the Station Agent, which has all of
   * Station Control, and on a host that predates the field.
   */
  stationTools?: AgentStationToolsConfig;
  execution?: AgentExecutionConfig;
  /**
   * Set when no model on `execution.sharedTurns` can serve a shared Task.
   * Absent is not "ready": installed models, audience and approvals are
   * checked when a request is made. Kept out of `execution`, which an editor
   * sends back to prove it reviewed the stored settings.
   */
  sharedRequestsIssue?: AgentSharedRequestsIssue;
  delegation?: AgentDelegationPolicy;
  /**
   * Built-in and Agent-configured delegated-child denials. Detail reads only;
   * catalog rows omit this verbose policy explanation.
   */
  deniedCommandCatalog?: DelegationDeniedCommandCatalog;
  skills?: string[];
  skillBindings?: AgentSpec['skillBindings'];
  workflowWarnings?: string[];
  source?: AgentSource;
  plugin?: string;
  modelOptions?: ModelOption[] | null;
  engineId?: EngineId;
  /** Legacy display-only connection label retained for older catalog rows. */
  connectionName?: string;
  engineDisplayName?: string;
  engineConnectionType?: string;
  engineDefault?: boolean;
  /** This identity is a receiver-owned registry execution default. */
  executionDefault?: boolean;
  /** Receiver-computed identity of the owned authored definition, excluding execution. */
  definitionFingerprint?: string;
  /** Authored requirements; absent means the definition was not verified. */
  profileCapabilities?: AgentProfileCapability[];
  /** Known static refusals on the bound engine; absent means unknown. */
  unsupportedProfileCapabilities?: AgentProfileCapability[];
  /** How this definition was first created (`AgentSpec.provenance`). */
  provenance?: AgentSpec['provenance'];
  /**
   * Set on an Agent that is bound to an engine connection ANOTHER Agent is
   * already the canonical row for (station#3027 follow-up). Two authored
   * files can legitimately bind one engine — Station never deletes a user's
   * file to resolve that — but listing them side by side with nothing to tell
   * them apart makes one engine read as two Agents, and it hid which one the
   * seeding path actually adopted. Carries the engine's display name so a row
   * can say what it is also bound to. Computed only on the full catalog read:
   * it is a statement ABOUT a set, and a slug-filtered read has no set.
   */
  secondaryEngineBinding?: { engineDisplayName: string };
  /**
   * Set when Station tried to activate this Agent and gave up. It is not the
   * same as `available: false`, which is about whether the Agent can run right
   * now; this says the runtime stopped trying and why, so a surface can show
   * the reason and a repair rather than an indefinite "still starting".
   */
  activationFailure?: { reason: string; at: string };
  project?: string;
  audience?: AgentSpec['audience'];
  ownership?: { findings: AgentOwnershipFinding[] };
  /**
   * What the Agent runs on has not confirmed yet that it can: `checking` while
   * Station asks it, `no-answer` once it stayed silent for its limit. Neither
   * means unavailable, so `available`, `unavailableReason` and
   * `unavailableFix` are absent then. A missing field means confirmed.
   */
  readiness?: 'checking' | 'no-answer';
  available?: boolean;
  unavailableReason?: string;
  /**
   * The server-derived repair for an unavailable Agent. `unavailableReason`
   * is explanatory prose; consumers must use this descriptor for behaviour.
   */
  unavailableFix?: {
    code?: typeof MODEL_PROVIDER_AMBIGUOUS_CODE;
    kind:
      | 'model-connection'
      | 'engine-disabled'
      | 'cli-missing'
      | 'connection-broken'
      | 'agent-configuration'
      | 'unknown'
      | 'policy'
      | 'none';
    target?: string;
  };
  /** Last provider refusals on this connection, by model. Never a launch gate. */
  routeFailures?: import('./connection-recovery.js').ModelRouteFailure[];
  /**
   * The engine refused the last message on this login. The Agent stays
   * available: only another message can tell whether the person has signed in
   * since, here or anywhere else (`connectionMayTryAgain`).
   */
  signInExpired?: { engineConnectionId: string; reason: string };
  /**
   * Machine-readable enable signal (station#3027). Present exactly when this
   * row is an engine-default alias refused only for lacking an authored
   * Agent spec AND its bound engine connection exists. The UI keys the
   * one-click Enable affordance on THIS field — never on parsing
   * `unavailableReason`, which is explanatory text, not an authorization
   * (the same rule `resolveNewChatAgentRemedy` already follows).
   */
  enable?: { engineConnectionId: EngineConnectionId };
}
