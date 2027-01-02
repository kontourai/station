import { installedSharedOllamaModels } from '../../runtime/frameworks/shared-ollama.js';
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
  room: ProjectTaskRoomRuntime;
  events: EventStore;
  task(id: string): { projectId: string; createdAt: string } | null;
  nudge(id: string): void;
  personalHost(): boolean;
}

export function createSharedTaskHost(ports: Host) {
  const { room, events } = ports;
  const lifetime = new AbortController();
  // Shared Task agents graduated on 2026-12-21: offered on a personal host
  // until stopped. Each agent still needs its own setup and approval.
  const enabled = () => !lifetime.signal.aborted && ports.personalHost();
  const resultAuthority = sharedPublicationReader(events, room);
  const store = events.threadInboxStore();
  const generations = events.sharedComputeGenerations();
  // Reconciliation uses a fresh check of the *original* actor and compute.
  function scope() {
    const reviewCurrent = () => ports.review?.current() === true;
    const active = enabled;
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
    },
  };
}
