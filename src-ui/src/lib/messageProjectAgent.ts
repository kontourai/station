import { showChatPageOrDock } from '../app-shell/chat-placement';
import { navigationStore } from '../contexts/navigation-store';
import { openNewChatDraft } from './newChatIntent';

/**
 * Opens an unsent private chat with a Project Agent. Nothing is sent, and a
 * draft the person already has is kept.
 */
export function messageProjectAgent(
  projectSlug: string,
  agentSlug: string,
  isCurrent: () => boolean,
): Promise<boolean> {
  return openNewChatDraft(
    { selection: { context: projectSlug, agentSlug }, fillOnlyIfEmpty: true },
    () => showChatPageOrDock(() => navigationStore.setDockState(true)),
    undefined,
    isCurrent,
  );
}
