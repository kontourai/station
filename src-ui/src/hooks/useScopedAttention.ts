import { useAttentionQuery } from '@kontourai/station-sdk';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

export function useScopedAttention(
  authority: ReturnType<typeof useHostRequestAuthorityScope>,
  enabled = true,
) {
  const current = !!authority?.isCurrent();
  const query = useAttentionQuery(authority, { enabled: current && enabled });
  return { query, attention: current ? query.data : undefined };
}
