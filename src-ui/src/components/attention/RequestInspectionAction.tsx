import type { AttentionRequestReference } from '@kontourai/station-contracts/attention';
import { captureReturnFocus } from '@kontourai/station-shared/return-focus';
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

export interface RequestInspectionSelection {
  reference: AttentionRequestReference;
  authority: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  focusReturn: HTMLElement[];
}

export function RequestInspectionSurface({
  selection,
  openHref,
  onClose,
}: {
  selection: RequestInspectionSelection;
  openHref?: string;
  onClose: () => void;
}) {
  return (
    <LazyBoundary
      load={loadRequestInspection}
      componentProps={{
        reference: selection.reference,
        authority: selection.authority,
        focusReturn: selection.focusReturn,
        openHref,
        onClose,
      }}
      pending={<SkeletonList count={1} label="Opening request inspection" />}
    />
  );
}

export function RequestInspectionAction({
  reference,
  openHref,
  compact = false,
  onInspect,
}: {
  reference: AttentionRequestReference;
  openHref?: string;
  compact?: boolean;
  onInspect?: (selection: RequestInspectionSelection) => void;
}) {
  const authority = useHostRequestAuthorityScope();
  const [selected, setSelected] = useState<RequestInspectionSelection | null>(
    null,
  );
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
          (onInspect ?? setSelected)({
            reference: { ...reference },
            authority,
            focusReturn: captureReturnFocus(event.currentTarget),
          });
        }}
      >
        {compact ? 'Inspect' : 'Inspect request'}
      </Action>
      {error ? <ErrorState variant="compact" title={error} /> : null}
      {selected ? (
        <RequestInspectionSurface
          selection={selected}
          openHref={openHref}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  );
}
