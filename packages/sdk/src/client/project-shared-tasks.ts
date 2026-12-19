import {
  PROJECT_SHARED_TASK_VERSION,
  type ProjectSharedTaskDocument,
  type ProjectSharedTaskHistory,
  type ProjectSharedTaskPublication,
  type ProjectSharedTaskPublicationExpectation,
  type ProjectSharedTaskSummary,
  type ProjectTaskShareExpectation,
} from '@kontourai/station-contracts/project-shared-task';
import { z } from 'zod/v3';
import {
  type ClientRequestOptions,
  fetchSSE,
  getJson,
  mutateJson,
} from './http';
import { unwrapProjectResponse } from './project-response';
import { presenceHeader } from './shared-task-presence';

export {
  changeProjectSharedTaskPresence,
  readProjectSharedTaskPresence,
} from './shared-task-presence';

const id = z.string().min(1).max(256);
const scope = z
  .object({
    stationId: id,
    localProjectId: id,
    localProjectSlug: id,
    portableProjectId: id,
  })
  .strict();
const summary = z
  .object({
    version: z.literal(PROJECT_SHARED_TASK_VERSION),
    project: scope,
    task: z
      .object({
        id,
        title: z.string().min(1).max(240),
        status: z.enum([
          'todo',
          'ready',
          'triage',
          'in_progress',
          'blocked',
          'review',
          'verification',
          'done',
          'canceled',
        ]),
        createdAt: z.string().datetime(),
      })
      .strict(),
    shareId: z.string().uuid(),
    sharedAt: z.string().datetime(),
  })
  .strict();
const expectation = z
  .object({
    project: scope,
    task: z.object({ id, createdAt: z.string().datetime() }).strict(),
  })
  .strict();
const shareExpectation = expectation.extend({
  review: z
    .object({
      title: z.string().min(1).max(240),
      actorId: z.string().min(1).max(1024),
      viewers: z
        .array(
          z
            .object({
              id: z.string().min(1).max(1024),
              revision: z.number().int().positive(),
            })
            .strict(),
        )
        .min(1)
        .max(4096),
      pendingInvitationIds: z.array(z.string().min(1).max(256)).max(4096),
    })
    .strict()
    .optional(),
});
const publication = z.union([
  z.object({ kind: z.literal('shared'), publication: summary }).strict(),
  z
    .object({
      kind: z.literal('unshared'),
      project: scope,
      task: z.object({ id, createdAt: z.string().datetime() }).strict(),
    })
    .strict(),
]);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const availableHistory = z
  .object({
    kind: z.literal('available'),
    records: z
      .array(
        z
          .object({
            actor: z
              .object({
                kind: z.enum(['human', 'agent']),
                label: z.string().max(256),
              })
              .strict(),
            sequence: z.number().int().positive(),
            body: z
              .object({
                kind: z.literal('human-message'),
                text: z.string().max(16 * 1024),
              })
              .strict(),
            digests: z
              .object({ proposal: digest, checkpoint: digest })
              .strict(),
            integrity: z.literal('L0'),
          })
          .strict(),
      )
      .max(100),
    checkpoint: z
      .object({
        throughSeq: z.number().int().nonnegative(),
        checkpointDigest: digest,
        retainedAnchorSeq: z.number().int().nonnegative(),
        retainedAnchorDigest: digest,
      })
      .strict(),
    hasMore: z.boolean(),
    nextCursor: z.string().max(4096).optional(),
  })
  .strict();
const history = z.union([
  availableHistory,
  z
    .object({
      kind: z.enum([
        'gap',
        'stale',
        'invalid-cursor',
        'not-found',
        'unavailable',
        'too-large',
      ]),
    })
    .strict(),
]);
const document = z.union([
  z
    .object({
      kind: z.literal('snapshot'),
      project: z.object({ id, slug: id }).strict(),
      task: z.object({ id, createdAt: z.string().datetime() }).strict(),
      revision: id,
      text: z.string().max(1024 * 1024),
    })
    .strict(),
  z
    .object({ kind: z.enum(['not-found', 'unavailable', 'too-large']) })
    .strict(),
]);
async function read<T>(
  url: string,
  schema: z.ZodType<T>,
  options?: ClientRequestOptions,
): Promise<T> {
  const response = await getJson(url, {
    ...options,
    maxResponseBytes: Math.min(
      options?.maxResponseBytes ?? 1024 * 1024,
      1024 * 1024,
    ),
  });
  const value = await unwrapProjectResponse(
    response,
    'Shared Task unavailable',
  );
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error('Shared Task response is incompatible');
  return parsed.data;
}
export const listProjectSharedTasks = (
  apiBase: string,
  slug: string,
  options?: ClientRequestOptions,
): Promise<ProjectSharedTaskSummary[]> =>
  read(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}/shared-work`,
    z.array(summary).max(512),
    options,
  );
export const getProjectSharedTaskPublication = (
  apiBase: string,
  slug: string,
  taskId: string,
  options?: ClientRequestOptions,
): Promise<ProjectSharedTaskPublication> =>
  read(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}/shared-work/${encodeURIComponent(taskId)}/publication`,
    publication,
    options,
  );
export async function shareProjectTask(
  apiBase: string,
  slug: string,
  expected: ProjectTaskShareExpectation,
  options?: ClientRequestOptions,
): Promise<ProjectSharedTaskPublication> {
  const captured = shareExpectation.parse(structuredClone(expected));
  if (
    captured.project.localProjectSlug !== slug ||
    captured.task.id !== expected.task.id
  )
    throw new Error('Shared Task command names another Project or Task.');
  const value = await unwrapProjectResponse<unknown>(
    await mutateJson(
      `${apiBase}/api/projects/${encodeURIComponent(slug)}/shared-work/${encodeURIComponent(captured.task.id)}`,
      'PUT',
      { ...options, readOnly: false },
      captured,
    ),
  );
  return publication.parse(value);
}
export async function unshareProjectTask(
  apiBase: string,
  slug: string,
  shareId: string,
  expected: ProjectSharedTaskPublicationExpectation,
  options?: ClientRequestOptions,
): Promise<{ unshared: true }> {
  const captured = expectation.parse(structuredClone(expected));
  if (captured.project.localProjectSlug !== slug)
    throw new Error('Shared Task command names another Project.');
  const value = await unwrapProjectResponse<unknown>(
    await mutateJson(
      `${apiBase}/api/projects/${encodeURIComponent(slug)}/shared-work/${encodeURIComponent(captured.task.id)}`,
      'DELETE',
      { ...options, readOnly: false },
      { shareId, expected: captured },
    ),
  );
  return z
    .object({ unshared: z.literal(true) })
    .strict()
    .parse(value);
}
export const readProjectSharedTaskHistory = (
  apiBase: string,
  slug: string,
  taskId: string,
  options?: ClientRequestOptions & {
    cursor?: string;
    expectedShareId?: string;
  },
): Promise<ProjectSharedTaskHistory> => {
  const query = new URLSearchParams();
  if (options?.cursor) query.set('cursor', options.cursor);
  if (options?.expectedShareId) query.set('share', options.expectedShareId);
  return read(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}/shared-work/${encodeURIComponent(taskId)}/history${query.size ? `?${query}` : ''}`,
    history,
    options,
  );
};
export const readProjectSharedTaskDocument = (
  apiBase: string,
  slug: string,
  taskId: string,
  options?: ClientRequestOptions & { expectedShareId?: string },
): Promise<ProjectSharedTaskDocument> =>
  read(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}/shared-work/${encodeURIComponent(taskId)}/document${options?.expectedShareId ? `?share=${encodeURIComponent(options.expectedShareId)}` : ''}`,
    document,
    options,
  );

/** Watch content-free invalidations of one publication’s human messages and optional Brief. */
export function watchProjectSharedTaskHistory(
  apiBase: string,
  shared: ProjectSharedTaskSummary,
  changed: () => void,
  options: ClientRequestOptions & {
    onDocumentChanged?: () => void;
    /** Direct account sessions only. No announcement or roster is carried by this stream. */
    presence?: {
      principalId: string;
      onEvent: (event: 'available' | 'changed' | 'unavailable') => void;
    };
  },
) {
  const { onDocumentChanged, presence, ...request } = options;
  const hint =
    presence &&
    request.authentication === 'omit' &&
    !new Headers(request.headers).has('Authorization') &&
    !new Headers(request.headers).has('X-Station-Presence')
      ? presenceHeader(shared, presence.principalId)
      : undefined;
  let observing = false;
  function unavailable() {
    if (!observing) return;
    observing = false;
    presence?.onEvent('unavailable');
  }
  const project = encodeURIComponent(shared.project.localProjectSlug);
  const task = encodeURIComponent(shared.task.id);
  const stream = fetchSSE(
    `${apiBase}/api/projects/${project}/shared-work/${task}/history?share=${encodeURIComponent(shared.shareId)}`,
    {
      ...request,
      ...(hint && {
        headers: { ...request.headers, ...hint },
        redirect: 'error' as const,
      }),
      onOpen: (response) => {
        unavailable();
        if (
          !response.headers.get('content-type')?.startsWith('text/event-stream')
        )
          stream.close();
      },
      onMessage: (frame) => {
        if (frame.event === 'changed') changed();
        else if (frame.event === 'document-changed') onDocumentChanged?.();
        else if (hint && presence && frame.event?.startsWith('presence-')) {
          if (frame.data !== '{}') unavailable();
          else if (frame.event === 'presence-available') {
            observing = true;
            presence.onEvent('available');
          } else if (frame.event === 'presence-changed' && observing)
            presence.onEvent('changed');
          else unavailable();
        }
        return true;
      },
      onError: () => {
        unavailable();
        changed();
      },
    },
  );
  if (hint)
    stream.signal.addEventListener('abort', unavailable, { once: true });
  return stream;
}
