import type { MobileDeviceSession } from '@kontourai/station-contracts/mobile-device';
import type { BrowserSessionView } from '@kontourai/station-contracts/workspace-browser-pane';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { closeMobileDeviceSession } from '@kontourai/station-sdk/mobile-device';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/Button';
import {
  ArrowLeftGlyph,
  ArrowRightGlyph,
  CloseGlyph,
  glyph,
  PhoneGlyph,
  PlusGlyph,
  SidebarGlyph,
} from '../components/icons/Glyph';
import { ResponsiveDialogSurface } from '../components/ResponsiveDialogSurface';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import type {
  OpenInRegionOutcome,
  OpenInRegionRefusal,
} from '../contexts/RegionModelContext';
import { useOpenDeviceInRegion } from '../contexts/useOpenDeviceInRegion';
import {
  describeOpenInRegionRefusal,
  type OpenPaneRefusal,
  useOpenBrowserSessionInRegion,
} from '../contexts/useOpenInRegion';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import { useFeatureSettings } from '../hooks/useFeatureSettings';
import { useNarrowViewport } from '../hooks/useNarrowViewport';
import {
  LiveSurfaceCanvas,
  type LiveSurfaceControlState,
} from '../live-surface/LiveSurfaceCanvas';
import {
  CONTROLS_AUTO_HIDE_MS,
  isKeyboardFocus,
  LiveSurfaceViewerControls,
  useAutoHide,
} from '../live-surface/LiveSurfaceViewerControls';
import { viewportToFill } from '../workspace-panes/browser-pane/browserDevicePresets';
import {
  browserPaneApi,
  describeBrowserFailure,
} from '../workspace-panes/browser-pane/browserPaneApi';
import {
  DeviceFoldSettings,
  DevicePostureControl,
} from '../workspace-panes/device/DeviceFoldControls';
import { useDeviceFold } from '../workspace-panes/device/DeviceFoldView';
import { DeviceImmersiveActions } from '../workspace-panes/device/DeviceImmersiveActions';
import {
  DEVICE_PLACEHOLDER_ASPECT,
  deviceCornerRadius,
  deviceOsLabel,
} from '../workspace-panes/device/deviceScreen';
import { AgentDeviceReveal } from './AgentDeviceReveal';
import { BrowserSessionSurface } from './BrowserSessionSurface';
import { useSessionEnd } from './EndSession';
import {
  type FloatFetch,
  FloatReadError,
  floatReadDelay,
  readEnvelope,
  useBrowserSessionReads,
} from './useBrowserSessionReads';

export {
  type FloatFetch,
  FloatReadError,
  floatReadDelay,
} from './useBrowserSessionReads';

import { pickAutoFloatCandidate } from './autoFloatCandidate';
import {
  clampFloatPosition,
  FLOAT_EDGE_GAP,
  FLOAT_KEYBOARD_STEP,
  FLOAT_MIN_SIZE,
  type FloatFrame,
  type FloatObstacles,
  type FloatResizeDirection,
  type FloatSize,
  floatTuckSide,
  isFloatArrowKey,
  nudgeFloatFrame,
  resizeFloatFrame,
  resolveFloatFrame,
} from './floatLayout';
import {
  browserShownSourceKey,
  type DeviceFloatSource,
  type FloatSource,
  floatSourceKey,
} from './floatSource';
import {
  clearFloatNotice,
  closeFloat,
  dismissFloat,
  type FloatNotice as FloatNoticeState,
  type FloatTuckSide,
  getFloatGeneration,
  getFloatingSource,
  getFloatNotice,
  getFloatPlacement,
  handOffFloat,
  isFloatDismissed,
  isFloatHandedOff,
  migrateFloatConversation,
  openFloat,
  registerFloatHost,
  setFloatNotice,
  setFloatPlacement,
  takeFloatRequest,
  useFloatStoreVersion,
} from './floatStore';
import {
  agentInputOf,
  DRIVER_TEXT,
  type RecentAgentInput,
  useRecentDriver,
} from './recentDriver';
import {
  isSourceShown,
  useFloatSourceVisibility,
  useShownSourcesVersion,
  useSourceShown,
} from './shownSources';
import './FloatOverChat.css';

/**
 * Float over chat (#90 D9): a live surface — a Browser session or a Device
 * session — floated as a small movable player over the conversation,
 * so a user can watch and drive what an agent is doing without leaving it.
 *
 * - It floats over the chat column, off the composer (measured live), 12px
 *   from every edge, at the source's aspect ratio.
 * - Its chrome is a dot; hovering or focusing it opens a pill with a drag
 *   handle, "Open in right panel" and Close, plus who is in control and
 *   "Take control" when that is not you. Who is in control comes from the
 *   player's own live view (`onControlState`): no second stream, no second
 *   fetch of the lease.
 * - It hides while a pane shows the same source (`shownSources`), which is
 *   also the connection budget: a hidden player has no live view.
 * - It floats on its own when an agent drives a browser in this chat's
 *   Project and no pane shows it (the "Automatically show agent browser
 *   sessions" setting, default on), never re-floating one the user put away
 *   in this conversation.
 * - A Device floats when a person uses "Float over chat" or an agent opens
 *   it in this conversation. A floated session is read from its
 *   device host's list, filtered to devices this viewer may view (D12).
 * - Too narrow a chat gets a one-line notice with the same two actions
 *   instead of a player that would cover the conversation.
 */

/** Below this chat width a player would cover the conversation. */
export const FLOAT_NARROW_WIDTH = 360;
/** How often the Project's sessions are re-read for auto-float. */
const FLOAT_POLL_MS = 5_000;
/**
 * Whether a failed read of a floated device's host is worth asking again.
 * Only a host that said it is briefly busy (503 `device-host-busy`) or a
 * read that never got an answer (the network, a dropped relay) is: every
 * other answer — refused, no such host, the host is unavailable, a list
 * that cannot be trusted — is final, and the floater goes (with a notice).
 */
function deviceReadRetries(error: unknown): boolean {
  if (!(error instanceof FloatReadError)) return true;
  return error.status === 503 && error.code === 'device-host-busy';
}

/** The sentence a chat shows when a floated device could not stay. */
function deviceFloatNotice(name: string, error: unknown): string {
  if (error instanceof FloatReadError) {
    if (error.status === 403)
      return `You cannot view ${name} from here, so it is not floating.`;
    if (error.status === 404 || error.status === 503)
      return `The device host for ${name} is not available, so it is not floating.`;
    if (error.status === 200)
      return `The device host for ${name} answered with sessions Station could not trust, so it is not floating.`;
  }
  return `${name} could not be shown here, so it is not floating.`;
}

/**
 * The open sessions on one device host that this viewer may VIEW (the route
 * filters by D12 access per (host, platform, device)). Every row must name
 * the host asked about: one that does not is not trusted, so the read fails.
 */
async function readDeviceHostSessions(
  fetcher: FloatFetch,
  apiBase: string,
  hostId: string,
  projectSlug: string | null,
  signal: AbortSignal,
): Promise<{ rows: MobileDeviceSession[]; canEnd: boolean }> {
  const query = projectSlug
    ? `?projectSlug=${encodeURIComponent(projectSlug)}`
    : '';
  const data = (await readEnvelope(
    fetcher,
    `${apiBase}/api/mobile-devices/hosts/${encodeURIComponent(hostId)}/sessions${query}`,
    signal,
  )) as { sessions?: unknown; canManageDevices?: boolean } | null;
  const rows = data?.sessions;
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (row) =>
        typeof row === 'object' &&
        row !== null &&
        (row as { hostId?: unknown }).hostId === hostId &&
        typeof (row as { surfaceId?: unknown }).surfaceId === 'string',
    )
  )
    throw new FloatReadError(200);
  return {
    rows: rows as MobileDeviceSession[],
    canEnd: data?.canManageDevices === true,
  };
}

/** The device a source names, as the Device pane selects one. */
function deviceTargetOf(source: DeviceFloatSource) {
  return {
    hostId: source.hostId,
    platform: source.platform,
    deviceId: source.deviceId,
  };
}

/** The floated device's session in a host's list, if this viewer may see it. */
function deviceSessionOf(
  list: readonly MobileDeviceSession[] | undefined,
  source: DeviceFloatSource,
): MobileDeviceSession | undefined {
  return list?.find(
    (row) =>
      row.hostId === source.hostId &&
      row.platform === source.platform &&
      row.deviceId === source.deviceId,
  );
}

/**
 * The floater for one chat, mounted by `FloatOverChat` once its marker is in
 * the document. `anchor` is that marker.
 */
export function FloatOverChatHost({
  anchor,
  projectSlug,
  conversationKey,
  tabId,
  threadIds,
  transport = authenticatedFetch,
}: {
  anchor: HTMLElement;
  projectSlug: string;
  conversationKey: string;
  /** The chat tab's own id: the key before a conversation id exists. */
  tabId: string;
  threadIds: readonly string[];
  transport?: FloatFetch;
}) {
  // A new chat is keyed by its tab id until its conversation id lands; when
  // it does, what was recorded under the tab id moves with it (SF1). A
  // layout effect, so it lands before the auto-float effect of the same
  // commit reads the dismissals.
  const keyRef = useRef(conversationKey);
  useLayoutEffect(() => {
    const previous = keyRef.current;
    keyRef.current = conversationKey;
    if (previous !== conversationKey && previous === tabId)
      migrateFloatConversation(previous, conversationKey);
  }, [conversationKey, tabId]);
  const { apiBase } = useApiBase();
  const { settings } = useFeatureSettings();
  const autoFloat = settings.autoFloatAgentBrowserSessions !== false;
  const storeVersion = useFloatStoreVersion();
  const shownVersion = useShownSourcesVersion();
  const source = getFloatingSource(conversationKey);
  // This chat can take a person's "Float over chat" (the Device pane's)
  // while it is mounted; the first mounted chat to see a request floats it.
  useEffect(() => registerFloatHost(), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: storeVersion is the change signal for the module store's request.
  useEffect(() => {
    const request = takeFloatRequest();
    if (!request) return;
    clearFloatNotice(conversationKey);
    // A PERSON's request: a new session of the device floating now (another
    // surface) is a new float, read afresh, not the old one following it.
    openFloat(conversationKey, request.source, { requested: true });
    request.onTaken?.();
  }, [storeVersion, conversationKey]);
  const deviceSource = source?.kind === 'device' ? source : null;
  // The browser reads run to auto-float, or to follow a floated browser;
  // a floated device needs neither.
  const narrow = useNarrowViewport();
  const browserReads =
    narrow || (source === null ? autoFloat : source.kind === 'browser');
  const hostScope = useHostRequestAuthorityScope();
  const { access, sessions } = useBrowserSessionReads(
    apiBase,
    hostScope?.authorityKey ?? '',
    projectSlug,
    transport,
    browserReads,
  );
  const principalKey = access.data?.principalKey ?? null;
  // A floated device: its host's session list, as THIS viewer may see it
  // under the Project it was floated from.
  const deviceFailures = useRef(0);
  const deviceHostId = deviceSource?.hostId ?? null;
  const deviceProject = deviceSource?.projectSlug ?? null;
  // Keyed by THIS float's generation (review A): a float of another device
  // on the same host and Project — or of the same device after a close —
  // starts from a fresh read, never from an earlier float's cached list or
  // final error. A key rather than a comparison of update times, because a
  // fresh key cannot observe an old answer at all, while a time gate needs
  // a refetch to happen and trusts two clocks to order it.
  const deviceGeneration = deviceSource
    ? getFloatGeneration(conversationKey)
    : 0;
  const deviceSessions = useQuery({
    queryKey: [
      'float-over-chat',
      apiBase,
      'device-sessions',
      hostScope?.authorityKey,
      deviceProject,
      deviceHostId,
      deviceGeneration,
    ],
    queryFn: async ({ signal }) => {
      try {
        const answer = await readDeviceHostSessions(
          transport,
          apiBase,
          deviceHostId as string,
          deviceProject,
          signal,
        );
        deviceFailures.current = 0;
        return { ...answer, receivedAt: performance.now() };
      } catch (error) {
        deviceFailures.current += 1;
        throw error;
      }
    },
    enabled: deviceHostId !== null,
    retry: false,
    // Only a busy host or an unanswered read is asked again (backing off);
    // any other answer is final (the effect below closes the floater).
    refetchInterval: (query) =>
      query.state.error === null
        ? FLOAT_POLL_MS
        : deviceReadRetries(query.state.error)
          ? floatReadDelay(query.state.error, deviceFailures.current, false)
          : false,
  });
  const deviceRows = deviceSessions.data?.rows;
  const deviceError = deviceSessions.error;
  const deviceRetrying = deviceError !== null && deviceReadRetries(deviceError);

  useEffect(() => {
    if (!deviceSource) return;
    // A final answer (refused, no such host, unavailable, untrusted): the
    // floater goes, and the chat says why. Not a dismissal.
    if (deviceError !== null && !deviceReadRetries(deviceError)) {
      closeFloat(conversationKey);
      // No "Open in right panel" here (#2467): refused, or its host
      // is gone or untrusted — the pane could not show it either, and would
      // only dead-end after its wait.
      setFloatNotice(conversationKey, {
        subject: 'device',
        text: deviceFloatNotice(deviceSource.name, deviceError),
      });
      return;
    }
    if (!deviceRows || deviceError !== null) return;
    const current = deviceSessionOf(deviceRows, deviceSource);
    // Ended, or not one this viewer may view: the floater goes with it.
    if (!current) {
      closeFloat(conversationKey);
      setFloatNotice(conversationKey, {
        subject: 'device',
        text: `${deviceSource.name} is no longer open for you, so it is not floating.`,
        // Its host answered and lists devices: the pane can show the
        // device there to open again.
        device: deviceTargetOf(deviceSource),
      });
    } else if (current.surfaceId !== deviceSource.surfaceId)
      openFloat(conversationKey, {
        ...deviceSource,
        surfaceId: current.surfaceId,
      });
  }, [deviceSource, deviceRows, deviceError, conversationKey]);
  const list = sessions.data?.list;
  const receivedAt = sessions.data?.receivedAt;
  const mobileSessions =
    narrow && access.isSuccess && sessions.isSuccess
      ? (list ?? []).filter(
          (session) =>
            session.projectId === access.data.projectId &&
            session.projectSlug === projectSlug &&
            session.principalKey === access.data.principalKey &&
            session.threadId !== undefined &&
            threadIds.includes(session.threadId) &&
            session.state === 'live' &&
            Boolean(session.surfaceId),
        )
      : [];
  const mobileSession = mobileSessions.reduce<BrowserSessionView | undefined>(
    (latest, session) =>
      !latest || session.updatedAt > latest.updatedAt ? session : latest,
    undefined,
  );
  // Every poll re-decides, even one whose list is unchanged: a hand-off's
  // grace period can run out between two identical reads.
  const polledAt = sessions.dataUpdatedAt;

  // biome-ignore lint/correctness/useExhaustiveDependencies: shownVersion and polledAt are change signals (module stores, and a poll with an unchanged list); threadIds is compared by content.
  useEffect(() => {
    if (!list) return;
    if (source) {
      if (source.kind !== 'browser') return;
      const current = list.find(
        (session) => session.browserSessionId === source.browserSessionId,
      );
      // The session ended, closed or lost its live view: the floater goes
      // with it. Not a dismissal — if an agent drives it live again, it may
      // float again.
      if (current?.state !== 'live' || !current.surfaceId)
        closeFloat(conversationKey);
      else if (current.surfaceId !== source.surfaceId)
        openFloat(conversationKey, { ...source, surfaceId: current.surfaceId });
      return;
    }
    if (narrow || !autoFloat || principalKey === null) return;
    // Read the store, not this render's `source`: a person's float taken in
    // this same commit (the request effect above) must not be replaced by an
    // auto-float decided from the render before it.
    if (getFloatingSource(conversationKey) !== null) return;
    const candidate = pickAutoFloatCandidate(
      list,
      { projectSlug, threadIds, principalKey },
      (key) => {
        const shown = isSourceShown(
          browserShownSourceKey(
            key.slice('browser:'.length),
            apiBase,
            hostScope?.authorityKey,
          ),
        );
        return (
          isFloatHandedOff(conversationKey, key, shown) ||
          shown ||
          isFloatDismissed(conversationKey, key)
        );
      },
    );
    if (candidate?.surfaceId)
      openFloat(conversationKey, {
        kind: 'browser',
        browserSessionId: candidate.browserSessionId,
        surfaceId: candidate.surfaceId,
      });
  }, [
    list,
    source,
    autoFloat,
    narrow,
    projectSlug,
    conversationKey,
    principalKey,
    threadIds.join('\u0000'),
    shownVersion,
    polledAt,
  ]);

  const sourceKey = source ? floatSourceKey(source) : null;
  const visibilityKey =
    source?.kind === 'browser'
      ? browserShownSourceKey(
          source.browserSessionId,
          apiBase,
          hostScope?.authorityKey,
        )
      : sourceKey;
  const shownInPane = useSourceShown(visibilityKey);
  const browserCandidate =
    source?.kind === 'browser' &&
    list?.some(
      (candidate) =>
        candidate.browserSessionId === source.browserSessionId &&
        candidate.state === 'live' &&
        candidate.surfaceId === source.surfaceId,
    );
  const ownsBrowserView = useFloatSourceVisibility(
    browserCandidate ? visibilityKey : null,
  );
  const deviceHandedOff =
    source?.kind === 'device' && sourceKey !== null
      ? isFloatHandedOff(conversationKey, sourceKey, shownInPane)
      : false;
  const notice = getFloatNotice(conversationKey);
  const noticeCard = notice ? (
    <FloatNotice
      notice={notice}
      onDismiss={() => clearFloatNotice(conversationKey)}
    />
  ) : null;
  return (
    <>
      <AgentDeviceReveal
        projectSlug={projectSlug}
        conversationId={conversationKey}
        float
      />
      {noticeCard}
      {mobileSession && (
        <MobileBrowserHandoff
          key={JSON.stringify([
            apiBase,
            hostScope?.authorityKey,
            conversationKey,
          ])}
          canDrive={access.data?.canDrive !== false}
          candidate={mobileSession}
          sessions={mobileSessions}
          apiBase={apiBase}
          authorityKey={hostScope?.authorityKey ?? ''}
          transport={transport}
        />
      )}
      {browserCandidate && !shownInPane && !ownsBrowserView ? (
        <p role="status">Browser is shown in another view.</p>
      ) : null}
      {source &&
      !(mobileSession && source.kind === 'browser') &&
      !shownInPane &&
      !deviceHandedOff &&
      (source.kind !== 'browser' || ownsBrowserView)
        ? renderSource(source)
        : null}
    </>
  );

  function renderSource(source: FloatSource) {
    if (source.kind === 'device') {
      // Only a session the server listed for THIS viewer on THIS host. While
      // a busy or unreachable host is asked again, the floater stays — with
      // Close — saying it is waiting; it never lingers as nothing.
      const row = deviceSessionOf(deviceRows, source);
      const live = row !== undefined && row.surfaceId === source.surfaceId;
      if (!live && !deviceRetrying) return null;
      return (
        <DeviceFloat
          key={source.surfaceId}
          anchor={anchor}
          conversationKey={conversationKey}
          source={source}
          session={live ? row : null}
          canEnd={
            deviceSessions.data?.canEnd === true && !deviceSessions.isError
          }
          receivedAt={deviceSessions.data?.receivedAt}
          apiBase={apiBase}
          transport={transport}
        />
      );
    }
    const session = list?.find(
      (candidate) => candidate.browserSessionId === source.browserSessionId,
    );
    // Until the effect above closes it, a session that stopped being live
    // shows nothing rather than a live view of a surface that is gone.
    if (session?.state !== 'live' || !session.surfaceId) return null;
    return (
      <BrowserFloat
        key={source.surfaceId}
        anchor={anchor}
        conversationKey={conversationKey}
        source={source}
        session={session}
        receivedAt={receivedAt}
        apiBase={apiBase}
        authorityKey={hostScope?.authorityKey ?? ''}
        transport={transport}
        agentActionsEnabled={access.data?.experiencePreviewEnabled === true}
        canDrive={access.data?.canDrive !== false}
      />
    );
  }
}

interface FloatLayoutMeasure {
  container: FloatSize;
  obstacles: FloatObstacles;
  /** Where the chat body sits inside the overlay's positioning ancestor. */
  offset: { left: number; top: number };
}

function MobileBrowserHandoff({
  canDrive,
  candidate,
  sessions,
  apiBase,
  authorityKey,
  transport,
}: {
  canDrive: boolean;
  candidate: BrowserSessionView;
  sessions: readonly BrowserSessionView[];
  apiBase: string;
  authorityKey: string;
  transport: FloatFetch;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [paneError, setPaneError] = useState<string | null>(null);
  const openBrowser = useOpenBrowserSessionInRegion();
  const selected = sessions.find(
    (session) => session.browserSessionId === selectedId,
  );
  const onControlState = useCallback(() => {}, []);
  const close = () => {
    setSelectedId(null);
    setPaneError(null);
  };
  const end = useSessionEnd();
  const terminate = useMutation({
    mutationFn: (id: string) => browserPaneApi(apiBase, transport).close(id),
    onSuccess: (_, id) => {
      if (selectedId === id) close();
    },
    onError: () =>
      setPaneError(
        'Could not end the browser session. Check access and try again.',
      ),
  });
  const openInPane = () => {
    if (!openBrowser || !selected) return;
    const outcome = openBrowser({
      projectId: selected.projectId,
      browserSessionId: selected.browserSessionId,
    });
    if (outcome.ok) close();
    else setPaneError(describeOpenInRegionRefusal(outcome.reason));
  };

  return (
    <div className="float-over-chat__browser-handoff">
      <Button
        onClick={() => {
          if (openBrowser) {
            const outcome = openBrowser({
              projectId: candidate.projectId,
              browserSessionId: candidate.browserSessionId,
            });
            if (outcome.ok) return;
            setPaneError(describeOpenInRegionRefusal(outcome.reason));
          }
          setSelectedId(candidate.browserSessionId);
        }}
      >
        Open browser
      </Button>
      {selectedId && (
        <ResponsiveDialogSurface
          ariaLabel="Browser"
          layer="dialog"
          onClose={close}
          overlayClassName="float-over-chat__browser-dialog-overlay"
          panelClassName="float-over-chat__browser-dialog"
          sheetGesture={false}
        >
          <div className="float-over-chat__browser-dialog-header">
            <strong>{selected ? hostOf(selected.url) : 'Browser'}</strong>
            {canDrive && selected && (
              <Button
                disabled={terminate.isPending}
                onClick={() =>
                  end.ask('browser', () =>
                    terminate.mutate(selected.browserSessionId),
                  )
                }
              >
                End session
              </Button>
            )}
            {end.dialog}
            <Button onClick={close}>Close browser</Button>
          </div>
          {selected && openBrowser && (
            <Button onClick={openInPane}>Open in Browser pane</Button>
          )}
          {paneError && <p role="status">{paneError}</p>}
          {selected ? (
            <div className="float-over-chat__browser-dialog-view">
              <BrowserSessionSurface
                key={selected.surfaceId}
                session={selected}
                apiBase={apiBase}
                authorityKey={authorityKey}
                transport={transport}
                agentActionsEnabled={false}
                onControlState={onControlState}
                openInPanel={null}
              />
            </div>
          ) : (
            <p role="status">This browser tab is no longer live.</p>
          )}
        </ResponsiveDialogSurface>
      )}
    </div>
  );
}

function sameMeasure(a: FloatLayoutMeasure, b: FloatLayoutMeasure): boolean {
  const ca = a.obstacles.composer;
  const cb = b.obstacles.composer;
  return (
    a.container.width === b.container.width &&
    a.container.height === b.container.height &&
    a.offset.left === b.offset.left &&
    a.offset.top === b.offset.top &&
    (ca === cb ||
      (ca !== null &&
        cb !== null &&
        ca.left === cb.left &&
        ca.right === cb.right &&
        ca.height === cb.height))
  );
}

/**
 * The chat body (the marker's parent) and what is docked below the marker
 * (the composer stack), in the body's own coordinates. The stack reserves
 * the body's full width from the marker down: everything under it is kept
 * clear. `offset` places the overlay over the body from whatever ancestor
 * positions it, so the overlay covers the body and not the history
 * sidebar beside it.
 */
function measureFloatLayout(anchor: HTMLElement): FloatLayoutMeasure | null {
  const body = anchor.parentElement;
  if (!body) return null;
  const area = body.getBoundingClientRect();
  const marker = anchor.getBoundingClientRect();
  const positioned = (
    anchor.offsetParent as HTMLElement | null
  )?.getBoundingClientRect();
  const below = Math.max(0, Math.ceil(area.bottom - marker.top));
  return {
    container: { width: area.width, height: area.height },
    obstacles: {
      composer:
        below > 0 ? { left: 0, right: area.width, height: below } : null,
    },
    offset: {
      left: positioned ? area.left - positioned.left : 0,
      top: positioned ? area.top - positioned.top : 0,
    },
  };
}

function useFloatLayout(anchor: HTMLElement): FloatLayoutMeasure | null {
  const [layout, setLayout] = useState<FloatLayoutMeasure | null>(null);
  useLayoutEffect(() => {
    const body = anchor.parentElement;
    const measure = () => {
      const next = measureFloatLayout(anchor);
      setLayout((current) =>
        current && next && sameMeasure(current, next) ? current : next,
      );
    };
    measure();
    window.addEventListener('resize', measure);
    // The composer stack grows on its own (drafts, attachments, quotes), and
    // what is docked below the marker comes and goes: the body, and each of
    // its children, are observed, and re-observed when they change.
    const resize =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    const observeAll = () => {
      if (!resize || !body) return;
      resize.disconnect();
      resize.observe(body);
      for (const child of Array.from(body.children)) resize.observe(child);
    };
    observeAll();
    const mutations =
      typeof MutationObserver === 'undefined' || !body
        ? null
        : new MutationObserver(() => {
            observeAll();
            measure();
          });
    if (body) mutations?.observe(body, { childList: true });
    return () => {
      window.removeEventListener('resize', measure);
      resize?.disconnect();
      mutations?.disconnect();
    };
  }, [anchor]);
  return layout;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * The width to remember for a resize: never below the minimum. A chat too
 * tight for the minimum shows a smaller player (the container wins), but
 * that is the chat's size, not the user's choice, and must not be what the
 * player comes back at when there is room again.
 */
function chosenWidth(width: number): number {
  return Math.max(width, FLOAT_MIN_SIZE.width);
}

/** Invisible grab zones straddling each edge; the cursor is the only affordance. */
const RESIZE_ZONES: readonly FloatResizeDirection[] = [
  'north',
  'south',
  'west',
  'east',
  'northwest',
  'northeast',
  'southwest',
  'southeast',
];

interface Gesture {
  pointerId: number;
  pointerX: number;
  pointerY: number;
  frame: FloatFrame;
  direction: FloatResizeDirection | null;
  fromDetails?: boolean;
}

/** What "Open in right panel" returns: the region model's own outcome. */
type OpenPanelOutcome =
  | OpenInRegionOutcome
  | { ok: false; reason: OpenPaneRefusal | OpenInRegionRefusal };

/**
 * The shell every source floats in (source-generic): the overlay over the
 * chat body, the narrow-chat notice, the player, Close and "Open in right
 * panel". A source supplies what it is (noun, title, size), how to open it
 * in a panel, and its live view.
 */
function SourceFloat({
  endSession,
  anchor,
  conversationKey,
  sourceKey,
  noun,
  title,
  narrowText,
  sourceSize,
  agentInput,
  openInPanel: open,
  renderSurface,
  fitViewport,
  viewportNotice,
}: {
  anchor: HTMLElement;
  conversationKey: string;
  sourceKey: string;
  endSession?: (() => Promise<unknown>) | undefined;
  noun: 'browser' | 'device';
  /** The page's host, or the device's name. */
  title: string;
  /** The narrow notice's sentence, given whether an agent is driving. */
  narrowText: (agentDriving: boolean) => string;
  sourceSize: FloatSize;
  agentInput: RecentAgentInput;
  /** Opens the source in a panel; null where no panel can open here. */
  openInPanel: (() => OpenPanelOutcome) | null;
  fitViewport?: (() => void) | null;
  viewportNotice?: string | null;
  renderSurface: (
    onControlState: (state: LiveSurfaceControlState) => void,
  ) => ReactNode;
}) {
  const layout = useFloatLayout(anchor);
  const [notice, setNotice] = useState<string | null>(null);
  const [control, setControl] = useState<LiveSurfaceControlState | null>(null);

  const close = useCallback(
    () => dismissFloat(conversationKey, sourceKey),
    [conversationKey, sourceKey],
  );
  const openInPanel = useCallback(() => {
    if (!open) return;
    const outcome = open();
    // Not a dismissal: the pane is about to show it (and `shownSources`
    // keeps the floater away while it does); closing that pane later is not
    // the user saying "never float this here again". The hand-off only keeps
    // it from re-floating in the moment before the pane has mounted.
    if (outcome.ok)
      handOffFloat(conversationKey, sourceKey, Date.now(), noun === 'device');
    else setNotice(describeOpenInRegionRefusal(outcome.reason));
  }, [open, conversationKey, sourceKey, noun]);

  const end = useSessionEnd();
  const stop = useMutation({
    mutationFn: async (terminate: () => Promise<unknown>) => {
      const source = getFloatingSource(conversationKey);
      if (!source || floatSourceKey(source) !== sourceKey) return;
      await terminate();
      if (getFloatingSource(conversationKey) === source)
        dismissFloat(conversationKey, sourceKey);
    },
    onError: () =>
      setNotice('Could not end the session. Check access and try again.'),
  });

  const endAction = endSession ? (
    <Button
      size="sm"
      variant="ghost"
      className="float-over-chat__action"
      aria-label={`End ${noun} session for everyone`}
      disabled={stop.isPending}
      onClick={() => end.ask(noun, () => stop.mutate(endSession))}
    >
      End
    </Button>
  ) : null;
  if (!layout) return null;
  // The overlay covers exactly the chat body, from whatever ancestor
  // positions it; it passes every pointer through except to its children.
  const overlay = {
    left: layout.offset.left,
    top: layout.offset.top,
    width: layout.container.width,
    height: layout.container.height,
  };
  if (layout.container.width < FLOAT_NARROW_WIDTH)
    return (
      <div className="float-over-chat" style={overlay}>
        {end.dialog}
        <NarrowFloatNotice
          endAction={endAction}
          maxHeight={Math.max(
            0,
            layout.container.height -
              (layout.obstacles.composer?.height ?? 0) -
              FLOAT_EDGE_GAP * 2,
          )}
          label={`Floating ${noun}: ${title}`}
          openLabel={
            noun === 'browser' ? 'Open in Browser pane' : 'Open in right panel'
          }
          text={narrowText}
          agentInput={agentInput}
          notice={notice}
          canOpen={open !== null}
          onOpen={openInPanel}
          onClose={close}
        />
      </div>
    );
  return (
    <div
      className="float-over-chat"
      style={overlay}
      // Full screen from the float: the overlay rises with it, so a
      // platform without the Fullscreen API still shows it over the shell.
      data-immersive={control?.immersive ? '' : undefined}
    >
      {end.dialog}
      <FloatPlayer
        endAction={endAction}
        layout={layout}
        sourceKey={sourceKey}
        sourceSize={sourceSize}
        noun={noun}
        label={`Floating ${noun}: ${title}`}
        control={control}
        agentInput={agentInput}
        notice={notice ?? viewportNotice ?? null}
        fitViewport={fitViewport}
        canOpen={open !== null}
        onOpen={openInPanel}
        onClose={close}
      >
        {renderSurface(setControl)}
      </FloatPlayer>
    </div>
  );
}

function BrowserFloat({
  anchor,
  conversationKey,
  source,
  session,
  receivedAt,
  apiBase,
  authorityKey,
  transport,
  agentActionsEnabled,
  canDrive,
}: {
  anchor: HTMLElement;
  conversationKey: string;
  source: Extract<FloatSource, { kind: 'browser' }>;
  session: BrowserSessionView;
  /** When the list carrying `session` arrived (`performance.now()`). */
  receivedAt: number | undefined;
  apiBase: string;
  authorityKey: string;
  transport: FloatFetch;
  agentActionsEnabled: boolean;
  canDrive: boolean;
}) {
  const host = hostOf(session.url);
  const openBrowser = useOpenBrowserSessionInRegion();
  const { projectId, browserSessionId } = session;
  const queryClient = useQueryClient();
  const viewport = useMutation({
    mutationFn: () => {
      const next = viewportToFill(window.innerWidth, window.innerHeight);
      if (!next)
        throw new Error('The client window size could not be measured.');
      return browserPaneApi(apiBase, transport).viewport(
        browserSessionId,
        next,
        session.generation,
      );
    },
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: [
          'float-over-chat',
          apiBase,
          'sessions',
          session.projectSlug,
          authorityKey,
        ],
      }),
  });

  const openInPanel = useMemo(() => {
    if (!openBrowser) return null;
    return () => {
      const request = { projectId, browserSessionId };
      const outcome = openBrowser(request, { region: 'right' });
      // A device whose fold offers no right region still has a dock: the
      // Browser pane's own default placement is the next best panel.
      return !outcome.ok && outcome.reason === 'region-unavailable'
        ? openBrowser(request)
        : outcome;
    };
  }, [openBrowser, projectId, browserSessionId]);
  return (
    <SourceFloat
      anchor={anchor}
      conversationKey={conversationKey}
      sourceKey={floatSourceKey(source)}
      noun="browser"
      endSession={
        canDrive
          ? () => browserPaneApi(apiBase, transport).close(browserSessionId)
          : undefined
      }
      title={host}
      narrowText={(agentDriving) =>
        `${agentDriving ? 'An agent is driving a browser' : 'A browser is open'} at ${host}. The chat is too narrow to float it here.`
      }
      sourceSize={{
        width: session.viewport.width,
        height: session.viewport.height,
      }}
      agentInput={agentInputOf(session, receivedAt)}
      openInPanel={openInPanel}
      fitViewport={
        canDrive && !viewport.isPending ? () => viewport.mutate() : null
      }
      viewportNotice={
        viewport.isError ? describeBrowserFailure(viewport.error) : null
      }
      renderSurface={(onControlState) => (
        <BrowserSessionSurface
          session={session}
          apiBase={apiBase}
          authorityKey={authorityKey}
          transport={transport}
          agentActionsEnabled={agentActionsEnabled}
          onControlState={onControlState}
          openInPanel={openInPanel}
        />
      )}
    />
  );
}

/**
 * The size a device's player is laid out at before its frames say
 * otherwise: the Device pane's placeholder phone shape, at a width the
 * player never needs to exceed. The live view draws the real frame at its
 * own aspect inside it (`fit`), so a frame that differs is letterboxed by a
 * few pixels rather than stretched.
 */
function devicePlayerSize(platform: 'ios' | 'android'): FloatSize {
  const width = 1080;
  return {
    width,
    height: Math.round(width / DEVICE_PLACEHOLDER_ASPECT[platform]),
  };
}

function DeviceFloat({
  canEnd,
  anchor,
  conversationKey,
  source,
  session,
  receivedAt,
  apiBase,
  transport,
}: {
  anchor: HTMLElement;
  conversationKey: string;
  source: DeviceFloatSource;
  canEnd: boolean;
  /** The listed session; null while its host is being asked again. */
  session: MobileDeviceSession | null;
  receivedAt: number | undefined;
  apiBase: string;
  transport: FloatFetch;
}) {
  const [frameSize, setFrameSize] = useState<FloatSize | null>(null);
  const scope = useHostRequestAuthorityScope();
  const openDevice = useOpenDeviceInRegion();
  const { hostId, platform, deviceId } = source;
  const openInPanel = useMemo(() => {
    if (!openDevice || !scope) return null;
    return () => {
      const device = { hostId, platform, deviceId };
      const outcome = openDevice(scope, device, { region: 'right' });
      return !outcome.ok && outcome.reason === 'region-unavailable'
        ? openDevice(scope, device)
        : outcome;
    };
  }, [openDevice, scope, hostId, platform, deviceId]);
  // Who is driving is derived by the Browser's own rule (`recentDriver`):
  // the live lease, or an agent's recent input. No agent path reaches a
  // device surface today, so a device session carries no driver history and
  // the rule falls to the lease alone — the indicator is never asserted.
  const agentInput: RecentAgentInput = {
    lastAgentInputAt: undefined,
    serverNow: undefined,
    receivedAt,
    lastDriverIsAgent: false,
  };
  const name = session?.name ?? source.name;
  const { projectSlug } = source;
  const fold = useDeviceFold();
  const narrow = useNarrowViewport();
  return (
    <SourceFloat
      anchor={anchor}
      conversationKey={conversationKey}
      sourceKey={floatSourceKey(source)}
      noun="device"
      endSession={
        canEnd && session && scope
          ? () =>
              closeMobileDeviceSession(
                apiBase,
                session.sessionId,
                { requestScope: scope },
                projectSlug,
                hostId,
              )
          : undefined
      }
      title={name}
      narrowText={(agentDriving) =>
        `${agentDriving ? `An agent is driving ${name}` : `${name} is open`}. The chat is too narrow to float it here.`
      }
      sourceSize={frameSize ?? devicePlayerSize(platform)}
      agentInput={agentInput}
      openInPanel={openInPanel}
      renderSurface={(onControlState) =>
        session === null ? (
          <p className="float-over-chat__waiting" role="status">
            Waiting for the device host to answer…
          </p>
        ) : (
          <LiveSurfaceCanvas
            apiBase={apiBase}
            surfaceId={source.surfaceId}
            label={`${session.name} (${deviceOsLabel(session)})`}
            transport={transport}
            {...(projectSlug ? { projectSlug } : {})}
            fit={{
              aspect: DEVICE_PLACEHOLDER_ASPECT[platform],
              cornerRadius: (box) => deviceCornerRadius(platform, box),
            }}
            hostControls
            inputRequiresLease
            onControlState={onControlState}
            onFrameSize={setFrameSize}
            {...(fold.projection ? { projection: fold.projection } : {})}
            acceptFold
            onProducerStatus={fold.reportStatus}
            renderImmersiveActions={(api) => (
              <DevicePostureControl
                {...fold.controls}
                compact={narrow}
                inputReady={api.inputReady}
                sendInput={api.sendInput}
              />
            )}
            renderImmersiveMenu={(api) => (
              <>
                <DeviceImmersiveActions api={api} platform={platform} />
                <DeviceFoldSettings
                  {...fold.controls}
                  inputReady={api.inputReady}
                  sendInput={api.sendInput}
                />
              </>
            )}
          />
        )
      }
    />
  );
}

/**
 * Why the floater went away on its own (a device this viewer cannot view
 * here, a host that is gone, a session that ended), until the person
 * dismisses it or asks for something else to float.
 *
 * In the chat's FLOW, not the overlay (review D): it renders right after
 * the float's marker, so it is part of what the float measures as docked
 * below the marker — the player keeps clear of it exactly as it keeps
 * clear of the composer, and the two can never overlap.
 */
function FloatNotice({
  notice,
  onDismiss,
}: {
  notice: FloatNoticeState;
  onDismiss: () => void;
}) {
  const scope = useHostRequestAuthorityScope();
  const openDevice = useOpenDeviceInRegion();
  const [refusal, setRefusal] = useState<string | null>(null);
  const { device } = notice;
  const canOpen = device !== undefined && openDevice !== null && !!scope;
  const open = () => {
    if (!device || !openDevice || !scope) return;
    let outcome = openDevice(scope, device, { region: 'right' });
    if (!outcome.ok && outcome.reason === 'region-unavailable')
      outcome = openDevice(scope, device);
    if (outcome.ok) onDismiss();
    else setRefusal(describeOpenInRegionRefusal(outcome.reason));
  };
  return (
    <section
      className="float-over-chat__notice-bar"
      aria-label={`Floating ${notice.subject} notice`}
    >
      <p className="float-over-chat__notice-text" role="status">
        {refusal ?? notice.text}
      </p>
      <div className="float-over-chat__narrow-actions">
        {canOpen ? (
          <Button size="sm" className="float-over-chat__action" onClick={open}>
            Open in right panel
          </Button>
        ) : null}
        <Button
          size="sm"
          className="float-over-chat__action"
          onClick={onDismiss}
        >
          Dismiss
        </Button>
      </div>
    </section>
  );
}

/**
 * The narrow-width fallback: no player (it would cover the conversation, and
 * a live view nobody can use is a stream for nothing), but the source is
 * still discoverable here with the same two actions.
 */
function NarrowFloatNotice({
  maxHeight,
  label,
  openLabel,
  text,
  agentInput,
  notice,
  canOpen,
  onOpen,
  endAction,
  onClose,
}: {
  /** The rows above the composer stack: the notice stays off it too. */
  maxHeight: number;
  label: string;
  openLabel: string;
  text: (agentDriving: boolean) => string;
  /** No live view here, so no lease reading: the same derivation, holder unknown. */
  agentInput: RecentAgentInput;
  notice: string | null;
  canOpen: boolean;
  onOpen: () => void;
  endAction: ReactNode;
  onClose: () => void;
}) {
  const agentDriving = useRecentDriver(null, agentInput) === 'agent';
  return (
    <section
      className="float-over-chat__narrow"
      aria-label={label}
      style={{ maxHeight }}
    >
      <p className="float-over-chat__narrow-text">{text(agentDriving)}</p>
      {notice ? (
        <p className="float-over-chat__notice" role="status">
          {notice}
        </p>
      ) : null}
      <div className="float-over-chat__narrow-actions">
        <Button
          size="sm"
          className="float-over-chat__action"
          disabled={!canOpen}
          title={canOpen ? undefined : 'No panel can open here'}
          onClick={onOpen}
        >
          {openLabel}
        </Button>
        {endAction}
        <Button size="sm" className="float-over-chat__action" onClick={onClose}>
          Close
        </Button>
      </div>
    </section>
  );
}

/** A press on the player's picture moves it once it travels this far (CSS px). */
const FLOAT_DRAG_SLOP_PX = 8;

const MoveGlyph = /* @__PURE__ */ glyph(
  'M8 1.5v13M1.5 8h13M6 3.5l2-2 2 2M6 12.5l2 2 2-2M3.5 6l-2 2 2 2M12.5 6l2 2-2 2',
);
const MinimizeGlyph = /* @__PURE__ */ glyph('M3.5 12.5h9');

/** What a press on the picture is, until it moves (a drag) or lifts (a tap). */
interface BodyPress {
  pointerId: number;
  x: number;
  y: number;
  moving: boolean;
}

function FloatPlayer({
  layout,
  sourceKey,
  sourceSize,
  noun,
  label,
  control,
  agentInput,
  notice,
  canOpen,
  onOpen,
  endAction,
  onClose,
  fitViewport,
  children,
}: {
  layout: FloatLayoutMeasure;
  sourceKey: string;
  sourceSize: FloatSize;
  noun: string;
  label: string;
  control: LiveSurfaceControlState | null;
  /** What the agent-driving window is derived from (`agentInputOf`). */
  agentInput: RecentAgentInput;
  notice: string | null;
  canOpen: boolean;
  onOpen: () => void;
  endAction: ReactNode;
  onClose: () => void;
  fitViewport?: (() => void) | null;
  children: ReactNode;
}) {
  useFloatStoreVersion();
  const coarsePointer = useCoarsePointer();
  const browser = noun === 'browser';
  const openLabel = browser ? 'Open in Browser pane' : 'Open in right panel';
  const placement = getFloatPlacement();
  const { container, obstacles } = layout;
  const frame = resolveFloatFrame({
    width: placement.width,
    position: placement.position,
    source: sourceSize,
    container,
    obstacles,
  });
  // A placed player always belongs to the transcript coordinate system.
  const besideDetails =
    !browser &&
    sourceSize.height > sourceSize.width &&
    !placement.position &&
    !placement.width &&
    !control?.immersive &&
    container.height >= 540;
  const gestureRef = useRef<Gesture | null>(null);
  const bodyRef = useRef<BodyPress | null>(null);
  const pillId = useId();
  const dotRef = useRef<HTMLButtonElement>(null);
  const [pillOpen, setPillOpen] = useState(false);
  /** Escape closed the pill: focus returning to the dot must not reopen it. */
  const suppressRef = useRef(false);
  /** What keeps the pill up past its auto-hide: a mouse over it, keyboard focus in it. */
  const [hovered, setHovered] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [pillTouched, touchPill] = useReducer((n: number) => n + 1, 0);
  /** A move that would tuck the player if released here. */
  const [tuckHint, setTuckHint] = useState<FloatTuckSide | null>(null);
  // Who is driving, derived with the narrow notice's own rule: the live
  // lease, or an agent that drove within the recent window.
  const tone = useRecentDriver(control?.tone ?? null, agentInput);
  const canClaim =
    control !== null && control.status === 'live' && tone !== 'you';
  const immersive = control?.immersive === true;

  const openPill = () => {
    setPillOpen(true);
    touchPill();
  };
  useAutoHide(
    pillOpen && !hovered && !keyboardFocus,
    () => setPillOpen(false),
    CONTROLS_AUTO_HIDE_MS,
    pillTouched,
  );
  // Full screen takes over: the pill has nothing to do until it ends.
  useEffect(() => {
    if (immersive) setPillOpen(false);
  }, [immersive]);

  // The automatic preview occupies the column outside the transcript.
  // Keep it there until the pointer enters the transcript. Translate the
  // grab point to the normal player size before persisting a placement.
  function grab(target: HTMLElement, x: number, y: number) {
    const player = besideDetails
      ? target.closest('.float-over-chat__player')
      : null;
    if (!player?.parentElement || getComputedStyle(player).position !== 'fixed')
      return { frame };
    const bounds = player.getBoundingClientRect();
    const area = player.parentElement.getBoundingClientRect();
    return {
      fromDetails: true,
      frame: {
        ...frame,
        x: x - area.left - ((x - bounds.left) * frame.width) / bounds.width,
        y: y - area.top - ((y - bounds.top) * frame.height) / bounds.height,
      },
    };
  }

  const beginGesture = (
    event: ReactPointerEvent<HTMLElement>,
    direction: FloatResizeDirection | null,
  ) => {
    if (event.button !== 0) return;
    gestureRef.current = {
      pointerId: event.pointerId,
      pointerX: event.clientX,
      pointerY: event.clientY,
      ...grab(event.currentTarget, event.clientX, event.clientY),
      direction,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  };

  const moveGesture = (event: ReactPointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const delta = {
      x: event.clientX - gesture.pointerX,
      y: event.clientY - gesture.pointerY,
    };
    if (gesture.direction === null) {
      if (gesture.fromDetails) {
        const center = gesture.frame.x + delta.x + gesture.frame.width / 2;
        if (center > container.width || center < 0) return;
        gesture.fromDetails = false;
      }
      setTuckHint(floatTuckSide(gesture.frame, delta.x, container));
      setFloatPlacement(
        {
          width: placement.width, // a move keeps the width the user CHOSE, not a tight chat's
          position: clampFloatPosition(
            { x: gesture.frame.x + delta.x, y: gesture.frame.y + delta.y },
            container,
            gesture.frame,
            obstacles,
          ),
        },
        { persist: false },
      );
      return;
    }
    const next = resizeFloatFrame({
      start: gesture.frame,
      direction: gesture.direction,
      delta,
      source: sourceSize,
      container,
      obstacles,
    });
    setFloatPlacement(
      { width: chosenWidth(next.width), position: { x: next.x, y: next.y } },
      { persist: false },
    );
  };

  const endGesture = (event: ReactPointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    if (gesture?.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    setTuckHint(null);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (gesture.fromDetails && gesture.direction === null) return;
    // Carried past a side: put away into a tab there.
    const side =
      gesture.direction === null
        ? floatTuckSide(
            gesture.frame,
            event.clientX - gesture.pointerX,
            container,
          )
        : null;
    const settled = getFloatPlacement();
    // Written for this device once the gesture settles, not per move.
    setFloatPlacement(side ? { ...settled, tucked: side } : settled, {
      persist: true,
    });
  };

  /**
   * A press anywhere on the picture that the live view did not take (it
   * takes presses only while this person drives it, and every pinch): a
   * drag once it moves, a tap that shows the controls if it lifts first.
   */
  const onBodyPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (immersive) return;
    if (bodyRef.current) {
      // A second finger: a pinch on the picture, never a move.
      abandonBodyPress(event);
      return;
    }
    if (event.defaultPrevented || event.button !== 0) return;
    const target = event.target as Element | null;
    if (
      target?.closest(
        '.float-over-chat__chrome, .float-over-chat__resize, .float-over-chat__dialog-layer, button, a, input, select, textarea',
      )
    )
      return;
    bodyRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moving: false,
    };
  };

  const onBodyPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const body = bodyRef.current;
    if (!body || body.pointerId !== event.pointerId) return;
    if (!body.moving) {
      const travel = Math.hypot(event.clientX - body.x, event.clientY - body.y);
      if (travel < FLOAT_DRAG_SLOP_PX) return;
      body.moving = true;
      gestureRef.current = {
        pointerId: event.pointerId,
        pointerX: body.x,
        pointerY: body.y,
        ...grab(event.currentTarget, body.x, body.y),
        direction: null,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    moveGesture(event);
  };

  const onBodyPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const body = bodyRef.current;
    if (!body || body.pointerId !== event.pointerId) return;
    bodyRef.current = null;
    if (body.moving) {
      endGesture(event);
      return;
    }
    // A tap: show the controls (or put them away again).
    if (pillOpen) setPillOpen(false);
    else openPill();
  };

  const abandonBodyPress = (event: ReactPointerEvent<HTMLElement>) => {
    const body = bodyRef.current;
    bodyRef.current = null;
    if (!body?.moving) return;
    const gesture = gestureRef.current;
    gestureRef.current = null;
    setTuckHint(null);
    if (gesture && event.currentTarget.hasPointerCapture?.(gesture.pointerId))
      event.currentTarget.releasePointerCapture(gesture.pointerId);
    setFloatPlacement(getFloatPlacement(), { persist: true });
  };

  const resizeOrMove = (
    key: Parameters<typeof nudgeFloatFrame>[0]['key'],
    resize: boolean,
  ) => {
    const next = nudgeFloatFrame({
      frame,
      key,
      resize,
      source: sourceSize,
      container,
      obstacles,
    });
    setFloatPlacement(
      {
        width: resize ? chosenWidth(next.width) : placement.width,
        position: { x: next.x, y: next.y },
      },
      { persist: true },
    );
  };

  const resizeWindow = (direction: -1 | 1) => {
    const next = resolveFloatFrame({
      width: frame.width + direction * FLOAT_KEYBOARD_STEP,
      position: { x: frame.x, y: frame.y },
      source: sourceSize,
      container,
      obstacles,
    });
    setFloatPlacement(
      { width: chosenWidth(next.width), position: { x: next.x, y: next.y } },
      { persist: true },
    );
  };

  const onHandleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!isFloatArrowKey(event.key)) return;
    event.preventDefault();
    resizeOrMove(event.key, event.shiftKey);
  };

  const onChromeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !pillOpen) return;
    event.stopPropagation();
    suppressRef.current = true;
    setPillOpen(false);
    dotRef.current?.focus();
  };

  /** Minimize: into a tab on the nearer side, live view closed. */
  const tuck = () => {
    const side: FloatTuckSide =
      frame.x + frame.width / 2 < container.width / 2 ? 'left' : 'right';
    setPillOpen(false);
    setFloatPlacement(
      { ...getFloatPlacement(), tucked: side },
      { persist: true },
    );
  };
  const untuck = () => {
    const { tucked: _shown, ...rest } = getFloatPlacement();
    setFloatPlacement(rest, { persist: true });
  };

  const status = control ? DRIVER_TEXT[tone] : 'Connecting…';

  if (placement.tucked) {
    const side = placement.tucked;
    return (
      <section
        className="float-over-chat__player float-over-chat__player--tucked"
        aria-label={label}
        data-float-source={sourceKey}
        data-tucked={side}
        style={{ top: frame.y, [side]: 0 }}
      >
        <button
          type="button"
          className="float-over-chat__tab"
          aria-label={`Show floating ${noun}`}
          title={`Show floating ${noun}`}
          onClick={untuck}
        >
          {side === 'right' ? <ArrowLeftGlyph /> : <ArrowRightGlyph />}
        </button>
      </section>
    );
  }

  return (
    // The press-to-move is a pointer convenience; the Move button (arrow
    // keys) is its keyboard equivalent.
    <section
      className="float-over-chat__player"
      aria-label={label}
      data-float-source={sourceKey}
      data-tone={tone}
      data-auto-device={besideDetails ? '' : undefined}
      data-tuck-hint={tuckHint ?? undefined}
      style={{
        left: besideDetails ? `var(--device-left, ${frame.x}px)` : frame.x,
        top: besideDetails ? `var(--device-top, ${frame.y}px)` : frame.y,
        width: besideDetails
          ? `var(--device-width, ${frame.width}px)`
          : frame.width,
        height: besideDetails
          ? `var(--device-height, ${frame.height}px)`
          : frame.height,
        aspectRatio: besideDetails
          ? `${sourceSize.width} / ${sourceSize.height}`
          : undefined,
      }}
      onPointerDown={onBodyPointerDown}
      onPointerMove={onBodyPointerMove}
      onPointerUp={onBodyPointerUp}
      onPointerCancel={abandonBodyPress}
    >
      <div className="float-over-chat__surface">{children}</div>
      {immersive ? null : (
        // biome-ignore lint/a11y/noStaticElementInteractions: the chrome only routes hover and Escape to its own buttons, which carry the semantics.
        <div
          className="float-over-chat__chrome"
          onPointerEnter={(event) => {
            // A mouse hover opens the pill; a touch has no hover (its
            // enter/leave pair arrives around every tap).
            if (event.pointerType !== 'mouse') return;
            setHovered(true);
            openPill();
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== 'mouse') return;
            setHovered(false);
            if (!event.currentTarget.contains(document.activeElement))
              setPillOpen(false);
          }}
          onPointerDown={touchPill}
          onFocus={(event) => {
            if (isKeyboardFocus(event.target)) setKeyboardFocus(true);
            if (!suppressRef.current) openPill();
          }}
          onBlur={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node))
              return;
            suppressRef.current = false;
            setKeyboardFocus(false);
            setPillOpen(false);
          }}
          onKeyDown={onChromeKeyDown}
        >
          {/* Who is in control, announced whether or not the pill is open:
                the region is always mounted, so a change is never missed. */}
          <p className="sr-only" aria-live="polite">
            {status}
          </p>
          <button
            ref={dotRef}
            type="button"
            className="float-over-chat__dot"
            data-tone={tone}
            aria-label={`Floating ${noun} controls. ${status}.`}
            aria-expanded={pillOpen}
            aria-controls={pillOpen ? pillId : undefined}
            title="Controls"
            onClick={() => {
              suppressRef.current = false;
              // Idempotent: focus already opened the pill, so the Enter or Space
              // that follows (a click) must not close it. Escape and leaving do.
              openPill();
            }}
          >
            <span className="float-over-chat__dot-mark" aria-hidden="true" />
          </button>
          {pillOpen ? (
            <LiveSurfaceViewerControls
              id={pillId}
              className="float-over-chat__pill"
              // One row where it can: it may reach left past the player
              // over the chat (it is brief, and hides itself) rather than
              // wrap onto the picture.
              style={{
                maxWidth: Math.max(0, frame.x + frame.width - FLOAT_EDGE_GAP),
              }}
              actionClassName="float-over-chat__action"
              label={`Floating ${noun}`}
              // One row over the picture, not a caption row above it: who
              // is in control is the dot's colour, carried into the pill.
              status={null}
              tone={tone}
              onClaim={canClaim ? () => void control?.claimControl() : null}
              onToggleImmersive={control ? control.enterImmersive : null}
              leading={
                <>
                  <span
                    className="float-over-chat__pill-status"
                    data-tone={tone}
                    role="img"
                    aria-label={status}
                    title={status}
                  />
                  <button
                    type="button"
                    className="float-over-chat__handle"
                    aria-label={`Move floating ${noun}. Arrow keys move it; Shift and an arrow key resize it.`}
                    title="Drag to move (or drag the picture)"
                    onPointerDown={(event) => beginGesture(event, null)}
                    onPointerMove={moveGesture}
                    onPointerUp={endGesture}
                    onPointerCancel={endGesture}
                    onKeyDown={onHandleKeyDown}
                  >
                    <MoveGlyph />
                  </button>
                </>
              }
              trailing={
                <>
                  {!browser && coarsePointer ? null : (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="float-over-chat__action float-over-chat__icon"
                      aria-label={openLabel}
                      title={canOpen ? openLabel : 'No panel can open here'}
                      disabled={!canOpen}
                      onClick={onOpen}
                    >
                      <SidebarGlyph />
                    </Button>
                  )}
                  {browser && (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="float-over-chat__action float-over-chat__icon"
                        aria-label="Match my viewport"
                        title="Match my viewport for everyone watching"
                        disabled={!fitViewport}
                        onClick={fitViewport ?? undefined}
                      >
                        <PhoneGlyph />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="float-over-chat__action float-over-chat__icon"
                        aria-label="Make floating window smaller"
                        title="Make floating window smaller"
                        onClick={() => resizeWindow(-1)}
                      >
                        <MinimizeGlyph />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="float-over-chat__action float-over-chat__icon"
                        aria-label="Make floating window larger"
                        title="Make floating window larger"
                        onClick={() => resizeWindow(1)}
                      >
                        <PlusGlyph />
                      </Button>
                    </>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="float-over-chat__action float-over-chat__icon"
                    aria-label={`Minimize floating ${noun}`}
                    title="Minimize to the edge"
                    onClick={tuck}
                  >
                    <MinimizeGlyph />
                  </Button>
                  {endAction}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="float-over-chat__action float-over-chat__icon"
                    aria-label={`Close floating ${noun}`}
                    title="Close"
                    onClick={onClose}
                  >
                    <CloseGlyph />
                  </Button>
                  {notice ? (
                    <p className="float-over-chat__notice" role="status">
                      {notice}
                    </p>
                  ) : null}
                </>
              }
            />
          ) : null}
        </div>
      )}
      {immersive
        ? null
        : RESIZE_ZONES.map((direction) => (
            <div
              key={direction}
              role="presentation"
              className={`float-over-chat__resize float-over-chat__resize--${direction}`}
              data-float-resize={direction}
              title={direction === 'southwest' ? 'Drag to resize' : undefined}
              onPointerDown={(event) => beginGesture(event, direction)}
              onPointerMove={moveGesture}
              onPointerUp={endGesture}
              onPointerCancel={endGesture}
            />
          ))}
    </section>
  );
}
