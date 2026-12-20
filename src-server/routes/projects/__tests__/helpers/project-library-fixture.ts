import { Hono } from 'hono';
import { trackTempDirs } from '../../../../__test-utils__/temp-dirs.js';
import { composeProjectLibraryRoutes } from '../../../../runtime/routes/runtime-project-library.js';
import { bindStationControlRequestAuthority } from '../../../../security/station-control-request-authority.js';
import { TaskOutputModule } from '../../../../services/projects/task-output-module.js';
import type { StationControlCaller } from '../../../../tools/station-control-shared.js';

const makeTempDir = trackTempDirs();
export const PROJECT = { id: 'project-uuid-1', slug: 'research' };

type Task = { id: string; projectId: string; createdAt: string; title: string };

/**
 * One Station: a real Task output store and a real Library folder over a Task
 * graph the test can delete from, mounted exactly as the runtime mounts them.
 */
export function libraryStation(isCurrent = () => true) {
  const home = makeTempDir('station-library-home-');
  const workspace = makeTempDir('station-library-workspace-');
  const tasks = new Map<string, Task>();
  const taskGraph = {
    readTask: (taskId: string) => tasks.get(taskId) ?? null,
    readTaskForOpen: async (taskId: string) => {
      const task = tasks.get(taskId);
      return task
        ? {
            ...task,
            workspaceBinding: {
              availability: 'available' as const,
              workingDirectory: workspace,
            },
          }
        : null;
    },
  };
  const outputs = new TaskOutputModule({
    homeDir: home,
    taskGraphService: taskGraph,
  });
  const internal = new WeakSet<Request>();
  const library = composeProjectLibraryRoutes({
    hosted: false,
    homeDir: home,
    outputs,
    readTask: taskGraph.readTask,
    isInternalRequest: (request) => internal.has(request),
    projectById: (id) => (id === PROJECT.id ? PROJECT : undefined),
    authorize: async (_request, slug) =>
      slug === PROJECT.slug ? { project: PROJECT, isCurrent } : undefined,
  });
  if (!library) throw new Error('a personal Station composes the Library');
  const app = new Hono()
    .route('/api/projects', library.projectRoutes)
    .route('/api/orchestration', library.sessionRoutes);
  /** A station-control call from a Session, as the authority guard binds it. */
  const sessionRequest = (
    path: string,
    caller: Partial<StationControlCaller>,
  ) => {
    const request = new Request(`http://station.test${path}`);
    internal.add(request);
    bindStationControlRequestAuthority(request, {
      kind: 'caller',
      caller: { sessionId: 'session-new', assurance: 'bound', ...caller },
      boundOperator: true,
    });
    return app.fetch(request);
  };
  return { app, home, workspace, tasks, outputs, sessionRequest };
}
