import { useId } from 'react';
import { PinMark } from './pin-mark';
import { useCustomizePins } from './useCustomizePins';

/**
 * A card's Pin: promotes the item to the sidebar, or takes it back
 * (`navigation-08` change 5). One name for both states, with the state in
 * `aria-pressed`, so a screen reader hears a toggle and not a button that
 * changes its words under it.
 *
 * When pins cannot be changed it stays on the card and stays focusable
 * (`aria-disabled`, not `disabled`, which takes a control out of the tab order
 * and shows no reason in several engines). Pressing it does nothing; its
 * reason shows on hover and on focus and is its accessible description. The
 * reason says which state it is: no signed-in person, preferences that did not
 * load, a Station too old to save pins, or a full list.
 */
export function PinToggle({ id, label }: { id: string; label: string }) {
  const pins = useCustomizePins();
  const reasonId = useId();
  const pinned = pins.isPinned(id);
  // A pinned item can always be unpinned unless nothing can be saved at all.
  const reason = pinned ? pins.unavailableReason : pins.pinBlockedReason(id);
  return (
    <span className="customize-card__pin-wrap">
      <button
        type="button"
        className={`customize-card__pin${pinned ? ' customize-card__pin--on' : ''}`}
        aria-pressed={pinned}
        aria-label={`Pin ${label} to sidebar`}
        aria-disabled={reason ? true : undefined}
        aria-describedby={reason ? reasonId : undefined}
        title={
          reason ? undefined : pinned ? 'Unpin from sidebar' : 'Pin to sidebar'
        }
        onClick={() => {
          if (reason) return;
          if (pinned) pins.unpin(id);
          else pins.pin(id);
        }}
      >
        <PinMark />
      </button>
      {reason ? (
        <span
          id={reasonId}
          role="tooltip"
          className="customize-card__pin-reason"
        >
          {reason}
        </span>
      ) : null}
    </span>
  );
}
