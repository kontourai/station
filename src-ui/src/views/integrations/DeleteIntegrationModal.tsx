import { ConfirmModal } from '../../components/modals/ConfirmModal';

export function DeleteIntegrationModal({
  integrationName,
  onCancel,
  onConfirm,
}: {
  integrationName: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmModal
      isOpen
      title="Remove tool server"
      message={`Remove “${integrationName}”? Agents that use it lose access to its tools.`}
      confirmLabel="Remove"
      variant="danger"
      role="alertdialog"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
