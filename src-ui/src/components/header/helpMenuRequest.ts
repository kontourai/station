/**
 * "Open the help menu" for a control outside the header. The header's view
 * model owns the help menu because its prompts and chat target read the
 * header's current view and Project; the sidebar's account menu asks it rather
 * than mounting a second, context-free copy. Returns false when no header is
 * mounted to answer.
 */
/**
 * The listener receives the control focus goes back to when the menu closes. A
 * phone's drawer is gone by then, so the caller names what is still on screen
 * (the drawer's toggle). The header keeps it with the menu's open state, so a
 * lazy menu that renders twice (a Suspense retry) still has it when it commits.
 */
type HelpMenuRequestListener = (opener: HTMLElement | null) => void;
const helpMenuRequestListeners = new Set<HelpMenuRequestListener>();

export function requestHelpMenu(opener?: HTMLElement | null): boolean {
  if (helpMenuRequestListeners.size === 0) return false;
  for (const listener of [...helpMenuRequestListeners])
    listener(opener ?? null);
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
