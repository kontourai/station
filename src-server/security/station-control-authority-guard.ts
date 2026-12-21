/**
 * #2377 slice A: the central station-control authority guard.
 *
 * Every request the runtime auth boundary (`runtime-http.ts`) stamped
 * `kind:'internal'` — the per-boot internal token, presented from a direct
 * loopback socket with the `local` proxy marker — resolved to the Station
 * operator, whoever sent it. That is every station-control tool call
 * (in-process HTTP MCP, in-process Claude, Station's own engine in-process),
 * so every agent reached Station as the operator. This guard runs right after that
 * boundary and before any route, and decides internal requests from the
 * station-control authority table (`tools/station-control-policy.ts`) and the
 * VERIFIED caller the request forwards (`resolveStationControlCallerForRequest`):
 *
 * - a route no tool reaches is refused (`station_control_route_unmapped`),
 *   so a new route cannot become agent-reachable by default;
 * - a caller-less request is refused (decision 4, slice D: Station's own
 *   engine now calls as its session, so only a copied internal token or a
 *   stray child is caller-less);
 * - assurance, the operator role, a recorded owner for principal-scoped
 *   actions, and person-only actions follow the table.
 *
 * Slice B (decision 2): it also records who each internal request acts for
 * (`station-control-request-authority.ts`) and withdraws the internal
 * token's home-possession from every tool call except a bound operator's
 * (`withdrawInternalHomePossession`). The orchestration principal resolver
 * then answers with the calling session's recorded owner, so every session,
 * conversation, Project and plugin read reads as that person, and no
 * locality-keyed operator gate (unredacted logs, the Project operator check)
 * reads an agent as the operator in person.
 *
 * Who it never sees: the operator's UI and every paired device authenticate
 * with their own credential and are stamped `kind:'credential'` (the CLI's UI
 * proxy strips any client-sent internal token and marks its hop `remote`), so
 * this guard passes them through untouched.
 *
 * Two classes of internal request are not station-control tool calls and are
 * let through before the table:
 *
 * 1. Station's own server code calling its own API from inside an explicit
 *    server scope (`runAsStationServer`), identified by the in-memory
 *    server-self attestation (`INTERNAL_SERVER_SELF_HEADER`), which no child
 *    process or stolen token holds. Slice C: dispatch route handlers run in
 *    that scope, so their loopback hops (SSH connect, peer credential, Agent
 *    and Connection reads) pass here; dispatch must be enforced at the
 *    dispatch route, not at those leaves.
 * 2. {@link STATION_CONTROL_GUARD_CARVE_OUTS}, by exact method and path.
 */
import type { MiddlewareHandler } from 'hono';
import { PrincipalUnresolvedError } from '../services/identity/principal-resolver.js';
import { DELEGATED_RESULT_TOOLS } from '../services/plugins/untrusted-content-policy.js';
import {
  authorizeStationControlRequest,
  matchStationControlRoute,
  restrictedNetworkRouteWithheld,
  SCOPED_THREAD_COMMAND_FIELD,
  type StationControlDispatchTarget,
  type StationControlRefusal,
  stationControlRefusal,
  stationControlRefusalBody,
  stationControlRouteReturnsNoDelegatedResult,
  stationControlToolPolicy,
} from '../tools/station-control-policy.js';
import type { StationControlCaller } from '../tools/station-control-shared.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  withdrawInternalHomePossession,
} from './runtime-request-security.js';
import {
  bindStationControlRequestAuthority,
  bindStationControlRequestCurrent,
} from './station-control-request-authority.js';
import {
  enableStationServerSelfAttestation,
  INTERNAL_SERVER_SELF_HEADER,
  isStationServerSelfAttestation,
} from './station-server-scope.js';

/**
 * Internal requests that reach Station without a station-control caller and
 * are not Station's server code, carved out by exact method and path.
 *
 * Why a path carve-out is acceptable, and only for these: `GET
 * /api/system/identity` and `GET /api/system/instance` are the CLI's
 * readiness probes (`packages/cli/src/commands/lifecycle.ts`: the start-up
 * wait, the UI server's live-ready probe, the consent-listener report). They
 * run in another process (the CLI, the UI server) before any session exists,
 * so they can hold neither a caller nor the server-self attestation, and both
 * are reads that return this instance's own identity and listener state.
 *
 * The Station agent relay (`POST /api/agents/:id/chat`) is NOT carved out: it
 * is in-process server code and carries the server-self attestation
 * (`station-agent-adapter.ts`), so a bare internal token on that path is
 * refused.
 *
 * A carve-out is a hole the internal token opens for anyone holding it, so the
 * list is exact (no prefixes) and pinned by test.
 */
export const STATION_CONTROL_GUARD_CARVE_OUTS: readonly {
  readonly method: 'GET';
  readonly pattern: RegExp;
  readonly reason: string;
}[] = [
  {
    method: 'GET',
    pattern: /^\/api\/system\/identity$/,
    reason: 'CLI and UI-server readiness probe',
  },
  {
    method: 'GET',
    pattern: /^\/api\/system\/instance$/,
    reason: 'CLI consent-listener readiness report',
  },
];

function isCarvedOut(method: string, path: string): boolean {
  const normalized = method.toUpperCase() === 'HEAD' ? 'GET' : method;
  return STATION_CONTROL_GUARD_CARVE_OUTS.some(
    (carveOut) => carveOut.method === normalized && carveOut.pattern.test(path),
  );
}

export interface StationControlAuthorityGuardOptions {
  /** Re-derives the verified caller from the forwarded credential. */
  resolveCaller(request: Request): StationControlCaller | null;
  /** Whether a principal is the Station operator (personal host). */
  isOperatorPrincipal(principalId: string): boolean;
  /**
   * Whether editing `jobName` with `changes` would change what a job that
   * holds unattended grants runs. Absent: assume it would (fail closed).
   * Must fail closed itself when the grant store cannot be read.
   */
  retargetsGrantedJob?(
    jobName: string,
    changes: Record<string, unknown>,
  ): boolean | Promise<boolean>;
  /**
   * For the `thread-commands-stay-in-scope` rule: the server's records for
   * a thread a scoped command (`SCOPED_THREAD_COMMAND_FIELD`) names (owner, session-record
   * Project, whether it runs `host`). Absent, throwing or answering nothing:
   * the command is refused (fail closed).
   */
  commandThread?(threadId: string): StationControlDispatchTarget | undefined;
  /**
   * For the `wake-up-stays-in-own-conversation` rule: the conversation a
   * recorded wake-up belongs to. Absent, throwing or answering nothing: a
   * cancel naming it is refused (fail closed).
   */
  wakeUpConversation?(wakeUpId: string): string | undefined;
  /**
   * #3483: for a call by a tool that sends or changes things, the reason it
   * may not run because its conversation read untrusted content, or
   * `undefined` when it may. Absent: no untrusted-content gate. A throw
   * refuses.
   */
  untrustedContentGate?(input: {
    conversationIds: readonly (string | undefined)[];
    toolNames: readonly string[];
  }): Promise<string | undefined>;
  /**
   * #4828: an admitted call by a tool that returns a delegated child's
   * output (`DELEGATED_RESULT_TOOLS`), with every id the caller's
   * conversation is known by. A child that read untrusted content marks the
   * caller then. Absent: nothing is carried. A throw is ignored.
   */
  delegatedResultRead?(conversationIds: readonly (string | undefined)[]): void;
  /**
   * #4769: whether a session's latest start ran with a restricted network.
   * Such a caller is refused every route whose tools are all withheld from
   * restricted sessions (`restrictedNetworkRouteWithheld`). Absent: no
   * session is restricted. A throw refuses.
   */
  networkRestrictedSession?(sessionId: string): boolean;
  /** Called once per refusal, for the operator's logs. */
  onRefusal?(
    refusal: StationControlRefusal,
    method: string,
    path: string,
  ): void;
}

const AUTHORITY_BODY_MAX_BYTES = 1_048_576;

async function requestBody(
  request: Request,
): Promise<
  { status: 'ok'; body: unknown } | { status: 'too-large' | 'invalid' }
> {
  if (!request.body) return { status: 'ok', body: undefined };
  const declared = request.headers.get('content-length');
  if (
    declared !== null &&
    (!/^\d+$/.test(declared) || Number(declared) > AUTHORITY_BODY_MAX_BYTES)
  ) {
    await request.body.cancel().catch(() => {});
    return { status: 'too-large' };
  }
  const reader = request.clone().body!.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  async function refuse(status: 'too-large' | 'invalid') {
    // A clone is a tee: either cancellation alone can wait for the other
    // branch. Cancel both before awaiting either, and never reach the leaf.
    const cloneCancellation = reader.cancel().catch(() => {});
    const originalCancellation = request.body!.cancel().catch(() => {});
    await Promise.all([cloneCancellation, originalCancellation]);
    return { status };
  }
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > AUTHORITY_BODY_MAX_BYTES) return await refuse('too-large');
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    if (bytes === 0) return { status: 'ok', body: undefined };
    try {
      return { status: 'ok', body: JSON.parse(text) };
    } catch {
      return await refuse('invalid');
    }
  } catch {
    return await refuse('invalid');
  } finally {
    reader.releaseLock();
  }
}

function needsBody(method: string, path: string): boolean {
  const match = matchStationControlRoute(method, path);
  return (
    !!match &&
    (match.rules.length > 0 ||
      match.policies.some(
        (policy) => policy.personOnly === 'when-trust-all-tools',
      ))
  );
}

/**
 * Job fields that decide what a scheduled job runs. `monitor` counts: its
 * `agentId`, `projectId` and `target` choose the work a monitor dispatch runs
 * under the job's scheduled-job principal (and so the job's grants).
 */
const JOB_TARGET_FIELDS = [
  'prompt',
  'agent',
  'provider',
  'monitor',
  // Where its runs land, and so whose conversation the grants act in.
  'target',
] as const;

/**
 * The fields of an edit body that could change what a job runs; the grant
 * check compares them with the job itself.
 */
function jobTargetChanges(
  body: unknown,
): Partial<Record<(typeof JOB_TARGET_FIELDS)[number], unknown>> {
  if (!body || typeof body !== 'object') return {};
  const record = body as Record<string, unknown>;
  return Object.fromEntries(
    JOB_TARGET_FIELDS.filter((field) => record[field] !== undefined).map(
      (field) => [field, record[field]],
    ),
  );
}

async function retargetsGrantedJob(
  options: StationControlAuthorityGuardOptions,
  method: string,
  path: string,
  body: unknown,
): Promise<boolean> {
  if (
    !matchStationControlRoute(method, path)?.rules.includes(
      'retarget-of-granted-job-is-person-only',
    )
  )
    return false;
  const changes = jobTargetChanges(body);
  if (Object.keys(changes).length === 0) return false;
  // The leaf is `PUT /scheduler/jobs/:target`.
  const jobName = decodeURIComponent(path.split('/').filter(Boolean)[2] ?? '');
  if (!options.retargetsGrantedJob) return true;
  try {
    return await options.retargetsGrantedJob(jobName, changes);
  } catch {
    return true;
  }
}

/**
 * For `thread-commands-stay-in-scope`: the server's records for the thread
 * a scoped command names. Read only for those commands on that leaf.
 */
function commandThread(
  options: StationControlAuthorityGuardOptions,
  method: string,
  path: string,
  body: unknown,
): StationControlDispatchTarget | undefined {
  const threadId = matchStationControlRoute(method, path)?.rules.includes(
    'thread-commands-stay-in-scope',
  )
    ? scopedCommandThreadId(body)
    : undefined;
  if (threadId === undefined) return undefined;
  try {
    return options.commandThread?.(threadId);
  } catch {
    return undefined;
  }
}

/**
 * For `wake-up-stays-in-own-conversation`: the conversation the request
 * names. A cancel (`DELETE .../wake-ups/:wakeUpId`) names the wake-up's
 * recorded conversation, or `null` when Station cannot find it; a schedule
 * names its body's `conversationId` when it carries one.
 */
function wakeUpConversationId(
  options: StationControlAuthorityGuardOptions,
  method: string,
  path: string,
  body: unknown,
): string | null | undefined {
  if (
    !matchStationControlRoute(method, path)?.rules.includes(
      'wake-up-stays-in-own-conversation',
    )
  )
    return undefined;
  if (method.toUpperCase() === 'DELETE') {
    // A malformed escape names nothing: refused like an unknown id.
    try {
      const wakeUpId = decodeURIComponent(
        path.split('/').filter(Boolean).at(-1) ?? '',
      );
      return options.wakeUpConversation?.(wakeUpId) ?? null;
    } catch {
      return null;
    }
  }
  if (!body || typeof body !== 'object') return undefined;
  const named = (body as { conversationId?: unknown }).conversationId;
  // A non-string value names nothing the guard can compare; the route's
  // strict body schema refuses it.
  return typeof named === 'string' ? named : undefined;
}

/**
 * For `automation-target-stays-in-own-conversation`: the conversation a job
 * body's `target` names, `null` for a target that names no conversation an
 * agent may use (a dedicated one, or an unreadable shape), or `undefined`
 * when the body sets no target (`null` removes one, which runs nowhere).
 */
function automationTargetConversationId(
  method: string,
  path: string,
  body: unknown,
): string | null | undefined {
  if (
    !matchStationControlRoute(method, path)?.rules.includes(
      'automation-target-stays-in-own-conversation',
    )
  )
    return undefined;
  if (!body || typeof body !== 'object') return undefined;
  const target = (body as { target?: unknown }).target;
  if (target === undefined || target === null) return undefined;
  const record = target as { kind?: unknown; conversationId?: unknown };
  return record.kind === 'conversation' &&
    typeof record.conversationId === 'string'
    ? record.conversationId
    : null;
}

/**
 * #3483: the tools that reach this leaf and are not read-only. A leaf with
 * none (every tool that reaches it reads) is not gated.
 */
function untrustedContentGatedTools(method: string, path: string): string[] {
  const match = matchStationControlRoute(method, path);
  if (!match) return [];
  return match.owners.filter((owner) => {
    const policy = stationControlToolPolicy(owner);
    return policy !== undefined && policy.toolClass !== 'read-only';
  });
}

/** The thread a scoped command's body names, if it is one. */
function scopedCommandThreadId(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const record = body as Record<string, unknown>;
  const type = record.type;
  if (
    typeof type !== 'string' ||
    !Object.hasOwn(SCOPED_THREAD_COMMAND_FIELD, type)
  )
    return undefined;
  const threadId = record[SCOPED_THREAD_COMMAND_FIELD[type]!];
  return typeof threadId === 'string' ? threadId : undefined;
}

/**
 * The guard middleware. Register it immediately after `configureRuntimeHttp`
 * (and before any route), so it sees the principal the boundary bound and
 * every route sits behind it. Creating it also mints the server-self
 * attestation for this process.
 */
export function createStationControlAuthorityGuard(
  options: StationControlAuthorityGuardOptions,
): MiddlewareHandler {
  enableStationServerSelfAttestation();
  return async (c, next) => {
    const request = c.req.raw;
    if (getRuntimeAuthenticatedRequestPrincipal(request)?.kind !== 'internal')
      return next();
    const method = c.req.method;
    const path = c.req.path;
    if (
      isStationServerSelfAttestation(
        request.headers.get(INTERNAL_SERVER_SELF_HEADER),
      ) ||
      isCarvedOut(method, path)
    ) {
      bindStationControlRequestAuthority(request, { kind: 'server' });
      return next();
    }
    const caller = options.resolveCaller(request);
    const boundOperator =
      caller?.assurance === 'bound' &&
      caller.principal?.elevationEligible === true &&
      options.isOperatorPrincipal(caller.principal.id);
    // Slice B: a tool call reads as its session's owner. Record who that is
    // for the principal resolver and the read routes, and withdraw the
    // internal token's home-possession unless the caller is a bound operator,
    // so no locality-keyed operator gate (unredacted logs, Project operator
    // checks) reads an agent as the operator in person.
    bindStationControlRequestAuthority(
      request,
      caller
        ? { kind: 'caller', caller, boundOperator }
        : { kind: 'caller-less' },
    );
    if (!boundOperator) withdrawInternalHomePossession(request);
    const bodyRead = needsBody(method, path)
      ? await requestBody(request)
      : { status: 'ok' as const, body: undefined };
    if (bodyRead.status !== 'ok')
      return c.json(
        {
          success: false,
          code: 'station_control_request_body_refused',
          error:
            bodyRead.status === 'too-large'
              ? 'Request body exceeds the authority inspection limit.'
              : 'Request body is invalid.',
        },
        bodyRead.status === 'too-large' ? 413 : 400,
      );
    const body = bodyRead.body;
    const refusal = authorizeStationControlRequest(method, path, {
      caller,
      isOperatorPrincipal: options.isOperatorPrincipal,
      body,
      retargetsGrantedJob: await retargetsGrantedJob(
        options,
        method,
        path,
        body,
      ),
      commandThread: commandThread(options, method, path, body),
      wakeUpConversationId: wakeUpConversationId(options, method, path, body),
      automationTargetConversationId: automationTargetConversationId(
        method,
        path,
        body,
      ),
    });
    if (
      !refusal &&
      caller &&
      options.networkRestrictedSession &&
      restrictedNetworkRouteWithheld(method, path)
    ) {
      // Fail closed: a reader that throws refuses this call, also for a
      // session that started unrestricted. Only routes whose tools are all
      // withheld reach here, and the caller resolver above already read the
      // same store, so a broken store has normally failed before this.
      let restricted = true;
      try {
        restricted = options.networkRestrictedSession(caller.sessionId);
      } catch {
        // Unknown: refused.
      }
      if (restricted) {
        const withheld = stationControlRefusal(
          'station_control_network_restricted',
        );
        options.onRefusal?.(withheld, method, path);
        return c.json(stationControlRefusalBody(withheld), 403);
      }
    }
    if (!refusal && caller && options.untrustedContentGate) {
      const toolNames = untrustedContentGatedTools(method, path);
      if (toolNames.length > 0) {
        let reason: string | undefined;
        try {
          reason = await options.untrustedContentGate({
            conversationIds: [caller.conversationId, caller.sessionId],
            toolNames,
          });
        } catch {
          reason =
            "Station could not check this tool's untrusted-content permission.";
        }
        if (reason)
          return c.json(
            {
              success: false,
              code: 'station_control_untrusted_content',
              error: reason,
            },
            403,
          );
      }
    }
    if (!refusal && caller && options.delegatedResultRead) {
      const owners = matchStationControlRoute(method, path)?.owners ?? [];
      // #4853: only a leaf that can return a child's output carries its
      // read; the catalog reads the dispatch tools share return none.
      if (
        owners.some((owner) => DELEGATED_RESULT_TOOLS.has(owner)) &&
        !stationControlRouteReturnsNoDelegatedResult(method, path)
      )
        try {
          options.delegatedResultRead([
            caller.conversationId,
            caller.sessionId,
          ]);
        } catch {
          // Carrying the mark is best effort; the call itself is unaffected.
        }
    }
    if (!refusal) {
      if (
        (method === 'GET' && path === '/api/diagnostics/logs') ||
        // #6294: the storage route requires a current bound operator too.
        (method === 'GET' && path === '/api/diagnostics/storage') ||
        (method === 'POST' && path === '/api/orchestration/delegations') ||
        (method === 'POST' &&
          path === '/api/orchestration/commands' &&
          (body as { type?: unknown } | undefined)?.type === 'steerChildWork')
      ) {
        const original = JSON.stringify(caller);
        bindStationControlRequestCurrent(request, () => {
          try {
            const fresh = options.resolveCaller(request);
            return (
              fresh !== null &&
              JSON.stringify(fresh) === original &&
              !authorizeStationControlRequest(method, path, {
                caller: fresh,
                isOperatorPrincipal: options.isOperatorPrincipal,
                body,
                commandThread: commandThread(options, method, path, body),
              })
            );
          } catch {
            return false;
          }
        });
      }
      await next();
      // Slice B: a request that acts for no principal (caller-less, or a
      // session with no recorded owner) may still reach a leaf whose route
      // resolves the request principal (a dispatch read such as
      // `GET /api/orchestration/sessions/read-model`). That resolution
      // throws `PrincipalUnresolvedError`, which the app's error handler
      // would answer as an internal error. Answer it with the typed refusal
      // instead: it is a statement about the caller, not a server fault.
      if (c.error instanceof PrincipalUnresolvedError) {
        const typed = stationControlRefusal(
          caller
            ? 'station_control_role_required'
            : 'station_control_caller_required',
        );
        options.onRefusal?.(typed, method, path);
        c.res = new Response(JSON.stringify(stationControlRefusalBody(typed)), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
      return;
    }
    options.onRefusal?.(refusal, method, path);
    return c.json(stationControlRefusalBody(refusal), 403);
  };
}
