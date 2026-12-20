import type { TrackerKind } from '@kontourai/station-contracts/work-item-provider';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';
import { SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

const loadTrackerIssues = () => import('./TrackerIssues');
export function IssueTrackerButton({
  slug,
  taskId,
  initial,
  onOpen,
}: {
  slug: string;
  taskId?: string;
  initial?: TrackerKind;
  onOpen?: (id: string) => void;
}) {
  const scope = useHostRequestAuthorityScope();
  const identity = JSON.stringify([
    scope?.apiBase,
    scope?.authorityKey,
    slug,
    taskId,
  ]);
  const [open, setOpen] = useState<string>();
  if (!scope) return null;
  return (
    <>
      <Button onClick={() => setOpen(identity)}>
        {taskId ? 'Review issue' : 'Trackers'}
      </Button>
      {open === identity && (
        <LazyBoundary
          key={identity}
          load={loadTrackerIssues}
          pending={<SkeletonBlock count={1} label="Loading trackers" />}
          componentProps={{
            slug,
            taskId,
            initial,
            onOpen: (id: string) => {
              setOpen(undefined);
              onOpen?.(id);
            },
            onClose: () => setOpen(undefined),
          }}
        />
      )}
    </>
  );
}
