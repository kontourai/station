import {
  type AuthoredTaskDispatcher,
  createTaskDispatcher,
  type TaskDispatchLiveWorkPublisher,
} from './task-dispatcher.js';
import type {
  AuthoredTaskGraph,
  TaskDispatchAdapterDeps,
} from './task-graph-service.js';

/** Runtime Composition Seam: graph durability stays separate from dispatch. */
export function composeTaskDispatcher(
  taskGraphService: AuthoredTaskGraph,
  deps?: TaskDispatchAdapterDeps,
  liveWorkPublisher?: TaskDispatchLiveWorkPublisher,
): AuthoredTaskDispatcher {
  const adapters = taskGraphService.createTaskDispatchAdapters(deps);
  return createTaskDispatcher(
    adapters.graph,
    adapters.claims,
    adapters.remoteSessions,
    adapters.telemetry,
    liveWorkPublisher,
    adapters.execution,
  );
}
