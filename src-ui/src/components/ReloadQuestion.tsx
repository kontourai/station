import { useEffect, useState } from 'react';
import { askBeforeReload } from '../lib/reload-station';
import { ConfirmModal } from './modals/ConfirmModal';

/** Asks before a reload that somebody pressed. */
export function ReloadQuestion() {
  const [go, setGo] = useState<() => void>();
  useEffect(() => askBeforeReload((next) => setGo(() => next)), []);
  return (
    <ConfirmModal
      isOpen={Boolean(go)}
      title="Reload Station?"
      message="Text you haven’t sent may be lost."
      confirmLabel="Reload"
      onConfirm={go}
      onCancel={() => setGo(undefined)}
      role="alertdialog"
      variant="warning"
    />
  );
}
