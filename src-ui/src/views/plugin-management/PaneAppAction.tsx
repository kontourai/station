import {
  useAddPluginLayoutAppMutation,
  useAddPluginPaneAppMutation,
  useFeaturePreviewsQuery,
  usePluginLayoutAppsCapability,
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
  return (
    <AddToMyApps
      previewOn={previewOn}
      capability={capability}
      name={paneName}
      pending={add.isPending}
      error={add.error}
      add={(onAdded) =>
        add.mutate(
          { plugin: pluginName, paneId: workspacePaneId },
          { onSuccess: onAdded },
        )
      }
    />
  );
}

/**
 * The same action for an installed plugin's layout (#5462): the person's
 * own Board with the layout's tabs, an Apps row in the sidebar. Gated on the
 * same preview and on `pluginLayoutApps`.
 */
export function LayoutAppAction({
  pluginName,
  layoutSlug,
  layoutName,
}: {
  pluginName: string;
  layoutSlug: string;
  layoutName: string;
}) {
  const previewOn = useSurfaceVisibilityFlags().has('pane-apps');
  const capability = usePluginLayoutAppsCapability(previewOn);
  const add = useAddPluginLayoutAppMutation();
  return (
    <AddToMyApps
      previewOn={previewOn}
      capability={capability}
      name={layoutName}
      pending={add.isPending}
      error={add.error}
      add={(onAdded) =>
        add.mutate({ plugin: pluginName, layoutSlug }, { onSuccess: onAdded })
      }
    />
  );
}

function AddToMyApps({
  previewOn,
  capability,
  name,
  pending,
  error,
  add,
}: {
  previewOn: boolean;
  capability: {
    refetch: () => unknown;
    isError: boolean;
    isPending: boolean;
    data: boolean | null | undefined;
  };
  name: string;
  pending: boolean;
  error: Error | null;
  add: (onAdded: (board: { slug: string }) => void) => void;
}) {
  const { navigate } = useNavigation();
  if (!previewOn || capability.data !== true || capability.isError)
    return <AppSupport previewOn={previewOn} capability={capability} />;
  const addApp = () => add((board) => navigate(boardPath(board.slug)));
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className="plugins__contribution-action"
        aria-label={`Add ${name} to my apps`}
        disabled={pending}
        onClick={addApp}
      >
        {pending ? 'Adding…' : 'Add to my apps'}
      </Button>
      {error && (
        <ErrorState
          variant="compact"
          className="plugins__contribution-error"
          title={`Could not add ${name}`}
          description={describeStationFailure(error).body}
          action={<Button onClick={addApp}>Try again</Button>}
        />
      )}
    </>
  );
}

function AppSupport({
  previewOn,
  capability,
}: Pick<Parameters<typeof AddToMyApps>[0], 'previewOn' | 'capability'>) {
  const { navigate } = useNavigation();
  const previews = useFeaturePreviewsQuery();
  if (
    previews.isError ||
    (previewOn &&
      (capability.isError ||
        (!capability.isPending && capability.data === null)))
  ) {
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t check app support"
        action={
          <Button
            onClick={() =>
              void (previews.isError ? previews : capability).refetch()
            }
          >
            Retry
          </Button>
        }
      />
    );
  }
  if (!previewOn) {
    if (!previews.data?.some((preview) => preview.id === 'pane-apps'))
      return null;
    return (
      <div className="plugins__launch">
        <span>
          Enable the plugin apps preview to add this screen to your sidebar.
        </span>
        <Button
          onClick={() =>
            navigate(
              '/settings?view=feature-previews&highlight=feature-previews',
            )
          }
        >
          Feature previews
        </Button>
      </div>
    );
  }
  if (capability.isPending) return null;
  if (capability.data !== true)
    return (
      <span className="plugins__contribution-action plugins__contribution-note">
        Update Station to add this to your apps.
      </span>
    );
  return null;
}
