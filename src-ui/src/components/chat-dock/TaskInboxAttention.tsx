import { taskQuestionTarget } from '@kontourai/station-contracts/task-memory';
import { matchesTaskReviewFilter } from '@kontourai/station-contracts/task-review';
import {
  useTaskMemoryQuery,
  useTaskReviewQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { type ComponentProps, useState } from 'react';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useSwipeActions } from '../../hooks/useSwipeActions';
import type { WorkFacts } from '../../views/home/work-facts';
import {
  inboxReviewVersion,
  sameReviewArtifact,
} from '../../views/task-workspace/review/review-types';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { inboxRowActions } from '../inbox-row/inbox-row-actions';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { SnoozeActions } from './ChatDockInboxRows';
import type { InboxGroupListProps } from './InboxGroupList';
import { InboxTaskRow } from './InboxTaskRow';
import './TaskInboxAttention.css';

type Attention = NonNullable<WorkFacts['taskAttention']>;
type TaskRow = ComponentProps<typeof InboxTaskRow>;

export function TaskQuestionsUnavailable() {
  const tasks = useTasksQuery(undefined, { enabled: false });
  return (
    <ErrorState
      variant="compact"
      title="Some Task questions may be missing"
      action={
        <Button
          disabled={tasks.isFetching}
          onClick={() => void tasks.refetch()}
        >
          Try again
        </Button>
      }
    />
  );
}

function Questions({
  item,
  createdAt,
  waits,
  open,
}: {
  item: TaskRow['item'];
  createdAt: string;
  waits?: readonly string[];
  open: NonNullable<InboxGroupListProps['onOpenTaskQuestions']>;
}) {
  const memory = useTaskMemoryQuery(item.id, {
    refetchOnMount: 'always',
    retry: false,
  });
  if (memory.isFetching || memory.isLoading)
    return <SkeletonBlock label="Reading open questions" />;
  if (memory.error || memory.data?.taskId !== item.id)
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t read open questions"
        action={
          <Button onClick={() => void memory.refetch()}>Try again</Button>
        }
      />
    );
  const questions = memory.data.records.filter(
    (record) =>
      record.taskId === item.id &&
      record.kind === 'question' &&
      record.state === 'open' &&
      (!record.automation || waits?.includes(record.automation.waitId)),
  );
  if (!questions.length)
    return <Empty variant="compact" label="There are no open questions" />;
  return (
    <ul className="task-inbox__requests">
      {questions.map((question) => (
        <li key={question.key}>
          <p>{question.text}</p>
          <Button
            variant="primary"
            onClick={() => open(item, taskQuestionTarget(createdAt, question))}
          >
            {question.automation ? 'Review choices' : 'Reply'}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function Reviews({
  item,
  createdAt,
  open,
}: {
  item: TaskRow['item'];
  createdAt: string;
  open: NonNullable<InboxGroupListProps['onOpenTaskReview']>;
}) {
  const review = useTaskReviewQuery(item.id, {
    refetchOnMount: 'always',
    retry: false,
  });
  if (review.isFetching || review.isLoading)
    return <SkeletonBlock label="Reading open reviews" />;
  const data = review.data;
  if (
    review.error ||
    data?.taskId !== item.id ||
    data.taskCreatedAt !== createdAt ||
    data.capabilities?.view === false
  )
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t read open reviews"
        action={
          <Button onClick={() => void review.refetch()}>Try again</Button>
        }
      />
    );
  const links = data.threads.flatMap((thread) => {
    if (
      thread.status !== 'available' ||
      !matchesTaskReviewFilter(thread, 'open')
    )
      return [];
    const artifact = data.items.find(
      (candidate) =>
        candidate.status === 'available' &&
        sameReviewArtifact(thread.artifact, candidate.artifact),
    );
    if (!artifact) return [];
    return [
      <li key={thread.threadId}>
        <p>{thread.openingEvent.body}</p>
        <Button
          variant="primary"
          onClick={() =>
            open(item, {
              reviewKind: artifact.kind,
              reviewItem: artifact.id,
              inboxReview: inboxReviewVersion(createdAt, thread),
            })
          }
        >
          Open thread #{thread.ordinal}
        </Button>
      </li>,
    ];
  });
  return (
    <>
      {links.length > 0 ? (
        <ul className="task-inbox__requests">{links}</ul>
      ) : (
        <Empty variant="compact" label="There are no open threads to show" />
      )}
      <Button onClick={() => open(item)}>Review results</Button>
    </>
  );
}

function reasonFor(attention: Attention, count: number) {
  switch (attention.kind) {
    case 'question':
      return count === 1
        ? 'A question needs an answer.'
        : `${count} questions need answers.`;
    case 'verification':
      return 'Verify the Task result.';
    case 'review':
      return 'Review the Task result.';
    case 'blocked':
      return 'Check what’s blocking this Task.';
    case 'failed-checks': {
      const first = attention.checks[0];
      return `Checks failed on ${attention.pullRequest}${first ? ` · ${first}` : ''}`;
    }
  }
}

export function TaskInboxAttention({
  row,
  attention,
  swipeOpen,
  onSwipeOpenChange,
  onOpenTaskQuestions,
  onOpenTaskReview,
  onReviewChecks,
}: Pick<
  InboxGroupListProps,
  'onOpenTaskQuestions' | 'onOpenTaskReview' | 'onReviewChecks'
> & {
  row: TaskRow;
  attention: Attention;
  swipeOpen: boolean;
  onSwipeOpenChange(open: boolean): void;
}) {
  const { item, now, chrome, isSnoozed, onSnoozeWake } = row;
  // Listed only where the host serves Task review (graduated 2026-12-21).
  const reviewEnabled = useSurfaceVisibilityFlags().has('task-review');
  const [expanded, setExpanded] = useState(false);
  const swipe = useSwipeActions(chrome === 'touch' && !row.selectedIds, {
    open: swipeOpen,
    onOpenChange: onSwipeOpenChange,
    triggerSelector: '.inbox-row__open',
    actionWidth: 184,
  });
  const snooze = inboxRowActions({
    title: item.title,
    now,
    snooze: onSnoozeWake && {
      isSnoozed,
      choose: (until, trigger) => onSnoozeWake(item, until, trigger),
    },
  }).find((action) => action.kind === 'snooze');
  const question = attention.kind === 'question' && onOpenTaskQuestions;
  const reviewed = attention.kind === 'failed-checks' && onReviewChecks;
  const review =
    attention.kind === 'review' || attention.kind === 'verification';
  const threads = review && reviewEnabled && onOpenTaskReview;
  const count = row.facts?.taskOpenQuestionCount ?? 0;
  const primary = (
    <Button
      variant={(question || threads) && expanded ? 'ghost' : 'primary'}
      aria-expanded={question || threads ? expanded : undefined}
      onClick={(event) => {
        swipe.close();
        if (question || threads) setExpanded(!expanded);
        else if (reviewed && attention.kind === 'failed-checks')
          reviewed(item, attention.version, event.currentTarget);
        else row.onActivate(item);
      }}
    >
      {question || threads
        ? expanded
          ? 'Hide'
          : threads
            ? 'View reviews'
            : count === 1
              ? 'View question'
              : 'View questions'
        : reviewed
          ? 'Mark reviewed'
          : review
            ? 'Review'
            : 'Open Task'}
    </Button>
  );
  const secondary = snooze && <SnoozeActions action={snooze} showLabel />;
  const actions = (
    <>
      <ActionRow
        primary={primary}
        secondary={secondary}
        overflowLabel={`Actions for ${item.title}`}
      />
      {expanded &&
        threads &&
        (attention.kind === 'review' || attention.kind === 'verification') && (
          <Reviews item={item} createdAt={attention.createdAt} open={threads} />
        )}
      {expanded && question && attention.kind === 'question' && (
        <Questions
          item={item}
          createdAt={attention.createdAt}
          waits={attention.waits}
          open={question}
        />
      )}
    </>
  );
  return (
    <div
      className={[
        'task-inbox',
        chrome === 'touch' && 'inbox-row--swipe',
        swipe.dragging && 'inbox-row--dragging',
        swipe.open && 'inbox-row--swiped',
      ]
        .filter(Boolean)
        .join(' ')}
      ref={swipe.ref}
      style={swipe.style}
      onPointerDown={swipe.onPointerDown}
      onPointerMove={swipe.onPointerMove}
      onPointerUp={swipe.onPointerUp}
      onPointerCancel={swipe.onPointerCancel}
      onLostPointerCapture={swipe.onLostPointerCapture}
      onClickCapture={swipe.onClickCapture}
    >
      {swipe.actionsVisible && (
        <div className="inbox-row__swipe-actions" inert={!swipe.open}>
          {secondary}
          {primary}
        </div>
      )}
      <InboxTaskRow
        {...row}
        attention={{ reason: reasonFor(attention, count), actions }}
      />
    </div>
  );
}
