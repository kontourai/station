import type { ComponentProps } from 'react';
import { useOnline } from '../../hooks/useOnline';
import { type UpdatingSource, useUpdating } from '../refresh/updatingSource';
import { HeldReadNote } from '../state/ReadFailure';
import { useWarningVisibility } from './hidden-warnings';

export function HideableHeldReadNote({
  warning,
  retrying,
  ...props
}: Omit<ComponentProps<typeof HeldReadNote>, 'onHide' | 'retrying'> & {
  warning: { id: string; label: string; facts: readonly unknown[] };
  /** A source keeps background-read churn inside this note. */
  retrying?: boolean | UpdatingSource;
}) {
  const online = useOnline();
  const busy = useUpdating(retrying);
  const { hidden, onHide } = useWarningVisibility(
    warning.id,
    !online
      ? undefined
      : props.failed
        ? {
            label: warning.label,
            fingerprint: JSON.stringify([props.since, ...warning.facts]),
          }
        : null,
  );
  return online && hidden ? null : (
    <HeldReadNote {...props} retrying={busy} onHide={onHide} />
  );
}
