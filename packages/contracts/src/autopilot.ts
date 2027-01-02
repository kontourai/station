/**
 * Bounded Autopilot (prompt-free execution) grants.
 *
 * Pure contract module: no Node built-ins, no filesystem/process access, and
 * explicit `now` parameters so server and UI callers evaluate identically.
 *
 * Scopes:
 * - `conversation-tree`: covers a root conversation and every attested
 *   descendant session/delegated task whose lineage traces back to
 *   `rootConversationId`.
 * - `user`: covers interactive sessions and attested spawned children owned by
 *   `ownerPrincipalId` across engines on this Station.
 *
 * Safety invariants enforced by server owners:
 * - Only the human operator may arm or revoke a grant.
 * - Grants bind to `ownerPrincipalId` and never cover other users or
 *   unattended automation runs.
 * - Autopilot preserves workspace confinement (never promotes to `host` on its
 *   own) and never outranks managed policy (`limits.maxApprovalMode`),
 *   enforce-mode approval guardian denials, Keystone/config protections, or
 *   hard pre-tool security denies.
 */

/**
 * The retired Autopilot mode preview's catalog id. Autopilot graduated on
 * 2026-12-21; a host that serves the grant routes keeps a graduated catalog
 * entry under this id, so clients read it as "this host offers Autopilot".
 */
export const AUTOPILOT_PREVIEW_ID = 'autopilot-mode' as const;

export const AUTOPILOT_MIN_DURATION_SECONDS = 60;
export const AUTOPILOT_DEFAULT_DURATION_SECONDS = 21_600; // 6 hours
export const AUTOPILOT_MAX_DURATION_SECONDS = 86_400; // 24 hours

export type AutopilotGrantScope =
  | { readonly kind: 'user' }
  | {
      readonly kind: 'conversation-tree';
      readonly rootConversationId: string;
    };

export type AutopilotGrantExpiry =
  | { readonly kind: 'duration'; readonly seconds: number }
  | { readonly kind: 'until-restart' };

export interface AutopilotGrant {
  readonly id: string;
  readonly scope: AutopilotGrantScope;
  readonly expiry: AutopilotGrantExpiry;
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly createdBy: 'operator';
  readonly ownerPrincipalId: string;
  readonly bootId?: string;
  readonly reason?: string;
}

export type AutopilotPosture =
  | {
      readonly active: true;
      readonly grantId: string;
      readonly scope: AutopilotGrantScope;
      readonly createdAt: number;
      readonly expiresAt: number | null;
    }
  | { readonly active: false };

export interface AutopilotActiveCheckContext {
  readonly now: number;
  readonly currentBootId?: string;
}

export interface AutopilotSelectionTarget extends AutopilotActiveCheckContext {
  readonly ownerPrincipalId?: string;
  readonly conversationId?: string;
  readonly ancestorConversationIds?: readonly string[];
}

/**
 * Effective wall-clock expiration timestamp for a grant, or `null` when it
 * has no timed expiry (`until-restart`).
 */
export function effectiveAutopilotExpiresAt(
  grant: AutopilotGrant,
): number | null {
  if (grant.expiry.kind === 'until-restart') {
    return null;
  }
  const computed = grant.createdAt + grant.expiry.seconds * 1000;
  return grant.expiresAt !== null
    ? Math.min(grant.expiresAt, computed)
    : computed;
}

export function isAutopilotGrantActive(
  grant: AutopilotGrant,
  context: AutopilotActiveCheckContext,
): boolean {
  if (grant.expiry.kind === 'until-restart') {
    return Boolean(
      context.currentBootId && grant.bootId === context.currentBootId,
    );
  }
  const expiresAt = effectiveAutopilotExpiresAt(grant);
  return expiresAt !== null && context.now < expiresAt;
}

function conversationTreeMatches(
  grant: AutopilotGrant,
  conversationId: string | undefined,
  ancestorConversationIds: readonly string[] | undefined,
): boolean {
  if (grant.scope.kind !== 'conversation-tree') return false;
  const root = grant.scope.rootConversationId;
  if (conversationId && conversationId === root) return true;
  return ancestorConversationIds?.includes(root) ?? false;
}

/**
 * Return all active Autopilot grants covering `target`, ordered narrowest
 * (`conversation-tree`) first, then newest first within each scope kind.
 * Fails closed when `target.ownerPrincipalId` is absent or does not match
 * `grant.ownerPrincipalId`.
 */
export function selectMatchingAutopilotGrants(
  grants: readonly AutopilotGrant[],
  target: AutopilotSelectionTarget,
): readonly AutopilotGrant[] {
  if (!target.ownerPrincipalId) return [];
  const active = grants.filter(
    (grant) =>
      grant.ownerPrincipalId === target.ownerPrincipalId &&
      isAutopilotGrantActive(grant, target),
  );
  const matchingTree = active
    .filter((grant) =>
      conversationTreeMatches(
        grant,
        target.conversationId,
        target.ancestorConversationIds,
      ),
    )
    .sort((a, b) => b.createdAt - a.createdAt);
  const matchingUser = active
    .filter((grant) => grant.scope.kind === 'user')
    .sort((a, b) => b.createdAt - a.createdAt);
  return [...matchingTree, ...matchingUser];
}

/**
 * Select the most specific active Autopilot grant covering `target`.
 * Prefers `conversation-tree` over `user` scope, and newer grants first within
 * the same scope kind.
 */
export function selectActiveAutopilotGrant(
  grants: readonly AutopilotGrant[],
  target: AutopilotSelectionTarget,
): AutopilotGrant | undefined {
  return selectMatchingAutopilotGrants(grants, target)[0];
}

export function autopilotPostureForGrant(
  grant: AutopilotGrant | undefined,
): AutopilotPosture {
  if (!grant) return { active: false };
  return {
    active: true,
    grantId: grant.id,
    scope: grant.scope,
    createdAt: grant.createdAt,
    expiresAt: effectiveAutopilotExpiresAt(grant),
  };
}
