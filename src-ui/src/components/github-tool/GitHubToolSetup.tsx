import type { GitHubToolFailure } from '@kontourai/station-contracts/github-tool';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useGitHubTool } from '@kontourai/station-sdk/engine-setup';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { SkeletonBlock } from '../state';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../state/AttachedNotice';
import './GitHubToolSetup.css';

const megabytes = (bytes: number) => Math.floor(bytes / 1_000_000);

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
 * In place of what needs GitHub's own tool, on a computer without it: one
 * press fetches it for Station, and `onReady` follows once it is there,
 * whoever put it there. `fallback` is for anyone but the Station operator, an
 * older host, and a computer GitHub has no build for.
 */
export function GitHubToolSetup({
  authority,
  stationName,
  title = 'Your GitHub repositories',
  onReady,
  fallback = null,
}: {
  authority: ApiRequestScope;
  stationName: string;
  title?: string;
  onReady: () => void;
  fallback?: ReactNode;
}) {
  const { query, change } = useGitHubTool(authority);
  const here = useDevicePresentation()?.deviceClass === 'host';
  const [attempt, setAttempt] = useState(0);
  const [showDetails, setShowDetails] = useState(false);
  const detailsId = useId();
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

  if (query.isPending || found) return <SkeletonBlock />;
  if (!view?.bytes) return fallback;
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

  return (
    <section className="github-tool" aria-label={title}>
      <h4 className="github-tool__title">{title}</h4>
      <p className="github-tool__line">
        Station gets GitHub’s own tool, then you sign in.
      </p>
      <div className="github-tool__actions">
        <Button
          variant="primary"
          pending={running || starting}
          onClick={() => send('POST')}
        >
          {running || starting
            ? 'Getting it…'
            : failure
              ? 'Try again'
              : 'Set up GitHub'}
        </Button>
        {running ? (
          <Button
            pending={ending || change.isPending}
            onClick={() => send('DELETE')}
          >
            Stop
          </Button>
        ) : null}
      </div>
      <div className="github-tool__place">
        {running ? (
          <>
            <progress
              aria-label="Download of GitHub’s tool"
              max={bytes}
              value={received}
            />
            <p className="github-tool__line">
              {`${megabytes(received)} of ${megabytes(bytes)} MB`}
            </p>
          </>
        ) : notice ? null : (
          <>
            <p className="github-tool__line">
              {`${megabytes(bytes)} MB, only for Station`}
            </p>
            <DisclosureToggle
              expanded={showDetails}
              onToggle={() => setShowDetails((value) => !value)}
              controls={detailsId}
            >
              Details
            </DisclosureToggle>
            {showDetails ? (
              <ul
                id={detailsId}
                className="github-tool__line github-tool__details"
              >
                <li>{`GitHub CLI ${view.version}, from GitHub’s release page. Station checks that it is exactly what GitHub published.`}</li>
                <li>
                  It stays in Station’s own folder on {stationName}. If you
                  install one yourself, Station uses yours.
                </li>
                <li>A newer one comes with an update of Station.</li>
                <li>
                  It goes when Station’s folder is removed. The sign-in stays in
                  GitHub’s own place on {stationName}. To remove the sign-in
                  too, sign out here first.
                </li>
              </ul>
            ) : null}
          </>
        )}
        <AttachedNotice notice={notice} />
      </div>
    </section>
  );
}
