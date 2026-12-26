import type { TaskIdentity } from '@kontourai/station-contracts/task-graph';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';
import { SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

export interface WorkScope {
  slug?: string;
  task?: TaskIdentity;
  /** Opened from a menu, which also closes it: no button of its own. */
  shown?: boolean;
}
const loadMap = () => import('./WorkFollowUp');
export default function WorkFollowUpEntry({ shown, ...props }: WorkScope) {
  const scope = useHostRequestAuthorityScope();
  const [open, setOpen] = useState(false);
  if (!scope?.isCurrent()) return null;
  return (
    <div>
      {!shown && (
        <Button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide work map' : 'Work map'}
        </Button>
      )}
      {(open || shown) && (
        <LazyBoundary
          key={JSON.stringify([
            scope.apiBase,
            scope.authorityKey,
            props.slug,
            props.task,
          ])}
          load={loadMap}
          componentProps={props}
          pending={<SkeletonList count={2} label="Loading work map" />}
        />
      )}
    </div>
  );
}
