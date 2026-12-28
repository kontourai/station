import { useEffect, useRef, useState } from 'react';
import './UnconfirmedDiscardConfirm.css';

/**
 * Discard…, asked from a message's menu, and its confirmation. Focus moves
 * into the confirmation when it opens, and Keep it hands it back to the menu.
 */
export function useUnconfirmedDiscard() {
  const [open, setOpen] = useState(false);
  const askedFrom = useRef<HTMLElement>(null);
  return {
    open,
    ask: (trigger: HTMLElement) => {
      askedFrom.current = trigger;
      setOpen(true);
    },
    keep: () => {
      setOpen(false);
      askedFrom.current?.focus();
    },
  };
}

/**
 * The one confirmation for discarding a message that may have reached the
 * agent (#3596), on its bubble and in the outbox list alike: the risk first, then Keep it or the
 * explicit "I checked, discard it". It takes focus when it opens (on Keep
 * it, the safe choice), so a keyboard or screen reader user lands on the
 * question rather than on the page.
 */
export function UnconfirmedDiscardConfirm({
  busy = false,
  onKeep,
  onConfirm,
}: {
  busy?: boolean;
  onKeep: () => void;
  onConfirm: () => void;
}) {
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    keepRef.current?.focus();
  }, []);
  return (
    <fieldset
      className="unconfirmed-discard"
      aria-label="Discard this message?"
    >
      <p className="unconfirmed-discard__risk">
        It may already have reached the agent. Discarding removes it from this
        device only: it does not stop anything the agent started, and it is
        never sent again.
      </p>
      <span className="unconfirmed-discard__actions">
        <button
          ref={keepRef}
          type="button"
          className="unconfirmed-discard__button"
          onClick={onKeep}
        >
          Keep it
        </button>
        <button
          type="button"
          className="unconfirmed-discard__button unconfirmed-discard__button--danger"
          disabled={busy}
          onClick={onConfirm}
        >
          I checked, discard it
        </button>
      </span>
    </fieldset>
  );
}
