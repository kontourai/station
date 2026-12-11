import type { MemberProjectView } from '@kontourai/station-contracts/project';
import {
  useKnowledgeDocsQuery,
  useKnowledgeNamespacesQuery,
  useKnowledgeStatusQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import { Button } from '../components/Button';
import { LazyBoundary } from '../components/LazyBoundary';
import { PageSection } from '../components/PageSection';
import { ErrorState, SkeletonBlock } from '../components/state';
import { useNavigation } from '../contexts/NavigationContext';
import {
  type ProjectConfig,
  useScopedProjectPageViewQuery,
} from '../contexts/ProjectsContext';
import { useForegroundProject } from '../hooks/projectForeground';
import { useGitStatus } from '../hooks/useGitStatus';
import { useIsMobile } from '../hooks/useIsMobile';
import { errorText } from '../utils/errorText';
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
import './project-page-frame.css';
import './ProjectPage.css';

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
  useForegroundProject(project.id);
  const { destination, room, openRoom, openThread, leaveRoom } =
    useProjectDestination(slug);
  const roomScreen = useIsMobile() && destination === 'room';
  const overview = page === 'overview' && destination !== 'room';
  const { data: layouts = [] } = useProjectLayoutsQuery(slug, {
    enabled: overview,
    refetchOnMount: 'always',
  });
  const git = useGitStatus(slug, project.workingDirectory);
  const gitStatus = git.isError ? undefined : git.data;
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
              <section
                aria-label="Files"
                className="content-stack project-page__gutter"
              >
                <ProjectSourcesSection
                  slug={slug}
                  projectId={project.id}
                  folder={project.workingDirectory}
                  branch={gitStatus?.isRepo ? gitStatus.branch : undefined}
                  actions={
                    <Button
                      disabled={!project.workingDirectory}
                      onClick={() =>
                        navigate('/chats', {
                          project: slug,
                          inspector: 'files',
                        })
                      }
                    >
                      Browse files
                    </Button>
                  }
                />
                <LazyBoundary
                  load={loadLibrary}
                  componentProps={{ slug }}
                  surface={{ id: 'project-library', label: 'Library' }}
                  pending={<SkeletonBlock count={2} label="Loading Library" />}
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
        </div>
      </div>
    </ProjectFrame>
  );
}
