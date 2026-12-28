import { type ReactNode, useState } from 'react';
import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';
import { SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

export interface WorkScope {
  slug?: string;
  projectPicker?: ReactNode;
}
const loadMap = () => import('./WorkFollowUp');
export default function WorkFollowUpEntry({
  projectPicker,
  ...props
}: WorkScope) {
  const scope = useHostRequestAuthorityScope();
  const [open, setOpen] = useState(false);
  if (!scope?.isCurrent()) return null;
  return (
    <div>
      <Button aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide follow-ups' : 'Follow-ups'}
      </Button>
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
