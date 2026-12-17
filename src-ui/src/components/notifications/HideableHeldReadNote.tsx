import type { ComponentProps } from 'react';
import { useOnline } from '../../hooks/useOnline';
import { HeldReadNote } from '../state/ReadFailure';
import { useWarningVisibility } from './hidden-warnings';

export function HideableHeldReadNote({
  warning,
  settling = false,
  ...props
}: Omit<ComponentProps<typeof HeldReadNote>, 'onHide'> & {
  warning: {
    id: string;
    label: string;
    facts: readonly unknown[];
    /** Replaces the default `[since, ...facts]` when the held time moves on its own. */
    fingerprint?: string;
  };
  /**
   * The read has not answered yet (a retry in flight, or a refetch that reset
   * it to pending): neither the same failure nor a recovery. A hidden choice
   * is neither forgotten nor shown again until the answer arrives.
   */
  settling?: boolean;
}) {
  const online = useOnline();
  const { hidden, stored, onHide } = useWarningVisibility(
    warning.id,
    !online || settling
      ? undefined
      : props.failed
        ? {
            label: warning.label,
            fingerprint:
              warning.fingerprint ??
              JSON.stringify([props.since, ...warning.facts]),
          }
        : null,
  );
  return online && (hidden || (settling && stored)) ? null : (
    <HeldReadNote {...props} onHide={onHide} />
  );
}
