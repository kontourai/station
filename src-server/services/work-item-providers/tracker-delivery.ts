import { hash } from 'node:crypto';
import type { IPullRequestProvider } from '@kontourai/station-contracts/pull-request-provider';
import type {
  TaskKeptDeclaredPullRequest,
  TaskRecord,
} from '@kontourai/station-contracts/task-graph';
import type {
  TaskWriteBackTarget,
  TrackerWritePreview,
} from '@kontourai/station-contracts/task-write-back';
import { z } from 'zod/v3';
import type {
  TaskWriteBackAdmission,
  TaskWriteBackStore,
} from '../orchestration/task-write-back-store.js';
import { sameKeptPullRequest } from '../projects/task-close-out.js';
import { readMergedPullRequestByIdentity } from '../pull-requests/pull-request-identity-read.js';
import { githubDelivery } from './github-delivery.js';
export type TrackerAuthority = {
  person: string;
  project: string;
  current: () => boolean;
  signal: AbortSignal;
};

export const deliveryRequest = z
  .object({
    action: z.enum(['status', 'comment', 'task', 'pull', 'result']),
    comment: z.string().trim().max(2000).default(''),
    taskCreatedAt: z.string().min(1).max(100),
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
type Input = z.infer<typeof deliveryRequest>;
type Outcome = 'succeeded' | 'rejected' | 'ambiguous';
const ambiguous =
  'Delivery unconfirmed. Check the tracker before taking further action.';
const rejected =
  'The update was stopped before sending. Check access and review again.';
export interface DeliverySource {
  providers: () => IPullRequestProvider[];
  summary: (task: TaskRecord) => string | undefined;
  keeps: TaskKeptDeclaredPullRequest[];
  repository: (
    project: string,
  ) => Promise<{ owner: string; name: string } | undefined>;
  gatesPassed: (task: TaskRecord, authorize: () => boolean) => Promise<boolean>;
  github?: typeof githubDelivery;
}

function commentFor(source: DeliverySource, task: TaskRecord, input: Input) {
  if (input.action === 'task') {
    const url = new URL(input.comment);
    if (
      url.protocol !== 'https:' ||
      (input.comment !== url.origin && input.comment !== `${url.origin}/`)
    )
      throw new Error('Expected an HTTPS Station origin.');
    return `Station Task: ${url.origin}/tasks/${encodeURIComponent(task.id)}`;
  }
  if (input.action === 'pull') {
    const links = source.keeps.flatMap((keep) =>
      keep.provider === 'github' &&
      keep.host === 'github.com' &&
      /^[1-9][0-9]*$/.test(keep.ref) &&
      [keep.repository.owner, keep.repository.name].every((part) =>
        /^[a-z0-9_-][a-z0-9_.-]*$/i.test(part),
      )
        ? [
            'https://github.com/' +
              keep.repository.owner +
              '/' +
              keep.repository.name +
              '/pull/' +
              keep.ref,
          ]
        : [],
    );
    return [...new Set(links)].join('\n');
  }
  if (input.action === 'result')
    return task.status === 'done' ? source.summary(task) : undefined;
  return input.comment;
}

async function completed(
  source: DeliverySource,
  task: TaskRecord,
  current: () => boolean,
) {
  if (source.keeps.length > 20 || (task.closeOnMerge && !source.keeps.length))
    return false;
  for (const keep of source.keeps) {
    if (!current()) return false;
    const result = await readMergedPullRequestByIdentity(
      source.providers,
      keep,
    );
    if (!result?.nativeId || !sameKeptPullRequest(keep, result)) return false;
  }
  return true;
}

export async function prepareDelivery(
  source: DeliverySource,
  scope: TrackerAuthority,
  task: TaskRecord,
  input: Input,
  latestAttempt?: string,
) {
  const ref = task.workItemRef;
  if (
    !ref ||
    task.workItemProvenance !== 'project-board' ||
    task.createdAt !== input.taskCreatedAt ||
    task.projectId !== scope.project ||
    !scope.current()
  )
    throw new Error('Unverified Task.');
  const { WORK_ITEM_MUTATION_SCHEMA_VERSION, workItemStatuses } = await import(
    '@kontourai/flow-agents'
  );
  const moving = input.action === 'status';
  const to = moving
    ? workItemStatuses.find((value) => value === task.status)
    : undefined;
  const repository = await source.repository(scope.project);
  if (!repository) throw new Error('Missing Project origin.');
  const provider = await (source.github ?? githubDelivery)(
    scope,
    ref,
    repository,
  );
  const { actor, actorId, observed, current } = provider;
  const from = workItemStatuses.find(
    (value) => value === observed.observed.status,
  );
  const operation = moving ? 'status_transition' : 'comment';
  const content = moving
    ? `${from ?? 'Unmapped'} → ${task.status}`
    : commentFor(source, task, input);
  if (!content || content.length > 12000 || !current())
    throw new Error('Missing content or access.');
  const action = moving
    ? `Move to ${task.status}`
    : {
        comment: 'Post comment',
        task: 'Post Task link',
        pull: 'Post kept pull requests',
        result: 'Accept and post result',
        status: '',
      }[input.action];
  const reviewed = [
    scope.person,
    scope.project,
    task.id,
    task.createdAt,
    task.updatedAt,
    task.status,
    ref,
    actorId,
    actor,
    observed.item.source_provider.node_id,
    observed.target,
    observed.observed,
    action,
    content,
  ];
  let blocked: string | undefined;
  const key = hash(
    'sha256',
    JSON.stringify([
      task.id,
      task.createdAt,
      ref,
      operation,
      moving ? [task.updatedAt, task.status, from] : content,
    ]),
  );
  const base = {
    schema_version: WORK_ITEM_MUTATION_SCHEMA_VERSION,
    work_item_ref: observed.work_item_ref,
  } as const;
  let execute: (() => Promise<Outcome>) | undefined;
  if (moving && !to) blocked = 'This status exists only in Station.';
  else if (moving && !provider.mayEdit)
    blocked = 'This account lacks repository triage access.';
  else if (
    (input.action === 'result' || to === 'done') &&
    !(await completed(source, task, current))
  )
    blocked = 'Verify all kept pull requests are merged first.';
  else if (
    !observed.supported_operations.some((op) => op === operation) ||
    (moving && !from)
  )
    blocked = 'No verified status mapping or supported operation.';
  else if (moving && from === to)
    blocked = 'The issue already has this status.';
  else if (
    moving &&
    to === 'review' &&
    !(await source.gatesPassed(task, current))
  )
    blocked = 'Review needs current passing Task gates.';
  else if (moving && to && !(await provider.hasStatusLabel(to)))
    blocked =
      'Could not verify the destination status label in this repository.';
  else if (moving && to && from)
    execute = await provider.prepare({
      ...base,
      operation: 'status_transition',
      base: { status: from },
      payload: { to_status: to },
    });
  else if (!moving)
    execute = await provider.prepare({
      ...base,
      operation: 'comment',
      base: {},
      payload: { body: content, idempotency_key: key },
    });
  if (!current()) throw new Error('Tracker access changed.');
  const preview: TrackerWritePreview = {
    destination: ref,
    actor,
    action,
    content,
    blocked,
    revision: hash(
      'sha256',
      JSON.stringify([reviewed, blocked, latestAttempt]),
    ),
  };
  return {
    latestAttempt,
    preview,
    key: blocked ? hash('sha256', JSON.stringify([key, blocked])) : key,
    execute,
    current,
  };
}

/** A claim and its duplicate check share the store's BEGIN IMMEDIATE transaction.
 * Only a definite rejection is retryable. A lost response may already have taken effect. */
export async function sendDelivery(
  store: TaskWriteBackStore,
  admission: TaskWriteBackAdmission,
  plan: Awaited<ReturnType<typeof prepareDelivery>>,
  revision: string,
) {
  const { preview, execute, current, key } = plan;
  const { blocked } = preview;
  if (revision !== preview.revision || !current()) return;
  const target: TaskWriteBackTarget = {
    kind: 'tracker',
    system: preview.destination.split(':')[0],
    destination: preview.destination,
    action:
      (blocked ? 'Skipped · ' : '') +
      preview.action +
      ' as ' +
      preview.actor.slice(0, 80) +
      ' · ' +
      key,
  };
  const previous = store
    .list(admission)
    .filter(
      (row) =>
        row.target.kind === 'tracker' &&
        row.target.destination === target.destination &&
        row.target.action.endsWith(` · ${key}`),
    )
    .at(-1);
  if (
    previous &&
    (previous.state !== 'failed' ||
      previous.failureReason !== rejected ||
      previous.target.action !== target.action ||
      previous.initiatedBy.id !== admission.initiatedBy.id)
  )
    return;
  const guard = {
    ...admission,
    beforeCommit: () =>
      admission.beforeCommit() &&
      current() &&
      store.list(admission).at(-1)?.id === plan.latestAttempt,
  };
  const attempt = previous
    ? store.retry({ ...guard, originalId: previous.retryOf ?? previous.id })
    : store.start({ ...guard, target });
  if (!attempt.ok) return;
  let result: Outcome = 'ambiguous';
  try {
    if (execute && current() && admission.beforeCommit())
      result = await execute();
    else result = 'rejected';
  } catch {
    // No response is not proof of rejection.
  }
  const settled = store.settle(
    admission,
    attempt.value.id,
    result === 'succeeded'
      ? { state: 'succeeded' }
      : {
          state: 'failed',
          reason: blocked ?? (result === 'rejected' ? rejected : ambiguous),
        },
  );
  if (settled.ok) return settled.value;
}
