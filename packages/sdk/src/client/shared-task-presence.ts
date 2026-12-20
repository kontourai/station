import {
  PROJECT_SHARED_TASK_PRESENCE_VERSION,
  type ProjectSharedTaskPresence,
  type ProjectSharedTaskPresenceCommand,
  type ProjectSharedTaskSummary,
} from '@kontourai/station-contracts/project-shared-task';
import { z } from 'zod/v3';
import { getJson, mutateJson } from './http';
import { unwrapProjectResponse } from './project-response';

const uuid = z.string().uuid();
const id = z.string().min(1).max(256);
const label = z.string().regex(/^Participant [0-9]{1,10}$/);
const expected = z
  .object({
    project: z
      .object({
        stationId: id,
        localProjectId: id,
        localProjectSlug: id,
        portableProjectId: id,
      })
      .strict(),
    task: z.object({ id, createdAt: z.string().datetime() }).strict(),
    principalId: id.startsWith('human:deployment:'),
  })
  .strict();
const command = z.union([
  z
    .object({
      command: z.literal('typing'),
      generation: uuid,
      visitId: uuid,
      leaseId: uuid,
      typing: z.boolean(),
      sequence: z.number().int().positive().safe(),
    })
    .strict(),
  z
    .object({ command: z.literal('show'), generation: uuid, visitId: uuid })
    .strict(),
  z
    .object({
      command: z.enum(['renew', 'hide']),
      generation: uuid,
      visitId: uuid,
      leaseId: uuid,
    })
    .strict(),
]);
const projection = z
  .object({
    version: z.literal(PROJECT_SHARED_TASK_PRESENCE_VERSION),
    generation: uuid,
    shareId: uuid,
    canPublish: z.boolean(),
    canType: z.literal(true).optional(),
    selfLabel: label.optional(),
    people: z
      .array(
        z
          .object({ key: uuid, label, typing: z.literal(true).optional() })
          .strict(),
      )
      .max(32),
    leaseId: uuid.optional(),
  })
  .strict();

type PresenceOptions = { principalId: string; signal?: AbortSignal };

export function presenceHeader(
  shared: ProjectSharedTaskSummary,
  principalId: string,
) {
  const scope = expected.safeParse({
    project: shared.project,
    task: { id: shared.task.id, createdAt: shared.task.createdAt },
    principalId,
  });
  if (!scope.success || !uuid.safeParse(shared.shareId).success) return;
  const header = encodeURIComponent(JSON.stringify(scope.data));
  if (header.length <= 4096) return { 'X-Station-Presence': header };
}

async function request(
  apiBase: string,
  shared: ProjectSharedTaskSummary,
  options: PresenceOptions,
  action?: ProjectSharedTaskPresenceCommand,
): Promise<ProjectSharedTaskPresence> {
  const headers = presenceHeader(shared, options.principalId);
  if (!headers) throw new Error('Invalid shared Task scope');
  const shareId = shared.shareId;
  const slug = encodeURIComponent(shared.project.localProjectSlug);
  const task = encodeURIComponent(shared.task.id);
  const url = `${apiBase}/api/projects/${slug}/shared-work/${task}/presence?share=${shareId}`;
  const init = {
    headers: { ...headers, 'X-Station-Typing': '1' },
    signal: options.signal,
    authentication: 'omit' as const,
    redirect: 'error' as const,
    timeoutMs: 5000,
    maxResponseBytes: 8192,
  };
  const response = action
    ? await mutateJson(url, 'POST', init, action)
    : await getJson(url, init);
  const parsed = projection.safeParse(
    await unwrapProjectResponse<unknown>(response),
  );
  if (!parsed.success) throw new Error('Invalid shared Task presence');
  const view = parsed.data;
  const publishing = !!action && action.command !== 'hide';
  if (
    view.shareId !== shareId ||
    (action && view.generation !== action.generation) ||
    view.canPublish !== !!view.selfLabel ||
    (view.canType && !view.canPublish) ||
    !!view.leaseId !== publishing ||
    (publishing && !view.canPublish) ||
    (action?.command === 'typing' && !view.canType) ||
    (publishing &&
      action.command !== 'show' &&
      action.leaseId !== view.leaseId) ||
    new Set(view.people.map((person) => person.key)).size !==
      view.people.length ||
    new Set(view.people.map((person) => person.label)).size !==
      view.people.length ||
    view.people.some((person) => person.label === view.selfLabel)
  )
    throw new Error('Mismatched shared Task presence');
  return view;
}

export function readProjectSharedTaskPresence(
  apiBase: string,
  shared: ProjectSharedTaskSummary,
  options: PresenceOptions,
) {
  return request(apiBase, shared, options);
}

export async function changeProjectSharedTaskPresence(
  apiBase: string,
  shared: ProjectSharedTaskSummary,
  action: ProjectSharedTaskPresenceCommand,
  options: PresenceOptions,
) {
  return request(apiBase, shared, options, command.parse(action));
}
