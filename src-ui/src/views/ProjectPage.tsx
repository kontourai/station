import type { MemberProjectView } from '@kontourai/station-contracts/project';
import { WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-coding-panels';
import { parseWorkspacePaneInstance } from '@kontourai/station-contracts/workspace-pane';
import type { WorkspacePaneAvailabilityAction } from '@kontourai/station-contracts/workspace-pane-availability';
import {
  useKnowledgeDocsQuery,
  useKnowledgeNamespacesQuery,
  useKnowledgeStatusQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import { useEffect, useEffectEvent, useState } from 'react';
import { findWorkspacePaneHostLayout } from '../app-shell/project-layout-kind';
import { Button } from '../components/Button';
import { LazyBoundary } from '../components/LazyBoundary';
import { PageSection } from '../components/PageSection';
import { useStationExtensionsAccess } from '../components/registry/StationExtensionsAccess';
import { ErrorState, SkeletonBlock } from '../components/state';
import { useNavigation } from '../contexts/NavigationContext';
import {
  type ProjectConfig,
  useScopedProjectPageViewQuery,
} from '../contexts/ProjectsContext';
import { useRegionModelOptional } from '../contexts/RegionModelContext';
import {
  describeOpenInRegionRefusal,
  openInRegion,
} from '../contexts/useOpenInRegion';
import { useForegroundProject } from '../hooks/projectForeground';
import { useGitStatus } from '../hooks/useGitStatus';
import { useIsMobile } from '../hooks/useIsMobile';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { settledHeight, useSettledHeightRef } from '../lib/settled-height';
import { regionSurfaceOfDescriptor } from '../regions/region-surface-panes';
import { errorText } from '../utils/errorText';
import { describeStationFailure } from '../utils/stationFailure';
import { ProjectWorkspacePaneModal } from '../workspace-panes/ProjectWorkspacePaneCatalog';
import { useResolvedWorkspacePaneCatalog } from '../workspace-panes/resolvedWorkspacePaneCatalog';
import type { WorkspacePaneAvailabilityCatalogEntry } from '../workspace-panes/workspacePaneAvailabilityPresentation';
import {
  workspacePaneDirectRoute,
  workspacePaneRequiresLayoutIdentity,
} from '../workspace-panes/workspacePaneDirectRoute';
import { MemberProjectPage } from './project-page/MemberProjectPage';
import { ProjectFrame } from './project-page/ProjectFrame';
import { ProjectHeldBanner } from './project-page/ProjectHeldBanner';
import { ProjectKnowledgeSection } from './project-page/ProjectKnowledgeSection';
import {
  ProjectLoadState,
  useSelectedNativeRelay,
} from './project-page/ProjectLoadState';
import { useProjectDestination } from './project-page/ProjectNavigation';
import { ProjectOverviewSection } from './project-page/ProjectOverviewSection';
import { ProjectRoom } from './project-page/ProjectRoom';
import { ProjectSourcesSection } from './project-settings/ProjectSourcesSection';
import { LazyWorkMap } from './work-follow-up/LazyWorkMap';
import './project-page-frame.css';
import './ProjectPage.css';
import { branchLabel, branchPhrase } from '../utils/branchLabel';

const loadLibrary = () =>
  import('./project-page/ProjectLibrarySection').then(
    ({ ProjectLibrarySection }) => ({ default: ProjectLibrarySection }),
  );

const loadKnowledgeSources = () =>
  import('./project-settings/ProjectKnowledgeSources');

export function ProjectPage({
  slug,
  page = 'overview',
}: {
  slug: string;
  page?: 'overview' | 'files';
}) {
  const projectQuery = useScopedProjectPageViewQuery(slug);
  const selectedNativeRelay = useSelectedNativeRelay();
  const requestScope = projectQuery.requestScope;
  if (
    !requestScope?.isCurrent() ||
    projectQuery.isError ||
    projectQuery.isPending ||
    !projectQuery.data
  ) {
    return <ProjectLoadState query={projectQuery} />;
  }

  if (projectQuery.isMemberProject) {
    return (
      <MemberProjectPage
        project={projectQuery.data as MemberProjectView}
        requestScope={requestScope}
        supportsPublishedLessons={!selectedNativeRelay}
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
  const { navigate } = useNavigation();
  const regionModel = useRegionModelOptional();
  useForegroundProject(project.id);
  const { destination, room, openRoom, openThread, leaveRoom } =
    useProjectDestination(slug);
  const roomScreen = useIsMobile() && destination === 'room';
  const overview = page === 'overview' && destination !== 'room';
  const workMap = useSurfaceVisibilityFlags().has('work-follow-up');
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
  const branch = gitStatus?.isRepo ? branchLabel(gitStatus) : undefined;
  // The header's branch tag arrives with the git read and pushed the views
  // right. While that read is out its slot holds the width the tag last
  // settled at on this device (lib/settled-height.ts). The memory lives here,
  // not in ProjectFrame, so the shared frame's chunk does not import it.
  const branchWidthId = `project-branch-width:${slug}`;
  const branchReserve =
    !branch && git.isLoading ? settledHeight(branchWidthId) : undefined;
  const recordBranchWidth = useSettledHeightRef(
    branch ? branchWidthId : undefined,
    'inline',
  );
  const {
    data: docs = [],
    isPending: docsPending,
    isError: docsError,
    error: docsFailure,
    refetch: refetchDocs,
  } = useKnowledgeDocsQuery(slug, undefined, { enabled: page === 'files' });
  const knowledgeStatusQuery = useKnowledgeStatusQuery(slug, {
    enabled: page === 'files',
  });
  const knowledgeStatus = knowledgeStatusQuery.data;
  const namespacesQuery = useKnowledgeNamespacesQuery(slug, {
    enabled: page === 'files',
  });
  const namespaces = namespacesQuery.data ?? [];
  const paneCatalog = useResolvedWorkspacePaneCatalog(slug);

  const [showAddPane, setShowAddPane] = useState(false);
  const [paneNotice, setPaneNotice] = useState<string>();
  /** The pane chosen while the catalog or the layouts were still loading. */
  const [awaitedPane, setAwaitedPane] = useState<string>();
  function closePicker() {
    setShowAddPane(false);
    setPaneNotice(undefined);
    setAwaitedPane(undefined);
  }
  function openPane(entry: WorkspacePaneAvailabilityCatalogEntry) {
    if (!entry.instance || !requestScope.isCurrent()) return;
    const requiresLayout = workspacePaneRequiresLayoutIdentity(
      entry.descriptor,
    );
    if (requiresLayout && layoutOpenNotice) {
      setPaneNotice('layouts');
      if (layoutsPending) setAwaitedPane(entry.descriptor.id);
      return;
    }
    // Every renderer in today's closed `requiresLayout` set reads Coding
    // layout configuration, so Coding is the intentional host capability.
    // Making this generic requires a versioned descriptor field naming its
    // accepted layout type(s), plus parser and retained-LayoutTab adaptation
    // checks so contributed routing metadata cannot bypass integrity checks.
    const hostingLayout = requiresLayout
      ? findWorkspacePaneHostLayout(layouts)
      : undefined;
    const directRoute = workspacePaneDirectRoute(
      slug,
      entry.descriptor,
      entry.instance,
      hostingLayout?.slug,
    );
    if (directRoute) {
      // The URL already selects its layout. Going via setLayout first puts
      // the retired Coding route between the picker and the pane in history.
      closePicker();
      navigate(directRoute);
      return;
    }
    // Files, Changes and Terminal also open beside this page without a layout.
    // Keep layout-bound URLs strict and never create or reveal a layout here.
    const { id, name } = entry.descriptor;
    if (!regionSurfaceOfDescriptor(id)) {
      setPaneNotice('This pane needs an existing Coding layout.');
      return;
    }
    if (!project.workingDirectory?.trim()) {
      setPaneNotice(
        `Choose a folder in Project settings, then try ${name} again.`,
      );
      return;
    }
    const instance = parseWorkspacePaneInstance(entry.instance);
    const dockProject = deviceSettingsStore.get('chatDockProjectSlug');
    if (
      !regionModel ||
      project.slug !== slug ||
      (dockProject && dockProject !== slug) ||
      instance?.boundContext?.projectId !== project.id ||
      instance.boundContext.layoutId ||
      instance.descriptorId !== entry.descriptor.id
    ) {
      setPaneNotice(`Reopen this Project and try ${name} again.`);
      return;
    }
    const outcome = openInRegion(regionModel, instance);
    if (!outcome.ok) {
      setPaneNotice(describeOpenInRegionRefusal(outcome.reason));
      return;
    }
    closePicker();
  }

  const readyPane = (id: string | undefined) =>
    layoutsPending
      ? undefined
      : paneCatalog.entries.find(
          (entry) => entry.descriptor.id === id && entry.instance,
        );
  const awaitedEntry = readyPane(awaitedPane);
  const openAwaited = useEffectEvent(
    (entry: WorkspacePaneAvailabilityCatalogEntry) => {
      setAwaitedPane(undefined);
      openPane(entry);
    },
  );
  useEffect(() => {
    if (awaitedEntry) openAwaited(awaitedEntry);
  }, [awaitedEntry]);

  function browseFiles() {
    const files = readyPane(WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID);
    // The picker explains a refusal, or that something is still loading.
    setShowAddPane(true);
    if (files) openPane(files);
    else setAwaitedPane(WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID);
  }

  function canExecutePaneAction(
    entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ) {
    return (
      action.code === 'retry-availability-check' ||
      action.code === 'enable-distribution' ||
      (action.code === 'select-workspace' &&
        entry.descriptor.id ===
          WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID)
    );
  }

  function handlePaneAction(
    _entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ): string {
    if (!requestScope.isCurrent() || project.slug !== slug)
      return 'Reopen this Project to continue.';
    if (action.code === 'select-workspace') {
      closePicker();
      navigate(`/projects/${encodeURIComponent(slug)}/settings`);
      return 'Choose a working directory for this Project.';
    }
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
      branch={branch}
      branchReserve={branchReserve}
      branchRef={recordBranchWidth}
    >
      <div
        className={`project-page project-page--space${roomScreen ? ' project-page--room-screen' : ''}`}
      >
        <div className="project-page__inner project-page__space">
          {!roomScreen && (
            <ProjectHeldBanner slug={slug} lifecycle={project.lifecycle} />
          )}
          <section className="project-page__content">
            {overview && workMap && <LazyWorkMap slug={slug} />}
            {overview && (
              <ProjectOverviewSection
                project={project}
                gitStatus={gitStatus}
                gitStatusPending={git.isLoading}
                layouts={layouts}
              />
            )}
            {destination === 'room' && (
              <ProjectRoom
                slug={slug}
                projectId={project.id}
                folder={project.workingDirectory}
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
              <section
                aria-label="Files"
                className="content-stack project-page__gutter"
              >
                <ProjectSourcesSection
                  slug={slug}
                  projectId={project.id}
                  folder={project.workingDirectory}
                  branch={
                    gitStatus?.isRepo ? branchPhrase(gitStatus) : undefined
                  }
                  actions={
                    <>
                      <Button onClick={() => setShowAddPane(true)}>
                        Add a pane
                      </Button>
                      <Button
                        disabled={!project.workingDirectory}
                        onClick={browseFiles}
                      >
                        Browse files
                      </Button>
                    </>
                  }
                />
                <LazyBoundary
                  load={loadLibrary}
                  componentProps={{ slug }}
                  surface={{ id: 'project-library', label: 'Library' }}
                  pending={
                    <SkeletonBlock count={2} label="Loading project files" />
                  }
                />
                <LazyBoundary
                  key={JSON.stringify([
                    requestScope.apiBase,
                    requestScope.authorityKey,
                    project.id,
                  ])}
                  load={loadKnowledgeSources}
                  componentProps={{
                    slug,
                    projectId: project.id,
                    authority: requestScope,
                  }}
                  surface={{
                    id: 'project-knowledge-libraries',
                    label: 'Knowledge libraries',
                  }}
                  pending={
                    <SkeletonBlock
                      count={1}
                      label="Loading knowledge libraries"
                    />
                  }
                />
                <PageSection title="Knowledge">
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
                    <SkeletonBlock
                      count={2}
                      label="Loading project documents"
                    />
                  ) : (
                    <ProjectKnowledgeSection
                      key={JSON.stringify([
                        requestScope.apiBase,
                        requestScope.authorityKey,
                        project.id,
                      ])}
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
                </PageSection>
              </section>
            )}
          </section>
          {extensionAccess.dialog}
          <ProjectWorkspacePaneModal
            show={showAddPane}
            notice={paneNotice === 'layouts' ? layoutOpenNotice : paneNotice}
            entries={paneCatalog.entries}
            loading={paneCatalog.isLoading}
            error={paneCatalog.isError}
            projectSlug={slug}
            projectName={project.name}
            retainedAt={paneCatalog.dataUpdatedAt}
            failure={
              paneCatalog.error
                ? describeStationFailure(paneCatalog.error).title
                : undefined
            }
            hasData={paneCatalog.data !== undefined}
            retrying={paneCatalog.isFetching}
            onRetry={() => void paneCatalog.refetch()}
            onSelect={openPane}
            onAction={handlePaneAction}
            canExecuteAction={canExecutePaneAction}
            onReviewExtensions={extensionAccess.review}
            onClose={closePicker}
          />
        </div>
      </div>
    </ProjectFrame>
  );
}
