import { type RefObject, useLayoutEffect, useRef, useState } from 'react';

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
  const measureRef = useRef<(() => void) | null>(null);
  const openedAtEndRef = useRef(openedAtEnd);
  openedAtEndRef.current = openedAtEnd;
  useLayoutEffect(() => {
    void chatId;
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
    measureRef.current = measure;
    element.addEventListener('scroll', measure, { passive: true });
    if (typeof ResizeObserver === 'undefined')
      return () => {
        measureRef.current = null;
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
      measureRef.current = null;
      element.removeEventListener('scroll', measure);
      sizes.disconnect();
      children.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scrollElement, chatId]);
  useLayoutEffect(() => {
    if (away) measureRef.current?.();
  }, [away]);
  return far;
}

interface ScrollToBottomButtonProps {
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
  onClick,
  corner,
}: ScrollToBottomButtonProps) {
  const [present, setPresent] = useState(shown);
  if (shown && !present) setPresent(true);
  const buttonRef = useRef<HTMLButtonElement>(null);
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
  const button = (
    <button
      ref={buttonRef}
      type="button"
      className="chat-scroll-to-bottom"
      data-leaving={!shown || undefined}
      aria-hidden={!shown || undefined}
      tabIndex={shown ? undefined : -1}
      onClick={shown ? onClick : undefined}
      title="Scroll to bottom"
      aria-label="Scroll to bottom"
    >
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
