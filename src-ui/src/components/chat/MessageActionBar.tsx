import type { ReactNode } from 'react';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { BranchGlyph, CopyGlyph, EditGlyph } from '../icons/Glyph';
import './MessageActionBar.css';

export function MessageActionBar({
  copy,
  fork,
  edit,
  children,
}: {
  copy?: { label: string; onSelect: () => void };
  /** The classic icon; Chat workspace offers Edit and resend in its place. */
  fork?: () => void;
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
      {fork && (
        <button
          type="button"
          aria-label="Fork from this answer"
          title="Fork from this answer"
          onClick={fork}
        >
          <BranchGlyph />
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
