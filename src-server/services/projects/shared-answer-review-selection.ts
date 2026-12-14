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
  const checked = await inspectSharedAnswerReviewSelection(
    reviews,
    access,
    selection,
  );
  return checked?.kind === 'open' ? checked.text : undefined;
}

/** A resolved selection can be acknowledged only after every event matches. */
export async function inspectSharedAnswerReviewSelection(
  reviews: Pick<TaskReviewModule, 'readSharedAnswer'>,
  access: SharedAnswerReviewAccess,
  selection: readonly SharedReviewSelectionItem[],
) {
  const text = sharedReviewSelectionText(selection);
  if (!text || !access.current()) return;
  const selected = structuredClone(selection);
  try {
    const threads = await reviews.readSharedAnswer(access);
    let resolved = false;
    for (const { threadId, ordinal, body } of selected) {
      const thread = threads.find((t) => t.threadId === threadId);
      if (!thread || (thread.state !== 'open' && thread.state !== 'resolved'))
        return;
      if (thread.state === 'resolved') resolved = true;
      const event = thread.events[ordinal - 1];
      if (
        (event?.kind !== 'comment' && event?.kind !== 'reply') ||
        event.body !== body
      )
        return;
    }
    if (!access.current()) return;
    return resolved
      ? { kind: 'resolved' as const }
      : { kind: 'open' as const, text };
  } catch (error) {
    if (error instanceof TaskReviewError) return;
    throw error;
  }
}
