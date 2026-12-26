import type {
  TaskGraph,
  TaskKeptDeclaredPullRequest,
} from '@kontourai/station-contracts/task-graph';
import {
  getJson,
  type OrchestrationSessionSummary,
  readEnvelopeOrThrow,
  useTaskTurnReferencesQuery,
} from '@kontourai/station-sdk';
import { useTaskOutputsQuery } from '@kontourai/station-sdk/task-outputs';
import { useTaskWorkChatsQuery } from '@kontourai/station-sdk/task-relationships';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import {
  CheckGlyph,
  CloseGlyph,
  DocumentGlyph,
  MessageGlyph,
  PlayGlyph,
  PullRequestGlyph,
} from '../../components/icons/Glyph';
import { PageSection } from '../../components/PageSection';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { AgentSummary } from '../../types';
import { relativeTime } from '../../utils/relativeTime';
import { chatOutcome, runAgentName } from '../project-page/task-run-session';

const icons = {
  answer: MessageGlyph,
  file: DocumentGlyph,
  pr: PullRequestGlyph,
  start: PlayGlyph,
  finish: CheckGlyph,
  stop: CloseGlyph,
};

const OUTCOME_WORDS = {
  finished: 'finished',
  stopped: 'was stopped in',
  failed: 'could not finish',
} as const;

type Activity = {
  id: string;
  kind: keyof typeof icons;
  label: string;
  at?: string;
};

interface ActivityProps {
  graph: TaskGraph;
  sessions: ReadonlyMap<string, OrchestrationSessionSummary>;
  agents: readonly AgentSummary[];
  /** The chats of agents asked in the Task, of those this reader may see. */
  askedChats?: readonly string[];
}

export function TaskActivityList(props: ActivityProps) {
  const scope = useHostRequestAuthorityScope();
  if (!scope) return null;
  return <ActivityWithAuthority {...props} scope={scope} />;
}

function ActivityWithAuthority({
  graph,
  sessions,
  agents,
  askedChats = [],
  scope,
}: ActivityProps & {
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const { task } = graph;
  const answers = useTaskTurnReferencesQuery(task.id);
  const outputs = useTaskOutputsQuery(task.id, {
    requestScope: scope,
    taskCreatedAt: task.createdAt,
  });
  const prs = useQuery({
    queryKey: [
      'task-kept-pull-requests',
      task.id,
      task.createdAt,
      scope.apiBase,
      scope.authorityKey,
    ],
    retry: false,
    queryFn: async ({ signal }) => {
      if (!scope.isCurrent())
        throw new Error('The Station connection changed.');
      const result = await readEnvelopeOrThrow<TaskKeptDeclaredPullRequest[]>(
        await getJson(
          `${scope.apiBase}/api/tasks/${encodeURIComponent(task.id)}/kept-pull-requests`,
          { requestScope: scope, signal },
        ),
      );
      if (!scope.isCurrent())
        throw new Error('The Station connection changed.');
      return result ?? [];
    },
  });
  const chats = useTaskWorkChatsQuery(
    { taskId: task.id, taskCreatedAt: task.createdAt },
    scope,
  );
  const [showAll, setShowAll] = useState(false);
  const taskChats = new Set([
    ...askedChats,
    ...(chats.data?.chats.map((chat) => chat.conversationId) ?? []),
  ]);
  const taskSessions = new Set(
    graph.links
      .filter(
        (link) =>
          link.source === 'dispatch' &&
          link.relationType === 'spawned_session' &&
          link.sourceType === 'task' &&
          link.sourceId === task.id &&
          link.targetType === 'session',
      )
      .map((link) => link.targetId),
  );
  if (task.sessionId) taskSessions.add(task.sessionId);
  const activity: Activity[] = [];
  const chatName = (id: string) => sessions.get(id)?.displayTitle || 'chat';
  for (const answer of answers.data ?? []) {
    if (answer.state !== 'available') continue;
    activity.push({
      id: answer.id,
      kind: 'answer',
      label: `Kept an answer from ${chatName(answer.sessionId)}`,
      at:
        graph.links.find((link) => link.id === answer.id)?.createdAt ??
        answer.answer.timestamp,
    });
  }
  for (const output of outputs.data ?? []) {
    activity.push({
      id: output.id,
      kind: 'file',
      label: `Kept ${output.materialization.fileName}`,
      at: output.createdAt,
    });
  }
  for (const pr of prs.data ?? []) {
    activity.push({
      id: `${pr.provider}:${pr.host}:${pr.nativeId}`,
      kind: 'pr',
      label: `Kept PR #${pr.ref}`,
      at: pr.keptAt,
    });
  }
  for (const session of sessions.values()) {
    if (
      !taskSessions.has(session.threadId) &&
      !taskChats.has(session.conversationId ?? session.threadId)
    )
      continue;
    const who = runAgentName(session, agents) ?? 'An agent';
    const title = session.displayTitle ? ` “${session.displayTitle}”` : '';
    activity.push({
      id: session.threadId,
      kind: 'start',
      label: `${who} began${title || ' working'}`,
      at: session.createdAt,
    });
    const outcome = chatOutcome(session);
    if (outcome) {
      activity.push({
        id: session.threadId,
        kind: outcome === 'finished' ? 'finish' : 'stop',
        label: `${who} ${OUTCOME_WORDS[outcome]}${title}`,
        at: session.lifecycleChangedAt ?? session.updatedAt,
      });
    }
  }
  activity.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const reads = [answers, outputs, prs, chats];
  const pending = reads.some((read) => read.isLoading);
  const failed = reads.filter((read) => read.isError);
  const shown = showAll ? activity : activity.slice(0, 8);
  return (
    <PageSection title="Activity">
      {failed.length > 0 && (
        <ErrorState
          variant="compact"
          title="Couldn't load some activity"
          onRetry={() => {
            for (const read of failed) void read.refetch();
          }}
        />
      )}
      {pending && activity.length === 0 ? (
        <SkeletonList count={2} label="Loading activity" />
      ) : shown.length > 0 ? (
        <ul className="task-activity-list">
          {shown.map(({ id, kind, label, at }) => {
            const Icon = icons[kind];
            const time = at ? Date.parse(at) : Number.NaN;
            return (
              <li key={`${kind}:${id}`}>
                <Icon aria-hidden="true" />
                <span>{label}</span>
                {at && Number.isFinite(time) && (
                  <time dateTime={at}>{relativeTime(time, Date.now())}</time>
                )}
              </li>
            );
          })}
        </ul>
      ) : failed.length === 0 ? (
        <Empty label="Activity will appear here." />
      ) : null}
      {activity.length > 8 && (
        <Button size="sm" onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Show fewer' : 'Show all'}
        </Button>
      )}
    </PageSection>
  );
}
