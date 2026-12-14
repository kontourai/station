import { deriveSessionWorkItemGithubUrl } from '@kontourai/station-contracts/session-inventory';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { useSessionInventoryGroupPage } from '@kontourai/station-sdk/session-inventory';
import { useCallback } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useBrowserSessionReads } from '../../float-over-chat/useBrowserSessionReads';
import { GlobeGlyph, TargetGlyph } from '../icons/Glyph';

interface BrowserThreads {
  projectSlug: string;
  threadIds: readonly (string | undefined)[];
}

export default function ChatRowInventoryMarks({
  threadId,
  issues,
  browser,
}: {
  threadId: string;
  issues: boolean;
  browser?: BrowserThreads;
}) {
  return (
    <>
      {issues && <ChatRowIssues threadId={threadId} />}
      {browser && <ChatRowBrowserTabs {...browser} />}
    </>
  );
}

function ChatRowIssues({ threadId }: { threadId: string }) {
  const scope = useHostRequestAuthorityScope();
  const inventory = useSessionInventoryGroupPage(
    { kind: 'whole-session', sessionId: threadId },
    'work-items',
    undefined,
    { requestScope: scope ?? undefined, enabled: scope?.isCurrent() === true },
  );
  const group = inventory.data?.group;
  const issue = group?.items.find(
    (item) => item.kind === 'station-session-work-item',
  );
  const issueNumber =
    issue && deriveSessionWorkItemGithubUrl(issue)?.split('/').at(-1);
  if (scope?.isCurrent() !== true || !issueNumber) return null;
  const extra = (group?.count?.value ?? 1) - 1;
  const label = `Issue #${issueNumber}${extra > 0 ? ` and ${group?.count?.kind === 'at-least' ? 'at least ' : ''}${extra} more` : ''}`;
  return (
    <span
      className="chat-row__fact"
      role="img"
      aria-label={label}
      title={label}
    >
      <TargetGlyph /> #{issueNumber}
      {extra > 0 && ` +${extra}`}
    </span>
  );
}

function ChatRowBrowserTabs({ projectSlug, threadIds }: BrowserThreads) {
  const scope = useHostRequestAuthorityScope();
  const transport = useCallback<typeof authenticatedFetch>(
    (input, init) =>
      authenticatedFetch(input, { ...init, requestScope: scope ?? undefined }),
    [scope],
  );
  const enabled = scope?.isCurrent() === true;
  const { access, sessions } = useBrowserSessionReads(
    scope?.apiBase ?? '',
    scope?.authorityKey ?? '',
    projectSlug,
    transport,
    enabled,
  );
  const project = access.data;
  if (!enabled || !project || !sessions.isSuccess) return null;
  const count = sessions.data?.list.filter(
    (session) =>
      session.state === 'live' &&
      session.projectSlug === projectSlug &&
      session.projectId === project.projectId &&
      session.principalKey === project.principalKey &&
      session.threadId !== undefined &&
      threadIds.includes(session.threadId),
  ).length;
  if (!count) return null;
  const label = `${count} browser ${count === 1 ? 'tab' : 'tabs'}`;
  return (
    <span
      className="chat-row__fact"
      role="img"
      aria-label={label}
      title={label}
    >
      <GlobeGlyph /> {count}
    </span>
  );
}
