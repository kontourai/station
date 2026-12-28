import { useEffect, useEffectEvent, useState } from 'react';
import { toastStore } from '../../contexts/ToastContext';
import { CloseGlyph } from '../icons/Glyph';
import type { Notice } from './toast-plan';

export function ToastSummary({
  items,
  importantCount,
  reviewing,
  onReview,
}: {
  items: Notice[];
  importantCount: number;
  reviewing: boolean;
  onReview: () => void;
}) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const hide = () => {
    for (const item of items) toastStore.dismiss(item.id);
  };
  const settle = useEffectEvent(hide);
  const newest = items[0]?.id;
  const paused = reviewing || hover || focus || importantCount > 0;
  useEffect(() => {
    if (paused || !newest) return;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(settle, 8000);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', arm);
    };
  }, [newest, paused]);
  const label = items.length === 1 ? 'update' : 'updates';
  return (
    <fieldset
      aria-label="Grouped updates"
      className="notification-container__overflow toast-summary"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocusCapture={() => setFocus(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false);
      }}
    >
      <button
        type="button"
        className="toast-summary__review"
        onClick={onReview}
        aria-label={`Review ${items.length} ${label}`}
      >
        <span key={items.length} className="toast-summary__count">
          {items.length}
        </span>
        <span>
          {importantCount
            ? `${importantCount} important`
            : items.length === 1
              ? 'New update'
              : 'New updates'}
        </span>
        <span className="toast-summary__link">Review</span>
      </button>
      <button
        type="button"
        className="toast-card__dismiss"
        aria-label="Dismiss updates"
        onClick={hide}
      >
        <CloseGlyph />
      </button>
    </fieldset>
  );
}
