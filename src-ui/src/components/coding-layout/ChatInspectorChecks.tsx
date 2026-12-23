import {
  type ConversationPullRequestLinkObservation,
  linkedPullRequestChecks,
  linkedPullRequestVisualState,
  pullRequestWording,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import { useState } from 'react';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { ExternalLinkGlyph } from '../icons/Glyph';
import { LinkedPullRequestMark } from '../pull-requests/LinkedPullRequestMark';
import { humanise } from '../pull-requests/pull-request-chips';
import {
  linkKey,
  useConversationPullRequestLinks,
} from '../pull-requests/useConversationPullRequestLinks';
import { ErrorState, SkeletonBlock } from '../state';

function ChangeRow({ link }: { link: ConversationPullRequestLinkObservation }) {
  const { noun, reference } = pullRequestWording(link);
  const status = link.status.state === 'current' ? link.status : undefined;
  const checks = linkedPullRequestChecks(link);
  const identity = `${link.host}/${link.repository.owner}/${link.repository.name}`;
  const url = status?.url;
  const title = (
    <>
      <LinkedPullRequestMark link={link} />
      <span>{status?.title || identity}</span>
    </>
  );
  return (
    <li>
      {url && /^https?:\/\//i.test(url) ? (
        <a
          title={identity}
          href={url}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open ${noun} ${reference} · ${status?.title ?? identity} · ${identity}`}
        >
          {title}
          <ExternalLinkGlyph />
        </a>
      ) : (
        <div className="chat-inspector__unlinked">
          <span className="sr-only">{reference}</span>
          {title}
        </div>
      )}
      {status ? (
        <>
          <span className="chat-inspector__repository">{identity}</span>
          <div className="chat-inspector__ci">
            <span data-checks={checks}>
              {humanise(linkedPullRequestVisualState(link))}
              {checks && ` · CI ${checks.replaceAll('-', ' ')}`}
            </span>
            {status.changedFiles !== undefined &&
              status.additions !== undefined &&
              status.deletions !== undefined && (
                <span>
                  {status.changedFiles}{' '}
                  {status.changedFiles === 1 ? 'file' : 'files'} +
                  {status.additions} −{status.deletions}
                </span>
              )}
          </div>
        </>
      ) : (
        <span>Status unavailable</span>
      )}
    </li>
  );
}

export function ChatInspectorChecks({
  conversationId,
  label,
}: {
  conversationId: string;
  label: string;
}) {
  const { links } = useConversationPullRequestLinks(conversationId);
  const [expanded, setExpanded] = useState(false);
  const rows = links.data?.links ?? [];
  if (!conversationId || (!links.isLoading && !links.isError && !rows.length))
    return null;
  return (
    <section aria-label={label}>
      <h3>{label}</h3>
      {links.isLoading ? (
        <SkeletonBlock count={1} label="Loading checks" />
      ) : links.isError ? (
        <ErrorState
          variant="compact"
          title="Couldn’t read checks"
          action={<Button onClick={() => void links.refetch()}>Retry</Button>}
        />
      ) : (
        <>
          <ul className="chat-inspector__changes">
            {(expanded ? rows : rows.slice(0, 2)).map((link) => (
              <ChangeRow key={linkKey(link)} link={link} />
            ))}
          </ul>
          {rows.length > 2 && (
            <DisclosureToggle
              expanded={expanded}
              onToggle={() => setExpanded(!expanded)}
            >
              {expanded ? 'Show fewer' : `Show ${rows.length - 2} more`}
            </DisclosureToggle>
          )}
        </>
      )}
    </section>
  );
}
