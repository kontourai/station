import { PinGlyph } from '../../components/icons/Glyph';
import { useCustomizePins } from './useCustomizePins';

/**
 * A card's Pin: promotes the item to the sidebar, or takes it back
 * (`navigation-08` change 5). One name for both states, with the state in
 * `aria-pressed`, so a screen reader hears a toggle and not a button that
 * changes its words under it.
 */
export function PinToggle({ id, label }: { id: string; label: string }) {
  const pins = useCustomizePins();
  const pinned = pins.isPinned(id);
  return (
    <button
      type="button"
      className={`customize-card__pin${pinned ? ' customize-card__pin--on' : ''}`}
      aria-pressed={pinned}
      aria-label={`Pin ${label} to sidebar`}
      title={
        pins.available
          ? pinned
            ? 'Unpin from sidebar'
            : 'Pin to sidebar'
          : 'Pins are saved with your account'
      }
      disabled={!pins.available}
      onClick={() => (pinned ? pins.unpin(id) : pins.pin(id))}
    >
      <PinGlyph />
    </button>
  );
}
