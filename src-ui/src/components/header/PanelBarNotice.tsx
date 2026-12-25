import { useEffect, useState } from 'react';
import { withShortcutHint } from '../../contexts/KeyboardShortcutsContext';
import { useShortcutDisplayLookup } from '../../hooks/useKeyboardShortcut';
import { setPanelNotice } from '../../regions/panel-marks';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../state/AttachedNotice';

const SHOWN_MS = 5000;
const done = () => setPanelNotice(null);

/** Under the bottom panel's button, once its closed bar is gone: it opens here. */
function PanelBarNotice() {
  const text = withShortcutHint(
    'The bottom panel opens here',
    'panel.toggleBottom',
    useShortcutDisplayLookup(),
  );
  // Filled after mounting: a status that arrives with its text already in it
  // is not reliably announced.
  const [notice, setNotice] = useState<AttachedNoticeMessage | null>(null);
  useEffect(() => {
    setNotice({ tone: 'info', text, onDismiss: done });
    // It lies over the page, so it goes by itself, or with the next press.
    const timer = window.setTimeout(done, SHOWN_MS);
    document.addEventListener('pointerdown', done, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', done, true);
    };
  }, [text]);
  return (
    <AttachedNotice
      place="over"
      notice={notice}
      className="app-toolbar__region-notice"
    />
  );
}

let shown = 0;

/** Loaded with the press that hides the bar, never before. */
export function announcePanelBarHidden(): void {
  shown += 1;
  setPanelNotice(<PanelBarNotice key={shown} />);
}
