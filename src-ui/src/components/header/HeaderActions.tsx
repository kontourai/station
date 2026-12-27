import {
  type ConnectionIndicatorState,
  ConnectionStatusDot,
  connectionIndicatorActionLabel,
  connectionIndicatorState,
  useConnectionStatus,
  useConnections,
  usePendingPairingApproval,
} from '@kontourai/station-connect';
import { pendingMatchNumberDescription } from '@kontourai/station-contracts/match-number-display';
import { telemetry } from '@kontourai/station-sdk';
import {
  type ComponentProps,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { idleAfterHomeStartPaint } from '../../app-shell/after-home-paint';
import { APP_DESTINATION_REGISTRY } from '../../app-shell/destination-registry';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useAccountPreview } from '../../hooks/useAccountPreview';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useKeyboardShortcut } from '../../hooks/useKeyboardShortcut';
import { useLongPress } from '../../hooks/useLongPress';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import { useMenuTriggerToggle } from '../../hooks/useMenuTriggerToggle';
import { useScopedAttention } from '../../hooks/useScopedAttention';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { recordStationUse } from '../../lib/recentStations';
import { retryableUiChunk } from '../../lib/retryableUiChunk';
import { hasRealSavedConnection } from '../../lib/saved-connections';
import {
  checkServerHealth,
  probeServerConnection,
} from '../../lib/serverHealth';
import { hasLocalStationForProfile } from '../../platform/client-origin-surface';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import type { NavigationView } from '../../types';
import { needsYouAttentionTotal } from '../../utils/attention';
import { resolveAgentExecution } from '../../utils/execution';
import { AnchoredMenu } from '../AnchoredMenu';
import { selectHelpPromptTarget } from '../agent-selection-policy';
import { Count } from '../Count';
import { ArrowDownGlyph, BellGlyph } from '../icons/Glyph';
import { LazyBoundary, LazyBoundaryError } from '../LazyBoundary';
import { useStationConditions } from '../notifications/StationConditions';
import { unsentCount } from '../notifications/unsent-count';
import { SkeletonBlock } from '../state';
import { HeaderUsageStatus } from './HeaderUsageStatus';
import { HelpMenuSurface } from './HelpMenuSurface';
import { useBellNews } from './useBellNews';

/**
 * The notification dropdown renders nothing until it is opened (its own first
 * statement is `if (!isOpen) return null`), so keeping it in the entry chunk
 * bought a panel the header only ever shows on click. Deferring it moves the
 * panel — and the notification/attention row components it pulls — into an
 * on-demand chunk. See archive#2751 for the entry-budget measurement.
 *
 * It stays mounted after the first open (`hasOpenedNotifications` below) rather
 * than unmounting on close, because closing is NOT equivalent to unmounting
 * here. `NotificationHistory` holds dismissals for a 4-second undo window in
 * `setTimeout`s owned by the component, and its unmount effect deliberately
 * flushes them — an app-teardown safety net so a pending dismissal is not lost.
 * Unmounting on close would promote that flush onto the *primary* close path:
 * dismiss the wrong row, click outside, and the dismissal commits instantly
 * with no Undo left to find on reopen — exactly the mis-tap the undo window
 * exists to protect. Keeping it mounted preserves the timer's lifetime while
 * still keeping the chunk out of the entry graph, which is where the saving
 * actually comes from.
 */
const loadStationSwitcher = () => import('./StationSwitcherMenu');

const loadNotificationHistory = () =>
  import('../notifications/NotificationHistory');

const loadAccountAvatar = () => import('./AccountIdentity');
// Names the account button until the lazy avatar brings its own label.
const accountPending = (
  <span role="img" aria-label="Account and settings">
    ⋯
  </span>
);
const loadOverflowMenu = () => import('./OverflowMenu');

// Home's composer shares these dependencies with Help.
const helpLaunch = {
  selectTarget: selectHelpPromptTarget,
  resolveExecution: resolveAgentExecution,
  track: (
    outcome: 'no-target' | 'launched' | 'send-failed',
    projectScoped: boolean,
  ) =>
    telemetry.track('ui.chat.entry', {
      source: 'header-help',
      outcome,
      projectScoped: Number(projectScoped),
    }),
};
interface HeaderActionsProps {
  currentView?: NavigationView;
  showHelp: boolean;
  /** Where focus goes when Help closes and its opener is gone. */
  helpOpener?: HTMLElement | null;
  showNotifications: boolean;
  showOverflow: boolean;
  userInitials: string;
  onCloseHelp: () => void;
  onCloseNotifications: () => void;
  onCloseOverflow: () => void;
  onOpenConnections: () => void;
  /** Opens the Station page; the Station menu's Manage Station. */
  onOpenStation: () => void;
  onOpenProfile: () => void;
  /** Opens the help menu. Never a toggle — see `openHelp` in the view model. */
  onOpenHelp: () => void;
  /** Opens the notification popover. Never a toggle — see `useMenuTriggerToggle`. */
  onOpenNotifications: () => void;
  onToggleOverflow: () => void;
  onViewAllNotifications: () => void;
}

function ConnectionNameHint({
  anchor,
  id,
  label,
  onClose,
}: {
  anchor: HTMLElement;
  id: string;
  label: string;
  onClose: () => void;
}) {
  useEffect(() => {
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);
  return (
    <AnchoredMenu
      anchor={anchor}
      placement="center"
      layer="--layer-popover"
      id={id}
      role="tooltip"
      className="tooltip app-toolbar__conn-tooltip"
      onClose={onClose}
    >
      {label}
    </AnchoredMenu>
  );
}

/**
 * Toggles the Station switcher. It opens on the previous Station, or on its
 * filter once there are enough to need one, so the chord then Enter flips back.
 */
const STATION_SWITCH_WHEN = { not: 'browserFocused' } as const;
function HelpMenuPending() {
  return (
    <HelpMenuSurface>
      <SkeletonBlock count={1} label="Loading help" />
    </HelpMenuSurface>
  );
}

/** A header menu whose code did not load, where the menu would have opened. */
function HeaderLoadFailure({
  onClose,
  ...failure
}: { onClose: () => void } & ComponentProps<typeof LazyBoundaryError>) {
  const panel = useMenuFocus<HTMLDivElement>(true, onClose, undefined, {
    dismissOnOutsidePress: true,
  });
  return (
    <div ref={panel} tabIndex={-1} className="app-toolbar__load-failure">
      <LazyBoundaryError {...failure} />
    </div>
  );
}

function HelpMenuLoadFailure({
  isOpen,
  failedWhileClosed,
  onClose,
  onRetry,
  returnFocusTarget,
}: {
  isOpen: boolean;
  failedWhileClosed: boolean;
  onClose: () => void;
  onRetry: () => void;
  returnFocusTarget: HTMLElement | null;
}) {
  const retried = useRef(false);
  useEffect(() => {
    if (!isOpen || !failedWhileClosed || retried.current) return;
    retried.current = true;
    onRetry();
  }, [isOpen, onRetry, failedWhileClosed]);

  if (!isOpen) return null;
  if (failedWhileClosed) return <HelpMenuPending />;
  return (
    <HelpMenuSurface
      returnFocusTarget={returnFocusTarget}
      onClose={() => {
        if (!retried.current) onClose();
      }}
    >
      <LazyBoundaryError
        onRetry={() => {
          retried.current = true;
          onRetry();
        }}
      />
    </HelpMenuSurface>
  );
}

function StationSwitchShortcut({ onToggle }: { onToggle: () => void }) {
  useKeyboardShortcut(
    'station.switch',
    's',
    ['cmd', 'shift'],
    'Switch Station',
    onToggle,
    true,
    0,
    STATION_SWITCH_WHEN,
  );
  return null;
}

export function HeaderActions({
  currentView,
  showHelp,
  helpOpener,
  showNotifications,
  showOverflow,
  userInitials,
  onCloseHelp,
  onCloseNotifications,
  onCloseOverflow,
  onOpenConnections,
  onOpenStation,
  onOpenProfile,
  onOpenHelp,
  onOpenNotifications,
  onToggleOverflow,
  onViewAllNotifications,
}: HeaderActionsProps) {
  const preview = useAccountPreview();
  const helpIsOpen = useRef(showHelp);
  // An import can reject before React commits the boundary's error state.
  useLayoutEffect(() => {
    helpIsOpen.current = showHelp;
  }, [showHelp]);
  const [helpMenu] = useState(() =>
    retryableUiChunk(
      'HelpMenuController',
      () => import('./HelpMenuController'),
      () => helpIsOpen.current,
    ),
  );
  const [keepHelpMounted, setKeepHelpMounted] = useState(false);
  const onHome = currentView?.type === 'home';
  useEffect(() => {
    if (keepHelpMounted) return;
    if (showHelp) {
      setKeepHelpMounted(true);
      return;
    }
    return idleAfterHomeStartPaint(onHome, () => setKeepHelpMounted(true));
  }, [keepHelpMounted, onHome, showHelp]);
  const profile = usePlatformProfile();
  const stationConditions = useStationConditions();
  const { activeConnection, connections, setActiveConnection } =
    useConnections();
  const activeStationName = useActiveStationName();
  const connectionButtonRef = useRef<HTMLButtonElement>(null);
  const [connectionMenuOpen, setConnectionMenuOpen] = useState(false);
  const activeConnectionId = activeConnection?.id;
  useEffect(() => {
    if (activeConnectionId) recordStationUse(activeConnectionId);
  }, [activeConnectionId]);
  const { apiBase } = useApiBase();
  const {
    status: connStatus,
    reason: connReason,
    failureStreak: connFailureStreak,
    checkedAt: connCheckedAt,
    recheck: connRecheck,
  } = useConnectionStatus({
    checkHealth: checkServerHealth,
    probeEndpoint: probeServerConnection,
    pollInterval: 10_000,
  });
  // archive#4512 — the same locally-tracked pending-request fact
  // `ConnectionBannerSource` already reads for the banner layer, so a pending
  // access request against a REACHABLE host reads as "Awaiting approval"
  // here too instead of the generic "Can't connect" a device with no
  // credential yet otherwise produces (every probe 401s until it is
  // approved). The hook decides its own tick from whether a
  // pending record exists, not from `connStatus`.
  const pendingApproval = usePendingPairingApproval(
    activeConnection?.url ?? apiBase,
  );
  const connIndicator = connectionIndicatorState({
    status: connStatus,
    reason: connReason,
    pendingApproval: pendingApproval !== null,
    failureStreak: connFailureStreak,
  });
  const authority = useHostRequestAuthorityScope();
  const { attention } = useScopedAttention(authority);
  const unsentHere = useSyncExternalStore(
    unsentCount.subscribe,
    unsentCount.get,
    unsentCount.get,
  );
  const notificationDestination = APP_DESTINATION_REGISTRY.get('notifications');
  if (!notificationDestination) {
    throw new Error('Notifications destination is not registered');
  }
  const notificationLabel = notificationDestination.label();
  const notificationBadge = notificationDestination.badge?.({
    attentionCount: needsYouAttentionTotal(attention) + unsentHere,
  });
  const news = useBellNews(
    authority && `${authority.apiBase} ${authority.authorityKey}`,
    attention?.items,
    notificationBadge?.count ?? 0,
  );
  // Sticky: once the panel has been opened it stays mounted for the rest of the
  // session, so closing it never runs its pending-dismiss unmount flush.
  const [hasOpenedNotifications, setHasOpenedNotifications] = useState(false);
  useEffect(() => {
    if (showNotifications) setHasOpenedNotifications(true);
  }, [showNotifications]);

  /**
   * #2081. A plain toggle on `onClick` could not close this
   * popover: the press that reaches it is a `mousedown` outside the panel, and
   * the panel's own `useClickOutside` shuts it on exactly that, so the toggle
   * ran against an already-false state and re-opened what the user pressed to
   * dismiss.
   *
   * The trigger takes an OPEN and a CLOSE rather than the toggle this prop
   * used to be: the hook calls one or the other from the press-time state, and
   * a toggle on the open path would shut a popover that a hotkey or deep link
   * had opened in the meantime.
   *
   * The overflow menu in this row is NOT wired this way, and that is a
   * finding rather than an omission — see #2081. It renders a full-viewport
   * dismiss backdrop one layer under itself (`OverflowMenu.tsx`, at
   * `--layer-navigation - 1` = 9349; the sidebar's account menu,
   * `ProfileMenu.tsx`, carries the same backdrop) while
   * this toolbar sits at `--layer-sticky` (100) on mobile and at no layer at
   * all otherwise, so while either menu is open its backdrop covers its own
   * trigger and the press lands on the backdrop, which closes it. The
   * stylesheet states the same invariant for the dock's More menu
   * (`index.css:1944-1950`). This popover is the one with no backdrop.
   *
   * That invariant is stated and not tested: nothing pins that a backdrop
   * outranks its own trigger, so raising this toolbar's layer would give four
   * menus this defect back silently. Filed as #2112.
   */
  const notificationTrigger = useMenuTriggerToggle(
    showNotifications,
    onOpenNotifications,
    onCloseNotifications,
  );

  // archive#3311: the connection surface is self-describing — status dot +
  // state as visible text + labeled identity — instead of an unlabeled name
  // that vanished when it happened to be 'Default' and a tooltip-only
  // "App only". Blocked/reconnecting are text, not title-only (archive#1094).
  //
  // `connectionIndicatorState` (archive#3297) owns every state the health
  // coordinator can actually produce, including `needs-credential`, which it
  // derives from the observed failure REASON rather than the coordinator's
  // `blocked` scheduling flag. This component adds exactly one state on top of
  // it, and only ever by downgrading `connecting`.
  //
  // `hasStation` is the SAME predicate that decides whether the mobile
  // "No Station connected" banner renders (OnboardingGate). Without it the
  // first-run device reads the coordinator's opening `connecting` and
  // announces "Reconnecting" on a device that has never connected to
  // anything, beside a banner saying the opposite. It is also what makes
  // `idle` a state this chip actually reaches: `useConnectionStatus` only ever
  // reports connecting/connected/error, so nothing else here can produce it.
  //
  // PRECEDENCE: `hasStation` is the LAST thing consulted, not
  // the first. It deliberately excludes injected host connections (`cli-base`,
  // `managed-loopback`), which can be the ACTIVE connection and can never earn
  // a `lastSuccessAt` — so leading with it rendered a terminal auth failure,
  // the one state demanding user action, as a calm "No Station", and printed
  // an identity the state denied ("No Station · Station on this device").
  // Anything the coordinator observed — needs-credential, error, connected —
  // passes through untouched.
  const hasStation = hasRealSavedConnection(connections);
  const connState: ConnectionIndicatorState =
    connStatus === 'connecting' && !hasStation ? 'idle' : connIndicator;
  // The short visible text beside the dot. `needs-credential` takes
  // archive#3297's own `connectionIndicatorActionLabel` — the short visible
  // word it defines for exactly this ("surfaces with room for one"), so this
  // chip and ChatDockMobileConnection say the same thing. The rest restate
  // `connectionIndicatorLabel`'s wording, which keeps its state phrases
  // module-private; `HeaderActions.test.tsx` asserts every visible label is
  // contained in the accessible name, which is what keeps the two from
  // drifting apart. `idle` is this component's own state: upstream's word for
  // it, "Not running", describes a supervised local server that was
  // deliberately stopped, not a device that never had a Station.
  const connStateLabel: string =
    connectionIndicatorActionLabel(connState) ??
    {
      idle: 'No Station',
      connected: 'Connected',
      connecting: 'Reconnecting…',
      error: "Can't connect",
      busy: 'Station is busy',
    }[
      // The other states always have an action label.
      connState as Exclude<
        ConnectionIndicatorState,
        'needs-credential' | 'awaiting-approval' | 'needs-repair'
      >
    ];
  // Both are suppressed in `idle`: that state asserts there is no Station, so
  // naming one beside it contradicts the very sentence next to it.
  const isIdle = connState === 'idle';
  // #4402: the seeded "Default" connection reads as the machine's name.
  const connIdentity = isIdle ? undefined : activeStationName;
  // The Station's reported name, else this browser's saved label until it
  // answers (`useActiveStationName`).
  const connDisplayLabel = connIdentity
    ? connIdentity
    : activeConnection?.injectedSource === 'managed-loopback'
      ? 'Local Station'
      : 'Station';
  // The chip is the Station menu's button: dot, the Station's name, then a
  // state word only when the Station is not connected, then a chevron. A
  // phone shows the dot and chevron alone, so the accessible name carries the
  // name and the state (WCAG 2.5.3: it contains every word the chip shows).
  // With no Station there is no name to show, so the label names the state.
  const compactConn = connState === 'connected';
  const connChipLabel = isIdle ? connStateLabel : connDisplayLabel;
  const connAccessibleName = [
    connChipLabel,
    compactConn || isIdle ? undefined : connStateLabel,
    pendingApproval?.matchNumber
      ? pendingMatchNumberDescription(pendingApproval.matchNumber)
      : undefined,
    'Station menu',
  ]
    .filter(Boolean)
    .join(', ');
  const [connectionNameAnchor, setConnectionNameAnchor] =
    useState<HTMLElement | null>(null);
  const connectionHintId = useId();
  const openConnectionMenu = () => {
    setConnectionNameAnchor(null);
    onCloseHelp();
    onCloseNotifications();
    onCloseOverflow();
    if (connections.length === 0) onOpenConnections();
    else setConnectionMenuOpen(true);
  };
  const connectionToggle = useMenuTriggerToggle(
    connectionMenuOpen,
    openConnectionMenu,
    () => setConnectionMenuOpen(false),
  );
  const connectionGesture = useLongPress({
    onLongPress: setConnectionNameAnchor,
    onClick: (event) => {
      if (
        connIndicator !== 'connected' &&
        connIndicator !== 'needs-credential' &&
        connIndicator !== 'needs-repair'
      )
        connRecheck();
      connectionToggle.onClick(event);
    },
  });

  return (
    <div className="app-toolbar__actions">
      <div className="header-divider" />

      <button
        type="button"
        // No `app-toolbar__action--secondary`: archive#3311 promotes the
        // connection chip into the mobile toolbar and demotes the profile into
        // the ⋯ overflow. (The full-screen mobile dock hides this whole
        // toolbar; ChatDockMobileConnection is that surface's indicator.)
        className={`app-toolbar__icon-btn app-toolbar__conn app-toolbar__conn--${connState}${compactConn ? ' app-toolbar__conn--compact' : ''}`}
        // ChatDockMobileConnection is the full-screen dock's own indicator. It
        // is gated behind the same toolbar-hidden check (`ChatDockMobileHeader`'s
        // `showConnection`), so the two never coexist; this is how a test
        // names THIS one, mirroring that component's own
        // `chat-dock-mobile-connection`.
        data-testid="app-toolbar-connection"
        ref={connectionButtonRef}
        onMouseDown={connectionToggle.onMouseDown}
        aria-haspopup="menu"
        aria-expanded={connectionMenuOpen}
        {...connectionGesture}
        aria-describedby={`${connectionNameAnchor ? `${connectionHintId} ` : ''}${connectionHintId}-allowance`}
        // The dot carries the state by shape and the state word by text; the
        // title is the pointer convenience of the same name, which is also
        // what a phone's dot-and-chevron chip says to a screen reader.
        title={connAccessibleName}
        aria-label={connAccessibleName}
      >
        <ConnectionStatusDot status={connState} size={7} />
        {stationConditions.length > 0 && (
          <span
            className="app-toolbar__conn-notice"
            role="img"
            aria-label={`${stationConditions.length} Station notices`}
          >
            !
          </span>
        )}
        <span className="app-toolbar__conn-label">{connChipLabel}</span>
        <HeaderUsageStatus warningId={`${connectionHintId}-allowance`} />
        {compactConn || isIdle ? null : (
          <>
            {' '}
            <span
              className={`app-toolbar__conn-state${
                connState === 'needs-credential' || connState === 'needs-repair'
                  ? ' app-toolbar__conn-state--alert'
                  : connState === 'error'
                    ? ' app-toolbar__conn-state--danger'
                    : ''
              }`}
            >
              {connStateLabel}
            </span>
          </>
        )}
        <ArrowDownGlyph className="choice-caret" />
      </button>
      {connections.length > 1 && (
        <StationSwitchShortcut
          onToggle={() => {
            if (connectionMenuOpen) setConnectionMenuOpen(false);
            else openConnectionMenu();
          }}
        />
      )}
      {connectionMenuOpen && connectionButtonRef.current && (
        <LazyBoundary
          load={loadStationSwitcher}
          componentProps={{
            anchor: connectionButtonRef.current,
            connections,
            activeConnectionId: activeConnection?.id,
            activeStatus: connState,
            activeStatusLabel: connStateLabel,
            activeCheckedAt: connCheckedAt,
            activeReason: connReason,
            activeDisplayName: connIdentity,
            onSelect: async (connection) => {
              await setActiveConnection(connection.id);
            },
            onClose: () => setConnectionMenuOpen(false),
            onRetry: connRecheck,
            onManage: () => {
              connectionButtonRef.current?.focus();
              onOpenStation();
            },
            onConnectDevice: hasLocalStationForProfile(profile)
              ? () => {
                  connectionButtonRef.current?.focus();
                  openConnectionsModal({ mode: 'pair-host' });
                }
              : undefined,
          }}
          pending={null}
          unavailable={(onRetry) => (
            <HeaderLoadFailure
              onClose={() => setConnectionMenuOpen(false)}
              onRetry={onRetry}
            />
          )}
        />
      )}
      {connectionNameAnchor && (
        <ConnectionNameHint
          key={connDisplayLabel}
          anchor={connectionNameAnchor}
          id={connectionHintId}
          label={connDisplayLabel}
          onClose={() => setConnectionNameAnchor(null)}
        />
      )}

      <div style={{ position: 'relative' }}>
        <button
          type="button"
          className="app-toolbar__icon-btn"
          {...notificationTrigger}
          title={notificationLabel}
          // A comma, not parentheses: the visible count must be a word of
          // the name for label-in-name (WCAG 2.5.3), and "(3" is not "3".
          aria-label={`${notificationLabel}${notificationBadge ? `, ${notificationBadge.label}` : ''}`}
        >
          {/* #1552 D1: the shared `Glyph` family, not a hand-rolled `strokeWidth:
              2` SVG. This row's three glyphs were drawn at three weights (2 here
              and on the retired help button, 1.5 on the region control, 1.8 in
              `Glyph`); routing them through the one factory is what makes the
              weight a single decision rather than three. */}
          <BellGlyph />
          {notificationBadge && (
            // The two-character cap bounds the toolbar width (#1132).
            // The enclosing button names the exact count.
            <Count
              // A new key draws it again, which is the one pulse.
              key={news.beat}
              className={news.beat > 0 ? 'count-pill--new' : undefined}
              tone="danger"
              aria-hidden
              value={
                notificationBadge.count > 9 ? '9+' : notificationBadge.count
              }
            />
          )}
        </button>
        <span className="sr-only" role="status">
          {news.said}
        </span>
      </div>
      {(showNotifications || hasOpenedNotifications) && (
        <LazyBoundary
          load={loadNotificationHistory}
          componentProps={{
            isOpen: showNotifications,
            onClose: onCloseNotifications,
            onViewAll: onViewAllNotifications,
          }}
          pending={null}
          // Kept mounted after closing, so a failure shows only while open.
          unavailable={(onRetry) =>
            showNotifications ? (
              <HeaderLoadFailure
                onClose={onCloseNotifications}
                onRetry={onRetry}
                surface={{ id: 'inbox', label: 'the inbox' }}
              />
            ) : null
          }
        />
      )}

      {(showHelp || keepHelpMounted) && (
        <LazyBoundary
          load={helpMenu.load}
          unavailable={(onRetry) => (
            <HelpMenuLoadFailure
              isOpen={showHelp}
              failedWhileClosed={helpMenu.failedWhileClosed()}
              onClose={onCloseHelp}
              onRetry={() => {
                helpMenu.resetFailure();
                onRetry();
              }}
              returnFocusTarget={helpOpener ?? null}
            />
          )}
          componentProps={{
            isOpen: showHelp,
            currentView,
            onClose: onCloseHelp,
            launch: helpLaunch,
            returnFocusTarget: helpOpener ?? null,
          }}
          pending={showHelp ? <HelpMenuPending /> : null}
        />
      )}

      <div className="app-toolbar__overflow" style={{ position: 'relative' }}>
        <button
          type="button"
          className="app-toolbar__icon-btn app-toolbar__overflow-btn"
          onClick={onToggleOverflow}
          aria-label={preview ? undefined : 'More actions'}
          aria-expanded={showOverflow}
        >
          {preview ? (
            <LazyBoundary
              load={loadAccountAvatar}
              pending={accountPending}
              unavailable={() => accountPending}
              componentProps={{}}
            />
          ) : (
            '⋯'
          )}
        </button>
      </div>
      {showOverflow && (
        <LazyBoundary
          load={loadOverflowMenu}
          componentProps={{
            isOpen: showOverflow,
            connStatus,
            userInitials,
            onClose: onCloseOverflow,
            onOpenConnections,
            onOpenHelp,
            onOpenProfile,
          }}
          pending={null}
          unavailable={(onRetry) => (
            <HeaderLoadFailure onClose={onCloseOverflow} onRetry={onRetry} />
          )}
        />
      )}

      {/* No phone-only Settings gear: Settings is the "Open settings" row of
          the account menu in the sidebar drawer's footer
          (`SidebarAccountControl` in the quiet sidebar's footer), which the
          hamburger beside the brand opens on every viewport — so a phone
          reaches it without spending a permanent slot in the row that runs
          out of width first. That account menu used to sit at this row's
          end; the region glyphs took its place. */}
    </div>
  );
}
