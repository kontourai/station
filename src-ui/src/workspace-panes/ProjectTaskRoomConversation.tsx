import type { ProjectTaskRoomBrowserRecord } from '@kontourai/station-contracts/project-task-room-browser';
import {
  useCreateTaskReferenceMutation,
  useTaskTurnReferencesQuery,
} from '@kontourai/station-sdk';
import { continueDelegatedTask } from '@kontourai/station-sdk/client';
import {
  useProjectTaskRoomDiscoveryQuery,
  useProjectTaskRoomHistoryQuery,
  useTaskRoomAgentRequestsQuery,
} from '@kontourai/station-sdk/project-task-rooms';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useMutation } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

/** Rows revealed per step when reading back through loaded history. */
const HISTORY_WINDOW = 50;

import { ActionRow } from '../components/ActionRow';
import { Button } from '../components/Button';
import { LazyMarkdown } from '../components/chat/LazyMarkdown';
import { ConversationStopControl } from '../components/conversation/ConversationStopControl';
import {
  projectTaskHistory,
  SharedTaskHistoryList,
} from '../components/conversation/SharedTaskHistoryList';
import { createTaskConversationActions } from '../components/conversation/task-conversation-actions';
import { taskHistoryReadDenied } from '../components/conversation/task-history-policy';
import { ElapsedDuration } from '../components/ElapsedDuration';
import { IconButton } from '../components/IconButton';
import { CloseGlyph, MessageGlyph } from '../components/icons/Glyph';
import { RoomAgentProfile } from '../components/room/RoomAgentProfile';
import { RoomAvatar } from '../components/room/RoomAvatar';
import { RoomComposer } from '../components/room/RoomComposer';
import {
  RoomConversation,
  type RoomConversationRow,
} from '../components/room/RoomConversation';
import { RoomThreadSummary } from '../components/room/RoomThreadSummary';
import { sendDoubt } from '../components/room/sendDoubt';
import { useMarkRoomRead } from '../components/room/useMarkRoomRead';
import { useNoAnswerYet } from '../components/room/useNoAnswerYet';
import { useRoomDraft } from '../components/room/useRoomDraft';
import { useWritingOn } from '../components/room/useWritingOn';
import { SplitPaneCompanion } from '../components/SplitPaneCompanion';
import { Empty, ErrorState, SkeletonBlock } from '../components/state';
import { LiveStatusGlyph } from '../components/status/LiveStatusGlyph';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { openChatsStore } from '../contexts/open-chats-store';
import { useOnline } from '../hooks/useOnline';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import { useTaskRoomAttachments } from '../hooks/useTaskRoomAttachments';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { whenSendingAllowed } from '../lib/accessDoubt';
import { messageProjectAgent } from '../lib/messageProjectAgent';
import { usePersonalDraftKey } from '../lib/personalDraft';
import { describeStationFailure } from '../utils/stationFailure';
import { useProjectTaskRoomContext } from './ProjectTaskRoomContext';
import { TaskRoomAttachmentImages } from './TaskRoomAttachmentImages';
import { type TaskAgentIntent, TaskRoomComposer } from './TaskRoomComposer';
import { untilAnswered } from './until-answered';
import { useAgentNeeds } from './useAgentNeeds';

function RoomAnswer({
  text,
  expanded: choice,
  onToggle,
}: {
  text: string;
  expanded: boolean | undefined;
  onToggle(expanded: boolean): void;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(choice === true);
  // Punctuation only affects the fold. It never creates a request for input.
  const expanded =
    choice ??
    (overflowing && /[?\uFF1F\u061F][*_~"’”')\]]*$/.test(text.trimEnd()));
  useLayoutEffect(() => {
    void text;
    const element = body.current;
    if (!element) return;
    const measure = () => {
      if (!expanded)
        setOverflowing(element.scrollHeight > element.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, expanded]);
  const clamped = overflowing && !expanded;
  return (
    <div className={clamped ? 'task-room-message-content--clamped' : undefined}>
      <div
        ref={body}
        className={`task-room-answer${expanded ? '' : ' task-room-answer--preview'}${clamped ? ' task-room-answer--clamped' : ''}`}
        onFocusCapture={() => {
          if (clamped) onToggle(true);
        }}
      >
        <LazyMarkdown
          loadingProjection={<SkeletonBlock label="Loading answer" />}
        >
          {text}
        </LazyMarkdown>
      </div>
      {overflowing && (
        <Button
          variant="ghost"
          className="task-room-expand"
          size="sm"
          aria-expanded={expanded}
          onClick={() => onToggle(!expanded)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </Button>
      )}
    </div>
  );
}

/**
 * A running Agent's work name and elapsed time. The time ticks here, in a
 * leaf, so a running Agent does not re-render the whole room every second.
 */
function TaskRoomRunningMeta({
  work,
}: {
  work: { workName?: string; startedAt?: number };
}) {
  const workName =
    work.workName && work.workName !== 'Project task work' ? work.workName : '';
  return (
    <span className="task-room-running__meta">
      {workName}
      {workName && work.startedAt ? ' · ' : null}
      {work.startedAt ? <ElapsedDuration since={work.startedAt} /> : null}
    </span>
  );
}

function systemText(record: ProjectTaskRoomBrowserRecord) {
  const body = record.body;
  if (body.kind === 'human-message') return body.text;
  if (body.kind === 'output-feedback')
    return `${record.actor.label} ${body.review === 'accepted' ? 'accepted' : body.review === 'changes-requested' ? 'requested changes on' : 'reviewed'} an output: ${body.text}`;
  if (body.kind === 'live-work-started')
    return `${record.actor.label} ${record.actor.kind === 'agent' ? 'started work' : 'joined'}`;
  if (body.kind === 'live-work-presence-ended')
    return `${record.actor.label} left`;
  if (body.kind === 'live-work-finished')
    return `${record.actor.label} · ${body.outcome}`;
  return `${record.actor.label} shared ${body.link.kind}`;
}

/** Discovery opens the room; no history read goes out before it grants one. */
function useTaskRoomHistory(
  taskId: string,
  scope: ReturnType<typeof useHostRequestAuthorityScope>,
) {
  const discover = useProjectTaskRoomDiscoveryQuery(taskId);
  const room = useProjectTaskRoomContext(taskId)?.discovery ?? discover;
  const capabilities =
    room.data?.kind === 'opened' || room.data?.kind === 'existing'
      ? room.data.capabilities
      : undefined;
  const current = scope?.isCurrent() === true;
  const granted = current && capabilities?.historyRead === true;
  const history = useProjectTaskRoomHistoryQuery(taskId, { enabled: granted });
  const readable = granted && !taskHistoryReadDenied(history.error);
  // Discovery failed without an answer about access.
  const unavailable =
    current &&
    !capabilities &&
    room.isError &&
    !taskHistoryReadDenied(room.error);
  return {
    capabilities,
    history,
    readable,
    connecting: current && room.isPending,
    unavailable,
    // A manual refetch ignores `enabled`.
    refresh() {
      if (!scope?.isCurrent()) return;
      if (unavailable) void room.refetch();
      else if (readable) void history.refetch();
    },
  };
}

const codeOf = (error: unknown) =>
  (error as { code?: unknown } | null | undefined)?.code as string | undefined;
/** Station said that this reply went nowhere. */
const REPLY_NOT_SENT: ReadonlySet<string> = new Set([
  'task_room_context_unavailable',
  'task_room_reply_refused',
  'receiver_execution_authority_changed',
]);
/** An earlier try, or the agent's start, has not finished: it will. */
const REPLY_BUSY: ReadonlySet<string> = new Set([
  'client_turn_in_flight',
  'provider_session_starting',
  'turn_start_busy',
]);
/** The agent has the reply; asked again, Station posts it in the room. */
class ReplyUnpublishedError extends Error {}

/** Whether the same reply, sent again, can still find its answer. */
function comesRightByItself(error: unknown) {
  if (error instanceof ReplyUnpublishedError) return true;
  if (REPLY_BUSY.has(codeOf(error) ?? '')) return true;
  const status = (error as { status?: unknown } | null | undefined)?.status;
  const code = codeOf(error);
  if (code && REPLY_NOT_SENT.has(code)) return false;
  return (
    typeof status !== 'number' ||
    status < 400 ||
    status >= 500 ||
    status === 408
  );
}

export function ProjectTaskRoomConversation({
  taskId,
  projectSlug,
  taskCreatedAt,
  threadAddress,
  active = true,
  done = false,
}: {
  taskId: string;
  projectSlug?: string;
  taskCreatedAt?: string;
  active?: boolean;
  /** A done Task still takes notes, and says so where one is written. */
  done?: boolean;
  threadAddress?: {
    id: string | undefined;
    open(id: string | undefined): void;
  };
}) {
  const scope = useHostRequestAuthorityScope();
  const collaborationEnabled =
    useSurfaceVisibilityFlags().has('task-collaboration');
  const shared = useProjectTaskRoomContext(taskId);
  const { capabilities, history, readable, connecting, unavailable, refresh } =
    useTaskRoomHistory(taskId, scope);
  const pages = (readable && history.data?.pages) || [];
  const historyProjection = projectTaskHistory(pages);
  const { records } = historyProjection;
  const writable =
    capabilities?.messageWrite === true && shared?.stream !== 'terminal';
  const requests = useTaskRoomAgentRequestsQuery(
    taskId,
    taskCreatedAt ?? '',
    scope,
    active && capabilities?.historyRead === true,
  );
  const [localThread, setLocalThread] = useState<string>();
  const addressedThread = threadAddress?.id;
  const thread = threadAddress
    ? addressedThread &&
      records.some((record) => record.execution?.sessionId === addressedThread)
      ? addressedThread
      : undefined
    : localThread;
  // A thread's unsent reply survives leaving the Task and a reload; keyed by
  // its writer, the reload partition (not the per-reload authority epoch), Task
  // and Session so it never reaches another person or agent (#4810 review 1).
  const replyKey = usePersonalDraftKey(
    scope?.draftRecoveryKey ?? scope?.authorityKey,
    scope?.apiBase,
    taskId,
    thread,
    'task-thread',
  );
  const [reply, setReply] = useRoomDraft(replyKey);

  const replyAttachments = useTaskRoomAttachments(
    taskId,
    taskCreatedAt ?? '',
    scope,
    () => {
      replyOperation.current = undefined;
    },
  );
  const [attachBrief, setAttachBrief] = useState(true);
  const [notice, setNotice] = useState('');
  const [agentIntent, setAgentIntent] = useState<TaskAgentIntent>();
  const clearAgentIntent = useCallback(() => setAgentIntent(undefined), []);
  useEffect(() => {
    if (!notice || notice.startsWith('Not delivered')) return;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const openRun = async (sessionId: string) => {
    if (!scope?.isCurrent()) return;
    setNotice('');
    if (
      !(await openChatsStore.openConversation(sessionId, scope.isCurrent)) &&
      scope.isCurrent()
    )
      setNotice(
        'This run could not be opened. Try again when the chat dock is ready.',
      );
  };
  const replyOperation = useRef<string | undefined>(undefined);
  const stopReplying = useRef<AbortController>(undefined);
  /** What was sent, to send exactly that again while its fate is unknown. */
  const sentReply = useRef<
    Parameters<typeof continueDelegatedTask>[2] | undefined
  >(undefined);
  useEffect(() => () => stopReplying.current?.abort(), []);
  const [expanded, setExpanded] = useState<Map<number, boolean>>(new Map());
  const [kept, setKept] = useState<Set<string>>(new Set());
  const references = useTaskTurnReferencesQuery(taskId);
  // The reply in the box: nobody knows whether the agent has it, or the agent
  // has it and only the room does not.
  const [doubt, setDoubt] = useState<'unconfirmed' | 'unpublished'>();
  const keep = useCreateTaskReferenceMutation();
  const running =
    shared?.live?.participants.filter(
      (participant) =>
        participant.publication === 'published' &&
        participant.actor.kind === 'agent',
    ) ?? [];
  const agentNeeds = useAgentNeeds();
  // The Agent whose live work continues this execution's thread (#4800):
  // the room's own live participant record, never a guess.
  const workingOn = (sessionId: string) =>
    running.find(
      (participant) =>
        participant.work.sessionId === sessionId &&
        participant.work.workState !== 'blocked',
    )?.actor.label;
  const [historyWindow, setHistoryWindow] = useState(HISTORY_WINDOW);
  // The history contract pages forward through a fixed checkpoint. Read to that
  // checkpoint before presenting its newest messages; reveal older rows locally.
  useEffect(() => {
    if (
      readable &&
      history.hasNextPage &&
      !history.isFetching &&
      !history.isError
    )
      void history.fetchNextPage({ cancelRefetch: false });
  }, [
    history.hasNextPage,
    history.isFetching,
    history.isError,
    history.fetchNextPage,
    readable,
  ]);
  // Read through the checkpoint once every page up to it is shown (#3075,
  // #4794): the Task's row in the sidebar loses its unread state.
  const shownThrough =
    readable && history.data && !history.hasNextPage
      ? Math.max(
          0,
          ...history.data.pages.map((page) =>
            'checkpoint' in page && page.checkpoint
              ? page.checkpoint.throughSeq
              : 0,
          ),
        )
      : undefined;
  useMarkRoomRead(
    readable ? { kind: 'task-room', taskId } : undefined,
    shownThrough,
  );
  const mounted = useRef(true);
  // Before `AccessDoubtGate` lifts the hold as it leaves.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const followup = useMutation({
    mutationFn: async () => {
      if (!scope?.isCurrent() || !thread || !taskCreatedAt)
        throw new Error('Task connection changed.');
      let input = doubt ? sentReply.current : undefined;
      if (!input) {
        let attachments: Awaited<ReturnType<typeof replyAttachments.prepare>>;
        try {
          attachments = await replyAttachments.prepare();
        } catch (error) {
          throw Object.assign(new Error(describeStationFailure(error).body), {
            code: 'task_room_reply_refused',
          });
        }
        replyOperation.current ??= randomCorrelationId();
        input = {
          message: reply.trim() || 'See attached files.',
          taskRoomReply: {
            taskId,
            taskCreatedAt,
            operationId: replyOperation.current,
            attachBrief,
            ...(attachments.length ? { attachments } : {}),
          },
        };
      }
      await whenSendingAllowed();
      // Gone with its page: somebody else may be here now.
      if (!mounted.current || !scope.isCurrent())
        throw new Error('Task connection changed.');
      const exactly = input;
      sentReply.current = exactly;
      const stop = new AbortController();
      stopReplying.current = stop;
      // Station recognises the same reply by its operation, so asking again
      // neither starts the agent twice nor posts the reply twice.
      const answer = await untilAnswered({
        send: async () => {
          const result = await continueDelegatedTask(
            scope.apiBase,
            thread,
            exactly,
            { requestScope: scope },
          );
          if (result.taskRoomReplyDelivery === 'unpublished')
            throw new ReplyUnpublishedError();
          return result;
        },
        isRefusal: (error) => !comesRightByItself(error),
        stillMeant: () => mounted.current && scope.isCurrent(),
        stop: stop.signal,
        answerWithinMs: 60_000,
      });
      if (stop.signal.aborted) return 'discarded' as const;
      if (!scope.isCurrent()) throw new Error('Task connection changed.');
      if (answer.kind === 'refused') throw answer.error;
      if (answer.kind === 'unanswered')
        throw answer.lastError ?? new Error('Station did not answer.');
      if (answer.value.sessionId !== thread)
        throw new Error(
          'The agent continued in a different Session. Open full run to inspect it.',
        );
      return 'arrived' as const;
    },
    onSuccess: (outcome) => {
      if (outcome === 'discarded') return;
      writing.ended('sent');
      setReply('');
      replyAttachments.clear();
      replyOperation.current = undefined;
      setDoubt(undefined);
      setNotice('');
      refresh();
      void requests.refetch();
    },
    onError: (error) => {
      writing.ended('not-sent');
      if (error instanceof ReplyUnpublishedError) {
        setDoubt('unpublished');
        setNotice('');
        return;
      }
      if (codeOf(error) === 'client_turn_input_conflict') {
        // The brief that goes with the reply changed since, so sending it
        // again would be a new reply: only the person decides that.
        replyOperation.current = undefined;
        setDoubt(undefined);
        setNotice(
          'The brief changed before Station answered, and the agent may already have this reply. Look at the thread before you send it again.',
        );
        refresh();
        return;
      }
      if (REPLY_NOT_SENT.has(codeOf(error) ?? '')) {
        setDoubt(undefined);
        setNotice(`Not delivered · ${describeStationFailure(error).body}`);
        return;
      }
      setDoubt('unconfirmed');
      setNotice('');
    },
  });
  const followupPending = useRef(followup.isPending);
  followupPending.current = followup.isPending;
  const canReply =
    writable &&
    (!!reply.trim() || replyAttachments.files.length > 0) &&
    !replyAttachments.busy &&
    !followup.isPending;
  const online = useOnline();
  const writing = useWritingOn({
    writer: replyKey,
    sending: followup.isPending,
    // A reply in doubt stays in the box exactly as sent; the rest waits.
    held: !!doubt,
    draft: reply,
    fill: (text) => setReply(text),
    send: () => {
      if (canReply) followup.mutate();
      return canReply;
    },
  });
  const noAnswerYet = useNoAnswerYet(followup.isPending);
  const discardReply = () => {
    stopReplying.current?.abort();
    // What was written after it was not discarded.
    setReply(writing.since);
    writing.clear();
    replyAttachments.clear();
    replyOperation.current = undefined;
    setDoubt(undefined);
    setNotice('');
  };
  const { DiscardModal, guard } = useUnsavedGuard(
    !!reply || !!writing.since || replyAttachments.files.length > 0,
    () => {
      // Leaving for good ends the tries as well.
      stopReplying.current?.abort();
      followupPending.current = false;
      setReply('');
      writing.clear();
      replyAttachments.clear();
      return true;
    },
  );
  const stopCapability =
    writable && scope?.isCurrent()
      ? { state: 'allowed' as const }
      : { state: 'denied' as const, reason: 'permission-required' as const };
  const taskActions = createTaskConversationActions({
    apiBase: scope?.apiBase ?? '',
    requestScope: scope,
    capabilities: {
      stop: stopCapability,
      approvalAnswer: { state: 'denied', reason: 'permission-required' },
    },
  });
  const stop = useMutation({
    mutationFn: async (sessionId: string) => {
      return taskActions.stop(sessionId);
    },
  });
  const retryFailed = useMutation({
    mutationFn: async (sessionId: string) => {
      const request = requests.data?.records.find(
        (item) => item.sessionId === sessionId,
      );
      if (!scope?.isCurrent() || !request || !taskCreatedAt)
        throw new Error(
          'The original request is unavailable. Open the run to continue.',
        );
      return continueDelegatedTask(
        scope.apiBase,
        sessionId,
        {
          message: request.prompt,
          taskRoomReply: {
            taskId,
            taskCreatedAt,
            operationId: randomCorrelationId(),
            attachBrief: !!request.context,
            ...(request.attachments?.length
              ? { attachments: request.attachments }
              : {}),
          },
        },
        { requestScope: scope },
      );
    },
    onSuccess: () => {
      refresh();
      void requests.refetch();
    },
    onError: (error) => setNotice(describeStationFailure(error).body),
  });
  // Task actor IDs identify participants, not catalog entries. The request
  // binds the published session to the chosen profile, even on another engine.
  const profiles = new Map<string, string>();
  if (
    collaborationEnabled &&
    readable &&
    !requests.isError &&
    shared?.stream !== 'terminal'
  )
    for (const request of requests.data?.records ?? [])
      if (request.state === 'dispatched')
        profiles.set(request.sessionId, request.agentId);
  const roots = new Map<string, number>();
  for (const record of records)
    if (record.execution && !roots.has(record.execution.sessionId))
      roots.set(record.execution.sessionId, record.sequence);
  const allVisible = records.filter(
    (record) =>
      ![
        'live-work-started',
        'live-work-presence-ended',
        'outcome-link',
      ].includes(record.body.kind) &&
      (record.body.kind !== 'live-work-finished' ||
        record.body.outcome === 'failed') &&
      !record.threadSessionId &&
      (!record.execution ||
        roots.get(record.execution.sessionId) === record.sequence),
  );
  const visible = allVisible.slice(-historyWindow);
  const threadRecords = thread
    ? records.filter(
        (record) =>
          record.execution?.sessionId === thread ||
          record.threadSessionId === thread,
      )
    : [];
  const viewerId = shared?.live?.viewerActorId;
  const isKept = (execution: { sessionId: string; turnId: string }) =>
    kept.has(`${execution.sessionId}:${execution.turnId}`) ||
    !!references.data?.some(
      (reference) =>
        reference.state === 'available' &&
        reference.sessionId === execution.sessionId &&
        reference.turnId === execution.turnId,
    );
  const toRow = (
    record: ProjectTaskRoomBrowserRecord,
    inThread = false,
  ): RoomConversationRow => {
    const id = String(record.sequence);
    if (
      record.body.kind === 'live-work-finished' &&
      record.body.outcome === 'failed'
    ) {
      const sessionId = record.body.sessionId;
      return {
        id,
        kind: 'system',
        tone: 'failed',
        at: record.occurredAt,
        text: `${record.actor.label} couldn’t finish`,
        actions: (
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={
                !writable ||
                retryFailed.isPending ||
                !requests.data?.records.some(
                  (item) => item.sessionId === sessionId,
                )
              }
              onClick={() => retryFailed.mutate(sessionId)}
            >
              Retry
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void openRun(sessionId)}
            >
              Open run
            </Button>
          </>
        ),
      };
    }
    if (record.system || record.body.kind !== 'human-message')
      return {
        id,
        kind: 'system',
        at: record.occurredAt,
        body: (
          <>
            {record.system && <span>{record.actor.label} · </span>}
            <span>{systemText(record)}</span>
          </>
        ),
      };
    const authorLabel =
      record.actor.standing === 'member' && !collaborationEnabled
        ? 'Teammate'
        : record.actor.label;
    const execution = record.execution;
    const agentId = execution && profiles.get(execution.sessionId);
    const replies = execution
      ? records.filter(
          (item) =>
            item.sequence !== record.sequence &&
            (item.execution?.sessionId === execution.sessionId ||
              item.threadSessionId === execution.sessionId),
        )
      : [];
    const repliers = [
      ...new Map(
        replies.map((item) => [
          item.actor.id ?? `${item.actor.kind}:${item.actor.label}`,
          item.actor,
        ]),
      ).values(),
    ].slice(0, 3);
    const lastReply = replies.at(-1)?.occurredAt;
    return {
      id,
      kind: 'message',
      author: {
        // Records without an actor id fall back to kind and label.
        id: record.actor.id ?? `${record.actor.kind}:${record.actor.label}`,
        label: authorLabel,
        agent: record.actor.kind === 'agent',
        avatar:
          agentId && projectSlug && scope && record.actor.kind === 'agent' ? (
            <RoomAgentProfile
              name={authorLabel}
              scope={scope}
              projectSlug={projectSlug}
              agentId={agentId}
              startedBy={record.startedBy?.label}
              onMessage={() =>
                void messageProjectAgent(projectSlug, agentId, () =>
                  scope.isCurrent(),
                )
              }
              {...(canCompose
                ? {
                    onInvite: () =>
                      setAgentIntent({
                        kind: 'invite',
                        id: agentId,
                        name: authorLabel,
                      }),
                    onAssign: () =>
                      setAgentIntent({
                        kind: 'assign',
                        id: agentId,
                        name: authorLabel,
                      }),
                  }
                : {})}
              onViewWork={
                execution && (() => void openRun(execution.sessionId))
              }
            />
          ) : undefined,
      },
      at: record.occurredAt,
      own: !!viewerId && record.actor.id === viewerId,
      attachments: (
        <TaskRoomAttachmentImages
          attachments={record.body.attachments}
          taskId={taskId}
          taskCreatedAt={taskCreatedAt ?? ''}
        />
      ),
      ...(execution
        ? {
            body: (
              <RoomAnswer
                text={record.body.text}
                expanded={expanded.get(record.sequence)}
                onToggle={(open) =>
                  setExpanded((current) =>
                    new Map(current).set(record.sequence, open),
                  )
                }
              />
            ),
            footer:
              !inThread &&
              (replies.length || workingOn(execution.sessionId)) ? (
                <RoomThreadSummary
                  repliers={repliers.map((actor) => ({
                    key: actor.id ?? `${actor.kind}:${actor.label}`,
                    label: actor.label,
                    agent: actor.kind === 'agent',
                  }))}
                  count={replies.length}
                  lastAt={lastReply}
                  disabled={followup.isPending}
                  onOpen={() => changeThread(execution.sessionId)}
                  working={workingOn(execution.sessionId)}
                  needs={agentNeeds(execution.sessionId)?.words}
                />
              ) : undefined,
            actions: (
              <ActionRow
                className="task-room-message-actions"
                primary={
                  !inThread && !replies.length ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={followup.isPending}
                      onClick={() => changeThread(execution.sessionId)}
                    >
                      Reply in thread
                    </Button>
                  ) : undefined
                }
                secondary={
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={keep.isPending || isKept(execution)}
                    onClick={async () => {
                      try {
                        await keep.mutateAsync({
                          taskId,
                          kind: 'turn',
                          sessionId: execution.sessionId,
                          turnId: execution.turnId,
                          sourceSurface: 'task-room',
                        });
                        setKept((current) =>
                          new Set(current).add(
                            `${execution.sessionId}:${execution.turnId}`,
                          ),
                        );
                        setNotice('Answer kept in Results.');
                      } catch (error) {
                        setNotice(describeStationFailure(error).body);
                      }
                    }}
                  >
                    {isKept(execution) ? 'Kept' : 'Keep'}
                  </Button>
                }
                overflowLabel="More answer actions"
                overflow={[
                  {
                    key: 'open-run',
                    label: 'Open full run',
                    onSelect: () => void openRun(execution.sessionId),
                  },
                ]}
              />
            ),
          }
        : { text: record.body.text }),
    };
  };
  const runningRows = running.length ? (
    <div className="task-room-live">
      {running.map((participant) => {
        const needs = agentNeeds(participant.work.sessionId);
        return (
          <div
            className="task-room-running"
            role="status"
            key={participant.actor.actorId}
          >
            <RoomAvatar name={participant.actor.label} agent />
            <div className="task-room-running__main">
              {participant.work.workState === 'blocked' ? (
                <span className="task-room-running__line">
                  <strong>{participant.actor.label}</strong>
                  <span>Answer couldn't be posted</span>
                </span>
              ) : (
                <span className="task-room-running__text">
                  <span className="task-room-running__line">
                    <strong>{participant.actor.label}</strong>
                    {needs ? (
                      <span className="task-room-running__needs">
                        <LiveStatusGlyph kind="needs-you" />
                        {needs.words}
                      </span>
                    ) : (
                      <>
                        <span>is {participant.work.workState}</span>
                        <span
                          className="task-room-live-dots"
                          aria-hidden="true"
                        >
                          <span />
                          <span />
                          <span />
                        </span>
                      </>
                    )}
                  </span>
                  <TaskRoomRunningMeta work={participant.work} />
                </span>
              )}
              <span className="task-room-running__actions">
                {participant.work.workState === 'blocked' ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void openRun(participant.work.sessionId)}
                  >
                    Open full run
                  </Button>
                ) : (
                  <>
                    <Button
                      variant={needs ? 'secondary' : 'ghost'}
                      size="sm"
                      onClick={() => void openRun(participant.work.sessionId)}
                    >
                      {needs?.action ?? 'Watch'}
                    </Button>
                    <ConversationStopControl
                      intent={{ kind: 'task', name: participant.actor.label }}
                      capability={stopCapability}
                      stopPending={stop.isPending}
                      onCancel={() =>
                        stop.mutateAsync(participant.work.sessionId)
                      }
                    />
                  </>
                )}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  ) : undefined;
  const previousThread = useRef(thread);
  useLayoutEffect(() => {
    if (previousThread.current === thread) return;
    previousThread.current = thread;
    replyAttachments.clear();
    replyOperation.current = undefined;
    setAttachBrief(true);
    setDoubt(undefined);
    setNotice('');
  }, [replyAttachments, thread]);

  const changeThread = (next?: string) => {
    if (next === thread || (followupPending.current && !noAnswerYet)) return;
    guard(() => {
      if (followupPending.current) return;
      if (threadAddress) threadAddress.open(next);
      else setLocalThread(next);
    });
  };
  const canCompose = writable && !!projectSlug && !!taskCreatedAt;
  return (
    <section
      className={`project-task-room-conversation${thread ? ' task-room-conversation--thread-open' : ''}`}
      aria-label="Task room conversation"
    >
      <SplitPaneCompanion
        sheet={{
          label: `${threadRecords[0]?.actor.label ?? 'Agent'} · Thread`,
          onDismiss: () => changeThread(),
          page: true,
          historyMode: threadAddress ? 'route' : 'entry',
        }}
        companion={
          thread ? (
            <section className="task-room-thread" aria-label="Agent thread">
              <header className="split-pane-companion__detail-header">
                <h3>{threadRecords[0]?.actor.label ?? 'Agent'} · Thread</h3>
                <IconButton
                  aria-label="Close thread"
                  disabled={followup.isPending && !noAnswerYet}
                  onClick={() => changeThread()}
                >
                  <CloseGlyph />
                </IconButton>
              </header>
              <RoomConversation
                label="Thread messages"
                regionLabel="Messages in this thread"
                className="task-room-thread-messages"
                rows={threadRecords.map((record) => toRow(record, true))}
              />
              <RoomComposer
                id="task-thread-reply"
                notice={
                  notice
                    ? { tone: 'warning', text: notice }
                    : noAnswerYet || doubt
                      ? sendDoubt({
                          sent: doubt === 'unpublished' ? 'unposted' : 'reply',
                          trying: followup.isPending,
                          waiting: writing.waiting > 0,
                          online,
                          onDiscard: discardReply,
                        })
                      : null
                }
                className="task-room-thread-composer"
                label="Reply to this agent"
                placeholder="Reply in thread…"
                value={followup.isPending ? writing.next : reply}
                onValueChange={(value) => {
                  if (followup.isPending) {
                    writing.setNext(value);
                    return;
                  }
                  setReply(value);
                  setNotice('');
                  replyOperation.current = undefined;
                }}
                onSend={() =>
                  followup.isPending
                    ? writing.putInLine(undefined)
                    : followup.mutate()
                }
                canSend={followup.isPending ? !!writing.next.trim() : canReply}
                queuesWhilePending={!!writing.next.trim()}
                pending={followup.isPending}
                sendLabel="Send reply"
                readOnly={!writable || (!!doubt && !followup.isPending)}
                attachments={{
                  port: replyAttachments,
                  locked: !writable || followup.isPending || !!doubt,
                  owner: `${thread}|${scope?.authorityKey}`,
                }}
                edge={
                  <label className="task-room-brief-choice">
                    <input
                      type="checkbox"
                      checked={attachBrief}
                      disabled={followup.isPending || !!doubt}
                      onChange={(event) => setAttachBrief(event.target.checked)}
                    />
                    Include brief
                  </label>
                }
                below={
                  attachBrief &&
                  requests.data?.context?.text.includes(
                    'Brief shortened to fit',
                  ) && (
                    <p className="room-composer__status" role="status">
                      The brief exceeds 16,000 characters. A shortened version
                      with a notice will be attached.
                    </p>
                  )
                }
              />
            </section>
          ) : null
        }
      >
        <SharedTaskHistoryList
          records={visible}
          readable={readable || connecting || unavailable}
          pending={connecting || history.isLoading}
          failed={unavailable || (readable && history.isError)}
          outcome={historyProjection.outcome}
          hasEarlier={
            allVisible.length > historyWindow ||
            (readable && history.hasNextPage)
          }
          loadingEarlier={history.isFetchingNextPage}
          onLoadEarlier={() =>
            allVisible.length > historyWindow
              ? setHistoryWindow((count) => count + HISTORY_WINDOW)
              : void history.fetchNextPage()
          }
          onRetry={() =>
            void (readable && history.isFetchNextPageError
              ? history.fetchNextPage()
              : refresh())
          }
          label="Task room history"
          emptyLabel="No messages yet"
          renderList={(list) => (
            <RoomConversation
              label={list.label}
              regionLabel="Messages in this Task room"
              className="task-room-messages"
              rows={list.records.map((record) => toRow(record))}
              loading={list.pending}
              status={list.status}
              empty={
                !runningRows && list.empty && canCompose ? (
                  <Empty
                    variant="prominent"
                    className="task-room-welcome"
                    icon={<MessageGlyph />}
                    label={
                      done ? 'This Task is done' : 'What’s next for this Task?'
                    }
                    description={
                      done
                        ? 'You can still leave a note.'
                        : 'Leave a note for the room or ask an agent to work on this Task.'
                    }
                  />
                ) : runningRows ? undefined : (
                  list.empty
                )
              }
              hasOlder={list.hasEarlier}
              loadingOlder={list.loadingEarlier}
              onLoadOlder={list.onLoadEarlier}
              trailing={runningRows}
            />
          )}
        />
        {!thread && notice && (
          <p className="task-room-inline-status" role="status">
            {notice}
          </p>
        )}
        <TaskRoomComposer
          taskId={taskId}
          projectSlug={projectSlug ?? ''}
          taskCreatedAt={taskCreatedAt ?? ''}
          writable={canCompose}
          readable={capabilities?.historyRead === true}
          agentIntent={agentIntent}
          onAgentIntentHandled={clearAgentIntent}
          done={done}
        />
      </SplitPaneCompanion>
      <DiscardModal />
    </section>
  );
}

export function TaskRoomHistoryDetails({
  taskId,
  requestScope,
}: {
  taskId: string;
  requestScope: ReturnType<typeof useHostRequestAuthorityScope>;
}) {
  const { history, readable, connecting, unavailable, refresh } =
    useTaskRoomHistory(taskId, requestScope);
  return (
    <details
      className="task-workspace__record-details"
      aria-busy={history.isFetching}
      onToggle={(event) => {
        if (readable && event.currentTarget.open) refresh();
      }}
    >
      <summary>Raw room history</summary>
      {connecting || (readable && history.isLoading) ? (
        <SkeletonBlock count={1} label="Loading room history" />
      ) : !readable && !unavailable ? (
        <p role="status">History is not shared with this connection.</p>
      ) : unavailable || history.isError ? (
        <ErrorState
          variant="compact"
          title="Room history unavailable."
          onRetry={refresh}
        />
      ) : (
        <pre>{JSON.stringify(history.data?.pages ?? [], null, 2)}</pre>
      )}
    </details>
  );
}
