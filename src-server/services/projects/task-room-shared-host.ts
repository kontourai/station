import { installedSharedOllamaModels } from '../../runtime/frameworks/shared-ollama.js';
import type { FeaturePreviewRegistry } from '../feature-previews/feature-preview-registry.js';
import type { EventStore } from '../orchestration/event-store.js';
import type { ProjectTaskRoomRuntime } from '../orchestration/project-task-room-runtime.js';
import type { ThreadInboxDeliveryPorts } from '../orchestration/thread-inbox.js';
import { createSharedTaskInbox } from './task-room-shared-inbox.js';
import { sharedPublicationReader } from './task-room-shared-publication.js';
import { sharedTaskRequester } from './task-room-shared-service.js';

type Owners = Parameters<typeof sharedTaskRequester>[0];
interface Host
  extends Pick<
    Owners,
    | 'work'
    | 'agents'
    | 'catalog'
    | 'providers'
    | 'owners'
    | 'access'
    | 'readBrief'
    | 'planGiven'
    | 'review'
  > {
  previews: FeaturePreviewRegistry;
  room: ProjectTaskRoomRuntime;
  events: EventStore;
  task(id: string): { projectId: string; createdAt: string } | null;
  nudge(id: string): void;
  personalHost(): boolean;
}

export function createSharedTaskHost(ports: Host) {
  const { previews, room, events } = ports;
  const preview = previews.bind({
    id: 'shared-task-agents',
    label: 'Shared Task agents',
    description:
      'Let contributors ask approved agents to answer in shared Tasks using local Ollama compute.',
  });
  const lifetime = new AbortController();
  const enabled = () =>
    !lifetime.signal.aborted &&
    ports.personalHost() &&
    preview.select({ enabled: () => true, disabled: () => false });
  const generation = () => previews.generation('shared-task-agents');
  const resultAuthority = sharedPublicationReader(events, room);
  const store = events.threadInboxStore();
  const generations = events.sharedComputeGenerations();
  // Disabling then re-enabling cannot revive a held transfer or model call.
  // Reconciliation uses a fresh check of the *original* actor and compute.
  function scope() {
    const epoch = generation();
    const reviewEpoch = previews.generation('task-review');
    const reviewCurrent = () =>
      previews.generation('task-review') === reviewEpoch &&
      ports.review?.current() === true;
    const active = () => generation() === epoch && enabled();
    const sources: Omit<Owners, 'bridge'> = {
      ...ports,
      review: ports.review && {
        module: ports.review.module,
        current: reviewCurrent,
      },
      decisions: {
        store: events.taskReviewStore(),
        current: reviewCurrent,
      },
      localModels: installedSharedOllamaModels,
      enabled: active,
      generations,
      resultAuthority,
      currentThread(thread) {
        const task = ports.task(thread.taskId);
        return active() && !!task && task.createdAt === thread.taskCreatedAt;
      },
    };
    const inbox = createSharedTaskInbox({
      ...sources,
      store,
      events,
      signal: lifetime.signal,
      nudge: ports.nudge,
      roomProjectId: ({ thread }) => ports.task(thread.taskId)?.projectId,
      publish: room.publishSharedAnswer.bind(room),
    });
    return { sources, inbox };
  }
  const bridge = () => enabled() && scope().inbox.bridge();
  const delivery: NonNullable<ThreadInboxDeliveryPorts['sharedTask']> = {
    drive: async (head) => (enabled() ? scope().inbox.drive(head) : 'held'),
  };
  const unsubscribe = previews.subscribe((id, on) => {
    if (id === 'shared-task-agents' && on) bridge();
  });
  return {
    enabled,
    bridge,
    delivery,
    open(request: Request, taskId: string, share: string) {
      if (!enabled()) return;
      return sharedTaskRequester(
        { ...scope().sources, bridge },
        request,
        taskId,
        share,
      );
    },
    stop() {
      lifetime.abort();
      unsubscribe();
    },
  };
}
