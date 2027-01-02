/**
 * archive#895 wave A/B: per-agent capability delivery, resolution stage
 * (docs/design/agent-engine-unification.md §3.2/§5/§6.2).
 *
 * Enriches a `startSession` command's input with a `ResolvedAgentDefinition`
 * when the session is starting as a real on-disk agent (a canonical
 * `metadata.agentSlug`) whose
 * provider has at least one session-delivery channel today (ACP tool
 * servers; Claude skills and the authored system prompt; muse/codex/ACP
 * without a native systemPrompt channel receipt
 * the prompt `channel: 'first-turn'` instead of dropping it — see
 * `instructionsInFirstTurn` on `EngineCapabilityMatrix`). An authored
 * field — including an authored empty array — is the source of truth for
 * that capability and overrides the connection-level default the adapter
 * would otherwise apply; an unauthored field stays `undefined` so the
 * adapter's existing connection-default fallback is unchanged. An authored
 * `systemPrompt` is the one exception to the authored-empty-overrides rule:
 * an empty/whitespace prompt is UNAUTHORED for delivery purposes (see
 * `ResolvedAgentDefinition.systemPrompt`'s doc comment).
 *
 * Pure(ish), mirroring `acp-mcp-passthrough.ts`'s style: the only I/O is the
 * three injected callbacks. Ordinary resolution is defensive enrichment; an
 * explicit execution override refuses unresolved or undeliverable capabilities. Its OUTPUT is load-bearing,
 * though (archive#3027): whether a definition was attached feeds
 * `sessionAgentStartUnavailableReason`, which
 * `resolveSessionAgentForStart` (orchestration-service.ts) enforces as a
 * fail-closed authored-spec gate at session start for every
 * delivery-capable provider.
 */

import { createHash } from 'node:crypto';
import {
  type AgentDelegationContext,
  type AgentSpec,
  BUILTIN_STATION_AGENT_MCP_SERVER_IDS,
} from '@kontourai/station-contracts/agent';
import { STATION_AGENT_DISPLAY_NAME } from '@kontourai/station-contracts/agent-identity';
import type {
  ChatStationToolsReason,
  ChatStationToolsReceipt,
} from '@kontourai/station-contracts/chat-station-tools';
import {
  deliversAuthoredToolServers,
  ENGINE_CAPABILITY_MATRICES,
  sessionDeliveryChannels,
} from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type {
  CapabilityDeliveryCapability,
  CapabilityUndelivered,
  CapabilityUndeliveredReason,
  EngineId,
  ProviderSessionStartInput,
  ResolvedAgentDefinition,
  ResolvedAgentSkill,
  ResolvedAgentToolServer,
  SessionCapabilityDeliveryMetadata,
  StationInstructionsReceipt,
} from '@kontourai/station-contracts/provider';
import {
  isAcpFamilyEngine,
  parseStationSessionToolsRecord,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  STATION_SESSION_TOOLS_METADATA_KEY,
  SYSTEM_PROMPT_CAPABILITY_ID,
} from '@kontourai/station-contracts/provider';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import {
  mcpToolDisabled,
  originalMcpToolName,
  selectedMcpTools,
  stationOrchestrationAttachment,
} from '@kontourai/station-shared/mcp-tool-selection';
import { stationEnablesClaudeToolSearch } from '../../runtime/agents/claude-tool-search.js';
import { isDelegatedToolAllowed } from '../../runtime/agents/delegation.js';
import { STATION_CAPABILITY_DISCOVERY_GUIDANCE } from '../../runtime/agents/station-capability-discovery.js';
import {
  composeStationInstructions,
  effectiveStationControlTools,
  stationControlAssuranceFor,
  wrapFirstTurnStationInstructions,
} from '../../runtime/agents/station-orchestration-instructions.js';
import { builtinStationApiServerId } from '../../runtime/bootstrap/station-control-runtime-env.js';
import { SC_AUTO_APPROVED_TOOLS } from '../../runtime/tools/runtime-control-tools.js';
import { agentCapabilityUndelivered } from '../../telemetry/metrics.js';
import { STATION_BROWSER_MCP_SERVER_ID } from '../../tools/station-browser-policy.js';
import { stationControlToolCatalog } from '../../tools/station-control-mcp-server.js';
import { restrictedNetworkStationControlTools } from '../../tools/station-control-policy.js';
import { markCanonicalStationDocsDelivery } from '../../tools/station-docs-binding.js';
import { stationKnowledgeToolCatalog } from '../../tools/station-knowledge-mcp-server.js';
import { matchesAgentDefinitionFingerprint } from '../agents/agent-definition-fingerprint.js';
import {
  stationToolsDeliverable,
  stationToolsForAgent,
} from '../agents/station-tools-server.js';
import {
  guardUnreviewedToolGrants,
  ToolLibraryRefusal,
} from '../plugins/tool-library-service.js';
import { withProjectToolDefaults } from '../projects/project-tools.js';
import { SESSION_OWNER_ATTRIBUTION_METADATA_KEY } from './session-owner-attribution.js';

export { sessionAgentStartUnavailableReason } from './session-agent-start-policy.js';

interface SessionAgentResolverOptions {
  validateProjectTools?: (
    slug: string,
    spec: AgentSpec,
    input: ProviderSessionStartInput,
  ) => Promise<void>;
  resolveProjectToolServers?: (
    input: ProviderSessionStartInput,
  ) => Promise<readonly string[]>;
  /** Load an agent's spec by slug; `null` for an unknown/not-on-disk agent. */
  loadAgentSpec: (slug: string) => Promise<AgentSpec | null>;
  /** Resolve a Station tool-server id (`ToolDef.id`, kind 'mcp'); `null` when unknown. */
  resolveToolServer: (id: string) => Promise<ToolDef | null>;
  pluginGatewaySource?: (
    slug: string,
    id: string,
  ) => Promise<{ names: string[] } | undefined>;
  toolServerInstanceId?: (id: string) => string | undefined;
  /** Resolve a Station skill id to its installed on-disk directory; `null` when unknown. */
  resolveSkillDir: (
    id: string,
    bindings?: AgentSpec['skillBindings'],
  ) => Promise<string | null>;
  logger?: { warn?: (message: string, ...args: unknown[]) => void };
  /**
   * #3628: whether this Session's conversation is a person's designated
   * coordinator. A coordinator gets the built-in Station tool servers
   * whatever Agent it runs, so it can delegate and read work.
   */
  isCoordinatorSession?: (threadId: string) => boolean;
  coordinatorGenerationForSession?: (threadId: string) => number;
  /**
   * #2376 slice 3: `CodexAdapter.toolFamiliesAdmitted` (the
   * `codex-tool-families` preview and a qualified Codex version). Asked only
   * for a new Codex Session on the header-token path; when it answers true
   * the adapter mints that Session's credential at the family index, and the
   * instructions carry the family-loading line. Claude and ACP engines never
   * get families.
   */
  codexToolFamiliesAdmitted?: (
    threadId: string,
    eligible?: boolean,
  ) => Promise<boolean>;
  /** The `codex-bound-browser-device-tools` preview (Codex browser/device tools). */
  codexBoundToolsEnabled?: () => boolean;
  /**
   * #6067: the Station-wide switch for the default orchestration tools (the
   * `station-default-tools` preview), read at each resolution. Absent reads
   * as off, so a resolver nobody wired gives no session the set.
   */
  stationDefaultToolsEnabled?: () => boolean;
}

type ResolveSessionAgent = (
  input: ProviderSessionStartInput,
  captured?: { agentId: string; spec: AgentSpec },
) => Promise<ProviderSessionStartInput>;

/**
 * The public Station identity is runtime-owned, rather than an authored
 * on-disk agent. When it is bound to Claude or Codex, it still needs the
 * same Station-control capability the local Station engine receives from
 * `bootstrapRuntimeDefaultAgent`. Keep this narrow to `station`: direct
 * provider aliases must never acquire control-plane authority implicitly.
 */
export function builtinStationAgentSpec(slug: string): AgentSpec | null {
  if (slug !== 'station') return null;
  return {
    name: STATION_AGENT_DISPLAY_NAME,
    prompt: STATION_CAPABILITY_DISCOVERY_GUIDANCE,
    // archive#1547: `station-docs` sits beside `station-control` here, and the
    // pairing is deliberate rather than symmetrical. `station-control` is the
    // control-plane capability the comment above guards — it carries env
    // (`STATION_API_BASE`/`STATION_PORT`) and is delivered only where the
    // engine's matrix names a reviewed substitution mechanism. `station-docs`
    // carries no `env` at all (`createRuntimeDocsIntegration`,
    // runtime-default-agent.ts), so it needs no exemption and no substitution:
    // it passes the blanket secret-boundary filter on every channel, which is
    // the whole reason a credential-free docs server was built.
    //
    // This list is the ONLY path by which either reaches an external engine
    // for the runtime-owned Station identity — the built-in agent has no
    // authored spec on disk, so `loadAgentSpec` returns null and this synthetic
    // spec is what is resolved. `bootstrapRuntimeDefaultAgent` persists the
    // docs integration BEFORE its external-engine early return precisely so
    // `resolveToolServer('station-docs')` can find it here.
    tools: {
      mcpServers: [...BUILTIN_STATION_AGENT_MCP_SERVER_IDS],
      autoApprove: SC_AUTO_APPROVED_TOOLS,
    },
  };
}

/**
 * The reserved Station role keeps its control-plane capabilities even after
 * an older or partially initialized home materializes an authored record.
 * User-authored additions are preserved; the role-defining built-ins are
 * prepended once. Ordinary agents are returned byte-identically.
 */
function withBuiltinStationAgentCapabilities(
  slug: string,
  authored: AgentSpec | null,
): AgentSpec | null {
  const builtin = builtinStationAgentSpec(slug);
  if (!builtin) return authored;
  if (!authored) return builtin;
  const authoredServers = authored.tools?.mcpServers ?? [];
  const builtins = new Set<string>(BUILTIN_STATION_AGENT_MCP_SERVER_IDS);
  return {
    ...authored,
    prompt: [authored.prompt, STATION_CAPABILITY_DISCOVERY_GUIDANCE]
      .filter(Boolean)
      .join('\n\n'),
    tools: {
      ...builtin.tools,
      ...authored.tools,
      mcpServers: [
        ...BUILTIN_STATION_AGENT_MCP_SERVER_IDS,
        ...authoredServers.filter((id) => !builtins.has(id)),
      ],
    },
  };
}

/**
 * #3628: a person's coordinator Session gets the built-in Station tool
 * servers and their default auto-approvals on whatever Agent and engine it
 * runs, as the reserved Station role does. The person designated it, so this
 * is their explicit opt-in, not an alias acquiring control-plane authority
 * implicitly. Anything the Agent authored is kept and wins on conflict (its
 * own `autoApprove` included), so the person's configuration still governs.
 */
function withCoordinatorCapabilities(authored: AgentSpec | null): AgentSpec {
  const builtins = new Set<string>(BUILTIN_STATION_AGENT_MCP_SERVER_IDS);
  const authoredServers = authored?.tools?.mcpServers ?? [];
  return {
    ...(authored ?? { name: 'Coordinator' }),
    prompt: [authored?.prompt, STATION_CAPABILITY_DISCOVERY_GUIDANCE]
      .filter(Boolean)
      .join('\n\n'),
    tools: {
      autoApprove: SC_AUTO_APPROVED_TOOLS,
      ...authored?.tools,
      mcpServers: [
        ...BUILTIN_STATION_AGENT_MCP_SERVER_IDS,
        ...authoredServers.filter((id) => !builtins.has(id)),
      ],
    },
  };
}

/**
 * Station#975 (unification) D-2: derived from the single-source
 * `ENGINE_CAPABILITY_MATRICES` (packages/contracts/src/engine-capability-matrix.ts)
 * instead of a locally-owned map, so the editor's capability truth and this
 * resolver's session-delivery truth cannot diverge. A provider absent from
 * the matrix (e.g. 'bedrock', 'ollama') never resolves — the resolver
 * no-ops for it, matching the prior map's behavior exactly. Within a mapped
 * provider, a capability the matrix marks not-`session` means the agent may
 * still author it, but this engine has no channel for it today — that
 * is receipted `engine-unsupported`, never silently dropped.
 *
 * archive#895 wave B: codex has NO channels — an authored capability on a
 * codex-bound agent is receipted engine-unsupported (before that wave
 * codex authored fields were dropped with no receipt at all).
 *
 * archive#896 wave 2 evidence gate (docs/design/agent-engine-unification.md
 * §4.1/§6.1): `codex app-server generate-json-schema` against the installed
 * codex-cli 0.145.0 CONFIRMS `developerInstructions` as a wire param on
 * `ThreadStartParams`, `ThreadResumeParams`, and `ThreadForkParams` — the
 * systemPrompt wire channel Ambiguity A names IS real. But Ambiguity B's
 * own ship condition ("ship-blocked on schema evidence either way") also
 * requires a version-skew honesty guard — gating on the `initialize`
 * result's server version — and the schema proves that signal DOES NOT
 * EXIST: `InitializeResponse` carries only
 * `codexHome`/`platformFamily`/`platformOs`/`userAgent` (no version, no
 * server-capabilities field), and `InitializeParams`/`InitializeCapabilities`
 * are CLIENT-declared only — there is no server-side version or feature
 * negotiation anywhere in the app-server protocol to gate on. Sending
 * `developerInstructions` unconditionally would be exactly the "accept and
 * quietly not deliver" behavior §5 forbids for any app-server that
 * predates the field. So this cell stays `unsupported` in the matrix —
 * evidence-gated DROP, not a silent gap: `systemPrompt` delivery ships once
 * a genuine version/capability signal exists to gate on (a CLI-`--version`
 * probe is the likely next mechanism, deliberately not built yet —
 * it wasn't reviewed and duplicates none of the existing CLI-probe
 * machinery in `cli-auth.ts` without new design work).
 */

/**
 * #6067: the default orchestration tools this start gets, or `undefined` for
 * none. The session's Station tools record is the only thing that can turn
 * them on (`prepareStart` writes it for a person's own chat); everything
 * else here only withholds:
 *
 * - the Station-wide switch is off, or the person removed the Station tools
 *   server from the Agent (`tools.stationDefaults: false`);
 * - a hosted tenant's session, a delegated child, or a session an agent
 *   started unattributed. The record is never written for these, and they are
 *   refused again here so a record that reached one anyway grants nothing;
 * - an execution override, which refuses a start it cannot deliver in full,
 *   so nothing Station adds on its own account may ride it;
 * - the reserved Station Agent and a coordinator, which already have Station
 *   Control, and an engine with no reviewed way to deliver it.
 *
 * The tool list is that server's selection on the Agent: its own
 * `tools.available` narrows the list as it narrows any server's (the
 * coordinator's rule: what the Agent authored wins), and an empty result
 * gives nothing. The editor's read model asks the same two functions
 * (`stationToolsForAgent`, `stationToolsDeliverable`).
 */
function stationDefaultToolsForStart(args: {
  options: SessionAgentResolverOptions;
  input: ProviderSessionStartInput;
  slug: string;
  spec: AgentSpec;
  deliverable: boolean;
}): string[] | undefined {
  const { options, input, slug, spec, deliverable } = args;
  if (
    parseStationSessionToolsRecord(
      input.metadata?.[STATION_SESSION_TOOLS_METADATA_KEY],
    )?.tools !== 'orchestration'
  )
    return undefined;
  if (options.stationDefaultToolsEnabled?.() !== true) return undefined;
  if (
    input.tenantExecutionContext !== undefined ||
    input.metadata?.delegation !== undefined ||
    input.metadata?.[SESSION_OWNER_ATTRIBUTION_METADATA_KEY] !== undefined
  )
    return undefined;
  if (input.metadata?.executionAgentId) return undefined;
  if (
    !deliverable ||
    builtinStationAgentSpec(slug) ||
    spec.tools?.mcpServers?.includes('station-control')
  )
    return undefined;
  // Whether this Agent has the tools, and which, is the Agent's own Station
  // tools server (`station-tools-server.ts`), the one its editor shows.
  return stationToolsForAgent(
    spec.tools,
    stationControlToolCatalog().map((tool) => tool.name),
  );
}

/**
 * #6067: what a chat is told about its Station tools, recorded on the
 * start's capability-delivery receipt (`report.stationTools`) from the same
 * resolution that built the start: the list the resolved `station-control`
 * carries, narrowed as a restricted network narrows it, or the one reason
 * there is none. The reasons it shares with the Agent editor's row are
 * decided in that row's order, so a chat and its Agent say the same thing.
 *
 * `undefined` records nothing: the switch is off and the conversation never
 * recorded Station tools, so the start is what it was before the receipt
 * existed.
 */
function chatStationToolsReceipt(args: {
  options: SessionAgentResolverOptions;
  input: ProviderSessionStartInput;
  slug: string;
  spec: AgentSpec | null;
  deliverable: boolean;
  control?: ResolvedAgentToolServer;
}): ChatStationToolsReceipt | undefined {
  const { options, input, slug, spec, deliverable, control } = args;
  const record = parseStationSessionToolsRecord(
    input.metadata?.[STATION_SESSION_TOOLS_METADATA_KEY],
  );
  const enabled = options.stationDefaultToolsEnabled?.() === true;
  if (!enabled && !record) return undefined;
  if (control?.stationDefault && control.allowedTools?.length) {
    const tools = input.confinementPlan?.network
      ? restrictedNetworkStationControlTools(control.allowedTools)
      : [...control.allowedTools];
    const cell = ENGINE_CAPABILITY_MATRICES[input.provider]?.toolServers;
    if (tools.length > 0)
      return {
        version: 1,
        tools,
        route:
          cell?.state === 'session' &&
          cell.builtinStationControlDelivery?.mechanism === 'env'
            ? 'in-process'
            : 'session-key',
      };
  }
  const withheld = (
    reason: ChatStationToolsReason,
  ): ChatStationToolsReceipt => ({
    version: 1,
    tools: [],
    reason,
  });
  if (input.tenantExecutionContext !== undefined) return withheld('hosted');
  if (
    input.metadata?.delegation !== undefined ||
    input.metadata?.[SESSION_OWNER_ATTRIBUTION_METADATA_KEY] !== undefined
  )
    return withheld('agent-started');
  if (!record || input.metadata?.executionAgentId)
    return withheld('not-started-with');
  if (record.tools === 'none') return withheld('declined');
  if (builtinStationAgentSpec(slug)) return withheld('station-agent');
  if (spec?.tools?.mcpServers?.includes('station-control'))
    return withheld('station-control');
  if (stationOrchestrationAttachment(spec?.tools).attachment === 'removed')
    return withheld('removed');
  if (!enabled) return withheld('switch-off');
  if (!deliverable) return withheld('engine-unsupported');
  if (
    !stationToolsForAgent(
      spec?.tools,
      stationControlToolCatalog().map((tool) => tool.name),
    )
  )
    return withheld('no-tools');
  return withheld('delivery-failed');
}

function recordUndelivered(
  provider: EngineId,
  entries: CapabilityUndelivered[],
): void {
  for (const entry of entries) {
    agentCapabilityUndelivered.add(1, {
      provider,
      capability: entry.capability,
      reason: entry.reason,
    });
  }
}

/**
 * Resolve one capability's authored ids into delivered/undelivered entries.
 * When the engine has no channel for this capability, every
 * authored id is receipted `engine-unsupported` and nothing is attached —
 * matching decided ambiguity resolution #3.
 */
/**
 * #5997: an Agent may list the built-in `station-browser` server in
 * `tools.mcpServers`. With no catalog integration under that id the entry
 * names the in-process built-in, which the engine adapter delivers (or not)
 * on its own terms, so it is neither resolved as a tool server nor receipted
 * as one that was not found. A catalog integration reusing the id is kept
 * and resolved as itself, so the browser's squatting checks still see it.
 */
async function withoutUncataloguedBuiltinBrowser(
  ids: string[] | undefined,
  resolveToolServer: (id: string) => Promise<ToolDef | null>,
): Promise<string[] | undefined> {
  if (!ids?.includes(STATION_BROWSER_MCP_SERVER_ID)) return ids;
  if (await resolveToolServer(STATION_BROWSER_MCP_SERVER_ID)) return ids;
  return ids.filter((id) => id !== STATION_BROWSER_MCP_SERVER_ID);
}

async function resolveCapability<T>(
  capability: CapabilityDeliveryCapability,
  ids: string[],
  channelSupported: boolean,
  resolveOne: (
    id: string,
  ) => Promise<
    { ok: true; value: T } | { ok: false; reason: CapabilityUndeliveredReason }
  >,
): Promise<{ resolved: T[]; undelivered: CapabilityUndelivered[] }> {
  const undelivered: CapabilityUndelivered[] = [];
  if (!channelSupported) {
    for (const id of ids) {
      undelivered.push({ capability, id, reason: 'engine-unsupported' });
    }
    return { resolved: [], undelivered };
  }
  const resolved: T[] = [];
  for (const id of ids) {
    const outcome = await resolveOne(id);
    if (outcome.ok) {
      resolved.push(outcome.value);
    } else {
      undelivered.push({ capability, id, reason: outcome.reason });
    }
  }
  return { resolved, undelivered };
}

class ToolApprovalDeliveryError extends Error {}

/**
 * Station-owned orchestration instructions for this session, composed from
 * the station-control tools it is actually offered, when enabled for the Agent.
 *
 * Channel: Claude with an authored prompt appends after it
 * (`definition.stationInstructions`); setting an append with no authored
 * prompt would flip Claude to the preset prompt, so Claude without one, and
 * every engine whose matrix names `instructionsInFirstTurn`, receipts the
 * first turn instead. First-turn guidance is due only for a fresh native
 * transcript. Claude's append is per-process and is reattached on resume.
 */
async function resolveStationInstructions(args: {
  options: SessionAgentResolverOptions;
  input: ProviderSessionStartInput;
  definition: ResolvedAgentDefinition;
  report: SessionCapabilityDeliveryMetadata;
  authoredPrompt: string | undefined;
  spec: AgentSpec;
}): Promise<void> {
  const { options, input, definition, report, authoredPrompt, spec } = args;
  if (spec.tools?.stationInstructions === false) {
    report.stationInstructions = {
      version: 1,
      sections: [],
      bytes: 0,
      channel: 'none',
      delivered: false,
      reason: 'agent-disabled',
    };
    return;
  }
  const control = definition.toolServers?.find(
    (server) => server.id === 'station-control',
  );
  if (!control) return;
  const provider = input.provider;
  const boundChannel =
    provider === 'codex' && options.codexBoundToolsEnabled?.() === true;
  // #2376 slice 2: with the bound channel on, a new Codex thread gets the
  // whole station-control catalog there, at `bound` (`CodexAdapter`'s
  // `boundCatalog`), unless its control server is coordinator-derived. Only
  // a new thread is told anything (a resumed one returns below), so the
  // resume fallback never reaches this.
  const codexBoundCatalog = boundChannel && !control.coordinatorDerived;
  const assurance = stationControlAssuranceFor(provider, codexBoundCatalog);
  // #6067 review finding 6: OpenCode, Muse and the Copilot SDK have an
  // assurance only for the default set's header credential. A session that
  // holds Station Control there some other way (a coordinator, the reserved
  // Station Agent) is told what it was told before the default set existed:
  // nothing, receipted for OpenCode.
  const defaultSetOnly =
    provider === 'opencode' ||
    provider === 'muse' ||
    provider === 'copilot-sdk';
  if (!assurance || (defaultSetOnly && control.stationDefault !== true)) {
    if (provider === 'opencode') {
      report.stationInstructions = {
        version: 1,
        sections: [],
        bytes: 0,
        channel: 'none',
        delivered: false,
        reason: 'opencode-assurance-unavailable',
      };
    }
    return;
  }
  const catalog = stationControlToolCatalog().map((tool) => tool.name);
  const controlTools = effectiveStationControlTools(
    control,
    catalog,
    assurance,
  );
  const browserAllowed = definition.browserTools !== false;
  // An engine running saved ACP connections (`opencode`) is told what an
  // ACP engine is told.
  const harness = isAcpFamilyEngine(provider)
    ? 'acp'
    : provider === 'claude' || provider === 'codex' || provider === 'muse'
      ? provider
      : 'other';
  // Device tools are bound-only, so they are in `controlTools` exactly when
  // the session's station-control is `bound` (Claude, or Codex's bound
  // catalog), narrowed by the same allow/disable lists.
  const delegation = input.metadata?.delegation as
    | AgentDelegationContext
    | undefined;
  const capabilities = {
    browser: browserAllowed && (provider === 'claude' || boundChannel),
    delegated: Boolean(delegation),
    canDelegateFromChild:
      delegation?.mode === 'isolated-child' &&
      delegation.depth < delegation.maxDepth &&
      isDelegatedToolAllowed({
        delegation,
        toolName: 'station-control_delegate_task',
        toolNameMapping: new Map(),
      }),
    harness,
    // Only when Station itself turns tool search on: under the harness
    // default, Claude Code decides and names the tools it defers.
    toolSearch:
      provider === 'claude' &&
      stationEnablesClaudeToolSearch(spec.tools?.mcpLoading),
    // Family loading exists only for Codex on HTTP station-control, as the
    // adapter admits it. A `bound` session (Claude's in-process server,
    // Codex's bound catalog) is served without disclosure, and a resumed
    // thread is told nothing here (it returns below before any stamp).
    // A bound Codex start still asks, as ineligible, so the adapter holds a
    // no for it whatever the previews do before the start.
    progressiveFamilies:
      provider === 'codex' &&
      input.resumeCursor === undefined &&
      (await options.codexToolFamiliesAdmitted?.(
        input.threadId,
        assurance !== 'bound',
      )) === true &&
      assurance !== 'bound',
    ...(control.stationDefault === true ? { defaultSet: true } : {}),
  } as const;
  /** The receipt, and Claude's append text, for one set of offered tools. */
  const receiptFor = (
    offered: ReadonlySet<string>,
  ): { receipt: StationInstructionsReceipt; append?: string } | undefined => {
    // Device tools are bound-only, so they are offered exactly when the
    // session's station-control is `bound` (Claude, or Codex's bound
    // catalog), narrowed by the same allow/disable lists.
    const composed = composeStationInstructions({
      ...capabilities,
      controlTools: offered,
      devices: offered.has('device_open'),
    });
    if (!composed) return undefined;
    const base = {
      version: 1 as const,
      sections: composed.sections.map((section) => section.id),
    };
    if (
      provider === 'claude' &&
      authoredPrompt !== undefined &&
      definition.systemPrompt !== undefined
    )
      return {
        append: composed.text,
        receipt: {
          ...base,
          channel: 'system-prompt-append',
          digest: composed.digest,
          bytes: Buffer.byteLength(composed.text),
          appendText: composed.text,
        },
      };
    // ACP can fall back to a fresh native session. Its adapter publishes the
    // prepared first-turn receipt only once it knows that a resume failed.
    if (input.resumeCursor !== undefined && provider !== 'acp')
      return undefined;
    const firstTurnChannel =
      provider === 'claude' ||
      ENGINE_CAPABILITY_MATRICES[provider]?.instructionsInFirstTurn?.state ===
        'session';
    if (!firstTurnChannel) return undefined;
    const firstTurnText = wrapFirstTurnStationInstructions(composed.text);
    return {
      receipt: {
        ...base,
        channel: 'first-turn',
        digest: createHash('sha256')
          .update(firstTurnText)
          .digest('hex')
          .slice(0, 16),
        bytes: Buffer.byteLength(firstTurnText),
        firstTurnText,
      },
    };
  };
  // #6067 review finding 7: a start that resolves to a restricted network is
  // served fewer Station tools (#4769), on every engine: Claude's and Codex's
  // adapters narrow the list, and the route refuses the rest for the others.
  // The start's confinement is decided before this resolver runs, so the
  // text is composed from the tools that are kept. For the default set only:
  // any other session reads what it read before the default set existed.
  const offered =
    control.stationDefault === true && input.confinementPlan?.network
      ? new Set(restrictedNetworkStationControlTools([...controlTools]))
      : controlTools;
  const composed = receiptFor(offered);
  if (!composed) return;
  if (composed.append !== undefined)
    definition.stationInstructions = composed.append;
  report.stationInstructions = composed.receipt;
}

export function createSessionAgentResolver(
  options: SessionAgentResolverOptions,
): ResolveSessionAgent {
  const { loadAgentSpec, resolveToolServer, resolveSkillDir, logger } = options;

  /**
   * #6067: an engine with no delivery channel (Station's own engine) gets no
   * resolved Agent, but its chat is still told why it has no Station tools.
   * The Agent is read only when there is something to record, and a read
   * that fails records nothing: this start never read the Agent before.
   */
  async function withChatStationToolsOnly(
    input: ProviderSessionStartInput,
    slug: string,
    captured: { agentId: string; spec: AgentSpec } | undefined,
  ): Promise<ProviderSessionStartInput> {
    if (
      options.stationDefaultToolsEnabled?.() !== true &&
      !parseStationSessionToolsRecord(
        input.metadata?.[STATION_SESSION_TOOLS_METADATA_KEY],
      )
    )
      return input;
    let spec: AgentSpec | null = null;
    try {
      spec = captured
        ? captured.agentId === slug
          ? captured.spec
          : null
        : await loadAgentSpec(slug);
    } catch {
      return input;
    }
    const stationTools = chatStationToolsReceipt({
      options,
      input,
      slug,
      spec,
      deliverable: false,
    });
    if (!stationTools) return input;
    const report: SessionCapabilityDeliveryMetadata = {
      agentSlug: slug,
      stationTools,
    };
    return {
      ...input,
      metadata: {
        ...input.metadata,
        [SESSION_CAPABILITY_DELIVERY_METADATA_KEY]: report,
      },
    };
  }

  return async function resolveSessionAgent(
    input: ProviderSessionStartInput,
    captured?: { agentId: string; spec: AgentSpec },
  ): Promise<ProviderSessionStartInput> {
    const slug = input.metadata?.agentSlug;
    if (typeof slug !== 'string' || !slug) {
      return input;
    }
    const channels = sessionDeliveryChannels(input.provider);
    if (!channels && !input.metadata?.executionAgentId)
      return withChatStationToolsOnly(input, slug, captured);

    try {
      const authored = captured
        ? captured.agentId === slug
          ? structuredClone(captured.spec)
          : null
        : await loadAgentSpec(slug);
      const expectedFingerprint = input.metadata?.expectedDefinitionFingerprint;
      if (
        expectedFingerprint !== undefined &&
        (!authored ||
          !matchesAgentDefinitionFingerprint(
            authored,
            slug,
            expectedFingerprint,
          ))
      ) {
        throw new Error(
          'The selected Agent definition changed before execution; select it again',
        );
      }
      if (
        slug !== 'station' &&
        authored?.tools?.mcpServers?.includes('station-control')
      ) {
        authored.tools = {
          ...authored.tools,
          mcpServers: authored.tools.mcpServers.filter(
            (id) => id !== 'station-control',
          ),
        };
      }
      let spec = captured
        ? authored
        : withBuiltinStationAgentCapabilities(slug, authored);
      const coordinatorAdded = new Set<string>();
      let coordinatorGeneration: number | undefined;
      // The reserved Station role already carries them.
      if (
        !builtinStationAgentSpec(slug) &&
        options.isCoordinatorSession?.(input.threadId) === true
      ) {
        coordinatorGeneration =
          options.coordinatorGenerationForSession?.(input.threadId) ?? 0;
        for (const id of BUILTIN_STATION_AGENT_MCP_SERVER_IDS)
          if (!spec?.tools?.mcpServers?.includes(id)) coordinatorAdded.add(id);
        spec = withCoordinatorCapabilities(spec);
      }
      if (!spec) {
        if (input.metadata?.executionAgentId)
          throw new Error(
            'Execution override could not resolve the selected Agent profile',
          );
        return input;
      }
      if (!channels) {
        if (
          spec.tools?.askBeforeUse?.length &&
          input.provider !== 'station-agent'
        )
          throw new ToolApprovalDeliveryError(
            `${engineDisplayLabel(input.provider) ?? 'Engine'} can't ask before running this agent's tools.`,
          );
        if (
          input.provider === 'station-agent' &&
          !spec.execution?.agentConnectionId
        )
          return input;
        throw new Error(
          'Execution override cannot deliver the selected Agent capabilities',
        );
      }

      try {
        if (options.resolveProjectToolServers) {
          const projectServers = await options.resolveProjectToolServers(input);
          for (const id of projectServers) {
            if (id !== 'station-control') coordinatorAdded.delete(id);
          }
          spec = withProjectToolDefaults(spec, projectServers);
        }
        // The designated session supplies its own Control capability. Project
        // source policy still covers all other servers in the launch inventory.
        const projectSpec =
          coordinatorAdded.has('station-control') && spec.tools
            ? {
                ...spec,
                tools: {
                  ...spec.tools,
                  mcpServers: (spec.tools.mcpServers ?? []).filter(
                    (id) => id !== 'station-control',
                  ),
                },
              }
            : spec;
        await options.validateProjectTools?.(slug, projectSpec, input);
      } catch (error) {
        if (error instanceof ToolLibraryRefusal) throw error;
        throw new ToolLibraryRefusal(
          'unavailable',
          'Project tool permissions could not be verified. Try again after restoring the Project and its policy.',
        );
      }
      // #6067: after the Project's source policy has seen the Agent's own
      // servers, as for a coordinator's: Station supplies this one itself.
      // The Agent as the Station tools decision read it, for the chat's
      // receipt below; the spec gains `station-control` next.
      const stationToolsSpec = spec;
      const stationDefaultTools = stationDefaultToolsForStart({
        options,
        input,
        slug,
        spec,
        deliverable: stationToolsDeliverable(input.provider),
      });
      if (stationDefaultTools) {
        spec = {
          ...spec,
          tools: {
            ...spec.tools,
            // An Agent that authored no servers keeps its engine's own, as a
            // Project's tool defaults leave them (`withProjectToolDefaults`).
            ...(spec.tools?.mcpServers === undefined &&
            spec.tools?.mcpMode === undefined
              ? { mcpMode: 'add' as const }
              : {}),
            mcpServers: [...(spec.tools?.mcpServers ?? []), 'station-control'],
          },
        };
      }
      if (spec.tools) {
        spec = {
          ...spec,
          tools: guardUnreviewedToolGrants(
            spec.tools,
            (spec.tools.mcpServers ?? []).filter(
              (id) => id !== 'station-control',
            ),
          ),
        };
      }
      if (
        spec.tools?.askBeforeUse?.length &&
        !['station-agent', 'claude'].includes(input.provider)
      ) {
        throw new ToolApprovalDeliveryError(
          `${engineDisplayLabel(input.provider) ?? 'Engine'} can't ask before running this agent's tools.`,
        );
      }

      const definition: ResolvedAgentDefinition = { slug };
      const report: SessionCapabilityDeliveryMetadata = { agentSlug: slug };

      if (spec.tools?.mcpLoading !== undefined)
        definition.toolServerLoading = spec.tools.mcpLoading;
      const authoredToolServers = await withoutUncataloguedBuiltinBrowser(
        spec.tools?.mcpServers ??
          (spec.tools?.mcpMode !== undefined ? [] : undefined),
        resolveToolServer,
      );
      if (authoredToolServers !== undefined) {
        // Station#1157 (extended archive#1195): the canonical built-in
        // station-control server is the ONE exemption from the blanket
        // secret-boundary-env filter below, and ONLY when this engine's
        // matrix names a `builtinStationControlDelivery` substitution
        // mechanism for its toolServers channel — i.e. the delivering
        // adapter has a REVIEWED, non-secret-crossing way to make the
        // built-in server work despite its persisted `toolDef.env`
        // (`STATION_API_BASE`/`STATION_PORT`) never actually reaching this
        // engine: 'env' for Claude's 'subprocess' channel (the Agent SDK
        // spawns the MCP child itself, inside STATION'S OWN PROCESS) and
        // 'url-token' for Codex's 'wire' channel (archive#1195:
        // codex-mcp-passthrough.ts substitutes a per-session, short-lived,
        // station-control-scoped bearer token riding a URL query string —
        // never env — because `codex app-server` independently manages its
        // own outbound MCP connections and can never safely receive env).
        // ACP is ALSO 'wire' and, since archive#1684, names its own
        // 'http-header-token' mechanism — so it too is exempt HERE. What
        // that does NOT mean is that every ACP session gets
        // station-control: ACP's mechanism carries
        // `basis: 'runtime_observation'`, and `acp-adapter.ts`'s live
        // `mcpCapabilities.http` gate is what decides per connection (see
        // the DOC CONTRACT immediately below, which was written for exactly
        // this case). An engine class with no mechanism at all still keeps
        // rejecting station-control here — this keys on the matrix (single
        // source of truth), never a hardcoded per-engine id check.
        //
        // archive#1549 — DOC CONTRACT, read before flagging drift: this
        // exemption and `engineControlPlaneCapability` (the picker/binding
        // predicate) used to be documented as the SAME predicate. They are
        // now intentionally different questions over the same cell:
        //   - HERE: "does a reviewed, non-secret-crossing mechanism exist
        //     for this ENGINE CLASS?" — static, `!== undefined`, unchanged.
        //   - THERE: "does one exist AND is it verified for THIS SUBJECT?"
        //     — which, for a cell whose mechanism carries
        //     `basis: 'runtime_observation'`, additionally requires a live
        //     per-connection observation.
        // They coincide in effect today (every shipped cell is
        // `basis: 'declared'`, and a declared mechanism ignores the
        // observation). For an observation-based cell they diverge in one
        // safe direction only: this resolver may exempt a server that the
        // picker would not yet offer, and the DELIVERING ADAPTER's live
        // capability gate — not this static check — owns the per-subject
        // truth and emits the undelivered receipt when it says no. See
        // `engineControlPlaneCapability`'s doc comment in
        // `engine-capability-matrix.ts`.
        //
        // A real third-party integration
        // authored with a non-empty `env` (e.g. a GITHUB_TOKEN) is NEVER
        // exempt on any channel: `isBuiltinStationControl` is the same
        // exact-command/args identity gate `withStationControlRuntimeEnv`
        // uses. Post-#3063 nuance: a def authored under a
        // DIFFERENT id keeps its authored command/env and can never pass;
        // a def a user hand-saved under the id `station-control` itself
        // DOES pass here — but only because the ConfigLoader overlay has
        // already replaced its command/args/env wholesale with the genuine
        // built-in identity, so what gets exempted (and delivered, and
        // spawned) is the real built-in with its own non-secret operational
        // env, never the author's binary or the author's env. Fail-toward-
        // genuine; full contract on `isBuiltinStationControl`'s doc comment.
        // `ResolvedAgentToolServer` still cannot carry the exempted
        // `toolDef.env` (see its own doc comment) — each delivering
        // adapter's own passthrough (claude-mcp-passthrough.ts /
        // codex-mcp-passthrough.ts) reconstructs fresh, non-persisted
        // values downstream of this resolution step.
        const toolServersChannel =
          ENGINE_CAPABILITY_MATRICES[input.provider]?.toolServers;
        const builtinStationControlDelivery =
          toolServersChannel?.state === 'session'
            ? toolServersChannel.builtinStationControlDelivery
            : undefined;
        // #6067 second review, finding 7: Muse and the Copilot SDK take one
        // thing on this channel, a chat's default orchestration tools
        // (`scope: 'default-tools'`). For every other server they are what
        // they were before that delivery existed: an engine with no
        // tool-server channel. Such a server is receipted
        // `engine-unsupported` without being resolved, so a server whose
        // review is stale leaves the session starting without it, not
        // refused, and nothing is attached unless the default set is.
        const defaultSetOnlyChannel =
          toolServersChannel !== undefined &&
          !deliversAuthoredToolServers({ toolServers: toolServersChannel });
        const { resolved, undelivered } =
          await resolveCapability<ResolvedAgentToolServer>(
            'toolServers',
            authoredToolServers,
            channels.toolServers,
            async (id) => {
              if (
                defaultSetOnlyChannel &&
                !(stationDefaultTools !== undefined && id === 'station-control')
              )
                return { ok: false, reason: 'engine-unsupported' };
              const toolDef = await resolveToolServer(id);
              if (!toolDef) return { ok: false, reason: 'not-found' };
              const reviewed = spec.tools?.mcpServerInstances?.[id];
              if (reviewed && options.toolServerInstanceId?.(id) !== reviewed)
                throw new ToolLibraryRefusal(
                  'conflict',
                  'The tool server changed. Review it again before starting a chat.',
                );
              if (
                toolDef.credentialOwnership &&
                input.provider !== 'station-agent' &&
                !(
                  (input.provider === 'claude' || input.provider === 'codex') &&
                  (toolDef.transport === 'sse' ||
                    toolDef.transport === 'streamable-http')
                )
              )
                return { ok: false, reason: 'engine-unsupported' };
              if (toolDef.enabled === false) {
                return { ok: false, reason: 'disabled' };
              }
              const names =
                id === 'station-control'
                  ? stationControlToolCatalog().map((tool) => tool.name)
                  : id === 'station-knowledge'
                    ? stationKnowledgeToolCatalog().map((tool) => tool.name)
                    : (toolDef.probe?.toolNames ?? []).map((name) =>
                        originalMcpToolName(id, name),
                      );
              const stationDefault =
                stationDefaultTools !== undefined && id === 'station-control';
              const selected = stationDefault
                ? stationDefaultTools
                : spec.tools?.available === undefined
                  ? undefined
                  : selectedMcpTools(
                      id,
                      names,
                      spec.tools.available,
                      authoredToolServers,
                    );
              const disabled = names.filter((name) =>
                mcpToolDisabled(id, name, toolDef.disabledTools),
              );
              for (const name of toolDef.disabledTools ?? []) {
                if (!names.some((raw) => mcpToolDisabled(id, raw, [name])))
                  disabled.push(originalMcpToolName(id, name));
              }
              if (
                options.pluginGatewaySource &&
                !input.tenantExecutionContext &&
                !input.confinementPlan?.network &&
                !input.metadata?.delegation &&
                (input.provider === 'codex' ||
                  input.provider === 'claude' ||
                  isAcpFamilyEngine(input.provider)) &&
                toolDef.transport === 'stdio' &&
                id.startsWith('agent-plugin-') &&
                authored?.tools?.mcpServers?.includes(id)
              ) {
                const gateway = await options.pluginGatewaySource(slug, id);
                if (gateway) {
                  const allowedTools = gateway.names.filter(
                    (name) =>
                      (!selected || selected.includes(name)) &&
                      !mcpToolDisabled(id, name, toolDef.disabledTools),
                  );
                  if (allowedTools.length)
                    return {
                      ok: true,
                      value: {
                        id,
                        pluginGateway: true,
                        allowedTools,
                        toolNames: allowedTools,
                      },
                    };
                }
              }
              // #6067: the default set is held to its list by the session's
              // own credential (the token and the MCP route serve only the
              // tools it names), not by the engine, so an ACP engine can take
              // it. Any other selection is still refused there.
              if (
                isAcpFamilyEngine(input.provider) &&
                !stationDefault &&
                (selected !== undefined || disabled.length)
              )
                return { ok: false, reason: 'engine-unsupported' };

              if (toolDef.env && Object.keys(toolDef.env).length > 0) {
                const exemptBuiltinStationControl =
                  builtinStationControlDelivery !== undefined &&
                  builtinStationApiServerId(id, toolDef) !== undefined;
                if (!exemptBuiltinStationControl) {
                  return { ok: false, reason: 'secret-boundary-env' };
                }
              }
              if (
                !captured &&
                input.provider === 'claude' &&
                authoredToolServers.length ===
                  BUILTIN_STATION_AGENT_MCP_SERVER_IDS.length
              ) {
                markCanonicalStationDocsDelivery(definition, toolDef, authored);
              }
              return {
                ok: true,
                value: {
                  id: toolDef.id,
                  ...(coordinatorAdded.has(id)
                    ? { coordinatorDerived: true as const }
                    : {}),
                  ...(coordinatorAdded.has(id)
                    ? { coordinatorGeneration }
                    : {}),
                  ...(stationDefault ? { stationDefault: true as const } : {}),
                  ...(reviewed && toolDef.id === id
                    ? { wildcardReviewed: true as const }
                    : {}),
                  displayName: toolDef.displayName,
                  transport: toolDef.transport,
                  command: toolDef.command,
                  args: toolDef.args,
                  endpoint: toolDef.endpoint,
                  ...(disabled.length ? { disabledTools: disabled } : {}),
                  ...(spec.tools?.available !== undefined ||
                  spec.tools?.mcpMode !== undefined ||
                  stationDefault ||
                  disabled.length
                    ? { toolNames: names }
                    : {}),
                  ...(selected !== undefined ? { allowedTools: selected } : {}),
                },
              };
            },
          );
        // Unsupported-on-this-engine (channels.toolServers === false):
        // every authored id is already undelivered above, and the field
        // stays unattached on the definition — the connection-default
        // fallback is moot since this engine has no toolServers channel at
        // all, but attaching an empty array here would misreport an
        // authored-empty override that never happened.
        if (
          channels.toolServers &&
          (!defaultSetOnlyChannel || resolved.length > 0)
        ) {
          definition.toolServers = resolved;
          if (spec.tools?.mcpMode !== undefined)
            definition.toolServerMode = spec.tools.mcpMode;
        }
        recordUndelivered(input.provider, undelivered);
        report.toolServers = {
          source: 'agent',
          requested: authoredToolServers,
          undelivered,
        };
      }

      const authoredSkills = spec.skills;
      if (authoredSkills !== undefined) {
        const { resolved, undelivered } =
          await resolveCapability<ResolvedAgentSkill>(
            'skills',
            authoredSkills,
            channels.skills,
            async (id) => {
              const dir = await resolveSkillDir(id, spec.skillBindings);
              if (!dir) return { ok: false, reason: 'not-found' };
              return { ok: true, value: { id, dir } };
            },
          );
        if (channels.skills) {
          definition.skills = resolved;
        }
        recordUndelivered(input.provider, undelivered);
        report.skills = {
          source: 'agent',
          requested: authoredSkills,
          undelivered,
        };
      }

      // Auto-approve fix (station tool-approval parity): unlike
      // toolServers/skills/systemPrompt above, this is never gated by
      // `sessionDeliveryChannels` — it isn't delivered to the engine at
      // all, it's consumed entirely Station-side by the adapter's own
      // tool-permission gate (mirrors Station-engine's
      // `isAutoApproved`/`agent-hooks.ts` behavior). Attach it whenever
      // authored, including an authored empty array.
      if (spec.tools?.autoApprove !== undefined) {
        definition.autoApprove = spec.tools.autoApprove;
      }
      if (spec.tools?.askBeforeUse !== undefined)
        definition.askBeforeUse = spec.tools.askBeforeUse;
      // #90 D14: only an explicit `false` withholds the built-in browser
      // tools; anything else leaves the engine's default in place.
      if (spec.tools?.browser === false) definition.browserTools = false;

      // archive#895 wave B: the prompt is on the spec, not a resolved id — no
      // resolveOne I/O, unlike toolServers/skills above. There is no
      // connection-level prompt default anywhere in the codebase, so
      // `source` is always 'agent' (never 'connection-default').
      const authoredPrompt =
        typeof spec.prompt === 'string' && spec.prompt.trim().length > 0
          ? spec.prompt
          : undefined;
      if (authoredPrompt !== undefined) {
        if (channels.systemPrompt) {
          definition.systemPrompt = authoredPrompt;
          report.systemPrompt = {
            source: 'agent',
            requested: [SYSTEM_PROMPT_CAPABILITY_ID],
            undelivered: [],
          };
        } else if (input.resumeCursor !== undefined) {
          // `resumeCursor` marks
          // every path that resumes the engine's OWN thread — not just a
          // cross-session continuation, but SAME-THREAD recovery too
          // (credential-profile restart via `restartCredentialProfileProviderSession`
          // → `resolveSessionAgentForStart`; dormant-thread recovery via
          // `startRecoveredOrchestrationSession` → `resolveSessionAgent`,
          // reached at boot AND from an ordinary `sendTurn` dispatch). Both
          // publish a SECOND `session.started`/`session.configured` on the
          // SAME threadId. Emitting NO systemPrompt entry at all here —
          // never a first-turn stamp (would duplicate into the resumed
          // thread's next turn), never an engine-unsupported drop either —
          // is deliberate: `capabilityDeliveryReport`'s
          // `{...report, ...candidate}` fold only OVERWRITES a capability
          // key when the newer event's candidate actually sets it, so
          // omitting the key here lets same-thread recovery's fold
          // PRESERVE whatever the thread's earlier event already said
          // (still 'delivered' once a turn composed it). A genuinely fresh
          // continuation child has no earlier entry to preserve, so its own
          // fold renders honest silence — never a false claim either way.
          // No `recordUndelivered` call: nothing was refused, so nothing
          // should count as one.
        } else if (
          ENGINE_CAPABILITY_MATRICES[input.provider]?.instructionsInFirstTurn
            ?.state === 'session'
        ) {
          // archive#895: no native systemPrompt channel, but
          // this engine's matrix names the `instructionsInFirstTurn`
          // fallback — deliver the authored prompt by prepending it into the
          // session's first turn instead (orchestration-service.ts's
          // ambientContext choke point reads this exact receipt off the
          // durable session.started metadata). NOT attached to `definition`:
          // there is no native field for it to ride, only the report's
          // pending marker.
          report.systemPrompt = {
            source: 'agent',
            requested: [SYSTEM_PROMPT_CAPABILITY_ID],
            undelivered: [],
            channel: 'first-turn',
            firstTurnInstructions: authoredPrompt,
          };
        } else {
          const undelivered: CapabilityUndelivered[] = [
            {
              capability: 'systemPrompt',
              id: SYSTEM_PROMPT_CAPABILITY_ID,
              reason: 'engine-unsupported',
            },
          ];
          recordUndelivered(input.provider, undelivered);
          report.systemPrompt = {
            source: 'agent',
            requested: [SYSTEM_PROMPT_CAPABILITY_ID],
            undelivered,
          };
        }
      }

      await resolveStationInstructions({
        options,
        input,
        definition,
        report,
        authoredPrompt,
        spec,
      });

      // Agent settings augment slice B: the model-field footgun.
      // `AgentSpec.model` is the Station-engine field — read only for an
      // unbound (Station-engine) agent. An engine-bound agent's model
      // selection reads `execution.modelId` instead
      // (`execution-target-resolver.ts`), so authoring the top-level field
      // here is a silent no-op: the session still starts, on whatever model
      // the engine defaults to. Read-only derivation at the narrowest
      // honest seam — never a registry write, never a refusal — naming the
      // field that actually applies for THIS agent's engine binding.
      if (
        spec.execution?.agentConnectionId !== undefined &&
        typeof spec.model === 'string' &&
        spec.model.trim().length > 0 &&
        (spec.execution.modelId === undefined ||
          spec.execution.modelId === null ||
          spec.execution.modelId.trim().length === 0)
      ) {
        report.modelFieldWarning = `Agent '${spec.name}' authored the top-level 'model' field ('${spec.model}'), but this agent is engine-bound and engine-bound sessions read 'execution.modelId' instead — 'model' has no effect here. Set 'execution.modelId' to choose a model.`;
        logger?.warn?.(report.modelFieldWarning);
      }

      if (input.metadata?.executionAgentId) {
        const undelivered = [
          report.systemPrompt,
          report.skills,
          report.toolServers,
        ].flatMap((capability) => capability?.undelivered ?? []);
        if (undelivered.length) {
          throw new Error(
            `Execution override cannot deliver the selected Agent capabilities: ${undelivered.map((entry) => `${entry.capability}:${entry.id} (${entry.reason})`).join(', ')}`,
          );
        }
      }
      const stationTools = chatStationToolsReceipt({
        options,
        input,
        slug,
        spec: stationToolsSpec,
        deliverable: stationToolsDeliverable(input.provider),
        control: definition.toolServers?.find(
          (server) => server.id === 'station-control',
        ),
      });
      if (stationTools) report.stationTools = stationTools;
      return {
        ...input,
        agent: definition,
        metadata: {
          ...input.metadata,
          [SESSION_CAPABILITY_DELIVERY_METADATA_KEY]: report,
        },
      };
    } catch (error) {
      if (
        input.metadata?.executionAgentId ||
        error instanceof ToolApprovalDeliveryError ||
        error instanceof ToolLibraryRefusal
      )
        throw error;
      logger?.warn?.(
        `Session agent resolution failed for agent '${slug}'; continuing without a resolved agent definition.`,
        error,
      );
      return input;
    }
  };
}
