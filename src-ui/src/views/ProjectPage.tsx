import { useConnections } from '@kontourai/station-connect';
import type { MemberProjectView } from '@kontourai/station-contracts/project';
import type { WorkspacePaneAvailabilityAction } from '@kontourai/station-contracts/workspace-pane-availability';
import {
  StationHttpError,
  useKnowledgeDocsQuery,
  useKnowledgeNamespacesQuery,
  useKnowledgeStatusQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import { useReducer, useState } from 'react';
import { Button } from '../components/Button';
import { useStationExtensionsAccess } from '../components/registry/StationExtensionsAccess';
import { ErrorState, SkeletonBlock } from '../components/state';
import { useNavigation } from '../contexts/NavigationContext';
import {
  type ProjectConfig,
  useScopedProjectPageViewQuery,
} from '../contexts/ProjectsContext';
import { useForegroundProject } from '../hooks/projectForeground';
import { useDegradedQueryState } from '../hooks/useDegradedQueryState';
import { useGitStatus } from '../hooks/useGitStatus';
import { useIsMobile } from '../hooks/useIsMobile';
import { errorText } from '../utils/errorText';
import { ProjectWorkspacePaneModal } from '../workspace-panes/ProjectWorkspacePaneCatalog';
import { useResolvedWorkspacePaneCatalog } from '../workspace-panes/resolvedWorkspacePaneCatalog';
import type { WorkspacePaneAvailabilityCatalogEntry } from '../workspace-panes/workspacePaneAvailabilityPresentation';
import {
  workspacePaneDirectRoute,
  workspacePaneRequiresLayoutIdentity,
} from '../workspace-panes/workspacePaneDirectRoute';
import { COMPUTERS_PATH } from './connections-hub/connection-sections';
import { MemberProjectPage } from './project-page/MemberProjectPage';
import { ProjectFrame } from './project-page/ProjectFrame';
import { ProjectHeldBanner } from './project-page/ProjectHeldBanner';
import { ProjectKnowledgeSection } from './project-page/ProjectKnowledgeSection';
import { ProjectLibrarySection } from './project-page/ProjectLibrarySection';
import { useProjectDestination } from './project-page/ProjectNavigation';
import { ProjectOverviewSection } from './project-page/ProjectOverviewSection';
import { ProjectRoom } from './project-page/ProjectRoom';
import { ProjectSourcesSection } from './project-settings/ProjectSourcesSection';
import './project-page-frame.css';
import './ProjectPage.css';

export function ProjectPage({
  slug,
  page = 'overview',
}: {
  slug: string;
  page?: 'overview' | 'files';
}) {
  const projectQuery = useScopedProjectPageViewQuery(slug);
  const { captureCredentialEvidence, isCredentialEvidenceCurrent } =
    useConnections();
  const evidence = captureCredentialEvidence();
  const selectedNativeRelay = Boolean(
    evidence?.nativeBrokerRoute && isCredentialEvidenceCurrent(evidence),
  );
  const { navigate } = useNavigation();
  const [projectRetrySeq, bumpProjectRetry] = useReducer(
    (n: number) => n + 1,
    0,
  );
  const projectQueryState = useDegradedQueryState({
    isPending: projectQuery.isPending,
    resetKey: projectRetrySeq,
  });
  const requestScope = projectQuery.requestScope;

  if (!requestScope?.isCurrent()) {
    if (selectedNativeRelay) {
      return (
        <div className="project-page">
          <div className="project-page__inner">
            <ErrorState
              title="Sign in to this Station account"
              description="A native relay route is selected. Sign in to its Station account before opening shared Projects."
              action={
                <Button onClick={() => navigate(COMPUTERS_PATH)}>
                  Open Station connections
                </Button>
              }
            />
          </div>
        </div>
      );
    }
    return (
      <div className="project-page">
        <div className="project-page__inner">
          <ErrorState
            title="Station connection unavailable"
            description="Connect to a Station with current access to this Project."
          />
        </div>
      </div>
    );
  }

  if (projectQuery.isError) {
    return (
      <div className="project-page">
        <div className="project-page__inner">
          <ErrorState
            title="Couldn't load project"
            description={
              projectQuery.error instanceof StationHttpError &&
              [401, 403, 404].includes(projectQuery.error.status)
                ? 'This Project is unavailable or your access has changed.'
                : errorText(projectQuery.error)
            }
            action={
              <button type="button" onClick={() => void projectQuery.refetch()}>
                Retry
              </button>
            }
          />
        </div>
      </div>
    );
  }

  if (projectQuery.isPending || !projectQuery.data) {
    if (projectQueryState === 'degraded') {
      return (
        <div className="project-page">
          <div className="project-page__inner">
            <ErrorState
              title="Project is taking longer than expected"
              description="This view hasn't loaded yet."
              action={
                <button
                  type="button"
                  onClick={() => {
                    bumpProjectRetry();
                    void projectQuery.refetch();
                  }}
                >
                  Retry
                </button>
              }
            />
          </div>
        </div>
      );
    }
    return (
      <div className="project-page">
        <div className="project-page__inner">
          <SkeletonBlock count={3} label="Loading project" />
        </div>
      </div>
    );
  }

  if (projectQuery.isMemberProject) {
    return (
      <MemberProjectPage
        project={projectQuery.data as MemberProjectView}
        requestScope={requestScope}
      />
    );
  }

  if (selectedNativeRelay) {
    return (
      <div className="project-page">
        <div className="project-page__inner">
          <ErrorState
            title="This Project is not shared with this account"
            description="Ask a Station operator to share it with you."
          />
        </div>
      </div>
    );
  }

  return (
    <ProjectOperatorPage
      page={page}
      slug={slug}
      project={projectQuery.data as ProjectConfig}
      requestScope={requestScope}
    />
  );
}

function ProjectOperatorPage({
  page,
  slug,
  project,
  requestScope,
}: {
  page: 'overview' | 'files';
  slug: string;
  project: ProjectConfig;
  requestScope: NonNullable<
    ReturnType<typeof useScopedProjectPageViewQuery>['requestScope']
  >;
}) {
  const { setLayout, navigate } = useNavigation();
  useForegroundProject(project.id);
  const { destination, room, openRoom, openThread, leaveRoom } =
    useProjectDestination(slug);
  const roomScreen = useIsMobile() && destination === 'room';
  const overview = page === 'overview' && destination !== 'room';
  const extensionAccess = useStationExtensionsAccess();
  // #801: the page renders as soon as the *project* query settles, so a
  // layouts fetch still in flight used to reach the section as an empty array
  // and render the empty state for a project that has layouts.
  const {
    data: layouts = [],
    isLoading: layoutsLoading,
    isFetching: layoutsFetching,
    isError: layoutsError,
  } = useProjectLayoutsQuery(slug, {
    // IndexedDB can still hold the list from before an applied layout.
    refetchOnMount: 'always',
  });
  const layoutsPending = layoutsLoading || layoutsFetching;
  const layoutOpenNotice = layoutsPending
    ? 'Layouts are still loading.'
    : layoutsError
      ? "Couldn't load layouts. Close this picker and retry."
      : undefined;
  const git = useGitStatus(slug, project.workingDirectory);
  const gitStatus = git.isError ? undefined : git.data;
  const {
    data: docs = [],
    isPending: docsPending,
    isError: docsError,
    error: docsFailure,
    refetch: refetchDocs,
  } = useKnowledgeDocsQuery(slug);
  const knowledgeStatusQuery = useKnowledgeStatusQuery(slug);
  const knowledgeStatus = knowledgeStatusQuery.data;
  const namespacesQuery = useKnowledgeNamespacesQuery(slug);
  const namespaces = namespacesQuery.data ?? [];
  const paneCatalog = useResolvedWorkspacePaneCatalog(slug);

  const [showAddPane, setShowAddPane] = useState(false);
  const [layoutOpenBlocked, setLayoutOpenBlocked] = useState(false);
  function openPane(entry: WorkspacePaneAvailabilityCatalogEntry) {
    if (!entry.instance) return;
    const requiresLayout = workspacePaneRequiresLayoutIdentity(
      entry.descriptor,
    );
    if (requiresLayout && layoutOpenNotice) {
      setLayoutOpenBlocked(true);
      return;
    }
    setShowAddPane(false);
    // Every renderer in today's closed `requiresLayout` set reads Coding
    // layout configuration, so Coding is the intentional host capability.
    // Making this generic requires a versioned descriptor field naming its
    // accepted layout type(s), plus parser and retained-LayoutTab adaptation
    // checks so contributed routing metadata cannot bypass integrity checks.
    const hostingLayout = requiresLayout
      ? layouts.find(
          (layout: { slug: string; type?: string }) => layout.type === 'coding',
        )
      : undefined;
    const directRoute = workspacePaneDirectRoute(
      slug,
      entry.descriptor,
      entry.instance,
      hostingLayout?.slug,
    );
    if (!directRoute) {
      // Layout-bound panes cannot manufacture workspace identity. Start the
      // existing layout creation flow instead of advertising a route that is
      // guaranteed to reject the user on its next screen.
      setLayoutOpenBlocked(true);
      return;
    }
    if (hostingLayout && requiresLayout) {
      setLayout(slug, hostingLayout.slug);
    }
    navigate(directRoute);
  }

  function canExecutePaneAction(
    _entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ) {
    return (
      action.code === 'retry-availability-check' ||
      action.code === 'enable-distribution'
    );
  }

  function handlePaneAction(
    _entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ): string {
    if (action.code === 'retry-availability-check') {
      void paneCatalog.refetch();
      return 'Checking the current pane availability.';
    }
    if (action.code === 'enable-distribution') {
      navigate('/registry/layouts');
      return 'Opening Browse layouts to review distribution.';
    }
    return 'This build can explain the requirement but cannot complete that step from the pane catalog.';
  }

  return (
    <ProjectFrame
      project={project}
      selected={
        destination === 'room'
          ? undefined
          : page === 'files'
            ? '@files'
            : '@overview'
      }
      branch={gitStatus?.isRepo ? gitStatus.branch : undefined}
    >
      <div
        className={`project-page project-page--space${roomScreen ? ' project-page--room-screen' : ''}`}
      >
        <div className="project-page__inner project-page__space">
          {!roomScreen && (
            <ProjectHeldBanner slug={slug} lifecycle={project.lifecycle} />
          )}
          <section className="project-page__content">
            {overview && (
              <ProjectOverviewSection
                project={project}
                gitStatus={gitStatus}
                layouts={layouts}
              />
            )}
            {destination === 'room' && (
              <ProjectRoom
                slug={slug}
                projectId={project.id}
                requestScope={requestScope}
                variant="full"
                onOpenRoom={openRoom}
                routeChannel={{ id: room.channelId }}
                onRouteChannel={openRoom}
                thread={{ rootId: room.threadId, open: openThread }}
                {...(roomScreen
                  ? {
                      screen: {
                        backLabel: `Back to ${project.name || slug}`,
                        onBack: leaveRoom,
                      },
                    }
                  : {})}
              />
            )}

            {page === 'files' && (
              <section aria-label="Files">
                <ProjectLibrarySection slug={slug} />
                <ProjectSourcesSection
                  slug={slug}
                  projectId={project.id}
                  showRepositories
                  actions={
                    <Button onClick={() => setShowAddPane(true)}>
                      Add a pane
                    </Button>
                  }
                />
                {namespacesQuery.isError && (
                  <ErrorState
                    title="Couldn't load document categories"
                    description={errorText(namespacesQuery.error)}
                    action={
                      <Button onClick={() => void namespacesQuery.refetch()}>
                        Retry categories
                      </Button>
                    }
                  />
                )}
                {knowledgeStatusQuery.isError && (
                  <ErrorState
                    title="Couldn't load indexing status"
                    description={errorText(knowledgeStatusQuery.error)}
                    action={
                      <Button
                        onClick={() => void knowledgeStatusQuery.refetch()}
                      >
                        Retry indexing status
                      </Button>
                    }
                  />
                )}
                {docsPending ? (
                  <SkeletonBlock count={2} label="Loading project documents" />
                ) : (
                  <ProjectKnowledgeSection
                    slug={slug}
                    projectId={project.id}
                    projectWorkingDirectory={project.workingDirectory}
                    docs={docs}
                    docsError={docsError}
                    docsFailure={docsFailure}
                    onRetryDocs={() => void refetchDocs()}
                    namespaces={namespaces}
                    knowledgeStatus={knowledgeStatus}
                  />
                )}
              </section>
            )}
          </section>
          {extensionAccess.dialog}
          <ProjectWorkspacePaneModal
            show={showAddPane}
            notice={layoutOpenBlocked ? layoutOpenNotice : undefined}
            entries={paneCatalog.entries}
            loading={paneCatalog.isLoading}
            error={paneCatalog.isError}
            hasData={paneCatalog.data !== undefined}
            retrying={paneCatalog.isFetching}
            onRetry={() => void paneCatalog.refetch()}
            onSelect={openPane}
            onAction={handlePaneAction}
            canExecuteAction={canExecutePaneAction}
            onReviewExtensions={extensionAccess.review}
            onClose={() => setShowAddPane(false)}
          />
        </div>
      </div>
    </ProjectFrame>
  );
}
