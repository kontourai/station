import type { PluginLifecycleProposal } from '@kontourai/station-contracts/plugin';
import {
  usePluginPaneAppBoardsQuery,
  usePluginPaneAppRemovalCapability,
} from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { PluginProposalSummary } from '../../components/plugins/PluginProposalSummary';
import {
  ResponsiveDialogSurface,
  ResponsiveSurfaceActions,
} from '../../components/ResponsiveDialogSurface';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import '../PluginManagementView.css';

/** Said when a plugin was removed and its apps could not be. */
export function appsKeptMessage(name: string): string {
  return `Removed ${name}. Its apps are still in your sidebar.`;
}

const listNames = (names: readonly string[]) =>
  new Intl.ListFormat('en', { type: 'conjunction' }).format(names);

/**
 * The one question Station asks before removing an installed plugin, wherever
 * the Remove is pressed: Apps › Library and the Added cards in Apps › Discover.
 *
 * With the Plugin apps preview on, it also names the person's apps that Add
 * to my apps made from the plugin's panes (#6086). The unchanged ones go with
 * the plugin: `onConfirm` receives their slugs, for the caller to remove once
 * the plugin is. The ones the person renamed or added tabs to stay.
 */
export function RemovePluginModal({
  name,
  pluginName,
  retainsData = false,
  bringsAgents = false,
  proposal = null,
  returnFocusTarget,
  onCancel,
  onConfirm,
}: {
  /** What the person sees named in the question. */
  name: string;
  /** The installed plugin's name, whose apps the question also names. */
  pluginName?: string;
  /** The plugin keeps its stored data and code versions after removal. */
  retainsData?: boolean;
  /** The plugin added Agents. They go with it; the chats with them do not. */
  bringsAgents?: boolean;
  /** An agent's removal proposal being completed, shown for provenance. */
  proposal?: PluginLifecycleProposal | null;
  returnFocusTarget?: HTMLElement | null;
  onCancel: () => void;
  /** `appSlugs`: the apps named to go with the plugin. */
  onConfirm: (appSlugs: string[]) => void;
}) {
  const previewOn = useSurfaceVisibilityFlags().has('pane-apps');
  const capability = usePluginPaneAppRemovalCapability(
    previewOn && Boolean(pluginName),
  );
  const checksApps =
    previewOn && Boolean(pluginName) && capability.data === true;
  const apps = usePluginPaneAppBoardsQuery(pluginName ?? '', {
    enabled: checksApps,
  });
  const checking = checksApps && apps.isPending;
  const removes = (checksApps && apps.data?.remove) || [];
  const keeps = (checksApps && apps.data?.keep) || [];
  return (
    <ResponsiveDialogSurface
      layer="dialog"
      onClose={onCancel}
      returnFocusTarget={returnFocusTarget}
      ariaLabelledBy="remove-plugin-title"
      overlayClassName="plugins__confirm-overlay"
      panelClassName="plugins__confirm"
    >
      <h3 id="remove-plugin-title">Remove plugin</h3>
      <p>
        Remove &ldquo;{name}&rdquo; from Station?
        {retainsData
          ? ' Its stored data and code versions will be retained.'
          : ' This cannot be undone.'}
        {bringsAgents && ' Your chats with its agents stay in your chat list.'}
      </p>
      {checking && <SkeletonBlock count={1} label="Checking your apps" />}
      {removes.length > 0 && (
        <p data-testid="remove-plugin-apps">
          Also removes {listNames(removes.map((app) => app.name))} from your
          apps.
        </p>
      )}
      {keeps.length > 0 && (
        <p data-testid="remove-plugin-kept">
          You changed {listNames(keeps.map((app) => app.name))}, so{' '}
          {keeps.length === 1
            ? 'it stays in your apps and shows as unavailable.'
            : 'they stay in your apps and show as unavailable.'}
        </p>
      )}
      {checksApps && apps.isError && (
        <ErrorState
          variant="compact"
          className="plugins__confirm-error"
          title="Could not check your apps"
          description="Removing now keeps its apps in your sidebar."
          action={<Button onClick={() => apps.refetch()}>Try again</Button>}
        />
      )}
      {proposal?.kind === 'remove' && proposal.pluginName === name && (
        <PluginProposalSummary
          author={proposal.author}
          rationale={proposal.rationale}
          testId="remove-plugin-proposal"
        />
      )}
      <ResponsiveSurfaceActions className="plugins__confirm-actions">
        <button
          type="button"
          className="plugins__confirm-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="plugins__confirm-delete"
          disabled={checking}
          onClick={() => onConfirm(removes.map((app) => app.slug))}
        >
          Remove
        </button>
      </ResponsiveSurfaceActions>
    </ResponsiveDialogSurface>
  );
}
