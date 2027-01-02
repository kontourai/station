import { Dialog } from '../../components/Dialog';
import WorkReview from './WorkReview';

export default function WorkReviewDialog({
  projectSlug,
  onClose,
}: {
  projectSlug?: string;
  onClose: () => void;
}) {
  return (
    <Dialog
      title="Review blocked Tasks"
      size="lg"
      closeLabel="Close review"
      onClose={onClose}
    >
      <WorkReview projectSlug={projectSlug} onNavigate={onClose} />
    </Dialog>
  );
}
