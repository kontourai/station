import type { RefObject } from 'react';
import type { WorkStatusTone } from '../../views/home/work-status';
import './SessionContextChip.css';

export function SessionContextChip({
  status,
  triggerRef,
  expanded,
  onOpen,
}: {
  status: { word: string; text: string; tone: WorkStatusTone } | null;
  triggerRef: RefObject<HTMLButtonElement | null>;
  expanded: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      ref={triggerRef}
      type="button"
      className="session-context-chip"
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-label={status ? `Details — ${status.text}` : 'Details'}
      title={status ? `Details — ${status.text}` : 'Details'}
      data-no-dock-drag=""
      data-tone={status?.tone}
      onClick={(event) => {
        // The header row is also the dock's click-to-toggle surface.
        event.stopPropagation();
        onOpen();
      }}
    >
      <span className="session-context-chip__dot" aria-hidden="true" />
      <span className="session-context-chip__word">
        {status ? status.word : 'Details'}
      </span>
    </button>
  );
}
