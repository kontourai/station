import type {
  AttentionItem,
  TaskWaitingAttentionItem,
} from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { getLatestTurnDigest } from '@kontourai/station-sdk/session-digest';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { AttentionCard } from '../../components/attention/AttentionCard';
import { PluginProposalAttentionActions } from '../../components/attention/PluginProposalAttentionActions';
import { SessionFailureFacts } from '../../components/attention/SessionFailureFacts';
import { Button } from '../../components/Button';
import {
  finishedAt,
  finishedResult,
  finishedThread,
} from '../../components/needs/finished-result';
import type { NeedsYouEntry } from '../../components/notifications/inbox-lists';
import type { useInboxUpdateCompletion } from '../../components/notifications/inbox-updates';
import type { InboxContextPart } from '../../components/notifications/inboxContext';
import { InboxContextLine } from '../../components/notifications/inboxContext';
import type { RowMenuItem } from '../../components/notifications/RowMenu';
import { useNotificationOpen } from '../../components/notifications/useNotificationOpen';
import { useNavigation } from '../../contexts/NavigationContext';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { explainSessionFailure } from '../../utils/attention';
import { navigateToAttentionTarget } from '../../utils/attentionOpen';
import {
  formatNotificationTime,
  notificationSessionTitle,
} from '../../utils/notifications';
import { absoluteTime } from '../../utils/relativeTime';
import { OutcomeCells } from '../../views/schedule/OutcomeStrip';

type Authority = NonNullable<AttentionInboxController['authority']>;

export type DetailEntry =
  | NeedsYouEntry
  | { kind: 'finished'; item: Notification };

/** The selected entry whole: a head, a body that scrolls, and its buttons. */
function Frame({
  title,
  meta,
  at,
  children,
  actions,
}: {
  title: string;
  meta?: ReactNode;
  at?: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <>
      <header className="inbox-detail__head">
        <h3>{title}</h3>
        <div className="inbox-detail__meta">
          {meta}
          {at && (
            <time dateTime={at} title={absoluteTime(Date.parse(at))}>
              {formatNotificationTime(at)}
            </time>
          )}
        </div>
      </header>
      {/* Scrolls by itself, so the buttons stay in reach under a long text. */}
      <div className="inbox-detail__body" tabIndex={-1}>
        {children}
      </div>
      {actions && <footer className="inbox-detail__actions">{actions}</footer>}
    </>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="inbox-detail__fact">
      <h4>{name}</h4>
      {children}
    </section>
  );
}

export function InboxDetail({
  entryKey,
  entry,
  authority,
  completion,
  context,
  pendingPairingCount,
  focused,
  receipt,
  requestMenu,
  unsentRow,
  ownStepRow,
}: {
  entryKey: string;
  entry: DetailEntry;
  authority: Authority;
  completion: ReturnType<typeof useInboxUpdateCompletion>;
  context: readonly InboxContextPart[];
  pendingPairingCount: number;
  focused: boolean;
  /** What was decided about the request, or that it is over. */
  receipt?: string;
  requestMenu: readonly RowMenuItem[];
  /** The page's own rows for kinds whose controls live on the row. */
  unsentRow: ReactNode;
  ownStepRow: ReactNode;
}) {
  // Everything below belongs to one entry: a new key starts it afresh, so
  // nothing one entry has gathered can be taken for another's.
  return (
    <section
      key={entryKey}
      className="inbox-detail inbox-page__card"
      aria-label="Selected entry"
      data-kind={entry.kind}
    >
      {entry.kind === 'request' ? (
        <div className="inbox-detail__body">
          <AttentionCard
            item={entry.item}
            context={context}
            pendingPairingCount={pendingPairingCount}
            proposalActions={PluginProposalAttentionActions}
            focused={focused}
            confirmedDecision={receipt}
            menuItems={requestMenu}
          />
        </div>
      ) : entry.kind === 'finished' ? (
        <Finished
          notification={entry.item}
          authority={authority}
          context={context}
        />
      ) : entry.kind === 'automation' ? (
        <Automation job={entry.job} />
      ) : entry.kind === 'unsent' ? (
        <Frame title="This message was not sent">
          <p className="inbox-detail__text">{entry.message.text}</p>
          <ul className="needs-list">{unsentRow}</ul>
        </Frame>
      ) : entry.update.kind === 'attention' &&
        (entry.update.item.kind === 'session-failed' ||
          entry.update.item.kind === 'needs_input') ? (
        <Stopped
          item={entry.update.item}
          context={context}
          onMarkDone={
            completion.eligible(entry.update)
              ? () => completion.offer([entry.update])
              : undefined
          }
        />
      ) : entry.update.kind === 'attention' &&
        entry.update.item.kind === 'task-waiting' ? (
        <WaitingTask item={entry.update.item} context={context} />
      ) : (
        <div className="inbox-detail__body">{ownStepRow}</div>
      )}
    </section>
  );
}

function Stopped({
  item,
  context,
  onMarkDone,
}: {
  item: AttentionItem;
  context: readonly InboxContextPart[];
  onMarkDone?: () => void;
}) {
  const failure =
    item.kind === 'session-failed' ? explainSessionFailure(item) : undefined;
  const href = 'openHref' in item ? item.openHref : undefined;
  return (
    <Frame
      title={item.title}
      at={item.updatedAt}
      meta={<InboxContextLine parts={context} />}
      actions={
        <>
          {onMarkDone && (
            <Button variant="secondary" onClick={onMarkDone}>
              Mark done
            </Button>
          )}
          {href && (
            <Button
              variant="primary"
              onClick={() => navigateToAttentionTarget(href)}
            >
              {failure ? 'Open chat' : 'Continue'}
            </Button>
          )}
        </>
      }
    >
      <Fact name="What happened">
        <p>{failure?.cause ?? item.body}</p>
        {item.kind === 'session-failed' && (
          <SessionFailureFacts item={item} className="inbox-detail__note" />
        )}
      </Fact>
      <Fact name="What is kept">
        <p>The chat, with your messages and everything it did until then.</p>
      </Fact>
      {failure?.details && (
        <Fact name="What the engine said">
          <pre className="inbox-detail__raw">{failure.details}</pre>
        </Fact>
      )}
    </Frame>
  );
}

function WaitingTask({
  item,
  context,
}: {
  item: TaskWaitingAttentionItem;
  context: readonly InboxContextPart[];
}) {
  return (
    <Frame
      title={item.title}
      at={item.updatedAt}
      meta={
        <>
          <span>Task</span>
          <InboxContextLine parts={context} />
        </>
      }
      actions={
        <Button
          variant="primary"
          onClick={() => navigateToAttentionTarget(item.openHref)}
        >
          Open Task
        </Button>
      }
    >
      <Fact name="What it waits for">
        <p>{item.state}</p>
        {item.body && <p>{item.body}</p>}
      </Fact>
    </Frame>
  );
}

function Automation({
  job,
}: {
  job: Extract<NeedsYouEntry, { kind: 'automation' }>['job'];
}) {
  const { navigate } = useNavigation();
  const outcomes = job.recentOutcomes?.outcomes ?? [];
  const failed = outcomes.filter((outcome) => outcome === 'failed').length;
  return (
    <Frame
      title={job.displayName ?? job.name}
      meta={<span>Automation</span>}
      at={job.pausedItself?.at ?? job.lastRun}
      actions={
        <Button
          variant="primary"
          onClick={() =>
            navigate(`/automations/${encodeURIComponent(job.name)}`)
          }
        >
          See why
        </Button>
      }
    >
      <Fact name="What happened">
        <p>
          {job.pausedItself
            ? `It paused itself after ${job.pausedItself.failures} failed runs.`
            : `${job.consecutiveFailures === 1 ? 'Its last run' : `Its last ${job.consecutiveFailures} runs`} failed.`}
        </p>
        {job.pausedItself?.reason && <p>{job.pausedItself.reason}</p>}
      </Fact>
      {outcomes.length > 0 && (
        <Fact name="Recent runs">
          <OutcomeCells
            outcomes={outcomes}
            label={`${failed} of the last ${outcomes.length} runs failed`}
          />
        </Fact>
      )}
      <Fact name="Last time it worked">
        <p>
          {job.lastSuccessAt
            ? absoluteTime(Date.parse(job.lastSuccessAt))
            : 'Station has no run on record that worked.'}
        </p>
      </Fact>
    </Frame>
  );
}

function Finished({
  notification,
  authority,
  context,
}: {
  notification: Notification;
  authority: Authority;
  context: readonly InboxContextPart[];
}) {
  const thread = finishedThread(notification);
  const { open, label } = useNotificationOpen(notification, authority);
  const digest = useQuery({
    queryKey: [
      'inbox-finished-digest',
      authority.apiBase,
      authority.authorityKey,
      thread,
    ],
    queryFn: ({ signal }) =>
      getLatestTurnDigest(authority.apiBase, thread ?? '', {
        signal,
        requestScope: authority,
      }),
    enabled: thread !== undefined && authority.isCurrent(),
    staleTime: 60_000,
    retry: false,
  });
  // A newer turn is a different piece of work than the one that finished here.
  const turn =
    digest.data?.turnId === notification.metadata?.turnId
      ? digest.data
      : undefined;
  const files = turn?.files ?? [];
  const more = (turn?.filesTotal ?? files.length) - files.length;
  const result = finishedResult(notification);
  return (
    <Frame
      title={notificationSessionTitle(notification) ?? notification.title}
      at={finishedAt(notification)}
      meta={<InboxContextLine parts={context} />}
      actions={
        open && (
          <Button variant="primary" onClick={open}>
            {label}
          </Button>
        )
      }
    >
      {turn?.request && (
        <Fact name="What you asked">
          <p>{turn.request}</p>
        </Fact>
      )}
      {result && (
        <Fact name="What came of it">
          <p>{result.charAt(0).toUpperCase() + result.slice(1)}</p>
          {files.length > 0 && (
            <ul className="inbox-detail__files">
              {files.map((file) => (
                <li key={file}>{file}</li>
              ))}
              {more > 0 && <li>and {more} more</li>}
            </ul>
          )}
        </Fact>
      )}
      {(turn?.pullRequests?.length ?? 0) > 0 && (
        <Fact name="Pull requests">
          <ul className="inbox-detail__files">
            {turn?.pullRequests?.map(({ host, repository, ref }) => (
              <li key={`${host}/${repository}/${ref}`}>
                {repository} #{ref}
              </li>
            ))}
          </ul>
        </Fact>
      )}
    </Frame>
  );
}
