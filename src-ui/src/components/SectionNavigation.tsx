import { Select } from '@kontourai/ui/react';
import { type ReactNode, useId } from 'react';
import { SectionNav, type SectionNavItem } from './SectionNav';

/** One responsive section selector for Settings and diagnostic workspaces. */
export function SectionNavigation({
  items,
  activeKey,
  onNavigate,
  label,
  pickerLabel = label,
  children,
  showSelection = true,
}: {
  items: readonly SectionNavItem[];
  activeKey: string;
  onNavigate: (key: string) => void;
  label: string;
  pickerLabel?: string;
  children?: ReactNode;
  showSelection?: boolean;
}) {
  const pickerId = useId();
  const selectedKey = showSelection ? activeKey : '';
  return (
    <div className="section-navigation section-nav--rail">
      {children && <div className="section-navigation__tools">{children}</div>}
      <div className="section-navigation__picker">
        <label htmlFor={pickerId}>{pickerLabel}</label>
        <Select
          id={pickerId}
          value={selectedKey}
          onChange={(event) => onNavigate(event.target.value)}
        >
          {!items.some((item) => item.key === selectedKey) && (
            <option value={selectedKey}>All sections</option>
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
    </div>
  );
}
