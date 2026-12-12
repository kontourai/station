import { TASK_REVIEW_LIMITS } from '@kontourai/station-contracts/task-review';
import { z } from 'zod/v3';
import {
  type SharedAnswerReviewAccess,
  TaskReviewError,
  type TaskReviewModule,
} from './task-review-module.js';

const selectedComment = z
  .object({
    threadId: z.string().uuid(),
    // The one-based position in the full append-only history, including state changes.
    ordinal: z.number().int().min(1).max(TASK_REVIEW_LIMITS.eventsPerThread),
    body: z.string().min(1).max(TASK_REVIEW_LIMITS.bodyChars),
  })
  .strict();

type SelectedComment = Readonly<z.infer<typeof selectedComment>>;

/** Verify the whole selection against one fresh read. Never substitute newer or adjacent replies. */
export async function selectSharedAnswerReviewText(
  reviews: Pick<TaskReviewModule, 'readSharedAnswer'>,
  access: SharedAnswerReviewAccess,
  selection: readonly SelectedComment[],
): Promise<string | undefined> {
  if (!Array.isArray(selection) || !selection.length || selection.length > 8)
    return;
  const seen = new Set<string>();
  const selected: SelectedComment[] = [];
  for (const item of selection) {
    const parsed = selectedComment.safeParse(item);
    if (!parsed.success || !parsed.data.body.trim()) return;
    const key = `${parsed.data.threadId}:${parsed.data.ordinal}`;
    if (seen.has(key)) return;
    seen.add(key);
    selected.push(parsed.data);
  }
  const text = [
    'Selected review comments:',
    ...selected.map(
      ({ body }, index) => `${index + 1}. ${JSON.stringify(body)}`,
    ),
  ].join('\n');
  if (Buffer.byteLength(text, 'utf8') > 8192 || !access.current()) return;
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
