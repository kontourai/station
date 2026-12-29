import { useNavigationActions } from '../contexts/NavigationContext';
import { useScopedProjectQuery } from '../contexts/ProjectsContext';
import { useGitStatus } from '../hooks/useGitStatus';
import { useProjectSearch } from '../views/project-page/project-room-navigation';
import { LazyBoundary } from './LazyBoundary';
import { SkeletonBlock } from './state';
import './TasksLayout.css';

const loadTasks = () =>
  import('../views/project-page/ProjectTasksSection').then(
    ({ ProjectTasksSection }) => ({
      default: ProjectTasksSection,
    }),
  );

export function TasksLayout({
  projectSlug,
}: {
  projectSlug: string;
  layoutSlug: string;
  config: Record<string, unknown>;
}) {
  const { updateParams } = useNavigationActions();
  const search = useProjectSearch();
  const { data: project } = useScopedProjectQuery(projectSlug);
  const { data: gitStatus } = useGitStatus(
    projectSlug,
    project?.workingDirectory,
  );
  return (
    <section className="tasks-layout" aria-label="Tasks">
      <LazyBoundary
        key={projectSlug}
        load={loadTasks}
        surface={{ id: 'project-tasks', label: 'Tasks' }}
        pending={<SkeletonBlock count={3} label="Loading Tasks" />}
        componentProps={{
          slug: projectSlug,
          projectId: project?.id,
          projectWorkingDirectory: project?.workingDirectory,
          gitStatus,
          agents: project?.agents,
          search,
          presentation:
            new URLSearchParams(search).get('view') === 'list'
              ? 'list'
              : 'board',
          onPresentationChange: (view: 'list' | 'board') =>
            updateParams({ view: view === 'list' ? 'list' : null }),
          onFilterChange: (enabled: boolean) =>
            updateParams({ filter: enabled ? 'needs-you' : null }),
        }}
      />
    </section>
  );
}
