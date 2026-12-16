import type { TaskReviewFilter, TaskReviewThreadView } from './task-review.js';

/** Maximum UTF-16 code units in a list opening-comment preview. */
export const TASK_REVIEW_OPENING_PREVIEW_CHARS = 500;

/** Unknown freshness stays in Open. Only confirmed outdated threads enter Outdated. */
export function matchesTaskReviewFilter(
  view: Pick<TaskReviewThreadView, 'baseState' | 'state'>,
  filter: TaskReviewFilter,
): boolean {
  return filter === 'resolved'
    ? view.baseState === 'resolved'
    : filter === 'outdated'
      ? view.state === 'outdated'
      : view.baseState !== 'resolved' && view.state !== 'outdated';
}
