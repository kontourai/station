import { useState } from 'react';
import { ConfirmModal } from '../components/modals/ConfirmModal';

type Action = 'browser' | 'device' | 'power';

export function useSessionEnd() {
  const [request, setRequest] = useState<{
    kind: Action;
    run: () => void;
  } | null>(null);
  const power = request?.kind === 'power';
  return {
    ask: (kind: Action, run: () => void) => setRequest({ kind, run }),
    dialog: request && (
      <ConfirmModal
        isOpen
        variant="danger"
        title={
          power ? 'Power off this device?' : 'End this session for everyone?'
        }
        message={
          power
            ? 'This stops the device and disconnects everyone watching.'
            : request.kind === 'browser'
              ? 'This closes the browser tab for all viewers. Unsaved changes may be lost.'
              : 'All viewers will disconnect. The device will keep running.'
        }
        confirmLabel={power ? 'Power off' : 'End session'}
        onCancel={() => setRequest(null)}
        onConfirm={() => {
          setRequest(null);
          request.run();
        }}
      />
    ),
  };
}
