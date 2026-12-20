import type { ReactNode } from 'react';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { CopyGlyph, EditGlyph } from '../icons/Glyph';
import './MessageActionBar.css';

export function MessageActionBar({
  copy,
  edit,
  children,
}: {
  copy?: { label: string; onSelect: () => void };
  edit?: () => void;
  children?: ReactNode;
}) {
  const coarse = useCoarsePointer();
  return (
    <fieldset
      className="message-action-bar"
      aria-label="Message actions"
      data-coarse={coarse || undefined}
    >
      {copy && (
        <button
          type="button"
          aria-label={copy.label}
          title={copy.label}
          onClick={copy.onSelect}
        >
          <CopyGlyph />
        </button>
      )}
      {edit && (
        <button
          type="button"
          aria-label="Edit and resend"
          title="Edit and resend"
          onClick={edit}
        >
          <EditGlyph />
        </button>
      )}
      {children}
    </fieldset>
  );
}
