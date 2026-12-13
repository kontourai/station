import { useChatWorkspacePreview } from '../app-shell/chat-workspace-preview';
import { formatShortcutChord } from '../contexts/KeyboardShortcutsContext';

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
        <kbd className="command-palette__key">↑↓</kbd> Move
      </li>
      <li>
        <kbd className="command-palette__key">Enter</kbd> Open
      </li>
      <li>
        <kbd className="command-palette__key">{`${modifier}Enter`}</kbd> Open
        beside
      </li>
      {chatWorkspace && (
        <li>
          <kbd className="command-palette__key">{`${modifier}C`}</kbd> Copy link
        </li>
      )}
      <li className="command-palette__legend-end">
        Searches settings, chats, apps and actions. Type{' '}
        <kbd className="command-palette__key">&gt;</kbd> for actions only
      </li>
    </ul>
  );
}
