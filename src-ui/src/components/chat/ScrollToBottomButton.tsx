import { useLayoutEffect, useRef } from 'react';
import { prefersInstantScroll } from './animateScrollToBottom';

interface ScrollToBottomButtonProps {
  onClick: () => void;
  labelled?: boolean;
  quiet?: boolean;
}

const FADE_IN_MS = 150;

export function ScrollToBottomButton({
  onClick,
  labelled = false,
  quiet = false,
}: ScrollToBottomButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!button || typeof button.animate !== 'function') return;
    if (prefersInstantScroll()) return;
    button.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: FADE_IN_MS,
      easing: 'ease-out',
    });
  }, []);
  return (
    <button
      ref={buttonRef}
      type="button"
      className="chat-scroll-to-bottom"
      data-labelled={labelled || undefined}
      data-quiet={quiet || undefined}
      onClick={onClick}
      title="Scroll to bottom"
      aria-label={labelled ? 'Latest' : 'Scroll to bottom'}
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
      {labelled && <span>Latest</span>}
    </button>
  );
}
