/**
 * #6067: the read behind `GET /agents/:slug/station-tools`. It finds the
 * Agent and the engine its chats run on, applies the editor's unsaved
 * choices when the request carries them, and asks
 * `describeAgentStationTools` for the answer. Nothing here decides anything
 * about the tools: that is the service's, which reads the resolver.
 */
import type {
  AgentSpec,
  AgentStationToolsView,
  AgentTools,
} from '@kontourai/station-contracts/agent';
import {
  type ControlPlaneObservation,
  resolveEngineCapabilityMatrix,
} from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { EngineId } from '@kontourai/station-contracts/provider';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { z } from 'zod';
import {
  acceptSubmittedStationTools,
  describeAgentStationTools,
  type StationToolsViewDeps,
} from '../../services/agents/station-tools-server.js';
import { createSessionAgentResolver } from '../../services/orchestration/session-agent-resolution.js';
import { ToolLibraryRefusal } from '../../services/plugins/tool-library-service.js';

/** What this read takes from a live engine connection. */
interface LiveConnection {
  id: string;
  name?: string;
  type?: string;
  engineId?: EngineId | string;
  controlPlaneObservation?: ControlPlaneObservation;
}

export interface AgentStationToolsRouteDeps extends StationToolsViewDeps {
  /** The Agent as its catalog projects it; rejects for an unknown slug. */
  loadAgent: (slug: string) => Promise<AgentSpec>;
  /** Each engine connection's static identity: no live inspection. */
  engineIdentities: () => Promise<
    Array<{ id: string; engineId: EngineId; type: string }>
  >;
  /**
   * The live connections, for an engine's own name and what its last
   * handshake said. Optional evidence: a slow or failed read is skipped.
   */
  runtimeConnections?: () => Promise<LiveConnection[]>;
}

/**
 * The route's dependencies for a running Station. The resolver it builds is
 * the session resolver itself, given only what a Station tools answer needs:
 * the same switch a start reads and the Station Control definition. It loads
 * no Agent (the read hands it the one being described) and has no Project,
 * skill or plugin wiring, so asking it changes nothing.
 */
export function agentStationToolsRouteDeps(
  input: Omit<AgentStationToolsRouteDeps, 'resolveSessionAgent'> & {
    resolveToolServer: (id: string) => Promise<ToolDef | null>;
  },
): AgentStationToolsRouteDeps {
  const { resolveToolServer, ...deps } = input;
  return {
    ...deps,
    resolveSessionAgent: createSessionAgentResolver({
      stationDefaultToolsEnabled: deps.enabled,
      loadAgentSpec: async () => null,
      resolveToolServer,
      resolveSkillDir: async () => null,
    }),
  };
}

/** How long the optional live connection read may hold the answer. */
const CONNECTION_READ_TIMEOUT_MS = 1_000;

/**
 * The editor's unsaved choices. A field that is present replaces the stored
 * one (`null` clears it); a field that is absent leaves it. `prompt` says
 * only whether the Agent has instructions of its own, which decides where
 * Claude Code is told about the tools.
 */
const draftSchema = z
  .object({
    connection: z.string().max(256).nullable().optional(),
    stationDefaults: z.boolean().nullable().optional(),
    available: z.array(z.string().max(512)).max(512).nullable().optional(),
    mcpServers: z.array(z.string().max(256)).max(256).optional(),
    mcpLoading: z.enum(['on-demand', 'always']).nullable().optional(),
    stationInstructions: z.boolean().nullable().optional(),
    browser: z.boolean().nullable().optional(),
    prompt: z.boolean().optional(),
  })
  .strict();

type Draft = z.infer<typeof draftSchema>;

function parseDraft(raw: string | null): Draft | undefined {
  if (raw === null) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new ToolLibraryRefusal('conflict', 'The draft could not be read.');
  }
  const parsed = draftSchema.safeParse(value);
  if (!parsed.success)
    throw new ToolLibraryRefusal('conflict', 'The draft could not be read.');
  return parsed.data;
}

/** One drafted field: present replaces the stored one, `null` clears it. */
function applyDrafted<
  K extends
    | 'stationDefaults'
    | 'available'
    | 'mcpLoading'
    | 'stationInstructions'
    | 'browser',
>(
  tools: Partial<AgentTools>,
  key: K,
  value: AgentTools[K] | null | undefined,
): void {
  if (value === undefined) return;
  if (value === null) delete tools[key];
  else tools[key] = value;
}

function withDraft(spec: AgentSpec, draft: Draft | undefined): AgentSpec {
  if (!draft) return spec;
  // Stored tools may carry no server list at all (an Agent that authored
  // none); the draft must not author one for it, so this stays partial.
  const tools: Partial<AgentTools> = { ...spec.tools };
  applyDrafted(tools, 'stationDefaults', draft.stationDefaults);
  applyDrafted(tools, 'available', draft.available);
  applyDrafted(tools, 'mcpLoading', draft.mcpLoading);
  applyDrafted(tools, 'stationInstructions', draft.stationInstructions);
  applyDrafted(tools, 'browser', draft.browser);
  if (draft.mcpServers !== undefined) tools.mcpServers = draft.mcpServers;
  // The same limits a save has: no tool outside the set, and the reserved
  // id in the list means attached.
  acceptSubmittedStationTools(tools);
  const execution =
    draft.connection === undefined
      ? spec.execution
      : {
          ...spec.execution,
          agentConnectionId: (draft.connection || undefined) as NonNullable<
            AgentSpec['execution']
          >['agentConnectionId'],
        };
  return {
    ...spec,
    ...(draft.prompt === undefined
      ? {}
      : { prompt: draft.prompt ? spec.prompt?.trim() || 'Draft.' : '' }),
    tools: tools as AgentTools,
    execution,
  };
}

async function liveConnection(
  deps: AgentStationToolsRouteDeps,
  id: string,
): Promise<LiveConnection | undefined> {
  if (!deps.runtimeConnections) return undefined;
  let stop = () => {};
  const late = new Promise<undefined>((resolve) => {
    const timer = setTimeout(
      () => resolve(undefined),
      CONNECTION_READ_TIMEOUT_MS,
    );
    timer.unref?.();
    stop = () => clearTimeout(timer);
  });
  try {
    const connections = await Promise.race([deps.runtimeConnections(), late]);
    return connections?.find((connection) => connection.id === id);
  } catch {
    return undefined;
  } finally {
    stop();
  }
}

/** `undefined` for an Agent this Station does not have. */
export async function readAgentStationTools(
  deps: AgentStationToolsRouteDeps,
  slug: string,
  query: URLSearchParams,
): Promise<AgentStationToolsView | undefined> {
  const draft = parseDraft(query.get('draft'));
  let stored: AgentSpec;
  try {
    stored = await deps.loadAgent(slug);
  } catch {
    return undefined;
  }
  const spec = withDraft(stored, draft);
  const connectionId = spec.execution?.agentConnectionId;
  const identity = connectionId
    ? (await deps.engineIdentities()).find((entry) => entry.id === connectionId)
    : undefined;
  const live = connectionId
    ? await liveConnection(deps, connectionId)
    : undefined;
  const matrix = resolveEngineCapabilityMatrix(connectionId, identity ?? live);
  // A start names Station's own engine `station-agent`; the matrix names it
  // `station`. Every other engine has one name for both.
  const provider = (
    matrix.engineId === 'station' ? 'station-agent' : matrix.engineId
  ) as EngineId;
  return describeAgentStationTools(
    {
      slug,
      spec,
      provider,
      engineName:
        live?.name ??
        engineDisplayLabel(matrix.engineId) ??
        (connectionId ? 'This engine' : 'Station’s own engine'),
      ...(live?.controlPlaneObservation
        ? { observation: live.controlPlaneObservation }
        : {}),
    },
    deps,
  );
}
