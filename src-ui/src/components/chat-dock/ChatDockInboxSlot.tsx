import type { CSSProperties } from 'react';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';

/**
 * The desktop inbox's width when its column has a ceiling (the preview
 * column): the person's chosen width, or the one being dragged, within the
 * panel's 240px floor and that ceiling. Without a ceiling the stylesheet
 * sizes the column.
 */
export function chatDockInboxWidth(
  maxWidth: number | undefined,
  chosenWidth: number,
): number | undefined {
  return maxWidth === undefined
    ? undefined
    : Math.min(maxWidth, Math.max(240, chosenWidth));
}

export function chatDockInboxSizeStyle(
  width: number | undefined,
): CSSProperties | undefined {
  return width === undefined
    ? undefined
    : ({ '--chat-dock-inbox-size': `${width}px` } as CSSProperties);
}

/**
 * Holds the inbox's column while the panel's chunk loads, at the width the
 * panel will take, so the conversation beside it does not move when it
 * arrives. Empty: the panel brings its own surface and entrance.
 *
 * Both boxes use the workspace rules in index.css, available before the
 * Inbox rows or panel load.
 */
export function ChatDockInboxSlot({ maxWidth }: { maxWidth?: number }) {
  const { chatInboxWidth } = useDeviceSettings();
  return (
    <div
      className="chat-dock-inbox-slot"
      aria-hidden="true"
      style={chatDockInboxSizeStyle(
        chatDockInboxWidth(maxWidth, chatInboxWidth),
      )}
    />
  );
}
