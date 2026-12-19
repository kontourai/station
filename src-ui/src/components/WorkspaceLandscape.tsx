import {
  type RefObject,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';
import {
  getCustomAppearanceSnapshot,
  subscribePresentation,
} from '../lib/custom-appearance/presentation';
import { StationLandscape } from './StationLandscape';

export default function WorkspaceLandscape() {
  const { previewing, active } = useSyncExternalStore(
    subscribePresentation,
    getCustomAppearanceSnapshot,
  );
  const layer = useRef<HTMLDivElement>(null);
  useOpenSky(layer);
  return (
    <div ref={layer} className="workspace-landscape" aria-hidden="true">
      <StationLandscape scene={(previewing ?? active)?.visual?.scene} />
    </div>
  );
}

/**
 * The window's layer keeps its stars to the page's area: the toolbar, the
 * sidebar and the docks stand over the picture with text of their own
 * (StationLandscape.css). A dock's copy of the picture draws none.
 */
function useOpenSky(layer: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const element = layer.current;
    const page = document.querySelector('.main-content');
    if (!element || !page || element.closest('.chat-dock')) return;
    const update = () => {
      const area = page.getBoundingClientRect();
      element.style.setProperty(
        '--station-open-sky',
        `inset(${Math.round(area.top)}px ${Math.round(window.innerWidth - area.right)}px ${Math.round(window.innerHeight - area.bottom)}px ${Math.round(area.left)}px)`,
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(page);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      element.style.removeProperty('--station-open-sky');
    };
  }, [layer]);
}
