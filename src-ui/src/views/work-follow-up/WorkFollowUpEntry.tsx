import { type ReactNode, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';
import { SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

export interface WorkScope {
  slug?: string;
  projectPicker?: ReactNode;
}
const loadDraft = () => import('./ReviewDraft');
const loadReview = () => import('./WorkReviewDialog');
const loadMap = () => import('./WorkFollowUp');
export default function WorkFollowUpEntry({
  projectPicker,
  ...props
}: WorkScope) {
  const scope = useHostRequestAuthorityScope();
  const [dialog, setDialog] = useState<'draft' | 'review'>();
  const [open, setOpen] = useState(false);
  if (!scope?.isCurrent()) return null;
  return (
    <div>
      <ActionRow
        primaryFirst
        primary={
          <Button aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide follow-ups' : 'Follow-ups'}
          </Button>
        }
        secondary={
          <Button onClick={() => setDialog('review')}>
            Review blocked Tasks…
          </Button>
        }
        overflowLabel="More review actions"
        overflow={[
          {
            key: 'draft',
            label: 'Draft review…',
            onSelect: () => setDialog('draft'),
          },
        ]}
      />
      {dialog === 'draft' && (
        <LazyBoundary
          load={loadDraft}
          opens={{ title: 'Draft review', closeLabel: 'Close review' }}
          componentProps={{ onClose: () => setDialog(undefined) }}
        />
      )}
      {dialog === 'review' && (
        <LazyBoundary
          load={loadReview}
          opens={{ title: 'Review blocked Tasks', closeLabel: 'Close review' }}
          componentProps={{
            projectSlug: props.slug,
            onClose: () => setDialog(undefined),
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
