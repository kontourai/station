import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { useDesktopSetup } from '../../platform/native/desktopSetup';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { Button } from '../Button';
import { PageRow } from '../PageRow';

/** Setup belongs to this app and stays reachable before any Station answers. */
export function DesktopSetupAction({ inline = false }: { inline?: boolean }) {
  const [setup] = useDesktopSetup(usePlatformProfile().isDesktop);
  if (!setup) return null;
  const action = (
    <Button
      size="sm"
      onClick={() => openConnectionsModal({ mode: 'desktop-setup' })}
    >
      Set up on this computer
    </Button>
  );
  if (inline) return action;
  return (
    <PageRow
      label="Local Station"
      description="Run Station on this computer while the app is open."
      control={action}
    />
  );
}
