import { createHash } from 'node:crypto';
import type {
  TrackerRequest,
  TrackerTarget,
  WorkItem,
} from '@kontourai/flow-agents';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import type { IPullRequestProvider } from '@kontourai/station-contracts/pull-request-provider';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  type TrackerCommand,
  type TrackerIssue,
  type TrackerReply,
  type TrackerStatus,
  trackerIssueUrl,
} from '@kontourai/station-contracts/work-item-provider';
import { z } from 'zod/v3';
import type { ProjectTaskRoomRuntime } from '../orchestration/project-task-room-runtime.js';
import type { TaskWriteBackStore } from '../orchestration/task-write-back-store.js';
import { readMergedPullRequestByIdentity } from '../pull-requests/pull-request-identity-read.js';
import type { ChangeAuthor } from './task-change-author.js';
import { sameKeptPullRequest } from './task-close-out.js';
import type { AuthoredTaskGraph } from './task-graph-service.js';
import { openTracker, TrackerError, trackerKey } from './tracker-account.js';

type Connection = NonNullable<Awaited<ReturnType<typeof openTracker>>>;
type Deps = {
  home: string;
  operator: (request: Request) => boolean;
  person: (request: Request) => string;
  canRead: (request: Request, sessionId: string) => boolean;
  project: (slug: string) => { id: string; createdAt?: string } | undefined;
  tasks: Pick<
    AuthoredTaskGraph,
    'readTask' | 'by' | 'listKeptDeclaredPullRequests'
  >;
  room: Pick<
    ProjectTaskRoomRuntime,
    'personTaskReviewAccess' | 'seedProposalBrief'
  >;
  history: TaskWriteBackStore;
  summary: (task: TaskRecord) => string | undefined;
  providers: () => IPullRequestProvider[];
  origin: (request: Request) => ClientOrigin | undefined;
  author: (request: Request) => ChangeAuthor;
  key?: typeof trackerKey;
  send?: typeof fetch;
};
const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stale = 'The issue, Task or account changed. Review it again.';
const unknown =
  'Delivery uncertain. Check the issue before taking further action.';
function present(item: WorkItem): TrackerIssue {
  const url = trackerIssueUrl(item.id);
  if (!url) throw new TrackerError('Unexpected issue identity.');
  return {
    ref: item.id,
    url,
    title: item.title,
    body: (item.body ?? '').slice(0, 12000),
    status: item.board_membership?.status ?? '',
    assignees: item.assignees ?? [],
  };
}

type Proposal = {
  id: string;
  label: string;
  text: string;
  status?: TrackerStatus;
};
async function propose(
  deps: Deps,
  task: TaskRecord,
  connection: Connection,
  target: TrackerTarget,
  request: Request,
) {
  const { view, settings, adapter } = connection;
  const proposals: Proposal[] = [];
  const keeps = deps.tasks.listKeptDeclaredPullRequests(task.id);
  if (!keeps.every((k) => deps.canRead(request, k.provenance.sessionId)))
    throw new TrackerError('Task pull request access unavailable.');
  const summary = task.status === 'done' ? deps.summary(task) : undefined;
  if (view.comments) {
    if (view.stationOrigin)
      proposals.push({
        id: 'link',
        label: 'Task link',
        text: `Station Task: ${view.stationOrigin}/tasks/${encodeURIComponent(task.id)}`,
      });
    for (const keep of keeps.slice(0, 20)) {
      if (
        keep.provider !== 'github' ||
        keep.host !== 'github.com' ||
        !/^\d+$/.test(keep.ref) ||
        ![keep.repository.owner, keep.repository.name].every(
          (v) => /^[\w.-]+$/.test(v) && v !== '.' && v !== '..',
        )
      )
        continue;
      const url = `https://github.com/${keep.repository.owner}/${keep.repository.name}/pull/${keep.ref}`;
      if (!proposals.some((p) => p.text === url))
        proposals.push({
          id: digest(url),
          label: `PR #${keep.ref}`,
          text: url,
        });
    }
  }
  const status = task.status;
  const result = () => ({
    proposals,
    keeps,
    summary,
    target,
    statusReason: undefined as string | undefined,
  });
  const skip = (statusReason: string) => ({ ...result(), statusReason });
  if (status === 'triage' || status === 'canceled')
    return skip('This status only exists in Station.');
  if (status === 'done') {
    if (task.closeOnMerge && !keeps.length)
      return skip('No kept pull request to verify.');
    if (keeps.length > 20)
      return skip('Too many kept pull requests to verify.');
    if (view.comments || view.statuses.done) {
      for (let i = 0; i < keeps.length; i += 4) {
        const batch = keeps.slice(i, i + 4);
        const merged = await Promise.all(
          batch.map((k) => readMergedPullRequestByIdentity(deps.providers, k)),
        );
        if (
          !batch.every(
            (k, j) => merged[j]?.nativeId && sameKeptPullRequest(k, merged[j]!),
          )
        )
          return skip('Every kept pull request must be verified merged.');
      }
      if (view.comments && summary)
        proposals.push({
          id: 'result',
          label: 'Accept and post result',
          text: summary,
        });
    }
  }
  const next = view.statuses[status];
  if (!next) return skip('No mapping for this Task status.');
  if (next === target.state_id) return skip('Status matches Station.');
  if (!settings.status_map[target.state_id])
    return skip('Map the current issue status first.');
  const transition = await adapter.observe({
    work_item_ref: { id: target.id },
    to_status: status,
  });
  if (transition.status !== 'observed')
    return skip('The tracker did not verify a unique move to this status.');
  if (
    transition.target.native_id !== target.native_id ||
    transition.target.state_id !== target.state_id
  )
    throw new TrackerError(stale);
  proposals.push({
    id: 'status',
    status,
    label: 'Move status',
    text: view.states.find((s) => s.id === next)!.name,
  });
  return { ...result(), target: transition.target };
}
async function deliver(
  connection: Connection,
  request: TrackerRequest,
  target: TrackerTarget,
  status?: TrackerStatus,
) {
  const { transport, view, adapter } = connection;
  const response = await transport(request);
  if ([400, 401, 403, 404, 405, 409, 422, 429].includes(response.status))
    return `Tracker refused the change (HTTP ${response.status}).`;
  if (response.status < 200 || response.status >= 300) return unknown;
  const id = z.string().min(1);
  if (target.kind === 'linear') {
    const result = status
      ? z.object({
          issueUpdate: z.object({
            success: z.literal(true),
            issue: z.object({
              id: z.literal(target.native_id),
              state: z.object({ id: z.literal(view.statuses[status]!) }),
            }),
          }),
        })
      : z.object({
          commentCreate: z.object({
            success: z.literal(true),
            comment: z.object({ id }),
          }),
        });
    return z
      .object({ errors: z.never().optional(), data: result })
      .safeParse(response.body).success
      ? null
      : unknown;
  }
  if (!status)
    return response.status === 201 &&
      z.object({ id }).safeParse(response.body).success
      ? null
      : unknown;
  if (response.status !== 204) return unknown;
  const fresh = await adapter.observe({ work_item_ref: { id: target.id } });
  return fresh.status === 'observed' &&
    fresh.target.native_id === target.native_id &&
    fresh.target.state_id === view.statuses[status]
    ? null
    : unknown;
}

async function taskReview(
  deps: Deps,
  connection: Connection,
  task: TaskRecord,
  request: Request,
  command: Extract<TrackerCommand, { op: 'task' | 'send' }>,
  current: () => boolean,
  issue: TrackerIssue,
  target: TrackerTarget,
) {
  const access = await deps.room.personTaskReviewAccess({
    request,
    taskId: task.id,
  });
  if (
    access.kind !== 'granted' ||
    access.write.author.kind !== 'person' ||
    access.write.taskCreatedAt !== task.createdAt ||
    !access.write.beforeCommit() ||
    task.workItemNativeId !== target.native_id
  )
    throw new TrackerError(stale);
  const { view, adapter, settings } = connection;
  const plan = await propose(deps, task, connection, target, request);
  const scope = access.write;
  const beforeCommit = () =>
    current() &&
    scope.beforeCommit() &&
    plan.keeps.every((k) => deps.canRead(request, k.provenance.sessionId)) &&
    digest(deps.tasks.readTask(task.id)) === digest(task) &&
    digest(deps.tasks.listKeptDeclaredPullRequests(task.id)) ===
      digest(plan.keeps) &&
    (task.status !== 'done' || deps.summary(task) === plan.summary);
  if (!beforeCommit()) throw new TrackerError(stale);
  const entries = [...deps.history.list(scope)].reverse();
  const actions = plan.proposals.map((p) => {
    const action =
      p.label +
      ' · ' +
      digest([p.id, p.text, p.status ? task.updatedAt : null]).slice(0, 16);
    const previous = entries.find(
      (e) => e.target.action === action && e.target.destination === issue.url,
    );
    return { proposal: p, action, previous };
  });
  const review = digest([task, view.account, issue, plan, entries.length]);
  if (command.op === 'task')
    return {
      account: view,
      issue,
      review,
      statusReason: plan.statusReason,
      actions: actions.map(({ proposal, previous }) => ({
        id: proposal.id,
        label: proposal.label,
        text: proposal.text,
        state:
          previous?.failureReason === unknown
            ? ('pending' as const)
            : previous?.state,
      })),
    };
  const selected = actions.find((a) => a.proposal.id === command.action);
  if (!selected || review !== command.review) throw new TrackerError(stale);
  const { action, previous, proposal } = selected;
  if (
    previous &&
    (previous.state !== 'failed' || previous.failureReason === unknown)
  )
    throw new TrackerError(
      'Check the previous attempt on the issue. Reposting is blocked.',
    );
  const base = settings.status_map[target.state_id];
  const common = {
    schema_version: '1.0' as const,
    work_item_ref: { id: issue.ref },
  };
  const rendered = await adapter.mutate(
    proposal.status
      ? {
          ...common,
          operation: 'status_transition',
          base: { status: base! },
          payload: { to_status: proposal.status },
        }
      : {
          ...common,
          operation: 'comment',
          base: {},
          payload: {
            body: proposal.text,
            idempotency_key: digest([task.id, task.createdAt, action]),
          },
        },
    {
      observed: { status: base },
      providerTarget: proposal.status ? plan.target : target,
    },
  );
  if (rendered.status !== 'rendered' || !rendered.request || !beforeCommit())
    throw new TrackerError(stale);
  const admission = {
    ...scope,
    initiatedBy: {
      kind: 'person' as const,
      id: scope.author.kind === 'person' ? scope.author.principalId : '',
    },
    beforeCommit,
  };
  const attempt = previous
    ? deps.history.retry({
        ...admission,
        originalId: previous.retryOf ?? previous.id,
      })
    : deps.history.start({
        ...admission,
        target: {
          kind: 'tracker',
          system: command.provider,
          destination: issue.url,
          action,
        },
      });
  if (!attempt.ok)
    throw new TrackerError('Unable to record this change. Nothing sent.');
  const reason = await deliver(
    connection,
    rendered.request,
    target,
    proposal.status,
  ).catch(() => unknown);
  const settled = deps.history.settle(
    scope,
    attempt.value.id,
    reason ? { state: 'failed', reason } : { state: 'succeeded' },
  );
  if (!settled.ok) throw new TrackerError(unknown);
  return { message: reason ?? 'Change confirmed by the tracker.' };
}

export function createTrackerWork(deps: Deps) {
  // Serialize credential changes and delivery for this operator, Project and tracker.
  const busy = new Set<string>();
  return async (
    slug: string,
    request: Request,
    command: TrackerCommand,
  ): Promise<TrackerReply> => {
    const project = deps.project(slug);
    if (!project?.id || !deps.operator(request))
      throw new TrackerError('Project unavailable.');
    const person = deps.person(request);
    if (!person) throw new TrackerError('Station identity unavailable.');
    const scope = JSON.stringify([
      deps.home,
      person,
      project.id,
      project.createdAt,
      command.provider,
    ]);
    const current = () => {
      const now = deps.project(slug);
      return (
        !request.signal.aborted &&
        deps.operator(request) &&
        deps.person(request) === person &&
        now?.id === project.id &&
        now.createdAt === project.createdAt
      );
    };
    if (busy.has(scope))
      throw new TrackerError(
        'Another tracker request is in progress. Try again shortly.',
      );
    busy.add(scope);
    try {
      const key = await (deps.key ?? trackerKey)(scope);
      const connection = await openTracker({
        key,
        command,
        current,
        signal: request.signal,
        send: deps.send ?? fetch,
      });
      if (!connection) return {};
      const { adapter, reference, view: account } = connection;
      if (
        command.op === 'account' ||
        command.op === 'configure' ||
        command.op === 'connect' ||
        command.op === 'disconnect'
      )
        return { account };
      if (command.op === 'search') {
        const page = await adapter.search({
          query: command.query,
          cursor: command.cursor,
          first: 20,
        });
        return {
          account,
          issues: page.items.map(present),
          cursor: page.nextCursor,
        };
      }
      const task =
        'taskId' in command ? deps.tasks.readTask(command.taskId) : null;
      if (
        'taskId' in command &&
        (!task ||
          task.projectId !== slug ||
          !task.workItemNativeId ||
          task.workItemProvenance !== 'project-board')
      )
        throw new TrackerError('Verified Task link unavailable.');
      const ref = reference(
        'issue' in command ? command.issue : (task?.workItemRef ?? ''),
      );
      if (!ref)
        throw new TrackerError('Use an issue key or link from this board.');
      const observed = await adapter.observe({ work_item_ref: ref });
      if (observed.status !== 'observed')
        throw new TrackerError(
          observed.status === 'missing'
            ? 'Issue not found.'
            : 'Could not verify the issue on this board.',
        );
      const issue = present(observed.item);
      const review = digest([
        account.account,
        issue,
        observed.target,
        observed.item.updated_at,
      ]);
      if (command.op === 'preview') return { account, issue, review };
      if (command.op === 'import') {
        if (command.review !== review || !current())
          throw new TrackerError(stale);
        const created = await deps.tasks
          .by(deps.author(request))
          .createTaskForWorkItem(
            {
              projectId: slug,
              title: issue.title,
              createdBy: 'user',
              sourceProvider: command.provider,
              workItemRef: issue.ref,
            },
            new Date().toISOString(),
            deps.origin(request),
            current,
            observed.target.native_id,
          );
        if (created.task.workItemNativeId !== observed.target.native_id)
          throw new TrackerError(
            'Another Task has an unverified or different issue with this key.',
          );
        const quoted = issue.body
          .split(/\r?\n/)
          .map((line) => `> ${line}`)
          .join('\n');
        const briefSaved =
          !created.existing &&
          current() &&
          (await deps.room
            .seedProposalBrief({
              taskId: created.task.id,
              request,
              text: `Imported from ${issue.url}\n\n${quoted}`,
            })
            .catch(() => false));
        return {
          task: {
            id: created.task.id,
            existing: created.existing,
            briefSaved: briefSaved === true,
          },
        };
      }
      if (!task || (command.op !== 'task' && command.op !== 'send'))
        throw new TrackerError(stale);
      return await taskReview(
        deps,
        connection,
        task,
        request,
        command,
        current,
        issue,
        observed.target,
      );
    } finally {
      busy.delete(scope);
    }
  };
}
