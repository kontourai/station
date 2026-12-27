import type { ProjectWorktreeSize } from '@kontourai/station-contracts/project-worktree-sizes';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  getProjectWorktreeSizes,
  getProjectWorktrees,
} from '@kontourai/station-sdk/project-worktrees';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Count } from '../../components/Count';
import { WorktreeDiscardControl } from '../../components/chat-dock/WorktreeDiscardControl';
import { useWarningVisibility } from '../../components/notifications/hidden-warnings';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState } from '../../components/state';
import { WarningNote } from '../../components/state/WarningNote';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useCopyToClipboardToast } from '../../hooks/useCopyToClipboardToast';
import { formatBytes } from '../../utils/formatBytes';
import { projectWorktreesQueryKey } from '../../utils/projectWorktreesQueryKey';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import './ProjectKeptWorktrees.css';

const PRESERVATION_LABEL = {
  submodules: 'Kept for submodules',
  'unsafe-config': 'Kept because of Git settings',
  'status-unavailable': 'Kept because changes could not be checked',
};

const FOLDER_STATE_LABEL = {
  present: null,
  missing: 'Folder missing',
  unread: 'Could not check folder',
  'not-checked': 'Folder unchecked',
} as const;

const SIZE_STOP_DESCRIPTION = {
  time: 'Stopped after one minute.',
  entries: 'Reached one million entries.',
  'other-device': 'Skipped another drive.',
  changed: 'Folder changed while counting.',
  'links-changed': 'Hard links changed.',
  'link-limit': 'Reached the hard-link limit.',
  'directory-limit': 'Reached the folder limit.',
};
const SIZE_POLL_MS = 3_000;
const SLOW_POLL_MS = 15_000;
const SIZE_FAST_POLL_WINDOW_MS = 3 * 60_000;
const queuedSize = (size: ProjectWorktreeSize | undefined) =>
  size?.state === 'not-measured' && size.reason === 'queued';
const pausedSize = (size: ProjectWorktreeSize | undefined) =>
  size?.state === 'not-measured' && size.reason === 'turn-running';
const settlingSize = (size: ProjectWorktreeSize | undefined) =>
  size?.state === 'not-measured' && size.reason === 'settling';

function WorktreeSize({
  id,
  size,
}: {
  id: string;
  size?: ProjectWorktreeSize;
}) {
  let label: string;
  let description: string | undefined;
  switch (size?.state) {
    case 'measured':
      label = formatBytes(size.bytes);
      break;
    case 'partial':
      label = `At least ${formatBytes(size.atLeastBytes)}`;
      description = SIZE_STOP_DESCRIPTION[size.stoppedBy];
      break;
    case 'unreadable':
      label = 'Size unknown';
      description = 'Could not read folder.';
      break;
    default:
      label = queuedSize(size)
        ? 'Measuring…'
        : pausedSize(size)
          ? 'Measuring paused during turn'
          : settlingSize(size)
            ? 'Waiting for folder check'
            : 'Not measured';
  }
  return (
    <span
      className="project-kept-worktrees__size"
      aria-busy={queuedSize(size) || undefined}
    >
      <span id={id}>{label}</span>
      {description && (
        <>
          <span aria-hidden="true">{' · '}</span>
          <span
            id={`${id}-reason`}
            className="project-kept-worktrees__size-reason"
          >
            {description}
          </span>
        </>
      )}
    </span>
  );
}

export function ProjectKeptWorktrees({
  slug,
  projectName,
}: {
  slug: string;
  projectName: string;
}) {
  const scope = useHostRequestAuthorityScope();
  const { navigate } = useNavigation();
  const copy = useCopyToClipboardToast(true);
  const result = useQuery({
    queryKey: projectWorktreesQueryKey(
      scope?.apiBase,
      scope?.authorityKey,
      slug,
    ),
    queryFn: ({ signal }) =>
      getProjectWorktrees(scope!.apiBase, slug, {
        signal,
        requestScope: scope!,
      }),
    enabled: !!scope?.isCurrent(),
    retry: false,
    refetchOnWindowFocus: 'always',
  });
  const { data } = result;
  const { hidden, onHide } = useWarningVisibility(
    `kept-worktrees:${slug}`,
    result.isRefetchError
      ? {
          label: `Worktree list for ${projectName} could not be refreshed`,
          fingerprint: JSON.stringify([
            result.dataUpdatedAt,
            result.error instanceof StationHttpError
              ? result.error.status
              : undefined,
          ]),
        }
      : result.isSuccess
        ? null
        : undefined,
  );
  const sizeId = useId();
  const estimateId = useId();
  const previews = useFeaturePreviewsQuery(
    scope?.apiBase,
    { enabled: !!scope?.isCurrent(), keepPreviousData: false },
    scope ?? undefined,
  );
  const sizesEnabled =
    !previews.isError &&
    previews.data?.some(
      ({ id, enabled }) => id === 'kept-worktree-sizes' && enabled,
    );
  const present = data?.kept.filter(
    ({ folderState }) => folderState === 'present',
  );
  const [poll, setPoll] = useState({ attempt: 0, slow: false });
  const retryNextSizeRead = useRef(false);
  const sizes = useQuery({
    queryKey: [
      'project-worktree-sizes',
      scope?.apiBase,
      scope?.authorityKey,
      slug,
      poll.attempt,
      present?.map(({ conversationId, lastActivityAt, turnRunning }) => [
        conversationId,
        lastActivityAt,
        turnRunning,
      ]),
    ],
    queryFn: ({ signal }) => {
      const retry = retryNextSizeRead.current;
      retryNextSizeRead.current = false;
      return getProjectWorktreeSizes(scope!.apiBase, slug, {
        signal,
        requestScope: scope!,
        retry,
      });
    },
    enabled: !!scope?.isCurrent() && !!sizesEnabled && !!present?.length,
    retry: false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state }) => {
      if (state.error) return false;
      if (state.data?.sizes.some(({ size }) => queuedSize(size)))
        return poll.slow ? SLOW_POLL_MS : SIZE_POLL_MS;
      return state.data?.sizes.some(
        ({ size }) => pausedSize(size) || settlingSize(size),
      )
        ? SLOW_POLL_MS
        : false;
    },
  });
  const anyQueued = sizes.data?.sizes.some(({ size }) => queuedSize(size));
  useEffect(() => {
    if (!sizesEnabled || !anyQueued || poll.slow) return;
    const timer = setTimeout(() => {
      setPoll((current) => ({ ...current, slow: true }));
    }, SIZE_FAST_POLL_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [sizesEnabled, anyQueued, poll]);
  const showSizes =
    sizesEnabled &&
    !(sizes.error instanceof StationHttpError && sizes.error.status === 404);
  const sizeByConversation = new Map(
    sizes.data?.sizes.map(({ conversationId, size }) => [conversationId, size]),
  );
  const sizeFor = (
    row: NonNullable<typeof present>[number],
  ): ProjectWorktreeSize | undefined => {
    const size =
      sizeByConversation.get(row.conversationId) ??
      (row.turnRunning
        ? { state: 'not-measured', reason: 'turn-running' }
        : undefined);
    return queuedSize(size) && sizes.isError ? undefined : size;
  };
  const canRetrySizes =
    showSizes &&
    !sizes.isFetching &&
    present?.some((row) => {
      const size = sizeFor(row);
      return (
        !size ||
        size.state === 'unreadable' ||
        size.state === 'partial' ||
        (size.state === 'not-measured' && size.reason === 'busy')
      );
    });
  const now = useCoarseNow(undefined, { enabled: !!data?.kept.length });
  const unsupported =
    !data &&
    result.error instanceof StationHttpError &&
    result.error.status === 404;
  const truncated = data?.repositories.some(
    (repository) => repository.truncated,
  );
  const unread = data?.repositories.some((repository) => repository.unread);
  const keptUnchecked =
    data?.inventoryLimited ||
    data?.kept.some(
      ({ folderState }) =>
        folderState === 'unread' || folderState === 'not-checked',
    );

  const listed = Boolean(data?.kept.length || data?.unrecorded.length);
  // The last one discarded here is an answer worth reading, so it stays.
  const [everListed, setEverListed] = useState(false);
  if (listed && !everListed) setEverListed(true);
  const nothingToTell =
    !data ||
    (!listed &&
      !everListed &&
      !(truncated || unread || keptUnchecked || data.unrecordedLimited));
  // Most Projects have none, so the wait for the answer is not shown either.
  if (nothingToTell && !result.isError) return null;

  return (
    <section
      className="project-kept-worktrees"
      aria-labelledby="project-kept-worktrees"
    >
      <h3 id="project-kept-worktrees">
        Kept worktrees {data && <Count value={data.kept.length} />}
      </h3>
      {showSizes && !!present?.length && (
        <p id={estimateId} className="project-kept-worktrees__notice">
          Sizes are estimates. Shared storage can change how much space removal
          frees.
        </p>
      )}
      {canRetrySizes && (
        <Button
          variant="ghost"
          onClick={() => {
            retryNextSizeRead.current = true;
            setPoll(({ attempt }) => ({
              attempt: attempt + 1,
              slow: false,
            }));
          }}
        >
          Retry worktree sizes
        </Button>
      )}
      {result.isRefetchError && !hidden && (
        <WarningNote
          onHide={onHide}
          retrying={result.isFetching}
          onRetry={unsupported ? undefined : () => void result.refetch()}
        >
          Worktree list may be out of date
        </WarningNote>
      )}
      {result.isError && !data && (
        <ErrorState
          variant="compact"
          title={
            unsupported
              ? 'Worktree list unavailable on this Station'
              : 'Could not list worktrees'
          }
          description={
            unsupported
              ? 'Update the Station to see its kept worktrees.'
              : undefined
          }
          action={
            !unsupported && (
              <Button onClick={() => void result.refetch()}>Retry</Button>
            )
          }
        />
      )}
      {(truncated || unread || keptUnchecked || data?.unrecordedLimited) && (
        <p className="project-kept-worktrees__notice">
          {truncated
            ? 'Station checks up to 256 worktrees per repository.'
            : keptUnchecked
              ? 'Station could not check every worktree.'
              : 'Station could not check other linked checkouts.'}
        </p>
      )}
      {data?.kept.length === 0 && !data.inventoryLimited && (
        <Empty variant="compact" label="This Project has no kept worktrees." />
      )}
      {data?.kept.map((row) => {
        const status = row.discardPending
          ? 'Discard did not finish'
          : FOLDER_STATE_LABEL[row.folderState];
        const descriptionId =
          showSizes && row.folderState === 'present'
            ? `${sizeId}-${row.conversationId}`
            : undefined;
        const size = descriptionId ? sizeFor(row) : undefined;
        const preservation =
          row.folderState === 'present' &&
          row.cleanupPreservedReason &&
          PRESERVATION_LABEL[row.cleanupPreservedReason];
        const describedBy =
          descriptionId &&
          [
            descriptionId,
            size?.state === 'measured' ? estimateId : undefined,
            size?.state === 'partial' || size?.state === 'unreadable'
              ? `${descriptionId}-reason`
              : undefined,
          ]
            .filter(Boolean)
            .join(' ');
        const running =
          pausedSize(size) ||
          (row.turnRunning &&
            (!size ||
              (size.state === 'not-measured' && size.reason === 'busy')));
        return (
          <PageRow
            key={row.conversationId}
            aria-describedby={describedBy}
            className="project-kept-worktrees__row-actions"
            title={row.title}
            onSelect={() =>
              navigate(`/projects/${encodeURIComponent(slug)}/edit`, {
                chat: row.conversationId,
                dock: 'open',
              })
            }
            description={
              <>
                <bdi>{row.branch}</bdi>
                {' · '}
                <time dateTime={row.lastActivityAt}>
                  {relativeTimeAgoFromIso(row.lastActivityAt, now)}
                </time>
                {descriptionId && (
                  <span className="project-kept-worktrees__measure">
                    <WorktreeSize id={descriptionId} size={size} />
                    {preservation && <StatusChip>{preservation}</StatusChip>}
                  </span>
                )}
              </>
            }
            statusPlacement="label"
            status={
              <>
                {running && (
                  <StatusChip
                    tone="active"
                    workStatus={WORK_STATUS_WORDS.working}
                  >
                    {WORK_STATUS_WORDS.working}
                  </StatusChip>
                )}
                {status && <StatusChip tone="caution">{status}</StatusChip>}
                {!descriptionId && preservation && (
                  <StatusChip>{preservation}</StatusChip>
                )}
              </>
            }
            control={
              row.canDiscard && (
                <WorktreeDiscardControl
                  conversationId={row.conversationId}
                  path={row.path}
                  triggerLabel={`Discard worktree of ${row.title}`}
                />
              )
            }
          />
        );
      })}
      {!!data?.unrecorded.length && (
        <section aria-labelledby="project-unrecorded-worktrees">
          <h4 id="project-unrecorded-worktrees">Other linked checkouts</h4>
          <p className="project-kept-worktrees__notice">
            Check that nothing uses a checkout before removing it on the Station
            computer.
          </p>
          {data.unrecorded.map(
            ({ path, branch, folderName, removeCommand }) => (
              <PageRow
                key={path}
                title={branch ?? 'Detached worktree'}
                description={<code dir="ltr">{path}</code>}
                control={
                  removeCommand && (
                    <Button
                      variant="ghost"
                      aria-label={`Copy command for ${folderName}`}
                      onClick={() => void copy(removeCommand)}
                    >
                      Copy command
                    </Button>
                  )
                }
              />
            ),
          )}
        </section>
      )}
    </section>
  );
}
