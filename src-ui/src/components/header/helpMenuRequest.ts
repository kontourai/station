/**
 * "Open the help menu" for a control outside the header. The header's view
 * model owns the help menu because its prompts and chat target read the
 * header's current view and Project; the sidebar's account menu asks it rather
 * than mounting a second, context-free copy. Returns false when no header is
 * mounted to answer.
 */
type HelpMenuRequestListener = () => void;
const helpMenuRequestListeners = new Set<HelpMenuRequestListener>();

let pendingOpener: HTMLElement | null = null;

/**
 * The control focus goes back to when the menu closes. A phone's drawer is gone
 * by then, so the caller names what is still on screen (the drawer's toggle).
 * Read once, by the menu as it opens.
 */
export function takeHelpMenuOpener(): HTMLElement | null {
  const opener = pendingOpener;
  pendingOpener = null;
  return opener;
}

export function requestHelpMenu(opener?: HTMLElement | null): boolean {
  if (helpMenuRequestListeners.size === 0) return false;
  pendingOpener = opener ?? null;
  for (const listener of [...helpMenuRequestListeners]) listener();
  return true;
}

export function subscribeHelpMenuRequests(
  listener: HelpMenuRequestListener,
): () => void {
  helpMenuRequestListeners.add(listener);
  return () => {
    helpMenuRequestListeners.delete(listener);
  };
}
