import type { Context } from 'hono';
import { Hono } from 'hono';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import type { ProjectTaskRoomRuntime } from '../../services/orchestration/project-task-room-runtime.js';
import type { TaskWriteBackStore } from '../../services/orchestration/task-write-back-store.js';
import type { TaskGraphService } from '../../services/projects/task-graph-service.js';
import type { TrackerAuthority } from '../../services/work-item-providers/tracker-delivery.js';
import {
  type DeliverySource,
  deliveryRequest,
  prepareDelivery,
  sendDelivery,
} from '../../services/work-item-providers/tracker-delivery.js';

export function createTaskWriteBackRoutes(deps: {
  readonly delivery?: Omit<DeliverySource, 'keeps'> & {
    enabled: () => boolean;
    authority: (
      c: Context,
      project: string,
      person: string,
    ) => TrackerAuthority | undefined;
    canRead: (request: Request, id: string) => boolean;
    graph: Pick<TaskGraphService, 'readTask' | 'listKeptDeclaredPullRequests'>;
  };
  readonly runtime: Pick<ProjectTaskRoomRuntime, 'personTaskReviewAccess'>;
  readonly store: TaskWriteBackStore;
  readonly logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
}) {
  const app = new Hono();
  app.get('/:taskId/write-back', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const access = await deps.runtime.personTaskReviewAccess({
        taskId: c.req.param('taskId'),
        request: c.req.raw,
      });
      if (access.kind !== 'granted' || !access.write.beforeCommit())
        return c.json({ success: false, error: 'Task not found.' }, 404);
      const entries = deps.store.list(access.write);
      if (!access.write.beforeCommit())
        return c.json({ success: false, error: 'Task not found.' }, 404);
      return c.json({ success: true, data: { entries } });
    } catch (error) {
      deps.logger.warn('Task write-back read failed', {
        taskId: c.req.param('taskId'),
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return c.json(
        { success: false, error: 'Task write-back is unavailable.' },
        503,
      );
    }
  });
  app.post('/:taskId/write-back', async (c) => {
    c.header('Cache-Control', 'no-store');
    const taskId = c.req.param('taskId');
    const source = deps.delivery;
    if (!source?.enabled())
      return c.json(
        {
          success: false,
          error:
            'Enable GitHub Task updates in Settings → Advanced → Feature previews.',
          code: 'feature_preview_disabled',
          previewId: 'github-task-updates',
          settingsPath:
            '/settings?view=feature-previews&highlight=feature-previews',
        },
        404,
      );
    try {
      const access = await deps.runtime.personTaskReviewAccess({
        taskId,
        request: c.req.raw,
      });
      if (
        access.kind !== 'granted' ||
        access.write.author.kind !== 'person' ||
        !access.write.beforeCommit()
      )
        return c.json({ success: false, error: 'Task not found.' }, 404);
      const task = source.graph.readTask(taskId);
      const scope = source.authority(
        c,
        access.write.projectId,
        access.write.author.principalId,
      );
      if (
        !task ||
        !scope?.current() ||
        task.createdAt !== access.write.taskCreatedAt
      )
        return c.json({ success: false, error: 'Task not found.' }, 404);
      const raw = await readBoundedRequestBody(c.req.raw, 12000);
      let payload: unknown;
      if (raw.status === 'ok') {
        try {
          payload = JSON.parse(raw.body);
        } catch {
          return c.json({ success: false, error: 'Invalid JSON.' }, 400);
        }
      }
      const result = deliveryRequest.safeParse(payload);
      if (!result.success)
        return c.json(
          { success: false, error: 'Invalid tracker update.' },
          400,
        );
      const input = result.data;
      const keeps = source.graph.listKeptDeclaredPullRequests(task.id);
      const summary =
        input.action === 'result' ? source.summary(task) : undefined;
      const current = () => {
        const live = source.graph.readTask(taskId);
        return (
          source.enabled() &&
          access.write.beforeCommit() &&
          scope.current() &&
          keeps.length <= 20 &&
          keeps.every((keep) =>
            source.canRead(c.req.raw, keep.provenance.sessionId),
          ) &&
          JSON.stringify(keeps) ===
            JSON.stringify(
              source.graph.listKeptDeclaredPullRequests(task.id),
            ) &&
          (input.action !== 'result' || source.summary(task) === summary) &&
          live?.createdAt === task.createdAt &&
          live?.projectId === task.projectId &&
          live?.updatedAt === task.updatedAt &&
          live?.status === task.status &&
          live?.workItemRef === task.workItemRef &&
          live?.workItemProvenance === 'project-board'
        );
      };
      const plan = await prepareDelivery(
        { ...source, keeps },
        { ...scope, current },
        task,
        input,
        deps.store.list(access.write).at(-1)?.id,
      );
      if (!current())
        return c.json({ success: false, error: 'Task not found.' }, 404);
      if (input.revision) {
        const entry = await sendDelivery(
          deps.store,
          {
            ...access.write,
            beforeCommit: current,
            initiatedBy: { kind: 'person', id: scope.person },
          },
          plan,
          input.revision,
        );
        if (!entry)
          return c.json(
            {
              success: false,
              error:
                'The update changed or has already been attempted. Check the history before reviewing again.',
            },
            409,
          );
        if (!scope.current() || !access.write.beforeCommit())
          return c.json({ success: false, error: 'Task not found.' }, 404);
        if (entry.state !== 'succeeded' && !plan.preview.blocked)
          return c.json({ success: false, error: entry.failureReason }, 409);
      }
      return c.json({ success: true, data: plan.preview });
    } catch {
      return c.json(
        {
          success: false,
          error:
            'Could not verify this update. Check the issue, account, status mapping and attempt history.',
        },
        422,
      );
    }
  });
  return app;
}
