import type { GitHubSignInView } from '@kontourai/station-contracts/project';
import {
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { describeWriteFailure } from '../utils/stationFailure';
import { Button } from './Button';
import { ConfirmModal } from './modals/ConfirmModal';

const accountKey = (authority: ApiRequestScope) => [
  'github-account',
  authority.apiBase,
  authority.authorityKey,
];

/** Why the sign-out failed, by what Station answered. */
function signOutFailure(error: Error, stationName: string): string {
  const code = 'code' in error ? error.code : undefined;
  if (code === 'github_account_changed')
    return 'Another GitHub account is active now.';
  if (code === 'github_sign_out_failed')
    return `GitHub's tool couldn't sign out. Check the internet connection of ${stationName}, then try again.`;
  return describeWriteFailure(error, 'sign out of GitHub');
}

/** Who is signed in to GitHub on the Station's computer. */
export function useGitHubAccount(authority: ApiRequestScope): {
  isPending: boolean;
  /** `null`: nobody. `undefined`: it can't be read. */
  login: string | null | undefined;
  /** After a sign-in, a sign-out, or when the tool has just arrived. */
  refresh: () => void;
} {
  const account = useQuery({
    queryKey: accountKey(authority),
    queryFn: async ({ signal }) => {
      const data = await readEnvelopeOrThrow<{ login: string | null }>(
        await getJson(
          `${authority.apiBase}/api/projects/repository-providers/github/account`,
          { requestScope: authority, signal },
        ),
      );
      if (!data) throw new Error('GitHub account was not returned.');
      return data.login;
    },
    retry: false,
    staleTime: 0,
  });
  return {
    isPending: account.isPending,
    login: account.isError ? undefined : account.data,
    refresh: () => void account.refetch(),
  };
}

/**
 * "Sign out" of GitHub on the Station's computer: the button, and the question
 * that says first how far it reaches. The sign-in belongs to the computer, not
 * to a Project, so this stands with the computer's tools.
 */
export function GitHubSignOut({
  authority,
  stationName,
  login,
  onSignedOut,
}: {
  authority: ApiRequestScope;
  stationName: string;
  /** The account that is shown; nothing else is signed out. */
  login: string;
  /** Also called when another account turned out to be active: read again. */
  onSignedOut: () => void;
}) {
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const base = `${authority.apiBase}/api/projects/repository-providers/github`;
  const queryKey = [
    'github-sign-in',
    authority.apiBase,
    authority.authorityKey,
  ];
  const reach = useQuery({
    queryKey: [...queryKey, 'reach'],
    queryFn: async ({ signal }) =>
      (await readEnvelopeOrThrow<GitHubSignInView>(
        await getJson(`${base}/sign-in`, { requestScope: authority, signal }),
      )) ?? null,
    enabled: asking,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const signOut = useMutation({
    mutationFn: async (name: string) => {
      await readEnvelopeOrThrow(
        await mutateJson(
          `${base}/sign-out`,
          'POST',
          { requestScope: authority },
          { account: name },
        ),
      );
    },
    onSuccess: () => setAsking(false),
    onSettled: () => {
      client.removeQueries({ queryKey, exact: true });
      void client.invalidateQueries({ queryKey: accountKey(authority) });
      onSignedOut();
    },
  });
  return (
    <>
      <Button
        variant="secondary"
        aria-label={`Sign ${login} out of GitHub`}
        onClick={() => {
          signOut.reset();
          setAsking(true);
        }}
      >
        Sign out
      </Button>
      <ConfirmModal
        isOpen={asking}
        title={`Sign ${login} out of GitHub?`}
        message={
          reach.isPending
            ? 'Checking who else uses this sign-in…'
            : reach.data?.onlyForStation
              ? "Station can't clone or push private repositories until you sign in again."
              : `This signs GitHub's tool out everywhere on ${stationName}.`
        }
        confirmLabel="Sign out"
        confirmDisabled={reach.isPending}
        variant="danger"
        pending={signOut.isPending}
        error={
          signOut.error ? signOutFailure(signOut.error, stationName) : null
        }
        onConfirm={() => signOut.mutate(login)}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}
