import type { TrackerKind } from '@kontourai/station-contracts/work-item-provider';
import { lazy, Suspense, useState } from 'react';
import { Button } from '../../components/Button';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

const TrackerIssues = lazy(() => import('./TrackerIssues'));
export function TrackerButton({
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
        <Suspense fallback={<span role="status">Loading…</span>}>
          <TrackerIssues
            key={identity}
            slug={slug}
            taskId={taskId}
            initial={initial}
            onOpen={(id) => {
              setOpen(undefined);
              onOpen?.(id);
            }}
            onClose={() => setOpen(undefined)}
          />
        </Suspense>
      )}
    </>
  );
}
