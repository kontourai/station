/**
 * Station #90 lane D (station #122): the ONE derivation of a station-control
 * tool's verified caller. Every entry point goes through
 * {@link resolveVerifiedStationControlCaller}:
 *
 *  - the HTTP/SSE MCP route (`station-control-mcp-route.ts`) and the
 *    in-process Claude server (`station-control-in-process.ts`) hand tool
 *    callbacks a resolver bound to their session's token;
 *  - Station's REST side ({@link resolveStationControlCallerForRequest})
 *    re-verifies the token a tool forwards in
 *    `STATION_CONTROL_CALLER_TOKEN_HEADER` (also served as a projection by
 *    `station-control-caller-route.ts`).
 *
 * A stdio station-control child carries no per-session credential, so it
 * never has a caller.
 *
 * Identity comes only from the server-minted per-session token
 * (`station-control-mcp-token.ts`); `assurance` comes from the channel that
 * token was minted for. The acting principal, project and conversation come
 * from the server's own session records for the token's session. Nothing
 * here reads a session id from tool input or from any header other than the
 * credential.
 */
import { createHash } from 'node:crypto';
import { isStationAgentIdentity } from '@kontourai/station-contracts/agent-identity';
import {
  parseStationSessionToolsRecord,
  STATION_SESSION_TOOLS_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { TenantExecutionContext } from '@kontourai/station-contracts/tenancy';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { isOperatorPrincipal } from '../../services/identity/principal-kinds.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import type { SessionActingPrincipal } from '../../services/orchestration/session-authorization.js';
import {
  SESSION_LOCAL_PROJECT_ID_METADATA_KEY,
  SESSION_LOCAL_PROJECT_ID_REFUSED_METADATA_KEY,
} from '../../services/orchestration/session-project-identity.js';
import {
  callerActsForRecordedOwner,
  STATION_CONTROL_CALLER_TOKEN_HEADER,
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
  type StationControlCaller,
  stationControlCallerPrincipal,
} from '../../tools/station-control-shared.js';
import { INTERNAL_TENANT_HEADER } from '../../utils/internal-api-token.js';
import { codexToolRequestIsBound } from './codex-bound-request.js';
import {
  stationControlTokenAssurance,
  verifyStationControlMcpTokenEntry,
} from './station-control-mcp-token.js';
import { stationControlRequestRun } from './station-control-request-runs.js';

export interface StationControlCallerRecord {
  /** Rechecked only for a coordinator-scoped in-process credential. */
  readonly coordinatorCurrent?: () => boolean;
  readonly principal?: SessionActingPrincipal;
  readonly appearanceOwnerId?: string;
  /** See `StationControlCaller.ownTaskId`. */
  readonly ownTaskId?: string;
  readonly localProjectId?: string;
  readonly projectIdSource?: 'session-record' | 'slug-lookup';
  readonly projectSlug?: string;
  readonly conversationId?: string;
  /**
   * #6067: the session's start recorded Station's default tools
   * (`stationSessionTools: orchestration`) and its Agent is not the reserved
   * Station Agent. Since #6104 no other Agent can hold Station Control, so
   * the only Station Control such a session can be given is the bounded
   * default set (or a coordinator's, which has its own credential purpose).
   */
  readonly stationDefaultSet?: true;
}

/**
 * #6067: whether a session's own start record says its Station Control is
 * the bounded default set. Read from the reserved record the server wrote at
 * the conversation's start, so it holds on every engine, every credential
 * channel and every restart, however the set reached the session.
 */
export function startRecordsStationDefaultSet(
  metadata: Record<string, unknown> | undefined,
): boolean {
  if (
    parseStationSessionToolsRecord(
      metadata?.[STATION_SESSION_TOOLS_METADATA_KEY],
    )?.tools !== 'orchestration'
  )
    return false;
  const slug = metadata?.agentSlug;
  return !(typeof slug === 'string' && isStationAgentIdentity(slug));
}

/** Exact recorded identity/scope for a separately issued external-client lease. */
export function stationControlExternalClientRecordBinding(
  record: StationControlCallerRecord | undefined,
): string | undefined {
  if (
    record?.principal?.source !== 'session-owner' ||
    !record.principal.id ||
    record.projectIdSource !== 'session-record' ||
    !record.localProjectId ||
    !record.projectSlug ||
    !record.conversationId
  )
    return undefined;
  return createHash('sha256')
    .update(
      JSON.stringify([
        record.principal.id,
        record.principal.source,
        record.localProjectId,
        record.projectIdSource,
        record.projectSlug,
        record.conversationId,
      ]),
    )
    .digest('hex');
}

/** Reads the server's own records for a verified session. */
export type StationControlCallerRecordResolver = (
  sessionId: string,
) => StationControlCallerRecord | undefined;

/**
 * The server records the caller resolver reads, as the production
 * composition supplies them. Exported (rather than an inline closure in
 * `runtime-routes.ts`) so a test can drive the real derivation.
 */
export interface StationControlCallerRecordSources {
  /** Ownership-record principal (`OrchestrationService.resolveSessionActingPrincipal`). */
  actingPrincipal(sessionId: string): SessionActingPrincipal | undefined;
  delegatedAppearanceOwner?(sessionId: string): string | undefined;
  /** `OrchestrationService.stationControlOwnTaskGrant`. */
  ownTaskGrant?(sessionId: string): string | undefined;
  /** RD-1: `OrchestrationService.isTurnNarrowed`. Absent, never narrowed. */
  turnNarrowed?(sessionId: string): boolean;
  /**
   * The metadata the session STARTED with (its first `session.started`).
   * Never the latest `session.configured`: engines publish sparse later
   * configured events that drop the project binding.
   */
  startedMetadata(sessionId: string): Record<string, unknown> | undefined;
  /** `ProjectConfig.id` for a local slug, or undefined when there is none. */
  localProjectId(slug: string): string | undefined;
  conversationId(sessionId: string): string | undefined;
  coordinatorOwner?(conversationId: string): string | undefined;
}

/**
 * Builds the production record resolver. It reads one session's own FIRST
 * start metadata (a keyed lookup, not a scan of every session) for its
 * project binding, preferring the delegation-scoped slug the way
 * `resolveSessionProjectSlug` does.
 *
 * `localProjectId` comes from the id Station recorded at session start
 * (`SESSION_LOCAL_PROJECT_ID_METADATA_KEY`, `projectIdSource:
 * 'session-record'`). A session that predates that stamp falls back to
 * looking its slug up now (`projectIdSource: 'slug-lookup'`). The fallback
 * is wrong when a slug has been reused by a different project since, so
 * anything that grants Project authority must refuse `slug-lookup`. A start
 * that recorded `localProjectIdRefused` gets no id at all.
 */
export function createStationControlCallerRecordResolver(
  sources: StationControlCallerRecordSources,
): StationControlCallerRecordResolver {
  return (sessionId) => {
    // #2377 slice D: a request run (an invoke endpoint, a raw tool call)
    // acts for the principal Station resolved for its authenticated request.
    // It has no session records: no Project, no conversation.
    const run = stationControlRequestRun(sessionId);
    if (run)
      return {
        principal: {
          id: run.principalId,
          source: 'session-owner' as const,
          // RD-1: as for a session, only the operator's run narrows.
          ...(run.narrowed && isOperatorPrincipal(run.principalId)
            ? { narrowed: true as const }
            : {}),
        },
      };
    const acting = sources.actingPrincipal(sessionId);
    // RD-1: the operator's work running now was sent from a device without
    // owner standing. Another person's session is held to their own roles
    // already, so only the operator's narrows.
    const principal =
      acting &&
      !acting.narrowed &&
      isOperatorPrincipal(acting.id) &&
      sources.turnNarrowed?.(sessionId) === true
        ? { ...acting, narrowed: true as const }
        : acting;
    const appearanceOwnerId = sources.delegatedAppearanceOwner?.(sessionId);
    // Only for a Session that acts for no one: a principal needs no grant.
    const ownTaskId = principal ? undefined : sources.ownTaskGrant?.(sessionId);
    const metadata = sources.startedMetadata(sessionId);
    const delegation = metadata?.delegation as
      | { projectSlug?: unknown }
      | undefined;
    const rawSlug =
      typeof delegation?.projectSlug === 'string' && delegation.projectSlug
        ? delegation.projectSlug
        : metadata?.projectSlug;
    const projectSlug =
      typeof rawSlug === 'string' && rawSlug ? rawSlug : undefined;
    const recordedId = metadata?.[SESSION_LOCAL_PROJECT_ID_METADATA_KEY];
    const recorded =
      typeof recordedId === 'string' && recordedId ? recordedId : undefined;
    // S2: a start that refused the stamp is not a pre-stamp session, so it
    // never gets the slug-lookup fallback.
    const refused =
      metadata?.[SESSION_LOCAL_PROJECT_ID_REFUSED_METADATA_KEY] === true;
    const looked =
      !recorded && !refused && projectSlug
        ? sources.localProjectId(projectSlug)
        : undefined;
    const localProjectId = recorded ?? looked;
    const conversationId = sources.conversationId(sessionId);
    return {
      ...(principal ? { principal } : {}),
      ...(appearanceOwnerId ? { appearanceOwnerId } : {}),
      ...(ownTaskId ? { ownTaskId } : {}),
      ...(localProjectId
        ? {
            localProjectId,
            projectIdSource: recorded
              ? ('session-record' as const)
              : ('slug-lookup' as const),
          }
        : {}),
      ...(projectSlug ? { projectSlug } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...(startRecordsStationDefaultSet(metadata)
        ? { stationDefaultSet: true as const }
        : {}),
      ...(sources.coordinatorOwner && principal
        ? {
            coordinatorCurrent: () =>
              sources.coordinatorOwner?.(conversationId ?? sessionId) ===
              principal.id,
          }
        : {}),
    };
  };
}

/**
 * The production record sources, from the runtime's own services. One
 * composition shared by `runtime-routes.ts` (REST + HTTP MCP) and
 * `station-runtime.ts` (in-process Claude), so the two cannot derive the
 * principal or project differently.
 */
export function stationControlCallerRecordSources(runtime: {
  // RD-1: `isTurnNarrowed` is required, so every composition passes the
  // turn's standing; left out, an agent would act with full standing.
  orchestrationService: Pick<
    OrchestrationService,
    | 'resolveSessionActingPrincipal'
    | 'firstStartedMetadataOfThread'
    | 'isTurnNarrowed'
  > &
    Partial<
      Pick<
        OrchestrationService,
        'delegatedAppearanceOwner' | 'stationControlOwnTaskGrant'
      >
    >;
  eventStore?: {
    conversationForSession(
      sessionId: string,
    ): { readonly conversationId: string } | undefined;
    coordinatorStore?(): {
      designationForConversation(
        id: string,
      ): { actor: { userId: string } } | undefined;
    };
  };
  getProject(slug: string): { readonly id: string };
  /** The `coordinator-session` preview: off, no coordinator credential is honored. */
  coordinatorEnabled(): boolean;
}): StationControlCallerRecordSources {
  return {
    actingPrincipal: (sessionId) =>
      runtime.orchestrationService.resolveSessionActingPrincipal(sessionId),
    ownTaskGrant: (sessionId) =>
      runtime.orchestrationService.stationControlOwnTaskGrant?.(sessionId),
    turnNarrowed: (sessionId) =>
      runtime.orchestrationService.isTurnNarrowed(sessionId),
    delegatedAppearanceOwner: (sessionId) =>
      runtime.orchestrationService.delegatedAppearanceOwner?.(sessionId),
    startedMetadata: (sessionId) =>
      runtime.orchestrationService.firstStartedMetadataOfThread(sessionId),
    localProjectId: (slug) => {
      try {
        const id = runtime.getProject(slug).id;
        return typeof id === 'string' && id ? id : undefined;
      } catch {
        // A slug with no project (renamed or deleted) has no local id.
        return undefined;
      }
    },
    conversationId: (sessionId) =>
      runtime.eventStore?.conversationForSession(sessionId)?.conversationId,
    coordinatorOwner: (conversationId) =>
      runtime.coordinatorEnabled()
        ? runtime.eventStore
            ?.coordinatorStore?.()
            .designationForConversation(conversationId)?.actor.userId
        : undefined,
  };
}

/** Internal only: the public caller plus the token's tenant, for checks. */
export interface VerifiedStationControlCaller {
  readonly caller: StationControlCaller;
  readonly tenant?: TenantExecutionContext;
}

/**
 * The caller a live token names, or `null` for a missing, unknown, revoked
 * or expired token. A record lookup that throws also yields `null`: a caller
 * with its project silently missing would read as "no project" to a tool
 * that scopes by project. So does a token whose channel has no assurance.
 */
function resolveVerifiedStationControlCaller(
  token: string | undefined | null,
  resolveRecord?: StationControlCallerRecordResolver,
): VerifiedStationControlCaller | null {
  const verified = verifyStationControlMcpTokenEntry(token);
  if (
    !verified ||
    (verified.serverId !== 'station-control' &&
      verified.serverId !== 'codex-tools' &&
      verified.serverId !== 'codex-control' &&
      verified.serverId !== 'station-knowledge' &&
      verified.serverId !== 'coordinator-control' &&
      verified.serverId !== 'coordinator-knowledge')
  )
    return null;
  let record: StationControlCallerRecord | undefined;
  let assurance: StationControlCaller['assurance'];
  try {
    assurance = stationControlTokenAssurance(verified.channel);
    record = resolveRecord?.(verified.sessionId);
    if (
      (verified.serverId === 'coordinator-control' ||
        verified.serverId === 'coordinator-knowledge') &&
      record?.coordinatorCurrent?.() !== true
    )
      return null;
  } catch {
    return null;
  }
  if (
    verified.callerRecordBinding &&
    stationControlExternalClientRecordBinding(record) !==
      verified.callerRecordBinding
  )
    return null;
  const caller: StationControlCaller = Object.freeze({
    sessionId: verified.sessionId,
    assurance,
    ...(record?.appearanceOwnerId &&
    assurance !== 'bearer-exposed' &&
    !verified.callerRecordBinding
      ? { appearanceOwnerId: record.appearanceOwnerId }
      : {}),
    ...(record?.ownTaskId && !record.principal
      ? { ownTaskId: record.ownTaskId }
      : {}),
    ...(record?.principal
      ? {
          principal: stationControlCallerPrincipal(
            record.principal.id,
            record.principal.source,
            record.principal.narrowed === true,
          ),
        }
      : {}),
    ...(typeof record?.localProjectId === 'string' && record.localProjectId
      ? {
          localProjectId: record.localProjectId,
          projectIdSource: record.projectIdSource ?? 'slug-lookup',
        }
      : {}),
    ...(typeof record?.projectSlug === 'string' && record.projectSlug
      ? { projectSlug: record.projectSlug }
      : {}),
    ...(typeof record?.conversationId === 'string' && record.conversationId
      ? { conversationId: record.conversationId }
      : {}),
    // #6067: a coordinator's credential is the designation's, not the
    // default set, even on a conversation that started with the default.
    ...(record?.stationDefaultSet === true &&
    verified.serverId !== 'coordinator-control' &&
    verified.serverId !== 'coordinator-knowledge'
      ? { defaultSet: true as const }
      : {}),
  });
  return {
    caller,
    ...(verified.tenantExecutionContext
      ? { tenant: verified.tenantExecutionContext }
      : {}),
  };
}

/** The public caller for a token (in-process tool callbacks). */
export function resolveStationControlCallerFromToken(
  token: string | undefined | null,
  resolveRecord?: StationControlCallerRecordResolver,
): StationControlCaller | null {
  return (
    resolveVerifiedStationControlCaller(token, resolveRecord)?.caller ?? null
  );
}

/**
 * The verified caller of a REST request made by a station-control tool, or
 * `null`.
 *
 * Three conditions, all required:
 *  1. The runtime security boundary accepted the request as Station's own
 *     internal caller (per-boot internal token from a direct loopback peer).
 *     A paired device or operator credential never acquires a caller by
 *     adding the header.
 *  2. The forwarded credential verifies against the live token registry, so
 *     a forged, revoked or expired value yields nothing.
 *  3. The request's tenant header names the same tenant the token was
 *     minted for (both absent on a personal host).
 *
 * Check `caller.assurance` before trusting it as "this session": a
 * `bearer-exposed` credential may have been copied by another process.
 */
export function resolveStationControlCallerForRequest(
  request: Request,
  resolveRecord?: StationControlCallerRecordResolver,
): StationControlCaller | null {
  if (getRuntimeAuthenticatedRequestPrincipal(request)?.kind !== 'internal')
    return null;
  const token = request.headers.get(STATION_CONTROL_CALLER_TOKEN_HEADER);
  if (!token) return null;
  const entry = verifyStationControlMcpTokenEntry(token);
  if (
    entry?.serverId === 'codex-tools' &&
    !codexToolRequestIsBound(request, token)
  )
    return null;
  const verified = resolveVerifiedStationControlCaller(token, resolveRecord);
  if (!verified) return null;
  const requestTenant =
    request.headers.get(INTERNAL_TENANT_HEADER) || undefined;
  if ((verified.tenant?.tenantId ?? undefined) !== requestTenant) return null;
  return verified.caller;
}

/**
 * Whether a REST request declares itself a station-control agent tool call.
 * Personal-mode Station's UI and a station-control child both authenticate
 * as the same internal principal (`human:local:operator`), so the principal
 * cannot answer this.
 *
 * True when the request carries a caller credential (valid or not) or the
 * origin marker Station's tool code sets. Both are declarations: presence
 * may only RESTRICT (treat the request as an agent's). ABSENCE PROVES
 * NOTHING. An agent with a shell can read the internal token from a stdio
 * child's env or argv and call the API without either header, so `false`
 * is not "human", and this must never gate a human-only action.
 *
 * Use {@link resolveStationControlCallerForRequest} for WHO: an
 * agent-originated request with a `null` caller is an agent Station cannot
 * attribute to a session (a stray child or a copied token), and must be
 * treated as such.
 */
export function isAgentOriginatedRequest(request: Request): boolean {
  return (
    request.headers.has(STATION_CONTROL_CALLER_TOKEN_HEADER) ||
    request.headers.get(STATION_CONTROL_ORIGIN_HEADER) ===
      STATION_CONTROL_ORIGIN_AGENT_TOOL
  );
}

/**
 * Station #90 lane D, security review B2 / D1 / D3: the production
 * `resolveAgentDispatchActor` for the orchestration dispatch routes
 * (`routes/orchestration/orchestration.ts` `resolveDispatchActor`).
 *
 * Keyed on the authenticated principal, not on headers: every request the
 * runtime boundary accepted as Station's internal principal (the per-boot
 * internal token) is agent-capable, whether or not it carries the origin
 * marker, because any holder of that token can omit the marker.
 *
 * - `verified` only for a `bound` caller (the in-process channel) whose
 *   acting principal is an authenticated session owner. A
 *   `delegated-custody` or `bearer-exposed` token may have been copied, so
 *   it never launders its session's owner into a child.
 * - `unattributed` for every other internal request: no caller, a forged,
 *   revoked or copied-channel credential, or an inferred principal.
 * - `undefined` (ordinary resolution) for a non-internal principal: an
 *   operator or device credential is its own attributable caller.
 */
export function createAgentDispatchActorResolver(
  resolveRecord?: StationControlCallerRecordResolver,
): (request: Request) =>
  | {
      readonly kind: 'verified';
      readonly principalId: string;
      /** RD-1: the caller's own turn was sent without owner standing. */
      readonly narrowed?: true;
    }
  | { readonly kind: 'unattributed' }
  | undefined {
  return (request) => {
    if (getRuntimeAuthenticatedRequestPrincipal(request)?.kind !== 'internal')
      return undefined;
    const caller = resolveStationControlCallerForRequest(
      request,
      resolveRecord,
    );
    // #6067: a chat's default tools never start work that acts for the
    // person. Every child of such a caller is agent-started.
    // RD-1: a caller whose turn was sent without owner standing still acts
    // for its owner, and so does its child, narrowed for the child's life.
    return caller?.assurance === 'bound' &&
      caller.defaultSet !== true &&
      callerActsForRecordedOwner(caller.principal)
      ? {
          kind: 'verified',
          principalId: caller.principal.id,
          ...(caller.principal.narrowed ? { narrowed: true as const } : {}),
        }
      : { kind: 'unattributed' };
  };
}
