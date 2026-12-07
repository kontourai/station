import type { ReactNode } from 'react';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { BranchGlyph, CopyGlyph, RefreshGlyph } from '../icons/Glyph';
import './MessageActionBar.css';

export function MessageActionBar({
  copy,
  regenerate,
  fork,
  children,
}: {
  copy?: { label: string; onSelect: () => void };
  regenerate?: () => void;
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
      {regenerate && (
        <button
          type="button"
          aria-label="Regenerate"
          title="Regenerate"
          onClick={regenerate}
        >
          <RefreshGlyph />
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
