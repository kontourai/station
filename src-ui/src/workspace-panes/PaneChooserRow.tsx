import { type ReactNode, useId } from 'react';
import './RegionEmptyChooser.css';

export function PaneChooserRow({
  name,
  icon,
  state,
  detail,
  onSelect,
  menuitem,
  disabled,
}: {
  name: string;
  icon?: ReactNode;
  state?: string;
  detail?: string | null;
  onSelect?: () => void;
  menuitem?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <button
      type="button"
      role={menuitem ? 'menuitem' : undefined}
      className="menu-row region-chooser__row"
      aria-disabled={disabled || undefined}
      aria-labelledby={`${id}-name${state ? ` ${id}-state` : ''}${detail ? ` ${id}-detail` : ''}`}
      onClick={(event) => {
        event.stopPropagation();
        if (!disabled) onSelect?.();
      }}
    >
      {icon && (
        <span className="menu-row__glyph" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="region-chooser__text">
        <span id={`${id}-name`} className="region-chooser__title">
          {name}
        </span>
        {detail && (
          <span id={`${id}-detail`} className="region-chooser__detail">
            {detail}
          </span>
        )}
      </span>
      {state && (
        <span id={`${id}-state`} className="region-chooser__state">
          {state}
        </span>
      )}
    </button>
  );
}
