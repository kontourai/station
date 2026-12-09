import { useMemo, useRef } from 'react';
import { useCopyToClipboardToast } from '../../hooks/useCopyToClipboardToast';
import { triggerHaptic } from '../../platform/native/haptics';
import type { DockMoreAction } from './ChatDockHeaderMoreMenu';
import { useSessionWorktreeFacts } from './useSessionWorktree';

/**
 * The chat's clipboard commands (#1536 F): rows of the This chat card, and of
 * the More menu while the card is not on screen.
 *
 * Both facts used to be chrome in the header bar: "Copy ID" as a 44px labelled
 * button inside the identity row, and the project's full path as a
 * start-truncated segment that a 110-character worktree path let eat the
 * conversation title. Neither is a thing you read continuously; both are things
 * you occasionally need to paste.
 *
 * The outcome is a toast, not an inline label, because a menu row is gone by the
 * time the write resolves. archive#3341's contract is unchanged and is what the
 * shared hook already implements: a refused write says so and never claims a
 * copy — and here it never buzzes either.
 */
export function useDockCopyActions(input: {
  /**
   * The durable Station thread id from the conversation route. NEVER the local
   * tab/store key (`session.id`): a copied value has to stay usable by the CLI
   * and by receipt readers, so an absent conversation id omits the row rather
   * than falling back.
   */
  conversationId?: string | null;
  /**
   * The durable id of the chained execution session the dock is currently on
   * (`currentSessionId` — `…:session:<uuid>`), which exists only after a
   * continuation. Before any continuation the first session's id IS the
   * conversation id, so the row is offered exactly when the two identities
   * have diverged and "Copy thread ID" no longer names the running session.
   */
  sessionId?: string | null;
  /** The directory this dock's active session actually resolved to. */
  workingDirectory?: string | null;
  hostWorktreeConversationId?: string;
}): DockMoreAction[] {
  const copyWithToast = useCopyToClipboardToast();
  // Read through a ref: the rows change only when what they copy does.
  const copyRef = useRef(copyWithToast);
  copyRef.current = copyWithToast;
  const { conversationId, sessionId } = input;
  const settlement = useSessionWorktreeFacts(input.hostWorktreeConversationId)
    .data?.settlement;
  const workingDirectory =
    settlement?.state === 'settled' && settlement.outcome === 'discarded'
      ? undefined
      : input.workingDirectory;
  // Stable for unchanged facts: the This chat card is memoised against the
  // dock's per-frame re-renders, and takes these rows as a prop.
  return useMemo(() => {
    const copy = async (value: string) => {
      if (await copyRef.current(value)) triggerHaptic('light');
    };
    const input = { conversationId, sessionId, workingDirectory };
    const sessionCopyable =
      input.sessionId != null &&
      input.sessionId !== '' &&
      input.sessionId !== input.conversationId;
    return [
      ...(input.conversationId
        ? [
            {
              key: 'copy-thread-id',
              label: 'Copy chat ID',
              onSelect: () => {
                void copy(input.conversationId as string);
              },
            },
          ]
        : []),
      ...(sessionCopyable
        ? [
            {
              key: 'copy-session-id',
              label: 'Copy session ID',
              onSelect: () => {
                void copy(input.sessionId as string);
              },
            },
          ]
        : []),
      ...(input.workingDirectory
        ? [
            {
              key: 'copy-project-path',
              // #4405 (A27): the working folder, which is the home folder for a
              // chat with no project — "project path" promised a project that
              // was not there.
              label: 'Copy folder path',
              onSelect: () => {
                void copy(input.workingDirectory as string);
              },
            },
          ]
        : []),
    ];
  }, [conversationId, sessionId, workingDirectory]);
}
