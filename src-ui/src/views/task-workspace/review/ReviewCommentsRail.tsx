import {
  matchesTaskReviewFilter,
  type TaskReviewCounts,
  type TaskReviewFilter,
  type TaskReviewThreadSummary,
  type TaskReviewThreadView,
} from '@kontourai/station-contracts/task-review';
import { type ReactNode, useState } from 'react';
import { Button } from '../../../components/Button';
import { Keycap } from '../../../components/Keycap';
import { SkeletonBlock } from '../../../components/state';
import { useCoarsePointer } from '../../../hooks/useCoarsePointer';
import { ReviewSendControl } from './ReviewSendControl';
import { ReviewThreadCard } from './ReviewThreadCard';
import { copyReviewThreadsForAgent } from './review-copy';
import {
  isReviewThreadSendable,
  type ReviewThreadActions,
} from './review-types';

export type ReviewFilter = TaskReviewFilter | 'all';
type RailThread = TaskReviewThreadView | TaskReviewThreadSummary;
export function ReviewCommentsRail({
  threads,
  counts,
  filter: controlledFilter,
  artifactKey,
  onFilterChange,
  read,
  renderThread,
  ...actions
}: ReviewThreadActions & {
  threads: readonly RailThread[];
  counts: TaskReviewCounts;
  filter?: ReviewFilter;
  artifactKey: string;
  /** Set until the threads have been read, so an empty list isn't a claim. */
  read?: 'loading' | 'failed';
  onFilterChange?: (filter: ReviewFilter) => void;
  renderThread?: (thread: RailThread) => ReactNode;
}) {
  const coarse = useCoarsePointer();
  const [filters, setFilters] = useState<Record<string, ReviewFilter>>({});
  const filter = controlledFilter ?? filters[artifactKey] ?? 'open';
  const visible = threads.filter(
    (thread) =>
      thread.state === 'unavailable' ||
      filter === 'all' ||
      matchesTaskReviewFilter(thread, filter),
  );
  const sendableIds = visible
    .filter(
      (thread) =>
        thread.state !== 'unavailable' && isReviewThreadSendable(thread),
    )
    .map((thread) => thread.threadId);
  const copyForAgent = async (ids: readonly string[]) => {
    if (actions.onCopyForAgent) return actions.onCopyForAgent(ids);
    await copyReviewThreadsForAgent(
      threads.filter(
        (thread): thread is TaskReviewThreadView =>
          'events' in thread && ids.includes(thread.threadId),
      ),
    );
  };
  return (
    <aside
      className="review-rail"
      aria-label="Review comments"
      data-coarse-pointer={coarse || undefined}
    >
      <header>
        <div className="review-rail__controls">
          <fieldset className="review-filters" aria-label="Thread state">
            {(['open', 'outdated', 'resolved', 'all'] as const).map((value) => (
              <Button
                key={value}
                size="sm"
                variant="ghost"
                aria-pressed={filter === value}
                onClick={() => {
                  setFilters((previous) => ({
                    ...previous,
                    [artifactKey]: value,
                  }));
                  onFilterChange?.(value);
                }}
              >
                {
                  {
                    open: 'Open',
                    outdated: 'Outdated',
                    resolved: 'Resolved',
                    all: 'All',
                  }[value]
                }{' '}
                {(value === 'all'
                  ? counts.open + counts.outdated + counts.resolved
                  : counts[value]) > 0 && (
                  <span className="review-count">
                    {value === 'all'
                      ? counts.open + counts.outdated + counts.resolved
                      : counts[value]}
                  </span>
                )}
              </Button>
            ))}
          </fieldset>
          <ReviewSendControl
            ids={sendableIds}
            {...actions}
            onCopyForAgent={copyForAgent}
          />
        </div>
        {actions.onSend &&
          sendableIds.length > 0 &&
          actions.lead?.canReply === false && (
            <p className="review-rail__lead">
              {actions.lead.agentName} gets these comments but can't reply here.
              Look for its answer in Chat.
            </p>
          )}
      </header>
      <div className="review-rail__threads">
        {visible.map((thread) => (
          <div key={thread.threadId}>
            {renderThread ? (
              renderThread(thread)
            ) : 'events' in thread ? (
              <ReviewThreadCard
                thread={thread}
                {...actions}
                onCopyForAgent={copyForAgent}
              />
            ) : (
              <p role="status">Thread #{thread.ordinal} is unavailable.</p>
            )}
          </div>
        ))}
        {visible.length === 0 &&
          (read === 'loading' ? (
            <SkeletonBlock count={1} label="Loading comments" />
          ) : (
            !read && (
              <p className="review-empty">
                {filter === 'all' ? 'No comments yet' : `No ${filter} threads`}
              </p>
            )
          ))}
      </div>
      <footer className="review-hotkeys">
        <span>
          <Keycap>C</Keycap> Comment
        </span>
        <span>
          <Keycap>⌥C</Keycap> Send
        </span>
        <span>
          <Keycap>J/K</Keycap> Threads
        </span>
      </footer>
    </aside>
  );
}
