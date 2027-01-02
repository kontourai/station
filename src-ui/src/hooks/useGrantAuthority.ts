import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { getJson } from '@kontourai/station-sdk/client';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

type GrantKind = 'delegation' | 'autopilot';
const PREVIEW_ID = 'delegation-grants';
export type GrantAuthority = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;

export type GrantAccess = 'confined' | 'full-access';

export function grantEndpoint(authority: GrantAuthority, kind: GrantKind) {
  return `${authority.apiBase}/config/${kind}-grants`;
}

export async function readGrantPayload<T>(
  kind: GrantKind,
  authority: GrantAuthority,
  signal: AbortSignal,
  sessionId?: string,
): Promise<{ data: T; ignoredEntries?: number; managedBlocked?: boolean }> {
  const endpoint = grantEndpoint(authority, kind);
  const response = await getJson(
    sessionId
      ? `${endpoint}/sessions/${encodeURIComponent(sessionId)}`
      : endpoint,
    { requestScope: authority, signal },
  );
  const result = await response.json();
  if (!response.ok || !result?.success) {
    throw new Error(result?.error ?? `Unable to read ${kind} grants.`);
  }
  return result;
}

export function grantListQuery<T>(
  kind: GrantKind,
  authority: GrantAuthority | null | undefined,
) {
  return {
    queryKey: [
      `${kind}-grants`,
      authority?.apiBase,
      authority?.authorityKey,
    ] as const,
    enabled: Boolean(authority),
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      if (!authority) throw new Error('Reconnect to read grants.');
      return readGrantPayload<T[]>(kind, authority, signal);
    },
    retry: false,
  };
}

/**
 * Whether this host serves a grant kind's routes. Delegation grants and
 * Autopilot graduated from Feature Previews on 2026-12-21: a host that serves
 * the routes lists a graduated entry as on, an older host lists its preview
 * choice, and a host without the routes (hosted Stations) lists neither.
 */
export function useGrantPreviewEnabled(previewId: string) {
  const previews = useFeaturePreviewsQuery();
  return Boolean(
    previews.data?.some(({ id, enabled }) => id === previewId && enabled),
  );
}

export function useGrantAuthority() {
  const authority = useHostRequestAuthorityScope();
  return useGrantPreviewEnabled(PREVIEW_ID) ? authority : undefined;
}
