import type { WorktreeBranchLeft } from '@kontourai/station-contracts/workspace-isolation';
import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import { getWorktreeBranchChanges } from '@kontourai/station-sdk/worktree-settlement';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useCopyToClipboardToast } from '../../hooks/useCopyToClipboardToast';
import { userFacingErrorMessage } from '../../utils/errorText';
import { plural } from '../../utils/plural';
import {
  commitAge,
  stationBranchLabel,
  titlesByBranchName,
} from '../../utils/station-branches';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { LazyBoundary } from '../LazyBoundary';
import { LoadingDots } from '../LoadingDots';
import { PageRow } from '../PageRow';
import { Empty, ErrorState } from '../state';
import { useWorktreeRequest } from './useSessionWorktree';
// The rows' own styles: the chat loads without them.
import '../../views/page-layout.css';
import './BranchesLeftDialog.css';

const loadDiff = () =>
  import('../coding-layout/DiffPanel').then((module) => ({
    default: module.ObservedDiffPanel,
  }));

/** For whoever goes on in a terminal: whole, and one press to copy it. */
function BranchName({ branch }: { branch: string }) {
  const copy = useCopyToClipboardToast(true);
  return (
    <p className="branches-left-view__name">
      <bdi dir="ltr">{branch}</bdi>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Copy the branch name"
        onClick={() => void copy(branch)}
      >
        Copy
      </Button>
    </p>
  );
}

function BranchChanges({
  conversationId,
  branch,
}: {
  conversationId: string;
  branch: string;
}) {
  const { scope, key, enabled } = useWorktreeRequest(conversationId);
  const changes = useQuery({
    queryKey: [...key, 'changes', branch],
    queryFn: ({ signal }) =>
      getWorktreeBranchChanges(scope!.apiBase, conversationId, branch, {
        signal,
        requestScope: scope!,
      }),
    enabled,
    retry: false,
    refetchOnMount: 'always',
  });
  if (changes.isError)
    return (
      <ErrorState
        variant="compact"
        title="Could not read the changes"
        description={userFacingErrorMessage(changes.error)}
        action={<Button onClick={() => void changes.refetch()}>Retry</Button>}
      />
    );
  if (!changes.data) return <LoadingDots />;
  const { baseBranch, diff } = changes.data;
  return (
    <>
      <p className="branches-left-view__base">Against {baseBranch}</p>
      {diff === '' ? (
        <Empty
          variant="compact"
          label="Every file is as in the base branch. Station doesn’t compare submodules."
        />
      ) : (
        <LazyBoundary
          load={loadDiff}
          surface={{ id: 'branch-diff', label: 'the changes' }}
          pending={<LoadingDots />}
          componentProps={{
            diff,
            observationKey: `${conversationId}:${branch}`,
          }}
        />
      )}
    </>
  );
}

/** The list of branches when there are several, and what changed on one. */
export default function BranchesLeftDialog({
  conversationId,
  branches,
  more,
  onClose,
}: {
  conversationId: string;
  branches: readonly WorktreeBranchLeft[];
  more: number;
  onClose: () => void;
}) {
  const several = branches.length + more > 1;
  const [chosen, setChosen] = useState(several ? undefined : branches[0]);
  // The list has only the chats one may read.
  const { data: titles } = useOrchestrationSessionsQuery({
    select: titlesByBranchName,
  });
  const names = new Map(titles);
  return (
    <Dialog
      title={chosen ? 'Changes on this branch' : 'Where the commits are'}
      closeLabel="Close changes"
      size="lg"
      onClose={onClose}
    >
      {chosen ? (
        <>
          {several && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setChosen(undefined)}
            >
              All branches
            </Button>
          )}
          <BranchName branch={chosen.branch} />
          <BranchChanges
            conversationId={conversationId}
            branch={chosen.branch}
          />
        </>
      ) : (
        <>
          {branches.map((left) => (
            <PageRow
              key={left.branch}
              title={stationBranchLabel(left.branch, names)}
              description={[
                left.commits && plural(left.commits, 'commit'),
                commitAge(left.at),
              ]
                .filter(Boolean)
                .join(' · ')}
              onSelect={() => setChosen(left)}
            />
          ))}
          {more > 0 && (
            <p className="branches-left-view__base">
              {more === 1 ? '1 more is' : `${more} more are`} in the branch list
              of the Project’s folder, under the branches of agents.
            </p>
          )}
        </>
      )}
    </Dialog>
  );
}
