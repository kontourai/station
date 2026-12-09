import type { UnifiedSearchResult } from '@kontourai/station-contracts/unified-search';

export interface WorkSearchProject {
  id?: string;
  slug: string;
  name?: string;
}

export function workSearchProjectName(
  projects: readonly WorkSearchProject[],
  identity: string,
) {
  return (
    projects.find((project) => project.id === identity) ??
    projects.find((project) => project.slug === identity)
  )?.name;
}

export function buildWorkSearchRow(
  result: UnifiedSearchResult,
  projects: readonly WorkSearchProject[],
  projectScope?: string,
) {
  const message = result.kind === 'message';
  const project = result.scope?.projectId;
  return {
    id: result.key,
    title: result.title,
    detail: result.snippet,
    group: [
      message ? 'Message' : 'Task',
      project && !projectScope && workSearchProjectName(projects, project),
      result.currentness.state !== 'current' && result.currentness.state,
    ]
      .filter(Boolean)
      .join(' · '),
    action: message ? 'Read matched message' : 'Open Task',
    exactId:
      result.openIntent.kind === 'task' ? result.openIntent.taskId : undefined,
  };
}

export function workSearchSourceLabel(id: string) {
  if (id === 'station.tasks') return 'Tasks';
  if (id === 'station.messages') return 'Messages';
  return 'Unsupported source';
}
