/**
 * The one question about a Project's memory, and about its rules and
 * documents in Knowledge: may whoever this chat belongs to read it? Every place that would put memory into a chat, hand it to a
 * chat's Agent, or let a chat's record carry it out asks this, with the
 * chat's recorded owner (`OrchestrationService.sessionRecordedOwnerId`, the
 * same owner every read of the chat compares with).
 *
 * Today only the Station owner may: a Project's memory is its owner's until
 * multiplayer Projects decide its audience. An owner that is not known (no
 * recorded owner, an unresolved id) may not. A person, another Station, a
 * hosted tenant and an Agent acting for any of them may not.
 */
import { isOperatorOwner } from '../identity/operator-owner.js';

export function chatOwnerMayReadProjectMemory(input: {
  /** Whoever the chat belongs to; `undefined` when that is not known. */
  readonly chatOwnerId: string | undefined;
  /** The Project whose memory is asked about. */
  readonly projectSlug: string;
  /**
   * Whether somebody besides the chat's owner may read its answers. Then they
   * would read what is made from the memory, so it stays out, whoever asks.
   */
  readonly readByOthers: boolean;
}): boolean {
  if (!input.projectSlug || input.readByOthers) return false;
  return isOperatorOwner(input.chatOwnerId);
}
