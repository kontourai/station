import type { StationSessionOutputRow } from '@kontourai/station-contracts/session-inventory';
import { useMarkdownLinkContext } from '../components/chat/MarkdownLinkContext';
import { useConversationFileOpener } from '../components/chat/useConversationFileOpener';

/** An earlier execution may have used another checkout for the same path. */
export function useOutputFileOpener(
  output: StationSessionOutputRow['output'] | undefined,
  onDismiss?: () => void,
) {
  const link = useMarkdownLinkContext();
  const sessionId = link?.threadId ?? link?.conversationId;
  const open = useConversationFileOpener(
    sessionId && sessionId === output?.ref.sessionId ? link : null,
  );
  const descriptor = output?.descriptor;
  if (!open || descriptor?.kind !== 'workspace-file') return undefined;
  return (trigger: HTMLElement) => {
    onDismiss?.();
    open(descriptor.relativePath, trigger);
  };
}
