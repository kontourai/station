import { BUILTIN_REVIEW_LAYOUT } from '@kontourai/station-contracts/layout';
import type { MemberProjectView } from '@kontourai/station-contracts/project';
import { InlineLink } from '../components/InlineLink';
import { useNavigationActions } from '../contexts/NavigationContext';
import { useScopedProjectPageViewQuery } from '../contexts/ProjectsContext';
import type { NavigationView } from '../types';
import { MemberProjectPage } from '../views/project-page/MemberProjectPage';
import { ProjectFrame } from '../views/project-page/ProjectFrame';
import {
  ProjectLoadState,
  useSelectedNativeRelay,
} from '../views/project-page/ProjectLoadState';
import { WorkspacePaneHostActionsFrame } from '../workspace-panes/WorkspacePaneHostActions';
import '../views/ProjectPage.css';
import { routeLazy } from './route-lazy';

const ChatsRoute = routeLazy(() => import('./ChatsRoute'));
const ProjectPage = routeLazy(() =>
  import('../views/ProjectPage').then(({ ProjectPage }) => ({
    default: ProjectPage,
  })),
);
const ProjectAdminRoute = routeLazy(() =>
  import('./ProjectAdminRoute').then(({ ProjectAdminRoute }) => ({
    default: ProjectAdminRoute,
  })),
);
const ProjectLayoutRenderer = routeLazy(() =>
  import('./ProjectLayoutRenderer').then(({ ProjectLayoutRenderer }) => ({
    default: ProjectLayoutRenderer,
  })),
);
const WorkspacePaneRouteView = routeLazy(() =>
  import('../workspace-panes/WorkspacePaneRouteView').then(
    ({ WorkspacePaneRouteView }) => ({ default: WorkspacePaneRouteView }),
  ),
);
const ProjectFlowConsoleView = routeLazy(() =>
  import('../views/ProjectFlowConsoleView').then(
    ({ ProjectFlowConsoleView }) => ({ default: ProjectFlowConsoleView }),
  ),
);
const ConsoleBoardView = routeLazy(() =>
  import('../views/ConsoleBoardView').then(({ ConsoleBoardView }) => ({
    default: ConsoleBoardView,
  })),
);
const ReviewLayout = routeLazy(() =>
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
    return <ChatsRoute chatId={route.chatId ?? null} usage={route.usage} />;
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
  const selectedNativeRelay = useSelectedNativeRelay();
  const { setProject } = useNavigationActions();
  if (
    !query.requestScope?.isCurrent() ||
    query.isError ||
    query.isPending ||
    !query.data
  ) {
    return <ProjectLoadState slug={slug} query={query} />;
  }
  if (query.isMemberProject) {
    return (
      <MemberProjectPage
        project={query.data as MemberProjectView}
        requestScope={query.requestScope}
        supportsPublishedLessons={!selectedNativeRelay}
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
        <div className="project-page__layout project-detail">
          <InlineLink to={`/projects/${encodeURIComponent(slug)}`}>
            ‹ Overview
          </InlineLink>
          <ProjectFlowConsoleView projectSlug={slug} runId={route.runId} />
        </div>
      );
      break;
    case 'layout':
      if (route.layoutSlug === BUILTIN_REVIEW_LAYOUT.slug) {
        content = (
          <div className="project-page__layout project-detail">
            <InlineLink
              to={`/projects/${encodeURIComponent(slug)}/layouts/tasks`}
            >
              ‹ Tasks
            </InlineLink>
            <ReviewLayout
              projectSlug={slug}
              projectName={query.data.name}
              layoutSlug="review"
              config={{}}
            />
          </div>
        );
      } else {
        selected = route.layoutSlug;
        content = (
          <ProjectLayoutRenderer
            projectSlug={slug}
            projectName={query.data.name}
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
          projectName={query.data.name}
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
