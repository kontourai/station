import { sessionAttentionKind } from '@kontourai/station-contracts/session-attention';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  shownTaskWorkNow,
  type TaskBoardDerivation,
  taskWorkNowWords,
} from '@kontourai/station-contracts/task-lane';
import type {
  ApiRequestScope,
  OrchestrationSessionSummary,
} from '@kontourai/station-sdk';
import { useOrchestrationSessionActivityQuery } from '@kontourai/station-sdk';
import { type ReactNode, useState } from 'react';
import { Button } from '../../components/Button';
import { ConversationStopControl } from '../../components/conversation/ConversationStopControl';
import { createRecordConversationTransport } from '../../components/conversation/conversation-transport';
import { roomShortTime } from '../../components/room/groupRows';
import { RoomAvatar } from '../../components/room/RoomAvatar';
import { AttachedNotice, SkeletonBlock } from '../../components/state';
import {
  TaskPlanProgressLine,
  useTaskPlanProgress,
} from '../../components/TaskPlanProgress';
import { openChatsStore } from '../../contexts/open-chats-store';
import type { AgentSummary } from '../../types';
import { taskWorkNowAgent } from '../project-page/task-run-session';
import { TaskPendingApproval } from './TaskPendingApproval';
import './TaskNext.css';

type Scope = ApiRequestScope & { isCurrent(): boolean };

const RESTING: ReadonlySet<TaskRecord['status']> = new Set([
  'todo',
  'ready',
  'triage',
  'canceled',
]);

/**
 * It is under way, waits for somebody, or is done and has a result: on a phone,
 * that comes first. The state is known at once and the runs are read later, so
 * the state decides and nothing moves when they arrive. An agent on a resting
 * Task is the exception.
 */
export function taskNextIsActive(
  task: Pick<TaskRecord, 'status'>,
  derivation: TaskBoardDerivation | undefined,
): boolean {
  const now = derivation && shownTaskWorkNow(derivation);
  return !RESTING.has(task.status) || (!!now && now.kind !== 'nobody');
}

/**
 * The one thing that is next on a Task, always in the same place: ask an agent,
 * see it work, answer it, look at what came of it.
 */
export function TaskNext({
  task,
  derivation,
  detail,
  sessions,
  agents,
  scope,
  results,
  everyChatRead,
  settled,
  onAsk,
}: {
  task: TaskRecord;
  derivation: TaskBoardDerivation | undefined;
  /** What the run is doing, as the status ladder says it. */
  detail?: string;
  sessions: ReadonlyMap<string, OrchestrationSessionSummary>;
  agents: readonly AgentSummary[];
  scope?: Scope;
  /** What was kept; `null` when nothing was, `undefined` until it is read. */
  results: ReactNode;
  /** Only then can it be said that nobody is on it. */
  everyChatRead: boolean;
  /** The runs were read, so `derivation` says who is on it. */
  settled: boolean;
  onAsk(): void;
}) {
  const now = derivation && shownTaskWorkNow(derivation);
  const agent = taskWorkNowAgent(now, agents) ?? 'An agent';
  const kept = results && (
    <NextBox
      title={
        task.status === 'review'
          ? 'Waiting for review'
          : task.status === 'done'
            ? 'What came of it'
            : 'What came of it so far'
      }
      look={task.status === 'review' ? 'attention' : undefined}
    >
      {results}
    </NextBox>
  );
  if (now?.kind === 'answer' || now?.kind === 'working') {
    const run = sessions.get(now.run.threadId);
    const mine =
      !!run?.answerability.answerable &&
      run.controlMode !== 'read-only-attached';
    // One box, for the one that matters most. The others are one line in it.
    const others =
      now.kind === 'working' ? now.count - 1 : (now.alsoWorking ?? 0);
    const one = now.kind === 'working' ? { ...now, count: 1 } : now;
    return (
      <>
        <NextBox
          title={taskWorkNowWords(one, agent).text}
          look={now.kind === 'answer' ? 'attention' : 'active'}
        >
          {run && (
            <AgentRun
              key={run.threadId}
              run={run}
              agent={agent}
              working={now.kind === 'working'}
              mine={mine}
              detail={detail}
              scope={scope}
            />
          )}
          {others > 0 && (
            <p className="task-next__others">
              {others === 1
                ? 'One more is working.'
                : `${others} more are working.`}
            </p>
          )}
        </NextBox>
        {kept}
      </>
    );
  }
  if (now?.kind === 'waiting')
    return (
      <>
        <NextBox title={taskWorkNowWords(now, agent).text} look="active" />
        {kept}
      </>
    );
  if (kept || task.status === 'canceled') return kept;
  if (task.status === 'done' && results === null)
    return (
      <p className="task-next" data-line>
        Nothing was kept from this Task.
      </p>
    );
  // It keeps the place of the box that comes, so nothing below it moves far.
  if (results === undefined || (!settled && task.status !== 'done'))
    return (
      <section
        className="task-next"
        aria-busy="true"
        data-line={task.status === 'done' || undefined}
        data-coming={
          task.status === 'in_progress' && task.sessionId ? 'agent' : undefined
        }
      >
        <SkeletonBlock
          count={task.status === 'done' ? 1 : 2}
          label="Loading what is next"
        />
      </section>
    );
  return (
    <NextBox
      title={
        everyChatRead ? 'Nobody is working on it yet' : 'Who should work on it?'
      }
      bare
    >
      <Button variant="primary" onClick={onAsk}>
        Ask an agent
      </Button>
    </NextBox>
  );
}

function NextBox({
  title,
  look,
  bare,
  children,
}: {
  title: string;
  /** Nothing is there yet: a sentence and a button need no box. */
  bare?: boolean;
  look?: 'active' | 'attention';
  children?: ReactNode;
}) {
  return (
    <section
      className="task-next"
      data-look={look}
      data-bare={bare || undefined}
      aria-label={title}
    >
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function AgentRun({
  run,
  agent,
  working,
  mine,
  detail,
  scope,
}: {
  run: OrchestrationSessionSummary;
  agent: string;
  working: boolean;
  /** Whether it can be answered and stopped from here. */
  mine: boolean;
  detail?: string;
  scope?: Scope;
}) {
  const [closed, setClosed] = useState(false);
  const [opened, setOpened] = useState(false);
  const progress = useTaskPlanProgress(run.threadId, { running: working });
  // The same read as the plan's; it knows when this turn began.
  const activity = useOrchestrationSessionActivityQuery(
    run.threadId,
    undefined,
    { enabled: working, retry: false, cancelWhenInactive: true },
  );
  const began = activity.data?.events
    .filter(
      ({ event }) =>
        event.method === 'turn.started' && event.turnId === run.activeTurnId,
    )
    .at(-1)?.event.createdAt;
  const approval = !working && sessionAttentionKind(run) === 'approval';
  return (
    <>
      <div className="task-next__agent">
        <RoomAvatar name={agent} agent />
        <p>
          <strong>{detail || run.displayTitle || agent}</strong>
          {began && <span>since {roomShortTime(began)}</span>}
        </p>
      </div>
      {working && progress && <TaskPlanProgressLine progress={progress} />}
      {/* A question is answered here. An approval is opened first, whole. */}
      {!working && mine && (!approval || opened) && (
        <TaskPendingApproval session={run} scope={scope} />
      )}
      <div className="task-next__actions">
        {approval && mine && !opened && (
          <Button size="sm" variant="primary" onClick={() => setOpened(true)}>
            See the request
          </Button>
        )}
        <Button
          size="sm"
          onClick={async () => {
            setClosed(
              !(await openChatsStore.openConversation(
                run.conversationId ?? run.threadId,
                undefined,
                { revealDock: true },
              )),
            );
          }}
        >
          Open chat
        </Button>
        {working && mine && scope && (
          <ConversationStopControl
            variant="secondary"
            onCancel={() =>
              createRecordConversationTransport({
                apiBase: scope.apiBase,
                requestScope: scope,
                record: { readOnly: false },
              }).stop({ threadId: run.threadId, turnId: run.activeTurnId })
            }
          >
            Stop
          </ConversationStopControl>
        )}
        <AttachedNotice
          place="over"
          notice={
            closed
              ? {
                  tone: 'warning',
                  text: 'The chat could not be opened.',
                  onDismiss: () => setClosed(false),
                }
              : null
          }
        />
      </div>
    </>
  );
}
