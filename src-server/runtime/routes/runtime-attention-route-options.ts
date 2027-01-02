import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { Context } from 'hono';
import type { createAttentionRoutes } from '../../routes/orchestration/attention.js';
import { scopeDispatch } from '../../routes/orchestration/dispatch-scope.js';
import { isNonPersonCaller } from '../../routes/plugins/plugin-person-approval.js';
import {
  isNarrowedDeviceRequest,
  isOperatorActingInPerson,
} from '../../security/narrowed-operator-device.js';
import {
  pairingScopeSatisfiesHttpRoute,
  requiredPairingScope,
} from '../../security/pairing-route-scopes.js';
import {
  type CredentialMintKind,
  type CurrentRuntimeRequestPrincipalSecurity,
  getRuntimeAuthenticatedRequestPrincipal,
  isCurrentDesktopOperator,
  isDesktopOperatorMintKind,
  isNarrowedDevicePrincipal,
  runtimeRequestPrincipalMayAccessHttpRoute,
} from '../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import {
  CHAT_COMMANDS_PATH,
  mayCommandChat,
} from '../../services/orchestration/chat-command-access.js';
import type { WorkFollowUp } from '../../services/projects/work-follow-up.js';
import type { DevicePairingService } from '../../services/ssh/device-pairing-service.js';
import {
  isHostedTenantExecutionRequired,
  tenantExecutionContextForRequest,
} from '../bootstrap/runtime-tenant-context.js';
import { isAgentOriginatedRequest } from '../mcp/station-control-caller.js';
import type { StationControlDispatchScope } from '../mcp/station-control-dispatch-scope.js';
import {
  ownerLoginUnconfirmed,
  pairingDecisionAuthority,
  pairingDeviceOwnerChoice,
  pairingLoginAuthority,
} from './pairing-decision-authority.js';

type AttentionRouteOptions = NonNullable<
  Parameters<typeof createAttentionRoutes>[1]
>;

export interface RuntimeAttentionRouteDependencies {
  readAuthorityForRequest: (request: Request) => SessionReadAuthority;
  resolvePrincipal: (c: Context) => { id: string };
  security: CurrentRuntimeRequestPrincipalSecurity & {
    readonly devicePairing?: DevicePairingService;
    credentialMayDecidePairingRequests(credential: string): boolean;
    /** The pairing service's own answers, which the decision rules read. */
    credentialMayManagePairing?(credential: string): boolean;
    credentialLocality?(credential: string): 'home-possession' | undefined;
    credentialMintKind?(credential: string): CredentialMintKind | undefined;
    /** See `DevicePairingService.scopeGivesOwnerStanding`. Absent, never. */
    scopeGivesOwnerStanding?(scope: string): boolean;
  };
  stationControlDispatchScope: StationControlDispatchScope | undefined;
  /** A member's own Projects, by slug; every Project for anybody else. */
  readableProjectSlugs: (request: Request) => Promise<ReadonlySet<string>>;
  /**
   * Whether the Project guard holds this request to a Project membership.
   * A member may read a Project's Flow runs and change none of them.
   */
  isProjectMemberCaller: (request: Request) => Promise<boolean>;
  /** Absent on a hosted Station, which composes no pull request feedback. */
  pullRequestFeedback?: {
    viewerMayChange(request: Request, conversationId: string): boolean;
  };
  /**
   * Whether this request carries a current operator session for the device it
   * was admitted as. Such a browser decides a pairing request through the
   * passkey confirmation, whatever its own scope holds, so it is a decider.
   */
  operatorSessionCurrent?: (request: Request, credential: string) => boolean;
  /** Read under the automations' own rules. Absent on a hosted Station. */
  stoppedAutomations?: AttentionRouteOptions['viewerStoppedAutomations'];
  /** Read under the Task room's own rules. Absent on a hosted Station. */
  taskQuestions?: AttentionRouteOptions['viewerTaskQuestions'];
  /** The chats, for whether a person may write in one. */
  chats?: Parameters<typeof mayCommandChat>[0];
  /** Absent on a hosted Station, which keeps no follow-ups. */
  workFollowUp?: Pick<WorkFollowUp, 'due'>;
  /** When automations last ran, while they don't. Absent on a hosted Station. */
  automationsStandStillSince?: () => string | undefined;
  /** Absent on a hosted Station, which hides the scheduler. */
  visibleAutomations?: AttentionRouteOptions['visibleAutomations'];
  /** Read for the person asking. Absent on a hosted Station. */
  notSentMessages?: AttentionRouteOptions['viewerNotSentMessages'];
  /**
   * The owner-answer rules of the pairing routes themselves, so the inbox
   * offers an answer exactly where its route takes it. Absent, none.
   */
  ownerAnswers?: () => OwnerAnswerRules | undefined;
}

export interface OwnerAnswerRules {
  /** Devices with access's `viewerCanAnswerOwner`. */
  mayAnswerOwner(c: Context): boolean;
  /** Who the waiting-token keep routes let keep a token. */
  mayKeepWaitingTokens(c: Context): boolean;
}

// An enrolled app has no credential-only approval grant. Reuse the
// ingress decision for the signed read, including the current grant and
// scope. The eventual write must prove itself again.
function desktopMayDecide(
  request: Request,
  security: RuntimeAttentionRouteDependencies['security'],
): boolean {
  return (
    !!security.devicePairing &&
    isCurrentDesktopOperator(request, security.devicePairing) &&
    runtimeRequestPrincipalMayAccessHttpRoute(request, security, {
      method: 'POST',
      path: '/api/pairing/requests/request/confirm',
    })
  );
}

/**
 * The runtime's `/api/attention` reader predicates, composed in one place so
 * the composition itself is testable (each predicate decides an affordance
 * the inbox offers, so a dropped or constant predicate is a real defect).
 */
export function runtimeAttentionRouteOptions(
  deps: RuntimeAttentionRouteDependencies,
): AttentionRouteOptions {
  // #2323 S5 review M6: plugin proposals are addressed to the operator,
  // decided by the same resolver `/api/plugin-proposals` reads. Station's own
  // agents and a delegated Station resolve as the operator too; neither is one
  // (#2323 S5 delta review).
  const isOperator = (c: Context) => {
    if (isNonPersonCaller(c.req.raw)) return false;
    try {
      return deps.resolvePrincipal(c).id === LOCAL_OPERATOR_PRINCIPAL_ID;
    } catch {
      return false;
    }
  };
  const mayPost = (c: Context, path: string) =>
    runtimeRequestPrincipalMayAccessHttpRoute(c.req.raw, deps.security, {
      method: 'POST',
      path,
    });
  const { chats } = deps;
  return {
    readAuthorityForRequest: deps.readAuthorityForRequest,
    viewerMayPost: mayPost,
    ...(chats
      ? {
          viewerMayCommandChat: (c, threadId) => {
            try {
              return mayCommandChat(
                chats,
                {
                  mayPostCommands: mayPost(c, CHAT_COMMANDS_PATH),
                  userId: deps.resolvePrincipal(c).id,
                  tenant: tenantExecutionContextForRequest(c.req.raw),
                  narrowed: isNarrowedDeviceRequest(c.req.raw),
                },
                threadId,
              );
            } catch {
              // Whoever can't be told who they are is offered nothing.
              return false;
            }
          },
        }
      : {}),
    ...(deps.stoppedAutomations
      ? { viewerStoppedAutomations: deps.stoppedAutomations }
      : {}),
    // A question waits for a person: an agent or another Station gets none.
    ...(deps.taskQuestions
      ? {
          viewerTaskQuestions: async (c) =>
            isNonPersonCaller(c.req.raw) ? [] : deps.taskQuestions!(c),
        }
      : {}),
    // A message is its writer's, never an agent's or another Station's.
    ...(deps.notSentMessages
      ? {
          viewerNotSentMessages: (c) =>
            isNonPersonCaller(c.req.raw) ? [] : deps.notSentMessages!(c),
        }
      : {}),
    // The operator reads every Project; anybody else the ones their membership
    // names. A caller that is neither, such as another Station, reads none.
    viewerReadableProjectSlugs: async (c) =>
      isOperator(c) || (await deps.isProjectMemberCaller(c.req.raw))
        ? deps.readableProjectSlugs(c.req.raw)
        : new Set(),
    // Accepting an exception lets work past a failed check, so it is offered
    // to a person only: never to an agent, a delegation or Station itself.
    // Then the gates in front of the route: the HTTP boundary (credential and
    // pairing scope for that path) and the Project guard, which refuses a
    // member every write to a run.
    viewerMayAcceptFlowException: async (c, projectSlug, runId) =>
      !isNonPersonCaller(c.req.raw) &&
      runtimeRequestPrincipalMayAccessHttpRoute(c.req.raw, deps.security, {
        method: 'POST',
        path: `/api/projects/${encodeURIComponent(projectSlug)}/flow/runs/${encodeURIComponent(runId)}/exception`,
      }) &&
      !(await deps.isProjectMemberCaller(c.req.raw)),
    // Only the operator can do something about it.
    viewerAutomationsStandStillSince: (c) =>
      isOperator(c) ? deps.automationsStandStillSince?.() : undefined,
    visibleAutomations: deps.visibleAutomations,
    dueFollowUps: (request) =>
      deps.workFollowUp?.due(request, Date.now()) ?? [],
    viewerIsOperator: (c) =>
      !isNarrowedDeviceRequest(c.req.raw) && isOperator(c),
    viewerMayAnswerOwner: (c) => ownerRule(deps, c, 'mayAnswerOwner'),
    viewerMayKeepWaitingTokens: (c) =>
      ownerRule(deps, c, 'mayKeepWaitingTokens'),
    // Models the two gates this Station applies before the handler of the
    // route that answers a paired-Station request: the HTTP boundary
    // (credential + pairing scope for that exact path), then the
    // station-control dispatch scope on a remote task. A decision posts to
    // `respond` (`approve`); an input answer to `continue` (`execute`). The
    // handler itself can still refuse (an inbound delegation peer, hosted
    // mode, an environment it cannot resolve or that is not the task's
    // recorded host), and the paired Station authorizes on its side.
    viewerMayRespondToPeerTask: (c, taskId, requestType) =>
      mayAnswerDelegatedRequest(deps, c, taskId, requestType, true),
    // Pull request feedback's Send again and Turn off: the feedback routes'
    // own writer rule (a current, in-person operator who may continue the
    // chat). Without the feature composed, no item claims it.
    viewerMayChangePullRequestFeedback: (request, conversationId) =>
      deps.pullRequestFeedback?.viewerMayChange(request, conversationId) ??
      false,
    // #765 D5: derive the device-pairing items' `viewerCanDecide` from the
    // SAME two gates the middleware applies to an approve/deny request, in
    // the same order: the pairing family's authority boundary
    // (`authorizeCredential`, via the exported predicate) and then the
    // scope requirement for the confirm/deny leaves, including the narrow
    // explicit approval grant. The same matcher runs at ingress and delayed
    // revalidation, so an operator-promoted device need not carry management
    // authority to decide a pending request.
    // The attested internal principal (station-control/MCP) bypasses both
    // gates in `configureRuntimeHttp`, so it decides too; an absent
    // principal or an unmapped table entry fails closed.
    // What the same viewer may do with ONE request, from the approve and
    // deny routes' own caller and kind rules (`pairingDecisionAuthority`): a
    // host-issued browser passes the gate above yet is refused a delegation in
    // both directions, and a device that may only approve cannot keep full
    // access or running commands.
    viewerPairingDecisionFor: (request, pending) =>
      runtimePairingDecisionFor(
        request,
        pending,
        deps.security,
        deps.operatorSessionCurrent,
      ),
    viewerMayDecidePairingRequests: (request) => {
      const principal = getRuntimeAuthenticatedRequestPrincipal(request);
      if (!principal) return false;
      if (
        isAgentOriginatedRequest(request) ||
        principal.deviceKind === 'delegation'
      )
        return false;
      if (principal.kind === 'internal')
        return principal.credential === 'internal-token';
      if (principal.mintKind === 'desktop-host')
        return desktopMayDecide(request, deps.security);
      if (deps.operatorSessionCurrent?.(request, principal.credential))
        return true;
      if (
        !deps.security.credentialMayDecidePairingRequests(principal.credential)
      )
        return false;
      // Confirm and deny share the `/api/pairing` single-tier rule
      // (method-agnostic), so one representative leaf answers for both.
      const requiredScope = requiredPairingScope(
        'POST',
        '/api/pairing/requests/:requestId/confirm',
      );
      if (requiredScope === undefined) return false;
      const grantedScope = deps.security.resolveGrantedScope(
        principal.credential,
      );
      return (
        grantedScope !== undefined &&
        pairingScopeSatisfiesHttpRoute(grantedScope, requiredScope, {
          method: 'POST',
          path: '/api/pairing/requests/request/confirm',
        })
      );
    },
  };
}

export function runtimePairingDecisionFor(
  request: Request,
  pending: Parameters<typeof pairingDecisionAuthority>[1],
  security: RuntimeAttentionRouteDependencies['security'],
  operatorSessionCurrent?: RuntimeAttentionRouteDependencies['operatorSessionCurrent'],
): ReturnType<typeof pairingDecisionAuthority> {
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  if (
    !principal ||
    isAgentOriginatedRequest(request) ||
    principal.deviceKind === 'delegation'
  )
    return { approve: false, deny: false };
  if (
    principal.kind === 'internal' &&
    principal.credential !== 'internal-token'
  )
    return { approve: false, deny: false };
  const credential = principal.credential;
  const device = principal.authority === 'device-credential';
  const hostBrowser =
    device && security.credentialMayManagePairing?.(credential) === true;
  const operatorSession =
    principal.authority === 'operator-session'
      ? principal.operatorSession?.isCurrent() === true
      : operatorSessionCurrent?.(request, credential) === true;
  if (
    principal.kind !== 'internal' &&
    !operatorSession &&
    !(principal.mintKind === 'desktop-host'
      ? desktopMayDecide(request, security)
      : security.credentialMayDecidePairingRequests(credential))
  )
    return { approve: false, deny: false };
  const decision = pairingDecisionAuthority(
    {
      internal: principal.kind === 'internal',
      operatorSession,
      operatorCredential:
        principal.authority === 'operator-credential' &&
        security.verifyOperatorCredential?.(credential) === true,
      hostBrowser,
      localGrant:
        device &&
        principal.locality === 'home-possession' &&
        security.credentialLocality?.(credential) === 'home-possession' &&
        (isDesktopOperatorMintKind(security.credentialMintKind?.(credential)) ||
          hostBrowser),
      ownerDevice:
        device &&
        principal.standing === 'owner-device' &&
        security.credentialHasOwnerStanding?.(credential) === true,
      // RD-1: whether the request would make an owner device here.
      givesOwnerStanding:
        pending.kind !== 'delegation' &&
        security.scopeGivesOwnerStanding?.(pending.scope) === true,
      // A device can't hand out what it doesn't hold.
      ...(isNarrowedDevicePrincipal(principal)
        ? { approverScope: security.resolveGrantedScope(credential) ?? '' }
        : {}),
      ownerInPerson: isOperatorActingInPerson(request),
    },
    pending,
  );
  if (
    security.devicePairing &&
    ownerLoginUnconfirmed(request, security.devicePairing)
  )
    return { approve: false, deny: decision.deny };
  const entry = pending.pairingRequest;
  if (!entry || !security.devicePairing || isHostedTenantExecutionRequired())
    return decision;
  const pairing = security.devicePairing;
  const authority =
    decision.approve && !operatorSession
      ? pairingLoginAuthority(
          request,
          pairing,
          (token) => security.verifyOperatorCredential?.(token) === true,
        )
      : undefined;
  const deviceOwner = pairingDeviceOwnerChoice(
    entry,
    pairing,
    authority,
    authority?.kind === 'person',
  );
  if (!deviceOwner) return decision;
  const login = entry.requester?.login;
  return {
    ...decision,
    deviceOwner,
    ...(pairing.scopeGivesOwnerStanding(entry.scope)
      ? { ownDeviceActsAsOwner: true as const }
      : {}),
    ...(login && pairing.ownLogin() === login.toLowerCase()
      ? { ownerHostLogin: true as const }
      : {}),
    ...(deviceOwner === 'operator-required'
      ? { approve: false, numberEntry: undefined }
      : {}),
  };
}

/**
 * Whether THIS request's caller passes the HTTP boundary and the
 * station-control dispatch scope for the route that answers a delegated
 * task's open request: `continue` with `execute` for an `input` question,
 * `respond` with `approve` otherwise. `remote` names whether the task runs
 * on another Station. A model of those two gates only.
 */
export function mayAnswerDelegatedRequest(
  deps: {
    security: CurrentRuntimeRequestPrincipalSecurity;
    stationControlDispatchScope: StationControlDispatchScope | undefined;
  },
  c: Context,
  taskId: string,
  requestType: string | undefined,
  remote: boolean,
): boolean {
  const answer = requestType === 'input';
  const path = `/api/orchestration/delegations/${encodeURIComponent(taskId)}/${
    answer ? 'continue' : 'respond'
  }`;
  if (
    !runtimeRequestPrincipalMayAccessHttpRoute(c.req.raw, deps.security, {
      method: 'POST',
      path,
    })
  )
    return false;
  return !(
    'refused' in
    scopeDispatch(
      c,
      deps.stationControlDispatchScope,
      () => ({ kind: 'task', taskId, remote }),
      answer ? 'execute' : 'approve',
    )
  );
}

function ownerRule(
  deps: RuntimeAttentionRouteDependencies,
  c: Context,
  rule: keyof OwnerAnswerRules,
): boolean {
  if (isNonPersonCaller(c.req.raw) || isNarrowedDeviceRequest(c.req.raw))
    return false;
  try {
    return deps.ownerAnswers?.()?.[rule](c) === true;
  } catch {
    // An unanswerable check offers nothing.
    return false;
  }
}
