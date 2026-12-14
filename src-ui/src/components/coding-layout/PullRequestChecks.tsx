import type { PullRequestFeedbackByPullRequest } from '@kontourai/station-contracts/pull-request-feedback';
import type {
  PullRequestCheck,
  PullRequestCheckState,
  PullRequestChecksObservation,
} from '@kontourai/station-contracts/pull-request-provider';
import {
  getPullRequestCheckDetails,
  type PullRequestReviewTarget,
} from '@kontourai/station-sdk/pull-request-review';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { openExternalLink } from '../../platform/openExternalLink';
import { plural } from '../../utils/plural';
import { Button } from '../Button';
import { IconButton } from '../IconButton';
import {
  ArrowRightGlyph,
  CheckGlyph,
  ExternalLinkGlyph,
  MessageGlyph,
} from '../icons/Glyph';
import type { PullRequestChipTone } from '../pull-requests/pull-request-chips';
import { RelativeTime } from '../pull-requests/RelativeTime';

type CheckSource = { target: PullRequestReviewTarget; headSha: string };
type DisplayState =
  | PullRequestCheckState
  | 'blocked'
  | 'approval'
  | 'superseded';
function displayState(check: PullRequestCheck): DisplayState {
  if (check.superseded) return 'superseded';
  if (check.approvalRequired) return 'approval';
  if (check.blockedBy?.length) return 'blocked';
  return check.state;
}
export const checkLabel = (check: PullRequestCheck) =>
  CHECK_STATE_LABEL[displayState(check)];

const CHECK_STATE_LABEL: Record<DisplayState, string> = {
  approval: 'Needs approval',
  blocked: 'Blocked',
  superseded: 'Superseded',
  failure: 'Failed',
  pending: 'Pending',
  cancelled: 'Canceled',
  success: 'Passed',
  neutral: 'Neutral',
  skipped: 'Skipped',
};
/** Failures first: the reader's next action is there. */
const CHECK_STATE_ORDER: DisplayState[] = [
  'failure',
  'approval',
  'pending',
  'blocked',
  'cancelled',
  'success',
  'neutral',
  'skipped',
  'superseded',
];

const ATTENTION_STATES = new Set<DisplayState>([
  'failure',
  'approval',
  'pending',
  'blocked',
  'cancelled',
]);

const CHECK_STATE_TONE: Record<DisplayState, PullRequestChipTone> = {
  approval: 'pending',
  blocked: 'pending',
  superseded: 'neutral',
  failure: 'failure',
  pending: 'pending',
  cancelled: 'neutral',
  success: 'success',
  neutral: 'neutral',
  skipped: 'neutral',
};

/** "passed", "passed or skipped", "passed, neutral or skipped". */
const listWords = (words: readonly string[]) =>
  words.length <= 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;

/**
 * A native disclosure's summary with a visible caret: `display: flex` on a
 * summary drops the browser's marker, so the affordance is drawn here and
 * turns when the details opens (CSS). Expanded state stays native.
 */
export function DisclosureSummary({ children }: { children: React.ReactNode }) {
  return (
    <summary className="pull-request-review__summary">
      <ArrowRightGlyph className="pull-request-review__caret" />
      <span>{children}</span>
    </summary>
  );
}

/** One check's identity for "which one was just added". */
export const checkKey = (check: PullRequestCheck) =>
  `${check.group ?? ''}:${check.name}:${check.url ?? ''}`;

/** Failing checks the agent was told about, on the head this panel shows. */
type SentChecks = NonNullable<PullRequestFeedbackByPullRequest['sentChecks']>;

/**
 * When a failing check was sent to the agent: matched by its link, else by
 * the "workflow / job" name agent feedback gives it.
 */
function sentAt(
  check: PullRequestCheck,
  sent: SentChecks | undefined,
): string | undefined {
  if (!sent || check.state !== 'failure') return undefined;
  const name = check.group ? `${check.group} / ${check.name}` : check.name;
  return (
    (check.url && sent.checks.find((entry) => entry.url === check.url)) ||
    sent.checks.find((entry) => entry.name === name)
  )?.at;
}

function JobLog({ source, jobId }: { source: CheckSource; jobId: string }) {
  const scope = useHostRequestAuthorityScope();
  const [page, setPage] = useState(0);
  const { target, headSha } = source;
  const query = useQuery({
    queryKey: [
      'pull-request-job',
      scope?.apiBase,
      scope?.authorityKey,
      target,
      headSha,
      jobId,
      page,
    ],
    queryFn: ({ signal }) =>
      getPullRequestCheckDetails(
        scope!.apiBase,
        target,
        { headSha, jobId, page },
        { requestScope: scope!, signal },
      ),
    enabled: !!scope?.isCurrent(),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (!scope?.isCurrent()) return null;
  const data = query.data;
  if (query.isPending) return <p role="status">Reading job…</p>;
  return (
    <div className="pull-request-review__job">
      {data?.needs?.length ? <p>Depends on {data.needs.join(', ')}</p> : null}
      {data?.failedSteps.length ? (
        <p>Failed steps · {data.failedSteps.join(', ')}</p>
      ) : null}
      {data?.log ? (
        <pre>{data.log}</pre>
      ) : (
        <p>Log unavailable. Open the check on GitHub.</p>
      )}
      {data?.earlier && (
        <Button onClick={() => setPage(page + 1)}>Earlier output</Button>
      )}
      {page > 0 && (
        <Button onClick={() => setPage(page - 1)}>Later output</Button>
      )}
    </div>
  );
}

function CheckDetails({
  check,
  source,
}: {
  check: PullRequestCheck;
  source?: CheckSource;
}) {
  const [open, setOpen] = useState(false);
  if (!check.excerpt && !(source && check.jobId)) return null;
  return (
    <details
      className="pull-request-review__details"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <DisclosureSummary>Details</DisclosureSummary>
      {check.excerpt && <p>{check.excerpt}</p>}
      {open && source && check.jobId && (
        <JobLog source={source} jobId={check.jobId} />
      )}
    </details>
  );
}

function CheckList({
  checks,
  source,
  onAddToChat,
  justAdded,
  sent,
}: {
  checks: readonly PullRequestCheck[];
  onAddToChat?: (check: PullRequestCheck) => void;
  /** The check whose add was just pressed: its icon shows a check mark. */
  justAdded?: string | null;
  sent?: SentChecks;
  source?: CheckSource;
}) {
  const [limit, setLimit] = useState(40);
  const now = useCoarseNow();
  if (checks.length === 0) return null;
  return (
    <ul className="pull-request-review__checks">
      {checks.slice(0, limit).map((check, index) => (
        <li
          // Names repeat across workflows; position disambiguates.
          key={check.jobId ?? `${checkKey(check)}:${index}`}
          data-check-state={displayState(check)}
        >
          <span
            className={`pull-request-review__check-state pull-request-review__check-state--${displayState(check)}`}
          >
            <span
              className="pull-request-review__check-dot"
              aria-hidden="true"
            />
            {checkLabel(check)}
          </span>
          <span className="pull-request-review__check-name">
            {check.name}
            {check.required && (
              <span className="pull-request-review__muted"> · Required</span>
            )}
            {check.blockedBy?.length ? (
              <span> · Waiting on {check.blockedBy.join(', ')}</span>
            ) : null}
            {check.group ? (
              <span className="pull-request-review__muted">
                {' '}
                · {check.group}
              </span>
            ) : null}
          </span>
          <span className="pull-request-review__check-tools">
            {sentAt(check, sent) ? (
              <span className="pull-request-review__sent-time">
                Sent <RelativeTime iso={sentAt(check, sent)!} now={now} />
              </span>
            ) : null}
            {onAddToChat ? (
              <IconButton
                className="pull-request-review__icon pull-request-review__check-tool"
                aria-label={`Add ${check.name} to chat`}
                title={justAdded === checkKey(check) ? 'Added' : 'Add to chat'}
                data-added={justAdded === checkKey(check) ? 'true' : undefined}
                onClick={() => onAddToChat(check)}
              >
                {justAdded === checkKey(check) ? (
                  <CheckGlyph />
                ) : (
                  <MessageGlyph />
                )}
              </IconButton>
            ) : null}
            {check.url ? (
              <IconButton
                className="pull-request-review__icon pull-request-review__check-tool"
                aria-label={`Open ${check.name} details`}
                title={`Open ${check.name} details`}
                onClick={() => void openExternalLink(check.url!)}
              >
                <ExternalLinkGlyph />
              </IconButton>
            ) : null}
          </span>
          <CheckDetails source={source} check={check} />
        </li>
      ))}
      {checks.length > limit && (
        <li>
          <Button onClick={() => setLimit((n) => n + 40)}>
            Show more checks ({checks.length - limit} remaining)
          </Button>
        </li>
      )}
    </ul>
  );
}

/**
 * The checks for the observed head. Counts come from the list itself, and
 * each state is written in words, not colour alone. Absent means this
 * server did not observe checks, which is said as such.
 */
export function PullRequestChecks({
  checks,
  source,
  siteName,
  onAddToChat,
  justAdded,
  sent,
}: {
  checks: PullRequestChecksObservation | undefined;
  siteName: string;
  onAddToChat?: (check: PullRequestCheck) => void;
  justAdded?: string | null;
  sent?: SentChecks;
  source?: CheckSource;
}) {
  if (!checks)
    return <p className="pull-request-review__muted">Checks not reported</p>;
  if (checks.state === 'unavailable')
    return <p className="pull-request-review__muted">{checks.reason}</p>;
  if (checks.checks.length === 0 && !checks.partial)
    return <p className="pull-request-review__muted">No checks</p>;
  const counts = CHECK_STATE_ORDER.map(
    (state) =>
      [
        state,
        checks.checks.filter((c) => displayState(c) === state).length,
      ] as const,
  ).filter(([, count]) => count > 0);
  const sorted = [...checks.checks].sort(
    (a, b) =>
      CHECK_STATE_ORDER.indexOf(displayState(a)) -
        CHECK_STATE_ORDER.indexOf(displayState(b)) ||
      Number(!!b.required) - Number(!!a.required),
  );
  // What needs the reader stays open; settled checks fold away, counted.
  const needsAttention = sorted.filter((check) =>
    ATTENTION_STATES.has(displayState(check)),
  );
  const settled = sorted.filter(
    (check) => !ATTENTION_STATES.has(displayState(check)),
  );
  const allPassed =
    counts.length === 1 && counts[0][0] === 'success' && !checks.partial;
  // The disclosure names only the states it holds: "passed", or "passed or
  // skipped", never a list of states that are not there.
  const settledStates = counts
    .filter(([state]) => !ATTENTION_STATES.has(state))
    .map(([state]) => CHECK_STATE_LABEL[state].toLowerCase());
  return (
    <>
      <p className="pull-request-review__checks-summary">
        {allPassed ? (
          <span
            className="pull-request-review__count"
            data-tone="success"
          >{`${plural(settled.length, 'check')} passed`}</span>
        ) : (
          counts.map(([state, count]) => (
            <span
              key={state}
              className="pull-request-review__count"
              data-tone={CHECK_STATE_TONE[state]}
            >
              {count} {CHECK_STATE_LABEL[state].toLowerCase()}
            </span>
          ))
        )}
        {checks.partial && (
          <span className="pull-request-review__muted">
            Some checks are missing. See {siteName}
          </span>
        )}
      </p>
      <CheckList
        source={source}
        checks={needsAttention}
        onAddToChat={onAddToChat}
        justAdded={justAdded}
        sent={sent}
      />
      {settled.length > 0 && (
        <details className="pull-request-review__settled">
          <DisclosureSummary>
            {needsAttention.length === 0 ? 'Show' : 'Show the other'}{' '}
            {settled.length} {listWords(settledStates)}{' '}
            {plural(settled.length, 'check').replace(/^\d+ /, '')}
          </DisclosureSummary>
          <CheckList
            source={source}
            checks={settled}
            onAddToChat={onAddToChat}
            justAdded={justAdded}
          />
        </details>
      )}
    </>
  );
}
