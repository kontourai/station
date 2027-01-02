import { AnchoredMenu } from '../AnchoredMenu';
import { ChartGlyph, HomeGlyph, MessageGlyph } from '../icons/Glyph';

/**
 * `RegisteredSurface.icon` → a glyph from the one factory, so every icon in this
 * control and its menu is drawn at the family's single stroke weight (#1552 D1).
 * An unknown key renders nothing rather than a placeholder: the slot is reserved
 * either way, so the labels still line up, and a surface with no glyph should
 * not be given a wrong one.
 */
function SurfaceGlyph({ icon }: { icon: string }) {
  if (icon === 'chat') return <MessageGlyph />;
  if (icon === 'activity') return <ChartGlyph />;
  if (icon === 'home') return <HomeGlyph />;
  return null;
}

interface ToolbarMenuRow {
  key: string;
  label: string;
  /** `RegisteredSurface.icon`, for the row's 16px glyph slot. */
  icon: string;
  /**
   * Present for a Show/Hide toggle; ABSENT for a one-shot command — the
   * "Move <title> to the dock" row a surface occupying `main` gets (#1523),
   * which has no checked state to claim.
   */
  checked?: boolean;
  onSelect: () => void;
}

/**
 * The folded device's flat list — one row per dock surface.
 *
 * Two row shapes, and the difference is #1523's: a surface in a dock region
 * gets a Show/Hide TOGGLE, while one occupying `main` gets a one-shot "Move
 * <title> to the dock" command, because a dock toggle can neither show it where
 * it already is nor hide the always-visible primary area. The role follows the
 * shape — `menuitemcheckbox` only where there is a checked state to report — so
 * the row never announces a state it does not have.
 */
export function FoldedRegionMenu({
  items,
  anchorRight,
  onClose,
}: {
  items: readonly ToolbarMenuRow[];
  anchorRight: number;
  onClose: () => void;
}) {
  return (
    <AnchoredMenu
      className="menu-surface app-toolbar__overflow-menu app-toolbar__region-menu"
      label="Region surfaces"
      backdropLabel="Close regions menu"
      layer="--layer-toolbar-menu"
      style={{ right: `${anchorRight}px` }}
      onClose={onClose}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          className="menu-row"
          {...(item.checked === undefined
            ? { role: 'menuitem' as const }
            : {
                role: 'menuitemcheckbox' as const,
                'aria-checked': item.checked,
              })}
          onClick={() => {
            item.onSelect();
            onClose();
          }}
        >
          <span className="menu-row__glyph" aria-hidden="true">
            <SurfaceGlyph icon={item.icon} />
          </span>
          {item.label}
        </button>
      ))}
    </AnchoredMenu>
  );
}
