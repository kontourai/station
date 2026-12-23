import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  matchesTaskReviewFilter,
  type TaskReviewAnchor,
  type TaskReviewArtifactKind,
  type TaskReviewItem,
  type TaskReviewThreadSummary,
} from '@kontourai/station-contracts/task-review';
import {
  fetchTaskCaptureContent,
  fetchTaskReviewThread,
  taskReviewThreadQueryKey,
  useCaptureDeviceToTaskMutation,
  useCaptureToTaskMutation,
  useCreateReviewThreadMutation,
  useFeaturePreviewsQuery,
  useReopenReviewThreadMutation,
  useReplyReviewThreadMutation,
  useResolveReviewThreadMutation,
  useSendReviewThreadsMutation,
  useTaskCaptureSessionsQuery,
  useTaskDeviceCaptureSessionsQuery,
  useTaskReviewItemQuery,
  useTaskReviewQuery,
  useTaskReviewThreadQuery,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { Dialog } from '../../../components/Dialog';
import {
  ErrorState,
  SkeletonBlock,
  SkeletonList,
} from '../../../components/state';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../../contexts/ApiBaseContext';
import {
  useNavigation,
  useNavigationActions,
} from '../../../contexts/NavigationContext';
import { useScopedProjectsQuery } from '../../../contexts/ProjectsContext';
import { StationUiError } from '../../../utils/StationUiError';
import { ReviewCommentsRail, type ReviewFilter } from './ReviewCommentsRail';
import { ReviewDocumentView } from './ReviewDocumentView';
import { ReviewImageView } from './ReviewImageView';
import { ReviewItemList } from './ReviewItemList';
import { ReviewThreadCard } from './ReviewThreadCard';
import { copyReviewThreadLink, copyReviewThreadsForAgent } from './review-copy';
import {
  inboxReviewVersion,
  type ReviewThreadActions,
  sameReviewArtifact,
} from './review-types';
import { TaskReviewClips } from './TaskReviewClips';
import { TaskReviewLayout } from './TaskReviewLayout';

type AvailableSummary = Extract<
  TaskReviewThreadSummary,
  { status: 'available' }
>;
const NO_THREADS: readonly TaskReviewThreadSummary[] = [];
const NO_ITEMS: readonly TaskReviewItem[] = [];
const NO_COUNTS = { open: 0, outdated: 0, resolved: 0 };

function reviewError(error: unknown): string {
  if (error instanceof StationHttpError) {
    switch (error.code) {
      case 'invalid-transition':
        return 'This thread changed. Refresh and try again.';
      case 'no-live-agent':
        return 'Start the lead agent before sending.';
      case 'sender-not-task-owner':
        return 'Only the lead agent’s owner can send these threads.';
      case 'message-too-large':
        return 'Send fewer threads, or use Copy for agent.';
      case 'workspace-changed':
        return 'Commit workspace changes before capturing.';
      case 'workspace-unobservable':
        return 'This workspace can’t be pinned for a capture.';
      case 'thread-limit':
        return 'This Task has reached its thread limit.';
      case 'event-limit':
        return 'This thread has reached its reply limit.';
      case 'screenshot-too-large':
        return 'This Screen is too large to capture.';
      case 'operation-conflict':
        return 'This action changed. Refresh and try again.';
      case 'capture-unavailable':
      case 'capture-corrupt':
        return 'This Screen is unavailable. Capture it again.';
      case 'capture-limit':
        return 'This Task has reached its Screen limit.';
      case 'capture-home-limit':
        return 'This Station has reached its Screen storage limit.';
      case 'anchor-mismatch':
        return 'The text changed. Select it again to comment.';
      case 'artifact-unavailable':
        return 'This item is unavailable. Refresh and try again.';
    }
  }
  return 'Review action failed. Try again.';
}

async function inlineAction<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw new StationUiError(reviewError(error));
  }
}

function ThreadDetails({
  taskId,
  summary,
  expanded,
  onExpand,
  actions,
}: {
  taskId: string;
  summary: AvailableSummary;
  expanded: boolean;
  onExpand: () => void;
  actions: ReviewThreadActions;
}) {
  /** The event count when the person opened it here. Any later event folds it. */
  const [openedAt, setOpenedAt] = useState<number>();
  const detail = useTaskReviewThreadQuery(taskId, summary.threadId, {
    enabled: expanded,
    eventCount: summary.eventCount,
    revision: summary.currentRevision,
  });
  if (!expanded)
    return (
      <ReviewThreadCard
        thread={summary}
        {...actions}
        onExpand={() => {
          setOpenedAt(summary.eventCount);
          onExpand();
        }}
      />
    );
  if (detail.error)
    return (
      <ErrorState
        variant="compact"
        title={`Couldn't load thread ${summary.ordinal}.`}
        action={
          <Button size="sm" onClick={() => void detail.refetch()}>
            Retry thread
          </Button>
        }
      />
    );
  if (!detail.data)
    return (
      <SkeletonBlock count={1} label={`Loading thread ${summary.ordinal}`} />
    );
  return (
    <ReviewThreadCard
      // Its own card: the summary's folding state must not carry over.
      key="detail"
      thread={{
        ...detail.data.thread,
        deliveryStatus: summary.deliveryStatus,
        leadTurn: summary.leadTurn,
      }}
      {...actions}
      startOpen={openedAt === summary.eventCount}
    />
  );
}

function captureSessionLabel(value: string) {
  if (!value) return 'Blank page';
  try {
    const url = new URL(value);
    const path = decodeURIComponent(url.pathname);
    if (url.protocol === 'file:') return path.split('/').at(-1) || 'Local file';
    if (!url.host) return value;
    return path && path !== '/'
      ? `${url.host} · ${path.length > 40 ? `${path.slice(0, 39)}…` : path}`
      : url.host;
  } catch {
    return 'Unavailable page';
  }
}

function CapturePicker({
  taskId,
  projectId,
  visible,
  onCaptured,
}: {
  taskId: string;
  projectId: string;
  visible: boolean;
  onCaptured: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [sessionId, setSessionId] = useState('');
  const [error, setError] = useState<string>();
  const projects = useScopedProjectsQuery({ enabled: visible && open });
  const project =
    projects.data?.find((entry) => entry.id === projectId) ??
    projects.data?.find((entry) => entry.slug === projectId);
  const projectSlug = project?.slug ?? null;
  const sessions = useTaskCaptureSessionsQuery(taskId, {
    enabled: visible && open,
    staleTime: 0,
  });
  const capture = useCaptureToTaskMutation(taskId);
  const deviceSessions = useTaskDeviceCaptureSessionsQuery(
    taskId,
    projectSlug,
    {
      enabled: visible && open,
      staleTime: 0,
    },
  );
  const captureDevice = useCaptureDeviceToTaskMutation(taskId, projectSlug);
  const attempt = useRef<{ source: string; operationId: string } | undefined>(
    undefined,
  );
  const choices = [
    ...(sessions.data?.sessions ?? []).map((session) => ({
      key: `browser:${session.browserSessionId}`,
      kind: 'browser' as const,
      id: session.browserSessionId,
      label: captureSessionLabel(session.url),
    })),
    ...(deviceSessions.data?.sessions ?? []).map((session) => ({
      key: `device:${session.sourceSessionId}`,
      kind: 'device' as const,
      id: session.sourceSessionId,
      label: `Device · ${session.name} · ${session.hostId}`,
    })),
  ];
  const selected =
    choices.find((session) => session.key === sessionId) ?? choices[0];
  const partial =
    sessions.error ||
    deviceSessions.error ||
    projects.error ||
    (projects.isSuccess && !projectSlug);
  const failed =
    sessions.error && (deviceSessions.error || projects.error || !projectSlug);
  return (
    <div className="review-capture-picker">
      <Button
        size="sm"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        Capture
      </Button>
      <Dialog
        open={open}
        historyMode="none"
        title="Capture a Screen"
        closeLabel="Close capture picker"
        onClose={() => setOpen(false)}
        size="sm"
      >
        <form
          className="review-capture-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!selected || capture.isPending || captureDevice.isPending)
              return;
            setError(undefined);
            if (attempt.current?.source !== selected.key)
              attempt.current = {
                source: selected.key,
                operationId: randomCorrelationId(),
              };
            const mutation =
              selected.kind === 'device' ? captureDevice : capture;
            mutation.mutate(
              {
                sourceKind: selected.kind,
                sourceSessionId: selected.id,
                operationId: attempt.current.operationId,
              },
              {
                onSuccess: (result) => {
                  attempt.current = undefined;
                  onCaptured(result.capture.captureId);
                  setOpen(false);
                },
                onError: (cause) => setError(reviewError(cause)),
              },
            );
          }}
        >
          {sessions.isLoading ||
          (open && projects.isLoading) ||
          (projectSlug && deviceSessions.isLoading) ? (
            <SkeletonList
              count={2}
              withIcon={false}
              label="Loading capture sessions"
            />
          ) : failed ? (
            <ErrorState
              variant="compact"
              title="Couldn't load capture sessions."
            />
          ) : choices.length === 0 ? (
            !partial && (
              <p>Open a Browser or Device session in this Project first.</p>
            )
          ) : (
            <>
              <label>
                Session
                <select
                  value={selected?.key}
                  onChange={(event) => setSessionId(event.target.value)}
                >
                  {choices.map((session) => (
                    <option key={session.key} value={session.key}>
                      {session.label}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                size="sm"
                type="submit"
                pending={capture.isPending || captureDevice.isPending}
              >
                Capture Screen
              </Button>
            </>
          )}
          {partial && !failed && (
            <ErrorState
              variant="compact"
              title="Couldn't load some capture sessions."
            />
          )}
          <Button
            size="sm"
            onClick={() => {
              void sessions.refetch();
              void projects.refetch();
              if (projectSlug) void deviceSessions.refetch();
            }}
          >
            Refresh sessions
          </Button>
          {error && <ErrorState variant="compact" title={error} />}
        </form>
      </Dialog>
    </div>
  );
}

function CaptureImage({
  taskId,
  item,
  threads,
  actions,
  onCreateThread,
  onSelectThread,
}: {
  taskId: string;
  item: Extract<TaskReviewItem, { status: 'available' }>;
  threads: readonly AvailableSummary[];
  actions: ReviewThreadActions;
  onCreateThread: (anchor: TaskReviewAnchor, body: string) => Promise<void>;
  onSelectThread: (id: string) => void;
}) {
  const content = useQuery({
    queryKey: [
      'task-review-capture-content',
      taskId,
      item.id,
      item.artifact.digest,
    ],
    queryFn: ({ signal }) => fetchTaskCaptureContent(taskId, item.id, signal),
    gcTime: 0,
    staleTime: Infinity,
  });
  const [image, setImage] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    if (!content.data) return;
    const url = URL.createObjectURL(content.data);
    setImage({ blob: content.data, url });
    return () => URL.revokeObjectURL(url);
  }, [content.data]);
  if (content.error)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load this Screen."
        action={
          <Button size="sm" onClick={() => void content.refetch()}>
            Retry Screen
          </Button>
        }
      />
    );
  if (!image || image.blob !== content.data)
    return <SkeletonBlock count={1} label="Loading Screen" />;
  if (item.artifact.kind !== 'capture') return null;
  return (
    <ReviewImageView
      src={image.url}
      alt={item.label}
      artifact={{ ...item.artifact, kind: 'capture' }}
      capture={item.capture}
      draftScope={actions.draftScope}
      threads={threads}
      onSelectThread={onSelectThread}
      onCreateThread={onCreateThread}
    />
  );
}

export function TaskReviewTab({
  task,
  visible,
}: {
  task: TaskRecord;
  visible: boolean;
}) {
  const { apiBase } = useApiBase();
  const authority = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery();
  const queryClient = useQueryClient();
  const kind = useNavigation(() =>
    new URLSearchParams(window.location.search).get('reviewKind'),
  );
  const requested = useNavigation(() =>
    new URLSearchParams(window.location.search).get('inboxReview'),
  );
  const inboxReview =
    visible &&
    previews.data?.some((p) => p.id === 'task-inbox-actions' && p.enabled)
      ? requested
      : null;
  const itemId = useNavigation(() =>
    new URLSearchParams(window.location.search).get('reviewItem'),
  );
  const { updateParams } = useNavigationActions();
  const review = useTaskReviewQuery(task.id, {
    enabled: visible,
    poll: visible,
    staleTime: 0,
  });
  const items = review.data?.items ?? NO_ITEMS;
  const summaries = review.data?.threads ?? NO_THREADS;
  const selected =
    items.find((item) => item.kind === kind && item.id === itemId) ??
    (kind === 'capture'
      ? items.find((item) => item.kind === 'capture')
      : items.find((item) => item.kind === 'plan'));
  const item = useTaskReviewItemQuery(
    task.id,
    selected?.kind ?? 'plan',
    selected?.id ?? '',
    {
      enabled: visible && selected?.status === 'available',
      revision:
        selected?.status === 'available'
          ? selected.artifact.revision
          : undefined,
    },
  );
  const create = useCreateReviewThreadMutation(task.id);
  const reply = useReplyReviewThreadMutation(task.id);
  const resolve = useResolveReviewThreadMutation(task.id);
  const reopen = useReopenReviewThreadMutation(task.id);
  const send = useSendReviewThreadsMutation(task.id);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selectedThread, setSelectedThread] = useState<string>();
  const [filter, setFilter] = useState<ReviewFilter>('open');
  const [captured, setCaptured] = useState<string>();
  const resolveAuthor: ReviewThreadActions['resolveAuthor'] = (author) =>
    review.data?.authors?.find(
      (identity) => JSON.stringify(identity.author) === JSON.stringify(author),
    ) ?? { name: author.kind === 'person' ? 'Teammate' : 'Agent' };
  const attempts = useRef(
    new Map<string, { input: string; operationId: string }>(),
  );
  async function mutate<R>(
    slot: string,
    input: unknown,
    action: (operationId: string) => Promise<R>,
  ): Promise<R> {
    const identity = JSON.stringify(input);
    let attempt = attempts.current.get(slot);
    if (attempt?.input !== identity) {
      attempt = { input: identity, operationId: randomCorrelationId() };
      attempts.current.set(slot, attempt);
    }
    const result = await inlineAction(() => action(attempt.operationId));
    attempts.current.delete(slot);
    return result;
  }
  const threads = useMemo(
    () =>
      summaries.filter(
        (thread): thread is AvailableSummary =>
          thread.status === 'available' &&
          selected?.status === 'available' &&
          sameReviewArtifact(thread.artifact, selected.artifact),
      ),
    [summaries, selected],
  );
  const railThreads = useMemo(
    () =>
      summaries.filter((thread) =>
        thread.status === 'unavailable'
          ? Boolean(
              thread.artifact &&
                selected?.status === 'available' &&
                sameReviewArtifact(thread.artifact, selected.artifact),
            )
          : threads.includes(thread),
      ),
    [summaries, threads, selected],
  );
  const checked = inboxReview && review.isFetchedAfterMount && !review.error;
  const match =
    checked &&
    review.data?.taskId === task.id &&
    review.data.taskCreatedAt === task.createdAt &&
    review.data.capabilities?.view !== false &&
    selected?.kind === kind &&
    selected.id === itemId &&
    threads.find(
      (thread) =>
        matchesTaskReviewFilter(thread, 'open') &&
        inboxReviewVersion(task.createdAt, thread) === inboxReview,
    );
  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (!inboxReview) {
      focused.current = null;
      return;
    }
    if (!match || focused.current === inboxReview) return;
    if (filter !== 'open') {
      setFilter('open');
      return;
    }
    const node = document.getElementById(`review-thread-${match.threadId}`);
    if (!node) return;
    focused.current = inboxReview;
    node.focus();
    node.scrollIntoView?.({ block: 'nearest' });
  }, [inboxReview, match, filter]);
  const counts = selected?.counts ?? NO_COUNTS;
  const draftScope = JSON.stringify([
    apiBase,
    authority?.draftRecoveryKey ?? authority?.authorityKey,
    task.id,
    task.createdAt,
  ]);
  function select(kind: TaskReviewArtifactKind, id?: string) {
    setFilter('open');
    updateParams({
      reviewKind: kind,
      reviewItem: id ?? null,
      inboxReview: null,
    });
  }
  function expand(id: string) {
    setExpanded((previous) => new Set([...previous, id]));
    setSelectedThread(id);
  }
  useEffect(() => {
    if (!selectedThread) return;
    const node = document.getElementById(`review-thread-${selectedThread}`);
    node?.scrollIntoView?.({ block: 'nearest' });
    node?.focus();
  }, [selectedThread]);
  async function createThread(
    anchor: TaskReviewAnchor,
    body: string,
    quote?: string,
  ) {
    if (item.data?.status !== 'available')
      throw new Error('Refresh this item before commenting.');
    const artifact = item.data.artifact;
    const result = await mutate(
      'create',
      { artifact, anchor, body, quote },
      (operationId) =>
        create.mutateAsync({
          artifact,
          anchor,
          body,
          quote: anchor.kind === 'block' ? quote : undefined,
          operationId,
        }),
    );
    setFilter('open');
    expand(result.thread.threadId);
  }
  const actions: ReviewThreadActions = {
    draftScope,
    resolveAuthor,
    lead: review.data?.lead,
    onReply: async (threadId, body) => {
      await mutate(`reply:${threadId}`, body, (operationId) =>
        reply.mutateAsync({
          threadId,
          body,
          operationId,
        }),
      );
    },
    onResolve: async (threadId) => {
      await mutate(`resolve:${threadId}`, null, (operationId) =>
        resolve.mutateAsync({ threadId, operationId }),
      );
    },
    onReopen: async (threadId) => {
      await mutate(`reopen:${threadId}`, null, (operationId) =>
        reopen.mutateAsync({ threadId, operationId }),
      );
    },
    onSend: async (threadIds, mode) => {
      const result = await inlineAction(() =>
        send.mutateAsync({
          threadIds,
          mode,
          operationId: randomCorrelationId(),
        }),
      );
      if (result.status === 'failed') throw new Error('Not sent. Try again.');
    },
    sending: send.isPending,
    onCopyForAgent: async (ids) => {
      const full = await Promise.all(
        ids.map((id) => {
          const summary = summaries.find((thread) => thread.threadId === id);
          return queryClient.fetchQuery({
            queryKey: taskReviewThreadQueryKey(
              task.id,
              id,
              summary?.eventCount,
              summary?.status === 'available'
                ? summary.currentRevision
                : undefined,
            ),
            queryFn: ({ signal }) => fetchTaskReviewThread(task.id, id, signal),
          });
        }),
      );
      await copyReviewThreadsForAgent(full.map((entry) => entry.thread));
    },
    onCopyLink: copyReviewThreadLink,
    onOpenCapture: (id) => select('capture', id),
  };
  const content = item.data;
  // A new Screen is saved before the refreshed list names it.
  const listing =
    review.isFetching &&
    captured === itemId &&
    !items.some((entry) => entry.id === itemId);
  const loading =
    listing || (selected?.status === 'available' && item.isPending);
  return (
    <>
      {checked && !match && (
        <p role="status">
          That review thread changed or closed. Check the current threads below.
        </p>
      )}
      {review.error && (
        <ErrorState
          variant="compact"
          title="Couldn’t refresh Review."
          action={
            <Button size="sm" onClick={() => void review.refetch()}>
              Retry Review
            </Button>
          }
        />
      )}
      <TaskReviewLayout
        items={
          <ReviewItemList
            items={items}
            selectedItemId={selected?.id}
            selectedKind={selected?.kind}
            onSelectItem={(item) => select(item.kind, item.id)}
            captureAction={
              <CapturePicker
                taskId={task.id}
                projectId={task.projectId}
                visible={visible}
                onCaptured={(id) => {
                  setCaptured(id);
                  select('capture', id);
                }}
              />
            }
            clips={
              visible &&
              authority?.isCurrent() &&
              previews.data?.some(
                (preview) => preview.id === 'walkthroughs' && preview.enabled,
              ) ? (
                <TaskReviewClips
                  key={JSON.stringify([
                    authority.apiBase,
                    authority.authorityKey,
                    task.id,
                    task.createdAt,
                  ])}
                  taskId={task.id}
                  taskCreatedAt={task.createdAt}
                  requestScope={authority}
                />
              ) : null
            }
          />
        }
        content={
          !review.data && review.error ? null : !review.data || loading ? (
            <SkeletonBlock label="Loading Review" />
          ) : item.error ? (
            <ErrorState
              variant="compact"
              title="Couldn't load this item."
              action={
                <Button size="sm" onClick={() => void item.refetch()}>
                  Retry item
                </Button>
              }
            />
          ) : content?.status === 'available' &&
            selected?.kind === 'capture' ? (
            <CaptureImage
              taskId={task.id}
              item={content}
              threads={threads}
              actions={actions}
              onCreateThread={createThread}
              onSelectThread={expand}
            />
          ) : content?.status === 'available' && content.text !== undefined ? (
            <ReviewDocumentView
              key={`${content.kind}:${content.id}`}
              artifact={content.artifact}
              revisionOrdinals={content.revisionOrdinals}
              previousArtifact={
                threads.find(
                  (thread) =>
                    thread.artifact.revision !== content.artifact.revision,
                )?.artifact
              }
              title={content.label}
              text={content.text}
              threads={threads}
              draftScope={draftScope}
              onCreateThread={createThread}
              onSelectThread={expand}
            />
          ) : kind === 'capture' && !selected ? (
            <p className="review-empty">
              Capture a Browser Screen to add region comments.
            </p>
          ) : (
            <p className="review-empty">This item is unavailable.</p>
          )
        }
        comments={
          <ReviewCommentsRail
            threads={railThreads}
            counts={counts}
            read={review.data ? undefined : review.error ? 'failed' : 'loading'}
            artifactKey={`${selected?.kind}:${selected?.id}`}
            filter={filter}
            onFilterChange={setFilter}
            {...actions}
            renderThread={(thread) =>
              'status' in thread && thread.status === 'available' ? (
                <ThreadDetails
                  taskId={task.id}
                  summary={thread}
                  expanded={expanded.has(thread.threadId)}
                  onExpand={() => expand(thread.threadId)}
                  actions={actions}
                />
              ) : (
                <p className="review-thread" role="status">
                  Thread #{thread.ordinal} is unavailable.
                </p>
              )
            }
          />
        }
      />
    </>
  );
}
