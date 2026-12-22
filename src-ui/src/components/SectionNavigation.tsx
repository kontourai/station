import { Select } from '@kontourai/ui/react';
import { type ReactNode, useId } from 'react';
import { useIsMobile } from '../hooks/useIsMobile';
import { InlineLink } from './InlineLink';
import { ArrowRightGlyph } from './icons/Glyph';
import { SectionNav, type SectionNavItem } from './SectionNav';
import './SectionNavigation.css';

/** One responsive section selector for Settings and diagnostic workspaces. */
export function SectionNavigation({
  items,
  activeKey,
  onNavigate,
  label,
  pickerLabel = label,
  allSectionsLabel = 'All sections',
  lang,
  dir,
  children,
  showSelection = true,
  phonePresentation = 'picker',
}: {
  items: readonly SectionNavItem[];
  activeKey: string;
  onNavigate: (key: string) => void;
  label: string;
  pickerLabel?: string;
  allSectionsLabel?: string;
  lang?: string;
  dir?: 'ltr' | 'rtl';
  children?: ReactNode;
  showSelection?: boolean;
  phonePresentation?: 'picker' | 'list';
}) {
  const pickerId = useId();
  const selectedKey = showSelection ? activeKey : '';
  const phoneList = useIsMobile() && phonePresentation === 'list';
  return (
    <div className="section-navigation section-nav--rail" lang={lang} dir={dir}>
      {children && <div className="section-navigation__tools">{children}</div>}
      {phoneList ? (
        <nav className="section-navigation__list" aria-label={label}>
          {items.map((item) => (
            <div key={item.key}>
              {item.groupLabel && (
                <h2 className="section-nav__group-label">{item.groupLabel}</h2>
              )}
              <InlineLink
                className="section-navigation__row"
                to={item.href}
                navigateTo={() => onNavigate(item.key)}
              >
                <span className="section-navigation__row-copy">
                  <span>{item.label}</span>{' '}
                  {item.value && (
                    <span className="section-navigation__row-value">
                      {item.value}
                    </span>
                  )}
                </span>
                <ArrowRightGlyph aria-hidden="true" />
              </InlineLink>
            </div>
          ))}
        </nav>
      ) : (
        <>
          <div className="section-navigation__picker">
            <label htmlFor={pickerId}>{pickerLabel}</label>
            <Select
              id={pickerId}
              value={selectedKey}
              onChange={(event) => onNavigate(event.target.value)}
            >
              {!items.some((item) => item.key === selectedKey) && (
                <option value={selectedKey}>{allSectionsLabel}</option>
              )}
              {items.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </Select>
          </div>
          <SectionNav
            className="section-navigation__links section-nav--rail"
            aria-label={label}
            items={items}
            activeKey={selectedKey}
            onNavigate={onNavigate}
          />
        </>
      )}
    </div>
  );
}
