import {
  WORKSPACE_HOME_PANE_DESCRIPTOR,
  WORKSPACE_HOME_PANE_INSTANCE,
} from '@kontourai/station-contracts/workspace-home-pane';
import type { WorkspaceHomeRoleStatus } from '@kontourai/station-contracts/workspace-home-role';
import { lazy, Suspense } from 'react';
import {
  RequiredSlotRenderBoundary,
  registerBuiltinRecovery,
} from '../app-shell/RequiredSlotRenderRecovery';
import { Button } from '../components/Button';
import { WorkListsUpdatingProbe } from '../components/refresh/WorkListsUpdatingProbe';
import { SkeletonList } from '../components/state';
import { useConfig } from '../contexts/ConfigContext';
import { useLocale } from '../i18n/LocaleContext';
import type { NavigationView } from '../types';
import { RequiredSlotHost } from '../workspace-panes/RequiredSlotHost';
import { WorkspacePaneFrame } from '../workspace-panes/WorkspacePaneFrame';
import { selectClientWorkspacePaneRenderer } from '../workspace-panes/workspacePaneRendererSelection';
import {
  HomeWorkspacePane,
  HomeWorkspacePaneBindingProvider,
} from './home/HomeWorkspacePane';
import { useHomeViewModel } from './home/useHomeViewModel';
import {
  useRevokeWorkspaceHomeRole,
  useWorkspaceHomeRoleStatus,
} from './home/useWorkspaceHomeRole';
import './HomeView.css';

const homeRecovery = registerBuiltinRecovery('Home');

// Lazy for the same reason `getBuiltinWorkspacePaneRenderer` is not imported
// here: the granted path exists only after an explicit grant, so the root
// route without one must not download its chunk.
const HomeRolePane = lazy(() =>
  import('./home/HomeRolePane').then((module) => ({
    default: module.HomeRolePane,
  })),
);

export function isBuiltinHomeSelected(mcpAppsEnabled: boolean): boolean {
  const selection = selectClientWorkspacePaneRenderer(
    WORKSPACE_HOME_PANE_DESCRIPTOR,
    { mcpAppsEnabled, instance: WORKSPACE_HOME_PANE_INSTANCE },
  );
  return (
    selection.state === 'selected' &&
    selection.candidate.source === 'primary' &&
    selection.candidate.renderer.kind === 'builtin-component'
  );
}

/**
 * Home's host.
 *
 * Mounts whichever renderer the Workspace Pane
 * selector admits for this build's fixed Home descriptor (archive#3122 stage
 * 2). That descriptor's primary renderer is the built-in component. The
 * built-in renders because `selectClientWorkspacePaneRenderer` selected it,
 * not because this file directly mounts a surface.
 *
 * The Home role reaches this host through exactly one seam: the
 * SERVER-derived `WorkspaceHomeRoleStatus` read through
 * `useWorkspaceHomeRoleStatus`. Browser storage is not grant authority:
 * the grant lives server-side and its production writer requires the
 * distinct-origin consent path. The SDK reparses the returned status through
 * the contract before rendering. This file never chooses between Home descriptors — with
 * no grant there is one, and with a grant the choice was the user's
 * explicit act, held by the role, not the host. `HomeRolePane` owns
 * granted-Pane selection, its recovery boundary (which falls back to the
 * built-in with a truthful reason — `RouteViewBoundary`'s Reload would
 * re-enter the failure), and every other fall back to the floor. A `lapsed`
 * status — the plugin uninstalled, changed version, or changed bytes since
 * approval — renders the floor plus the derived reason, never the granted
 * code and never any of its degradation rungs. For the BUILT-IN descriptor
 * there is still deliberately no fallback when selection refuses: rendering
 * Home anyway would make the selection above decorative.
 *
 * archive#3122's six-variant experiment concluded before this: the owner ran
 * them and picked, so the variant registry, selector store, switcher and
 * variant error boundary are gone and `HomeSurface` absorbed the two blocks
 * the winner contributed. That registry was a rival seam with no provenance,
 * capability gating or security kind; this is the Pane system instead.
 */
interface HomeViewProps {
  continuation: Extract<
    NavigationView,
    { type: 'layout' } | { type: 'project' }
  > | null;
  onNavigate: (view: NavigationView) => void;
}

function BuiltinHome({ continuation, onNavigate }: HomeViewProps) {
  const model = useHomeViewModel(onNavigate);
  return (
    <HomeWorkspacePaneBindingProvider
      binding={{ model, continuation, onNavigate }}
    >
      <WorkListsUpdatingProbe source={model.workUpdating} />
      <HomeWorkspacePane
        descriptor={WORKSPACE_HOME_PANE_DESCRIPTOR}
        instance={WORKSPACE_HOME_PANE_INSTANCE}
      />
    </HomeWorkspacePaneBindingProvider>
  );
}

export function HomeView({ continuation, onNavigate }: HomeViewProps) {
  const locale = useLocale();
  const config = useConfig();
  // The built-in is mounted directly rather than looked up through
  // `getBuiltinWorkspacePaneRenderer`, and only that lookup is skipped —
  // the authorization above is the shared one. The registry's component
  // table statically reaches Chat, the Coding panels, Flow and the evidence
  // inspectors (~800kB of chunk, measured), which the root route must not
  // download to render Home. `HomeWorkspacePane` is registered there under
  // the same renderer name, and a test pins that the registry resolves
  // Home's descriptor so the two cannot silently diverge.
  const builtinSelected = isBuiltinHomeSelected(config?.mcpUiHost !== false);

  // The un-removable floor (archive#3122): built once, used by both
  // branches below, so the granted path can only ever ADD a Pane above it —
  // there is no code path where a grant makes the built-in unreachable.
  const closeHome = () => onNavigate(continuation ?? { type: 'settings' });
  const builtinHome = builtinSelected ? (
    <RequiredSlotRenderBoundary registration={homeRecovery}>
      <BuiltinHome continuation={continuation} onNavigate={onNavigate} />
    </RequiredSlotRenderBoundary>
  ) : null;

  // The Home role. Absent, unresolved, or unreadable — the floor
  // states — this render is the stage-2 one. Granted, `HomeRolePane` owns
  // mounting the granted Pane, its recovery boundary, and every fall back
  // to the floor. Lapsed, the floor renders with the server-derived reason.
  const status = useWorkspaceHomeRoleStatus();
  const revoke = useRevokeWorkspaceHomeRole();

  return (
    // The shell owns the `main` landmark (`App.tsx`'s `#station-main`), so a
    // route renders a `section` inside it. Two `main` elements on one page is
    // not a stronger signal than one — it is an ambiguous landmark list and a
    // skip target that means two different things.
    <section className="home-view" aria-label={locale.ui('Home')}>
      {status?.state === 'lapsed' ? (
        <HomeRoleLapsedNotice status={status} onRevoke={revoke} />
      ) : null}
      <WorkspacePaneFrame
        instanceId={WORKSPACE_HOME_PANE_INSTANCE.instanceId}
        paneName="Home"
        readFailureContext={() => ({
          preferRetry: true,
          back: {
            label: 'Close Home',
            onBack: closeHome,
          },
        })}
      >
        <RequiredSlotHost
          slot="home"
          {...(builtinSelected
            ? { defaultAvailable: true }
            : {
                defaultAvailable: false,
                defaultFailureReason: 'selection-refused',
              })}
          unavailableAction={
            <Button {...locale.textProps} onClick={closeHome}>
              {locale.ui('Close Home')}
            </Button>
          }
          defaultContent={builtinHome}
          override={
            status?.state === 'granted'
              ? {
                  id: `workspace-home-role:${status.grant.grantedAt}`,
                  available: true,
                  content: (
                    <Suspense
                      fallback={
                        <SkeletonList
                          count={1}
                          label={locale.ui('Loading Home')}
                        />
                      }
                    >
                      <HomeRolePane
                        grant={status.grant}
                        builtinHome={builtinHome}
                        onRevoke={revoke}
                      />
                    </Suspense>
                  ),
                }
              : undefined
          }
        />
      </WorkspacePaneFrame>
    </section>
  );
}

const HOME_ROLE_LAPSE_EXPLANATIONS: Record<
  Extract<WorkspaceHomeRoleStatus, { state: 'lapsed' }>['reason'],
  string
> = {
  'plugin-missing': 'its plugin is no longer installed.',
  'pane-missing': 'its plugin no longer provides that pane.',
  'pane-disabled': 'its pane is disabled by distribution policy.',
  'version-changed':
    'its plugin’s installed version is not the one that was approved.',
  'code-changed': 'its plugin’s installed code changed since it was approved.',
};

/**
 * The floor's explanation for a grant the server derived as no longer
 * standing. Deliberately eager (not part of the lazy role chunk): it is a
 * few lines, and the state it explains is exactly one where the role chunk
 * must NOT be needed to render Home truthfully.
 */
function HomeRoleLapsedNotice({
  status,
  onRevoke,
}: {
  status: Extract<WorkspaceHomeRoleStatus, { state: 'lapsed' }>;
  onRevoke: () => void;
}) {
  const locale = useLocale();
  return (
    <div className="home-role-fallback" role="status">
      <p className="home-role-fallback__reason">
        Station is showing the built-in Home. The Workspace Pane “
        {status.paneName}” from plugin {status.pluginId} no longer holds the
        Home role: {HOME_ROLE_LAPSE_EXPLANATIONS[status.reason]} Granting the
        Home role again would renew the approval.
      </p>
      <div className="home-role-fallback__actions">
        <Button {...locale.textProps} onClick={onRevoke}>
          {locale.ui('Keep the built-in Home')}
        </Button>
      </div>
    </div>
  );
}
