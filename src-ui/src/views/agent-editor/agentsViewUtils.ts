import {
  type AgentDelegationPolicy,
  type AgentSpec,
  type AgentTools,
  BUILTIN_STATION_AGENT_MCP_SERVER_IDS,
} from '@kontourai/station-contracts/agent';
import {
  agentId,
  engineConnectionId,
  isStationAgentIdentity,
} from '@kontourai/station-contracts/agent-identity';
import { classifyManagedModelBinding } from '@kontourai/station-contracts/managed-model-binding';
import { isApprovalMode } from '@kontourai/station-contracts/provider';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { mcpToolApprovalKey } from '@kontourai/station-shared/mcp-tool-selection';
import type { Tool } from '../../types';
import { userFacingErrorMessage } from '../../utils/errorText';
import { connectionStatusLabel } from '../../utils/execution';
import type { AgentFormData } from './types';

type AgentLike = {
  slug?: string;
  id?: string;
  name?: string;
  description?: string;
  prompt?: string;
  engineId?: string;
  model?:
    | string
    | {
        modelId?: string;
      };
  region?: string;
  guardrails?: AgentFormData['guardrails'] | Record<string, unknown> | null;
  maxSteps?: number | string | null;
  /**
   * Sourced from the contract rather than redeclared. A local copy of this
   * shape omitted `aliases`, so `formFromAgent` could not see a field the
   * contract, the API, and `src-ui/src/types.ts` all define — which is how the
   * editor silently discarded an agent's aliases (archive#2693).
   */
  toolsConfig?: Partial<AgentTools>;
  delegation?: AgentDelegationPolicy;
  execution?: {
    sharedTurns?: AgentFormData['execution']['sharedTurns'];
    agentConnectionId?: string;
    /** `null` is how the catalog projection spells "explicitly none". */
    modelConnectionId?: string | null;
    runtimeOptions?: Record<string, unknown>;
    modelOptions?: Record<string, unknown>;
    modelId?: string | null;
    /**
     * archive#3530. This local shape is a narrowing of the real
     * `AgentExecutionConfig`, and the docblock above already records what that
     * costs: a field the editor's types do not carry is a field the editor
     * silently discards (archive#2693, aliases). A pinned account dropped by
     * an unrelated save is the same failure with credentials attached.
     */
    credentialProfileRef?: string | null;
    /** #2436: the Agent's default approval posture. */
    approvalMode?: unknown;
  };
  icon?: string;
  skills?: string[];
  project?: string;
};

/**
 * Every persisted Agent field is deliberately classified before copying: a
 * new contract field fails to compile until its copy policy is chosen. It is
 * a compile-time check only; `cloneableAgentFields` below is the copy.
 */
({
  name: 'clone',
  prompt: 'clone',
  description: 'clone',
  icon: 'clone',
  model: 'clone',
  execution: 'clone',
  region: 'clone',
  maxSteps: 'clone',
  guardrails: 'clone',
  tools: 'clone',
  skills: 'clone',
  project: 'exclude',
  // #3276: who may use the Agent is an exposure decision, never copied; a
  // member audience also requires the `project` a clone does not keep.
  audience: 'exclude',
  delegation: 'exclude',
  commands: 'exclude',
  ui: 'exclude',
  provenance: 'exclude',
}) satisfies Record<keyof AgentSpec, 'clone' | 'exclude'>;

export function createEmptyAgentForm(
  defaultRuntimeConnectionId = '',
): AgentFormData {
  return {
    slug: '',
    name: '',
    description: '',
    prompt: '',
    modelId: '',
    region: '',
    guardrails: null,
    maxSteps: '',
    tools: {
      mcpServers: [],
      mcpMode: 'add',
      available: [],
      autoApprove: [],
      unattendedAutoApprove: [],
      browser: true,
    },
    toolsOriginal: undefined,
    execution: {
      agentConnectionId: defaultRuntimeConnectionId,
      modelConnectionId: '',
      runtimeOptions: {},
      modelOptions: {},
    },
    icon: '',
    skills: [],
    project: '',
  };
}

function authoredModelForForm(agent: AgentLike): string {
  const execution = agent.execution;
  if (typeof execution?.modelId === 'string') return execution.modelId;
  if (
    execution?.agentConnectionId &&
    execution.agentConnectionId !== 'station' &&
    agent.engineId !== 'station'
  )
    return '';
  return typeof agent.model === 'string'
    ? agent.model
    : (agent.model?.modelId ?? '');
}

/**
 * archive#3662: an absent `agentConnectionId` is carried into
 * the form AS ABSENT (`''`), which is how the form spells "runs on Station's
 * own engine". It used to be replaced with the default managed-runtime
 * connection id, so merely opening the healed Station Agent and saving an
 * unrelated field re-created the binding the heal had just removed — and
 * server dispatch switched from the Station branch back to the connection
 * branch. The engine picker maps `''` <-> "Station"; nothing else may invent
 * an id for it.
 */
export function formFromAgent(agent: AgentLike): AgentFormData {
  return {
    slug: agent.slug || agent.id || '',
    name: agent.name || '',
    description: agent.description || '',
    prompt: agent.prompt || '',
    modelId: authoredModelForForm(agent),
    region: agent.region || '',
    guardrails:
      typeof agent.guardrails === 'object' && agent.guardrails
        ? agent.guardrails
        : null,
    maxSteps: agent.maxSteps?.toString() || '',
    tools: {
      mcpServers: agent.toolsConfig?.mcpServers || [],
      mcpMode: agent.toolsConfig?.mcpMode,
      mcpLoading: agent.toolsConfig?.mcpLoading,
      stationInstructions: agent.toolsConfig?.stationInstructions,
      // #6067: absent is Station's default (attached); `false` is removed.
      ...(typeof agent.toolsConfig?.stationDefaults === 'boolean'
        ? { stationDefaults: agent.toolsConfig.stationDefaults }
        : {}),
      available: agent.toolsConfig?.available || [],
      autoApprove: agent.toolsConfig?.autoApprove || [],
      askBeforeUse: [...(agent.toolsConfig?.askBeforeUse || [])],
      unattendedAutoApprove: agent.toolsConfig?.unattendedAutoApprove || [],
      browser: agent.toolsConfig?.browser !== false,
    },
    toolsOriginal: agent.toolsConfig,
    ...(agent.delegation ? { delegation: agent.delegation } : {}),
    execution: {
      ...(agent.execution?.sharedTurns && {
        sharedTurns: structuredClone(agent.execution.sharedTurns),
        // A legacy display fallback is not an authored execution model.
        savedModelBinding: {
          modelId: agent.execution.modelId,
          modelConnectionId: agent.execution.modelConnectionId,
        },
      }),
      agentConnectionId: agent.execution?.agentConnectionId || '',
      modelConnectionId: agent.execution?.modelConnectionId || '',
      runtimeOptions: agent.execution?.runtimeOptions || {},
      modelOptions: agent.execution?.modelOptions || {},
      ...(typeof agent.execution?.credentialProfileRef === 'string' &&
      agent.execution.credentialProfileRef
        ? { credentialProfileRef: agent.execution.credentialProfileRef }
        : {}),
      ...(isApprovalMode(agent.execution?.approvalMode) &&
      agent.execution.approvalMode !== 'connection-default'
        ? { approvalMode: agent.execution.approvalMode }
        : {}),
    },
    icon: agent.icon || '',
    skills: agent.skills || [],
    project: agent.project || '',
  };
}

/**
 * The one safe copy projection. It intentionally omits identity, ownership,
 * provenance, delegation, shared model consent, commands, UI metadata, credentials, tool
 * environment values, and the unattended tool opt-in; a copied Agent starts
 * with its own defaults for those.
 */
export function cloneableAgentFields(agent: AgentLike): Partial<AgentFormData> {
  const reserved: readonly string[] = isStationAgentIdentity(agent.slug)
    ? BUILTIN_STATION_AGENT_MCP_SERVER_IDS
    : ['station-control'];
  const mcpServers = (agent.toolsConfig?.mcpServers ?? []).filter(
    (server) => !reserved.includes(server),
  );
  return {
    name: agent.name || '',
    description: agent.description || '',
    prompt: agent.prompt || '',
    modelId: authoredModelForForm(agent),
    region: agent.region || '',
    guardrails:
      typeof agent.guardrails === 'object' && agent.guardrails
        ? agent.guardrails
        : null,
    maxSteps: agent.maxSteps?.toString() || '',
    tools: {
      mcpServers,
      mcpMode: agent.toolsConfig?.mcpMode,
      mcpLoading: agent.toolsConfig?.mcpLoading,
      stationInstructions: agent.toolsConfig?.stationInstructions,
      // A copy keeps a removal: the person took Station tools off this setup.
      ...(typeof agent.toolsConfig?.stationDefaults === 'boolean'
        ? { stationDefaults: agent.toolsConfig.stationDefaults }
        : {}),
      available: [...(agent.toolsConfig?.available || [])],
      autoApprove: [],
      askBeforeUse: [
        ...new Set([
          ...(agent.toolsConfig?.askBeforeUse ?? []),
          ...mcpServers.map((server) => mcpToolApprovalKey(server)),
        ]),
      ],
      unattendedAutoApprove: [],
      browser: agent.toolsConfig?.browser !== false,
    },
    execution: {
      agentConnectionId: agent.execution?.agentConnectionId || '',
      modelConnectionId: agent.execution?.modelConnectionId || '',
      runtimeOptions: { ...(agent.execution?.runtimeOptions || {}) },
      modelOptions: { ...(agent.execution?.modelOptions || {}) },
      approvalMode: 'ask',
    },
    icon: agent.icon || '',
    skills: [...(agent.skills || [])],
  };
}

export function createNewAgentForm(
  initialForm?: Partial<AgentFormData>,
  defaultRuntimeConnectionId = '',
) {
  return initialForm
    ? { ...createEmptyAgentForm(defaultRuntimeConnectionId), ...initialForm }
    : createEmptyAgentForm(defaultRuntimeConnectionId);
}

export function isAgentFormDirty(
  form: AgentFormData,
  saved: AgentFormData,
): boolean {
  return JSON.stringify(form) !== JSON.stringify(saved);
}

export function validateAgentForm(
  form: AgentFormData,
  isCreating: boolean,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!form.name.trim()) errors.name = 'Give the agent a name.';
  if (form.maxSteps) {
    const steps = Number(form.maxSteps);
    if (!Number.isInteger(steps) || steps < 1 || steps > 100)
      errors.maxSteps = 'Enter a whole number from 1 to 100.';
  }
  if (isCreating && form.name.trim()) {
    if (!form.slug.trim())
      errors.slug = 'Give the agent a name with a letter or number.';
    else if (!/^[a-z0-9-]+$/.test(form.slug))
      errors.slug = 'Lowercase letters, numbers, hyphens only';
  }
  return errors;
}

/**
 * Build the `tools` object to send, preserving the distinction between a key
 * that was ABSENT on the spec and one authored as empty.
 *
 * Writing `[]` where a key was absent is not a no-op downstream: the runtime
 * reads `spec.tools.available || ['*']` and `[]` is truthy, so an absent
 * allow-list ("every tool") becomes an empty one ("no tools") and the agent
 * silently loads nothing; an authored-empty `mcpServers` additionally means
 * "disable every tool server" and ships `strictMcpConfig: true` to external
 * engines, suppressing their own MCP discovery. Fields this form does not
 * model (`tools.env`) are carried through from the original rather than
 * dropped, since replacing the whole object is what destroys them.
 *
 * Returns undefined when there is nothing to say, so an omitted key keeps its
 * "no change" meaning at the server.
 */
export function buildToolsPayload(
  form: AgentFormData,
): (Partial<AgentTools> & Record<string, unknown>) | undefined {
  const original = form.toolsOriginal;
  const authored = (key: keyof AgentTools) =>
    original !== undefined && original[key] !== undefined;

  const next: Partial<AgentTools> & Record<string, unknown> = {
    // Unmodelled fields (e.g. `env`) survive the round trip.
    ...(original ?? {}),
  };

  const put = <K extends keyof AgentTools>(
    key: K,
    value: NonNullable<AgentTools[K]>,
  ) => {
    const empty = Array.isArray(value)
      ? value.length === 0
      : Object.keys(value ?? {}).length === 0;
    if (empty && !authored(key)) {
      delete next[key];
      return;
    }
    (next as Partial<AgentTools>)[key] = value;
  };

  put('mcpServers', form.tools.mcpServers);
  if (form.tools.mcpMode !== undefined) next.mcpMode = form.tools.mcpMode;
  if (form.tools.mcpLoading !== undefined)
    next.mcpLoading = form.tools.mcpLoading;
  else delete next.mcpLoading;
  if (form.tools.stationInstructions !== undefined)
    next.stationInstructions = form.tools.stationInstructions;
  // #6067: only a choice the person made is written; absent stays absent,
  // so Station's default keeps applying.
  if (form.tools.stationDefaults !== undefined)
    next.stationDefaults = form.tools.stationDefaults;
  if (form.toolsAvailableEdited) next.available = [...form.tools.available];
  else put('available', form.tools.available);
  put('autoApprove', form.tools.autoApprove);
  put('askBeforeUse', form.tools.askBeforeUse ?? []);
  put('unattendedAutoApprove', form.tools.unattendedAutoApprove);
  // #90 D14: the browser tools are on unless switched off, so only an
  // explicit `false` (or a value the agent already had) is written.
  if (form.tools.browser === false) next.browser = false;
  else if (authored('browser')) next.browser = true;
  else delete next.browser;

  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * `project` is the ownership field (archive#1004, unification). A
 * non-empty select value is sent as-is. An empty ("Global") selection means
 * two different things depending on the request: on CREATE it's simply
 * omitted (undefined drops out of the JSON body — no project field at all,
 * the schema-valid "global" shape); on UPDATE it's the explicit
 * ownership-clearing signal the server's `project: null` path expects
 * (agent-service.ts §4) — an omitted key there would mean "no change",
 * leaving a previously-owned agent stuck owned.
 */
/**
 * The `execution` block a save should send, or `null` to delete it.
 *
 * `undefined` would mean "leave whatever is persisted alone" (the server's
 * update filters undefined values), which is wrong for a deliberate switch to
 * Station: the binding would survive a save that visibly said otherwise.
 */
function buildExecutionPayload(form: AgentFormData, creating = false) {
  const runtimeOptions =
    Object.keys(form.execution.runtimeOptions).length > 0
      ? form.execution.runtimeOptions
      : undefined;
  const modelOptions =
    Object.keys(form.execution.modelOptions ?? {}).length > 0
      ? form.execution.modelOptions
      : undefined;
  const execution = {
    ...(!creating &&
      form.execution.sharedTurns && {
        sharedTurns: form.execution.sharedTurns,
      }),
    // The detail read projects the built-in Agent's live Station setting so
    // the Engine row can state what will run. That projection is display
    // state, not an Agent field: never submit it back through the write seam.
    ...(!isStationAgentIdentity(form.slug) && form.execution.agentConnectionId
      ? {
          agentConnectionId: engineConnectionId(
            form.execution.agentConnectionId,
          ),
        }
      : {}),
    ...(!creating &&
    form.execution.sharedTurns &&
    form.execution.savedModelBinding
      ? form.execution.savedModelBinding
      : {
          modelConnectionId: form.execution.modelConnectionId || undefined,
          modelId: form.modelId || undefined,
        }),
    runtimeOptions,
    modelOptions,
    // archive#3530: nothing in this editor sets this, but this object is an
    // explicit whitelist — omitting it DELETES a pinned account on any
    // unrelated save.
    credentialProfileRef: form.execution.credentialProfileRef || undefined,
    // #2436: whitelisted like the pin above, or an unrelated save deletes it.
    approvalMode: form.execution.approvalMode || undefined,
  };
  return Object.values(execution).some((value) => value !== undefined)
    ? execution
    : null;
}

const STATION_ENGINE_SETTING_SAVE_MESSAGE =
  'Change the built-in Agent engine in Settings, then save your changes again.';

/** Translate structured save refusals into reader-facing editor actions. */
export function agentSaveErrorMessage(error: unknown): string {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === 'STATION_ENGINE_IS_APP_SETTING'
  ) {
    return STATION_ENGINE_SETTING_SAVE_MESSAGE;
  }
  if (
    error instanceof StationHttpError &&
    error.persisted === false &&
    error.code === 'AGENT_TOOL_SETTINGS_REFUSED'
  )
    return error.message;
  return error instanceof Error
    ? userFacingErrorMessage(error)
    : 'Could not save this Agent.';
}

export function buildAgentPayload(
  form: AgentFormData,
  options: { isCreating?: boolean; previousMaxSteps?: string } = {},
) {
  return {
    slug: agentId(form.slug),
    name: form.name,
    description: form.description || undefined,
    prompt: form.prompt,
    model: form.modelId || undefined,
    region: form.region || undefined,
    guardrails: form.guardrails || undefined,
    maxSteps: form.maxSteps
      ? Number(form.maxSteps)
      : options.previousMaxSteps
        ? null
        : undefined,
    // Send `tools` when ANY of its fields carries state. Gating on
    // mcpServers alone silently discarded available/autoApprove/aliases for
    // an agent with no MCP servers — a save the editor reported as success
    // (archive#2693).
    tools: buildToolsPayload(form),
    ...(form.delegation ? { delegation: form.delegation } : {}),
    // archive#3662: gated on the whole block carrying state, not
    // on the binding alone. A Station-engine Agent has NO `agentConnectionId`
    // and may still have a model pin or runtime options, and the old gate
    // silently dropped them. `null` is the explicit clear — the same signal
    // `project` uses below — so switching an Agent from an external engine TO
    // Station actually removes the binding instead of leaving the server's
    // merge to keep it.
    execution: buildExecutionPayload(form, options.isCreating),
    icon: form.icon || undefined,
    skills: form.skills.length > 0 ? form.skills : undefined,
    ...(form.project
      ? { project: form.project }
      : options.isCreating
        ? {}
        : { project: null }),
  };
}

/** Only the fields edited during this visit belong in the update. */
export function buildAgentUpdatePayload(
  form: AgentFormData,
  saved: AgentFormData,
) {
  const previous = buildAgentPayload(saved);
  const next = buildAgentPayload(form, { previousMaxSteps: saved.maxSteps });
  const { slug: _slug, ...fields } = next;
  const patch = Object.fromEntries(
    Object.entries(fields)
      .filter(
        ([key, value]) =>
          JSON.stringify(previous[key as keyof typeof previous]) !==
          JSON.stringify(value),
      )
      .map(([key, value]) => [
        key,
        value ??
          (key === 'skills'
            ? []
            : key === 'tools'
              ? {}
              : value === null
                ? null
                : ''),
      ]),
  );
  if (
    Object.keys(form.toolSourceReview ?? {}).length > 0 ||
    Object.keys(form.toolSourceConsent ?? {}).length > 0
  )
    patch.tools = next.tools ?? {};
  const editingExecution = Object.hasOwn(patch, 'execution');
  const review = {
    ...(Object.hasOwn(patch, 'tools') && {
      expectedTools: saved.toolsOriginal ?? null,
      sourceReview: form.toolSourceReview,
      sourceConsent: form.toolSourceConsent,
    }),
    ...(editingExecution &&
      saved.execution.sharedTurns && {
        expectedSharedTurns: saved.execution.sharedTurns,
      }),
  };
  // An empty intent means this editor saw no policy. A raw API edit has no intent.
  return editingExecution || Object.hasOwn(patch, 'tools')
    ? { ...patch, editorSave: review }
    : patch;
}

export function groupAgentToolsByServer(agentTools: Tool[]) {
  const grouped: Record<string, Tool[]> = {};
  for (const tool of agentTools) {
    if (!tool.server) {
      continue;
    }
    if (!grouped[tool.server]) {
      grouped[tool.server] = [];
    }
    grouped[tool.server].push(tool);
  }
  return grouped;
}

/**
 * Can Station's engine run a chat on this connection RIGHT NOW? The server's
 * own facts, read as the server computed them.
 *
 * archive#3747: the LLM-capability half used to be re-derived here. It is the
 * model inventory's own membership rule and the connections this is asked
 * about come from that inventory, so asking it again was a second derivation
 * of a question already answered upstream.
 */
function isModelConnectionRunnable(
  connection: ConnectionConfig | undefined,
): connection is ConnectionConfig {
  return Boolean(connection?.enabled && connection.status === 'ready');
}

/**
 * Which model connection a Station-engine agent will actually run on — or why
 * it cannot run — from the LIVE connection list.
 *
 * archive#3743/archive#3740: the Create gate used to test a connection id captured
 * into form state when "Run it on Station" was pressed. Pressed before the
 * connections query resolved, that captured the empty string and nothing ever
 * backfilled it, so the §3.3 picker listed a connection as Ready while Create
 * stayed disabled with nothing on screen saying why — a state-dependent
 * disagreement between two answers to one question. The picker also OFFERS
 * "Use the app default", which the gate read as "no engine", so even with warm
 * data the two disagreed by construction.
 *
 * WHICH connection is bound is not decided here at all: that is
 * `classifyManagedModelBinding`, the rule the runtime itself imports. The
 * first fix re-expressed that rule locally and the copy drifted immediately —
 * it chose "the sole READY candidate" where the runtime counts every ENABLED
 * one and calls two of them ambiguous, so one ready connection beside one
 * enabled-but-degraded connection made Create pressable for an agent the
 * runtime would refuse to run.
 *
 * What is decided here is the SECOND question, and only about the connection
 * the shared rule named: can it run right now? That is this surface's to ask —
 * the gate exists so pressing Create is never how someone learns the engine
 * cannot answer — and it is applied AFTER the binding, never folded into it.
 */
type StationModelBinding =
  | { kind: 'resolved'; connection: ConnectionConfig; explicit: boolean }
  | { kind: 'unresolved'; reason: string };

/** Why a named connection cannot serve, in the server's own words if it said. */
function connectionUnavailableReason(connection: ConnectionConfig): string {
  return (
    connection.readinessEvidence?.summary ??
    `${connection.name} is ${connectionStatusLabel(connection.status)}.`
  );
}

export function resolveStationModelBinding(input: {
  modelConnectionId: string;
  modelConnections: ConnectionConfig[];
  appConfig?: { defaultLLMProvider?: string | null } | null;
}): StationModelBinding {
  const binding = classifyManagedModelBinding({
    declaredConnectionId: input.modelConnectionId,
    appDefaultConnectionId: input.appConfig?.defaultLLMProvider,
    connections: input.modelConnections,
  });

  switch (binding.kind) {
    case 'none':
      return {
        kind: 'unresolved',
        reason: 'Station needs a ready provider before it can run this agent.',
      };
    case 'ambiguous':
      return {
        kind: 'unresolved',
        reason: "Choose which provider Station's engine should use.",
      };
    case 'invalid':
      return {
        kind: 'unresolved',
        reason:
          binding.source === 'explicit'
            ? 'The provider this agent names is no longer configured.'
            : 'The provider set as the app default is no longer configured.',
      };
    default: {
      const connection = input.modelConnections.find(
        (candidate) => candidate.id === binding.connectionId,
      );
      // The second question, about the connection the shared rule named.
      if (isModelConnectionRunnable(connection)) {
        return {
          kind: 'resolved',
          connection,
          explicit: binding.source === 'explicit',
        };
      }
      return {
        kind: 'unresolved',
        reason: connection
          ? connectionUnavailableReason(connection)
          : 'The provider this agent names is no longer configured.',
      };
    }
  }
}

/**
 * DESIGN.md §4: may Create be pressed?
 *
 * "The engine choice is made AND that engine is Ready." Both halves read the
 * SERVER's answer: a Station-engine agent needs a selectable managed runtime
 * connection (its `status`), a CLI agent needs the connection it named to be
 * selectable. Neither is a client guess, and neither is a post-submit
 * validation message — the repair for an unready engine is shown inline
 * beside it, so pressing Create can never be the way a person discovers the
 * engine cannot run.
 */
export function createEngineIsReady(input: {
  engineKind: 'model' | 'cli';
  /** A managed Station-engine connection is selectable right now. */
  stationEngineSelectable: boolean;
  /** The CLI connection this form named is selectable right now. */
  namedCliEngineSelectable: boolean;
}): boolean {
  return input.engineKind === 'model'
    ? input.stationEngineSelectable
    : input.namedCliEngineSelectable;
}
