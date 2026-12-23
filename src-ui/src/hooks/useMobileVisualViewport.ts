import {
  responsiveVisualViewportStyle,
  serverVisualViewportSnapshot,
  subscribeVisualViewport,
  visualViewportSnapshot,
  visualViewportStore,
} from '@kontourai/station-shared/visual-viewport';
import { useMemo, useSyncExternalStore } from 'react';

/** The visual viewport, from the one shared per-window subscription. */
export function useMobileVisualViewport() {
  const metrics = useSyncExternalStore(
    subscribeVisualViewport,
    visualViewportSnapshot,
    serverVisualViewportSnapshot,
  );

  return useMemo(
    () => ({
      ...metrics,
      style: {
        ...responsiveVisualViewportStyle(metrics),
        '--chat-visual-viewport-height': `${metrics.height}px`,
        '--chat-visual-viewport-top': `${metrics.offsetTop}px`,
        '--chat-visual-viewport-bottom': `${metrics.bottomInset}px`,
      } as React.CSSProperties,
    }),
    [metrics],
  );
}

/**
 * The shared, DOCUMENT-scoped name for the same inset.
 *
 * `useMobileVisualViewport`'s `style` publishes the inset onto whichever
 * element consumes the hook, which is exactly right for a surface positioning
 * itself — and invisible to anything outside that subtree. The chat dock
 * publishes it on itself and rides above the keyboard; the agent editor's
 * sticky Save bar is a SIBLING, offsets itself by the dock's height, and had no
 * way to read the inset the dock had just moved by, so with an input focused
 * the dock rose and the bar stayed behind the keyboard.
 *
 * Published once on the document element, from the same shared store, so any
 * fixed surface can consume it without owning a subscription.
 */
export const VISUAL_VIEWPORT_BOTTOM_INSET_VAR =
  '--visual-viewport-bottom-inset';

/**
 * The document-scoped `visualViewport.offsetTop`: how far the visible area
 * starts below the top of the layout viewport.
 *
 * When the software keyboard opens on iOS, WebKit scrolls the document to
 * reveal the focused field but leaves the layout viewport, which fixed and
 * sticky boxes are placed against, where it was. The chat dock already
 * follows the visible area through `--chat-visual-viewport-top`; the phone
 * app toolbar uses this value as its sticky `top`, so it stays at the top of
 * the screen instead of scrolling off with the page. It is 0 whenever the
 * visible area starts at the layout viewport's top (Android, desktop, iOS with
 * no keyboard).
 */
const VISUAL_VIEWPORT_TOP_VAR = '--visual-viewport-top';

/**
 * Present while the visible area starts below the top of the layout viewport,
 * and why: `keyboard` when WebKit scrolled the document for the software
 * keyboard, `zoom` when a reader zoomed in and moved around. Page content
 * passes under the toolbar in both; only the keyboard asks a page to move.
 */
const VISUAL_VIEWPORT_MOVED_ATTRIBUTE = 'data-viewport-moved';

/**
 * Install the document-scoped publisher of the bottom inset and the top
 * offset. Called once, from `main.tsx`, beside
 * `installAndroidSafeArea` — the same shape as the `--safe-*` projection, and
 * for the same reason: a geometry fact several unrelated surfaces need.
 */
export function installVisualViewportInset(
  target: Window = window,
): () => void {
  const root = target.document?.documentElement;
  if (!root) return () => undefined;
  const store = visualViewportStore(target);
  let publishedBottom = '';
  let publishedTop = '';
  let publishedMoved: string | null = null;
  const apply = () => {
    const { bottomInset, offsetTop } = store.getSnapshot();
    const bottom = `${bottomInset}px`;
    const top = `${offsetTop}px`;
    if (bottom !== publishedBottom) {
      publishedBottom = bottom;
      root.style.setProperty(VISUAL_VIEWPORT_BOTTOM_INSET_VAR, bottom);
    }
    if (top !== publishedTop) {
      publishedTop = top;
      root.style.setProperty(VISUAL_VIEWPORT_TOP_VAR, top);
    }
    const zoomed = (target.visualViewport?.scale ?? 1) > 1.01;
    const moved = offsetTop > 0 ? (zoomed ? 'zoom' : 'keyboard') : null;
    if (moved !== publishedMoved) {
      publishedMoved = moved;
      if (moved) root.setAttribute(VISUAL_VIEWPORT_MOVED_ATTRIBUTE, moved);
      else root.removeAttribute(VISUAL_VIEWPORT_MOVED_ATTRIBUTE);
    }
  };
  const unsubscribe = store.subscribe(apply);
  apply();
  return unsubscribe;
}
