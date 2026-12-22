import { ConnectionStatusDot } from '@kontourai/station-connect';
import { ACTIVITY_SURFACE_ID } from '@kontourai/station-contracts/surface-deep-link';
import {
  type OrchestrationSessionSummary,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import type { ComponentProps } from 'react';
import { useState } from 'react';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { toastStore } from '../../contexts/ToastContext';
import { useShowSurface } from '../../contexts/useShowSurface';
import { useAccountPreview } from '../../hooks/useAccountPreview';
import { nativePlatformPromise } from '../../platform/native';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { AnchoredMenu } from '../AnchoredMenu';
import { Dialog } from '../Dialog';
import { MonitorGlyph, PeopleGlyph, QuestionGlyph } from '../icons/Glyph';
import { activeLiveWorkSessions } from '../project-sidebar/liveWork';
import { AccountRows } from './AccountRows';
import './HeaderMenu.css';
import { useRegionSurfaceMenu } from './useRegionSurfaceMenu';

type ConnectionStatus = ComponentProps<typeof ConnectionStatusDot>['status'];

/**
 * Live work's phone route: this row names the active-session count
 * (`activeLiveWorkSessions`) and opens Activity, where that work is listed.
 * The count is only stated once the inventory has answered.
 */
function countActiveLiveWork(sessions: OrchestrationSessionSummary[]) {
  return activeLiveWorkSessions(sessions).length;
}

function LiveWorkRow({ onClose }: { onClose: () => void }) {
  const sessions = useOrchestrationSessionsQuery({
    select: countActiveLiveWork,
  });
  const showSurface = useShowSurface();
  const active =
    sessions.isError || sessions.data === undefined ? null : sessions.data;
  const detail =
    active === null
      ? sessions.isError
        ? 'unavailable'
        : 'not read yet'
      : active === 0
        ? 'nothing active'
        : `${active} active`;
  return (
    <button
      type="button"
      className="menu-row"
      aria-label={`Live work, ${detail}`}
      onClick={() => {
        onClose();
        showSurface(ACTIVITY_SURFACE_ID);
      }}
    >
      <span className="menu-row__glyph" aria-hidden="true">
        <PeopleGlyph />
      </span>
      Live work
      <span className="app-toolbar__overflow-detail" aria-hidden="true">
        {detail}
      </span>
    </button>
  );
}

/**
 * #917: where the `⋯` button is rendered, the region commands live here rather
 * than in the toolbar row, whose width budget could not hold a 44px region
 * control and still keep the Settings gear on a 402px viewport. The hook, not
 * this component, decides which devices those are.
 *
 * Split into its own component so the hook that reads the region model is only
 * called where a `RegionModelProvider` is known to be above it — the overflow
 * menu itself is rendered in tests and stories without one.
 *
 * Toggle buttons, not `menuitemcheckbox`: that role must be owned by a `menu`,
 * and this container has never been one — its other rows are plain buttons. The
 * toolbar's own region menu IS a `role="menu"` and keeps `menuitemcheckbox`
 * there. `aria-pressed` carries the same state without claiming a menu
 * structure that does not exist. The `fieldset`/clipped `legend` names the
 * section.
 */
function RegionMenuSection({ onClose }: { onClose: () => void }) {
  const { commandsInOverflowMenu, menuItems } = useRegionSurfaceMenu();
  if (!commandsInOverflowMenu) return null;
  return (
    <fieldset className="menu-group app-toolbar__overflow-regions">
      <legend>Regions</legend>
      {menuItems.map((item) => (
        <button
          key={item.key}
          type="button"
          className="menu-row"
          aria-pressed={item.checked}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          <span className="menu-row__glyph" aria-hidden="true" />
          {item.label}
        </button>
      ))}
    </fieldset>
  );
}

interface OverflowMenuProps {
  isOpen: boolean;
  connStatus: ConnectionStatus;
  userInitials: string;
  onClose: () => void;
  onOpenConnections: () => void;
  onOpenDesktopTrayMenu?: () => void | Promise<void>;
  onOpenHelp: () => void;
  onOpenProfile: () => void;
}

export default function OverflowMenu({
  isOpen,
  connStatus,
  userInitials,
  onClose,
  onOpenConnections,
  onOpenDesktopTrayMenu,
  onOpenHelp,
  onOpenProfile,
}: OverflowMenuProps) {
  const preview = useAccountPreview();
  const { isDesktop } = usePlatformProfile();
  const hasRegionModel = useRegionModelOptional() !== null;
  if (!isOpen) return null;
  const openDesktopTrayMenu =
    onOpenDesktopTrayMenu ?? (isDesktop ? openTray : undefined);

  return (
    <AnchoredMenu
      role="group"
      label={preview ? 'Account and settings' : 'More actions'}
      layer="--layer-toolbar-menu"
      backdropLabel="Close more actions menu"
      className="menu-surface app-toolbar__overflow-menu"
      onClose={onClose}
    >
      {preview ? (
        <AccountRows
          initials={userInitials}
          close={onClose}
          help={onOpenHelp}
        />
      ) : (
        <>
          <button
            type="button"
            className="menu-row"
            aria-label="Connections"
            onClick={() => {
              onClose();
              onOpenConnections();
            }}
          >
            <span className="menu-row__glyph" aria-hidden="true">
              <ConnectionStatusDot status={connStatus} size={7} />
            </span>
            Connections
          </button>
          {openDesktopTrayMenu && (
            <button
              type="button"
              className="menu-row"
              onClick={() => {
                onClose();
                void openDesktopTrayMenu();
              }}
            >
              <span className="menu-row__glyph" aria-hidden="true">
                <MonitorGlyph />
              </span>
              Open desktop tray
            </button>
          )}
          {/* archive#3311: on mobile the profile lives here rather than in the
            toolbar, whose slot the connection status chip now occupies. LAST,
            not first: it is the demoted item, and this menu is painted at
            --layer-popover, below the banner host's --layer-notice — the
            banner's own action buttons keep `pointer-events: auto`, so any row
            pushed down into their band stops being clickable. Putting Profile
            above Connections did exactly that to Connections on a phone with a
            reconnect banner up. */}
          <button
            type="button"
            className="menu-row"
            aria-label="Profile"
            onClick={() => {
              onClose();
              onOpenProfile();
            }}
          >
            <span className="menu-row__glyph" aria-hidden="true">
              <span className="app-toolbar__overflow-initials">
                {userInitials}
              </span>
            </span>
            Profile
          </button>
          <button
            type="button"
            className="menu-row"
            onClick={(event) => {
              event.stopPropagation();
              onClose();
              onOpenHelp();
            }}
          >
            <span className="menu-row__glyph" aria-hidden="true">
              <QuestionGlyph />
            </span>
            Help
          </button>
          {hasRegionModel && <LiveWorkRow onClose={onClose} />}
          {/* Appended, not prepended: every row above keeps the position the
            banner-overlap note describes, and the region rows are the ones a
            phone user reaches for repeatedly, so they sit closest to the
            thumb. */}
          {hasRegionModel && <RegionMenuSection onClose={onClose} />}
        </>
      )}
    </AnchoredMenu>
  );
}

async function openTray() {
  const native = await nativePlatformPromise;
  const result = await native.openDesktopTrayMenu();
  if (result.status !== 'ok') {
    toastStore.show(
      result.status === 'unsupported' ? result.reason : result.message,
    );
  }
}

export function WorkspaceControls({ dismiss }: { dismiss?: () => void }) {
  const { isDesktop } = usePlatformProfile();
  const model = useRegionModelOptional();
  if (dismiss && model) return <DockControls dismiss={dismiss} />;
  if (!isDesktop) return null;
  return (
    <button
      type="button"
      className="sidebar__footer-action"
      title="Open desktop tray"
      aria-label="Open desktop tray"
      onClick={() => void openTray()}
    >
      <MonitorGlyph />
    </button>
  );
}
function DockControls({ dismiss }: { dismiss: () => void }) {
  const { commandsInOverflowMenu, menuItems } = useRegionSurfaceMenu();
  const [open, setOpen] = useState(false);
  if (!commandsInOverflowMenu || !menuItems.length) return null;
  return (
    <>
      <button
        type="button"
        className="sidebar__footer-action"
        onClick={() => setOpen(true)}
      >
        Dock
      </button>
      {open && (
        <Dialog
          title="Dock panels"
          closeLabel="Close dock panels"
          onClose={() => setOpen(false)}
          size="sm"
        >
          {menuItems.map((item) => (
            <button
              type="button"
              className="menu-row"
              key={item.key}
              onClick={() => {
                setOpen(false);
                dismiss();
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </Dialog>
      )}
    </>
  );
}
