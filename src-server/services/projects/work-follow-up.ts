import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  isFollowUpDue,
  type ProjectWorkFacts,
  type ProjectWorkTask,
  type WorkCommitment,
  type WorkEdit,
  type WorkSettings,
  type WorkSnapshot,
  type WorkSource,
  workSignal,
} from '@kontourai/station-contracts/work-follow-up';
import type { WorkReviewSelection } from '@kontourai/station-contracts/work-review';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { z } from 'zod/v3';
import { JsonFileStore } from '../infra/json-store.js';
import type { NotificationService } from '../notifications/notification-service.js';
import {
  projectPullFacts,
  type WorkFactsQuery,
  watchedPullIdentity,
  workFactsPage,
} from './project-work-facts.js';
import { projectWork, sameSource, type WorkInputs } from './work-map.js';
import { WorkReviewDraftStore } from './work-review-draft.js';

const id = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^\P{Cc}+$/u);
const fields = z
  .object({
    next: z.string().trim().min(1).max(500),
    owner: z.string().trim().min(1).max(100),
    resume: z.string().trim().min(1).max(200),
    tracker: z.string().trim().min(1).max(500).optional(),
    due: z.string().datetime().optional(),
  })
  .strict();
const source = z
  .object({
    task: z
      .object({ taskId: id, taskCreatedAt: z.string().datetime() })
      .strict()
      .optional(),
    sessionId: id.optional(),
    turnId: id.optional(),
    messageId: id.optional(),
    pull: z
      .object({
        provider: id,
        host: id,
        repository: z.object({ owner: id, name: id }).strict(),
        ref: id,
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (s) =>
      (s.task || s.sessionId) &&
      (!s.turnId || s.sessionId) &&
      (!s.messageId || s.turnId),
  );
const settings = z
  .object({
    revision: z.number().int().nonnegative(),
    digestHour: z.number().int().min(0).max(23).nullable(),
    alerts: z.boolean(),
  })
  .strict();
export const workEdit = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('create'),
      source,
      fields,
      id: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('update'),
      revision: z.number().int().positive(),
      id: z.string().uuid(),
      fields,
      complete: z.boolean(),
    })
    .strict(),
  settings.extend({ kind: z.literal('settings') }),
]);
const schema = z.object({
  version: z.literal(1),
  settings,
  records: z.array(
    z.object({
      source,
      id: z.string().uuid(),
      history: z
        .array(
          fields.extend({ at: z.string().datetime(), complete: z.boolean() }),
        )
        .nonempty(),
    }),
  ),
  digest: z.string().optional(),
  alerts: z.array(z.string()),
  generation: z.number().int().nonnegative().default(0),
});
interface State {
  version: 1;
  settings: WorkSettings;
  records: WorkCommitment[];
  digest?: string;
  alerts: string[];
  generation: number;
}
export interface DueFollowUp {
  id: string;
  next: string;
  owner: string;
  due: string;
  createdAt: string;
  project?: string;
  about?: string;
  taskId?: string;
  sessionId?: string;
}
const limit = 8 * 1024 * 1024;
const editNotices = {
  historyFull: 'Work history is full.',
  accessChanged: 'Access changed.',
  chatChanged: 'Chat changed. Reopen the source.',
  sourceChanged: 'Source changed. Reopen the item.',
  settingsChanged: 'Settings changed. Refresh and try again.',
  duplicate: 'This follow-up already exists.',
  stale: 'This follow-up changed. Refresh before editing.',
} as const;
export class WorkEditError extends Error {
  readonly publicMessage: string;
  constructor(code: keyof typeof editNotices) {
    super(code);
    this.publicMessage = editNotices[code];
  }
}
export class WorkFollowUp {
  readonly drafts: WorkReviewDraftStore;
  private file: JsonFileStore<State>;
  private running = false;
  private lastTick?: number;
  constructor(
    private readonly deps: {
      home: string;
      reviewSelection?(): WorkReviewSelection | null;
      enabled(): boolean;
      owner(request: Request): boolean;
      inputs(request?: Request, extra?: string): WorkInputs;
      coordinatorSlots?(
        request: Request,
        project: { id: string; slug: string },
      ): number | null;
      claims?(
        request: Request,
        projectId: string,
      ): Promise<ProjectWorkFacts['claims']>;
      supervision?(
        request: Request,
        task: TaskRecord,
      ): ProjectWorkTask['supervision'];
      hasTurn(sessionId: string, turnId: string): boolean;
    },
  ) {
    this.drafts = new WorkReviewDraftStore(deps.home, (request) =>
      this.allowed(request),
    );
    this.file = new JsonFileStore<State>(
      join(deps.home, 'work-follow-up.json'),
      {
        version: 1,
        records: [],
        settings: { revision: 0, digestHour: null, alerts: false },
        alerts: [],
        generation: 0,
      },
      { onCorruption: 'throw', durableAtomicWrite: true, maxReadBytes: limit },
    );
  }
  enabled() {
    return this.deps.enabled();
  }
  allowed(request: Request) {
    return (
      !request.signal.aborted && this.enabled() && this.deps.owner(request)
    );
  }
  private state() {
    return this.file.read((text) => schema.parse(JSON.parse(text)));
  }
  private async lock<T>(change: (state: State) => T) {
    mkdirSync(this.deps.home, { recursive: true });
    const release = await acquireFileMutationLockAsync(
      join(this.deps.home, 'work-follow-up.json.mutation'),
    );
    try {
      const state = this.state();
      const result = change(state);
      if (Buffer.byteLength(JSON.stringify(state, null, 2)) >= limit)
        throw new WorkEditError('historyFull');
      this.file.write(state);
      return result;
    } finally {
      await release();
    }
  }
  reviewSelection(request: Request) {
    if (!this.allowed(request)) throw new WorkEditError('accessChanged');
    return this.deps.reviewSelection?.() ?? null;
  }
  async workFacts(request: Request, projectId: string, query: WorkFactsQuery) {
    if (!this.allowed(request)) throw new WorkEditError('accessChanged');
    const observedAt = new Date();
    const claims = (await this.deps.claims?.(request, projectId)) ?? null;
    if (!this.allowed(request)) throw new WorkEditError('accessChanged');
    const input = this.deps.inputs(request);
    const project = input.projects.find((p) => p.id === projectId);
    if (!project) throw new WorkEditError('sourceChanged');
    // Do not resolve a legacy slug that also names a different Project.
    const candidates = input.graph.tasks.filter(
      (task) =>
        (task.projectId === project.id || task.projectId === project.slug) &&
        input.projects.filter(
          (p) => p.id === task.projectId || p.slug === task.projectId,
        ).length === 1,
    );
    const records = new Map(candidates.map((task) => [task.id, task]));
    const { items } = projectWork(
      {
        ...input,
        sessions: (ids) =>
          new Map(
            [...input.sessions(ids)].filter(
              ([, chat]) => chat.project === project.slug,
            ),
          ),
        projects: [project],
        graph: { ...input.graph, tasks: candidates },
      },
      [],
    );
    const waitsAvailable =
      input.feedback?.linkedSnapshotsEnabled() === true &&
      input.waitsAvailable !== false;
    const tasks: ProjectWorkTask[] = [];
    for (const { task, pulls } of items) {
      if (!task) continue;
      const { taskId, taskCreatedAt, title, status, updatedAt, endedAt } = task;
      const record = records.get(taskId)!;
      const stop = record.repairStop;
      const hold = record.pullRequestWatchHold;
      tasks.push({
        taskId,
        taskCreatedAt,
        title,
        status,
        updatedAt,
        endedAt,
        evidence: `/api/tasks/${encodeURIComponent(taskId)}`,
        pulls: pulls.map((p) =>
          projectPullFacts(p, waitsAvailable, observedAt.getTime()),
        ),
        blocker:
          status !== 'blocked'
            ? undefined
            : stop
              ? { kind: 'repair', reason: stop.reason, at: stop.at }
              : hold
                ? {
                    kind: 'pull-request-checks',
                    at: hold.at,
                    pullRequest: watchedPullIdentity(hold.pullRequest, pulls),
                  }
                : undefined,
        supervision: this.deps.supervision?.(request, record),
      });
    }
    const visible = new Set(tasks.map((t) => t.taskId));
    return workFactsPage(
      {
        audience: 'private',
        projectSlug: project.slug,
        projectId,
        tasks,
        claims:
          claims?.filter((c) => !c.taskId || visible.has(c.taskId)) ?? null,
        coordinatorSlots:
          this.deps.coordinatorSlots?.(request, project) ?? null,
      },
      query,
      observedAt.toISOString(),
    );
  }

  read(request: Request): WorkSnapshot {
    if (!this.allowed(request)) throw new WorkEditError('accessChanged');
    const state = this.state();
    const { items, feedbackEnabled } = projectWork(
      this.deps.inputs(request),
      state.records,
    );
    return {
      items,
      feedbackEnabled,
      settings: state.settings,
      asOf: new Date().toISOString(),
    };
  }
  /** What this person planned and is due by `now`; nothing when they may not ask. */
  due(request: Request, now: number): DueFollowUp[] {
    if (!this.allowed(request)) return [];
    return this.read(request).items.flatMap((item) =>
      item.commitments.flatMap(({ id, source, history }) => {
        const version = history.at(-1);
        if (!version?.due || !isFollowUpDue(version, now)) return [];
        const chat = item.chats.find((c) => c.sessionId === source.sessionId);
        return [
          {
            id,
            next: version.next,
            owner: version.owner,
            due: version.due,
            createdAt: history[0]?.at ?? version.at,
            project: item.project,
            about: item.task?.title ?? chat?.title,
            taskId: source.task?.taskId,
            sessionId: source.sessionId,
          },
        ];
      }),
    );
  }
  private verify(request: Request, source: WorkSource) {
    const { items, sessions } = projectWork(
      this.deps.inputs(request, source.sessionId),
      [],
      source.sessionId,
    );
    if (
      source.sessionId &&
      (!sessions.has(source.sessionId) ||
        (source.turnId && !this.deps.hasTurn(source.sessionId, source.turnId)))
    )
      throw new WorkEditError('chatChanged');
    if (
      (source.task || source.pull) &&
      !items.some((i) => sameSource(source, i))
    )
      throw new WorkEditError('sourceChanged');
  }
  async save(request: Request, edit: WorkEdit) {
    return this.lock((state) => {
      if (!this.allowed(request)) throw new WorkEditError('accessChanged');
      if (edit.kind === 'settings') {
        if (edit.revision !== state.settings.revision)
          throw new WorkEditError('settingsChanged');
        state.settings = {
          revision: edit.revision + 1,
          digestHour: edit.digestHour,
          alerts: edit.alerts,
        };
        return;
      }
      const existing = state.records.find((r) => r.id === edit.id);
      const at = new Date().toISOString();
      if (edit.kind === 'create') {
        if (existing) {
          const first = existing.history[0];
          if (
            isDeepStrictEqual(existing.source, edit.source) &&
            first &&
            isDeepStrictEqual(first, {
              ...edit.fields,
              at: first.at,
              complete: false,
            })
          )
            return;
          throw new WorkEditError('duplicate');
        }
        this.verify(request, edit.source);
        state.records.push({
          id: edit.id,
          source: edit.source,
          history: [{ ...edit.fields, at, complete: false }],
        });
      } else {
        if (!existing || existing.history.length !== edit.revision)
          throw new WorkEditError('stale');
        existing.history.push({ ...edit.fields, complete: edit.complete, at });
      }
    });
  }
  /** Run on the Station scheduler. No agent, transcript or forge access. */
  async tick(
    now: number,
    signal: AbortSignal,
    notify: Pick<NotificationService, 'scheduleEnveloped'>,
  ) {
    if (
      signal.aborted ||
      this.running ||
      !this.enabled() ||
      (this.lastTick !== undefined && now - this.lastTick < 60_000)
    )
      return;
    this.running = true;
    try {
      this.lastTick = now;
      const state = this.state();
      const { settings } = state;
      const day = new Date(now).toISOString().slice(0, 10);
      const digest =
        settings.digestHour !== null &&
        new Date(now).getUTCHours() >= settings.digestHour &&
        state.digest !== day;
      if (!settings.alerts && !digest) return;
      const { items } = projectWork(this.deps.inputs(), state.records);
      const attention = items.flatMap((i) => {
        const status = workSignal(i, now);
        return status.state === 'attention' ? [{ i, status }] : [];
      });
      const alerts = settings.alerts
        ? attention
            .flatMap(({ i, status }) =>
              status.urgent
                ? [
                    createHash('sha256')
                      .update(
                        JSON.stringify([
                          i.key,
                          status.reason,
                          i.pulls.map((p) => p.snapshot?.head),
                          i.commitments.map((c) => c.history.length),
                        ]),
                      )
                      .digest('hex'),
                  ]
                : [],
            )
            .sort()
        : [];
      const previous = new Set(state.alerts);
      const fresh = alerts.filter((key) => !previous.has(key));
      if (!digest && isDeepStrictEqual(state.alerts, alerts)) return;
      const current = () =>
        !signal.aborted &&
        this.enabled() &&
        this.state().settings.revision === settings.revision;
      if (!current()) return;
      if (fresh.length || digest) {
        const count = digest ? attention.length : fresh.length;
        const tag = digest
          ? day
          : createHash('sha256')
              .update(JSON.stringify([state.generation, fresh]))
              .digest('hex');
        await notify.scheduleEnveloped(
          'work-follow-up',
          {
            category: 'work-follow-up',
            title: digest ? 'Daily work summary' : 'Work needs attention',
            body: count
              ? count +
                ' ' +
                (count === 1 ? 'item needs' : 'items need') +
                ' attention.'
              : 'No items need attention.',
            dedupeTag: `work-follow-up:${tag}`,
          },
          {
            v: 1,
            source: { kind: 'system', subsystem: 'work-follow-up' },
            audience: { kind: 'owner' },
            urgency: fresh.length ? 'attention' : 'info',
            interrupt: fresh.length ? 'default' : 'silent',
            target: { kind: 'path', path: '/tasks' },
          },
        );
      }
      if (!current()) return;
      await this.lock((live) => {
        if (
          !signal.aborted &&
          this.enabled() &&
          live.settings.revision === settings.revision
        ) {
          if (!isDeepStrictEqual(live.alerts, alerts)) live.generation++;
          live.alerts = alerts;
          if (digest) live.digest = day;
        }
      });
    } finally {
      this.running = false;
    }
  }
}
