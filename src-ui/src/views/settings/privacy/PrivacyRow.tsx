import type { ComponentProps, ReactNode } from 'react';
import {
  ExternalLinkGlyph,
  WarningGlyph,
} from '../../../components/icons/Glyph';
import { PageRow } from '../../../components/PageRow';
import './PrivacyPage.css';

/** `out`: something leaves this computer. `none`: nothing does. */
export type PrivacyMark = 'out' | 'none' | 'trouble';

const MARKS: Record<PrivacyMark, { glyph: ReactNode; words: string }> = {
  out: { glyph: <ExternalLinkGlyph />, words: 'Something is sent' },
  none: { glyph: '–', words: 'Nothing is sent' },
  trouble: { glyph: <WarningGlyph />, words: 'It doesn’t arrive' },
};

/** One line of the Privacy page: who gets something, and what. */
export function PrivacyRow({
  mark,
  value,
  ...row
}: Omit<ComponentProps<typeof PageRow>, 'icon' | 'status'> & {
  mark: PrivacyMark;
  value?: ReactNode;
}) {
  const { glyph, words } = MARKS[mark];
  return (
    <PageRow
      {...row}
      className="privacy-row page-row--control-inline"
      icon={
        <span
          className={`privacy-mark privacy-mark--${mark}`}
          role="img"
          aria-label={words}
        >
          {glyph}
        </span>
      }
      status={value}
    />
  );
}
