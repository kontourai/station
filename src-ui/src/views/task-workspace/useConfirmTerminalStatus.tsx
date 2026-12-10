import { useState } from 'react';
import { ConfirmModal } from '../../components/modals/ConfirmModal';

const copy = {
  done: {
    title: 'Mark this Task done?',
    message:
      "A done Task can't be moved back. Its chats, files and pull requests are kept.",
    confirmLabel: 'Mark done',
    cancelLabel: 'Not now',
  },
  canceled: {
    title: 'Cancel this Task?',
    message:
      "A canceled Task can't be moved back. Its chats and files are kept.",
    confirmLabel: 'Cancel Task',
    cancelLabel: 'Keep Task',
  },
} as const;

export function useConfirmTerminalStatus() {
  const [decision, setDecision] = useState<{
    status: keyof typeof copy;
    onConfirm(): void;
  }>();
  return {
    confirmStatusChange(status: keyof typeof copy, onConfirm: () => void) {
      setDecision({ status, onConfirm });
    },
    modal: decision && (
      <ConfirmModal
        isOpen
        {...copy[decision.status]}
        variant={decision.status === 'canceled' ? 'danger' : 'default'}
        overlayClassName="responsive-sheet"
        onCancel={() => setDecision(undefined)}
        onConfirm={() => {
          setDecision(undefined);
          decision.onConfirm();
        }}
      />
    ),
  };
}
