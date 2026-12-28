import { isProjectChatApprovalPosture } from '@kontourai/station-contracts/project-chat-defaults';
import type { ProjectConfig } from '../../contexts/ProjectsContext';
import { plural } from '../../utils/plural';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';
import type { ProjectForm } from './types';

/**
 * §3.3 (archive#1004, unification): the project availability filter
 * selects among GLOBAL agents only — a project-owned agent is implicitly
 * available in its own project and never subject to this opt-in filter
 * (agent-engine-unification.md §3.3).
 */
export function globalAgentsOnly<T extends { project?: string }>(
  agents: readonly T[],
): T[] {
  return agents.filter((agent) => agent.project === undefined);
}

function projectCoordinationPayload(form: ProjectForm) {
  return {
    coordinatorEffort:
      form.coordinatorEffort === 'inherit' ? null : form.coordinatorEffort,
    taskEffort: form.taskEffort === 'inherit' ? null : form.taskEffort,
    taskModel: form.taskModel.trim() ? form.taskModel.trim() : null,
    taskProviderId:
      form.taskModel.trim() && form.taskProviderId ? form.taskProviderId : null,
  };
}

export function buildProjectSavePayload(
  form: ProjectForm,
  workingDirectory?: string,
  savedForm?: ProjectForm | null,
  options: {
    projectCoordination?: boolean;
    agentInstructions?: boolean;
    views?: boolean;
  } = {},
) {
  const {
    goal: _goal,
    instructions: _instructions,
    rulesAdopted,
    rulesDismissed,
    views,
    pullRequestWatch,
    coordinatorEffort: _coordinatorEffort,
    taskEffort: _taskEffort,
    taskModel: _taskModel,
    taskProviderId: _taskProviderId,
    defaultEnvironment,
    defaultWorkspaceIsolation,
    defaultModelSelection,
    defaultApprovalModeSelection,
    defaultApprovalMode,
    copyEngineChats,
    icon,
    iconDisabled,
    ...rest
  } = form;
  return {
    ...rest,
    // Sent only when it changed. An unchanged icon is left to the stored
    // record, so a rename never re-submits (and is never refused for) a
    // legacy value the icon rule now refuses. `''` is sent as is: it is the
    // route's "clear the icon", which `JSON.stringify` would drop as
    // `undefined`.
    ...(savedForm &&
    icon === savedForm.icon &&
    iconDisabled === savedForm.iconDisabled
      ? {}
      : { icon, iconDisabled: iconDisabled ?? false }),
    // Sent only when it changed, so a form opened before somebody turned the
    // copying off never turns it on again with an unrelated save.
    ...(savedForm && copyEngineChats === savedForm.copyEngineChats
      ? {}
      : { copyEngineChats }),
    // `'inherit'` is the form's spelling of "this project makes no choice";
    // `null` is the route's, which drops the override rather than storing it
    // (#2144 slice 2). Sent explicitly rather than omitted: `JSON.stringify`
    // drops an `undefined`, so an omitted field would leave a previously
    // stored mode in place and make "use the Station default" do nothing.
    defaultWorkspaceIsolation:
      defaultWorkspaceIsolation === 'inherit'
        ? null
        : defaultWorkspaceIsolation,
    // `fixed` and `'inherit'` are the absent stored values; `null` drops a
    // stored one, as for the workspace mode above.
    defaultModelSelection:
      defaultModelSelection === 'last-used' ? 'last-used' : null,
    defaultApprovalModeSelection:
      defaultApprovalModeSelection === 'last-used' ? 'last-used' : null,
    defaultApprovalMode:
      defaultApprovalMode === 'inherit' ? null : defaultApprovalMode,
    defaultEnvironment: defaultEnvironment ?? { kind: 'current' as const },
    workingDirectory: workingDirectory ?? form.workingDirectory ?? '',
    agents: form.agents ?? null,
    defaultAgent: form.defaultAgent ?? null,
    ...(pullRequestWatch !== undefined &&
    JSON.stringify(pullRequestWatch) !==
      JSON.stringify(savedForm?.pullRequestWatch)
      ? { pullRequestWatch }
      : {}),
    ...(options.projectCoordination || options.agentInstructions
      ? {
          goal: form.goal.trim() || null,
          instructions: form.instructions.trim() ? form.instructions : null,
        }
      : {}),
    ...(options.views && views ? { views } : {}),
    ...(options.agentInstructions && rulesAdopted && form.instructions.trim()
      ? { rulesAdopted }
      : {}),
    ...(options.agentInstructions && rulesDismissed ? { rulesDismissed } : {}),
    ...(options.projectCoordination ? projectCoordinationPayload(form) : {}),
  };
}

export function buildProjectForm(project: ProjectConfig): ProjectForm {
  return {
    name: project.name,
    icon: project.icon ?? '',
    iconDisabled: project.iconDisabled ?? false,
    description: project.description ?? '',
    defaultAgent: project.defaultAgent,
    defaultModel: project.defaultModel ?? '',
    // Both fields are required for a project default to apply: the resolvers
    // (`resolveProjectProviderManagedExecution`, `ProviderService`) read
    // `defaultProviderId && defaultModel`. An empty string is sent verbatim on
    // save, which is what makes "clear it" reach the server at all —
    // `JSON.stringify` drops an `undefined` and the old value would survive.
    defaultProviderId: project.defaultProviderId ?? '',
    // NOT `?? 'shared'`: a record with no mode has not chosen the shared
    // checkout, it has chosen nothing, and seeding a concrete value made
    // every unrelated save write one (#2144 slice 2).
    defaultWorkspaceIsolation: project.defaultWorkspaceIsolation ?? 'inherit',
    defaultModelSelection:
      project.defaultModelSelection === 'last-used' ? 'last-used' : 'fixed',
    defaultApprovalModeSelection:
      project.defaultApprovalModeSelection === 'last-used'
        ? 'last-used'
        : 'fixed',
    defaultApprovalMode: isProjectChatApprovalPosture(
      project.defaultApprovalMode,
    )
      ? project.defaultApprovalMode
      : 'inherit',
    defaultEnvironment: project.defaultEnvironment ?? { kind: 'current' },
    workingDirectory: project.workingDirectory ?? '',
    copyEngineChats: project.copyEngineChats !== false,
    agents: project.agents,
    toolDefaults: project.toolDefaults,
    pullRequestWatch: project.pullRequestWatch,
    views: project.views,
    goal: project.goal ?? '',
    instructions: project.instructions ?? '',
    coordinatorEffort: project.coordinatorEffort ?? 'inherit',
    taskEffort: project.taskEffort ?? 'inherit',
    taskModel: project.taskModel ?? '',
    taskProviderId: project.taskProviderId ?? '',
  };
}

/** The shared sentence form, for "indexed 5m ago". */
export function getKnowledgeTimeAgo(iso: string, now = Date.now()): string {
  return relativeTimeAgoFromIso(iso, now);
}

/**
 * What a directory scan reported. An older Station sends only the first three
 * counts, so every other one may be missing and is read as zero.
 */
export interface KnowledgeScanResult {
  /** Files new to the project's knowledge. */
  indexed: number;
  /** Files already there whose content changed, read again. */
  updated?: number;
  /** Files already there and unchanged. */
  alreadyIndexed?: number;
  /** Files read and refused: empty, too large or unreadable. */
  skipped: number;
  /** Files and folders left out by .gitignore, a leading dot or a build folder. */
  ignored?: number;
  /** Folders left out because Station could not use their .gitignore. */
  unreadableFolders?: number;
  /** Folders left unread because they sit too deep in the tree. */
  tooDeepFolders?: number;
  /** The scan stopped before it had looked at everything. */
  limited?: boolean;
}

/**
 * What a scan did, in Station's words and exact counts, e.g. "Added 3 files,
 * refreshed 2 that changed, 14 unchanged, skipped 1 (empty, too large or
 * unreadable). Left out 6 files and folders that are hidden, build folders or
 * named in .gitignore." It names no path, so nothing a scan met can leak
 * through it.
 */
export function knowledgeScanResultText(result: KnowledgeScanResult): string {
  const files = (count: number) => plural(count, 'file');
  const parts = [`Added ${files(result.indexed)}`];
  if (result.updated) parts.push(`refreshed ${result.updated} that changed`);
  if (result.alreadyIndexed) parts.push(`${result.alreadyIndexed} unchanged`);
  if (result.skipped)
    parts.push(`skipped ${result.skipped} (empty, too large or unreadable)`);
  const sentences = [`${parts.join(', ')}.`];
  if (result.ignored)
    sentences.push(
      result.ignored === 1
        ? 'Left out 1 file or folder that is hidden, a build folder or named in .gitignore.'
        : `Left out ${result.ignored} files and folders that are hidden, build folders or named in .gitignore.`,
    );
  if (result.unreadableFolders)
    sentences.push(
      result.unreadableFolders === 1
        ? 'Left out 1 folder because Station could not use its .gitignore.'
        : `Left out ${result.unreadableFolders} folders because Station could not use their .gitignore files.`,
    );
  if (result.tooDeepFolders)
    sentences.push(
      `Left out ${plural(result.tooDeepFolders, 'folder')} nested too deeply to read.`,
    );
  if (result.limited)
    sentences.push(
      "Stopped at Station's limit before looking at everything, so the rest was not indexed.",
    );
  return sentences.join(' ');
}
