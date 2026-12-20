import { isDeepStrictEqual } from 'node:util';
import type { ProjectSharedTaskPresence } from '@kontourai/station-contracts/project-shared-task';
import type { Context, Hono } from 'hono';
import { z } from 'zod/v3';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import type {
  ProjectSharedTaskAuthority,
  ProjectSharedTaskService,
} from '../../services/projects/project-shared-task-service.js';
import type { ProjectSharedTaskAdmission } from '../../services/projects/project-shared-task-store.js';
import type { createSharedTaskPresence } from '../../services/projects/shared-task-presence.js';

type Host = ReturnType<typeof createSharedTaskPresence>;
const uuid = z.string().uuid();
const visit = z.object({ generation: uuid, visitId: uuid });
const command = z.discriminatedUnion('command', [
  visit.extend({ command: z.literal('show') }).strict(),
  visit
    .extend({
      command: z.literal('typing'),
      leaseId: uuid,
      sequence: z.number().int().positive().safe(),
      typing: z.boolean(),
    })
    .strict(),
  visit.extend({ command: z.literal('renew'), leaseId: uuid }).strict(),
  visit.extend({ command: z.literal('hide'), leaseId: uuid }).strict(),
]);

// Optional on the history stream. Older clients, a disabled host, or a
// mismatched account must never interfere with ordinary shared content.
export function presenceFor(
  host: Host | undefined,
  request: Request,
  admission: ProjectSharedTaskAdmission,
) {
  const header = request.headers.get('X-Station-Presence');
  if (!host || !header || header.length > 8192) return;
  try {
    const query = new URL(request.url).searchParams;
    if (query.size !== 1 || query.get('share') !== admission.shareId) return;
    const expected = JSON.parse(decodeURIComponent(header));
    const principalId = expected?.principalId;
    const task = { id: admission.taskId, createdAt: admission.taskCreatedAt };
    const scope = { project: admission.scope, task, principalId };
    if (typeof principalId !== 'string' || !isDeepStrictEqual(expected, scope))
      return;
    return host.open(request, { ...scope, shareId: admission.shareId });
  } catch {
    return;
  }
}

export function registerSharedTaskPresenceRoutes(
  app: Hono,
  deps: {
    presence?: Host;
    service: ProjectSharedTaskService;
    scope(
      request: Request,
      slug: string,
    ): Promise<ProjectSharedTaskAdmission['scope']>;
    authority(request: Request): Promise<ProjectSharedTaskAuthority>;
  },
) {
  const handle = async (c: Context) => {
    const request = c.req.raw;
    c.header('Cache-Control', 'no-store');
    const refused = () =>
      c.json(
        { success: false, error: 'Shared Task presence unavailable' },
        404,
      );
    try {
      if (!deps.presence) return refused();
      if (!deps.presence.enabled())
        return c.json(
          {
            success: false,
            error:
              'Enable Shared Task presence in Settings → Advanced → Feature previews.',
            code: 'feature_preview_disabled',
            previewId: 'shared-task-presence',
            settingsPath:
              '/settings?view=feature-previews&highlight=feature-previews',
          },
          404,
        );
      const slug = c.req.param('slug');
      const taskId = c.req.param('taskId');
      if (!slug || !taskId) return refused();
      const authority = await deps.authority(request);
      const admission = await deps.service.admitRead(
        await deps.scope(request, slug),
        taskId,
        authority,
      );
      const reader = presenceFor(deps.presence, request, admission);
      if (!reader) return refused();
      let data: ProjectSharedTaskPresence | 'capacity' | undefined;
      if (request.method === 'POST') {
        if (
          request.headers
            .get('content-type')
            ?.split(';')[0]
            ?.trim()
            .toLowerCase() !== 'application/json'
        )
          return refused();
        const body = await readBoundedRequestBody(request, 2048);
        if (body.status !== 'ok') return refused();
        const apply = await reader.prepare(
          command.parse(JSON.parse(body.body)),
        );
        if (!apply) return refused();
        await deps.service.revalidate(admission, authority);
        data = await deps.service.withCurrentSummaries(
          [
            {
              project: admission.scope,
              task: {
                id: admission.taskId,
                createdAt: admission.taskCreatedAt,
              },
              shareId: admission.shareId,
            },
          ],
          apply,
        );
        if (data === 'capacity')
          return c.json(
            { success: false, error: 'Shared Task presence is busy' },
            429,
          );
      } else data = reader.snapshot();
      if (!data) return refused();
      const snapshot = data;
      let delivery = snapshot;
      return guardProjectResponse(
        Response.json({ success: true, data }),
        async () => {
          try {
            await deps.service.revalidate(admission, authority);
            const current = reader.snapshot(snapshot.leaseId);
            if (!current) return false;
            // Another guest can leave after show commits. Keep the lease
            // usable for Hide, but release only the current guest list.
            delivery =
              request.method === 'POST'
                ? { ...snapshot, people: current.people }
                : snapshot;
            return isDeepStrictEqual(delivery, current);
          } catch {
            return false;
          }
        },
        (chunk) =>
          delivery === snapshot
            ? chunk
            : new TextEncoder().encode(
                JSON.stringify({ success: true, data: delivery }),
              ),
      );
    } catch {
      return refused();
    }
  };
  app.get('/:slug/shared-work/:taskId/presence', handle);
  app.post('/:slug/shared-work/:taskId/presence', handle);
}
