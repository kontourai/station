/**
 * Bounded Autopilot (prompt-free execution) grants.
 *
 * Pure contract module: no Node built-ins, no filesystem/process access, and
 * explicit `now` parameters so server and UI callers evaluate identically.
 *
 * Scopes:
 * - `conversation-tree`: covers a root conversation and every descendant
 *   session/delegated task whose lineage traces back to `rootConversationId`.
 * - `user`: covers all interactive sessions and spawned children for the
 *   operator across all engines on this Station.
 *
 * Safety invariants enforced by server owners:
 * - Only the human operator may arm, renew, or revoke a grant.
 * - Never outranks managed policy (`limits.maxApprovalMode`), Keystone path
 *   protections, or hard pre-tool security denies.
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
  /** Optional policy ceiling on duration grants in seconds. */
  readonly maxDurationSeconds?: number;
}

export interface AutopilotSelectionTarget extends AutopilotActiveCheckContext {
  readonly conversationId?: string;
  readonly ancestorConversationIds?: readonly string[];
}

export function isValidAutopilotDurationSeconds(seconds: unknown): boolean {
  return (
    typeof seconds === 'number' &&
    Number.isInteger(seconds) &&
    seconds >= AUTOPILOT_MIN_DURATION_SECONDS &&
    seconds <= AUTOPILOT_MAX_DURATION_SECONDS
  );
}

/**
 * Effective wall-clock expiration timestamp for a grant, or `null` when it
 * has no timed expiry (`until-restart`). Applies optional `maxDurationSeconds`
 * ceiling defensively so a tighter ceiling narrows already-stored grants.
 */
export function effectiveAutopilotExpiresAt(
  grant: AutopilotGrant,
  maxDurationSeconds?: number,
): number | null {
  if (grant.expiry.kind === 'until-restart') {
    return maxDurationSeconds !== undefined
      ? grant.createdAt + maxDurationSeconds * 1000
      : null;
  }
  const boundedSeconds =
    maxDurationSeconds !== undefined
      ? Math.min(grant.expiry.seconds, maxDurationSeconds)
      : grant.expiry.seconds;
  const computed = grant.createdAt + boundedSeconds * 1000;
  return grant.expiresAt !== null
    ? Math.min(grant.expiresAt, computed)
    : computed;
}

export function isAutopilotGrantActive(
  grant: AutopilotGrant,
  context: AutopilotActiveCheckContext,
): boolean {
  if (grant.expiry.kind === 'until-restart') {
    if (!context.currentBootId || grant.bootId !== context.currentBootId) {
      return false;
    }
    if (context.maxDurationSeconds !== undefined) {
      const ceiling = effectiveAutopilotExpiresAt(
        grant,
        context.maxDurationSeconds,
      );
      return ceiling !== null && context.now < ceiling;
    }
    return true;
  }
  const expiresAt = effectiveAutopilotExpiresAt(
    grant,
    context.maxDurationSeconds,
  );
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
 * Select the most specific active Autopilot grant covering `target`.
 * Prefers `conversation-tree` over `user` scope, and newer grants first within
 * the same scope kind.
 */
export function selectActiveAutopilotGrant(
  grants: readonly AutopilotGrant[],
  target: AutopilotSelectionTarget,
): AutopilotGrant | undefined {
  const active = grants.filter((grant) =>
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
  if (matchingTree.length > 0) return matchingTree[0];

  const matchingUser = active
    .filter((grant) => grant.scope.kind === 'user')
    .sort((a, b) => b.createdAt - a.createdAt);
  return matchingUser[0];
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
    expiresAt: grant.expiresAt,
  };
}
