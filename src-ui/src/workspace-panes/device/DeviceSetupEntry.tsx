import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { mobileDeviceInventoryQueryKey } from '@kontourai/station-sdk/mobile-devices-query';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';

// The wizard and its styles load only when someone opens it.
const loadWizard = () => import('./DeviceSetupWizard');

// The picker replaces the first-run card as soon as the helper answers.
// Keep the dialog mounted above both so setup can finish.
export function useDeviceSetupDialog(requestScope: ApiRequestScope) {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  return {
    openSetup: () => setOpen(true),
    dialog: open ? (
      <LazyBoundary
        load={loadWizard}
        opens={{ title: 'Set up devices', closeLabel: 'Close device setup' }}
        componentProps={{
          requestScope,
          onClose: () => {
            setOpen(false);
            void queryClient.invalidateQueries({
              queryKey: mobileDeviceInventoryQueryKey(requestScope),
            });
          },
        }}
      />
    ) : null,
  };
}

export function DeviceSetupEntry({
  requestScope,
  label = 'Set up devices',
  variant = 'primary',
}: {
  requestScope: ApiRequestScope;
  label?: string;
  variant?: 'primary' | 'secondary';
}) {
  const { openSetup, dialog } = useDeviceSetupDialog(requestScope);
  return (
    <>
      <Button variant={variant} onClick={openSetup}>
        {label}
      </Button>
      {dialog}
    </>
  );
}
