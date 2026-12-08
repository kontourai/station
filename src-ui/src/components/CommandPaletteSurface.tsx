import type {
  CSSProperties,
  KeyboardEventHandler,
  ReactNode,
  Ref,
} from 'react';
import './CommandPalette.css';

export function CommandPaletteOverlay({
  onClose,
  sheet = false,
  children,
}: {
  onClose: () => void;
  sheet?: boolean;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss; keyboard path is Escape.
    <div
      className={
        sheet
          ? 'command-palette-overlay command-palette-overlay--sheet'
          : 'command-palette-overlay'
      }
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
  sheet = false,
  children,
}: {
  id?: string;
  label: string;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
  panelRef?: Ref<HTMLDivElement>;
  bounds?: Pick<CSSProperties, 'top' | 'left' | 'width' | 'height'>;
  sheet?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      ref={panelRef}
      id={id}
      className={[
        'command-palette',
        bounds && 'chat-palette',
        sheet && 'command-palette--sheet',
      ]
        .filter(Boolean)
        .join(' ')}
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
