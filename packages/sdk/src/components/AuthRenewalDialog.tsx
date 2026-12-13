import { ActionControl } from './ActionControl';
import { PackageDialog } from './PackageDialog';

export function AuthRenewalDialog({
  provider,
  isRenewing,
  onClose,
  onRenew,
  returnFocusTarget,
}: {
  provider: string;
  isRenewing: boolean;
  onClose: () => void;
  onRenew: () => void;
  returnFocusTarget: HTMLElement;
}) {
  return (
    <PackageDialog
      title="Renew authentication"
      className="auth-renewal-dialog"
      onClose={onClose}
      returnFocusTarget={returnFocusTarget}
      footer={
        <>
          <ActionControl type="button" onClick={onClose} variant="secondary">
            Cancel
          </ActionControl>
          <ActionControl
            type="button"
            onClick={() => {
              onClose();
              onRenew();
            }}
            disabled={isRenewing}
            variant="primary"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <title>Open terminal</title>
              <polyline points="4 17 10 11 4 5" />
              <line x1="12" y1="19" x2="20" y2="19" />
            </svg>
            Open terminal
          </ActionControl>
        </>
      }
    >
      <p className="auth-renewal-description">
        This will attempt to renew your authentication. Provider: {provider}
      </p>
    </PackageDialog>
  );
}
