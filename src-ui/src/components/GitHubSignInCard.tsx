import {
  GITHUB_SIGN_IN_URL,
  type GitHubSignIn,
  type GitHubSignInFailure,
} from '@kontourai/station-contracts/project';
import { readEnvelopeOrThrow } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  getJson,
  mutateJson,
} from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { copyToClipboard } from '../lib/clipboard';
import { openExternalLink } from '../platform/openExternalLink';
import { describeStationFailure } from '../utils/stationFailure';
import { Button } from './Button';
import { AttachedNotice } from './state/AttachedNotice';
import './GitHubSignInCard.css';

const POLL_MS = 1_500;

function failureText(
  reason: GitHubSignInFailure | undefined,
  stationName: string,
): { text: string; detail?: string } {
  switch (reason) {
    case 'tool-missing':
      return { text: `GitHub's tool isn't installed on ${stationName}.` };
    case 'git-missing':
      return { text: `Git isn't installed on ${stationName}.` };
    case 'expired':
      return { text: 'The code ran out before it was used.' };
    case 'not-confirmed':
      return { text: "GitHub didn't confirm the sign-in." };
    default:
      return {
        text: 'No code came from GitHub.',
        detail: `Check the internet connection of ${stationName}.`,
      };
  }
}

const isLive = (signIn: GitHubSignIn | null | undefined) =>
  signIn?.phase === 'starting' ||
  signIn?.phase === 'awaiting-approval' ||
  signIn?.phase === 'checking';

/**
 * Signs the Station's computer in to GitHub with a code, from any device. The
 * code is entered at GitHub; this notices by itself when that has happened.
 */
export function GitHubSignInCard({
  authority,
  stationName,
  title,
  onSignedIn,
}: {
  authority: ApiRequestScope;
  stationName: string;
  title: string;
  onSignedIn: () => void;
}) {
  const client = useQueryClient();
  const url = `${authority.apiBase}/api/projects/repository-providers/github/sign-in`;
  const queryKey = [
    'github-sign-in',
    authority.apiBase,
    authority.authorityKey,
  ];
  const [attempt, setAttempt] = useState(0);
  // Only a sign-in this card has seen running is answered here; an earlier
  // one's end is somebody else's news.
  const followed = useRef(false);
  const signedIn = useRef(onSignedIn);
  signedIn.current = onSignedIn;

  // Also read once at the start: a phone may have reloaded this page while
  // the person was at GitHub, and the code still waits.
  const { data: signIn } = useQuery({
    queryKey,
    queryFn: async ({ signal }) =>
      (await readEnvelopeOrThrow<GitHubSignIn | null>(
        await getJson(url, { requestScope: authority, signal }),
      )) ?? null,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: ({ state }) => (isLive(state.data) ? POLL_MS : false),
  });
  const change = useMutation({
    mutationFn: async (method: 'POST' | 'DELETE') => {
      await client.cancelQueries({ queryKey });
      return (
        (await readEnvelopeOrThrow<GitHubSignIn | null>(
          await mutateJson(url, method, { requestScope: authority }),
        )) ?? null
      );
    },
    onSuccess: (next) => client.setQueryData(queryKey, next),
  });

  const live = isLive(signIn);
  if (live) followed.current = true;
  const phase = followed.current ? signIn?.phase : undefined;
  useEffect(() => {
    if (phase !== 'completed') return;
    followed.current = false;
    signedIn.current();
  }, [phase]);

  const code = signIn?.phase === 'awaiting-approval' ? signIn.userCode : null;
  const starting = change.isPending && change.variables === 'POST';
  const waiting = starting || live || phase === 'completed';
  const failure = change.error
    ? { text: describeStationFailure(change.error).body }
    : phase === 'failed'
      ? failureText(signIn?.reason, stationName)
      : null;

  return (
    <section className="github-sign-in" aria-label={title}>
      <h4 className="github-sign-in__title">
        {code ? 'Enter this code at GitHub' : title}
      </h4>
      <div role="status">
        {code && <code className="github-sign-in__code">{code}</code>}
      </div>
      <div className="github-sign-in__actions">
        <Button
          variant="primary"
          pending={waiting && !code}
          onClick={() => {
            if (code) {
              // Both within the press: a browser allows neither after a wait.
              void copyToClipboard(code);
              void openExternalLink(GITHUB_SIGN_IN_URL);
              return;
            }
            setAttempt((count) => count + 1);
            followed.current = true;
            change.mutate('POST');
          }}
        >
          {code
            ? 'Copy and open GitHub'
            : signIn?.phase === 'checking' || phase === 'completed'
              ? 'Checking…'
              : waiting
                ? 'Getting a code…'
                : 'Sign in to GitHub'}
        </Button>
        {live && (
          <Button
            variant="secondary"
            pending={change.isPending && change.variables === 'DELETE'}
            onClick={() => change.mutate('DELETE')}
          >
            Cancel
          </Button>
        )}
      </div>
      <AttachedNotice
        notice={
          failure && !waiting ? { tone: 'danger', attempt, ...failure } : null
        }
      >
        <span className="github-sign-in__hint">
          {code
            ? 'This goes on by itself once GitHub has the code.'
            : `Git on ${stationName} will use this sign-in for GitHub.`}
        </span>
      </AttachedNotice>
    </section>
  );
}
