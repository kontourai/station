import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { SkeletonBlock } from '../state';
import { AttachedNotice } from '../state/AttachedNotice';
import {
  type GitHubToolMissing,
  useGitHubToolSetup,
} from './useGitHubToolSetup';
import './GitHubToolSetup.css';

const megabytes = (bytes: number) => Math.floor(bytes / 1_000_000);

export const sizeWords = (bytes: number) =>
  `${megabytes(bytes)} MB, only for Station`;

export function GitHubToolBar({
  tool,
}: {
  tool: Pick<GitHubToolMissing, 'bytes' | 'received'>;
}) {
  return (
    <>
      <progress
        aria-label="Download of GitHub’s tool"
        max={tool.bytes}
        value={tool.received}
      />
      <p className="github-tool__line">
        {`${megabytes(tool.received ?? 0)} of ${megabytes(tool.bytes)} MB`}
      </p>
    </>
  );
}

export function GitHubToolDetails({
  id,
  version,
  stationName,
}: {
  id: string;
  version: string;
  stationName: string;
}) {
  return (
    <ul id={id} className="github-tool__line github-tool__details">
      <li>{`GitHub CLI ${version}, from GitHub’s release page. Station checks that it is exactly what GitHub published.`}</li>
      <li>
        It stays in Station’s own folder on {stationName}. If you install one
        yourself, Station uses yours.
      </li>
      <li>A newer one comes with an update of Station.</li>
      <li>
        It goes when Station’s folder is removed. The sign-in stays in GitHub’s
        own place on {stationName}. To remove the sign-in too, sign out here
        first.
      </li>
    </ul>
  );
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
  const tool = useGitHubToolSetup({ authority, stationName, onReady });
  const [showDetails, setShowDetails] = useState(false);
  const detailsId = useId();
  if (tool.state === 'none') return fallback;
  if (tool.state !== 'missing') return <SkeletonBlock />;
  return (
    <section className="github-tool" aria-label={title}>
      <h4 className="github-tool__title">{title}</h4>
      <p className="github-tool__line">
        Station gets GitHub’s own tool, then you sign in.
      </p>
      <div className="github-tool__actions">
        <Button
          variant="primary"
          pending={tool.isFetching}
          onClick={tool.fetch}
        >
          {tool.isFetching ? 'Getting it…' : tool.label}
        </Button>
        {tool.received !== undefined ? (
          <Button pending={tool.isStopping} onClick={tool.stop}>
            Stop
          </Button>
        ) : null}
      </div>
      <div className="github-tool__place">
        {tool.received !== undefined ? (
          <GitHubToolBar tool={tool} />
        ) : tool.notice ? null : (
          <>
            <p className="github-tool__line">{sizeWords(tool.bytes)}</p>
            <DisclosureToggle
              expanded={showDetails}
              onToggle={() => setShowDetails((value) => !value)}
              controls={detailsId}
            >
              Details
            </DisclosureToggle>
            {showDetails ? (
              <GitHubToolDetails
                id={detailsId}
                version={tool.version}
                stationName={stationName}
              />
            ) : null}
          </>
        )}
        <AttachedNotice notice={tool.notice} />
      </div>
    </section>
  );
}
