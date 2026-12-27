import type { GitHubToolFailure } from '@kontourai/station-contracts/github-tool';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useGitHubTool } from '@kontourai/station-sdk/engine-setup';
import { useEffect, useRef, useState } from 'react';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import type { AttachedNoticeMessage } from '../state/AttachedNotice';

function failed(
  failure: GitHubToolFailure,
  stationName: string,
  here: boolean,
): Pick<AttachedNoticeMessage, 'text' | 'detail'> {
  switch (failure) {
    case 'unreachable':
      return {
        text: 'Couldn’t reach GitHub',
        detail: here
          ? 'Check your internet connection.'
          : `Check the connection of ${stationName}.`,
      };
    case 'not-as-published':
      return {
        text: 'The download wasn’t what GitHub published',
        detail: 'Nothing of it was kept. Try again.',
      };
    default:
      return {
        text: `Station couldn’t save it on ${stationName}`,
        detail: 'Make sure there is room on the disk, then try again.',
      };
  }
}

/**
 * GitHub's own tool on a computer without it, for whatever needs it: its
 * state, the one press that fetches it, and `onReady` once it is there,
 * whoever put it there. `none`: not for this caller, or not for this computer.
 */
export function useGitHubToolSetup({
  authority,
  stationName,
  onReady,
}: {
  authority: ApiRequestScope;
  stationName: string;
  onReady: () => void;
}) {
  const { query, change } = useGitHubTool(authority);
  const here = useDevicePresentation()?.deviceClass === 'host';
  const [attempt, setAttempt] = useState(0);
  const view = query.data;
  const found = Boolean(view?.found);
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => {
    if (found) ready.current();
  }, [found]);
  // Refused because something else was being installed: free again after it.
  const { error, reset, variables } = change;
  const other = view?.other;
  const [waits, setWaits] = useState(false);
  useEffect(() => {
    if (error && other) setWaits(true);
    if (waits && !other) {
      setWaits(false);
      reset();
    }
  }, [error, other, waits, reset]);

  if (query.isPending) return { state: 'asking' as const };
  if (found) return { state: 'there' as const };
  if (!view?.bytes) return { state: 'none' as const };
  const { bytes, number, received, ending, failure } = view;
  const running = received !== undefined;
  const starting = change.isPending && variables?.method === 'POST';

  const notice = ((): AttachedNoticeMessage | null => {
    if (error) {
      const text = other
        ? `${other} is being installed. Wait for it to finish.`
        : !('status' in error)
          ? 'Station didn’t answer. Try again.'
          : running
            ? 'Station didn’t confirm that. Try again.'
            : 'Something changed meanwhile. Choose Set up GitHub again.';
      return running && variables?.method === 'POST'
        ? null
        : { tone: 'warning', text, attempt };
    }
    return failure && !starting
      ? { tone: 'danger', ...failed(failure, stationName, here), attempt }
      : null;
  })();
  const send = (method: 'POST' | 'DELETE') => {
    setAttempt((value) => value + 1);
    change.reset();
    change.mutate({ method, number });
  };

  return {
    state: 'missing' as const,
    version: view.version,
    bytes,
    /** While it is fetched: how much has arrived. */
    received,
    isFetching: running || starting,
    isStopping: ending === true || (change.isPending && !starting),
    label: failure ? 'Try again' : 'Set up GitHub',
    notice,
    fetch: () => send('POST'),
    stop: () => send('DELETE'),
  };
}
export type GitHubToolMissing = Extract<
  ReturnType<typeof useGitHubToolSetup>,
  { state: 'missing' }
>;
