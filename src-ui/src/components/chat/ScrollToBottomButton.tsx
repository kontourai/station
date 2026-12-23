import {
  type CSSProperties,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { WarningGlyph } from '../icons/Glyph';

/**
 * Scroll to bottom shows once more of the transcript than this lies below
 * the view: a third of what the reader can see, and never less than 160px
 * (about seven lines), so a nudge away from the end or a few pixels of
 * overscroll does not raise it.
 */
export function scrollToBottomShowDistance(viewHeight: number) {
  return Math.max(160, viewHeight / 3);
}

/**
 * Whether the transcript's end is far enough below the view for Scroll to
 * bottom. Once far, it stays so until the reader is back within half the
 * distance, so content re-measuring around the threshold cannot blink it.
 */
export function useEndFarBelowView(
  scrollElement: RefObject<HTMLElement | null>,
  /** The chat shown: another chat's distance says nothing about this one. */
  chatId: string,
  /**
   * The reader is away from the end. A jump or a restored position puts them
   * there before the transcript's scroll event says how far.
   */
  away: boolean,
  /**
   * How much of what lies below is the reader's own doing: what a row they
   * opened at the end, and still hold there, added under them. That is the
   * end with a row open, not a place to come back from.
   */
  openedAtEnd: () => number,
) {
  const [far, setFar] = useState(false);
  const openedAtEndRef = useRef(openedAtEnd);
  openedAtEndRef.current = openedAtEnd;
  useLayoutEffect(() => {
    void chatId;
    // The button only appears away from the end. While following a reply,
    // avoid a second layout read on every streaming row resize.
    if (!away) return;
    const element = scrollElement.current;
    if (!element) return;
    const measure = () => {
      // Not showing (a phone's Inbox covers the reader): nothing to measure,
      // and the last measurement stands.
      if (!element.clientHeight) return;
      const below =
        element.scrollHeight -
        element.scrollTop -
        element.clientHeight -
        openedAtEndRef.current();
      const show = scrollToBottomShowDistance(element.clientHeight);
      setFar((current) => below > (current ? show / 2 : show));
    };
    setFar(false);
    measure();
    element.addEventListener('scroll', measure, { passive: true });
    if (typeof ResizeObserver === 'undefined')
      return () => {
        element.removeEventListener('scroll', measure);
      };
    // The view resizing (a keyboard) and content growing below a reader who
    // is away (a new reply) change the distance without a scroll.
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    for (const child of element.children) sizes.observe(child);
    // A row that leaves resizes nothing that is watched: look once the
    // frame has laid out, not here, where reading would force a layout.
    let frame = 0;
    const children = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.removedNodes)
          if (node instanceof Element) sizes.unobserve(node);
        for (const node of record.addedNodes)
          if (node instanceof Element) sizes.observe(node);
      }
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    });
    children.observe(element, { childList: true });
    return () => {
      element.removeEventListener('scroll', measure);
      sizes.disconnect();
      children.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scrollElement, chatId, away]);
  return far;
}

/** What a reader presses in a transcript: these keep their whole target. */
const TRANSCRIPT_CONTROL = 'button, [role="button"], summary, a[href]';
/** A control gives way to the button only by less than this share of its box. */
const COVERED_SHARE = 0.2;
/** Room left between the lifted button and the control it rose above. */
const LIFT_GAP = 8;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The transcript controls whose box the button at `box` covers by more than
 * `COVERED_SHARE`. */
function controlsCovered(button: Element, box: Box): DOMRect[] {
  const controls = new Set<Element>();
  for (const x of [box.left + 2, (box.left + box.right) / 2, box.right - 2])
    for (const y of [box.top + 2, (box.top + box.bottom) / 2, box.bottom - 2])
      for (const element of document.elementsFromPoint(x, y)) {
        const control = element.closest(TRANSCRIPT_CONTROL);
        if (control && control !== button && !button.contains(control))
          controls.add(control);
      }
  return [...controls]
    .map((control) => control.getBoundingClientRect())
    .filter((rect) => {
      const covered =
        Math.max(
          0,
          Math.min(rect.right, box.right) - Math.max(rect.left, box.left),
        ) *
        Math.max(
          0,
          Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top),
        );
      return covered >= rect.width * rect.height * COVERED_SHARE;
    });
}

/**
 * Where Scroll to bottom stands while a control of the transcript is under
 * its corner. The button floats over the transcript's trailing corner, which
 * is also where a code block's Copy and a reply's actions end; over words that
 * is fine for the moment it lasts, but over another control it took part of
 * that control's target. So it rises just above that control, keeping both
 * targets whole and the way back offered, and settles once the control has
 * scrolled clear. Only when rising would put it over another control, or more
 * than two of its own heights up, does it step aside instead. A row-wide
 * control that loses a corner of its target keeps the rest, and does not move
 * it.
 */
function useControlUnder(
  buttonRef: RefObject<HTMLButtonElement | null>,
  shown: boolean,
) {
  const [place, setPlace] = useState({ lift: 0, yielding: false });
  const liftRef = useRef(0);
  const lookRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!shown || !button || typeof document.elementsFromPoint !== 'function') {
      liftRef.current = 0;
      setPlace({ lift: 0, yielding: false });
      return;
    }
    let frame = 0;
    const settle = (lift: number, yielding: boolean) => {
      liftRef.current = lift;
      setPlace((last) =>
        last.lift === lift && last.yielding === yielding
          ? last
          : { lift, yielding },
      );
    };
    const look = () => {
      frame = 0;
      const box = button.getBoundingClientRect();
      if (!box.width || !box.height) return;
      // Measured where it rests, whatever lift it has now.
      const lift = liftRef.current;
      const rest = {
        left: box.left,
        right: box.right,
        top: box.top + lift,
        bottom: box.bottom + lift,
      };
      const under = controlsCovered(button, rest);
      if (!under.length) return settle(0, false);
      const rise =
        Math.ceil(rest.bottom - Math.min(...under.map((rect) => rect.top))) +
        LIFT_GAP;
      const risen = {
        ...rest,
        top: rest.top - rise,
        bottom: rest.bottom - rise,
      };
      if (
        rise > 2 * box.height + LIFT_GAP ||
        controlsCovered(button, risen).length
      )
        return settle(0, true);
      settle(rise, false);
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(look);
    };
    look();
    lookRef.current = schedule;
    // Scroll events do not bubble: the transcript's own, or the page's for
    // a record the page scrolls, are both seen from the document.
    document.addEventListener('scroll', schedule, {
      capture: true,
      passive: true,
    });
    window.addEventListener('resize', schedule);
    return () => {
      lookRef.current = null;
      document.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [buttonRef, shown]);
  // Rows also move without a scroll (a reply growing above them): each
  // render looks again, once a frame at most.
  useLayoutEffect(() => {
    lookRef.current?.();
  });
  return place;
}

interface ScrollToBottomButtonProps {
  /** A message of the reader's was not sent, and says so at the end. */
  notice?: boolean;
  /** Whether the reader needs it. It stays for its exit after this clears. */
  shown: boolean;
  onClick: () => void;
  /**
   * The list scrolls in its own box: the control hangs in that box's bottom
   * trailing corner from a zero-height host placed after the scroller, so
   * showing or hiding it resizes nothing.
   */
  corner: boolean;
}

export function ScrollToBottomButton({
  shown,
  notice = false,
  onClick,
  corner,
}: ScrollToBottomButtonProps) {
  const [present, setPresent] = useState(shown);
  if (shown && !present) setPresent(true);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { lift, yielding } = useControlUnder(buttonRef, shown && present);
  useLayoutEffect(() => {
    if (shown || !present) return;
    // The stylesheet's exit runs on `data-leaving`. With none running (a DOM
    // without animations) it is over already.
    const exit = buttonRef.current?.getAnimations?.() ?? [];
    if (exit.length === 0) {
      setPresent(false);
      return;
    }
    let current = true;
    void Promise.allSettled(exit.map((animation) => animation.finished)).then(
      () => {
        if (current) setPresent(false);
      },
    );
    return () => {
      current = false;
    };
  }, [shown, present]);
  if (!present) return null;
  const label = notice ? 'Not sent. Scroll to the message' : 'Scroll to bottom';
  const button = (
    <button
      ref={buttonRef}
      type="button"
      className="chat-scroll-to-bottom"
      data-leaving={!shown || undefined}
      data-yielding={(shown && yielding) || undefined}
      data-lifted={(shown && lift > 0) || undefined}
      style={
        shown && lift > 0
          ? ({ '--chat-scroll-to-bottom-lift': `${lift}px` } as CSSProperties)
          : undefined
      }
      aria-hidden={!shown || undefined}
      tabIndex={shown ? undefined : -1}
      onClick={shown ? onClick : undefined}
      data-notice={notice || undefined}
      title={label}
      aria-label={label}
    >
      {notice ? (
        <>
          <WarningGlyph />
          <span>Not sent</span>
        </>
      ) : null}
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
      >
        <path
          d="M8 3v10m-4-4 4 4 4-4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
  return corner ? (
    <div className="chat-scroll-to-bottom-host">{button}</div>
  ) : (
    button
  );
}
