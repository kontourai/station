import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { getJson } from '@kontourai/station-sdk/client';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

export const DELEGATION_GRANTS_PATH = '/config/delegation-grants';
const PREVIEW_ID = 'delegation-grants';
export type GrantAuthority = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;

export type GrantAccess = 'confined' | 'full-access';

export async function readGrantPayload<T>(
  authority: GrantAuthority,
  signal: AbortSignal,
  path = '',
): Promise<{ data: T; ignoredEntries?: number }> {
  const response = await getJson(
    `${authority.apiBase}${DELEGATION_GRANTS_PATH}${path}`,
    { requestScope: authority, signal },
  );
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new Error(result.error ?? 'Unable to read delegation grants.');
  }
  return result;
}

export function useGrantAuthority() {
  const authority = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery();
  return previews.data?.some(({ id, enabled }) => id === PREVIEW_ID && enabled)
    ? authority
    : undefined;
}
