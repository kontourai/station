import type { DelegatedTaskHandle } from '@kontourai/station-sdk';
import { useCallback } from 'react';
import { useToast } from '../../contexts/ToastContext';
import { useShowSurface } from '../../contexts/useShowSurface';

/** Only an Activity record on this Station can be opened in its dock. */
export function useTaskStartedNotice(beforeNavigate: () => void) {
  const { showToast } = useToast();
  const showSurface = useShowSurface();
  return useCallback(
    (
      task: Pick<DelegatedTaskHandle, 'activityThreadId'>,
      stationName: string,
    ) => {
      const session = task.activityThreadId;
      const message = `Task started on ${stationName}.`;
      if (!session) {
        showToast(message);
        return;
      }
      showToast(message, session, 10_000, [
        {
          label: 'Open task',
          opensDestination: true,
          variant: 'primary',
          onClick: () => {
            beforeNavigate();
            showSurface('chat', { session });
          },
        },
      ]);
    },
    [beforeNavigate, showSurface, showToast],
  );
}
