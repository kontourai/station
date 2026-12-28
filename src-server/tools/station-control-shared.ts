import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { TenantExecutionContext } from '@kontourai/station-contracts/tenancy';
import { DEFAULT_SERVER_PORT } from '@kontourai/station-shared/ports';
import { bindCodexToolRequest } from '../runtime/mcp/codex-bound-request.js';
import {
  outsideStationServerScope,
  stationServerScopeHeaders,
} from '../security/station-server-scope.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../utils/internal-api-token.js';
import {
  STATION_CONTROL_OUT_OF_SCOPE_REASONS,
  type StationControlOutOfScopeReason,
} from './station-control-policy.js';

let runtimeControlApiBase: string | undefined;
const executionContexts = new AsyncLocalStorage<TenantExecutionContext>();
const callerBindings = new AsyncLocalStorage<{
  binding: string;
  isCurrent: () => boolean;
}>();
const directToolRequests = new AsyncLocalStorage<{
  token: string;
  current: () => boolean;
  dispatch: (request: Request) => Promise<Response>;
}>();

export function withCodexDirectToolRequests<T>(
  context: {
    token: string;
    current: () => boolean;
    dispatch: (request: Request) => Promise<Response>;
  },
  operation: () => T,
): T {
  return directToolRequests.run(context, operation);
}
// A stdio child has no verified HTTP bearer. Its process is already created
// for one Station connection; this immutable random binding prevents two
// children from sharing a continuation capability. HTTP's verified token hash
// is installed in AsyncLocalStorage and always wins.
const stdioCallerBinding = randomBytes(32).toString('base64url');
export const INTERNAL_CONTROL_CALLER_BINDING_HEADER =
  'x-station-control-caller-binding';
/** Verified MCP transport identity only; never sourced from public tool input. */
export function withStationControlCallerBinding<T>(
  binding: string,
  operation: () => T,
  isCurrent: () => boolean = () => true,
): T {
  return callerBindings.run({ binding, isCurrent }, operation);
}
export function isStationControlCallerCurrent(): boolean {
  try {
    return callerBindings.getStore()?.isCurrent() ?? true;
  } catch {
    return false;
  }
}

/** Per-request carrier for in-process HTTP MCP; never a process-global tenant. */
export function withStationControlExecutionContext<T>(
  context: TenantExecutionContext | undefined,
  operation: () => T,
): T {
  return context === undefined
    ? operation()
    : executionContexts.run(context, operation);
}

/**
 * Station #90 lane D (station #122): the VERIFIED identity of the agent
 * session calling a station-control tool.
 *
 * Nothing here narrows what an existing tool may do; it makes the caller
 * AVAILABLE, derived from a server-minted per-session credential and never
 * from tool input. A `sessionId` (or any identity) in a tool's arguments is
 * not authority and no code path below reads one.
 *
 * `assurance` says how far that credential can be trusted to mean "this
 * session", from the channel it was minted for (`station-control-mcp-token.ts`
 * `stationControlTokenAssurance`): `bound` credentials never leave Station's
 * process; `delegated-custody` ones were handed to a third-party agent app
 * whose handling Station cannot prove; `bearer-exposed` ones sit in a
 * spawned process's argv or env, so a same-user process can copy them.
 * Browser and other session-scoped tools accept only `bound`.
 *
 * Everything else (principal, project, conversation) comes from the server's
 * own records for the credential's session. Tenant context is never part of
 * this shape (`tenancy.ts`: it is never a public payload field); the REST side
 * checks it internally.
 */
export interface StationControlCaller {
  readonly sessionId: string;
  readonly assurance: StationControlCallerAssurance;
  /**
   * The principal the session acts for (D5). Read from the session's
   * ownership record, never from tool input or a request header. Absent when
   * the session acts for no attributable principal; a consumer that needs
   * one must fail closed.
   */
  readonly principal?: StationControlCallerPrincipal;
  /** A turn-scoped grant for reading and proposing personal appearance only. */
  readonly appearanceOwnerId?: string;
  /**
   * A turn-scoped grant to read and write this one Task only (#4511): a
   * person's typed turn in an automation Session they took over, which acts
   * for no one. It admits only tools marked `ownTask` in the policy table.
   */
  readonly ownTaskId?: string;
  /** Station-local project identity (`ProjectConfig.id`); membership keys on it. */
  readonly localProjectId?: string;
  /**
   * Present with `localProjectId`. `session-record`: stamped by Station when
   * the session started. `slug-lookup`: an older session's slug looked up
   * now, which is wrong if the slug was reused; refuse it for authority.
   */
  readonly projectIdSource?: 'session-record' | 'slug-lookup';
  /** Display only. Slugs are local and renameable; never key authority on one. */
  readonly projectSlug?: string;
  readonly conversationId?: string;
  /**
   * #6067: this credential carries Station's bounded default tools
   * (`STATION_DEFAULT_ORCHESTRATION_TOOLS`), not the Station Control server.
   * Derived from the session's own start record, never from the call. What
   * such a caller may read and where it may act is its owner's access, as
   * for any caller (`stationControlScopeRefusal`). What it may not do
   * silently is narrower: its children never act for the person
   * (`createAgentDispatchActorResolver`), it cannot hand work to an Agent
   * that holds Station Control, new work outside its own Project or folder
   * is not started without the person (`decideDefaultSetStart`),
   * and it settles only its own chat and the tasks it delegated.
   */
  readonly defaultSet?: true;
}

/**
 * Mirrors `StationControlCallerAssurance` in `station-control-mcp-token.ts`
 * (kept here so the stdio child bundle need not import the token registry).
 * Only `bound` may gate a session-attributable action.
 */
const STATION_CONTROL_CALLER_ASSURANCES = [
  'bound',
  'delegated-custody',
  'bearer-exposed',
] as const;
export type StationControlCallerAssurance =
  (typeof STATION_CONTROL_CALLER_ASSURANCES)[number];

/**
 * How the acting principal was derived (see `SessionActingPrincipal` in
 * `services/orchestration/session-authorization.ts`). Declared once here; the
 * session-authorization module derives its type from this list. The only
 * derivation is the session's recorded owner; a session with none acts for
 * no one, so there is no inferred source.
 */
const STATION_CONTROL_CALLER_PRINCIPAL_SOURCES = ['session-owner'] as const;
export type StationControlCallerPrincipalSource =
  (typeof STATION_CONTROL_CALLER_PRINCIPAL_SOURCES)[number];

export interface StationControlCallerPrincipal {
  readonly id: string;
  readonly source: StationControlCallerPrincipalSource;
  /**
   * True only for `session-owner`: an owner Station recorded from the
   * authenticated caller that started the session. That is today the only
   * source, but a consumer that elevates (a Project-role check for browser
   * tools) must still require this flag rather than assume it, so a future
   * inferred derivation cannot elevate by default.
   */
  readonly elevationEligible: boolean;
  /**
   * Owner decision RD-1: the work this session runs now was sent from a
   * paired device without owner standing (`OrchestrationService
   * .isTurnNarrowed`). The owner stays its owner (`source`), so what reads
   * and owns as the owner still does; nothing that elevates does, because
   * `elevationEligible` is false.
   */
  readonly narrowed?: true;
}

/** The one derivation of {@link StationControlCallerPrincipal.elevationEligible}. */
export function stationControlCallerPrincipal(
  id: string,
  source: StationControlCallerPrincipalSource,
  narrowed = false,
): StationControlCallerPrincipal {
  return Object.freeze({
    id,
    source,
    elevationEligible: source === 'session-owner' && !narrowed,
    ...(narrowed ? { narrowed: true as const } : {}),
  });
}

/** See `station-control-policy.ts`; re-exported for callers of this module. */
export { callerActsForRecordedOwner } from './station-control-policy.js';

/**
 * The header a station-control tool's REST call carries its caller
 * credential in. The value is the same per-session token the MCP transport
 * verified; Station's REST side re-verifies it
 * (`resolveStationControlCallerForRequest`), so the header is a credential,
 * not a claim.
 */
export const STATION_CONTROL_CALLER_TOKEN_HEADER =
  'x-station-control-caller-token';
/**
 * Marks every REST request Station's own station-control tool code makes
 * (`isAgentOriginatedRequest`). Station's UI and a pooled station-control
 * child both reach the API as the same internal principal, so without this
 * a route cannot tell an agent's tool call from the operator's own client.
 *
 * It is a declaration, not a proof. Its PRESENCE may only restrict (treat
 * the request as an agent's). Its ABSENCE proves nothing: any process that
 * holds the internal token (an agent with a shell can read it from a stdio
 * child's env or argv) can omit it. So it must never gate a human-only
 * action; those need a credential only a human client holds.
 */
export const STATION_CONTROL_ORIGIN_HEADER = 'x-station-control-origin';
export const STATION_CONTROL_ORIGIN_AGENT_TOOL = 'agent-tool';
/**
 * Retired spawn-env key that once carried a stdio child's per-session caller
 * credential. Nothing delivers or reads it; `withStationControlRuntimeEnv`
 * still strips it from every child's env so an inherited value never
 * reaches one.
 */
export const STATION_CONTROL_CALLER_TOKEN_ENV = 'STATION_CONTROL_CALLER_TOKEN';
/**
 * The REST projection of the verified caller. It has no production client:
 * in-process tools resolve their caller directly, and a stdio child has none.
 */
export const STATION_CONTROL_CALLER_PATH =
  '/api/orchestration/station-control/caller';

export class StationControlCallerRequiredError extends Error {
  readonly code = 'station_control_caller_required' as const;
  constructor() {
    super(
      'This tool requires a verified calling session. The station-control connection for this engine does not carry one.',
    );
    this.name = 'StationControlCallerRequiredError';
  }
}

interface StationControlCallerContext {
  /** The verified transport credential, forwarded to Station's REST API. */
  readonly token: string | undefined;
  /** Re-derives the caller from the server's token registry and records. */
  readonly resolve: () => StationControlCaller | null;
}
const callerContexts = new AsyncLocalStorage<StationControlCallerContext>();

// Set by the stdio entry point (`station-control-server.ts`). A stdio child is a station-control tool
// process by definition, so nothing it sends is Station's own server code
// (`serverSelfHeaders`), whatever else this process happens to hold.
let stdioEntryInstalled = false;

/** Verified MCP transport identity only; never sourced from public tool input. */
export function withStationControlCallerContext<T>(
  context: StationControlCallerContext,
  operation: () => T,
): T {
  // A tool call never runs as server code, whatever scope it inherited.
  return outsideStationServerScope(() =>
    callerContexts.run(context, operation),
  );
}

/**
 * Stdio entry point only: mark this process as a station-control stdio
 * child. A stdio child carries no per-session caller credential, so it has
 * no caller, and it never sends the server-self attestation.
 */
export function installStationControlStdioEntry(): void {
  stdioEntryInstalled = true;
}

/** Test-only reset for the stdio entry marker. */
export function __resetStationControlStdioEntryForTests(): void {
  stdioEntryInstalled = false;
}

/**
 * #2377 slice A: the server-self attestation, only inside an explicit server
 * scope (`runAsStationServer`) and never for a station-control tool call (a
 * verified-caller context, or a stdio child). Outside a server scope nothing
 * is sent and the authority guard fails closed. See
 * `INTERNAL_SERVER_SELF_HEADER`.
 */
function serverSelfHeaders(): Record<string, string> {
  if (callerContexts.getStore() || stdioEntryInstalled) return {};
  return stationServerScopeHeaders();
}

function callerCredential(): string | undefined {
  // Only a verified MCP request context carries a credential; there is no
  // process-level fallback.
  return callerContexts.getStore()?.token;
}

/**
 * The verified caller of the current station-control tool call, or `null`
 * when this delivery path carries no per-session credential (a stdio child
 * never does) or the credential is revoked or expired. In-process and HTTP
 * MCP calls resolve directly against the token registry.
 */
export async function getStationControlCaller(): Promise<StationControlCaller | null> {
  const context = callerContexts.getStore();
  if (!context) return null;
  try {
    return context.resolve();
  } catch {
    return null;
  }
}

/** Fails closed with {@link StationControlCallerRequiredError}. */
export async function requireStationControlCaller(): Promise<StationControlCaller> {
  const caller = await getStationControlCaller();
  if (!caller) throw new StationControlCallerRequiredError();
  return caller;
}

function executionContextHeaders(): Record<string, string> {
  const context = executionContexts.getStore();
  const callerToken = callerCredential();
  // The AsyncLocal request context is the only tenant source. #2377 slice D:
  // no stdio child receives a tenant binding (or any credential) in its
  // environment any more.
  const tenantId = context?.tenantId;
  return {
    ...(tenantId ? { 'x-station-internal-tenant': tenantId } : {}),
    ...serverSelfHeaders(),
    [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
    ...(callerToken
      ? { [STATION_CONTROL_CALLER_TOKEN_HEADER]: callerToken }
      : {}),
    ...((callerBindings.getStore()?.binding ?? stdioCallerBinding)
      ? {
          [INTERNAL_CONTROL_CALLER_BINDING_HEADER]:
            callerBindings.getStore()?.binding ?? stdioCallerBinding,
        }
      : {}),
  };
}

export function setRuntimeControlApiBase(port: number | undefined): void {
  runtimeControlApiBase =
    port === undefined ? undefined : `http://127.0.0.1:${port}`;
}

export function resolveControlApiBase(env: NodeJS.ProcessEnv = process.env) {
  return (
    env.STATION_API_BASE ||
    runtimeControlApiBase ||
    `http://127.0.0.1:${env.STATION_PORT || env.PORT || DEFAULT_SERVER_PORT}`
  );
}

/**
 * archive#1195: resolved fresh on every call, never frozen at module-import
 * time. The spawned-stdio child this module was originally written for
 * always had the correct env set BEFORE the process (and therefore this
 * module) even started, so a one-time-at-import read was byte-identical to
 * a fresh-per-call read there. That stopped holding once archive#1195
 * needed these same tool registrations reachable IN STATION'S OWN
 * long-lived process (the station-control HTTP/SSE MCP endpoint,
 * station-control-mcp-route.ts) — a module-load-time freeze there would
 * capture whatever `process.env` looked like at Station's own startup
 * (which never sets `STATION_PORT`/`STATION_API_BASE` on itself), not this
 * instance's actually-bound port.
 */
export async function api(path: string, opts?: RequestInit) {
  const direct = directToolRequests.getStore();
  const init: RequestInit = {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
      [INTERNAL_PROXY_CALLER_HEADER]: 'local',
      ...executionContextHeaders(),
      ...opts?.headers,
    },
  };
  let res: Response;
  if (direct) {
    if (!direct.current()) throw new Error('bound-tool-request-refused');
    const request = new Request(`${resolveControlApiBase()}${path}`, init);
    bindCodexToolRequest(request, direct.token, direct.current);
    res = await direct.dispatch(request);
  } else {
    res = await fetch(`${resolveControlApiBase()}${path}`, init);
  }
  return res.json() as Promise<any>;
}

/**
 * A station-control tool result carrying `data` as JSON text.
 *
 * #2795 (catch s5-436): a `{ success: false, … }` body is a failure, so the
 * result also sets MCP `isError`. The native invoke route
 * (`invoke-agent.ts`) recognises a failed control tool only by that flag;
 * without it a refusal answered HTTP 200 with success telemetry. This is the
 * one place every station-control tool builds a JSON result — the tool-side
 * authority refusal, every `toToolEnvelope` family, the delegation tools and
 * every tool that forwards a route's envelope — so the rule lives here rather
 * than at each failure site. Agents still receive the same JSON, typed `code`
 * included; `isError` only marks it.
 */
export function jsonToolResult(
  data: unknown,
  options?: {
    /**
     * A refusal whose body is not a `success: false` envelope (`notify_user`'s
     * `caller-required`, `install_plugin`'s `installed: false`): the caller
     * states it, since only it knows the shape means "did not happen".
     */
    failed?: boolean;
  },
): {
  content: { type: 'text'; text: string }[];
  isError?: true;
} {
  const content = [
    { type: 'text' as const, text: JSON.stringify(data, null, 2) },
  ];
  return options?.failed === true || isFailureEnvelope(data)
    ? { content, isError: true }
    : { content };
}

function isFailureEnvelope(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    !Array.isArray(data) &&
    (data as { success?: unknown }).success === false
  );
}

/**
 * archive#167 iteration-2 (M1): the standard `Authorization`-equivalent request
 * options every `station-control-*-tools.ts` file attaches to its
 * `@kontourai/station-sdk/client` fetcher calls — hoisted here from four
 * byte-identical local copies (`station-control-agent-tools.ts`,
 * `station-control-catalog-tools.ts`, `station-control-operations-tools.ts`,
 * `station-control-platform-tools.ts`).
 */
export function controlRequestOptions() {
  return {
    headers: {
      [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
      [INTERNAL_PROXY_CALLER_HEADER]: 'local',
      ...executionContextHeaders(),
    },
  };
}

/**
 * archive#167 iteration-2 (M1): the standard success/failure envelope adapter every
 * `station-control-*-tools.ts` file uses to reconstruct the server's raw
 * `{success, data?}` / `{success, error}` envelope from a
 * `@kontourai/station-sdk/client` fetcher's throw-on-failure /
 * unwrap-to-`data` contract — hoisted here from four byte-identical local
 * copies (`toAgentEnvelope`, `toCatalogEnvelope`, `toOperationsEnvelope`,
 * `toPlatformEnvelope`). Each call site imports this under its own local
 * alias (`import { toToolEnvelope as toAgentEnvelope, ... }`) to keep the
 * existing call-site names — and this file's own docblock history — intact.
 * The one genuine divergence (`station-control-catalog-tools.ts`'s
 * `install_skill`, whose failure body uses `message` rather than `error`)
 * stays local rather than folding into this shared adapter.
 */
export async function toToolEnvelope<T>(promise: Promise<T>): Promise<
  | { success: true; data: T }
  | {
      success: false;
      error: string;
      code?: string;
      previewId?: string;
      settingsPath?: string;
      outcome?: 'failed' | 'indeterminate';
      retryable?: false;
      data?: unknown;
    }
> {
  try {
    return { success: true, data: await promise };
  } catch (err) {
    const typed = err as {
      code?: unknown;
      previewId?: unknown;
      settingsPath?: unknown;
      outcome?: unknown;
      retryable?: unknown;
      receipt?: unknown;
    };
    if (
      err instanceof Error &&
      typed.code === 'scheduler_run_indeterminate' &&
      typed.outcome === 'indeterminate' &&
      typed.retryable === false
    ) {
      return {
        success: false,
        error: err.message,
        code: typed.code,
        outcome: 'indeterminate',
        retryable: false,
        ...(typed.receipt === undefined ? {} : { data: typed.receipt }),
      };
    }
    if (
      err instanceof Error &&
      typed.code === 'scheduler_run_failed' &&
      typed.outcome === 'failed' &&
      typed.receipt !== undefined
    ) {
      return {
        success: false,
        error: err.message,
        code: typed.code,
        outcome: 'failed',
        data: typed.receipt,
      };
    }
    // #2377: the server's typed `code` (a station-control authority refusal,
    // or any other envelope code the SDK error kept) survives, so an agent
    // can act on it even when no tool-side check answered first.
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Request failed',
      ...(err instanceof Error &&
      typed.code === 'feature_preview_disabled' &&
      typeof typed.previewId === 'string' &&
      typeof typed.settingsPath === 'string'
        ? { previewId: typed.previewId, settingsPath: typed.settingsPath }
        : {}),
      ...(err instanceof Error && typeof typed.code === 'string'
        ? { code: typed.code }
        : {}),
    };
  }
}

/**
 * #2708: THIS Station's own typed refusal of a station-control request —
 * its guard or route decided it, and nothing else may build one. The
 * delegation tools reach their current Station through the same helpers they
 * use for peers; a peer's answer is never trusted as a code (a peer can send
 * any string, `station_control_caller_required` included), so only the call
 * sites that KNOW the target is this Station wrap its answer in one of these,
 * as a `cause` beneath their own sentence. The code is in `refusalCode`, not
 * `code`, so no route's `errorCode()` and no peer-refusal mapping reads it.
 */
export class LocalStationRefusal extends Error {
  /**
   * Why the scope rule refused (`station_control_out_of_scope`), when this
   * Station's answer named a reason it defines; anything else is dropped.
   */
  readonly refusalReason?: StationControlOutOfScopeReason;

  constructor(
    readonly refusalCode: string,
    message: string,
    reason?: unknown,
  ) {
    super(message);
    this.name = 'LocalStationRefusal';
    if (
      refusalCode === 'station_control_out_of_scope' &&
      typeof reason === 'string' &&
      (STATION_CONTROL_OUT_OF_SCOPE_REASONS as readonly string[]).includes(
        reason,
      )
    )
      this.refusalReason = reason as StationControlOutOfScopeReason;
  }
}

function localRefusal(error: unknown): LocalStationRefusal | undefined {
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < 8; depth += 1) {
    if (current instanceof LocalStationRefusal) return current;
    current = current.cause;
  }
  return undefined;
}

/**
 * A delegation tool's result: its value on success, exactly as before, and on
 * ANY failure `toToolEnvelope`'s failure shape — `{ success: false, error,
 * code? }` — marked `isError`, so one tool never fails two ways and every
 * consumer that reads the MCP flag sees the failure. `error` is the tool's own
 * sentence. `code` (and, for `station_control_out_of_scope`, its `reason`)
 * is present only when a `LocalStationRefusal` is in the error's cause chain:
 * this Station decided it. Not `toToolEnvelope` itself:
 * its success arm would wrap these tools' results as `{ success, data }`, and
 * its failure arm relays any `.code`, which on these errors can be a peer's.
 */
export async function delegationToolResult(
  run: () => Promise<unknown>,
): Promise<ReturnType<typeof jsonToolResult>> {
  try {
    return jsonToolResult(await run());
  } catch (error) {
    const refusal = localRefusal(error);
    // A `success: false` body, so `jsonToolResult` marks it `isError`
    // (catch s5-436). A scope refusal's reason rides beside its code, as the
    // route's own body carries it.
    return jsonToolResult({
      success: false,
      error: error instanceof Error ? error.message : 'Request failed',
      ...(refusal ? { code: refusal.refusalCode } : {}),
      ...(refusal?.refusalReason ? { reason: refusal.refusalReason } : {}),
    });
  }
}

export async function navigateTo(path: string) {
  return api('/api/ui', {
    method: 'POST',
    body: JSON.stringify({ command: 'navigate', payload: { path } }),
  });
}
