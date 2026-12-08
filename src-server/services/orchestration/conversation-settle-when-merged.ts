/**
 * #5105: a chat is settled when the Station's own pull request poller sees
 * a pull request it checks for that chat merge, if every pull request linked
 * to the chat is then recorded merged.
 *
 * - Merged only. A closed pull request can be reopened, so it never settles
 *   a chat and never counts as done. A merge cannot be undone, so a recorded
 *   merge is used whatever its age.
 * - A merge counts once, and only as a change the Station saw: the poller
 *   had stored the pull request as not merged, and then stored it as merged
 *   (`PullRequestFeedbackPoller`, `MergedPullRequestReport`). A pull request
 *   first read when it was already merged is not one. So a chat a person
 *   reopens stays open, and neither a pull request recorded merged before it
 *   was linked, nor one whose record was dropped and made again, settles a
 *   chat later.
 * - The preview's value at the evaluation decides. The poller notes a merge
 *   whatever the previews say. `evaluate` runs once, at the end of the poll
 *   that first stored the merge, after its deliveries, and reads the two
 *   previews once. With one off the list is dropped and nothing is kept, so
 *   that merge is never acted on later, also not after the preview is
 *   turned on. A preview switched between the stored merge and this read
 *   counts as what it is at this read.
 * - The poller names the chat: the one that held the pull request's claim at
 *   the moment it stored the change, read then and not when the forge read
 *   began. Only that chat is looked at here. A chat linked to the pull
 *   request after that is not, and neither is a chat linked to it without
 *   holding its claim.
 * - Each named chat is decided on what is true at the moment of the
 *   decision, not at the moment of the merge: still linked, its own,
 *   not settled, every link recorded merged, and quiet. A chat that was busy
 *   when the merge was stored and is quiet when this runs is settled; one
 *   that became busy is not. The decision runs right after the poll that saw
 *   the merge, and that is the moment a person would look.
 * - No read, timer or record of its own. It reads what the poller stored
 *   and writes the settled record, once per chat.
 * - Only the Station operator's own chats, on a self-hosted Station, while
 *   both previews are on.
 *
 * A Station that stops, or a poll that fails, between the poller's write and
 * this decision loses that settle: the chat stays open.
 */
import { errorMessage } from '../../utils/error-message.js';
import type { FeaturePreviewRegistry } from '../feature-previews/feature-preview-registry.js';
import type { ConversationWorkStateStore } from './conversation-work-state-store.js';

/**
 * Whether Settle when merged and Open and Settled inbox are both on, from
 * one read of the preview file: both answers come from the same snapshot.
 * A preview that is not registered (Settle when merged on a hosted Station)
 * is off. Throws when the file cannot be read.
 */
export function settleWhenMergedPreviewsOn(
  registry: Pick<FeaturePreviewRegistry, 'list'>,
): boolean {
  const on = new Set(
    registry
      .list()
      .filter((preview) => preview.enabled)
      .map((preview) => preview.id),
  );
  return on.has('settle-when-done') && on.has('conversation-resolution');
}

interface SettleWhenMergedPorts {
  /**
   * Both previews on, on a self-hosted Station
   * (`settleWhenMergedPreviewsOn`): one read of the preview file. Called
   * once per `evaluate`, and never when there is nothing to evaluate.
   */
  enabled(): boolean;
  /** The record key the operator's settled chats are kept under. */
  readonly person: string;
  store: Pick<ConversationWorkStateStore, 'read' | 'settleAutomatically'>;
  /** The conversation of the chat a report names (it may name a Session). */
  conversationOf(id: string): string;
  /** The chat's linked pull requests now, by key. Throws when unreadable. */
  links(conversationId: string): readonly string[];
  /** Whether the poller's stored state for a pull request is merged. */
  recordedMerged(prKey: string): boolean;
  /** Whether the chat is recorded as the operator's own. */
  ownedByOperator(conversationId: string): boolean;
  /**
   * Whether the chat is doing or waiting for something: a turn running or
   * queued, an approval or question open, delegated work outstanding, or a
   * last turn that failed.
   */
  busy(conversationId: string): boolean;
  now?(): number;
  readonly logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
}

interface SettleWhenMerged {
  /**
   * The merges one poll saw, each with the chats that claimed the pull
   * request then. Reads the previews once; with either off the reports are
   * discarded. Otherwise decides each named chat, synchronously, and writes
   * once per chat settled. Never throws.
   */
  evaluate(
    reports: readonly {
      prKey: string;
      conversationIds: readonly string[];
    }[],
  ): void;
}

export function createSettleWhenMerged(
  ports: SettleWhenMergedPorts,
): SettleWhenMerged {
  const decide = (named: string, prKey: string): void => {
    // Everything below is read now and nothing is awaited before the write.
    const conversationId = ports.conversationOf(named);
    if (!ports.ownedByOperator(conversationId)) return;
    if (Object.hasOwn(ports.store.read(ports.person), conversationId)) return;
    const links = ports.links(conversationId);
    if (!links.includes(prKey)) return;
    if (!links.every((link) => ports.recordedMerged(link))) return;
    if (ports.busy(conversationId)) return;
    // One write of one file; it rechecks that the chat is not settled.
    ports.store.settleAutomatically(
      ports.person,
      conversationId,
      new Date(ports.now?.() ?? Date.now()).toISOString(),
    );
  };
  return {
    evaluate(reports) {
      if (reports.length === 0) return;
      try {
        // One read of the preview file for both previews. Nothing below
        // awaits, so this is still the answer at each write.
        if (!ports.enabled()) return;
      } catch (error) {
        ports.logger.warn('The settle-when-merged previews were not read', {
          error: errorMessage(error),
        });
        return;
      }
      for (const { prKey, conversationIds } of reports)
        for (const named of new Set(conversationIds))
          try {
            decide(named, prKey);
          } catch (error) {
            ports.logger.warn('A chat was not settled when its work merged', {
              conversationId: named,
              error: errorMessage(error),
            });
          }
    },
  };
}
