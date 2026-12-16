import { createHash, randomBytes } from 'node:crypto';
import {
  type AnySessionInventoryGroup,
  type AnySessionInventoryGroupPage,
  type AnySessionInventoryProjection,
  SESSION_INVENTORY_V1,
  SESSION_INVENTORY_V1_GROUP_IDS,
  SESSION_INVENTORY_V2,
  SESSION_INVENTORY_V2_GROUP_IDS,
  type SessionInventoryGroup,
  type SessionInventoryGroupPage,
  type SessionInventoryProjection,
  type SessionInventoryRow,
  type SessionInventoryScope,
  type SessionInventoryV2GroupId,
} from '@kontourai/station-contracts/session-inventory';
import {
  buildStationSessionInventoryMcpEnvelope,
  buildStationSessionInventoryMcpGroupPageEnvelope,
  buildStationSessionInventoryMcpV2Envelope,
  buildStationSessionInventoryMcpV2GroupPageEnvelope,
  parseStationSessionInventoryMcpEnvelope,
  parseStationSessionInventoryMcpV2Envelope,
  STATION_SESSION_INVENTORY_MCP_V2_VERSION,
  STATION_SESSION_INVENTORY_MCP_VERSION,
  type StationSessionInventoryMcpEnvelope,
  type StationSessionInventoryMcpV2Envelope,
} from '@kontourai/station-contracts/session-inventory-mcp';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';

const SESSION_INVENTORY_APP_READ_TTL_MS = 5 * 60_000;
const SESSION_INVENTORY_APP_READ_MAX_SESSIONS = 128;
const SESSION_INVENTORY_APP_READ_MAX_PER_CALLER = 16;
const SESSION_INVENTORY_APP_READ_MAX_RATE_CALLERS = 128;
const SESSION_INVENTORY_APP_READ_MAX_PAGES = 128;

const RATE_WINDOW_MS = 60_000;
const MAX_CALLER_READS_PER_WINDOW = 64;

type SessionInventoryAppRouteFamily = 'orchestration' | 'task';
type SessionInventoryAppContinuation = {
  groupId: SessionInventoryV2GroupId;
  continuationToken: string;
};
type SessionInventoryAppReadOutcome =
  | {
      status: 'available';
      occurrenceId: string;
      data:
        | StationSessionInventoryMcpEnvelope
        | StationSessionInventoryMcpV2Envelope;
      continuations: readonly SessionInventoryAppContinuation[];
    }
  | { status: 'unavailable' };

export interface SessionInventoryAppReadModule {
  open(
    input: SessionInventoryAppReadInput,
  ): Promise<SessionInventoryAppReadOutcome>;
  page(
    input: SessionInventoryAppReadInput & {
      occurrenceId: string;
      groupId: SessionInventoryV2GroupId;
      continuationToken: string;
    },
  ): Promise<SessionInventoryAppReadOutcome>;
  revoke(input: {
    scope?: SessionInventoryScope;
    routeFamily: SessionInventoryAppRouteFamily;
    callerBinding?: string;
    occurrenceId?: string;
  }): void;
}

type SessionInventoryAppReadInput = {
  /** Omitted only for internal legacy callers; public MCP input is explicit. */
  version?:
    | typeof STATION_SESSION_INVENTORY_MCP_VERSION
    | typeof STATION_SESSION_INVENTORY_MCP_V2_VERSION;
  scope: SessionInventoryScope;
  routeFamily: SessionInventoryAppRouteFamily;
  callerBinding: string;
  authority: SessionReadAuthority;
  request?: Request;
};

type State = {
  version: NonNullable<SessionInventoryAppReadInput['version']>;
  scope: SessionInventoryScope;
  scopeKey: string;
  routeFamily: SessionInventoryAppRouteFamily;
  callerBinding: string;
  authorityFingerprint: string;
  occurrenceId: string;
  expiresAt: number;
  pages: number;
  inFlight: boolean;
  revoked: boolean;
  continuations: Map<
    SessionInventoryV2GroupId,
    { token: string; cursor: string }
  >;
};

/** v1 callers never observe v2's added owner group or v2 version marker. */
function asV1Group({
  id,
  items,
  ...group
}: AnySessionInventoryGroup): SessionInventoryGroup | null {
  if (id === 'work-items') return null;
  const rows: SessionInventoryRow[] = [];
  for (const row of items) {
    if (row.kind !== 'station-session-work-item') rows.push(row);
  }
  return { ...group, id, items: rows };
}
function asV1(
  projection: AnySessionInventoryProjection,
): SessionInventoryProjection {
  return {
    ...projection,
    version: SESSION_INVENTORY_V1,
    groups: projection.groups.map(asV1Group).filter((group) => group !== null),
  };
}

function openEnvelope(
  version: State['version'],
  projection: AnySessionInventoryProjection,
) {
  if (version === STATION_SESSION_INVENTORY_MCP_VERSION) {
    const projected = asV1(projection);
    const envelope = buildStationSessionInventoryMcpEnvelope(projected);
    return envelope && parseStationSessionInventoryMcpEnvelope(envelope)
      ? { projected, envelope }
      : null;
  }
  if (projection.version !== SESSION_INVENTORY_V2) return null;
  const envelope = buildStationSessionInventoryMcpV2Envelope(projection);
  return envelope && parseStationSessionInventoryMcpV2Envelope(envelope)
    ? { projected: projection, envelope }
    : null;
}

function pageEnvelope(
  version: State['version'],
  page: AnySessionInventoryGroupPage,
) {
  if (version === STATION_SESSION_INVENTORY_MCP_VERSION) {
    const projected = asV1Page(page);
    const envelope =
      projected && buildStationSessionInventoryMcpGroupPageEnvelope(projected);
    return envelope && parseStationSessionInventoryMcpEnvelope(envelope)
      ? envelope
      : null;
  }
  if (page.version !== SESSION_INVENTORY_V2) return null;
  const envelope = buildStationSessionInventoryMcpV2GroupPageEnvelope(page);
  return envelope && parseStationSessionInventoryMcpV2Envelope(envelope)
    ? envelope
    : null;
}

function asV1Page(
  page: AnySessionInventoryGroupPage,
): SessionInventoryGroupPage | null {
  const group = asV1Group(page.group);
  return group && { ...page, version: SESSION_INVENTORY_V1, group };
}

/**
 * One bounded app-read occurrence. It stores only opaque continuation control
 * state; every projection and page is re-authorized from its owning module.
 */
export function createSessionInventoryAppReadModule(input: {
  read(input: {
    scope: SessionInventoryScope;
    authority: SessionReadAuthority;
    request?: Request;
    current: () => boolean;
  }): Promise<
    | { status: 'found'; projection: AnySessionInventoryProjection }
    | { status: 'not-found' | 'unavailable' }
  >;
  page(input: {
    scope: SessionInventoryScope;
    groupId: SessionInventoryV2GroupId;
    continuation: string;
    authority: SessionReadAuthority;
    request?: Request;
    current: () => boolean;
  }): Promise<
    | { status: 'found'; page: AnySessionInventoryGroupPage }
    | { status: 'not-found' | 'unavailable' }
  >;
  /** Replays the route family's exact principal, ACL, and Task witnesses. */
  authorize(input: {
    scope: SessionInventoryScope;
    routeFamily: SessionInventoryAppRouteFamily;
    authority: SessionReadAuthority;
    request?: Request;
  }): boolean;
  isEnabled: () => boolean | Promise<boolean>;
  now?: () => number;
  /** Test seam only; production retains the fixed occurrence limits. */
  limits?: Partial<{
    sessions: number;
    perCaller: number;
    pages: number;
    rateCallers: number;
    readsPerWindow: number;
  }>;
}): SessionInventoryAppReadModule {
  const sessions = new Map<string, State>();
  const rates = new Map<string, { startedAt: number; count: number }>();
  const now = input.now ?? Date.now;
  const limits = {
    sessions: input.limits?.sessions ?? SESSION_INVENTORY_APP_READ_MAX_SESSIONS,
    perCaller:
      input.limits?.perCaller ?? SESSION_INVENTORY_APP_READ_MAX_PER_CALLER,
    pages: input.limits?.pages ?? SESSION_INVENTORY_APP_READ_MAX_PAGES,
    rateCallers:
      input.limits?.rateCallers ?? SESSION_INVENTORY_APP_READ_MAX_RATE_CALLERS,
    readsPerWindow: input.limits?.readsPerWindow ?? MAX_CALLER_READS_PER_WINDOW,
  };
  const unavailable = (): SessionInventoryAppReadOutcome => ({
    status: 'unavailable',
  });
  const current = (
    state: State,
    authority: SessionReadAuthority,
    request?: Request,
  ) =>
    !state.revoked &&
    state.expiresAt > now() &&
    input.authorize({
      scope: state.scope,
      routeFamily: state.routeFamily,
      authority,
      request,
    });
  const terminate = (state: State) => {
    state.revoked = true;
    sessions.delete(state.occurrenceId);
  };
  const purge = () => {
    const at = now();
    for (const state of sessions.values())
      if (state.expiresAt <= at || state.revoked) terminate(state);
  };
  const takeRate = (callerBinding: string) => {
    const at = now();
    for (const [key, value] of rates)
      if (at - value.startedAt >= RATE_WINDOW_MS) rates.delete(key);
    if (!rates.has(callerBinding) && rates.size >= limits.rateCallers)
      rates.delete(rates.keys().next().value!);
    const previous = rates.get(callerBinding);
    const next =
      !previous || at - previous.startedAt >= RATE_WINDOW_MS
        ? { startedAt: at, count: 1 }
        : { ...previous, count: previous.count + 1 };
    rates.set(callerBinding, next);
    return next.count <= limits.readsPerWindow;
  };
  const continuations = (state: State): SessionInventoryAppContinuation[] =>
    [...state.continuations.entries()].map(([groupId, value]) => ({
      groupId,
      continuationToken: value.token,
    }));
  const captureContinuations = (
    state: State,
    groups: readonly { id: SessionInventoryV2GroupId; continuation?: string }[],
  ) => {
    state.continuations.clear();
    for (const group of groups)
      if (typeof group.continuation === 'string' && group.continuation.length) {
        state.continuations.set(group.id, {
          token: mint(),
          cursor: group.continuation,
        });
      }
  };
  function publish(
    state: State,
    envelope:
      | StationSessionInventoryMcpEnvelope
      | StationSessionInventoryMcpV2Envelope,
  ): SessionInventoryAppReadOutcome {
    state.pages += 1;
    state.expiresAt = now() + SESSION_INVENTORY_APP_READ_TTL_MS;
    return {
      status: 'available',
      occurrenceId: state.occurrenceId,
      data: envelope,
      continuations: continuations(state),
    };
  }
  const renderOpen = async (
    state: State,
    authority: SessionReadAuthority,
    request?: Request,
  ): Promise<SessionInventoryAppReadOutcome> => {
    if (state.inFlight) return unavailable();
    if (!current(state, authority, request)) {
      terminate(state);
      return unavailable();
    }
    state.inFlight = true;
    try {
      if (!(await input.isEnabled()) || !current(state, authority, request)) {
        terminate(state);
        return unavailable();
      }
      // A first result is never publishable: authorizing before and after the
      // owner I/O prevents a principal/ACL epoch from crossing this response.
      const first = await input.read({
        scope: state.scope,
        authority,
        request,
        current: () => current(state, authority, request),
      });
      if (
        first.status !== 'found' ||
        !(await input.isEnabled()) ||
        !current(state, authority, request)
      ) {
        terminate(state);
        return unavailable();
      }
      const second = await input.read({
        scope: state.scope,
        authority,
        request,
        current: () => current(state, authority, request),
      });
      if (
        second.status !== 'found' ||
        !(await input.isEnabled()) ||
        !current(state, authority, request) ||
        JSON.stringify(second.projection.scope) !== state.scopeKey ||
        fingerprintProjection(first.projection) !==
          fingerprintProjection(second.projection)
      ) {
        terminate(state);
        return unavailable();
      }
      const result = openEnvelope(state.version, second.projection);
      if (!result) {
        terminate(state);
        return unavailable();
      }
      captureContinuations(state, result.projected.groups);
      return publish(state, result.envelope);
    } catch {
      terminate(state);
      return unavailable();
    } finally {
      state.inFlight = false;
    }
  };
  const renderPage = async (
    state: State,
    authority: SessionReadAuthority,
    request: Request | undefined,
    groupId: SessionInventoryV2GroupId,
    continuationToken: string,
  ): Promise<SessionInventoryAppReadOutcome> => {
    const continuation = state.continuations.get(groupId);
    if (!current(state, authority, request)) {
      terminate(state);
      return unavailable();
    }
    if (
      state.inFlight ||
      !continuation ||
      continuation.token !== continuationToken ||
      state.pages >= limits.pages
    )
      return unavailable();
    state.inFlight = true;
    try {
      if (!(await input.isEnabled()) || !current(state, authority, request)) {
        terminate(state);
        return unavailable();
      }
      const first = await input.page({
        scope: state.scope,
        groupId,
        continuation: continuation.cursor,
        authority,
        request,
        current: () => current(state, authority, request),
      });
      if (
        first.status !== 'found' ||
        !(await input.isEnabled()) ||
        !current(state, authority, request)
      ) {
        terminate(state);
        return unavailable();
      }
      const second = await input.page({
        scope: state.scope,
        groupId,
        continuation: continuation.cursor,
        authority,
        request,
        current: () => current(state, authority, request),
      });
      if (
        second.status !== 'found' ||
        !(await input.isEnabled()) ||
        !current(state, authority, request) ||
        fingerprintPage(first.page) !== fingerprintPage(second.page)
      ) {
        terminate(state);
        return unavailable();
      }
      const page = second.page;
      const envelope = pageEnvelope(state.version, page);
      if (
        !envelope ||
        JSON.stringify(page.scope) !== state.scopeKey ||
        page.group.id !== groupId
      ) {
        terminate(state);
        return unavailable();
      }
      state.continuations.delete(groupId);
      if (page.group.continuation) {
        state.continuations.set(groupId, {
          token: mint(),
          cursor: page.group.continuation,
        });
      }
      return publish(state, envelope);
    } catch {
      terminate(state);
      return unavailable();
    } finally {
      state.inFlight = false;
    }
  };
  return {
    async open({
      version,
      scope,
      routeFamily,
      callerBinding,
      authority,
      request,
    }) {
      purge();
      if (
        !validScope(scope) ||
        !validBinding(callerBinding) ||
        !takeRate(callerBinding) ||
        sessions.size >= limits.sessions ||
        [...sessions.values()].filter(
          (state) => state.callerBinding === callerBinding,
        ).length >= limits.perCaller
      )
        return unavailable();
      const state: State = {
        version: version ?? STATION_SESSION_INVENTORY_MCP_VERSION,
        scope,
        scopeKey: JSON.stringify(scope),
        routeFamily,
        callerBinding,
        authorityFingerprint: fingerprintAuthority(authority),
        occurrenceId: mint(),
        expiresAt: now() + SESSION_INVENTORY_APP_READ_TTL_MS,
        pages: 0,
        inFlight: false,
        revoked: false,
        continuations: new Map(),
      };
      sessions.set(state.occurrenceId, state); // Reserve before owner I/O.
      return renderOpen(state, authority, request);
    },
    async page({
      version = STATION_SESSION_INVENTORY_MCP_VERSION,
      scope,
      routeFamily,
      occurrenceId,
      groupId,
      continuationToken,
      callerBinding,
      authority,
      request,
    }) {
      purge();
      const state = sessions.get(occurrenceId);
      const groups: readonly string[] =
        version === STATION_SESSION_INVENTORY_MCP_VERSION
          ? SESSION_INVENTORY_V1_GROUP_IDS
          : SESSION_INVENTORY_V2_GROUP_IDS;
      if (
        !validScope(scope) ||
        !validBinding(callerBinding) ||
        !validToken(occurrenceId) ||
        !validToken(continuationToken) ||
        !groups.includes(groupId) ||
        state?.version !== version ||
        !takeRate(callerBinding) ||
        state.revoked ||
        state.inFlight ||
        state.scopeKey !== JSON.stringify(scope) ||
        state.routeFamily !== routeFamily ||
        state.callerBinding !== callerBinding ||
        state.authorityFingerprint !== fingerprintAuthority(authority)
      )
        return unavailable();
      return renderPage(state, authority, request, groupId, continuationToken);
    },
    revoke({ scope, routeFamily, callerBinding, occurrenceId }) {
      for (const state of sessions.values())
        if (
          (scope === undefined || state.scopeKey === JSON.stringify(scope)) &&
          state.routeFamily === routeFamily &&
          (!callerBinding || state.callerBinding === callerBinding) &&
          (!occurrenceId || state.occurrenceId === occurrenceId)
        )
          terminate(state);
    },
  };
}

function mint() {
  return randomBytes(24).toString('base64url');
}
function validToken(value: string) {
  return /^[A-Za-z0-9_-]{24,128}$/.test(value);
}
function validBinding(value: string) {
  return /^[A-Za-z0-9_-]{20,256}$/.test(value);
}
function validScope(scope: SessionInventoryScope) {
  return (
    typeof scope.sessionId === 'string' &&
    scope.sessionId.length > 0 &&
    (scope.kind !== 'current-answer' ||
      (typeof scope.turnId === 'string' && scope.turnId.length > 0)) &&
    (scope.kind !== 'kept-in-task' ||
      (typeof scope.taskId === 'string' && scope.taskId.length > 0))
  );
}
function fingerprintAuthority(authority: SessionReadAuthority) {
  return createHash('sha256')
    .update(JSON.stringify(authority))
    .digest('base64url');
}
function fingerprintProjection(value: AnySessionInventoryProjection) {
  // EventStore mints a fresh opaque cursor on each owner read. It is control
  // state, not protected projection content, so compare the stable projection
  // while still retaining the second read's cursor for this occurrence.
  return createHash('sha256')
    .update(
      JSON.stringify({
        ...value,
        groups: value.groups.map(
          ({ continuation: _continuation, ...group }) => group,
        ),
      }),
    )
    .digest('base64url');
}
function fingerprintPage(value: AnySessionInventoryGroupPage) {
  // Like projection cursors, a nonterminal group page receives a fresh opaque
  // EventStore continuation per owner read. Compare only the stable page.
  const { continuation: _continuation, ...group } = value.group;
  return createHash('sha256')
    .update(JSON.stringify({ ...value, group }))
    .digest('base64url');
}
