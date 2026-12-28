import type { WorktreeBranchLeft } from '@kontourai/station-contracts/workspace-isolation';
import { useState } from 'react';
import { plural } from '../../utils/plural';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import './BranchesLeft.css';

const loadDialog = () => import('./BranchesLeftDialog');

/** "13 commits are on 2 branches", or without a number that isn't known. */
function whereTheyAre(branches: readonly WorktreeBranchLeft[], more: number) {
  const known = more === 0 && branches.every(({ commits }) => commits);
  const total = branches.reduce((sum, { commits = 0 }) => sum + commits, 0);
  const count = branches.length + more;
  if (!known)
    return count === 1
      ? 'Its commits are on a branch of their own'
      : `Its commits are on ${count} branches`;
  const verb = total === 1 ? 'is' : 'are';
  return `${plural(total, 'commit')} ${verb} on ${
    count > 1
      ? `${count} branches`
      : `a branch of ${total === 1 ? 'its' : 'their'} own`
  }`;
}

/**
 * Where the commits of a removed copy are, because its base branch doesn't
 * have them. It says it for a person; the names are for whoever uses Git.
 */
export function BranchesLeft({
  conversationId,
  branches,
  more = 0,
}: {
  conversationId: string;
  branches: readonly WorktreeBranchLeft[];
  /** Further ones whose names didn't fit into the record. */
  more?: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <span className="branches-left">
      <span title={branches.map(({ branch }) => branch).join('\n')}>
        {whereTheyAre(branches, more)}
      </span>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Show changes
      </Button>
      {open && (
        <LazyBoundary
          load={loadDialog}
          surface={{ id: 'branches-left', label: 'the changes' }}
          pending={null}
          componentProps={{
            conversationId,
            branches,
            more,
            onClose: () => setOpen(false),
          }}
        />
      )}
    </span>
  );
}
