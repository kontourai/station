import { useChatWorkspacePreview } from '../app-shell/chat-workspace-preview';
import { formatShortcutChord } from '../contexts/KeyboardShortcutsContext';
import { Keycap } from './Keycap';

/**
 * The palette's own keys, drawn as its footer (`navigation-22` 6). Not drawn
 * for a finger-only pointer or on a phone, where the sheet has no footer.
 */
export default function PaletteKeyLegend() {
  // The platform's own spelling of the command key, so the hint matches the
  // chord a person presses.
  const modifier = formatShortcutChord(['cmd'], '');
  const chatWorkspace = useChatWorkspacePreview().enabled;
  return (
    <ul className="command-palette__legend" aria-label="Palette keys">
      <li>
        <Keycap>↑↓</Keycap> Move
      </li>
      <li>
        <Keycap>Enter</Keycap> Open
      </li>
      <li>
        <Keycap>{`${modifier}Enter`}</Keycap> Open beside
      </li>
      {chatWorkspace && (
        <li>
          <Keycap>{`${modifier}C`}</Keycap> Copy link
        </li>
      )}
      <li className="command-palette__legend-end">
        Searches settings, chats, apps and actions. Type <Keycap>&gt;</Keycap>{' '}
        for actions only
      </li>
    </ul>
  );
}
