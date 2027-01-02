/**
 * The account-bound device authority gate — extracted verbatim from
 * `configureRuntimeRoutes` (runtime-routes.ts) so tests exercise the real
 * middleware, not a copy.
 *
 * An account-bound device (a paired device whose `principalBinding.kind` is
 * `account`) is restricted to an explicit public/self-service route
 * allowlist and must carry a CURRENT authenticated account session. A
 * personal access token tied to an account (#3586) carries no session: the
 * pairing service resolves it only while its account's standing is current,
 * it must present no other account or ingress identity, and its allowlist
 * is narrower still (see {@link isAccountTokenRefusedRoute}). This is
 * the client-side containment for shared deployments (#488's restricted
 * guest surface among them); it is authorization boundary logic, not a
 * principal resolver — the effective principal still belongs to the
 * canonical owner in `runtime-routes.ts`.
 */

import {
  ACCOUNT_AUTHENTICATION_FAILURE_HEADER,
  ACCOUNT_SIGN_OUT_HELPS,
  CONNECTED_FOR_SOMEONE_ELSE,
} from '@kontourai/station-contracts/application-session';
import type { DevicePrincipalBinding } from '@kontourai/station-contracts/environment-security';
import {
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
} from '@kontourai/station-contracts/environment-security';
import { NATIVE_DEVICE_PROOF_SELF_RECEIPT_BASE_PATH } from '@kontourai/station-contracts/native-device-proof';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { humanPrincipal as deploymentHumanPrincipal } from '@kontourai/station-contracts/principal';
import { nativeDeviceOnlyObservationRoute } from '../../security/native-device-request-authority.js';
import {
  isRelayManagementHttpLeaf,
  matchPairingScopeRule,
  requiredExternalSurfaceCapability,
} from '../../security/pairing-route-scopes.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  getRuntimeNativeDeviceProofPrincipal,
} from '../../security/runtime-request-security.js';
import { deploymentAccountPrincipal } from '../../services/identity/deployment-authentication-service.js';
import { PrincipalUnresolvedError } from '../../services/identity/principal-resolver.js';
import {
  isAgentAudienceSurface,
  isAgentManagementSurface,
} from './agent-audience-gate.js';

const admittedAccountBoundRequests = new WeakSet<Request>();

export function isAdmittedAccountBoundRequest(request: Request): boolean {
  return admittedAccountBoundRequests.has(request);
}

// Personal visibility on one publication. Do not admit publication writes.
function sharedTaskPresenceLeaf(method: string, path: string): boolean {
  return (
    (method === 'GET' || method === 'POST') &&
    /^\/api\/projects\/[^/]+\/shared-work\/[^/]+\/presence$/.test(path)
  );
}

export function accountBoundProjectRouteMayPass(
  method: string,
  path: string,
): boolean {
  return !(
    (path === '/api/projects' || path.startsWith('/api/projects/')) &&
    method !== 'GET' &&
    method !== 'HEAD' &&
    !sharedTaskPresenceLeaf(method, path) &&
    !isAccountBoundGuestAdminWrite(path, method) &&
    !isAccountBoundRoomLeaf(path, method) &&
    !isAccountBoundLayoutLeaf(path, method)
  );
}

/** Structural Hono context — the gate reads/answers, never dispatches. */
interface GateContext {
  env: unknown;
  req: {
    raw: Request;
    path: string;
    method: string;
    header(name: string): string | undefined;
  };
  header(name: string, value: string): void;
  json(value: unknown, status: 401 | 403 | 503): Response;
}

/** The verified ingress fact the deployment layer recognizes (`identifyIngress`). */
type IngressIdentity = { provider: string; subject: string } | null;

function isAccountDeviceBinding(
  binding: DevicePrincipalBinding,
): binding is Extract<DevicePrincipalBinding, { kind: 'account' }> {
  return 'kind' in binding && binding.kind === 'account';
}

function principalForDeviceBinding(binding: DevicePrincipalBinding) {
  // The SAME canonical constructors `runtime-routes.ts`'s identical helper
  // uses — no second id derivation exists here.
  return isAccountDeviceBinding(binding)
    ? deploymentAccountPrincipal(
        binding.issuer,
        binding.subject,
        binding.displayName,
      )
    : deploymentHumanPrincipal(
        binding.provider,
        binding.subject,
        binding.subject,
      );
}

/** Exact relationship leaves only; domain authority still decides every target. */
export function isTaskRelationshipHttpLeaf(
  method: string,
  path: string,
): boolean {
  if (method === 'GET' || method === 'HEAD')
    return /^\/api\/tasks\/[^/]+\/(?:children|work-chats(?:\/[^/]+)?)$/.test(
      path,
    );
  if (method === 'PUT') return /^\/api\/tasks\/[^/]+\/parent$/.test(path);
  if (method === 'POST')
    return /^\/api\/tasks\/[^/]+\/(?:children|work-chats)$/.test(path);
  return method === 'DELETE' && /^\/api\/tasks\/[^/]+\/work-chats$/.test(path);
}

/** Task room transport only; room membership still authorizes every effect. */
export function isTaskRoomHttpLeaf(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD')
    return /^\/api\/tasks\/[^/]+\/room(?:\/(?:history|document|events))?$/.test(
      path,
    );
  return (
    method === 'POST' &&
    /^\/api\/tasks\/[^/]+\/room\/(?:messages|live|edit-plan)$/.test(path)
  );
}

/**
 * The shared Task agent leaves (requests, results, decisions and reviews),
 * which a Project member reaches as they reach the Task room.
 */
export function isSharedTaskAgentHttpLeaf(
  method: string,
  path: string,
): boolean {
  return sharedTaskAgentLeaf(method, path);
}

// Unlike discussion, shared compute always requires the direct account
// session. Do not include these paths in the Device-only observation exception.
function sharedTaskAgentLeaf(method: string, path: string): boolean {
  if (method === 'GET' || method === 'POST') {
    if (/^\/api\/tasks\/[^/]+\/room\/agent-decisions\/shared$/.test(path))
      return true;
    if (
      /^\/api\/tasks\/[^/]+\/room\/agent-results\/[^/]+\/[^/]+\/review$/.test(
        path,
      )
    )
      return true;
    if (
      method === 'POST' &&
      /^\/api\/tasks\/[^/]+\/room\/agent-results\/[^/]+\/[^/]+\/review\/[^/]+$/.test(
        path,
      )
    )
      return true;
  }
  if (method === 'GET')
    return /^\/api\/tasks\/[^/]+\/room\/(?:agent-requests\/shared(?:-capabilities)?|agent-results\/(?:shared|[^/]+\/[^/]+))$/.test(
      path,
    );
  if (method === 'POST')
    return /^\/api\/tasks\/[^/]+\/room\/agent-requests\/shared$/.test(path);
  return (
    method === 'DELETE' &&
    /^\/api\/tasks\/[^/]+\/room\/agent-requests\/shared\/[^/]+$/.test(path)
  );
}

/** Layout transport only; principal ownership and Project action checks remain in their routes. */
function isAccountBoundLayoutLeaf(path: string, method: string): boolean {
  if (method === 'GET' || method === 'HEAD')
    return (
      /^\/api\/me\/layouts(?:\/[^/]+(?:\/open)?)?$/.test(path) ||
      /^\/api\/projects\/[^/]+\/layouts(?:\/[^/]+)?$/.test(path)
    );
  if (method === 'POST')
    return (
      /^\/api\/me\/layouts(?:\/clone-project|\/[^/]+\/(?:clone|promote))?$/.test(
        path,
      ) ||
      /^\/api\/projects\/[^/]+\/layouts(?:\/(?:apply|from-plugin))?$/.test(path)
    );
  if (method === 'PUT')
    return (
      /^\/api\/me\/layouts\/[^/]+$/.test(path) ||
      /^\/api\/projects\/[^/]+\/(?:layouts\/[^/]+|layout-policy)$/.test(path)
    );
  return (
    method === 'DELETE' &&
    (/^\/api\/me\/layouts\/[^/]+$/.test(path) ||
      /^\/api\/projects\/[^/]+\/layouts\/[^/]+$/.test(path))
  );
}

export interface AccountBoundDeviceGateDeps {
  localAccountSignOutEnabled?: boolean;
  accountSessionOwnsPerson?(request: Request): boolean;
  currentRelationshipAccountDevice?(
    request: Request,
    binding: Extract<DevicePrincipalBinding, { kind: 'account' }>,
  ): boolean;
  identifyDevice(credential: string):
    | {
        principalBinding?: DevicePrincipalBinding;
        credentialKind?: string;
      }
    | null
    | undefined;
  /** The SAME ingress reader `runtime-routes.ts` resolves principals with. */
  identifyIngress(context: {
    env: unknown;
    req: { header(name: string): string | undefined };
  }): IngressIdentity;
  deploymentAuthentication?: {
    service: {
      /** Whether the request presents any account credential at all. */
      hasCredential(request: Request): boolean;
      current(
        request: Request,
      ):
        | { kind: 'authenticated'; principal: PrincipalRef }
        | { kind: 'absent' }
        | { kind: 'invalid'; reason: string }
        | { kind: 'unavailable' }
        | undefined;
      resolvePrincipal(
        request: Request,
        corroborating?: readonly PrincipalRef[],
      ): PrincipalRef | undefined;
    };
  };
  /**
   * #2893 pilot: the shared native current-Device resolver. When a request
   * carries a proven native Device authority, its (account-bound) Device
   * binding replaces the credential lookup as this gate's binding source.
   */
  resolveNativeDevice?: (request: Request) =>
    | {
        device: { principalBinding?: DevicePrincipalBinding };
      }
    | undefined;
}

/**
 * Same derivation as `runtime-routes.ts`'s `principalForDeviceBinding` —
 * both call the canonical deployment principal constructors above.
 */
const gatePrincipalForDeviceBinding = principalForDeviceBinding;

/**
 * #488 guest administration through the account-bound allowlist.
 *
 * An account-bound admin CANNOT reach Project administration without this:
 * the pairing-scope table already grants `GET /api/projects/:slug/access`
 * at `orchestration:read` and the four mutation leaves at
 * `orchestration:operate`, and the membership service already predicates on
 * the `admin` role — but this gate denied every nested path and every
 * Project non-GET before either was consulted. The allowlist, the pairing
 * scopes, and the membership predicates compose: all three must admit.
 *
 * Exactly five leaves, method-pinned:
 * - `GET /api/projects/:slug/access` (HEAD alongside, as elsewhere);
 * - `POST .../access/invitations`, `POST .../access/invitations/:id/revoke`,
 *   `POST .../access/members`, `POST .../access/transfer`.
 *
 * Deliberately NOT opened: `POST .../access/enable` (first-sharing
 * bootstrap stays operator-only via `authority.operator()`), every other
 * private/nested/terminal/inference/Task-execution/admin path, and every
 * non-POST verb on the four mutation leaves.
 *
 * The guest device grant for this surface is exactly
 * `orchestration:read orchestration:operate`, operator-approved through the
 * existing `POST /api/pairing/devices/:deviceId/scope` rescope — WITHOUT
 * `terminal:operate` and WITHOUT `access:manage`. Never the `standard`
 * preset: that preset carries a terminal a guest manager must not hold.
 */
function isAccountBoundGuestAdminLeaf(path: string, method: string): boolean {
  if (
    (method === 'GET' || method === 'HEAD') &&
    /^\/api\/projects\/[^/]+\/access$/.test(path)
  )
    return true;
  return isAccountBoundGuestAdminWrite(path, method);
}

/**
 * #3586: an account-bound device's own personal access tokens (list, make,
 * revoke), method-pinned. The route handler refuses a token caller itself.
 */
function isAccountBoundOwnTokenLeaf(path: string, method: string): boolean {
  return (
    ((method === 'GET' || method === 'HEAD' || method === 'POST') &&
      path === '/api/access/tokens') ||
    (method === 'DELETE' && /^\/api\/access\/tokens\/[^/]+$/.test(path))
  );
}

/** A person's own notification feed and its read/dismiss mutations. */
function isAccountBoundPersonNotificationLeaf(
  path: string,
  method: string,
): boolean {
  return (
    ((method === 'GET' || method === 'HEAD') &&
      path === '/api/me/notifications') ||
    (method === 'POST' &&
      /^\/api\/me\/notifications\/[^/]+\/read$/.test(path)) ||
    (method === 'DELETE' && /^\/api\/me\/notifications\/[^/]+$/.test(path))
  );
}

/**
 * #3586: what an account-tied personal access token may never reach, even
 * inside the account-bound allowlist: the account's own sign-in surface,
 * token management (a token never makes or lists tokens), and every
 * Project access leaf, the administration read included. A leaked script
 * credential must not administer who holds a Project.
 */
function isAccountTokenRefusedRoute(path: string): boolean {
  return (
    path === '/api/account-auth' ||
    path.startsWith('/api/account-auth/') ||
    path === '/api/access/tokens' ||
    path.startsWith('/api/access/tokens/') ||
    /^\/api\/projects\/[^/]+\/access(?:\/|$)/.test(path)
  );
}

function isAccountBoundGuestAdminWrite(path: string, method: string): boolean {
  if (method !== 'POST') return false;
  return (
    /^\/api\/projects\/[^/]+\/access\/invitations$/.test(path) ||
    /^\/api\/projects\/[^/]+\/access\/invitations\/[^/]+\/revoke$/.test(path) ||
    /^\/api\/projects\/[^/]+\/access\/members$/.test(path) ||
    /^\/api\/projects\/[^/]+\/access\/transfer$/.test(path)
  );
}

/**
 * Closed Room leaves; the mounted service owns each membership action. A
 * channel (#4792) serves the default room's per-room leaves under
 * `/channels/:channelId`, plus the channel list, create and update.
 * Reactions, edits, deletes and message files (#4796, #4797, #4812) are
 * per-room leaves too: `discuss` to write, `view` to read a file.
 *
 * Files differ from the Task room on purpose. Task-room leaves exclude
 * attachments (#4343, beside agent requests, memory, review and settlement)
 * because Task-room files flow into Agent requests that run on the
 * operator's credentials, the shared-execution question #4136 still owns.
 * Project-room files never reach an Agent: an Agent request captures only
 * each message's actor, text, id and sequence. They are bound to the person
 * who uploaded them, so a message can name only its author's own files, and
 * they sit under the chat attachment count/size limits and the separate
 * store's retention. So account-bound members may share them here.
 */
function isAccountBoundRoomLeaf(path: string, method: string): boolean {
  if (method === 'GET' || method === 'HEAD')
    return (
      /^\/api\/projects\/[^/]+\/room(?:\/(?:messages|events|members|agents\/[^/]+|attachments\/[^/]+))?$/.test(
        path,
      ) ||
      /^\/api\/projects\/[^/]+\/channels(?:\/[^/]+(?:\/(?:messages|events|members|agents\/[^/]+|attachments\/[^/]+))?)?$/.test(
        path,
      ) ||
      /^\/api\/projects\/[^/]+\/rooms\/live$/.test(path)
    );
  if (method === 'PUT')
    return /^\/api\/projects\/[^/]+\/(?:room|channels\/[^/]+)\/note$/.test(
      path,
    );
  if (method === 'PATCH')
    return /^\/api\/projects\/[^/]+\/channels\/[^/]+$/.test(path);
  return (
    method === 'POST' &&
    (/^\/api\/projects\/[^/]+\/room\/(?:init|messages|messages\/[^/]+\/(?:reactions|edit|delete)|attachments|presence|typing|agents|agents\/[^/]+\/(?:cancel|reconcile))$/.test(
      path,
    ) ||
      /^\/api\/projects\/[^/]+\/channels(?:\/[^/]+\/(?:messages|messages\/[^/]+\/(?:reactions|edit|delete)|attachments|presence|typing|agents|agents\/[^/]+\/(?:cancel|reconcile)))?$/.test(
        path,
      ))
  );
}

/**
 * A person's own records outside Projects, each shown to filter by person
 * (`runtime-routes-device-session-chat-principal.test.ts`, the sweep of
 * another person's phone). Read-only.
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

const PERSON_OWN_RECORD_LEAVES: readonly {
  readonly method: 'GET';
  readonly path: RegExp;
  readonly reason: string;
}[] = [
  {
    method: 'GET',
    path: new RegExp(
      `^${escapeRegExp(NATIVE_DEVICE_PROOF_SELF_RECEIPT_BASE_PATH)}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/receipt$`,
    ),
    reason:
      "A native device's own proof receipt; its handler answers only the device that holds the binding.",
  },
  {
    method: 'GET',
    path: /^\/events$/,
    reason:
      'The live stream; each frame is filtered to what the reader may read.',
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/events$/,
    reason:
      'The live Session stream; each change reaches only readers of that Session.',
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions$/,
    reason: "The person's own Sessions; the list reads by Session owner.",
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/[^/]+\/event-window$/,
    reason:
      "One of the person's own Sessions; another's answers the plain not-found.",
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/sessions\/read-model$/,
    reason:
      "The person's own Sessions as the app lists them; the same read rule as the Session list.",
  },
  {
    method: 'GET',
    path: /^\/api\/tasks$/,
    reason:
      'The Task board answers a person with nothing to show; their Tasks are listed in their Projects.',
  },
  {
    method: 'GET',
    path: /^\/api\/me\/appearance$/,
    reason: "The person's own appearance.",
  },
  {
    method: 'GET',
    path: /^\/api\/feature-previews$/,
    reason:
      "The Station's feature switches the app draws itself from; no person's records.",
  },
  {
    method: 'GET',
    path: /^\/api\/orchestration\/work-claims$/,
    reason:
      'Claims on the Sessions this person may read (runtime-routes-station-control-work-claims.test.ts).',
  },
  {
    method: 'GET',
    path: /^\/api\/runs$/,
    reason: "The person's own runs; the inventory reads by Session owner.",
  },
  {
    method: 'GET',
    path: /^\/api\/action-operations$/,
    reason: "The person's own operations; the list reads by account.",
  },
  {
    method: 'GET',
    path: /^\/monitoring\/(?:events|stats|metrics)$/,
    reason:
      "The person's own monitoring rows; the Agent roster and metrics answer empty.",
  },
  {
    method: 'GET',
    path: /^\/api\/insights$/,
    reason: "The person's own activity; the rollup reads by owner.",
  },
  {
    method: 'GET',
    path: /^\/api\/analytics\/usage-export$/,
    reason: "The person's own usage receipts; the export binds the reader.",
  },
  {
    method: 'GET',
    path: /^\/api\/attachments\/[^/]+$/,
    reason:
      "A file in one of the person's own chats; the route reads by the chat's owner, and anyone else's reads as one that does not exist.",
  },
  {
    method: 'GET',
    path: /^\/api\/system\/core-update\/running-turns$/,
    reason:
      "The person's own running turns and only a count of the rest, so an update says whose work it would stop.",
  },
];

/**
 * Member surfaces decided elsewhere, shown to filter for a member: search
 * scoped to the member's Projects, and every Agent surface the Agent
 * audience gate answers for a member itself.
 */
const PERSON_MEMBER_SURFACES: readonly {
  readonly matches: (method: string, path: string) => boolean;
  readonly reason: string;
}[] = [
  {
    matches: (method, path) =>
      method === 'POST' && /^\/api\/search(?:\/resolve-open)?$/.test(path),
    reason:
      "Search and opening a result, scoped to the member's Projects; a hidden result is indistinguishable from none.",
  },
  {
    matches: (method, path) =>
      (method === 'GET' || method === 'HEAD') &&
      /^\/api\/plugins(?:\/[^/]+\/bundle\.(?:js|css))?$/.test(path),
    reason:
      'The apps this person may see and their bundles: the per-person projection (#2067); a hidden app answers as absent.',
  },
  {
    matches: (method, path) =>
      method === 'POST' && path === '/api/presence/focus',
    reason:
      "The person's own focus, recorded for their device; it quiets only their own notices.",
  },
  {
    // Not what changes Station's Agents, nor a chat with the owner's
    // private memory: those are the owner's.
    matches: (method, path) =>
      isAgentAudienceSurface(method, path) &&
      !isAgentManagementSurface(method, path) &&
      path !== '/api/orchestration/chat/with-private-memory' &&
      // Standing permission for an Agent's tools is the owner's to read,
      // give and take back.
      !/^\/api\/agents\/unattended-grants(?:\/|$)/.test(path),
    reason:
      'The Agent audience gate answers a member here itself: the member catalogue, the uniform not-found, and the member refusals.',
  },
  {
    // Not what runs a model on the owner's engines for them (a new title,
    // a generated summary): those are the owner's.
    matches: (method, path) =>
      /^\/agents\/[^/]+\/conversations(?:\/[^/]+(?:\/[a-z/-]+)?)?$/.test(
        path,
      ) &&
      !/\/regenerate-title$/.test(path) &&
      !(method === 'POST' && /\/summary$/.test(path)),
    reason:
      "The person's own conversations under an Agent: each route decides by the conversation's owner, and another's answers as missing.",
  },
  {
    matches: (method, path) =>
      (method === 'GET' &&
        path === '/api/orchestration/attachment-staging/capability') ||
      (method === 'POST' &&
        /^\/api\/orchestration\/attachment-staging\/(?:prepare|reconcile)$/.test(
          path,
        )) ||
      ((method === 'PUT' || method === 'DELETE') &&
        /^\/api\/orchestration\/attachment-staging\/[^/]+$/.test(path) &&
        !/\/(?:capability|prepare|reconcile)$/.test(path)),
    reason:
      "The person's own staged attachments; sending one decides the chat, which they must be allowed to continue.",
  },
];

function isPersonOwnRecordLeaf(method: string, path: string): boolean {
  return PERSON_OWN_RECORD_LEAVES.some(
    (leaf) =>
      (method === leaf.method ||
        (method === 'HEAD' && leaf.method === 'GET')) &&
      leaf.path.test(path),
  );
}

/** The refusal for an address that is the Station owner's. */
export const STATION_OWNER_ONLY = {
  success: false,
  code: 'station_owner_only',
  error: "This is for this Station's owner.",
} as const;

export const OWNER_DEVICE_SIGNED_IN_SENTENCE =
  "You're signed in to an account on this device. Sign out of it here to use Station as its owner.";

/**
 * The same refusal on a device of the owner's that is signed in to an
 * account: without that account the device would be the owner's, so the way
 * out is to sign out of it here. Said only when signing out really helps.
 */
export const STATION_OWNER_ONLY_SIGNED_IN = {
  success: false,
  code: 'station_owner_only',
  error: OWNER_DEVICE_SIGNED_IN_SENTENCE,
  details: ACCOUNT_SIGN_OUT_HELPS,
} as const;

/**
 * An unconfirmed device acts as itself. It may be the owner’s waiting
 * phone, a guest’s older phone, or a device whose login the owner said
 * belongs to someone else.
 */
export const STATION_OWNER_ONLY_DEVICE_WAITING = {
  success: false,
  code: 'station_owner_only',
  error:
    'This device isn’t confirmed yet. If it’s the Station owner’s, confirm it on the computer Station runs on, in Manage Station › Devices with access.',
  details: { deviceWaiting: true },
} as const;

/**
 * Authority model v2 (RD-7): the one list of addresses a person held to
 * Project roles may reach, however they arrived: a device bound to an
 * account, a phone tied to a Tailscale login, an account session or a
 * person's token. Every other address is the Station owner's and stays
 * closed until it is shown to filter by person. That holds for Project
 * addresses too: only the Project leaves named here pass, each to that
 * Project's own membership checks. A Project address not named here is
 * closed like any other, so open one only by naming it here with its reason.
 */
/**
 * The scope table's person leaves (`accountBoundPerson: true` in
 * `pairing-route-scopes.ts`), which `personRouteAllowed` opens by their rule,
 * with the reason for each family. A flagged rule without one here fails the
 * coverage test.
 */
export const PERSON_SCOPE_LEAF_REASONS: readonly {
  readonly idPrefix: string;
  readonly reason: string;
}[] = [
  { idPrefix: '/api/read-markers/', reason: "The person's own read markers." },
  {
    idPrefix: '/api/analytics/source-grant-approvals',
    reason: "The person's own approvals to share their usage, bound to them.",
  },
  {
    idPrefix: '/api/analytics/recipient-candidates',
    reason: 'Recipients the person chose for their own usage, bound to them.',
  },
  {
    idPrefix: '/api/analytics/source-enrollments',
    reason: "The person's own usage source enrollments.",
  },
  {
    idPrefix: '/api/analytics/saved-views',
    reason: "The person's own saved analytics views.",
  },
  {
    idPrefix: '/api/projects/:slug/worktrees',
    reason: "A Project's worktrees, behind that Project's membership checks.",
  },
];

type PersonAddressMatch = (
  method: string,
  path: string,
  request: Request,
  accountToken: boolean,
) => boolean;

const read = (method: string) => method === 'GET' || method === 'HEAD';

/**
 * Every other address a person may reach, each with its reason. Matching is
 * exactly what this gate allowed before the list had reasons.
 */
export const PERSON_ADDRESSES: readonly {
  readonly matches: PersonAddressMatch;
  readonly reason: string;
}[] = [
  {
    matches: (method, path, _request, token) =>
      !token &&
      (isPersonOwnRecordLeaf(method, path) ||
        PERSON_MEMBER_SURFACES.some((surface) =>
          surface.matches(method, path),
        )),
    reason:
      'Own records and member surfaces, each listed with its reason above; a person’s token keeps the narrower list.',
  },
  {
    matches: (method, path) =>
      (method === 'GET' &&
        [
          '/api/tool-library/access',
          '/api/tool-library/catalog',
          '/api/tool-library/requests',
        ].includes(path)) ||
      (method === 'POST' && path === '/api/tool-library/requests') ||
      // Reading a Project's Agent teams, policy and stewardship.
      (method === 'GET' &&
        /^(?:\/api\/tool-library\/projects\/[^/]+\/agents(?:\/[^/]+(?:\/stewardship)?)?|\/api\/tool-library\/projects\/[^/]+\/(?:policy|stewardship|teams))$/.test(
          path,
        )) ||
      // Teams and stewardship, behind the Project's admin role. Changing
      // what an Agent may do (its policy, its tools) and discovering a
      // source (which starts something on the computer) are the owner's.
      (['POST', 'PUT'].includes(method) &&
        /^\/api\/tool-library\/projects\/[^/]+\/(?:teams|stewardship|agents\/[^/]+\/stewardship)$/.test(
          path,
        )) ||
      (method === 'DELETE' &&
        /^\/api\/tool-library\/projects\/[^/]+\/teams\/[^/]+$/.test(path)) ||
      (/^\/api\/tool-library\/accounts\/[^/]+(?:\/(?:authorize|callback))?$/.test(
        path,
      ) &&
        ['GET', 'POST'].includes(method)),
    reason:
      "The tool library as a member sees it: requests, the person's own tool accounts, and their Projects' Agent teams, each behind its Project role.",
  },
  {
    matches: (method, path) =>
      read(method) &&
      (path === '/api/knowledge/capabilities' ||
        path === '/api/knowledge/s3-sources/capabilities' ||
        /^\/api\/knowledge\/s3-sources\/projects\/[^/]+(?:\/[^/]+\/(?:objects|object))?$/.test(
          path,
        ) ||
        path === '/api/knowledge/roots' ||
        path === '/api/knowledge/adapters' ||
        /^\/api\/knowledge\/roots\/[^/]+\/document-imports\/[^/]+\/originals\/\d+$/.test(
          path,
        ) ||
        /^\/api\/knowledge\/roots\/[^/]+\/(?:graph|records(?:\/[^/]+)?)$/.test(
          path,
        )),
    reason:
      'Knowledge reads, each answering with the roots and records the reader may read.',
  },
  {
    matches: (_method, path) => path === '/' || path.startsWith('/assets/'),
    reason: 'The app itself.',
  },
  {
    matches: (method, path, request) =>
      !!getRuntimeNativeDeviceProofPrincipal(request) &&
      (nativeDeviceOnlyObservationRoute(method, path) ||
        isRelayManagementHttpLeaf({ method, path })),
    reason:
      'Neutral observations and relay management, open only to a verified native Device proof.',
  },
  {
    matches: (method, path) =>
      // The person's Project list; creating a Project is the owner's.
      (path === '/api/projects' && (method === 'GET' || method === 'HEAD')) ||
      (method === 'GET' &&
        /^\/api\/projects\/[^/]+\/learning\/published\/lessons$/.test(path)) ||
      // A Project's page; deleting a Project is the owner's.
      (/^\/api\/projects\/[^/]+$/.test(path) && method !== 'DELETE') ||
      /^\/api\/projects\/[^/]+\/shared-work(?:\/[^/]+\/(?:history|document|publication))?$/.test(
        path,
      ) ||
      sharedTaskPresenceLeaf(method, path) ||
      isAccountBoundGuestAdminLeaf(path, method) ||
      isAccountBoundRoomLeaf(path, method) ||
      isAccountBoundLayoutLeaf(path, method),
    reason:
      "The named Project leaves: the person's Project list (reading; only the owner creates a Project), a Project's page, shared work, lessons, room, layouts and guest administration, each behind that Project's membership checks.",
  },
  {
    matches: (method, path) =>
      isTaskRelationshipHttpLeaf(method, path) ||
      isTaskRoomHttpLeaf(method, path) ||
      sharedTaskAgentLeaf(method, path),
    reason:
      "The Task room, its relationships and shared Task agents, behind the Task's Project role.",
  },
  {
    matches: (method, path) =>
      isAccountBoundOwnTokenLeaf(path, method) ||
      isAccountBoundPersonNotificationLeaf(path, method) ||
      (path === '/api/me/preferences' && (read(method) || method === 'PATCH')),
    reason: "The person's own tokens, mentions and preferences.",
  },
  {
    matches: (_method, path) =>
      path === '/api/account-auth' || path.startsWith('/api/account-auth/'),
    reason: "The person's own account sign-in.",
  },
  {
    matches: (method, path) =>
      read(method) &&
      (path === '/api/auth/authority' || path === '/api/system/identity'),
    reason:
      'What this request resolves to and which Station this is: neutral self-reads the app needs before anything else.',
  },
  {
    matches: (method, path, _request, token) =>
      !token && method === 'GET' && path === '/api/plugins/safe-mode',
    reason: 'The recovery flag the app reads before loading anything.',
  },
  {
    matches: (_method, path) =>
      path === PUBLIC_DEVICE_PAIRING_REQUEST_PATH ||
      path === PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH ||
      path === PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
    reason:
      'Asking to pair (also for a device bound to one’s own account) and collecting the answer: public addresses, each a request the owner answers, granting nothing until then.',
  },
];

/**
 * The query names a person may send on the addresses above. Each one is read
 * only by handlers that were reviewed, address by address, to narrow what the
 * answer covers and never widen it. Any other name is refused, so a handler
 * that starts reading a new one is reviewed before a person may send it.
 * `userId` and the `x-user-id` header, with which monitoring and insights
 * would read another owner's rows, are deliberately not here.
 */
export const PERSON_QUERY_NAMES: ReadonlySet<string> = new Set([
  // Session streams and reads; `eventId` picks one request's event in a
  // Session the reader may read
  'threadId',
  'eventId',
  'includeGeneral',
  'cursor',
  'direction',
  'turnLimit',
  'limit',
  // The Task board (answers a person with nothing) and runs
  'projectId',
  'source',
  'providerId',
  'sourceId',
  // Monitoring, insights and the usage export of the person's own rows
  'start',
  'end',
  'agent',
  'tool',
  'engine',
  'conversation',
  'producer',
  'tools',
  'range',
  'days',
  'from',
  'to',
  'scope',
  'pageSize',
  // Apps, the tool library and knowledge
  'experienceIdentity',
  'project',
  'key',
  'etag',
  'type',
  'includeRetired',
  'expectedRegistrationId',
  'viewVersion',
  // Projects: lessons, shared work, rooms, layouts, Tasks and worktrees
  'id',
  'revision',
  'share',
  'continuity',
  'after',
  'channel',
  'client',
  'projectSlug',
  'taskCreatedAt',
  'sequence',
  'proposalDigest',
  'contentDigest',
  'retry',
  // The person's own preferences
  'onlyMissing',
]);

/** Addresses whose query is sign-in's own, or the app's files. */
function personQueryUnchecked(path: string): boolean {
  return (
    path === '/' ||
    path.startsWith('/assets/') ||
    path === '/api/account-auth' ||
    path.startsWith('/api/account-auth/')
  );
}

/**
 * Whether a person's request asks only with reviewed query names
 * ({@link PERSON_QUERY_NAMES}) and names no other owner in a header.
 */
function personQueryAllowed(request: Request, path: string): boolean {
  if (personQueryUnchecked(path)) return true;
  if (request.headers.has('x-user-id')) return false;
  for (const name of new URL(request.url).searchParams.keys())
    if (!PERSON_QUERY_NAMES.has(name)) return false;
  return true;
}

/**
 * Authority model v2 (RD-7): whether a person held to Project roles may reach
 * this address: a person leaf of the scope table
 * ({@link PERSON_SCOPE_LEAF_REASONS}) or an entry of
 * {@link PERSON_ADDRESSES}. Every other address is the Station owner's.
 */
export function personRouteAllowed(
  method: string,
  path: string,
  request: Request,
  accountToken = false,
): boolean {
  const rule = matchPairingScopeRule(method, path);
  const personLeaf = rule?.exact === true && rule.accountBoundPerson === true;
  if (accountToken && personLeaf) return false;
  return (
    personLeaf ||
    PERSON_ADDRESSES.some((address) =>
      address.matches(method, path, request, accountToken),
    )
  );
}

/**
 * The account signed in here and the device don't go together. This is about
 * the account: the marker keeps the app from giving up the device's own
 * access, and `details` tells it what helps. Without `details`, for a request
 * whose own device doesn't hold, it is the plain refusal.
 */
function accountInTheWay(
  c: GateContext,
  status: 401 | 403,
  details:
    | typeof ACCOUNT_SIGN_OUT_HELPS
    | typeof CONNECTED_FOR_SOMEONE_ELSE
    | undefined,
): Response {
  const error = { code: 'account_identity_conflict' };
  if (!details) return c.json({ error }, status);
  c.header(ACCOUNT_AUTHENTICATION_FAILURE_HEADER, 'account');
  return c.json({ error, details }, status);
}

export function installAccountBoundDeviceGate(
  app: {
    use(
      path: '*',
      handler: (
        c: GateContext,
        next: () => Promise<void>,
      ) => Promise<Response | undefined> | Response | undefined,
    ): unknown;
  },
  deps: AccountBoundDeviceGateDeps,
): void {
  app.use('*', async (c, next) => {
    const runtimePrincipal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    // This exact protected Device self-read bootstraps binding observation
    // before an account session exists. Its handler rechecks Device custody;
    // it supplies no account principal or Project authority. A personal
    // access token is not a Device and never takes this shortcut (#3586).
    if (
      runtimePrincipal?.kind === 'credential' &&
      runtimePrincipal.authority === 'device-credential' &&
      runtimePrincipal.source === 'bearer' &&
      runtimePrincipal.deviceKind === 'device' &&
      deps.identifyDevice(runtimePrincipal.credential)?.credentialKind !==
        'personal-token' &&
      (c.req.method === 'GET' || c.req.method === 'HEAD') &&
      c.req.path.startsWith(`${NATIVE_DEVICE_PROOF_SELF_RECEIPT_BASE_PATH}/`) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/receipt$/.test(
        c.req.path.slice(NATIVE_DEVICE_PROOF_SELF_RECEIPT_BASE_PATH.length + 1),
      )
    ) {
      await next();
      return;
    }
    const account = deps.deploymentAuthentication?.service.current(c.req.raw);
    const nativeDevice = deps.resolveNativeDevice?.(c.req.raw);
    if (getRuntimeNativeDeviceProofPrincipal(c.req.raw) && !nativeDevice)
      return c.json(
        { error: { code: 'native_device_proof_device_not_current' } },
        403,
      );
    const credentialDevice =
      !nativeDevice &&
      (runtimePrincipal?.authority === 'device-credential' ||
        runtimePrincipal?.authority === 'operator-session')
        ? deps.identifyDevice(runtimePrincipal.credential)
        : undefined;
    const binding = nativeDevice
      ? nativeDevice.device.principalBinding
      : credentialDevice?.principalBinding;
    const accountBinding =
      binding && 'kind' in binding && binding.kind === 'account'
        ? binding
        : undefined;
    // What helps where the account signed in here doesn't go with the device.
    // Nothing is said to a request whose own device credential doesn't hold.
    const whatHelps = accountBinding
      ? CONNECTED_FOR_SOMEONE_ELSE
      : nativeDevice ||
          credentialDevice ||
          runtimePrincipal?.authority === 'operator-credential'
        ? ACCOUNT_SIGN_OUT_HELPS
        : undefined;
    // #3586: a personal access token tied to an account acts as that
    // account on its own. Any other identity alongside it, an account
    // credential (cookie or continuation) or an ingress identity, is a
    // conflict, never a corroboration.
    const accountToken =
      accountBinding !== undefined &&
      credentialDevice?.credentialKind === 'personal-token';
    if (
      accountToken &&
      (deps.deploymentAuthentication?.service.hasCredential(c.req.raw) ||
        deps.identifyIngress(c))
    )
      return c.json({ error: { code: 'account_identity_conflict' } }, 401);
    // Logout only revokes the account session; it grants no Device authority.
    if (
      deps.localAccountSignOutEnabled &&
      c.req.method === 'POST' &&
      c.req.path === '/api/account-auth/sign-out'
    ) {
      await next();
      return;
    }
    const accountOperation =
      c.req.path === '/api/account-auth' ||
      c.req.path.startsWith('/api/account-auth/');
    if (
      accountBinding &&
      !accountToken &&
      !accountOperation &&
      !(
        getRuntimeNativeDeviceProofPrincipal(c.req.raw) &&
        nativeDeviceOnlyObservationRoute(c.req.method, c.req.path)
      ) &&
      account?.kind !== 'authenticated' &&
      !(
        account?.kind === 'absent' &&
        (isTaskRelationshipHttpLeaf(c.req.method, c.req.path) ||
          isTaskRoomHttpLeaf(c.req.method, c.req.path)) &&
        deps.currentRelationshipAccountDevice?.(c.req.raw, accountBinding) ===
          true
      )
    ) {
      c.header(ACCOUNT_AUTHENTICATION_FAILURE_HEADER, 'account');
      return c.json(
        { error: { code: 'account_authentication_required' } },
        401,
      );
    }
    if (account && account.kind !== 'absent') {
      if (account.kind !== 'authenticated') {
        // The account session ended mid-request. Flag it as the account's so
        // the browser keeps its saved data and is led to sign in again.
        c.header(ACCOUNT_AUTHENTICATION_FAILURE_HEADER, 'account');
        return c.json(
          { error: { code: 'account_authentication_invalid' } },
          401,
        );
      }
      let accountOwnsPerson = false;
      try {
        accountOwnsPerson = deps.accountSessionOwnsPerson?.(c.req.raw) === true;
      } catch (error) {
        if (!(error instanceof PrincipalUnresolvedError)) throw error;
        return accountInTheWay(c, 403, whatHelps);
      }
      const ingress = accountOwnsPerson ? null : deps.identifyIngress(c);
      if (accountBinding && ingress) {
        return c.json({ error: { code: 'account_identity_conflict' } }, 401);
      }
      const people = accountBinding
        ? [gatePrincipalForDeviceBinding(accountBinding)]
        : [ingress, binding]
            .filter((person) => person !== null && person !== undefined)
            .map((person) =>
              gatePrincipalForDeviceBinding(person as DevicePrincipalBinding),
            );
      try {
        deps.deploymentAuthentication!.service.resolvePrincipal(
          c.req.raw,
          people,
        );
      } catch (error) {
        if (!(error instanceof PrincipalUnresolvedError)) throw error;
        return accountInTheWay(c, 401, whatHelps);
      }
    }
    if (accountBinding) {
      const path = c.req.path;
      const method = c.req.method;
      if (accountToken && isAccountTokenRefusedRoute(path))
        return c.json(
          { error: { code: 'account_bound_device_route_forbidden' } },
          403,
        );
      if (!accountBoundProjectRouteMayPass(method, path)) {
        return c.json(
          { error: { code: 'account_bound_device_route_forbidden' } },
          403,
        );
      }
      if (!personRouteAllowed(method, path, c.req.raw, accountToken))
        return c.json(
          { error: { code: 'account_bound_device_route_forbidden' } },
          403,
        );
      admittedAccountBoundRequests.add(c.req.raw);
    }
    await next();
  });
}

export interface PersonGateDeps {
  /**
   * Authority model v2 (RD-7): whether this request is a person's own,
   * held to Project roles: anyone but the operator, on a personal Station.
   * Station's own server code, hosted tenants and other Stations answer
   * false; an agent's tool call for a person is held by the Station Control
   * policy instead.
   */
  personHeldToProjects(request: Request): Promise<boolean> | boolean;
  /**
   * Whether the Station gate before this one decided the call as another
   * Station's connection (its `connectedStation`). Such a call is that gate's,
   * never this one's.
   */
  isConnectedStation?(request: Request): boolean;
  identifyDevice(credential: string):
    | {
        credentialKind?: string;
        principalBinding?: unknown;
        /** `unconfirmed`: the device acts as itself. */
        ownerConfirmation?: string;
      }
    | null
    | undefined;
  /**
   * Whether an account sign-in the request arrived with still holds, asked
   * again here, after the body is read: "cannot tell" is waited out for a
   * short while, never read as "ended". Absent: not asked.
   */
  accountSessionState?(request: Request): 'current' | 'ended' | 'unknown';
  /**
   * Whether signing out of the account would make this request the owner's:
   * a device of the owner's (no person bound to it) that sends an account
   * sign-in. Absent: never said.
   */
  accountSignOutHelps?(request: Request): boolean;
}

/**
 * How long the gate waits out "cannot tell" before answering: the same time
 * as a live stream (`ASKER_UNKNOWN_LIMIT_MS`) and an open response
 * (`UNKNOWN_LIMIT_MS` in `open-responses.ts`).
 */
const SIGN_IN_UNKNOWN_LIMIT_MS = 10_000;
const SIGN_IN_RECHECK_MS = 250;

/** The refusal while a sign-in cannot be checked: try again, nothing done. */
const SIGN_IN_CANNOT_BE_CHECKED = {
  error: { code: 'authentication_unavailable' },
} as const;

/** The refusal for a request whose sign-in no longer holds. */
export const SIGN_IN_NO_LONGER_CURRENT = {
  error: { code: 'authentication_required' },
} as const;

/**
 * Whether the credential the request signed in with still names someone:
 * the device or token still resolves, an operator session is still current,
 * an account sign-in still holds. Sign-in happens before the body is read,
 * so a credential withdrawn while the body was arriving reaches this gate
 * unresolved; not being able to tell who is asking refuses, never passes.
 */
async function signInStillHolds(
  request: Request,
  deps: PersonGateDeps,
): Promise<'holds' | 'ended' | 'unknown'> {
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  if (!principal || principal.kind === 'internal') return 'holds';
  if (principal.authority === 'operator-session')
    return principal.operatorSession?.isCurrent() === true ? 'holds' : 'ended';
  if (
    principal.authority === 'device-credential' &&
    !getRuntimeNativeDeviceProofPrincipal(request) &&
    !deps.identifyDevice(principal.credential)
  )
    return 'ended';
  if (!deps.accountSessionState) return 'holds';
  const deadline = Date.now() + SIGN_IN_UNKNOWN_LIMIT_MS;
  for (;;) {
    const state = deps.accountSessionState(request);
    if (state === 'current') return 'holds';
    if (state === 'ended') return 'ended';
    if (request.signal.aborted || Date.now() >= deadline) return 'unknown';
    await new Promise((resolve) => setTimeout(resolve, SIGN_IN_RECHECK_MS));
  }
}

const personsAtPublicAddresses = new WeakSet<Request>();

/**
 * Whether the person gate let a person through to a public address. What is
 * open to anybody without a sign-in is open to a signed-in person too, with
 * the same answer; a public handler that would answer a signed-in caller
 * more (its own device's record, a session upgrade) asks this and answers
 * that person as it answers anybody.
 */
export function personAtPublicAddress(request: Request): boolean {
  return personsAtPublicAddresses.has(request);
}

/**
 * An address the route table calls public (`pairing-route-scopes.ts`,
 * `capability: 'public'`): one place decides it, not a second list.
 */
function isPublicAddress(method: string, path: string): boolean {
  return (
    requiredExternalSurfaceCapability('http', method, path)?.capability ===
    'public'
  );
}

/**
 * The gate for other people, after sign-in, the account gate and the gate
 * for other Stations, and before every route: a person held to Project roles
 * reaches only {@link personRouteAllowed} and what is public to anybody.
 * Every other address answers that it is for the Station's owner; the
 * address, not a record, decides.
 */
export function installPersonGate(
  app: {
    use(
      path: '*',
      handler: (
        c: GateContext,
        next: () => Promise<void>,
      ) => Promise<Response | undefined> | Response | undefined,
    ): unknown;
  },
  deps: PersonGateDeps,
): void {
  app.use('*', async (c, next) => {
    // The account's own pages (signing in and out, who is signed in, an
    // invitation) answer for the account themselves and are open to anyone,
    // as at the account gates. This gate leaves them alone, so it never reads
    // an account there: signing out must not be checked against the session
    // it ends.
    if (
      c.req.path === '/api/account-auth' ||
      c.req.path.startsWith('/api/account-auth/')
    ) {
      await next();
      return;
    }
    const signIn = await signInStillHolds(c.req.raw, deps);
    if (signIn === 'ended') return c.json(SIGN_IN_NO_LONGER_CURRENT, 401);
    if (signIn === 'unknown') return c.json(SIGN_IN_CANNOT_BE_CHECKED, 503);
    if (
      !deps.isConnectedStation?.(c.req.raw) &&
      (await deps.personHeldToProjects(c.req.raw))
    ) {
      // Open to anybody, so open to a person too, answered as anybody.
      if (isPublicAddress(c.req.method, c.req.path)) {
        personsAtPublicAddresses.add(c.req.raw);
        await next();
        return;
      }
      const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
      const device =
        principal?.authority === 'device-credential'
          ? deps.identifyDevice(principal.credential)
          : undefined;
      const token = device?.credentialKind === 'personal-token';
      // Main's Project-write limit stays the account-bound device's; for
      // everybody else held here the Project role decides.
      const binding = device?.principalBinding;
      const accountBound =
        typeof binding === 'object' &&
        binding !== null &&
        (binding as { kind?: unknown }).kind === 'account';
      if (
        (accountBound &&
          !accountBoundProjectRouteMayPass(c.req.method, c.req.path)) ||
        !personRouteAllowed(c.req.method, c.req.path, c.req.raw, token) ||
        !personQueryAllowed(c.req.raw, c.req.path)
      )
        return c.json(
          deps.accountSignOutHelps?.(c.req.raw) === true
            ? STATION_OWNER_ONLY_SIGNED_IN
            : device?.ownerConfirmation === 'unconfirmed'
              ? STATION_OWNER_ONLY_DEVICE_WAITING
              : STATION_OWNER_ONLY,
          403,
        );
    }
    await next();
  });
}
