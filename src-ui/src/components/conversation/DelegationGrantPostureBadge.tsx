import { useQuery } from '@tanstack/react-query';
import {
  type GrantAccess,
  readGrantPayload,
  useGrantAuthority,
} from '../../hooks/useGrantAuthority';
import { StatusChip } from '../StatusChip';

interface Posture {
  scope: string;
  access: GrantAccess | 'expired';
  ownWorktree: boolean;
  network: 'open';
  highRiskGitWrites?: boolean;
  expiresAt: number | null;
}

export function DelegationGrantPostureBadge({
  apiBase,
  sessionId,
}: {
  apiBase: string;
  sessionId?: string;
}) {
  const host = useGrantAuthority();
  const authority = host?.apiBase === apiBase ? host : undefined;
  const query = useQuery({
    enabled: Boolean(authority && sessionId),
    queryKey: [
      'delegation-grant-posture',
      apiBase,
      authority?.authorityKey,
      sessionId,
    ],
    queryFn: async ({ signal }): Promise<Posture | null> => {
      if (!authority || !sessionId) return null;
      const { data } = await readGrantPayload<Posture | null>(
        authority,
        signal,
        `/sessions/${encodeURIComponent(sessionId)}`,
      );
      return data;
    },
    retry: false,
    refetchInterval: 10_000,
  });
  if (!authority || !query.data || query.isError) return null;
  const { access, scope, ownWorktree, expiresAt } = query.data;
  if (access === 'expired')
    return <StatusChip tone="caution">Delegation grant ended</StatusChip>;
  const posture =
    access === 'full-access'
      ? 'Full access'
      : ownWorktree
        ? 'Confined worktree'
        : 'Confined workspace';
  const expiry = expiresAt
    ? ` · Expires ${new Date(expiresAt).toLocaleTimeString()}`
    : '';
  const risk = query.data.highRiskGitWrites ? ' · High-risk Git writes' : '';
  return (
    <StatusChip>{`${posture} · Open network · ${scope} grant${expiry}${risk}`}</StatusChip>
  );
}
