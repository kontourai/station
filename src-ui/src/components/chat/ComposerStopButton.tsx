import type { Ref } from 'react';

export function ComposerStopButton({
  onCancel,
  stopPending = false,
  disabled = false,
  buttonRef,
  label = 'Stop the current turn',
}: {
  onCancel: () => void;
  stopPending?: boolean;
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  /** What this button stops, for its accessible name and tooltip. */
  label?: string;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={() => {
        if (!stopPending) onCancel();
      }}
      tabIndex={0}
      // Not `disabled` while it stops: that would drop keyboard focus before
      // the message box can take it.
      disabled={disabled}
      aria-disabled={stopPending || undefined}
      aria-busy={stopPending || undefined}
      className="send-button chat-input__stop-btn"
      aria-label={
        stopPending ? 'Stop requested — waiting for the engine' : label
      }
      title={stopPending ? 'Stop requested — waiting for the engine' : label}
    >
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        aria-hidden="true"
        focusable="false"
      >
        <rect x="7" y="7" width="10" height="10" rx="2" />
      </svg>
    </button>
  );
}
