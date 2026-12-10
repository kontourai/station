import {
  deriveTaskLane,
  partitionTaskLanes,
  type TaskBoardLane,
  type TaskLaneDerivation,
  type TaskLaneInput,
  type TaskLanePartition,
  type TaskPullRequestFactsProjection,
} from '@kontourai/station-contracts/task-lane';
import {
  type OrchestrationSessionSummary,
  type TaskListRecord,
  taskQueries,
  useOrchestrationSessionsQuery,
  useQueryClient,
  useTaskPullRequestFactsQuery,
} from '@kontourai/station-sdk';
import { useEffect, useMemo, useRef, useState } from 'react';
import { chatBelongsToStation } from '../../connections/station-state';
import { useOpenChatStatus } from '../../contexts/open-chats-store';
import type { AgentSummary } from '../../types';
import { taskSessionDeliveryTurns, type WorkFacts } from '../home/work-facts';
import {
  type TaskStatusPresentation,
  taskStatusPresentation,
} from './taskStatusPresentation';

/** How long the board waits for its first pull request facts. */
const FIRST_FACTS_WAIT_MS = 2_000;

export interface TaskBoardModel {
  /** `loading` until Tasks and runs have answered (and briefly, facts). */
  status: 'loading' | 'ready';
  derivations: ReadonlyMap<string, TaskLaneDerivation>;
  /** Each Task's one status, as both the board and the list print it. */
  presentations: ReadonlyMap<string, TaskStatusPresentation>;
  partition: TaskLanePartition;
  waitingCount: number;
  delivery: ReadonlyMap<string, NonNullable<WorkFacts['unconfirmedDelivery']>>;
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>;
  sessions: {
    failed: boolean;
    fetching: boolean;
    refetch: ReturnType<typeof useOrchestrationSessionsQuery>['refetch'];
  };
  pullRequests: {
    entries?: TaskPullRequestFactsProjection['tasks'];
    /** The first read has not answered yet. */
    checking: boolean;
    /**
     * The board's facts have answered (or are not read here), so a card's
     * lane now reflects them: order and arrival announcements start from
     * here, and the facts' own arrival is not a card arriving anywhere.
     */
    settled: boolean;
    /** The last read failed; `asOf` is when the facts shown were read. */
    failed: boolean;
    asOf?: string;
    refetch(): void;
  };
}

/**
 * The Project Tasks board's one read model: each Task joined to its run (by
 * `TaskRecord.sessionId`, followed to the execution its conversation has
 * moved on to, see {@link currentExecution}) and its pull request facts,
 * derived into lanes by the contract's `deriveTaskLane`. Nothing here decides
 * a lane; it only says which facts were and were not read.
 *
 * `readPullRequests` is the board's: the list does not read the forge, so its
 * rows claim nothing about pull requests unless facts are already cached.
 */
export function useTaskBoardModel({
  projectSlug,
  tasks,
  tasksSettled,
  agents,
  readPullRequests,
  needsYou = false,
  live = false,
  taskId,
}: {
  projectSlug: string;
  tasks: readonly TaskListRecord[];
  tasksSettled: boolean;
  agents: AgentSummary[];
  readPullRequests: boolean;
  needsYou?: boolean;
  live?: boolean;
  taskId?: string;
}): TaskBoardModel {
  const sessionsQuery = useOrchestrationSessionsQuery();
  const factsQuery = useTaskPullRequestFactsQuery(projectSlug, {
    enabled: tasksSettled && readPullRequests,
    taskId,
  });
  // The short wait for first facts starts when the board is first shown,
  // not when the section mounts: opening the list and then the board still
  // waits, rather than flashing cards that move once the facts land.
  const [waitedForFacts, setWaitedForFacts] = useState(false);
  useEffect(() => {
    if (!readPullRequests || waitedForFacts) return;
    const timer = setTimeout(
      () => setWaitedForFacts(true),
      FIRST_FACTS_WAIT_MS,
    );
    return () => clearTimeout(timer);
  }, [readPullRequests, waitedForFacts]);

  const sessionsFailed = sessionsQuery.isError && !sessionsQuery.data;
  const sessionsById = useMemo(
    () =>
      new Map(
        (sessionsQuery.data ?? []).map((session) => [
          session.threadId,
          session,
        ]),
      ),
    [sessionsQuery.data],
  );
  const sessionsKnown = sessionsQuery.data !== undefined;
  const facts = factsQuery.data;
  const factsFailed = factsQuery.isError;
  const factsSettled = !readPullRequests || facts !== undefined || factsFailed;

  const derivations = useMemo(() => {
    const byId = new Map<string, TaskLaneDerivation>();
    for (const task of tasks) {
      const sessionId = task.sessionId?.trim();
      let session: TaskLaneInput['session'];
      if (sessionId) {
        // A run the list does not hold, or a list that failed, is unread:
        // never treated as a run that ended.
        session =
          sessionsKnown && !sessionsFailed
            ? currentExecution(sessionsById, sessionId)
            : 'unreadable';
      }
      let pullRequests: TaskLaneInput['pullRequests'];
      if (facts) {
        const entry = facts.tasks[task.id];
        // An entry for an earlier Task with this id is not this Task's; a
        // Task created after the read has no entry yet. Both stay unread.
        pullRequests =
          entry && entry.taskCreatedAt === task.createdAt
            ? entry.pullRequests
            : undefined;
      } else if (factsFailed) {
        pullRequests = 'unavailable';
      }
      byId.set(task.id, deriveTaskLane({ task, session, pullRequests }));
    }
    return byId;
  }, [tasks, sessionsById, sessionsKnown, sessionsFailed, facts, factsFailed]);

  const queryClient = useQueryClient();
  const boundSessions = useMemo(() => {
    const selected = new Map<string, ReturnType<typeof currentExecution>>();
    for (const task of tasks) {
      const id = task.sessionId;
      if (!id) continue;
      selected.set(id, currentExecution(sessionsById, id));
    }
    return selected;
  }, [tasks, sessionsById]);
  const lastSessions = useRef<
    { projectSlug: string; sessions: typeof boundSessions } | undefined
  >(undefined);
  useEffect(() => {
    if (!live || !sessionsKnown) return;
    const previous = lastSessions.current;
    lastSessions.current = { projectSlug, sessions: boundSessions };
    if (
      previous?.projectSlug === projectSlug &&
      [...boundSessions].some(
        ([id, session]) =>
          previous.sessions.has(id) && previous.sessions.get(id) !== session,
      )
    ) {
      void queryClient.invalidateQueries({
        queryKey: taskQueries.list(projectSlug).queryKey,
      });
    }
  }, [boundSessions, live, projectSlug, queryClient, sessionsKnown]);

  const chats = useOpenChatStatus();
  const delivery = useMemo(() => {
    const bySession = new Map<
      string,
      NonNullable<WorkFacts['unconfirmedDelivery']>
    >();
    if (!live) return bySession;
    const executionIds = new Set(
      [...boundSessions.values()].flatMap((session) =>
        session === 'unreadable' ? [] : [session.threadId],
      ),
    );
    for (const [chatId, chat] of Object.entries(chats)) {
      if (!chatBelongsToStation(chat)) continue;
      const id = chat.currentSessionId ?? chat.conversationId ?? chatId;
      if (!executionIds.has(id)) continue;
      const turns = taskSessionDeliveryTurns(chatId, chat);
      if (turns.length)
        bySession.set(id, [...(bySession.get(id) ?? []), ...turns]);
    }
    return bySession;
  }, [chats, live, boundSessions]);

  const all = useMemo(() => [...derivations.values()], [derivations]);
  const waiting = useMemo(() => all.filter((item) => item.waitingOnYou), [all]);
  const previousOrder = useRef<ReadonlyMap<TaskBoardLane, readonly string[]>>(
    new Map(),
  );
  const allGroups = useMemo(
    () => partitionTaskLanes(all, previousOrder.current),
    [all],
  );
  useEffect(() => {
    previousOrder.current = new Map(
      allGroups.lanes.map((lane) => [lane.id, lane.taskIds]),
    );
  }, [allGroups]);
  const partition = useMemo(
    () =>
      needsYou ? partitionTaskLanes(waiting, previousOrder.current) : allGroups,
    [allGroups, needsYou, waiting],
  );

  const now = Date.now();
  // `now` only feeds a duration the presentation does not print.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above.
  const presentations = useMemo(() => {
    const byId = new Map<string, TaskStatusPresentation>();
    for (const [taskId, derivation] of derivations) {
      const runId = derivation.evidence.sessionId;
      byId.set(
        taskId,
        taskStatusPresentation(
          derivation,
          runId ? sessionsById.get(runId) : undefined,
          agents,
          now,
        ),
      );
    }
    return byId;
  }, [derivations, sessionsById, agents]);

  const ready =
    tasksSettled &&
    (sessionsKnown || sessionsQuery.isError) &&
    (factsSettled || waitedForFacts);
  return {
    status: ready ? 'ready' : 'loading',
    derivations,
    presentations,
    partition,
    waitingCount: waiting.length,
    delivery,
    sessionsById,
    sessions: {
      failed: sessionsQuery.isError,
      fetching: sessionsQuery.isFetching,
      refetch: sessionsQuery.refetch,
    },
    pullRequests: {
      checking: !factsSettled,
      entries: facts?.tasks,
      settled: factsSettled,
      failed: factsFailed,
      ...(facts?.observedAt ? { asOf: facts.observedAt } : {}),
      refetch: () => void factsQuery.refetch(),
    },
  };
}

/**
 * The run a Task's session stands for now. `TaskRecord.sessionId` names the
 * first execution of the Task's conversation; a continued conversation
 * (after a failure, a restart, a follow-up) runs in a later execution child,
 * which every summary of that conversation names as `currentSessionId`. The
 * Task's state is that child's, never the first one's stale outcome. A named
 * current child the list does not hold is unread. Without `currentSessionId`
 * (an older host), the named session is the run.
 */
export function currentExecution(
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
  sessionId: string,
): OrchestrationSessionSummary | 'unreadable' {
  const named = sessionsById.get(sessionId);
  if (!named) return 'unreadable';
  const current = named.currentSessionId?.trim();
  if (!current || current === sessionId) return named;
  return sessionsById.get(current) ?? 'unreadable';
}
