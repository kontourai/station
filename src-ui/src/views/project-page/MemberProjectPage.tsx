import type { MemberProjectView } from '@kontourai/station-contracts/project';
import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';
import { taskStatusLabel } from '@kontourai/station-contracts/task-graph';
import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import {
  projectTaskHistory,
  SharedTaskHistoryList,
} from '../../components/conversation/SharedTaskHistoryList';
import { displayableProjectIcon } from '../../components/icons/ProjectIcon';
import { LazyBoundary } from '../../components/LazyBoundary';
import { PageSection } from '../../components/PageSection';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { ToolLibraryClientContext } from '../agent-editor/ToolLibraryContext';
import { MemberProjectLessons } from '../learning-review/PublishedLessons';
import { AccessSection } from '../project-settings/AccessSection';
import { ProjectAgentsPanel } from '../project-settings/ProjectAgentsPanel';
import { ProjectFrame } from './ProjectFrame';
import { useProjectDestination } from './ProjectNavigation';
import { ProjectRoom } from './ProjectRoom';
import { useListScrollMemory } from './useListScrollMemory';
import {
  useScopedMemberProjectSharedTaskDetails,
  useScopedMemberProjectSharedTasksQuery,
} from './useMemberProjectSharedWork';
import '../ProjectPage.css';
import { MemberProjectHeader } from './ProjectPageHeader';
import '../project-page-frame.css';
import './MemberProjectPage.css';
import { StatusChip } from '../../components/StatusChip';

const loadMemberConversations = () =>
  import('../../components/project-conversations/ProjectConversationList').then(
    (module) => ({ default: module.ProjectConversationList }),
  );

const loadProjectAgentRoster = () =>
  import('../../components/room/ProjectAgentRoster');

type RequestScope = ReturnType<typeof useHostRequestAuthorityScope>;

export function MemberProjectPage({
  project,
  requestScope,
  accessWriteDisabledReason,
  supportsPublishedLessons = false,
}: {
  project: MemberProjectView;
  requestScope: NonNullable<RequestScope>;
  accessWriteDisabledReason?: string;
  supportsPublishedLessons?: boolean;
}) {
  const { destination, room, openRoom, openThread, leaveRoom } =
    useProjectDestination(project.slug);
  // #4795: a channel is its own full screen on a phone.
  const phone = useIsMobile();
  const roomScreen = phone && destination === 'room';
  const listShown = phone && destination === 'overview';
  const pageRef = useRef<HTMLDivElement>(null);
  const { openFromList } = useListScrollMemory(
    JSON.stringify([requestScope.authorityKey, project.slug]),
    pageRef,
    listShown,
    roomScreen,
  );
  const pathname = useNavigation((state) => state.pathname);
  const canManageMembers = project.actions.includes('manage-members');
  const settings = canManageMembers && pathname.endsWith('/settings');
  const overview = destination === 'overview' && !settings;
  const tasks = destination === 'tasks' && !settings;
  // A link can name one shared Task (`?share=`). One that is no longer in the
  // list opens nothing.
  const [selectedShareId, setSelectedShareId] = useState(() =>
    new URLSearchParams(window.location.search).get('share'),
  );
  const [toolsProjectId, setToolsProjectId] = useState<string>();
  const [rosterProjectId, setRosterProjectId] = useState<string>();
  const sharedWork = useScopedMemberProjectSharedTasksQuery(
    { id: project.id, slug: project.slug },
    requestScope,
  );
  const refreshSharedWork = () => void sharedWork.refetch();
  const refreshDisabled = !requestScope.isCurrent() || sharedWork.isFetching;
  const selectedWork = sharedWork.data?.find(
    (item) => item.shareId === selectedShareId,
  );

  return (
    <ProjectFrame
      project={project}
      member
      canManageMembers={canManageMembers}
      selected={
        settings
          ? '@settings'
          : overview
            ? '@overview'
            : destination === 'tasks'
              ? 'tasks'
              : undefined
      }
    >
      <div
        ref={pageRef}
        className={`project-page project-page--space${roomScreen ? ' project-page--room-screen' : ''}`}
      >
        <div className="project-page__inner project-page__space">
          {/* The one icon rule every surface uses. It refuses a URL or a path,
            so the native relay view never issues a raw image request outside
            the broker; a validated data: image is inline bytes and draws.
            `ProjectIcon` applies the same rule; it is stated again here
            because this is the broker boundary, so a header that stopped
            using `ProjectIcon` could not start loading remote images. */}
          {!roomScreen && !tasks && (
            <MemberProjectHeader
              project={{
                ...project,
                icon: displayableProjectIcon(project.icon),
              }}
              onRefresh={refreshSharedWork}
              refreshDisabled={refreshDisabled}
            />
          )}
          <div className="project-page__layout">
            <section className="project-page__content">
              {listShown && (
                <LazyBoundary
                  load={loadMemberConversations}
                  pending={
                    <SkeletonBlock label="Loading project conversations" />
                  }
                  shareAcrossMounts
                  componentProps={{
                    variant: 'page',
                    project,
                    requestScope,
                    member: {
                      isCurrent: requestScope.isCurrent,
                    },
                    onOpenChannel: (id) => openFromList(() => openRoom(id)),
                  }}
                />
              )}
              <div hidden={(!overview || listShown) && destination !== 'room'}>
                <ProjectRoom
                  slug={project.slug}
                  projectId={project.id}
                  requestScope={requestScope}
                  variant={destination === 'room' ? 'full' : 'preview'}
                  onOpenRoom={openRoom}
                  {...(destination === 'room'
                    ? {
                        routeChannel: { id: room.channelId },
                        onRouteChannel: openRoom,
                        thread: { rootId: room.threadId, open: openThread },
                      }
                    : {})}
                  {...(roomScreen
                    ? {
                        screen: {
                          backLabel: `Back to ${project.name}`,
                          onBack: leaveRoom,
                        },
                      }
                    : {})}
                />
              </div>
              {settings && (
                <details>
                  <summary>Project access</summary>
                  <AccessSection
                    slug={project.slug}
                    projectId={project.id}
                    allowEnableSharing={false}
                    writeDisabledReason={accessWriteDisabledReason}
                  />
                </details>
              )}
              {settings &&
                (toolsProjectId === project.id ? (
                  <ToolLibraryClientContext.Provider
                    value={{
                      apiBase: requestScope.apiBase,
                      options: { requestScope },
                    }}
                  >
                    <ProjectAgentsPanel project={project} />
                  </ToolLibraryClientContext.Provider>
                ) : (
                  <Button onClick={() => setToolsProjectId(project.id)}>
                    Agents and tools
                  </Button>
                ))}
              {/* Read only on request, like the tool library above. A relay
                  connection cannot reach it, the same as published lessons. */}
              {overview &&
                supportsPublishedLessons &&
                project.actions.includes('execute') &&
                (rosterProjectId === project.id ? (
                  <LazyBoundary
                    load={loadProjectAgentRoster}
                    componentProps={{
                      scope: requestScope,
                      projectSlug: project.slug,
                      requested: true,
                    }}
                    pending={<SkeletonBlock label="Loading Project agents" />}
                  />
                ) : (
                  <Button onClick={() => setRosterProjectId(project.id)}>
                    Project agents
                  </Button>
                ))}
              <div hidden={!tasks}>
                <PageSection
                  title="Shared work"
                  region
                  bodyClassName="member-project-shared-work"
                  actions={
                    <Button
                      onClick={refreshSharedWork}
                      disabled={refreshDisabled}
                    >
                      Refresh shared work
                    </Button>
                  }
                >
                  {sharedWork.isPending ? (
                    <SkeletonBlock count={2} label="Loading shared work" />
                  ) : sharedWork.isError ? (
                    <ErrorState
                      title="Shared work is unavailable"
                      description={
                        sharedWork.error instanceof Error &&
                        'status' in sharedWork.error &&
                        [401, 403, 404].includes(
                          Number(sharedWork.error.status),
                        )
                          ? 'Your access may have changed. Refresh the Project to check again.'
                          : "Couldn't load the work shared with this account."
                      }
                      action={
                        <Button
                          onClick={refreshSharedWork}
                          disabled={refreshDisabled}
                        >
                          Retry
                        </Button>
                      }
                    />
                  ) : sharedWork.data.length === 0 ? (
                    <Empty
                      variant="compact"
                      label="There is no shared work in this Project yet."
                    />
                  ) : (
                    <ul aria-label="Shared work items">
                      {sharedWork.data.map((item) => (
                        <li key={`${item.shareId}:${item.task.id}`}>
                          <strong>{item.task.title}</strong>
                          <StatusChip tone="neutral">
                            {taskStatusLabel(item.task.status)}
                          </StatusChip>
                          <Button
                            aria-expanded={selectedShareId === item.shareId}
                            onClick={() =>
                              setSelectedShareId((current) =>
                                current === item.shareId ? null : item.shareId,
                              )
                            }
                          >
                            {selectedShareId === item.shareId
                              ? 'Hide shared item details'
                              : `Read shared item: ${item.task.title}`}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {selectedWork ? (
                    <SharedWorkDetails
                      project={project}
                      sharedTask={selectedWork}
                      supportsPublishedLessons={supportsPublishedLessons}
                      requestScope={requestScope}
                    />
                  ) : null}
                </PageSection>
              </div>
            </section>
          </div>
        </div>
      </div>
    </ProjectFrame>
  );
}

function SharedWorkDetails({
  project,
  sharedTask,
  requestScope,
  supportsPublishedLessons,
}: {
  project: MemberProjectView;
  sharedTask: ProjectSharedTaskSummary;
  supportsPublishedLessons: boolean;
  requestScope: NonNullable<RequestScope>;
}) {
  const { publication, publicationIsCurrent, history, document } =
    useScopedMemberProjectSharedTaskDetails(
      { id: project.id, slug: project.slug },
      sharedTask,
      requestScope,
    );
  const canDisplaySharedDetails =
    publicationIsCurrent && requestScope.isCurrent();

  return (
    <section
      className="member-project-shared-details"
      aria-label={`Shared item details for ${sharedTask.task.title}`}
    >
      <h3>{sharedTask.task.title}</h3>
      <section aria-label="Shared publication">
        <h4>Publication</h4>
        <Button
          size="sm"
          disabled={!requestScope.isCurrent() || publication.isFetching}
          pending={publication.isFetching}
          onClick={() => void publication.refetch()}
        >
          Refresh publication status
        </Button>
        {publication.isPending ? (
          <SkeletonBlock count={1} label="Checking shared publication" />
        ) : publication.isError ? (
          <p role="status">Publication is unavailable for this account.</p>
        ) : publication.data?.kind === 'shared' ? (
          <p role="status">
            Shared on{' '}
            <time dateTime={publication.data.publication.sharedAt}>
              {new Date(publication.data.publication.sharedAt).toLocaleString()}
            </time>
          </p>
        ) : (
          <p role="status">This shared item is no longer published.</p>
        )}
      </section>
      {canDisplaySharedDetails && supportsPublishedLessons && (
        <MemberProjectLessons
          key={JSON.stringify([
            requestScope.apiBase,
            requestScope.authorityKey,
            project.id,
            sharedTask.shareId,
          ])}
          slug={project.slug}
          projectId={project.id}
          authority={requestScope}
        />
      )}
      <section aria-label="Shared history">
        <h4>History</h4>
        <SharedTaskHistoryList
          records={projectTaskHistory(history.data?.pages ?? []).records}
          readable={canDisplaySharedDetails && !history.readDenied}
          pending={history.isPending}
          failed={history.isError}
          outcome={projectTaskHistory(history.data?.pages ?? []).outcome}
          hasEarlier={history.hasNextPage}
          loadingEarlier={history.isFetchingNextPage}
          onLoadEarlier={() => void history.fetchNextPage()}
          onRetry={() =>
            void (history.isFetchNextPageError
              ? history.fetchNextPage()
              : history.refetch())
          }
        />
      </section>
      <section aria-label="Shared document">
        <h4>Document</h4>
        {!canDisplaySharedDetails ? (
          <p role="status">
            The document is hidden until a current publication is confirmed.
          </p>
        ) : document.isPending ? (
          <SkeletonBlock count={1} label="Loading shared document" />
        ) : document.isError || document.data?.kind !== 'snapshot' ? (
          <p role="status">Shared document is unavailable.</p>
        ) : (
          <pre>{document.data.text}</pre>
        )}
      </section>
    </section>
  );
}
