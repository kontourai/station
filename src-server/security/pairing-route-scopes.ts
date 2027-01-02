/**
 * Scoped pairing (archive#1098): the single route -> required-scope table.
 *
 * Every HTTP mount `configureRuntimeRoutes` registers behind the runtime
 * auth boundary (`runtime-http.ts`), plus the voice WebSocket upgrade path,
 * is listed here exactly once. `requiredPairingScope` is the
 * only function anything calls to answer "what scope does this route
 * need?" — never re-derive it ad hoc in a route handler.
 *
 * Fail-closed by design: a method/path this table does not recognize
 * resolves to `undefined`, and every caller (the HTTP middleware, the voice
 * WebSocket auth wrapper) treats `undefined` as DENY, not as "no scope
 * required." `src-server/security/__tests__/pairing-route-scopes.test.ts`
 * scans `runtime-routes.ts`'s actual `context.app.route(...)` mounts and
 * asserts every one resolves to a defined scope, so a new authenticated
 * mount that forgets to register here turns that test red. That scan only
 * matches literal `context.app.route('...', ...)` string-literal calls — a
 * future mount registered through a computed/variable base path would not
 * be discovered by it and would need its own explicit coverage assertion.
 *
 * The scope vocabulary is deliberately small — four scopes at archive#1098,
 * a fifth (`inference:invoke`) added by archive#1398 (see
 * `packages/contracts/src/environment-security.ts`) — so the table
 * classifies at route-FAMILY granularity (one entry per mount prefix, split
 * only by read vs. mutate), not per individual endpoint. A new endpoint
 * added under an already-covered prefix inherits that family's tier
 * automatically, the same way an OAuth scope like `repo` covers every
 * endpoint under it without being listed one by one.
 *
 * Family-granularity inheritance is a limitation, not just a convenience:
 * an endpoint can be materially more sensitive than the rest of its family
 * and still silently inherit the family's (lower) tier if nothing overrides
 * it. `requiredPairingScope`'s matcher is longest-prefix-wins, so a leaf
 * entry with a longer, more specific `prefix` than the family's always
 * takes precedence over it for paths under that leaf — see the
 * `GET /api/environments/ssh/sessions` entries below for the worked
 * example: the rest of the `/api/environments/ssh` family (this Station's
 * own SSH profile/connection metadata) stays `orchestration:read`, but that
 * one endpoint aggregates OTHER stations' session titles/projectSlugs/
 * agents/models over SSH transport with a stored outbound peer bearer, so it
 * needs `orchestration:operate` instead —
 * see `docs/security/remote-access-threat-model.md`'s "Cross-station
 * reads" section for the full writeup.
 *
 * archive#1131 closed the coverage gap that made the endpoint above a
 * near-miss instead of a caught bug on the first try: the base-level scan
 * above only proves every mount BASE resolves, so a new LEAF added under an
 * already-covered base was invisible to it. `pairing-route-leaf-scan.ts`
 * now walks every registered leaf (not just mount bases), and
 * `isLeafScopeDeclared` requires each one to resolve through either an
 * `origin: 'explicit'` rule (a human consciously scoped that exact
 * path/family) or a {@link PAIRING_SCOPE_FAMILY_INHERITED_LEAVES} entry (a
 * human looked at that exact leaf and confirmed the family default is
 * fine). See `pairing-route-scopes.test.ts`'s "leaf-level coverage"
 * describe block and `pairing-route-leaf-scan.ts`'s own docblock.
 */
import type { PairingScope } from '@kontourai/station-contracts';
import {
  PAIRING_SCOPE_ACCESS_APPROVE,
  PAIRING_SCOPE_ACCESS_DEVICES,
  PAIRING_SCOPE_ACCESS_MANAGE,
  PAIRING_SCOPE_CONSENT_DECIDE,
  PAIRING_SCOPE_HOME_CONTROL,
  PAIRING_SCOPE_HOME_TRANSFER,
  PAIRING_SCOPE_INFERENCE_INVOKE,
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_ORCHESTRATION_READ,
  PAIRING_SCOPE_RELAY_MANAGE,
  PAIRING_SCOPE_TELEMETRY_MANAGE,
  PAIRING_SCOPE_TERMINAL_OBSERVE,
  PAIRING_SCOPE_TERMINAL_OPERATE,
  pairingScopeIncludes,
} from '@kontourai/station-contracts';
import { PUBLIC_ANSWER_SHARE_VIEW_PATH } from '@kontourai/station-contracts/answer-share';
import { DEPLOYMENT_AUTHENTICATION_BASE_PATH } from '@kontourai/station-contracts/deployment-authentication';
import {
  PAIRING_SCOPE_ENGINE_LOGIN,
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
  PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
  PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
  PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
  PUBLIC_STATION_PROOF_PATH,
} from '@kontourai/station-contracts/environment-security';
import { FLEET_INFERENCE_ROUTE_PREFIX } from '@kontourai/station-contracts/fleet-inference';
import { NATIVE_RELAY_ENROLLMENT_PATHS } from '@kontourai/station-contracts/native-relay-enrollment';
import {
  RELAY_ENROLLMENT_ACTIVATE_PATH,
  RELAY_ENROLLMENT_BEGIN_PATH,
  RELAY_ENROLLMENT_FINALIZE_PATH,
  RELAY_ENROLLMENT_LOGIN_PATH,
} from '@kontourai/station-contracts/relay-enrollment';

/**
 * The exact `/api/pairing` leaves a promoted device may act on
 * (archive#1887): read the pending-request list, and confirm or deny ONE
 * pending request.
 *
 * Matched positively and exactly — no prefix, no wildcard. `/api/pairing` is
 * where the authority to mint further authority lives, so a route added under
 * it later must be denied to promoted devices by default and admitted only by
 * someone editing this list on purpose. The id segment is bounded to the
 * shapes the routes actually accept so a traversal-ish path cannot widen the
 * match.
 */
const PAIRING_APPROVAL_LEAVES: readonly {
  method: string;
  pattern: RegExp;
}[] = [
  { method: 'GET', pattern: /^\/api\/pairing\/requests$/ },
  {
    method: 'POST',
    pattern: /^\/api\/pairing\/requests\/[A-Za-z0-9._~-]{1,128}\/confirm$/,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/pairing\/requests\/[A-Za-z0-9._~-]{1,128}$/,
  },
];

export function isPairingApprovalLeaf(request: {
  method: string;
  path: string;
}): boolean {
  const method = request.method.toUpperCase();
  // Compare against the path only; a query string must never participate in
  // an authorization match.
  const path = request.path.split('?')[0] ?? request.path;
  return PAIRING_APPROVAL_LEAVES.some(
    (leaf) => leaf.method === method && leaf.pattern.test(path),
  );
}

/** Exact existing-device administration leaves; new pairing routes stay closed. */
export function isDeviceAccessManagementLeaf(request: {
  method: string;
  path: string;
}): boolean {
  const method = request.method.toUpperCase();
  const path = request.path.split('?')[0] ?? request.path;
  return (
    (method === 'GET' && path === '/api/pairing/devices') ||
    // Reading the allowed addresses only: changing them stays with the operator.
    (method === 'GET' && path === '/api/pairing/allowed-addresses') ||
    (method === 'POST' &&
      /^\/api\/pairing\/devices\/[A-Za-z0-9._~-]{1,128}\/(?:scope|name|owner|machine-load)$/u.test(
        path,
      )) ||
    // The owner's answer for a Tailscale login, beside the one for a device:
    // the handler admits only the owner in person (`ownerAnswerAccess`).
    (method === 'POST' &&
      (path === '/api/pairing/logins/owner' ||
        path === '/api/pairing/logins/remove')) ||
    (method === 'DELETE' &&
      /^\/api\/pairing\/devices\/[A-Za-z0-9._~-]{1,128}(?:\/record)?$/u.test(
        path,
      ))
  );
}

function isEngineLoginLeaf(request: { method: string; path: string }): boolean {
  const path = request.path.split('?')[0] ?? request.path;
  return (
    (request.method === 'GET' &&
      /^\/api\/connections\/agent\/[^/]+\/accounts$/.test(path)) ||
    (['GET', 'POST', 'DELETE'].includes(request.method) &&
      /^\/api\/connections\/agent\/[^/]+\/account-login$/.test(path)) ||
    (request.method === 'GET' &&
      /^\/api\/connections\/agent\/[^/]+\/device-code-profiles$/.test(path)) ||
    (['GET', 'POST', 'DELETE'].includes(request.method) &&
      /^\/api\/connections\/agent\/[^/]+\/enrolment\/[^/]+\/device-code$/.test(
        path,
      )) ||
    isEngineSignInLeaf(request)
  );
}

/**
 * The leaves Home's and Customize's sign-in sheet drive for an engine's
 * default account: the accounts read and the account-login start, status and
 * cancel. The person at the host (the launcher's signed-in session, which holds
 * no `engine:login` grant of its own) is admitted on exactly these, as on the
 * ACP sign-in leaves. The scope layer sees the path, not the query, so a saved
 * profile's login (`?profileRef=`) rides the same leaf; the handler still
 * resolves every target itself, and agents and read-only devices stay refused
 * because only a home-possession or owner-standing principal reaches this arm.
 * The profile-management leaves (`device-code-profiles`, `enrolment`) are not
 * included.
 *
 * What a default-account login runs and where it writes are not inputs a
 * connection edit can steer: the program is the one Station resolves for the
 * engine, the environment is Station's scrubbed own plus the credential
 * namespace it derives, and a connection that keeps a config home of its own is
 * refused (app-home.ts `loginTarget`). So editing a connection needs no
 * `engine:login`: it cannot change what a login does.
 */
function isDefaultAccountLoginLeaf(request: {
  method: string;
  path: string;
}): boolean {
  const path = request.path.split('?')[0] ?? request.path;
  return (
    (request.method === 'GET' &&
      /^\/api\/connections\/agent\/[^/]+\/accounts$/.test(path)) ||
    (['GET', 'POST', 'DELETE'].includes(request.method) &&
      /^\/api\/connections\/agent\/[^/]+\/account-login$/.test(path))
  );
}

/**
 * The engine sign-in and key leaves (acp-sign-in.ts). Their handler admits
 * the operator in person, by the operator credential or a home-possession
 * credential, so this table admits both too.
 */
function isEngineSignInLeaf(request: {
  method: string;
  path: string;
}): boolean {
  const path = request.path.split('?')[0] ?? request.path;
  return (
    (request.method === 'POST' &&
      /^\/acp\/connections\/[^/]+\/sign-in\/start$/.test(path)) ||
    (['GET', 'DELETE'].includes(request.method) &&
      /^\/acp\/connections\/[^/]+\/sign-in\/attempt$/.test(path)) ||
    (['PUT', 'DELETE'].includes(request.method) &&
      /^\/acp\/connections\/[^/]+\/credentials\/[^/]+$/.test(path)) ||
    (['GET', 'POST', 'DELETE'].includes(request.method) &&
      /^\/acp\/connections\/[^/]+\/host-auth\/login$/.test(path)) ||
    (request.method === 'POST' &&
      /^\/acp\/connections\/[^/]+\/host-auth\/sign-out$/.test(path)) ||
    (['PUT', 'DELETE'].includes(request.method) &&
      /^\/remote-task-engines\/connections\/[^/]+\/credential$/.test(path))
  );
}

/** Exact relay HTTP leaves; this classification grants no authority. */
export function isRelayManagementHttpLeaf(request: {
  method: string;
  path: string;
}): boolean {
  if (request.method === 'GET' || request.method === 'HEAD')
    return (
      request.path === '/api/relay-management' ||
      request.path === '/api/relay-management/capabilities'
    );
  return (
    request.method === 'POST' &&
    ([
      '/api/relay-management/approvals',
      '/api/relay-management/approvals/revoke',
      '/api/relay-management/invitations',
    ].includes(request.path) ||
      /^\/api\/relay-management\/devices\/[A-Za-z0-9_-]{43}\/(?:approve|deny)$/u.test(
        request.path,
      ))
  );
}

function isProjectAccessManagementLeaf(request: {
  method: string;
  path: string;
}): boolean {
  return (
    request.method === 'POST' &&
    /^\/api\/projects\/[A-Za-z0-9_-]{1,128}\/access\/(?:invitations(?:\/[A-Za-z0-9_-]{1,128}\/revoke)?|members|transfer)$/u.test(
      request.path,
    )
  );
}

export function pairingScopeSatisfiesHttpRoute(
  grantedScope: string,
  requiredScope: PairingScope,
  request: { method: string; path: string },
  verifiedOperator = false,
  verifiedHomeOperator = false,
): boolean {
  return (
    pairingScopeIncludes(grantedScope, requiredScope) ||
    ((verifiedOperator || verifiedHomeOperator) &&
      requiredScope === PAIRING_SCOPE_TELEMETRY_MANAGE &&
      ((request.method === 'POST' &&
        /^\/api\/operator\/telemetry-companion\/product-incidents\/[^/]+\/links$/.test(
          request.path,
        )) ||
        (request.method === 'DELETE' &&
          /^\/api\/operator\/telemetry-companion\/product-incidents\/[^/]+\/links\/[^/]+$/.test(
            request.path,
          )) ||
        (request.method === 'POST' &&
          ([
            '/api/operator/telemetry-companion/archive-preparations',
            '/api/operator/telemetry-companion/installations',
          ].includes(request.path) ||
            /^\/api\/operator\/telemetry-companion\/installations\/[^/]+\/actions$/.test(
              request.path,
            ))))) ||
    (requiredScope === PAIRING_SCOPE_TERMINAL_OBSERVE &&
      pairingScopeIncludes(grantedScope, PAIRING_SCOPE_TERMINAL_OPERATE)) ||
    (requiredScope === PAIRING_SCOPE_ORCHESTRATION_OPERATE &&
      isProjectAccessManagementLeaf(request) &&
      pairingScopeIncludes(grantedScope, PAIRING_SCOPE_RELAY_MANAGE)) ||
    ((verifiedOperator || verifiedHomeOperator) &&
      requiredScope === PAIRING_SCOPE_RELAY_MANAGE &&
      request.path !== '/api/relay-management/capabilities' &&
      isRelayManagementHttpLeaf(request)) ||
    (requiredScope === PAIRING_SCOPE_ENGINE_LOGIN &&
      request.method === 'GET' &&
      /^\/api\/connections\/agent\/[^/]+\/accounts$/.test(
        request.path.split('?')[0] ?? request.path,
      ) &&
      pairingScopeIncludes(grantedScope, PAIRING_SCOPE_ACCESS_MANAGE)) ||
    (verifiedOperator &&
      requiredScope === PAIRING_SCOPE_ENGINE_LOGIN &&
      isEngineLoginLeaf(request)) ||
    (verifiedHomeOperator &&
      requiredScope === PAIRING_SCOPE_ENGINE_LOGIN &&
      (isEngineSignInLeaf(request) || isDefaultAccountLoginLeaf(request))) ||
    (requiredScope === PAIRING_SCOPE_ACCESS_MANAGE &&
      isPairingApprovalLeaf(request) &&
      pairingScopeIncludes(grantedScope, PAIRING_SCOPE_ACCESS_APPROVE)) ||
    (requiredScope === PAIRING_SCOPE_ACCESS_MANAGE &&
      isDeviceAccessManagementLeaf(request) &&
      pairingScopeIncludes(grantedScope, PAIRING_SCOPE_ACCESS_DEVICES)) ||
    // "This is my device" from the operator's own surface on this computer
    // (the Station app's local-grant session), on this one leaf: it holds no
    // `access:devices`, and the handler admits it only as the local grant.
    (verifiedHomeOperator &&
      requiredScope === PAIRING_SCOPE_ACCESS_MANAGE &&
      isDeviceOwnerAnswerLeaf(request))
  );
}

/** The RD-2 owner answer, for a device or for a Tailscale login. */
function isDeviceOwnerAnswerLeaf(request: {
  method: string;
  path: string;
}): boolean {
  const path = request.path.split('?')[0] ?? request.path;
  return (
    request.method.toUpperCase() === 'POST' &&
    /^\/api\/pairing\/(?:devices\/[A-Za-z0-9._~-]{1,128}\/owner|logins\/(?:owner|remove))$/u.test(
      path,
    )
  );
}

const READ_METHODS = ['GET', 'HEAD'] as const;
const MUTATING_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;

/**
 * The telemetry ingest leaves `createOtlpReceiverRoutes` mounts. The only
 * routes a telemetry producer token is admitted on, and only with POST.
 */
const TELEMETRY_INGEST_PATHS = [
  '/v1/agent-events',
  '/v1/logs',
  '/v1/traces',
] as const;

/**
 * Whether a request is telemetry ingest, matched exactly: no prefix, no
 * trailing slash, POST only. A producer token presented anywhere else is not
 * recognized as a credential at all.
 */
export function isTelemetryIngestRoute(method: string, path: string): boolean {
  return (
    method.toUpperCase() === 'POST' &&
    (TELEMETRY_INGEST_PATHS as readonly string[]).includes(path)
  );
}

export interface PairingScopeRouteRule {
  readonly id: string;
  readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | '*';
  /** Exact path, or an ancestor of it (`path === prefix || path.startsWith(prefix + '/')`). */
  readonly prefix: string;
  /** Match this parameterized path only; nested future leaves use their family rule. */
  readonly exact?: boolean;
  /** Exact person self-service leaf; account Devices still need their current session. */
  readonly accountBoundPerson?: boolean;
  readonly scope: PairingScope;
  /**
   * archive#1131: `'family'` for a rule generated by the generic
   * read/mutate split over {@link PAIRING_SCOPE_DOMAIN_PREFIXES} — every
   * leaf under it inherits the family's tier by default, without anyone
   * having looked at that specific leaf. `'explicit'` for a rule a human
   * hand-wrote for a specific prefix (the `/api/pairing` single-tier rule,
   * the `/api/environments/ssh/sessions` leaf override below) — any leaf
   * reached through one of these was consciously scoped, whatever it is.
   * `pairing-route-leaf-scan.ts`'s leaf-coverage guard uses this to decide
   * whether a discovered leaf needs its own entry in
   * {@link PAIRING_SCOPE_FAMILY_INHERITED_LEAVES}.
   */
  readonly origin: 'family' | 'explicit';
  /**
   * #3557: `'refused'` when a personal access token may never use this
   * route whatever its scope: a leaked script credential must not, say,
   * hand a Project to someone. The person uses a device instead.
   */
  readonly personalTokens?: 'refused';
}

/**
 * One entry per authenticated route-family mount prefix in
 * `configureRuntimeRoutes` (`src-server/runtime/routes/runtime-routes.ts`).
 * Keep this list in sync with that function's `context.app.route(...)`
 * calls — the coverage test enforces it automatically. Public
 * (`/.well-known/station/v1/**`, `/api/system/liveness`) and the voice
 * WebSocket path are NOT listed here: the former never reach this table
 * (classified `public` before any scope check), the latter is an HTTP
 * upgrade handled by {@link PAIRING_WS_SCOPES} instead.
 */
const PAIRING_SCOPE_DOMAIN_PREFIXES: readonly string[] = [
  '/api/search',
  '/api/models',
  '/api/system',
  '/api/analytics',
  '/api/telemetry',
  '/api/diagnostics',
  '/api/proposed-changes',
  '/api/project-contributions',
  '/api/auth',
  '/api/users',
  '/api/plugins',
  // #2323 S5: agent-authored plugin lifecycle proposals. Read tier lists and
  // reads them; operate tier creates and dismisses. A proposal installs,
  // updates and removes nothing: the change is taken later on the
  // `/api/plugins` routes, which refuse Station's internal agent caller.
  '/api/plugin-proposals',
  '/api/tool-library',
  // #2323 S4: local plugin source status. A read the handler answers only
  // for the operator; it installs nothing.
  '/api/plugin-sources',
  '/api/fs',
  '/api/registry',
  '/agents',
  '/api/skills',
  '/integrations',
  '/events',
  '/api/ui',
  '/api/tasks',
  // Starter Work correlates exact Task, Session, approval, and receipt owners.
  // Catalog/candidate/observation reads inherit read; launch/bind/clear operate.
  '/api/starter-work',
  // Personal spatial-board reads need read; every revisioned mutation needs
  // operate. Hosted execution does not mount this family.
  '/api/spatial-board',
  // #2061: the caller's OWN personal-scope records (Boards). Every path under
  // it is scoped to the resolved request principal, so the read tier discloses
  // only what that credential's own person stored and the mutate tier changes
  // only their own records — no leaf here reaches another principal.
  '/api/me',
  // #2585: focus presence. The one leaf is an explicit read-tier rule below.
  '/api/presence',
  '/api/mobile-devices',
  // #2586: `/api/notifications` is deliberately NOT a family here. Its
  // leaves (preferences, deliveries) are exact operate-tier rules below;
  // anything else under it stays unmapped and is refused (fail closed)
  // rather than inheriting a family tier nobody chose for it.
  '/api/orchestration',
  // archive#3677 PR 3: the native consent broker. The FAMILY sits on the
  // ordinary tiers so the local-grant-minted desktop credential (whose scope
  // is the frozen default) can reach it — the routes' REAL gate is
  // `isBoundLocalGrantMintedOperator`, which requires the mint-time
  // `home-possession` stamp AND the `local-grant` mint kind, checked inside
  // each handler and pinned by consent-native-routes.test.ts. Naming the
  // weaker locality-only predicate here would understate what is enforced
  // (review round 2): that one also admits the UI-bootstrap mint, whose
  // credential lives in host-browser JS. A scope above the default tier
  // would refuse the exact caller the surface exists for, while adding no
  // security a remote device does not already lack (its mint never touched
  // the host's filesystem, so it fails the gate whatever its scope).
  '/api/consent',
  // The inbound leaf below has a bespoke HMAC-token authentication contract,
  // but the family still belongs in the pairing-scope inventory. Its explicit
  // external-surface override is narrower and wins for POST /inbound.
  '/api/webhooks',
  '/api/agents',
  '/acp',
  // docs/decisions/remote-task-engines.md: reads `orchestration:read`,
  // changes `orchestration:operate`; the token leaf is `engine:login` below.
  '/remote-task-engines',
  // createInvokeRoutes mounts at '/' with absolute leaf paths — '/invoke'
  // and '/tool-approval' are the two that do not already fall under
  // another listed prefix (their sibling `/agents/:slug/invoke` and
  // `/agents/:slug/tools/:toolName` are already covered by the `/agents`
  // prefix above). archive#1131's leaf-level scan found `/tool-approval`
  // had NO entry at all here — unlike a family-inheritance near-miss, this
  // was a straight coverage gap: every remote-paired credential (including
  // a full-scope operator one) got a fail-closed 403 on
  // `POST /tool-approval/:approvalId` because `requiredPairingScope`
  // resolved `undefined`. archive#2051 requires ordinary protected callers,
  // including direct loopback, to present an explicit credential and run this
  // table. An unmapped route is a loud `route_scope_unmapped` audit line,
  // never a silent bypass.
  '/invoke',
  '/tool-approval',
  '/api/projects',
  '/api/review-evidence',
  '/api/providers',
  // `PUT /api/connections/:id` is an ordinary configuration write, with one
  // addition the route itself enforces: an edit that changes which credential
  // namespace an engine signs in under (`useAppHome`, `configHome`, or the same
  // selector in the env map) also needs sign-in authority (`maySignInEngines`),
  // because it chooses where a later host sign-in writes.
  '/api/connections',
  '/api/environments/ssh',
  '/api/survey-flow-reviews',
  '/api/diff-comments',
  '/api/knowledge',
  '/api/feature-previews',
  // #2144 slice 5: the settings deep-link registry. A separate top-level
  // family from `/config` on purpose — it enumerates which controls EXIST
  // and where they are, and carries no stored value, so it does not belong
  // on the tier that reads and writes configuration.
  '/api/settings',
  '/api/security',
  '/api/coding',
  '/api/templates',
  '/config',
  '/bedrock',
  '/api/branding',
  // Best-effort aggregate of existing authenticated boot reads.
  '/api/boot',
  '/monitoring',
  // createOtlpReceiverRoutes mounts at '' with absolute `/v1/*` leaf paths.
  '/v1',
  '/api/conversations',
  '/scheduler',
  '/api/runs',
  '/notifications',
  '/api/attention',
  '/api/action-operations',
  '/api/live-activity',
  '/api/feedback',
  '/api/insights',
  '/api/voice',
  // Station's API reference (`openapi/runtime.ts`). #6654 removed the agent
  // framework's own route groups; their paths are unmapped and refused.
  '/doc',
  '/ui',
];

/**
 * Bases mounted with `context.app.route('', ...)` or `context.app.route('/', ...)`
 * in `runtime-routes.ts`. Both delegate to sub-routers with their own
 * absolute leaf paths (`/invoke`, `/v1/*`) rather than adding everything
 * under the bare base itself. The root landing route is an explicit rule
 * below; neither base belongs in {@link PAIRING_SCOPE_DOMAIN_PREFIXES}
 * because a generic root family would defeat the fail-closed default.
 */
export const PAIRING_SCOPE_CATCH_ALL_MOUNT_EXCEPTIONS: readonly string[] = [
  '',
  '/',
];

export const PAIRING_SCOPE_ROUTE_TABLE: readonly PairingScopeRouteRule[] = [
  ...(['GET', 'HEAD'] as const).map(
    (method): PairingScopeRouteRule => ({
      id: `/api/integrations/status:${method}`,
      method,
      prefix: '/api/integrations/status',
      exact: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      origin: 'explicit',
    }),
  ),
  ...(['GET', 'POST'] as const).map(
    (method): PairingScopeRouteRule => ({
      id: `/api/operator/telemetry-companion/private-usage-preparations:${method}`,
      method,
      prefix:
        '/api/operator/telemetry-companion/private-usage-preparations/:requestId',
      exact: true,
      scope: PAIRING_SCOPE_TELEMETRY_MANAGE,
      origin: 'explicit',
    }),
  ),
  // This leaf mints a mounted plugin capability, rather than ingesting events.
  // Standard paired clients must not create credentials for another plugin.
  {
    id: '/api/telemetry/panes:manage',
    method: 'POST',
    prefix: '/api/telemetry/panes',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Check a provider before it is kept. It sends the key it is given to an
  // address the caller chose, so the table keeps the `orchestration:operate`
  // floor of the connections writes and the handler adds the rest: the Station
  // operator in person (the same authority as the engine installer routes),
  // never an agent, an automation, Station's internal caller, or a device that
  // holds `orchestration:operate` without being the operator's own. The scope
  // row is explicit so that floor is a decision on record here rather than an
  // inherited tier, and so a later change of the family cannot quietly move it.
  // The handler also refuses link-local and cloud metadata addresses and never
  // follows a redirect.
  {
    id: '/api/connections/check:operator-probe',
    method: 'POST',
    prefix: '/api/connections/check',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  // Ask a saved provider which request formats its address answers. It sends the
  // provider's saved key to its saved address, so it holds the draft check's
  // authority: the same `orchestration:operate` floor, an explicit row of its
  // own rather than the connections family's tier, and in the handler the
  // Station operator in person. A read-only device and a device that only holds
  // `orchestration:operate` are both refused there. The format gate on saving
  // an engine's route asks internally under the engine-save authority and does
  // not come through this route.
  {
    id: '/api/connections/:id/formats:operator-probe',
    method: 'POST',
    prefix: '/api/connections/:id/formats',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/connections/agent/:id/account-usage:manage',
    method: '*',
    prefix: '/api/connections/agent/:id/account-usage',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  ...['accounts', 'account-login'].map((leaf) => ({
    id: `/api/connections/agent/:id/${leaf}:engine-login`,
    method: '*' as const,
    prefix: `/api/connections/agent/:id/${leaf}`,
    scope: PAIRING_SCOPE_ENGINE_LOGIN,
    origin: 'explicit' as const,
  })),
  {
    id: '/api/home-authority/control-sessions/open:home-control',
    method: 'POST',
    prefix: '/api/home-authority/control-sessions/open',
    exact: true,
    scope: PAIRING_SCOPE_HOME_CONTROL,
    origin: 'explicit',
  },
  ...[
    '/api/home-authority/control-sessions/:deviceId/inspect',
    '/api/home-authority/control-sessions/:deviceId/retire',
  ].map(
    (prefix): PairingScopeRouteRule => ({
      id: `${prefix}:administration`,
      method: 'POST',
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit',
    }),
  ),
  // #3557: a person's own personal access tokens. The handler also requires
  // a device tied to a person and caps the minted scope by what it may use.
  {
    id: '/api/access/tokens:read',
    method: 'GET',
    prefix: '/api/access/tokens',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/access/tokens:mint',
    method: 'POST',
    prefix: '/api/access/tokens',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/access/tokens/:tokenId:revoke',
    method: 'DELETE',
    prefix: '/api/access/tokens/:tokenId',
    exact: true,
    // Revoking only ever reduces access: Read suffices.
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/operator/accounts:operator-read',
    method: 'GET',
    prefix: '/api/operator/accounts',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Live security posture and tamper-evident security audit log: operator-only
  // (`access:manage` floor across the whole family plus `isOperatorInPersonNotAgent`
  // in the handler, so any future `/api/security/*` leaf fails closed).
  {
    id: '/api/security:operator-default',
    method: '*',
    prefix: '/api/security',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/security/posture:operator-read',
    method: 'GET',
    prefix: '/api/security/posture',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/security/audit/events:operator-read',
    method: 'GET',
    prefix: '/api/security/audit/events',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/security/audit/verify:operator-read',
    method: 'GET',
    prefix: '/api/security/audit/verify',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // #4305: the route itself also requires the Station operator; the scope
  // only decides which paired devices may reach that check.
  {
    id: '/api/operator/account-sharing:operator-read',
    method: 'GET',
    prefix: '/api/operator/account-sharing',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/operator/account-sharing:operator-apply',
    method: 'PUT',
    prefix: '/api/operator/account-sharing',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/operator/telemetry-companion:prerequisites',
    method: 'GET',
    prefix: '/api/operator/telemetry-companion',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/operator/telemetry-companion:archive-preparation',
    method: 'POST',
    prefix: '/api/operator/telemetry-companion/archive-preparations',
    exact: true,
    scope: PAIRING_SCOPE_TELEMETRY_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/operator/telemetry-companion:installation',
    method: 'POST',
    prefix: '/api/operator/telemetry-companion/installations',
    exact: true,
    scope: PAIRING_SCOPE_TELEMETRY_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/operator/telemetry-companion:incident-link',
    method: 'POST',
    prefix:
      '/api/operator/telemetry-companion/product-incidents/:groupId/links',
    exact: true,
    scope: PAIRING_SCOPE_TELEMETRY_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/operator/telemetry-companion:incident-unlink',
    method: 'DELETE',
    prefix:
      '/api/operator/telemetry-companion/product-incidents/:groupId/links/:linkId',
    exact: true,
    scope: PAIRING_SCOPE_TELEMETRY_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/operator/telemetry-companion:control',
    method: 'POST',
    prefix:
      '/api/operator/telemetry-companion/installations/:installationId/actions',
    exact: true,
    scope: PAIRING_SCOPE_TELEMETRY_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/operator/accounts/:accountId/actions:operator-action',
    method: 'POST',
    prefix: '/api/operator/accounts/:accountId/actions',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/projects/:slug/access:member-administration-read',
    method: 'GET',
    prefix: '/api/projects/:slug/access',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
    // #3586: who holds a Project, and its open invitations, are not a
    // script's to read; the person uses a device.
    personalTokens: 'refused',
  },
  {
    // #4306: how this caller may enable sharing; it reads no Project data.
    id: '/api/projects/:slug/access/enablement:sharing-enablement-read',
    method: 'GET',
    prefix: '/api/projects/:slug/access/enablement',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  ...[
    '/api/projects/:slug/access/enable',
    '/api/projects/:slug/access/invitations',
    '/api/projects/:slug/access/invitations/:invitationId/revoke',
    '/api/projects/:slug/access/members',
    '/api/projects/:slug/access/transfer',
  ].map(
    (prefix): PairingScopeRouteRule => ({
      id: `${prefix}:member-administration`,
      method: 'POST',
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
      origin: 'explicit',
      personalTokens: 'refused',
    }),
  ),
  ...[
    '/api/home-authority/rooms/:taskId/replica-approval',
    '/api/home-authority/channels/:channelId/bindings',
    '/api/home-authority/channels/:channelId/bindings/:controllerDeviceId/inspect',
  ].map(
    (prefix): PairingScopeRouteRule => ({
      id: `${prefix}:administration`,
      method: 'POST',
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit',
    }),
  ),

  // Issuing or revoking external bearer custody is access administration.
  // Native file-proven operator enforcement also remains inside both handlers.
  {
    id: '/api/orchestration/station-control/external-clients:issue',
    method: 'POST',
    prefix: '/api/orchestration/station-control/external-clients',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  {
    id: '/api/orchestration/station-control/external-clients/:leaseId:revoke',
    method: 'DELETE',
    prefix: '/api/orchestration/station-control/external-clients/:leaseId',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  {
    id: '/api/home-authority/channels/:channelId/owner:administration',
    method: 'POST',
    prefix: '/api/home-authority/channels/:channelId/owner',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Only the human setup leaves. Replica traffic still needs home:transfer.
  ...(['GET', 'POST'] as const).map(
    (method): PairingScopeRouteRule => ({
      id: `/api/home-authority/project-rooms/setup/:slug/:projectId:${method}:administration`,
      method,
      prefix: '/api/home-authority/project-rooms/setup/:slug/:projectId',
      exact: true,
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit',
      personalTokens: 'refused',
    }),
  ),
  {
    id: '/api/home-authority/project-rooms/status:administration',
    method: 'GET',
    prefix: '/api/home-authority/project-rooms/status',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  // Home-authority preparation and transfer participation is a separate,
  // explicitly granted capability. Every present and future method beneath
  // this family stays on that one tier; it does not inherit ordinary
  // orchestration read/operate authority or pairing-management authority.
  {
    id: '/api/home-authority:home-transfer',
    method: '*',
    prefix: '/api/home-authority',
    scope: PAIRING_SCOPE_HOME_TRANSFER,
    origin: 'explicit',
  },
  // Body-shaped reads, including fresh open resolution, have no navigation or mutation effect.
  ...[
    '/api/search',
    '/api/search/resolve-open',
    '/api/search/read-message',
  ].map(
    (prefix): PairingScopeRouteRule => ({
      id: `${prefix}:query`,
      method: 'POST',
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      origin: 'explicit',
    }),
  ),
  // #2586: reading the preferences discloses which projects and agents a
  // person muted and their devices' ids; writing them decides what may
  // interrupt every device. Both sit on the operate tier.
  ...(['GET', 'PUT', 'PATCH'] as const).map(
    (method): PairingScopeRouteRule => ({
      id: `/api/notifications/preferences:${method.toLowerCase()}`,
      method,
      prefix: '/api/notifications/preferences',
      exact: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
      origin: 'explicit',
    }),
  ),
  // The caller's own decided-alert feed carries notification content. The
  // route further derives the surface from the caller: a personal-family
  // paired device reads only device:<its id>; the local operator reads the
  // local:desktop-<id> its installation header names. Anyone else is refused.
  {
    id: '/api/notifications/deliveries:get',
    method: 'GET',
    prefix: '/api/notifications/deliveries',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  // #2585: a client reporting its OWN document focus. The route derives the
  // surface from this credential and writes nothing else, so a read-only
  // paired device — which still receives notifications — must reach it.
  {
    id: '/api/presence/focus:report',
    method: 'POST',
    prefix: '/api/presence/focus',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  // #3075: the caller's own read markers. Both are POSTs only because a batch
  // body does not fit a query string; they read or advance the requesting
  // person's markers and nothing else, and each target is re-authorized
  // through its own conversation or room read. A read-only paired phone must
  // reach them, or reading there could never clear unread anywhere. They are
  // person self-service leaves, so an account-bound member's Device reaches
  // them too; the target's own read still decides what it can see.
  {
    id: '/api/read-markers/summary:read',
    method: 'POST',
    prefix: '/api/read-markers/summary',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/read-markers/mark:own',
    method: 'POST',
    prefix: '/api/read-markers/mark',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/setup-bundles:operator',
    method: '*',
    prefix: '/api/setup-bundles',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // #6584: Open Factory runs read a Project checkout's Git objects, create a
  // Task and record human gate answers. Access management is necessary,
  // never sufficient: every leaf also requires the operator in person and
  // not an agent, and run leaves require current Task authority.
  {
    id: '/api/open-factory-runs:operator',
    method: '*',
    prefix: '/api/open-factory-runs',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Epic #3439: Automation reads return bounded projections — hashed
  // transport keys, outcome codes, ids and secret-free sources, never a
  // payload or secret. The shared ledger is operator management.
  // Deliberately NOT a family: `/automations` mutations create and enable
  // triggers that start agent work. #4513 classifies them on purpose as
  // access management, and the routes additionally require the operator in
  // person (`operator(request)`), so a paired device's scope alone is never
  // enough.
  {
    id: '/api/isolated-repairs:operator',
    method: '*',
    prefix: '/api/isolated-repairs',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/automations:read',
    method: 'GET',
    prefix: '/automations',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  ...MUTATING_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: `/automations:${method.toLowerCase()}`,
      method,
      prefix: '/automations',
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit',
    }),
  ),
  ...PAIRING_SCOPE_DOMAIN_PREFIXES.flatMap((prefix) => [
    ...READ_METHODS.map(
      (method): PairingScopeRouteRule => ({
        id: `${prefix}:read`,
        method,
        prefix,
        scope: PAIRING_SCOPE_ORCHESTRATION_READ,
        origin: 'family',
      }),
    ),
    ...MUTATING_METHODS.map(
      (method): PairingScopeRouteRule => ({
        id: `${prefix}:operate`,
        method,
        prefix,
        scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
        origin: 'family',
      }),
    ),
  ]),
  // Station's landing document (`station-landing-route.ts`) is a concrete
  // root endpoint, not a catch-all family. Keep it method-specific so an
  // added root mutation remains unclassified until deliberately reviewed.
  {
    id: '/:landing-read',
    method: 'GET',
    prefix: '/',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  // The disclosure itself is a read of this Station's published inventory, so
  // a read-only paired device may inspect it. Acknowledging it is different:
  // it authorizes telemetry to leave the operator's machine, so it requires
  // `access:manage`.
  //
  // Be precise about who that is, because archive#1887 documents that this
  // token's holder population is inherited rather than chosen: `access:manage`
  // sits in the frozen `DEFAULT_GRANT_PAIRING_SCOPE` and in NO preset. So the
  // acknowledgement is reachable by the operator credential AND by every
  // default-grant credential — the same-origin continuity browser (which is
  // the first-run surface this disclosure is rendered in, so it must be) and
  // migrated pre-scoping credentials. It is NOT reachable by a device paired
  // through the scoped QR/manual-code flow: neither `read-only` nor `standard`
  // carries the token, so a paired phone cannot consent to egress on the
  // operator's behalf. That is the line this scope is drawn to hold.
  {
    id: '/api/analytics/source-grant-approvals:rotate',
    method: 'POST',
    prefix: '/api/analytics/source-grant-approvals/:operationId/rotate',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/source-grant-approvals:delivery',
    method: 'POST',
    prefix: '/api/analytics/source-grant-approvals/:operationId/delivery',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:source-confirmation',
    method: 'POST',
    prefix:
      '/api/analytics/recipient-candidates/:recipientId/source-confirmation',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:source-confirmation-status',
    method: 'GET',
    prefix:
      '/api/analytics/recipient-candidates/:recipientId/source-confirmation/requests/:requestId',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  ...(['GET', 'POST', 'PUT', 'DELETE'] as const).flatMap((method) =>
    (method === 'GET'
      ? [
          '/api/analytics/saved-views',
          '/api/analytics/saved-views/:id',
          '/api/analytics/saved-views/:id/export',
        ]
      : method === 'POST'
        ? ['/api/analytics/saved-views']
        : ['/api/analytics/saved-views/:id']
    ).map((prefix) => ({
      id: `${prefix}:${method}`,
      method,
      prefix,
      exact: true,
      accountBoundPerson: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      origin: 'explicit' as const,
    })),
  ),
  {
    id: '/api/analytics/recipient-candidates:query',
    method: 'POST',
    prefix: '/api/analytics/recipient-candidates/:recipientId/query',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:outcomes',
    method: 'POST',
    prefix: '/api/analytics/recipient-candidates/:recipientId/outcomes',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:storage-preparation',
    method: 'POST',
    prefix:
      '/api/analytics/recipient-candidates/:recipientId/storage-preparation',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:sync',
    method: 'POST',
    prefix: '/api/analytics/recipient-candidates/:recipientId/sync',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:read',
    method: 'POST',
    prefix: '/api/analytics/recipient-candidates/:recipientId/read',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:credentials',
    method: 'POST',
    prefix: '/api/analytics/recipient-candidates/:recipientId/credentials',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/source-grant-approvals:request',
    method: 'POST',
    prefix: '/api/analytics/source-grant-approvals',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/source-grant-approvals:status',
    method: 'GET',
    prefix: '/api/analytics/source-grant-approvals/requests/:id',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/source-grant-approvals:receipt',
    method: 'GET',
    prefix: '/api/analytics/source-grant-approvals/:operationId',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/source-grant-approvals:revoke',
    method: 'DELETE',
    prefix: '/api/analytics/source-grant-approvals/:operationId',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:list',
    method: 'GET',
    prefix: '/api/analytics/recipient-candidates',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:prepare',
    method: 'POST',
    prefix: '/api/analytics/recipient-candidates',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:receipt',
    method: 'GET',
    prefix: '/api/analytics/recipient-candidates/:recipientId',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/recipient-candidates:cancel',
    method: 'DELETE',
    prefix: '/api/analytics/recipient-candidates/:recipientId',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/source-enrollments:list',
    method: 'GET',
    prefix: '/api/analytics/source-enrollments',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/source-enrollments:receipt',
    method: 'GET',
    prefix: '/api/analytics/source-enrollments/:operationId',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/source-enrollments:prepare',
    method: 'POST',
    prefix: '/api/analytics/source-enrollments',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/source-enrollments:cancel',
    method: 'DELETE',
    prefix: '/api/analytics/source-enrollments/:operationId',
    exact: true,
    accountBoundPerson: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/usage-telemetry:disclosure-read',
    method: 'GET',
    prefix: '/api/usage-telemetry',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/usage-telemetry/disclosure/acknowledgements:manage',
    method: 'POST',
    prefix: '/api/usage-telemetry/disclosure/acknowledgements',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/usage-telemetry/installation:manage',
    method: 'POST',
    prefix: '/api/usage-telemetry/installation',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/usage-telemetry/feedback:manage',
    method: 'POST',
    prefix: '/api/usage-telemetry/feedback',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/usage-telemetry/lite-notices:manage',
    method: 'POST',
    prefix: '/api/usage-telemetry/lite-notices',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/usage-telemetry/connection-checks:manage',
    method: 'POST',
    prefix: '/api/usage-telemetry/connection-checks',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Retaining a capture persists Task data and requires operate scope.
  {
    id: '/api/mobile-devices/projects/:slug/device-artifacts:terminal-operate',
    method: 'POST',
    prefix: '/api/mobile-devices/projects/:slug/device-artifacts',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/tasks/:taskId/review/device-capture-sessions:terminal-operate',
    method: 'GET',
    prefix: '/api/tasks/:taskId/review/device-capture-sessions',
    exact: true,
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/tasks/:taskId/review/device-recordings:terminal-operate',
    method: '*',
    prefix: '/api/tasks/:taskId/review/device-recordings',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/tasks/:taskId/review/device-repro-bundles:terminal-operate',
    method: 'POST',
    prefix: '/api/tasks/:taskId/review/device-repro-bundles',
    exact: true,
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/tasks/:taskId/review/device-captures:terminal-operate',
    method: 'POST',
    prefix: '/api/tasks/:taskId/review/device-captures',
    exact: true,
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/tasks/:taskId/review/captures:operate',
    method: 'POST',
    prefix: '/api/tasks/:taskId/review/captures',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  // Shared model discovery, requester status and published answers all
  // require a participating browser. Personal Task history stays readable.
  ...[
    '/api/tasks/:taskId/room/agent-requests/shared-capabilities',
    '/api/tasks/:taskId/room/agent-requests/shared',
    '/api/tasks/:taskId/room/agent-decisions/shared',
    '/api/tasks/:taskId/room/agent-results/shared',
    '/api/tasks/:taskId/room/agent-results/:sessionId/:turnId',
    '/api/tasks/:taskId/room/agent-results/:sessionId/:turnId/review',
  ].flatMap((prefix) =>
    READ_METHODS.map(
      (method): PairingScopeRouteRule => ({
        id: `${prefix}:${method}:operate`,
        method,
        prefix,
        exact: true,
        scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
        origin: 'explicit',
      }),
    ),
  ),
  // The preview request uses POST only so the selected file path and line
  // range stay out of URLs and proxies. It is nevertheless a bounded,
  // project-owned read: no mutation, caller-supplied root, or cross-project
  // lookup is available. Override the generic project POST family so a
  // remote read-only paired client can use it without mutation authority.
  {
    id: '/api/projects/:slug/file-preview:read',
    method: 'POST',
    prefix: '/api/projects/:slug/file-preview',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  // The attachment handoff is a distinct leaf with an intentionally bounded
  // JSON POST body. Keep its read authority explicit instead of letting a
  // future path or method change silently inherit the preview-family rule.
  {
    id: '/api/projects/:slug/file-preview/download:read',
    method: 'POST',
    prefix: '/api/projects/:slug/file-preview/download',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/projects/:slug/file-preview/visual:read',
    method: 'POST',
    prefix: '/api/projects/:slug/file-preview/visual',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  // Which of a message's path mentions are previewable files: the same
  // project-owned, root-contained read as the preview itself, answering only
  // with the subset of the caller's own paths that resolve.
  {
    id: '/api/projects/:slug/file-preview/exists:read',
    method: 'POST',
    prefix: '/api/projects/:slug/file-preview/exists',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  // Inspection reads a single already-addressed session output. Its event ID
  // is part of the URL and the route requires a strict empty body; it does
  // not mutate owner state. Match only this leaf so any future nested POST
  // remains at the orchestration family operate tier until reviewed.
  {
    id: '/api/orchestration/sessions/:threadId/outputs/:eventId/inspect:read',
    method: 'POST',
    prefix: '/api/orchestration/sessions/:threadId/outputs/:eventId/inspect',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  // A screen can expose an arbitrary app or terminal running on the operator's
  // device host. Inventory is read-only metadata; frame inspection deliberately
  // requires the stronger existing terminal authority, not ordinary read.
  {
    id: '/api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/capture:terminal-operate',
    method: 'POST',
    prefix:
      '/api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/capture',
    exact: true,
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  // #1970 managed device toolchain (personal hosts only). Status and the
  // read-only version check sit at read. Every mutation installs software
  // onto, or starts a process on, the Station host, so it needs the terminal
  // authority. The routes additionally require the operator (D5).
  ...READ_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: '/api/mobile-devices/toolchain:read',
      method,
      prefix: '/api/mobile-devices/toolchain',
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      origin: 'explicit',
    }),
  ),
  ...MUTATING_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: '/api/mobile-devices/toolchain:terminal-operate',
      method,
      prefix: '/api/mobile-devices/toolchain',
      scope: PAIRING_SCOPE_TERMINAL_OPERATE,
      origin: 'explicit',
    }),
  ),
  // D12 device shares. Reading which devices a Project may use is a read;
  // sharing or unsharing hands out (or withdraws) a host device's screen and
  // input, so it needs the terminal authority. The routes are operator-only.
  ...READ_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: '/api/mobile-devices/shares:read',
      method,
      prefix: '/api/mobile-devices/shares',
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      origin: 'explicit',
    }),
  ),
  ...MUTATING_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: '/api/mobile-devices/shares:terminal-operate',
      method,
      prefix: '/api/mobile-devices/shares',
      scope: PAIRING_SCOPE_TERMINAL_OPERATE,
      origin: 'explicit',
    }),
  ),
  // The device hub proxy streams a device screen and tunes or captures it —
  // the same standing as frame capture above, for every method, on every
  // device host (`local`, or an SSH device host, #1973).
  {
    id: '/api/mobile-devices/hosts/:hostId/hub:terminal-operate',
    method: '*',
    prefix: '/api/mobile-devices/hosts/:hostId/hub',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  // #1973 SSH device hosts (operator-only routes). Listing them is a read.
  // Adding, editing, removing, testing (runs ssh with the operator's keys),
  // enabling (installs onto and runs a process on that machine) and
  // starting all need the terminal authority, like the toolchain's own.
  ...READ_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: '/api/mobile-devices/device-hosts:read',
      method,
      prefix: '/api/mobile-devices/device-hosts',
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      origin: 'explicit',
    }),
  ),
  ...MUTATING_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: '/api/mobile-devices/device-hosts:terminal-operate',
      method,
      prefix: '/api/mobile-devices/device-hosts',
      scope: PAIRING_SCOPE_TERMINAL_OPERATE,
      origin: 'explicit',
    }),
  ),
  // Live device sessions (#1970). Starting or powering off a device changes
  // what runs on the operator's host; opening a session registers a live
  // surface that streams the device's screen and takes control input; closing
  // one ends it for every viewer. All sit on the terminal authority, like the
  // frame capture above. Reading the session list inherits the family's read
  // tier (see PAIRING_SCOPE_FAMILY_INHERITED_LEAVES).
  ...(
    [
      [
        'POST',
        '/api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/start',
      ],
      [
        'POST',
        '/api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/sessions',
      ],
      [
        'POST',
        '/api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/power-off',
      ],
      ['DELETE', '/api/mobile-devices/hosts/:hostId/sessions/:sessionId'],
    ] as const
  ).map(
    ([method, prefix]): PairingScopeRouteRule => ({
      id: `${prefix}:terminal-operate`,
      method,
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_TERMINAL_OPERATE,
      origin: 'explicit',
    }),
  ),
  // #1971 device Tools drawer. Every leaf, reads included, sits on the
  // terminal authority: the accessibility tree and the foreground app disclose
  // what is on the device's screen (the standing of a frame capture), and the
  // actions change a device on the operator's host (appearance, location,
  // app permissions, a push). The routes additionally authorize per device
  // (D12: view for reads, drive for actions) and refuse an action while
  // another controller holds the device's live-surface lease.
  {
    id: '/api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/tools:terminal-operate',
    method: '*',
    prefix:
      '/api/mobile-devices/hosts/:hostId/devices/:platform/:deviceId/tools',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  // Live surfaces (#90) stream a server-side screen (a Chromium page, later a
  // device) and inject pointer/key/text input into it. Watching exposes the
  // same private screen data as a device capture, and input is remote control
  // of a browser running as the operator — so every present and future leaf,
  // reads included, sits on the terminal authority. No leaf inherits the
  // ordinary read/operate family split.
  {
    id: '/api/live-surfaces:terminal-operate',
    method: '*',
    prefix: '/api/live-surfaces',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  // Local tools install onto the host; their routes additionally require the operator.
  {
    id: '/api/media-tools:read',
    method: 'GET',
    prefix: '/api/media-tools',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/media-tools:terminal-operate',
    method: 'POST',
    prefix: '/api/media-tools',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/transcription:operate',
    method: 'POST',
    prefix: '/api/transcription',
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  // #90 Browser pane (personal hosts only). Reads — Chromium acquisition
  // status, the session list with its action history, one session — sit at
  // read. Every mutation either drives a browser that runs ON the Station host
  // (network reach from this machine, the same standing as a terminal) or
  // installs a browser build onto it, so all of them require the terminal
  // authority rather than the ordinary operate tier. The routes additionally
  // authorize every request per Project (operator or Project admin, D5).
  ...READ_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: '/api/browser:read',
      method,
      prefix: '/api/browser',
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      origin: 'explicit',
    }),
  ),
  ...MUTATING_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: '/api/browser:terminal-operate',
      method,
      prefix: '/api/browser',
      scope: PAIRING_SCOPE_TERMINAL_OPERATE,
      origin: 'explicit',
    }),
  ),
  // Computer access: every route describes or drives the operator's own
  // desktop windows, reads included, so all need the terminal authority;
  // the routes additionally require the operator in person.
  {
    id: '/api/computer-access:terminal-operate',
    method: '*',
    prefix: '/api/computer-access',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  // Computer tools' REST side: only Station's internal requests with a
  // bound operator caller are admitted; paired credentials are refused.
  {
    id: '/api/computer-agent:terminal-operate',
    method: '*',
    prefix: '/api/computer-agent',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  // Device tools' REST side: only internal requests with bound, opted-in
  // callers are admitted. Paired credentials need terminal authority even
  // to reach the route, which then refuses them as non-internal.
  {
    id: '/api/device-agent:terminal-operate',
    method: '*',
    prefix: '/api/device-agent',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  // #90 browser tools' REST side: Station's own station-control tool code
  // is its only caller (the routes answer 404 to anything that is not the
  // internal principal). Declared so no credential reaches it by default;
  // any paired credential that did would need the terminal authority, as
  // for driving the Browser pane itself.
  {
    id: '/api/browser-agent:terminal-operate',
    method: '*',
    prefix: '/api/browser-agent',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  // #2584 `notify_user`'s REST side: Station's own station-control tool code
  // is its only caller (the route answers 404 to anything that is not the
  // internal principal, then re-verifies the forwarded caller credential).
  // Declared so no credential reaches it by default; a paired credential
  // that did would need the operate tier notification writes already take.
  {
    id: '/api/notifications/agent:orchestration-operate',
    method: '*',
    prefix: '/api/notifications/agent',
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  ...[
    '/api/projects/:slug/terminal-sessions',
    '/api/projects/:slug/terminal-sessions/:terminalId',
    // The script runner's list of the binding's package scripts (#3994).
    '/api/projects/:slug/terminal-scripts',
  ].flatMap((prefix) =>
    READ_METHODS.map(
      (method): PairingScopeRouteRule => ({
        id: `${prefix}:${method}:terminal-observe`,
        method,
        prefix,
        exact: true,
        scope: PAIRING_SCOPE_TERMINAL_OBSERVE,
        origin: 'explicit',
      }),
    ),
  ),
  ...(
    [
      { method: 'POST', prefix: '/api/projects/:slug/terminal-sessions' },
      // Running a package script starts a process (#3994).
      { method: 'POST', prefix: '/api/projects/:slug/terminal-scripts' },
      {
        method: 'POST',
        prefix: '/api/projects/:slug/terminal-sessions/:terminalId/input',
      },
      {
        method: 'POST',
        prefix: '/api/projects/:slug/terminal-sessions/:terminalId/resize',
      },
      // Restart ends and relaunches the shell (#3994): an operate action.
      {
        method: 'POST',
        prefix: '/api/projects/:slug/terminal-sessions/:terminalId/restart',
      },
      {
        method: 'DELETE',
        prefix: '/api/projects/:slug/terminal-sessions/:terminalId',
      },
    ] as const
  ).map(
    ({ method, prefix }): PairingScopeRouteRule => ({
      id: `${prefix}:${method}:terminal-operate`,
      method,
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_TERMINAL_OPERATE,
      origin: 'explicit',
    }),
  ),
  // Terminal termination kills a PTY process. It must match the dedicated
  // terminal WebSocket's `terminal:operate` authority rather than silently
  // inheriting the broader project mutation tier.
  {
    id: '/api/projects/:slug/terminals/:terminalId:terminal-operate',
    method: 'DELETE',
    prefix: '/api/projects/:slug/terminals/:terminalId',
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
  },
  // A full integration definition can contain command configuration and secret
  // environment variables. The route now omits `env` entirely, but remains at
  // operate as defense in depth: read-only devices use the metadata list and
  // cannot fetch configuration-shaped detail. More-specific read rules keep
  // icons and passive MCP-UI resource resolution available at the family read
  // tier. The embedded dialect is different: fetching it CALLS the selected
  // MCP tool, so method spelling does not make it a read and it requires
  // operate explicitly.
  {
    id: '/integrations/:id:detail-operate',
    method: 'GET',
    prefix: '/integrations/:id',
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/integrations/:serverId/ui-tools:read',
    method: 'GET',
    prefix: '/integrations/:serverId/ui-tools',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/integrations/:id/icon:read',
    method: 'GET',
    prefix: '/integrations/:id/icon',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/integrations/:serverId/ui/:toolName:read',
    method: 'GET',
    prefix: '/integrations/:serverId/ui/:toolName',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/integrations/:serverId/ui/:toolName/resource:read',
    method: 'GET',
    prefix: '/integrations/:serverId/ui/:toolName/resource',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/integrations/:serverId/ui/:toolName/embedded:operate',
    method: 'GET',
    prefix: '/integrations/:serverId/ui/:toolName/embedded',
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/integrations/:serverId/ui/:toolName/embedded:head-operate',
    method: 'HEAD',
    prefix: '/integrations/:serverId/ui/:toolName/embedded',
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  ...(['GET', 'HEAD'] as const).map((method) => ({
    id: `/api/relay-management/capabilities:${method}:read`,
    method,
    prefix: '/api/relay-management/capabilities',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit' as const,
  })),
  ...(['GET', 'HEAD'] as const).map((method) => ({
    id: `/api/relay-management:${method}:manage`,
    method,
    prefix: '/api/relay-management',
    exact: true,
    scope: PAIRING_SCOPE_RELAY_MANAGE,
    origin: 'explicit' as const,
  })),
  ...[
    '/api/relay-management/approvals',
    '/api/relay-management/approvals/revoke',
    '/api/relay-management/invitations',
    '/api/relay-management/devices/:enrollmentId/approve',
    '/api/relay-management/devices/:enrollmentId/deny',
  ].map((prefix) => ({
    id: `${prefix}:POST:manage`,
    method: 'POST' as const,
    prefix,
    exact: true,
    scope: PAIRING_SCOPE_RELAY_MANAGE,
    origin: 'explicit' as const,
  })),
  // Pairing/device management (archive#1098's access:manage) — every method,
  // one tier. Registered by `configureDevicePairingHostRoutes`, not via
  // `context.app.route`, so it is not in the prefix list above.
  ...['/api/operator/session', '/api/operator/passkeys'].map(
    (prefix): PairingScopeRouteRule => ({
      id: `${prefix}:operator-session-read`,
      method: 'GET',
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit' as const,
    }),
  ),
  {
    id: '/api/pairing/device-access-transactions/:id:read',
    method: 'GET',
    prefix: '/api/pairing/device-access-transactions/:id',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // R2a: scopes never replace the additional host-secret proof. Compiled refusal remains until R6.
  ...[
    '/api/outside-agent/clients',
    '/api/outside-agent/redirect-origins',
    '/api/outside-agent/cors-origins',
    '/api/outside-agent/requests/:id',
    '/api/outside-agent/transactions/:id',
  ].map(
    (prefix): PairingScopeRouteRule => ({
      id: `${prefix}:read`,
      method: 'GET',
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit',
      personalTokens: 'refused',
    }),
  ),
  ...[
    '/api/outside-agent/requests/:id/approval',
    '/api/outside-agent/requests/:id/denial',
    '/api/outside-agent/host/review',
    '/api/outside-agent/host/confirm',
    '/api/outside-agent/host/deny',
    '/api/outside-agent/host/register',
    '/api/outside-agent/grants/:id/change',
    '/api/outside-agent/grants/:id/revoke',
    '/api/outside-agent/redirect-origins/change',
    '/api/outside-agent/cors-origins/change',
  ].map(
    (prefix): PairingScopeRouteRule => ({
      id: `${prefix}:host`,
      method: 'POST',
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit',
      personalTokens: 'refused',
    }),
  ),
  {
    id: '/api/terminal/socket:personal-operator',
    method: 'GET',
    prefix: '/api/terminal/socket',
    exact: true,
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  // #3994: the single-use socket ticket. Minting admits a socket that can
  // only watch until each operation's own observe/operate check passes, so
  // the floor is observe; the route also requires the operator (in person
  // or one of their own devices).
  {
    id: '/api/terminal/tickets:terminal-observe',
    method: 'POST',
    prefix: '/api/terminal/tickets',
    exact: true,
    scope: PAIRING_SCOPE_TERMINAL_OBSERVE,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  // #3994: terminal history usage reads what the caller may observe; clearing
  // deletes ended terminals' output, the operate tier.
  {
    id: '/api/terminal/history:GET:terminal-observe',
    method: 'GET',
    prefix: '/api/terminal/history',
    exact: true,
    scope: PAIRING_SCOPE_TERMINAL_OBSERVE,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  // #3994: the commands agents asked to run in a conversation. Listing them
  // shows a command and its directory, the observe tier; approving one runs
  // it, and declining answers the same request, both the operate tier.
  {
    id: '/api/terminal/runs:GET:terminal-observe',
    method: 'GET',
    prefix: '/api/terminal/runs',
    exact: true,
    scope: PAIRING_SCOPE_TERMINAL_OBSERVE,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  ...['approve', 'decline'].map(
    (action): PairingScopeRouteRule => ({
      id: `/api/terminal/runs/:runId/${action}:POST:terminal-operate`,
      method: 'POST',
      prefix: `/api/terminal/runs/:runId/${action}`,
      exact: true,
      scope: PAIRING_SCOPE_TERMINAL_OPERATE,
      origin: 'explicit',
      personalTokens: 'refused',
    }),
  ),
  {
    id: '/api/terminal/history:DELETE:terminal-operate',
    method: 'DELETE',
    prefix: '/api/terminal/history',
    exact: true,
    scope: PAIRING_SCOPE_TERMINAL_OPERATE,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  {
    id: '/api/pairing:manage',
    method: '*',
    prefix: '/api/pairing',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/pairing/native-device-bindings/:bindingId:manage',
    method: 'GET',
    prefix: '/api/pairing/native-device-bindings/:bindingId',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  ...(['GET', 'POST'] as const).map((method) => ({
    id: `/api/pairing/native-relay-surfaces:${method}:manage`,
    method,
    prefix: '/api/pairing/native-relay-surfaces',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit' as const,
  })),
  // #6048: why a phone cannot reach this Station (read), and setting up or
  // removing the Tailscale Serve mapping that fixes it. The family tier; the
  // handlers additionally admit only the operator on this computer to change
  // anything.
  {
    id: '/api/pairing/reachability:GET:manage',
    method: 'GET',
    prefix: '/api/pairing/reachability',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  // #6048: whether a typed address answers as this Station before a pairing
  // code carries it. The handler admits whoever may create the code.
  {
    id: '/api/pairing/endpoint-check:POST:manage',
    method: 'POST',
    prefix: '/api/pairing/endpoint-check',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
    personalTokens: 'refused',
  },
  ...[
    '/api/pairing/reachability/tailnet',
    '/api/pairing/reachability/tailnet/remove',
  ].map(
    (prefix): PairingScopeRouteRule => ({
      id: `${prefix}:POST:manage`,
      method: 'POST',
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit',
      personalTokens: 'refused',
    }),
  ),
  {
    id: '/api/pairing/native-relay-enrollments:manage',
    method: 'GET',
    prefix: '/api/pairing/native-relay-enrollments',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/pairing/native-relay-enrollments/:enrollmentId/approve:manage',
    method: 'POST',
    prefix: '/api/pairing/native-relay-enrollments/:enrollmentId/approve',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  ...(['GET', 'HEAD'] as const).map((method) => ({
    id: `/api/auth/native-device-bindings/:bindingId/receipt:${method}:read`,
    method,
    prefix: '/api/auth/native-device-bindings/:bindingId/receipt',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit' as const,
  })),
  {
    id: '/api/pairing/native-device-bindings/:bindingId/approve:manage',
    method: 'POST',
    prefix: '/api/pairing/native-device-bindings/:bindingId/approve',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/client-presence/summary:read',
    method: 'GET',
    prefix: '/api/client-presence/summary',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  // #944: provider routing mutates an external engine's LLM destination and
  // may spend Station-held credentials in the protocol-required headers.
  // That is credential-management authority, not an ordinary ACP connection
  // mutation: no standard paired-device `orchestration:operate` credential
  // may redirect an engine or cause a stored secret to cross into it.
  ...(['set', 'disable'] as const).map(
    (action): PairingScopeRouteRule => ({
      id: `/acp/connections/:id/providers/${action}:manage`,
      method: 'POST',
      prefix: `/acp/connections/:id/providers/${action}`,
      exact: true,
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit',
    }),
  ),
  // Engine sign-in (acp-sign-in.ts): starting, reading or cancelling one, and
  // setting or clearing an engine key, sign an engine into an account, the
  // decision `engine:login` exists for (see the device-code leaves). The
  // attempt read is gated too because it carries the sign-in link. The view
  // and its re-check inherit the `/acp` family's read and operate tiers.
  ...(['sign-in/start', 'sign-in/attempt'] as const).map(
    (leaf): PairingScopeRouteRule => ({
      id: `/acp/connections/:id/${leaf}:engine-login`,
      method: '*',
      prefix: `/acp/connections/:id/${leaf}`,
      exact: true,
      scope: PAIRING_SCOPE_ENGINE_LOGIN,
      origin: 'explicit',
    }),
  ),
  // A remote task engine's vendor token: the `engine:login` decision, like
  // an ACP connection's key.
  {
    id: '/remote-task-engines/connections/:id/credential:engine-login',
    method: '*',
    prefix: '/remote-task-engines/connections/:id/credential',
    exact: true,
    scope: PAIRING_SCOPE_ENGINE_LOGIN,
    origin: 'explicit',
  },
  {
    id: '/acp/connections/:id/credentials:engine-login',
    method: '*',
    prefix: '/acp/connections/:id/credentials',
    scope: PAIRING_SCOPE_ENGINE_LOGIN,
    origin: 'explicit',
  },
  // Station-run engine sign-in (acp-sign-in.ts): starting, reading (it
  // carries the device code) or cancelling one, and signing out, are the
  // `engine:login` decision like the engine's own sign-in above.
  ...(['host-auth/login', 'host-auth/sign-out'] as const).map(
    (leaf): PairingScopeRouteRule => ({
      id: `/acp/connections/:id/${leaf}:engine-login`,
      method: '*',
      prefix: `/acp/connections/:id/${leaf}`,
      exact: true,
      scope: PAIRING_SCOPE_ENGINE_LOGIN,
      origin: 'explicit',
    }),
  ),
  // Setup reads expose an owner-scoped recipe/eligibility projection. The
  // installer includes terminal metadata only after its command/terminal guard.
  ...(
    [
      '/acp/setup',
      '/acp/registry/:id/install-terminal',
      '/acp/installation',
      '/api/github-tool',
      '/acp/connections/:id/station-tools',
    ] as const
  ).map(
    (prefix): PairingScopeRouteRule => ({
      id: `${prefix}:engine-setup-read`,
      method: 'GET',
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      origin: 'explicit',
    }),
  ),
  // Preserve the ACP operate tier. Handlers additionally require terminal and
  // host-command authority, and a current personal-owner device.
  ...(
    [
      ['POST', '/acp/installation'],
      ['DELETE', '/acp/installation'],
      ['POST', '/acp/installation/check'],
      ['POST', '/acp/installation/clear'],
      ['POST', '/api/github-tool'],
      ['DELETE', '/api/github-tool'],
    ] as const
  ).map(
    ([method, prefix]): PairingScopeRouteRule => ({
      id: `${prefix}:${method.toLowerCase()}`,
      method,
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
      origin: 'explicit',
    }),
  ),
  // Agent mutations stay person-only; launcher repair also checks host-command authority.
  ...(['station-tools', 'recommended-setup'] as const).map(
    (leaf): PairingScopeRouteRule => ({
      id: `/acp/connections/:id/${leaf}:engine-setup-operate`,
      method: 'POST',
      prefix: `/acp/connections/:id/${leaf}`,
      exact: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
      origin: 'explicit',
    }),
  ),
  // Installing a managed engine downloads and lays down code Station runs:
  // an operate-tier action, with explicit consent in the body.
  {
    id: '/acp/connections/:id/managed-install:operate',
    method: 'POST',
    prefix: '/acp/connections/:id/managed-install',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  // Re-detecting engines re-runs the host user's login shell (bounded and
  // rate-limited), so it is an operate-tier POST, never part of the read-tier
  // catalogue GET beside it.
  {
    id: '/acp/registry/recheck:operate',
    method: 'POST',
    prefix: '/acp/registry/recheck',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/orchestration/sessions/:threadId/engine-mode:operate',
    method: 'POST',
    prefix: '/api/orchestration/sessions/:threadId/engine-mode',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/orchestration/sessions/:threadId/goal:operate',
    method: 'POST',
    prefix: '/api/orchestration/sessions/:threadId/goal',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  // #4771: settling a worktree Session's output records a decision once and,
  // for a discard, removes the worktree and branch Station created. The
  // person-only, Session-mutation-gated control a paired device needs the
  // operate tier for.
  {
    id: '/api/orchestration/sessions/:threadId/worktree-settlement:operate',
    method: 'POST',
    prefix: '/api/orchestration/sessions/:threadId/worktree-settlement',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  ...READ_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: '/api/projects/:slug/worktrees:orchestration-read',
      method,
      prefix: '/api/projects/:slug/worktrees',
      exact: true,
      accountBoundPerson: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      origin: 'explicit',
    }),
  ),
  ...READ_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: '/api/projects/:slug/worktrees/sizes:orchestration-read',
      method,
      prefix: '/api/projects/:slug/worktrees/sizes',
      exact: true,
      accountBoundPerson: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      origin: 'explicit',
    }),
  ),
  // Downloading the public agent registry makes this Station reach out to
  // the network on request, so it takes the same operate tier as the re-check.
  {
    id: '/acp/registry/source/refresh:operate',
    method: 'POST',
    prefix: '/acp/registry/source/refresh',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  // archive#1097 review round 2 (HIGH), owner decision "tighten now, loosen
  // later if wanted": GET /api/environments/ssh/sessions aggregates OTHER
  // connected stations' orchestration session titles/projectSlugs/agents/
  // models across SSH transport. The server presents the stored outbound
  // peer bearer to every protected remote read; a missing/rejected bearer is
  // returned as an actionable authentication-required state — a
  // Read-only-preset device on THIS station has no standing to see that,
  // even though it can read this station's own `/api/orchestration/**`.
  // A longer, more specific `prefix` than the `/api/environments/ssh`
  // family entry above wins under `requiredPairingScope`'s longest-prefix
  // matcher (see the module docblock's "Family-granularity inheritance"
  // note) — this is the leaf override that raises just this endpoint to
  // `orchestration:operate` while the rest of the family stays
  // `orchestration:read`. See
  // `docs/security/remote-access-threat-model.md`'s "Cross-station reads".
  ...READ_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: `/api/environments/ssh/sessions:${method}`,
      method,
      prefix: '/api/environments/ssh/sessions',
      scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
      origin: 'explicit',
    }),
  ),
  // Local canonical facts only; runtime also enforces verified person and owner/tenant scope.
  {
    id: '/api/analytics/usage-export:person-read',
    method: 'GET',
    prefix: '/api/analytics/usage-export',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  // The usage rollup normally reads this Station's own receipts, but its
  // default path also queries configured peer Stations with their stored
  // bearer credentials and returns their environment identities, models, and
  // usage. That is a paired-environment relationship fact, not ordinary local
  // analytics: a standard paired device must not learn which Stations the
  // operator has connected merely because it can read local analytics. Match
  // the fleet receipt leaves below and require the scope that owns peer
  // relationship disclosure. `localOnly=1` is a request option, not a second
  // route capability, so it cannot lower the route's pairing floor.
  {
    id: '/api/analytics/landing-tax:manage',
    method: 'GET',
    prefix: '/api/analytics/landing-tax',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/usage-rollup:manage',
    method: 'GET',
    prefix: '/api/analytics/usage-rollup',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/analytics/station-usage:operator-read',
    method: 'GET',
    prefix: '/api/analytics/station-usage',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  // archive#3385: the attachment blob route is a single GET leaf, declared
  // explicitly rather than by adding an `/api/attachments` domain prefix. A
  // prefix would classify any future sibling — including a mutating one — at
  // whatever tier the generic read/mutate split produced, with nobody having
  // looked at it. Read tier is right for this one: it is the same tier as the
  // event window that hands the caller the reference in the first place, and
  // the route additionally requires the caller to be able to read a session
  // that references the blob.
  {
    id: '/api/html-replies/:sessionId/:pageId:GET',
    method: 'GET',
    prefix: '/api/html-replies/:sessionId/:pageId',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/html-replies/render:POST',
    method: 'POST',
    prefix: '/api/html-replies/render',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/html-replies/preview:POST',
    method: 'POST',
    prefix: '/api/html-replies/preview',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/attachments:GET',
    method: 'GET',
    prefix: '/api/attachments',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  // archive#4079: the board face (createBoardRoutes, routes/board.ts).
  // Declared as four exact leaves, not an `/api/board` domain prefix — a
  // prefix would give every leaf the SAME family-default tier, hiding that
  // GET and the three mutations are deliberately split. `routes/board.ts`'s
  // own `authorizeReference` gates all four leaves through the identical
  // `canReadSession`/`taskExists` reference check (there is no separate
  // per-session operate-tier authority anywhere in this codebase; see that
  // file's doc comment) — that check stays IN ADDITION to, not replaced by,
  // the pairing-scope tier below.
  //
  // archive#4181 raised the three mutation leaves to `orchestration:operate`
  // to match the sibling `/api/spatial-board` family's mutation leaves,
  // which inherit `orchestration:operate` from the family default (see
  // `PAIRING_SCOPE_DOMAIN_PREFIXES` above). Before this, a paired device
  // holding only a read-scoped credential could reach
  // POST /api/board/pin|unpin|move for any session it could read — a
  // read-only preset device could mutate a board, unlike spatial-board's
  // mutations (archive#4079's honest declaration of `authorizeReference`'s
  // enforcement made that divergence visible rather than causing it). The
  // pairing-scope tier below IS the enforcement — this table drives the HTTP
  // middleware's scope check directly (`runtime-http.ts`'s
  // `configureRuntimeSecurity`, via `EXTERNAL_SURFACE_CAPABILITY_TABLE` and
  // `pairingScopeIncludes`), so raising the declaration here is what makes a
  // read-scoped credential's POST fail closed with 403 `insufficient_scope`
  // before the route handler — and `canReadSession`/`taskExists` — ever run.
  // GET stays `orchestration:read`: it is not the sibling's divergence and
  // this issue does not touch it.
  {
    id: '/api/board:read',
    method: 'GET',
    prefix: '/api/board',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/board/pin:operate',
    method: 'POST',
    prefix: '/api/board/pin',
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/board/unpin:operate',
    method: 'POST',
    prefix: '/api/board/unpin',
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/board/move:operate',
    method: 'POST',
    prefix: '/api/board/move',
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  // archive#1398: the two fleet receipt leaves under `/monitoring`
  // serve records that NAME OTHER STATIONS — peer environmentIds, their
  // operator-facing labels, the ids of the models they contribute, and (on
  // the serve side) the fingerprints of the peers that called in. The rest of
  // the `/monitoring` family is this Station talking about itself, so these
  // leaves disclose strictly more than their family and must not inherit its
  // `orchestration:read` tier.
  //
  // Raised to `access:manage`, not `orchestration:operate` (archive#1398
  // security review, M-4). The first cut used the
  // `/api/environments/ssh/sessions` cross-station-read precedent, but that
  // reasoning does not stop where it stopped: the source of this data is the
  // outbound peer registry, and `/api/environments/peers` is gated at
  // `access:manage` precisely because knowing WHICH machines the owner has
  // paired is a relationship fact, not an operational one. At
  // `orchestration:operate` a `standard` or `delegation` preset device — the
  // default pairing preset — could read the fleet's topology here while being
  // refused it at the source, which makes the lower tier the effective one
  // and the higher gate decorative. Fleet membership is disclosed at the tier
  // that owns fleet membership.
  //
  // The receipts themselves are LOCAL-ONLY (§10 OQ-4) and are never served on
  // the peer-facing `/api/inference/**` family. Local UI and CLI callers use
  // their device session or bearer credential, whose grant carries
  // `access:manage`, so raising the tier costs supported local surfaces
  // nothing.
  ...READ_METHODS.flatMap((method): PairingScopeRouteRule[] =>
    [
      '/monitoring/fleet-routing-receipts',
      '/monitoring/fleet-serve-receipts',
    ].map((prefix) => ({
      id: `${prefix}:${method}`,
      method,
      prefix,
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit' as const,
    })),
  ),
  // archive#1423: the operator's answer-share management family. Every
  // method, one tier, the same `access:manage` ceiling `/api/pairing` uses —
  // and for the same reason, stated in one line: minting a share MINTS A
  // CREDENTIAL. It hands a third party durable read access to one of this
  // operator's answers, which is an access-granting act, not an operational
  // one.
  //
  // `access:manage` is the one scope `PAIRING_SCOPE_PRESETS` never grants to
  // any paired device (see that file's preset doc comment: "a paired device,
  // however broadly scoped, can never manage other devices or pairing offers
  // itself"). At the `/api/orchestration` family's `orchestration:operate`
  // tier instead, every `standard`- or `delegation`-preset device — the
  // DEFAULT pairing preset — could mint permanent, third-party-readable links
  // to the operator's answers, and revoke the operator's own. Reading an
  // answer and republishing it to an unbounded audience are not the same
  // authority, and the tier has to say so.
  //
  // GET is not split down to `orchestration:read`: the list names which of
  // this operator's answers have been published and to how many live links.
  // That is the same class of relationship fact `/api/environments/peers`
  // is gated at `access:manage` for, and a read/mutate split here would make
  // the higher gate on the mutation decorative (archive#1398 security review,
  // M-4).
  //
  // The share VIEW route is deliberately absent from this table: it carries
  // no pairing credential at all, is classified `public` in
  // `runtime-request-security.ts`, and authenticates its caller against the
  // share store instead.
  {
    id: '/api/shares:manage',
    method: '*',
    prefix: '/api/shares',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Telemetry ingest. A paired credential with the operate tier keeps the
  // access it had through the `/v1` family. These leaves ALSO admit a
  // telemetry producer token, the one credential that works nowhere else:
  // see {@link isTelemetryIngestRoute} and the producer seam in
  // `runtime-http.ts`. Exact, so a future `/v1/*` leaf is not ingest.
  ...TELEMETRY_INGEST_PATHS.map(
    (prefix): PairingScopeRouteRule => ({
      id: `${prefix}:POST:telemetry-ingest`,
      method: 'POST',
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
      origin: 'explicit',
    }),
  ),
  ...(
    [
      ['GET', '/v1/models'],
      ['HEAD', '/v1/models'],
      ['POST', '/v1/chat/completions'],
      ['POST', '/v1/messages'],
    ] as const
  ).map(
    ([method, prefix]): PairingScopeRouteRule => ({
      id: `${prefix}:${method}:local-inference`,
      method,
      prefix,
      exact: true,
      scope: PAIRING_SCOPE_INFERENCE_INVOKE,
      origin: 'explicit',
      personalTokens: 'refused',
    }),
  ),
  // Telemetry producer management mints and revokes ingest credentials.
  // Same ceiling as the other credential managers (`/api/shares`,
  // `/api/secret-bindings`); the handlers additionally refuse every caller
  // but the Station operator.
  {
    id: '/api/telemetry-producers:manage',
    method: '*',
    prefix: '/api/telemetry-producers',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Secret bindings are operator-managed references to credentials. Listing
  // names the available secret backends and grants; binding changes what an
  // MCP child may receive. Every declared leaf therefore has the same
  // access-management ceiling, never the integrations' normal operate tier.
  ...(
    [
      ['GET', '/api/secret-bindings'],
      ['GET', '/api/secret-bindings/integrations/:integrationId'],
      ['GET', '/api/secret-bindings/:id'],
      ['POST', '/api/secret-bindings'],
      ['PUT', '/api/secret-bindings/:id'],
      ['POST', '/api/secret-bindings/:id/revoke'],
      ['POST', '/api/secret-bindings/:id/bind'],
      ['POST', '/api/secret-bindings/:id/unbind'],
      [
        'POST',
        '/api/secret-bindings/integrations/:integrationId/migrate-stored-env',
      ],
      // Compatibility alias; new callers use the unambiguous integration path.
      ['POST', '/api/secret-bindings/:integrationId/migrate-stored-env'],
    ] as const
  ).map(
    ([method, prefix]): PairingScopeRouteRule => ({
      id: `${prefix}:${method}:manage`,
      method,
      prefix,
      scope: PAIRING_SCOPE_ACCESS_MANAGE,
      origin: 'explicit',
    }),
  ),
  // archive#2037: an exact unattended-tool grant changes what a principal may
  // do without a live operator. It is management authority, not ordinary
  // agent execution, so every grant, revoke, and audit-list leaf is raised
  // above the surrounding `/api/agents` family.
  {
    id: '/api/agents/unattended-grants:manage',
    method: '*',
    prefix: '/api/agents/unattended-grants',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Setup import reads a server-owned Codex home and writes the server's
  // local Skill namespace. It is personal configuration authority, never an
  // ordinary paired-device orchestration operation.
  {
    id: '/api/setup-imports:manage',
    method: '*',
    prefix: '/api/setup-imports',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/pull-requests:read',
    method: 'GET',
    prefix: '/api/pull-requests',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/pull-requests:head-read',
    method: 'HEAD',
    prefix: '/api/pull-requests',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/pull-requests:manage',
    method: 'POST',
    prefix: '/api/pull-requests',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/conversation-pull-requests:read',
    method: 'GET',
    prefix: '/api/conversation-pull-requests',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  ...(['POST', 'DELETE'] as const).map((method) => ({
    id: `/api/conversation-pull-requests:${method.toLowerCase()}`,
    method,
    prefix: '/api/conversation-pull-requests',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit' as const,
  })),
  // Pull request agent feedback: reading it is a conversation read; a
  // switch, a move or Send again acts on what the agent is told, the same
  // tier as linking the pull request.
  {
    id: '/api/pull-request-feedback:read',
    method: 'GET',
    prefix: '/api/pull-request-feedback',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  ...(['PUT', 'DELETE', 'POST'] as const).map((method) => ({
    id: `/api/pull-request-feedback:${method.toLowerCase()}`,
    method,
    prefix: '/api/pull-request-feedback',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit' as const,
  })),
  // archive#1131 review round 1 (HIGH, own-audit finding beyond what the
  // reviewer named): `registerPluginHostApprovalRoutes`
  // (`plugin-host-approval-routes.ts`) exists specifically so a 'trusted'
  // -tier plugin permission (e.g. `plugin.server`) can ONLY be granted
  // through what its own sibling handler's error message calls "an
  // isolated host approval channel" — `POST /api/plugins/:name/grant`
  // explicitly 403s any attempt to grant a trusted permission there.
  // Before this entry, `/api/plugins/host-approvals/**` had no override,
  // so it silently inherited the `/api/plugins` family's ordinary mutate
  // tier (`orchestration:operate`) — a tier `PAIRING_SCOPE_PRESETS.standard`
  // (the DEFAULT pairing preset, per
  // `packages/contracts/src/environment-security.ts`) already grants every
  // paired device. That means a merely `standard`-scoped remote device
  // could `POST /api/plugins/host-approvals` to open a trusted-permission
  // request and then `POST .../approve` it itself — self-granting a
  // plugin trusted capability with zero actual host-side (operator)
  // involvement, exactly undoing the isolation `/grant`'s own error
  // message promises. `access:manage` is the one scope
  // `PAIRING_SCOPE_PRESETS` never grants to ANY paired device (see that
  // file's "Read-only"/"Standard" preset doc comment: "a paired device,
  // however broadly scoped, can never manage other devices or pairing
  // offers itself") — reusing it here for the WHOLE `host-approvals`
  // sub-family (not just `/approve`) keeps every leaf under it, including
  // the two GETs, no more reachable than the operator's own local/full
  // credential, matching "isolated" literally. The local approval flow uses
  // an explicit device session or bearer credential and follows this same
  // scope check.
  {
    id: '/api/plugins/host-approvals:manage',
    method: '*',
    prefix: '/api/plugins/host-approvals',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // archive#3677 PR 2 review (BLOCKING): the Home role request family is the
  // same shape as host-approvals and needs the same override for the same
  // reason. Without it, `POST /api/plugins/home-role/requests` inherited the
  // family's ordinary mutate tier (`orchestration:operate`, in the standard
  // pairing preset) — and creating a request RETURNS the transaction-bound
  // decision-session cookie, whose entire purpose is to let its bearer
  // decide. Fetch-metadata headers only constrain browsers, so a merely
  // standard-scoped raw HTTP client could mint the cookie, forge the
  // navigation headers against the consent listener, and grant ITSELF the
  // Home role with zero operator involvement. `access:manage` is the one
  // scope no pairing preset ever grants a paired device; the sibling's
  // whole-sub-family treatment applies here identically (the status GET
  // under the prefix rides along — it reveals only pending/decided, but
  // there is no reason a standard device needs even that).
  {
    id: '/api/plugins/home-role/requests:manage',
    method: '*',
    prefix: '/api/plugins/home-role/requests',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // The peer family requires access:manage. Enrollment, credential changes
  // and chat have separate live authority checks. The outbound bearer stays
  // on this Station. Loopback and SSH callers also pass through this table.
  {
    id: '/api/environments/peers:manage',
    method: '*',
    prefix: '/api/environments/peers',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Credential-profile management can select/import account-scoped app-home
  // material and dispatch a billable verification turn. It is deliberately
  // stricter than the surrounding `/api/connections` family: no paired
  // remote credential, including the standard operate preset, may list,
  // enroll, import, enable automatic recovery, or apply a profile. The
  // `:id` segment is a route parameter, matched structurally below rather
  // than treated as a literal pathname component.
  // "Continue on <label>" on a usage-limit stop lists this Station's
  // enrolled credential profiles and switches the connection's account, the
  // same effects as credential-recovery below, so it takes the same tier
  // instead of the Session family's.
  {
    id: '/api/orchestration/sessions/:threadId/usage-limit/continue-on:manage',
    method: '*',
    prefix: '/api/orchestration/sessions/:threadId/usage-limit/continue-on',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/connections/agent/:id/credential-recovery:manage',
    method: '*',
    prefix: '/api/connections/agent/:id/credential-recovery',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // archive#3552: per-account quota. Deliberately the SAME tier as
  // credential-recovery above rather than the surrounding `/api/connections`
  // read tier, for three reasons the family default would have gotten wrong:
  //
  //  1. It ENUMERATES this Station's accounts — the same profile refs and
  //     labels credential-recovery returns, and that rule exists precisely so
  //     no paired remote credential may LIST them. A second reader of the same
  //     store at a weaker scope is a way around that control, not a new
  //     feature.
  //  2. It USES each stored credential to authenticate an outbound request.
  //     `app-home` GET, which does inherit the family tier, only stats a
  //     directory; this one spends the credential.
  //  3. It causes one outbound provider call per account, so a remote caller
  //     could use it to probe or to generate load against the user's accounts.
  //
  // It returns no token and mutates nothing, which is why it is access:manage
  // rather than something stricter still.
  {
    id: '/api/connections/agent/:id/credential-usage:manage',
    method: '*',
    prefix: '/api/connections/agent/:id/credential-usage',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Only the personal operator may use either route. Binding or changing a
  // credential requires account management, even on an owner device.
  {
    id: '/api/projects/:slug/work-items/tracker:operate',
    method: 'POST',
    prefix: '/api/projects/:slug/work-items/tracker',
    exact: true,
    scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    origin: 'explicit',
  },
  {
    id: '/api/projects/:slug/work-items/tracker/account:manage',
    method: 'POST',
    prefix: '/api/projects/:slug/work-items/tracker/account',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Quota reports account data and can start the engine with a stored credential.
  {
    id: '/api/connections/:id/quota:manage',
    method: '*',
    prefix: '/api/connections/:id/quota',
    exact: true,
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // archive#3549: enrolment. Same tier as its two neighbours above, and for a
  // sharper reason than either: it names a filesystem path inside Station's
  // profile store and the exact command that will write a credential into it.
  // That is a recipe for provisioning an account on this host, which no paired
  // remote credential should be able to read.
  //
  //
  // The device-code leaves (`…/enrolment/:ref/device-code`, POST/GET/DELETE)
  // are deliberately NOT part of this rule. They carry their own, more
  // specific rule below, at `engine:login`.
  {
    id: '/api/connections/agent/:id/enrolment:manage',
    method: '*',
    prefix: '/api/connections/agent/:id/enrolment',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  {
    id: '/api/connections/agent/:id/device-code-profiles:engine-login',
    method: '*',
    prefix: '/api/connections/agent/:id/device-code-profiles',
    scope: PAIRING_SCOPE_ENGINE_LOGIN,
    origin: 'explicit',
  },
  // The device-code leaves, which START the engine's own login as a child
  // process on this host. A LONGER, more specific prefix than the enrolment
  // family above, so it wins rather than inheriting that family's tier.
  //
  // `access:manage` was the obvious reuse and is the wrong answer in both
  // directions. The pairing UI's `standard` preset WITHHOLDS `access:manage`,
  // so gating here would close the flow to exactly the paired phone device
  // code exists for; meanwhile `access:manage` IS in
  // DEFAULT_GRANT_PAIRING_SCOPE, so the population that would have been able
  // to start a login is the migrated and scope-omitting one that never chose
  // it. Simultaneously unreachable for the intended caller and granted to an
  // unintended one.
  //
  // `engine:login` is in no preset and no default grant: it reaches a device
  // only by operator promotion, the `access:approve` posture. A preset was the
  // first choice and is unavailable — `parsePairingScope` refuses a whole
  // scope string on one unknown token, so shipping this token inside
  // `standard` would make every newly issued standard grant unparseable to any
  // peer built before it. Promotion after pairing is the only shape that is
  // both additive and backward-compatible; see the token's docblock.
  {
    id: '/api/connections/agent/:id/enrolment/:ref/device-code:engine-login',
    method: '*',
    prefix: '/api/connections/agent/:id/enrolment/:ref/device-code',
    scope: PAIRING_SCOPE_ENGINE_LOGIN,
    origin: 'explicit',
  },
  // archive#1398 (docs/design/inference-fleet.md §3.3): the fleet
  // inference family. A NEW TOP-LEVEL PREFIX rather than a leaf under
  // `/api/connections` — deliberately, and the design doc says why: this
  // table classifies at route-FAMILY granularity, so a future endpoint added
  // under a covered prefix silently inherits its family's tier. Hanging
  // inference off `/api/connections` would mean the next `/api/connections`
  // endpoint someone adds inherits `inference:invoke`, or (worse) a future
  // inference endpoint inherits `orchestration:read`. Its own prefix makes
  // "what does this family cost" answerable in one line.
  //
  // Every method, one tier: there is no read/mutate split here because the
  // read (which models does this Station contribute) and the write (generate
  // tokens on one of them) are the SAME disclosure decision — §5.2 rule 2
  // treats a model name as a meaningful signal about hardware class, spend,
  // and what the owner works on, so it is not a lower tier than invoking.
  //
  // `inference:invoke` appears in no preset except `inference` and is absent
  // from `DEFAULT_GRANT_PAIRING_SCOPE`, so no unscoped grant, no migrated
  // pre-scoping credential, and not even the operator bootstrap credential
  // reaches this family without a grant minted for it.
  {
    id: '/api/inference:invoke',
    method: '*',
    prefix: FLEET_INFERENCE_ROUTE_PREFIX,
    scope: PAIRING_SCOPE_INFERENCE_INVOKE,
    origin: 'explicit',
  },
  // archive#1398 §10 OQ-2 / §5.3: raise `GET /api/connections/model-inventory`
  // above its family's `orchestration:read` to `inference:invoke`. Same
  // longest-prefix leaf-override mechanism as the `/api/environments/ssh/
  // sessions` entry above, and the same recorded reasoning: this endpoint
  // enumerates every model this Station can launch, archive#1398 turns that list
  // into a ROUTING INPUT, and "who may enumerate my models" deserves a
  // deliberate answer rather than an inherited one. Tightening now is
  // reversible; discovering the exposure later is not.
  //
  // The PAYLOAD is narrowed in the same change, and that is not optional:
  // raising the tier alone hands the full launchable enumeration to exactly
  // the fleet-peer class the completion route's `model-not-contributed`
  // parity exists to keep from learning what this Station withheld. The leaf
  // now serves the contributed-subset projection
  // (`routes/connections/connections.ts`), the same body as
  // `GET /api/inference/manifest`. Half of §5.3 shipped would have been
  // worse than none of it.
  //
  // Blast radius, enumerated (the §12 item that gated this): the only
  // in-repo HTTP consumers were the SDK's two inventory functions
  // (`packages/sdk/src/query-domains/workspaceConnections.ts`), which had
  // ZERO call sites in this repo — no UI view, no CLI command, no MCP tool,
  // no Playwright spec, no plugin. They are renamed to
  // `fetchContributedModelManifest`/`useContributedModelManifestQuery` so
  // the payload change cannot land as a silent re-type. Local UI follows this
  // same table with its explicit credential. What the raise bites is an
  // out-of-repo SDK embedder holding a `read-only`/`standard`/`delegation`
  // credential; `docs/reference/api.md` records both changes for them.
  //
  // GET/HEAD only, mirroring the ssh/sessions override: an unanticipated
  // mutating method on this path still falls through to the family's own
  // mutate rule (a real scope), never to `undefined`.
  ...READ_METHODS.map(
    (method): PairingScopeRouteRule => ({
      id: `/api/connections/model-inventory:${method}`,
      method,
      prefix: '/api/connections/model-inventory',
      scope: PAIRING_SCOPE_INFERENCE_INVOKE,
      origin: 'explicit',
    }),
  ),
  // Paired-client threat model: a standard orchestration credential must not
  // enumerate or reconfigure this host's marketplace roots and endpoints.
  // Refresh can perform host filesystem/network reads; add, enable and remove
  // persist personal source configuration. The handlers retain operatorOnly
  // as a separate principal check, including for credentials with this scope.
  {
    id: '/api/registry/sources:manage',
    method: '*',
    prefix: '/api/registry/sources',
    scope: PAIRING_SCOPE_ACCESS_MANAGE,
    origin: 'explicit',
  },
  // Portable Kit discovery exposes only Station's read-only projection, so
  // it deliberately takes the ordinary orchestration read tier. Lifecycle
  // transitions and declared operator actions change host-owned state and
  // therefore require the operate tier. These leaves are explicit rather
  // than silently inheriting `/api/registry`: paired clients must retain
  // access to the new surface, and the split stays reviewable with the
  // contract that makes mutations opt-in and host-approved.
  {
    id: '/api/registry/kits:read',
    method: 'GET',
    prefix: '/api/registry/kits',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  {
    id: '/api/registry/kits/:id/layout:read',
    method: 'GET',
    prefix: '/api/registry/kits/:id/layout',
    scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    origin: 'explicit',
  },
  ...['disable', 'enable', 'actions'].map(
    (action): PairingScopeRouteRule => ({
      id: `/api/registry/kits/:id/${action}:operate`,
      method: 'POST',
      prefix: `/api/registry/kits/:id/${action}`,
      scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
      origin: 'explicit',
    }),
  ),
];

/**
 * Context key carrying the scope string of the credential a request actually
 * presented, published by `runtime-http.ts`'s auth middleware once it has
 * verified the credential and satisfied the route's own tier.
 *
 * It exists for the narrow class of rule the route TABLE cannot express: a
 * decision that depends on the request BODY as well as the caller's scope
 * (see `PUT /config/app`'s fleet-contribution guard in
 * `routes/system/config.ts`). The middleware must not parse bodies — it would
 * consume the stream and would have to know every route's shape — so the
 * scope travels to the handler instead.
 *
 * **Absent means this handler did not receive a pairing-scoped credential.**
 * The HTTP boundary rejects protected requests before handlers when no bearer,
 * device-session, or exact attested internal credential is present. A rule
 * reading this key can only narrow what an already authenticated caller may
 * do; it must never treat absence as authority.
 */
export const GRANTED_PAIRING_SCOPE_VAR = 'stationGrantedPairingScope';

/**
 * The minimal Hono-context shape the two accessors below need. Declared
 * structurally so this security-layer module never imports Hono's `Context`
 * generics, and so the middleware and the handler agree on one key instead of
 * both spelling a magic string.
 */
export interface PairingScopeContextStore {
  set(key: string, value: unknown): void;
  get(key: string): unknown;
}

export function setGrantedPairingScope(
  context: PairingScopeContextStore,
  scope: string,
): void {
  context.set(GRANTED_PAIRING_SCOPE_VAR, scope);
}

/** The presented credential's scope string, or `undefined` if none was presented. */
export function grantedPairingScope(
  context: PairingScopeContextStore,
): string | undefined {
  const value = context.get(GRANTED_PAIRING_SCOPE_VAR);
  return typeof value === 'string' ? value : undefined;
}

/**
 * The two methods a WebSocket auth wrapper needs, kept structural (not the
 * concrete `EnvironmentSecurityService` type) so this security-layer module
 * never depends on the services layer.
 */
export interface PairingScopeCredentialResolver {
  verifyCredential(credential: string): boolean | Promise<boolean>;
  resolveGrantedScope(
    credential: string,
  ): string | undefined | Promise<string | undefined>;
  /** The paired device (or personal token) a credential identifies, if any. */
  identifyDevice(credential: string):
    | {
        kind?: string;
        principalBinding?: { readonly kind?: string } | object;
        credentialKind?: string;
      }
    | null
    | undefined;
}

/**
 * #3586: who may never open a terminal or voice WebSocket, whatever its
 * scope. An account-bound device (or an account-tied token) is confined to
 * the account-bound HTTP allowlist, which has no terminal or voice; and a
 * personal access token is not a device, so it opens neither. A WebSocket
 * session runs outside the HTTP gates (no account check, Project membership
 * or Agent audience), so admitting either would bypass them. The terminal
 * socket ticket mint applies the same refusal on every check (#3994).
 *
 * Another Station's connection opens none either, for the same reason: what it
 * may call is a list of HTTP routes, so a socket stays closed to it by default.
 */
export function refusedOnWebSocket(
  device: ReturnType<PairingScopeCredentialResolver['identifyDevice']>,
): boolean {
  if (!device) return false;
  if (device.credentialKind === 'personal-token') return true;
  if (device.kind === 'delegation') return true;
  const binding = device.principalBinding;
  return (
    binding !== undefined &&
    'kind' in binding &&
    (binding as { kind?: string }).kind === 'account'
  );
}

/**
 * Used by the voice WebSocket first-frame auth wrapper
 * (`runtime-initialize.ts`): a credential
 * must both be valid AND carry `requiredScope` — an invalid credential is
 * rejected before `resolveGrantedScope` is even called (fail fast, and
 * never lets an unresolvable credential probe scope side channels). An
 * account-bound device, an account-tied token and any personal access token
 * are refused whatever their scope (#3586, see `refusedOnWebSocket`).
 */
export async function credentialAuthorizedForScope(
  resolver: PairingScopeCredentialResolver,
  requiredScope: PairingScope,
  credential: string,
): Promise<boolean> {
  if (!(await resolver.verifyCredential(credential))) return false;
  if (refusedOnWebSocket(resolver.identifyDevice(credential))) return false;
  const scope = await resolver.resolveGrantedScope(credential);
  return scope !== undefined && pairingScopeIncludes(scope, requiredScope);
}

/**
 * Structural resolver for the consent listener's credential check
 * (archive#3677) — the two `EnvironmentSecurityService` methods it needs,
 * kept as an interface so the security layer never depends on the services
 * layer (same posture as {@link PairingScopeCredentialResolver}).
 */
export interface ConsentDecisionCredentialResolver {
  verifyOperatorCredential(candidate: string): boolean;
  identifyDevice(
    candidate: string,
  ): { scope?: string; id?: string; name?: string; createdAt?: number } | null;
  /** #3557: the scope the credential may actually use (Station group cap). */
  resolveGrantedScope(candidate: string): string | undefined;
}

export type ConsentCredentialAuthority =
  | 'operator-credential'
  | 'device-consent-scope';

/**
 * Who may decide a {@link ConsentTransaction} with a device-session
 * credential (owner decision 1, archive#3677):
 *
 *  - the OPERATOR/local principal — proven by credential identity, NOT by a
 *    scope string. The operator bootstrap credential resolves to the frozen
 *    `DEFAULT_GRANT_PAIRING_SCOPE`, which deliberately never gains
 *    `consent:decide` (widening it would grant consent authority to every
 *    migrated/scope-omitting/continuity credential at once), so a plain
 *    `credentialAuthorizedForScope(..., 'consent:decide', ...)` would refuse
 *    the operator. This is the same enforcement shape `access:approve` uses
 *    in `environment-security-service.ts`'s `authorizeCredential`.
 *  - a paired device whose grant EXPLICITLY carries `consent:decide` —
 *    obtainable only by operator promotion (`PAIRING_SCOPE_GRANT_PATHS`); in
 *    no preset and never inherited.
 *
 * `null` refuses. Transaction-bound consent sessions (`station-consent`) are
 * a third authority verified against the transaction itself, not here.
 */
export function consentDecisionAuthority(
  resolver: ConsentDecisionCredentialResolver,
  credential: string,
): ConsentCredentialAuthority | null {
  if (resolver.verifyOperatorCredential(credential)) {
    return 'operator-credential';
  }
  const scope = resolver.resolveGrantedScope(credential);
  if (
    scope !== undefined &&
    pairingScopeIncludes(scope, PAIRING_SCOPE_CONSENT_DECIDE)
  ) {
    return 'device-consent-scope';
  }
  return null;
}

function pathMatchesPrefix(path: string, prefix: string): boolean {
  if (prefix === '') return false;
  if (prefix.includes('/:')) {
    const prefixSegments = prefix.split('/').filter(Boolean);
    const pathSegments = path.split('/').filter(Boolean);
    return (
      pathSegments.length >= prefixSegments.length &&
      prefixSegments.every(
        (segment, index) =>
          segment.startsWith(':') || segment === pathSegments[index],
      )
    );
  }
  return path === prefix || path.startsWith(`${prefix}/`);
}

function pathMatchesExact(path: string, prefix: string): boolean {
  if (prefix.includes('/:')) {
    const prefixSegments = prefix.split('/').filter(Boolean);
    const pathSegments = path.split('/').filter(Boolean);
    return (
      pathSegments.length === prefixSegments.length &&
      prefixSegments.every(
        (segment, index) =>
          segment.startsWith(':') || segment === pathSegments[index],
      )
    );
  }
  return path === prefix;
}

/**
 * archive#2000: the one authoritative classification for every externally
 * reachable Station surface. HTTP entries include ordinary REST, SSE and
 * VoltAgent RPC routes; the two dedicated WebSocket listeners and the
 * token-authenticated station-control MCP endpoint are deliberately visible
 * here too, rather than being undocumented bypasses of the pairing table.
 *
 * `pairing-scope` is enforced by the regular HTTP boundary (or the dedicated
 * WebSocket first-frame check). `public`, `mcp-token`, and `stage-grant` are deliberate
 * alternate authentication contracts, not an absent scope decision.
 * `middleware` records the Hono registrations that are not endpoints; it is
 * intentionally exact so a future `app.all('/new/*', ...)` cannot disappear
 * behind a broad middleware exception in the runtime coverage guard.
 */
export type ExternalSurfaceTransport = 'http' | 'voice-ws' | 'consent-http';
export type ExternalSurfaceCapability =
  | 'pairing-scope'
  | 'public'
  | 'mcp-token'
  | 'outside-mcp-token'
  | 'webhook-token'
  | 'stage-grant'
  | 'analytics-grant'
  | 'middleware';

export interface ExternalSurfaceCapabilityRule {
  readonly id: string;
  readonly transport: ExternalSurfaceTransport;
  readonly method:
    | 'GET'
    | 'HEAD'
    | 'POST'
    | 'PUT'
    | 'PATCH'
    | 'DELETE'
    | 'CONNECT'
    | 'OPTIONS'
    | '*';
  readonly prefix: string;
  readonly match: 'exact' | 'prefix';
  readonly capability: ExternalSurfaceCapability;
  readonly scope?: PairingScope;
  /** A concise disclosure for an intentionally unscoped/bespoke surface. */
  readonly reason?: string;
}

const STATION_CONTROL_MCP_ENDPOINT_PATH = '/mcp/station-control';

export const EXTERNAL_SURFACE_CAPABILITY_TABLE: readonly ExternalSurfaceCapabilityRule[] =
  [
    // UNWIRED(#4115): exact outside resource; its own audience/ingress validator follows the compiled refusal.
    {
      id: 'outside-mcp:get',
      transport: 'http',
      method: 'GET',
      prefix: '/mcp',
      match: 'exact',
      capability: 'outside-mcp-token',
      reason:
        'Outside-agent audience-bound bearer only; no Device or internal token authority',
    },
    {
      id: 'outside-mcp:post',
      transport: 'http',
      method: 'POST',
      prefix: '/mcp',
      match: 'exact',
      capability: 'outside-mcp-token',
      reason:
        'Outside-agent audience-bound bearer only; no Device or internal token authority',
    },
    {
      id: 'outside-mcp:delete',
      transport: 'http',
      method: 'DELETE',
      prefix: '/mcp',
      match: 'exact',
      capability: 'outside-mcp-token',
      reason:
        'Outside-agent audience-bound bearer only; no Device or internal token authority',
    },
    {
      id: 'outside-mcp:options',
      transport: 'http',
      method: 'OPTIONS',
      prefix: '/mcp',
      match: 'exact',
      capability: 'outside-mcp-token',
      reason:
        'Outside-agent audience-bound bearer only; no Device or internal token authority',
    },
    {
      id: 'outside-mcp:head',
      transport: 'http',
      method: 'HEAD',
      prefix: '/mcp',
      match: 'exact',
      capability: 'outside-mcp-token',
      reason: 'Outside MCP authenticates before returning method-not-allowed',
    },
    {
      id: 'outside-mcp:put',
      transport: 'http',
      method: 'PUT',
      prefix: '/mcp',
      match: 'exact',
      capability: 'outside-mcp-token',
      reason: 'Outside MCP authenticates before returning method-not-allowed',
    },
    {
      id: 'outside-mcp:patch',
      transport: 'http',
      method: 'PATCH',
      prefix: '/mcp',
      match: 'exact',
      capability: 'outside-mcp-token',
      reason: 'Outside MCP authenticates before returning method-not-allowed',
    },
    ...PAIRING_SCOPE_ROUTE_TABLE.map((rule) => ({
      ...rule,
      transport: 'http' as const,
      match: rule.exact ? ('exact' as const) : ('prefix' as const),
      capability: 'pairing-scope' as const,
    })),
    {
      id: 'analytics-grant:canonical-export',
      transport: 'http',
      method: 'GET',
      prefix: '/api/analytics/source-grant-export/:approvalId',
      match: 'exact',
      capability: 'analytics-grant',
      reason:
        'opaque source credential plus receiving delivery proof; current source owner/tenant/approval checked by exact export handler; no general API identity',
    },
    {
      id: 'analytics-grant:current-authorization',
      transport: 'http',
      method: 'HEAD',
      prefix: '/api/analytics/source-grant-export/:approvalId',
      match: 'exact',
      capability: 'analytics-grant',
      reason:
        'same narrow credential and current approval checks; releases no usage facts or general API identity',
    },
    // These routes are unauthenticated at the pairing boundary, but each has
    // its own narrow proof, rate limit, loopback-secret, or share-token
    // contract. Keep every exception method-specific and exact.
    // UNWIRED(#4115): exact OAuth leaves retain their own exposure/PKCE/ticket validators; compiled refusal precedes admission until R6.
    {
      id: 'public:outside-oauth-0',
      transport: 'http',
      method: 'GET',
      prefix: '/.well-known/oauth-protected-resource/mcp',
      match: 'exact',
      capability: 'public',
      reason:
        'Outside OAuth protocol validation; no Device or operator authority',
    },
    {
      id: 'public:outside-oauth-1',
      transport: 'http',
      method: 'GET',
      prefix: '/.well-known/oauth-protected-resource',
      match: 'exact',
      capability: 'public',
      reason:
        'Outside OAuth protocol validation; no Device or operator authority',
    },
    {
      id: 'public:outside-oauth-2',
      transport: 'http',
      method: 'GET',
      prefix: '/.well-known/oauth-authorization-server',
      match: 'exact',
      capability: 'public',
      reason:
        'Outside OAuth protocol validation; no Device or operator authority',
    },
    {
      id: 'public:outside-oauth-3',
      transport: 'http',
      method: 'POST',
      prefix: '/oauth/register',
      match: 'exact',
      capability: 'public',
      reason:
        'Outside OAuth protocol validation; no Device or operator authority',
    },
    {
      id: 'public:outside-oauth-4',
      transport: 'http',
      method: 'GET',
      prefix: '/oauth/authorize',
      match: 'exact',
      capability: 'public',
      reason:
        'Outside OAuth protocol validation; no Device or operator authority',
    },
    {
      id: 'public:outside-oauth-5',
      transport: 'http',
      method: 'GET',
      prefix: '/oauth/authorize/status',
      match: 'exact',
      capability: 'public',
      reason:
        'Outside OAuth protocol validation; no Device or operator authority',
    },
    {
      id: 'public:outside-oauth-6',
      transport: 'http',
      method: 'POST',
      prefix: '/oauth/authorize/complete',
      match: 'exact',
      capability: 'public',
      reason:
        'Outside OAuth protocol validation; no Device or operator authority',
    },
    {
      id: 'public:outside-oauth-7',
      transport: 'http',
      method: 'POST',
      prefix: '/oauth/token',
      match: 'exact',
      capability: 'public',
      reason:
        'Outside OAuth protocol validation; no Device or operator authority',
    },
    {
      id: 'public:outside-oauth-8',
      transport: 'http',
      method: 'OPTIONS',
      prefix: '/oauth/register',
      match: 'exact',
      capability: 'public',
      reason:
        'Outside OAuth protocol validation; no Device or operator authority',
    },
    {
      id: 'public:outside-oauth-9',
      transport: 'http',
      method: 'OPTIONS',
      prefix: '/oauth/token',
      match: 'exact',
      capability: 'public',
      reason:
        'Outside OAuth protocol validation; no Device or operator authority',
    },
    {
      id: 'public:account-auth-get',
      transport: 'http',
      method: 'GET',
      prefix: DEPLOYMENT_AUTHENTICATION_BASE_PATH,
      match: 'prefix',
      capability: 'public',
      reason:
        'operator authentication module routes; exact endpoint dispatch and account self-authentication owned by account-auth router',
    },
    {
      id: 'public:account-auth-post',
      transport: 'http',
      method: 'POST',
      prefix: DEPLOYMENT_AUTHENTICATION_BASE_PATH,
      match: 'prefix',
      capability: 'public',
      reason:
        'origin-bound operator authentication module endpoints; no Project membership or host API scope',
    },
    {
      id: 'public:station-handshake',
      transport: 'http',
      method: 'GET',
      prefix: PUBLIC_STATION_HANDSHAKE_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'public discovery document',
    },
    {
      id: 'public:station-handshake-head',
      transport: 'http',
      method: 'HEAD',
      prefix: PUBLIC_STATION_HANDSHAKE_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'explicit HEAD semantics for public discovery document',
    },
    {
      id: 'public:station-proof',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_STATION_PROOF_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'public challenge proof',
    },
    ...NATIVE_RELAY_ENROLLMENT_PATHS.map((path) => ({
      id: `native-enrollment:${path}`,
      transport: 'http' as const,
      method: 'POST' as const,
      prefix: path,
      match: 'exact' as const,
      capability: 'public' as const,
      reason:
        'fixed native enrollment bootstrap; private capability owner verifies current Pion provenance, approved transport surface and candidate proof before any effect',
    })),
    {
      id: 'public:relay-enrollment-begin',
      transport: 'http',
      method: 'POST',
      prefix: RELAY_ENROLLMENT_BEGIN_PATH,
      match: 'exact',
      capability: 'public',
      reason:
        'fresh relay challenge; handler requires verified Pion/VAI provenance and a bounded P-256 public key',
    },
    {
      id: 'public:relay-enrollment-login',
      transport: 'http',
      method: 'POST',
      prefix: RELAY_ENROLLMENT_LOGIN_PATH,
      match: 'exact',
      capability: 'public',
      reason:
        'fresh relay provider login; handler verifies a one-time key proof before pending provider creation',
    },
    {
      id: 'public:relay-enrollment-finalize',
      transport: 'http',
      method: 'POST',
      prefix: RELAY_ENROLLMENT_FINALIZE_PATH,
      match: 'exact',
      capability: 'public',
      reason:
        'operator-approved relay Device and continuation delivery; handler requires verified Pion/VAI provenance and key proof',
    },
    {
      id: 'public:relay-enrollment-activate',
      transport: 'http',
      method: 'POST',
      prefix: RELAY_ENROLLMENT_ACTIVATE_PATH,
      match: 'exact',
      capability: 'public',
      reason:
        'key-bound activation acknowledgment; handler rechecks provider, approval, continuation and pending Device state',
    },
    {
      id: 'public:pairing-local-access',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_DEVICE_PAIRING_LOCAL_ACCESS_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'direct-loopback owner-secret access review',
    },
    {
      id: 'public:pairing-local-grant',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'loopback owner-secret pairing grant',
    },
    {
      id: 'public:pairing-local-grant-startup-proof',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_STARTUP_PROOF_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'loopback owner-secret sidecar startup proof',
    },
    {
      id: 'public:pairing-local-grant-eligibility',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_ELIGIBILITY_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'loopback owner-secret local-grant eligibility answer (#2228)',
    },
    {
      id: 'public:pairing-ui-bootstrap',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'single-use launcher UI bootstrap capability',
    },
    {
      id: 'public:pairing-api-docs-launch',
      transport: 'http',
      method: 'GET',
      prefix: PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
      match: 'exact',
      capability: 'public',
      reason:
        'direct-loopback launcher page carrying no credential; the capability arrives in its URL fragment',
    },
    {
      id: 'public:host-enrollment-request',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH,
      match: 'exact',
      capability: 'public',
      reason:
        'pinned-listener host enrollment: proves a single-use nonce in the owner-only Station home',
    },
    {
      id: 'public:host-enrollment-complete',
      transport: 'http',
      method: 'POST',
      prefix: `${PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH}/:id/complete`,
      match: 'exact',
      capability: 'public',
      reason:
        'pinned-listener host enrollment: completes a reserved request against its challenge',
    },
    {
      id: 'public:pairing-ui-bootstrap-mint',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'direct-loopback owner-secret UI bootstrap capability mint',
    },
    {
      id: 'public:pairing-access-request',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'browser-origin-bound pairing request',
    },
    {
      id: 'public:pairing-request',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'public pairing offer request',
    },
    {
      id: 'public:pairing-address-status',
      transport: 'http',
      method: 'GET',
      prefix: PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
      match: 'exact',
      capability: 'public',
      reason:
        'cross-origin readable check of whether a page address is accepted',
    },
    {
      id: 'public:pairing-exchange',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'challenge-bound pairing exchange',
    },
    {
      id: 'public:answer-share-view',
      transport: 'http',
      method: 'POST',
      prefix: PUBLIC_ANSWER_SHARE_VIEW_PATH,
      match: 'exact',
      capability: 'public',
      reason: 'share-token authenticated answer view',
    },
    {
      id: 'public:liveness',
      transport: 'http',
      method: 'GET',
      prefix: '/api/system/liveness',
      match: 'exact',
      capability: 'public',
      reason: 'unauthenticated process liveness probe',
    },
    {
      id: 'public:liveness-head',
      transport: 'http',
      method: 'HEAD',
      prefix: '/api/system/liveness',
      match: 'exact',
      capability: 'public',
      reason: 'explicit HEAD semantics for public liveness probe',
    },
    {
      id: 'mcp-token:plugin-tools',
      transport: 'http',
      method: 'POST',
      prefix: '/mcp/plugin-tools',
      match: 'prefix',
      capability: 'mcp-token',
      reason:
        'Loopback peer and session credential scoped to one installed plugin server',
    },
    {
      id: 'mcp-token:oauth-proxy',
      transport: 'http',
      method: '*',
      prefix: '/mcp/oauth-proxy',
      match: 'prefix',
      capability: 'mcp-token',
      reason:
        'session and server scoped OAuth MCP credential; direct socket peer must be loopback',
    },
    {
      id: 'mcp-token:station-knowledge',
      transport: 'http',
      method: '*',
      prefix: '/mcp/station-knowledge',
      match: 'exact',
      capability: 'mcp-token',
      reason:
        'per-session Knowledge MCP token; loopback and server purpose verified by the MCP router',
    },
    {
      id: 'mcp-token:station-control',
      transport: 'http',
      method: '*',
      prefix: STATION_CONTROL_MCP_ENDPOINT_PATH,
      match: 'exact',
      capability: 'mcp-token',
      reason: 'per-session station-control MCP token',
    },
    {
      // Do not make an external CI/deploy system a paired device merely to
      // deliver one bounded event. The route itself verifies a named HMAC
      // token, timestamp, and nonce; this explicit leaf overrides the
      // `/api/webhooks` pairing family above by longest prefix.
      id: 'webhook-token:inbound',
      transport: 'http',
      method: 'POST',
      prefix: '/api/webhooks/inbound',
      match: 'exact',
      capability: 'webhook-token',
      reason: 'named HMAC inbound webhook token',
    },
    {
      // Native GitHub push webhook intake (`X-Hub-Signature-256` verified by
      // `@kontourai/telltale` per-source secret + replay + flood budget).
      id: 'webhook-token:github',
      transport: 'http',
      method: 'POST',
      prefix: '/api/webhooks/github/:sourceId',
      match: 'exact',
      capability: 'webhook-token',
      reason: 'GitHub X-Hub-Signature-256 webhook delivery',
    },
    {
      // The stage grant is complete authority for exactly one short-lived
      // upload. This leaf deliberately bypasses durable Station credentials;
      // its handler validates the stage/method/expiry-bound bearer itself.
      id: 'stage-grant:attachment-upload',
      transport: 'http',
      method: 'PUT',
      prefix: '/api/orchestration/attachment-staging/:stageId',
      match: 'exact',
      capability: 'stage-grant',
      reason: 'single-use attachment stage bearer capability',
    },
    // Hono records middleware in `app.routes` alongside externally reachable
    // endpoints. Classify the exact registrations so the guard can enumerate
    // the real runtime without giving an unknown endpoint a wildcard pass.
    {
      id: 'middleware:account-continuations',
      transport: 'http',
      method: '*',
      prefix: `${DEPLOYMENT_AUTHENTICATION_BASE_PATH}/continuations/*`,
      match: 'exact',
      capability: 'middleware',
      reason:
        'Hono body-limit and no-store middleware registration; endpoint admission still requires Origin and Device/account proof',
    },
    {
      id: 'middleware:account-auth',
      transport: 'http',
      method: '*',
      prefix: `${DEPLOYMENT_AUTHENTICATION_BASE_PATH}/*`,
      match: 'exact',
      capability: 'middleware',
      reason:
        'Hono registration for account origin, body and attempt middleware; does not admit undeclared HTTP methods',
    },
    {
      id: 'middleware:runtime-global',
      transport: 'http',
      method: '*',
      prefix: '/*',
      match: 'exact',
      capability: 'middleware',
      reason: 'Hono global middleware registration',
    },
    {
      id: 'middleware:public-cors-wildcard',
      transport: 'http',
      method: '*',
      prefix: '/.well-known/station/v1/*',
      match: 'exact',
      capability: 'middleware',
      reason: 'public discovery CORS middleware registration',
    },
    {
      id: 'middleware:public-cors-root',
      transport: 'http',
      method: '*',
      prefix: '/.well-known/station/v1',
      match: 'exact',
      capability: 'middleware',
      reason: 'public discovery CORS middleware registration',
    },
    {
      id: 'voice-ws:session',
      transport: 'voice-ws',
      method: 'CONNECT',
      prefix: '/',
      match: 'exact',
      capability: 'pairing-scope',
      scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    },
    {
      id: 'voice-ws:health',
      transport: 'voice-ws',
      method: 'CONNECT',
      prefix: '/__station/health',
      match: 'exact',
      capability: 'public',
      reason: 'listener health close handshake',
    },
    // archive#3677: the distinct-origin consent listener. A separate port,
    // never mounted on the runtime app, so `assertRuntimeHttpRouteCoverage`
    // cannot see it — it is declared here (like the voice WS listener) so the consent surface is a documented classification
    // rather than an undocumented bypass, and the listener runs its own
    // coverage assertion against these entries
    // (`src-server/runtime/consent/consent-listener.ts`).
    //
    // Both leaves carry `consent:decide`, but the scope table is only HALF
    // of the listener's authorization: the operator bootstrap credential
    // resolves to the frozen DEFAULT_GRANT_PAIRING_SCOPE (which must never
    // grow), so the listener authorizes the operator by credential identity
    // via {@link consentDecisionAuthority}, mirroring the `access:approve`
    // enforcement precedent in `environment-security-service.ts`.
    {
      id: 'consent-http:review',
      transport: 'consent-http',
      method: 'GET',
      prefix: '/consent/:id',
      match: 'prefix',
      capability: 'pairing-scope',
      scope: PAIRING_SCOPE_CONSENT_DECIDE,
    },
    {
      id: 'consent-http:decide',
      transport: 'consent-http',
      method: 'POST',
      prefix: '/consent/:id/decide',
      match: 'prefix',
      capability: 'pairing-scope',
      scope: PAIRING_SCOPE_CONSENT_DECIDE,
    },
    // #3257 (S2b): operator passkey enrollment. Public in THIS table's sense
    // (no pairing scope applies) because each handler authenticates itself:
    // it needs a paired-device or operator cookie, STATION_TRUSTED_CONSENT_ORIGIN,
    // an exact Origin on every state change, and a host-confirmed request. The
    // page and its script carry no secret and answer without a cookie.
    ...[
      '/operator/sign-in',
      '/operator/sign-in/options',
      '/operator/sign-in/complete',
      '/operator/sign-out',
    ].map((prefix) => ({
      id: `consent-http:${prefix}`,
      transport: 'consent-http' as const,
      method: '*' as const,
      prefix,
      match: 'exact' as const,
      capability: 'public' as const,
      reason:
        'operator sign-in authenticates in-handler: paired cookie, exact origin, single-use render nonce and UV assertion',
    })),
    {
      id: 'consent-http:operator-passkey-enrollment',
      transport: 'consent-http',
      method: '*',
      prefix: '/operator/passkeys/enroll',
      match: 'prefix',
      capability: 'public',
      reason:
        'operator passkey enrollment authenticates in-handler: paired-device cookie, exact consent origin, host-confirmed single-use request',
    },
    {
      id: 'consent-http:operator-passkey-enrollment-script',
      transport: 'consent-http',
      method: 'GET',
      prefix: '/operator/passkeys/enroll.js',
      match: 'exact',
      capability: 'public',
      reason: 'static enrollment page script; carries no secret',
    },
    {
      id: 'consent-http:not-found',
      transport: 'consent-http',
      method: '*',
      prefix: '*',
      match: 'exact',
      capability: 'public',
      reason: 'uniform 404 for undeclared consent-listener paths',
    },
    {
      id: 'consent-http:middleware',
      transport: 'consent-http',
      method: '*',
      prefix: '/*',
      match: 'exact',
      capability: 'middleware',
      reason: 'consent-listener security-header middleware registration',
    },
  ];

function ruleMatchesExternalSurface(
  rule: ExternalSurfaceCapabilityRule,
  method: string,
  path: string,
): boolean {
  if (rule.method !== '*' && rule.method !== method.toUpperCase()) return false;
  return rule.match === 'exact'
    ? exactRoutePathMatches(rule.prefix, path)
    : pathMatchesPrefix(path, rule.prefix);
}

/** Hono's route inventory uses `:param`; live requests contain its value. */
function exactRoutePathMatches(pattern: string, path: string): boolean {
  if (pattern === path) return true;
  const expected = pattern.split('/');
  const actual = path.split('/');
  return (
    expected.length === actual.length &&
    expected.every(
      (segment, index) => segment.startsWith(':') || segment === actual[index],
    )
  );
}

/**
 * Resolves an external route registration or request to its declared
 * capability. `undefined` means there is no approved classification and is
 * always a fail-closed result for callers.
 */
export function requiredExternalSurfaceCapability(
  transport: ExternalSurfaceTransport,
  method: string,
  path: string,
): ExternalSurfaceCapabilityRule | undefined {
  let best: ExternalSurfaceCapabilityRule | undefined;
  for (const rule of EXTERNAL_SURFACE_CAPABILITY_TABLE) {
    if (rule.transport !== transport) continue;
    if (!ruleMatchesExternalSurface(rule, method, path)) continue;
    if (
      !best ||
      rule.prefix.length > best.prefix.length ||
      (rule.prefix.length === best.prefix.length &&
        best.method === '*' &&
        rule.method !== '*')
    ) {
      best = rule;
    }
  }
  return best;
}

function requiredExternalPairingScope(
  transport: ExternalSurfaceTransport,
  method: string,
  path: string,
): PairingScope {
  const rule = requiredExternalSurfaceCapability(transport, method, path);
  if (rule?.capability !== 'pairing-scope' || !rule.scope) {
    throw new Error(
      `Missing pairing-scope classification for ${transport} ${method} ${path}`,
    );
  }
  return rule.scope;
}

/** The dedicated WebSocket servers derive their scopes from the same table. */
export const PAIRING_WS_SCOPES = {
  voice: requiredExternalPairingScope('voice-ws', 'CONNECT', '/'),
} as const satisfies Record<string, PairingScope>;

export interface RuntimeHttpRouteRegistration {
  readonly method: string;
  readonly path: string;
}

// `app.all()` accepts extension verbs too. The startup guard enumerates the
// standard HTTP methods; runtime-http resolves every actual request method
// before dispatch and rejects an undeclared extension verb (for example,
// PROPFIND) instead of treating `ALL` as a broad authorization grant.
const HonoAllMethods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

// Most mounts share /api, so include the next literal segment there.
// Parameterized prefixes ignore empty segments. Keep the original path for
// the actual match, including exact rules where empty segments matter.
function coverageFamily(path: string): string {
  const [first, second] = path.split('/').filter(Boolean);
  if (!first || first.startsWith(':')) return '';
  if (first !== 'api') return first;
  return second && !second.startsWith(':') ? `api/${second}` : '';
}

function indexHttpCoverageRules() {
  const families = new Map<string, ExternalSurfaceCapabilityRule[]>();
  for (const rule of EXTERNAL_SURFACE_CAPABILITY_TABLE) {
    if (rule.transport !== 'http') continue;
    const family = coverageFamily(rule.prefix);
    const rules = families.get(family);
    if (rules) rules.push(rule);
    else families.set(family, [rule]);
  }
  return families;
}

/** Returns every registered Hono route method that lacks a table entry. */
export function findUnclassifiedRuntimeHttpRoutes(
  routes: readonly RuntimeHttpRouteRegistration[],
): string[] {
  // Coverage needs any matching rule. Live authorization still resolves the
  // most specific rule across the entire table, including method tie-breaks.
  const families = indexHttpCoverageRules();
  const general = families.get('');
  const uncovered = new Set<string>();
  for (const route of routes) {
    const rules = families.get(coverageFamily(route.path));
    const methods =
      route.method.toUpperCase() === 'ALL'
        ? HonoAllMethods
        : [route.method.toUpperCase()];
    for (const method of methods) {
      const matches = (rule: ExternalSurfaceCapabilityRule) =>
        ruleMatchesExternalSurface(rule, method, route.path);
      if (!rules?.some(matches) && !general?.some(matches)) {
        uncovered.add(`${method} ${route.path}`);
      }
    }
  }
  return [...uncovered].sort();
}

/** Startup guard: any new Hono endpoint must be deliberately classified. */
export function assertRuntimeHttpRouteCoverage(
  routes: readonly RuntimeHttpRouteRegistration[],
): void {
  const uncovered = findUnclassifiedRuntimeHttpRoutes(routes);
  if (uncovered.length > 0) {
    throw new Error(
      `Unclassified externally reachable HTTP route(s): ${uncovered.join(', ')}`,
    );
  }
}

/**
 * archive#3677: the consent listener's own coverage guard. The listener is a
 * separate Hono app on its own port, never mounted on the runtime app, so
 * {@link assertRuntimeHttpRouteCoverage} cannot see it — this is its
 * equivalent, run at listener construction against the `consent-http`
 * entries of {@link EXTERNAL_SURFACE_CAPABILITY_TABLE}.
 */
export function assertConsentListenerRouteCoverage(
  routes: readonly RuntimeHttpRouteRegistration[],
): void {
  const uncovered = new Set<string>();
  for (const route of routes) {
    const methods =
      route.method.toUpperCase() === 'ALL'
        ? HonoAllMethods
        : [route.method.toUpperCase()];
    for (const method of methods) {
      if (
        !requiredExternalSurfaceCapability('consent-http', method, route.path)
      ) {
        uncovered.add(`${method} ${route.path}`);
      }
    }
  }
  if (uncovered.size > 0) {
    throw new Error(
      `Unclassified consent-listener route(s): ${[...uncovered].sort().join(', ')}`,
    );
  }
}

/**
 * The rule that would answer a request, or `undefined` when no rule in the
 * table matches — callers MUST treat `undefined` as deny (fail-closed),
 * never as "no scope required." Longest matching prefix wins; ties prefer
 * an exact method match over a `'*'` rule. Exposed (not just the resolved
 * scope) so the leaf-coverage guard (archive#1131) can tell whether the
 * winning rule was hand-written for this path/family (`origin: 'explicit'`)
 * or is a generic family-tier default (`origin: 'family'`) — see
 * {@link PairingScopeRouteRule.origin}.
 */
export function matchPairingScopeRule(
  method: string,
  path: string,
): PairingScopeRouteRule | undefined {
  const normalizedMethod = method.toUpperCase();
  let best: PairingScopeRouteRule | undefined;
  for (const rule of PAIRING_SCOPE_ROUTE_TABLE) {
    if (rule.method !== '*' && rule.method !== normalizedMethod) continue;
    if (
      !(rule.exact
        ? pathMatchesExact(path, rule.prefix)
        : pathMatchesPrefix(path, rule.prefix))
    )
      continue;
    if (
      !best ||
      rule.prefix.length > best.prefix.length ||
      (rule.prefix.length === best.prefix.length &&
        best.method === '*' &&
        rule.method !== '*')
    ) {
      best = rule;
    }
  }
  return best;
}

/**
 * The scope a request needs, or `undefined` when no rule in the table
 * matches — callers MUST treat `undefined` as deny (fail-closed), never as
 * "no scope required."
 */
export function requiredPairingScope(
  method: string,
  path: string,
): PairingScope | undefined {
  return matchPairingScopeRule(method, path)?.scope;
}

/**
 * archive#1131: every leaf `pairing-route-leaf-scan.ts` discovers under an
 * already-covered family prefix (a route reached only through the generic
 * {@link PAIRING_SCOPE_DOMAIN_PREFIXES} read/mutate split, `origin:
 * 'family'`) must appear here — a deliberate, one-line-per-leaf record that
 * a human looked at this exact endpoint and confirmed it is fine to take
 * its family's tier. Seeded 2026-07-28 from the full leaf surface as it
 * existed then (see PR for archive#1131's audit notes on what was checked
 * before seeding); a leaf that is MORE sensitive than its family — e.g. it
 * returns another environment's or another Station's data — needs its own
 * `PairingScopeRouteRule` override instead (see the
 * `/api/environments/ssh/sessions` entry above for the worked example),
 * not an entry here.
 *
 * A leaf reached through an `origin: 'explicit'` rule (a hand-written
 * single-purpose rule, e.g. `/api/pairing`, or the `ssh/sessions` override
 * itself) does NOT need an entry here — that rule is already the deliberate
 * decision.
 */
export interface PairingScopeFamilyInheritedLeaf {
  readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
}

export const PAIRING_SCOPE_FAMILY_INHERITED_LEAVES: readonly PairingScopeFamilyInheritedLeaf[] =
  [
    // Deleting a chat, and what the question before it says. The generic split
    // lets a device in; each route then answers only a person in one of
    // Station's apps for a chat of their own, and the copied chats only the
    // operator.
    {
      method: 'GET',
      path: '/api/orchestration/conversations/:conversationId/deletion',
    },
    { method: 'GET', path: '/api/orchestration/copied-chats' },
    { method: 'DELETE', path: '/api/orchestration/copied-chats' },
    // The staging control leaves require the authenticated current owner and
    // expose only that owner's opaque stage metadata. The PUT leaf is NOT in
    // this family list: it has the explicit stage-grant capability above.
    { method: 'GET', path: '/api/orchestration/attachment-staging/capability' },
    { method: 'POST', path: '/api/orchestration/attachment-staging/prepare' },
    { method: 'POST', path: '/api/orchestration/attachment-staging/reconcile' },
    {
      method: 'DELETE',
      path: '/api/orchestration/attachment-staging/:stageId',
    },
    // archive#4075 stage 3 slice 2: the session-agnostic presence roster.
    // It discloses which principal ids currently hold an open `/events`
    // stream (bounded, no session/thread enumeration), and the route lists
    // only principals whose sessions the caller may already read (its own
    // id, plus its personal conversation account's owners). This family's
    // `/events` stream, at the same read tier, already streams those
    // principals' sessions in full to the same caller, so who among them is
    // connected is strictly less than what the credential reads: the family
    // default tier is enough. (This no longer rests on ownerless sessions
    // being readable by every personal caller; none is readable at all.)
    { method: 'GET', path: '/api/orchestration/presence/summary' },
    // Station #90 lane D: the verified-caller projection, which stdio
    // children once read (no production client now). Internal-only at the route: every non-internal
    // principal gets a 404 whatever its scope (station-control-caller-route.ts),
    // so a paired credential at the family's read tier learns nothing.
    { method: 'GET', path: '/api/orchestration/station-control/caller' },
    // #3160 Station Control's Session tools: agent-only at the route (each
    // answers 403 `station_control_caller_required` to a request with no
    // verified station-control caller), so a paired credential at the
    // family's tier reaches nothing. Send and interrupt mutate (the family's
    // operate tier); the wait only reads.
    { method: 'POST', path: '/api/orchestration/session-control/send' },
    {
      method: 'POST',
      path: '/api/orchestration/session-control/watch-pull-request',
    },
    {
      method: 'POST',
      path: '/api/orchestration/session-control/cancel-subscription',
    },
    { method: 'POST', path: '/api/orchestration/session-control/interrupt' },
    {
      method: 'GET',
      path: '/api/orchestration/session-control/:sessionId/wait',
    },
    // #3413 Station Control's Project activity reads: agent-only at the route
    // (each answers 403 `station_control_caller_required` to a request with no
    // verified station-control caller), so a paired credential at the family's
    // tier reaches nothing. Both only read.
    { method: 'GET', path: '/api/orchestration/session-activity' },
    { method: 'GET', path: '/api/orchestration/session-activity/active-work' },
    {
      method: 'GET',
      path: '/api/orchestration/session-activity/:sessionId/digest',
    },
    // #3427 the person-facing leaves of the same reads (`station activity`,
    // `station sessions digest|wait`): owner-scoped, held to the Projects the
    // person may view, and refused to every internal request. They read
    // nothing the family's `/events` stream does not already stream to the
    // same credential, so the family's read tier is enough.
    { method: 'GET', path: '/api/orchestration/session-reads/activity' },
    {
      method: 'GET',
      path: '/api/orchestration/session-reads/:sessionId/digest',
    },
    {
      method: 'GET',
      path: '/api/orchestration/session-reads/:sessionId/turn-directory',
    },
    {
      method: 'GET',
      path: '/api/orchestration/session-reads/:sessionId/wait',
    },
    // #5868 the milestone feed (`station milestones`). The one leaf admits
    // the Station's operator only (live owner standing, checked at the route)
    // and refuses every internal request; a milestone is ids and times of
    // moments the family's `/events` stream already streams to the same
    // credential, so the read tier is enough to reach the leaf.
    { method: 'GET', path: '/api/orchestration/milestones/:projectSlug' },
    // #3413 part B work claims. The three POST leaves are agent-only at the
    // route (403 `station_control_caller_required` without a verified
    // station-control caller), and the claimant is that caller's own Session.
    // The GET leaf is the UI's read, owner-scoped to the Sessions the
    // requester may read.
    { method: 'POST', path: '/api/orchestration/work-claims' },
    {
      method: 'POST',
      path: '/api/orchestration/work-claims/:claimId/renew',
    },
    {
      method: 'POST',
      path: '/api/orchestration/work-claims/:claimId/release',
    },
    { method: 'GET', path: '/api/orchestration/work-claims' },
    // #3161 `declare_pull_request`'s REST side. Internal-only at the route: a
    // request the runtime boundary did not accept as Station's own internal
    // principal gets a 404 whatever its scope, and the session it records on
    // is the verified station-control caller's own. It writes the same
    // candidate record Station's own engine does; the family's operate tier
    // is the tier of that mutation.
    {
      method: 'POST',
      path: '/api/orchestration/station-control/declare-pull-request',
    },
    // `declare_file`: the same record for a file, by the same rule.
    {
      method: 'POST',
      path: '/api/orchestration/station-control/declare-file',
    },
    // Reactive event-driven watches (`watch_pull_request`, `watch_workflow_run`).
    // Internal-only at the route (404 otherwise) and bound to the verified
    // station-control caller's own conversation.
    {
      method: 'POST',
      path: '/api/orchestration/station-control/watch-pull-request',
    },
    {
      method: 'POST',
      path: '/api/orchestration/station-control/watch-workflow-run',
    },
    // Epic #4003 `get_task_brief`'s REST side. Internal-only at the route
    // (404 otherwise) and keyed on the verified station-control caller's own
    // Task binding, so a paired credential reaches nothing through it.
    { method: 'GET', path: '/api/orchestration/station-control/task-brief' },
    // #5067 `list_project_library` and `read_project_library_file`'s REST
    // side. Internal-only at the route (404 otherwise) and keyed on the
    // Project Station recorded for the verified caller's own Session, so a
    // paired credential reaches nothing through them. Reads only.
    {
      method: 'GET',
      path: '/api/orchestration/station-control/project-library',
    },
    {
      method: 'GET',
      path: '/api/orchestration/station-control/project-library/file',
    },
    // #4003 `task_summary_update` and `task_record`'s REST side.
    // Internal-only at the route like the leaf above; the Task they write is
    // the verified caller Session's own bound Task, and each write is one
    // bounded Task-memory revision or record version.
    { method: 'POST', path: '/api/orchestration/station-control/task-summary' },
    { method: 'POST', path: '/api/orchestration/station-control/task-record' },
    // #5065 Project memory tools' REST side. Internal-only at the route like
    // the leaves above; the Project they read and write is the verified
    // caller Session's own, and each write is one bounded note.
    {
      method: 'GET',
      path: '/api/orchestration/station-control/project-memory',
    },
    {
      method: 'POST',
      path: '/api/orchestration/station-control/project-memory',
    },
    {
      method: 'GET',
      path: '/api/orchestration/station-control/project-memory/:id',
    },
    {
      method: 'DELETE',
      path: '/api/orchestration/station-control/project-memory/:id',
    },
    { method: 'GET', path: '/api/orchestration/station-control/task-threads' },
    {
      method: 'POST',
      path: '/api/orchestration/station-control/task-thread-reply',
    },
    {
      method: 'POST',
      path: '/api/orchestration/station-control/task-thread-resolve',
    },
    // `schedule_wake_up`, `list_wake_ups`, `cancel_wake_up` and `propose_job`:
    // internal-only at the route (404 to anything the runtime boundary did not
    // accept as Station's own internal principal), acting only on the
    // verified caller's own conversation. The family tiers are the tiers of a
    // read and a mutation there.
    { method: 'POST', path: '/api/orchestration/station-control/wake-ups' },
    { method: 'GET', path: '/api/orchestration/station-control/wake-ups' },
    {
      method: 'DELETE',
      path: '/api/orchestration/station-control/wake-ups/:wakeUpId',
    },
    {
      method: 'POST',
      path: '/api/orchestration/station-control/job-proposals',
    },
    // #4830 `propose_automation_source`, `propose_automation_rule` and
    // `list_automation_proposals`: internal-only at the route like the leaves
    // above, on the verified caller's own conversation. A proposal creates
    // nothing; a person's Confirm below does.
    {
      method: 'POST',
      path: '/api/orchestration/station-control/automation-proposals/sources',
    },
    {
      method: 'POST',
      path: '/api/orchestration/station-control/automation-proposals/rules',
    },
    {
      method: 'GET',
      path: '/api/orchestration/station-control/automation-proposals',
    },
    // `terminal_run` and `terminal_read` (#3994): internal-only at the route
    // (404 otherwise), on the verified caller's own conversation. A request
    // runs nothing until a person approves it on `/api/terminal/runs`.
    {
      method: 'POST',
      path: '/api/orchestration/station-control/terminal-runs',
    },
    {
      method: 'GET',
      path: '/api/orchestration/station-control/terminal-runs/:runId',
    },
    // The person's own view of what an agent scheduled in a conversation, and
    // their Cancel and Decline. Deliberate family inheritance: the GET is
    // gated on reading the conversation, the POSTs on sending to it (the same
    // authority as the next turn), and each refuses a request that may be an
    // agent's.
    {
      method: 'GET',
      path: '/api/orchestration/agent-schedule/:conversationId',
    },
    {
      method: 'POST',
      path: '/api/orchestration/agent-schedule/:conversationId/wake-ups/:wakeUpId/cancel',
    },
    // Approve and Decline of a check-back an unconfined session's agent asked
    // for: the same gate as Cancel (sending to the conversation, never a
    // request that may be an agent's).
    {
      method: 'POST',
      path: '/api/orchestration/agent-schedule/:conversationId/wake-ups/:wakeUpId/decline',
    },
    {
      method: 'POST',
      path: '/api/orchestration/agent-schedule/:conversationId/wake-ups/:wakeUpId/approve',
    },
    {
      method: 'POST',
      path: '/api/orchestration/agent-schedule/:conversationId/job-proposals/:proposalId/decline',
    },
    // #4830: a person's Confirm and Decline of an agent's Automation
    // proposal. The same gate as the job proposal's Decline (sending to the
    // conversation, never a request that may be an agent's); Confirm also
    // requires the Station operator in person, because it creates
    // Station-wide configuration.
    {
      method: 'POST',
      path: '/api/orchestration/agent-schedule/:conversationId/automation-proposals/:proposalId/confirm',
    },
    {
      method: 'POST',
      path: '/api/orchestration/agent-schedule/:conversationId/automation-proposals/:proposalId/decline',
    },
    // #3628: the person's own coordinator designation. Every leaf reads or
    // writes only the request principal's record and refuses a request that
    // may be an agent's; designating also needs sending to the conversation.
    // No leaf is more sensitive than the family.
    { method: 'GET', path: '/api/orchestration/coordinator' },
    { method: 'GET', path: '/api/orchestration/coordinator/picture' },
    {
      method: 'GET',
      path: '/api/orchestration/station-control/coordinator-picture',
    },
    {
      method: 'POST',
      path: '/api/orchestration/station-control/coordinator-picture',
    },
    { method: 'PUT', path: '/api/orchestration/coordinator' },
    { method: 'DELETE', path: '/api/orchestration/coordinator' },
    { method: 'GET', path: '/api/orchestration/standing-agents' },
    { method: 'POST', path: '/api/orchestration/standing-agents' },
    // Orbit only reads the person's own local routines. Receipts also
    // require access to the home chat and a matching run in that chat.
    { method: 'GET', path: '/api/orchestration/standing-agents/agenda' },
    {
      method: 'GET',
      path: '/api/orchestration/standing-agents/:id/routines/:name/receipts/:logId',
    },
    { method: 'GET', path: '/api/orchestration/standing-agents/:id' },
    { method: 'PATCH', path: '/api/orchestration/standing-agents/:id' },
    { method: 'DELETE', path: '/api/orchestration/standing-agents/:id' },
    { method: 'POST', path: '/api/orchestration/standing-agents/:id/start' },
    { method: 'GET', path: '/api/orchestration/standing-agents/:id/placement' },
    {
      method: 'GET',
      path: '/api/orchestration/standing-agents/:id/event-sources',
    },
    { method: 'GET', path: '/api/orchestration/standing-agents/:id/channels' },
    { method: 'POST', path: '/api/orchestration/standing-agents/:id/channels' },
    {
      method: 'DELETE',
      path: '/api/orchestration/standing-agents/:id/channels',
    },
    { method: 'GET', path: '/api/orchestration/standing-agents/:id/routines' },
    { method: 'POST', path: '/api/orchestration/standing-agents/:id/routines' },
    {
      method: 'POST',
      path: '/api/orchestration/standing-agents/:id/routines/:name/:action',
    },
    // #2061 Boards: the family read/mutate split is exactly right here —
    // every leaf resolves its owner from the request principal and can reach
    // no other principal's records, so none is more sensitive than the family.
    { method: 'GET', path: '/api/me/preferences' },
    { method: 'PATCH', path: '/api/me/preferences' },
    // The person's own custom appearance: every leaf reads or writes only the
    // request principal's document. Keep, save, dismiss and report also
    // refuse a request that may be an agent's.
    { method: 'GET', path: '/api/me/appearance' },
    { method: 'PUT', path: '/api/me/appearance' },
    { method: 'POST', path: '/api/me/appearance/proposal' },
    { method: 'DELETE', path: '/api/me/appearance/proposal' },
    { method: 'POST', path: '/api/me/appearance/proposal/keep' },
    { method: 'POST', path: '/api/me/appearance/proposal/report' },
    { method: 'GET', path: '/api/me/appearance/library' },
    { method: 'POST', path: '/api/me/appearance/library' },
    { method: 'PATCH', path: '/api/me/appearance/library' },
    { method: 'DELETE', path: '/api/me/appearance/library' },
    { method: 'GET', path: '/api/me/notifications' },
    { method: 'POST', path: '/api/me/notifications/:id/read' },
    { method: 'DELETE', path: '/api/me/notifications/:id' },
    { method: 'GET', path: '/api/me/layouts' },
    { method: 'POST', path: '/api/me/layouts' },
    { method: 'GET', path: '/api/me/layouts/:layoutSlug' },
    { method: 'GET', path: '/api/me/layouts/:layoutSlug/open' },
    { method: 'POST', path: '/api/me/layouts/clone-project' },
    { method: 'POST', path: '/api/me/layouts/:layoutSlug/clone' },
    // #6000 writes one of the caller's own Boards, the same record
    // `POST /api/me/layouts` writes, from an installed plugin pane the caller
    // can see; it reads no other person's or Station's data.
    { method: 'POST', path: '/api/me/layouts/from-plugin-pane' },
    // #6086 reads and removes only the caller's own Boards, by what each
    // recorded when Add to my apps made it.
    { method: 'GET', path: '/api/me/layouts/from-plugin-pane/boards' },
    { method: 'POST', path: '/api/me/layouts/from-plugin-pane/remove' },
    // #5462 the same write for an installed plugin's layout: one of the
    // caller's own Boards, from a plugin the caller can see; it reads no other
    // person's or Station's data.
    { method: 'POST', path: '/api/me/layouts/from-plugin-layout' },
    // #5463 stores the order of the caller's own Boards, keyed by the
    // caller; it reads no other person's or Station's data.
    { method: 'POST', path: '/api/me/layouts/reorder' },
    { method: 'PUT', path: '/api/projects/:slug/layout-policy' },
    // #5066 whether the Project's Tasks watch the pull requests they keep. It
    // writes one Project setting; the runtime Project guard admits only the
    // owner, and no station-control tool names it.
    { method: 'PUT', path: '/api/projects/:slug/pull-request-watch' },
    // #5063 the `#general` coordinator's limits. One Project setting with
    // the same admission as the watch above: owner only, no tool names it.
    { method: 'PUT', path: '/api/projects/:slug/room-coordinator' },
    // #488 Explicitly shared Task reads retain the Project family's read tier;
    // exact membership/share/Task checks own resource visibility. Administration
    // retains the family's operate tier and separately requires Station operator.
    { method: 'GET', path: '/api/projects/:slug/shared-work' },
    { method: 'GET', path: '/api/projects/:slug/shared-work/:taskId/presence' },
    {
      method: 'POST',
      path: '/api/projects/:slug/shared-work/:taskId/presence',
    },
    { method: 'GET', path: '/api/projects/:slug/shared-work/:taskId/history' },
    { method: 'GET', path: '/api/projects/:slug/shared-work/:taskId/document' },
    {
      method: 'GET',
      path: '/api/projects/:slug/shared-work/:taskId/publication',
    },
    { method: 'PUT', path: '/api/projects/:slug/shared-work/:taskId' },
    { method: 'DELETE', path: '/api/projects/:slug/shared-work/:taskId' },
    { method: 'PUT', path: '/api/me/layouts/:layoutSlug' },
    { method: 'DELETE', path: '/api/me/layouts/:layoutSlug' },
    // #2062 promote is the one leaf in this family that writes OUTSIDE the
    // caller's own records — it publishes the Board as a project's Layout.
    // It takes the family default anyway, and deliberately: it writes through
    // the same project transaction `POST /api/projects/:slug/layouts` uses,
    // and that leaf resolves to the same `orchestration:operate` tier, so a
    // raised tier here would refuse a caller who can already perform the
    // identical write by addressing the project directly. The scope equality
    // is asserted in `pairing-route-scopes.test.ts`, not just stated here.
    //
    // SHARPENED (#2062 review BLOCKING-2): "the identical write" is a claim
    // about ADMISSION, and it was false when this comment was written —
    // promote skipped the agent-reference and working-directory refusals the
    // project route applies, so it accepted bodies that route rejected. Both
    // now derive their answer from `admitProjectLayoutWrite`. Two distinctions
    // worth keeping straight, because conflating them is what produced the
    // false claim: equal SCOPE is about who may call, equal ADMISSION is about
    // what a call may contain, and neither implies the other. This entry
    // records the first; `project-layout-admission.ts` owns the second.
    { method: 'POST', path: '/api/me/layouts/:layoutSlug/promote' },
    // Task-room transport uses the task family's read and operate tiers;
    // the room separately checks the current person's Task admission.
    { method: 'GET', path: '/api/tasks/:taskId/children' },
    { method: 'POST', path: '/api/tasks/:taskId/children' },
    { method: 'PUT', path: '/api/tasks/:taskId/parent' },
    { method: 'GET', path: '/api/tasks/:taskId/work-chats' },
    { method: 'GET', path: '/api/tasks/:taskId/work-chats/:conversationId' },
    { method: 'POST', path: '/api/tasks/:taskId/work-chats' },
    { method: 'DELETE', path: '/api/tasks/:taskId/work-chats' },
    { method: 'GET', path: '/api/tasks/:taskId/kept-pull-requests' },
    // Who changed a Task and when, for whoever may read that Task: the read
    // tier, like the Task itself, and the handler checks the reader and the
    // Plan's own reading rule again. Removing a text for good takes the
    // operate tier, which a read-only device doesn't have. That is necessary,
    // never sufficient: the handler also wants the right to change this Task,
    // and a person in Station's own window (`personInStationClientRequest`),
    // never an agent. No station-control tool names either leaf.
    { method: 'GET', path: '/api/tasks/:taskId/history' },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/history/:changeId/remove-texts',
    },
    // Derived Task lanes: the same kept pull requests for a Project's live
    // Tasks, filtered by the same per-keep session read check, with each
    // read at its exact identity through the host's own forge login (as the
    // `work-item` leaf below). Personal mode only; it changes nothing.
    { method: 'GET', path: '/api/tasks/pull-request-facts' },
    { method: 'PATCH', path: '/api/tasks/:taskId/title' },
    { method: 'GET', path: '/api/tasks/:taskId/room' },
    { method: 'GET', path: '/api/tasks/:taskId/room/history' },
    { method: 'POST', path: '/api/tasks/:taskId/room/attachments' },
    {
      method: 'GET',
      path: '/api/tasks/:taskId/room/attachments/:attachmentId',
    },
    { method: 'GET', path: '/api/tasks/:taskId/room/document' },
    { method: 'GET', path: '/api/tasks/:taskId/room/events' },
    { method: 'GET', path: '/api/tasks/:taskId/room/agent-requests' },
    // Task Output bytes remain the paired operator's local Task projection;
    // reads use the family read tier and promotion/deletion use operate.
    { method: 'GET', path: '/api/tasks/:taskId/outputs' },
    { method: 'GET', path: '/api/tasks/:taskId/outputs/:outputId' },
    { method: 'GET', path: '/api/tasks/:taskId/outputs/:outputId/content' },
    // An inert, reauthorized terminal-result projection. It omits the
    // protected Session/event tuple and has no greater sensitivity than the
    // Task read family it is mounted under.
    { method: 'GET', path: '/api/tasks/:taskId/tool-result-references' },
    { method: 'GET', path: '/api/tasks/:taskId/gate-evaluation-references' },
    { method: 'POST', path: '/api/tasks/:taskId/outputs' },
    // #3161 a person's opt-in to close the Task when its kept pull requests
    // merge. It mutates only that Task's own record, so the task family's
    // operate tier is the intended scope; no station-control tool reaches it.
    { method: 'PUT', path: '/api/tasks/:taskId/close-on-merge' },
    // #4554 resume an ended Task. The task family's operate tier (read for
    // the confirmation's GET) is necessary, never sufficient: the handler
    // also requires the operator in person and not an agent
    // (`isOperatorInPersonNotAgent`) and current Task read and execution
    // authority. No station-control tool names either leaf.
    { method: 'GET', path: '/api/tasks/:taskId/resume' },
    { method: 'POST', path: '/api/tasks/:taskId/resume' },
    // The operator reads retained results from the Task's own lead.
    { method: 'GET', path: '/api/tasks/:taskId/remote-delegations' },
    // #5064 a person reopens a Task the Project Overview auto-resolved. It
    // writes one timestamp (`overviewReopenedAt`) on that Task's own record:
    // no status transition, no dispatch, no external or provider effect, and
    // it leaves `updatedAt` alone. That is narrower than close-on-merge just
    // above, which can move a Task to `done`, and than the family's status
    // change, so the task family's operate tier is the intended scope and a
    // read-tier device cannot call it. It is also refused while the
    // `project-overview` Feature Preview is off; no station-control tool
    // reaches it.
    { method: 'POST', path: '/api/tasks/:taskId/overview-reopen' },
    // #5066 a Task's pull request watch: what it watches, its fix attempts
    // and refused agent actions (read tier), and a person's choice to watch
    // or Stop watching (operate tier, that Task's own record). No
    // station-control tool reaches either.
    { method: 'GET', path: '/api/tasks/:taskId/pull-request-watch' },
    { method: 'PUT', path: '/api/tasks/:taskId/pull-request-watch' },
    // #4003 Start Task on a board item, and the Task's linked-item header.
    // Both read one tracker item through the Station host's own `gh` login.
    // The POST reads only a ref the Project's board offers when it is
    // called, and creates a Task like `POST /api/tasks` at its operate tier.
    // The GET reads only a Task ref that entered through such a board check
    // (`TaskRecord.workItemProvenance`), and answers `unsupported` for any
    // other. The board check is a membership test on the board's current
    // listing, not proof the requester may see that repository on GitHub.
    // No station-control tool names either route.
    { method: 'POST', path: '/api/tasks/from-work-item' },
    { method: 'GET', path: '/api/tasks/:taskId/work-item' },
    // #6583 a done Task as an Open Factory benchmark case. All three answer
    // renderings and parse results only: nothing is written, started or sent
    // to a provider. The draft read uses the family read tier; the export
    // and file check are POSTs and take operate, so a read-tier device cannot
    // carry Task content out as files. The handlers also require the
    // operator in person and not an agent, current Task read access and the
    // `open-factory-benchmarks` Feature Preview; no station-control tool
    // names them.
    { method: 'GET', path: '/api/tasks/:taskId/benchmark/open-factory' },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/benchmark/open-factory/export',
    },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/benchmark/open-factory/inspect',
    },
    // #6583 replaying that case on local models, behind its own preview.
    // The engine list and the run list use the family read tier; planning,
    // starting, stopping and judging are POSTs and take operate. Starting
    // runs engines in new worktrees, so the handlers also require the
    // operator in person and not an agent, current access that may dispatch
    // this Task and both benchmark Feature Previews; no station-control tool
    // names them.
    {
      method: 'GET',
      path: '/api/tasks/:taskId/benchmark/open-factory/replay/engines',
    },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/benchmark/open-factory/replay/plan',
    },
    {
      method: 'GET',
      path: '/api/tasks/:taskId/benchmark/open-factory/replay/runs',
    },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/benchmark/open-factory/replay/runs',
    },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/benchmark/open-factory/replay/runs/:runId/cancel',
    },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/benchmark/open-factory/replay/runs/:runId/arms/:index/verdict',
    },
    // Task review exposes Task content and personal comments: sensitive to the
    // exact room/Project authority. Reads use read standing; append-only person
    // comments and transitions use operate standing. Send starts an agent turn
    // through the lead conversation inbox.
    { method: 'GET', path: '/api/tasks/:taskId/write-back' },
    { method: 'POST', path: '/api/tasks/:taskId/write-back' },
    { method: 'GET', path: '/api/tasks/:taskId/review' },
    { method: 'GET', path: '/api/tasks/:taskId/review/code' },
    { method: 'POST', path: '/api/tasks/:taskId/review/code' },
    { method: 'GET', path: '/api/tasks/:taskId/review/capture-sessions' },
    { method: 'GET', path: '/api/tasks/:taskId/review/walkthroughs' },
    {
      method: 'GET',
      path: '/api/tasks/:taskId/review/walkthroughs/:walkthroughId',
    },
    {
      method: 'GET',
      path: '/api/tasks/:taskId/review/walkthroughs/:walkthroughId/video',
    },
    {
      method: 'GET',
      path: '/api/tasks/:taskId/review/walkthroughs/:walkthroughId/frames/:frameId',
    },
    { method: 'POST', path: '/api/tasks/:taskId/review/captures' },
    {
      method: 'GET',
      path: '/api/tasks/:taskId/review/captures/:captureId/content',
    },
    { method: 'GET', path: '/api/tasks/:taskId/review/items/:kind/:id' },
    { method: 'GET', path: '/api/tasks/:taskId/review/threads/:threadId' },
    { method: 'POST', path: '/api/tasks/:taskId/review/threads' },
    { method: 'POST', path: '/api/tasks/:taskId/review/send' },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/review/threads/:threadId/replies',
    },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/review/threads/:threadId/resolve',
    },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/review/threads/:threadId/reopen',
    },
    // #4003 Task memory from the Task workspace: the summary and records of
    // the exact Task the paired caller's room authority resolves, read at
    // the read tier and written (one bounded revision or record version,
    // every earlier one kept) at the operate tier.
    { method: 'GET', path: '/api/tasks/:taskId/room/memory' },
    { method: 'GET', path: '/api/tasks/:taskId/room/memory/summary/revisions' },
    { method: 'PUT', path: '/api/tasks/:taskId/room/memory/summary' },
    { method: 'POST', path: '/api/tasks/:taskId/room/memory/records' },
    // #4003 layer 4: a done Task's promotion candidates, read at the read
    // tier; promoting one (a single knowledge record in a store of the
    // Task's own Project, never twice for one record version) or dismissing
    // one (one append-only row) at the operate tier.
    { method: 'GET', path: '/api/tasks/:taskId/room/memory/learning' },
    { method: 'POST', path: '/api/tasks/:taskId/room/memory/learning/promote' },
    { method: 'POST', path: '/api/tasks/:taskId/room/memory/learning/dismiss' },
    { method: 'DELETE', path: '/api/tasks/:taskId/outputs/:outputId' },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/declared-outputs/:sessionId/:eventId/keep',
    },
    // A Task Basis App open/revoke creates or invalidates a caller-bound
    // occurrence token. It never widens the Task's data scope, but both are
    // mutations and deliberately retain the task family's operate tier.
    { method: 'POST', path: '/api/tasks/:taskId/basis/app-read' },
    { method: 'DELETE', path: '/api/tasks/:taskId/basis/app-read' },
    // The personal Activity roster composes only current, visibility-filtered
    // room publications and an identity-free connected-client aggregate.
    { method: 'GET', path: '/api/live-activity' },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/room/agent-results/:sessionId/:turnId/review',
    },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/room/agent-results/:sessionId/:turnId/review/:threadId',
    },
    { method: 'POST', path: '/api/tasks/:taskId/room/agent-decisions/shared' },
    { method: 'POST', path: '/api/tasks/:taskId/room/agent-requests/shared' },
    {
      method: 'DELETE',
      path: '/api/tasks/:taskId/room/agent-requests/shared/:operationId',
    },
    { method: 'POST', path: '/api/tasks/:taskId/room/messages' },
    // Human review appends to the caller's authorized personal Task room;
    // it neither invokes an agent nor changes Task/workflow acceptance.
    { method: 'POST', path: '/api/tasks/:taskId/room/output-feedback' },
    { method: 'POST', path: '/api/tasks/:taskId/room/live' },
    // These mutate only the exact task document resolved from the paired
    // caller's request. They mint no cross-environment authority and expose
    // no atom graph, so the normal task operate tier is the intended scope.
    { method: 'POST', path: '/api/tasks/:taskId/room/edit-plan' },
    { method: 'POST', path: '/api/tasks/:taskId/room/batches' },
    // Session output and narrative projections remain bound to the paired
    // caller's own Session. Their GET leaves inherit read; narrative and
    // assessment replacement/removal are owner mutations and inherit operate.
    { method: 'GET', path: '/api/orchestration/sessions/:threadId/outputs' },
    // The input-reply context read (#1855) resolves ONE pending input
    // request inside the caller's own thread: it requires the request
    // principal to be current (checked before AND after the service call)
    // and passes the caller's read authority into the service, so it
    // discloses no thread the family's session reads do not already expose
    // and crosses no Environment/Station boundary. Read tier is intended.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/input-requests/:requestId',
    },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/turns/:turnId/narrative/target',
    },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/turns/:turnId/quote-source',
    },
    {
      method: 'PUT',
      path: '/api/orchestration/sessions/:threadId/turns/:turnId/narrative',
    },
    {
      method: 'DELETE',
      path: '/api/orchestration/sessions/:threadId/turns/:turnId/narrative',
    },
    {
      method: 'PUT',
      path: '/api/orchestration/sessions/:threadId/turns/:turnId/assessment',
    },
    {
      method: 'DELETE',
      path: '/api/orchestration/sessions/:threadId/turns/:turnId/assessment',
    },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/turns/:turnId/assessment/target',
    },
    {
      method: 'GET',
      path: '/api/projects/:slug/flow/runs/:runId/gates/:gateId/evaluations/:evaluationId',
    },
    // docs/decisions/remote-task-engines.md: connection settings, the
    // acknowledgement, and remote tasks. None returns a credential; the
    // handlers also refuse a request that may be an agent's.
    { method: 'GET', path: '/remote-task-engines/connections' },
    { method: 'POST', path: '/remote-task-engines/connections' },
    { method: 'GET', path: '/remote-task-engines/connections/:id' },
    { method: 'PATCH', path: '/remote-task-engines/connections/:id' },
    { method: 'DELETE', path: '/remote-task-engines/connections/:id' },
    {
      method: 'POST',
      path: '/remote-task-engines/connections/:id/acknowledgement',
    },
    {
      method: 'DELETE',
      path: '/remote-task-engines/connections/:id/acknowledgement',
    },
    { method: 'GET', path: '/remote-task-engines/connections/:id/tasks' },
    { method: 'POST', path: '/remote-task-engines/connections/:id/tasks' },
    {
      method: 'GET',
      path: '/remote-task-engines/connections/:id/tasks/:taskId',
    },
    {
      method: 'POST',
      path: '/remote-task-engines/connections/:id/tasks/:taskId/messages',
    },
    {
      method: 'POST',
      path: '/remote-task-engines/connections/:id/tasks/:taskId/cancel',
    },
    {
      method: 'POST',
      path: '/remote-task-engines/connections/:id/tasks/:taskId/sync',
    },
    {
      method: 'GET',
      path: '/remote-task-engines/connections/:id/tasks/:taskId/events',
    },
    // prettier-ignore
    { method: 'GET', path: '/acp/connections' },
    { method: 'POST', path: '/acp/connections' },
    { method: 'DELETE', path: '/acp/connections/:id' },
    { method: 'PUT', path: '/acp/connections/:id' },
    { method: 'POST', path: '/acp/connections/:id/reconnect' },
    // Same sensitivity as their siblings: the unregistered read is
    // GET /acp/connections' projection for saved connections that never
    // registered, and check re-probes a saved command (choosing none) and
    // registers it, as a repeated POST /acp/connections does.
    { method: 'GET', path: '/acp/connections/unregistered' },
    { method: 'POST', path: '/acp/connections/:id/check' },
    // The sign-in view names methods and key NAMES, never a link or a value;
    // its re-check runs the engine's status command and a handshake, as
    // check does.
    { method: 'GET', path: '/acp/connections/:id/sign-in' },
    { method: 'POST', path: '/acp/connections/:id/sign-in/check' },
    { method: 'GET', path: '/acp/registry' },
    { method: 'GET', path: '/acp/registry/source' },
    { method: 'POST', path: '/acp/registry/:id/install' },
    { method: 'GET', path: '/acp/status' },
    { method: 'GET', path: '/api/tool-library/accounts/:id' },
    { method: 'POST', path: '/api/tool-library/accounts/:id/:action' },
    { method: 'GET', path: '/api/tool-library/access' },
    { method: 'GET', path: '/api/tool-library/catalog' },
    { method: 'GET', path: '/api/tool-library/requests' },
    { method: 'POST', path: '/api/tool-library/add' },
    { method: 'POST', path: '/api/tool-library/attachments' },
    { method: 'POST', path: '/api/tool-library/sources/:id/discover' },
    { method: 'POST', path: '/api/tool-library/requests' },
    { method: 'POST', path: '/api/tool-library/requests/:id/:action' },
    { method: 'PUT', path: '/api/tool-library/projects/:slug/policy' },
    { method: 'PUT', path: '/api/tool-library/sources/:id/sharing' },
    { method: 'GET', path: '/api/tool-library/projects/:slug/agents' },
    { method: 'POST', path: '/api/tool-library/projects/:slug/agents' },
    { method: 'PUT', path: '/api/tool-library/projects/:slug/agents/:agent' },
    { method: 'GET', path: '/api/tool-library/projects/:slug/stewardship' },
    {
      method: 'POST',
      path: '/api/tool-library/projects/:slug/agents/:agent/stewardship',
    },
    { method: 'GET', path: '/api/tool-library/projects/:slug/teams' },
    { method: 'POST', path: '/api/tool-library/projects/:slug/teams' },
    { method: 'DELETE', path: '/api/tool-library/projects/:slug/teams/:team' },
    { method: 'GET', path: '/agents' },
    { method: 'POST', path: '/agents' },
    // Find-or-create the ONE Agent definition bound to a locally-detected
    // engine connection. It mutates, so it takes the family's operate tier
    // rather than its read tier — and it is strictly LESS powerful than the
    // `POST /agents` immediately above, which already inherits: this one
    // accepts no spec at all, only an `engineId`, and the service refuses any
    // id no registry identity already claims (`UnknownEngineIdentityError`),
    // so a caller cannot mint an arbitrary Agent or name through it. It reads
    // and writes only this Station's own home; it returns no other
    // Environment's or Station's data and crosses no such boundary. Nothing
    // here is more sensitive than the rest of the agent family, so an
    // explicit override would only restate the family decision.
    { method: 'POST', path: '/agents/materialize-engine' },
    { method: 'DELETE', path: '/agents/:slug' },
    { method: 'PUT', path: '/agents/:slug' },
    { method: 'GET', path: '/agents/:slug/conversations' },
    { method: 'DELETE', path: '/agents/:slug/conversations/:conversationId' },
    {
      method: 'DELETE',
      path: '/agents/:slug/conversations/:conversationId/owned',
    },
    { method: 'PATCH', path: '/agents/:slug/conversations/:conversationId' },
    // Regeneration reads and writes the same local conversation metadata as
    // PATCH, then asks this Station's configured title generator for a title.
    // It neither grants credentials nor crosses an Environment or Station
    // boundary, so it is no more sensitive than the surrounding conversation
    // mutations and deliberately inherits the agent family's operate scope.
    {
      method: 'POST',
      path: '/agents/:slug/conversations/:conversationId/regenerate-title',
    },
    // A summary is separately stored derived output for a transcript the
    // caller already has access to. Generation uses this Station's configured
    // structure model and does not cross an Environment or Station boundary,
    // so the read/operate family split remains the appropriate scope.
    {
      method: 'GET',
      path: '/agents/:slug/conversations/:conversationId/summary',
    },
    {
      method: 'POST',
      path: '/agents/:slug/conversations/:conversationId/summary',
    },
    {
      method: 'DELETE',
      path: '/agents/:slug/conversations/:conversationId/summary',
    },
    // These toggle local visibility/cache state for the same caller-authorized
    // summary. They are mutation leaves, not a wider conversation disclosure.
    {
      method: 'POST',
      path: '/agents/:slug/conversations/:conversationId/summary/dismiss',
    },
    {
      method: 'POST',
      path: '/agents/:slug/conversations/:conversationId/summary/show',
    },
    {
      method: 'POST',
      path: '/agents/:slug/conversations/:conversationId/context',
    },
    // archive#2463 (fork-and-continue) shipped this leaf without declaring it,
    // leaving the coverage gate red on main. It sits with its family: forking
    // creates a conversation from one this caller can already read, on an agent
    // in the same environment, and returns no other environment's or Station's
    // data — the same sensitivity as PATCH/DELETE and POST /context above.
    {
      method: 'POST',
      path: '/agents/:slug/conversations/:conversationId/fork',
    },
    // A paired Station continues one of its conversations here: like a fork,
    // it creates a conversation for this Agent from history, but the history
    // is the caller's own bounded record rather than one this Station holds.
    // It reads and returns nothing of any other conversation, so it is no
    // more sensitive than fork or POST /agents and takes the operate tier.
    {
      method: 'POST',
      path: '/agents/:slug/conversation-imports',
    },
    {
      method: 'GET',
      path: '/agents/:slug/conversations/:conversationId/messages',
    },
    {
      method: 'GET',
      path: '/agents/:slug/conversations/:conversationId/export',
    },
    {
      method: 'GET',
      path: '/agents/:slug/conversations/:conversationId/stats',
    },
    { method: 'GET', path: '/agents/:slug/health' },
    // #3284: an agent's MCP prompts. Listing reads the same tool servers the
    // agent's tools already use; running one reads a prompt's text back to
    // the caller, who then sends it as an ordinary turn. Neither crosses an
    // Environment or Station boundary, so both inherit the agent family.
    { method: 'GET', path: '/agents/:slug/mcp-prompts' },
    { method: 'POST', path: '/agents/:slug/mcp-prompts/run' },
    { method: 'POST', path: '/agents/:slug/invoke' },
    { method: 'POST', path: '/agents/:slug/invoke/stream' },
    // #6067: what a new chat on this Agent gets from the Station tools
    // server. It reads the Agent's own configuration, like the tools read.
    { method: 'GET', path: '/agents/:slug/station-tools' },
    { method: 'GET', path: '/agents/:slug/tools' },
    { method: 'POST', path: '/agents/:slug/tools' },
    { method: 'DELETE', path: '/agents/:slug/tools/:toolId' },
    { method: 'POST', path: '/agents/:slug/tools/:toolName' },
    { method: 'PUT', path: '/agents/:slug/tools/allowed' },
    { method: 'POST', path: '/agents/:slug/workflows' },
    { method: 'DELETE', path: '/agents/:slug/workflows/:workflowId' },
    { method: 'GET', path: '/agents/:slug/workflows/:workflowId' },
    { method: 'PUT', path: '/agents/:slug/workflows/:workflowId' },
    { method: 'GET', path: '/agents/:slug/workflows/files' },
    { method: 'GET', path: '/api/agents' },
    { method: 'GET', path: '/api/agents/:slug' },
    // Read-only execution-binding metadata for a local agent (slug ->
    // connection/engine id, archive#977's CLI classification lookup): no
    // other environment's or Station's data, no mutation — strictly less
    // sensitive than the sibling reads inherited here. (Merge-gap
    // fix-forward: archive#1142's leaf gate and archive#977's route each landed
    // green on their own base; main is red on the pair.)
    { method: 'GET', path: '/api/agents/:slug/binding' },
    { method: 'POST', path: '/api/agents/:slug/chat' },
    { method: 'GET', path: '/api/analytics/achievements' },
    { method: 'POST', path: '/api/analytics/rescan' },
    { method: 'DELETE', path: '/api/analytics/usage' },
    { method: 'GET', path: '/api/analytics/usage' },
    // Reviewed tariffs are local catalog/configuration data, not account
    // charges or a provider request. GET reads and PUT saves only that state;
    // the other all(...) methods return 405. The bound local-operator and
    // current-authority checks remain independent of the family scope.
    { method: 'GET', path: '/api/analytics/reviewed-tariffs' },
    { method: 'HEAD', path: '/api/analytics/reviewed-tariffs' },
    { method: 'POST', path: '/api/analytics/reviewed-tariffs' },
    { method: 'PUT', path: '/api/analytics/reviewed-tariffs' },
    { method: 'PATCH', path: '/api/analytics/reviewed-tariffs' },
    { method: 'DELETE', path: '/api/analytics/reviewed-tariffs' },
    { method: 'GET', path: '/api/attention' },
    // Action operations are a visibility-filtered status envelope. Creation
    // and settlement remain with the owning domain mutation; cancel inherits
    // the ordinary operation scope.
    { method: 'GET', path: '/api/action-operations' },
    { method: 'GET', path: '/api/action-operations/watch' },
    { method: 'GET', path: '/api/action-operations/:id' },
    { method: 'POST', path: '/api/action-operations/:id/cancel' },
    // Acknowledges an item in this Station's own attention inbox — a mutation
    // on local state with no cross-environment read, so the family default
    // (POST → orchestration:operate) is exactly right.
    { method: 'POST', path: '/api/attention/:id/ack' },
    { method: 'POST', path: '/api/attention/:id/ack-version' },
    { method: 'POST', path: '/api/attention/:id/snooze' },
    { method: 'DELETE', path: '/api/attention/:id/snooze' },
    { method: 'GET', path: '/api/auth/badge-photo/:id' },
    { method: 'POST', path: '/api/auth/renew' },
    // A server-bound, read-only authority fact. The desktop uses an explicit
    // false result to decide whether its own owner-only local-grant exchange
    // should supersede a legacy credential; it does not infer locality.
    { method: 'GET', path: '/api/auth/local-grant-eligibility' },
    { method: 'GET', path: '/api/auth/status' },
    // #481 groundwork: the credential-bound authority observation — an
    // authorization-neutral self-read of the caller's own resolved
    // principal, public grant tier, and the current home identity. It
    // grants nothing beyond the ordinary family read scope it already
    // requires, and adds no credential metadata to any response. GET only:
    // that is the one verb the route mounts, and the leaf scan audits
    // exactly what the source registers — a HEAD entry would be stale by
    // construction. (A HEAD request still resolves through the family's
    // READ_METHODS rule at the same read tier, and the account-bound gate
    // admits only GET/HEAD on this path, so no other verb rides this
    // audit.)
    { method: 'GET', path: '/api/auth/authority' },
    // #6019: a single-use nonce for the device proof of the Station app's
    // next privileged request. The handler issues one only to a live
    // `desktop-host` credential on the pinned listener; a nonce alone
    // authorizes nothing.
    { method: 'POST', path: '/api/auth/device-proof/nonce' },
    { method: 'GET', path: '/api/auth/history-link' },
    { method: 'POST', path: '/api/auth/history-link' },
    { method: 'GET', path: '/api/auth/history-link/conversations' },
    { method: 'POST', path: '/api/auth/terminal' },
    { method: 'GET', path: '/api/branding' },
    // #2412 (owner decision 2026-09-23): the coding family stays at its
    // family tiers, and the handlers narrow further. `POST /exec` runs a
    // shell command as the operator, so a paired device ALSO needs the
    // `coding:exec` token the operator grants it by promotion; the operator
    // in person never does (`codingExecAllowed`, coding.ts). Every leaf
    // below that takes a client path names a Project and is confined to its
    // folder (or a registered worktree of its repository); commit and push
    // are operator-only
    // (#2363). A scope rule cannot express "operate AND coding:exec" —
    // this table holds one required scope per rule — so the extra
    // requirement lives in the handler.
    { method: 'POST', path: '/api/coding/exec' },
    { method: 'GET', path: '/api/coding/files' },
    { method: 'GET', path: '/api/coding/files/content' },
    { method: 'POST', path: '/api/coding/files/create' },
    { method: 'POST', path: '/api/coding/files/delete' },
    { method: 'POST', path: '/api/coding/files/rename' },
    { method: 'GET', path: '/api/coding/files/search' },
    { method: 'GET', path: '/api/coding/git/branches' },
    { method: 'POST', path: '/api/coding/git/checkout' },
    { method: 'POST', path: '/api/coding/git/commit' },
    { method: 'GET', path: '/api/coding/git/diff' },
    { method: 'GET', path: '/api/coding/git/log' },
    { method: 'POST', path: '/api/coding/git/push' },
    { method: 'GET', path: '/api/coding/git/ready' },
    { method: 'GET', path: '/api/coding/git/status' },
    { method: 'DELETE', path: '/api/coding/git/track-changes' },
    { method: 'GET', path: '/api/coding/git/track-changes' },
    { method: 'POST', path: '/api/coding/git/track-changes' },
    { method: 'GET', path: '/api/coding/repos' },
    { method: 'GET', path: '/api/connections' },
    { method: 'POST', path: '/api/connections' },
    { method: 'DELETE', path: '/api/connections/:id' },
    { method: 'GET', path: '/api/connections/:id' },
    { method: 'PUT', path: '/api/connections/:id' },
    { method: 'POST', path: '/api/connections/:id/smoke' },
    { method: 'POST', path: '/api/connections/:id/test' },
    { method: 'DELETE', path: '/api/connections/agent/:id/app-home' },
    { method: 'GET', path: '/api/connections/agent/:id/app-home' },
    { method: 'POST', path: '/api/connections/agent/:id/app-home/import' },
    { method: 'GET', path: '/api/connections/agents' },
    // Read-only catalog of this Station's configured and discoverable runtime
    // adapters. It does not cross an Environment boundary or mutate adapter
    // state, so it inherits the connections family's orchestration:read scope.
    { method: 'GET', path: '/api/connections/agents/catalog' },
    // `GET /api/connections/model-inventory` used to sit here as a
    // family-inherited leaf. Station#1398 §10 OQ-2 gave it an explicit
    // `inference:invoke` override above, and `isLeafScopeDeclared` resolves
    // an `origin: 'explicit'` rule without consulting this list — leaving the
    // entry would assert "a human confirmed the family default is fine for
    // this leaf", which is now the opposite of the decision on record.
    { method: 'GET', path: '/api/connections/models' },
    // Read-only inventory of this Station user's file-backed and
    // orchestration-backed conversations across local agents. It widens the
    // already-classified per-agent conversation list, but does not cross an
    // environment/Station boundary and performs no mutation.
    { method: 'GET', path: '/api/conversations' },
    // Search stays inside this Station and is constrained by the same
    // per-session transcript ACL as the inventory/read routes, so its
    // sensitivity is no greater than the surrounding orchestration-read
    // family.
    { method: 'GET', path: '/api/conversations/search' },
    { method: 'GET', path: '/api/conversations/work-state' },
    { method: 'PUT', path: '/api/conversations/:id/work-state' },
    // Hides or unhides a third-party Session in the caller's own inbox only,
    // after the same Session read check; the family's mutating scope applies.
    { method: 'PUT', path: '/api/conversations/:id/inbox-hidden' },
    // Saved conversation discovery reuses person read authority or the verified agent caller scope.
    { method: 'GET', path: '/api/conversations/work/search' },
    { method: 'GET', path: '/api/conversations/:id' },
    // Authoritative conversation admission: it reads the same current-session
    // and transcript facts as the ordinary conversation surface and performs
    // no mutation, so it inherits `orchestration:read`.
    { method: 'GET', path: '/api/conversations/:id/open' },
    // #3159: a paged, bounded read of one conversation's transcript under
    // the request's own authority (station-control callers are further
    // limited to what their conversation may read). No mutation and nothing
    // beyond this Station, so it inherits `orchestration:read`.
    { method: 'GET', path: '/api/conversations/:id/read' },
    // Records the caller's own rendered conversation version. It does not
    // expose another Station's data, so the conversations family's normal
    // mutating `orchestration:operate` scope applies.
    { method: 'POST', path: '/api/conversations/:id/acknowledgement' },
    // `rename_session`'s leaf. It writes one conversation title, so the
    // family's mutating `orchestration:operate` scope applies. The handler
    // answers only a station-control tool call with a verified caller (it
    // stamps `titleSource: 'agent'`), so a paired device that reaches it is
    // refused there; the scope is the floor, not the gate.
    { method: 'POST', path: '/api/conversations/:id/agent-title' },
    { method: 'GET', path: '/api/diagnostics/bundle' },
    // #4774: this Station's host-level confinement facts before any start:
    // states and the providers' reasons with paths removed, no environment
    // value, path or credential. Less than the bundle above discloses (its
    // doctor report), so the same family read tier.
    { method: 'GET', path: '/api/diagnostics/confinement-preflight' },
    // archive#1896 logging slice 2: server log entries are redacted on
    // egress unless the caller's credential was minted with home-possession
    // (`locality: 'home-possession'` — local-grant secret, or UI-bootstrap
    // exchanged on direct loopback with no proxy). Same pairing-scope
    // tier, never weaker — locality changes redaction, not who may hit
    // the route.
    { method: 'GET', path: '/api/diagnostics/logs' },
    { method: 'GET', path: '/api/diagnostics/storage' },
    // #4470: prepares an in-app troubleshooting conversation. It writes one
    // owner-only run under this Station's own cache and returns bounded,
    // redacted facts about this Station; it reads no other Station and
    // changes no configuration. A mutating verb, so the family's
    // orchestration:operate tier applies; read-only devices are refused.
    // The handler refuses every agent caller itself.
    { method: 'POST', path: '/api/diagnostics/troubleshoot/prepare' },
    { method: 'GET', path: '/api/diff-comments' },
    { method: 'GET', path: '/api/environments/ssh' },
    { method: 'POST', path: '/api/environments/ssh' },
    { method: 'DELETE', path: '/api/environments/ssh/:id' },
    { method: 'GET', path: '/api/environments/ssh/:id' },
    { method: 'POST', path: '/api/environments/ssh/:id/connect' },
    { method: 'POST', path: '/api/environments/ssh/:id/disconnect' },
    { method: 'GET', path: '/api/environments/ssh/hosts' },
    // Read-only reachability test for a prospective computer: it writes no
    // profile and accepts no host key, but it does make an outbound SSH
    // attempt from this Station, so it stays in the family's operate tier.
    { method: 'POST', path: '/api/environments/ssh/probe' },
    { method: 'POST', path: '/api/feedback/analyze' },
    { method: 'POST', path: '/api/feedback/clear-analysis' },
    { method: 'GET', path: '/api/feedback/guidelines' },
    { method: 'DELETE', path: '/api/feedback/rate' },
    { method: 'POST', path: '/api/feedback/rate' },
    { method: 'GET', path: '/api/feedback/ratings' },
    { method: 'GET', path: '/api/feedback/status' },
    { method: 'POST', path: '/api/feedback/test' },
    { method: 'GET', path: '/api/fs/browse' },
    { method: 'GET', path: '/api/insights' },
    // Integration listing is metadata-only (`requiresEnvSecrets` is a boolean,
    // never the values). CRUD/reconnect, MCP-UI calls, and render-permission
    // changes mutate or execute within this Station and inherit operate.
    // Detail and GET-shaped MCP-UI decisions are explicit rules above.
    { method: 'GET', path: '/integrations' },
    { method: 'POST', path: '/integrations' },
    { method: 'POST', path: '/integrations/reviewed' },
    { method: 'POST', path: '/integrations/:id/environment' },
    { method: 'DELETE', path: '/integrations/:id' },
    { method: 'PUT', path: '/integrations/:id' },
    // These lifecycle leaves mutate only this Station's integration definition
    // and live tool projection. They do not read another Environment/Station or
    // reveal secret environment values, so they inherit integration operate.
    { method: 'POST', path: '/integrations/:id/enabled' },
    // #3279: the caller's own connected-account state and disconnect. They
    // read or clear only the request principal's own credential.
    { method: 'GET', path: '/integrations/:id/account' },
    { method: 'DELETE', path: '/integrations/:id/account' },
    // A resource read contacts the saved server. The handler also requires a verified person.
    { method: 'POST', path: '/integrations/:id/app-resource' },
    { method: 'POST', path: '/integrations/:id/oauth/authorize' },
    { method: 'POST', path: '/integrations/:id/oauth/callback' },
    { method: 'POST', path: '/integrations/:id/reconnect' },
    { method: 'POST', path: '/integrations/:id/events/discover' },
    { method: 'POST', path: '/integrations/:id/events/poll' },
    { method: 'POST', path: '/integrations/:id/events/stream' },
    // #3483: keeps or resets an integration's legacy trust settings in this
    // Station, like an integration edit; the handler requires the operator in
    // person and records a receipt.
    { method: 'POST', path: '/integrations/:id/trust-review' },
    // #3483: a conversation's untrusted-content mark. The read resolves
    // through the integration detail rule (operate); clearing relaxes a
    // protection within this Station and inherits integration operate, and
    // the handler further requires the operator in person.
    {
      method: 'GET',
      path: '/integrations/untrusted-content/conversations/:conversationId',
    },
    // #4828: per-engine coverage of native web reads; Station's own
    // derivation, read like the mark above.
    { method: 'GET', path: '/integrations/untrusted-content/coverage' },
    {
      method: 'POST',
      path: '/integrations/untrusted-content/conversations/:conversationId/clear',
    },
    { method: 'POST', path: '/integrations/:id/tools/apply' },
    { method: 'POST', path: '/integrations/:serverId/ui/call' },
    { method: 'POST', path: '/integrations/:serverId/ui/permissions' },
    // Initial App data has no caller-selected arguments and admits only a
    // readOnlyHint tool, but it is still a POST MCP invocation. Preserve the
    // integration family's existing operate tier rather than treating its
    // method spelling as a read-tier override.
    {
      method: 'POST',
      path: '/integrations/:serverId/ui/:toolName/initial-result',
    },
    // Status counts only readable Projects. Search uses the same visibility
    // checks and retains the family's operate requirement for POST.
    { method: 'GET', path: '/api/knowledge/status' },
    { method: 'POST', path: '/api/knowledge/search' },
    { method: 'GET', path: '/api/knowledge/memory/chat-modes' },
    { method: 'GET', path: '/api/knowledge/memory/chats/:conversationId' },
    { method: 'PUT', path: '/api/knowledge/memory/chats/:conversationId' },
    { method: 'POST', path: '/api/knowledge/memory/root' },
    { method: 'GET', path: '/api/knowledge/memory/proposals/:id/deletion' },
    { method: 'DELETE', path: '/api/knowledge/memory/proposals/:id' },
    { method: 'POST', path: '/api/knowledge/memory/proposals' },
    { method: 'GET', path: '/api/knowledge/memory/proposals' },
    { method: 'GET', path: '/api/knowledge/memory/queue' },
    { method: 'POST', path: '/api/knowledge/memory/queue/:itemId/open' },
    { method: 'POST', path: '/api/knowledge/memory/queue/:itemId/decision' },
    { method: 'GET', path: '/api/knowledge/memory/recall' },
    { method: 'GET', path: '/api/knowledge/memory/brief' },
    { method: 'GET', path: '/api/knowledge/memory/measurement' },
    { method: 'GET', path: '/api/knowledge/adapters' },
    { method: 'POST', path: '/api/knowledge/index/rebuild' },
    { method: 'POST', path: '/api/knowledge/index/search' },
    { method: 'POST', path: '/api/knowledge/migrate' },
    { method: 'GET', path: '/api/knowledge/capabilities' },
    { method: 'GET', path: '/api/knowledge/s3-sources/capabilities' },
    { method: 'GET', path: '/api/knowledge/s3-sources/profiles' },
    { method: 'GET', path: '/api/knowledge/s3-sources/projects/:projectSlug' },
    { method: 'POST', path: '/api/knowledge/s3-sources/projects/:projectSlug' },
    {
      method: 'POST',
      path: '/api/knowledge/s3-sources/projects/:projectSlug/:sourceId/disconnect',
    },
    {
      method: 'GET',
      path: '/api/knowledge/s3-sources/projects/:projectSlug/:sourceId/objects',
    },
    {
      method: 'GET',
      path: '/api/knowledge/s3-sources/projects/:projectSlug/:sourceId/object',
    },
    { method: 'POST', path: '/api/knowledge/document-imports' },
    {
      method: 'GET',
      path: '/api/knowledge/roots/:rootId/document-imports/:requestId',
    },
    {
      method: 'POST',
      path: '/api/knowledge/roots/:rootId/document-imports/:requestId/resume',
    },
    {
      method: 'GET',
      path: '/api/knowledge/roots/:rootId/document-imports/:requestId/originals/:index',
    },
    { method: 'GET', path: '/api/knowledge/roots' },
    { method: 'POST', path: '/api/knowledge/roots' },
    { method: 'DELETE', path: '/api/knowledge/roots/:id' },
    { method: 'POST', path: '/api/knowledge/roots/:id/disconnect' },
    { method: 'POST', path: '/api/knowledge/roots/:id/attach-project' },
    {
      method: 'GET',
      path: '/api/knowledge/roots/:rootId/records/:id/source-observation',
    },
    { method: 'GET', path: '/api/knowledge/roots/:rootId/graph' },
    { method: 'GET', path: '/api/knowledge/roots/:rootId/graph/neo4j' },
    { method: 'POST', path: '/api/knowledge/roots/:rootId/graph/neo4j-sync' },
    {
      method: 'GET',
      path: '/api/knowledge/roots/:rootId/graph/neo4j/shortest-path',
    },
    { method: 'GET', path: '/api/knowledge/roots/:rootId/records' },
    { method: 'POST', path: '/api/knowledge/roots/:rootId/records' },
    { method: 'GET', path: '/api/knowledge/roots/:rootId/records/:id' },
    { method: 'POST', path: '/api/knowledge/roots/:rootId/records/:id/links' },
    { method: 'POST', path: '/api/knowledge/roots/validate' },
    { method: 'GET', path: '/api/models' },
    { method: 'GET', path: '/api/models/aws-profiles' },
    { method: 'GET', path: '/api/models/capabilities' },
    { method: 'GET', path: '/api/models/pricing/:modelId' },
    { method: 'POST', path: '/api/orchestration/commands' },
    { method: 'GET', path: '/api/orchestration/commands/receipts' },
    { method: 'GET', path: '/api/orchestration/commands/receipts/:commandId' },
    // Foreground execution has the same authority boundary as durable
    // delegation: both can resolve a target Environment and run an Agent.
    // POST therefore inherits the orchestration family's operate scope.
    { method: 'POST', path: '/api/orchestration/chat' },
    { method: 'POST', path: '/api/orchestration/chat/with-private-memory' },
    {
      method: 'GET',
      path: '/api/orchestration/pane-host/:projectSlug/catalog',
    },
    {
      method: 'POST',
      path: '/api/orchestration/pane-host/:projectSlug/prepare',
    },
    {
      method: 'POST',
      path: '/api/orchestration/pane-host/:projectSlug/execute',
    },
    { method: 'POST', path: '/api/orchestration/chat/delegated' },
    { method: 'POST', path: '/api/orchestration/chat/background' },
    {
      method: 'POST',
      path: '/api/orchestration/chat/:conversationId/continue',
    },
    // Conversation handoffs and their receipts/window are confined to this
    // Station's own conversation authority. Starting a handoff mutates that
    // state, so it takes orchestration:operate; the two GET leaves only read
    // the same local handoff/transcript state, so they retain the family's
    // orchestration:read tier. None resolves another Environment or Station.
    {
      method: 'POST',
      path: '/api/orchestration/conversations/:conversationId/handoff',
    },
    {
      method: 'POST',
      path: '/api/orchestration/conversations/:conversationId/staged-handoff',
    },
    {
      method: 'DELETE',
      path: '/api/orchestration/conversations/:conversationId/handoffs/:idempotencyKey',
    },
    {
      method: 'GET',
      path: '/api/orchestration/conversations/:conversationId/handoffs/:idempotencyKey',
    },
    {
      method: 'GET',
      path: '/api/orchestration/conversations/:conversationId/event-window',
    },
    // The foreground delivery lookup: what this Station knows about one keyed
    // send. Read-only (it never sends, claims or releases), answers only from
    // this Station's own turn ledger and in-flight sends of the same caller,
    // and an unreadable conversation answers like an unknown key. A paired
    // device is its main caller (recovering a send after losing its
    // connection), so it keeps the family's orchestration:read tier.
    {
      method: 'GET',
      path: '/api/orchestration/conversations/:conversationId/turn-deliveries/:clientTurnId',
    },
    // #3568: a conversation's inbox of held follow-ups. Reading it re-checks
    // the conversation read ACL, so it keeps the family's read tier. Removing
    // a held message is its sender's own mutation of a send it already made
    // at the operate tier, which DELETE inherits from the family.
    {
      method: 'GET',
      path: '/api/orchestration/conversations/:conversationId/inbox',
    },
    // Local input admission rechecks conversation and sender authority at the operate tier.
    {
      method: 'POST',
      path: '/api/orchestration/conversations/:conversationId/inbox',
    },
    {
      method: 'DELETE',
      path: '/api/orchestration/conversations/:conversationId/inbox/:clientTurnId',
    },
    // Continue after a memory kill: sends one Station-authored message to a
    // conversation the caller may read, through its inbox and that inbox's
    // own sender check, like any other send at the operate tier.
    {
      method: 'POST',
      path: '/api/orchestration/conversations/:conversationId/memory-continuation',
    },
    // A conversation's usage tree: read-only, re-checks the Session read ACL
    // for the conversation and for every session in it, and returns only
    // usage figures this Station recorded for sessions the caller can already
    // read through the conversation `stats` leaf and the session reads at
    // this tier. A delegate on a paired Station appears only as this
    // Station's own record of it; no peer is contacted. Read tier, no
    // override.
    {
      method: 'GET',
      path: '/api/orchestration/conversations/:conversationId/usage-tree',
    },
    // Context-boundary reservations operate only on the current Station's
    // conversation authority. They neither resolve a peer environment nor
    // expose another Station's data: POST/DELETE mutate the local reservation;
    // GET reads that same tenant-scoped receipt.
    {
      method: 'POST',
      path: '/api/orchestration/conversations/:conversationId/context-boundary',
    },
    {
      method: 'GET',
      path: '/api/orchestration/conversations/:conversationId/context-boundary/:idempotencyKey',
    },
    {
      method: 'DELETE',
      path: '/api/orchestration/conversations/:conversationId/context-boundary/:idempotencyKey',
    },
    { method: 'GET', path: '/api/orchestration/session-groups' },
    { method: 'POST', path: '/api/orchestration/session-groups' },
    { method: 'GET', path: '/api/orchestration/session-groups/:groupId' },
    { method: 'POST', path: '/api/orchestration/session-groups/:groupId/run' },
    {
      method: 'POST',
      path: '/api/orchestration/session-groups/:groupId/cancel',
    },
    { method: 'POST', path: '/api/orchestration/session-groups/:groupId/sync' },
    { method: 'GET', path: '/api/orchestration/delegations' },
    { method: 'POST', path: '/api/orchestration/delegations' },
    { method: 'GET', path: '/api/orchestration/delegations/:taskId' },
    // #485 receiver request-claim slice: the exact-attempt lookup is
    // strictly LESS disclosing than `delegations/:taskId` directly above
    // at the same family read tier — it returns only a bounded closed
    // claim state (no prompts/paths/digests/transcripts) and only to the
    // verified delegation grant the claim is keyed by, which the route
    // itself enforces before any read.
    {
      method: 'GET',
      path: '/api/orchestration/delegations/attempts/:attemptId',
    },
    { method: 'POST', path: '/api/orchestration/delegations/:taskId/continue' },
    { method: 'GET', path: '/api/orchestration/delegations/:taskId/events' },
    {
      method: 'POST',
      path: '/api/orchestration/delegations/:taskId/interrupt',
    },
    { method: 'POST', path: '/api/orchestration/delegations/:taskId/respond' },
    { method: 'POST', path: '/api/orchestration/delegations/options' },
    { method: 'GET', path: '/api/orchestration/events' },
    { method: 'GET', path: '/api/orchestration/external-history' },
    // Third-party history's setting. The route itself also requires owner
    // standing, and refuses a change that may be an agent's.
    { method: 'GET', path: '/api/orchestration/external-history/settings' },
    { method: 'PUT', path: '/api/orchestration/external-history/settings' },
    {
      method: 'GET',
      path: '/api/orchestration/external-history/:id/transcript',
    },
    { method: 'POST', path: '/api/orchestration/external-history/:id/import' },
    {
      method: 'DELETE',
      path: '/api/orchestration/external-history/:id/import/:operationId',
    },
    { method: 'GET', path: '/api/orchestration/processes/terminals' },
    {
      method: 'DELETE',
      path: '/api/orchestration/processes/terminals/:sessionId',
    },
    {
      method: 'GET',
      path: '/api/orchestration/processes/terminals/:sessionId',
    },
    { method: 'GET', path: '/api/orchestration/providers' },
    { method: 'GET', path: '/api/orchestration/providers/:provider/commands' },
    { method: 'GET', path: '/api/orchestration/providers/:provider/models' },
    { method: 'GET', path: '/api/orchestration/runs' },
    { method: 'GET', path: '/api/orchestration/runs/:runId' },
    {
      method: 'GET',
      path: '/api/orchestration/session-board/projects/:projectSlug',
    },
    { method: 'GET', path: '/api/orchestration/sessions' },
    { method: 'GET', path: '/api/orchestration/sessions/:threadId' },
    { method: 'GET', path: '/api/orchestration/sessions/:threadId/goal' },
    // #5869: whether the chat is held (an automation rule started it, or a
    // held chat's Agent delegated to it), read with Session read authority.
    // One boolean about a Session the caller can already read.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/automation-hold',
    },
    // #4771: the Session's one worktree output record, read with Session
    // read authority; it names the Session's own repository, worktree path
    // and branch, which the Session's own events already disclose.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/worktree-settlement',
    },
    { method: 'GET', path: '/api/projects/:slug/worktrees' },
    { method: 'GET', path: '/api/projects/:slug/worktrees/sizes' },
    // Immutable experience history uses the same Session read authority;
    // the reader also authorizes every historical thread before publication.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/skill-experience',
    },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/requests/:requestId',
    },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/builder-run',
    },
    { method: 'GET', path: '/api/orchestration/sessions/:threadId/event-page' },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/event-window',
    },
    // docs/design/event-content-spill.md: the full value behind a content
    // reference in an event this family already reads. A paired phone must
    // load an approval's full content before it can allow it.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/content/:ref',
    },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/requests/:requestId/content-binding',
    },
    { method: 'GET', path: '/api/orchestration/sessions/:threadId/events' },
    // station#1877: stops ONE provider-reported subagent inside a session the
    // caller already reaches through this family. It mutates, but no more
    // sensitively than `delegations/:taskId/interrupt` directly above, which
    // is the same shape — a task-scoped stop — and inherits here too. It
    // returns only `{outcome, taskId}` for a task on THIS Station: no other
    // environment's data, no other Station's, and nothing about a task the
    // caller could not already observe through this family's session reads.
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/provider-tasks/:taskId/stop',
    },
    // Restart (or sign in to) one MCP server the Session's ENGINE runs, in
    // a Session the caller already reaches through this family. Like the
    // usage-limit actions below it is the person's act on their own Session
    // (`canUserMutateSession`, the authority of sending the next turn). It
    // returns only the engine's outcome; a sign-in link it starts arrives
    // as an input request this family already reads.
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/mcp-servers/:serverName/reconnect',
    },
    // A Session's live continuity (which engine-native actions its engine
    // declared) and the person's in-place rewind of that engine's context.
    // The read returns only two declared mechanism names under the same
    // session-read gate as its siblings; the rewind is the person's act on
    // their own Session (`canUserMutateSession`, the authority of sending the
    // next turn) and edits no transcript, so it takes the operate tier like
    // the MCP reconnect above.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/continuity',
    },
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/rewind',
    },
    // #3157: the usage-limit banner's recovery read and its two person-owned
    // actions (Resume now, Cancel auto-resume). Deliberate family inheritance:
    // the GET returns only the Session's recovery projection under the same
    // session-read gate as its siblings; the POSTs resume or retire a stop on a
    // Session the caller already owns (`canUserMutateSession`), the same
    // authority as sending the next turn, so they take the operate tier.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/usage-limit',
    },
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/usage-limit/resume',
    },
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/usage-limit/cancel',
    },
    // The person's per-stop choice of what happens at the reset; the same
    // gate and tier as Cancel auto-resume.
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/usage-limit/resume-at-reset',
    },
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/usage-limit/hold',
    },
    { method: 'GET', path: '/api/orchestration/sessions/:threadId/flow-run' },
    // archive#2802: a thread's recorded turn-checkpoint outcomes. Deliberate
    // family inheritance, considered: the records do carry the bound
    // repository's absolute `repoRoot`, but that is STRICTLY LESS path
    // disclosure than the sibling `messages` route at this same tier — a
    // conversation's tool outputs routinely embed arbitrary absolute paths
    // — and `/api/projects` reads already return project workingDirectory
    // paths under their own family read tier. The leaf reads only this
    // Station's own home index (no other environment's or Station's data),
    // never mutates, and is session-read-gated exactly like the siblings
    // above, so `orchestration:read` (the GET family split) is the right
    // tier rather than an override.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/checkpoints',
    },
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/checkpoints/:turnId/comments',
    },
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/checkpoints/:turnId/restore-preview',
    },
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/checkpoints/:turnId/restore',
    },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/checkpoint-restores',
    },
    { method: 'POST', path: '/api/orchestration/sessions/:threadId/lifecycle' },
    { method: 'GET', path: '/api/orchestration/sessions/:threadId/messages' },
    // Metadata-only Session inventory and each bounded group page retain the
    // exact Session ACL at their route seam. The task-qualified projection
    // and group page also require a Task/Session relation, so all four are
    // consciously reviewed read leaves rather than accidental inheritance:
    // they disclose no transcript, tool arguments/output, reasoning, or data
    // outside the already-authorized Task and Session.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/inventory',
    },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/inventory/groups/:groupId',
    },
    // Session inventory App open/page/revoke mints and invalidates a
    // caller-bound occurrence. It preserves the same Session ACL at the
    // route seam, while POST/DELETE deliberately retain this family's operate
    // tier rather than treating a capability lifecycle as a cached GET.
    {
      method: 'POST',
      path: '/api/orchestration/sessions/:threadId/inventory/app-read',
    },
    {
      method: 'DELETE',
      path: '/api/orchestration/sessions/:threadId/inventory/app-read',
    },
    // Exact terminal tool output is a bounded, reauthorized orchestration
    // read. Its handler denies hosted fallback and strips owner metadata.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/tool-results/:eventId',
    },
    // Exact authored input is another bounded Session read, reauthorized
    // after the owner resolves it; no mutation or attachment bytes.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/inputs/:eventId',
    },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/turns/:turnId/basis',
    },
    // #3163: one engine subagent's own transcript, a bounded read-only page.
    // Deliberate family inheritance, considered: it never mutates, and it
    // re-checks the Session read ACL and the request principal before AND
    // after the engine read, so it reaches nothing a read credential could
    // not already reach in that Session. The transcript is located from the
    // child-work facts this Station persisted for the thread (no request
    // input becomes a path) and read from this Station's own host, so it
    // carries no other environment's or Station's data. Its content (the
    // subagent's messages and tool calls, inline image data redacted, text
    // cut) is the same kind the `messages` and `tool-results` leaves at this
    // tier already return for the whole Session, a level deeper in the same
    // work, so read tier is the right scope and no override is needed.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/child-work/:childId/transcript',
    },
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/child-work/:childId/instructions',
    },
    { method: 'GET', path: '/api/orchestration/sessions/loaded' },
    { method: 'GET', path: '/api/orchestration/sessions/read-model' },
    { method: 'GET', path: '/api/projects' },
    { method: 'POST', path: '/api/projects' },
    // Portable identity reads do not mutate; preparation and attachment retain
    // the Project family's operate scope and grant no peer/member authority.
    { method: 'GET', path: '/api/projects/:slug/identity' },
    { method: 'POST', path: '/api/projects/:slug/identity/prepare' },
    {
      method: 'PUT',
      path: '/api/projects/:slug/identity/execution-root',
    },
    { method: 'POST', path: '/api/projects/attach' },
    { method: 'GET', path: '/api/project-contributions/offer' },
    { method: 'PUT', path: '/api/project-contributions/offer' },
    { method: 'GET', path: '/api/project-contributions/capacity' },
    { method: 'PUT', path: '/api/project-contributions/capacity' },
    { method: 'POST', path: '/api/project-contributions/placement' },
    { method: 'POST', path: '/api/project-contributions/query' },
    // Reorders this Station's own project list and returns it. A mutation
    // within its family and no more sensitive than the rest of it: it reads
    // and writes nothing beyond the local ordering, and discloses no peer or
    // other-environment data. It was reachable but undeclared, which the
    // leaf-coverage gate had been failing on.
    { method: 'PUT', path: '/api/projects/order' },
    // #3391: where each of this Station's own Projects runs, for the start
    // composer. A read, and no more sensitive than `GET /api/projects`, which
    // already returns each Project's working directory: it names the
    // directories those records resolve to on this Station, mutates nothing,
    // and carries no peer or other-environment data.
    { method: 'GET', path: '/api/projects/run-locations' },
    { method: 'DELETE', path: '/api/projects/:slug' },
    { method: 'GET', path: '/api/projects/:slug' },
    { method: 'PUT', path: '/api/projects/:slug' },
    // #5069: Pause/Resume and Archive/Unarchive this Station's own Project,
    // and the counts Delete's confirmation shows. The mutation stops this
    // Project's own running turns through the ordinary interrupt and holds
    // its schedules; no more sensitive than `DELETE /:slug` beside it. The
    // read counts this Station's own records and mutates nothing.
    { method: 'POST', path: '/api/projects/:slug/lifecycle' },
    { method: 'GET', path: '/api/projects/:slug/deletion-preview' },
    // What a new chat in this Project starts with for the caller: the
    // Project's own new-chat settings, which `GET /:slug` already returns,
    // and the model and approval mode the caller's own last chat here
    // started with, plus whether the Project has a commit to start from.
    { method: 'GET', path: '/api/projects/:slug/chat-defaults' },
    // #5065: the Project's memory notes, behind the `project-coordination`
    // preview. Project-scoped notes in this Station's own Project data; every
    // leaf separately requires the current operator. No peer or other-Station
    // data, no model call, and no execution grant.
    { method: 'GET', path: '/api/projects/:slug/memory' },
    { method: 'POST', path: '/api/projects/:slug/memory' },
    { method: 'GET', path: '/api/projects/:slug/memory/:id' },
    { method: 'PUT', path: '/api/projects/:slug/memory/:id' },
    { method: 'DELETE', path: '/api/projects/:slug/memory/:id' },
    // Current people only. The learning owner checks Project and source Task access.
    { method: 'GET', path: '/api/projects/:slug/learning/published/lessons' },
    // This Station's Project-scoped learning records and canonical sources.
    // Intents change owner lifecycle state, not execution/installation grants;
    // POST source/evidence reads conservatively retain the operate tier.
    // Every leaf separately requires the current operator, Project incarnation
    // and source authority. No peer/other-Station data or model call is added.
    { method: 'GET', path: '/api/projects/:slug/learning' },
    { method: 'GET', path: '/api/projects/:slug/learning/:id' },
    { method: 'POST', path: '/api/projects/:slug/learning/source' },
    { method: 'POST', path: '/api/projects/:slug/learning/:id/evidence' },
    { method: 'POST', path: '/api/projects/:slug/learning/proposals' },
    { method: 'POST', path: '/api/projects/:slug/learning/:id/intents' },
    // Bounded files in the Project's admitted local execution root and saved
    // review defaults. Applying defaults executes no command; operator and
    // root/content-currentness checks still fence both family-tier leaves.
    { method: 'GET', path: '/api/projects/:slug/working-configuration' },
    { method: 'PUT', path: '/api/projects/:slug/working-configuration' },
    // #5067: the Project Library. Files this Station keeps for the Project
    // (its Library folder and its Tasks' kept outputs) are operator-only. Upload and
    // remove write only inside the Project's Library folder; no command,
    // model call or other-Station data. Reads take the read tier, writes the
    // operate tier, as their family does.
    { method: 'GET', path: '/api/projects/:slug/library' },
    { method: 'GET', path: '/api/projects/:slug/library/uploads/content' },
    { method: 'PUT', path: '/api/projects/:slug/library/uploads' },
    { method: 'DELETE', path: '/api/projects/:slug/library/uploads' },
    {
      method: 'GET',
      path: '/api/projects/:slug/library/outputs/:outputId/content',
    },
    // How far the Project's checkout is behind its upstream, from local git
    // refs: its branch, upstream name, commit counts and an update command
    // naming the working directory `GET /:slug` already returns. A read that
    // never fetches or writes, behind the `stale-project-checkout` preview.
    { method: 'GET', path: '/api/projects/:slug/checkout-freshness' },
    // #6582: what the Project's factory.yaml declares, read on request from
    // its verified checkout root through the Flow Agents inspector: names,
    // references, digests and bounded prompt text, never secret values. A
    // read that never runs, fetches or writes, behind the
    // `open-factory-inspection` preview and the current Project operator.
    { method: 'GET', path: '/api/projects/:slug/open-factory' },
    // archive#1502 — the resolution surface. BOTH of its leaves take
    // the `/api/projects` family tier (read for `resolution`, operate for
    // `bind`) as a RECORDED decision, not by omission.
    //
    // `POST /:slug/bind` is the one worth arguing about: it accepts an
    // arbitrary host path, and its refusals disclose (a) whether that path
    // exists on this machine — 400 `path-not-found` vs a 409 — and (b) the
    // git remote URLs of an arbitrary directory, in the
    // `remotes-do-not-intersect` reason. That is a real disclosure surface.
    // It is NOT a new capability at this tier: `PUT /api/projects/:slug`, the
    // same family and the same `orchestration:operate` scope, already accepts
    // `workingDirectory` as an arbitrary string, and `GET /:slug/resolution`
    // (or any of the pre-existing project reads) then discloses the same two
    // facts about it through the resolver's `missing` and `drifted` reasons.
    // A caller holding this family's operate scope can already perform the
    // probe; these leaves give it a shorter spelling, not new reach.
    //
    // Neither leaf returns another environment's or another Station's data:
    // both answer strictly about THIS Station's own manifest, binding store,
    // and project record. If either ever grew a cross-Station or cross-member
    // answer (archive#1392's membership model is the obvious way), that is the point
    // at which it needs its own `PairingScopeRouteRule` override instead of
    // this entry.
    { method: 'POST', path: '/api/projects/:slug/bind' },
    { method: 'GET', path: '/api/projects/:slug/conversations' },
    // Room actions compose these transport tiers with current Project membership.
    { method: 'GET', path: '/api/projects/:slug/room' },
    { method: 'POST', path: '/api/projects/:slug/room/init' },
    { method: 'GET', path: '/api/projects/:slug/room/messages' },
    { method: 'POST', path: '/api/projects/:slug/room/messages' },
    { method: 'PUT', path: '/api/projects/:slug/room/note' },
    { method: 'POST', path: '/api/projects/:slug/room/presence' },
    { method: 'GET', path: '/api/projects/:slug/room/events' },
    // #4798, #4799: typing composes the room's discuss tier like presence;
    // the member directory and the multiplexed stream are reads, each channel
    // admitted by its own room read.
    { method: 'POST', path: '/api/projects/:slug/room/typing' },
    { method: 'GET', path: '/api/projects/:slug/room/members' },
    { method: 'GET', path: '/api/projects/:slug/rooms/live' },
    // Reactions, edits and deletes (#4796, #4797) compose the room's discuss
    // tier; the room refuses edits and deletes of anyone else's message.
    // Files (#4812): upload is discuss, a read is the room's view tier. Unlike
    // Task-room files, they never feed an Agent request, and each is bound to
    // its uploader (see account-bound-device-gate.ts isAccountBoundRoomLeaf).
    {
      method: 'POST',
      path: '/api/projects/:slug/room/messages/:messageId/reactions',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/room/messages/:messageId/edit',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/room/messages/:messageId/delete',
    },
    { method: 'POST', path: '/api/projects/:slug/room/attachments' },
    {
      method: 'GET',
      path: '/api/projects/:slug/room/attachments/:attachmentId',
    },
    { method: 'POST', path: '/api/projects/:slug/room/agents' },
    { method: 'GET', path: '/api/projects/:slug/room/agents/:requestId' },
    {
      method: 'POST',
      path: '/api/projects/:slug/room/agents/:requestId/cancel',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/room/agents/:requestId/reconcile',
    },
    // The `#general` coordinator (#5063), so a paired phone can review its
    // cards. Start and the status sweep compose the room's execute tier,
    // exactly as an agent request does; the view is the room's read.
    { method: 'GET', path: '/api/projects/:slug/room/coordinator' },
    { method: 'POST', path: '/api/projects/:slug/room/coordinator/proposals' },
    {
      method: 'POST',
      path: '/api/projects/:slug/room/coordinator/proposals/:proposalId/start',
    },
    { method: 'POST', path: '/api/projects/:slug/room/coordinator/sweep' },
    // Named channels (#4792): the same per-room actions, addressed per channel.
    // Create, rename, topic and archive compose the room's `edit` tier.
    { method: 'GET', path: '/api/projects/:slug/channels' },
    { method: 'POST', path: '/api/projects/:slug/channels' },
    { method: 'PATCH', path: '/api/projects/:slug/channels/:channelId' },
    { method: 'GET', path: '/api/projects/:slug/channels/:channelId' },
    {
      method: 'GET',
      path: '/api/projects/:slug/channels/:channelId/messages',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/channels/:channelId/messages',
    },
    { method: 'PUT', path: '/api/projects/:slug/channels/:channelId/note' },
    {
      method: 'POST',
      path: '/api/projects/:slug/channels/:channelId/presence',
    },
    { method: 'GET', path: '/api/projects/:slug/channels/:channelId/events' },
    {
      method: 'POST',
      path: '/api/projects/:slug/channels/:channelId/typing',
    },
    { method: 'GET', path: '/api/projects/:slug/channels/:channelId/members' },
    {
      method: 'POST',
      path: '/api/projects/:slug/channels/:channelId/messages/:messageId/reactions',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/channels/:channelId/messages/:messageId/edit',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/channels/:channelId/messages/:messageId/delete',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/channels/:channelId/attachments',
    },
    {
      method: 'GET',
      path: '/api/projects/:slug/channels/:channelId/attachments/:attachmentId',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/channels/:channelId/agents',
    },
    {
      method: 'GET',
      path: '/api/projects/:slug/channels/:channelId/agents/:requestId',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/channels/:channelId/agents/:requestId/cancel',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/channels/:channelId/agents/:requestId/reconcile',
    },
    // Epic #2323 S3: plugin draft preview. Status and a retained revision's
    // bytes are reads of this Project's own draft (read tier). Starting a
    // lease runs builds on this host, so it stays at the family's operate
    // tier: a read-only paired device can look at a draft another client is
    // already watching, but cannot make this host build one. None of these
    // runs the draft; that happens only in a viewer's tab after that viewer
    // explicitly chooses to.
    { method: 'GET', path: '/api/projects/:slug/plugin-draft' },
    { method: 'POST', path: '/api/projects/:slug/plugin-draft/lease' },
    {
      method: 'GET',
      path: '/api/projects/:slug/plugin-draft/generations/:generation/:digest/bundle.js',
    },
    {
      method: 'GET',
      path: '/api/projects/:slug/plugin-draft/generations/:generation/:digest/bundle.css',
    },
    { method: 'GET', path: '/api/projects/:slug/diff-comments' },
    { method: 'POST', path: '/api/projects/:slug/diff-comments' },
    { method: 'DELETE', path: '/api/projects/:slug/diff-comments/:id' },
    { method: 'GET', path: '/api/projects/:slug/reviews' },
    { method: 'POST', path: '/api/projects/:slug/reviews' },
    {
      method: 'GET',
      path: '/api/projects/:slug/reviews/requests/:requestId',
    },
    { method: 'GET', path: '/api/projects/:slug/reviews/:receiptId' },
    { method: 'GET', path: '/api/projects/:slug/flow/definitions' },
    { method: 'POST', path: '/api/projects/:slug/flow/init' },
    { method: 'GET', path: '/api/projects/:slug/flow/reviews' },
    { method: 'GET', path: '/api/projects/:slug/flow/runs' },
    { method: 'POST', path: '/api/projects/:slug/flow/runs' },
    { method: 'GET', path: '/api/projects/:slug/flow/runs/:runId' },
    { method: 'GET', path: '/api/projects/:slug/flow/runs/:runId/console' },
    { method: 'POST', path: '/api/projects/:slug/flow/runs/:runId/evaluate' },
    { method: 'POST', path: '/api/projects/:slug/flow/runs/:runId/evidence' },
    {
      method: 'POST',
      path: '/api/projects/:slug/flow/runs/:runId/evidence/command',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/flow/runs/:runId/evidence/readiness',
    },
    { method: 'POST', path: '/api/projects/:slug/flow/runs/:runId/exception' },
    { method: 'GET', path: '/api/projects/:slug/flow/runs/:runId/report' },
    {
      method: 'POST',
      path: '/api/projects/:slug/flow/runs/:runId/reviews/continue',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/flow/runs/:runId/reviews/discover',
    },
    { method: 'DELETE', path: '/api/projects/:slug/knowledge' },
    { method: 'POST', path: '/api/projects/:projectSlug/walkthroughs/import' },
    {
      method: 'GET',
      path: '/api/projects/:projectSlug/walkthroughs/imports/:requestId',
    },
    { method: 'GET', path: '/api/projects/:projectSlug/walkthroughs' },
    { method: 'GET', path: '/api/projects/:projectSlug/walkthroughs/:id' },
    {
      method: 'GET',
      path: '/api/projects/:projectSlug/walkthroughs/:id/frames/:frameId',
    },
    { method: 'GET', path: '/api/projects/:slug/knowledge' },
    { method: 'DELETE', path: '/api/projects/:slug/knowledge/:docId' },
    { method: 'PUT', path: '/api/projects/:slug/knowledge/:docId' },
    { method: 'GET', path: '/api/projects/:slug/knowledge/:docId/content' },
    { method: 'POST', path: '/api/projects/:slug/knowledge/bulk-delete' },
    { method: 'GET', path: '/api/projects/:slug/knowledge/namespaces' },
    { method: 'POST', path: '/api/projects/:slug/knowledge/namespaces' },
    {
      method: 'DELETE',
      path: '/api/projects/:slug/knowledge/namespaces/:nsId',
    },
    { method: 'PUT', path: '/api/projects/:slug/knowledge/namespaces/:nsId' },
    { method: 'DELETE', path: '/api/projects/:slug/knowledge/ns/:namespace' },
    { method: 'GET', path: '/api/projects/:slug/knowledge/ns/:namespace' },
    {
      method: 'DELETE',
      path: '/api/projects/:slug/knowledge/ns/:namespace/:docId',
    },
    {
      method: 'PUT',
      path: '/api/projects/:slug/knowledge/ns/:namespace/:docId',
    },
    {
      method: 'GET',
      path: '/api/projects/:slug/knowledge/ns/:namespace/:docId/content',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/knowledge/ns/:namespace/bulk-delete',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/knowledge/ns/:namespace/scan',
    },
    {
      method: 'POST',
      path: '/api/projects/:slug/knowledge/ns/:namespace/search',
    },
    {
      method: 'GET',
      path: '/api/projects/:slug/knowledge/ns/:namespace/status',
    },
    { method: 'GET', path: '/api/projects/:slug/knowledge/ns/:namespace/tree' },
    {
      method: 'POST',
      path: '/api/projects/:slug/knowledge/ns/:namespace/upload',
    },
    { method: 'POST', path: '/api/projects/:slug/knowledge/scan' },
    { method: 'POST', path: '/api/projects/:slug/knowledge/search' },
    { method: 'GET', path: '/api/projects/:slug/knowledge/status' },
    { method: 'GET', path: '/api/projects/:slug/knowledge/tree' },
    { method: 'POST', path: '/api/projects/:slug/knowledge/upload' },
    { method: 'GET', path: '/api/projects/:slug/layouts' },
    // The Pane catalog is a read-only projection of this project's built-in,
    // plugin, and MCP layout inputs. It neither mutates state nor crosses a
    // project/environment boundary beyond the already family-scoped project
    // layout reads, so it deliberately inherits `orchestration:read`.
    { method: 'GET', path: '/api/projects/:slug/panes' },
    { method: 'POST', path: '/api/projects/:slug/layouts' },
    { method: 'DELETE', path: '/api/projects/:slug/layouts/:layoutSlug' },
    { method: 'GET', path: '/api/projects/:slug/layouts/:layoutSlug' },
    { method: 'PUT', path: '/api/projects/:slug/layouts/:layoutSlug' },
    { method: 'POST', path: '/api/projects/:slug/layouts/apply' },
    { method: 'POST', path: '/api/projects/:slug/layouts/from-plugin' },
    { method: 'GET', path: '/api/projects/:slug/operating-state' },
    // archive#3802: added by archive#3798 without a scope decision, which left the
    // leaf scan red for every lane. Classified deliberately rather than to
    // clear the gate: it is a GET returning ONE boolean (`hasBuilderRun`)
    // derived from the workspace the family already resolves from the slug,
    // it mutates nothing, and it refuses hosted callers through the same
    // `hostedRequest` guard as its sibling `GET /operating-state` — which
    // returns the whole derived operating state, so this leaf is strictly
    // less revealing than the family member directly above it.
    {
      method: 'GET',
      path: '/api/projects/:slug/operating-state/availability',
    },
    { method: 'POST', path: '/api/projects/:slug/operating-state/intent' },
    // epic #2323 S2. Writes a starter plugin into the folder the Project
    // already names, and only when that folder is empty; it never
    // overwrites and never installs. It takes the family's operate tier as a
    // recorded decision: `PUT /api/projects/:slug`, at this same tier,
    // already sets that folder, and any Agent this tier can start writes
    // files there. It returns only relative file paths about THIS Station's
    // own Project, so it needs no override. It is the one Project write a
    // shared member may make (owner decision): the runtime's Project guard
    // exempts exactly this leaf (`isProjectMemberPluginScaffold`). The
    // account-bound device allowlist is unchanged and does not include it.
    // Its read twin answers only whether scaffolding is possible here
    // (eligible, or a reason code): no path, no file names. A family read.
    // #2374 (epic #2323 S6). Publishes the plugin in the Project's own
    // folder to a git remote: exports the folder's files as one commit and
    // pushes it with this computer's git credentials. Family operate tier as
    // a recorded decision: it is the same act as `POST /api/coding/git/push`,
    // already at this tier, narrowed to one folder with the remote address
    // and the published files checked. The real gate is inside the handler,
    // which refuses every caller but the Station operator (`operatorOnly`),
    // so a paired device at this tier that resolves to a collaborator is
    // still refused. Its read twin (family read) reports the plugin and the
    // file list for that act, and is operator-only for the same reason.
    { method: 'GET', path: '/api/projects/:slug/plugin-publish' },
    { method: 'POST', path: '/api/projects/:slug/plugin-publish' },
    { method: 'GET', path: '/api/projects/:slug/plugin-scaffold' },
    { method: 'POST', path: '/api/projects/:slug/plugin-scaffold' },
    { method: 'GET', path: '/api/projects/:slug/readiness' },
    { method: 'POST', path: '/api/projects/:slug/readiness/init' },
    // archive#1502 — see the `POST /api/projects/:slug/bind` note
    // above for the recorded reasoning covering both leaves.
    { method: 'GET', path: '/api/projects/:slug/resolution' },
    { method: 'GET', path: '/api/projects/:slug/trust-bundles' },
    { method: 'GET', path: '/api/projects/:slug/trust-bundles/:id' },
    { method: 'GET', path: '/api/projects/:slug/work-items' },
    { method: 'GET', path: '/api/projects/:slug/work-items/claim' },
    { method: 'GET', path: '/api/projects/:slug/work-items/assignments' },
    { method: 'POST', path: '/api/projects/:slug/work-items/assignments' },
    { method: 'GET', path: '/api/projects/:slug/workflow/tasks' },
    { method: 'GET', path: '/api/projects/:slug/workflow/tasks/:taskSlug' },
    // Creation receipts and host Git acquisition remain operator-only at their
    // owning routes; the paired transport uses the ordinary Project tier.
    { method: 'GET', path: '/api/projects/creation-requests' },
    { method: 'GET', path: '/api/projects/creation-requests/:id' },
    { method: 'POST', path: '/api/projects/repository-acquisitions' },
    { method: 'GET', path: '/api/projects/repository-acquisitions' },
    { method: 'POST', path: '/api/projects/:slug/identity/repositories' },
    { method: 'POST', path: '/api/projects/repository-acquisitions/:id/reuse' },
    { method: 'GET', path: '/api/projects/repository-providers/:provider' },
    {
      method: 'GET',
      path: '/api/projects/repository-providers/github/sign-in',
    },
    {
      method: 'POST',
      path: '/api/projects/repository-providers/github/sign-in',
    },
    {
      method: 'DELETE',
      path: '/api/projects/repository-providers/github/sign-in',
    },
    {
      method: 'POST',
      path: '/api/projects/repository-providers/github/sign-out',
    },
    {
      method: 'GET',
      path: '/api/projects/repository-providers/github/account',
    },
    { method: 'GET', path: '/api/projects/repository-acquisitions/:id' },
    { method: 'POST', path: '/api/projects/repository-acquisitions/:id/retry' },
    {
      method: 'POST',
      path: '/api/projects/repository-acquisitions/:id/cancel',
    },
    { method: 'POST', path: '/api/projects/:slug/operator-setup/preview' },
    { method: 'GET', path: '/api/projects/:slug/operator-setup/:id' },
    { method: 'POST', path: '/api/projects/:slug/operator-setup/:id/run' },
    { method: 'GET', path: '/api/projects/icon-candidates' },
    { method: 'GET', path: '/api/projects/layouts/available' },
    { method: 'GET', path: '/api/proposed-changes' },
    { method: 'POST', path: '/api/proposed-changes' },
    { method: 'GET', path: '/api/proposed-changes/:id' },
    { method: 'POST', path: '/api/proposed-changes/:id/approve' },
    { method: 'POST', path: '/api/proposed-changes/:id/reject' },
    { method: 'POST', path: '/api/proposed-changes/bulk/reject' },
    { method: 'GET', path: '/api/providers' },
    { method: 'POST', path: '/api/providers' },
    { method: 'DELETE', path: '/api/providers/:id' },
    { method: 'PUT', path: '/api/providers/:id' },
    { method: 'GET', path: '/api/providers/:id/health' },
    { method: 'GET', path: '/api/providers/:id/models' },
    { method: 'POST', path: '/api/providers/:id/test' },
    { method: 'POST', path: '/api/providers/:id/test-embedding' },
    { method: 'POST', path: '/api/providers/:id/test-vectordb' },
    { method: 'GET', path: '/api/registry/agents' },
    { method: 'DELETE', path: '/api/registry/agents/:id' },
    { method: 'POST', path: '/api/registry/agents/install' },
    { method: 'GET', path: '/api/registry/agents/installed' },
    { method: 'GET', path: '/api/registry/integrations' },
    { method: 'DELETE', path: '/api/registry/integrations/:id' },
    { method: 'POST', path: '/api/registry/integrations/install' },
    { method: 'GET', path: '/api/registry/integrations/review' },
    { method: 'POST', path: '/api/registry/integrations/install-reviewed' },
    { method: 'GET', path: '/api/registry/integrations/installed' },
    { method: 'POST', path: '/api/registry/integrations/sync' },
    { method: 'GET', path: '/api/registry/layouts' },
    { method: 'DELETE', path: '/api/registry/layouts/:id' },
    { method: 'POST', path: '/api/registry/layouts/:id/disable' },
    { method: 'POST', path: '/api/registry/layouts/:id/enable' },
    { method: 'POST', path: '/api/registry/layouts/:id/install' },
    { method: 'GET', path: '/api/registry/layouts/installed' },
    { method: 'GET', path: '/api/registry/plugins' },
    { method: 'DELETE', path: '/api/registry/plugins/:id' },
    { method: 'POST', path: '/api/registry/plugins/install' },
    { method: 'GET', path: '/api/registry/plugins/installed' },
    { method: 'GET', path: '/api/registry/skills' },
    { method: 'DELETE', path: '/api/registry/skills/:id' },
    { method: 'GET', path: '/api/registry/skills/:id/content' },
    { method: 'POST', path: '/api/registry/skills/:id/update' },
    { method: 'POST', path: '/api/registry/skills/install' },
    { method: 'GET', path: '/api/registry/skills/installed' },
    { method: 'GET', path: '/api/runs' },
    { method: 'GET', path: '/api/runs/:runId' },
    { method: 'POST', path: '/api/runs/output' },
    // Bounded aggregate of this Station's Project-local review receipts. It
    // discloses no peer/environment data and cannot mutate evidence.
    { method: 'GET', path: '/api/review-evidence' },
    { method: 'GET', path: '/api/skills' },
    // Installed definitions for this Station's existing Skill catalog. This
    // read starts no execution and does not resolve another Station's data.
    { method: 'GET', path: '/api/skills/experiences' },
    { method: 'POST', path: '/api/skills' },
    { method: 'DELETE', path: '/api/skills/:name' },
    { method: 'GET', path: '/api/skills/:name' },
    { method: 'PUT', path: '/api/skills/:name' },
    // Usage counters and markdown import for THIS Station's own skills. They
    // write `<home>/skills/.usage.json` and `<home>/skills/<name>/`
    // respectively — no other environment's data, no cross-Station read — so
    // the skills family's operate tier is the intended scope, same as the
    // sibling create/update leaves above.
    { method: 'POST', path: '/api/skills/:name/outcome' },
    { method: 'POST', path: '/api/skills/:name/run' },
    { method: 'POST', path: '/api/skills/import' },
    { method: 'POST', path: '/api/skills/local' },
    { method: 'GET', path: '/api/survey-flow-reviews' },
    { method: 'POST', path: '/api/system/build-updated' },
    { method: 'GET', path: '/api/system/capabilities' },
    { method: 'GET', path: '/api/system/boot-history' },
    { method: 'GET', path: '/api/boot' },
    { method: 'GET', path: '/api/system/core-update' },
    { method: 'GET', path: '/api/system/core-update/restart-status' },
    // A read of this install's own service-update progress, from its runtime
    // files: no other Station's or Environment's data, nothing written. The
    // /api/system read tier, like the restart-status leaf above.
    { method: 'GET', path: '/api/system/core-update/service-update' },
    // #3851: the server's own update state (the same install facts the
    // service-update leaf reads, plus its last release check and intent),
    // and the running turns a restart would interrupt, listed only as far
    // as the caller may read those sessions.
    { method: 'GET', path: '/api/system/core-update/state' },
    { method: 'GET', path: '/api/system/core-update/running-turns' },
    { method: 'POST', path: '/api/system/core-update' },
    // #3851: set or cancel applying the downloaded update once no turn runs;
    // the same authority as applying it now (the POST above).
    { method: 'PUT', path: '/api/system/core-update/apply-when-idle' },
    { method: 'DELETE', path: '/api/system/core-update/apply-when-idle' },
    { method: 'GET', path: '/api/system/discover' },
    { method: 'GET', path: '/api/system/identity' },
    { method: 'GET', path: '/api/system/instance' },
    // Station routes: the addresses this Station is reached on, for a paired
    // device to learn as routes to the same Station. The read tier, like the
    // identity read above; every learned route is still checked against the
    // public handshake before a credential is sent to it.
    { method: 'GET', path: '/api/system/routes' },
    { method: 'POST', path: '/api/system/push-subscribe' },
    { method: 'POST', path: '/api/system/push-unsubscribe' },
    // Native agent-activity push: like the Web Push leaves above, the
    // handler additionally requires a paired device and touches only that
    // device's own registration. The operate tier is right: registering
    // sends session titles and project names off the machine to this phone.
    { method: 'POST', path: '/api/system/native-push/register' },
    { method: 'DELETE', path: '/api/system/native-push' },
    // Whether the caller's own device is still registered (its registration
    // id, never a token or key): the family read tier, like the reads below.
    { method: 'GET', path: '/api/system/native-push' },
    // A diagnostic read of this Station's currently observed CPU utilization.
    // No other Environment's or Station's
    // data, no mutation — no more sensitive than the surrounding `/api/system`
    // reads it inherits the family tier from.
    { method: 'GET', path: '/api/system/resource-posture' },
    // How this machine is coping, for a connected Station. The read tier
    // admits it; the owner's own choice for that connection decides.
    { method: 'GET', path: '/api/system/machine-load' },
    // Stable OS, architecture, total memory and CPU count of this Station's
    // own computer: less than the resource-posture read above reports.
    { method: 'GET', path: '/api/system/machine' },
    // Whether this Station's computer is kept awake, and how many chats,
    // automations and jobs it runs: counts only, no names.
    { method: 'GET', path: '/api/system/keep-awake' },
    { method: 'GET', path: '/api/system/runtime' },
    { method: 'GET', path: '/api/system/skills' },
    { method: 'GET', path: '/api/system/status' },
    { method: 'GET', path: '/api/system/vapid-public-key' },
    { method: 'POST', path: '/api/system/verify-bedrock' },
    { method: 'POST', path: '/api/system/verify-managed-runtime' },
    { method: 'GET', path: '/api/system/voice-port' },
    // Workload memory budgets of this Station's own host: the budgets, their
    // sources and host memory (read tier), and the operator's saved budgets
    // (operate tier). The session read answers only for
    // the verified station-control caller's own session.
    { method: 'GET', path: '/api/system/workload' },
    { method: 'PUT', path: '/api/system/workload/settings' },
    { method: 'GET', path: '/api/system/workload/session' },
    { method: 'GET', path: '/api/tasks' },
    { method: 'POST', path: '/api/tasks' },
    { method: 'GET', path: '/api/tasks/:taskId' },
    { method: 'GET', path: '/api/tasks/:taskId/claim' },
    { method: 'POST', path: '/api/tasks/:taskId/dispatch' },
    { method: 'GET', path: '/api/tasks/:taskId/graph' },
    { method: 'POST', path: '/api/tasks/:taskId/references' },
    // Reopens an authorized exact assistant answer. The route deliberately
    // rechecks source-session authority rather than trusting Task graph data.
    { method: 'GET', path: '/api/tasks/:taskId/turn-references' },
    // Basis is an inert composition of the same reauthorized Task/Session
    // facts. It neither mutates nor broadens the task read family's reach.
    { method: 'GET', path: '/api/tasks/:taskId/basis' },
    {
      method: 'GET',
      path: '/api/tasks/:taskId/sessions/:sessionId/inventory',
    },
    {
      method: 'GET',
      path: '/api/tasks/:taskId/sessions/:sessionId/inventory/groups/:groupId',
    },
    // Task-qualified inventory App occurrences are similarly bounded
    // capability lifecycle writes; the exact Task/Session relation is still
    // rechecked by the route and owner module for every read.
    {
      method: 'POST',
      path: '/api/tasks/:taskId/sessions/:sessionId/inventory/app-read',
    },
    {
      method: 'DELETE',
      path: '/api/tasks/:taskId/sessions/:sessionId/inventory/app-read',
    },
    // Reopens one authorized exact authored input; same Task-read tier as
    // answer candidates, with source-session authorization at the route.
    { method: 'GET', path: '/api/tasks/:taskId/user-input-references' },
    // Answer support is an explicit association to an already-authorized
    // answer. Candidate reads retain the Task read tier; mutations require
    // Task operate authority.
    {
      method: 'GET',
      path: '/api/tasks/:taskId/turn-references/:referenceId/support/bundles',
    },
    {
      method: 'GET',
      path: '/api/tasks/:taskId/turn-references/:referenceId/support/bundles/:bundleId/claims',
    },
    {
      method: 'POST',
      path: '/api/tasks/:taskId/turn-references/:referenceId/support',
    },
    {
      method: 'PUT',
      path: '/api/tasks/:taskId/turn-references/:referenceId/support',
    },
    {
      method: 'DELETE',
      path: '/api/tasks/:taskId/turn-references/:referenceId/support',
    },
    { method: 'PATCH', path: '/api/tasks/:taskId/status' },
    { method: 'GET', path: '/api/tasks/sessions/:sessionId/relations' },
    // Exact answer reopen is a bounded, reauthorized orchestration read.
    {
      method: 'GET',
      path: '/api/orchestration/sessions/:threadId/turns/:turnId',
    },
    { method: 'GET', path: '/api/starter-work' },
    { method: 'GET', path: '/api/starter-work/:starterId' },
    { method: 'GET', path: '/api/starter-work/:starterId/candidate' },
    { method: 'POST', path: '/api/starter-work/launch' },
    { method: 'GET', path: '/api/starter-work/:starterId/observation' },
    { method: 'POST', path: '/api/starter-work/bind' },
    { method: 'DELETE', path: '/api/starter-work/:starterId/binding' },
    // Reveal intents expose session metadata, not frames or input authority;
    // the route separately checks the Project, principal and device view grant.
    { method: 'GET', path: '/api/mobile-devices/agent-reveals' },
    { method: 'GET', path: '/api/mobile-devices/hosts' },
    { method: 'GET', path: '/api/mobile-devices/hosts/:hostId/devices' },
    { method: 'GET', path: '/api/mobile-devices/hosts/:hostId/sessions' },
    { method: 'GET', path: '/api/spatial-board' },
    { method: 'GET', path: '/api/spatial-board/resolved' },
    { method: 'POST', path: '/api/spatial-board/pins' },
    { method: 'PUT', path: '/api/spatial-board/pins/:pinId' },
    { method: 'DELETE', path: '/api/spatial-board/pins/:pinId' },
    { method: 'PATCH', path: '/api/spatial-board/title' },
    { method: 'PATCH', path: '/api/spatial-board/camera' },
    { method: 'POST', path: '/api/spatial-board/cleanup' },
    { method: 'POST', path: '/api/spatial-board/undo' },
    { method: 'POST', path: '/api/telemetry/events' },
    { method: 'GET', path: '/api/templates' },
    { method: 'POST', path: '/api/templates' },
    { method: 'DELETE', path: '/api/templates/:id' },
    { method: 'GET', path: '/api/templates/:id' },
    { method: 'POST', path: '/api/ui' },
    { method: 'GET', path: '/api/users/:alias' },
    { method: 'GET', path: '/api/users/search' },
    { method: 'GET', path: '/api/voice/agent' },
    { method: 'POST', path: '/api/voice/sessions' },
    { method: 'DELETE', path: '/api/voice/sessions/:id' },
    { method: 'GET', path: '/api/voice/status' },
    // #2144 slice 5: agent-facing enumeration of settings deep links;
    // read-only, no secrets. The body is a checked-in generated artifact of
    // labels, help sentences, scope names, section ids and URL paths — it
    // discloses strictly less than the `/config/app` read already at this
    // same tier, which returns the stored values themselves.
    { method: 'GET', path: '/api/settings/registry' },
    // #4516: the managed policy this server loaded — organization, support
    // link, locked setting PATHS, effective limits and a fingerprint. No
    // setting value and no secret; every user on the machine can already
    // read the policy file itself.
    { method: 'GET', path: '/api/settings/managed-policy' },
    { method: 'GET', path: '/api/feature-previews' },
    { method: 'GET', path: '/api/feature-previews/desktop-nearby/admission' },
    { method: 'PUT', path: '/api/feature-previews/:id' },
    { method: 'GET', path: '/bedrock/models' },
    { method: 'GET', path: '/bedrock/models/:modelId' },
    { method: 'GET', path: '/bedrock/models/:modelId/validate' },
    { method: 'GET', path: '/bedrock/pricing' },
    { method: 'GET', path: '/config/app' },
    { method: 'PUT', path: '/config/app' },
    { method: 'GET', path: '/config/app/log-level' },
    { method: 'PUT', path: '/config/app/log-level' },
    // The leaf also requires a current operator principal.
    { method: 'GET', path: '/config/autopilot-grants' },
    { method: 'POST', path: '/config/autopilot-grants' },
    { method: 'DELETE', path: '/config/autopilot-grants' },
    { method: 'DELETE', path: '/config/autopilot-grants/:id' },
    { method: 'GET', path: '/config/autopilot-grants/sessions/:id' },
    // The leaf also requires a current operator principal.
    { method: 'GET', path: '/config/delegation-grants' },
    { method: 'POST', path: '/config/delegation-grants' },
    { method: 'DELETE', path: '/config/delegation-grants/:id' },
    { method: 'GET', path: '/config/delegation-grants/sessions/:id' },
    { method: 'POST', path: '/config/first-run' },
    { method: 'POST', path: '/config/new-chat-default' },
    // #6048 "Use this network": the family tier is the floor; the handler
    // answers only the local operator (home possession), never an agent.
    { method: 'POST', path: '/config/lan-listener/network' },
    { method: 'GET', path: '/events' },
    { method: 'POST', path: '/invoke' },
    { method: 'GET', path: '/monitoring/events' },
    { method: 'GET', path: '/monitoring/metrics' },
    { method: 'GET', path: '/monitoring/stats' },
    { method: 'DELETE', path: '/notifications' },
    { method: 'GET', path: '/notifications' },
    { method: 'POST', path: '/notifications' },
    { method: 'DELETE', path: '/notifications/:id' },
    { method: 'POST', path: '/notifications/:id/action/:actionId' },
    // #2587: records the caller's own read marker on a notification it can
    // already read; the surface id is derived from the credential.
    { method: 'POST', path: '/notifications/:id/read' },
    { method: 'POST', path: '/notifications/:id/snooze' },
    { method: 'DELETE', path: '/notifications/activity' },
    { method: 'DELETE', path: '/notifications/activity/:id' },
    { method: 'GET', path: '/notifications/providers' },
    { method: 'GET', path: '/scheduler/events' },
    { method: 'GET', path: '/scheduler/jobs' },
    { method: 'POST', path: '/scheduler/jobs' },
    { method: 'DELETE', path: '/scheduler/jobs/:target' },
    { method: 'PUT', path: '/scheduler/jobs/:target' },
    { method: 'PUT', path: '/scheduler/jobs/:target/disable' },
    { method: 'PUT', path: '/scheduler/jobs/:target/enable' },
    { method: 'GET', path: '/scheduler/jobs/:target/logs' },
    { method: 'POST', path: '/scheduler/jobs/:target/run' },
    // The handler takes it from the Station's owner in person alone.
    { method: 'POST', path: '/scheduler/jobs/:target/take-over' },
    // Restarting or resolving a monitor changes this Station's scheduler
    // lifecycle/evidence state; neither crosses an Environment boundary, so
    // both retain the scheduler family's ordinary operate tier.
    { method: 'POST', path: '/scheduler/jobs/:target/monitor/restart' },
    { method: 'POST', path: '/scheduler/jobs/:target/monitor/resolve' },
    { method: 'GET', path: '/scheduler/jobs/preview-schedule' },
    { method: 'GET', path: '/scheduler/providers' },
    { method: 'GET', path: '/scheduler/stats' },
    { method: 'GET', path: '/scheduler/status' },
    { method: 'POST', path: '/scheduler/webhook' },
    { method: 'POST', path: '/tool-approval/:approvalId' },
    // archive#1131 review round 1 (HIGH): `createPluginRoutes`
    // (`plugins.ts`) composes five sibling route files by handing each a
    // shared local `const app = new Hono()` — invisible to the scan until
    // this round extended it to follow that `register*Routes(app, deps)`
    // convention. These 24 are the resulting `/api/plugins/**` leaves that
    // are NOT covered by the new `/api/plugins/host-approvals` explicit
    // rule above. Ordinary CRUD/lifecycle leaves (list/install/preview/
    // reload/update/delete a plugin, read or write its settings/overrides/
    // permissions/changelog/providers, serve its bundle) are no more
    // sensitive than the rest of the family — plain family inheritance.
    // Two got individual scrutiny rather than a rubber stamp:
    { method: 'GET', path: '/api/plugins' },
    // Retained plugin recovery backups (Feature Preview). The handler answers
    // only the operator credential, so a paired device that reaches it with
    // the family read scope is refused there; the scope is the floor.
    { method: 'GET', path: '/api/plugins/recovery-backups' },
    // The catalog handler also requires the operator as a person.
    { method: 'GET', path: '/api/plugins/operational-contributions' },
    // The plugin family scope admits the request. The recovery handler checks
    // the caller and reserves changes to browser admission for the operator.
    { method: 'GET', path: '/api/plugins/safe-mode' },
    { method: 'PUT', path: '/api/plugins/safe-mode' },
    // archive#3677 PR 3: locality-gated in-handler (see the family comment
    // on PAIRING_SCOPE_DOMAIN_PREFIXES) — the scope tier is deliberately the
    // family default, and the home-possession check is the authority.
    { method: 'GET', path: '/api/consent/native-eligibility' },
    { method: 'POST', path: '/api/consent/requests/:id/native-review' },
    { method: 'POST', path: '/api/consent/requests/:id/native-decide' },
    // archive#3122 stage 3 / archive#3677 PR 2: the Home role's leaves. GET reads a
    // derived status projection (no authority minted); DELETE revokes the
    // role, which only ever returns the root route to the built-in Home —
    // the fail-closed direction — so the family's ordinary mutate tier
    // suffices (the revoke reachability defect is disclosed at the route:
    // archive#3673). The GRANT channel now exists: request creation and the
    // status poll live under `/api/plugins/home-role/requests` and carry the
    // explicit `access:manage` override above — creating a request returns
    // the transaction-bound decision cookie, so it is authority-bearing.
    // Candidates is a read-only eligibility listing (no authority minted) on
    // the family GET tier.
    //
    // #2067 CORRECTION: "reveals no more than the plugin list" used to be the
    // whole justification, and it was true while the plugin list was an
    // unprojected instance inventory. It is now false as a justification and
    // true as a requirement: the plugin list is a per-principal projection,
    // so parity with it means this route must be projected too, which it now
    // is (`plugin-home-role-routes.ts` filters candidates through
    // `projectVisiblePlugins`). A wire scope is not what keeps this honest —
    // the projection in the handler is. See `PLUGIN_IDENTITY_ROUTES` for the
    // whole family and its dispositions.
    { method: 'GET', path: '/api/plugins/home-role' },
    { method: 'DELETE', path: '/api/plugins/home-role' },
    { method: 'GET', path: '/api/plugins/home-role/candidates' },
    { method: 'POST', path: '/api/plugins/home-role/requests' },
    { method: 'GET', path: '/api/plugins/home-role/requests/:id' },
    { method: 'GET', path: '/api/plugins/:name/bundle.css' },
    { method: 'GET', path: '/api/plugins/:name/bundle.js' },
    { method: 'GET', path: '/api/plugins/:name/changelog' },
    // POST /api/plugins/:name/grant (plugin-public-routes.ts) grants a
    // plugin permissions — authority-bearing, but the handler itself
    // already refuses (403) any permission whose tier is 'trusted'
    // (`getPermissionTier`, `plugin-permissions.ts`); only 'passive'
    // (auto-grant-eligible) and 'active' ("prompt tier", e.g.
    // `network.fetch`) permissions can be granted here. The family's
    // ordinary mutate tier (`orchestration:operate`) is the SAME tier
    // already required for comparably consequential `standard`-preset
    // actions elsewhere (`POST /api/coding/exec` runs an arbitrary shell
    // command, and since #2412 also needs a per-device `coding:exec`
    // grant; `POST /api/coding/git/push` pushes to a remote) — granting
    // an already-installed, operator-approved plugin one more
    // non-trusted permission is not more sensitive than those. No
    // override; family-inherited is the considered call here.
    { method: 'POST', path: '/api/plugins/:name/grant' },
    // DELETE /api/plugins/:name/grant (archive#3815) WITHDRAWS permissions.
    // Family-inherited for a different and stronger reason than the POST
    // above: this verb can only narrow what a plugin may do. The question a
    // scope override answers is "could a caller at this tier do something
    // more consequential than the rest of the family?", and taking authority
    // away is the safe direction — a caller who can already operate this
    // Station gains nothing by revoking a plugin's grant. Holding withdrawal
    // to a HIGHER tier than granting would make the dangerous direction the
    // easier one.
    { method: 'DELETE', path: '/api/plugins/:name/grant' },
    { method: 'GET', path: '/api/plugins/:name/overrides' },
    { method: 'PUT', path: '/api/plugins/:name/overrides' },
    { method: 'GET', path: '/api/plugins/:name/permissions' },
    { method: 'GET', path: '/api/plugins/:name/providers' },
    { method: 'GET', path: '/api/plugins/:name/settings' },
    { method: 'PUT', path: '/api/plugins/:name/settings' },
    { method: 'POST', path: '/api/plugins/:name/update' },
    // Same command authority as update, additionally restricted to the local operator.
    { method: 'POST', path: '/api/plugins/:name/releases' },
    // station#1744 (routes added by station#1377): the retained-recovery
    // leaves of `plugin-install-routes.ts`. `GET /:name/retained-generations`
    // pages `packageMcpJournal.history()` — this Station's own generation
    // records for one plugin (journal/plugin/incarnation ids, content digest,
    // counts), no filesystem path; the family's `GET /api/plugins` listing
    // already returns each plugin's `packageRoot` and digest to the same
    // read-tier caller, so this discloses strictly less. `GET
    // /:name/recovery-preview` returns `inspectRetainedPluginRecovery`'s
    // `view` (manifest, expected installation revision, permission basis,
    // dependency approvals, a recovery revision hash) and drops `source`;
    // it only reads the journal, manifests and digests — same shape as the
    // sibling `POST /preview`. `POST /:name/recover` re-materializes an
    // already-selected, locally retained generation through the SAME
    // `installPluginFromSource` seam `POST /install` and `POST /:name/update`
    // call, with the same operator-decision consent gate and no remote
    // fetch — a subset of `update`'s mutation surface, so the family's
    // ordinary mutate tier is the consistent call. None returns another
    // environment's or another Station's data.
    // #2067: per-principal plugin visibility. The scope tier is the family
    // default DELIBERATELY, because a wire scope is not what authorizes
    // these: every handler re-resolves the request's own principal and
    // refuses a non-operator in-handler
    // (`routes/plugins/plugin-visibility-routes.ts`), the same shape as the
    // locality-gated consent leaves above. `GET /visibility` discloses which
    // principals this instance has a pairing record of and which plugins
    // each has been granted — operator-only for that reason, never inherited
    // from a read tier alone.
    { method: 'GET', path: '/api/plugins/visibility' },
    { method: 'POST', path: '/api/plugins/visibility/grants' },
    { method: 'DELETE', path: '/api/plugins/visibility/grants' },
    // kontourai/station#1418, #1419: plugin command effects. Admission and
    // settlement are the family's ordinary mutate tier: admission answers
    // only for a plugin the caller's own principal can see (an invisible one
    // is refused as absent) and grants no capability beyond a local palette
    // effect; a settlement is bound to that principal and a per-document key.
    // Listing, reading and resolving withdrawals, listing uncaptured effects
    // and abandoning one are refused to non-operators inside the handler, the
    // same shape as the visibility grants above; none reaches another
    // environment's or another Station's data.
    { method: 'POST', path: '/api/plugins/:name/command-effects' },
    { method: 'POST', path: '/api/plugins/command-effects/settlements' },
    { method: 'GET', path: '/api/plugins/command-effects/withdrawals' },
    { method: 'GET', path: '/api/plugins/command-effects/withdrawals/:id' },
    { method: 'GET', path: '/api/plugins/command-effects/uncaptured' },
    {
      method: 'POST',
      path: '/api/plugins/command-effects/effects/:effectId/abandon',
    },
    {
      method: 'POST',
      path: '/api/plugins/command-effects/withdrawals/:id/resolve',
    },
    { method: 'GET', path: '/api/plugins/:name/retained-generations' },
    { method: 'GET', path: '/api/plugins/:name/recovery-preview' },
    { method: 'POST', path: '/api/plugins/:name/recover' },
    // Operator-only in-handler, like the visibility leaves above. It records
    // in memory that no other Station uses this home; it changes no plugin.
    {
      method: 'POST',
      path: '/api/plugins/:name/confirm-interrupted-change',
    },
    // Operator-only in-handler as well: it deletes files Station put aside.
    { method: 'DELETE', path: '/api/plugins/:name/files-put-aside' },
    { method: 'GET', path: '/api/plugins/check-updates' },
    // POST /api/plugins/:name/fetch is currently a stub that always 403s
    // ("Plugin fetch proxy is disabled until plugin execution identity is
    // verifiable") — no live behavior to be more sensitive than its
    // family yet; revisit this line when that proxy is actually wired up.
    { method: 'POST', path: '/api/plugins/:name/fetch' },
    { method: 'POST', path: '/api/plugins/fetch' },
    { method: 'POST', path: '/api/plugins/install' },
    { method: 'POST', path: '/api/plugins/preview' },
    // #2323 S1: `POST /validate` is an authoring check that installs nothing,
    // but it stays on the family's operate tier rather than an explicit
    // read override like `/api/projects/:slug/file-preview`. That override is
    // justified there by "no caller-supplied root"; this route takes one:
    // the body names an arbitrary absolute host path, and validate reads and
    // returns the manifest found there. (It never fetches or clones, and it
    // refuses UNC, device and automount paths before any filesystem call.)
    // Its sibling
    // `/preview`, which reads the same, is family-inherited here too. A
    // read-only paired device gains nothing it should have from reaching it;
    // the agent tool calls it with the local operator credential either way.
    { method: 'POST', path: '/api/plugins/validate' },
    { method: 'POST', path: '/api/plugins/reload' },
    { method: 'DELETE', path: '/api/plugins/:name' },
    // #2323 S5: the proposal leaves (`plugin-proposal-routes.ts`). Plain
    // family inheritance, reviewed per leaf: GET lists and reads open asks
    // (a source path or plugin name, a rationale, the reporting agent);
    // POST / records an ask and changes nothing a plugin runs; POST
    // /:id/dismiss closes an ask and is additionally refused in-handler to
    // Station's internal agent caller. None mints decision authority: a
    // proposal is never read as consent by `/api/plugins/install`.
    { method: 'GET', path: '/api/plugin-proposals' },
    { method: 'POST', path: '/api/plugin-proposals' },
    { method: 'GET', path: '/api/plugin-proposals/:id' },
    { method: 'POST', path: '/api/plugin-proposals/:id/dismiss' },
    // #2323 S4: `GET /api/plugin-sources` (plugin-source-status-routes.ts).
    // Plain family inheritance on the read tier: it lists which installed
    // plugin each Project folder is the source of and whether that folder
    // changed, and the handler answers only the operator (404 otherwise).
    // It changes nothing; the reinstall it leads to is `/api/plugins/
    // preview` and `/install`, which keep their own tiers and person gates.
    { method: 'GET', path: '/api/plugin-sources' },
    // app.all('/:name/*', ...) (plugin-public-routes.ts) forwards ANY
    // method into a plugin's OWN registered server module — genuinely
    // method-agnostic (Station's "GET is safe" assumption does not hold
    // for third-party code), so the discovered leaf is expanded to one
    // entry per concrete method (see pairing-route-leaf-scan.ts's
    // ALL_METHOD_EXPANSION) and each needs its own line here rather than
    // one shared verdict. Reasoned as follows rather than table-overridden:
    // a precise scope-table override isn't expressible — the varying
    // `:name` segment sits BEFORE the wildcard tail, so no literal prefix
    // can select "only requests that fall through to this catch-all"
    // without also raising (or missing) its literal-path siblings above
    // (`/:name/grant`, `/:name/settings`, etc., which share the exact same
    // `/api/plugins/<name>/...` shape). The real backstop lives one layer
    // in: reaching this handler at all requires the SAME plugin already
    // holds the 'trusted'-tier `plugin.server` permission
    // (`hasGrant(..., 'plugin.server')`), and 'trusted' permissions can
    // now ONLY be granted through `/api/plugins/host-approvals/**` (see
    // that entry's own comment above) — access:manage-gated, i.e. never
    // reachable by a merely-paired remote device after this PR. So a
    // remote device cannot cause a NEW plugin to become reachable through
    // this catch-all; only a plugin the operator's own local/full
    // credential already approved for server access is exposed here, at
    // the family's ordinary tier. Recommended follow-up (not done here):
    // either give the scope table param-aware/route-order-aware matching,
    // or add a defense-in-depth scope check inline in the handler itself
    // so this doesn't rely solely on the permission subsystem staying
    // correct.
    { method: 'GET', path: '/api/plugins/:name/*' },
    { method: 'HEAD', path: '/api/plugins/:name/*' },
    { method: 'POST', path: '/api/plugins/:name/*' },
    { method: 'PUT', path: '/api/plugins/:name/*' },
    { method: 'PATCH', path: '/api/plugins/:name/*' },
    { method: 'DELETE', path: '/api/plugins/:name/*' },
  ];

/**
 * Leaf-level explicit-declaration check (archive#1131): true when `method`
 * `path` resolves through an `origin: 'explicit'` rule (a human already
 * consciously scoped this exact path/family), or is listed in
 * {@link PAIRING_SCOPE_FAMILY_INHERITED_LEAVES} (a human already looked at
 * this exact leaf and confirmed the family default is fine for it). False
 * for an unmapped path (fail-closed — `matchPairingScopeRule` returned
 * `undefined`) or for a family-governed leaf nobody has declared yet.
 */
export function isLeafScopeDeclared(method: string, path: string): boolean {
  const externalCapability = requiredExternalSurfaceCapability(
    'http',
    method,
    path,
  );
  // Public and dedicated-token routes are deliberate declarations in the
  // central external-surface table, not pairing-scope leaves. Once AST
  // discovery sees them, count that explicit non-pairing classification
  // rather than forcing them into the pairing allowlist too.
  if (externalCapability && externalCapability.capability !== 'pairing-scope') {
    return true;
  }
  const match = matchPairingScopeRule(method, path);
  if (!match) return false;
  if (match.origin === 'explicit') return true;
  const normalizedMethod = method.toUpperCase();
  return PAIRING_SCOPE_FAMILY_INHERITED_LEAVES.some(
    (leaf) => leaf.method === normalizedMethod && leaf.path === path,
  );
}
