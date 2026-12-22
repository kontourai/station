import type {
  ProjectSharedTaskHistory,
  ProjectSharedTaskSummary,
} from '@kontourai/station-contracts/project-shared-task';
import { taskStatusLabel } from '@kontourai/station-contracts/task-graph';
import { StationHttpError } from '@kontourai/station-sdk';
import {
  listProjectSharedTasks,
  readProjectSharedTaskDocument,
  readProjectSharedTaskHistory,
  watchProjectSharedTaskHistory,
} from '@kontourai/station-sdk/project-shared-tasks';
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { LazyMarkdown } from '../../components/chat/LazyMarkdown';
import {
  projectTaskHistory,
  SharedTaskHistoryList,
} from '../../components/conversation/SharedTaskHistoryList';
import { IconButton } from '../../components/IconButton';
import { CloseGlyph, RefreshGlyph } from '../../components/icons/Glyph';
import { PageRow } from '../../components/PageRow';
import {
  PageFrameActions,
  useIsPageFramed,
  usePageHeader,
} from '../../components/page-frame';
import { StatusChip } from '../../components/StatusChip';
import {
  Empty,
  ErrorState,
  SkeletonBlock,
  SkeletonList,
} from '../../components/state';
import { navigationStore } from '../../contexts/navigation-store';
import { GuestNavigationActions } from './GuestNavigationActions';
import { GuestTaskHistory } from './GuestTaskHistory';
import { GuestTaskPresence, GuestTypingStatus } from './GuestTaskPresence';
import { GuestTaskReply, guestReplyKey } from './GuestTaskReply';
import {
  GuestAccountRequired,
  requireGuestAccount,
} from './guest-account-authority';
import {
  type GuestPresenceView,
  observeGuestPresence,
} from './guest-task-presence';

class GuestSharedScopeLost extends Error {}

const requestOptions = (signal: AbortSignal) => ({
  authentication: 'omit' as const,
  signal,
  timeoutMs: 15_000,
  maxResponseBytes: 1024 * 1024,
});

async function authorizedRead<Value>(
  apiBase: string,
  principalId: string,
  signal: AbortSignal,
  read: () => Promise<Value>,
) {
  try {
    await requireGuestAccount(apiBase, principalId, signal);
    const value = await read();
    await requireGuestAccount(apiBase, principalId, signal);
    return value;
  } catch (cause) {
    if (
      cause instanceof GuestAccountRequired ||
      (cause instanceof StationHttpError &&
        [401, 403, 404].includes(cause.status))
    )
      throw new GuestSharedScopeLost();
    throw cause;
  }
}

function documentState(kind: string) {
  if (kind === 'too-large') return 'Shared document is too large to display.';
  if (kind === 'unavailable') return 'Shared document is unavailable.';
  return 'This Task document is no longer shared.';
}

export function GuestSharedTaskView({
  apiBase,
  principalId,
  project,
  initialShareId,
  discussion,
  accepted,
  onSelectShare,
  onScopeLost,
}: {
  apiBase: string;
  principalId: string;
  project: { id: string; slug: string; name?: string };
  initialShareId?: string;
  discussion?: string;
  accepted?: string;
  onSelectShare?: (shareId?: string) => void;
  onScopeLost: () => void;
}) {
  const client = useQueryClient();
  const [selectedShareId, setSelectedShareId] = useState(initialShareId);
  const selectShare = useCallback(
    (shareId?: string) => {
      setSelectedShareId(shareId);
      onSelectShare?.(shareId);
    },
    [onSelectShare],
  );
  const [tab, setTab] = useState('Brief');
  const taskTriggers = useRef(new Map<string, HTMLLIElement>());
  const onScopeLostRef = useRef(onScopeLost);
  onScopeLostRef.current = onScopeLost;
  const projectKey = [apiBase, principalId, project.id, project.slug] as const;
  const tasks = useQuery({
    queryKey: ['guest-shared-tasks', ...projectKey],
    queryFn: ({ signal }) =>
      authorizedRead(apiBase, principalId, signal, async () => {
        const values = await listProjectSharedTasks(
          apiBase,
          project.slug,
          requestOptions(signal),
        );
        if (
          values.some(
            (value) =>
              value.project.localProjectId !== project.id ||
              value.project.localProjectSlug !== project.slug,
          )
        )
          throw new Error('Shared Tasks returned a different Project scope.');
        return values;
      }),
    retry: false,
    gcTime: 0,
  });
  // A Task can be withdrawn and published again under the same Task id.
  // Only an explicit selection can move the reader to a new publication.
  const selected = tasks.data?.find(
    (candidate) => candidate.shareId === selectedShareId,
  );
  const returnToTasks = () =>
    navigationStore.runNavigationGuards(() => {
      selectShare();
      if (selectedShareId)
        requestAnimationFrame(() =>
          taskTriggers.current
            .get(selectedShareId)
            ?.querySelector('button')
            ?.focus(),
        );
    });
  const selectedKey = selected
    ? [
        selected.project.stationId,
        selected.project.localProjectId,
        selected.project.portableProjectId,
        selected.shareId,
        selected.task.id,
        selected.task.createdAt,
      ]
    : [undefined, undefined, undefined, undefined, undefined, undefined];
  const requirePublication = (expected: ProjectSharedTaskSummary) => {
    const current = client.getQueryData<ProjectSharedTaskSummary[]>([
      'guest-shared-tasks',
      ...projectKey,
    ]);
    if (
      !current?.some(
        (candidate) =>
          candidate.project.stationId === expected.project.stationId &&
          candidate.project.localProjectId ===
            expected.project.localProjectId &&
          candidate.project.localProjectSlug ===
            expected.project.localProjectSlug &&
          candidate.project.portableProjectId ===
            expected.project.portableProjectId &&
          candidate.shareId === expected.shareId &&
          candidate.task.id === expected.task.id &&
          candidate.task.createdAt === expected.task.createdAt,
      )
    )
      throw new GuestSharedScopeLost();
  };
  const historyPages = useInfiniteQuery({
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: ProjectSharedTaskHistory) =>
      page.kind === 'available' && page.hasMore ? page.nextCursor : undefined,
    queryKey: ['guest-shared-task-history', ...projectKey, ...selectedKey],
    queryFn: ({ signal, pageParam }) => {
      if (!selected) throw new GuestSharedScopeLost();
      requirePublication(selected);
      return authorizedRead(apiBase, principalId, signal, async () => {
        const value = await readProjectSharedTaskHistory(
          apiBase,
          project.slug,
          selected.task.id,
          {
            ...requestOptions(signal),
            expectedShareId: selected.shareId,
            ...(pageParam ? { cursor: pageParam } : {}),
          },
        );
        requirePublication(selected);
        return value;
      });
    },
    enabled: !!selected,
    retry: false,
    gcTime: 0,
  });
  const history = historyPages;
  const historyProjection = projectTaskHistory(history.data?.pages ?? []);
  const document = useQuery({
    queryKey: ['guest-shared-task-document', ...projectKey, ...selectedKey],
    queryFn: ({ signal }) => {
      if (!selected) throw new GuestSharedScopeLost();
      requirePublication(selected);
      return authorizedRead(apiBase, principalId, signal, async () => {
        const value = await readProjectSharedTaskDocument(
          apiBase,
          project.slug,
          selected.task.id,
          { ...requestOptions(signal), expectedShareId: selected.shareId },
        );
        if (
          value.kind === 'snapshot' &&
          (value.project.id !== selected.project.localProjectId ||
            value.project.slug !== selected.project.localProjectSlug ||
            value.task.id !== selected.task.id ||
            value.task.createdAt !== selected.task.createdAt)
        )
          throw new GuestSharedScopeLost();
        requirePublication(selected);
        return value;
      });
    },
    enabled: !!selected,
    retry: false,
    gcTime: 0,
  });
  const publicationMissing =
    !!selectedShareId && tasks.isSuccess && selected === undefined;
  const scopeLost =
    publicationMissing ||
    historyProjection.outcome === 'not-found' ||
    document.data?.kind === 'not-found' ||
    [tasks.error, history.error, document.error].some(
      (error) => error instanceof GuestSharedScopeLost,
    );
  const publicationKey =
    !scopeLost && selected && tasks.isSuccess
      ? JSON.stringify([...projectKey, ...selectedKey])
      : undefined;
  const [presence, setPresence] = useState<{
    key: string;
    view: GuestPresenceView;
  }>();
  const refreshHistory = historyPages.refetch;
  const refreshDocument = document.refetch;
  useEffect(() => {
    // A Task invitation opens the Brief first. Keep the publication watch
    // alive there too, so withdrawal clears the document without a tab switch.
    if (
      scopeLost ||
      !selected ||
      !historyPages.isFetched ||
      !document.isFetched
    )
      return;
    const controller = new AbortController();
    let observer: ReturnType<typeof observeGuestPresence> | undefined;
    const stream = watchProjectSharedTaskHistory(
      apiBase,
      selected,
      () => {
        if (!controller.signal.aborted) void refreshHistory();
      },
      {
        ...requestOptions(controller.signal),
        presence: publicationKey
          ? {
              principalId,
              onEvent(event) {
                if (controller.signal.aborted) return;
                if (event === 'changed') {
                  void observer?.refresh();
                  return;
                }
                observer?.close();
                observer =
                  event === 'available'
                    ? observeGuestPresence(
                        apiBase,
                        principalId,
                        selected,
                        (view) => {
                          setPresence(
                            view ? { key: publicationKey, view } : undefined,
                          );
                        },
                      )
                    : undefined;
              },
            }
          : undefined,
        onDocumentChanged: () => {
          if (!controller.signal.aborted) void refreshDocument();
        },
      },
    );
    return () => {
      observer?.close();
      controller.abort();
      stream.close();
    };
  }, [
    apiBase,
    principalId,
    scopeLost,
    publicationKey,
    selected,
    refreshHistory,
    refreshDocument,
    historyPages.isFetched,
    document.isFetched,
  ]);
  useEffect(() => {
    if (scopeLost) onScopeLostRef.current();
  }, [scopeLost]);
  useEffect(
    () => () => {
      for (const queryKey of [
        ['guest-shared-tasks', apiBase, principalId, project.id, project.slug],
        [
          'guest-shared-task-history',
          apiBase,
          principalId,
          project.id,
          project.slug,
        ],
        [
          'guest-shared-task-document',
          apiBase,
          principalId,
          project.id,
          project.slug,
        ],
      ]) {
        void client.cancelQueries({ queryKey });
        void client.removeQueries({ queryKey });
      }
    },
    [apiBase, client, principalId, project.id, project.slug],
  );

  const refreshTasks = () => {
    void tasks.refetch();
    if (selected) {
      void client.refetchQueries({
        queryKey: guestReplyKey(apiBase, principalId, selected),
        exact: true,
      });
      void history.refetch();
      void document.refetch();
    }
  };
  const framed = useIsPageFramed();
  const framedTask =
    framed && !!initialShareId && !!selected && !scopeLost && tasks.isSuccess;
  usePageHeader(
    framedTask
      ? { title: selected.task.title, eyebrow: project.name, subtitle: '' }
      : project.name && !initialShareId && !scopeLost
        ? { title: project.name, eyebrow: 'Shared Project', subtitle: '' }
        : null,
  );
  if (scopeLost) return null;
  if (tasks.isPending)
    return <SkeletonList count={1} label="Reading shared Tasks" />;
  const readable = tasks.isSuccess && !tasks.isFetching && !!selected;
  const head = history.data?.pages[0];
  const currentPresence =
    presence && presence.key === publicationKey ? presence.view : undefined;
  const presenceAction = currentPresence ? (
    <GuestTaskPresence
      key={JSON.stringify([publicationKey, currentPresence.roster.generation])}
      view={currentPresence}
    />
  ) : null;
  const refreshAction = (
    <IconButton aria-label="Refresh shared Tasks" onClick={refreshTasks}>
      <RefreshGlyph />
    </IconButton>
  );
  const list = tasks.isError ? (
    <ErrorState
      variant="compact"
      title="Shared Tasks are unavailable."
      action={
        <Button pending={tasks.isFetching} onClick={refreshTasks}>
          Retry
        </Button>
      }
    />
  ) : (
    <div hidden={!!selected}>
      <div className="account-entry__shared-tasks-heading">
        <h4 id="shared-tasks-title">Shared Tasks</h4>
        {!framed && refreshAction}
      </div>
      {tasks.data.length === 0 ? (
        <Empty
          variant="compact"
          label="Tasks are not currently shared from this Project."
        />
      ) : (
        <ul className="account-entry__shared-task-list">
          {tasks.data.map((summary: ProjectSharedTaskSummary) => (
            <li
              key={summary.shareId}
              ref={(element) => {
                if (element) taskTriggers.current.set(summary.shareId, element);
                else taskTriggers.current.delete(summary.shareId);
              }}
            >
              <PageRow
                className="account-entry__choice"
                title={summary.task.title}
                status={
                  <StatusChip>
                    {taskStatusLabel(summary.task.status)}
                  </StatusChip>
                }
                onSelect={() => {
                  selectShare(summary.shareId);
                  setTab('Brief');
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  return (
    <section
      className="account-entry__shared-tasks"
      aria-labelledby={tasks.isSuccess ? 'shared-tasks-title' : undefined}
    >
      {list}
      {selected && (
        <section
          className="account-entry__shared-task-detail task-room-guest"
          aria-label={
            tasks.isSuccess
              ? `${selected.task.title} shared content`
              : undefined
          }
        >
          {tasks.isSuccess && (
            <>
              {framedTask ? (
                <>
                  {presenceAction && (
                    <PageFrameActions>{presenceAction}</PageFrameActions>
                  )}
                  <GuestNavigationActions
                    backTo="Tasks"
                    onBack={returnToTasks}
                    onRefresh={refreshTasks}
                  />
                </>
              ) : (
                <div className="account-entry__shared-task-heading">
                  <h5>{selected.task.title}</h5>
                  {presenceAction}
                  {refreshAction}
                  <IconButton aria-label="Close" onClick={returnToTasks}>
                    <CloseGlyph />
                  </IconButton>
                </div>
              )}
              <GuestTaskHistory
                key={publicationKey}
                tab={tab}
                onSelect={setTab}
                through={
                  readable &&
                  !historyProjection.outcome &&
                  head?.kind === 'available'
                    ? head.checkpoint.throughSeq
                    : undefined
                }
                latest={historyProjection.records.at(-1)?.sequence}
                brief={
                  <>
                    {tab === 'Brief' && document.isPending && (
                      <SkeletonList count={2} label="Reading shared document" />
                    )}
                    {tab === 'Brief' && document.isError && (
                      <p role="alert">Shared document is unavailable.</p>
                    )}
                    {document.isSuccess && document.data.kind === 'snapshot' ? (
                      <div
                        className="account-entry__shared-document task-room-brief-rendered"
                        hidden={tab !== 'Brief'}
                      >
                        <LazyMarkdown
                          skipHtml
                          loadingProjection={
                            <SkeletonBlock label="Loading brief" />
                          }
                        >
                          {document.data.text}
                        </LazyMarkdown>
                      </div>
                    ) : document.isSuccess && tab === 'Brief' ? (
                      <p role="status">{documentState(document.data.kind)}</p>
                    ) : null}
                  </>
                }
              >
                {tasks.isFetching ? (
                  <SkeletonList count={2} label="Checking Task access" />
                ) : (
                  <SharedTaskHistoryList
                    records={historyProjection.records}
                    readable={readable}
                    pending={history.isPending}
                    failed={history.isError}
                    outcome={historyProjection.outcome}
                    hasEarlier={history.hasNextPage}
                    loadingEarlier={history.isFetchingNextPage}
                    onLoadEarlier={() => void history.fetchNextPage()}
                    onRetry={() =>
                      void (history.isFetchNextPageError
                        ? history.fetchNextPage()
                        : history.refetch())
                    }
                  />
                )}
              </GuestTaskHistory>
              <GuestTypingStatus view={currentPresence} />
            </>
          )}
          <GuestTaskReply
            publicationUnavailable={tasks.isError}
            onTyping={currentPresence?.onTyping}
            key={selected.shareId}
            accepted={
              selected.shareId === initialShareId ? accepted : undefined
            }
            apiBase={apiBase}
            principalId={principalId}
            shared={selected}
            discussion={
              selected.shareId === initialShareId ? discussion : undefined
            }
            onSent={() => {
              setTab('Chat');
              void history.refetch();
            }}
          />
        </section>
      )}
    </section>
  );
}

import '../TaskWorkspaceView.css';
