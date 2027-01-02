import { useAttentionQuery } from '@kontourai/station-sdk';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useIsStationMember } from './useStationPolicyReadOnly';

/**
 * The Station's attention queue is the owner's (RD-7): a Project member never
 * reads it, so their badge and Inbox stay quiet instead of refused.
 */
export function useScopedAttention(
  authority: ReturnType<typeof useHostRequestAuthorityScope>,
  enabled = true,
) {
  const member = useIsStationMember();
  const verified = authority?.isCurrent() ? authority : undefined;
  const query = useAttentionQuery(authority, {
    enabled: !!verified && enabled && !member,
  });
  return { query, attention: verified ? query.data : undefined };
}
