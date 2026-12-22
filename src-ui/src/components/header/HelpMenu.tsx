import { useLocale } from '../../i18n/LocaleContext';
import {
  requestReportProblem,
  requestTroubleshoot,
} from '../../lib/troubleshootEvents';
import { ArrowRightGlyph, InfoGlyph, SearchGlyph } from '../icons/Glyph';
import { HelpMenuSurface } from './HelpMenuSurface';
import type { HeaderHelpPrompt } from './help-prompts';

interface HelpMenuProps {
  isOpen: boolean;
  prompts: HeaderHelpPrompt[];
  onClose: () => void;
  onSelectPrompt: (prompt: string) => void;
  returnFocusTarget?: HTMLElement | null;
}

/**
 * #1552 D4: this menu had no CSS class at all — every rule of it was an inline
 * style, including a hand-written 8px radius, `padding: 10px 12px` rows, a
 * `borderBottom` between every prompt, and a pair of `onMouseEnter`/
 * `onMouseLeave` handlers assigning `style.background` because there was no
 * selector to hang `:hover` on. That made it the one menu in the shell whose
 * appearance could not be read from a stylesheet, and it agreed with none of the
 * other three. It wears `.menu-surface`/`.menu-row` now, and the hover is a
 * `:hover` rule like everywhere else.
 */
export function HelpMenu({
  isOpen,
  prompts,
  onClose,
  onSelectPrompt,
  returnFocusTarget,
}: HelpMenuProps) {
  const locale = useLocale();
  if (!isOpen) return null;

  return (
    <HelpMenuSurface onClose={onClose} returnFocusTarget={returnFocusTarget}>
      <div className="menu-group">
        <div {...locale.textProps} className="menu-group__label">
          {locale.ui('Ask Station')}
        </div>
        {prompts.map((promptConfig) => (
          <button
            type="button"
            className="menu-row"
            key={promptConfig.label}
            onClick={() => onSelectPrompt(promptConfig.prompt)}
          >
            <span className="menu-row__glyph" aria-hidden="true">
              <ArrowRightGlyph />
            </span>
            {promptConfig.label}
          </button>
        ))}
      </div>
      {/* #4470: "Something wrong?" holds the two problem paths. Neither is
            an "Ask Station" prompt. Troubleshoot opens an investigating
            conversation with the Station Assistant; Report a problem (#766
            item 4) opens the dialog that previews the captured context
            before the user chooses where the report goes. Its own group, so
            the 4px group gap separates it from the prompts (#1552 D4). */}
      <div className="menu-group">
        <div {...locale.textProps} className="menu-group__label">
          {locale.ui('Something wrong?')}
        </div>
        <button
          type="button"
          className="menu-row"
          onClick={() => {
            onClose();
            requestTroubleshoot();
          }}
        >
          <span className="menu-row__glyph" aria-hidden="true">
            <SearchGlyph />
          </span>
          Troubleshoot with an agent
        </button>
        <button
          type="button"
          className="menu-row"
          onClick={() => {
            onClose();
            requestReportProblem();
          }}
        >
          <span className="menu-row__glyph" aria-hidden="true">
            <InfoGlyph />
          </span>
          Report a problem
        </button>
      </div>
    </HelpMenuSurface>
  );
}
