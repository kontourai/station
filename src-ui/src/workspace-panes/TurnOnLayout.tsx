import { useRegistryLayoutActionMutation } from '@kontourai/station-sdk';
import { Button } from '../components/Button';
import { ResponsiveSurfaceActions } from '../components/ResponsiveDialogSurface';
import { userFacingErrorMessage } from '../utils/errorText';

/**
 * Turns a layout on again from a pane it switched off: Browse layouts' Enable.
 * The pane comes back by itself when Station announces the change.
 */
export function TurnOnLayout({
  layout,
}: {
  layout: { id: string; name: string };
}) {
  const action = useRegistryLayoutActionMutation();
  return (
    <>
      <ResponsiveSurfaceActions>
        <Button
          pending={action.isPending}
          onClick={() => action.mutate({ id: layout.id, action: 'enable' })}
        >
          Turn on {layout.name}
        </Button>
      </ResponsiveSurfaceActions>
      {action.error && (
        <p role="status">{userFacingErrorMessage(action.error)}</p>
      )}
    </>
  );
}
