import {
  type ClientOriginSurface,
  type ClientReportedOrigin,
} from '@kontourai/station-contracts/client-origin';
import { requestMayBeAnAgent } from './coding-authority.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  resolveClientOriginForRequest,
} from './runtime-request-security.js';

/**
 * #4827: whether a request carries text a person typed into one of Station's
 * own clients. This is the one positive test behind `turn.started`'s
 * `authoredBy: 'person'`, which the approval guardian reads as the person's
 * own words. Anything it does not accept is not the person's (fail closed).
 *
 * All of these must hold:
 *
 * - The caller is a person's credential: the operator's credential or
 *   passkey session, or a paired device of kind `device`. A peer Station's
 *   `delegation` device, Station's internal principal, and an unknown caller
 *   are not.
 * - The request is not one an agent may have made (`requestMayBeAnAgent`:
 *   the internal principal, or Station's agent-tool origin marker, as an
 *   agent running `station chat` through Station's tools sends).
 * - The client reports a composer surface (`web`, `desktop`, `mobile`). The
 *   report is the client's own claim, so it is used only to narrow: the CLI
 *   (`cli`), MCP clients (`mcp`) and anything unreported (`unknown`) are
 *   excluded, because a script or an agent drives those as easily as a
 *   person. A client that lies here already holds a person's credential.
 *
 * It says nothing about the route. Only the routes that carry a composer's
 * send call it, and only those may set the marker; see
 * `PERSON_AUTHORED_TURN_INGRESS`.
 */
const PERSON_COMPOSER_SURFACES: readonly ClientOriginSurface[] = [
  'web',
  'desktop',
  'mobile',
];

export function personTypedRequest(
  request: Request,
  inboundDeviceKind?: 'device' | 'delegation',
): boolean {
  return (
    personCredentialRequest(request, inboundDeviceKind) &&
    isPersonComposerSurface(resolveClientOriginForRequest(request).reported)
  );
}

/**
 * The first two rules of {@link personTypedRequest} without the composer
 * surface: a person's own credential, on a request no agent may have made.
 * The CLI and a person's scripts pass. For facts about the person's own
 * view (reopening a conversation they settled), never for the guardian's
 * "typed by a person" marker.
 */
export function personCredentialRequest(
  request: Request,
  inboundDeviceKind?: 'device' | 'delegation',
): boolean {
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  if (principal?.kind !== 'credential') return false;
  if (requestMayBeAnAgent(request)) return false;
  if (
    inboundDeviceKind === 'delegation' ||
    principal.deviceKind === 'delegation'
  )
    return false;
  const personCredential =
    principal.authority === 'operator-credential' ||
    principal.authority === 'operator-session' ||
    (principal.authority === 'device-credential' &&
      (principal.deviceKind === 'device' || inboundDeviceKind === 'device'));
  return personCredential;
}

/**
 * Whether a request is one Station can attribute to an agent or to another
 * Station acting for one: Station's internal principal, Station's agent-tool
 * origin marker or caller credential (`requestMayBeAnAgent`), or a peer
 * Station's `delegation` device. This is the refusing half of
 * {@link personCredentialRequest}, for a route that many kinds of person
 * credential already reach (a native device proof, a personal token, an
 * account session) and that must keep serving them: it refuses what is
 * positively an agent's and nothing else.
 *
 * It does not see an agent that runs the `station` CLI from an unconfined
 * shell under the operator's account: that request carries the operator's
 * own credential and no marker.
 */
export function agentAttributableRequest(
  request: Request,
  inboundDeviceKind?: 'device' | 'delegation',
): boolean {
  if (requestMayBeAnAgent(request)) return true;
  return (
    inboundDeviceKind === 'delegation' ||
    getRuntimeAuthenticatedRequestPrincipal(request)?.deviceKind ===
      'delegation'
  );
}

/**
 * For an act only a person does, in Station's own window, on a route that many
 * kinds of person credential reach: nothing an agent may have sent
 * ({@link agentAttributableRequest}), and sent by the web, desktop or mobile
 * client. The CLI, which an agent's shell can run under the operator's
 * account, is refused. As above, the client's report only narrows.
 */
export function personInStationClientRequest(
  request: Request,
  inboundDeviceKind?: 'device' | 'delegation',
): boolean {
  return (
    !agentAttributableRequest(request, inboundDeviceKind) &&
    isPersonComposerSurface(resolveClientOriginForRequest(request).reported)
  );
}

function isPersonComposerSurface(reported: ClientReportedOrigin): boolean {
  return PERSON_COMPOSER_SURFACES.includes(reported.surface);
}
