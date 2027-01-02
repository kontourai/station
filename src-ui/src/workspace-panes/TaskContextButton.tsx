import { IconButton } from '../components/IconButton';
import {
  DocumentGlyph,
  MessageGlyph,
  WarningGlyph,
} from '../components/icons/Glyph';

export function TaskContextButton({
  included,
  disabled,
  changed,
  reviewing,
  onClick,
}: {
  included: boolean;
  disabled: boolean;
  changed?: boolean;
  reviewing?: boolean;
  onClick(): void;
}) {
  const label = !included
    ? 'Message only. Add Task context'
    : changed
      ? 'Brief changed'
      : reviewing
        ? 'Task context'
        : 'Use message only';
  return (
    <IconButton
      className="room-composer__tool"
      aria-label={label}
      aria-haspopup={included && reviewing ? 'dialog' : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      {!included ? (
        <MessageGlyph />
      ) : changed ? (
        <WarningGlyph />
      ) : (
        <DocumentGlyph />
      )}
    </IconButton>
  );
}
