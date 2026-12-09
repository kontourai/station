import { BUILTIN_REVIEW_LAYOUT } from '@kontourai/station-contracts/layout';
import type { MemberProjectView } from '@kontourai/station-contracts/project';
import { lazy } from 'react';
import { ErrorState, SkeletonBlock } from '../components/state';
import { useNavigationActions } from '../contexts/NavigationContext';
import { useScopedProjectPageViewQuery } from '../contexts/ProjectsContext';
import type { NavigationView } from '../types';
import { MemberProjectPage } from '../views/project-page/MemberProjectPage';
import { ProjectFrame } from '../views/project-page/ProjectFrame';
import { WorkspacePaneHostActionsFrame } from '../workspace-panes/WorkspacePaneHostActions';

const ChatsRoute = lazy(() => import('./ChatsRoute'));
const ProjectPage = lazy(() =>
  import('../views/ProjectPage').then(({ ProjectPage }) => ({
    default: ProjectPage,
  })),
);
const ProjectAdminRoute = lazy(() =>
  import('./ProjectAdminRoute').then(({ ProjectAdminRoute }) => ({
    default: ProjectAdminRoute,
  })),
);
const ProjectLayoutRenderer = lazy(() =>
  import('./ProjectLayoutRenderer').then(({ ProjectLayoutRenderer }) => ({
    default: ProjectLayoutRenderer,
  })),
);
const WorkspacePaneRouteView = lazy(() =>
  import('../workspace-panes/WorkspacePaneRouteView').then(
    ({ WorkspacePaneRouteView }) => ({ default: WorkspacePaneRouteView }),
  ),
);
const ProjectFlowConsoleView = lazy(() =>
  import('../views/ProjectFlowConsoleView').then(
    ({ ProjectFlowConsoleView }) => ({ default: ProjectFlowConsoleView }),
  ),
);
const ConsoleBoardView = lazy(() =>
  import('../views/ConsoleBoardView').then(({ ConsoleBoardView }) => ({
    default: ConsoleBoardView,
  })),
);
const ReviewLayout = lazy(() =>
  import('../components/review/ReviewLayout').then(({ ReviewLayout }) => ({
    default: ReviewLayout,
  })),
);

export type WorkspaceProjectView = Extract<
  NavigationView,
  {
    type:
      | 'chats'
      | 'project'
      | 'project-files'
      | 'project-edit'
      | 'layout'
      | 'workspace-pane'
      | 'project-session-board'
      | 'project-flow-console';
  }
>;

export function WorkspaceProjectRoute({
  route,
  onReturnToOutlet,
}: {
  route: WorkspaceProjectView;
  onReturnToOutlet?: () => void;
}) {
  if (route.type === 'chats')
    return <ChatsRoute chatId={route.chatId ?? null} />;
  if (route.type === 'project' || route.type === 'project-files') {
    return (
      <ProjectPage
        slug={route.slug}
        page={route.type === 'project-files' ? 'files' : 'overview'}
      />
    );
  }
  return <ProjectSubpage route={route} onReturnToOutlet={onReturnToOutlet} />;
}

function ProjectSubpage({
  route,
  onReturnToOutlet,
}: {
  route: Exclude<
    WorkspaceProjectView,
    { type: 'chats' | 'project' | 'project-files' }
  >;
  onReturnToOutlet?: () => void;
}) {
  const slug = 'slug' in route ? route.slug : route.projectSlug;
  const query = useScopedProjectPageViewQuery(slug);
  const { setProject, setLayout } = useNavigationActions();
  if (query.isError || !query.requestScope?.isCurrent()) {
    return (
      <ErrorState
        title="Couldn't load project"
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (!query.data) return <SkeletonBlock label="Loading project" />;
  if (query.isMemberProject) {
    return (
      <MemberProjectPage
        project={query.data as MemberProjectView}
        requestScope={query.requestScope}
      />
    );
  }

  let selected: string | undefined;
  let content: React.ReactNode;
  switch (route.type) {
    case 'project-edit':
      selected = '@settings';
      content = (
        <ProjectAdminRoute
          route={route}
          onReturnToOutlet={onReturnToOutlet ?? (() => setProject(slug))}
        />
      );
      break;
    case 'project-session-board':
      selected = '@session-board';
      content = <ConsoleBoardView projectSlug={slug} />;
      break;
    case 'project-flow-console':
      content = (
        <>
          <button
            type="button"
            className="text-link"
            onClick={() => setProject(slug)}
          >
            ‹ Overview
          </button>
          <ProjectFlowConsoleView projectSlug={slug} runId={route.runId} />
        </>
      );
      break;
    case 'layout':
      if (route.layoutSlug === BUILTIN_REVIEW_LAYOUT.slug) {
        content = (
          <>
            <button
              type="button"
              className="text-link"
              onClick={() => setLayout(slug, 'tasks')}
            >
              ‹ Tasks
            </button>
            <ReviewLayout projectSlug={slug} layoutSlug="review" config={{}} />
          </>
        );
      } else {
        selected = route.layoutSlug;
        content = (
          <ProjectLayoutRenderer
            projectSlug={slug}
            layoutSlug={route.layoutSlug}
          />
        );
      }
      break;
    case 'workspace-pane':
      selected = route.layoutSlug;
      content = (
        <WorkspacePaneRouteView
          projectSlug={slug}
          layoutSlug={route.layoutSlug}
          descriptorId={route.descriptorId}
          instanceId={route.instanceId}
        />
      );
  }

  return (
    <ProjectFrame project={query.data} selected={selected}>
      {route.type === 'layout' || route.type === 'workspace-pane' ? (
        <WorkspacePaneHostActionsFrame projectSlug={slug}>
          {content}
        </WorkspacePaneHostActionsFrame>
      ) : (
        content
      )}
    </ProjectFrame>
  );
}
