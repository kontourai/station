import type { ComponentProps, ReactNode } from 'react';
import {
  ArrowUpRightGlyph,
  MessageGlyph,
  WarningGlyph,
} from '../../../components/icons/Glyph';
import { PageRow } from '../../../components/PageRow';
import './PrivacyPage.css';

/**
 * `out`: something leaves this computer. `none`: nothing does. `depends`:
 * Station cannot tell, because a local model or tool keeps it here. `unread`:
 * not read yet, or not readable, so the row claims nothing.
 */
export type PrivacyMark = 'out' | 'none' | 'trouble' | 'depends' | 'unread';

const MARKS: Record<PrivacyMark, { glyph: ReactNode; words: string }> = {
  out: { glyph: <ArrowUpRightGlyph />, words: 'Something is sent' },
  none: { glyph: '–', words: 'Nothing is sent' },
  depends: { glyph: <MessageGlyph />, words: 'Depends on what you use' },
  unread: { glyph: null, words: 'Not read yet' },
  trouble: { glyph: <WarningGlyph />, words: 'Something doesn’t arrive' },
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
