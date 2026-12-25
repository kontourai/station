import type { ProjectSharedTaskHistory } from '@kontourai/station-contracts/project-shared-task';
import type { ProjectTaskRoomBrowserHistory } from '@kontourai/station-contracts/project-task-room-browser';
import type { ReactNode } from 'react';
import { Button } from '../Button';
import { RoomAvatar } from '../room/RoomAvatar';
import { RoomMessageText } from '../room/RoomMessageText';
import { Empty, ErrorState, SkeletonList } from '../state';
import { Tag } from '../Tag';
import './SharedTaskHistoryList.css';

type HistoryPage = ProjectSharedTaskHistory | ProjectTaskRoomBrowserHistory;
type HistoryRecord = Extract<
  HistoryPage,
  { kind: 'available' }
>['records'][number];

/** Keep the server's record projection and fixed checkpoint; never synthesize messages. */
export function projectTaskHistory<T extends HistoryRecord>(
  pages: readonly (HistoryPage & { records?: readonly T[] })[],
) {
  const checkpoint = pages.find(
    (page) => page.kind === 'available',
  )?.checkpoint;
  const invalid = pages.find((page) => page.kind !== 'available');
  const changedCheckpoint = pages.some(
    (page) =>
      page.kind === 'available' &&
      checkpoint &&
      (page.checkpoint.throughSeq !== checkpoint.throughSeq ||
        page.checkpoint.checkpointDigest !== checkpoint.checkpointDigest ||
        page.checkpoint.retainedAnchorSeq !== checkpoint.retainedAnchorSeq ||
        page.checkpoint.retainedAnchorDigest !==
          checkpoint.retainedAnchorDigest),
  );
  const outcome = changedCheckpoint ? 'stale' : invalid?.kind;
  // A typed non-available page invalidates the window. A request failure is
  // separate: the caller may keep the already admitted rows and retry that page.
  const records = outcome
    ? []
    : [
        ...new Map(
          pages
            .flatMap((page) => (page.kind === 'available' ? page.records : []))
            .map((record) => [record.sequence, record] as const),
        ).values(),
      ].sort((a, b) => a.sequence - b.sequence);
  return { records, outcome };
}

/** Shared history text renders like a room message: Markdown for every author. */
export function SharedTaskHistoryText({ text }: { text: string }) {
  return <RoomMessageText text={text} />;
}

export function SharedTaskHistoryRecord({
  record,
  previous,
  authorLabel = record.actor.label,
  children,
  header,
  attachments,
  actions,
}: {
  record: HistoryRecord;
  previous?: HistoryRecord;
  authorLabel?: string;
  children?: ReactNode;
  header?: ReactNode;
  attachments?: ReactNode;
  actions?: ReactNode;
}) {
  const grouped =
    previous?.body.kind === 'human-message' &&
    previous.actor.kind === record.actor.kind &&
    ('id' in previous.actor
      ? (previous.actor.id ?? previous.actor.label)
      : previous.actor.label) ===
      ('id' in record.actor
        ? (record.actor.id ?? record.actor.label)
        : record.actor.label);
  return (
    <li
      data-chat-message-key={record.sequence}
      className={`task-room-message${grouped ? ' task-room-message--grouped' : ''}`}
    >
      {!grouped && (
        <RoomAvatar name={authorLabel} agent={record.actor.kind === 'agent'} />
      )}
      <article>
        <header>
          {!grouped && (
            <>
              <strong>{authorLabel}</strong>
              {record.actor.kind === 'agent' && <Tag>Agent</Tag>}
            </>
          )}
          {header}
        </header>
        {attachments}
        <div className="task-room-message-content">
          {children ??
            (record.body.kind === 'human-message' && (
              <SharedTaskHistoryText text={record.body.text} />
            ))}
        </div>
        {actions}
      </article>
    </li>
  );
}

// Only shorten anonymous server labels. Grouping still uses the full label,
// and loading another page can only expand a conflicting code.
function participantLabels(records: readonly HistoryRecord[]) {
  const labels = new Map<string, string>();
  const owners = new Map<string, string>();
  for (const { actor } of records) {
    if (actor.kind !== 'human' || 'id' in actor) continue;
    const match = /^Participant ([a-f0-9]{4})[a-f0-9]{8}$/.exec(actor.label);
    if (!match) continue;
    const short = `Participant ${match[1]!.toUpperCase()}`;
    const owner = owners.get(short);
    if (owner && owner !== actor.label) {
      labels.delete(owner);
      continue;
    }
    if (!owner) {
      owners.set(short, actor.label);
      labels.set(actor.label, short);
    }
  }
  return labels;
}

function outcomeText(outcome: string, unreadable: string) {
  switch (outcome) {
    case 'denied':
      return 'History is not shared with this connection.';
    case 'not-found':
      return 'This Task is no longer shared.';
    case 'gap':
      return 'Earlier history is unavailable.';
    case 'stale':
      return 'History changed. Refresh to read the current record.';
    case 'invalid-cursor':
      return 'This history page expired. Refresh to continue.';
    case 'too-large':
      return 'Shared history is too large to display.';
    default:
      return unreadable;
  }
}

export function SharedTaskHistoryList<T extends HistoryRecord>({
  records,
  readable,
  pending,
  failed,
  unreadable = 'Shared history is unavailable.',
  outcome,
  hasEarlier,
  loadingEarlier,
  onLoadEarlier,
  onRetry,
  renderRecord,
  renderList,
  label = 'Shared history records',
  emptyLabel = 'No published messages yet.',
}: {
  records: readonly T[];
  readable: boolean;
  pending?: boolean;
  failed?: boolean;
  /** Says that nothing could be read, and what happens next. */
  unreadable?: string;
  outcome?: string;
  hasEarlier?: boolean;
  loadingEarlier?: boolean;
  onLoadEarlier: () => void;
  onRetry: () => void;
  renderRecord?: (record: T, previous: T | undefined) => ReactNode;
  /**
   * Hands the admitted records and their states to a room list
   * (`RoomConversation`) instead of this plain list. Access and outcome
   * projection stay here.
   */
  renderList?: (list: {
    records: readonly T[];
    label: string;
    pending: boolean;
    status?: ReactNode;
    empty?: ReactNode;
    hasEarlier: boolean;
    loadingEarlier: boolean;
    onLoadEarlier(): void;
  }) => ReactNode;
  label?: string;
  emptyLabel?: string;
}) {
  if (!readable)
    return <p role="status">History is not shared with this connection.</p>;
  if (outcome)
    return (
      <ErrorState
        variant="compact"
        title={outcomeText(outcome, unreadable)}
        action={<Button onClick={onRetry}>Refresh history</Button>}
      />
    );
  const failure = failed ? (
    <ErrorState
      variant="compact"
      title={records.length ? "Couldn't load more history." : unreadable}
      action={<Button onClick={onRetry}>Retry</Button>}
    />
  ) : null;
  if (renderList)
    return renderList({
      records,
      label,
      pending: !!pending,
      status:
        failure ??
        (pending ? (
          <SkeletonList count={2} label="Loading messages" />
        ) : undefined),
      empty:
        !pending && !failed ? (
          <Empty variant="compact" label={emptyLabel} />
        ) : undefined,
      hasEarlier: !!hasEarlier,
      loadingEarlier: !!loadingEarlier,
      onLoadEarlier,
    });
  const labels = renderRecord ? undefined : participantLabels(records);
  return (
    <div
      className="shared-task-history"
      aria-busy={pending || loadingEarlier || undefined}
    >
      {pending && <SkeletonList count={2} label="Loading messages" />}
      {!pending && !failed && !records.length && (
        <Empty variant="compact" label={emptyLabel} />
      )}
      <ol aria-live="polite" aria-label={label}>
        {records.map((record, index) =>
          renderRecord ? (
            renderRecord(record, records[index - 1])
          ) : (
            <SharedTaskHistoryRecord
              key={record.sequence}
              record={record}
              authorLabel={labels?.get(record.actor.label)}
              previous={records[index - 1]}
            />
          ),
        )}
      </ol>
      {failure}
      {hasEarlier && !failed && (
        <Button
          variant="ghost"
          onClick={onLoadEarlier}
          pending={loadingEarlier}
        >
          Load more messages
        </Button>
      )}
    </div>
  );
}
