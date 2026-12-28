function repositoryLabel(remote: string): string {
  return remote
    .replace(/^https?:\/\//, '')
    .replace(/\.git$/, '')
    .replace(/^github\.com\//, '');
}

import type { AgentId } from '@kontourai/station-contracts/agent-identity';
import {
  isDetectedEngineApp,
  isEngineProvenanceAgent,
  isStationAgentIdentity,
} from '@kontourai/station-contracts/agent-identity';
import type { NoProjectChatFolder } from '@kontourai/station-contracts/config';
import {
  MODEL_PROVIDER_AMBIGUOUS_CODE,
  MODEL_PROVIDER_AMBIGUOUS_SENTENCE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import type { ProjectRunLocations } from '@kontourai/station-contracts/project';
import {
  type ProjectChatDefaultsView,
  projectLastUsedModelFor,
} from '@kontourai/station-contracts/project-chat-defaults';
import type {
  AgentConnectionView,
  ConnectionConfig,
} from '@kontourai/station-contracts/tool';
import type { AgentData } from '../../contexts/AgentsContext';
import type { ProjectMetadata } from '../../contexts/ProjectsContext';
import type { LastChosenModelMap } from '../../hooks/lastChosenModel';
import {
  agentBindingId,
  buildLastChosenModelBindingKey,
  isProviderManagedAgent,
} from '../../hooks/lastChosenModel';
import type { ACPSelectionConnection } from '../../hooks/useNewChatSelectionModel';
import {
  acpAdvertisedModels,
  connectionStatusLabel,
  type EffectiveModel,
  type EffectiveModelSource,
  guaranteeConcreteModel,
  resolveEffectiveModel,
  runtimeCatalogSourceLabel,
} from '../../utils/execution';
import {
  type ModelProviderOption,
  modelIdentityLabel,
  type SelectableModel,
} from '../../utils/modelCapabilities';
import { connectionMayStart } from '../../utils/readiness-wait';
import {
  AGENT_NOT_SET_UP_LABEL,
  agentRunnability,
  agentUnavailableReason,
} from '../agent-runnability';
import { selectProjectScopedChatAgents } from '../agent-selection-policy';
import { displayableProjectIcon } from '../icons/ProjectIcon';
import { resolveNewChatAgentEnable } from './new-chat-agent-enable';

export const GLOBAL_CONTEXT = '__global__';

/**
 * The one name for "no project": the dock bar, Home's rows and the start
 * composer's project chip all say it. The chip chooses a project (its
 * folder is the project's), so it is not a separate "workspace" concept.
 */
export const NO_PROJECT_LABEL = 'No project';

/**
 * Where the chat about to be started will actually run.
 *
 * `'connection'` exists because of archive#1089. The picker used to print
 * "~ (defaults to home)" for any project without a `workingDirectory`, and for
 * an engine connection carrying its own Working Directory that was simply
 * untrue: measured on origin/main, a chat in a directoryless project on a
 * connection with `cwd: /tmp/s1089-elsewhere` started with
 * `session.cwd = /tmp/s1089-elsewhere` and the engine CLI's own `getcwd` read
 * back `/private/tmp/s1089-elsewhere`, while this control said home.
 *
 * The precedence below is a mirror of the server's, not a second opinion:
 * `orchestration-service.ts`'s `resolveStartSessionCwd` turns a project's
 * `workingDirectory` into the session's `cwd`. With none, a non-ACP engine
 * gets the home folder there for a Project with no folder
 * (`project_without_directory`) and, for a chat with no Project, a private
 * scratch folder unless the Station chose home (#4389,
 * `no-project-chat-folder.ts`), while ACP is left to `acp-adapter.ts`, which resolves
 * `input.cwd || connectionCwd`, else a private Station-managed workspace
 * for the session (`managed-acp-workspace.ts`, archive#1403) — never home.
 * So a project directory outranks a connection default (verified live:
 * project `bound` + connection `oc-elsewhere` → `/tmp/s1089-project`), a
 * connection default outranks the fallback, and the fallback depends on
 * the engine: `'home'` or `'managed'`.
 */
export type NewChatWorkspaceHint =
  | {
      kind: 'project';
      path: string;
      repository?: string;
      repositoryRemote?: string;
    }
  | { kind: 'connection'; path: string }
  | { kind: 'home' }
  | { kind: 'managed' }
  /** #3370: the server says a start here would be refused, and why. */
  | { kind: 'unavailable'; reason: string }
  /**
   * The server did not check the folder this time (`runsAt.kind ===
   * 'unchecked'`): the stored folder, marked as not checked. Not a refusal.
   */
  | { kind: 'unverified'; path: string }
  /** Not checked, and no stored folder to show: only the short reason. */
  | { kind: 'unchecked'; reason: string };

/** The hint as one sentence, for a chip's folder line and the menu. */
export function workspaceHintText(hint: NewChatWorkspaceHint): string {
  switch (hint.kind) {
    case 'project':
      return `Runs in ${hint.repository ?? hint.path}`;
    case 'home':
      return 'Runs in your home folder (~)';
    case 'managed':
      return 'Runs in a private folder Station makes for this chat';
    case 'unavailable':
      // The server's sentence already opens "Project 'x' cannot start here".
      return hint.reason;
    case 'unverified':
      return `Runs in ${hint.path} (not checked yet)`;
    case 'unchecked':
      return hint.reason;
    default:
      return `Runs in ${hint.path}`;
  }
}

/**
 * The Project list with each project's `runsAt` from the run-locations read
 * (#3391). The list never carries it, so until that read answers this is the
 * list unchanged and every surface falls back to the stored folder. Returns
 * the same array when there is nothing to merge, so memoized consumers keep
 * their identity.
 */
export function withProjectRunLocations(
  projects: ProjectMetadata[],
  locations: ProjectRunLocations | undefined,
): ProjectMetadata[] {
  if (!locations) return projects;
  return projects.map((project) => {
    const runsAt = locations[project.slug];
    return runsAt ? { ...project, runsAt } : project;
  });
}

/**
 * The directory a project's chats run in, or `undefined` when it has none.
 *
 * #3370: `runsAt` is the server's resolution — the manifest's binding and
 * `executionRoot` included — and outranks the stored `workingDirectory`,
 * which a manifest-bound project may not have at all. A server that predates
 * `runsAt` (or a member's view, which carries no paths) falls back to the
 * stored folder, which is what the session start used before manifests.
 */
function projectRunDirectory(
  project: Pick<ProjectMetadata, 'runsAt' | 'workingDirectory'>,
): string | undefined {
  const runsAt = project.runsAt;
  // Not checked this time: the stored folder is the best statement there is.
  if (!runsAt || runsAt.kind === 'unchecked')
    return project.workingDirectory?.trim() || undefined;
  return runsAt.kind === 'folder' || runsAt.kind === 'execution-root'
    ? runsAt.path
    : undefined;
}

/** Spoken when the server refused a row without saying why. */
export const NEW_CHAT_AGENT_UNAVAILABLE_FALLBACK =
  'This agent is currently unavailable.';

/**
 * The short state a "not yet enabled" engine-default row reads as. Two words,
 * and a STATE rather than an instruction: the row's own Enable button already
 * carries the verb, so repeating it here would say the same thing twice.
 * Sibling vocabulary note: `workspacePaneAvailabilityPresentation.ts` labels
 * the analogous pane state "Setup needed"; that phrasing pairs with a
 * "Complete setup" action, whereas this row's action is "Enable".
 */
export const NEW_CHAT_AGENT_NOT_SET_UP_LABEL = AGENT_NOT_SET_UP_LABEL;

/**
 * How an unavailable picker row presents itself.
 *
 * `unavailableReason` is a server string written for API clients, the 400 body
 * on a refused turn, and delegation — the engine-default refusal alone is 249
 * characters, and five engine rows turned the picker into a wall of amber
 * prose that read as an explanation rather than a state. So the row's VISIBLE
 * treatment is chosen here:
 *   - `state`  — the row carries the machine-readable `enable` signal, so its
 *     condition is fully known ("no authored Agent yet"). Render the chip; the
 *     full sentence stays as the row's accessible description.
 *   - `reason` — anything else. The server's text is the only thing that knows
 *     what is wrong, so keep showing it, visually bounded to one line.
 *
 * `description` is always the complete text either way: nothing is truncated
 * in the DOM, only in pixels, so `aria-describedby` is unaffected.
 */
type NewChatAgentUnavailability =
  | { kind: 'state'; stateLabel: string; description: string }
  | { kind: 'reason'; description: string };

export function resolveNewChatAgentUnavailability(
  agent: Pick<
    AgentData,
    | 'available'
    | 'enable'
    | 'unavailableReason'
    | 'unavailableFix'
    | 'engineDisplayName'
  > &
    Partial<Pick<AgentData, 'name'>>,
): NewChatAgentUnavailability | undefined {
  if (agent.available !== false) return undefined;
  const description =
    agent.unavailableFix?.code === MODEL_PROVIDER_AMBIGUOUS_CODE
      ? MODEL_PROVIDER_AMBIGUOUS_SENTENCE
      : (agentUnavailableReason(agent) ?? NEW_CHAT_AGENT_UNAVAILABLE_FALLBACK);
  return resolveNewChatAgentEnable(agent)
    ? {
        kind: 'state',
        stateLabel: NEW_CHAT_AGENT_NOT_SET_UP_LABEL,
        description,
      }
    : { kind: 'reason', description };
}

/**
 * FIND half of Enable's find-or-create: the authored (non-alias) Agent
 * already bound to this engine connection, if one is loaded. The alias row
 * itself carries the same binding, so engine defaults are excluded.
 *
 * note: this and the three `engineDefault` reads below are the surviving
 * consumers of that flag, and every one of them is about PRESENTATION of a
 * virtual row — which Agent an alias stands in for, whether the alias should
 * still be shown, and which engine group a row belongs to. None is a lock.
 * The one that WAS a lock (`useAgentsViewModel`'s `locked`) is gone; a flag
 * meaning "no Agent file exists yet" was never a reason to disable an editor,
 * and the fix for a missing file is to create it, not to grey out the six
 * tabs that would have edited it.
 */
export function findAuthoredAgentForEngineConnection(
  agents: AgentData[],
  engineConnectionId: string,
): AgentData | undefined {
  return agents.find(
    (agent) =>
      !agent.engineDefault &&
      agent.execution?.agentConnectionId === engineConnectionId,
  );
}

/**
 * archive#1089. Deliberately reports the CONNECTION directory rather than
 * relocating the agent to `$HOME` to match the old copy. A project with no
 * `workingDirectory` is, in the server resolver's own words, "an
 * organizational/knowledge scope, not a directory binding" — the absence of a
 * statement. The connection's Working Directory is a path the user typed into
 * a form. Ranking the absence above the statement would relocate NEW chats on
 * such a connection. The lie was in this label, so this label is what changes.
 *
 * An earlier version of this comment also claimed the reorder would invalidate
 * existing sessions' resume cursors. That is FALSE and review proved it: a
 * recovered session replays its persisted `cwd` as `input.cwd`
 * (orchestration-session-state.ts), and the recovery hook short-circuits the
 * resolver entirely when one is present (orchestration-service.ts) — so no
 * precedence change BELOW `input.cwd` can reach an existing session, and its
 * fingerprint is unchanged. Only new sessions would move. The argument above
 * stands on its own; this one never did.
 */
export function resolveNewChatWorkspaceHint({
  agent,
  project,
  acpConnections,
  noProjectChatFolder,
}: {
  agent: AgentData | undefined;
  project: ProjectMetadata | undefined;
  acpConnections: ACPSelectionConnection[];
  /**
   * #4389: set only when the start is a No project chat: this Station's
   * `AppConfig.noProjectChatFolder`, `'private'` when it stores none.
   */
  noProjectChatFolder?: NoProjectChatFolder;
}): NewChatWorkspaceHint {
  if (project?.runsAt?.kind === 'unavailable') {
    return { kind: 'unavailable', reason: project.runsAt.reason };
  }
  if (project?.runsAt?.kind === 'unchecked') {
    const stored = project.workingDirectory?.trim();
    return stored
      ? { kind: 'unverified', path: stored }
      : { kind: 'unchecked', reason: project.runsAt.reason };
  }
  const projectDirectory = project ? projectRunDirectory(project) : undefined;
  if (projectDirectory) {
    const remote =
      project?.repositoryDisplay ?? project?.repositorySource?.canonicalRemote;
    const repository = remote ? repositoryLabel(remote) : undefined;
    return {
      kind: 'project',
      path: projectDirectory,
      ...(repository ? { repository, repositoryRemote: remote } : {}),
    };
  }

  const connectionId = agent?.execution?.agentConnectionId;
  const connectionDirectory = connectionId
    ? acpConnections
        .find((connection) => connection.id === connectionId)
        ?.cwd?.trim()
    : undefined;
  if (connectionDirectory) {
    return { kind: 'connection', path: connectionDirectory };
  }
  // The server leaves an ACP engine's fallback to its adapter, which makes a
  // private workspace rather than using home.
  if (agent?.engineConnectionType === 'acp') return { kind: 'managed' };
  // #4389: a chat with no Project gets its own private folder too, unless
  // this Station chose the home folder (`AppConfig.noProjectChatFolder`).
  // Only a caller starting a No project chat passes this; a Project with no
  // folder still runs in the home folder.
  if (noProjectChatFolder && noProjectChatFolder !== 'home')
    return { kind: 'managed' };

  return { kind: 'home' };
}

export function resolveNewChatInitialContext(
  activeProjectSlug: string | null | undefined,
  projects: ProjectMetadata[],
): string {
  const activeProject = activeProjectSlug
    ? projects.find((project) => project?.slug === activeProjectSlug)
    : undefined;
  // A project with no folder is a real start context, not a fallback to No
  // project: the server runs its chats deliberately, in the home folder
  // (`orchestration-service.ts`, `project_without_directory`), and the seeded
  // `default` project is one. Only a project this list does not have falls
  // back to No project.
  return activeProject ? activeProject.slug : GLOBAL_CONTEXT;
}

export function buildNewChatModelOverrideKey(
  agent: Pick<AgentData, 'slug' | 'execution'>,
  context: string,
): string {
  return `${context}\u001f${agentBindingId(agent)}\u001f${agent.slug}`;
}

export function newChatProjectDefaultModel(
  agent: Pick<AgentData, 'execution'> | null | undefined,
  projectDefaultModel?: string,
): string | undefined {
  return isProviderManagedAgent(agent) ? undefined : projectDefaultModel;
}

/**
 * "Remember the most-recently-chosen model" is an External-agent (agent
 * app) concept. For a PROVIDER_MANAGED (Station) agent the resolved model
 * already comes from the project/global default model chain, which an
 * admin can change at any time; a stale remembered value must never
 * shadow that, so this mirrors the same PROVIDER_MANAGED gate used by
 * newChatProjectDefaultModel above.
 */
export function newChatLastChosenModel(
  agent: Pick<AgentData, 'slug' | 'execution'> | null | undefined,
  lastChosenModelByBinding: LastChosenModelMap,
): string | undefined {
  if (!agent || isProviderManagedAgent(agent)) {
    return undefined;
  }
  return lastChosenModelByBinding[buildLastChosenModelBindingKey(agent)];
}

/**
 * What the start composer says about a model a `last-used` Project chose or
 * could not use, or `undefined` when there is nothing to say: no Project, a
 * `fixed` Project, or a model the person picked in this draft.
 */
export function newChatProjectModelNote({
  projectChatDefaults,
  agentSlug,
  effectiveModel,
  chosen,
}: {
  projectChatDefaults?: ProjectChatDefaultsView;
  agentSlug?: string;
  effectiveModel?: Pick<
    EffectiveModel,
    'source' | 'unavailableProjectLastUsed' | 'selectableModels'
  >;
  chosen: boolean;
}): string | undefined {
  if (
    chosen ||
    !projectChatDefaults ||
    projectChatDefaults.model.selection !== 'last-used' ||
    !effectiveModel
  )
    return undefined;
  if (effectiveModel.source === 'project last used')
    return 'The model your last chat in this project started with.';
  const fallback = FALLBACK_MODEL_SOURCE_TEXT[effectiveModel.source];
  if (effectiveModel.unavailableProjectLastUsed) {
    const name = modelIdentityLabel(
      effectiveModel.unavailableProjectLastUsed,
      effectiveModel.selectableModels,
    );
    return `Your last model in this project (${name}) is no longer offered, so this chat starts on ${fallback}.`;
  }
  if (!projectLastUsedModelFor(projectChatDefaults, agentSlug))
    return `No chat with this Agent has been recorded in this project yet, so this chat starts on ${fallback}.`;
  return undefined;
}

/** Where a fallback model came from, as the note above names it. */
const FALLBACK_MODEL_SOURCE_TEXT: Record<EffectiveModelSource, string> = {
  'session override': 'the model you chose',
  'project last used': 'the model last used here',
  'last chosen': 'your last pick for this app',
  'project default': 'the project default model',
  runtime: 'the model the app reports',
  'agent default': 'the Agent default model',
  'connection default': 'the connection default model',
  'first available': 'the first model offered',
  unknown: 'the default model',
};

export function scheduleSelectedAgentVisibility(
  element: HTMLButtonElement | null,
  schedule: (callback: FrameRequestCallback) => number = requestAnimationFrame,
): number | null {
  if (!element) return null;
  return schedule(() => element.scrollIntoView({ block: 'nearest' }));
}

export function splitCwdBreadcrumb(path: string): {
  parent: string;
  separator: string;
  leaf: string;
} {
  const normalized = path === '/' ? path : path.replace(/\/+$/, '');
  const separatorIndex = normalized.lastIndexOf('/');
  if (separatorIndex < 0) {
    return { parent: '', separator: '', leaf: normalized };
  }
  if (normalized === '/') {
    return { parent: '', separator: '', leaf: '/' };
  }
  return {
    parent: normalized.slice(0, separatorIndex),
    separator: '/',
    leaf: normalized.slice(separatorIndex + 1),
  };
}

export interface NewChatModalContextOption {
  value: string;
  label: string;
  icon?: string;
  glyph?: 'folder' | 'globe';
  /** The directory the project's chats run in, when the project has one. */
  workingDirectory?: string;
  repository?: string;
  repositoryRemote?: string;
  /** Why a chat cannot start in this project here (#3370); absent when it can. */
  unavailable?: string;
  /** Why the folder was not checked this time; not a refusal. */
  unchecked?: string;
}

interface NewChatModalAgentGroup {
  label: string;
  note?: string;
  icon?: string;
  glyph?: 'engine' | 'code' | 'globe' | 'plug' | 'time';
  agents: AgentData[];
}

interface NewChatModalViewModel {
  isGlobal: boolean;
  selectedProject: ProjectMetadata | undefined;
  contextOptions: NewChatModalContextOption[];
  filteredContextOptions: NewChatModalContextOption[];
  currentContextOption: NewChatModalContextOption | undefined;
  groups: NewChatModalAgentGroup[];
  flatList: AgentData[];
  /**
   * The scope-filtered, pre-search eligible set (project ownership + agent
   * filter applied). Enable's FIND must run over THIS set, not the raw
   * agents prop, or an out-of-scope authored Agent could be silently
   * selected into a context the scope policy excludes it from (archive#3027).
   */
  scopedAgents: AgentData[];
  compatibilityMessage?: string;
}

/**
 * Where an Agent stands in the fixed order for new chats: Claude Code, Codex,
 * the other engines, then Station's own engine. `undefined` for an Agent
 * someone authored: Station never picks one of those for a person.
 */
function newChatOrderRank(agent: AgentData): number | undefined {
  if (isStationAgentIdentity(agent.slug)) return 3;
  if (!isEngineProvenanceAgent(agent)) return undefined;
  if (agent.engineId === 'claude') return 0;
  if (agent.engineId === 'codex') return 1;
  return 2;
}

/** Inside one rank, by engine id and then Agent id, never list position. */
function newChatOrderKey(agent: AgentData): string {
  return `${agent.engineId ?? ''}\u0000${agent.slug}`;
}

/**
 * Whether an engine's own alias row (`engineDefault`) is folded away: another
 * of that engine's own Agents stands in for it, or the alias cannot start and
 * an Agent someone authored runs on the same engine connection (the
 * archive#3027(c) dead row). A runnable alias stays: an authored Agent never
 * takes its engine away, and so does one that is a saved default: only an app
 * that stands in for it takes its place. One rule for the picker's rows and the
 * fixed order, so the default for new chats is always a row the picker shows.
 */
export function aliasFoldedAway(
  agents: Iterable<AgentData>,
  savedDefaults: readonly (string | undefined)[] = [],
): (agent: AgentData) => boolean {
  const engineOwned = new Set<string>();
  const anyBound = new Set<string>();
  for (const agent of agents) {
    const connectionId = agent.execution?.agentConnectionId;
    if (agent.engineDefault || !connectionId) continue;
    anyBound.add(connectionId);
    // Station's own Agent may run on an engine; it doesn't stand for it.
    if (isDetectedEngineApp(agent)) engineOwned.add(connectionId);
  }
  return (agent) => {
    const connectionId = agent.execution?.agentConnectionId;
    if (!agent.engineDefault || !connectionId) return false;
    return (
      engineOwned.has(connectionId) ||
      (anyBound.has(connectionId) &&
        !agentRunnability(agent).runnable &&
        !savedDefaults.includes(agent.slug))
    );
  };
}

/**
 * The row that shows a saved default (the Station's for new chats, or a
 * Project's) among `agents`: the stored Agent itself, or, when it is an engine's alias row that another of
 * that engine's own Agents now stands in for, that Agent (the row the menu
 * shows in its place). The stored record is left as it is.
 */
export function newChatDefaultRow(
  agents: readonly AgentData[],
  storedSlug: string | undefined,
): string | undefined {
  if (!storedSlug) return storedSlug;
  const stored = agents.find((agent) => agent.slug === storedSlug);
  const connectionId = stored?.execution?.agentConnectionId;
  if (!stored?.engineDefault || !connectionId) return storedSlug;
  if (!aliasFoldedAway(agents, [storedSlug])(stored)) return storedSlug;
  const standIns = agents
    .filter(
      (agent) =>
        !agent.engineDefault &&
        isEngineProvenanceAgent(agent) &&
        agent.execution?.agentConnectionId === connectionId,
    )
    .sort(
      (a, b) =>
        Number(agentRunnability(b).runnable) -
          Number(agentRunnability(a).runnable) || a.slug.localeCompare(b.slug),
    );
  return standIns[0]?.slug ?? storedSlug;
}

/** Station is updating its Agents, and this one is back in a moment. */
export function agentIsUpdating(agent: AgentData): boolean {
  return (
    !agentRunnability(agent).runnable && agent.unavailableFix?.kind === 'none'
  );
}

/** The runnable Agents the fixed order can pick, in that order. */
function newChatOrder(agents: readonly AgentData[]): AgentData[] {
  const folded = aliasFoldedAway(agents);
  return agents
    .filter(
      (agent) =>
        agentRunnability(agent).runnable &&
        newChatOrderRank(agent) !== undefined &&
        !folded(agent),
    )
    .sort(
      (a, b) =>
        (newChatOrderRank(a) ?? 0) - (newChatOrderRank(b) ?? 0) ||
        newChatOrderKey(a).localeCompare(newChatOrderKey(b)),
    );
}

const STATION_ENGINE_KEY = 'station';

/**
 * The Agent to start with when exactly one engine is ready: that engine's own
 * Agent. With more, or none, Station doesn't choose for the person: it asks.
 */
export function onlyReadyAgent(
  agents: readonly AgentData[],
): AgentData | undefined {
  const order = newChatOrder(agents);
  const engines = new Set(
    order.map(
      (agent) => agent.execution?.agentConnectionId ?? STATION_ENGINE_KEY,
    ),
  );
  return engines.size === 1 ? order[0] : undefined;
}

/**
 * The first of these engines whose sign-in Station has verified, in the fixed
 * order. Station's own engine is never one (nothing signs it in).
 */
export function firstSignedInEngine(
  agents: readonly AgentData[],
  signInVerified: (agent: AgentData) => boolean,
): AgentData | undefined {
  return newChatOrder(agents).find(
    (agent) => !isStationAgentIdentity(agent.slug) && signInVerified(agent),
  );
}

export function resolveNewChatDefaultSelection({
  flatList,
  listedAgents = flatList,
  agentConnections,
  modelConnections,
  acpConnections,
  projectDefaultModel,
  projectChatDefaults,
  lastChosenModelByBinding = {},
  preferredAgentSlug,
  keepPreferred = false,
  agentsUpdating = false,
}: {
  flatList: AgentData[];
  /**
   * Every Agent this context offers before search and alias folding
   * (`scopedAgents`): where a named Agent and the fixed order are looked up,
   * so typing a search never moves the default.
   */
  listedAgents?: AgentData[];
  agentConnections: AgentConnectionView[];
  modelConnections: ConnectionConfig[];
  acpConnections: ACPSelectionConnection[];
  projectDefaultModel?: string;
  /** The selected Project's new-chat defaults, when a Project is selected. */
  projectChatDefaults?: ProjectChatDefaultsView;
  preferredAgentSlug?: string;
  /** The person counts on it: no other Agent takes its place while it can't start. */
  keepPreferred?: boolean;
  /** Station is updating its Agents: the list may still lack some. */
  agentsUpdating?: boolean;
  lastChosenModelByBinding?: LastChosenModelMap;
}) {
  const preferredAgent = preferredAgentSlug
    ? listedAgents.find((candidate) => candidate.slug === preferredAgentSlug)
    : undefined;
  // Runnable, except one the person counts on: a quick start checks that
  // itself, and the draft shows what it needs.
  // With nothing preferred, only an engine that is the single one ready. Read
  // from every Agent offered here, so typing a search never moves the default.
  const folded = aliasFoldedAway(listedAgents);
  const runnable = listedAgents.filter(
    (candidate) => agentRunnability(candidate).runnable && !folded(candidate),
  );
  const onlyOne =
    onlyReadyAgent(listedAgents) ??
    (runnable.length === 1 ? runnable[0] : undefined);
  // Nothing for a person to repair: Station is updating its Agents. The start
  // waits for the saved default, whichever Agent is back first.
  const defaultUpdating =
    keepPreferred &&
    (preferredAgent ? agentIsUpdating(preferredAgent) : agentsUpdating);
  // The whole list was read and doesn't have it.
  const settledGone = keepPreferred && !defaultUpdating && !preferredAgent;
  const agent =
    defaultUpdating || settledGone
      ? undefined
      : preferredAgent &&
          (keepPreferred || agentRunnability(preferredAgent).runnable)
        ? preferredAgent
        : onlyOne;
  // Several could be it, and Station still asks some of them: it neither takes
  // one nor asks the person before it knows which are really there.
  const stillChecking =
    !agent &&
    !defaultUpdating &&
    !settledGone &&
    runnable.some(({ readiness }) => readiness === 'checking');
  const runtimeConnection = agentConnections.find(
    (connection) => connection.id === agent?.execution?.agentConnectionId,
  );
  const providerConnection = modelConnections.find(
    (connection) =>
      connection.id === agent?.execution?.runtimeOptions?.providerId,
  );
  const acpConnection = acpConnections.find(
    (connection) => connection.id === runtimeConnection?.id,
  );
  const effectiveModel = resolveEffectiveModel({
    agent,
    runtimeConnection: providerConnection ?? runtimeConnection,
    runtimeCurrentModel: acpConnection?.currentModel,
    runtimeCurrentMode: acpConnection?.configOptions?.find(
      (option) => option.category === 'mode',
    )?.currentValue,
    advertisedModels: acpAdvertisedModels(acpConnection),
    projectDefaultModel: newChatProjectDefaultModel(agent, projectDefaultModel),
    projectLastUsedModel: projectLastUsedModelFor(
      projectChatDefaults,
      agent?.slug,
    )?.modelId,
    newChat: true,
    lastChosenModel: newChatLastChosenModel(agent, lastChosenModelByBinding),
  });
  return {
    agent,
    preferredAgent,
    /** The saved default is back in a moment; nothing starts before it. */
    defaultUpdating,
    stillChecking,
    /** Several could start and nothing says which: the person chooses. */
    needsChoice:
      !agent &&
      !defaultUpdating &&
      !settledGone &&
      !stillChecking &&
      runnable.length > 1,
    /** The Agent the person counts on isn't on this Station: nothing starts. */
    settledGone,
    /** Several could start, whether or not something says which. */
    severalReady: !onlyOne && runnable.length > 1,
    effectiveModel: guaranteeConcreteModel(effectiveModel),
  };
}

type ActiveChatSnapshot = Record<
  string,
  {
    agentSlug?: string;
    messages?: unknown[];
    projectSlug?: string;
    lastActivity?: number;
  }
>;

export function buildContextOptions(
  projects: ProjectMetadata[],
): NewChatModalContextOption[] {
  const options: NewChatModalContextOption[] = [
    { value: GLOBAL_CONTEXT, label: NO_PROJECT_LABEL, glyph: 'globe' },
  ];
  for (const project of projects) {
    if (!project) {
      continue;
    }
    const icon = displayableProjectIcon(
      project.icon ?? (project.iconDisabled ? undefined : project.derivedIcon),
    );
    const remote =
      project.repositoryDisplay ?? project.repositorySource?.canonicalRemote;
    options.push({
      value: project.slug,
      label: project.name,
      // Only an icon the contracts rule allows: `LayoutIcon` renders a URL
      // or path as an <img>, and a legacy stored link must not load here.
      ...(icon ? { icon } : { glyph: 'folder' as const }),
      workingDirectory: projectRunDirectory(project),
      ...(remote
        ? {
            repository: repositoryLabel(remote),
            repositoryRemote: remote,
          }
        : {}),
      ...(project.runsAt?.kind === 'unavailable'
        ? { unavailable: project.runsAt.reason }
        : {}),
      ...(project.runsAt?.kind === 'unchecked'
        ? { unchecked: project.runsAt.reason }
        : {}),
    });
  }
  return options;
}

export function filterContextOptions(
  contextOptions: NewChatModalContextOption[],
  contextSearch: string,
): NewChatModalContextOption[] {
  if (!contextSearch) return contextOptions;
  const query = contextSearch.toLowerCase();
  return contextOptions.filter((option) =>
    option.label.toLowerCase().includes(query),
  );
}

export function getRecentAgentSlugsForContext(
  chats: ActiveChatSnapshot,
  context: string,
  storedRecentSlugs: string[],
): string[] {
  const isGlobal = context === GLOBAL_CONTEXT;
  const slugs: string[] = [];

  const entries = Object.values(chats)
    .filter((chat) => {
      if (!chat.agentSlug || !chat.messages?.length) return false;
      if (isGlobal) return !chat.projectSlug;
      return chat.projectSlug === context;
    })
    .sort((a, b) => (b.lastActivity || 0) - (a.lastActivity || 0));

  for (const chat of entries) {
    const agentSlug = chat.agentSlug;
    if (agentSlug && !slugs.includes(agentSlug)) {
      slugs.push(agentSlug);
    }
    if (slugs.length >= 3) break;
  }

  for (const slug of storedRecentSlugs) {
    if (!slugs.includes(slug)) {
      slugs.push(slug);
    }
    if (slugs.length >= 5) break;
  }

  return slugs;
}

export function buildNewChatModalViewModel({
  agents,
  projects,
  agentConnections,
  selectedContext,
  contextSearch,
  agentSearch,
  selectedProjectAgentFilter,
  providerManagedAgentSlugs = [],
  recentSlugs,
  savedDefaults,
}: {
  agents: AgentData[];
  projects: ProjectMetadata[];
  agentConnections: AgentConnectionView[];
  selectedContext: string;
  contextSearch: string;
  agentSearch: string;
  selectedProjectAgentFilter?: AgentId[];
  layoutAvailableAgents: string[];
  layoutName?: string;
  layoutIcon?: string;
  providerManagedAgentSlugs?: AgentId[];
  recentSlugs: string[];
  /** The Project's and the Station's saved default, whose rows stay. */
  savedDefaults?: readonly (string | undefined)[];
}): NewChatModalViewModel {
  const contextOptions = buildContextOptions(projects);
  const filteredContextOptions = filterContextOptions(
    contextOptions,
    contextSearch,
  );
  const selectedProject = projects.find(
    (project) => project.slug === selectedContext,
  );
  const currentContextOption = contextOptions.find(
    (option) => option.value === selectedContext,
  );
  const isGlobal = selectedContext === GLOBAL_CONTEXT;

  const query = agentSearch.toLowerCase();
  const { chatReadyAgents, providerManagedAgents, unavailableAgents } =
    selectProjectScopedChatAgents({
      agents,
      agentConnections,
      selectedProjectSlug: selectedProject?.slug,
      selectedProjectAgentFilter,
      providerManagedAgentSlugs,
    });
  const eligibleAgents = new Map<string, AgentData>();
  for (const agent of [
    ...chatReadyAgents,
    ...providerManagedAgents,
    ...unavailableAgents,
  ]) {
    if (!eligibleAgents.has(agent.slug)) {
      eligibleAgents.set(agent.slug, agent);
    }
  }
  // archive#3027(c): an engine-default alias row exists to say "this engine
  // has no authored Agent yet". Once an Agent bound to the same engine
  // connection stands in for it, the alias would sit as a dead row beside the
  // live one — hide it (`aliasFoldedAway`, the rule the default for new chats
  // also uses). Purely derived state: deleting that Agent un-hides the alias
  // on the next build. Derived from the pre-search eligible set so typing a
  // query matching only the alias cannot resurrect it.
  const isDemotedAliasRow = aliasFoldedAway(
    eligibleAgents.values(),
    savedDefaults,
  );
  const filtered = [...eligibleAgents.values()].filter(
    (agent) =>
      !isDemotedAliasRow(agent) &&
      (agent.name.toLowerCase().includes(query) ||
        agent.slug.toLowerCase().includes(query)),
  );

  const recentOrder = new Map(recentSlugs.map((slug, index) => [slug, index]));
  const ordered = [...filtered].sort(
    (a, b) =>
      (recentOrder.get(a.slug) ?? Number.MAX_SAFE_INTEGER) -
      (recentOrder.get(b.slug) ?? Number.MAX_SAFE_INTEGER),
  );
  const groups: NewChatModalAgentGroup[] = [
    {
      label: 'Station',
      glyph: 'engine',
      agents: ordered.filter((agent) => isStationAgentIdentity(agent.slug)),
    },
    {
      label: 'Coding apps',
      note: 'Work on code in a folder',
      // Not Station's lightning mark: two groups under one icon read as one.
      glyph: 'code',
      agents: ordered.filter(isDetectedEngineApp),
    },
    {
      label: 'My agents',
      glyph: 'globe',
      agents: ordered.filter(
        (agent) =>
          !isStationAgentIdentity(agent.slug) &&
          !isEngineProvenanceAgent(agent),
      ),
    },
  ];

  const visibleGroups = groups.filter((group) => group.agents.length > 0);
  // Only warn about genuinely-degraded runtimes — not optional ones that are
  // simply unconfigured (e.g. the always-present Bedrock runtime with no AWS
  // creds). Flagging those nags every creds-free Ollama user with a scary
  // "Setup required" banner they don't need to act on.
  const degradedRuntime = agentConnections.find(
    (connection) =>
      connection.type !== 'acp' &&
      connection.enabled &&
      connection.capabilities.includes('agent-runtime') &&
      !connection.readiness &&
      (connection.status === 'degraded' || connection.status === 'error'),
  );
  const compatibilityMessage = degradedRuntime
    ? `${degradedRuntime.name}: ${connectionStatusLabel(degradedRuntime.status)}${
        degradedRuntime.runtimeCatalog?.source
          ? ` · Catalog ${runtimeCatalogSourceLabel(
              degradedRuntime.runtimeCatalog.source,
            )}`
          : ''
      }`
    : undefined;
  return {
    isGlobal,
    selectedProject,
    contextOptions,
    filteredContextOptions,
    currentContextOption,
    groups: visibleGroups,
    flatList: visibleGroups.flatMap((group) => group.agents),
    scopedAgents: [...eligibleAgents.values()],
    compatibilityMessage,
  };
}

// Re-exported from their new entry-safe homes (hooks/lastChosenModel.ts;
///new-chat-agent-enable.ts, whose own note explains why it moved) so
// existing modal-side importers keep working.
export {
  buildLastChosenModelBindingKey,
  isProviderManagedAgent,
  resolveNewChatAgentEnable,
};

/**
 * The Model picker's provider rail: one entry per connection the Agent's
 * Models come from. The rail represents a connection, not whichever model
 * entry was last encountered; Station-mode choices are eligibility-filtered
 * in the selection hook, and external catalogs keep their own status. Shared
 * by the dock's list mode and the start composer's picker.
 */
export function modelPickerProviders(
  models: SelectableModel[],
  modelConnections: ConnectionConfig[],
): ModelProviderOption[] {
  return Array.from(
    new Map(
      models
        .filter((model) => model.providerId)
        .map((model) => {
          const connection = modelConnections.find(
            (candidate) => candidate.id === model.providerId,
          );
          const available = connection
            ? connectionMayStart(connection)
            : model.available !== false;
          return [
            model.providerId!,
            {
              id: model.providerId!,
              name: model.providerName ?? model.providerId!,
              available,
              ...(!available
                ? {
                    detail:
                      model.unavailableReason ??
                      connection?.status ??
                      'Unavailable',
                  }
                : {}),
            },
          ];
        }),
    ).values(),
  );
}

/**
 * Said wherever a separate copy could be chosen in a jj repository. It lives
 * here because the start page and the settings load this file anyway: elsewhere
 * it would cost the start one more request.
 */
export const NO_COPIES_WITH_JJ = 'Separate copies don’t work with jj yet.';
