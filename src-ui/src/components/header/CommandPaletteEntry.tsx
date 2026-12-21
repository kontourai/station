import {
  formatShortcutChord,
  useOptionalShortcutRegistry,
} from '../../contexts/KeyboardShortcutsContext';
import { KERNEL_RESERVED_SHORTCUTS } from '../../contexts/kernelReservedShortcuts';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useLocale } from '../../i18n/LocaleContext';
import { SearchGlyph } from '../icons/Glyph';
import { Keycap } from '../Keycap';

/**
 * The visible way into the command palette (#4694). Before this the palette
 * opened only from its keyboard shortcut, so a phone or tablet without a
 * keyboard could not reach it.
 *
 * The button passes itself as the trigger: a tapped button is not focused on
 * every touch platform, and the palette returns focus to whatever opened it.
 * On a phone it is a glyph-only control so the toolbar row keeps its width;
 * desktop also includes the configured shortcut in the accessible name.
 */
export function CommandPaletteEntry() {
  const locale = useLocale();
  const label = locale.ui('Search or run a command');
  const isMobile = useIsMobile();
  const display =
    useOptionalShortcutRegistry()?.getDisplay(
      KERNEL_RESERVED_SHORTCUTS.commandPalette.id,
    ) ?? '';
  // The current binding, which Settings can change or clear. The header also
  // renders in fixtures without the shortcut provider; it shows no chord there.
  const chord = isMobile || display === 'Not set' ? '' : display;
  // Until the palette registers its shortcut there is no binding to show
  // (`''`); the default chord's width is held, unseen, so the pill does not
  // grow into the toolbar a moment after first paint.
  const { binding } = KERNEL_RESERVED_SHORTCUTS.commandPalette;
  const pendingChord =
    !isMobile && display === ''
      ? formatShortcutChord(binding.modifiers, binding.key)
      : '';
  return (
    <button
      {...locale.textProps}
      type="button"
      className={
        isMobile
          ? 'app-toolbar__icon-btn app-toolbar__palette-entry app-toolbar__palette-entry--compact'
          : 'app-toolbar__palette-entry'
      }
      aria-label={chord ? `${label} ${chord}` : label}
      aria-haspopup="dialog"
      title={chord ? `${label} (${chord})` : label}
      onClick={(event) =>
        window.dispatchEvent(
          new CustomEvent('open-command-palette', {
            detail: { trigger: event.currentTarget },
          }),
        )
      }
    >
      <SearchGlyph />
      {!isMobile && (
        <span className="app-toolbar__palette-entry-label">{label}</span>
      )}
      {chord && ' '}
      {chord && (
        <Keycap className="app-toolbar__palette-entry-chord">{chord}</Keycap>
      )}
      {pendingChord && (
        <Keycap className="app-toolbar__palette-entry-chord app-toolbar__palette-entry-chord--pending">
          {pendingChord}
        </Keycap>
      )}
    </button>
  );
}
