import { useChatWorkspacePreview } from '../app-shell/chat-workspace-preview';
import { formatShortcutChord } from '../contexts/KeyboardShortcutsContext';
import { useLocale } from '../i18n/LocaleContext';
import { Keycap } from './Keycap';

/**
 * The palette's own keys, drawn as its footer (`navigation-22` 6). Not drawn
 * for a finger-only pointer or on a phone, where the sheet has no footer.
 */
export default function PaletteKeyLegend() {
  const locale = useLocale();
  // The platform's own spelling of the command key, so the hint matches the
  // chord a person presses.
  const modifier = formatShortcutChord(['cmd'], '');
  const chatWorkspace = useChatWorkspacePreview().enabled;
  return (
    <ul
      {...locale.textProps}
      className="command-palette__legend"
      aria-label={locale.ui('Palette keys')}
    >
      <li>
        <Keycap>↑↓</Keycap> {locale.ui('Move')}
      </li>
      <li>
        <Keycap>Enter</Keycap> {locale.ui('Open')}
      </li>
      <li>
        <Keycap>{`${modifier}Enter`}</Keycap> {locale.ui('Open beside')}
      </li>
      {chatWorkspace && (
        <li>
          <Keycap>{`${modifier}C`}</Keycap> {locale.ui('Copy link')}
        </li>
      )}
      <li className="command-palette__legend-end">
        {locale.ui('Searches settings, chats, apps and actions. Type')}{' '}
        <Keycap>&gt;</Keycap> {locale.ui('for actions only')}
      </li>
    </ul>
  );
}
