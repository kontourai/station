/**
 * SSE endpoint — single event stream for all real-time updates.
 * Replays current state on connect so clients don't miss events that fired before they subscribed.
 *
 * archive#1205 / archive#3525 / archive#3567: this route has NO user-identity
 * concept (`EventRouteDeps` carries none) and forwards `EventBus` events to
 * every connected client. `SERVER_EVENTS.ORCHESTRATION_EVENT` carries
 * per-session content (`request.opened` payloads with `requestId`/`title`,
 * etc.) that is ownership-scoped everywhere else it's read; `INTERNAL_STOP_
 * REDISPATCH_FAILED` carries `{threadId, turnId, provider}` for the same
 * reason; `OPERATIONAL_EVENT` wraps an arbitrary internal durable-work
 * event with no scoping of its own. Each reached this route once already —
 * `ORCHESTRATION_EVENT` at archive#1205, `INTERNAL_STOP_REDISPATCH_FAILED` at
 * archive#3525 — because the relay decision used to be a hand-maintained denylist
 * at this file: the default for anything NOT named here was broadcast, and
 * adding a new session-scoped `SERVER_EVENTS` member was, by itself, enough
 * to auto-enroll it in verbatim broadcast.
 *
 * archive#3567 inverted that default. The relay decision below reads
 * `SERVER_EVENT_BROADCAST_SAFETY` (defined alongside `SERVER_EVENTS` in
 * `@kontourai/station-contracts/runtime-events`) — a map TypeScript refuses
 * to compile unless every `SERVER_EVENTS` member has an explicit
 * `'broadcast' | 'scoped'` entry. Only `'broadcast'`-tagged channels relay
 * unconditionally; every `'scoped'` channel relays only through a
 * channel-specific identity gate this route recognizes by name (today: the
 * notification family via `canRelayNotificationEvent`, the approval family
 * via `canRelayApprovalEvent`, and `UI_NAVIGATE` via
 * `canRelayUiNavigateEvent`) and is otherwise denied — no route change
 * required when a new scoped channel is added, and no route change possible
 * that silently re-opens this hole for one. Clients that need orchestration
 * events must use the gated `/api/orchestration/events` route instead. If
 * you're adding a new per-user/per-session event type, tag it `'scoped'` at
 * its definition in `runtime-events.ts`; if it needs to reach this route,
 * add a dedicated identity gate for it here rather than tagging it
 * `'broadcast'`.
 */

import {
  SERVER_EVENT_BROADCAST_SAFETY,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import {
  isHostedSessionReadAuthority,
  type SessionReadAuthority,
} from '@kontourai/station-contracts/tenancy';
import { hasPrincipalNotificationAudience } from '@kontourai/station-shared/notification-envelope';
import { type Context, Hono } from 'hono';
import type { SSEStreamingApi } from 'hono/streaming';
import { SSE_KEEPALIVE_INTERVAL_MS } from '../../constants.js';
import { personStreamCarries } from '../../security/person-stream-audience.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import type { ClientConnectionLease } from '../../services/ssh/client-connection-presence.js';
import { sseOps } from '../../telemetry/metrics.js';
import { beginSyncWork, endSyncWork } from '../../utils/sync-work-timing.js';
import { UI_NAVIGATE_AUDIENCE_FIELD } from '../projects/ui-commands.js';
import { SSE_KEEPALIVE_FRAME, streamSSE } from '../sse-response.js';

export interface EventRouteDeps {
  eventBus: EventBus;
  getACPStatus: () => {
    connected: boolean;
    connections: Array<{ id: string; status: string }>;
  };
  logger: any;
  /** Request-scoped authority supplied by hosted runtime composition. */
  readAuthorityForRequest?: (request: Request) => SessionReadAuthority;
  /**
   * Authority model v2 (RD-7): whether this stream is a person's held to
   * Project roles, on a personal Station. Such a stream gets a notification
   * only when it names a Session the person may read, and never the
   * operator's approval or navigation frames.
   */
  heldToProjects?: (request: Request) => Promise<boolean> | boolean;
  /**
   * Classifies a notification frame through notification/session authority.
   * It receives the full frame because update/dismiss frames may carry only
   * an id and need a store lookup at composition time.
   */
  canReadNotificationEvent?: (
    event: string,
    data: unknown,
    authority: SessionReadAuthority,
  ) => boolean;
  /** Approval lifecycle frames are registry-backed and need their own binding. */
  canReadApprovalEvent?: (
    event: string,
    data: unknown,
    authority: SessionReadAuthority,
  ) => boolean;
  /** Exact answer-assessment updates carry a Session identity and need the same gate. */
  canReadAnswerAssessmentEvent?: (
    data: unknown,
    authority: SessionReadAuthority,
  ) => boolean;
  /** Exact answer-narrative updates have the same Session-only authority. */
  canReadAnswerNarrativeEvent?: (
    data: unknown,
    authority: SessionReadAuthority,
  ) => boolean;
  /**
   * Classifies a plugin lifecycle frame through the per-principal plugin
   * visibility projection (#2067).
   *
   * Absent means DENIED, not broadcast — the same default every other scoped
   * channel takes here. That is deliberate: a composition that forgot to
   * supply this must withhold plugin identity rather than fall back to the
   * behaviour this gate exists to replace.
   */
  canReadPluginEvent?: (event: string, data: unknown, c: Context) => boolean;
  /**
   * Classifies a plugin-draft revision frame (epic #2323 S3) by Project read
   * authority. Absent means DENIED. May answer asynchronously, because
   * Project membership is read from the Project's own records; the frame is
   * relayed only once the answer is yes.
   */
  canReadPluginDraftEvent?: (
    data: unknown,
    c: Context,
  ) => boolean | Promise<boolean>;
  /**
   * Leases this stream's client-session presence for the caller (a paired
   * device's document, or an operator tab), held until the stream closes
   * and refreshed by each keepalive write. Absent or undefined: untracked.
   */
  connectClientSession?: (
    request: Request,
  ) => ClientConnectionLease | undefined;
  isPairedDeviceConnectionCurrent?: (request: Request) => boolean;
  /** Fixes who the stream answers to as it opens; see `isPairedDeviceConnectionCurrent`. */
  pinRequestAsker?: (request: Request) => void;
  /**
   * Waits out "cannot tell" (a sign-in being asked again) before a frame:
   * true to deliver, false to end the stream. Absent: never waits.
   */
  whenRequestDecided?: (request: Request) => Promise<boolean>;
  writeSse?: (
    stream: any,
    frame: { event: string; data: string },
  ) => Promise<void>;
}

/**
 * The plugin lifecycle channels (#2067). Recognized by their `plugins:`
 * namespace rather than by an enumerated list, so a NEW plugin channel is
 * covered by this gate the moment it is named — the fail-closed direction.
 */
function isPluginIdentityEvent(event: string): boolean {
  return event.startsWith('plugins:');
}

export function createEventStreamProducer({
  eventBus,
  getACPStatus,
  logger,
  readAuthorityForRequest,
  heldToProjects,
  canReadNotificationEvent,
  canReadApprovalEvent,
  canReadAnswerAssessmentEvent,
  canReadAnswerNarrativeEvent,
  canReadPluginEvent,
  canReadPluginDraftEvent,
  connectClientSession,
  isPairedDeviceConnectionCurrent,
  pinRequestAsker,
  whenRequestDecided,
  writeSse,
}: EventRouteDeps) {
  const serialized = new WeakMap<object, string>();
  const serialize = (evt: object & { data?: Record<string, unknown> }) => {
    let data = serialized.get(evt);
    if (data === undefined) {
      data = JSON.stringify(evt.data ?? {});
      serialized.set(evt, data);
    }
    return data;
  };

  return async (
    c: Context,
    stream: SSEStreamingApi,
    writeFrameOverride?: (frame: {
      event: string;
      data: string;
    }) => Promise<void>,
    authorityOverride?: SessionReadAuthority,
  ) => {
    let clientLease: ClientConnectionLease | undefined;
    let settleUnauthorized: (() => void) | undefined;
    let authorizationSettled = false;
    let settleDisconnect: (() => void) | undefined;
    const disconnected = new Promise<void>((resolve) => {
      settleDisconnect = resolve;
    });
    stream.onAbort(() => settleDisconnect?.());
    c.req.raw.signal.addEventListener('abort', () => settleDisconnect?.(), {
      once: true,
    });
    if (stream.aborted || c.req.raw.signal.aborted) return;
    // Before anything is decided for this stream: who it is, its standing.
    pinRequestAsker?.(c.req.raw);
    const writeFrame = async (frame: { event: string; data: string }) => {
      if (
        isPairedDeviceConnectionCurrent?.(c.req.raw) === false ||
        (whenRequestDecided !== undefined &&
          !(await whenRequestDecided(c.req.raw)))
      ) {
        if (!authorizationSettled) {
          authorizationSettled = true;
          clientLease?.release();
          settleUnauthorized?.();
          void stream.close();
        }
        return Promise.reject(new Error('unauthorized'));
      }
      await (writeFrameOverride?.(frame) ??
        writeSse?.(stream, frame) ??
        stream.writeSSE(frame));
      if (stream.aborted || stream.closed || c.req.raw.signal.aborted) {
        settleDisconnect?.();
        throw new Error('stream_closed');
      }
    };
    const authority = authorityOverride ?? readAuthorityForRequest?.(c.req.raw);
    // Decided once per stream; a check that fails holds the stream as a
    // person's (fail closed).
    const heldPerson: Promise<boolean> = heldToProjects
      ? Promise.resolve()
          .then(() => heldToProjects(c.req.raw))
          .then(
            (held) => held === true,
            () => true,
          )
      : Promise.resolve(false);
    sseOps.add(1, { op: 'connect' });
    type BroadcastEvent = Parameters<Parameters<EventBus['subscribe']>[0]>[0];
    const pendingEvents: Array<{
      evt: BroadcastEvent;
      data: string;
      bytes: number;
    }> = [];
    let pendingBytes = 0;
    let replayComplete = false;
    let draining = false;
    let resyncPending = false;
    let stopped = false;
    // /events carries ephemeral effects, not the durable orchestration log.
    // Compact a slow reader's backlog into query recovery rather than retaining
    // promise closures, pending authorization jobs, or missed toast payloads.
    const resync = {
      event: SERVER_EVENTS.DATA_CHANGED,
      data: JSON.stringify({ resync: true }),
    };
    const drain = async () => {
      if (draining || !replayComplete || stopped) return;
      draining = true;
      try {
        while (!stopped && (resyncPending || pendingEvents.length > 0)) {
          if (resyncPending) {
            resyncPending = false;
            await writeFrame(resync);
            continue;
          }
          const next = pendingEvents.shift()!;
          pendingBytes -= next.bytes;
          let allowed = false;
          try {
            allowed = await canRelay(next.evt);
          } catch {
            // An unavailable per-event gate denies this event, not the stream.
          }
          if (allowed) {
            if (stopped) return;
            await writeFrame({ event: next.evt.event, data: next.data });
          }
        }
      } catch {
        stream.abort();
        settleDisconnect?.();
      } finally {
        draining = false;
      }
    };
    stream.onAbort(() => {
      stopped = true;
      pendingEvents.length = 0;
      pendingBytes = 0;
    });
    const enqueue = (evt: BroadcastEvent) => {
      const startedAt = beginSyncWork();
      try {
        if (stopped || resyncPending) return;
        // Do not serialize an unsupported scoped channel, even for buffering.
        if (
          SERVER_EVENT_BROADCAST_SAFETY[evt.event] !== 'broadcast' &&
          SERVER_EVENT_BROADCAST_SAFETY[evt.event] !== 'operator' &&
          !isPluginIdentityEvent(evt.event) &&
          !isPluginDraftEvent(evt.event) &&
          !isNotificationEvent(evt.event) &&
          !isApprovalEvent(evt.event) &&
          !isUiNavigateEvent(evt.event) &&
          !isAnswerAssessmentEvent(evt.event) &&
          !isAnswerNarrativeEvent(evt.event)
        )
          return;
        const data = serialize(evt);
        const bytes = Buffer.byteLength(data);
        if (
          pendingEvents.length >= 1024 ||
          pendingBytes + bytes > 8 * 1024 * 1024
        ) {
          pendingEvents.length = 0;
          pendingBytes = 0;
          resyncPending = true;
        } else {
          pendingEvents.push({ evt, data, bytes });
          pendingBytes += bytes;
        }
        void drain();
      } finally {
        endSyncWork('sse.live-enqueue', startedAt);
      }
    };
    const canRelay = async (evt: BroadcastEvent): Promise<boolean> => {
      if (await heldPerson) {
        // RD-7: navigation drives the owner's own tabs; never a person's.
        if (isUiNavigateEvent(evt.event)) return false;
        // RD-7: approvals and notifications reach the operator's stream
        // alone; a record's own audience (`mayReceiveRecord`) can widen this
        // later, in this one place.
        if (isApprovalEvent(evt.event) || isNotificationEvent(evt.event))
          return false;
        // A person's stream carries only the kinds on the written list; each
        // still passes its own filter below, and any other kind is dropped.
        if (!personStreamCarries('events', evt.event)) return false;
      }
      if (SERVER_EVENT_BROADCAST_SAFETY[evt.event] === 'broadcast') return true;
      // The owner's own facts: a person's stream dropped them above.
      if (SERVER_EVENT_BROADCAST_SAFETY[evt.event] === 'operator') return true;
      if (isPluginIdentityEvent(evt.event))
        return canReadPluginEvent?.(evt.event, evt.data, c) === true;
      if (isPluginDraftEvent(evt.event)) {
        try {
          return (await canReadPluginDraftEvent?.(evt.data, c)) === true;
        } catch {
          return false;
        }
      }
      if (isNotificationEvent(evt.event))
        return canRelayNotificationEvent(
          evt.event,
          evt.data,
          authority,
          canReadNotificationEvent,
        );
      if (isApprovalEvent(evt.event))
        return canRelayApprovalEvent(
          evt.event,
          evt.data,
          authority,
          canReadApprovalEvent,
        );
      if (isUiNavigateEvent(evt.event))
        return canRelayUiNavigateEvent(authority, evt.data);
      if (isAnswerAssessmentEvent(evt.event))
        return canRelayAnswerAssessmentEvent(
          evt.data,
          authority,
          canReadAnswerAssessmentEvent,
        );
      if (isAnswerNarrativeEvent(evt.event))
        return canRelayAnswerNarrativeEvent(
          evt.data,
          authority,
          canReadAnswerNarrativeEvent,
        );
      return false;
    };

    let unsub: (() => void) | undefined;
    let keepAlive: ReturnType<typeof setInterval> | undefined;
    try {
      clientLease = connectClientSession?.(c.req.raw);
      if (c.req.raw.signal.aborted) return;
      // Subscribe before the first frame is written. Response headers therefore
      // cannot become browser-visible until this connection is ready to observe
      // live events. Events emitted while the initial snapshot is being built or
      // written are buffered and flushed immediately after that snapshot.
      unsub = eventBus.subscribe(enqueue);

      // Replay current ACP state so clients that connect after startup get the truth
      // The owner's engine connections are the owner's (RD-7): a person's
      // stream gets the same frame naming none.
      const acpStatus = (await heldPerson)
        ? { connected: false, connections: [] }
        : getACPStatus();
      await writeFrame({
        event: SERVER_EVENTS.ACP_STATUS,
        data: JSON.stringify(acpStatus),
      });
      replayComplete = true;
      void drain();

      // Not `sseKeepalive`: this stream's keepalive goes through
      // `writeFrame`, which re-checks paired-device currency and can settle
      // the disconnect, and touches the connection lease on a successful
      // write. Writing straight to the stream would skip both.
      let keepalivePending = false;
      keepAlive = setInterval(() => {
        if (keepalivePending || stopped) return;
        keepalivePending = true;
        writeFrame({ ...SSE_KEEPALIVE_FRAME })
          .then(() => clientLease?.touch())
          .catch(() => {})
          .finally(() => {
            keepalivePending = false;
          });
      }, SSE_KEEPALIVE_INTERVAL_MS);

      try {
        settleUnauthorized = () => settleDisconnect?.();
        await disconnected;
      } catch (e) {
        logger.debug('SSE client disconnected', { error: e });
        /* client disconnected */
      }
    } finally {
      stopped = true;
      pendingEvents.length = 0;
      if (keepAlive) clearInterval(keepAlive);
      unsub?.();
      clientLease?.release();
      logger.debug('SSE client disconnected');
    }
  };
}

export function createEventRoutes(deps: EventRouteDeps) {
  const app = new Hono();
  const produce = createEventStreamProducer(deps);
  app.get('/', (c) => streamSSE(c, (stream) => produce(c, stream)));
  return app;
}

/**
 * Exported so `events.routes.test.ts`'s generic scoped-channel coverage can
 * derive "which scoped channels have a dedicated identity gate" from the
 * same set the route itself uses, instead of a second hand-maintained copy
 * that could silently drift from this one.
 */
export function isApprovalEvent(event: string): boolean {
  return (
    event === SERVER_EVENTS.APPROVAL_OPENED ||
    event === SERVER_EVENTS.APPROVAL_RESOLVED
  );
}

/** The plugin-draft revision channel (epic #2323 S3), gated by Project read. */

function isPluginDraftEvent(event: string): boolean {
  return event === SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT;
}

export function isNotificationEvent(event: string): boolean {
  return new Set<string>([
    SERVER_EVENTS.NOTIFICATION_DELIVERED,
    SERVER_EVENTS.NOTIFICATION_UPDATED,
    SERVER_EVENTS.NOTIFICATION_DISMISSED,
    SERVER_EVENTS.NOTIFICATION_CLEARED,
  ]).has(event);
}

/**
 * Exported for the same reason as {@link isApprovalEvent} /
 * {@link isNotificationEvent}: lets `events.routes.test.ts` derive "which
 * scoped channels have a dedicated identity gate" from the route's own
 * recognized set.
 */
export function isUiNavigateEvent(event: string): boolean {
  return event === SERVER_EVENTS.UI_NAVIGATE;
}

export function isAnswerAssessmentEvent(event: string): boolean {
  return event === SERVER_EVENTS.ANSWER_ASSESSMENT_UPDATED;
}

export function isAnswerNarrativeEvent(event: string): boolean {
  return event === SERVER_EVENTS.ANSWER_NARRATIVE_UPDATED;
}

function canRelayAnswerNarrativeEvent(
  data: unknown,
  authority: SessionReadAuthority | undefined,
  canReadAnswerNarrativeEvent:
    | ((data: unknown, authority: SessionReadAuthority) => boolean)
    | undefined,
): boolean {
  if (!authority) return false;
  const sessionId = (data as { sessionId?: unknown } | undefined)?.sessionId;
  return (
    typeof sessionId === 'string' &&
    canReadAnswerNarrativeEvent?.(data, authority) === true
  );
}

function canRelayAnswerAssessmentEvent(
  data: unknown,
  authority: SessionReadAuthority | undefined,
  canReadAnswerAssessmentEvent:
    | ((data: unknown, authority: SessionReadAuthority) => boolean)
    | undefined,
): boolean {
  if (!authority) return false;
  const sessionId = (data as { sessionId?: unknown } | undefined)?.sessionId;
  return (
    typeof sessionId === 'string' &&
    canReadAnswerAssessmentEvent?.(data, authority) === true
  );
}

function canRelayNotificationEvent(
  event: string,
  data: unknown,
  authority: SessionReadAuthority | undefined,
  canReadNotificationEvent:
    | ((
        event: string,
        data: unknown,
        authority: SessionReadAuthority,
      ) => boolean)
    | undefined,
): boolean {
  if (hasPrincipalNotificationAudience(data)) return false;
  // Personal mode retains the existing broadcast contract (a person's stream
  // never reaches here; see `canRelay`). In hosted mode a missing filter
  // cannot become a notification-id/content disclosure.
  if (!authority) return canReadNotificationEvent === undefined;
  if (!isHostedSessionReadAuthority(authority)) return true;
  if (!authority.tenantExecutionContext) return false;
  return canReadNotificationEvent?.(event, data, authority) === true;
}

function canRelayApprovalEvent(
  event: string,
  data: unknown,
  authority: SessionReadAuthority | undefined,
  canReadApprovalEvent:
    | ((
        event: string,
        data: unknown,
        authority: SessionReadAuthority,
      ) => boolean)
    | undefined,
): boolean {
  // Personal mode keeps the current registry-event broadcast contract. A
  // hosted event without a request authority or registry predicate leaks an
  // approval id/status and must not enter either pending or live SSE paths.
  if (!authority) return canReadApprovalEvent === undefined;
  if (!isHostedSessionReadAuthority(authority)) return true;
  if (!authority.tenantExecutionContext) return false;
  return canReadApprovalEvent?.(event, data, authority) === true;
}

/**
 * `UI_NAVIGATE`'s payload (`{path}`) carries no destination identity at
 * all — unlike notifications/approvals, there is no id or session field a
 * predicate could compare against a caller's authority. So there is no
 * `canReadUiNavigateEvent` callback to invoke; the decision is entirely
 * personal-vs-hosted (archive#3567 fix round FIX 1):
 *
 * - Personal mode (a real `SessionReadAuthority` with `mode: 'personal'`):
 *   deliver. This route reaches only the single process-wide user's own
 *   tabs/devices in personal mode — `readAuthorityForRequest` mints
 *   `userId` from `getCachedUser().alias`, a process-wide singleton with no
 *   per-request input, so there is no second principal this connection
 *   could leak the command to.
 * - Hosted multi-tenant: deny. Nothing in the payload identifies which
 *   tenant's connections should receive it, so broadcasting would drive
 *   every connected client's UI regardless of who issued the command.
 * - `authority === undefined`: deny. archive#3567 second fix round FIX 2 —
 *   an earlier version of this function treated missing authority as
 *   clearance (`if (!authority) return true`), making it the only relay
 *   predicate on this route that read "unknown" as "safe" rather than as
 *   grounds for suspicion (`canRelayNotificationEvent`/
 *   `canRelayApprovalEvent` above both deny by default when their own
 *   `canRead*` callback is wired but authority is missing). Undefined
 *   authority means the caller genuinely does not know which mode applies —
 *   that is the one thing this branch cannot conclude — so it must not
 *   assume personal. In production `readAuthorityForRequest` is always
 *   wired (`runtime-routes.ts`) and always returns a real authority, so this
 *   case is test-harness-only; every test that needs delivery supplies a
 *   real personal-mode `SessionReadAuthority` instead of relying on this
 *   branch.
 *
 * This route and `ui-commands.ts`'s `isHostedDeployment` predicate derive
 * "is this deployment hosted" from two independent sources — this one from
 * `authority.mode`, the other from `hostedTenantRegistry` directly. They
 * agree today only because both close over the same `hostedTenantRegistry`
 * in `runtime-routes.ts`.
 *
 * #2377 slice B: a navigation a station-control agent asked for carries its
 * session owner (`audiencePrincipalId`, set by `ui-commands.ts` from the
 * guard's record, never from the request body) and reaches only that
 * principal's own connections. One the operator's own client sent carries
 * none and is delivered as above.
 */
function canRelayUiNavigateEvent(
  authority: SessionReadAuthority | undefined,
  data?: Record<string, unknown>,
): boolean {
  if (authority === undefined || isHostedSessionReadAuthority(authority))
    return false;
  const audience = data?.[UI_NAVIGATE_AUDIENCE_FIELD];
  return audience === undefined || audience === authority.userId;
}
