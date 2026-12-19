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
  const chat = result.kind === 'session';
  const message = result.kind === 'message';
  const project = result.scope?.projectId;
  return {
    id: result.key,
    ...workResultLabel(
      result,
      project && !projectScope
        ? workSearchProjectName(projects, project)
        : undefined,
    ),
    action: chat ? 'Open chat' : message ? 'Read matched message' : 'Open Task',
    exactId:
      result.openIntent.kind === 'task' ? result.openIntent.taskId : undefined,
  };
}

function workResultLabel(row: UnifiedSearchResult, project?: string) {
  return {
    title: row.title,
    ...(row.kind === 'message'
      ? { messageExcerpt: row.snippet }
      : { detail: row.snippet }),
    group: [
      row.kind === 'message'
        ? 'Message'
        : row.kind === 'session'
          ? 'Linked pull request'
          : 'Task',
      project,
      row.currentness.state !== 'current' && row.currentness.state,
    ]
      .filter(Boolean)
      .join(' · '),
  };
}

export function workSearchSourceLabel(id: string) {
  if (id === 'station.tasks') return 'Tasks';
  if (id === 'station.messages') return 'Messages';
  if (id === 'station.linked-pull-requests') return 'Linked pull requests';
  return 'Unsupported source';
}
