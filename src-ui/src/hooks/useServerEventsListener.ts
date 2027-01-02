/**
 * useServerEvents — single SSE connection to /events.
 * Dispatches server-pushed events to React Query invalidations and callbacks.
 */

import {
  type NotificationEnvelopeV1,
  TURN_COMPLETION_NOTIFICATION_SOURCE,
} from '@kontourai/station-contracts/notification';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import {
  applyACPStatusEvent,
  applyServerUpdateStateEvent,
  serverUpdateStateQueryKey,
} from '@kontourai/station-sdk';
import { classifyNotificationCategory } from '@kontourai/station-shared/notification-priority';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import {
  useAuthorityPersistence,
  useClientBootstrapReadiness,
} from '../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { navigationStore } from '../contexts/NavigationContext';
import { toastStore } from '../contexts/ToastContext';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { reloadStation } from '../lib/reload-station';
import { isChatSnoozed } from '../utils/snoozed-chats';
import { GENERAL_EVENTS_RESUMED_EVENT } from './orchestration/resumeCursor';
import { subscribeSharedOrchestrationStream } from './orchestration/sharedStreamListeners';

type EventHandler = (data: Record<string, unknown>) => void;

/**
 * Rebuilds the plugin registry. `onlyIfAdmissionChanged` (after a reconnect, authority
 * model E-7) rebuilds it only if a plugin changed while the stream was down,
 * so a turn-off missed then still unloads the plugin. A window that never
 * listed a plugin has nothing to unload, and looks for a first one.
 */
function refreshPluginRegistry(
  onlyIfAdmissionChanged?: boolean,
  changed: readonly string[] | null = null,
  switched = false,
): void {
  void import('../core/PluginRegistry')
    .then(async ({ pluginRegistry }) => {
      if (!onlyIfAdmissionChanged)
        await pluginRegistry.reload(changed, switched);
      else if (pluginRegistry.turnOff) await pluginRegistry.turnOff.reconcile();
      else pluginRegistry.readAgainQuietly();
    })
    .catch(() => {});
}

/**
 * Fixed toast display duration for a NOTIFICATION_DELIVERED event
 * (archive#1100 fix). Deliberately decoupled from
 * `Notification.ttl`: that field now has two live meanings —
 * the Web Push protocol TTL header (`push-payload-composer.ts`) and the
 * stored-record/inbox expiry (`NOTIFICATION_TTL_MS`,
 * `@kontourai/station-shared/notification-priority`), both sized in
 * minutes-to-hours (up to 24h for needs-input/failed). Reading `data.ttl`
 * here for toast duration — as this code used to — meant a job-failure
 * toast (job-failure now triggers a web push too, archive#1100) would
 * persist in the on-screen toast stack for up to 24 HOURS instead of a few
 * seconds. A fixed duration is simplest and matches how every other
 * `toastStore.show` call in this file already works (e.g.
 * `PLUGINS_UPDATES_AVAILABLE` hardcodes 10000ms, `BUILD_UPDATED` hardcodes
 * 0/sticky) — a clamp was considered and rejected: nothing in this codebase
 * intentionally sets `ttl` to signal a desired toast duration, so a clamp
 * would just let record-expiry values leak into toast display (capped, but
 * still coupled) for no benefit.
 */
export const NOTIFICATION_TOAST_DISPLAY_MS = 8000;

/**
 * The server's turn-completion listener (`turn-completion-notifications.ts`)
 * writes its records under this source. A connected client already toasts a
 * turn ending itself (`turnAttentionNotifications.ts`: a toast for a
 * background chat, none for the chat in front of the user), so toasting the
 * record as well would show the same news twice.
 */
const TURN_COMPLETION_SOURCE = TURN_COMPLETION_NOTIFICATION_SOURCE;

/**
 * Silent envelopes remain in History without an interrupt. Other delivered
 * turn ends still chime, including in the foreground chat. Their visual
 * notification and the approval UI have separate owners.
 */
export function handleNotificationDeliveredToast(
  data: Record<string, unknown>,
  isCurrent: () => boolean = () => true,
): void {
  if (!isCurrent()) return;
  const metadata = data.metadata as Record<string, unknown> | undefined;
  if (!metadata?.envelope) {
    if (!isSnoozedNews(data)) presentDelivery(data, metadata, isCurrent);
    return;
  }
  // Load the envelope reader only on delivery. Never interrupt when we
  // cannot verify the envelope's silence policy.
  void import('@kontourai/station-shared/notification-envelope').then(
    ({ readNotificationEnvelope }) => {
      if (!isCurrent()) return;
      const envelope = readNotificationEnvelope({ metadata });
      if (envelope?.interrupt === 'silent' || isSnoozedNews(data, envelope))
        return;
      presentDelivery(data, metadata, isCurrent);
    },
    () => {},
  );
}

/** An answer or a notice from a chat the person has snoozed. */
function isSnoozedNews(
  data: Record<string, unknown>,
  envelope?: NotificationEnvelopeV1,
): boolean {
  const asks = envelope
    ? envelope.urgency === 'attention' || envelope.urgency === 'failed'
    : data.category !== 'turn-completed';
  if (asks) return false;
  const agent = envelope?.source.kind === 'agent' ? envelope.source : undefined;
  const named = (data.metadata as Record<string, unknown> | undefined)
    ?.sessionId;
  const sessionId = typeof named === 'string' ? named : agent?.sessionId;
  if (!sessionId) return false;
  return isChatSnoozed([
    agent?.conversationId,
    activeChatsStore.getChatForExecutionSession(sessionId)?.conversationId,
    sessionId,
  ]);
}

function presentDelivery(
  data: Record<string, unknown>,
  metadata: Record<string, unknown> | undefined,
  isCurrent: () => boolean,
) {
  const category = data.category;
  if (typeof category === 'string') {
    void import('../lib/notification-sounds')
      .then(({ playDeliveredNotificationSound }) => {
        if (isCurrent())
          playDeliveredNotificationSound(
            category,
            deviceSettingsStore.get('featureSettings').notificationSounds,
            typeof data.id === 'string' ? data.id : undefined,
          );
      })
      .catch(() => {
        /* Sound is optional. A dropped chunk must not block delivery. */
      });
  }
  if (
    category === 'approval-request' ||
    data.source === TURN_COMPLETION_SOURCE
  ) {
    return;
  }
  const title = data.title as string | undefined;
  if (!title) return;
  const body = data.body as string | undefined;
  const outcome =
    typeof category === 'string'
      ? classifyNotificationCategory(category)
      : undefined;
  const showPlainToast = () => {
    if (!isCurrent()) return;
    toastStore.show(
      title + (body ? ` — ${body}` : ''),
      undefined,
      NOTIFICATION_TOAST_DISPLAY_MS,
      undefined,
      // Tells it from an answer to the person's own action (`planToasts`).
      metadata ?? {},
      outcome === 'failed'
        ? 'error'
        : outcome === 'needs-input' ||
            data.priority === 'high' ||
            data.priority === 'urgent'
          ? 'warning'
          : undefined,
    );
  };
  if (metadata?.envelope) {
    void import('../lib/notification-envelope-toast')
      .then((module) =>
        module.showEnvelopeNotificationToast(
          data,
          NOTIFICATION_TOAST_DISPLAY_MS,
          isCurrent,
        ),
      )
      .catch(showPlainToast);
    return;
  }
  showPlainToast();
}

/** Apply an authorized personal-mode ui:navigate event through the shared seam. */
export function handleUiNavigate(data: Record<string, unknown>): void {
  const path = data.path;
  if (typeof path === 'string' && path.startsWith('/')) {
    navigationStore.navigate(path);
  }
}

/** Handlers that receive event data (for side-effects beyond query invalidation) */
const DATA_HANDLERS: Record<
  string,
  (data: Record<string, unknown>, isCurrent?: () => boolean) => void
> = {
  [SERVER_EVENTS.NOTIFICATION_DELIVERED]: handleNotificationDeliveredToast,
  [SERVER_EVENTS.PLUGINS_UPDATES_AVAILABLE]: (data) => {
    const count = data.count as number | undefined;
    const updates = data.updates as
      | Array<{
          name: string;
          currentVersion: string;
          latestVersion: string;
          source: string;
        }>
      | undefined;
    if (count && count > 0) {
      const detail = updates
        ?.map(
          (u) =>
            `${u.name}: ${u.currentVersion} → ${u.latestVersion} (${u.source})`,
        )
        .join('\n');
      toastStore.show(
        `${count} plugin update${count > 1 ? 's' : ''} available`,
        undefined,
        10000,
        [
          {
            label: 'View Updates',
            opensDestination: true,
            variant: 'primary',
            onClick: () => navigationStore.navigate('/apps/library'),
          },
        ],
        { detail },
      );
    }
  },
  [SERVER_EVENTS.UI_NAVIGATE]: handleUiNavigate,
  [SERVER_EVENTS.BUILD_UPDATED]: () => {
    toastStore.show(
      'App updated — refresh to get the latest version',
      undefined,
      0,
      [
        {
          label: 'Refresh',
          variant: 'primary',
          onClick: reloadStation,
        },
      ],
    );
  },
};

function refreshEngineReadiness(queryClient: QueryClient): void {
  queryClient.invalidateQueries({ queryKey: ['agents'] });
  queryClient.invalidateQueries({ queryKey: ['model-picker-catalog'] });
  // Connection hooks do not refetch on mount, so refresh their inactive
  // caches too before a person returns to a picker or connection detail.
  queryClient.invalidateQueries({
    queryKey: ['connections'],
    refetchType: 'all',
    predicate: ({ queryKey }) =>
      queryKey.length <= 2 ||
      (queryKey.length === 3 &&
        queryKey[1] === 'engines' &&
        queryKey[2] === 'catalog'),
  });
  for (const key of [
    'acp-connections',
    'acp-unregistered-connections',
    'acp-connection-registry',
    'engine-setup',
  ]) {
    queryClient.invalidateQueries({ queryKey: [key], refetchType: 'all' });
  }
}

function invalidatePluginFrames(qc: any): void {
  qc.invalidateQueries({ queryKey: ['projects'] });
  qc.invalidateQueries({ queryKey: ['plugins'] });
}

const EVENT_HANDLERS: Record<string, (queryClient: any) => void> = {
  [SERVER_EVENTS.AGENTS_CHANGED]: refreshEngineReadiness,
  [SERVER_EVENTS.ACP_STATUS]: (qc) => {
    refreshEngineReadiness(qc);
    qc.invalidateQueries({ queryKey: ['system-status'] });
  },
  [SERVER_EVENTS.CONFIG_CHANGED]: (qc) => {
    qc.invalidateQueries({ queryKey: ['config'], refetchType: 'none' });
    qc.invalidateQueries({ queryKey: ['agents'], refetchType: 'none' });
    qc.invalidateQueries({ queryKey: ['trust-bundles'] });
    qc.invalidateQueries({ queryKey: ['trust-report'] });
    qc.invalidateQueries({ queryKey: ['task-turn-references'] });
    qc.invalidateQueries({ queryKey: ['answer-support'] });
  },
  [SERVER_EVENTS.RUNTIME_HEALTH_CHANGED]: (qc) => {
    qc.invalidateQueries({ queryKey: ['connections'] });
    // It says which engine waits for a sign-in, under the start boxes.
    qc.invalidateQueries({ queryKey: ['model-picker-catalog'] });
    qc.invalidateQueries({ queryKey: ['agents'] });
  },
  [SERVER_EVENTS.SYSTEM_STATUS_CHANGED]: (qc) =>
    qc.invalidateQueries({ queryKey: ['system-status'] }),
  // Epic #2323 S3: a Project's plugin draft built a new revision. Only the
  // status is refreshed; a Plugin preview pane shows "Revision N ready" and
  // never runs it without the viewer's click.
  [SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT]: (qc) =>
    qc.invalidateQueries({ queryKey: ['plugin-draft'] }),
  [SERVER_EVENTS.PLUGINS_INSTALLED]: (qc) => {
    qc.invalidateQueries({ queryKey: ['projects'] });
    qc.invalidateQueries({ queryKey: ['plugins'] });
    qc.invalidateQueries({ queryKey: ['layouts'] });
    qc.invalidateQueries({ queryKey: ['agents'] });
  },
  [SERVER_EVENTS.PLUGINS_REMOVED]: (qc) => {
    qc.invalidateQueries({ queryKey: ['plugins'] });
    qc.invalidateQueries({ queryKey: ['projects'] });
    qc.invalidateQueries({ queryKey: ['layouts'] });
    qc.invalidateQueries({ queryKey: ['agents'] });
  },
  [SERVER_EVENTS.PLUGINS_UPDATED]: (qc) => {
    qc.invalidateQueries({ queryKey: ['projects'] });
    qc.invalidateQueries({ queryKey: ['agents'] });
    qc.invalidateQueries({ queryKey: ['plugins'] });
    qc.invalidateQueries({ queryKey: ['layouts'] });
  },
  // archive#3815: a withdrawn permission must stop working in
  // ALREADY-LOADED frames. `PluginRegistry` copies `permissions.granted` into
  // each loaded layout record, and `PluginFrameHost` authorizes frame
  // navigation and its authenticated API bridge against that snapshot — so
  // invalidating the `plugins` query alone left an open frame bridging with
  // a permission the panel had just reported as removed, until some
  // unrelated reload happened to refresh the registry.
  [SERVER_EVENTS.PLUGINS_GRANTS_CHANGED]: invalidatePluginFrames,
  // E-7: Turn off must stop code that is already running, not only new
  // fetches. The registry rebuild (below) unloads it; the list query is
  // re-read so surfaces show it as off.
  [SERVER_EVENTS.PLUGINS_BROWSER_ADMISSION_CHANGED]: invalidatePluginFrames,
  [SERVER_EVENTS.PLUGINS_UPDATES_AVAILABLE]: (qc) => {
    qc.invalidateQueries({ queryKey: ['plugin-updates'] });
  },
  [SERVER_EVENTS.NOTIFICATION_DELIVERED]: invalidateInboxQueries,
  [SERVER_EVENTS.NOTIFICATION_DISMISSED]: invalidateInboxQueries,
  [SERVER_EVENTS.NOTIFICATION_UPDATED]: invalidateInboxQueries,
  [SERVER_EVENTS.NOTIFICATION_CLEARED]: invalidateInboxQueries,
  [SERVER_EVENTS.UI_NAVIGATE]: () => {},
};

function invalidateInboxQueries(queryClient: {
  invalidateQueries: (options: { queryKey: string[] }) => unknown;
}) {
  queryClient.invalidateQueries({ queryKey: ['notifications'] });
  queryClient.invalidateQueries({ queryKey: ['attention'] });
}

/**
 * Events whose handler also rebuilds the loaded plugin registry. Kept beside
 * `EVENT_HANDLERS` rather than inside it, so that table stays a list of query
 * invalidations a resumed stream can replay (see
 * `invalidateQueriesForMissedServerEvents`).
 */
const PLUGIN_REGISTRY_RELOAD_EVENTS: ReadonlySet<string> = new Set([
  SERVER_EVENTS.PLUGINS_INSTALLED,
  SERVER_EVENTS.PLUGINS_REMOVED,
  SERVER_EVENTS.PLUGINS_UPDATED,
  SERVER_EVENTS.PLUGINS_GRANTS_CHANGED,
  SERVER_EVENTS.PLUGINS_BROWSER_ADMISSION_CHANGED,
]);

export function invalidateQueriesForServerEvent(
  event: string,
  queryClient: { invalidateQueries: (options: any) => unknown },
  data?: string,
) {
  EVENT_HANDLERS[event]?.(queryClient);
  if (PLUGIN_REGISTRY_RELOAD_EVENTS.has(event))
    refreshPluginRegistry(
      false,
      changedPlugins(data),
      event === SERVER_EVENTS.PLUGINS_BROWSER_ADMISSION_CHANGED,
    );
}

/** The app a plugin event is about, or null when the event does not say. */
function changedPlugins(data?: string): readonly string[] | null {
  try {
    const name = data && JSON.parse(data)?.name;
    return typeof name === 'string' && name ? [name] : null;
  } catch {
    return null;
  }
}

/**
 * Every key a `DATA_CHANGED` event can name: the server's table is
 * `getInvalidationKeysForRequest` (`runtime-http.ts`), and a test fails when a
 * key of it is missing here.
 */
const DATA_CHANGED_KEYS = [
  'agents',
  'config',
  'feature-previews',
  'integrations',
  'knowledge',
  'projects',
  'providers',
  'registry',
  'scheduler-jobs',
  'skills',
  'tasks',
];

/**
 * General events are not replayed, so a stream that re-opens after a failure,
 * or in a tab that was hidden, may have missed any of them. This makes every
 * invalidation in `EVENT_HANDLERS` and `DATA_CHANGED_KEYS` once, plus the
 * server update state the stream otherwise writes directly: the queries those
 * events keep current, and no others. A
 * blanket `invalidateQueries()` here would refetch every mounted query on each
 * reconnect, which is what overloads a slow Station (see
 * `useInvalidateCachesOnConnectionSwitch.ts`).
 *
 * `cancelRefetch: false` keeps a read that is already in flight instead of
 * abandoning it for a second request: several handlers name the same key, and
 * a reconnect that follows an outage lands beside the health recovery's own
 * refetches (`useQueryCacheReconnectSync`).
 *
 * Not replayed: toasts, navigation and the unconditional plugin registry
 * reload. It starts every plugin again that the Station lists without a mark
 * of its files, which is too much to do on each reconnect without knowing a
 * plugin event was missed; instead the registry compares admission
 * (`PluginTurnOff.reconcile`) and reloads only when it changed, so a turn-off
 * missed while disconnected still unloads the plugin.
 */
export function invalidateQueriesForMissedServerEvents(
  queryClient: QueryClient,
  apiBase: string,
): void {
  const keepInFlight = {
    invalidateQueries: (
      filters: Parameters<QueryClient['invalidateQueries']>[0],
    ) => queryClient.invalidateQueries(filters, { cancelRefetch: false }),
  };
  for (const handler of Object.values(EVENT_HANDLERS)) handler(keepInFlight);
  for (const key of DATA_CHANGED_KEYS)
    keepInFlight.invalidateQueries({ queryKey: [key] });
  keepInFlight.invalidateQueries({
    queryKey: serverUpdateStateQueryKey(apiBase),
  });
  refreshPluginRegistry(true);
}

export function useServerEventsListener(
  handlers?: Record<string, EventHandler>,
) {
  const { apiBase } = useApiBase();
  const requestAuthority = useHostRequestAuthorityScope();
  const authorityApiBase = requestAuthority?.apiBase;
  const authorityKey = requestAuthority?.authorityKey;
  const authorityIsCurrent = requestAuthority?.isCurrent;
  const subscriptionAuthority = useMemo(
    () =>
      authorityApiBase && authorityKey && authorityIsCurrent
        ? {
            apiBase: authorityApiBase,
            authorityKey,
            isCurrent: authorityIsCurrent,
          }
        : undefined,
    [authorityApiBase, authorityIsCurrent, authorityKey],
  );
  const queryClient = useQueryClient();
  const bootstrap = useClientBootstrapReadiness();
  const { askAgain } = useAuthorityPersistence();
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  // Register before passive transport effects, including a chat pane that
  // starts the shared stream in the same bootstrap commit.
  useLayoutEffect(() => {
    if (bootstrap.status !== 'settled') return;
    const subscription = subscribeSharedOrchestrationStream(apiBase, {
      onMessage: (raw) => {
        if (raw.event !== 'station:general') return;
        let message: { event: string; data: string };
        try {
          const envelope = JSON.parse(raw.data);
          if (
            typeof envelope.event !== 'string' ||
            typeof envelope.data !== 'string'
          )
            return;
          message = { event: envelope.event, data: envelope.data };
        } catch {
          return;
        }
        // This capture belongs to THIS subscription. Never resolve a fresh
        // authority here: a late event from A must not be adopted by B (or by
        // a later A generation) after the connection has changed.
        if (!subscriptionAuthority?.isCurrent()) return;
        const event = message.event;
        if (event === GENERAL_EVENTS_RESUMED_EVENT) {
          askAgain?.();
          invalidateQueriesForMissedServerEvents(queryClient, apiBase);
          return;
        }
        if (
          event === SERVER_EVENTS.ANSWER_ASSESSMENT_UPDATED ||
          event === SERVER_EVENTS.ANSWER_NARRATIVE_UPDATED
        ) {
          if (!authorityKey) return;
          try {
            const payload = JSON.parse(message.data);
            // Basis invalidation is a rare, exact-answer event. Keep its
            // parser and cache fence out of first paint, then recheck the
            // captured authority so an A-era event cannot mutate B after the
            // lazy boundary settles.
            void import('@kontourai/station-sdk/answer-assessment-events')
              .then(({ refreshAnswerAssessmentQueries }) => {
                if (!subscriptionAuthority.isCurrent()) return;
                refreshAnswerAssessmentQueries(
                  queryClient,
                  payload,
                  subscriptionAuthority,
                );
              })
              .catch(() => {});
          } catch {
            // A malformed scoped notification has no cache effect.
          }
          return;
        }
        if (event === SERVER_EVENTS.SERVER_UPDATE_CHANGED) {
          // #3851: the payload IS the server's update state; written straight
          // into its query, so clients follow a download without polling.
          try {
            applyServerUpdateStateEvent(
              queryClient,
              apiBase,
              JSON.parse(message.data),
            );
          } catch {
            // A malformed payload leaves the last known state.
          }
          return;
        }
        if (event === SERVER_EVENTS.ACP_STATUS) {
          try {
            applyACPStatusEvent(
              queryClient,
              JSON.parse(message.data),
              subscriptionAuthority,
            );
          } catch {
            // A malformed status cannot replace the last applied observation.
          }
        }
        if (event !== SERVER_EVENTS.ACP_STATUS && EVENT_HANDLERS[event]) {
          invalidateQueriesForServerEvent(event, queryClient, message.data);
          // Also run data handler if one exists for this event
          if (DATA_HANDLERS[event]) {
            try {
              DATA_HANDLERS[event](
                JSON.parse(message.data),
                subscriptionAuthority.isCurrent,
              );
            } catch {
              /* ignore parse errors */
            }
          }
        }
        if (event === SERVER_EVENTS.DATA_CHANGED) {
          try {
            const data = JSON.parse(message.data);
            if (data.resync === true) {
              void queryClient.invalidateQueries();
            }
            const keys = data.keys as string[] | undefined;
            if (keys) {
              for (const key of keys) {
                queryClient.invalidateQueries({ queryKey: [key] });
              }
            }
          } catch {}
        }
        const handler = handlersRef.current?.[event];
        if (handler) {
          try {
            handler(JSON.parse(message.data));
          } catch {
            handler({});
          }
        }
      },
    });

    return () => subscription.close();
  }, [
    apiBase,
    authorityKey,
    queryClient,
    subscriptionAuthority,
    askAgain,
    bootstrap.status,
  ]);
}
