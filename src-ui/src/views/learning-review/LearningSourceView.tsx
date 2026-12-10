import type { ReactNode } from 'react';
import { Dialog } from '../../components/Dialog';
import './LearningSourceDialog.css';

export function LearningSourceView({
  onClose,
  footer,
  children,
}: {
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog
      title="Learning source"
      closeLabel="Close learning source"
      onClose={onClose}
      size="lg"
      footer={footer}
    >
      <div className="learning-source-body">{children}</div>
    </Dialog>
  );
}
