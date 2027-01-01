import { type ReactNode, useState } from 'react';
import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';
import { SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

export interface WorkScope {
  slug?: string;
  projectPicker?: ReactNode;
}
const loadReview = () => import('./WorkReviewDialog');
const loadMap = () => import('./WorkFollowUp');
export default function WorkFollowUpEntry({
  projectPicker,
  ...props
}: WorkScope) {
  const scope = useHostRequestAuthorityScope();
  const [review, setReview] = useState(false);
  const [open, setOpen] = useState(false);
  if (!scope?.isCurrent()) return null;
  return (
    <div>
      <Button aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide follow-ups' : 'Follow-ups'}
      </Button>
      <Button onClick={() => setReview(true)}>Review blocked Tasks…</Button>
      {review && (
        <LazyBoundary
          load={loadReview}
          opens={{ title: 'Review blocked Tasks', closeLabel: 'Close review' }}
          componentProps={{
            projectSlug: props.slug,
            onClose: () => setReview(false),
          }}
        />
      )}
      {open && projectPicker}
      {open && (
        <LazyBoundary
          key={JSON.stringify([scope.apiBase, scope.authorityKey, props.slug])}
          load={loadMap}
          componentProps={props}
          pending={<SkeletonList count={2} label="Loading follow-ups" />}
        />
      )}
    </div>
  );
}
