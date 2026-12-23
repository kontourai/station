import { vi } from 'vitest';
import type { TaskGraphService } from '../../../../services/projects/task-graph-service.js';

/** For route fixtures that compose the runtime but never dispatch or resume a Task. */
export function routeTaskGraphStub() {
  return {
    listTasks: () => [],
    bindFactoryAdmission: vi.fn<TaskGraphService['bindFactoryAdmission']>(),
  } satisfies Pick<TaskGraphService, 'listTasks' | 'bindFactoryAdmission'>;
}
