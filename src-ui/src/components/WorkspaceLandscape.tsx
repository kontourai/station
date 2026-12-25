import {
  type RefObject,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';
import { MOBILE_MEDIA_QUERY } from '../hooks/useIsMobile';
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
 * (StationLandscape.css). A dock's copy of the picture draws none, and
 * neither does a phone's, whose page veil spans the window.
 */
function useOpenSky(layer: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const element = layer.current;
    const page = document.querySelector('.main-content');
    if (!element || !page || element.closest('.chat-dock')) return;
    const phone = window.matchMedia(MOBILE_MEDIA_QUERY);
    const update = () => {
      if (phone.matches) {
        element.style.removeProperty('--station-open-sky');
        return;
      }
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
    phone.addEventListener('change', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      phone.removeEventListener('change', update);
      element.style.removeProperty('--station-open-sky');
    };
  }, [layer]);
}
