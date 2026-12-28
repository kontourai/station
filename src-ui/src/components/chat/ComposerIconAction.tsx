import { type ReactNode, useState } from 'react';
import { useLongPress } from '../../hooks/useLongPress';
import { Button } from '../Button';

/** Hover, focus and a touch hold reveal the same name without invoking the action. */
export function ComposerIconAction({
  label,
  children,
  onClick,
  className,
  expanded,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  className?: string;
  expanded?: boolean;
}) {
  const [showLabel, setShowLabel] = useState(false);
  const gesture = useLongPress({
    onLongPress: () => setShowLabel(true),
    onClick: () => {
      setShowLabel(false);
      onClick();
    },
  });
  return (
    <span
      className="composer-icon-action"
      data-label-visible={showLabel || undefined}
    >
      <Button
        variant="ghost"
        size="sm"
        className={className}
        aria-label={label}
        title={label}
        aria-haspopup={expanded === undefined ? undefined : 'dialog'}
        aria-expanded={expanded}
        onBlur={() => setShowLabel(false)}
        {...gesture}
        onPointerDown={(event) => {
          if (event.pointerType === 'touch' || event.pointerType === 'pen')
            event.preventDefault();
          gesture.onPointerDown(event);
        }}
      >
        {children}
      </Button>
      <span className="composer-icon-action__label" role="tooltip">
        {label}
      </span>
    </span>
  );
}

/** The button for saved drafts: there before the drafts' own code is. */
export function PortableDraftsTrigger({
  open,
  onOpen,
}: {
  open: boolean;
  onOpen: () => void;
}) {
  return (
    <ComposerIconAction
      label="Drafts"
      className="chat-input__drafts-button"
      expanded={open}
      onClick={onOpen}
    >
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M7 3h8l4 4v14H7z" />
        <path d="M15 3v5h4M10 12h6M10 16h6M3 7v14" />
      </svg>
    </ComposerIconAction>
  );
}
