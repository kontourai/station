import type { AttentionRequestReference } from '@kontourai/station-contracts/attention';
import { useEffect, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import { NoticeAction } from '../notifications/NoticeAction';
import { ErrorState, SkeletonList } from '../state';

const loadRequestInspection = () =>
  import('./RequestInspectionDialog').then((module) => ({
    default: module.RequestInspectionDialog,
  }));

export function RequestInspectionAction({
  reference,
  openHref,
  compact = false,
}: {
  reference: AttentionRequestReference;
  openHref?: string;
  compact?: boolean;
}) {
  const authority = useHostRequestAuthorityScope();
  const [selected, setSelected] = useState<{
    reference: AttentionRequestReference;
    authority: NonNullable<typeof authority>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (
      selected &&
      (authority?.authorityKey !== selected.authority.authorityKey ||
        !selected.authority.isCurrent())
    )
      setSelected(null);
  }, [authority, selected]);
  const Action = compact ? Button : NoticeAction;
  return (
    <>
      <Action
        type="button"
        className={
          compact
            ? 'toast-card__action toast-card__action--link'
            : 'notice-action--primary'
        }
        variant={compact ? 'ghost' : undefined}
        tone={compact ? 'link' : undefined}
        size={compact ? 'sm' : undefined}
        onClick={(event) => {
          if (compact) event.stopPropagation();
          if (!authority?.isCurrent()) {
            setError('Reconnect to inspect this request.');
            return;
          }
          setError(null);
          setSelected({ reference: { ...reference }, authority });
        }}
      >
        {compact ? 'Inspect' : 'Inspect request'}
      </Action>
      {error ? <ErrorState variant="compact" title={error} /> : null}
      {selected ? (
        <LazyBoundary
          load={loadRequestInspection}
          componentProps={{
            ...selected,
            openHref,
            onClose: () => setSelected(null),
          }}
          pending={
            <SkeletonList count={1} label="Opening request inspection" />
          }
        />
      ) : null}
    </>
  );
}
