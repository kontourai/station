import { Button } from '../components/Button';
import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { Dialog } from '../components/Dialog';
import { LazyBoundary } from '../components/LazyBoundary';
import { Empty, ErrorState, SkeletonBlock } from '../components/state';
import { useNavigationActions } from '../contexts/NavigationContext';
import { useScopedProjectPageViewQuery } from '../contexts/ProjectsContext';
import { useProjectSearch } from '../views/project-page/project-room-navigation';

const loadFiles = () =>
  import('../components/coding-layout/ChatCodingInspectorPanel').then(
    ({ ChatInspectorFiles }) => ({ default: ChatInspectorFiles }),
  );

function BrowseProjectFiles({ slug, close }: { slug: string; close(): void }) {
  const project = useScopedProjectPageViewQuery(slug);
  return (
    <Dialog
      open
      title="Files"
      closeLabel="Close files"
      onClose={close}
      overlayClassName="responsive-sheet"
    >
      {project.isPending ? (
        <SkeletonBlock count={2} label="Loading files" />
      ) : project.isError ? (
        <ErrorState
          title="Couldn't open project files"
          action={<Button onClick={() => void project.refetch()}>Retry</Button>}
        />
      ) : project.isMemberProject ||
        !project.requestScope?.isCurrent() ||
        !project.data ||
        !('workingDirectory' in project.data) ||
        !project.data.workingDirectory ? (
        <Empty label="No project folder is available" />
      ) : (
        <LazyBoundary
          load={loadFiles}
          componentProps={{
            project: { slug, workingDir: project.data.workingDirectory },
          }}
          surface={{ id: 'chat-project-files', label: 'Files' }}
          pending={<SkeletonBlock count={2} label="Loading files" />}
        />
      )}
    </Dialog>
  );
}

export default function ChatsRoute({
  chatId,
  usage,
}: {
  chatId: string | null;
  usage?: true;
}) {
  const params = new URLSearchParams(useProjectSearch());
  const project = params.get('project');
  const { navigate } = useNavigationActions();
  return (
    <>
      <ChatWorkspacePane
        placement="fullscreen"
        conversationScope={project ? 'project' : 'ambient'}
        projectSlug={project ?? undefined}
        ownsDockShortcuts={false}
        chatsRouteId={chatId}
        chatsRouteUsage={usage}
      />
      {project && params.get('inspector') === 'files' && (
        <BrowseProjectFiles
          slug={project}
          close={() => navigate('/chats', { project, inspector: null })}
        />
      )}
    </>
  );
}
