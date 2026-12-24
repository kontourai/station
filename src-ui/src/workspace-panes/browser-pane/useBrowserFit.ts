import type {
  BrowserSessionView,
  BrowserViewportView,
} from '@kontourai/station-contracts/workspace-browser-pane';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { viewportToFill } from './browserDevicePresets';
import { BrowserApiError, type BrowserPaneApi } from './browserPaneApi';

/** A touch screen whose short side is below this is a phone, turned or not. */
const PHONE_SHORT_SIDE = 600;
/** Dragging a divider reports the size it ends at, not each on the way. */
const SETTLE_MS = 150;

/** The page size that fits a pane of this size on this device. */
export function paneViewport(
  width: number,
  height: number,
): BrowserViewportView | null {
  if (width <= 0 || height <= 0) return null;
  const fill = viewportToFill(width, height);
  const phone =
    Math.min(window.screen.width, window.screen.height) < PHONE_SHORT_SIDE &&
    window.matchMedia?.('(pointer: coarse)').matches === true;
  return fill && phone
    ? {
        ...fill,
        mobile: true,
        deviceScaleFactor: window.devicePixelRatio >= 2 ? 2 : 1,
      }
    : fill;
}

/** The on-screen keyboard takes height away for a moment, not for good. */
function keyboardOpened(
  before: BrowserViewportView,
  next: BrowserViewportView,
) {
  const active = document.activeElement;
  return (
    next.width === before.width &&
    next.height < before.height &&
    next.mobile === true &&
    (active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLElement && active.isContentEditable))
  );
}

const samePage = (a: BrowserViewportView, b: BrowserViewportView) =>
  a.width === b.width &&
  a.height === b.height &&
  (a.mobile === true) === (b.mobile === true);

/**
 * The page fits the screen of whoever is in control. This pane tells Station
 * how big it is; Station changes the page once control has passed to this
 * person, and follows while they keep it.
 */
export function useBrowserFit({
  api,
  record,
  stageRef,
  enabled,
  immersive,
  inControl,
  openedHere,
  onSession,
  onError,
}: {
  api: BrowserPaneApi;
  record: BrowserSessionView | undefined;
  stageRef: RefObject<HTMLElement | null>;
  /** The page is live and this person may drive it. */
  enabled: boolean;
  immersive: boolean;
  inControl: boolean;
  /** Whether this pane just opened the page; asked once per page. */
  openedHere: (browserSessionId: string) => boolean;
  onSession: (next: BrowserSessionView) => void;
  onError: (error: unknown) => void;
}) {
  const [pane, setPane] = useState<BrowserViewportView | null>(null);
  const [fitting, setFitting] = useState(false);
  const id = record?.browserSessionId;
  const calls = useRef({ onSession, onError, openedHere });
  calls.current = { onSession, onError, openedHere };

  useEffect(() => {
    if (!enabled || !id) return;
    const stage = immersive
      ? stageRef.current?.querySelector('.live-surface__stage')
      : stageRef.current;
    if (!stage) return;
    const measure = () => {
      const box = stage.getBoundingClientRect();
      const next = paneViewport(box.width, box.height);
      if (next)
        setPane((before) =>
          before && (samePage(before, next) || keyboardOpened(before, next))
            ? before
            : next,
        );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(measure, SETTLE_MS);
    });
    observer.observe(stage);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [enabled, id, immersive, stageRef]);

  // Told on every change, watched or driven: it decides the page's size only
  // for the person in control, and Station knows who that is.
  useEffect(() => {
    if (!enabled || !id || !pane) return;
    let current = true;
    const fit = calls.current.openedHere(id);
    api.pane(id, pane, fit).then(
      (next) => {
        if (current) calls.current.onSession(next);
      },
      // An older Station has no such address; the button then sets the size.
      () => {},
    );
    return () => {
      current = false;
    };
  }, [api, enabled, id, pane]);

  const fits = !!pane && !!record && samePage(pane, record.viewport);
  const follows = !record?.fixedSize;
  const fitNow = async () => {
    if (!id || !pane || fitting) return;
    setFitting(true);
    try {
      const next = await api
        .pane(id, pane, true)
        .catch((error: unknown) =>
          error instanceof BrowserApiError && error.status === 404
            ? api.viewport(id, pane, record?.generation)
            : Promise.reject(error),
        );
      calls.current.onSession(next);
    } catch (error) {
      calls.current.onError(error);
    } finally {
      setFitting(false);
    }
  };
  return {
    fits,
    follows,
    fitting,
    fitNow,
    /** The page is another size than this screen, and nothing changes that by itself. */
    offersFit: enabled && !!pane && !fits && !(inControl && follows),
    /** Taking control will lay the page out anew: the tap that does it only does that. */
    refitsOnControl: enabled && !!pane && !fits && follows,
  };
}
