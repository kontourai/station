import { useAttentionQuery } from '@kontourai/station-sdk';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

export function useScopedAttention(
  authority: ReturnType<typeof useHostRequestAuthorityScope>,
  enabled = true,
) {
  const verified = authority?.isCurrent() ? authority : undefined;
  const query = useAttentionQuery(authority, {
    enabled: !!verified && enabled,
  });
  return { query, attention: verified ? query.data : undefined };
}
