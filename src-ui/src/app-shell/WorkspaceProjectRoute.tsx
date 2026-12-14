import { lazy } from 'react';
import type { NavigationView } from '../types';
import { WorkspacePaneHostActionsFrame } from '../workspace-panes/WorkspacePaneHostActions';

const ChatsRoute = lazy(() => import('./ChatsRoute'));
const ProjectLayoutRenderer = lazy(() =>
  import('./ProjectLayoutRenderer').then((module) => ({
    default: module.ProjectLayoutRenderer,
  })),
);
const WorkspacePaneRouteView = lazy(() =>
  import('../workspace-panes/WorkspacePaneRouteView').then((module) => ({
    default: module.WorkspacePaneRouteView,
  })),
);

export function WorkspaceProjectRoute({
  route,
  projectName,
}: {
  projectName?: string;
  route: Extract<
    NavigationView,
    { type: 'chats' | 'layout' | 'workspace-pane' }
  >;
}) {
  if (route.type === 'chats')
    return <ChatsRoute chatId={route.chatId ?? null} usage={route.usage} />;

  const { projectSlug, layoutSlug } = route;
  return (
    <WorkspacePaneHostActionsFrame projectSlug={projectSlug}>
      {route.type === 'layout' ? (
        <ProjectLayoutRenderer
          projectSlug={projectSlug}
          projectName={projectName}
          layoutSlug={route.layoutSlug}
        />
      ) : (
        <WorkspacePaneRouteView
          projectSlug={projectSlug}
          projectName={projectName}
          layoutSlug={layoutSlug}
          descriptorId={route.descriptorId}
          instanceId={route.instanceId}
        />
      )}
    </WorkspacePaneHostActionsFrame>
  );
}
