import { readFileSync } from 'node:fs';
import { join } from 'node:path';
/**
 * Agent Service - handles agent CRUD and lifecycle operations
 */

import type {
  AgentExecutionConfig,
  AgentSpec,
} from '@kontourai/station-contracts/agent';
import {
  type EngineConnectionId,
  engineConnectionId,
  isStationAgentIdentity,
  LEGACY_STATION_AGENT_NAME,
  STATION_AGENT_DISPLAY_NAME,
} from '@kontourai/station-contracts/agent-identity';
import { ENGINE_CAPABILITY_MATRICES } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';

type Agent = any;

import { isApprovalMode } from '@kontourai/station-contracts/provider';
import {
  agentPluginOwner,
  effectivePluginAgentApprovalMode,
  storedAgentApprovalMode,
  writeAgentApprovalOverride,
  writeAgentToolApprovalOverride,
} from '../../domain/agent-approval-overrides.js';
import {
  type AgentRegistry,
  acquireAgentIdentityMutationLockAtHome,
  assertCustomAgentIdentity,
  DefaultAgentMutationError,
  isRegistryDefaultAgent,
  materializeEngineAgent as materializeEngineAgentFile,
  registerEngineConnection,
  withoutReservedStationBinding,
} from '../../domain/agent-registry.js';
import type { ConfigLoader } from '../../domain/config-loader.js';
import {
  isAgentConfigNotFound,
  resolveAgentConfigSlug,
} from '../../domain/config-loader-agents.js';
import { describeLayoutOwner } from '../../domain/layout-owner-storage.js';
import {
  ENGINE_SELECTION_FIELDS,
  type EngineSelection,
  engineSelectionOf,
  sameEngineSelection,
  withPluginAgentOperatorOverrides,
  writePluginAgentEngineOverride,
} from '../../domain/plugin-agent-operator-overrides.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { validator } from '../../domain/validator.js';
import { isExternalEngineBoundAgent } from '../../runtime/agents/agent-engine-classification.js';
import { agentOps } from '../../telemetry/metrics.js';
import { AgentStewardshipStore } from './agent-stewardship-store.js';

export interface AgentMetadata {
  slug: string;
  name: string;
  description?: string;
  prompt?: string;
  /** Plugin that owns this Agent definition, when contributed by a plugin. */
  plugin?: string;
  updatedAt?: string;
  /** Owning project slug; absent = global scope (agent-engine-unification.md §3.3). */
  project?: string;
  /**
   * archive#1194 (epic archive#1191, slice B): carried through for the built-in
   * default agent (`bootstrapRuntimeDefaultAgent`) when it's bound to an
   * external engine, so `enriched-agents.ts`'s `defaultSpec()` projection
   * classifies it exactly like every other external-engine-bound agent
   * record (archive#954's `execution.agentConnectionId` convention).
   */
  execution?: AgentExecutionConfig;
}

export interface EnrichedAgent {
  id: string;
  slug: string;
  name: string;
  prompt?: string;
  description?: string;
  plugin?: string;
  model?: string;
  region?: string;
  guardrails?: AgentSpec['guardrails'];
  maxSteps?: AgentSpec['maxSteps'];
  icon?: string;
  commands?: AgentSpec['commands'];
  skills?: AgentSpec['skills'];
  skillBindings?: AgentSpec['skillBindings'];
  toolsConfig?: AgentSpec['tools'];
  execution?: AgentExecutionConfig;
  updatedAt?: string;
  /**
   * Additive legibility fields (#chat). Registered/launchable agents omit
   * these (undefined). A persisted agent that failed model resolution and was
   * therefore never registered with VoltAgent is surfaced by `GET /api/agents`
   * with `available: false` and `unavailableReason` set to the concrete
   * resolution error, so it stops being silently invisible.
   */
  available?: boolean;
  unavailableReason?: string;
  /** Owning project slug; absent = global scope (agent-engine-unification.md §3.3). */
  project?: string;
  /** #3276: who besides the operator may use this Agent; absent = operator only. */
  audience?: AgentSpec['audience'];
}

/** The engines Station knows by their own program, without a saved command. */
const NATIVE_ENGINE_IDS: ReadonlySet<string> = new Set([
  'claude',
  'codex',
  'muse',
]);

/** `POST /agents/materialize-engine` was handed an id no registry identity claims. */
export class UnknownEngineIdentityError extends Error {
  readonly code = 'UNKNOWN_ENGINE_IDENTITY';
  constructor(engineId: string) {
    super(`No engine connection '${engineId}' is registered.`);
    this.name = 'UnknownEngineIdentityError';
  }
}

/**
 * A write tried to bind the reserved `station` identity to an engine.
 *
 * archive#3662 delta-2 HIGH. The write boundary already strips such a binding
 * (`withoutReservedStationBinding` in `saveAgentConfigWithOwnedLock`), which
 * keeps the FILE honest — but on its own that made
 * `PUT /agents/station {"execution":{"agentConnectionId":"claude"}}` and
 * `station agents update station --data ...` answer 2xx for a change that did
 * not happen, and echo back the current runtime binding as if it were the
 * result. A silent no-op is the label-vs-derivation defect wearing a success
 * code: the caller is told its write took effect and it did not.
 *
 * The Agent editor's payload builder removes this read-only projection for the
 * reserved identity while its Engine row states the value and points at
 * Settings. station-control's typed tool does not expose `execution`, but
 * REST, the SDK and the CLI all do — so the refusal remains at the SERVICE
 * seam they share rather than in any one route.
 *
 * Only a NON-EMPTY `agentConnectionId` is refused. `execution: null` (the
 * editor's "runs on Station's own engine" signal) and a modelId-only
 * `execution` are ordinary, accepted writes.
 */
export class StationEngineIsAppSettingError extends Error {
  readonly code = 'STATION_ENGINE_IS_APP_SETTING';
  /** The route family maps this to 409, not 400: the request is well-formed. */
  readonly status = 409 as const;
  constructor(submitted: string) {
    super(
      `The Station Agent's engine is not an Agent field, so '${submitted}' cannot be persisted on it. ` +
        'It is a Station setting — `builtinAgentEngineConnectionId` (Settings → Station → Built-in agent engine) — ' +
        'resolved fresh on every start against live engine readiness, which is why the Agent record never stores it. ' +
        'Set it there instead. To run the built-in Agent on Station\'s own engine, send `"execution": null`.',
    );
    this.name = 'StationEngineIsAppSettingError';
  }
}

/**
 * Refuse a write that submits an engine binding for the reserved Station
 * identity. Shared by `createAgent` and `updateAgent` — the two doors every
 * public surface goes through.
 */
function assertStationBindingNotSubmitted(
  slug: string,
  input: Record<string, unknown>,
): void {
  if (!isStationAgentIdentity(slug)) return;
  const execution = input.execution;
  // `null` is the CLEAR signal and `undefined` is "no change"; neither is an
  // attempt to bind.
  if (!execution || typeof execution !== 'object') return;
  const submitted = (execution as { agentConnectionId?: unknown })
    .agentConnectionId;
  // An empty string is how a form spells "no engine connection", not a bind.
  if (typeof submitted !== 'string' || submitted.trim() === '') return;
  throw new StationEngineIsAppSettingError(submitted);
}

/**
 * The slug `ConfigLoader.createAgent` will actually write to, for a create
 * body that may not carry one. Same derivation the loader uses; an
 * unresolvable name is left for the loader to reject with its own message.
 */
function resolvedCreateSlug(body: Record<string, unknown>): string {
  try {
    return resolveAgentConfigSlug(body as unknown as AgentSpec);
  } catch {
    return '';
  }
}

/**
 * The internal runtime key the built-in Station Agent's instance and metadata
 * live under. The PUBLIC identity is `station`; this key is the runtime's own
 * and is deliberately not renamed here (see `enriched-agents.ts`'s `isActive`,
 * which reads the pair as one Agent).
 */
const RUNTIME_DEFAULT_AGENT_KEY = 'default';

/**
 * The engine binding the RUNTIME resolved for the reserved Station identity
 * this boot, or `undefined` when it runs on Station's own engine.
 *
 * THIS IS THE AUTHORITY, and archive#3662 review HIGH-3 is what makes saying
 * so necessary. The selection a user makes lives in
 * `AppConfig.builtinAgentEngineConnectionId`, but the BINDING is resolved from
 * it per boot against live state — readiness, control-plane capability, and
 * (since archive#1549) a per-connection runtime observation. That resolution
 * is deliberately not persisted:
 *
 *  - `resolveBuiltinAgentEngineBinding` fails safe to Station "for THIS
 *    resolution only; the persisted choice itself is untouched", so writing
 *    the resolution into `agents/station/agent.json` would let one boot with
 *    the engine turned off destroy the user's choice — precisely the
 *    clobber-back that `runtime-default-agent.ts` records this in metadata to
 *    avoid;
 *  - archive#1549's payoff is that the same stored choice starts resolving
 *    the moment evidence arrives, with no user action. A frozen record would
 *    defeat that.
 *  - and a derived copy in the Agent record would be a SECOND record of one
 *    fact — which is the defect class this whole change removes, made worse
 *    by `listAgents` preferring a stored file over the registry projection.
 *
 * So the record stays unbound and readers consult this projection instead
 * (Station-identity reads through `projectStationEngineBinding` below).
 */
function runtimeStationEngineExecution(
  agentMetadataMap: ReadonlyMap<string, { execution?: AgentSpec['execution'] }>,
): AgentSpec['execution'] | undefined {
  return agentMetadataMap.get(RUNTIME_DEFAULT_AGENT_KEY)?.execution;
}

/**
 * The reserved Station identity's engine binding as a READER sees it — the
 * per-boot runtime resolution when there is one, and no binding at all
 * otherwise.
 *
 * THE ONE PROJECTION POINT (archive#3662 delta H3). Round 1 applied this
 * overlay per reader, inside `enriched-agents.ts`; that made the runtime a
 * second authority which every current and future reader had to consult
 * correctly, and two already did not — `GET /api/agents/:slug/binding` (the
 * endpoint `station chat` uses to pick its managed-vs-external read model)
 * and the save-response validation. Applying it here, on the service every
 * route/CLI/MCP reader already goes through, makes a reader that forgets
 * impossible rather than merely wrong.
 *
 * The `withoutReservedStationBinding` fallback is what makes the projection
 * total: on a home this process could not heal (read-only mount, an atomic
 * replace the filesystem refuses) the record still carries a binding, and the
 * reader must not honour one this identity cannot have.
 */
function projectStationEngineBinding<
  T extends { execution?: AgentSpec['execution']; name?: string },
>(
  slug: string,
  record: T,
  agentMetadataMap: ReadonlyMap<string, { execution?: AgentSpec['execution'] }>,
): T {
  if (!isStationAgentIdentity(slug)) return record;
  const runtimeExecution = runtimeStationEngineExecution(agentMetadataMap);
  const projected = runtimeExecution
    ? {
        ...record,
        execution: record.execution?.sharedTurns
          ? {
              ...runtimeExecution,
              sharedTurns: record.execution.sharedTurns,
            }
          : runtimeExecution,
      }
    : withoutReservedStationBinding(record);
  return withStationAgentDisplayName(projected);
}

/**
 * #4388: the built-in Agent is "Station Assistant", not the product's own
 * name. A home created before the rename stores `name: 'Station'`; that
 * exact stored name reads as the new one, and the file is not rewritten. A
 * name the person chose is left alone.
 */
function withStationAgentDisplayName<T extends { name?: string }>(
  record: T,
): T {
  return record.name === LEGACY_STATION_AGENT_NAME
    ? { ...record, name: STATION_AGENT_DISPLAY_NAME }
    : record;
}

export class AgentService {
  constructor(
    private configLoader: ConfigLoader,
    private storageAdapter: IStorageAdapter,
    _activeAgents: Map<string, Agent>,
    private agentMetadataMap: Map<string, AgentMetadata>,
    _agentSpecs: Map<string, AgentSpec>,
    private logger: any,
    /** Registry identities are the source of truth for engine-owned defaults. */
    private readonly getAgentRegistry?: () => Promise<AgentRegistry>,
    private readonly getRuntimeReadiness?: (
      connectionId: EngineConnectionId,
    ) => Promise<{ available: boolean; reason?: string }>,
  ) {}

  private stewardship(): AgentStewardshipStore | undefined {
    return typeof this.configLoader.getProjectHomeDir === 'function'
      ? new AgentStewardshipStore(this.configLoader.getProjectHomeDir())
      : undefined;
  }

  /** #6397: throws while this Agent is suspended or needs a maintainer. */
  assertMayWork(slug: string): void {
    this.stewardship()?.assertMayWork(slug);
  }

  /**
   * Names a command-backed engine connection the way its owner named it.
   *
   * RT-11: connecting an ACP CLI adds a `defaultAgents` entry, and the naming
   * below uses the live connection name for a non-native connection,
   * so the alias fell straight through to the bare id — the Agents list
   * rendered `opencode / opencode / opencode`, the raw slug three times. The
   * ACP config is where that connection's name actually lives, so the fallback
   * reads it rather than inventing one. Absent (a hand-edited registry entry
   * with no ACP record, or a loader without the ACP surface) keeps the id.
   */
  private async acpConnectionNames(): Promise<Map<string, string>> {
    if (typeof (this.configLoader as any).loadACPConfig !== 'function') {
      return new Map();
    }
    try {
      const config = await this.configLoader.loadACPConfig();
      return new Map(
        (config.connections ?? []).flatMap((connection) =>
          connection?.id && connection.name?.trim()
            ? [[String(connection.id), connection.name.trim()]]
            : [],
        ),
      );
    } catch {
      // An unreadable or mid-write ACP config is not a reason to fail the
      // whole agent listing; the bare id remains the honest fallback.
      return new Map();
    }
  }

  private async registryDefaults(
    registry?: AgentRegistry,
  ): Promise<AgentMetadata[]> {
    registry ??= await this.getAgentRegistry?.();
    if (!registry) return [];
    const runtimeDefaultExecution = runtimeStationEngineExecution(
      this.agentMetadataMap,
    );
    const nativeConnectionIds = new Set(
      registry.engineConnections
        // Strictly explicit 'native' — no absent-source fallback. The decline
        // path defaults absent source to native because erring that way only
        // suppresses a redoable adoption; on this NAMING boundary the same
        // default would grant a hand-edited entry a trusted CLI brand, so
        // the safety direction flips.
        .filter((connection) => connection.source?.kind === 'native')
        .map((connection) => String(connection.id)),
    );
    // Only a non-native connection can need it, and only then is the ACP
    // config read.
    const acpNames = registry.defaultAgents.some(
      (agent) =>
        agent.kind === 'engine-connection' &&
        !nativeConnectionIds.has(String(agent.engineConnectionId)),
    )
      ? await this.acpConnectionNames()
      : new Map<string, string>();
    return registry.defaultAgents.map((agent) =>
      agent.kind === 'station'
        ? {
            slug: agent.id,
            name: STATION_AGENT_DISPLAY_NAME,
            ...(runtimeDefaultExecution
              ? { execution: runtimeDefaultExecution }
              : {}),
          }
        : {
            slug: agent.id,
            // Out of the box a coding runtime presents itself the way its
            // CLI does — "Claude Code", "Codex" — not as a bare slug (owner
            // direction on archive#1575). The matrix lookup is gated on the
            // connection actually being NATIVE: an ACP/plugin connection
            // whose id merely collides with a matrix key must keep its own
            // identity, never wear the engine's brand (the matrix's own
            // canonical label of a native engine).
            name:
              (nativeConnectionIds.has(String(agent.engineConnectionId))
                ? engineDisplayLabel(
                    ENGINE_CAPABILITY_MATRICES[String(agent.engineConnectionId)]
                      ?.engineId ?? String(agent.engineConnectionId),
                  )
                : acpNames.get(String(agent.engineConnectionId))) ?? agent.id,
            execution: {
              // Agent bindings are public EngineConnectionIds — the only
              // engine identity the registry stores (#938 retired the
              // separate adapter-private runtime selector, so there is no
              // second id for ConnectionService to resolve).
              agentConnectionId: agent.engineConnectionId,
            },
          },
    );
  }

  private async assertMutableAgent(slug: string): Promise<void> {
    assertCustomAgentIdentity(slug);
    if (!this.getAgentRegistry) return;
    const registry = await this.getAgentRegistry();
    // A registry default without a file is the sole remaining virtual row.
    // Materialized engine agents are intentionally editable.
    if (
      isRegistryDefaultAgent(registry, slug) &&
      typeof (this.configLoader as any).agentExists === 'function' &&
      !(await this.configLoader.agentExists(slug))
    ) {
      throw new DefaultAgentMutationError(slug);
    }
  }

  /**
   * One Agent's spec as every reader should see it — the persisted record with
   * the Station-identity projection applied (`projectStationEngineBinding`).
   *
   * The seam. `configLoader.loadAgent` is the file; this is the Agent.
   */
  isPluginOwnedAgent(slug: string): boolean {
    const home = this.configLoader.getProjectHomeDir();
    return Boolean(home && agentPluginOwner(home, slug));
  }

  async getAgent(slug: string): Promise<AgentSpec> {
    return projectStationEngineBinding(
      slug,
      await this.configLoader.loadAgent(slug),
      this.agentMetadataMap,
    );
  }

  /**
   * {@link getAgent} for a slug {@link listAgents} returned, or `null` when
   * that Agent has no `agent.json`.
   *
   * #4995: `listAgents` deliberately lists registry defaults (`station`,
   * `claude`, `muse`, …) that are never written to `agents/`, so a caller
   * that walks the listing and reads each spec meets absence as the ordinary
   * case, not a fault. Only absence is `null`; an unreadable or invalid spec
   * still throws (`AgentConfigNotFoundError`'s rationale).
   */
  async findAgent(slug: string): Promise<AgentSpec | null> {
    try {
      return await this.getAgent(slug);
    } catch (error) {
      if (isAgentConfigNotFound(error)) return null;
      throw error;
    }
  }

  async listAgents(slugFilter?: string): Promise<AgentMetadata[]> {
    agentOps.add(1, { operation: 'list' });
    const pendingDefaults = this.registryDefaults();
    // Any stored Agent can suppress a registry alias, including a runtime-bound
    // Station. Decide against the same snapshot we merge below.
    const scanAll =
      slugFilter === undefined ||
      (await pendingDefaults).some((agent) => agent.slug === slugFilter);
    const [rawStored, defaults] = await Promise.all([
      scanAll
        ? this.configLoader.listAgents()
        : this.configLoader.listAgents(undefined, slugFilter),
      pendingDefaults,
    ]);
    // The listing carries `execution`, and a listing of the Station identity
    // read straight off the file is the same second-authority hole as a spec
    // read straight off the file.
    const stored = rawStored.map((agent) =>
      projectStationEngineBinding(agent.slug, agent, this.agentMetadataMap),
    );
    const storedEngineConnections = new Set(
      stored.map((agent) => agent.execution?.agentConnectionId).filter(Boolean),
    );
    // Persisted definitions win over aliases. A legacy Enable-created name
    // bound to a default connection suppresses that connection's phantom row.
    const agents = [
      ...stored,
      ...defaults.filter(
        (agent) =>
          !stored.some((storedAgent) => storedAgent.slug === agent.slug) &&
          !(
            agent.execution?.agentConnectionId &&
            storedEngineConnections.has(agent.execution.agentConnectionId)
          ),
      ),
    ];
    return slugFilter === undefined
      ? agents
      : agents.filter((agent) => agent.slug === slugFilter);
  }

  /** One request-scoped read owns both registered and store-only projections.
   * External-engine availability still belongs to the enriched runtime route.
   */
  async getAgentCatalog(
    coreAgents: Array<{ id: string; [key: string]: any }>,
    resolveAgentAvailability?: (spec: AgentSpec) => string | null,
  ): Promise<EnrichedAgent[]> {
    agentOps.add(1, { operation: 'list' });
    const entries = (await this.configLoader.readAgentCatalog()).map(
      ({ metadata, spec }) => ({
        metadata,
        spec: projectStationEngineBinding(
          metadata.slug,
          spec,
          this.agentMetadataMap,
        ),
      }),
    );
    const specs = new Map(
      entries.map(({ metadata, spec }) => [metadata.slug, spec]),
    );
    const enrichedAgents = await this.getEnrichedAgents(coreAgents, specs);
    const registeredSlugs = new Set(enrichedAgents.map((agent) => agent.slug));

    const storeOnly: EnrichedAgent[] = [];
    for (const { metadata, spec } of entries) {
      if (registeredSlugs.has(metadata.slug)) {
        continue;
      }
      const externalEngineBound = isExternalEngineBoundAgent(spec);
      const reason = externalEngineBound
        ? null
        : (resolveAgentAvailability?.(spec) ?? null);
      storeOnly.push({
        id: metadata.slug,
        slug: metadata.slug,
        name: metadata.name ?? spec.name ?? metadata.slug,
        prompt: spec.prompt,
        description: spec.description ?? metadata.description,
        model: spec.model,
        region: spec.region,
        guardrails: spec.guardrails,
        maxSteps: spec.maxSteps,
        icon: spec.icon,
        commands: spec.commands,
        skills: spec.skills,
        skillBindings: spec.skillBindings,
        toolsConfig: spec.tools,
        execution: spec.execution,
        updatedAt: metadata.updatedAt,
        ...(externalEngineBound
          ? {}
          : {
              available: false,
              unavailableReason: reason ?? 'Agent is not currently launchable.',
            }),
        ...(spec.project !== undefined ? { project: spec.project } : {}),
        ...(spec.audience ? { audience: spec.audience } : {}),
      });
    }
    return [...enrichedAgents, ...storeOnly];
  }

  async getEnrichedAgents(
    coreAgents: Array<{ id: string; [key: string]: any }>,
    specs?: ReadonlyMap<string, AgentSpec>,
  ): Promise<EnrichedAgent[]> {
    const enriched = await Promise.all(
      coreAgents.map(async (agent: { id: string; [key: string]: any }) => {
        const metadata = this.agentMetadataMap.get(agent.id);
        if (!metadata) return null;

        try {
          const spec = specs
            ? specs.get(metadata.slug)
            : await this.getAgent(metadata.slug);
          if (!spec) return null;
          return {
            ...agent,
            slug: metadata.slug,
            name: metadata.name,
            prompt: spec.prompt,
            description: spec.description,
            model: spec.model,
            region: spec.region,
            guardrails: spec.guardrails,
            maxSteps: spec.maxSteps,
            icon: spec.icon,
            commands: spec.commands,
            skills: spec.skills,
            skillBindings: spec.skillBindings,
            toolsConfig: spec.tools,
            execution: spec.execution,
            updatedAt: metadata.updatedAt,
            ...(spec.project !== undefined ? { project: spec.project } : {}),
            ...(spec.audience ? { audience: spec.audience } : {}),
          } as EnrichedAgent;
        } catch (e) {
          this.logger.warn('Agent spec not found, skipping', {
            agent: metadata.slug,
            error: e,
          });
          return null;
        }
      }),
    );
    const registered = enriched.filter((a): a is EnrichedAgent => a !== null);
    const registeredIds = new Set(registered.map((agent) => agent.slug));
    const defaults = await this.registryDefaults();
    for (const agent of defaults) {
      if (registeredIds.has(agent.slug)) continue;
      const boundConnectionId = agent.execution?.agentConnectionId;
      const usesManagedDefault = agent.slug === 'station' && !boundConnectionId;
      const readinessId =
        boundConnectionId ??
        (usesManagedDefault
          ? engineConnectionId(RUNTIME_DEFAULT_AGENT_KEY)
          : undefined);
      const readiness = readinessId
        ? await this.getRuntimeReadiness?.(readinessId)
        : undefined;
      registered.push({
        id: agent.slug,
        slug: agent.slug,
        name: agent.name,
        execution: agent.execution,
        available: readiness?.available ?? false,
        unavailableReason: readiness?.available
          ? undefined
          : (readiness?.reason ??
            (usesManagedDefault
              ? 'Station default Agent is not registered with the managed runtime.'
              : // archive#3742: a connection id is not a user noun, and this
                // path has no connection record to name — only the binding it
                // could not resolve. Say what is true instead.
                'The engine this agent runs on is not ready yet.')),
      });
    }
    return registered;
  }

  /**
   * Find-or-create the ONE persisted Agent bound to a detected engine's
   * connection — the single materialisation path every caller shares
   * (boot-time native adoption, ACP connect, the New Chat picker's Enable,
   * and first run's "Set up N" batch).
   *
   * It exists because those callers used to each mint their own definition:
   * boot projected a per-request phantom row while Enable POSTed a
   * separately-named "<engine> Agent" beside it, so one engine ended up with
   * two rows and neither path could see the other's. Resolving BOTH the
   * identity and the display name here — from the same registry projection
   * the catalog renders — is what makes a second call idempotent instead of
   * duplicating.
   *
   * Throws when `engineId` is not a registry engine identity: a caller must
   * not be able to mint an Agent for an arbitrary string through this door.
   */
  async materializeEngineAgent(
    engineId: string,
    options: { explicitAdd?: boolean } = {},
  ): Promise<{ slug: string; created: boolean; spec: AgentSpec }> {
    let registry = await this.getAgentRegistry?.();
    // Found on this computer and never added: a person adding it is the add.
    if (
      options.explicitAdd &&
      registry &&
      NATIVE_ENGINE_IDS.has(engineId) &&
      !registry.engineConnections.some(({ id }) => id === engineId)
    )
      registry = await registerEngineConnection(this.configLoader, engineId, {
        kind: 'native',
      });
    const defaults = await this.registryDefaults(registry);
    const identity = defaults.find(
      (agent) =>
        agent.execution?.agentConnectionId === engineId ||
        agent.slug === engineId,
    );
    if (!identity) {
      throw new UnknownEngineIdentityError(engineId);
    }
    const { slug, created } = await materializeEngineAgentFile(
      this.configLoader,
      identity.slug,
      identity.name,
    );
    const spec = await this.configLoader.loadAgent(slug);
    const adopted = registry?.engineConnections.find(
      (item) => item.id === identity.execution?.agentConnectionId,
    );
    if (
      options.explicitAdd &&
      adopted?.source?.kind === 'native' &&
      adopted.source.addedBy === 'station'
    ) {
      await registerEngineConnection(
        this.configLoader,
        adopted.id,
        { kind: 'native' },
        { requireExplicitAdd: true },
      );
    }
    if (created) agentOps.add(1, { operation: 'create', agent: slug });
    return { slug, created, spec };
  }

  async createAgent(
    body: Record<string, any>,
  ): Promise<{ slug: string; spec: AgentSpec }> {
    if (typeof body.slug === 'string') {
      await this.assertMutableAgent(body.slug);
    }
    // Resolved the way the loader will resolve it, not read off `body.slug`:
    // a create that omits the slug still lands on `agents/station/` when the
    // name is "Station", and the refusal must not be dodgeable by leaving the
    // field out.
    assertStationBindingNotSubmitted(resolvedCreateSlug(body), body);
    const { slug, spec } = await this.configLoader.createAgent(
      body as AgentSpec,
    );
    agentOps.add(1, { operation: 'create', agent: slug });
    return {
      slug,
      spec: projectStationEngineBinding(slug, spec, this.agentMetadataMap),
    };
  }

  async updateAgent(
    slug: string,
    updates: Record<string, any>,
    options?: {
      reviewedToolSources?: true;
      checkStoredExecution?: (current: AgentSpec['execution']) => void;
      changeSharedModels?: (stored: AgentSpec) => Promise<AgentExecutionConfig>;
    },
  ): Promise<AgentSpec> {
    await this.assertMutableAgent(slug);
    assertStationBindingNotSubmitted(slug, updates);
    // Only these explicit clears reach the locked merge. An omitted field
    // leaves the saved override intact.
    const filtered = Object.fromEntries(
      Object.entries(updates).filter(
        ([key, value]) =>
          value !== null ||
          key === 'project' ||
          key === 'execution' ||
          key === 'maxSteps' ||
          key === 'guardrails',
      ),
    );

    // Materialize virtual agents (like 'default') to disk on first save
    try {
      await this.configLoader.loadAgent(slug);
    } catch {
      // A policy edit can only target an existing authored Agent.
      if (options?.changeSharedModels)
        throw new Error('Reload the agent before changing shared models.');
      options?.checkStoredExecution?.(undefined);
      // A from-scratch record has nothing to clear, and a persisted `null`
      // would be a second spelling of "absent" — the create path takes the
      // shape without the clear signals.
      const created = Object.fromEntries(
        Object.entries(filtered).filter(([, value]) => value !== null),
      );
      const seed = {
        slug,
        name: created.name || slug,
        ...created,
      } as unknown as Record<string, unknown>;
      await this.configLoader.createAgent(seed as unknown as AgentSpec);
      agentOps.add(1, { operation: 'materialize', agent: slug });
      return this.getAgent(slug);
    }

    const homeDir =
      typeof this.configLoader.getProjectHomeDir === 'function'
        ? this.configLoader.getProjectHomeDir()
        : undefined;
    const recordChoices = async () => {
      if (!homeDir) return;
      if (
        filtered.tools &&
        typeof filtered.tools === 'object' &&
        !Array.isArray(filtered.tools)
      ) {
        // Validate before writing any sidecar. In particular, plugin grant
        // fields are removed from this patch before agent.json is validated.
        const tools = { ...filtered.tools };
        for (const field of ['autoApprove', 'unattendedAutoApprove'] as const) {
          if (tools[field] === null) tools[field] = [];
        }
        validator.validateAgentTools(tools);
      }
      await this.recordPluginAgentEngineChoice(homeDir, slug, filtered);
      await this.recordPluginAgentApprovalChoice(homeDir, slug, filtered);
      await this.recordPluginToolApprovalChoice(homeDir, slug, filtered);
    };
    const check = options?.checkStoredExecution;
    const changeModels = options?.changeSharedModels;
    // A plugin's operator choices are separate writes. Review the effective
    // selection inside the persistence lock before recording any of them.
    const prepareUpdate = async (stored: AgentSpec) => {
      if (changeModels) return { execution: await changeModels(stored) };
      const current = homeDir
        ? withPluginAgentOperatorOverrides(homeDir, slug, stored)
        : stored;
      if (
        isStationAgentIdentity(slug) &&
        runtimeStationEngineExecution(this.agentMetadataMap) &&
        stored.execution?.sharedTurns
      ) {
        // Settings hides the stored model and account. Keep them private
        // and unchanged when the editor changes the approval default.
        check?.({ sharedTurns: stored.execution.sharedTurns });
        filtered.execution = {
          ...stored.execution,
          approvalMode: filtered.execution?.approvalMode,
        };
      } else {
        check?.(current.execution);
      }
      await recordChoices();
      return filtered;
    };
    if (!check && !changeModels) await recordChoices();
    const result = options
      ? await this.configLoader.updateAgent(slug, filtered, {
          ...(options.reviewedToolSources && { reviewedToolSources: true }),
          ...((check || changeModels) && { prepareUpdate }),
        })
      : await this.configLoader.updateAgent(slug, filtered);
    agentOps.add(1, { operation: 'update', agent: slug });
    // The save response is a READ too: the editor loads it straight back into
    // its form and `agents.ts` validates capabilities against it, so it goes
    // through the same projection as every other read — including the
    // effective default approval posture of a plugin-owned Agent (#2436).
    return projectStationEngineBinding(
      slug,
      homeDir
        ? withPluginAgentOperatorOverrides(homeDir, slug, result)
        : result,
      this.agentMetadataMap,
    );
  }

  /**
   * #5996: on a plugin-owned Agent, the engine and model are the PERSON's
   * choice and are kept outside the plugin's directory
   * (`plugin-agent-operator-overrides.ts`), so a plugin update keeps them.
   * The plugin's own `agent.json` keeps the author's values: this rewrites
   * the update so the save leaves them, and the rest of the author's
   * `execution` block, as they were.
   *
   * Only a CHANGE from the effective value is a choice, as for the approval
   * default: an unrelated save resends the engine the editor was shown and
   * must not pin it against a later plugin update. `execution: null` clears
   * the engine selection, which moves the Agent onto Station's own engine.
   */
  private async recordPluginAgentEngineChoice(
    homeDir: string,
    slug: string,
    updates: Record<string, any>,
  ): Promise<void> {
    const plugin = agentPluginOwner(homeDir, slug);
    if (!plugin) return;
    const submitsExecution = Object.hasOwn(updates, 'execution');
    const submitsModel = typeof updates.model === 'string';
    if (!submitsExecution && !submitsModel) return;
    const effective = await this.configLoader.loadAgent(slug);
    const stored = JSON.parse(
      readFileSync(join(homeDir, 'agents', slug, 'agent.json'), 'utf-8'),
    ) as AgentSpec;
    const choice: { execution?: EngineSelection; model?: string } = {};
    if (submitsExecution) {
      const requested =
        updates.execution && typeof updates.execution === 'object'
          ? (updates.execution as Record<string, unknown>)
          : {};
      const selection = engineSelectionOf(requested as AgentExecutionConfig);
      if (
        !sameEngineSelection(selection, engineSelectionOf(effective.execution))
      )
        choice.execution = selection;
      const withoutSelection = (value: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(value).filter(
            ([key]) =>
              !(ENGINE_SELECTION_FIELDS as readonly string[]).includes(key),
          ),
        );
      // The approval default is decided from the request alone
      // (`recordPluginAgentApprovalChoice`), so the stored one is not
      // carried in here as though it had been submitted.
      const { approvalMode: _declared, ...authored } = (stored.execution ??
        {}) as Record<string, unknown>;
      updates.execution = {
        ...withoutSelection(authored),
        ...withoutSelection(requested),
        ...engineSelectionOf(stored.execution),
      };
    }
    if (submitsModel) {
      if (updates.model !== effective.model) choice.model = updates.model;
      delete updates.model;
    }
    if (!choice.execution && choice.model === undefined) return;
    const release = await acquireAgentIdentityMutationLockAtHome(homeDir);
    try {
      writePluginAgentEngineOverride(homeDir, slug, plugin, choice);
    } finally {
      await release();
    }
  }

  /**
   * #2436 (owner decision): on a plugin-owned Agent, a default approval
   * posture set through this write is the OPERATOR's choice, and is kept
   * outside the plugin's directory (`agent-approval-overrides.ts`), so a
   * plugin update neither erases nor forges it. The route in front of this
   * has already applied the full-access gate. The plugin's own declared value
   * stays in its `agent.json`.
   *
   * Only a CHANGE from the effective value is a choice: an unrelated save
   * resends the whole `execution` block with the value the editor was shown,
   * and must not pin it. "Use this Station's default" (no value) over a
   * plugin's declared one records an explicit "no default".
   */
  private async recordPluginAgentApprovalChoice(
    homeDir: string,
    slug: string,
    updates: Record<string, any>,
  ): Promise<void> {
    const plugin = agentPluginOwner(homeDir, slug);
    const execution = updates.execution;
    if (!plugin || !execution || typeof execution !== 'object') return;
    const { approvalMode: requested, ...rest } = execution as {
      approvalMode?: unknown;
    };
    const declared = storedAgentApprovalMode(homeDir, slug);
    updates.execution = {
      ...rest,
      ...(declared !== undefined ? { approvalMode: declared } : {}),
    };
    const effective = effectivePluginAgentApprovalMode(
      homeDir,
      slug,
      plugin,
      declared,
    );
    const chosen = isApprovalMode(requested) ? requested : undefined;
    if (chosen === effective) return;
    const release = await acquireAgentIdentityMutationLockAtHome(homeDir);
    try {
      writeAgentApprovalOverride(
        homeDir,
        slug,
        plugin,
        chosen ?? 'connection-default',
      );
    } finally {
      await release();
    }
  }

  private async recordPluginToolApprovalChoice(
    homeDir: string,
    slug: string,
    updates: Record<string, any>,
  ): Promise<void> {
    const plugin = agentPluginOwner(homeDir, slug);
    if (!plugin || !updates.tools || typeof updates.tools !== 'object') return;
    const requested = updates.tools as NonNullable<AgentSpec['tools']>;
    if (
      typeof requested.stationInstructions === 'boolean' &&
      Object.keys(requested).length === 1
    )
      return;
    const effective = await this.configLoader.loadAgent(slug);
    const stored = JSON.parse(
      readFileSync(join(homeDir, 'agents', slug, 'agent.json'), 'utf-8'),
    ) as AgentSpec;
    const grants: { autoApprove?: string[]; unattendedAutoApprove?: string[] } =
      {};
    for (const field of ['autoApprove', 'unattendedAutoApprove'] as const) {
      if (
        Object.hasOwn(requested, field) &&
        JSON.stringify(requested?.[field]) !==
          JSON.stringify(effective.tools?.[field])
      ) {
        grants[field] = requested?.[field] ?? [];
      }
    }
    const {
      autoApprove: _auto,
      unattendedAutoApprove: _unattended,
      ...rest
    } = requested ?? {};
    updates.tools = {
      ...rest,
      ...(stored.tools?.autoApprove
        ? { autoApprove: stored.tools.autoApprove }
        : {}),
      ...(stored.tools?.unattendedAutoApprove
        ? { unattendedAutoApprove: stored.tools.unattendedAutoApprove }
        : {}),
    };
    if (Object.keys(grants).length === 0) return;
    const release = await acquireAgentIdentityMutationLockAtHome(homeDir);
    try {
      writeAgentToolApprovalOverride(homeDir, slug, plugin, grants);
    } finally {
      await release();
    }
  }

  async deleteAgent(
    slug: string,
    beginMutation: () => void = () => undefined,
  ): Promise<{ success: boolean; error?: string }> {
    await this.assertMutableAgent(slug);
    const dependentLayouts = this.storageAdapter.findLayoutsUsingAgent(slug);
    if (dependentLayouts.length > 0) {
      // Layouts, not "project layouts": the sweep now covers principal- and
      // instance-owned Boards too (#2060), and naming them by project would
      // print an owner they do not have.
      return {
        success: false,
        error: `Cannot delete agent '${slug}' - it is referenced by layouts: ${dependentLayouts
          .map((reference) =>
            reference.owner.kind === 'project'
              ? `${reference.owner.projectSlug}/${reference.layoutSlug}`
              : `${describeLayoutOwner(reference.owner)}: ${reference.layoutSlug}`,
          )
          .join(', ')}`,
      };
    }

    beginMutation();
    await this.configLoader.deleteAgent(slug);
    await this.stewardship()?.forget(slug);
    agentOps.add(1, { operation: 'delete', agent: slug });
    return { success: true };
  }
}
