/**
 * #3586, authority model v2 (RD-1, RD-7, RD-10): the one rule for whether a
 * request is held to Project membership.
 *
 * Every principal is held to Project roles except the operator, who passes
 * every Project check by the operator policy, never by how they connected.
 * A request is a member caller when it acts for:
 *
 * - an authenticated account session (`via: 'account-session'`); an account
 *   credential that is present but not authenticated is no caller at all
 *   (`{ kind: 'none' }`);
 * - a personal access token tied to an account whose standing is current
 *   (`via: 'personal-token'`); a token that no longer resolves is
 *   `{ kind: 'none' }`, never operator rules;
 * - a station-control tool call whose session a person owns
 *   (`via: 'agent-owner'`); a principal-scoped tool call that acts for no
 *   one is `{ kind: 'none' }`;
 * - any other person, however they arrived: a Tailscale identity, a device
 *   bound to a person (`via: 'person'`). They see only the Projects they were
 *   added to (RD-7).
 *
 * A remote Station (`station:<id>`) is never a member and never the operator
 * (RD-10): it is `{ kind: 'station' }` here, and reaches only what the
 * Station gate admits. A request whose principal cannot be
 * resolved is `{ kind: 'none' }`.
 *
 * Only these answer `undefined` (operator rules): the operator, by policy;
 * Station's own server code and a hosted tenant with no verified individual,
 * which keep what that work needs (see {@link MemberCallerRequestFacts}). The
 * Project read guard, the Project catalogue, `/events` Project frames, the
 * host file routes and the Agent audience gate all decide from this, so a
 * caller cannot be a member on one surface and unrestricted on another.
 */
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import type { ResolvedDeploymentAuthentication } from '../../services/identity/deployment-authentication-service.js';
import { isDeploymentAccountPrincipalId } from '../../services/identity/deployment-authentication-service.js';
import {
  principalKind,
  type StationPrincipalKind,
} from '../../services/identity/principal-kinds.js';

export type AccountMemberCaller =
  | {
      kind: 'member';
      via: 'account-session' | 'personal-token' | 'agent-owner' | 'person';
      /** The principal's id the membership is read for. */
      principalId: string;
    }
  | { kind: 'none' }
  /**
   * Another Station's connection (RD-10): no person and not the owner. The
   * Station gate decides what it reaches; where main read a Station as "no
   * caller" a reader says so by name ({@link asMainCaller}), everywhere else
   * it gets nothing a person or the owner would.
   */
  | { kind: 'station' }
  | undefined;

/**
 * The places main wrote for "no caller" read another Station as main did:
 * this answers `undefined` for a Station and the caller itself otherwise.
 * Use it only where main's reading of a Station is the intended one.
 */
export function asMainCaller(
  caller: AccountMemberCaller,
): Exclude<AccountMemberCaller, { kind: 'station' }> {
  return caller?.kind === 'station' ? undefined : caller;
}

/**
 * What the transport proved about a request that is neither an account nor
 * an agent, read from server-stamped facts only (never request input):
 *
 * - `operator`: the operator credential, home possession, an operator
 *   passkey session, owner standing, or a device bound to the operator. The
 *   operator policy passes every Project check.
 * - `service`: Station's own server code calling its own API. It keeps the
 *   rules its background work needs; this is decided here, explicitly.
 * - `hosted-tenant`: a hosted tenant with no verified individual, which keeps
 *   its tenant isolation.
 * - `remote-station`: a delegation credential (RD-10).
 * - `other`: anything else; the resolved principal decides.
 */
export type MemberCallerRequestFacts =
  | 'operator'
  | 'service'
  | 'hosted-tenant'
  | 'remote-station'
  | 'other';

export interface AccountMemberCallerDeps {
  /** The deployment account check; absent when no provider is configured. */
  authenticate?: (
    request: Request,
  ) => Promise<ResolvedDeploymentAuthentication>;
  /**
   * #3586: the account principal id a personal access token acts for when
   * its account is current; `null` for a token that does not resolve (now
   * revoked, expired, or its account no longer current); `undefined` when
   * the request presents no token, or a token tied to no account.
   */
  accountToken?: (request: Request) => string | null | undefined;
  /**
   * The principal a principal-scoped station-control request acts for:
   * `null` when it acts for no one, `undefined` for every other request.
   */
  agentOwnerId: (request: Request) => string | null | undefined;
  /**
   * Whether a recorded owner id is the operator. Besides the operator's own
   * id this covers history recorded under the retired device principal of a
   * device bound to the operator.
   */
  isOperatorOwnerId?: (principalId: string) => boolean;
  /** What the transport proved (see {@link MemberCallerRequestFacts}). */
  requestFacts: (request: Request) => MemberCallerRequestFacts;
  /**
   * The request's resolved principal, or `undefined` when it cannot be
   * resolved (which is no caller, never operator rules).
   */
  requestPrincipal: (request: Request) => PrincipalRef | undefined;
}

export async function accountMemberCaller(
  request: Request,
  deps: AccountMemberCallerDeps,
): Promise<AccountMemberCaller> {
  const account = await deps.authenticate?.(request);
  if (account?.kind === 'authenticated')
    return {
      kind: 'member',
      via: 'account-session',
      principalId: account.principal.id,
    };
  if (account && account.kind !== 'absent') return { kind: 'none' };
  const tokenAccount = deps.accountToken?.(request);
  if (tokenAccount === null) return { kind: 'none' };
  if (tokenAccount !== undefined)
    return {
      kind: 'member',
      via: 'personal-token',
      principalId: tokenAccount,
    };
  const agentOwnerId = deps.agentOwnerId(request);
  if (agentOwnerId !== undefined)
    return agentOwnerMemberCaller(agentOwnerId, deps.isOperatorOwnerId);
  const facts = deps.requestFacts(request);
  if (facts === 'operator' || facts === 'service' || facts === 'hosted-tenant')
    return undefined;
  if (facts === 'remote-station') return { kind: 'station' };
  const principal = deps.requestPrincipal(request);
  if (!principal) return { kind: 'none' };
  const kind: StationPrincipalKind | undefined = principalKind(principal);
  switch (kind) {
    case 'operator':
      return undefined;
    case 'person':
      return { kind: 'member', via: 'person', principalId: principal.id };
    case 'tenant':
      return undefined;
    default:
      return { kind: 'none' };
  }
}

/**
 * The station-control half of {@link accountMemberCaller}, synchronous for
 * surfaces that decide without an account session (the Task board and
 * knowledge roots): #2377 slice B (decision 2), a station-control tool call
 * sees what its session's owner would see. The operator's own sessions keep
 * operator rules; a person's are held to that person's membership (v2: every
 * person, not only an account); a remote Station's, or a call acting for no
 * one, are no caller. Station's own service sessions keep their rules.
 */
export function agentOwnerMemberCaller(
  ownerId: string | null | undefined,
  isOperatorOwnerId: (principalId: string) => boolean = () => false,
): AccountMemberCaller {
  if (ownerId === null) return { kind: 'none' };
  if (ownerId === undefined) return undefined;
  const kind = principalKind(ownerId);
  if (kind === 'operator' || isOperatorOwnerId(ownerId)) return undefined;
  if (kind === 'service' || kind === 'tenant') return undefined;
  if (kind === 'person' || isDeploymentAccountPrincipalId(ownerId))
    return { kind: 'member', via: 'agent-owner', principalId: ownerId };
  return { kind: 'none' };
}

/**
 * The Agent audience decision for a member caller (#3276): operator rules,
 * no Agent, or the admissions of the principal it acts for. A caller that
 * authenticated as an account (an account session or, #3586, an
 * account-tied personal token; not a station-control owner) is re-resolved
 * through `currentPrincipalId`, which rechecks that the request is still
 * current and still that account; a station-control owner is the recorded
 * owner itself.
 */
export async function agentAudienceForMemberCaller<Admissions>(
  member: AccountMemberCaller,
  deps: {
    currentPrincipalId: () => Promise<string>;
    admissions: (principalId: string) => Admissions;
  },
): Promise<
  | { kind: 'operator' }
  | { kind: 'none' }
  | { kind: 'member'; admissions: Admissions }
> {
  if (!member) return { kind: 'operator' };
  // A Station's own calls pass the Agent gate on the Station gate's record,
  // never as an audience of their own.
  if (member.kind === 'none' || member.kind === 'station')
    return { kind: 'none' };
  const principalId =
    member.via === 'agent-owner'
      ? member.principalId
      : await deps.currentPrincipalId();
  return { kind: 'member', admissions: deps.admissions(principalId) };
}
