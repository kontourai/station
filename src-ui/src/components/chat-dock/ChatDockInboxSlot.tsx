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
 * Its rule is the panel's own (`ChatDockInboxPanel.css`), which reaches the
 * dock with the inbox rows it already loads. Importing the sheet here split
 * it into a chunk of its own: one more request on a cold Home.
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
