import type {
  LocalAccountAction,
  LocalAccountView,
} from '@kontourai/station-contracts/local-accounts';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  changeLocalAccount,
  getLocalAccounts,
} from '@kontourai/station-sdk/local-accounts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import { ErrorState, SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  ACCOUNT_SHARING_PREVIEW_ID,
  AccountSharingSection,
} from './AccountSharingSection';
import { AccountSignInMethods } from './AccountSignInMethods';
import { PreviewRow } from './FeaturePreviewsSection';
import { settingsRow } from './settings-catalog';

export function LocalAccountsSection() {
  const authority = useHostRequestAuthorityScope();
  const row = settingsRow('local-accounts');
  return (
    <div id={row.id} data-catalog-id={row.id} tabIndex={-1}>
      <PageSection
        className="settings__section local-accounts"
        title={row.title}
      >
        {authority ? (
          <AccountControls
            key={`${authority.apiBase}:${authority.authorityKey}`}
            authority={authority}
          />
        ) : (
          <p role="status">
            Connect to this Station to review accounts and sign-in.
          </p>
        )}
      </PageSection>
    </div>
  );
}
function SignInSetup({ configured }: { configured: boolean }) {
  const previews = useFeaturePreviewsQuery();
  const preview = previews.data?.find(
    ({ id }) => id === ACCOUNT_SHARING_PREVIEW_ID,
  );
  if (previews.isLoading) return <SkeletonList count={1} />;
  if (previews.error)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load sign-in setup"
        onRetry={() => void previews.refetch()}
        retrying={previews.isFetching}
      />
    );
  if (!preview)
    return configured ? null : <p>Local accounts are off on this Station.</p>;
  if (preview.enabled) return null;
  return (
    <PreviewRow
      preview={{
        ...preview,
        description: configured
          ? 'Check which address guests can use.'
          : 'Turn on the setup preview for username and password sign-in.',
      }}
      title={configured ? 'Sign-in address' : 'Invite people to Projects'}
      enableLabel="Show setup"
      matches
      readPreviews={() => previews.refetch()}
    />
  );
}

function AccountControls({
  authority,
}: {
  authority: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const client = useQueryClient();
  const { observation } = useAuthorityPersistence();
  const key = ['operator-accounts', authority.apiBase, authority.authorityKey];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      getLocalAccounts(authority.apiBase, { requestScope: authority, signal }),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: (input: {
      account: LocalAccountView;
      action: LocalAccountAction;
    }) =>
      changeLocalAccount(
        authority.apiBase,
        input.account.accountId,
        input.action,
        { requestScope: authority },
      ),
  });
  const [pending, setPending] = useState<{
    account: LocalAccountView;
    action: LocalAccountAction;
  }>();
  const pendingName = pending?.account.name ?? 'this account';
  const [recovery, setRecovery] = useState<string>();
  const [error, setError] = useState<string>();
  const busy = mutation.isPending || query.isFetching;
  async function apply() {
    if (!pending) return;
    setError(undefined);
    setRecovery(undefined);
    try {
      const result = await mutation.mutateAsync(pending);
      if ('recoveryUrl' in result) setRecovery(result.recoveryUrl);
      setPending(undefined);
      await client.invalidateQueries({ queryKey: key });
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
    } finally {
      mutation.reset();
    }
  }
  return (
    <>
      <AccountSharingSection />
      {query.isSuccess && (
        <SignInSetup configured={query.data.kind !== 'none'} />
      )}
      {query.isSuccess && query.data.kind === 'local' && (
        <AccountSignInMethods authority={authority} />
      )}
      {query.isPending ? (
        <SkeletonList count={2} />
      ) : query.isError ? (
        query.error instanceof StationHttpError &&
        query.error.status === 403 ? (
          <p className="settings__field-hint" role="status">
            {observation?.grant.kind === 'operator'
              ? 'This operator connection could not be authorized. Reconnect to this Station and try again.'
              : 'This device can’t manage accounts. Open Settings on the computer running Station.'}
          </p>
        ) : (
          <ErrorState
            title="Account administration unavailable"
            description={userFacingErrorMessage(query.error)}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        )
      ) : query.data.kind === 'none' ? null : query.data.kind === 'external' ? (
        <p>
          Accounts are managed by {query.data.provider}. Manage their sign-in
          and recovery with that provider.
        </p>
      ) : query.data.accounts.length === 0 ? (
        <p>Invite someone from Project settings → People and access.</p>
      ) : (
        query.data.accounts.map((account) => (
          <div className="local-accounts__row" key={account.accountId}>
            <div>
              <strong>{account.name}</strong>
              <p>
                {account.username ?? account.email} ·{' '}
                {account.disabled ? 'Sign-in disabled' : 'Active'}
              </p>
            </div>
            {/* #3045: turning sign-in on or off is the row's action; the two
                session commands fold into the menu. */}
            <ActionRow
              className="local-accounts__actions"
              overflowLabel={`More actions for ${account.name}`}
              primary={
                <Button
                  disabled={busy}
                  onClick={() =>
                    setPending({
                      account,
                      action: account.disabled ? 'enable' : 'disable',
                    })
                  }
                >
                  {account.disabled ? 'Enable sign-in' : 'Disable sign-in'}
                </Button>
              }
              overflow={[
                {
                  key: 'revoke-sessions',
                  label: 'Sign out all sessions',
                  tone: 'danger',
                  disabled: busy,
                  onSelect: () =>
                    setPending({ account, action: 'revoke-sessions' }),
                },
                {
                  key: 'create-recovery',
                  label: 'Create recovery link',
                  disabled: busy || account.disabled,
                  ...(account.disabled
                    ? { disabledReason: 'Sign-in is disabled' }
                    : {}),
                  onSelect: () =>
                    setPending({ account, action: 'create-recovery' }),
                },
              ]}
            />
          </div>
        ))
      )}
      {recovery && (
        <div>
          <label>
            Single-use recovery link
            <input
              readOnly
              value={recovery}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <p>
            Share this privately with the account owner after confirming who
            they are. Resetting the password signs out their existing sessions.
          </p>
          <ActionRow
            className="local-accounts__actions"
            overflowLabel="Recovery link actions"
            primary={
              <Button onClick={() => setRecovery(undefined)}>Dismiss</Button>
            }
          />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <ConfirmModal
        isOpen={!!pending}
        pending={mutation.isPending}
        error={error}
        // The confirm NAMES the action. These commands sit behind a menu
        // now (#3045), so "Change account sign-in?" would be the only thing
        // on screen saying which one was pressed — and it did not say.
        title={
          pending?.action === 'create-recovery'
            ? 'Create a password recovery link?'
            : pending?.action === 'revoke-sessions'
              ? `Sign out all sessions for ${pendingName}?`
              : pending?.action === 'disable'
                ? `Disable sign-in for ${pendingName}?`
                : `Enable sign-in for ${pendingName}?`
        }
        message={
          pending?.action === 'create-recovery'
            ? `Anyone with this link can reset ${pending.account.name}’s password. Confirm the recipient before sharing it.`
            : 'Project membership and device grants are kept.'
        }
        onConfirm={() => void apply()}
        onCancel={() => setPending(undefined)}
      />
    </>
  );
}
