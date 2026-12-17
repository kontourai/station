import type { ComponentProps } from 'react';
import { useOnline } from '../../hooks/useOnline';
import { HeldReadNote } from '../state/ReadFailure';
import { useWarningVisibility } from './hidden-warnings';

export function HideableHeldReadNote({
  warning,
  settling = false,
  ...props
}: Omit<ComponentProps<typeof HeldReadNote>, 'onHide'> & {
  warning: { id: string; label: string; facts: readonly unknown[] };
  /**
   * A retry is in flight and has not answered: neither the same failure nor a
   * recovery, so a hidden choice is neither applied nor forgotten.
   */
  settling?: boolean;
}) {
  const online = useOnline();
  const { hidden, onHide } = useWarningVisibility(
    warning.id,
    !online || settling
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
