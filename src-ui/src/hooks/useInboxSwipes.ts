import { useChatWorkspacePreview } from '../app-shell/chat-workspace-preview';
import { useSheetGesturesPreview } from './useSheetGesturesPreview';

/**
 * Whether a row of the Inbox or the bell uncovers its actions on a sideways
 * swipe. Chat rows on a phone do with the Chat workspace preview on, so these
 * rows do too; the Swipe actions setting turns them on without it.
 */
export function useInboxSwipes(): boolean {
  const gestures = useSheetGesturesPreview();
  const { enabled } = useChatWorkspacePreview();
  return gestures || enabled;
}
