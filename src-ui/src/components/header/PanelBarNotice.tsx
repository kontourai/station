import { useEffect, useState } from 'react';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../state/AttachedNotice';

const SHOWN_MS = 8000;

/** Under the bottom panel's button, once its closed bar is gone: it opens here. */
export function PanelBarNotice({
  text,
  onDone,
}: {
  text: string;
  onDone: () => void;
}) {
  // Filled after mounting: a status that arrives with its text already in it
  // is not reliably announced.
  const [notice, setNotice] = useState<AttachedNoticeMessage | null>(null);
  useEffect(() => {
    setNotice({
      tone: 'info',
      text,
      onDismiss: onDone,
    });
    const timer = window.setTimeout(onDone, SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [onDone, text]);
  return (
    <AttachedNotice
      place="over"
      notice={notice}
      className="app-toolbar__region-notice"
    />
  );
}
