import type { WORKSPACE_BASIS_PANE_DESCRIPTOR_ID } from '@kontourai/station-basis-pane/workspace-basis-pane';
import type { WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-file-preview';
import type {
  WorkspacePaneDescriptor,
  WorkspacePaneInstance,
} from '@kontourai/station-contracts/workspace-pane';
import type {
  WorkspacePaneAvailability,
  WorkspacePaneAvailabilityAction,
  WorkspacePaneAvailabilityReasonCode,
  WorkspacePaneAvailabilityState,
} from '@kontourai/station-contracts/workspace-pane-availability';

/**
 * The catalog record consumed by availability presentations. The host joins
 * the resolver's availability result to its known descriptor and instance;
 * this component never infers a pane's renderer, host, or authorization.
 */
export interface WorkspacePaneAvailabilityCatalogEntry {
  descriptor: Pick<
    WorkspacePaneDescriptor,
    'id' | 'name' | 'description' | 'icon' | 'previewImage'
  > &
    /**
     * #765 F4: optional so hosts joining partial descriptor projections keep
     * compiling; when the full descriptor flows through (the resolved
     * catalog), the card uses it to pick the built-in pane's real tile glyph
     * instead of a first-letter placeholder. Display-only, exactly like
     * `icon`/`previewImage` — never used to infer host or authorization.
     */
    Partial<Pick<WorkspacePaneDescriptor, 'renderer'>>;
  /** Present only after this descriptor has a real placed occurrence. */
  instance?: Pick<WorkspacePaneInstance, 'instanceId'>;
  availability: WorkspacePaneAvailability;
  /**
   * The layout this pane comes from, when a person can turn it on and off.
   * Absent for a pane its plugin or Kit declares itself, or an older server.
   */
  layout?: { id: string; name: string };
  /** The app this pane comes from, when that app is turned off. */
  app?: string;
  /** A UI-local registry fact; it never changes the availability contract. */
  rendererGate?: 'remote-isolation' | 'app-off';
  /**
   * UI-local: the client facts that decide this pane's RENDERER have not
   * settled yet — the plugin registry is still loading its bundles, or app
   * config has not been read. Never part of the availability contract: it says
   * the answer is not in yet, not what the answer is.
   *
   * It exists because the resolver has no third value for "don't know yet". A
   * renderer that is not registered YET is indistinguishable, to the resolver,
   * from one that is gone — so on every cold load a plugin pane spent 3–10
   * seconds telling the reader it was "Temporarily unavailable", which is an
   * outage report for a page that was simply still loading.
   */
  rendererResolution?: 'pending';
}

interface WorkspacePaneAvailabilityPresentation {
  state: WorkspacePaneAvailabilityState;
  stateLabel: string;
  reasonCode: WorkspacePaneAvailabilityReasonCode;
  reasonLabel: string;
  action?: WorkspacePaneAvailabilityAction;
  actionLabel?: string;
  reviewExtensions?: boolean;
  /**
   * Someone turned this pane off: a choice, not a fault, so its reason is shown
   * without being asked for. `layout` or `app` is what to turn on again, if
   * anything is; `TurnedOffReason` shows it.
   */
  turnedOff?: { layout?: { id: string; name: string }; app?: string };
  /**
   * This presentation reports a fact still being determined, not a verdict.
   * A host may render a skeleton; every host at least stops saying "unavailable".
   */
  pending?: boolean;
}

const STATE_LABELS: Record<WorkspacePaneAvailabilityState, string> = {
  available: 'Available',
  'coming-soon': 'Coming soon',
  'not-configured': 'Setup needed',
  unsupported: 'Not supported here',
  'permission-required': 'Permission needed',
  'temporarily-unavailable': 'Temporarily unavailable',
};

const REASON_LABELS: Record<WorkspacePaneAvailabilityReasonCode, string> = {
  ready: 'This pane is ready to open.',
  'coming-soon': 'This pane has not rolled out yet.',
  'rollout-unknown': 'This pane’s rollout status has not been confirmed.',
  'installation-pending':
    'Plugin activation is pending. Review recovery in Apps › Library.',
  'installation-unavailable':
    'The plugin installation is unavailable. Check its status in Apps › Library.',
  // Follows “… is turned off”, so it does not say that again.
  'distribution-disabled': 'That applies to this whole Station.',
  'distribution-policy-unknown':
    'This pane’s distribution policy has not been confirmed.',
  'unsupported-host': 'This host does not support this pane.',
  'host-capability-unknown': 'Host support for this pane is not confirmed.',
  'unsupported-deployment': 'This deployment does not support this pane.',
  'deployment-capability-unknown':
    'Deployment support for this pane is not confirmed.',
  'renderer-missing': 'The pane renderer is currently unavailable.',
  'renderer-unknown': 'The pane renderer has not been confirmed.',
  'missing-project': 'Choose a Project before opening this pane.',
  'missing-task': 'Choose a Task before opening this pane.',
  'missing-workspace': 'Choose a workspace before opening this pane.',
  'missing-plugin-manifest': 'Choose a project folder with a plugin.json file.',
  'missing-git-repository': 'Choose a Git repository before opening this pane.',
  'context-unknown': 'Required workspace context has not been confirmed.',
  'configuration-missing':
    'Complete this pane’s configuration before opening it.',
  'configuration-unknown': 'This pane’s configuration has not been confirmed.',
  'permission-required':
    'Grant the required permission before opening this pane.',
  'permission-unknown': 'Permission for this pane has not been confirmed.',
  // #2067. NO PRODUCER TODAY — the server drops a hidden plugin's panes
  // from the catalogue entirely, so nothing resolves to this code and this
  // string is currently unreachable. It is kept because the reason code is
  // kept: see `WorkspacePaneAvailabilityInput.pluginVisibility` for the two
  // implementations that were removed rather than shipped inert.
  //
  // #2090's referenced-pane placeholder deliberately does NOT reuse this
  // string. Naming an operator and Settings is a cause and an action the
  // layout read cannot derive — it cannot tell a hidden plugin from one
  // that was never installed. Its sentence is
  // `LAYOUT_TAB_UNAVAILABLE_MESSAGE` in `src-ui/src/layouts/index.tsx`.
  //
  // Says the pane is not available TO THIS VIEWER and stops there.
  // It deliberately does not assert that a plugin exists, is installed, or
  // is merely unshared: a layout can name any descriptor id, so a message
  // that distinguished "real but hidden" from "no such pane" would be an
  // existence oracle. An operator who wants to share something reaches
  // Settings either way.
  'pane-not-available-to-viewer':
    'This pane is not available to you. An operator can share panes from Settings.',
  'health-unavailable':
    'The pane is temporarily unavailable. Try again shortly.',
  'health-unknown': 'The pane’s current health has not been confirmed.',
};

const ACTION_LABELS: Record<WorkspacePaneAvailabilityAction['code'], string> = {
  'enable-distribution': 'Enable pane',
  'select-project': 'Select Project',
  'select-task': 'Select Task',
  'select-workspace': 'Select workspace',
  'select-git-repository': 'Select Git repository',
  'complete-configuration': 'Complete setup',
  'request-permission': 'Request permission',
  'retry-availability-check': 'Check again',
  'view-rollout': 'Learn about rollout',
  'view-distribution-policy': 'View distribution policy',
  'view-context-requirements': 'View context requirements',
  'view-configuration-requirements': 'View setup requirements',
  'view-host-requirements': 'View host requirements',
  'view-deployment-requirements': 'View deployment requirements',
  'view-renderer-requirements': 'View renderer requirements',
  'view-permission-requirements': 'View permission requirements',
};

/**
 * Turns an authoritative, bounded availability result into shared copy. No
 * host diagnostics, paths, URLs, or renderer details enter this projection.
 */
const WORKSPACE_PANE_AVAILABILITY_PENDING_LABEL = 'Loading…';

// Checked against their owners by type only: importing the values would make
// this chunk load the Basis and File Preview modules just to choose copy.
const BASIS_DESCRIPTOR_ID =
  'pane:builtin:basis' satisfies typeof WORKSPACE_BASIS_PANE_DESCRIPTOR_ID;
const FILE_PREVIEW_DESCRIPTOR_ID =
  'pane:builtin:workspace-preview:file-preview' satisfies typeof WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR_ID;

/** A ready renderer alone gives neither the picker nor the palette a target. */
export function presentWorkspacePaneCatalogEntry(
  entry: WorkspacePaneAvailabilityCatalogEntry,
): WorkspacePaneAvailabilityPresentation {
  const presentation = presentWorkspacePaneAvailability(
    entry.availability,
    entry.rendererGate,
    entry.rendererResolution,
    entry.layout,
    entry.app,
  );
  if (entry.instance || presentation.state !== 'available') return presentation;
  const guidance =
    entry.descriptor.id === FILE_PREVIEW_DESCRIPTOR_ID
      ? 'Select a file in Files to preview it.'
      : entry.descriptor.id === BASIS_DESCRIPTOR_ID
        ? 'Open Basis from an answer or a Task.'
        : undefined;
  return {
    ...presentation,
    stateLabel: guidance ? 'How to open' : 'Details',
    reasonLabel: guidance ?? 'This pane can’t be opened here.',
  };
}

export function presentWorkspacePaneAvailability(
  availability: WorkspacePaneAvailability,
  rendererGate?: WorkspacePaneAvailabilityCatalogEntry['rendererGate'],
  rendererResolution?: WorkspacePaneAvailabilityCatalogEntry['rendererResolution'],
  layout?: WorkspacePaneAvailabilityCatalogEntry['layout'],
  app?: WorkspacePaneAvailabilityCatalogEntry['app'],
): WorkspacePaneAvailabilityPresentation {
  // Not "Setup needed": nothing is missing, somebody made this choice. A pane
  // its plugin or Kit declares itself has no layout to turn on again.
  if (availability.reason.code === 'distribution-disabled')
    return {
      state: availability.state,
      stateLabel: 'Turned off',
      reasonCode: availability.reason.code,
      reasonLabel: layout
        ? `It comes with the layout ${layout.name}.`
        : REASON_LABELS['distribution-disabled'],
      turnedOff: { layout },
    };
  const noRenderer =
    availability.reason.code === 'renderer-missing' ||
    availability.reason.code === 'renderer-unknown';
  // Known the moment its switch is used, also while the app list is read.
  if (rendererGate === 'app-off' && noRenderer)
    return {
      state: availability.state,
      stateLabel: 'Turned off',
      reasonCode: availability.reason.code,
      reasonLabel: 'The operator of this Station can turn it on.',
      turnedOff: { app },
    };
  if (rendererGate === 'remote-isolation' && noRenderer) {
    return {
      state: availability.state,
      stateLabel: 'Extensions are off on this device',
      reasonCode: availability.reason.code,
      reasonLabel: 'This pane needs extension code from the selected Station.',
      reviewExtensions: true,
    };
  }
  // Only where the UNSETTLED fact is the one that produced the refusal. A pane
  // refused for a permission or a missing Project is refused for a reason
  // already known, and replacing that with "Loading…" would hide the very
  // thing the reader can act on. Deliberately no action either: offering
  // "Check again" for something still in flight invents work for the reader.
  if (
    rendererResolution === 'pending' &&
    (availability.reason.code === 'renderer-missing' ||
      availability.reason.code === 'renderer-unknown')
  ) {
    return {
      state: availability.state,
      stateLabel: WORKSPACE_PANE_AVAILABILITY_PENDING_LABEL,
      reasonCode: availability.reason.code,
      reasonLabel: 'Checking whether this pane can open here.',
      pending: true,
    };
  }
  return {
    state: availability.state,
    stateLabel: STATE_LABELS[availability.state],
    reasonCode: availability.reason.code,
    reasonLabel: REASON_LABELS[availability.reason.code],
    action: availability.action,
    actionLabel: availability.action
      ? ACTION_LABELS[availability.action.code]
      : undefined,
  };
}
