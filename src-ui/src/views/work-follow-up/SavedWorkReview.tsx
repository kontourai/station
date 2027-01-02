import type { usePersonalLayoutQuery } from '@kontourai/station-sdk';
import { useEffect } from 'react';
import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ErrorState, SkeletonList } from '../../components/state';

const loadReview = () => import('./WorkReview');

export function SavedWorkReview({
  query,
  slug,
  dockId,
}: {
  query: ReturnType<typeof usePersonalLayoutQuery>;
  slug: string;
  dockId?: string;
}) {
  const { data, error, isFetchedAfterMount, isFetching, refetch } = query;
  // A cached definition may no longer be admitted. Only re-read on a cache hit,
  // leaving the ordinary Layout hosts' mount and polling policies intact.
  useEffect(() => {
    if (!error && !isFetching && !isFetchedAfterMount)
      void refetch({ cancelRefetch: false });
  }, [error, isFetching, isFetchedAfterMount, refetch]);

  const pending = <SkeletonList count={3} label="Checking private view" />;
  if (!error && (isFetching || !isFetchedAfterMount)) return pending;
  if (error || !data || data.slug !== slug || (dockId && data.id !== dockId))
    return (
      <ErrorState
        title="Private view unavailable"
        action={<Button onClick={() => refetch()}>Retry</Button>}
      />
    );
  return (
    <LazyBoundary
      load={loadReview}
      componentProps={{ saved: data, docked: !!dockId }}
      pending={pending}
    />
  );
}
