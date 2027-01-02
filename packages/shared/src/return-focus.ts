/**
 * Return-focus for Station's dismissible surfaces (station#1206, #1245).
 *
 * Station's surfaces used to hand-roll `if (target?.isConnected)
 * target.focus()` inside their own `requestAnimationFrame`. That check was
 * written many times and fixed once (station#1187 / #1126), so every copy that
 * did not render `ResponsiveDialogSurface` kept the original defect.
 *
 * WHY THIS LIVES IN `packages/shared` AND NOT IN `src-ui` (station#1245). It
 * used to be `src-ui/src/lib/dialog-return-focus.ts`. One of the call sites
 * carrying the #1126 defect is `ConnectionManagerModalContent`, inside
 * `@kontourai/station-connect` — a package that cannot import from the app, so
 * the module boundary was the reason that copy was missed by two consecutive
 * sweeps. Pinning two copies to one behaviour with a shared test would have
 * left the divergence possible and merely detectable; moving the module to a
 * package both the app and `station-connect` already consume removes it.
 * `mcp-ui-csp.ts` is the precedent for a dependency-free DOM/browser module
 * living here.
 *
 * This is the implementation behind every return-focus restore in
 * `ResponsiveDialogSurface`, `CommandLauncher`, `ActiveWorkContextFrame`,
 * `SessionModelPicker`, `SshEnvironmentSetupModal`, `CommandPalette`,
 * `MobileTaskSwitcher`, `ProjectSidebar`'s mobile drawer, `useMenuFocus`,
 * `SessionsView`/`ChatDock`'s delegation launcher, and
 * `ConnectionManagerModalContent`.
 *
 * It is still NOT every focus move in the app, and this comment must not be
 * read as "the sweep is finished". station#1245's sweep found a second tier
 * that still restores focus its own way — `BranchToolbar`'s two menus,
 * `NotificationContainer`'s approval popover, `NewChatModal`'s mobile context
 * sheet, `SplitPaneLayout`'s mobile detail sheet, `ChatDockTabBar`'s
 * `<details>` menu, and the file-attachment button restores. Those were
 * assessed, not skipped: the follow-up is #1259.
 *
 * UNVERIFIED as of 2026-08-18: #1259 is closed as COMPLETED, which asserts
 * that tier was handled, while this list asserts it was not. One of the two
 * is stale and a coarse grep could not settle which. Do not treat either as
 * authoritative until someone checks the named components; see #3109.
 *
 * Verify before extending this list, and never assert coverage this module
 * has not been given.
 *
 * The policy (endorsed by #1187's independent review, unchanged here): restore
 * the trigger, and when the trigger did not survive the surface's own action,
 * fall back to the nearest surviving ancestor — WAI-ARIA APG's "sensible
 * substitute" is the container tier, and the ancestor chain *is* the DOM path
 * the trigger occupied. `document.body` is deliberately excluded: focusing it
 * is the bug (#1126).
 */

/**
 * The trigger followed by its ancestors, captured now, while all of them are
 * still attached. A destructive action removes the row the trigger lives on,
 * and React detaches that row on its own — which nulls the trigger's
 * `parentElement`, leaving nothing to walk at restore time.
 */
export function captureReturnFocus(
  explicitTarget?: HTMLElement | null,
): HTMLElement[] {
  // A call with no DOM (a server render, a Node test) has nothing to capture.
  if (typeof document === 'undefined') return [];
  const trigger =
    explicitTarget ??
    (document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null);
  const chain: HTMLElement[] = [];
  for (
    let node = trigger;
    node && node !== document.body;
    node = node.parentElement
  ) {
    chain.push(node);
  }
  return chain;
}

/**
 * A cheap structural veto before we try to focus a node.
 *
 * `isConnected` answers "is it in the document", not "can it take focus"
 * (station#1206 gap 2). A collapsed section is still connected, and
 * `.focus()` on it is a silent no-op in a real browser, so the walk would stop
 * on a node that cannot hold focus and leave `activeElement` on `<body>` — the
 * exact outcome the fallback exists to prevent — plus a stray `tabindex` on a
 * hidden element.
 *
 * This is a filter, not the decision: the authoritative test is whether the
 * node actually took focus, which `applyReturnFocus` checks afterwards. The
 * two are complementary — jsdom happily "focuses" a `display: none` node, so
 * only this check can catch the collapsed-section case under vitest, while
 * only the post-focus check catches everything else (`inert`, an ancestor with
 * `content-visibility`, a UA refusal) in a browser.
 */
function isFocusCandidate(node: HTMLElement): boolean {
  if (node.hidden) return false;
  const style = getComputedStyle(node);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

/**
 * Focus `node`, and say whether it took it. Programmatically focusable, never
 * tabbable: tabindex="0" here would add a tab stop to every list in the app. A
 * successful attempt leaves the attribute in place rather than cleaning it up
 * on blur — it is inert (no tab order change, no ring, since the UA ring is
 * :focus-visible, nothing announced) and setting it again on a later dialog is
 * idempotent. A failed attempt removes what it added, so a node that refused
 * focus is left exactly as it was found.
 *
 * A substitute is an area, often taller than the screen: focusing it must not
 * move the page under the person. The trigger itself comes into view.
 */
function takeFocus(node: HTMLElement, isSubstitute = false): boolean {
  if (!node.isConnected || !isFocusCandidate(node)) return false;
  const added = node.tabIndex < 0 && !node.hasAttribute('tabindex');
  if (added) node.setAttribute('tabindex', '-1');
  if (isSubstitute) node.focus({ preventScroll: true });
  else node.focus();
  if (document.activeElement === node) return true;
  if (added) node.removeAttribute('tabindex');
  return false;
}

/**
 * The substitute this module last focused because a trigger was gone. While
 * focus still sits there nobody else has claimed it.
 */
let substitute: HTMLElement | null = null;

/**
 * Restore focus, synchronously. Prefer `restoreReturnFocus`, which schedules
 * this after the closing surface has actually been torn down — except where
 * the caller's existing restore was synchronous and its timing is load-bearing
 * (`useMenuFocus` restores inside an effect cleanup).
 *
 * `surface` is the closing surface's own root. Focus already sitting somewhere
 * else and still attached means another actor claimed it in this same frame — a
 * follow-up dialog's `autoFocus`, a route change's own initial focus, the
 * element a user tabbed to out of a menu that dismisses on focusout — and
 * overriding that is station#1206 gap 1: a regression against pre-#1187
 * behaviour, where the detached trigger meant nothing happened and the other
 * actor won. Focus still inside our own surface is not another actor; it is our
 * teardown not having run yet, so we proceed.
 *
 * Nor is a `substitute`. Dialogs opened from one another can close together:
 * the inner one's trigger went with the dialog that held it, so it lands on a
 * container, and the outer one still has the control that started the flow.
 */
export function applyReturnFocus(
  chain: readonly HTMLElement[],
  surface?: HTMLElement | null,
): void {
  if (typeof document === 'undefined') return;
  const active = document.activeElement;
  if (
    active &&
    active !== document.body &&
    active !== document.documentElement &&
    active.isConnected &&
    !surface?.contains(active)
  ) {
    if (active === substitute && chain[0]) takeFocus(chain[0]);
    return;
  }

  substitute = null;
  for (const node of chain) {
    if (!takeFocus(node, node !== chain[0])) continue;
    if (node !== chain[0]) substitute = node;
    return;
  }
  // Nothing in the chain survived (the whole region was replaced): the nearest
  // landmark is the sensible substitute, never `body`.
  const landmark = document.querySelector<HTMLElement>('main, [role="main"]');
  if (landmark && !surface?.contains(landmark) && takeFocus(landmark, true))
    substitute = landmark;
}

/**
 * Schedule `applyReturnFocus` for the next frame, once the closing surface has
 * been removed from the document. Returns the frame handle so callers that
 * restore on a state change (rather than on unmount) can cancel it.
 */
export function restoreReturnFocus(
  chain: readonly HTMLElement[],
  surface?: HTMLElement | null,
): number {
  if (typeof requestAnimationFrame === 'undefined') return 0;
  return requestAnimationFrame(() => applyReturnFocus(chain, surface));
}

/**
 * What a focus trap or a roving menu may reach: the one selector for the shell
 * and the SDK, so a control added to a dialog cannot fall outside its trap
 * because that dialog carried a shorter copy of this list. `:disabled` (not
 * `[disabled]`) also excludes controls disabled by an enclosing
 * `<fieldset disabled>`, which cannot take focus either.
 */
export const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const HIDDEN_SELECTOR = '[inert], [hidden], [aria-hidden="true"]';

/**
 * The container's tab stops in DOM order: everything `FOCUSABLE_SELECTOR`
 * reaches, minus what sits inside an inert, hidden or `aria-hidden` branch of
 * the container. `requireLayout` also drops anything the browser does not
 * lay out (an SDK dialog renders inline, so a collapsed ancestor is possible);
 * leave it off under jsdom, which lays nothing out.
 */
export function tabStops(
  container: ParentNode | null | undefined,
  { requireLayout = false }: { requireLayout?: boolean } = {},
): HTMLElement[] {
  if (!container) return [];
  const root = container instanceof Node ? container : null;
  const selector = requireLayout
    ? `${FOCUSABLE_SELECTOR}, details > summary:first-of-type, [contenteditable="true"]`
    : FOCUSABLE_SELECTOR;
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (element) => {
      const hidden = element.closest(HIDDEN_SELECTOR);
      if (hidden && hidden !== root && root?.contains(hidden)) return false;
      return (
        !requireLayout ||
        (element.tabIndex >= 0 && element.getClientRects().length > 0)
      );
    },
  );
}

/**
 * The wrap half of a Tab trap, for a `Tab` keydown: Shift+Tab on the first
 * control goes to the last, Tab on the last goes to the first, and anything in
 * between is left to the browser. Returns whether it moved focus.
 */
export function wrapTabFocus(
  event: { shiftKey: boolean; preventDefault: () => void },
  controls: readonly HTMLElement[],
): boolean {
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (!first || !last) return false;
  const active = document.activeElement;
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
    return true;
  }
  if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

interface DismissLayer {
  /** The surface's root, read when asked: a menu's ref is set after it renders. */
  root?: () => Element | null;
}
const dismissLayers: DismissLayer[] = [];

/**
 * The open surfaces that close on Escape, oldest first: a dialog, a sheet, a
 * popover or a menu. Only the newest is asked to close, so a menu inside a
 * dialog closes first and the dialog stays, whichever of the two listens first.
 * Register when the surface opens and `leave` when it closes. A surface that
 * can be reached from another one's DOM (a portalled menu) names its `root`, so
 * a dialog under it can tell which parts of the page belong to layers above its
 * own (`above`) and leave those alone.
 */
export function enterDismissLayer(root?: () => Element | null): {
  isTop(): boolean;
  leave(): void;
  /** The roots of the layers opened after this one, still open. */
  above(): Element[];
} {
  const layer: DismissLayer = { root };
  dismissLayers.push(layer);
  return {
    isTop: () => dismissLayers[dismissLayers.length - 1] === layer,
    leave: () => {
      const index = dismissLayers.indexOf(layer);
      if (index >= 0) dismissLayers.splice(index, 1);
    },
    above: () => {
      const index = dismissLayers.indexOf(layer);
      if (index < 0) return [];
      return dismissLayers
        .slice(index + 1)
        .map((newer) => newer.root?.() ?? null)
        .filter((element): element is Element => element !== null);
    },
  };
}

/**
 * One keyboard contract for a modal surface: Escape dismisses, Tab wraps inside
 * the container. Shell dialogs and the SDK's own dialogs call this with their
 * container, so the two cannot drift. An event something already handled
 * (`defaultPrevented`, such as a nested menu's Escape) is left alone. Returns
 * whether the key was consumed.
 */
export function handleSurfaceKey(
  event: {
    key: string;
    shiftKey: boolean;
    defaultPrevented?: boolean;
    preventDefault: () => void;
  },
  surface: {
    container: HTMLElement | null | undefined;
    onEscape?: () => void;
    /** False while a newer surface is open over this one. */
    canDismiss?: () => boolean;
    requireLayout?: boolean;
  },
): boolean {
  if (event.defaultPrevented) return false;
  if (event.key === 'Escape' && surface.onEscape) {
    if (surface.canDismiss && !surface.canDismiss()) return false;
    event.preventDefault();
    surface.onEscape();
    return true;
  }
  const { container } = surface;
  if (event.key !== 'Tab' || !container) return false;
  const stops = tabStops(container, surface);
  const active = document.activeElement;
  if (stops.length && active !== container && container.contains(active)) {
    return wrapTabFocus(event, stops);
  }
  event.preventDefault();
  (event.shiftKey
    ? (stops[stops.length - 1] ?? container)
    : (stops[0] ?? container)
  ).focus();
  return true;
}

/**
 * The control a Tab from `reference` would reach next in page order, skipping
 * anything inside `exclude` (an open popover that is about to close). Null when
 * the reference is the last tab stop. A popover that is not modal hands focus
 * here when it closes on Tab, so the reader moves on from the button that
 * opened it instead of from the end of the document.
 */
export function nextTabStopAfter(
  reference: HTMLElement,
  exclude?: Element | null,
): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  // A browser lays the page out, so a control it does not draw (a collapsed
  // toolbar item) is not a tab stop; jsdom lays nothing out and keeps them all.
  const requireLayout = document.body.getClientRects().length > 0;
  for (const candidate of tabStops(document.body, { requireLayout })) {
    if (exclude?.contains(candidate)) continue;
    if (
      reference.compareDocumentPosition(candidate) &
      Node.DOCUMENT_POSITION_FOLLOWING
    ) {
      if (reference.contains(candidate)) continue;
      return candidate;
    }
  }
  return null;
}
