import type { ReactNode } from 'react';
import { CITATION_GLYPH } from './composer-mentions';

/**
 * Where a sent reply placed a citation (`[quote N](#station-cite=N)`): a
 * small marker that moves focus to quote N's card in the same message.
 */
export function SentCitationLink({
  id,
  children,
}: {
  id: number;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="sent-citation-link"
      onClick={(event) => {
        const card = event.currentTarget
          .closest('.message')
          ?.querySelector<HTMLElement>(`[data-sent-citation="${id}"]`);
        card?.scrollIntoView({ block: 'nearest' });
        card?.focus({ preventScroll: true });
      }}
    >
      <span aria-hidden="true">{CITATION_GLYPH}</span>
      {children}
    </button>
  );
}
