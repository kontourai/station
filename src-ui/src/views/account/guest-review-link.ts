import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';
import type {
  SharedResultRef,
  SharedTaskIdentity,
} from '@kontourai/station-contracts/task-room-work';
import { fetchSharedAnswerReview } from '@kontourai/station-sdk/shared-answer-review';
import { sharedWorkPath } from './account-entry-continuation';
import type { GuestAgentRead } from './GuestTaskAgent';

// One opaque selector, in two 128-bit parts. Match the publication locally
// before reading any comments, then check the thread within that publication.
// Never enumerate reviews across all answers or put a session id in the URL.
async function digest(parts: readonly unknown[]) {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(parts)),
  );
  return Array.from(new Uint8Array(bytes, 0, 16), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

function publication(shared: ProjectSharedTaskSummary, ref: SharedResultRef) {
  return digest([
    'station.answer-discussion/v1',
    shared.project.stationId,
    shared.project.portableProjectId,
    shared.shareId,
    ref.projectId,
    ref.taskId,
    ref.taskCreatedAt,
    ref.conversationId,
    ref.originSessionId,
    ref.sessionId,
    ref.turnId,
    ref.sequence,
    ref.proposalDigest,
    ref.contentDigest,
  ]);
}

async function selector(prefix: string, threadId: string) {
  return prefix + (await digest([prefix, threadId]));
}

export async function discussionLink(
  shared: ProjectSharedTaskSummary,
  reference: SharedResultRef,
  threadId: string,
) {
  const path = sharedWorkPath({
    projectId: shared.project.localProjectId,
    shareId: shared.shareId,
    discussion: await selector(await publication(shared, reference), threadId),
  });
  return new URL(path, window.location.origin).href;
}

export async function resolveDiscussion(
  entry: {
    apiBase: string;
    principalId: string;
    shared: ProjectSharedTaskSummary;
  },
  task: SharedTaskIdentity,
  discussion: string,
  answers: readonly { key: string; reference: SharedResultRef }[],
  read: GuestAgentRead,
  signal: AbortSignal,
) {
  const { apiBase, principalId, shared } = entry;
  const prefix = discussion.slice(0, 32);
  const candidates = await Promise.all(
    answers.map((item) => publication(shared, item.reference)),
  );
  const matches = answers.filter((_, i) => candidates[i] === prefix);
  if (matches.length !== 1) return null;
  const { key, reference } = matches[0]!;
  return read(signal, async (options) => {
    const threads = await fetchSharedAnswerReview(
      apiBase,
      task,
      reference,
      principalId,
      options,
    );
    const ids = await Promise.all(
      threads.map((t) => selector(prefix, t.threadId)),
    );
    const exact = threads.filter((_, i) => ids[i] === discussion);
    return exact.length === 1 ? { key, threadId: exact[0]!.threadId } : null;
  });
}
