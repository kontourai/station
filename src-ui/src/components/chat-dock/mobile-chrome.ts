interface MobileDockFullscreenInput {
  isMobile: boolean;
  isDockOpen: boolean;
  isDockMaximized: boolean;
  /**
   * Whether the currently displayed view is one the ambient dock owns — a
   * route-type fact (`isDockOwnedViewType`), not a Chat-specific one: the
   * shared `DockShell` behaves identically for every region surface it
   * hosts (station#4460), so this predicate does not name "chat".
   */
  isDockOwnedView: boolean;
}

/**
 * Whether the ambient dock currently owns the whole mobile viewport, which is
 * exactly the condition under which the app toolbar is hidden.
 *
 * Two places need this answer and they must not drift: `App.tsx` uses it to hide
 * the toolbar (and to reduce `--app-toolbar-total-height` to the safe-area
 * inset), and `ChatDockMobileHeader` uses it to decide whether to render its own
 * drawer toggle. When they disagreed, both toggles rendered at once and
 * `getByRole('button', { name: 'Toggle menu' })` matched two elements — a strict
 * -mode failure in the e2e suite, and a genuinely ambiguous control for anyone
 * driving the UI by accessible name (docs/design/chat-composer.md §1).
 *
 * Renamed from `isMobileChatFullscreen` (station#4460): a maximized Home or
 * Activity occupant hides the toolbar exactly the same way Chat does now
 * that every occupant shares the same `DockShell` chrome (maximize/restore,
 * collapse), so the old chat-only name asserted something it no longer
 * means. The maximized-dock trap this used to leave for a non-chat occupant
 * (toolbar hidden, no restore control reachable) dies structurally: the
 * shell's own header is present for every occupant, so a restore control is
 * always on screen.
 *
 * Desktop edge preferences do not change mobile placement: every mobile dock
 * is a bottom sheet, so a persisted left/right preference must not keep the
 * app toolbar visible over a maximized dock.
 */
export function isMobileDockFullscreen({
  isMobile,
  isDockOpen,
  isDockMaximized,
  isDockOwnedView,
}: MobileDockFullscreenInput): boolean {
  return isMobile && isDockOwnedView && isDockOpen && isDockMaximized;
}

/**
 * Whether a resolved navigation view type is one the ambient dock owns when
 * maximized. Layout routes AND direct workspace-pane routes render their own
 * workspace content (LayoutRenderer/tab strips), so hiding the app toolbar
 * under a stale dock snap there strands the user with no chrome (#2636 —
 * both leaks observed/derived from the same class). Every caller of
 * `isMobileDockFullscreen` must derive `isDockOwnedView` through this one
 * predicate.
 */
export function isDockOwnedViewType(viewType: string): boolean {
  return (
    viewType !== 'layout' &&
    viewType !== 'workspace-pane' &&
    viewType !== 'chats'
  );
}
