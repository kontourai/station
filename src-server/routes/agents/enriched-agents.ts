import type { ManagedAvailabilityDiagnosis } from '../../runtime/plugins/runtime-provider-resolution.js';
import {
  remainingStartMs,
  START_REMAINING_HEADER,
  startDeadline,
} from '../../services/execution-target/start-deadline.js';
/** Registry-backed enriched Agent catalog routes. */

import {
  type AgentSpec,
  delegationDeniedCommandCatalog,
} from '@kontourai/station-contracts/agent';
import {
  agentId,
  type EngineConnectionId,
  type EngineId,
  engineId,
  isStationAgentIdentity,
} from '@kontourai/station-contracts/agent-identity';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import { READ_FOR_START_HEADER } from '@kontourai/station-contracts/execution-target';
import {
  MODEL_PROVIDER_AMBIGUOUS_CODE,
  MODEL_PROVIDER_AMBIGUOUS_SENTENCE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import { agentOwnershipFinding } from '@kontourai/station-contracts/project-reference-integrity';
import type {
  ConnectionCheckEvidence,
  ConnectionEvidenceLevel,
  ConnectionSmokeEvidence,
} from '@kontourai/station-contracts/tool';
import { Hono } from 'hono';
import { selectEngineAgentAdoption } from '../../domain/agent-registry.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { managedEngineRefusalFor } from '../../security/managed-engine-limits.js';
import { agentDefinitionFingerprint } from '../../services/agents/agent-definition-fingerprint.js';
import {
  agentProfileCapabilities,
  unsupportedAgentProfileCapabilities,
} from '../../services/agents/agent-profile-capabilities.js';
import type { AgentMetadata } from '../../services/agents/agent-service.js';
import { agentStationToolsConfig } from '../../services/agents/station-tools-server.js';
import { CATALOG_REFRESHING_REASON } from '../../services/execution-target/execution-target-resolver.js';

export { CATALOG_REFRESHING_REASON } from '../../services/execution-target/execution-target-resolver.js';

import { sessionAgentStartUnavailableReason } from '../../services/orchestration/session-agent-resolution.js';
import { sharedRequestsIssue } from '../../services/projects/task-room-shared-agent.js';
import type { Logger } from '../../utils/logger.js';
import { sleep } from '../../utils/sleep.js';
import { errorMessage, param } from '../schemas/schemas.js';

export interface RuntimeConnectionSummary {
  id: EngineConnectionId;
  type?: string;
  /** Adapter provider used by the execution-target resolver at dispatch. */
  provider?: string;
  name: string;
  description?: string;
  status: string;
  /** Set: `status` says nothing, the engine has not answered yet. */
  readiness?: EnrichedAgentProjection['readiness'];
  enabled: boolean;
  defaultModel?: string;
  engineId?: EngineId;
  readinessReason?: string;
  /** The readiness evidence's level; the failure distinction is `summaryNamesFailure`. */
  readinessLevel?: ConnectionEvidenceLevel;
  /**
   * The connection's own observed-state reason (`config.readinessReason`):
   * WHY the engine is not ready right now — an ACP probe's initialize
   * failure, a runtime adapter's unmet readiness — as opposed to the evidence
   * summary, which states the strongest proof the connection HAS earned.
   */
  stateReason?: string;
  /**
   * True when the evidence summary reports a failed smoke or check, rather
   * than the level's own observation sentence. Derived from the typed
   * evidence, since a level alone cannot tell the two apart. Producers that
   * do not project it get the level-only refusal decision.
   */
  summaryNamesFailure?: boolean;
  /** The engine refused a message because its login no longer works. */
  signInRefused?: boolean;
  routeFailures?: EnrichedAgentProjection['routeFailures'];
}

/** A connection's static engine identity; see `getEngineConnectionIdentities`. */
export interface EngineConnectionIdentity {
  id: EngineConnectionId;
  engineId: EngineId;
  icon?: string;
  /** The connection's type as the inspector projects it (`'acp'` or the engine id). */
  type: string;
}

type UnavailableFix = NonNullable<EnrichedAgentProjection['unavailableFix']>;

/**
 * The one projection from a live runtime connection to the summary this
 * route family consumes.
 *
 * archive#2845: there used to be two hand-maintained copies of this mapping
 * in `runtime-routes.ts` — one feeding `/api/agents`, one feeding
 * save-response validation. Adding `provider` to only the second left the
 * catalog reading `provider: undefined`, which silently disabled the very
 * readiness derivation that change existed to enable, while every test that
 * supplied `provider` by hand stayed green. One function, both call sites.
 */
/**
 * True when the evidence's summary reports a failure — a fresh failed smoke,
 * or a check receipt the level lets speak (refused, unreachable, no usable
 * catalog) — rather than the level's own observation sentence. The level
 * alone cannot tell these apart (a fresh failed smoke keeps `catalog-ready`;
 * a grace-window `unreachable` keeps `prerequisite-ready`), so consumers that
 * quote the summary as a refusal need this distinction. Mirrors the copy
 * selection in `deriveConnectionReadinessEvidence`; keep the two in step.
 */
function evidenceSummaryNamesFailure(evidence: {
  level?: ConnectionEvidenceLevel;
  smoke?: Pick<ConnectionSmokeEvidence, 'status' | 'freshness' | 'reasonCode'>;
  check?: Pick<ConnectionCheckEvidence, 'status'> | null;
}): boolean {
  if (
    evidence.smoke?.status === 'failed' &&
    evidence.smoke.freshness === 'fresh'
  ) {
    // It answered, if not as asked: that refuses nobody a chat.
    return evidence.smoke.reasonCode !== 'unexpected-response';
  }
  const spoken = evidence.level === 'smoke-passed' ? null : evidence.check;
  return (
    spoken?.status === 'failed' ||
    spoken?.status === 'unreachable' ||
    spoken?.status === 'catalog-unavailable'
  );
}

export function runtimeConnectionSummary(connection: {
  id: EngineConnectionId;
  type?: string;
  name: string;
  enabled: boolean;
  status: string;
  config: Record<string, unknown>;
  routeFailures?: EnrichedAgentProjection['routeFailures'];
  readiness?: EnrichedAgentProjection['readiness'];
  readinessEvidence?: {
    summary?: string;
    level?: ConnectionEvidenceLevel;
    smoke?: Pick<ConnectionSmokeEvidence, 'status' | 'freshness'>;
    check?: Pick<ConnectionCheckEvidence, 'status'> | null;
  };
  parseEngineId: (value: unknown) => EngineId | undefined;
}): RuntimeConnectionSummary {
  return {
    id: connection.id,
    type: connection.type,
    provider:
      typeof connection.config.provider === 'string'
        ? connection.config.provider
        : undefined,
    name: connection.name,
    enabled: connection.enabled,
    status: connection.status,
    ...(connection.routeFailures?.length
      ? { routeFailures: connection.routeFailures }
      : {}),
    ...(connection.readiness ? { readiness: connection.readiness } : {}),
    // Connection config is an untyped bag, so narrow the engine id before
    // projecting it onto registry-backed Agent rows.
    engineId: connection.parseEngineId(connection.config.engineId),
    readinessReason:
      connection.readinessEvidence?.summary ||
      (typeof connection.config.readinessReason === 'string'
        ? connection.config.readinessReason
        : undefined),
    readinessLevel: connection.readinessEvidence?.level,
    summaryNamesFailure: evidenceSummaryNamesFailure(
      connection.readinessEvidence ?? {},
    ),
    ...(connection.config.signInRefused === true
      ? { signInRefused: true }
      : {}),
    stateReason:
      typeof connection.config.readinessReason === 'string' &&
      connection.config.readinessReason.trim()
        ? connection.config.readinessReason
        : undefined,
  };
}

export interface EnrichedAgentDeps {
  agentMetadataMap: Map<string, AgentMetadata>;
  activeAgents: Map<string, unknown>;
  /**
   * MUST be `AgentService.getAgent`, not `ConfigLoader.loadAgent` — the
   * service is where the reserved Station identity's engine binding is
   * projected (archive#3662 delta H3), and nothing in this route re-derives
   * it. `agent-binding-projection.test.ts` is the source guard on that.
   */
  loadAgent: (slug: string) => Promise<AgentSpec>;
  /** Registry-aware catalog (`AgentService.listAgents`). Same projection. */
  listAgents?: (slugFilter?: string) => Promise<AgentMetadata[]>;
  /** Exact public ids owned by the registry. Runtime wiring must provide this. */
  getDefaultAgentIds?: () => Promise<ReadonlySet<string>>;
  defaultModel: string;
  defaultTools: { mcpServers: string[]; autoApprove: string[] };
  getRuntimeConnections: () => Promise<RuntimeConnectionSummary[]>;
  /** No engine is chosen for the Assistant yet, and one still may be. */
  assistantEngineUndecided?: () => boolean;
  /** Looks for that engine now, or joins the look; it may end undecided. */
  settleAssistantEngine?: () => Promise<void>;
  /**
   * #3355: each configured connection's engine, from its record and Adapter
   * alone (`ConnectionService.listEngineConnectionIdentities`). Engine
   * attribution reads this rather than `getRuntimeConnections`, a total live
   * inspection that one failing Adapter or a slow probe turns into "no
   * engine for anyone". Readiness keeps reading the live inspection.
   */
  getEngineConnectionIdentities?: () => Promise<EngineConnectionIdentity[]>;
  /** Runtime generation guard; reads never rebuild the runtime as a side effect. */
  getAgentConfigurationRevision?: () => number | null;
  /** Test override for the bounded optional attribution on detail reads. */
  detailAttributionTimeoutMs?: number;
  logger: Logger;
  resolveAvailability?: (
    spec: AgentSpec,
  ) => ManagedAvailabilityDiagnosis | null;
  /** #6397: why a suspended or unmaintained Agent takes no work. */
  holdReason?: (slug: string) => string | undefined;
  /** Why a repeatedly-failed activation was abandoned, per slug. */
  getActivationFailure?: (
    slug: string,
  ) => { reason: string; at: string } | undefined;
  listProjectSlugs?: () => string[] | Promise<string[]>;
  /** The stored connections, for Agents with a saved shared Task list. */
  listProviderConnections?: IStorageAdapter['listProviderConnections'];
}

export function isExternalEngineConnection(
  connection: RuntimeConnectionSummary,
): boolean {
  return (
    connection.type === 'acp' ||
    (connection.engineId != null && connection.engineId !== 'station')
  );
}

export function isHonestlyAvailableConnectedAgent(
  spec: AgentSpec,
  runtimeConnectionsById: Map<string, RuntimeConnectionSummary>,
): boolean {
  const agentConnectionId = spec.execution?.agentConnectionId;
  if (!agentConnectionId) return false;
  const connection = runtimeConnectionsById.get(agentConnectionId);
  return Boolean(
    connection?.enabled &&
      (connection.status === 'ready' || connection.signInRefused) &&
      isExternalEngineConnection(connection),
  );
}

/**
 * The evidence levels whose default summary states what has been observed —
 * quoting it as an unavailability reason reads as a contradiction
 * ("Error: A live model or capability catalog is available.").
 */
function isObservationOnlyEvidenceLevel(
  level: ConnectionEvidenceLevel | undefined,
): boolean {
  return (
    level === 'catalog-ready' ||
    level === 'prerequisite-ready' ||
    level === 'smoke-passed'
  );
}

/**
 * Does a fresh passed smoke stand behind this summary? `smoke-passed` is the
 * one observation-only level whose observation is REAL proof of a chat turn,
 * so the unproven proof sentence would be false for it — the current status
 * speaks instead.
 */
function isProvenChatEvidence(connection: RuntimeConnectionSummary): boolean {
  return (
    connection.readinessLevel === 'smoke-passed' &&
    !connection.summaryNamesFailure
  );
}

/**
 * What a connected (ACP) engine's own check recorded names the command Station
 * ran, with its path, and may quote the program's last line. That belongs on
 * the engine's page, where `unavailableFix` leads: here one plain sentence
 * stands for it, whatever the check said and also when none has run yet.
 */
function connectedEngineNotReady(engine: string): string {
  return `${engine} isn\u2019t ready. Customize \u203a Engines says why, and can check it again.`;
}

/**
 * The refusal for a connection whose evidence has not proven a chat turn.
 * Station words the state of its built-in engines itself, so that is the
 * reason, alone: it already says what to do.
 */
function unprovenEngineRefusal(
  connection: RuntimeConnectionSummary,
  engine: string,
): string {
  if (connection.type === 'acp') return connectedEngineNotReady(engine);
  return (
    connection.stateReason?.trim() ||
    `${engine} has not completed a chat yet. Run its connection check in Customize \u203a Engines.`
  );
}

/**
 * Why this agent's engine cannot run it, in words a person can act on.
 *
 * archive#3742: every branch printed the connection ID — "Engine connection
 * 'e2e-nonexistent-engine' is not configured." went straight into the Agents
 * rail and the New Chat picker, where DESIGN's vocabulary rule says a
 * connection id is never a user noun. The connection carries the name its
 * owner gave it, so every branch that HAS the record uses it. The one branch
 * that does not — the record is missing, which is why that branch fires — says
 * what is true without naming the thing that is not there; the `fix` still
 * carries the id, which is what the repair route needs and what nobody reads.
 */
export function externalEngineUnavailable(
  id: string,
  runtimeConnectionsById: Map<string, RuntimeConnectionSummary>,
): { reason: string; fix: UnavailableFix } {
  const connection = runtimeConnectionsById.get(id);
  if (!connection) {
    return {
      reason: 'The engine this agent runs on is no longer connected.',
      fix: { kind: 'connection-broken', target: id },
    };
  }
  const engine = connection.name?.trim() || 'This agent\u2019s engine';
  if (!connection.enabled) {
    // #4515: an engine the managed policy does not allow reads as off; say
    // that the policy is why, as every engine refusal does.
    // The fix is `policy`: there is nothing a person can turn on, and the
    // execution-target resolver answers it with the managed refusal.
    const managed = managedEngineRefusalFor(connection.type);
    return managed
      ? { reason: managed.message, fix: { kind: 'policy', target: id } }
      : {
          reason: `${engine} is turned off.`,
          fix: { kind: 'engine-disabled', target: id },
        };
  }
  // A fresh passed smoke is real proof: neither its passing summary nor the
  // unproven sentence is truthful for a connection that is CURRENTLY
  // unavailable. Retain the current failure reason, with a status sentence
  // below when no concrete reason was recorded.
  if (connection.readinessReason && !isProvenChatEvidence(connection)) {
    return {
      // Replace only a summary that states what the level has observed. A
      // summary naming a failed smoke or check IS the reason; it travels
      // verbatim, decided by typed evidence — a level alone cannot tell the
      // two apart (a fresh failed smoke keeps catalog-ready).
      reason:
        isObservationOnlyEvidenceLevel(connection.readinessLevel) &&
        !connection.summaryNamesFailure
          ? unprovenEngineRefusal(connection, engine)
          : connection.readinessReason,
      fix: {
        kind:
          connection.status === 'missing_prerequisites'
            ? 'cli-missing'
            : 'connection-broken',
        target: id,
      },
    };
  }
  if (connection.status !== 'ready' && connection.stateReason) {
    return {
      reason:
        connection.type === 'acp'
          ? connectedEngineNotReady(engine)
          : connection.stateReason,
      fix: {
        kind:
          connection.status === 'missing_prerequisites'
            ? 'cli-missing'
            : 'connection-broken',
        target: id,
      },
    };
  }
  switch (connection.status) {
    case 'missing_prerequisites':
      return {
        reason: `${engine} is missing something it needs before it can run.`,
        fix: { kind: 'cli-missing', target: id },
      };
    case 'degraded':
      return {
        reason: `${engine} is only partly working.`,
        fix: { kind: 'connection-broken', target: id },
      };
    case 'error':
      return {
        reason: `${engine} failed its readiness check.`,
        fix: { kind: 'connection-broken', target: id },
      };
    case 'disconnected':
      return {
        reason: `${engine} is disconnected.`,
        fix: { kind: 'connection-broken', target: id },
      };
    case 'unavailable':
      return {
        reason: `${engine} is unavailable.`,
        fix: { kind: 'connection-broken', target: id },
      };
    case 'unprobed':
      return {
        reason: `${engine} has not been checked yet.`,
        fix: { kind: 'connection-broken', target: id },
      };
    default:
      // A status this function has no sentence for is still not an enum to
      // print at a person.
      return {
        reason: `${engine} is not ready.`,
        fix: { kind: 'connection-broken', target: id },
      };
  }
}
/**
 * How many stable-read attempts a catalog request makes before degrading, and
 * the pause between them. Reconciliation passes are sub-second, so two short
 * retries resolve ordinary drift; anything longer is the churn case that the
 * last-stable cache absorbs (archive#1574).
 */
const CATALOG_READ_ATTEMPTS = 3;
const CATALOG_RETRY_DELAY_MS = 150;

/**
 * The catalog's two READ dependencies, bound to the service that owns the
 * Station-identity projection.
 *
 * A named function rather than two inline lambdas in `runtime-routes.ts`
 * because this wiring is the whole of archive#3662 delta H3: point
 * `loadAgent` at `ConfigLoader.loadAgent` instead and every reader of
 * `/api/agents` — list, detail, and `/:slug/binding`, which is what
 * `station chat` classifies from — silently goes back to reading the file.
 * As a function it can be TESTED (delta-2 MEDIUM: the previous guard was a
 * string match on the wiring line, which a comment could satisfy while the
 * production call was rebound).
 */
export function agentCatalogReadSeam(agentService: {
  getAgent: (slug: string) => Promise<AgentSpec>;
  listAgents: (slugFilter?: string) => Promise<AgentMetadata[]>;
}): Pick<EnrichedAgentDeps, 'loadAgent' | 'listAgents'> {
  return {
    loadAgent: (slug) => agentService.getAgent(slug),
    listAgents: (slugFilter) => agentService.listAgents(slugFilter),
  };
}

/** Below the 25 seconds a start waits for an engine; the look has 12. */
const ASSISTANT_ENGINE_WAIT_MS = 20_000;

export function createEnrichedAgentRoutes(deps: EnrichedAgentDeps) {
  const app = new Hono();

  async function listMetadata(slugFilter?: string): Promise<AgentMetadata[]> {
    return deps.listAgents
      ? deps.listAgents(slugFilter)
      : Array.from(deps.agentMetadataMap.values());
  }

  async function defaultAgentIds(): Promise<ReadonlySet<string>> {
    return deps.getDefaultAgentIds?.() ?? new Set();
  }

  function defaultSpec(metadata: AgentMetadata): AgentSpec {
    const stationDefault = metadata.slug === 'station';
    return {
      name: metadata.name || metadata.slug,
      prompt: stationDefault
        ? (metadata.prompt ?? metadata.description ?? '')
        : '',
      description: metadata.description,
      ...(stationDefault
        ? { model: deps.defaultModel, tools: deps.defaultTools }
        : {}),
      execution: metadata.execution,
    };
  }

  function isActive(slug: string): boolean {
    // `station` is the public identity; the managed runtime retains an
    // explicit internal `default` binding until its implementation key can
    // be renamed independently.
    return (
      deps.activeAgents.has(slug) ||
      (slug === 'station' && deps.activeAgents.has('default'))
    );
  }

  function buildAgentPayload(
    metadata: AgentMetadata,
    spec: AgentSpec,
    runtimeConnectionsById: Map<string, RuntimeConnectionSummary>,
    engineIdentitiesById: ReadonlyMap<string, EngineConnectionIdentity>,
    knownProjectSlugs: ReadonlySet<string> | undefined,
    engineDefault: boolean,
  ): EnrichedAgentProjection {
    const agentConnectionId = spec.execution?.agentConnectionId;
    const connection = agentConnectionId
      ? runtimeConnectionsById.get(agentConnectionId)
      : undefined;
    // #3355: the engine comes from the static identity whenever it resolved,
    // so a live inspection that failed or timed out — for any Adapter, not
    // necessarily this Agent's — no longer erases it. Matched by exact
    // connection id; nothing here guesses an engine from a name.
    const identity = agentConnectionId
      ? engineIdentitiesById.get(agentConnectionId)
      : undefined;
    const unsupportedProfileCapabilities = unsupportedAgentProfileCapabilities(
      agentConnectionId,
      identity ?? connection,
    );
    const activationFailure = deps.getActivationFailure?.(metadata.slug);
    const ownership = knownProjectSlugs
      ? agentOwnershipFinding(spec.project, knownProjectSlugs)
      : undefined;
    return {
      slug: agentId(metadata.slug),
      ...(unsupportedProfileCapabilities
        ? { unsupportedProfileCapabilities }
        : {}),
      name: metadata.name,
      prompt: spec.prompt,
      description: spec.description,
      ...(metadata.plugin ? { plugin: metadata.plugin } : {}),
      model: spec.model,
      region: spec.region,
      guardrails: spec.guardrails,
      maxSteps: spec.maxSteps,
      icon: spec.icon,
      ...((engineDefault ||
        (agentConnectionId &&
          spec.provenance?.engineId === agentConnectionId)) &&
      identity?.icon
        ? { engineIcon: identity.icon }
        : {}),
      commands: spec.commands,
      toolsConfig: spec.tools,
      // #6067: the effective Station tools server, the default included.
      // Detail reads only, like the denial catalog: the list is an inventory.
      ...(metadata.slug === 'station'
        ? {}
        : { stationTools: agentStationToolsConfig(spec.tools) }),
      execution: spec.execution,
      ...(spec.delegation ? { delegation: spec.delegation } : {}),
      deniedCommandCatalog: delegationDeniedCommandCatalog(
        spec.delegation?.blockedTools,
      ),
      skills: spec.skills,
      skillBindings: spec.skillBindings,
      ...(spec.provenance ? { provenance: spec.provenance } : {}),
      ...(activationFailure ? { activationFailure } : {}),
      updatedAt: metadata.updatedAt,
      ...(engineDefault ? { engineDefault: true as const } : {}),
      ...(spec.project !== undefined ? { project: spec.project } : {}),
      ...(spec.audience ? { audience: spec.audience } : {}),
      ...(ownership ? { ownership: { findings: [ownership] } } : {}),
      ...(connection
        ? {
            engineId: identity?.engineId ?? connection.engineId,
            engineDisplayName: connection.name,
            ...(connection.type
              ? { engineConnectionType: connection.type }
              : {}),
          }
        : identity
          ? // The live read is unavailable, so there is no display name or
            // readiness to project — only the engine, which is static.
            {
              engineId: identity.engineId,
              engineConnectionType: identity.type,
            }
          : // archive#3662 review HIGH-3: only when this Agent really is on
            // Station's own engine. The fallback used to assert it from the
            // SLUG alone, so a home whose built-in engine is Codex still had
            // the detail read chip it "Station" whenever connection
            // attribution was unavailable (the detail path bounds it) — the
            // execution binding said codex and the label said otherwise.
            isStationAgentIdentity(metadata.slug) &&
              !spec.execution?.agentConnectionId
            ? {
                engineId: engineId('station'),
                engineDisplayName:
                  engineDisplayLabel(engineId('station')) ?? 'station',
              }
            : {}),
    };
  }

  async function safeRuntimeConnections(
    timeoutMs?: number,
  ): Promise<RuntimeConnectionSummary[] | null> {
    try {
      if (timeoutMs === undefined) return await deps.getRuntimeConnections();
      return await new Promise<RuntimeConnectionSummary[] | null>(
        (resolve, reject) => {
          const timer = setTimeout(() => {
            deps.logger.warn(
              'Runtime connection attribution timed out; continuing without it',
              { timeoutMs },
            );
            // A detail read deliberately bounds optional engine attribution so
            // the UI stays responsive during host discovery. `[]` remains an
            // authoritative empty catalog; `null` means attribution could not
            // be obtained. Treating both alike made configured external
            // engines appear "not configured" and blocked foreground chat.
            resolve(null);
          }, timeoutMs);
          deps.getRuntimeConnections().then(
            (connections) => {
              clearTimeout(timer);
              resolve(connections);
            },
            (error: unknown) => {
              clearTimeout(timer);
              reject(error);
            },
          );
        },
      );
    } catch (error: unknown) {
      deps.logger.warn(
        'Failed to fetch runtime connections for Agent attribution; continuing without it',
        { error: errorMessage(error) },
      );
      return null;
    }
  }

  /**
   * The static engine identities by connection id, or `null` when they could
   * not be read (which leaves the live read as the only source, as before).
   */
  async function safeEngineIdentities(): Promise<Map<
    string,
    EngineConnectionIdentity
  > | null> {
    if (!deps.getEngineConnectionIdentities) return null;
    try {
      return new Map(
        (await deps.getEngineConnectionIdentities()).map((identity) => [
          identity.id,
          identity,
        ]),
      );
    } catch (error: unknown) {
      deps.logger.warn(
        'Failed to read engine identities for Agent attribution; continuing with the live read',
        { error: errorMessage(error) },
      );
      return null;
    }
  }

  async function safeProjectSlugs(): Promise<Set<string> | undefined> {
    if (!deps.listProjectSlugs) return undefined;
    try {
      return new Set(await deps.listProjectSlugs());
    } catch (error: unknown) {
      deps.logger.warn(
        'Failed to fetch project slugs for Agent ownership attribution; continuing without orphan marking',
        { error: errorMessage(error) },
      );
      return undefined;
    }
  }

  async function resolvePayload(
    metadata: AgentMetadata,
    defaults: ReadonlySet<string>,
    runtimeConnectionsById: Map<string, RuntimeConnectionSummary>,
    engineIdentitiesById: ReadonlyMap<string, EngineConnectionIdentity>,
    knownProjectSlugs: ReadonlySet<string> | undefined,
    runtimeConfigurationCurrent: boolean,
    runtimeConnectionAttributionAvailable: boolean,
  ) {
    const registryDefault = defaults.has(metadata.slug);
    let engineDefault = false;
    let spec: AgentSpec;
    try {
      spec = await deps.loadAgent(metadata.slug);
    } catch (error: unknown) {
      if (!registryDefault) {
        deps.logger.warn('Agent spec not found, skipping', {
          agent: metadata.slug,
          error,
        });
        return null;
      }
      engineDefault = true;
      spec = defaultSpec(metadata);
    }

    // No Station-identity overlay here. `deps.loadAgent` IS
    // `AgentService.getAgent` and `deps.listAgents` IS
    // `AgentService.listAgents`, and both already carry the projection
    // (archive#3662 delta H3): for the reserved Station identity the RUNTIME
    // owns the engine binding, not the file. This route applied that overlay
    // itself in round 1, which is precisely what left `/:slug/binding` and the
    // save-response validation reading the raw record.

    const connection = spec.execution?.agentConnectionId
      ? runtimeConnectionsById.get(spec.execution.agentConnectionId)
      : undefined;
    const payload = {
      ...(connection?.enabled && connection.routeFailures?.length
        ? { routeFailures: connection.routeFailures }
        : {}),
      ...(connection?.enabled && connection.signInRefused
        ? {
            signInExpired: {
              engineConnectionId: connection.id,
              reason: `${connection.name}\u2019s sign-in has expired.`,
            },
          }
        : {}),
      ...buildAgentPayload(
        metadata,
        spec,
        runtimeConnectionsById,
        engineIdentitiesById,
        knownProjectSlugs,
        engineDefault,
      ),
      executionDefault: registryDefault,
      ...(!engineDefault
        ? {
            definitionFingerprint: agentDefinitionFingerprint(
              spec,
              metadata.slug,
            ),
            profileCapabilities: agentProfileCapabilities(spec, metadata.slug),
          }
        : {}),
    };
    const sessionAgentUnavailableReason = sessionAgentStartUnavailableReason({
      agentSlug: metadata.slug,
      // A successfully loaded authored spec and the narrow runtime-owned
      // Station identity are exactly the two sources the session resolver
      // can enrich. Registry connection aliases have neither.
      hasResolvedAgent: !engineDefault || metadata.slug === 'station',
      // archive#3027: symmetric across every engine default. Honest for an
      // existing alias-bound conversation too — enabling the engine creates
      // an authored Agent for NEW chats; it does not resurrect this thread.
      unresolvedReason: `Agent '${metadata.slug}' has no authored Agent definition, so Station cannot start new sessions or continue existing conversations with it. Enable this engine by creating an Agent for it — new chats will run as that Agent; existing conversations stay readable.`,
    });
    if (!runtimeConfigurationCurrent) {
      // Only reachable after every in-route retry found the runtime mid-change
      // AND no previously stable catalog exists to serve instead (archive#1574). The
      // copy must not promise a retry the caller would have to perform: the
      // route already retried, and it keeps retrying on subsequent requests.
      return {
        ...payload,
        available: false,
        unavailableReason: CATALOG_REFRESHING_REASON,
        unavailableFix: { kind: 'none' },
      };
    }
    // Detail attribution is intentionally time-bounded. An unavailable
    // attribution read cannot honestly negate a persisted external binding;
    // the execution resolver will perform its authoritative connection read
    // before starting a session.
    if (
      !runtimeConnectionAttributionAvailable &&
      spec.execution?.agentConnectionId
    ) {
      return payload;
    }
    const held = deps.holdReason?.(metadata.slug);
    if (held)
      return {
        ...payload,
        available: false,
        unavailableReason: held,
        unavailableFix: { kind: 'agent-configuration' },
      };
    // Neither usable nor unavailable: nobody has answered for it yet. A row
    // that is loaded and running needs no answer.
    const unconfirmed =
      isStationAgentIdentity(metadata.slug) && deps.assistantEngineUndecided?.()
        ? 'checking'
        : connection?.enabled && !isActive(metadata.slug)
          ? connection.readiness
          : undefined;
    if (unconfirmed) return { ...payload, readiness: unconfirmed };
    if (sessionAgentUnavailableReason) {
      // The missing-authored-Agent refusal is independent of connection
      // health, but its repair is not: a ready engine can be materialized,
      // while a disabled, missing, or broken engine must be repaired first.
      // Project the connection's observed state rather than labelling every
      // alias "engine disabled" from the refusal prose.
      const unavailableConnection =
        spec.execution?.agentConnectionId &&
        runtimeConnectionAttributionAvailable &&
        (!connection?.enabled || connection.status !== 'ready')
          ? externalEngineUnavailable(
              spec.execution.agentConnectionId,
              runtimeConnectionsById,
            )
          : undefined;
      const unavailableConnectionFix = unavailableConnection?.fix;
      return {
        ...payload,
        available: false,
        // #6095: an engine the managed policy does not allow cannot be
        // enabled, so the refusal is the organization's sentence, not the
        // enable hint. The execution-target resolver answers `policy` with
        // this reason as its managed 403.
        unavailableReason:
          unavailableConnection?.fix.kind === 'policy'
            ? unavailableConnection.reason
            : sessionAgentUnavailableReason,
        unavailableFix: unavailableConnectionFix ?? {
          // A usable connection with no authored Agent is the one state
          // where Enable is truthful. `enable` below is the stricter
          // machine-readable authorization for materialization.
          kind: 'engine-disabled',
          ...(connection ? { target: connection.id } : {}),
        },
        // archive#3027: the machine-readable remedy for exactly this refusal.
        // Only an engine-default alias whose bound connection is USABLE is
        // enableable — a dead/degraded connection would make the created
        // Agent equally unstartable, so `enable` would overclaim. Strict
        // 'ready' deliberately mirrors isHonestlyAvailableConnectedAgent's
        // readiness bar (which excludes 'degraded'). An authored Agent that
        // is unavailable for other reasons must never carry it.
        ...(engineDefault &&
        metadata.slug !== 'station' &&
        connection?.enabled &&
        connection.status === 'ready'
          ? { enable: { engineConnectionId: connection.id } }
          : {}),
      };
    }
    if (
      isActive(metadata.slug) ||
      isHonestlyAvailableConnectedAgent(spec, runtimeConnectionsById)
    ) {
      return payload;
    }
    // What kept it from loading comes first: what follows looks at the
    // engine and the model only.
    if (payload.activationFailure)
      return {
        ...payload,
        available: false,
        unavailableReason: payload.activationFailure.reason,
        unavailableFix: {
          kind:
            metadata.slug === 'station'
              ? 'model-connection'
              : 'agent-configuration',
        },
      };
    const externalConnectionUnavailable =
      runtimeConnectionAttributionAvailable &&
      spec.execution?.agentConnectionId &&
      spec.execution.agentConnectionId !== 'default'
        ? externalEngineUnavailable(
            spec.execution.agentConnectionId,
            runtimeConnectionsById,
          )
        : null;
    const diagnosis =
      externalConnectionUnavailable ?? deps.resolveAvailability?.(spec);
    return {
      ...payload,
      available: false,
      unavailableReason:
        diagnosis &&
        'code' in diagnosis &&
        diagnosis.code === MODEL_PROVIDER_AMBIGUOUS_CODE
          ? MODEL_PROVIDER_AMBIGUOUS_SENTENCE
          : (diagnosis?.reason ?? 'Agent is not currently launchable.'),
      unavailableFix: externalConnectionUnavailable?.fix ?? {
        kind: spec.execution?.agentConnectionId
          ? 'agent-configuration'
          : 'model-connection',
        ...(diagnosis && 'code' in diagnosis && diagnosis.code
          ? { code: diagnosis.code }
          : {}),
      },
    };
  }

  type CatalogEntry = NonNullable<Awaited<ReturnType<typeof resolvePayload>>>;

  /**
   * Name the duplicates. Two authored Agents can legitimately bind one engine
   * — a legacy Enable row beside a hand-made one, say — and Station never
   * deletes a user's file to resolve that. But the catalog rendered them as
   * two indistinguishable rows for one engine, and nothing said which one the
   * seeding path adopted.
   *
   * The canonical row is chosen by `selectEngineAgentAdoption`, the SAME
   * function `materializeEngineAgent` decides with, fed the same fields — so
   * the marker cannot disagree with the adoption. (This is why `provenance`
   * is carried on the projection: tier 1 needs it, and a second, weaker
   * derivation here would eventually contradict the first.)
   *
   * Full-list reads only: this is a statement about a SET, and a slug-filtered
   * read has no set to compare against. A detail pane that guessed from one
   * row would be asserting something it cannot see.
   */
  function markSecondaryBindings(agents: CatalogEntry[]): CatalogEntry[] {
    const byConnection = new Map<string, CatalogEntry[]>();
    for (const agent of agents) {
      const connectionId = agent.execution?.agentConnectionId;
      if (!connectionId) continue;
      const group = byConnection.get(connectionId);
      if (group) group.push(agent);
      else byConnection.set(connectionId, [agent]);
    }
    const secondary = new Map<string, string>();
    for (const [connectionId, group] of byConnection) {
      if (group.length < 2) continue;
      const displayName =
        group.find((agent) => agent.engineDisplayName)?.engineDisplayName ??
        connectionId;
      const { alsoBound } = selectEngineAgentAdoption(group, {
        id: connectionId,
        connectionId,
        displayName,
      });
      for (const agent of alsoBound) secondary.set(agent.slug, displayName);
    }
    if (secondary.size === 0) return agents;
    return agents.map((agent) => {
      const engineDisplayName = secondary.get(agent.slug);
      return engineDisplayName
        ? { ...agent, secondaryEngineBinding: { engineDisplayName } }
        : agent;
    });
  }

  /**
   * The most recent full catalog produced under a stable runtime generation.
   * Served (flagged, with its capture time) when the runtime stays
   * mid-reconciliation past the in-route retries: a moment-stale catalog
   * keeps chat startable, where the old behavior marked every agent
   * unavailable with a retry the route never performed (archive#1574). Only the
   * full-list read writes it (a slug-filtered read is a partial catalog),
   * a monotonic revision guard keeps a delayed older read from clobbering a
   * fresher snapshot, and entries past the max age degrade honestly instead
   * of masking a lasting configuration change.
   */
  let lastStableCatalog: {
    agents: CatalogEntry[];
    revision: number | null;
    capturedAtMs: number;
  } | null = null;
  const CATALOG_CACHE_MAX_AGE_MS = 5 * 60_000;

  async function readCatalogOnce(options: {
    attributionTimeoutMs?: number;
    slugFilter?: string;
  }): Promise<{
    agents: CatalogEntry[];
    stable: boolean;
    revision: number | null;
    /**
     * Whether the requested slug exists in metadata at all — distinct from
     * `agents.length`: a present slug whose spec load failed transiently
     * still deserves the retry loop, an absent slug never will.
     */
    slugKnown: boolean;
  }> {
    const expectedRuntimeConfigurationRevision =
      deps.getAgentConfigurationRevision?.() ?? null;
    const [
      metadata,
      defaults,
      runtimeConns,
      engineIdentities,
      knownProjectSlugs,
    ] = await Promise.all([
      listMetadata(options.slugFilter),
      defaultAgentIds(),
      safeRuntimeConnections(options.attributionTimeoutMs),
      safeEngineIdentities(),
      safeProjectSlugs(),
    ]);
    const engineIdentitiesById: ReadonlyMap<string, EngineConnectionIdentity> =
      engineIdentities ?? new Map();
    const runtimeConnectionAttributionAvailable = runtimeConns !== null;
    const runtimeConnectionsById = new Map(
      (runtimeConns ?? []).map((connection) => [connection.id, connection]),
    );
    const stable = deps.getAgentConfigurationRevision
      ? expectedRuntimeConfigurationRevision !== null &&
        deps.getAgentConfigurationRevision() ===
          expectedRuntimeConfigurationRevision
      : true;
    const selected =
      options.slugFilter === undefined
        ? metadata
        : metadata.filter((agent) => agent.slug === options.slugFilter);
    const agents = (
      await Promise.all(
        selected.map((agent) =>
          resolvePayload(
            agent,
            defaults,
            runtimeConnectionsById,
            engineIdentitiesById,
            knownProjectSlugs,
            stable,
            runtimeConnectionAttributionAvailable,
          ),
        ),
      )
    ).filter((agent): agent is CatalogEntry => agent !== null);
    return {
      agents:
        options.slugFilter === undefined
          ? markSecondaryBindings(agents)
          : agents,
      stable,
      revision: expectedRuntimeConfigurationRevision,
      slugKnown: options.slugFilter === undefined || selected.length > 0,
    };
  }

  /**
   * Say why a saved shared Task list can't be served. Decided for the response,
   * not the cached catalog, because it follows the connections. One read serves
   * every Agent, and only when one has a list. An unreadable file must not hide
   * the catalog, which is also how an operator turns the list off.
   */
  function withSharedRequestIssues(agents: CatalogEntry[]): CatalogEntry[] {
    if (
      !deps.listProviderConnections ||
      !agents.some((agent) => agent.execution?.sharedTurns)
    )
      return agents;
    let connections: ReturnType<
      IStorageAdapter['listProviderConnections']
    > | null = null;
    try {
      connections = deps.listProviderConnections();
    } catch (error: unknown) {
      deps.logger.warn('Failed to read connections for shared Task models', {
        error: errorMessage(error),
      });
    }
    return agents.map((agent) => {
      const issue = sharedRequestsIssue(connections, {
        name: agent.name,
        prompt: agent.prompt ?? '',
        execution: agent.execution,
      });
      return issue ? { ...agent, sharedRequestsIssue: issue } : agent;
    });
  }

  function cacheEntriesFor(slugFilter?: string): CatalogEntry[] | null {
    if (!lastStableCatalog) return null;
    if (Date.now() - lastStableCatalog.capturedAtMs > CATALOG_CACHE_MAX_AGE_MS)
      return null;
    if (slugFilter === undefined) return lastStableCatalog.agents;
    const entry = lastStableCatalog.agents.find(
      (agent) => agent.slug === slugFilter,
    );
    return entry ? [entry] : null;
  }

  async function readCatalogWithRetry(options: {
    attributionTimeoutMs?: number;
    slugFilter?: string;
  }): Promise<{
    agents: CatalogEntry[];
    stable: boolean;
    servedFromCache: boolean;
    catalogAsOf?: string;
  }> {
    let read = await readCatalogOnce(options);
    for (
      let attempt = 1;
      !read.stable &&
      // A slug the metadata does not even list cannot appear by retrying —
      // but a listed slug whose spec load failed transiently keeps its
      // retries (that is precisely the mid-write case worth riding out).
      read.slugKnown &&
      (options.slugFilter === undefined || read.agents.length === 0) &&
      attempt < CATALOG_READ_ATTEMPTS;
      attempt += 1
    ) {
      await sleep(CATALOG_RETRY_DELAY_MS);
      read = await readCatalogOnce(options);
    }
    if (read.stable) {
      if (
        options.slugFilter === undefined &&
        (lastStableCatalog === null ||
          lastStableCatalog.revision === null ||
          read.revision === null ||
          read.revision >= lastStableCatalog.revision)
      ) {
        lastStableCatalog = {
          agents: read.agents,
          revision: read.revision,
          capturedAtMs: Date.now(),
        };
      }
      return { ...read, servedFromCache: false };
    }
    // The full catalog is a runtime picker surface: keeping its last stable
    // availability during reconciliation preserves startability. A slug
    // detail is also the Agent editor's authoring read, so serving its stale
    // cached spec after a successful write would erase the just-persisted
    // fields on reload. Return the current persisted detail with an explicit
    // reconciling state instead.
    const cached = options.slugFilter === undefined ? cacheEntriesFor() : null;
    if (cached && lastStableCatalog) {
      deps.logger.warn(
        'Agent catalog unstable after retries; serving the last stable catalog',
      );
      return {
        agents: cached,
        stable: false,
        servedFromCache: true,
        // No fallback here: reporting a stale response as "as of now" would
        // be the exact lie this field exists to prevent.
        catalogAsOf: new Date(lastStableCatalog.capturedAtMs).toISOString(),
      };
    }
    return { ...read, servedFromCache: false };
  }

  app.get('/', async (c) => {
    try {
      const { agents, stable, catalogAsOf } = await readCatalogWithRetry({});
      // The catalog is an inventory surface, not a policy dump. The complete
      // delegated-child denial catalog remains on GET /:slug, where the user
      // explicitly asks for one Agent's details. Keeping it out of every list
      // row also avoids implying these patterns are tools the Agent owns.
      const catalogAgents = withSharedRequestIssues(agents).map(
        ({
          deniedCommandCatalog: _denials,
          stationTools: _stationTools,
          ...agent
        }) => agent,
      );
      return c.json({
        success: true,
        data: catalogAgents,
        // Additive fields (typed on the SDK envelope): a mid-refresh catalog
        // names its state and, when served from cache, its capture time.
        ...(stable ? {} : { catalogState: 'reconciling' as const }),
        ...(catalogAsOf ? { catalogAsOf } : {}),
      });
    } catch (error: unknown) {
      deps.logger.error('Failed to fetch agents', {
        error: errorMessage(error),
      });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/:slug', async (c) => {
    const slug = param(c, 'slug');
    try {
      // Until its engine is found the Assistant only stands on a stopgap, so a
      // start on it waits for the look.
      if (
        c.req.header(READ_FOR_START_HEADER) !== undefined &&
        isStationAgentIdentity(slug) &&
        deps.assistantEngineUndecided?.()
      ) {
        const left = remainingStartMs(
          startDeadline(c.req.header(START_REMAINING_HEADER)),
        );
        if (left) {
          const waited = new AbortController();
          try {
            await Promise.race([
              deps.settleAssistantEngine?.(),
              sleep(
                Math.min(ASSISTANT_ENGINE_WAIT_MS, left),
                AbortSignal.any([waited.signal, c.req.raw.signal]),
              ),
            ]);
          } finally {
            waited.abort();
          }
        }
      }
      const { agents, stable, catalogAsOf } = await readCatalogWithRetry({
        attributionTimeoutMs: deps.detailAttributionTimeoutMs ?? 1_000,
        slugFilter: slug,
      });
      const payload = withSharedRequestIssues(agents).find(
        (agent) => agent.slug === slug,
      );
      if (!payload) {
        return c.json({ success: false, error: 'Agent not found' }, 404);
      }
      return c.json({
        success: true,
        data: payload,
        ...(stable ? {} : { catalogState: 'reconciling' as const }),
        ...(catalogAsOf ? { catalogAsOf } : {}),
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/:slug/binding', async (c) => {
    const slug = param(c, 'slug');
    try {
      const [metadata, defaults] = await Promise.all([
        listMetadata(slug),
        defaultAgentIds(),
      ]);
      const selected = metadata.find((agent) => agent.slug === slug);
      if (!selected) {
        return c.json({ success: false, error: 'Agent not found' }, 404);
      }
      // archive#3662 delta M2: both branches now carry the Station-identity
      // projection — `listMetadata`/`loadAgent` are the service's, so this
      // endpoint can no longer answer with a binding the identity cannot have
      // (or "unbound" while the runtime runs it on Codex). `station chat`
      // picks its managed-vs-external session read model from this answer.
      const spec = defaults.has(slug)
        ? defaultSpec(selected)
        : await deps.loadAgent(slug);
      const agentConnectionId = spec.execution?.agentConnectionId;
      let engineId: EngineId | undefined;
      if (agentConnectionId) {
        // #3355: the static identity answers without a live inspection; the
        // live read remains only for a runtime that cannot supply one.
        const identities = await safeEngineIdentities();
        if (identities) {
          engineId = identities.get(agentConnectionId)?.engineId;
        } else {
          const connections = await safeRuntimeConnections();
          engineId = connections?.find(
            (connection) => connection.id === agentConnectionId,
          )?.engineId;
        }
      }
      return c.json({
        success: true,
        data: {
          ...(agentConnectionId ? { agentConnectionId } : {}),
          ...(engineId ? { engineId } : {}),
        },
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
