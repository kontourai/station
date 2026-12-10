import type { ReactNode } from 'react';
import { Button } from '../Button';
import { WarningGlyph } from '../icons/Glyph';
import './WarningNote.css';

export function WarningNote({
  children,
  onHide,
  onRetry,
  retrying,
}: {
  children: ReactNode;
  onHide?: () => void;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  return (
    <div className="warning-note">
      <WarningGlyph />
      <span role="status" className="warning-note__message">
        {children}
      </span>
      {onRetry && (
        <Button size="sm" variant="ghost" pending={retrying} onClick={onRetry}>
          Retry
        </Button>
      )}
      {onHide && (
        <Button size="sm" variant="ghost" onClick={onHide}>
          Hide until it changes
        </Button>
      )}
    </div>
  );
}
