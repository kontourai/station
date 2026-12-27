import type { GitHubSignInView } from '@kontourai/station-contracts/project';
import { readEnvelopeOrThrow } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  getJson,
  mutateJson,
} from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { describeStationFailure } from '../utils/stationFailure';
import { Button } from './Button';
import { ConfirmModal } from './modals/ConfirmModal';

/**
 * "Sign out" of GitHub on the Station's computer: the button, and the question
 * that says first how far it reaches. The sign-in belongs to the computer, not
 * to a Project, so this stands with the computer's tools.
 */
export function GitHubSignOut({
  authority,
  stationName,
  account,
  onSignedOut,
}: {
  authority: ApiRequestScope;
  stationName: string;
  /** The account that is shown; nothing else is signed out. */
  account: string;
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
      onSignedOut();
    },
  });
  return (
    <>
      <Button
        variant="secondary"
        aria-label={`Sign ${account} out of GitHub`}
        onClick={() => {
          signOut.reset();
          setAsking(true);
        }}
      >
        Sign out
      </Button>
      <ConfirmModal
        isOpen={asking}
        title={`Sign ${account} out of GitHub?`}
        message={
          reach.isPending
            ? 'Checking who else uses this sign-in…'
            : reach.data?.onlyForStation
              ? "Station can't clone or push private repositories until you sign in again."
              : `This signs ${account} out of GitHub's tool everywhere on ${stationName}, in your terminals too.`
        }
        confirmLabel="Sign out"
        confirmDisabled={reach.isPending}
        variant="danger"
        pending={signOut.isPending}
        error={
          signOut.error ? describeStationFailure(signOut.error).body : null
        }
        onConfirm={() => signOut.mutate(account)}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}
