import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ACPStatus } from '@kontourai/station-contracts/acp';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  type AgentId,
  agentId,
  type EngineConnectionId,
  engineConnectionId,
  isStationAgentIdentity,
} from '@kontourai/station-contracts/agent-identity';
import type { AcpApprovalControl } from '@kontourai/station-contracts/engine-capability-matrix';
import type {
  ExecutionResolutionReceipt,
  ExecutionTarget,
  ResolvedExecutionEngine,
  ResolvedWorkspaceTarget,
  WorkspaceTarget,
} from '@kontourai/station-contracts/execution-target';
import {
  AGENTS_REFRESHING_CODE,
  ENGINE_NO_ANSWER_CODE,
  ENGINE_NOT_READY_CODE,
  EXECUTION_CREDENTIAL_CHANGED_CODE,
  EXECUTION_ENGINE_CHANGED_CODE,
  EXECUTION_RESOLUTION_RECEIPT_SCHEMA_VERSION,
  environmentId,
  executionBindingAgentId,
  executionProfileAgentId,
} from '@kontourai/station-contracts/execution-target';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  type EngineId,
  isAcpFamilyEngine,
  type ModelLaunchCapabilities,
  type ModelLaunchPlan,
  resolveModelLaunchPlan,
  unsupportedModelOptionError,
  unsupportedModelOptionKeys,
} from '@kontourai/station-contracts/provider';
import {
  type ConnectionConfig,
  connectionMayTryAgain,
  describeConnectionBlockers,
} from '@kontourai/station-contracts/tool';
import {
  resolveWorkspaceIsolationMode,
  type WorkspaceIsolationMode,
} from '@kontourai/station-contracts/workspace-isolation';
import type { ProviderAdapterShape } from '../../providers/adapter-shape.js';
import {
  CREDENTIAL_REFUSAL_TEXT,
  type CredentialRefusalReason,
} from '../../providers/app-home/credential-expectation.js';
import {
  managedEngineRefusalFor,
  managedEngineRefusalWithReason,
} from '../../security/managed-engine-limits.js';
import { raceWithSignal } from '../../utils/bounded-async.js';
import {
  canonicalPath,
  isCanonicalPathWithin,
} from '../../utils/path-containment.js';
import { expandTilde } from '../../utils/paths.js';
import { approvalKnobSupported } from '../orchestration/approval-posture.js';
import {
  EngineCannotStartError,
  notAnsweredYet,
} from './engine-cannot-start.js';
import { remainingStartMs, startDeadline } from './start-deadline.js';

export const CATALOG_REFRESHING_REASON =
  'Agent catalog is refreshing after a configuration change; retrying automatically.';

export class UnavailableAgentProviderAmbiguousError extends Error {
  readonly code = MODEL_PROVIDER_AMBIGUOUS_CODE;
}

export class AgentCatalogRefreshingError extends Error {
  readonly code = AGENTS_REFRESHING_CODE;

  constructor() {
    super(CATALOG_REFRESHING_REASON);
  }
}

const AGENTS_LOOK_MS = 200;

/**
 * Repeat only read-only Agent resolution during a catalog refresh. The
 * caller must still be before reservation, provider start and turn delivery.
 */
export async function resolveOnceAgentsAreRead<T>(
  resolve: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  const giveUpAt = startDeadline();
  for (;;) {
    signal?.throwIfAborted();
    try {
      // The very first read can itself be waiting on shared discovery.
      // Abandon this start without cancelling discovery for other callers.
      const resolved = await raceWithSignal(resolve(), signal);
      signal?.throwIfAborted();
      return resolved;
    } catch (error) {
      if (!(error instanceof AgentCatalogRefreshingError)) throw error;
      const left = remainingStartMs(giveUpAt);
      if (!left) throw error;
      await sleep(Math.min(AGENTS_LOOK_MS, left), undefined, { signal });
      if (!remainingStartMs(giveUpAt)) throw error;
    }
  }
}

/**
 * Private capability for reaching one Environment. It may contain transport
 * authority and therefore must never cross an API, SDK, CLI, MCP, or UI
 * boundary. Public callers provide only `ExecutionTarget.environment`.
 */
export interface EnvironmentAccess {
  apiBase: string;
  environmentId: string;
  environmentName: string;
  kind: 'current' | 'ssh' | 'peer';
  /** Operator-verified binding owned by a saved SSH Environment. */
  verifiedProjectPath?: string;
  /** Remote home captured by the SSH worker during Environment verification. */
  remoteHome?: string;
  /**
   * `timeoutMs`: the route-owned bound on each request to another Station,
   * set by the remote forwarder (#2377 C2b); absent for this Station.
   */
  requestOptions?: { headers: Record<string, string>; timeoutMs?: number };
}

export interface ExecutionTargetAgentView extends Partial<AgentSpec> {
  slug?: string;
  executionDefault?: boolean;
  definitionFingerprint?: string;
  engineDefault?: boolean;
  enable?: { engineConnectionId: string };
  available?: boolean;
  /** Its engine has not answered yet; see `EnrichedAgentProjection`. */
  readiness?: 'checking' | 'no-answer';
  unavailableReason?: string;
  /** The catalog's repair kind; `policy` is a managed engine refusal (#4515). */
  unavailableFix?: { kind: string; target?: string; code?: string };
}

interface ResolvedProjectView {
  workingDirectory?: string;
  defaultWorkspaceIsolation?: WorkspaceIsolationMode;
}

export interface ExecutionTargetResolverDependencies {
  resolveEnvironmentAccess: (
    target: ExecutionTarget,
  ) => Promise<EnvironmentAccess>;
  getAgent: (
    access: EnvironmentAccess,
    id: AgentId,
  ) => Promise<ExecutionTargetAgentView>;
  getConnection: (
    access: EnvironmentAccess,
    id: EngineConnectionId,
  ) => Promise<ConnectionConfig>;
  getProject: (
    access: EnvironmentAccess,
    slug: string,
  ) => Promise<ResolvedProjectView | undefined>;
  /**
   * The credential selection this Station would give a session on this engine
   * connection with no Agent pin: the saved account that is active (`null` for
   * the default account) and, for the default account, the opaque name of the
   * credential namespace it runs in. Only the current Station answers; a
   * composition that does not wire it cannot honour an `expectedCredential`
   * and refuses one rather than run on an unverified selection.
   */
  readCredentialSelection?: (
    access: EnvironmentAccess,
    connectionId: EngineConnectionId,
  ) => Promise<
    | {
        activeProfileRef: string | null;
        namespace?: string;
        launch?: 'proxy' | 'override';
      }
    | undefined
  >;
  /**
   * #484 phase A: the receiver-side owner of the `project-portable` intent.
   * Receives the portable Project id + resource id EXACTLY as the caller
   * sent them and answers with the ADMITTED receiver-local project — the
   * implementation (the contribution service's `authorizeReceiverExecution`)
   * refuses unless the operator currently offers execution for exactly this
   * pair and the resource is currently bound. Optional: a composition that
   * does not wire it refuses the portable intent outright rather than
   * falling back to a slug/path resolution.
   */
  getPortableProject?: (
    access: EnvironmentAccess,
    portableProjectId: string,
    resourceId: string,
  ) => Promise<
    | (ResolvedProjectView & {
        slug: string;
        /**
         * #484 phase A: the admission's checked canonical path for the
         * EXACT requested resource, and the manifest execution root when
         * it selects that resource. The workspace resolves from
         * `executionRoot ?? resourcePath ?? workingDirectory` — never
         * from the compat default alone.
         */
        resourcePath?: string;
        executionRoot?: string;
      })
    | undefined
  >;
  /**
   * This Station's `AppConfig.defaultWorkspaceIsolation` (#2144 slice 2) —
   * the fallback a project that names no workspace mode of its own lands on,
   * ahead of `'shared'`.
   *
   * Takes `access` because the project it qualifies comes from `getProject`,
   * which reads the SELECTED Station. A wiring that answered from the local
   * config for a remote Environment would describe the wrong host's setting,
   * so the production wirings answer only for `access.kind === 'current'`
   * and leave a remote Environment on `'shared'` unless its own project
   * record names a mode — which is exactly today's behavior there.
   *
   * Optional: absent is indistinguishable from "this Station has no default",
   * and both resolve to `'shared'`.
   */
  getStationDefaultWorkspaceIsolation?: (
    access: EnvironmentAccess,
  ) => Promise<WorkspaceIsolationMode | undefined>;
  /**
   * Registered adapter lookup on the selected Station. Model-launch support
   * belongs to the adapter declaration; it is not a provider-name policy.
   */
  getProviderAdapter: (provider: EngineId) => ProviderAdapterShape | undefined;
  /**
   * #3290: who answers an ACP connection's approvals on this Station
   * (`acpApprovalControl`). Where Station does (`station` or `requests`), an
   * ACP Agent takes `approvalMode`; absent, the provider table decides.
   */
  acpApprovalControl?: (connectionId: string) => AcpApprovalControl | undefined;
  now?: () => Date;
}

export interface ResolvedExecutionTarget {
  /** Private access authority. Never serialize this object. */
  access: EnvironmentAccess;
  agentId: AgentId;
  executionAgentId?: AgentId;
  expectedDefinitionFingerprint?: string;
  engine: ResolvedExecutionEngine;
  provider: EngineId;
  modelLaunchPlan: ModelLaunchPlan;
  /**
   * The resolved new-session model request: the caller's per-turn override
   * when there is one, otherwise the Agent's own `execution.modelId`. archive#3406:
   * Same-engine cursor continuations retain their observed model unless the
   * caller supplies an override. Previously only the override reached the
   * adapter, so an Agent that named a model
   * ran on the engine's default and said nothing -- and the ACP adapter's
   * apply-and-verify block (acp-adapter.ts) was skipped entirely, because it is
   * reached only when a model is requested. Resolve it here, once, so every
   * execution path launches the model the Agent declares.
   */
  modelId?: string;
  modelOptions?: Readonly<Record<string, unknown>>;
  workspace?: ResolvedWorkspaceTarget;
  /** Private evidence for cross-Environment project-slug disclosure. */
  projectDirectoryExactMatch?: boolean;
  /**
   * The credential selection the caller was shown, carried to the provider
   * start so the adapter judges it against the read its environment is built
   * from (see `ProviderSessionStartInput.expectedCredential`). A precondition
   * only; absent for every ordinary start.
   */
  expectedCredential?: NonNullable<ExecutionTarget['expectedCredential']>;
  receipt: ExecutionResolutionReceipt;
}

export function assertConnectionReady(connection: ConnectionConfig): void {
  if (connection.kind !== 'agent') {
    throw new Error(
      `Agent binding '${connection.id}' does not resolve to an engine connection`,
    );
  }
  const engine = connection.name || connection.id;
  if (!connection.enabled || connection.status === 'disabled') {
    throw new EngineCannotStartError(
      ENGINE_NOT_READY_CODE,
      `${engine} is turned off. Turn it on in Customize → Engines.`,
    );
  }
  if (
    connection.readiness ||
    (connection.type === 'acp' &&
      connection.config.acpProbeStatus === ACPStatus.PROBING)
  )
    throw new EngineCannotStartError(
      ENGINE_NO_ANSWER_CODE,
      notAnsweredYet(engine),
    );
  // #355: name the failed predicate and its remedy. The status is the same
  // ConnectionConfig.status `station connections list` shows, read now.
  if (connection.status !== 'ready' && !connectionMayTryAgain(connection)) {
    // Readiness evidence can carry remote error text, so without a recorded
    // blocker the remedy is a fixed next step, never the connection's own.
    const blockers = describeConnectionBlockers(connection);
    throw new EngineCannotStartError(
      ENGINE_NOT_READY_CODE,
      `${engine} is not ready. ${
        blockers
          ? `${blockers}.`
          : `Check it in Customize → Engines or run \`station connections test ${connection.id}\`.`
      }`,
    );
  }
  if (!connection.capabilities.includes('agent-runtime')) {
    throw new Error(
      `Engine connection '${connection.id}' does not advertise the agent-runtime capability, so it cannot run Agent sessions. Bind the Agent to an engine connection that provides an agent runtime`,
    );
  }
}

function connectionProvider(connection: ConnectionConfig): EngineId {
  if (connection.type === 'acp' || connection.capabilities.includes('acp')) {
    // A saved ACP connection runs on ACP, or on the ACP-backed engine the
    // connection projection names (OpenCode, behind its Feature Preview:
    // `connection-inspector.ts`). Descriptor data, never a provider literal
    // here; a chat that already has a provider keeps it
    // (`keepConversationProvider`).
    const provider = connection.config.provider;
    return typeof provider === 'string' && isAcpFamilyEngine(provider)
      ? provider
      : 'acp';
  }
  const provider = connection.config.provider;
  if (typeof provider !== 'string' || !provider.trim()) {
    throw new Error(
      `Engine connection '${connection.id}' has no provider configured`,
    );
  }
  return provider;
}

/** The start's per-invocation engine settings cannot be applied to this Agent. */
export class UnsupportedModelOptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedModelOptionsError';
  }
}

/**
 * Why an Agent on `provider` cannot take these per-invocation engine
 * settings, or undefined when it can. An ACP connection whose approvals
 * Station answers (`acpControl`) also takes `approvalMode`, as an ACP
 * thread does at the orchestration seam (`approvalKnobSupported`).
 */
export function modelOptionsRefusal(
  provider: EngineId,
  options: Readonly<Record<string, unknown>> | undefined,
  agent: string,
  acpControl?: AcpApprovalControl,
): string | undefined {
  if (provider === 'station-agent' && options && Object.keys(options).length)
    return `Station Agent '${agent}' does not support per-invocation engine settings`;
  const unsupported = unsupportedModelOptionKeys(provider, options).filter(
    (key) =>
      key !== 'approvalMode' || !approvalKnobSupported(provider, acpControl),
  );
  return unsupported.length
    ? unsupportedModelOptionError(provider, unsupported[0]!, agent)
    : undefined;
}

function assertModelOptionsSupported(
  provider: EngineId,
  options: Readonly<Record<string, unknown>> | undefined,
  agent: AgentId,
  acpControl?: AcpApprovalControl,
): void {
  const refusal = modelOptionsRefusal(provider, options, agent, acpControl);
  if (refusal) throw new UnsupportedModelOptionsError(refusal);
}

const REMOTE_HOME_UNVERIFIED_REASON =
  'remote home unverified — re-verify the environment';

type RemoteProjectPathMatch =
  | { matches: true; configuredPath: string; verifiedPath: string }
  | { matches: false; reason: string };

function normalizeRemoteAbsolutePosixPath(path: string): string | undefined {
  if (!path.startsWith('/')) return undefined;
  const normalized = path.replace(/\/{2,}/g, '/');
  const segments = normalized.slice(1).split('/');
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    return undefined;
  }
  return normalized === '/' ? normalized : normalized.replace(/\/$/, '');
}

/**
 * Compare paths as strings reported by the remote POSIX host. This is an
 * identity check, never containment: local realpath, filesystem probes, and
 * host case rules would all describe the wrong machine. Tilde paths expand
 * only from the remote home captured during verification; aliases (including
 * symlinks) remain mismatches because there is no safe remote realpath here.
 */
export function matchVerifiedRemoteProjectPath(
  configuredPath: string,
  verifiedPath: string,
  remoteHome?: string,
): RemoteProjectPathMatch {
  const normalizedVerified = normalizeRemoteAbsolutePosixPath(verifiedPath);
  if (!normalizedVerified) {
    return { matches: false, reason: 'verified project path is invalid' };
  }
  let expandedConfigured = configuredPath;
  if (configuredPath.startsWith('~/')) {
    const relative = configuredPath.slice(2);
    if (
      !relative ||
      relative
        .split('/')
        .some((segment) => !segment || segment === '.' || segment === '..')
    ) {
      return { matches: false, reason: 'configured project path is invalid' };
    }
    if (!remoteHome) {
      return { matches: false, reason: REMOTE_HOME_UNVERIFIED_REASON };
    }
    const normalizedHome = normalizeRemoteAbsolutePosixPath(remoteHome);
    if (!normalizedHome) {
      return { matches: false, reason: 'remote home is invalid' };
    }
    expandedConfigured = `${normalizedHome}/${relative}`;
  }
  const normalizedConfigured =
    normalizeRemoteAbsolutePosixPath(expandedConfigured);
  if (!normalizedConfigured) {
    return { matches: false, reason: 'configured project path is invalid' };
  }
  return normalizedConfigured === normalizedVerified
    ? {
        matches: true,
        configuredPath: normalizedConfigured,
        verifiedPath: normalizedVerified,
      }
    : {
        matches: false,
        reason: 'configured project path differs from verified path',
      };
}

/**
 * The caller's `expectedEngine` precondition did not hold. Nothing was
 * started or reserved; the message names only engine identities, which a
 * receipt already discloses.
 */
export class ExecutionEngineChangedError extends Error {
  readonly code = EXECUTION_ENGINE_CHANGED_CODE;

  constructor(
    agentSlug: string,
    readonly expected: ResolvedExecutionEngine,
    readonly actual: ResolvedExecutionEngine,
  ) {
    const name = (engine: ResolvedExecutionEngine) =>
      engine.kind === 'station'
        ? "Station's own engine"
        : `engine connection '${engine.connectionId}'`;
    super(
      `Agent '${agentSlug}' now runs on ${name(actual)}, not ${name(expected)} as this request expected. Re-read the Agent and choose again.`,
    );
    this.name = 'ExecutionEngineChangedError';
  }
}

/**
 * The caller's `expectedCredential` precondition did not hold, or could not be
 * checked. Nothing was started. The message is the reason's one plain sentence
 * (shared with the adapter-level refusal): it names no Agent, account or path
 * and already says nothing was sent.
 */
class ExecutionCredentialChangedError extends Error {
  readonly code = EXECUTION_CREDENTIAL_CHANGED_CODE;

  constructor(reason: CredentialRefusalReason) {
    super(CREDENTIAL_REFUSAL_TEXT[reason]);
    this.name = 'ExecutionCredentialChangedError';
  }
}

/**
 * #2377 slice C2a: a Project workspace's `cwd` must lie inside that Project.
 * The session start already refuses one outside it, lexically
 * (`resolveStartSessionCwd`); this refuses it before anything runs, and on
 * canonical paths (symlinks followed, whole segments), so a link inside the
 * Project that points at another Project's folder cannot name that folder
 * as this Project's.
 */
class ExecutionWorkspaceOutsideProjectError extends Error {
  readonly code = 'execution_workspace_outside_project' as const;
  constructor(projectSlug: string) {
    super(
      `The requested working directory is not inside project '${projectSlug}'.`,
    );
    this.name = 'ExecutionWorkspaceOutsideProjectError';
  }
}

function assertCwdInsideProject(
  slug: string,
  projectDirectory: string,
  cwd: string,
): void {
  let inside = false;
  try {
    inside = isCanonicalPathWithin(
      canonicalPath(projectDirectory),
      canonicalPath(cwd),
    );
  } catch {
    inside = false;
  }
  if (!inside) throw new ExecutionWorkspaceOutsideProjectError(slug);
}

async function resolveWorkspace(
  deps: ExecutionTargetResolverDependencies,
  access: EnvironmentAccess,
  workspace: WorkspaceTarget | undefined,
): Promise<{
  workspace?: ResolvedWorkspaceTarget;
  projectDirectoryExactMatch?: boolean;
}> {
  if (!workspace) {
    return access.verifiedProjectPath
      ? { workspace: { kind: 'directory', cwd: access.verifiedProjectPath } }
      : {};
  }
  if (workspace.kind === 'directory') {
    const cwd = workspace.cwd.trim();
    if (!cwd)
      throw new Error('Execution workspace directory must not be empty');
    const verifiedPathMatch = access.verifiedProjectPath
      ? matchVerifiedRemoteProjectPath(
          cwd,
          access.verifiedProjectPath,
          access.remoteHome,
        )
      : undefined;
    if (verifiedPathMatch && !verifiedPathMatch.matches) {
      throw new Error(
        `Execution workspace directory does not match the verified Environment workspace: ${verifiedPathMatch.reason}`,
      );
    }
    return {
      workspace: {
        kind: 'directory',
        // Same expansion as the project branch below, for the same reason: a
        // caller may hand us `~/dev/x`, the session store persists the
        // expanded form, and the continuation guard compares the two as
        // strings. `verifiedProjectPath` stays outside it — remote path.
        cwd: access.verifiedProjectPath ?? resolve(expandTilde(cwd)),
      },
    };
  }

  if (
    workspace.kind === 'project-portable' ||
    // #2875: a prepared intent resolves exactly like the portable intent;
    // its version check runs in the delegation owner after admission.
    workspace.kind === 'project-portable-prepared'
  ) {
    // #484 phase A: the portable intent has NO caller-owned address — no
    // slug, no cwd, no isolation override. The whole workspace resolves
    // from the receiver-owned admission; a composition without one refuses
    // instead of falling back.
    if (!deps.getPortableProject) {
      throw new Error(
        'Portable execution is not admitted by this Station: no offer admission is wired.',
      );
    }
    const project = await deps.getPortableProject(
      access,
      workspace.portableProjectId,
      workspace.resourceId,
    );
    // #484 phase A: the admitted EXACT path wins over the compat default —
    // a non-default bound repo (or a repository-relative execution root)
    // resolves elsewhere, and starting the default checkout would execute
    // the wrong repository. `workingDirectory` remains the last-resort
    // fallback only for admissions minted before the exact path existed.
    const rawCwd =
      project?.executionRoot ??
      project?.resourcePath ??
      project?.workingDirectory;
    const exactCwd = rawCwd ? resolve(expandTilde(rawCwd)) : undefined;
    if (!project || !exactCwd) {
      throw new Error(
        'The offered Project resource is unavailable for portable execution',
      );
    }
    return {
      workspace: {
        kind: 'project',
        projectSlug: project.slug,
        cwd: exactCwd,
        workspaceIsolation: {
          mode: resolveWorkspaceIsolationMode(
            project.defaultWorkspaceIsolation,
            await deps.getStationDefaultWorkspaceIsolation?.(access),
          ),
        },
      },
    };
  }

  const slug = workspace.projectSlug.trim();
  if (!slug) throw new Error('Execution workspace project must not be empty');
  const project = await deps.getProject(access, slug);
  if (!project?.workingDirectory) {
    throw new Error(`Project '${slug}' has no working directory configured`);
  }
  const verifiedPathMatch = access.verifiedProjectPath
    ? matchVerifiedRemoteProjectPath(
        project.workingDirectory,
        access.verifiedProjectPath,
        access.remoteHome,
      )
    : undefined;
  if (verifiedPathMatch && !verifiedPathMatch.matches) {
    throw new Error(
      `Project '${slug}' does not match the verified Environment workspace: ${verifiedPathMatch.reason}`,
    );
  }
  const requestedCwd = workspace.cwd?.trim();
  const verifiedCwdMatch =
    requestedCwd && access.verifiedProjectPath
      ? matchVerifiedRemoteProjectPath(
          requestedCwd,
          access.verifiedProjectPath,
          access.remoteHome,
        )
      : undefined;
  if (verifiedCwdMatch && !verifiedCwdMatch.matches) {
    throw new Error(
      `Execution workspace cwd does not match the verified Environment workspace: ${verifiedCwdMatch.reason}`,
    );
  }
  // EXPAND. `project.workingDirectory` is stored tilde-literal on purpose —
  // `~/.station/projects/<slug>/project.json` holds `~/dev/...` verbatim, and
  // every other consumer in the tree does `resolve(expandTilde(...))` before
  // using it. This resolver was the sole outlier, and the cost was not
  // cosmetic: the session cwd persisted at turn 1 IS expanded, so the turn-2
  // continuation guard compared '/Users/me/dev/x' against '~/dev/x' with raw
  // string inequality, never matched, and refused every follow-up turn with
  // "this conversation belongs to a different workspace directory". Every
  // conversation in a tilde-configured project was single-turn (archive#3147).
  //
  // `verifiedProjectPath` stays OUTSIDE the expansion deliberately: it is a
  // REMOTE path, and this file's own comment above forbids applying local
  // home expansion or realpath to it — that would describe the wrong machine.
  if (requestedCwd && !access.verifiedProjectPath)
    assertCwdInsideProject(slug, project.workingDirectory, requestedCwd);
  const localCwd = requestedCwd ?? project.workingDirectory;
  const cwd = access.verifiedProjectPath ?? resolve(expandTilde(localCwd));
  return {
    workspace: {
      kind: 'project',
      projectSlug: slug,
      cwd,
      workspaceIsolation: workspace.workspaceIsolation ?? {
        // A project that names no mode falls through to this Station's
        // default, then to the shared checkout (#2144 slice 2). Resolved by
        // the shared helper, not inline: the plugin foreground-invocation
        // admission re-checks this same question as a provisioning
        // precondition, and the two must not be able to disagree.
        mode: resolveWorkspaceIsolationMode(
          project.defaultWorkspaceIsolation,
          await deps.getStationDefaultWorkspaceIsolation?.(access),
        ),
      },
    },
    ...(access.verifiedProjectPath
      ? {
          projectDirectoryExactMatch:
            verifiedPathMatch?.matches === true &&
            project.workingDirectory === access.verifiedProjectPath,
        }
      : {}),
  };
}

function launchCapabilities(
  provider: EngineId,
  getProviderAdapter: ExecutionTargetResolverDependencies['getProviderAdapter'],
): ModelLaunchCapabilities | undefined {
  return getProviderAdapter(provider)?.metadata.modelLaunch;
}

/**
 * The Agent and Environment binding a Session started for `resolved` records
 * in its start metadata. Continuations (`/chat` follow-ups, the conversation
 * inbox) read exactly these fields back from `session.started` /
 * `session.configured` before they send a turn, and the session-start Agent
 * resolution reads `agentSlug` to apply the Agent's prompt, skills and tools.
 * Every writer of an Agent Session's start uses this one shape (#4005).
 */
export function agentExecutionBindingMetadata(
  resolved: Pick<
    ResolvedExecutionTarget,
    | 'access'
    | 'agentId'
    | 'engine'
    | 'executionAgentId'
    | 'expectedDefinitionFingerprint'
  >,
): Record<string, string> {
  return {
    agentId: resolved.agentId,
    agentSlug: resolved.agentId,
    ...(resolved.expectedDefinitionFingerprint
      ? {
          expectedDefinitionFingerprint: resolved.expectedDefinitionFingerprint,
        }
      : {}),
    ...(resolved.executionAgentId
      ? { executionAgentId: resolved.executionAgentId }
      : {}),
    targetKind: 'agent',
    targetId: resolved.agentId,
    ...(resolved.engine.kind === 'connection'
      ? { connectionId: resolved.engine.connectionId }
      : {}),
    environmentId: resolved.access.environmentId,
  };
}

/**
 * Resolve the complete execution binding on the selected Environment.
 *
 * The caller controls only Environment + Agent + optional model/workspace.
 * Engine connection, provider, transport authority, and the resolution
 * receipt are server-derived. In particular there is no executable
 * connection selector anywhere in this interface.
 */
export async function resolveExecutionTarget(
  target: ExecutionTarget,
  deps: ExecutionTargetResolverDependencies,
  options?: { stagedAgentChange: true },
): Promise<ResolvedExecutionTarget> {
  const resolvedAgentId = agentId(executionProfileAgentId(target.agent));
  const access = await deps.resolveEnvironmentAccess(target);
  const trustedEnvironmentId = environmentId(access.environmentId);
  const agent = await deps.getAgent(access, resolvedAgentId);
  if (agent.slug && agent.slug !== resolvedAgentId) {
    throw new Error(
      `Agent binding changed while resolving '${resolvedAgentId}'; select it again`,
    );
  }
  if (agent.available === false) {
    // #4515: an Agent unavailable because its engine is one the managed
    // policy does not allow gets the managed refusal (403, its code, the
    // organization's sentence), not the plain "turned off". Only this
    // Station's policy applies here; a peer target forwards before
    // resolution.
    if (access.kind === 'current' && agent.unavailableFix?.kind === 'policy')
      throw managedEngineRefusalWithReason(
        agent.unavailableReason ||
          `Agent '${resolvedAgentId}' is unavailable under this machine's managed policy`,
      );
    if (
      access.kind === 'current' &&
      agent.unavailableReason === CATALOG_REFRESHING_REASON
    )
      throw new AgentCatalogRefreshingError();
    if (
      access.kind === 'current' &&
      agent.unavailableFix?.code === MODEL_PROVIDER_AMBIGUOUS_CODE
    ) {
      throw new UnavailableAgentProviderAmbiguousError(
        agent.unavailableReason || `Agent '${resolvedAgentId}' is unavailable`,
      );
    }
    throw new Error(
      agent.unavailableReason || `Agent '${resolvedAgentId}' is unavailable`,
    );
  }

  const expectedDefinitionFingerprint =
    typeof target.agent === 'string'
      ? undefined
      : target.agent.expectedDefinitionFingerprint;
  if (
    expectedDefinitionFingerprint !== undefined &&
    agent.definitionFingerprint !== expectedDefinitionFingerprint
  ) {
    throw new Error(
      'The selected Agent definition changed or cannot be verified on this Station; select it again',
    );
  }

  const executionAgentId =
    typeof target.agent === 'string'
      ? undefined
      : agentId(executionBindingAgentId(target.agent));
  if (
    options?.stagedAgentChange &&
    executionAgentId &&
    agent.executionDefault === true &&
    agent.execution?.agentConnectionId
  ) {
    throw new Error(
      'Choose a different Agent to switch engines for this engine-bound Agent.',
    );
  }
  const executionAgent = executionAgentId
    ? await deps.getAgent(access, executionAgentId)
    : agent;
  if (
    executionAgentId &&
    (executionAgent.slug !== executionAgentId ||
      executionAgent.executionDefault !== true ||
      (executionAgent.available === false &&
        !(
          executionAgent.engineDefault === true &&
          executionAgent.enable?.engineConnectionId ===
            executionAgent.execution?.agentConnectionId &&
          executionAgent.enable !== undefined
        )))
  ) {
    throw new Error(
      'Execution override requires an available receiver-owned default engine Agent',
    );
  }
  const boundConnectionId = executionAgent.execution?.agentConnectionId;
  if (
    executionAgentId &&
    !boundConnectionId &&
    agent.execution?.agentConnectionId
  ) {
    throw new Error(
      'This execution override cannot deliver the selected Agent profile on the Station engine',
    );
  }
  // A precondition only: it can refuse, never choose. Checked on the binding
  // alone, before readiness, since a different engine's readiness is moot.
  const resolvedBinding: ResolvedExecutionEngine = boundConnectionId
    ? {
        kind: 'connection',
        connectionId: engineConnectionId(String(boundConnectionId)),
      }
    : { kind: 'station' };
  const expectedEngine = target.expectedEngine;
  if (
    expectedEngine &&
    (expectedEngine.kind !== resolvedBinding.kind ||
      (expectedEngine.kind === 'connection' &&
        resolvedBinding.kind === 'connection' &&
        expectedEngine.connectionId !== resolvedBinding.connectionId))
  ) {
    throw new ExecutionEngineChangedError(
      resolvedAgentId,
      expectedEngine,
      resolvedBinding,
    );
  }
  // A precondition only, like the engine above: the credential selection this
  // Station would give the session must be the one the caller was shown. It is
  // judged where the selection is made (the Agent's own pin, then the
  // connection's active account and its namespace), so a change after the
  // caller's last look, or a selection that cannot be read, refuses here.
  const expectedCredential = target.expectedCredential;
  if (expectedCredential) {
    const refuse = (reason: CredentialRefusalReason): never => {
      throw new ExecutionCredentialChangedError(reason);
    };
    if (!boundConnectionId || access.kind !== 'current') refuse('unreadable');
    const pinned =
      executionAgent.execution?.credentialProfileRef ??
      agent.execution?.credentialProfileRef;
    if (pinned && pinned !== expectedCredential.profileRef)
      refuse('agent-account');
    let selection: Awaited<
      ReturnType<NonNullable<typeof deps.readCredentialSelection>>
    >;
    try {
      selection = await deps.readCredentialSelection?.(
        access,
        engineConnectionId(String(boundConnectionId)),
      );
    } catch {
      selection = undefined;
    }
    if (!selection) refuse('unreadable');
    else {
      // A start that names no account runs on the connection's active one,
      // but the Agent's own saved account wins over it when a session starts.
      if (
        (pinned ?? selection.activeProfileRef) !== expectedCredential.profileRef
      )
        refuse('other-account');
      if (!pinned && expectedCredential.profileRef === null && selection.launch)
        refuse(selection.launch === 'proxy' ? 'proxy' : 'override');
      if (
        !pinned &&
        expectedCredential.profileRef === null &&
        expectedCredential.namespace !== undefined &&
        selection.namespace !== expectedCredential.namespace
      )
        refuse('namespace');
    }
  }
  let engine: ResolvedExecutionEngine;
  let provider: EngineId;
  if (boundConnectionId) {
    const resolvedEngineConnectionId = engineConnectionId(
      String(boundConnectionId),
    );
    engine = {
      kind: 'connection',
      connectionId: resolvedEngineConnectionId,
    };
    const connection = await deps.getConnection(
      access,
      resolvedEngineConnectionId,
    );
    if (access.kind === 'current' && connection.kind === 'agent') {
      const refusal = managedEngineRefusalFor(connectionProvider(connection));
      if (refusal) throw refusal;
    }
    assertConnectionReady(connection);
    provider = connectionProvider(connection);
  } else {
    // The Assistant while no engine is found for it: Station's own engine is
    // only its stopgap, so nothing is started there.
    if (isStationAgentIdentity(resolvedAgentId) && executionAgent.readiness)
      throw new EngineCannotStartError(
        ENGINE_NO_ANSWER_CODE,
        'Station is still looking for an engine for its Assistant, so try again in a moment.',
      );
    engine = { kind: 'station' };
    provider = 'station-agent';
  }

  // An override the caller sent for this turn wins; otherwise the Agent's own
  // declared model is the request. Trimmed-empty on either side means "not
  // stated", never an empty model id handed to an adapter.
  const overrideModelId = target.model?.override?.trim();
  const agentModelId = (
    boundConnectionId ? executionAgent.execution : agent.execution
  )?.modelId?.trim();
  const effectiveModelId = overrideModelId || agentModelId || undefined;

  assertModelOptionsSupported(
    provider,
    target.model?.options,
    resolvedAgentId,
    provider === 'acp' &&
      engine.kind === 'connection' &&
      access.kind === 'current'
      ? deps.acpApprovalControl?.(engine.connectionId)
      : undefined,
  );
  // Session binding is deliberately read after target resolution. This early
  // gate therefore only answers whether this registered adapter can accept an
  // override at any lifecycle; the orchestration seam applies the precise
  // start/resume/turn declaration once it knows the actual lifecycle.
  const capabilities = launchCapabilities(provider, deps.getProviderAdapter);
  const acceptsOverrideSomewhere =
    capabilities?.overrideAtStart ||
    capabilities?.overrideAtResume ||
    capabilities?.overridePerTurn;
  const modelLaunchPlan = resolveModelLaunchPlan(
    acceptsOverrideSomewhere
      ? {
          ...capabilities,
          overrideAtStart: true,
          overrideAtResume: true,
          overridePerTurn: true,
        }
      : capabilities,
    {
      lifecycle: 'start',
      requestedModelId: effectiveModelId,
    },
  );
  if (modelLaunchPlan.kind === 'unavailable') {
    throw new Error(
      `Agent '${resolvedAgentId}' cannot use the requested model (${modelLaunchPlan.reason})`,
    );
  }

  const workspaceResolution = await resolveWorkspace(
    deps,
    access,
    target.workspace,
  );
  const { workspace } = workspaceResolution;
  const receipt: ExecutionResolutionReceipt = {
    schemaVersion: EXECUTION_RESOLUTION_RECEIPT_SCHEMA_VERSION,
    resolvedAt: (deps.now?.() ?? new Date()).toISOString(),
    environmentId: trustedEnvironmentId,
    agentId: resolvedAgentId,
    ...(executionAgentId ? { executionAgentId } : {}),
    ...(agent.definitionFingerprint
      ? { definitionFingerprint: agent.definitionFingerprint }
      : {}),
    engine,
    provider,
    modelLaunchPlan,
    ...(workspace ? { workspace } : {}),
  };

  return {
    access,
    agentId: resolvedAgentId,
    ...(executionAgentId ? { executionAgentId } : {}),
    ...(expectedDefinitionFingerprint ? { expectedDefinitionFingerprint } : {}),
    engine,
    provider,
    modelLaunchPlan,
    ...(effectiveModelId ? { modelId: effectiveModelId } : {}),
    ...(target.model?.options ? { modelOptions: target.model.options } : {}),
    ...(workspace ? { workspace } : {}),
    ...(workspaceResolution.projectDirectoryExactMatch !== undefined
      ? {
          projectDirectoryExactMatch:
            workspaceResolution.projectDirectoryExactMatch,
        }
      : {}),
    ...(expectedCredential ? { expectedCredential } : {}),
    receipt,
  };
}
