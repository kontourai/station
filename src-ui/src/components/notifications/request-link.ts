import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { navigationStore } from '../../contexts/NavigationContext';
import { MOBILE_MEDIA_QUERY } from '../../hooks/useIsMobile';

/** Everything an Inbox address can name; a new link replaces the old one. */
const NO_OTHER_LINK = {
  approval: null,
  pairing: null,
  toolRequest: null,
  project: null,
};

/**
 * Opens the Inbox at one request, for a chat that can't bring its own card on
 * screen. The chat gives way: on the page it came from it would otherwise
 * still cover the row it opened.
 */
export function openRequestInInbox({
  requestId,
  threadId,
  focusOnBack,
}: {
  requestId: string;
  threadId?: string;
  focusOnBack?: string;
}): void {
  const alreadyThere = window.location.pathname === INBOX_PATH;
  navigationStore.navigate(
    INBOX_PATH,
    { ...NO_OTHER_LINK, request: requestId, thread: threadId ?? null },
    { focusOnBack },
  );
  // Another page closes a phone's chat, or makes a full one smaller, itself.
  if (!alreadyThere) return;
  if (window.matchMedia?.(MOBILE_MEDIA_QUERY).matches)
    navigationStore.setDockState(false);
  else navigationStore.collapseMaximizedDock();
}
