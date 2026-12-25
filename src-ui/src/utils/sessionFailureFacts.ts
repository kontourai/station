import type { SessionFailedAttentionItem } from '@kontourai/station-contracts/attention';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { ENGINE_SIGN_IN_REQUIRED_CODE } from '@kontourai/station-contracts/provider';
import { sessionFailureClassification } from '@kontourai/station-contracts/provider-failure';
import { clockTime } from './relativeTime';

/** Provider limits whose recorded retry instant is worth showing as a reset. */
const RESET_FAILURE_KINDS = new Set(['quota_exhausted', 'rate_limited']);

/**
 * Short facts a failed-session row shows under its cause: when a usage or
 * rate limit resets, read only from the provider's own retry instant (never
 * parsed from the message), and how many times this chat has failed when
 * earlier Sessions' failures were folded into this one.
 */
export function sessionFailureFacts(
  item: SessionFailedAttentionItem,
  now: number,
): string[] {
  const facts: string[] = [];
  const failure = sessionFailureClassification(item.failure);
  const retryAt = failure?.retryAfter ? Date.parse(failure.retryAfter) : NaN;
  if (
    failure &&
    RESET_FAILURE_KINDS.has(failure.kind) &&
    Number.isFinite(retryAt)
  ) {
    facts.push(
      `${retryAt <= now ? 'Reset' : 'Resets'} ${clockTime(retryAt, now)}`,
    );
  }
  if (item.earlierFailureCount && item.earlierFailureCount > 0) {
    facts.push(
      item.failureCode === ENGINE_SIGN_IN_REQUIRED_CODE
        ? // One row for every chat and automation run it stopped.
          `Refused ${item.earlierFailureCount + 1} times`
        : `Failed ${item.earlierFailureCount + 1} times in this chat`,
    );
  }
  return facts;
}

/**
 * archive#3203: the identity line that makes three failed sessions tellable
 * apart — the engine that ran it and the agent it was assigned to, both read
 * straight off the projection. `engine` arrives as the raw provider id and is
 * labelled HERE, through the same `engineDisplayLabel` every other engine
 * chip uses, falling back to the observed id for a provider this build does
 * not know (that helper's `null` contract).
 *
 * `null` when the projection carried neither, so a row with no recorded
 * engine or agent renders nothing rather than an empty separator asserting
 * structure the data does not have.
 */
export function sessionFailedIdentity(
  item: SessionFailedAttentionItem,
): string | null {
  const parts = [
    item.engine ? (engineDisplayLabel(item.engine) ?? item.engine) : null,
    item.agent ?? null,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : null;
}
