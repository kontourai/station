import { useState } from 'react';
import { Button } from '../Button';
import { ConfirmModal } from '../modals/ConfirmModal';

/** A poll can replace one uncertain installer with another while the dialog is open. */
export function ConfirmInstallerEnded({
  number,
  hostName,
  onConfirm,
  size = 'md',
}: {
  number: string;
  hostName: string;
  onConfirm: () => void;
  size?: 'sm' | 'md';
}) {
  const [confirming, setConfirming] = useState<string>();
  return (
    <>
      <Button size={size} onClick={() => setConfirming(number)}>
        It has ended
      </Button>
      <ConfirmModal
        isOpen={confirming === number}
        title={`Has the installer ended on ${hostName}?`}
        message="Station can’t see it any more. If it still runs, another installation could get in its way."
        confirmLabel="It has ended"
        cancelLabel="Cancel"
        onCancel={() => setConfirming(undefined)}
        onConfirm={() => {
          setConfirming(undefined);
          onConfirm();
        }}
      />
    </>
  );
}
