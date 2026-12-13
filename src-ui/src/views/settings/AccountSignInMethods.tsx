import { getAccountAuthentication } from '@kontourai/station-sdk/account-authentication';
import { useQuery } from '@tanstack/react-query';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

/** Show what the sign-in page offers, independent of browser support or individual enrollment. */
export function AccountSignInMethods({
  authority,
}: {
  authority: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const methods = useQuery({
    queryKey: [
      'operator-sign-in-methods',
      authority.apiBase,
      authority.authorityKey,
    ],
    queryFn: () => getAccountAuthentication(authority.apiBase),
    retry: false,
    gcTime: 0,
  });
  if (methods.isPending)
    return <SkeletonBlock count={1} label="Loading sign-in methods" />;
  if (methods.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t load sign-in methods"
        retrying={methods.isFetching}
        onRetry={() => void methods.refetch()}
      />
    );

  const { login, endpoints, externalLogins } = methods.data;
  const passkeys = endpoints.some(
    ({ operation, methods }) =>
      operation === 'passkey-sign-in' && methods.includes('POST'),
  );
  return (
    <PageRow title="Sign-in methods">
      <ul className="local-accounts__methods" aria-label="Sign-in methods">
        {login?.kind === 'username-password' && <li>Username and password</li>}
        {login?.kind === 'email-password' && <li>Email and password</li>}
        {passkeys && <li>Passkey</li>}
        {externalLogins?.map((provider) => (
          <li key={provider.id}>
            <span>{provider.displayName}</span>
            {provider.available === false && (
              <StatusChip tone="caution">Unavailable</StatusChip>
            )}
          </li>
        ))}
      </ul>
    </PageRow>
  );
}
