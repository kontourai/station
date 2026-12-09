import type { ProjectWorktreeSize } from '@kontourai/station-contracts/project-worktree-sizes';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  getProjectWorktreeSizes,
  getProjectWorktrees,
} from '@kontourai/station-sdk/project-worktrees';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Count } from '../../components/Count';
import { WorktreeDiscardControl } from '../../components/chat-dock/WorktreeDiscardControl';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useCopyToClipboardToast } from '../../hooks/useCopyToClipboardToast';
import { formatBytes } from '../../utils/formatBytes';
import { projectWorktreesQueryKey } from '../../utils/projectWorktreesQueryKey';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';
import './ProjectKeptWorktrees.css';

const FOLDER_STATE_LABEL = {
  present: null,
  missing: 'Folder missing',
  unread: 'Could not check folder',
  'not-checked': 'Folder unchecked',
} as const;

const SIZE_STOP_DESCRIPTION = {
  time: 'Station stopped counting after one minute.',
  entries: 'Station stopped counting after one million entries.',
  'other-device': 'Station skipped a folder on another drive.',
  'links-changed':
    'Station skipped files whose hard links changed while counting.',
  'link-limit': 'Station reached its hard-link limit.',
  'directory-limit': 'Station reached its folder limit.',
};
const SIZE_POLL_MS = 3_000;
const SIZE_POLL_LIMIT_MS = 3 * 60_000;
const queuedSize = (size: ProjectWorktreeSize | undefined) =>
  size?.state === 'not-measured' && size.reason === 'queued';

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
      description =
        'Shared storage can make this estimate larger than the space freed when you remove the folder.';
      break;
    case 'partial':
      label = `More than ${formatBytes(size.atLeastBytes)}`;
      description = SIZE_STOP_DESCRIPTION[size.stoppedBy];
      break;
    case 'unreadable':
      label = 'Size unknown';
      description = 'Station could not read this folder.';
      break;
    default:
      label = queuedSize(size)
        ? 'Measuring…'
        : size?.reason === 'turn-running'
          ? 'Measuring paused during turn'
          : 'Not measured';
  }
  return (
    <>
      <span
        className="project-kept-worktrees__size"
        aria-busy={queuedSize(size) || undefined}
        title={description}
      >
        {label}
      </span>
      <span id={id} hidden>
        {description ? `${label}. ${description}` : label}
      </span>
    </>
  );
}

export function ProjectKeptWorktrees({ slug }: { slug: string }) {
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
  const sizeId = useId();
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
  const [poll, setPoll] = useState({ attempt: 0, expired: false });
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
    queryFn: ({ signal }) =>
      getProjectWorktreeSizes(scope!.apiBase, slug, {
        signal,
        requestScope: scope!,
      }),
    enabled: !!scope?.isCurrent() && !!sizesEnabled && !!present?.length,
    retry: false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state }) =>
      !poll.expired &&
      !state.error &&
      state.data?.sizes.some(({ size }) => queuedSize(size))
        ? SIZE_POLL_MS
        : false,
  });
  const anyQueued = sizes.data?.sizes.some(({ size }) => queuedSize(size));
  useEffect(() => {
    if (!sizesEnabled || !anyQueued || poll.expired) return;
    const timer = setTimeout(() => {
      setPoll((current) => ({ ...current, expired: true }));
    }, SIZE_POLL_LIMIT_MS);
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
    if (row.turnRunning)
      return { state: 'not-measured', reason: 'turn-running' };
    const size = sizeByConversation.get(row.conversationId);
    return queuedSize(size) && (poll.expired || sizes.isError)
      ? undefined
      : size;
  };
  const canRetrySizes =
    showSizes &&
    !sizes.isFetching &&
    present?.some((row) => {
      const size = sizeFor(row);
      return !size || (size.state === 'not-measured' && size.reason === 'busy');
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

  return (
    <section
      className="project-kept-worktrees"
      aria-labelledby="project-kept-worktrees"
    >
      <h3 id="project-kept-worktrees">
        Kept worktrees {data && <Count value={data.kept.length} />}
      </h3>
      {canRetrySizes && (
        <Button
          variant="ghost"
          onClick={() =>
            setPoll(({ attempt }) => ({ attempt: attempt + 1, expired: false }))
          }
        >
          Retry worktree sizes
        </Button>
      )}
      {result.isPending && <SkeletonList count={2} label="Loading worktrees" />}
      {result.isError && (
        <ErrorState
          variant="compact"
          title={
            data
              ? 'Worktree list may be out of date'
              : unsupported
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
        return (
          <PageRow
            key={row.conversationId}
            aria-describedby={descriptionId}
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
                  <WorktreeSize id={descriptionId} size={sizeFor(row)} />
                )}
              </>
            }
            statusPlacement="label"
            status={
              <>
                {row.turnRunning && <StatusChip running>Running</StatusChip>}
                {status && <StatusChip tone="caution">{status}</StatusChip>}
              </>
            }
            control={
              row.canDiscard && (
                <WorktreeDiscardControl
                  conversationId={row.conversationId}
                  path={row.path}
                  unfinished={row.discardPending}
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
