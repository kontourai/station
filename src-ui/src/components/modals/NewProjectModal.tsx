import { useNewProjectModalState } from '../../hooks/useNewProjectModalState';
import { NewProjectModalContent } from './NewProjectModalContent';
import './NewProjectModal.css';

export interface NewProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated?: (slug: string) => void;
  returnFocusTarget?: HTMLElement | null;
}

/** The route modal and the Project picker share the same setup flow. */
export function NewProjectModal({
  isOpen,
  onClose,
  onCreated,
  returnFocusTarget,
}: NewProjectModalProps) {
  const state = useNewProjectModalState(isOpen, onClose, onCreated);
  if (!isOpen) return null;

  return (
    <NewProjectModalContent
      state={state}
      onClose={onClose}
      historyMode={onCreated ? 'entry' : 'route'}
      returnFocusTarget={returnFocusTarget}
    />
  );
}
