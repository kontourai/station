import type { ReactNode } from 'react';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { BranchGlyph, CopyGlyph } from '../icons/Glyph';
import './MessageActionBar.css';

export function MessageActionBar({
  copy,
  fork,
  children,
}: {
  copy?: { label: string; onSelect: () => void };
  /**
   * The classic icon. With Details, Fork and Edit and resend are rows of the
   * message's ⋯: a bubble keeps two buttons beside it, copy and ⋯.
   */
  fork?: () => void;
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
      {children}
    </fieldset>
  );
}
