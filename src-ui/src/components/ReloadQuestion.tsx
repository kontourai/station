import { useEffect, useState } from 'react';
import { askBeforeReload } from '../lib/reload-station';
import { ConfirmModal } from './modals/ConfirmModal';

/** Asks before **Reload Station** loses what somebody typed or chose. */
export function ReloadQuestion() {
  const [go, setGo] = useState<() => void>();
  useEffect(() => askBeforeReload((next) => setGo(() => next)), []);
  return (
    <ConfirmModal
      isOpen={Boolean(go)}
      title="Reload with something unsent?"
      message="Text or files you added may not be sent yet, and would be gone after the reload."
      confirmLabel="Reload anyway"
      cancelLabel="Not yet"
      onConfirm={go}
      onCancel={() => setGo(undefined)}
      role="alertdialog"
      variant="warning"
    />
  );
}
