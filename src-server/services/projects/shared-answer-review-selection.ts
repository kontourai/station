import {
  type SharedReviewSelectionItem,
  sharedReviewSelectionText,
} from '@kontourai/station-contracts/task-room-work';
import {
  type SharedAnswerReviewAccess,
  TaskReviewError,
  type TaskReviewModule,
} from './task-review-module.js';

/** Verify the whole selection against one fresh read. Never substitute newer or adjacent replies. */
export async function selectSharedAnswerReviewText(
  reviews: Pick<TaskReviewModule, 'readSharedAnswer'>,
  access: SharedAnswerReviewAccess,
  selection: readonly SharedReviewSelectionItem[],
): Promise<string | undefined> {
  const text = sharedReviewSelectionText(selection);
  if (!text || !access.current()) return;
  const selected = structuredClone(selection);
  try {
    const threads = await reviews.readSharedAnswer(access);
    for (const { threadId, ordinal, body } of selected) {
      const thread = threads.find((t) => t.threadId === threadId);
      if (thread?.state !== 'open') return;
      const event = thread.events[ordinal - 1];
      if (
        (event?.kind !== 'comment' && event?.kind !== 'reply') ||
        event.body !== body
      )
        return;
    }
    return access.current() ? text : undefined;
  } catch (error) {
    if (error instanceof TaskReviewError) return;
    throw error;
  }
}
