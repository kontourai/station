import {
  useAddPluginPaneAppMutation,
  usePluginPaneAppsCapability,
} from '@kontourai/station-sdk';
import { boardPath } from '../../app-shell/board-route';
import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { describeStationFailure } from '../../utils/stationFailure';

/**
 * "Add to my apps" for an installed plugin's pane that needs no project
 * (#6000). It makes the person's own Board for the pane, which the sidebar
 * lists under Apps, then opens it. Adding it again opens the same one.
 *
 * Shown only with the Plugin apps preview on, and only once the host says
 * it can (`pluginPaneApps`): an older host answers the route 404.
 */
export function PaneAppAction({
  pluginName,
  workspacePaneId,
  paneName,
}: {
  pluginName: string;
  workspacePaneId: string;
  paneName: string;
}) {
  const previewOn = useSurfaceVisibilityFlags().has('pane-apps');
  const capability = usePluginPaneAppsCapability(previewOn);
  const add = useAddPluginPaneAppMutation();
  const { navigate } = useNavigation();
  if (!previewOn || capability.isPending || capability.data === null)
    return null;
  if (capability.data !== true)
    return (
      <span className="plugins__contribution-action plugins__contribution-note">
        Update Station to add this to your apps.
      </span>
    );
  const addApp = () =>
    add.mutate(
      { plugin: pluginName, paneId: workspacePaneId },
      { onSuccess: (board) => navigate(boardPath(board.slug)) },
    );
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className="plugins__contribution-action"
        aria-label={`Add ${paneName} to my apps`}
        disabled={add.isPending}
        onClick={addApp}
      >
        {add.isPending ? 'Adding…' : 'Add to my apps'}
      </Button>
      {add.error && (
        <ErrorState
          variant="compact"
          className="plugins__contribution-error"
          title={`Could not add ${paneName}`}
          description={describeStationFailure(add.error).body}
          action={<Button onClick={addApp}>Try again</Button>}
        />
      )}
    </>
  );
}
