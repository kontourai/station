import { createHash } from 'node:crypto';
import type { WorktreeOutputSettlement } from '@kontourai/station-contracts/workspace-isolation';
import type { EventStore } from './event-store.js';

export interface InboxReviewChecks {
  currentChat: string | null;
  requireWorktree: boolean;
  requirePullRequest: boolean;
}

interface ReviewSources {
  events: Pick<
    EventStore,
    'latestEvent' | 'latestEventByMethods' | 'readSessionByThread'
  >;
  lineage(id: string): string[];
  current(id: string): string;
  owns(id: string): boolean;
  busy(id: string): boolean;
  hasWorktree(id: string): boolean;
  output(id: string): WorktreeOutputSettlement | undefined;
  links(id: string): readonly string[];
  merged(key: string): boolean;
}

function outputRemoved(record: WorktreeOutputSettlement | undefined) {
  if (record?.state !== 'settled') return false;
  const { evidence } = record;
  if (record.outcome === 'discarded')
    return (
      evidence.removedWorktree === true &&
      evidence.removedBranch === true &&
      !evidence.leftFolder &&
      !evidence.branchKept
    );
  return (
    record.outcome === 'cleaned-up-without-decision' &&
    evidence.afterCleanup?.worktree === 'absent' &&
    evidence.afterCleanup.branch === 'absent' &&
    !evidence.branchesLeft?.length &&
    !evidence.moreBranchesLeft
  );
}

/** The review describes recorded work only. Never probe or modify a checkout here. */
export function reviewInboxConversation(
  id: string,
  checks: InboxReviewChecks,
  source: ReviewSources,
) {
  const lineage = source.lineage(id);
  const current = source.current(id);
  const session = source.events.readSessionByThread(current);
  if (
    !session ||
    !source.owns(id) ||
    session.controlMode === 'read-only-attached'
  )
    return { reason: 'Station cannot verify ownership of this chat.' };
  if (checks.currentChat && lineage.includes(checks.currentChat))
    return { reason: 'This is your current chat.' };
  if (source.busy(id))
    return {
      reason:
        'This chat still has work, needs an answer or ended with an error.',
    };
  const last = source.events.latestEventByMethods(
    current,
    ['turn.started', 'turn.completed', 'turn.aborted', 'runtime.error'],
    true,
    false,
  )?.payload;
  if (last?.method !== 'turn.completed' || last.finishReason !== 'stop')
    return { reason: 'Station cannot confirm a finished reply.' };
  const links = [...source.links(id)].sort();
  if (checks.requirePullRequest && !links.length)
    return { reason: 'No linked pull request to verify.' };
  if (links.some((key) => !source.merged(key)))
    return { reason: 'A linked pull request has no confirmed merge.' };
  const worktrees = lineage.filter(source.hasWorktree);
  if (checks.requireWorktree && !worktrees.length)
    return { reason: 'No recorded worktree to verify.' };
  if (worktrees.some((thread) => !outputRemoved(source.output(thread))))
    return {
      reason: 'Station cannot confirm the worktree and branch were removed.',
    };
  const events = lineage.map(
    (thread) => source.events.latestEvent(thread, true, false)?.id,
  );
  if (!events.every(Boolean)) return { reason: 'Chat history is incomplete.' };
  return {
    revision: createHash('sha256')
      .update(
        JSON.stringify([
          id,
          current,
          checks.currentChat,
          checks.requireWorktree,
          checks.requirePullRequest,
          events,
          links,
          worktrees,
        ]),
      )
      .digest('hex'),
    merged: links.length,
    removed: worktrees.length,
  };
}
