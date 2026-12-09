import { StationHttpError } from '@kontourai/station-sdk/client';
import { getProjectWorktrees } from '@kontourai/station-sdk/project-worktrees';
import { useQuery } from '@tanstack/react-query';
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
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';
import './ProjectKeptWorktrees.css';

function worktreeRemoveCommand(path: string) {
  return "git worktree remove -- '" + path.replaceAll("'", "'\\''") + "'";
}

export function ProjectKeptWorktrees({ slug }: { slug: string }) {
  const scope = useHostRequestAuthorityScope();
  const { navigate } = useNavigation();
  const copy = useCopyToClipboardToast(true);
  const result = useQuery({
    queryKey: ['project-worktrees', scope?.apiBase, scope?.authorityKey, slug],
    queryFn: ({ signal }) =>
      getProjectWorktrees(scope!.apiBase, slug, {
        signal,
        requestScope: scope!,
      }),
    enabled: !!scope?.isCurrent(),
    retry: false,
    refetchInterval: 15_000,
  });
  const { data } = result;
  const now = useCoarseNow(undefined, { enabled: !!data?.kept.length });
  const unsupported =
    result.error instanceof StationHttpError && result.error.status === 404;

  return (
    <section
      className="project-kept-worktrees"
      aria-labelledby="project-kept-worktrees"
    >
      <h3 id="project-kept-worktrees">
        Kept worktrees {data && <Count value={data.kept.length} />}
      </h3>
      {result.isPending && <SkeletonList count={2} label="Loading worktrees" />}
      {result.isError && (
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
      {data?.kept.length === 0 && (
        <Empty variant="compact" label="This Project has no kept worktrees." />
      )}
      {data?.kept.map((row) => (
        <PageRow
          key={row.conversationId}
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
            </>
          }
          statusPlacement="label"
          status={
            <>
              {row.turnRunning && <StatusChip running>Running</StatusChip>}
              {row.discardPending ? (
                <StatusChip tone="caution">Discard did not finish</StatusChip>
              ) : !row.folderPresent ? (
                <StatusChip tone="caution">Folder missing</StatusChip>
              ) : null}
            </>
          }
          control={
            <WorktreeDiscardControl
              conversationId={row.conversationId}
              branch={row.branch}
              unfinished={row.discardPending}
            />
          }
        />
      ))}
      {!!data?.unrecorded.length && (
        <section aria-labelledby="project-unrecorded-worktrees">
          <h4 id="project-unrecorded-worktrees">
            Not from this Station's chats
          </h4>
          {data.unrecorded.map((row) => {
            const command = worktreeRemoveCommand(row.path);
            return (
              <PageRow
                key={row.path}
                title={row.branch ?? 'Detached worktree'}
                description={<code>{command}</code>}
                control={
                  <Button variant="ghost" onClick={() => void copy(command)}>
                    Copy command
                  </Button>
                }
              />
            );
          })}
        </section>
      )}
    </section>
  );
}
