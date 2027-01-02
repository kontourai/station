import { useContext, useRef } from 'react';
import { useRememberChatFileOrigin } from '../../contexts/ChatFileOrigin';
import { usePaneRelations } from '../../contexts/PaneRelationsContext';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { UnsavedGuardOwnerContext } from '../../contexts/UnsavedGuardOwnerContext';
import type { MarkdownLinkContextValue } from './MarkdownLinkContext';
import {
  chatFileReturn,
  dockHoldsConversation,
  linkOpener,
  openConversationPath,
} from './openConversationPath';
import { sessionRunsInProjectDirectory } from './sessionDirectory';

/**
 * Opens a file of a conversation where its own file links open, reading the
 * directory it works in. Null when nothing here can show it.
 */
export function useConversationFileOpener(
  link: MarkdownLinkContextValue | null,
): ((path: string, trigger: HTMLElement) => void) | null {
  const remember = useRememberChatFileOrigin();
  const model = useRegionModelOptional();
  const relations = usePaneRelations();
  const owner = useContext(UnsavedGuardOwnerContext);
  const modelRef = useRef(model);
  modelRef.current = model;
  if (!link) return null;
  const outsideCheckout = !sessionRunsInProjectDirectory(
    link.sessionDirectory,
    link.projectRoots?.[0],
  );
  const thread = outsideCheckout ? (link.threadId ?? undefined) : undefined;
  if (link.remote || (outsideCheckout && !thread)) return null;
  const opener = linkOpener(link, owner);
  const { projectId, projectSlug } = link;
  const { stationId } = relations;
  if (
    !(remember && stationId && opener && projectId && projectSlug && model) &&
    !dockHoldsConversation(model, link) &&
    (outsideCheckout || !link.openPathInMain)
  )
    return null;
  return (path, trigger) =>
    openConversationPath({
      link,
      model,
      latestModel: () => modelRef.current,
      relations,
      opener,
      onOpened: chatFileReturn(
        remember,
        link,
        relations,
        trigger,
        path,
        thread,
      ),
      path,
      thread,
    });
}
