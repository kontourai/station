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

/** Control has just been taken: the size follows within a moment. */
const FOLLOW_GRACE_MS = 2_000;

const newPaneId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

/**
 * The page fits the screen of whoever is in control. This view tells Station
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
  /** The element the page is drawn in; none: the page fits the window. */
  stageRef?: RefObject<HTMLElement | null>;
  /** The page is live and this person may drive it. */
  enabled: boolean;
  immersive: boolean;
  inControl: boolean;
  /** Whether this pane just opened the page; asked once per page. */
  openedHere?: (browserSessionId: string) => boolean;
  onSession: (next: BrowserSessionView) => void;
  onError: (error: unknown) => void;
}) {
  // Two windows of one browser are one device to Station, but two panes.
  const [paneId] = useState(newPaneId);
  const [pane, setPane] = useState<BrowserViewportView | null>(null);
  const [fitting, setFitting] = useState(false);
  const id = record?.browserSessionId;
  const calls = useRef({ onSession, onError, openedHere });
  calls.current = { onSession, onError, openedHere };

  useEffect(() => {
    if (!enabled || !id) return;
    const take = (next: BrowserViewportView | null) => {
      if (next)
        setPane((before) =>
          before && (samePage(before, next) || keyboardOpened(before, next))
            ? before
            : next,
        );
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = (measure: () => void) => () => {
      clearTimeout(timer);
      timer = setTimeout(measure, SETTLE_MS);
    };
    if (!stageRef) {
      const measure = () =>
        take(paneViewport(window.innerWidth, window.innerHeight));
      measure();
      const resized = soon(measure);
      window.addEventListener('resize', resized);
      return () => {
        clearTimeout(timer);
        window.removeEventListener('resize', resized);
      };
    }
    const stage = immersive
      ? stageRef.current?.querySelector('.live-surface__stage')
      : stageRef.current;
    if (!stage) return;
    const measure = () => {
      const box = stage.getBoundingClientRect();
      take(paneViewport(box.width, box.height));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(soon(measure));
    observer.observe(stage);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [enabled, id, immersive, stageRef]);

  // A window brought back from the browser's memory said it was closed when it
  // left; it is as big as before, so nothing else would make it speak again.
  const [shownAgain, setShownAgain] = useState(0);
  const toldRef = useRef(false);
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) setShownAgain((times) => times + 1);
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);

  // Told on every change, watched or driven: it decides the page's size only
  // for the person in control, and Station knows who that is.
  // biome-ignore lint/correctness/useExhaustiveDependencies: shownAgain only asks for another report.
  useEffect(() => {
    if (!enabled || !id || !pane) return;
    let current = true;
    toldRef.current = true;
    const opened = calls.current.openedHere?.(id) === true;
    api
      .pane(id, {
        pane: paneId,
        viewport: pane,
        ...(opened ? { intent: 'opened' as const } : {}),
      })
      .then(
        (next) => {
          if (current) calls.current.onSession(next);
        },
        // An older Station has no such address; the button then sets the size.
        () => {},
      );
    return () => {
      current = false;
    };
  }, [api, enabled, id, pane, paneId, shownAgain]);

  // A closed pane's size must not decide anything later.
  useEffect(() => {
    if (!id) return;
    const gone = () => {
      if (!toldRef.current) return;
      toldRef.current = false;
      api.paneClosed(id, paneId).catch(() => {});
    };
    window.addEventListener('pagehide', gone);
    return () => {
      window.removeEventListener('pagehide', gone);
      gone();
    };
  }, [api, id, paneId]);

  const fits = !!pane && !!record && samePage(pane, record.viewport);
  const follows = !record?.fixedSize;
  // In control in another window of this browser is not in control here.
  const followed =
    inControl &&
    follows &&
    (record?.followedPane === undefined || record.followedPane === paneId);
  const waiting = enabled && !!pane && !fits && followed;
  const [overdue, setOverdue] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setOverdue(false);
      return;
    }
    const timer = setTimeout(() => setOverdue(true), FOLLOW_GRACE_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  /**
   * Control is being taken in this pane. Station hears which one it is: two
   * windows of one browser look the same to it, and so do a pane and the
   * floating view.
   */
  const naming = useRef(false);
  const taking = () => {
    if (!enabled || !id || !pane || naming.current) return;
    if (inControl && record?.followedPane === paneId) return;
    naming.current = true;
    api
      .pane(id, { pane: paneId, viewport: pane, intent: 'using' })
      .then((next) => calls.current.onSession(next))
      .catch(() => {})
      .finally(() => {
        naming.current = false;
      });
  };

  const fitNow = async () => {
    if (!id || !pane || fitting) return;
    setFitting(true);
    try {
      const next = await api
        .pane(id, { pane: paneId, viewport: pane, intent: 'fit' })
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
    taking,
    /** Take control, and fit the page to this screen. */
    fitNow,
    /** The page is another size than this screen, and nothing changes that by itself. */
    offersFit: enabled && !!pane && !fits && (!followed || overdue),
    /** Taking control lays the page out anew: the press that does it only does that. */
    refitsOnControl: enabled && !!pane && !fits && follows && !followed,
  };
}
