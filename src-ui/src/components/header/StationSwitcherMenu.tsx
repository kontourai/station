import {
  type ConnectionFailureReason,
  type ConnectionIndicatorState,
  ConnectionStatusDot,
  type SavedConnection,
} from '@kontourai/station-connect';
import { PAIRING_LABELS } from '@kontourai/station-contracts/pairing-copy';
import { isLoopbackOrUnspecifiedUrl } from '@kontourai/station-contracts/station-routes';
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { navigationStore } from '../../contexts/navigation-store';
import { toastStore } from '../../contexts/ToastContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useManagedRemoteClientsLimit } from '../../hooks/useManagedRemoteClientsRefusal';
import { useOnline } from '../../hooks/useOnline';
import { useSavedCopies } from '../../hooks/useSavedCopies';
import { useFleetVisible } from '../../hooks/useSecondStation';
import { useStationProbes } from '../../hooks/useStationProbes';
import { useThisDeviceAccess } from '../../hooks/useThisDeviceAccess';
import { copyToClipboard } from '../../lib/clipboard';
import { type FleetRequest, MANAGE_FLEET_EVENT } from '../../lib/newChatIntent';
import { openOfflineReader } from '../../lib/offlineReader';
import { readRecentStations } from '../../lib/recentStations';
import { reachPhrase } from '../../lib/stationReach';
import {
  ago,
  describeStationRow,
  isProbeable,
  matchesStationFilter,
  needsAccess,
  orderStations,
  type StationProbe,
  switchRowWord,
} from '../../lib/stationSwitcher';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  STATION_FLEET_PATH,
  STATION_PATH,
} from '../../views/station/station-sections';
import { AnchoredMenu } from '../AnchoredMenu';
import { InlineLink } from '../InlineLink';
import {
  CopyGlyph,
  DocumentGlyph,
  MonitorGlyph,
  PhoneGlyph,
  RefreshGlyph,
  SettingsGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { ManagedRemoteClientsNote } from '../managed/ManagedRemoteClientsNote';
import { useStationConditions } from '../notifications/StationConditions';
import { openStationDetails } from '../notifications/stationDetailsEvents';
import { HeaderUsageStatus } from './HeaderUsageStatus';
import './HeaderMenu.css';

/** Below this many Stations a filter field is more clutter than help. */
const FILTER_THRESHOLD = 5;
/** Where every saved Station is listed, with Forget and the rest. */
const SAVED_STATIONS_PATH = `${STATION_PATH}/saved`;

function errorText(error: unknown): string {
  return describeStationFailure(error).body;
}

function isUnavailable(connection: SavedConnection): boolean {
  return Boolean(
    connection.injected &&
      (connection.injectedStatus === 'stopped' ||
        connection.injectedStatus === 'failed' ||
        connection.injectedStatus === 'starting'),
  );
}

/** A Station whose last check says choosing it now would fail. */
function probedNotReady(probe: StationProbe | undefined): boolean {
  return (
    probe?.reachability === 'recovering' ||
    probe?.reachability === 'unreachable'
  );
}

function showError(text: string) {
  toastStore.show(text, undefined, 5000, undefined, undefined, 'error');
}

function openFleet() {
  const detail: FleetRequest = {};
  const request = new CustomEvent(MANAGE_FLEET_EVENT, {
    cancelable: true,
    detail,
  });
  if (window.dispatchEvent(request))
    navigationStore.navigate(STATION_FLEET_PATH);
  else if (detail.blocked) {
    toastStore.upsert({
      message: {
        starting: 'Wait for this chat to start, then open Fleet.',
        hidden: 'Close the chat dock to bring your Home draft to Fleet.',
        project: 'Check the Project for this draft before opening Fleet.',
      }[detail.blocked],
    });
  }
}

type StationMenuProps = {
  anchor: HTMLElement;
  connections: SavedConnection[];
  activeConnectionId?: string;
  activeStatus: ConnectionIndicatorState;
  activeStatusLabel: string;
  /** When the active Station's health was last checked (epoch ms). */
  activeCheckedAt?: number | null;
  /** Why the active Station failed; offers Copy diagnostics under Retry. */
  activeReason?: ConnectionFailureReason | null;
  onSelect: (connection: SavedConnection) => Promise<void>;
  onClose: () => void;
  /** Opens the Station page. */
  onManage: () => void;
  /** Absent where this device cannot invite another (a phone of its own). */
  onConnectDevice?: () => void;
  /** Checks the active Station again; offered above Switch to when it failed. */
  onRetry?: () => void;
  /** The active Station's name as the header chip shows it. */
  activeDisplayName?: string;
};

/**
 * The Station menu: the Station in use and how it is reached, the other
 * Stations this browser saved to switch to, then shortcuts for device
 * pairing, Fleet (when enabled) and the Station page.
 *
 * At every width the menu asks the Station whether this browser may invite
 * another device, and offers Connect a device only on a fresh yes: the
 * operator credential, or a device the Station's pairing authority accepts.
 * Until the Station has answered, or when it cannot be asked, no invitation is
 * offered. A phone the Station refused also says its access under the name.
 */
export default function StationSwitcherMenu(props: StationMenuProps) {
  const isMobile = useIsMobile();
  // The level is read from the Station's own answer about this credential.
  const { level, canInvite } = useThisDeviceAccess(true);
  return (
    <StationMenuSurface
      {...props}
      // A label frame takes every level as the Devices page words it.
      deviceAccessLine={
        isMobile && level ? `This phone’s access: ${level}` : undefined
      }
      onConnectDevice={canInvite ? props.onConnectDevice : undefined}
    />
  );
}

function StationMenuSurface({
  anchor,
  connections,
  activeConnectionId,
  activeStatus,
  activeStatusLabel,
  activeCheckedAt = null,
  activeReason,
  onSelect,
  onClose,
  onManage,
  onConnectDevice,
  onRetry,
  activeDisplayName,
  deviceAccessLine,
}: StationMenuProps & {
  /**
   * What a phone that is itself a device says under the name, in place of how
   * the Station is reached ("This phone’s access: Standard").
   */
  deviceAccessLine?: string;
}) {
  const conditions = useStationConditions();
  // Manage fleet shows once a second Station exists (useFleetVisible).
  const fleet = useFleetVisible(connections.length);
  const retryRef = useRef<HTMLButtonElement>(null);
  // #4519: under the managed limit "Connect a device" is disabled, and the
  // policy's sentence and Get help link show below it, as on every other
  // pairing entry point.
  const remoteClientsLimit = useManagedRemoteClientsLimit();
  const connectNoteId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const [position, setPosition] = useState({ right: 12, top: 0 });
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const switchingRef = useRef(false);
  const [filter, setFilter] = useState('');
  const { probeFor, now } = useStationProbes(connections, activeConnectionId);
  // Read once per opening: the order must not shuffle under the pointer.
  const [recent] = useState(readRecentStations);

  const active = connections.find(
    (connection) => connection.id === activeConnectionId,
  );
  // Without a network nobody can know how another Station is; one on this
  // computer needs none. The Station's own state always goes first: this only
  // gives the reason once it can't be reached.
  const online = useOnline();
  const outOfReach = (connection: SavedConnection | undefined) =>
    !online && !isLoopbackOrUnspecifiedUrl(connection?.url ?? '');
  const noNetwork = activeStatus === 'error' && outOfReach(active);
  const savedCopies = useSavedCopies(activeStatus === 'error');
  // The Station in use is the header; the list is the others to switch to.
  const others = useMemo(
    () =>
      orderStations(connections, activeConnectionId, recent).filter(
        (connection) => connection.id !== activeConnectionId,
      ),
    [connections, activeConnectionId, recent],
  );
  const showFilter = connections.length >= FILTER_THRESHOLD;
  const visible = others.filter((connection) =>
    matchesStationFilter(connection, filter),
  );
  const hidden = others.length - visible.length;

  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(300, window.innerWidth - 24);
    setPosition({
      right: Math.min(
        Math.max(12, window.innerWidth - rect.right),
        Math.max(12, window.innerWidth - width - 12),
      ),
      top: rect.bottom + 8,
    });
  }, [anchor]);
  useEffect(() => {
    window.addEventListener('resize', onClose);
    return () => window.removeEventListener('resize', onClose);
  }, [onClose]);
  // Runs after the anchored menu enters focus: Retry
  // while the Station in use has failed; the menu itself without a network,
  // where neither Retry nor another Station can help; else the
  // filter when there is one, else the previous Station, so the switcher
  // shortcut followed by Enter flips back. A touch screen gets the row, not
  // the filter, so opening the switcher does not raise the keyboard.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on opening.
  useEffect(() => {
    if (retryRef.current) {
      retryRef.current.focus();
      return;
    }
    if (noNetwork) {
      menuRef.current?.focus();
      return;
    }
    const coarse = window.matchMedia?.('(pointer: coarse)').matches === true;
    if (filterRef.current && !coarse) {
      filterRef.current.focus();
      return;
    }
    const previous = menuRef.current?.querySelector<HTMLElement>(
      '[data-station-row]:not(:disabled)',
    );
    if (previous) previous.focus();
    else if (coarse) menuRef.current?.focus();
  }, []);
  const notReady = (connection: SavedConnection) =>
    isUnavailable(connection) || probedNotReady(probeFor(connection));

  const select = (connection: SavedConnection) => {
    if (switchingRef.current || notReady(connection)) return;
    switchingRef.current = true;
    setSwitchingId(connection.id);
    const release = () => {
      switchingRef.current = false;
      setSwitchingId(null);
    };
    navigationStore.runNavigationGuards(() => {
      void onSelect(connection)
        .then(onClose)
        .catch((error) => {
          release();
          showError(`Could not switch Stations: ${errorText(error)}`);
        });
    }, release);
  };

  const onRowKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (
      filterRef.current &&
      /^\S$/.test(event.key) &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      // Type-to-filter from anywhere in the list.
      filterRef.current.focus();
    }
  };

  const onFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      // The first row that can be chosen; with none, focus stays here.
      menuRef.current
        ?.querySelector<HTMLElement>('[data-station-row]:not(:disabled)')
        ?.focus();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = visible.find((connection) => !notReady(connection));
      if (target) select(target);
    }
  };

  const rowStatus = (connection: SavedConnection) =>
    describeStationRow({
      connection,
      now,
      switching: switchingId === connection.id,
      probeable: isProbeable(connection) && !outOfReach(connection),
      probe: outOfReach(connection) ? undefined : probeFor(connection),
    });

  const activeName =
    activeDisplayName || active?.name || active?.url || 'This Station';
  const how = reachPhrase(active);
  // A phone that is itself a device says its access; when it cannot connect
  // the line still leads with that, the one thing the header must say.
  const stateLine = noNetwork
    ? `${activeStatusLabel} · this device has no network`
    : deviceAccessLine
      ? activeStatus === 'connected'
        ? deviceAccessLine
        : `${activeStatusLabel} · ${deviceAccessLine}`
      : [
          activeStatusLabel,
          how,
          activeCheckedAt !== null && `checked ${ago(activeCheckedAt, now)}`,
        ]
          .filter(Boolean)
          .join(' · ');
  const copyDiagnostics = async () => {
    const copied = await copyToClipboard(
      JSON.stringify(
        {
          status: activeStatus,
          reason: activeReason,
          checkedAt:
            activeCheckedAt === null
              ? null
              : new Date(activeCheckedAt).toISOString(),
        },
        null,
        2,
      ),
    );
    if (copied) {
      toastStore.upsert({ message: 'Connection diagnostics copied.' });
    } else {
      showError('Could not copy connection diagnostics.');
    }
  };

  return (
    <AnchoredMenu
      role="presentation"
      layer="--layer-toolbar-menu"
      panelRef={menuRef}
      onClose={onClose}
      backdropLabel="Close Station menu"
      className="menu-surface app-toolbar__station-switcher"
      style={position}
    >
      <div className="station-switcher__header">
        <span className="station-switcher__current">
          <span aria-hidden="true">
            <ConnectionStatusDot status={activeStatus} size={8} />
          </span>
          <span className="station-switcher__name" title={activeName}>
            {activeName}
          </span>
        </span>
        <span className="station-switcher__state">{stateLine}</span>
      </div>
      <HeaderUsageStatus onNavigate={onClose} />
      {savedCopies && (
        <button
          type="button"
          className="menu-row station-switcher__copies"
          onClick={() => {
            onClose();
            openOfflineReader();
          }}
        >
          <span className="menu-row__glyph" aria-hidden="true">
            <DocumentGlyph />
          </span>
          Read saved copies
        </button>
      )}
      {activeStatus === 'error' && !noNetwork && onRetry && (
        <>
          <button
            ref={retryRef}
            type="button"
            className="menu-row station-switcher__retry"
            onClick={onRetry}
          >
            <span className="menu-row__glyph" aria-hidden="true">
              <RefreshGlyph />
            </span>
            Retry
          </button>
          {activeReason && (
            <button
              type="button"
              className="menu-row"
              onClick={() => void copyDiagnostics()}
            >
              <span className="menu-row__glyph" aria-hidden="true">
                <CopyGlyph />
              </span>
              Copy diagnostics
            </button>
          )}
        </>
      )}
      {conditions.length > 0 && (
        <button
          type="button"
          className="menu-row station-switcher__notices"
          onClick={() => {
            onClose();
            openStationDetails();
          }}
        >
          <span
            className={`app-toolbar__conn-notice${activeStatus === 'error' ? ' app-toolbar__conn-notice--danger' : ''}`}
          >
            <WarningGlyph />
          </span>
          {conditions.length === 1
            ? 'Review 1 Station notice'
            : `Review ${conditions.length} Station notices`}
        </button>
      )}
      {others.length > 0 && (
        <div className="station-switcher__scope">
          <span>Switch to</span> <span>on this device · {others.length}</span>
        </div>
      )}
      {showFilter && (
        <input
          ref={filterRef}
          type="search"
          className="station-switcher__filter"
          placeholder="Find a Station"
          aria-label="Find a Station"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          onKeyDown={onFilterKeyDown}
        />
      )}
      <div role="menu" aria-label="Choose Station">
        {visible.length > 0 && (
          <div role="none" className="station-switcher__profiles">
            {visible.map((connection) => {
              // Greyed out while its last check says choosing it would
              // fail; the open menu checks again, so it comes back once it
              // answers.
              const unavailable = notReady(connection);
              const probed = probeFor(connection)?.reachability;
              const unknown =
                outOfReach(connection) &&
                !needsAccess(connection) &&
                switchingId !== connection.id;
              const row = switchRowWord(rowStatus(connection));
              const word = unknown ? '' : row.word;
              const pending = row.pending;
              // A fresh probe outranks a saved network failure it may have
              // outlived, but not a refusal: an anonymous handshake
              // answering says nothing about whether this device is still
              // accepted.
              const status: ConnectionIndicatorState = unknown
                ? 'idle'
                : needsAccess(connection) || probed === 'unconfirmed'
                  ? 'needs-credential'
                  : probed === 'online'
                    ? 'connected'
                    : probed === 'unreachable' ||
                        probed === 'recovering' ||
                        connection.lastError
                      ? 'error'
                      : probed === undefined && isProbeable(connection)
                        ? 'connecting'
                        : 'idle';
              // Every row shows the name it was saved as: only the active
              // Station's own name is known here.
              const name = connection.name || connection.url;
              return (
                <button
                  key={connection.id}
                  type="button"
                  role="menuitem"
                  data-station-row=""
                  aria-label={`${name}, ${word || 'can’t be checked without a network'}`}
                  // A switch under way keeps its row focusable: native
                  // disabling would move focus out and dismiss the menu.
                  aria-disabled={switchingId !== null || undefined}
                  disabled={switchingId !== connection.id && unavailable}
                  className="menu-row station-switcher__row"
                  onClick={() => select(connection)}
                  onKeyDown={onRowKeyDown}
                >
                  <span aria-hidden="true">
                    <ConnectionStatusDot status={status} size={8} />
                  </span>
                  <span className="station-switcher__name" title={name}>
                    {name}
                  </span>{' '}
                  <span
                    className={`station-switcher__word${pending ? ' station-switcher__word--muted' : ''}`}
                  >
                    {word}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {hidden > 0 && (
          <p role="none" className="station-switcher__more">
            {hidden} more don’t match ·{' '}
            <InlineLink to={SAVED_STATIONS_PATH} onNavigate={onClose}>
              See all on the Station page
            </InlineLink>
          </p>
        )}
        <div role="none" className="station-switcher__footer">
          {onConnectDevice && (
            <button
              type="button"
              role="menuitem"
              className={`menu-row${remoteClientsLimit ? ' station-switcher__row--refused' : ''}`}
              disabled={remoteClientsLimit !== undefined}
              aria-describedby={remoteClientsLimit ? connectNoteId : undefined}
              onClick={() => {
                onClose();
                onConnectDevice();
              }}
            >
              <span className="menu-row__glyph" aria-hidden="true">
                <PhoneGlyph />
              </span>
              {PAIRING_LABELS.connectDevice}
            </button>
          )}
          {fleet && (
            <button
              type="button"
              role="menuitem"
              className="menu-row"
              onClick={() => {
                onClose();
                openFleet();
              }}
            >
              <span className="menu-row__glyph" aria-hidden="true">
                <MonitorGlyph />
              </span>
              Manage fleet
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="menu-row"
            onClick={() => {
              onClose();
              onManage();
            }}
          >
            <span className="menu-row__glyph" aria-hidden="true">
              <SettingsGlyph />
            </span>
            Manage Station
          </button>
        </div>
        {onConnectDevice && remoteClientsLimit && (
          <div role="none" className="station-switcher__managed-note">
            <ManagedRemoteClientsNote
              summary={remoteClientsLimit}
              id={connectNoteId}
            />
          </div>
        )}
      </div>
    </AnchoredMenu>
  );
}
