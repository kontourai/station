import {
  GITHUB_SIGN_IN_URL,
  type GitHubSignIn,
  type GitHubSignInFailure,
  type GitHubSignInView,
} from '@kontourai/station-contracts/project';
import {
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { copyToClipboard } from '../lib/clipboard';
import { openExternalLink } from '../platform/openExternalLink';
import { describeWriteFailure } from '../utils/stationFailure';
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
  forRefusedCopy = false,
  startNow = false,
  onSignedIn,
}: {
  authority: ApiRequestScope;
  stationName: string;
  title: string;
  /**
   * Git was refused for want of a sign-in. If it keeps one of its own, this
   * one can't help, and the card says so instead of offering it.
   */
  forRefusedCopy?: boolean;
  /**
   * The person has just pressed "Set up GitHub", so the code comes without a
   * second press. Only with Station's own copy of the tool: with theirs, Git's
   * settings change, and that is said before a press.
   */
  startNow?: boolean;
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
  const { data: view } = useQuery({
    queryKey,
    queryFn: async ({ signal }) =>
      (await readEnvelopeOrThrow<GitHubSignInView>(
        await getJson(url, { requestScope: authority, signal }),
      )) ?? null,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: ({ state }) =>
      isLive(state.data?.signIn) ? POLL_MS : false,
  });
  const change = useMutation({
    mutationFn: async (method: 'POST' | 'DELETE') => {
      await client.cancelQueries({ queryKey });
      return (
        (await readEnvelopeOrThrow<GitHubSignInView>(
          await mutateJson(url, method, { requestScope: authority }),
        )) ?? null
      );
    },
    onSuccess: (next) => client.setQueryData(queryKey, next),
  });

  const signIn = view?.signIn;
  const keepsOwn = view?.gitKeepsOwnSignIn;
  const live = isLive(signIn);
  if (live) followed.current = true;
  const phase = followed.current ? signIn?.phase : undefined;
  useEffect(() => {
    if (phase !== 'completed') return;
    followed.current = false;
    signedIn.current();
  }, [phase]);

  const start = () => {
    setAttempt((count) => count + 1);
    followed.current = true;
    change.mutate('POST');
  };
  const begun = useRef(false);
  const startsItself =
    startNow && view?.onlyForStation === true && !live && !keepsOwn;
  // biome-ignore lint/correctness/useExhaustiveDependencies: starts once, when the first answer allows it.
  useEffect(() => {
    if (!startsItself || begun.current) return;
    begun.current = true;
    start();
  }, [startsItself]);

  const code = signIn?.phase === 'awaiting-approval' ? signIn.userCode : null;
  const starting = change.isPending && change.variables === 'POST';
  const waiting = starting || live || phase === 'completed';
  const failure = change.error
    ? { text: describeWriteFailure(change.error, 'sign in to GitHub') }
    : phase === 'failed'
      ? failureText(signIn?.reason, stationName)
      : null;

  if (forRefusedCopy && keepsOwn)
    return (
      <section className="github-sign-in" aria-label={title}>
        <h4 className="github-sign-in__title">{title}</h4>
        <p className="github-sign-in__hint">
          Git on {stationName} already has its own sign-in for GitHub, and it
          can’t open this repository. Change it there, or use the SSH address.
        </p>
      </section>
    );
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
            start();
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
            : keepsOwn
              ? `Git already has its own sign-in for GitHub on ${stationName}. It stays as it is.`
              : view?.onlyForStation
                ? "Station can clone and push with this sign-in. Agents can't use it in their own commands."
                : keepsOwn === false &&
                  `Git on ${stationName} will use this sign-in for GitHub.`}
        </span>
      </AttachedNotice>
    </section>
  );
}
