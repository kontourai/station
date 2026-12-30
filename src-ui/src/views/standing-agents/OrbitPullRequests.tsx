import {
  type ConversationPullRequestLinkObservation,
  type LinkedPullRequestSnapshot,
  linkedPullRequestChecks,
  linkedPullRequestMatches,
  linkedPullRequestVisualState,
  pullRequestListWording,
  pullRequestWording,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  type PullRequestFeedbackByPullRequest,
  pullRequestFeedbackKey,
} from '@kontourai/station-contracts/pull-request-feedback';
import type { SemanticTone } from '@kontourai/ui/react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { LinkedPullRequestMark } from '../../components/pull-requests/LinkedPullRequestMark';
import { useConversationPullRequestLinks } from '../../components/pull-requests/useConversationPullRequestLinks';
import { usePullRequestFeedbackByPullRequest } from '../../components/pull-requests/usePullRequestFeedback';
import { StatusSummary } from '../../components/StatusSummary';
import {
  Empty,
  HeldReadNote,
  ReadFailure,
  SkeletonList,
  useRetainedReadFailure,
} from '../../components/state';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useLinkedPullRequestsPreview } from '../../hooks/useLinkedPullRequestsPreview';

/** Rows shown before the rest fold behind "More pull requests". */
const VISIBLE = 3;
/** Check names a draft lists before it counts the rest. */
const DRAFTED_CHECKS = 8;
/** Check names a row lists before it counts the rest. */
const SHOWN_CHECKS = 3;

type Link = ConversationPullRequestLinkObservation;
type Fact = { label: string; tone: SemanticTone };
type Row = {
  key: string;
  link: Link;
  sources: Link['source'][];
  status?: LinkedPullRequestSnapshot;
  open: boolean;
  failing: boolean;
  facts: Fact[];
};

// The words a session's Details uses for the same provenance.
const SOURCE: Record<Link['source'], string> = {
  explicit: 'linked',
  'branch-derived': "from this Task's branch",
  'task-declared': 'from a Task',
};

/** What Station observed, most urgent first. The first is the row's badge. */
function observedFacts(link: Link, failing: boolean): Fact[] {
  const state = linkedPullRequestVisualState(link);
  if (link.status.state !== 'current' || state === 'unknown')
    return [{ label: 'Status unavailable', tone: 'neutral' }];
  if (state === 'merged') return [{ label: 'Merged', tone: 'neutral' }];
  if (state === 'closed') return [{ label: 'Closed', tone: 'neutral' }];
  const status = link.status;
  const checks = linkedPullRequestChecks(link);
  const conflicting = status.mergeability === 'conflicting';
  const review = status.reviewDecision;
  const facts: (Fact | false)[] = [
    checks === 'failing' && { label: 'Checks failing', tone: 'negative' },
    conflicting && { label: 'Conflicts with base', tone: 'negative' },
    // Failing by the shared rule with neither of the above: a recent removal.
    failing &&
      checks !== 'failing' &&
      !conflicting && { label: 'Removed from merge queue', tone: 'negative' },
    checks === 'awaiting-approval' && {
      label: 'Checks need approval',
      tone: 'caution',
    },
    review === 'changes_requested' && {
      label: 'Changes requested',
      tone: 'caution',
    },
    state === 'draft' && { label: 'Draft', tone: 'neutral' },
    checks === 'pending' && { label: 'Checks pending', tone: 'active' },
    review === 'review_required' && {
      label: 'Review required',
      tone: 'caution',
    },
    checks === 'passing' && { label: 'Checks passing', tone: 'positive' },
    review === 'approved' && { label: 'Approved', tone: 'positive' },
  ];
  const observed = facts.filter((fact): fact is Fact => !!fact);
  return observed.length ? observed : [{ label: 'Open', tone: 'neutral' }];
}

/**
 * One row per pull request (a pull request linked and also found on a branch
 * is one), failures first, then other open ones, then unread, then settled.
 * Server order holds within a group.
 */
function rowsOf(links: readonly Link[], now: number): Row[] {
  const rows = new Map<string, Row>();
  for (const link of links) {
    const key = pullRequestFeedbackKey(link);
    const seen = rows.get(key);
    if (seen) {
      if (!seen.sources.includes(link.source)) seen.sources.push(link.source);
      continue;
    }
    const status = link.status.state === 'current' ? link.status : undefined;
    const failing =
      !!status && linkedPullRequestMatches(status, 'failing', now);
    rows.set(key, {
      key,
      link,
      sources: [link.source],
      status,
      open: status?.pullRequestState.toUpperCase() === 'OPEN',
      failing,
      facts: observedFacts(link, failing),
    });
  }
  const rank = (row: Row) =>
    row.failing ? 0 : row.open ? 1 : row.status ? 3 : 2;
  return [...rows.values()].sort((a, b) => rank(a) - rank(b));
}

/**
 * Forge text on one short line: a branch or check name is someone else's
 * words, and never adds a line of its own to the draft.
 */
const oneLine = (value: string) =>
  value.replace(/\s+/g, ' ').trim().slice(0, 120);

/**
 * The failing checks Station holds for this exact head. They come from the
 * agent feedback read, so they are absent while that preview is off, the
 * reader may not read the owning chat, or the head has moved since.
 */
function failingCheckNames(
  row: Row,
  sent: PullRequestFeedbackByPullRequest['sentChecks'],
): string[] {
  if (!sent || linkedPullRequestChecks(row.link) !== 'failing') return [];
  if (row.status?.head && row.status.head !== sent.headSha) return [];
  return [...new Set(sent.checks.map((check) => oneLine(check.name)))].filter(
    Boolean,
  );
}

/** "a, b, and 4 more": the first `most` names, then how many are left. */
function named(names: string[], most: number) {
  const more = names.length - most;
  return `${names.slice(0, most).join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

/** The pull request as a draft names it: repository, number, host, head. */
function subject(row: Row, head: string | undefined) {
  const { link, status } = row;
  const branch = status?.sourceBranch && oneLine(status.sourceBranch);
  const at = [head && `head ${oneLine(head)}`, branch && `branch ${branch}`]
    .filter(Boolean)
    .join(' on ');
  const repository = oneLine(
    `${link.repository.owner}/${link.repository.name}`,
  );
  const wording = pullRequestWording({ ...link, ref: oneLine(link.ref) });
  return `${wording.noun} ${repository} ${wording.reference} (${oneLine(link.host)})${at ? `, ${at}` : ''}`;
}

function failureDraft(row: Row, names: string[], head: string | undefined) {
  const observed = row.facts
    .filter((fact) => fact.tone === 'negative')
    .map((fact) => fact.label.toLowerCase())
    .join(', ');
  return [
    `Investigate the failure on ${subject(row, head)}.`,
    `Station observed at ${oneLine(row.link.observedAt)}: ${observed}.`,
    names.length
      ? `Failing checks for this head: ${named(names, DRAFTED_CHECKS)}.`
      : linkedPullRequestChecks(row.link) === 'failing'
        ? 'Station does not have the names of the failing checks, so list them first.'
        : undefined,
    'Find the cause and propose a fix.',
  ]
    .filter(Boolean)
    .join('\n');
}

function Entry({
  row,
  visual,
  sent,
  onDraft,
}: {
  row: Row;
  visual: boolean;
  sent?: PullRequestFeedbackByPullRequest['sentChecks'];
  onDraft: (text: string) => void;
}) {
  const { link, status, facts } = row;
  const repository = `${link.repository.owner}/${link.repository.name}`;
  const reference = `${repository} ${pullRequestWording(link).reference}`;
  const names = failingCheckNames(row, sent);
  // Only a head the named checks were read for stands in for a missing one.
  const head = status?.head ?? (names.length ? sent?.headSha : undefined);
  const review = status?.reviewDecision === 'review_required';
  const action = row.failing
    ? {
        label: 'Investigate failure',
        text: () => failureDraft(row, names, head),
      }
    : row.open
      ? review
        ? {
            label: 'Review changes',
            text: () =>
              `Review ${subject(row, head)}. List what should block approval, most serious first.`,
          }
        : {
            label: 'Summarize changes',
            text: () =>
              `Summarize the changes in ${subject(row, head)}: what changed, why, and anything risky.`,
          }
      : undefined;
  const observed = Date.parse(link.observedAt);
  const detail = [
    ...facts.slice(1).map((fact) => fact.label.toLowerCase()),
    head && `head ${head.slice(0, 7)}`,
  ].filter(Boolean);
  return (
    <li className="orbit-panel-item content-stack">
      <StatusSummary
        compact
        title={
          <>
            {visual && <LinkedPullRequestMark link={link} />}
            {visual && ' '}
            <bdi>{status?.title ?? reference}</bdi>
          </>
        }
        badge={facts[0]}
        checkedAt={Number.isNaN(observed) ? null : observed}
        action={
          action && (
            <Button
              size="sm"
              aria-label={`${action.label} for ${reference}`}
              onClick={() => onDraft(action.text())}
            >
              {action.label}
            </Button>
          )
        }
      />
      <p className="orbit-panel-meta">
        {link.host}/{reference}
        {' · '}
        {row.sources.map((source) => SOURCE[source]).join(', ')}
      </p>
      {detail.length > 0 && (
        <p className="orbit-panel-meta">{detail.join(' · ')}</p>
      )}
      {link.status.state !== 'current' && (
        <p className="orbit-panel-meta">{link.status.reason}</p>
      )}
      {names.length > 0 && (
        <p className="orbit-panel-meta">
          Failing: {named(names, SHOWN_CHECKS)}
        </p>
      )}
    </li>
  );
}

/**
 * A failing row also reads which checks failed. That read is the agent
 * feedback one, behind its own preview and the host's capability, so it
 * stays off (and the draft says the names are unknown) wherever those are.
 */
function FailingEntry(props: Parameters<typeof Entry>[0]) {
  const feedback = usePullRequestFeedbackByPullRequest(props.row.link);
  return <Entry {...props} sent={feedback.data?.sentChecks} />;
}

/**
 * The pull requests linked to an Orbit's home chat, failures first. A row's
 * button only drafts a message for the person to read and send; nothing here
 * sends, and every read is the chat's own scoped one.
 */
export function OrbitPullRequests({
  conversationId,
  onDraft,
}: {
  conversationId: string;
  onDraft: (text: string) => void;
}) {
  const { links, canWrite } = useConversationPullRequestLinks(conversationId);
  // A refresh that fails keeps the rows it had and says how old they are.
  const failure = useRetainedReadFailure(links, { held: true });
  const refresh = () => void links.refetch();
  const visual = useLinkedPullRequestsPreview();
  const now = useCoarseNow();
  const listId = useId();
  const [all, setAll] = useState(false);
  const observed = links.data?.links;
  const rows = useMemo(() => rowsOf(observed ?? [], now), [observed, now]);
  const folded = rows.slice(VISIBLE);
  const foldedFailing = folded.filter((row) => row.failing).length;
  const list = pullRequestListWording(observed ?? []);

  let body: ReactNode;
  if (links.data) {
    body =
      rows.length === 0 ? (
        <Empty variant="compact" label="No pull requests linked to this chat" />
      ) : (
        <>
          <ul id={listId} className="content-stack">
            {(all ? rows : rows.slice(0, VISIBLE)).map((row) => {
              const Item = row.failing ? FailingEntry : Entry;
              return (
                <Item
                  key={row.key}
                  row={row}
                  visual={visual}
                  onDraft={onDraft}
                />
              );
            })}
          </ul>
          {folded.length > 0 && (
            <DisclosureToggle
              expanded={all}
              onToggle={() => setAll((value) => !value)}
              controls={listId}
            >
              More {list.plural} · {folded.length}
              {foldedFailing > 0 && `, ${foldedFailing} failing`}
            </DisclosureToggle>
          )}
        </>
      );
  } else if (failure) {
    body = (
      <ReadFailure thing="pull requests" failure={failure} onRetry={refresh} />
    );
  } else if (links.fetchStatus === 'fetching') {
    body = <SkeletonList count={1} label={`Reading ${list.plural}`} />;
  } else {
    // No read is running and none can start: the connection is not current.
    body = (
      <Empty variant="compact" label="Pull requests can’t be read right now" />
    );
  }

  return (
    <div className="content-stack">
      <div className="orbit-panel-line">
        <h3>{list.heading}</h3>
        {links.data && (
          <HeldReadNote
            since={links.dataUpdatedAt}
            failed={!!failure}
            retrying={failure?.retrying ?? false}
            onRefresh={failure?.retryable ? refresh : undefined}
          />
        )}
        {links.data && !failure && (
          <Button
            variant="ghost"
            disabled={links.fetchStatus !== 'idle' || !canWrite}
            onClick={refresh}
          >
            Refresh
          </Button>
        )}
      </div>
      {body}
    </div>
  );
}
