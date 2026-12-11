import { useLayoutEffect } from 'react';
import {
  type ShortcutWhen,
  useKeyboardShortcuts,
} from '../contexts/KeyboardShortcutsContext';
import { navigationStore } from '../contexts/navigation-store';
import {
  startStationHistory,
  stepStationHistory,
} from '../contexts/station-history';
import { useKeyboardShortcut } from './useKeyboardShortcut';

export const STATION_HISTORY_BACK_SHORTCUT = 'app.historyBack';
export const STATION_HISTORY_FORWARD_SHORTCUT = 'app.historyForward';

const SHELL_FOCUSED: ShortcutWhen = {
  not: { or: ['terminalFocused', 'browserFocused'] },
};

export function StationHistoryInput() {
  useLayoutEffect(startStationHistory, []);
  const { isMac } = useKeyboardShortcuts();
  const modifiers: ('cmd' | 'alt')[] = isMac ? ['cmd'] : ['alt'];
  // Coding's scoped shortcuts get first refusal on the same default chords.
  useKeyboardShortcut(
    STATION_HISTORY_BACK_SHORTCUT,
    isMac ? '[' : 'ArrowLeft',
    modifiers,
    'Go back in Station',
    () => navigationStore.traversalAwaitsGuard || stepStationHistory(-1),
    true,
    -10,
    SHELL_FOCUSED,
  );
  useKeyboardShortcut(
    STATION_HISTORY_FORWARD_SHORTCUT,
    isMac ? ']' : 'ArrowRight',
    modifiers,
    'Go forward in Station',
    () => navigationStore.traversalAwaitsGuard || stepStationHistory(1),
    true,
    -10,
    SHELL_FOCUSED,
  );
  return null;
}
