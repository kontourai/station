import type { TaskHistoryText } from '@kontourai/station-contracts/task-graph';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import type {
  ChangeText,
  RecordedChangesStore,
} from '../../services/orchestration/recorded-changes-store.js';
import type { ChangeAuthor } from '../../services/projects/task-change-author.js';
import { keptPullRequestReference } from '../../services/projects/task-change-diff.js';
import type { AuthoredTaskGraph } from '../../services/projects/task-graph-service.js';
import { readTaskHistory } from '../../services/projects/task-history.js';
import type { TaskRelationshipRouteAdapters } from './task-relationships.js';

const PAGE = 100;
/** What `Show all` asks for. More is read page by page. */
const MOST = 500;
const readInput = z.object({
  taskCreatedAt: z.string().datetime(),
  limit: z.coerce.number().int().min(1).max(MOST).default(PAGE),
  before: z.coerce.number().int().positive().optional(),
});
const identityInput = z.object({
  taskId: z.string(),
  taskCreatedAt: z.string(),
});
const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const removeInput = z.object({ taskCreatedAt: z.string().datetime() }).strict();

/**
 * Who changed a Task, for whoever may read it: the same check as the Task's
 * own relationships, and no right of its own. Removing a text takes the right
 * to edit the Task, and a person in Station's own window: an agent could wipe
 * what it changed. No station-control tool names either route.
 */
export function createTaskHistoryRoutes(deps: {
  graph: Pick<
    AuthoredTaskGraph,
    'readTask' | 'listKeptDeclaredPullRequests' | 'listTaskWorkChats'
  >;
  chatTitle(conversationId: string): string | undefined;
  /** The rule of the Task's own list of kept pull requests. */
  canReadSession(request: Request, sessionId: string): boolean;
  store: RecordedChangesStore;
  access: TaskRelationshipRouteAdapters;
  canReadPlan(request: Request, taskId: string): Promise<boolean>;
  readerId(request: Request): string;
  operatorId: string;
  authorOf(request: Request): ChangeAuthor;
  /** A person in one of Station's own clients, and nothing an agent may send. */
  isPersonInClient(request: Request): boolean;
}) {
  const app = new Hono();
  const unavailable = (c: Context) =>
    c.json({ success: false, error: 'Task history unavailable' }, 404);
  const open = async (c: Context, taskCreatedAt: string) => {
    const access = await deps.access.authorityForRequest(c.req.raw);
    const task = deps.graph.readTask(c.req.param('taskId') ?? '');
    return access &&
      deps.access.isCurrent(c.req.raw) &&
      task?.createdAt === taskCreatedAt &&
      access.canReadTask(task)
      ? { access, task }
      : undefined;
  };

  /** Names a linked chat or Task only where the Task page would open it, too. */
  const opensFor = ({
    access,
    task,
  }: NonNullable<Awaited<ReturnType<typeof open>>>) => {
    let chats: Set<string> | undefined;
    const readableChats = () => {
      try {
        chats ??= new Set(
          deps.graph
            .listTaskWorkChats(
              { taskId: task.id, taskCreatedAt: task.createdAt },
              access,
            )
            .map(({ conversationId }) => conversationId),
        );
      } catch {
        chats = new Set();
      }
      return chats;
    };
    return ({ field, before, after }: ChangeText): TaskHistoryText['opens'] => {
      const what = after ?? before;
      if (what === undefined) return undefined;
      if (field === 'chat') {
        if (!readableChats().has(what)) return undefined;
        const title = deps.chatTitle(what);
        return {
          kind: 'chat',
          conversationId: what,
          ...(title ? { title } : {}),
        };
      }
      if (field !== 'parent') return undefined;
      const parent = identityInput.safeParse(parsed(what));
      const target = parent.success && deps.graph.readTask(parent.data.taskId);
      return target &&
        target.createdAt === parent.data.taskCreatedAt &&
        access.canReadTask(target)
        ? { kind: 'task', taskId: target.id, title: target.title }
        : undefined;
    };
  };

  app.get('/:taskId/history', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const input = readInput.safeParse(c.req.query());
    if (!input.success)
      return c.json({ success: false, error: 'Invalid history request' }, 400);
    const opened = await open(c, input.data.taskCreatedAt);
    if (!opened) return unavailable(c);
    const pullRequests = new Set(
      deps.graph
        .listKeptDeclaredPullRequests(opened.task.id)
        .filter((keep) =>
          deps.canReadSession(c.req.raw, keep.provenance.sessionId),
        )
        .map(keptPullRequestReference),
    );
    const showsPlan = await deps.canReadPlan(c.req.raw, opened.task.id);
    if (!deps.access.isCurrent(c.req.raw)) return unavailable(c);
    return c.json({
      success: true,
      data: readTaskHistory({
        showsPlan,
        showsPullRequest: (reference) => pullRequests.has(reference),
        opens: opensFor(opened),
        store: deps.store,
        task: opened.task,
        readerId: deps.readerId(c.req.raw),
        operatorId: deps.operatorId,
        limit: input.data.limit,
        before: input.data.before,
        canRemoveTexts:
          opened.access.canMutateTask(opened.task) &&
          deps.isPersonInClient(c.req.raw),
      }),
    });
  });

  app.post('/:taskId/history/:changeId/remove-texts', async (c) => {
    const input = removeInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success)
      return c.json({ success: false, error: 'Invalid history request' }, 400);
    const opened = await open(c, input.data.taskCreatedAt);
    if (!opened?.access.canMutateTask(opened.task)) return unavailable(c);
    if (!deps.isPersonInClient(c.req.raw))
      return c.json(
        {
          success: false,
          error: 'Only a person can remove a text, in the Station window.',
        },
        403,
      );
    // The Plan has a reading rule of its own: nobody removes what they cannot see.
    if (
      deps.store
        .texts(c.req.param('changeId'))
        .some(({ field }) => field === 'plan') &&
      !(await deps.canReadPlan(c.req.raw, opened.task.id))
    )
      return unavailable(c);
    if (!deps.access.isCurrent(c.req.raw)) return unavailable(c);
    const removed = deps.store.removeTexts(
      c.req.param('changeId'),
      opened.task,
      deps.authorOf(c.req.raw),
    );
    return removed ? c.json({ success: true, data: null }) : unavailable(c);
  });
  return app;
}
