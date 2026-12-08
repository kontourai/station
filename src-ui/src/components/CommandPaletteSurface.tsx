import type {
  CSSProperties,
  KeyboardEventHandler,
  ReactNode,
  Ref,
} from 'react';
import './CommandPalette.css';

export function CommandPaletteOverlay({
  onClose,
  children,
}: {
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss; keyboard path is Escape.
    <div
      className="command-palette-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {children}
    </div>
  );
}

export function CommandPalettePanel({
  id,
  label,
  onKeyDown,
  panelRef,
  bounds,
  children,
}: {
  id?: string;
  label: string;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
  panelRef?: Ref<HTMLDivElement>;
  bounds?: Pick<CSSProperties, 'top' | 'left' | 'width' | 'height'>;
  children: ReactNode;
}) {
  return (
    <div
      ref={panelRef}
      id={id}
      className={bounds ? 'command-palette chat-palette' : 'command-palette'}
      style={bounds}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}
