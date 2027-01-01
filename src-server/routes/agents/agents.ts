/**
 * Agent Routes - CRUD operations for agents
 */

import { isDeepStrictEqual } from 'node:util';
import type { AgentSpec, AgentTools } from '@kontourai/station-contracts/agent';
import {
  type AgentEngineValidationFinding,
  type AuthoredCapabilityFlags,
  agentEngineValidationFindings,
} from '@kontourai/station-contracts/agent-validation';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import {
  type AgentOwnershipFinding,
  agentOwnershipFinding,
} from '@kontourai/station-contracts/project-reference-integrity';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import { isStationFlagsOnlyToolsUpdate } from '../../domain/config-loader-agents.js';
import { isExternalEngineBoundAgent } from '../../runtime/agents/agent-engine-classification.js';
import type { AgentConfigurationMutationRunner } from '../../runtime/types.js';
import { managedCeilingRefuses } from '../../security/managed-approval-ceiling.js';
import { agentAttributableRequest } from '../../security/person-authorship.js';
import {
  type AgentService,
  StationEngineIsAppSettingError,
} from '../../services/agents/agent-service.js';
import type { SkillService } from '../../services/agents/skill-service.js';
import {
  acceptSubmittedStationTools,
  STATION_TOOLS_PERSON_REQUIRED_MESSAGE,
  StationToolsPersonRequired,
  stationToolsWriteNotByPerson,
} from '../../services/agents/station-tools-server.js';
import { effectiveDefaultPosture } from '../../services/orchestration/approval-posture.js';
import {
  type AgentToolSourceIntent,
  ToolLibraryRefusal,
} from '../../services/plugins/tool-library-service.js';
import { agentOps } from '../../telemetry/metrics.js';
import {
  managedApprovalCeilingRefusal,
  refuseUngrantedFullAccess,
} from '../orchestration/approval-authority.js';
import {
  agentCreateSchema,
  agentMaterializeEngineSchema,
  agentUpdateSchema,
  errorMessage,
  getBody,
  param,
  validate,
} from '../schemas/schemas.js';
import {
  type ConfigurationMutationResult,
  captureConfigurationMutation,
  configurationActivationPayload,
  configurationMutationStatus,
} from '../system/configuration-activation.js';
import type { RuntimeConnectionSummary } from './enriched-agents.js';
import {
  prepareSharedModelChange,
  type SharedModelEditPorts,
  sharedModelChange,
} from './shared-task-models.js';

function bindSkills(
  input: Pick<AgentSpec, 'skills' | 'skillBindings'>,
  skillService: SkillService,
  previous?: AgentSpec,
): string | null {
  const { skills, skillBindings } = input;
  if (!skills)
    return skillBindings ? 'Include the skill list with its sources.' : null;
  if (new Set(skills).size !== skills.length)
    return 'Each skill can be selected once.';
  if (!skills.length) {
    delete input.skillBindings;
    return null;
  }
  // A saved pin may currently be missing. A copy must carry it unchanged,
  // even when another source now claims that name.
  const installed = new Map(
    skillService.listSkills().map((s) => [s.name, s.sourceId]),
  );
  const sources: Record<string, string> = Object.create(null);
  const unknown: string[] = [];
  for (const name of skills) {
    const source =
      skillBindings && Object.hasOwn(skillBindings.sources, name)
        ? skillBindings.sources[name]
        : previous?.skillBindings &&
            previous.skills?.includes(name) &&
            Object.hasOwn(previous.skillBindings.sources, name)
          ? previous.skillBindings.sources[name]
          : installed.get(name);
    if (source) sources[name] = source;
    else unknown.push(name);
  }
  if (unknown.length) return `Unknown skills: ${unknown.join(', ')}`;
  const retainedMode = isDeepStrictEqual(previous?.skills, skills)
    ? previous?.skillBindings?.mode
    : undefined;
  input.skillBindings = {
    mode: skillBindings?.mode ?? retainedMode ?? 'selected',
    sources,
  };
  return null;
}

const editorIntent = z
  .object({
    expectedSharedTurns: z.record(z.unknown()).optional(),
    sharedTaskModels: sharedModelChange.optional(),
    expectedTools: z.record(z.unknown()).nullable().optional(),
    sourceReview: z.record(z.string().uuid()).optional(),
    sourceConsent: z.record(z.string().uuid()).optional(),
  })
  .strict();

/** Carries the refusal out of the serialized mutation without writing. */
class AgentWriteRefused extends Error {
  constructor(readonly response: Response) {
    super('Agent write refused');
  }
}

/** Compare again under the file lock, including when the editor saw no policy. */
function sharedPolicyCheck(
  c: Context,
  expected: Record<string, unknown> | undefined,
  submitted: AgentSpec['execution'] | null,
) {
  return (current: AgentSpec['execution']) => {
    if (
      isDeepStrictEqual(expected, current?.sharedTurns) &&
      isDeepStrictEqual(expected, submitted?.sharedTurns) &&
      (!expected ||
        (submitted?.modelConnectionId === current?.modelConnectionId &&
          submitted?.agentConnectionId === current?.agentConnectionId &&
          submitted?.modelId === current?.modelId))
    )
      return;
    throw new AgentWriteRefused(
      c.json(
        {
          success: false,
          persisted: false,
          error: 'Shared model access changed. Reload the agent before saving.',
        },
        409,
      ),
    );
  };
}

export type AgentToolReview = (
  c: Context,
  previous: AgentSpec | undefined,
  candidate: Pick<AgentSpec, 'execution' | 'name' | 'project'> & {
    tools: AgentTools;
  },
  intent?: AgentToolSourceIntent,
  revalidate?: boolean,
  unchangedToolAgent?: string,
) => Promise<AgentTools>;

export function createAgentRoutes(
  agentService: AgentService,
  skillService: SkillService,
  applyAgentConfigurationMutation: AgentConfigurationMutationRunner,
  getVoltAgent: () => { getAgents(): any[] | Promise<any[]> } | undefined,
  /**
   * Returns the reason a persisted agent spec is not launchable (the model
   * resolution error), or `null` when it resolves. Threaded from the runtime
   * so `GET /` can surface store-only agents with a concrete
   * `unavailableReason` and `POST /` can attach a non-blocking warning, both
   * without changing model-resolution semantics (#chat). Optional so unit
   * tests can omit it; when absent, store-only agents fall back to a generic
   * unavailable reason.
   */
  resolveAgentAvailability?: (spec: AgentSpec) => string | null,
  /**
   * Station#975 (unification) D-3: fetches the current runtime
   * (agent-engine) connections so POST/PUT can compute
   * `validation.findings` — capability surfaces the saved spec authors
   * that its bound engine cannot deliver (the same pure
   * `agentEngineValidationFindings` the editor uses, so the messages are
   * byte-identical). Optional so unit tests can omit it; when absent, the
   * response omits `validation` entirely (this feature was never asked
   * for). When it IS provided but the fetch rejects or doesn't settle
   * within the bound below, the response is additively honest about that
   * rather than silently indistinguishable from "nothing undeliverable":
   * `validation: { findings: [], degraded: true }` — `findings: []` here
   * means "unknown", not "verified clean". `validation` is omitted only
   * when the fetch actually succeeded and found nothing undeliverable.
   * Never a 500 or a stalled save either way — attribution is a
   * nice-to-have on top of an already-saved agent, matching
   * `enriched-agents.ts`'s `safeRuntimeConnections` fail-open discipline.
   * The timeout matters specifically here (unlike the GET list route):
   * `listRuntimeConnections()` can do live host discovery, and this
   * dependency now sits on the POST/PUT hot path — a slow or wedged probe
   * must never hold the actual agent-save response hostage. The
   * underlying fetch is also single-flighted (see
   * `sharedRuntimeConnectionsFetch` below): concurrent/back-to-back saves
   * while one discovery call is already in flight reuse it instead of
   * each starting their own, so a wedged probe can't accumulate duplicate
   * wedged work under repeated saves.
   */
  getRuntimeConnections?: () => Promise<RuntimeConnectionSummary[]>,
  /**
   * §3.3 orphan visibility (archive#1004, unification slice 7): known
   * project slugs, used to append an ownership finding to a save response
   * when the saved spec's `project` names a nonexistent project (the A1
   * preserved-orphan case — save-time already allowed it; this surfaces
   * it). Optional so unit tests can omit it; fail-open on a fetch failure
   * (same discipline as `getRuntimeConnections` above) — never a 500, the
   * finding is simply omitted.
   */
  getProjectSlugs?: () => string[] | Promise<string[]>,
  /**
   * #2377 slice C1: this Station's default approval posture
   * (`AppConfig.defaultApprovalMode`), read per write. An Agent with no
   * default of its own falls through to it, so a write that leaves the
   * Agent's effective default at `never` needs the full-access grant. Absent
   * (unit compositions): no Station layer. A read that throws counts as
   * `never`.
   */
  resolveStationDefaultApprovalMode?: () => Promise<unknown>,
  reviewAgentTools?: AgentToolReview,
  sharedModels?: SharedModelEditPorts,
) {
  const app = new Hono();

  const VALIDATION_FINDINGS_TIMEOUT_MS = 2_000;

  // Single-flight state for the raw (un-raced) `getRuntimeConnections()`
  // call — module-instance-scoped (one per `createAgentRoutes(...)` app),
  // not per-request, so overlapping requests share it.
  let inFlightConnectionsFetch: Promise<RuntimeConnectionSummary[]> | null =
    null;

  function sharedRuntimeConnectionsFetch(): Promise<
    RuntimeConnectionSummary[]
  > {
    if (!inFlightConnectionsFetch) {
      // Non-null: only called from computeValidationOutcome, which already
      // checked getRuntimeConnections truthy before calling this.
      const fetchPromise = getRuntimeConnections!();
      inFlightConnectionsFetch = fetchPromise;
      // Always clears (fulfilled or rejected), so the NEXT save after this
      // one settles starts a fresh fetch rather than reusing a stale
      // result forever. Also swallows a rejection here so it's never
      // "unhandled" even if every racing caller already moved on via the
      // timeout branch below.
      fetchPromise
        .catch(() => {})
        .finally(() => {
          if (inFlightConnectionsFetch === fetchPromise) {
            inFlightConnectionsFetch = null;
          }
        });
    }
    return inFlightConnectionsFetch;
  }

  type ValidationOutcome =
    | { kind: 'omit' }
    | { kind: 'findings'; findings: AgentEngineValidationFinding[] }
    | { kind: 'degraded' };

  async function computeValidationOutcome(
    spec: AgentSpec,
  ): Promise<ValidationOutcome> {
    if (!getRuntimeConnections) return { kind: 'omit' };
    let connections: RuntimeConnectionSummary[] | null;
    try {
      connections = await Promise.race([
        sharedRuntimeConnectionsFetch(),
        new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), VALIDATION_FINDINGS_TIMEOUT_MS),
        ),
      ]);
    } catch {
      connections = null;
    }
    if (!connections) {
      return { kind: 'degraded' };
    }
    const agentConnectionId = spec.execution?.agentConnectionId;
    const connection = agentConnectionId
      ? connections.find((entry) => entry.id === agentConnectionId)
      : undefined;
    // A matched runtime connection without its canonical engine identity is
    // not a usable capability subject. Its display name is user-facing
    // metadata, never authority to borrow a vendor matrix from; report the
    // optional validation as unknown instead of inventing that authority.
    if (connection && !connection.engineId) {
      return { kind: 'degraded' };
    }
    const matrix = resolveEngineCapabilityMatrix(agentConnectionId, connection);
    const authored: AuthoredCapabilityFlags = {
      prompt: !!spec.prompt?.trim(),
      skills: !!spec.skills && spec.skills.length > 0,
      tools: !!spec.tools?.mcpServers && spec.tools.mcpServers.length > 0,
      commands: !!spec.commands && Object.keys(spec.commands).length > 0,
    };
    const engineDisplayName = connection?.name || matrix.engineId;
    const findings = agentEngineValidationFindings(
      matrix,
      authored,
      engineDisplayName,
    );
    return findings.length > 0
      ? { kind: 'findings', findings }
      : { kind: 'omit' };
  }

  /**
   * §3.3 orphan visibility fail-open: `undefined` means "unknown — omit the
   * finding", distinct from a real, empty project catalog (`[]`, which
   * would legitimately orphan-mark every owned agent). Same
   * degrade-never-hide discipline as `enriched-agents.ts`'s
   * `safeProjectSlugs`.
   */
  async function safeProjectSlugsForSave(): Promise<Set<string> | undefined> {
    if (!getProjectSlugs) return undefined;
    try {
      return new Set(await getProjectSlugs());
    } catch {
      return undefined;
    }
  }

  async function computeOwnershipFinding(
    spec: AgentSpec,
  ): Promise<AgentOwnershipFinding | undefined> {
    const knownProjectSlugs = await safeProjectSlugsForSave();
    if (!knownProjectSlugs) return undefined;
    return agentOwnershipFinding(spec.project, knownProjectSlugs);
  }

  function validationPayload(
    outcome: ValidationOutcome,
    ownershipFinding?: AgentOwnershipFinding,
  ):
    | {
        validation: {
          findings: (AgentEngineValidationFinding | AgentOwnershipFinding)[];
          degraded?: true;
        };
      }
    | Record<string, never> {
    if (outcome.kind === 'degraded') {
      return {
        validation: {
          findings: ownershipFinding ? [ownershipFinding] : [],
          degraded: true,
        },
      };
    }
    const findings: (AgentEngineValidationFinding | AgentOwnershipFinding)[] = [
      ...(outcome.kind === 'findings' ? outcome.findings : []),
      ...(ownershipFinding ? [ownershipFinding] : []),
    ];
    if (findings.length === 0) return {};
    return { validation: { findings } };
  }

  // List all agents (enriched registered set merged with the persisted store,
  // so agents that failed model resolution — and were therefore never
  // registered with VoltAgent — are still visible as `available: false`).
  app.get('/', async (c) => {
    try {
      const voltAgent = getVoltAgent();
      if (!voltAgent) {
        return c.json(
          { success: false, error: 'VoltAgent not initialized' },
          500,
        );
      }
      const coreAgents = await voltAgent.getAgents();
      const agents = await agentService.getAgentCatalog(
        coreAgents,
        resolveAgentAvailability,
      );
      return c.json({
        success: true,
        data: agents,
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  /**
   * #4518: whether `next` grants nothing beyond `current`: absent, `null`,
   * an empty list, or a list of patterns each already granted. Patterns are
   * compared as exact strings, so a new pattern that a granted one would
   * match still counts as an addition.
   */
  function narrowsToolGrant(next: unknown, current: unknown): boolean {
    if (next === undefined || next === null) return true;
    if (!Array.isArray(next)) return false;
    const granted = new Set(
      Array.isArray(current)
        ? current.filter((entry): entry is string => typeof entry === 'string')
        : [],
    );
    return next.every(
      (entry) => typeof entry === 'string' && granted.has(entry),
    );
  }

  /** The default approval posture an Agent body asks for, if any. */
  function agentDefaultApprovalMode(body: unknown): unknown {
    const execution = (body as { execution?: unknown } | undefined)?.execution;
    return execution && typeof execution === 'object'
      ? (execution as { approvalMode?: unknown }).approvalMode
      : undefined;
  }

  /**
   * #2436, widened by #2377 slice C1: a 403 when this write RAISES the
   * Agent's effective default (its own, else the Station's,
   * `effectiveDefaultPosture`) to full access and the request may not grant
   * it. Clearing an Agent's own default over a Station default of `never`
   * raises it as surely as saving `never`. `readPrevious` answers the
   * Agent's own default before the write, read only when the result is
   * `never`; absent for a create. An Agent it cannot read (missing or
   * unreadable) is no evidence of an earlier `never`, so the write counts as
   * a raise.
   */
  async function refuseRaisedAgentDefault(
    c: Parameters<typeof refuseUngrantedFullAccess>[0],
    next: unknown,
    readPrevious?: () => Promise<unknown>,
  ): Promise<Response | undefined> {
    // #4518: under a managed ceiling below full access, the rule is about the
    // Agent's OWN default, not the effective one. Writing an explicit `never`
    // is refused even where the inherited default is already `never`; one
    // already saved (a client resending the execution block) is kept, as a
    // stored Station default is. Clearing to an inherited `never` is allowed:
    // an inherited default is lowered to the ceiling where it applies.
    if (managedCeilingRefuses('never')) {
      if (next !== 'never') return undefined;
      if (readPrevious) {
        try {
          if ((await readPrevious()) === 'never') return undefined;
        } catch {
          // Unreadable: no evidence of a saved `never`; refused below.
        }
      }
      return managedApprovalCeilingRefusal(c);
    }
    let station: unknown;
    try {
      station = await resolveStationDefaultApprovalMode?.();
    } catch {
      station = 'never';
    }
    if (effectiveDefaultPosture(next, station) !== 'never') return undefined;
    if (readPrevious) {
      // Only an Agent read back at an effective `never` makes this no raise.
      // One that cannot be read counts as a raise (fail closed), and one
      // that does not exist is a create, held to the create rule: both
      // refuse here, as a create whose effective default is `never` does.
      let previous: { approvalMode: unknown } | undefined;
      try {
        previous = { approvalMode: await readPrevious() };
      } catch {
        previous = undefined;
      }
      if (
        previous &&
        effectiveDefaultPosture(previous.approvalMode, station) === 'never'
      )
        return undefined;
    }
    return refuseUngrantedFullAccess(c, ['never']);
  }

  /**
   * The status a failed Agent mutation deserves.
   *
   * 400 stays the default — a malformed or unacceptable body. A submitted
   * engine binding for the reserved `station` identity is different: the
   * request is well-formed, it just names a field this identity does not own
   * (archive#3662 delta-2 HIGH), so it is a CONFLICT with the app-level
   * setting that does own it. The distinction matters to a client: 400 says
   * "fix your payload", 409 says "this value lives somewhere else", and the
   * message names where.
   */
  function mutationErrorStatus(error: unknown): 400 | 409 {
    return error instanceof StationEngineIsAppSettingError ? 409 : 400;
  }

  /** Match the repository's canonical top-level coded error envelope. */
  function mutationErrorEnvelope(error: unknown) {
    return {
      success: false as const,
      error: errorMessage(error),
      ...(error instanceof StationEngineIsAppSettingError
        ? { code: error.code }
        : {}),
    };
  }

  async function reviewedTools(
    c: Context,
    updates: Record<string, unknown>,
    previous?: AgentSpec,
    intent?: AgentToolSourceIntent,
    agentSlug?: string,
  ): Promise<AgentTools | undefined> {
    const project = Object.hasOwn(updates, 'project')
      ? (updates.project ?? undefined)
      : previous?.project;
    const execution = Object.hasOwn(updates, 'execution')
      ? updates.execution
      : previous?.execution;
    const nextExecution =
      execution && typeof execution === 'object'
        ? (execution as AgentSpec['execution'])
        : undefined;
    const revalidate =
      !!previous &&
      (project !== previous.project ||
        nextExecution?.agentConnectionId !==
          previous.execution?.agentConnectionId);
    // #6067 second review, finding 6: a body that names only the Agent's
    // Station flags is a switch, not a tool list. It names no source, so
    // nothing is reviewed and no server list is written for it: the stored
    // tools keep their servers, selection and rules (the merge is
    // `mergeAgentConfigUpdate`'s). Where the Project or the engine changes in
    // the same request, the stored sources are reviewed with the flags on.
    const flagsOnly = isStationFlagsOnlyToolsUpdate(updates.tools);
    if (flagsOnly && !revalidate) {
      const flags = { ...(updates.tools as object) } as AgentTools;
      acceptSubmittedStationTools(flags);
      return flags;
    }
    const supplied = flagsOnly
      ? { ...previous?.tools, ...(updates.tools as object) }
      : (updates.tools ??
        (revalidate ? (previous?.tools ?? { mcpServers: [] }) : undefined));
    if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied))
      return undefined;
    const { mcpServerInstances: _untrusted, ...tools } = supplied as AgentTools;
    if (!Object.hasOwn(tools, 'mcpServers')) tools.mcpServers = [];
    if (
      !Array.isArray(tools.mcpServers) ||
      tools.mcpServers.some((id) => typeof id !== 'string')
    )
      throw new ToolLibraryRefusal(
        'conflict',
        'The agent has an invalid tool server list.',
      );
    if (
      tools.mcpServers.includes('station-control') &&
      !previous?.tools?.mcpServers?.includes('station-control')
    )
      throw new ToolLibraryRefusal(
        'forbidden',
        'Station Control is provided by Station.',
      );
    // #6067: the Station tools server is the Agent's own setting. Its id in
    // the list means "attach" and is never stored there or reviewed as an
    // installed source, and its tool selection is held to the set.
    if (updates.tools) acceptSubmittedStationTools(tools);
    if (!reviewAgentTools) return updates.tools ? tools : undefined;
    const unchangedToolAgent =
      revalidate &&
      tools.mcpServers.some((id) => id.startsWith('agent-plugin-')) &&
      !intent?.sourceReview &&
      !intent?.sourceConsent &&
      previous?.project === project &&
      (!updates.tools || isDeepStrictEqual(updates.tools, previous?.tools))
        ? agentSlug
        : undefined;
    const reviewed = await reviewAgentTools(
      c,
      previous,
      {
        name:
          typeof updates.name === 'string'
            ? updates.name
            : (previous?.name ?? ''),
        ...(typeof project === 'string' && { project }),
        execution: nextExecution,
        tools,
      },
      intent,
      revalidate,
      unchangedToolAgent,
    );
    if (!updates.tools) return undefined;
    // Never persist a transient plugin generation as a file instance when
    // the editor echoes the existing tools with an engine-only change.
    return unchangedToolAgent ? previous?.tools : reviewed;
  }

  function reviewError(
    c: Context,
    error: ToolLibraryRefusal,
    code = 'AGENT_TOOL_SETTINGS_REFUSED',
  ) {
    return c.json(
      {
        success: false,
        persisted: false,
        code,
        error: errorMessage(error),
      },
      error.code === 'forbidden' ? 403 : 409,
    );
  }

  // Create new agent
  app.post('/', validate(agentCreateSchema), async (c) => {
    try {
      const body = getBody(c);
      // #2436: an Agent whose default is full access starts every session
      // there, so saving it needs the same authority as recording it. #2377
      // slice C1: that includes one left to fall through to a Station
      // default of `never`.
      const fullAccessRefused = await refuseRaisedAgentDefault(
        c,
        agentDefaultApprovalMode(body),
      );
      if (fullAccessRefused) return fullAccessRefused;
      body.skills ??= [];
      const skillError = bindSkills(body, skillService);
      if (skillError) {
        return c.json({ success: false, error: skillError }, 400);
      }
      const mutation = await captureConfigurationMutation(
        applyAgentConfigurationMutation,
        async (beginMutation) => {
          const tools = await reviewedTools(c, body);
          beginMutation();
          return agentService.createAgent({ ...body, ...(tools && { tools }) });
        },
        {
          resolveAgentSlug: (created) => created.slug,
          // DEFER, as every agent mutation does. An earlier round switched
          // this to 'wait' so `GET /agents/:slug/tools` would answer 200
          // straight away; that moved runtime activation inside the
          // serialized configuration queues, where a stalled activation
          // wedges every later mutation and shutdown. The 409 that motivated
          // it is solved where it actually lives instead: the runtime records
          // the slug as awaiting reconciliation, and the tools route reports
          // 503 "activating" until it is live.
          activationMode: 'defer',
        },
      );
      const { slug, spec: created } = mutation.value;
      agentOps.add(1, { op: 'create' });
      // The create itself succeeds even when the new spec won't resolve a
      // launchable model — but surface a non-blocking warning so the user
      // isn't left wondering why the agent never appears as chattable (#chat).
      //
      // archive#3121: the probe behind `resolveAgentAvailability`
      // (`resolveManagedAvailabilityReason`) resolves a STATION-ENGINE model
      // identity, so it reports "No enabled LLM provider connection is
      // configured." for a spec that never wanted one. Applied
      // unconditionally, every Agent bound to Claude Code/Codex/ACP created on
      // a home with no LLM provider — the whole population of the picker's
      // Enable and the first-run engines chapter — was warned "saved but not
      // launchable" while `GET /agents` reported that same Agent available,
      // because the enriched projection serves it and `deriveAgentCatalog`
      // only applies this reason to store-only records. Same skip, same shared
      // classifier, as the cold-boot registry and the reload lifecycle
      // (archive#977) — an external-engine-bound record has no Station-engine
      // model to resolve, so the probe has nothing to say about it.
      const unavailableReason = isExternalEngineBoundAgent(created)
        ? null
        : (resolveAgentAvailability?.(created) ?? null);
      const warnings = unavailableReason
        ? [`Agent saved but not launchable: ${unavailableReason}`]
        : undefined;
      // Station#975 D-3: save stays 2xx — a definition is portable data
      // even when the bound engine can't deliver every authored surface.
      const [validationOutcome, ownershipFinding] = await Promise.all([
        computeValidationOutcome(created),
        computeOwnershipFinding(created),
      ]);
      return c.json(
        {
          success: true,
          data: { slug, ...created },
          ...(warnings ? { warnings } : {}),
          ...validationPayload(validationOutcome, ownershipFinding),
          ...configurationActivationPayload(mutation.activation),
        },
        configurationMutationStatus(mutation.activation, 201),
      );
    } catch (error: unknown) {
      if (error instanceof ToolLibraryRefusal) return reviewError(c, error);
      return c.json(mutationErrorEnvelope(error), mutationErrorStatus(error));
    }
  });

  /**
   * Materialize a detected engine's Agent — find-or-create, one row per
   * engine (archive#3027 follow-up).
   *
   * Every "turn this engine on" affordance posts HERE rather than POSTing a
   * hand-built definition: the picker's Enable, first run's "Set up N", and
   * (through the same service call) boot-time adoption and ACP connect. A
   * caller that built its own draft had to invent a name, and the name it
   * invented ("Claude Code Agent") became a SECOND row beside the engine's
   * own. Naming and identity are resolved from the registry projection
   * inside the service, so a second call from any surface — or a second
   * device — returns the existing row instead of creating a sibling.
   */
  app.post(
    '/materialize-engine',
    validate(agentMaterializeEngineSchema),
    async (c) => {
      try {
        const { engineId, explicitAdd } = getBody(c) as {
          engineId: string;
          explicitAdd?: boolean;
        };
        const mutation = await captureConfigurationMutation(
          applyAgentConfigurationMutation,
          (beginMutation) => {
            beginMutation();
            return explicitAdd
              ? agentService.materializeEngineAgent(engineId, { explicitAdd })
              : agentService.materializeEngineAgent(engineId);
          },
          {
            resolveAgentSlug: (result) => result.slug,
            // Same as `POST /`: the durable write returns immediately and the
            // row reports "activating" until reconciliation makes it live.
            activationMode: 'defer',
          },
        );
        const { slug, created, spec } = mutation.value;
        if (created) agentOps.add(1, { op: 'create' });
        // Same non-blocking warning derivation as `POST /`, including its
        // archive#3121 skip: an external-engine-bound spec has no
        // Station-engine model to resolve, so probing it would manufacture a
        // false "not launchable" for the whole population this route serves.
        // It is not dead code — the `station` identity IS Station-engine
        // bound, and on a home with no LLM provider connection this is the
        // only place that says so.
        const unavailableReason = isExternalEngineBoundAgent(spec)
          ? null
          : (resolveAgentAvailability?.(spec) ?? null);
        const warnings = unavailableReason
          ? [`Agent saved but not launchable: ${unavailableReason}`]
          : undefined;
        return c.json(
          {
            success: true,
            data: { slug, ...spec },
            created,
            ...(warnings ? { warnings } : {}),
            ...configurationActivationPayload(mutation.activation),
          },
          configurationMutationStatus(mutation.activation, created ? 201 : 200),
        );
      } catch (error: unknown) {
        return c.json({ success: false, error: errorMessage(error) }, 400);
      }
    },
  );

  // Update existing agent
  app.put(
    '/:slug',
    validate(agentUpdateSchema, { writeRefusal: true }),
    async (c) => {
      try {
        const slug = param(c, 'slug');
        const { editorSave: submittedIntent, ...updates } = getBody(c);
        const parsedIntent = editorIntent.optional().safeParse(submittedIntent);
        if (!parsedIntent.success)
          return c.json(
            {
              success: false,
              persisted: false,
              error: 'Review this agent’s settings and try again.',
            },
            400,
          );
        const editorSave = parsedIntent.data;
        const modelChange = editorSave?.sharedTaskModels;
        if (
          modelChange &&
          (Object.keys(updates).length ||
            Object.keys(editorSave ?? {}).length !== 1)
        )
          return c.json(
            {
              success: false,
              persisted: false,
              error: 'Save shared models separately.',
            },
            400,
          );
        const checkStoredExecution =
          editorSave && Object.hasOwn(updates, 'execution')
            ? sharedPolicyCheck(
                c,
                editorSave.expectedSharedTurns,
                updates.execution,
              )
            : undefined;
        // #2436: only RAISING an Agent's effective default to full access needs
        // the authority; an edit that leaves an existing full-access default
        // as it is (a client resending the whole execution block) does not. A
        // body with an `execution` block replaces the Agent's own default
        // (absent or `null` clears it); one without leaves it as it is.
        if (Object.hasOwn(updates, 'execution')) {
          const fullAccessRefused = await refuseRaisedAgentDefault(
            c,
            agentDefaultApprovalMode(updates),
            async () =>
              agentDefaultApprovalMode(await agentService.getAgent(slug)),
          );
          if (fullAccessRefused) return fullAccessRefused;
        }
        // Tool grants on plugin-owned Agents are operator authority, kept outside
        // the package. Adding or widening one needs full-access authority.
        // #4518: revoking does not: an absent, `null` or empty list (recorded as
        // an empty grant by `recordPluginToolApprovalChoice`) or any subset of
        // the Agent's current effective grants only narrows what runs without a
        // prompt, so it is allowed under the normal mutation authority, and
        // under a managed ceiling where no full-access authority exists.
        const touchesGrants =
          updates.tools &&
          typeof updates.tools === 'object' &&
          (Object.hasOwn(updates.tools, 'autoApprove') ||
            Object.hasOwn(updates.tools, 'unattendedAutoApprove')) &&
          agentService.isPluginOwnedAgent(slug);
        // Refuses a widening of the grants as they stand NOW. Checked here for
        // a fast refusal and again inside the serialized mutation below, so a
        // request validated against grants a concurrent revoke then removed
        // cannot restore them (#4570 review).
        const refuseWidenedGrants = async (): Promise<Response | undefined> => {
          if (!touchesGrants) return undefined;
          const previous = await agentService.getAgent(slug);
          const widened = (
            ['autoApprove', 'unattendedAutoApprove'] as const
          ).some(
            (field) =>
              Object.hasOwn(updates.tools!, field) &&
              !narrowsToolGrant(updates.tools![field], previous.tools?.[field]),
          );
          return widened ? refuseUngrantedFullAccess(c, ['never']) : undefined;
        };
        const earlyGrantRefusal = await refuseWidenedGrants();
        if (earlyGrantRefusal) return earlyGrantRefusal;
        let mutation: Awaited<
          ReturnType<typeof captureConfigurationMutation<AgentSpec>>
        >;
        try {
          const changeSharedModels = modelChange
            ? await prepareSharedModelChange(
                sharedModels,
                agentService,
                c,
                slug,
                modelChange,
              )
            : undefined;
          mutation = await captureConfigurationMutation(
            applyAgentConfigurationMutation,
            async (beginMutation) => {
              const refused = await refuseWidenedGrants();
              if (refused) throw new AgentWriteRefused(refused);
              const previous =
                Object.hasOwn(updates, 'project') ||
                Object.hasOwn(updates, 'execution') ||
                Object.hasOwn(updates, 'tools') ||
                updates.skills?.length
                  ? await agentService.getAgent(slug)
                  : undefined;
              // A client resending only the names must not accept a replacement source.
              const skillError = bindSkills(updates, skillService, previous);
              if (skillError)
                throw new AgentWriteRefused(
                  c.json({ success: false, error: skillError }, 400),
                );
              if (previous) {
                if (
                  previous.audience &&
                  previous.audience.kind !== 'operator' &&
                  Object.hasOwn(updates, 'project') &&
                  (updates.project ?? undefined) !== previous.project
                ) {
                  throw new AgentWriteRefused(
                    c.json(
                      {
                        success: false,
                        persisted: false,
                        error:
                          'An agent available to project members stays in its owning project.',
                      },
                      409,
                    ),
                  );
                }
                if (
                  Object.hasOwn(updates, 'tools') &&
                  editorSave?.expectedTools !== undefined &&
                  !isDeepStrictEqual(
                    editorSave.expectedTools,
                    previous.tools ?? null,
                  )
                ) {
                  throw new AgentWriteRefused(
                    c.json(
                      {
                        success: false,
                        persisted: false,
                        error:
                          'This agent’s tools changed. Reload the agent before saving tool changes.',
                      },
                      409,
                    ),
                  );
                }
              }
              const reviewed = await reviewedTools(
                c,
                updates,
                previous,
                editorSave,
                slug,
              );
              // #6067 second review, finding 6: only a person adds the
              // Station tools to an Agent or widens them. A request Station
              // can attribute to an agent (a Station Control tool call,
              // whoever the agent is, or a peer Station's delegation) may
              // remove or narrow them. This refuses what is positively an
              // agent's rather than requiring a named person credential:
              // the editor is reached with several kinds of person
              // credential (the desktop app's local grant, a native device
              // proof, an account session) and must keep serving them.
              const tools =
                reviewed && agentAttributableRequest(c.req.raw)
                  ? stationToolsWriteNotByPerson(
                      previous?.tools,
                      reviewed,
                      isStationFlagsOnlyToolsUpdate(reviewed),
                    )
                  : reviewed;
              beginMutation();
              const reviewedUpdate = { ...updates, ...(tools && { tools }) };
              const options = {
                ...(tools &&
                  reviewAgentTools && { reviewedToolSources: true as const }),
                ...(checkStoredExecution && { checkStoredExecution }),
                ...(changeSharedModels && { changeSharedModels }),
              };
              return Object.keys(options).length
                ? agentService.updateAgent(slug, reviewedUpdate, options)
                : agentService.updateAgent(slug, reviewedUpdate);
            },
            { resolveAgentSlug: () => slug, activationMode: 'defer' },
          );
        } catch (error) {
          if (error instanceof AgentWriteRefused) return error.response;
          if (error instanceof StationToolsPersonRequired)
            return c.json(
              {
                success: false,
                persisted: false,
                code: error.code,
                error: STATION_TOOLS_PERSON_REQUIRED_MESSAGE,
              },
              403,
            );
          if (error instanceof ToolLibraryRefusal)
            return reviewError(
              c,
              error,
              modelChange ? 'AGENT_SHARED_MODELS_REFUSED' : undefined,
            );
          throw error;
        }
        agentOps.add(1, { op: 'update' });
        const [validationOutcome, ownershipFinding] = await Promise.all([
          computeValidationOutcome(mutation.value),
          computeOwnershipFinding(mutation.value),
        ]);
        return c.json(
          {
            success: true,
            data: mutation.value,
            ...validationPayload(validationOutcome, ownershipFinding),
            ...configurationActivationPayload(mutation.activation),
          },
          configurationMutationStatus(mutation.activation, 200),
        );
      } catch (error: unknown) {
        return c.json(mutationErrorEnvelope(error), mutationErrorStatus(error));
      }
    },
  );

  // Delete agent
  app.delete('/:slug', async (c) => {
    const slug = param(c, 'slug');
    try {
      const mutation: ConfigurationMutationResult<{
        success: boolean;
        error?: string;
      }> = await captureConfigurationMutation(
        applyAgentConfigurationMutation,
        (beginMutation) => agentService.deleteAgent(slug, beginMutation),
        {
          resolveAgentSlug: () => slug,
          activationMode: 'defer',
          expectedAgentPresence: 'absent',
        },
      );

      const result = mutation.value;
      if (!result.success) {
        return c.json({ success: false, error: result.error }, 400);
      }
      agentOps.add(1, { op: 'delete' });
      return c.json(
        {
          success: true,
          ...configurationActivationPayload(mutation.activation),
        },
        configurationMutationStatus(mutation.activation, 200),
      );
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  return app;
}
