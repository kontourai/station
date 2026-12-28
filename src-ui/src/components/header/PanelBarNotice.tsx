import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { withShortcutHint } from '../../contexts/KeyboardShortcutsContext';
import { useShortcutDisplayLookup } from '../../hooks/useKeyboardShortcut';
import { setPanelNotice } from '../../regions/panel-marks';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../state/AttachedNotice';

const SHOWN_MS = 4000;
/** Room for its sign and its text on the toolbar's height, in two lines. */
const WIDTH_PX = 176;
const done = () => setPanelNotice(null);

/** From the panels' buttons to the left, and over no control by half. */
function widthOverWholeControls(notice: Element): number {
  const end = notice.getBoundingClientRect().right;
  const start = end - WIDTH_PX;
  const cut = [
    ...(notice.closest('.app-toolbar')?.querySelectorAll('button, a') ?? []),
  ]
    .map((control) => control.getBoundingClientRect())
    .find((box) => box.left < start && box.right > start);
  return end - (cut?.left ?? start);
}

/**
 * Beside the panels' buttons, once the closed bar is gone: the panel opens
 * here. It lies in the toolbar's own row, so the page below stays free.
 */
function PanelBarNotice() {
  const text = withShortcutHint(
    'The bottom panel opens here',
    'panel.toggleBottom',
    useShortcutDisplayLookup(),
  );
  // Filled after mounting: a status that arrives with its text already in it
  // is not reliably announced.
  const [notice, setNotice] = useState<AttachedNoticeMessage | null>(null);
  const place = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(WIDTH_PX);
  useLayoutEffect(() => {
    if (place.current) setWidth(widthOverWholeControls(place.current));
  }, []);
  useEffect(() => {
    setNotice({ tone: 'info', text });
    // It goes by itself, or with the next press of the mouse or a key.
    const timer = window.setTimeout(done, SHOWN_MS);
    document.addEventListener('pointerdown', done, true);
    document.addEventListener('keydown', done, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', done, true);
      document.removeEventListener('keydown', done, true);
    };
  }, [text]);
  return (
    <div
      ref={place}
      className="app-toolbar__region-notice"
      style={{ inlineSize: width }}
    >
      <AttachedNotice notice={notice} />
    </div>
  );
}

let shown = 0;

/** Loaded with the press that hides the bar, never before. */
export function announcePanelBarHidden(): void {
  shown += 1;
  setPanelNotice(<PanelBarNotice key={shown} />);
}
