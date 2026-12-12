import type { ComponentProps } from 'react';
import { useOnline } from '../../hooks/useOnline';
import { HeldReadNote } from '../state/ReadFailure';
import { useWarningVisibility } from './hidden-warnings';

export function HideableHeldReadNote({
  warning,
  ...props
}: Omit<ComponentProps<typeof HeldReadNote>, 'onHide'> & {
  warning: { id: string; label: string; facts: readonly unknown[] };
}) {
  const online = useOnline();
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
  return online && hidden ? null : <HeldReadNote {...props} onHide={onHide} />;
}
