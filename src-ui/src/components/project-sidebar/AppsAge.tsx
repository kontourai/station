import { usePersonalLayoutsQuery } from '@kontourai/station-sdk';
import type { ComponentProps } from 'react';
import { useOwnFailure } from '../../hooks/useOwnFailure';
import { HeldReadNote, useRetainedReadFailure } from '../state';

/**
 * How old the Apps are, in the line of their heading. It reads the list itself,
 * because a folded section keeps its heading and not its rows. The time that
 * Projects already says is not said again.
 */
export function AppsAge({
  above,
}: Pick<ComponentProps<typeof HeldReadNote>, 'above'>) {
  const { data, error, errorUpdatedAt, dataUpdatedAt, fetchStatus, refetch } =
    usePersonalLayoutsQuery();
  const failure = useRetainedReadFailure(
    { data, error, errorUpdatedAt, fetchStatus },
    { held: true },
  );
  const failed = useOwnFailure(Boolean(failure?.held));
  if (!Array.isArray(data) || data.length === 0) return null;
  return (
    <HeldReadNote
      since={dataUpdatedAt}
      failed={failed}
      retrying={failure?.retrying}
      onRefresh={failure?.retryable ? () => void refetch() : undefined}
      above={above}
    />
  );
}
