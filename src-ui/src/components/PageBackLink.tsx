import { InlineLink } from './InlineLink';
import { ArrowLeftGlyph } from './icons/Glyph';
import './PageBackLink.css';

/**
 * The way back from a page under a list (an engine's page, Add engine) to the
 * list it came from, named for that list: "‹ Engines". The header's small
 * eyebrow also links back, but on a phone it is easy to miss, so a page that
 * sits under a list shows this at its top.
 */
export function PageBackLink({ to, label }: { to: string; label: string }) {
  return (
    <nav className="page-back-link" aria-label="Back">
      <InlineLink to={to} className="page-back-link__link">
        <ArrowLeftGlyph aria-hidden="true" />
        {label}
      </InlineLink>
    </nav>
  );
}
