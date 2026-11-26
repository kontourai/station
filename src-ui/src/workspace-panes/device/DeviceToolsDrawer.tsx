import {
  DEVICE_PUSH_PAYLOAD_MAX_BYTES,
  type DeviceAccessibilityTree,
  type DeviceAppAction,
  type DeviceLocationReadBack,
  type DevicePermission,
  type DevicePermissionDecision,
  type DeviceReadBack,
  type DeviceToolAction,
  type DeviceToolsUnreadableReason,
} from '@kontourai/station-contracts/device-tools';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { IconButton } from '../../components/IconButton';
import { CloseGlyph, RefreshGlyph } from '../../components/icons/Glyph';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { navigationStore } from '../../contexts/navigation-store';
import { DeviceReproductionPicker } from './DeviceReproductionPicker';
import {
  axRectOnShownFrame,
  type DeviceFrameRotation,
} from './deviceAxGeometry';
import {
  type DeviceToolsTarget,
  describeDeviceInstallFailure,
  describeDeviceLogsFailure,
  describeDeviceToolsFailure,
  useDeviceAccessibilityTree,
  useDeviceActionHistory,
  useDeviceAppAction,
  useDeviceAppInstall,
  useDeviceLogs,
  useDevicePermissions,
  useDeviceToolAction,
  useDeviceToolsSnapshot,
} from './deviceToolsApi';
import './DeviceToolsDrawer.css';

/**
 * The Device pane's Tools drawer and accessibility overlay (#1971, D10).
 *
 * Every value is the one the device REPORTED back (via the server), with
 * where it came from when that matters: iOS cannot report its simulated
 * location or app permissions, and the drawer says so instead of echoing
 * what was sent. Every change is one typed action; the device is read back
 * afterwards and that answer replaces what the drawer shows.
 *
 * Loaded lazily (it rides its own chunk, fetched the first time the drawer
 * or the overlay is opened).
 */

const UNREADABLE_COPY: Record<DeviceToolsUnreadableReason, string> = {
  unsupported: 'This device cannot report it.',
  'not-reported': 'The device did not report it.',
  'tool-unavailable':
    'The device tools are not installed on the device’s host.',
  'tool-failed': 'Reading it from the device failed.',
  'tool-timeout': 'The device did not answer in time.',
  'hub-unavailable': 'The device helper did not answer.',
  'device-host-busy': 'The device’s host is busy. Refresh to try again.',
  'device-host-unavailable': 'The device’s host could not be reached.',
  'device-host-not-enabled': 'Devices are not enabled on the device’s host.',
};

const PERMISSION_LABEL: Record<DevicePermission, string> = {
  camera: 'Camera',
  microphone: 'Microphone',
  photos: 'Photos',
  'media-library': 'Media library',
  contacts: 'Contacts',
  calendar: 'Calendar',
  reminders: 'Reminders',
  location: 'Location',
  motion: 'Motion & fitness',
  notifications: 'Notifications',
};

const DECISION_LABEL: Record<DevicePermissionDecision, string> = {
  grant: 'Grant',
  revoke: 'Revoke',
  reset: 'Reset',
};

const LOCATION_PRESETS = [
  { label: 'San Francisco', latitude: 37.7749, longitude: -122.4194 },
  { label: 'London', latitude: 51.5074, longitude: -0.1278 },
  { label: 'Tokyo', latitude: 35.6762, longitude: 139.6503 },
] as const;

const APP_ID = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)+$/;

const DEFAULT_PUSH = JSON.stringify(
  { aps: { alert: { title: 'Station', body: 'Hello from Station' } } },
  null,
  2,
);

/**
 * A typed coordinate: a decimal point OR a single decimal comma (a comma
 * locale's "51,5074"). Anything else — empty, two separators, text — is
 * null, and the form says what it needs.
 */
function parseCoordinate(text: string): number | null {
  const trimmed = text.trim();
  const normalized =
    !trimmed.includes('.') && (trimmed.match(/,/g) ?? []).length === 1
      ? trimmed.replace(',', '.')
      : trimmed;
  if (!/^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function formatCoordinate(value: number): string {
  return value.toFixed(4);
}

function unreadableLine<T>(readBack: DeviceReadBack<T>): string | null {
  return readBack.state === 'unreadable'
    ? UNREADABLE_COPY[readBack.reason]
    : null;
}

function LocationReadback({ location }: { location?: DeviceLocationReadBack }) {
  if (!location || location.state === 'unreadable')
    return (
      <p className="device-tools__line" role="status">
        {location ? unreadableLine(location) : '—'}
      </p>
    );

  const { value } = location;
  const coordinates = value
    ? `${formatCoordinate(value.latitude)}, ${formatCoordinate(value.longitude)}`
    : null;
  return (
    <div className="device-tools__row" role="status">
      {location.state === 'read' ? (
        <span className="device-tools__label">Reported by device</span>
      ) : (
        <span className="device-tools__label">
          {value ? 'Last set from Station' : 'Cleared from Station'}
          {' · '}
          <time dateTime={location.setAt}>
            {new Date(location.setAt).toLocaleTimeString([], {
              hour: 'numeric',
              minute: '2-digit',
            })}
          </time>
        </span>
      )}
      {coordinates ? (
        <code className="device-tools__value">{coordinates}</code>
      ) : null}
      {location.state === 'last-set' ? (
        <p className="device-tools__muted">
          This device cannot report its location back.
        </p>
      ) : null}
    </div>
  );
}

/** Which part of the device tools the ⋯ menu opened. */
export type DeviceToolsView = 'apps' | 'logs' | 'settings';

const VIEW_TITLE: Record<DeviceToolsView, string> = {
  apps: 'Apps',
  logs: 'Logs',
  settings: 'Device settings',
};

/** Device settings sections start folded; Apps and Logs show theirs open. */
const SectionsCollapsed = createContext(false);

export interface DeviceToolsDrawerProps {
  view: DeviceToolsView;
  requestScope: ApiRequestScope;
  projectSlug: string | null;
  sourceSessionId?: string;
  target: DeviceToolsTarget;
  deviceName: string;
  /** `overlay` below 560px of container width, `docked` (288px) above. */
  layout: 'overlay' | 'docked';
  axOverlay: boolean;
  onAxOverlayChange: (enabled: boolean) => void;
  /** The device is streaming and on screen (the overlay polls only then). */
  streamVisible: boolean;
  onClose: () => void;
}

/**
 * The drawer the Device ⋯ menu opens on one view. Its tools run on the
 * device's own host: this Station's `xcrun`/`adb`, or an SSH device host's
 * allowlisted tool mode (#2442); the server says why when it cannot.
 */
export function DeviceToolsDrawer(props: DeviceToolsDrawerProps) {
  const { requestScope, projectSlug, target, view } = props;
  const previews = useFeaturePreviewsQuery(requestScope.apiBase);
  const deviceLoopEnabled =
    previews.data?.some(
      (preview) => preview.id === 'device-developer-loop' && preview.enabled,
    ) === true;
  const snapshot = useDeviceToolsSnapshot(requestScope, target, projectSlug);
  const action = useDeviceToolAction(requestScope, target, projectSlug);
  // Same cache entry the overlay polls; this observer never fetches.
  const tree = useDeviceAccessibilityTree(
    requestScope,
    target,
    projectSlug,
    false,
  );
  const [lastAction, setLastAction] = useState<DeviceToolAction['type'] | null>(
    null,
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const history = useDeviceActionHistory(
    requestScope,
    target,
    projectSlug,
    deviceLoopEnabled && historyOpen,
  );
  const [logAppId, setLogAppId] = useState('');
  const [logFilter, setLogFilter] = useState('');
  const [logLevel, setLogLevel] = useState('all');
  const [logsPaused, setLogsPaused] = useState(true);
  const targetKey = JSON.stringify([
    target.hostId,
    target.platform,
    target.deviceId,
  ]);
  const [logsTarget, setLogsTarget] = useState(targetKey);
  useEffect(() => {
    setLogsTarget(targetKey);
    setLogsPaused(true);
  }, [targetKey]);
  const logs = useDeviceLogs(
    requestScope,
    target,
    projectSlug,
    logAppId,
    view === 'logs' &&
      deviceLoopEnabled &&
      !logsPaused &&
      logsTarget === targetKey &&
      APP_ID.test(logAppId),
  );
  const headingId = useId();
  const drawerRef = useRef<HTMLElement>(null);

  // Opening the drawer, or switching it to another view from the ⋯ menu,
  // moves focus into it. A docked↔overlay flip (a resize) must not pull focus
  // away. Closing returns focus to the ⋯ button (the pane owns that; see
  // DeviceStage).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the view is the change key.
  useEffect(() => {
    drawerRef.current?.focus();
  }, [view]);

  async function run(next: DeviceToolAction, done?: string) {
    setLastAction(next.type);
    setNotice(null);
    try {
      await action.mutateAsync(next);
      if (done) setNotice(done);
    } catch {
      // Shown from `action.error` below.
    }
  }

  const data = snapshot.data;
  const capabilities = data?.capabilities;
  const busy = action.isPending;
  const pendingFor = (type: DeviceToolAction['type']) =>
    busy && lastAction === type;

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      props.onClose();
    }
  }

  return (
    <aside
      aria-labelledby={headingId}
      className={`device-tools device-tools--${props.layout}`}
      data-layout={props.layout}
      data-testid="device-tools-drawer"
      onKeyDown={onKeyDown}
      ref={drawerRef}
      tabIndex={-1}
    >
      <div className="device-tools__header">
        <h3 className="device-tools__title" id={headingId}>
          {VIEW_TITLE[view]}
        </h3>
        <IconButton
          aria-label="Refresh device values"
          onClick={() => void snapshot.refetch()}
          pending={snapshot.isFetching}
          pendingLabel={null}
        >
          <RefreshGlyph />
        </IconButton>
        <IconButton
          aria-label={`Close ${VIEW_TITLE[view].toLowerCase()}`}
          onClick={props.onClose}
        >
          <CloseGlyph />
        </IconButton>
      </div>
      <div className="device-tools__body">
        {action.isError ? (
          <p className="device-tools__error" role="alert">
            {describeDeviceToolsFailure(action.error)}
          </p>
        ) : null}
        {notice ? (
          <p className="device-tools__notice" role="status">
            {notice}
          </p>
        ) : null}
        {snapshot.isLoading ? (
          <p className="device-tools__line" role="status">
            Reading {props.deviceName}’s settings…
          </p>
        ) : null}
        {snapshot.isError ? (
          <p className="device-tools__error" role="alert">
            {describeDeviceToolsFailure(snapshot.error)}
          </p>
        ) : null}

        {view === 'apps' ? (
          <Section>
            {!deviceLoopEnabled ? (
              <Empty
                label="Install and run apps"
                description="Enable Device developer loop in Feature previews."
                action={
                  <Button
                    size="sm"
                    onClick={() =>
                      navigationStore.navigate('/settings', {
                        view: 'advanced',
                        highlight: 'feature-previews',
                      })
                    }
                  >
                    Open feature previews
                  </Button>
                }
              />
            ) : null}
            <Row label="Foreground app">
              {data ? (
                data.foregroundApp.state === 'read' ? (
                  <code className="device-tools__value">
                    {data.foregroundApp.value?.appId ?? 'None'}
                  </code>
                ) : (
                  <span className="device-tools__muted">
                    {unreadableLine(data.foregroundApp)}
                  </span>
                )
              ) : (
                <span className="device-tools__muted">—</span>
              )}
            </Row>
            {deviceLoopEnabled ? (
              <AppActions
                key={JSON.stringify([
                  targetKey,
                  projectSlug,
                  requestScope.apiBase,
                  requestScope.authorityKey,
                ])}
                requestScope={requestScope}
                target={target}
                projectSlug={projectSlug}
                sourceSessionId={props.sourceSessionId}
              />
            ) : null}
          </Section>
        ) : null}

        {view === 'logs' && deviceLoopEnabled ? (
          <Section>
            <label className="device-tools__field">
              <span className="device-tools__label">App ID</span>
              <input
                value={logAppId}
                onChange={(event) => setLogAppId(event.target.value)}
              />
            </label>
            <label className="device-tools__field">
              <span className="device-tools__label">Filter</span>
              <input
                value={logFilter}
                onChange={(event) => setLogFilter(event.target.value)}
              />
            </label>
            <label className="device-tools__field">
              <span className="device-tools__label">Level</span>
              <select
                value={logLevel}
                onChange={(event) => setLogLevel(event.target.value)}
              >
                <option value="all">All</option>
                <option value="error">Error</option>
              </select>
            </label>
            <Button
              size="sm"
              disabled={!APP_ID.test(logAppId)}
              onClick={() => {
                setLogsTarget(targetKey);
                setLogsPaused(!logsPaused);
              }}
            >
              {logsPaused ? 'Start logs' : 'Pause logs'}
            </Button>
            {logs.isFetching ? <p role="status">Reading logs…</p> : null}
            {logs.isError ? (
              <ErrorState
                variant="compact"
                title="Logs unavailable"
                description={describeDeviceLogsFailure(logs.error)}
                action={
                  <Button size="sm" onClick={() => void logs.refetch()}>
                    Retry
                  </Button>
                }
              />
            ) : null}
            {logs.data && !logs.data.output ? (
              <p className="device-tools__muted">
                No log entries in this sample.
              </p>
            ) : null}
            {logs.data ? (
              <>
                {logs.data.truncated ? (
                  <p>Older log output was truncated.</p>
                ) : null}
                <pre className="device-tools__logs">
                  {logs.data.output
                    .split('\n')
                    .filter(
                      (line) =>
                        line.toLowerCase().includes(logFilter.toLowerCase()) &&
                        (logLevel === 'all' ||
                          /\b(error|fault)\b|(?:^|\s)(?:E|Er|Fa)(?:\s|\/)/i.test(
                            line,
                          )),
                    )
                    .join('\n')}
                </pre>
              </>
            ) : null}
          </Section>
        ) : null}

        {view === 'apps' && deviceLoopEnabled ? (
          <Section title="Action history">
            <details
              onToggle={(event) => setHistoryOpen(event.currentTarget.open)}
            >
              <summary>Session actions</summary>
              {history.isLoading ? (
                <SkeletonBlock count={1} label="Loading action history" />
              ) : null}
              {history.isError ? (
                <ErrorState
                  variant="compact"
                  title="History unavailable"
                  description="Open a device session and try again."
                  action={
                    <Button size="sm" onClick={() => void history.refetch()}>
                      Retry
                    </Button>
                  }
                />
              ) : null}
              {history.data?.length === 0 ? (
                <p>Actions in this session will appear here.</p>
              ) : null}
              {history.data?.length ? (
                <ol>
                  {history.data.map((entry, index) => (
                    <li key={`${entry.at}-${index}`}>
                      {entry.action} · {entry.actor} · {entry.outcome}
                    </li>
                  ))}
                </ol>
              ) : null}
              {history.data ? (
                <Button size="sm" onClick={() => void history.refetch()}>
                  Refresh history
                </Button>
              ) : null}
            </details>
          </Section>
        ) : null}

        {view === 'settings' &&
        capabilities &&
        !capabilities.appearance &&
        !capabilities.accessibility &&
        !capabilities.push &&
        !capabilities.location &&
        capabilities.permissions.length === 0 ? (
          <p className="device-tools__muted">
            This device offers no settings here.
          </p>
        ) : null}
        {view === 'settings' && capabilities ? (
          <SectionsCollapsed.Provider value={true}>
            {capabilities.appearance ? (
              <Section title="Appearance">
                <p className="device-tools__line">
                  {data?.appearance.state === 'read'
                    ? `The device reports ${data.appearance.value} mode.`
                    : data
                      ? unreadableLine(data.appearance)
                      : null}
                </p>
                <fieldset
                  aria-label="Appearance"
                  className="device-tools__actions device-tools__fieldset"
                >
                  {(['light', 'dark'] as const).map((mode) => (
                    <Button
                      aria-pressed={
                        data?.appearance.state === 'read' &&
                        data.appearance.value === mode
                      }
                      disabled={busy && !pendingFor('set-appearance')}
                      key={mode}
                      onClick={() =>
                        void run({ type: 'set-appearance', appearance: mode })
                      }
                      pending={pendingFor('set-appearance')}
                      size="sm"
                    >
                      {mode === 'light' ? 'Light' : 'Dark'}
                    </Button>
                  ))}
                </fieldset>
              </Section>
            ) : null}

            {capabilities.accessibility ? (
              <AccessibilitySection
                enabled={props.axOverlay}
                onChange={props.onAxOverlayChange}
                streamVisible={props.streamVisible}
                tree={tree.data}
                treeError={tree.error}
              />
            ) : null}

            {capabilities.push ? (
              <PushSection
                busy={busy}
                defaultAppId={
                  data?.foregroundApp.state === 'read'
                    ? (data.foregroundApp.value?.appId ?? '')
                    : ''
                }
                onSend={(appId, payload) =>
                  run(
                    { type: 'send-push', appId, payload },
                    `Sent to ${appId}. The simulator accepted it; whether the app shows it is up to the app.`,
                  )
                }
                pending={pendingFor('send-push')}
              />
            ) : null}

            {capabilities.location ? (
              <LocationSection
                busy={busy}
                canClear={capabilities.clearLocation}
                location={data?.location}
                onClear={() => run({ type: 'clear-location' })}
                onSet={(latitude, longitude) =>
                  run({ type: 'set-location', latitude, longitude })
                }
                pending={
                  pendingFor('set-location') || pendingFor('clear-location')
                }
              />
            ) : null}

            {capabilities.permissions.length > 0 ? (
              <PermissionsSection
                busy={busy}
                decisions={capabilities.permissionDecisions}
                onDecide={(appId, permission, decision) =>
                  run({ type: 'set-permission', appId, permission, decision })
                }
                pending={pendingFor('set-permission')}
                permissions={capabilities.permissions}
                projectSlug={projectSlug}
                requestScope={requestScope}
                target={target}
              />
            ) : null}
          </SectionsCollapsed.Provider>
        ) : null}
      </div>
    </aside>
  );
}

function AppActions({
  requestScope,
  target,
  projectSlug,
  sourceSessionId,
}: {
  requestScope: ApiRequestScope;
  target: DeviceToolsTarget;
  projectSlug: string | null;
  sourceSessionId?: string;
}) {
  const [pickingReproduction, setPickingReproduction] = useState(false);
  const reproductionButton = useRef<HTMLButtonElement>(null);
  const [appId, setAppId] = useState('');
  const [url, setUrl] = useState('');
  const [artifactPath, setArtifactPath] = useState('');
  const [artifactFile, setArtifactFile] = useState<File | null>(null);
  const install = useDeviceAppInstall(requestScope, target, projectSlug);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useDeviceAppAction(requestScope, target, projectSlug);
  const run = async (next: DeviceAppAction) => {
    setNotice(null);
    try {
      const result = await action.mutateAsync(next);
      setNotice(
        result.observed === 'foreground'
          ? 'App is in the foreground.'
          : 'App is not running.',
      );
    } catch {
      /* The error is shown below. */
    }
  };
  const valid = APP_ID.test(appId) && appId.length <= 255;
  return (
    <>
      <label className="device-tools__field">
        <span className="device-tools__label">Project workspace app path</span>
        <input
          value={artifactPath}
          onChange={(event) => setArtifactPath(event.target.value)}
          placeholder={
            target.platform === 'ios' ? 'build/Sample.app' : 'build/app.apk'
          }
        />
      </label>
      <div className="device-tools__actions">
        <Button
          size="sm"
          disabled={!projectSlug || !artifactPath.trim() || install.isPending}
          onClick={() =>
            void install
              .mutateAsync({ kind: 'workspace', path: artifactPath.trim() })
              .catch(() => {})
          }
        >
          Install from workspace
        </Button>
      </div>
      <label className="device-tools__field">
        <span className="device-tools__label">App file</span>
        <input
          type="file"
          accept={target.platform === 'ios' ? '.zip' : '.apk'}
          onChange={(event) => setArtifactFile(event.target.files?.[0] ?? null)}
        />
      </label>
      <div className="device-tools__actions">
        <Button
          size="sm"
          disabled={!projectSlug || !artifactFile || install.isPending}
          onClick={() => {
            if (artifactFile)
              void install
                .mutateAsync({ kind: 'upload', file: artifactFile })
                .catch(() => {});
          }}
        >
          Upload and install
        </Button>
      </div>
      {install.isPending ? (
        <SkeletonBlock count={1} label="Installing app" />
      ) : null}
      {install.isSuccess ? (
        <p role="status">
          Installed {install.data.appId} (build {install.data.build}).
        </p>
      ) : null}
      {install.isError ? (
        <ErrorState
          variant="compact"
          title="Install did not complete"
          description={describeDeviceInstallFailure(install.error)}
        />
      ) : null}
      <label className="device-tools__field">
        <span className="device-tools__label">App to control</span>
        <input
          value={appId}
          maxLength={255}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setAppId(event.target.value)}
        />
      </label>
      <div className="device-tools__actions">
        <Button
          size="sm"
          ref={reproductionButton}
          disabled={!valid || !projectSlug || !sourceSessionId}
          onClick={() => setPickingReproduction(true)}
        >
          Save reproduction to Task
        </Button>
      </div>
      {pickingReproduction && projectSlug && sourceSessionId ? (
        <DeviceReproductionPicker
          scope={requestScope}
          projectSlug={projectSlug}
          sourceSessionId={sourceSessionId}
          appId={appId}
          returnFocusTarget={reproductionButton.current}
          onClose={() => setPickingReproduction(false)}
          onSaved={(title) => setNotice(`Reproduction saved to “${title}”.`)}
        />
      ) : null}
      <div className="device-tools__actions">
        <Button
          size="sm"
          disabled={!valid || action.isPending}
          onClick={() => void run({ type: 'launch', appId })}
        >
          Launch
        </Button>
        <Button
          size="sm"
          disabled={!valid || action.isPending}
          onClick={() => void run({ type: 'terminate', appId })}
        >
          Terminate
        </Button>
      </div>
      <label className="device-tools__field">
        <span className="device-tools__label">URL</span>
        <input
          value={url}
          maxLength={500}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setUrl(event.target.value)}
        />
      </label>
      <div className="device-tools__actions">
        <Button
          size="sm"
          disabled={!valid || !url || action.isPending}
          onClick={() => void run({ type: 'open-url', appId, url })}
        >
          Open URL
        </Button>
      </div>
      {action.isPending ? (
        <SkeletonBlock count={1} label="Checking app state" />
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {action.isError ? (
        <ErrorState
          variant="compact"
          title="App action unavailable"
          description={describeDeviceToolsFailure(action.error)}
        />
      ) : null}
    </>
  );
}

/** A drawer section; untitled when it is the whole of its view (Apps, Logs). */
function Section({ title, children }: { title?: string; children: ReactNode }) {
  const id = useId();
  const collapsible = useContext(SectionsCollapsed);
  const [expanded, setExpanded] = useState(!collapsible);
  if (!title)
    return <section className="device-tools__section">{children}</section>;
  return (
    <section aria-labelledby={id} className="device-tools__section">
      <h4 className="device-tools__section-title">
        {collapsible ? (
          <DisclosureToggle
            id={id}
            expanded={expanded}
            onToggle={() => setExpanded((open) => !open)}
          >
            {title}
          </DisclosureToggle>
        ) : (
          <span id={id}>{title}</span>
        )}
      </h4>
      {expanded ? children : null}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="device-tools__row">
      <span className="device-tools__label">{label}</span>
      {children}
    </div>
  );
}

function AccessibilitySection({
  enabled,
  onChange,
  streamVisible,
  tree,
  treeError,
}: {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  streamVisible: boolean;
  tree: DeviceAccessibilityTree | undefined;
  treeError: unknown;
}) {
  let line: string;
  if (!enabled) line = 'Off.';
  else if (!streamVisible)
    line = 'Paused while the device is not showing. It resumes when it is.';
  else if (treeError) line = describeDeviceToolsFailure(treeError);
  else if (!tree) line = 'Reading the accessibility tree…';
  // `truncated` has two causes (the element cap and the response byte
  // cap), so the count shown is the one drawn, never a fixed number.
  else
    line = `${tree.elements.length} element${tree.elements.length === 1 ? '' : 's'} outlined, re-read every 2 seconds.${tree.truncated ? ` The tree was larger; only these ${tree.elements.length} are shown.` : ''}`;
  return (
    <Section title="Accessibility">
      <div className="device-tools__actions">
        <Button
          aria-pressed={enabled}
          onClick={() => onChange(!enabled)}
          size="sm"
        >
          {enabled ? 'Hide accessibility frames' : 'Show accessibility frames'}
        </Button>
      </div>
      <p className="device-tools__line" role="status">
        {line}
      </p>
    </Section>
  );
}

function PushSection({
  defaultAppId,
  busy,
  pending,
  onSend,
}: {
  defaultAppId: string;
  busy: boolean;
  pending: boolean;
  onSend: (appId: string, payload: Record<string, unknown>) => void;
}) {
  const appIdId = useId();
  const payloadId = useId();
  const [appId, setAppId] = useState<string | null>(null);
  const [payload, setPayload] = useState(DEFAULT_PUSH);
  const effectiveAppId = appId ?? defaultAppId;
  let parsed: Record<string, unknown> | null = null;
  let problem: string | null = null;
  try {
    const value: unknown = JSON.parse(payload);
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      (value as { aps?: unknown }).aps &&
      typeof (value as { aps?: unknown }).aps === 'object'
    )
      parsed = value as Record<string, unknown>;
    else problem = 'The payload must be a JSON object with an "aps" object.';
  } catch {
    problem = 'The payload is not valid JSON.';
  }
  const bytes = parsed
    ? new TextEncoder().encode(JSON.stringify(parsed)).length
    : 0;
  if (!problem && bytes > DEVICE_PUSH_PAYLOAD_MAX_BYTES)
    problem = `The payload is ${bytes} bytes; a push allows ${DEVICE_PUSH_PAYLOAD_MAX_BYTES}.`;
  const appIdValid = APP_ID.test(effectiveAppId);
  return (
    <Section title="Push notification">
      <label className="device-tools__field" htmlFor={appIdId}>
        <span className="device-tools__label">App (bundle id)</span>
        <input
          autoCapitalize="off"
          autoComplete="off"
          id={appIdId}
          onChange={(event) => setAppId(event.target.value)}
          spellCheck={false}
          value={effectiveAppId}
        />
      </label>
      <label className="device-tools__field" htmlFor={payloadId}>
        <span className="device-tools__label">Payload (JSON)</span>
        <textarea
          id={payloadId}
          onChange={(event) => setPayload(event.target.value)}
          rows={5}
          spellCheck={false}
          value={payload}
        />
      </label>
      {problem ? (
        <p className="device-tools__muted">{problem}</p>
      ) : (
        <p className="device-tools__muted">
          {bytes} of {DEVICE_PUSH_PAYLOAD_MAX_BYTES} bytes
        </p>
      )}
      <div className="device-tools__actions">
        <Button
          disabled={!parsed || !!problem || !appIdValid || (busy && !pending)}
          onClick={() => parsed && onSend(effectiveAppId, parsed)}
          pending={pending}
          pendingLabel="Sending…"
          size="sm"
          variant="primary"
        >
          Send push
        </Button>
      </div>
    </Section>
  );
}

function LocationSection({
  location,
  canClear,
  busy,
  pending,
  onSet,
  onClear,
}: {
  location: DeviceLocationReadBack | undefined;
  canClear: boolean;
  busy: boolean;
  pending: boolean;
  onSet: (latitude: number, longitude: number) => void;
  onClear: () => void;
}) {
  const latId = useId();
  const lonId = useId();
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const lat = parseCoordinate(latitude);
  const lon = parseCoordinate(longitude);
  const valid =
    lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const typed = latitude.trim() !== '' || longitude.trim() !== '';
  return (
    <Section title="Location">
      <LocationReadback location={location} />
      <fieldset className="device-tools__fieldset">
        <legend className="device-tools__label">Set to a preset</legend>
        <div className="device-tools__actions">
          {LOCATION_PRESETS.map((preset) => (
            <Button
              disabled={busy}
              key={preset.label}
              onClick={() => onSet(preset.latitude, preset.longitude)}
              size="sm"
            >
              {preset.label}
            </Button>
          ))}
        </div>
      </fieldset>
      <div className="device-tools__coordinates">
        <label className="device-tools__field" htmlFor={latId}>
          <span className="device-tools__label">Latitude</span>
          <input
            id={latId}
            inputMode="decimal"
            onChange={(event) => setLatitude(event.target.value)}
            value={latitude}
          />
        </label>
        <label className="device-tools__field" htmlFor={lonId}>
          <span className="device-tools__label">Longitude</span>
          <input
            id={lonId}
            inputMode="decimal"
            onChange={(event) => setLongitude(event.target.value)}
            value={longitude}
          />
        </label>
      </div>
      {typed && !valid ? (
        <p className="device-tools__muted" role="status">
          Enter a latitude from -90 to 90 and a longitude from -180 to 180, for
          example 51.5074 and -0.1278 (a decimal comma works too).
        </p>
      ) : null}
      <ActionRow
        className="device-tools__actions device-tools__location-actions"
        overflowLabel="More location actions"
        secondary={
          canClear ? (
            <Button disabled={busy} onClick={onClear} size="sm" variant="ghost">
              Clear location
            </Button>
          ) : null
        }
        primary={
          <Button
            disabled={!valid || (busy && !pending)}
            onClick={() => valid && onSet(lat, lon)}
            pending={pending}
            pendingLabel="Setting…"
            size="sm"
            variant="primary"
          >
            Set location
          </Button>
        }
      />
    </Section>
  );
}

function PermissionsSection({
  requestScope,
  projectSlug,
  target,
  permissions,
  decisions,
  busy,
  pending,
  onDecide,
}: {
  requestScope: ApiRequestScope;
  projectSlug: string | null;
  target: DeviceToolsTarget;
  permissions: readonly DevicePermission[];
  decisions: readonly DevicePermissionDecision[];
  busy: boolean;
  pending: boolean;
  onDecide: (
    appId: string,
    permission: DevicePermission,
    decision: DevicePermissionDecision,
  ) => void;
}) {
  const appIdId = useId();
  const permissionId = useId();
  const [appId, setAppId] = useState('');
  const [permission, setPermission] = useState<DevicePermission>(
    permissions[0]!,
  );
  const [readFor, setReadFor] = useState<string | null>(null);
  const [decided, setDecided] = useState<DevicePermissionDecision | null>(null);
  const readBack = useDevicePermissions(
    requestScope,
    target,
    projectSlug,
    readFor,
  );
  const appIdValid = APP_ID.test(appId);
  const current = readBack.data?.permissions;
  return (
    <Section title="Permissions">
      <label className="device-tools__field" htmlFor={appIdId}>
        <span className="device-tools__label">App (bundle id or package)</span>
        <input
          autoCapitalize="off"
          autoComplete="off"
          id={appIdId}
          onChange={(event) => setAppId(event.target.value)}
          spellCheck={false}
          value={appId}
        />
      </label>
      <label className="device-tools__field" htmlFor={permissionId}>
        <span className="device-tools__label">Permission</span>
        <select
          id={permissionId}
          onChange={(event) =>
            setPermission(event.target.value as DevicePermission)
          }
          value={permission}
        >
          {permissions.map((entry) => (
            <option key={entry} value={entry}>
              {PERMISSION_LABEL[entry]}
            </option>
          ))}
        </select>
      </label>
      <fieldset
        aria-label="Permission decision"
        className="device-tools__actions device-tools__fieldset"
      >
        {decisions.map((decision) => (
          <Button
            // Every decision is disabled while ANY action runs (no double
            // send); the one in flight shows it.
            disabled={!appIdValid || busy}
            key={decision}
            onClick={() => {
              setDecided(decision);
              setReadFor(appId);
              onDecide(appId, permission, decision);
            }}
            pending={pending && decided === decision}
            size="sm"
          >
            {DECISION_LABEL[decision]}
          </Button>
        ))}
        <Button
          disabled={!appIdValid}
          onClick={() => {
            // A new app id is read by the query it enables; the same one is
            // read again. Never a refetch for an id the query is not for.
            if (readFor === appId) void readBack.refetch();
            else setReadFor(appId);
          }}
          size="sm"
        >
          Read permissions
        </Button>
      </fieldset>
      {readFor && current ? (
        current.state === 'read' ? (
          <ul
            aria-label={`Permissions of ${readFor}`}
            className="device-tools__list"
          >
            {permissions.map((entry) => (
              <li key={entry}>
                {PERMISSION_LABEL[entry]}:{' '}
                {current.value[entry] === 'granted'
                  ? 'Granted'
                  : current.value[entry] === 'denied'
                    ? 'Denied'
                    : 'Not requested'}
              </li>
            ))}
          </ul>
        ) : (
          <p className="device-tools__muted">
            {current.reason === 'unsupported'
              ? 'This device cannot report permission state. A change is accepted by the simulator but cannot be read back.'
              : UNREADABLE_COPY[current.reason]}
          </p>
        )
      ) : null}
    </Section>
  );
}

/**
 * The accessibility frames over the device's screen. Polls the tree every
 * 2 s only while it is mounted AND `visible` (the stream is live); the
 * drawer need not be open. Drawn inside `LiveSurfaceCanvas`'s overlay
 * layer, which covers the drawn frame exactly and never takes pointers.
 */
export function DeviceAccessibilityOverlay(props: {
  requestScope: ApiRequestScope;
  projectSlug: string | null;
  target: DeviceToolsTarget;
  shown: { width: number; height: number };
  rotation: DeviceFrameRotation;
  visible: boolean;
}) {
  // The tree is read through the device's OWN host's hub (#2442).
  const tree = useDeviceAccessibilityTree(
    props.requestScope,
    props.target,
    props.projectSlug,
    props.visible,
  );
  const data = tree.data;
  if (!data || !props.visible) return null;
  return (
    <div className="device-ax-overlay" data-testid="device-ax-overlay">
      {data.elements.map((element, index) => {
        const rect = axRectOnShownFrame(
          element,
          data.space,
          props.shown,
          props.rotation,
        );
        return (
          <div
            className="device-ax-overlay__frame"
            data-ax-id={element.id}
            // Ids repeat in some trees; the index keeps keys unique.
            key={`${element.id}:${index}`}
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.width * 100}%`,
              height: `${rect.height * 100}%`,
            }}
          >
            {element.label ? (
              <span className="device-ax-overlay__label">{element.label}</span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
