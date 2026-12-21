import type { MouseEvent, ReactNode } from 'react';
import { useLocale } from '../../i18n/LocaleContext';

/**
 * One labelled sidebar row: the quiet sidebar's rows and the Customize items a
 * person pinned (`PinnedRows`) are the same control.
 */
export function QuietRow({
  label,
  accessibleLabel = label,
  title,
  icon,
  current,
  collapsed,
  trailing,
  className = '',
  onSelect,
  onIntent,
  onContextMenu,
}: {
  label: string;
  /** The row's name when it says more than its visible label. */
  accessibleLabel?: string;
  /** The rail's tooltip, when it says more than the row's name. */
  title?: string;
  icon: ReactNode;
  current: boolean;
  collapsed: boolean;
  trailing?: ReactNode;
  className?: string;
  onSelect: () => void;
  /** A pointer or focus arriving on the row, before any press. */
  onIntent?: () => void;
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const locale = useLocale();
  return (
    <button
      {...locale.textProps}
      type="button"
      className={`sidebar__project-btn${
        current ? ' sidebar__project-btn--active' : ''
      }${className}`}
      aria-current={current ? 'page' : undefined}
      aria-label={accessibleLabel}
      title={collapsed ? (title ?? accessibleLabel) : undefined}
      onClick={onSelect}
      onPointerEnter={onIntent}
      onFocus={onIntent}
      onContextMenu={onContextMenu}
    >
      <span className="sidebar__nav-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="sidebar__project-name">{label}</span>
      {trailing}
    </button>
  );
}
