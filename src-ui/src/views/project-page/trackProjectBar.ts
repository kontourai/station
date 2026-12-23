import { slideOffset, watchSpaceAbove } from '../../lib/space-above';

const PROPERTY = '--notification-project-bar-edge';

/**
 * Ref for the Project bar: publishes its bottom edge, so notifications start
 * under it (NotificationContainer.css).
 */
export function trackProjectBar(bar: HTMLDivElement | null) {
  const outlet = bar?.closest('.content-view');
  if (!bar || !outlet) return;

  const root = document.documentElement;
  const update = () => {
    root.style.setProperty(
      PROPERTY,
      `${bar.getBoundingClientRect().bottom - slideOffset(bar)}px`,
    );
  };
  update();

  const size =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
  size?.observe(bar);
  const stopWatching = watchSpaceAbove(bar, update);
  outlet.addEventListener('scroll', update, { passive: true });

  return () => {
    size?.disconnect();
    stopWatching();
    outlet.removeEventListener('scroll', update);
    root.style.removeProperty(PROPERTY);
  };
}
